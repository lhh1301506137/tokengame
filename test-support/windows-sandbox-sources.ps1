param([string]$RunId = '', [switch]$PerSource, [switch]$ClientPolicy)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-GuestNetworkInterfaces {
    [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
}

function Assert-GuestNetworkIsolated([System.Collections.IDictionary]$Receipt) {
    # The disabled-network WSB remains mandatory. CIM access is denied in the
    # observed guest; do not elevate or treat that error as an empty inventory.
    # Reject even DOWN external interfaces. This is a topology check, not a
    # claim to have inspected the route table or proved arbitrary tool isolation.
    $Receipt.network_state_checked = $false
    $Receipt.network_probe_method = 'dotnet_loopback_only_v1'
    $Receipt.network_probe_stage = 'interfaces'
    $interfaces = @(Get-GuestNetworkInterfaces)
    $Receipt.network_interface_count = $interfaces.Count
    $Receipt.network_probe_stage = 'loopback_only'
    if ($interfaces.Count -eq 0) { throw 'network_inventory_empty' }
    foreach ($interface in $interfaces) {
        if ($null -eq $interface -or $interface.NetworkInterfaceType -ne [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) {
            throw 'network_not_isolated'
        }
    }
    $Receipt.network_probe_stage = 'complete'
    $Receipt.network_state_checked = $true
}

# No automatic guest/host shutdown. The host owns a specific wsb instance ID.
# Never trust environment-variable HOME replacement as an identity boundary.
if (($PerSource -and $ClientPolicy) -or $RunId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' -or
    [Security.Principal.WindowsIdentity]::GetCurrent().Name -notmatch '\\WDAGUtilityAccount$' -or
    [Environment]::GetFolderPath([Environment+SpecialFolder]::UserProfile) -ine 'C:\Users\WDAGUtilityAccount' -or
    $PSScriptRoot -ine 'C:\TokenGoldInput') {
    Write-Output '{"status":"guest_context_refused"}'
    exit 2
}

$bootstrap = [ordered]@{ run_id = $RunId; variant = $(if ($ClientPolicy) { 'client_policy' } elseif ($PerSource) { 'per_source' } else { 'legacy' }); started_at = [DateTimeOffset]::Now.ToString('o'); node_exit = $null; error_type = $null; error_hresult = $null; input_write_denied = $false; network_state_checked = $false; network_probe_stage = 'not_started' }
try {
    try {
        $canary = [IO.File]::Open(('C:\TokenGoldInput\write-canary-' + $RunId), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        $canary.Dispose()
    } catch {
        $cause = $_.Exception.GetBaseException()
        $bootstrap.input_write_denied = ($cause -is [UnauthorizedAccessException]) -or ($cause.HResult -eq -2147024877)
        if (-not $bootstrap.input_write_denied) { throw }
    }
    if (-not $bootstrap.input_write_denied) { throw 'input_mapping_writable' }
    Assert-GuestNetworkIsolated $bootstrap
    $entry = if ($ClientPolicy) { '--run-client-policy' } elseif ($PerSource) { '--run-per-source' } else { '--run' }
    & 'C:\TokenGoldInput\bin\node.exe' 'C:\TokenGoldInput\test-support\sandbox-codex-sources.cjs' $entry $RunId
    $bootstrap.node_exit = $LASTEXITCODE
} catch {
    $cause = $_.Exception.GetBaseException()
    $bootstrap.error_type = $cause.GetType().FullName
    $bootstrap.error_hresult = $cause.HResult
}
finally {
    $data = [Text.Encoding]::UTF8.GetBytes(($bootstrap | ConvertTo-Json))
    $stream = [IO.File]::Open('C:\TokenGoldOutput\bootstrap.json', [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $stream.Write($data, 0, $data.Length) } finally { $stream.Dispose() }
}
if ($bootstrap.node_exit -ne 0 -or $null -ne $bootstrap.error_type) { exit 1 }
exit 0
