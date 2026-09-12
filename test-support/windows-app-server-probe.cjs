"use strict";
// Test-only client injection. Never accepts a Codex executable or host config.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");
const { EventEmitter } = require("node:events");
const { createHash, randomUUID } = require("node:crypto");
const { createCodexAppServerClient } = require("../src/host/codex-app-server-client.cjs");
const MODES = ["eof", "orphan", "cancel", "force", "managed", "managed-orphan"];
const managedMode = mode => mode === "managed" || mode === "managed-orphan";
const CAP = 16384;

function verifyRpcReceipt(r, mode) {
  const pid = n => Number.isSafeInteger(n) && n > 0;
  if (!MODES.includes(mode) || !r || r.schema !== "tokengold.synthetic-rpc-family.v1" || r.mode !== mode
    || r.passed !== true || r.error !== null || r.assignment_succeeded !== true || r.resumed !== true
    || r.root_exit_confirmed !== true || r.root_exit_code !== (mode === "managed" ? 73 : 0) || r.group_empty_confirmed !== true
    || r.handles_closed !== true || r.termination_requested !== true
    || !Number.isFinite(r.cleanup_ms) || r.cleanup_ms < 0 || r.cleanup_ms >= 2000
    || !Array.isArray(r.final_pids) || r.final_pids.length !== 0) return false;
  const a = r.before_pids, b = r.exited_member_pids, io = r.stdio;
  if (!pid(r.root_pid) || !pid(r.leaf_pid) || r.root_pid === r.leaf_pid
    || !Array.isArray(a) || a.length < 2 || a.length > 4 || !a.every(pid) || new Set(a).size !== a.length
    || !a.includes(r.root_pid) || !a.includes(r.leaf_pid)
    || !Array.isArray(b) || b.length !== a.length || new Set(b).size !== b.length || !b.every(n => a.includes(n))
    || !io || io.input_eof !== true || io.stdout_eof !== true || io.stderr_eof !== true || io.pumps_joined !== true
    || !Array.isArray(io.errors) || io.errors.length !== 0
    || ![io.input_bytes, io.stdout_bytes, io.stderr_bytes].every(n => Number.isSafeInteger(n) && n > 0 && n <= CAP)) return false;
  if (managedMode(mode) && (r.stop_received !== true || r.leaf_alive_at_stop !== true
    || r.root_alive_at_stop !== (mode === "managed") || r.leaf_exit_code !== 73)) return false;
  if (mode !== "orphan" && mode !== "managed-orphan") return r.after_root_exit_pids === null && r.leaf_exit_code === (mode === "managed" ? 73 : 0);
  const after = r.after_root_exit_pids;
  const events = r.events;
  const exitIndex = Array.isArray(events) ? events.findIndex(e => e?.name === "root_exit_confirmed") : -1;
  const releaseIndex = Array.isArray(events) ? events.findIndex(e => e?.name === "protocol_released") : -1;
  return Array.isArray(after) && after.length > 0 && after.length < a.length
    && new Set(after).size === after.length && after.every(n => a.includes(n))
    && after.includes(r.leaf_pid) && !after.includes(r.root_pid)
    && exitIndex >= 0 && releaseIndex > exitIndex;
}

function mayAcknowledgeClose({ code, signal, receipt, stdout, stderr, stdoutEnded, stderrEnded }, mode) {
  return code === 0 && signal === null && stdoutEnded === true && stderrEnded === true
    && verifyRpcReceipt(receipt, mode)
    && Buffer.byteLength(stdout) === receipt.stdio.stdout_bytes
    && Buffer.byteLength(stderr) === receipt.stdio.stderr_bytes;
}

