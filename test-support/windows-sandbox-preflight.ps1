param(
    [switch]$RunInSandbox,
    [string]$RunId = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# This file is test support only. A normal invocation is inert.
if (-not $RunInSandbox) {
    Write-Output '{"status":"disabled"}'
    exit 0
}

# Check the actual Windows identity and Known Folder, not overridable HOME variables.
# These checks precede all fixture reads, writes, sockets and guest shutdown.
$guestIdentity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$guestProfile = [Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile)
if ($RunId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
    $guestIdentity -notmatch '\\WDAGUtilityAccount$' -or
    $guestProfile -ine 'C:\Users\WDAGUtilityAccount' -or
    $PSScriptRoot -ine 'C:\TokenGoldInput') {
    Write-Output '{"status":"refused","reason":"not_expected_sandbox_context"}'
    exit 2
}

$inputRoot = 'C:\TokenGoldInput'
$outputRoot = 'C:\TokenGoldOutput'
$receipt = [ordered]@{
    schema = 'tokengold.sandbox.preflight.v1'
    run_id = $RunId
    started_at = [DateTimeOffset]::Now.ToString('o')
    status = 'failed'
    isolated_guest_context = $true
    input_manifest_matches = $false
    input_write_denied = $false
    active_network_adapter_count = $null
    default_route_count = $null
    loopback_roundtrip = $false
    model_calls = 0
    codex_launches = 0
    phase = 'input_manifest'
    elapsed_ms = $null
    error_type = $null
    shutdown_scheduled = $false
}
$elapsed = [Diagnostics.Stopwatch]::StartNew()
$listener = $null
$client = $null
$peer = $null

function Write-NewReceipt([string]$Name, [object]$Value) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 5))
    if ($bytes.Length -gt 16384) { throw 'receipt_too_large' }
    $stream = [IO.File]::Open((Join-Path $outputRoot $Name), [IO.FileMode]::CreateNew,
        [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush() }
    finally { $stream.Dispose() }
}

function Read-Challenge([IO.Stream]$Stream, [int]$Count) {
    $buffer = New-Object byte[] $Count
    $offset = 0
    $readClock = [Diagnostics.Stopwatch]::StartNew()
    while ($offset -lt $Count) {
        if ($readClock.ElapsedMilliseconds -ge 2000) { throw 'loopback_read_timeout' }
        $read = $Stream.Read($buffer, $offset, $Count - $offset)
        if ($read -le 0) { throw 'loopback_eof' }
        $offset += $read
    }
    return [Text.Encoding]::ASCII.GetString($buffer)
}

try {
    $manifestPath = Join-Path $inputRoot 'manifest.json'
    if ((Get-Item -LiteralPath $manifestPath).Length -gt 4096) { throw 'invalid_manifest' }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    $inputFiles = @([IO.Directory]::GetFiles($inputRoot) | ForEach-Object { [IO.Path]::GetFileName($_) } | Sort-Object)
    if ($manifest.schema -cne 'tokengold.sandbox.input.v1' -or $manifest.run_id -cne $RunId -or
        $inputFiles.Count -ne 2 -or
        ($inputFiles -join '|') -cne 'manifest.json|windows-sandbox-preflight.ps1' -or
        [IO.Directory]::GetDirectories($inputRoot).Length -ne 0 -or
        (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash -ine $manifest.script_sha256) {
        throw 'invalid_manifest'
    }
    $receipt.input_manifest_matches = $true
    Write-NewReceipt 'started.json' ([ordered]@{ schema = $receipt.schema; run_id = $RunId; started_at = $receipt.started_at })

    $receipt.phase = 'input_readonly'
    $canaryPath = Join-Path $inputRoot ('write-canary-' + $RunId)
    try {
        $canary = [IO.File]::Open($canaryPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        $canary.Dispose()
    } catch {
        $cause = $_.Exception.GetBaseException()
        $receipt.input_write_denied = ($cause -is [UnauthorizedAccessException]) -or
            ($cause.HResult -eq -2147024877) # ERROR_WRITE_PROTECT
        if (-not $receipt.input_write_denied) { throw }
    }
    if (-not $receipt.input_write_denied) { throw 'input_mapping_writable' }

    # No internet request: observe NIC/route state, then test only a self-owned loopback listener.
    $receipt.phase = 'network_state'
    $receipt.active_network_adapter_count = @(Get-NetAdapter -ErrorAction Stop | Where-Object Status -eq 'Up').Count
    $receipt.default_route_count = @(Get-NetRoute -ErrorAction Stop | Where-Object {
        $_.DestinationPrefix -eq '0.0.0.0/0' -or $_.DestinationPrefix -eq '::/0'
    }).Count
    if ($receipt.active_network_adapter_count -ne 0 -or $receipt.default_route_count -ne 0) {
        throw 'network_not_isolated'
    }
    $receipt.phase = 'loopback'
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start(1)
    $client = [Net.Sockets.TcpClient]::new()
    $connecting = $client.ConnectAsync('127.0.0.1', $listener.LocalEndpoint.Port)
    if (-not $connecting.Wait(2000)) { throw 'loopback_connect_timeout' }
    $accepting = $listener.AcceptTcpClientAsync()
    if (-not $accepting.Wait(2000)) { throw 'loopback_accept_timeout' }
    $peer = $accepting.Result
    $client.ReceiveTimeout = 1000; $client.SendTimeout = 1000
    $peer.ReceiveTimeout = 1000; $peer.SendTimeout = 1000
    $challenge = $RunId.Replace('-', '')
    $wire = [Text.Encoding]::ASCII.GetBytes($challenge)
    $client.GetStream().Write($wire, 0, $wire.Length)
    if ((Read-Challenge $peer.GetStream() $wire.Length) -cne $challenge) { throw 'loopback_request_mismatch' }
    $peer.GetStream().Write($wire, 0, $wire.Length)
    if ((Read-Challenge $client.GetStream() $wire.Length) -cne $challenge) { throw 'loopback_response_mismatch' }
    $receipt.loopback_roundtrip = $true
    $receipt.phase = 'completed'
    $receipt.status = 'passed'
} catch {
    $receipt.error_type = $_.Exception.GetBaseException().GetType().FullName
    $receipt.status = 'failed'
} finally {
    if ($null -ne $peer) { $peer.Dispose() }
    if ($null -ne $client) { $client.Dispose() }
    if ($null -ne $listener) { $listener.Stop() }
    $receipt.elapsed_ms = $elapsed.Elapsed.TotalMilliseconds
    # Only the identity-guarded disposable guest reaches this command. Never reboot the host.
    & 'C:\Windows\System32\shutdown.exe' /s /t 5 /d p:0:0
    $receipt.shutdown_scheduled = $LASTEXITCODE -eq 0
    Write-NewReceipt 'result.json' $receipt
}

if ($receipt.status -ne 'passed' -or -not $receipt.shutdown_scheduled) { exit 1 }
exit 0
