"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const path = require("node:path"), fs = require("node:fs"), { spawnSync } = require("node:child_process");
const file = path.resolve(__dirname, "../test-support/windows-sandbox-sources.ps1");
test("bootstrap invokes the fail-closed network gate before the only Node launch", () => {
  const body = fs.readFileSync(file, "utf8");
  assert.equal(body.split("Assert-GuestNetworkIsolated $bootstrap").length, 2);
  assert.ok(body.indexOf("Assert-GuestNetworkIsolated $bootstrap") < body.indexOf("& 'C:\\TokenGoldInput\\bin\\node.exe'"));
  assert.equal((body.match(/& 'C:\\TokenGoldInput\\bin\\node.exe'/g) || []).length, 1);
  assert.match(body, /function Get-GuestNetworkInterfaces\s*\{\s*\[System.Net.NetworkInformation.NetworkInterface\]::GetAllNetworkInterfaces\(\)\s*\}/);
  assert.match(body, /error_hresult = \$cause.HResult/);
  assert.doesNotMatch(body, /SilentlyContinue|Start-Sleep|Get-NetAdapter|Get-NetRoute/);
});
const cases = [
  ["isolated", "complete", 1, true],
  ["empty", "loopback_only", 0, false],
  ["read_error", "interfaces", null, false],
  ["unknown", "loopback_only", 1, false],
  ["ethernet_up", "loopback_only", 1, false],
  ["ethernet_down", "loopback_only", 1, false],
  ["wireless", "loopback_only", 1, false],
  ["tunnel", "loopback_only", 1, false],
  ["mixed", "loopback_only", 2, false],
  ["null_entry", "loopback_only", 1, false],
  ["missing_type", "loopback_only", 1, false],
];
for (const shell of ["powershell.exe", "pwsh"]) for (const [mode, stage, count, checked] of cases)
test(`network preflight ${shell} fixture: ${mode}`, { skip: process.platform !== "win32" }, () => {
  // Extract definitions only; the fixture never starts Sandbox or reads the
  // host's network inventory. Both WinPS 5 and PS 7 execute the actual predicate.
  const script = `
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('${file.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)
if ($errors.Count -ne 0) {throw 'parse_error'}
foreach ($name in @('Get-GuestNetworkInterfaces','Assert-GuestNetworkIsolated')) {
  $functions=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true))
  if ($functions.Count -ne 1) {throw 'function_count'}
  Invoke-Expression $functions[0].Extent.Text
}
function Get-GuestNetworkInterfaces {
  if ('${mode}' -eq 'read_error') {throw [InvalidOperationException]::new('synthetic-read-error')}
  if ('${mode}' -eq 'empty') {return}
  if ('${mode}' -eq 'null_entry') {,$null; return}
  if ('${mode}' -eq 'missing_type') {[pscustomobject]@{OperationalStatus='Up'}; return}
  if ('${mode}' -eq 'mixed') {[pscustomobject]@{NetworkInterfaceType=[System.Net.NetworkInformation.NetworkInterfaceType]::Loopback}}
  $type=switch ('${mode}') {isolated {'Loopback'} unknown {'Unknown'} wireless {'Wireless80211'} tunnel {'Tunnel'} default {'Ethernet'}}
  [pscustomobject]@{NetworkInterfaceType=[System.Net.NetworkInformation.NetworkInterfaceType]::$type; OperationalStatus=$(if ('${mode}' -eq 'ethernet_down') {'Down'} else {'Up'})}
}
$r=[ordered]@{network_state_checked=$true; network_probe_stage='not_started'; network_interface_count=$null; error_type=$null}
try {Assert-GuestNetworkIsolated $r} catch {$r.error_type=$_.Exception.GetBaseException().GetType().FullName}
$r | ConvertTo-Json -Compress
`;
  // This bounds the whole test process including cold PowerShell startup on
  // hosted Windows runners. The sandbox predicate itself has no wait or retry.
  const run = spawnSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", windowsHide: true, timeout: 15000 });
  assert.ifError(run.error); assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.network_probe_method, "dotnet_loopback_only_v1");
  assert.equal(result.network_state_checked, checked);
  assert.equal(result.network_probe_stage, stage);
  assert.equal(result.network_interface_count, count);
  if (checked) assert.equal(result.error_type, null);
  else assert.equal(typeof result.error_type, "string");
  if (mode === "read_error") assert.equal(result.error_type, "System.InvalidOperationException");
});