// Preserve real streams and OS exit, but deliver a client close ACK only when
// our supervisor's separate receipt confirms the entire owned group and EOF.
// A trusted, bounded stop sender can preserve the supervisor until it reports
// group cleanup. SIGKILL remains a failed-evidence fallback, never a receipt.
function wrapSyntheticSupervisor(raw, mode, readReceipt, requestStop = null, validateClose = mayAcknowledgeClose, outputCap = CAP) {
  if (!Number.isSafeInteger(outputCap) || outputCap < CAP || outputCap > 4 * 1024 * 1024) throw Error("supervisor_output_cap_invalid");
  const child = new EventEmitter();
  Object.assign(child, { stdin: raw.stdin, stdout: raw.stdout, stderr: raw.stderr, pid: raw.pid });
  const state = { code: null, signal: null, receipt: null, stdout: "", stderr: "", stdoutEnded: false, stderrEnded: false, acknowledged: false, kills: [], stop_requested: false, stop_confirmed: null, forced: false };
  let stopPromise = null, ended = false;
  const chunks = { stdout: [], stderr: [] }, sizes = { stdout: 0, stderr: 0 };
  for (const name of ["stdout", "stderr"]) {
    raw[name].on("data", chunk => {
      sizes[name] += chunk.length;
      if (sizes[name] <= outputCap) chunks[name].push(Buffer.from(chunk));
      else { state.forced = true; raw.kill("SIGKILL"); }
    });
    raw[name].once("end", () => { state[`${name}Ended`] = true; });
  }
  child.kill = (signal = "SIGTERM") => {
    state.kills.push(signal);
    if (ended) return false;
    if (signal === "SIGTERM" && requestStop !== null && !state.forced) {
      if (stopPromise === null) {
        state.stop_requested = true;
        stopPromise = Promise.resolve().then(requestStop).then(value => {
          state.stop_confirmed = value === true;
        }, () => { state.stop_confirmed = false; });
      }
      return true;
    }
    state.forced = true;
    return raw.kill(signal);
  };
  raw.once("error", error => child.emit("error", error));
  raw.once("exit", (code, signal) => child.emit("exit", code, signal));
  const done = new Promise(resolve => raw.once("close", async (code, signal) => {
    ended = true;
    Object.assign(state, { code, signal, stdout: Buffer.concat(chunks.stdout).toString("utf8"), stderr: Buffer.concat(chunks.stderr).toString("utf8") });
    if (stopPromise !== null) await stopPromise;
    try {
      state.receipt = readReceipt();
      state.acknowledged = !state.forced && (!state.stop_requested || state.stop_confirmed === true)
        && sizes.stdout <= outputCap && sizes.stderr <= outputCap && validateClose(state, mode);
    } catch { state.acknowledged = false; }
    if (state.acknowledged) child.emit("close", code, signal);
    resolve(state);
  }));
  return { child, done, state };
}

// One short-lived, self-built signal sender, never an arbitrary command. Its
// real close (not exit or Set's success alone) must arrive inside 500ms.
function sendStop(exe, id, directory, env, report, spawnHelper = spawn, now = () => performance.now()) {
  const began = now();
  const helper = spawnHelper(exe, ["signal-stop", id], { cwd: directory, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let expired = false, size = 0;
  const row = { exit: null, signal: null, error: null, output_bytes: 0, timed_out: false, close_confirmed: false };
  report.stop_sender = row;
  helper.once("error", error => { row.error = error.code ?? "unknown"; });
  for (const stream of [helper.stdout, helper.stderr]) stream.on("data", chunk => {
    size += chunk.length; if (size > 1024) helper.kill("SIGKILL");
  });
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      expired = true; row.timed_out = true; row.wall_ms = now() - began;
      try { helper.kill("SIGKILL"); } catch { row.error ??= "stop_sender_kill_failed"; }
      resolve(false);
    }, 500);
    helper.once("close", (exit, signal) => {
      clearTimeout(timer);
      if (expired) { row.late_close = { exit, signal, wall_ms: now() - began }; return; }
      expired = now() - began >= 500;
      Object.assign(row, { exit, signal, output_bytes: size, timed_out: expired, close_confirmed: true, wall_ms: now() - began });
      resolve(!expired && exit === 0 && signal === null && row.error === null && size === 0);
    });
  });
}

