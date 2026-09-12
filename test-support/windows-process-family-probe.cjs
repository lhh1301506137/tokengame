"use strict";
// Explicit, synthetic Windows experiment; never used by the product or npm test.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { spawnSync } = require("node:child_process"), { createHash, randomUUID } = require("node:crypto");
const stdioModes = ["stdio-eof", "stdio-orphan", "stdio-cancel"];

function verifyReceipt(receipt, mode) {
  const pid = value => Number.isSafeInteger(value) && value > 0;
  if (!receipt || receipt.schema !== "tokengold.synthetic-process-family.v1" || receipt.mode !== mode
      || receipt.error !== null || receipt.passed !== true || !pid(receipt.root_pid)
      || receipt.root_exit_confirmed !== true || receipt.group_empty_confirmed !== true
      || receipt.termination_requested !== true || receipt.handles_closed !== true
      || !Number.isFinite(receipt.cleanup_ms) || receipt.cleanup_ms < 0 || receipt.cleanup_ms >= 2000
      || !Array.isArray(receipt.final_pids) || receipt.final_pids.length !== 0) return false;
  if (mode === "rollback") return receipt.assignment_succeeded === false && receipt.resumed === false
    && receipt.assignment_error === 6 && receipt.root_exit_code === 72
    && receipt.leaf_pid === 0 && Array.isArray(receipt.exited_member_pids) && receipt.exited_member_pids.length === 0
    && receipt.before_pids === null && receipt.after_root_exit_pids === null;
  if ((mode !== "family" && !stdioModes.includes(mode)) || receipt.assignment_succeeded !== true || receipt.assignment_error !== 0
      || receipt.resumed !== true || receipt.root_exit_code !== (mode === "stdio-cancel" ? 73 : 0)) return false;
  const before = receipt.before_pids, after = receipt.after_root_exit_pids, exited = receipt.exited_member_pids;
  const membersValid = pid(receipt.leaf_pid) && receipt.leaf_pid !== receipt.root_pid
    && Array.isArray(before) && before.length >= 2 && before.length <= 4
    && before.every(pid) && new Set(before).size === before.length
    && before.includes(receipt.root_pid) && before.includes(receipt.leaf_pid)
    && Array.isArray(exited) && exited.length === before.length && new Set(exited).size === exited.length
    && exited.every(id => before.includes(id));
  if (!membersValid) return false;
  if (stdioModes.includes(mode)) {
    const io = receipt.stdio;
    if (!io || io.input_eof !== true || io.stdout_eof !== true || io.stderr_eof !== true || io.pumps_joined !== true
      || !Array.isArray(io.errors) || io.errors.length !== 0
      || ![io.input_bytes, io.stdout_bytes, io.stderr_bytes].every(n => Number.isSafeInteger(n) && n > 0 && n <= 4096)
      || io.input_bytes > 1024) return false;
    if (mode === "stdio-cancel") return after === null && receipt.alive_at_cancel === true;
    if (receipt.alive_at_cancel !== false) return false;
    if (mode === "stdio-eof") return receipt.leaf_exit_code === 0 && Array.isArray(after) && after.length <= before.length - 2
      && new Set(after).size === after.length && after.every(id => before.includes(id))
      && !after.includes(receipt.root_pid) && !after.includes(receipt.leaf_pid);
  }
  return Array.isArray(after) && after.length >= 1 && after.length < before.length
    && new Set(after).size === after.length && after.every(id => before.includes(id))
    && after.includes(receipt.leaf_pid) && !after.includes(receipt.root_pid);
}

function verifyStdioOutput(receipt, mode, input, stdout, stderr) {
  if (!stdioModes.includes(mode) || !verifyReceipt(receipt, mode) || typeof input !== "string"
      || !input.endsWith("\n") || input.slice(0, -1).includes("\n") || input.includes("\r")) return false;
  const challenge = input.slice(0, -1);
  if (!challenge || challenge.length > 256) return false;
  const tail = mode === "stdio-eof" ? `EOF:${challenge}\n` : mode === "stdio-orphan" ? `POST:${challenge}\n` : "";
  return stdout === `OUT:${challenge}\n${tail}` && stderr === `ERR:${challenge}\n${tail}`
    && receipt.stdio.input_bytes === Buffer.byteLength(input)
    && receipt.stdio.stdout_bytes === Buffer.byteLength(stdout) && receipt.stdio.stderr_bytes === Buffer.byteLength(stderr);
}

function run(mode) {
  if (!["family", "rollback", ...stdioModes].includes(mode) || process.platform !== "win32") throw Error("explicit_windows_case_required");
  const compiler = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
  if (!fs.existsSync(compiler)) throw Error("existing_compiler_unavailable");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-process-family-"));
  const source = path.join(__dirname, "windows-process-family-probe.cs");
  const stdioSource = path.join(__dirname, "windows-process-family-stdio.cs");
  const exe = path.join(directory, "family-probe.exe");
  const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const report = { observed_at: new Date().toISOString(), mode, directory, node: process.version,
    source_sha256: digest(source), stdio_source_sha256: digest(stdioSource), runner_sha256: digest(__filename), compiler_sha256: digest(compiler),
    compile: null, execution: null, receipt: null, verified: false, codex_processes: 0, model_calls: 0 };
  const env = {};
  for (const name of ["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"])
    if (process.env[name] !== undefined) env[name] = process.env[name];
  const execute = (file, args, timeout, input) => {
    const began = performance.now();
    const result = spawnSync(file, args, { cwd: directory, env, windowsHide: true, shell: false,
      encoding: "utf8", input, timeout, killSignal: "SIGKILL", maxBuffer: 128 * 1024 });
    return { exit: result.status, signal: result.signal, error: result.error?.code ?? null,
      wall_ms: performance.now() - began, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  try {
    report.compile = execute(compiler, ["/nologo", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", "/out:" + exe, source, stdioSource], 10000);
    if (report.compile.exit !== 0 || report.compile.error) throw Error("fixture_compile_failed");
    report.binary_sha256 = digest(exe);
    const input = stdioModes.includes(mode) ? `TokenGold-${randomUUID()}-测试🂡\n` : undefined;
    if (input !== undefined) report.synthetic_input = input;
    report.execution = execute(exe, [mode], 12000, input);
    // Keep original stdout and nonzero exits. No text salvage or inferred cleanup.
    try {
      const bytes = input === undefined ? report.execution.stdout : fs.readFileSync(path.join(directory, "stdio-receipt.json"), "utf8");
      if (Buffer.byteLength(bytes) > 128 * 1024) throw Error("receipt_too_large");
      report.receipt = JSON.parse(bytes);
    } catch { report.receipt = null; }
    report.verified = report.execution.exit === 0 && report.execution.error === null
      && verifyReceipt(report.receipt, mode) && digest(source) === report.source_sha256 && digest(stdioSource) === report.stdio_source_sha256
      && (input === undefined || verifyStdioOutput(report.receipt, mode, input, report.execution.stdout, report.execution.stderr));
  } finally {
    fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    console.log(JSON.stringify(report));
  }
  return report;
}

if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== "--run") {
    console.log(JSON.stringify({ status: "not_run", codex_processes: 0, model_calls: 0 }));
    process.exitCode = process.argv.length === 2 ? 0 : 2;
  } else {
    try { if (!run(process.argv[3]).verified) process.exitCode = 1; }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
module.exports = { verifyReceipt, verifyStdioOutput };
