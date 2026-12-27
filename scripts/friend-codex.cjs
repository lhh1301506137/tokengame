"use strict";

// Optional, local-only lookup from the interactive Windows setup wizard.
// No PATH search, registry scan, user profiles or Codex process invocation.
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const { localAbsolute, readRegular, requireDirectory } = require("../src/host/managed-host-package.cjs");
const { validateLaunchConfig } = require("../src/agent/launch-config.cjs");

const SYSTEM = "C:\\Windows\\System32";
const SHELL = SYSTEM + "\\WindowsPowerShell\\v1.0";
const FAMILY = "OpenAI.Codex_2p2nqsd0c76g0";
const NAME = /^OpenAI\.Codex_([0-9]{1,5}(?:\.[0-9]{1,5}){3})_x64__2p2nqsd0c76g0$/;
const COMMAND = [
  "$ErrorActionPreference='Stop'",
  "$p=@(Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop)",
  "if ($p.Count -ne 1) { exit 2 }",
  "$x=$p[0]",
  "[PSCustomObject]@{family=$x.PackageFamilyName;full=$x.PackageFullName;directory=$x.InstallLocation;" +
    "status=$x.Status.ToString();architecture=$x.Architecture.ToString();signature=$x.SignatureKind.ToString();" +
    "developer=$x.IsDevelopmentMode} | ConvertTo-Json -Compress",
].join("; ");

function registeredProgram(record) {
  if (!record || record.family !== FAMILY || record.signature !== "Store" || record.status !== "Ok" ||
      record.architecture !== "X64" || record.developer !== false || typeof record.full !== "string") return null;
  const match = NAME.exec(record.full);
  if (!match || match[1].split(".").some(n => Number(n) > 65535)) return null;
  const directory = "C:\\Program Files\\WindowsApps\\" + record.full;
  if (record.directory !== directory) return null;
  return { version: match[1], file: directory + "\\app\\resources\\codex.exe" };
}

function lookupCodex(run = spawnSync) {
  if (process.platform !== "win32" || process.arch !== "x64") return null;
  try {
    const result = run(SHELL + "\\powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", COMMAND], {
        windowsHide: true, cwd: SYSTEM, input: "", timeout: 8000, maxBuffer: 8192,
        encoding: "utf8", shell: false, env: {
          SystemRoot: "C:\\Windows", WINDIR: "C:\\Windows", PATH: SYSTEM, PSModulePath: SHELL + "\\Modules",
          ProgramFiles: "C:\\Program Files",
        },
      });
    if (result.error || result.status !== 0) return null;
    return registeredProgram(JSON.parse(result.stdout));
  } catch { return null; }
}

// Only an explicit D during setup or A/B when reopening may resolve a default.
// No directory or preference is created by looking up this name.
function defaultFolder(instance, base = process.env.LOCALAPPDATA) {
  if (!["A","B"].includes(instance) || !base || /[\x00-\x1f\x7f]/.test(base)) throw Error();
  return path.join(localAbsolute(base), "TokenGold-Assistant-" + instance);
}

// A Store update can remove the old versioned executable. Never rewrite the
// user's file, search for old configurations or loosen game-task bindings.
function obsoleteConfig(file, inspect = fs.lstatSync) {
  try {
    const input = readRegular(file, 32 * 1024);
    const config = validateLaunchConfig(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(input)));
    if (config.host && config.host !== "codex") return null;
    const name = config.executable.split("\\")[3];
    if (!name || !NAME.test(name) ||
        config.executable !== "C:\\Program Files\\WindowsApps\\" + name + "\\app\\resources\\codex.exe") return null;
    try { inspect(config.executable); return null; }
    catch (failure) { if (failure.code !== "ENOENT") return null; }
    return { file, input, config };
  } catch { return null; }
}

function updatedLaunchFile(old, current, packageRoot) {
  const folder = path.dirname(old.file);
  const rel = path.relative(packageRoot, folder);
  if ((!path.isAbsolute(rel) && !rel.startsWith(".." + path.sep) && rel !== "..") ||
      !/^\d{1,5}(?:\.\d{1,5}){3}$/.test(current.version) ||
      current.file === old.config.executable ||
      !readRegular(old.file, 32 * 1024).equals(old.input)) throw Error();
  const updated = validateLaunchConfig({ ...old.config, executable: current.file });
  const data = Buffer.from(JSON.stringify(updated,null,2) + "\n");
  const dir = path.join(folder, "desktop-" + current.version);
  const target = path.join(dir, "agent-launch.json");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, {mode:0o700});
  requireDirectory(dir);
  // Reusing a byte-for-byte identical copy allows selecting the same original
  // after an update without overwriting a changed or unrelated file.
  if (!fs.existsSync(target)) fs.writeFileSync(target, data, {flag:"wx",mode:0o600,flush:true});
  if (!readRegular(target, 32 * 1024).equals(data)) throw Error();
  return target;
}

module.exports = { defaultFolder, lookupCodex, registeredProgram, obsoleteConfig, updatedLaunchFile };