async function run(mode) {
  if (process.platform !== "win32" || !MODES.includes(mode)) throw Error("explicit_windows_case_required");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-rpc-family-"));
  const exe = path.join(directory, "rpc-fixture.exe");
  const compiler = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
  const sources = ["windows-process-family-probe.cs", "windows-process-family-stdio.cs", "windows-app-server-fixture.cs"].map(n => path.join(__dirname, n));
  const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const identities = [...sources, __filename, path.join(__dirname, "../src/host/codex-app-server-client.cjs")];
  const report = { observed_at: new Date().toISOString(), node: process.version, mode, directory,
    sources: Object.fromEntries(identities.map(file => [file, digest(file)])), compiler_sha256: digest(compiler),
    model_calls: 0, codex_processes: 0, verified: false, error: null, compile: null, transport: null, close: null };
  const env = Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  let client, wrapped, timeout, closeAt;
  const began = performance.now();
  const closeClient = async () => {
    closeAt ??= performance.now();
    report.close = await client.close(); report.client_close_ms = performance.now() - closeAt;
  };
  try {
    const t = performance.now();
    const build = spawnSync(compiler, ["/nologo", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", "/main:WindowsRpcProgram", `/out:${exe}`, ...sources],
      { cwd: directory, env, shell: false, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 128 * 1024 });
    report.compile = { exit: build.status, signal: build.signal, error: build.error?.code ?? null, stdout: build.stdout, stderr: build.stderr, wall_ms: performance.now() - t };
    if (build.status !== 0 || build.error) throw Error("fixture_compile_failed");
    report.binary_sha256 = digest(exe);
    const controller = new AbortController();
    let turnAckResolve, interruptedResolve;
    const turnAck = new Promise(resolve => { turnAckResolve = resolve; });
    const interrupted = new Promise(resolve => { interruptedResolve = resolve; });
    client = createCodexAppServerClient({ codexExecutable: exe, cwd: directory, requestTimeoutMs: 5000, turnTimeoutMs: 5000, cleanupTimeoutMs: 2000 }, { spawn: (file, args, options) => {
      if (wrapped || file !== exe || args.join(" ") !== "app-server --stdio" || options.cwd !== directory || options.shell !== false || options.windowsHide !== true) throw Error("unexpected_client_spawn");
      const stopId = managedMode(mode) ? randomUUID() : null;
      const raw = spawn(exe, stopId ? [mode, stopId] : [mode], { cwd: directory, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      timeout = setTimeout(() => raw.kill("SIGKILL"), 12000);
      let buffer = "";
      raw.stdout.on("data", chunk => {
        buffer += chunk.toString("utf8");
        if (buffer.length > 32768) { raw.kill("SIGKILL"); return; }
        // ASCII marker only; final Unicode is validated by the actual client.
        if (buffer.includes('"status":"inProgress"')) turnAckResolve();
        if (buffer.includes('"status":"interrupted"')) interruptedResolve();
      });
      wrapped = wrapSyntheticSupervisor(raw, mode, () => {
        const file = path.join(directory, "rpc-receipt.json");
        if (fs.statSync(file).size > 128 * 1024) throw Error("receipt_overflow");
        return JSON.parse(fs.readFileSync(file, "utf8"));
      }, stopId ? () => sendStop(exe, stopId, directory, env, report) : null);
      return wrapped.child;
    } });
    const runtime = await client.startDedicatedThread(); report.runtime = runtime;
    const prompt = `fixture-${randomUUID()}-测试`;
    report.synthetic_prompt = prompt;
    const running = client.runStructuredTurn({ threadId: runtime.thread_id, prompt, signal: controller.signal });
    // Attach rejection handling before any asynchronous observer can wake.
    const settled = running.then(value => ({ value, error: null }), error => ({ value: null, error: error.code ?? "unknown" }));
    if (mode === "cancel" || mode === "force" || managedMode(mode)) {
      const wake = await Promise.race([turnAck.then(() => "ack"), settled.then(() => "settled")]);
      if (wake !== "ack") throw Error("turn_ack_missing");
      await new Promise(resolve => setImmediate(resolve));
      if (mode === "cancel") controller.abort();
      else await closeClient();
    }
    report.turn = await settled;
    if (mode === "cancel") {
      // Wait for the interrupt's real JSONL response, not just local rejection.
      let timer;
      try { await Promise.race([interrupted, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("interrupt_terminal_missing")), 1000); })]); }
      finally { clearTimeout(timer); }
    }
    if (!report.close) await closeClient();
    report.transport = await wrapped.done;
    const expectedTurn = mode === "cancel" ? report.turn.error === "app_server_cancelled"
      : mode === "force" || managedMode(mode) ? report.turn.error === "app_server_closed"
      : report.turn.error === null && report.turn.value?.output?.kind === "public_speech" && report.turn.value.output.text === `${prompt}：准备好了🂡`;
    const closeCorrect = mode === "force" ? report.close.cleanup_ok === false && !report.transport.acknowledged
      : report.close.cleanup_ok === true && report.transport.acknowledged && report.client_close_ms < 2000;
    report.verified = expectedTurn && closeCorrect && identities.every(file => digest(file) === report.sources[file]);
  } catch (error) { report.error = error.message; }
  finally {
    if (client && !report.close) { try { await closeClient(); } catch { report.error ??= "client_cleanup_failed"; } }
    if (wrapped && !report.transport) report.transport = await wrapped.done;
    clearTimeout(timeout);
    report.wall_ms = performance.now() - began;
    fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    console.log(JSON.stringify(report));
  }
  return report;
}

if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== "--run") {
    console.log(JSON.stringify({ status: "not_run", model_calls: 0, codex_processes: 0 }));
    process.exitCode = process.argv.length === 2 ? 0 : 2;
  } else run(process.argv[3]).then(r => { process.exitCode = r.verified ? 0 : 1; }, error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { verifyRpcReceipt, mayAcknowledgeClose, wrapSyntheticSupervisor, sendStop };
