"use strict";

// DEC-20260908-007. Guest-only entry, never part of the product or a paid test.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { createHash } = require("node:crypto");
const { runCase, assessCase, INSTALLED_BINARY_SHA } = require("./windows-codex-sources-probe.cjs");
const INPUT = "C:/TokenGoldInput", OUTPUT = "C:/TokenGoldOutput", WORK = "C:/TokenGoldWork";
const INPUT_FILES = Object.freeze([
  "bin/codex.exe", "bin/node.exe", "bin/supervisor.exe",
  "src/host/codex-app-server-client.cjs",
  "test-support/child-lifecycle-observer.cjs", "test-support/sandbox-codex-sources.cjs",
  "test-support/synthetic-response-stream.cjs", "test-support/synthetic-source-fixtures.cjs",
  "test-support/windows-app-server-probe.cjs", "test-support/windows-codex-isolation-probe.cjs",
  "test-support/windows-codex-sources-probe.cjs", "test-support/windows-supervised-transport.cjs",
  "windows-sandbox-sources.ps1"
]);
const sha = data => createHash("sha256").update(data).digest("hex");
const hashFile = f => sha(fs.readFileSync(f));

function validGuestContext(context, runId) {
  return typeof runId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId)
    && context.platform === "win32" && context.username === "WDAGUtilityAccount"
    && path.win32.normalize(context.home ?? "").toLowerCase() === "c:\\users\\wdagutilityaccount"
    && path.win32.normalize(context.executable ?? "").toLowerCase() === "c:\\tokengoldinput\\bin\\node.exe"
    && path.win32.normalize(context.scriptDirectory ?? "").toLowerCase() === "c:\\tokengoldinput\\test-support";
}

function validateManifest(manifest, runId, inventory) {
  if (manifest?.schema !== "tokengold.sandbox.sources.input.v1" || manifest.run_id !== runId
    || !Array.isArray(manifest.files) || manifest.files.length !== INPUT_FILES.length
    || !Array.isArray(inventory) || inventory.length !== INPUT_FILES.length + 1
    || !inventory.includes("manifest.json") || new Set(inventory).size !== inventory.length
    || !INPUT_FILES.every(f => inventory.includes(f))) return false;
  return new Set(manifest.files.map(f => f?.path)).size === INPUT_FILES.length
    && manifest.files.every(f => INPUT_FILES.includes(f?.path) && /^[0-9a-f]{64}$/.test(f?.sha256)
      && Number.isSafeInteger(f?.bytes) && f.bytes > 0 && f.bytes <= 300 * 1024 * 1024)
    && manifest.files.find(f => f.path === "bin/codex.exe").sha256 === INSTALLED_BINARY_SHA;
}

function inventory(root, relative = "") {
  const result = [];
  for (const name of fs.readdirSync(path.join(root, relative))) {
    const child = relative ? `${relative}/${name}` : name;
    const s = fs.lstatSync(path.join(root, child));
    if (s.isSymbolicLink()) throw Error("sandbox_input_link");
    if (s.isDirectory()) result.push(...inventory(root, child));
    else if (s.isFile()) result.push(child);
    else throw Error("sandbox_input_type");
    if (result.length > INPUT_FILES.length + 1) throw Error("sandbox_input_count");
  }
  return result;
}

function verifyPackage(runId) {
  const manifestPath = path.join(INPUT, "manifest.json");
  if (fs.lstatSync(manifestPath).size > 16384) throw Error("sandbox_manifest_size");
  const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!validateManifest(m, runId, inventory(INPUT))) throw Error("sandbox_manifest_invalid");
  for (const f of m.files) {
    if (fs.statSync(path.join(INPUT, f.path)).size !== f.bytes || hashFile(path.join(INPUT, f.path)) !== f.sha256) throw Error("sandbox_input_identity");
  }
  return m;
}

function writeNew(file, value) {
  const text = JSON.stringify(value, null, 2) + "\n";
  if (Buffer.byteLength(text) > 24 * 1024 * 1024) throw Error("sandbox_export_overflow");
  fs.writeFileSync(file, text, { flag: "wx" });
}

async function runPair(runId, runOne, variant = "legacy") {
  if (typeof runOne !== "function") throw Error("sandbox_case_runner_required");
  if (!["legacy", "per_source", "client_policy"].includes(variant)) throw Error("source_variant_invalid");
  const result = { schema: "tokengold.sandbox.sources.v1", run_id: runId, variant, error: null, cases: [], case_passed: false,
    real_model_calls: 0, cost_usd: 0 };
  try {
    for (const mode of ["control", "restricted"]) {
      const item = await runOne(mode, WORK, `${INPUT}/bin/supervisor.exe`, "sandbox", variant);
      result.cases.push(item);
      if (variant !== "legacy" && item?.variant !== variant) throw Error("source_variant_mismatch");
      if (!assessCase(item)) throw Error(mode === "control" ? "positive_source_control_failed" : "restricted_source_failed");
    }
    result.case_passed = true;
  } catch (e) { result.error = e?.code ?? e?.message ?? "sandbox_pair_failed"; }
  return result;
}

async function main(argv) {
  if (argv.length !== 2 || !["--run", "--run-per-source", "--run-client-policy"].includes(argv[0])) return { exit: argv.length === 0 ? 0 : 2, status: "not_run" };
  const user = os.userInfo();
  if (!validGuestContext({ platform: process.platform, username: user.username, home: user.homedir,
    executable: process.execPath, scriptDirectory: __dirname }, argv[1])) return { exit: 2, status: "guest_context_refused" };
  // No fixture I/O or process launch occurs before the guest identity check.
  const manifest = verifyPackage(argv[1]);
  fs.mkdirSync(WORK); // Exclusive per-guest work root; reruns cannot erase a failure.
  const envHash = sha(JSON.stringify(process.env)), started = performance.now();
  writeNew(`${OUTPUT}/started.json`, { run_id: argv[1], observed_at: new Date().toISOString(), manifest });
  const variant = { "--run": "legacy", "--run-per-source": "per_source", "--run-client-policy": "client_policy" }[argv[0]];
  const r = await runPair(argv[1], runCase, variant);
  r.elapsed_ms = performance.now() - started;
  r.parent_environment_unchanged = envHash === sha(JSON.stringify(process.env));
  try { r.input_unchanged = JSON.stringify(verifyPackage(argv[1])) === JSON.stringify(manifest); }
  catch { r.input_unchanged = false; }
  r.case_passed &&= r.input_unchanged && r.parent_environment_unchanged;
  r.manifest = manifest;
  writeNew(`${OUTPUT}/result.json`, r);
  return { exit: r.case_passed ? 0 : 1, status: r.case_passed ? "passed" : "failed" };
}

if (require.main === module) main(process.argv.slice(2)).then(r => {
  console.log(JSON.stringify(r)); process.exitCode = r.exit;
}, e => { console.error(e?.code ?? "sandbox_entry_failed"); process.exitCode = 1; });
module.exports = { INPUT_FILES, validGuestContext, validateManifest, runPair, main };
