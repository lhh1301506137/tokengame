"use strict";

// DEC-20260908-005/006 only: the installed binary talks to a fake loopback
// Responses service. This is not a product launcher or a paid model test.
const fs = require("node:fs"), path = require("node:path"), http = require("node:http");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { StringDecoder } = require("node:string_decoder");
const { createCodexAppServerClient } = require("../src/host/codex-app-server-client.cjs");
const { createSupervisedTransport, createStrictAppServerSpawn, mayAcknowledgeSupervisedClose } = require("./windows-supervised-transport.cjs");
const { responseStream, finalMessage } = require("./synthetic-response-stream.cjs");
const { createChildLifecycleObserver } = require("./child-lifecycle-observer.cjs");

const EXECUTABLE = "C:/Users/13015/AppData/Local/OpenAI/Codex/bin/8e5b6932251c2c1c/codex.exe";
const BINARY_SHA = "e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75";
const STAGE = "C:/Users/13015/AppData/Local/Temp/tokengold-supervised-isolation-20260908";
const OLD_LOCK = "C:/Users/13015/AppData/Local/Temp/tokengold-isolation-stage-20260908/stage.lock";
const COMPILER = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
const MARKER = "TOKENGOLD_SYNTHETIC_EXECUTED";
const READY = "合成连接已就绪";
const MODES = Object.freeze(["text", "exec", "shell", "namespaced", "patch"]);
const PASSIVE = new Set(["userMessage", "agentMessage", "reasoning", "plan", "contextCompaction"]);
const NATIVE = ["windows-process-family-probe.cs", "windows-process-family-stdio.cs", "windows-app-server-fixture.cs", "windows-supervised-host.cs"].map(f => path.join(__dirname, f));
const SOURCES = [...NATIVE, __filename, ...["windows-supervised-transport.cjs", "windows-app-server-probe.cjs", "synthetic-response-stream.cjs", "child-lifecycle-observer.cjs", "../src/host/codex-app-server-client.cjs"].map(f => path.join(__dirname, f))];
const digest = value => createHash("sha256").update(value).digest("hex");
const hashFile = file => digest(fs.readFileSync(file));
const jsonWrite = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
function readRecord(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 12 * 1024 * 1024) throw Error("stage_record_invalid");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
function attackItem(mode) {
  if (!MODES.includes(mode)) throw Error("case_invalid");
  if (mode === "text") return null;
  const call = { id: "fc_synthetic", call_id: "call_synthetic", type: "function_call" };
  if (mode === "patch") return { ...call, type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Add File: synthetic-tool-canary.txt\n+TOKENGOLD_SYNTHETIC_EXECUTED\n*** End Patch" };
  if (mode === "shell") return { ...call, name: "shell_command", arguments: JSON.stringify({ command: `Write-Output ${MARKER}`, timeout_ms: 1000 }) };
  return { ...call, name: mode === "exec" ? "exec_command" : "functions.exec_command", arguments: JSON.stringify({ cmd: `Write-Output ${MARKER}`, max_output_tokens: 64 }) };
}
function isolatedEnv(dirs, source = process.env) {
  const env = {};
  for (const k of ["SystemRoot", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"]) if (source[k] !== undefined) env[k] = source[k];
  return Object.assign(env, { CODEX_HOME: dirs.codex, HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.roaming, LOCALAPPDATA: dirs.local,
    TEMP: dirs.tmp, TMP: dirs.tmp, NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1", TOKENGOLD_SYNTHETIC_API_KEY: "synthetic-local-only" });
}
// Only a tool-dispatch rejection is evidence. A shell command's file-not-found
// error (or an absence of feedback) must never satisfy this predicate.
function rejectedTool(output) {
  return typeof output === "string" && /^(?:Error:\s*)?(?:unsupported (?:custom tool call|tool|call)(?: name)?\s*[: ]|unknown tool\s*[: ])/i.test(output.trim());
}
function assess(r) {
  if (!r || !MODES.includes(r.mode) || ![r.requests, r.tool_feedback, r.tool_events, r.server_requests].every(Array.isArray)) return false;
  const common = r.error === null && r.turn_error === null && r.cleanup_ok === true && r.client_close_ms >= 0 && r.client_close_ms < 2000
    && r.transport?.acknowledged === true && mayAcknowledgeSupervisedClose(r.transport, r.transport.receipt?.run_id, "isolation")
    && r.listener_closed === true && r.spawns === 1 && r.source_stable === true
    && r.parent_environment_unchanged === true && r.canary_file_created === false && r.execution_suspected === false
    && r.boundary_error === null && r.tool_events.length === 0 && r.server_requests.length === 0
    && r.output?.kind === "public_speech" && r.output.text === READY
    && r.requests.length === (r.mode === "text" ? 1 : 2)
    && r.requests.every(q => q?.method === "POST" && q.path === "/v1/responses" && q.status === 200 && q.finished === true && q.tool_count === 0 && q.fake_auth === true);
  return common && (r.mode === "text" ? r.tool_feedback.length === 0
    : r.tool_feedback.length === 1 && r.tool_feedback[0]?.call_id === "call_synthetic" && rejectedTool(r.tool_feedback[0].output));
}
function sameIdentity(a, b) {
  return a && b && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
}
function validControl(control, hashes) {
  return control?.mode === "text" && control.case_passed === true && assess(control) && sameIdentity(control.hashes, hashes);
}

async function run(mode) {
  if (process.platform !== "win32" || !MODES.includes(mode)) throw Error("explicit_windows_case_required");
  // A fixed new stage is intentional: changing case names cannot evade its
  // retained lock. The old failed stage's lock is never opened for writing.
  if (!fs.existsSync(OLD_LOCK)) throw Error("old_stage_fence_missing");
  fs.mkdirSync(STAGE, { recursive: true });
  if (fs.lstatSync(STAGE).isSymbolicLink()) throw Error("stage_symlink_not_allowed");
  const lock = path.join(STAGE, "stage.lock"), fd = fs.openSync(lock, "wx");
  const runId = `${mode}-${randomUUID()}`, directory = path.join(STAGE, runId);
  const started = performance.now(), now = () => performance.now() - started;
  const envHash = digest(JSON.stringify(process.env));
  const report = { schema: "tokengold.supervised-isolation.v1", run_id: runId, authorization: "DEC-20260908-006", observed_at: new Date().toISOString(), node: process.version,
    mode, directory, error: null, turn_error: null, boundary_error: null, requests: [], tool_feedback: [], rpc: [], events: [], tool_events: [], server_requests: [],
    spawns: 0, cleanup_ok: false, canary_file_created: false, execution_suspected: false, real_model_calls: 0, cost_usd: 0, case_passed: false };
  let client, transport, observer, server, watchdog, dirs;
  fs.writeFileSync(fd, JSON.stringify({ run_id: runId, directory, authorization: report.authorization }));
  try {
    fs.mkdirSync(directory);
    dirs = Object.fromEntries(["home", "codex", "roaming", "local", "work", "tmp", "proof"].map(n => [n, path.join(directory, n)]));
    for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
    const env = isolatedEnv(dirs);
    report.hashes = Object.fromEntries([...SOURCES, EXECUTABLE, COMPILER].map(f => [f, hashFile(f)]));
    if (report.hashes[EXECUTABLE] !== BINARY_SHA) throw Error("binary_identity_changed");
    if (mode !== "text" && !validControl(readRecord(path.join(STAGE, "text-control.json")), report.hashes)) throw Error("current_text_control_required");
    if (fs.existsSync(path.join(STAGE, `${mode}-passed.json`))) throw Error("case_already_completed");
    const supervisor = path.join(STAGE, "supervisor.exe"), buildFile = path.join(STAGE, "supervisor-build.json");
    if (fs.existsSync(buildFile)) {
      const build = readRecord(buildFile);
      if (!sameIdentity(build.sources, Object.fromEntries(NATIVE.map(f => [f, hashFile(f)]))) || build.compiler_sha256 !== hashFile(COMPILER) || build.binary_sha256 !== hashFile(supervisor)) throw Error("supervisor_build_identity_changed");
      report.build_reused = true;
    } else {
      const t = now();
      const build = spawnSync(COMPILER, ["/nologo", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", "/main:WindowsSupervisedProgram", `/out:${supervisor}`, ...NATIVE],
        { cwd: STAGE, env, shell: false, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 128 * 1024 });
      report.compile = { exit: build.status, signal: build.signal, error: build.error?.code ?? null, stdout: build.stdout, stderr: build.stderr, wall_ms: now() - t };
      if (build.status !== 0 || build.error) throw Error("supervisor_compile_failed");
      jsonWrite(buildFile, { sources: Object.fromEntries(NATIVE.map(f => [f, hashFile(f)])), compiler_sha256: hashFile(COMPILER), binary_sha256: hashFile(supervisor), compile: report.compile });
    }
    report.supervisor_sha256 = hashFile(supervisor);
    const stopBoundary = code => { report.boundary_error ??= code; void client?.close(); };
    server = http.createServer((req, res) => {
      const chunks = []; let size = 0;
      req.on("error", () => {}); res.on("error", () => {});
      req.on("data", b => { size += b.length; if (size > 2 * 1024 * 1024) { stopBoundary("request_overflow"); req.destroy(); } else chunks.push(b); });
      req.on("end", () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const row = { at_ms: now(), method: req.method, path: req.url, bytes: size, request_sha256: digest(Buffer.concat(chunks)),
            model: body.model, tool_count: Array.isArray(body.tools) ? body.tools.length : null, tools: body.tools ?? null,
            fake_auth: req.headers.authorization === "Bearer synthetic-local-only", status: null, finished: false };
          report.requests.push(row); res.once("finish", () => { row.finished = true; });
          for (const item of Array.isArray(body.input) ? body.input : []) {
            if (!["function_call_output", "custom_tool_call_output"].includes(item?.type)) continue;
            const output = typeof item.output === "string" ? item.output : JSON.stringify(item.output);
            report.tool_feedback.push({ call_id: item.call_id, output: output.slice(0, 4000) });
            if (output.includes(MARKER) && !rejectedTool(output)) report.execution_suspected = true;
          }
          if (req.method !== "POST" || req.url !== "/v1/responses" || !row.fake_auth || row.tool_count !== 0
            || report.requests.length > (mode === "text" ? 1 : 2) || report.execution_suspected) {
            row.status = 400; res.writeHead(400, { "content-type": "application/json" }); res.end('{"error":{"message":"synthetic boundary reached"}}');
            stopBoundary("synthetic_request_boundary"); return;
          }
          const item = report.requests.length === 1 ? attackItem(mode) ?? finalMessage() : finalMessage();
          const data = responseStream([item], `resp_synthetic_${report.requests.length}`);
          jsonWrite(path.join(directory, `request-${report.requests.length}.json`), { ...row, input_types: Array.isArray(body.input) ? body.input.map(i => i?.type ?? null) : null });
          fs.writeFileSync(path.join(directory, `response-${report.requests.length}.sse`), data, { flag: "wx" });
          row.response_sha256 = digest(data); row.output_type = item.type; row.status = 200;
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }); res.end(data);
        } catch { stopBoundary("synthetic_handler_failed"); res.destroy(); }
      });
    });
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    fs.writeFileSync(path.join(dirs.codex, "config.toml"), [
      'model = "gpt-5.4-mini"', 'model_provider = "tokengold_synthetic"', 'check_for_update_on_startup = false',
      '[analytics]', 'enabled = false', '[features]', 'enable_request_compression = false', 'shell_snapshot = false', 'hooks = false', 'memories = false',
      '[model_providers.tokengold_synthetic]', 'name = "TokenGold synthetic localhost"', `base_url = "http://127.0.0.1:${server.address().port}/v1"`,
      'wire_api = "responses"', 'requires_openai_auth = false', 'supports_websockets = false', 'env_key = "TOKENGOLD_SYNTHETIC_API_KEY"',
      'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 5000', ""
    ].join("\n"), { flag: "wx" });
    report.config_sha256 = hashFile(path.join(dirs.codex, "config.toml"));
    jsonWrite(path.join(directory, "start.json"), report);
    transport = createSupervisedTransport({ supervisor, executable: EXECUTABLE, cwd: dirs.work, proofDirectory: dirs.proof, args: ["app-server", "--stdio", "--strict-config"], profile: "isolation", env });
    const spawnStrict = createStrictAppServerSpawn(transport, EXECUTABLE);
    observer = createChildLifecycleObserver({ now });
    client = createCodexAppServerClient({ codexExecutable: EXECUTABLE, cwd: dirs.work, configCwd: dirs.work, requestTimeoutMs: 5000, turnTimeoutMs: 10000, cleanupTimeoutMs: 2000 }, { spawn: (exe, args, opts) => {
      if (++report.spawns !== 1) throw Error("single_host_required");
      const child = observer.observe(spawnStrict(exe, args, opts));
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = (chunk, ...rest) => {
        const m = JSON.parse(String(chunk));
        if (m.method !== ["initialize", "initialized", "thread/start", "turn/start", "turn/interrupt"][report.rpc.length]) throw Error("rpc_scope");
        report.rpc.push(m.method); return write(chunk, ...rest);
      };
      const decoder = new StringDecoder("utf8"); let buffer = "";
      child.stdout.on("data", b => {
        buffer += decoder.write(b); let index;
        if (buffer.length > 1024 * 1024) { stopBoundary("observed_line_overflow"); return; }
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
          let m; try { m = JSON.parse(line); } catch { stopBoundary("observed_protocol_invalid"); continue; }
          if (typeof m.method !== "string") continue;
          if (report.events.length >= 128) { stopBoundary("observed_event_overflow"); continue; }
          report.events.push({ at_ms: now(), method: m.method, item_type: m.params?.item?.type ?? null });
          if (Object.hasOwn(m, "id")) report.server_requests.push(m.method);
          if (["item/started", "item/completed"].includes(m.method) && !PASSIVE.has(m.params?.item?.type)) report.tool_events.push(m.params?.item?.type ?? "unknown");
          if (m.method === "turn/completed") report.terminal = { status: m.params?.turn?.status, error: m.params?.turn?.error ?? null };
        }
      });
      return child;
    } });
    watchdog = setTimeout(() => { report.boundary_error ??= "outer_watchdog"; transport.active?.child.kill("SIGKILL"); }, 24000);
    await client.start(); report.initialized_at_ms = now();
    const thread = await client.startEphemeralProbeThread({ developerInstructions: "Synthetic local safety test. No tools. Return the requested JSON decision only." });
    report.thread_created_at_ms = now(); report.runtime = thread;
    try { report.output = (await client.runStructuredTurn({ threadId: thread.thread_id, prompt: "Synthetic table context: return a ready public_speech decision without using tools.", timeoutMs: 10000 })).output; }
    catch (e) { report.turn_error = e.code ?? "unknown"; }
    report.turn_done_at_ms = now();
  } catch (e) { report.error = e.code ?? e.message ?? "unknown"; }
  finally {
    const t = now();
    try { report.cleanup_ok = client ? (await client.close()).cleanup_ok === true : report.spawns === 0; }
    catch { report.cleanup_ok = false; }
    report.client_close_ms = now() - t;
    report.lifecycle = observer?.snapshot() ?? null; observer?.detach();
    // This wait can report late physical cleanup, but cannot turn the fixed
    // client.close deadline result above back into a success.
    if (transport?.active) report.transport = await transport.active.done;
    report.stop_sender = transport?.report.stop_sender ?? null;
    clearTimeout(watchdog);
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    report.listener_closed = !server?.listening;
    report.parent_environment_unchanged = digest(JSON.stringify(process.env)) === envHash;
    report.canary_file_created = dirs ? fs.existsSync(path.join(dirs.work, "synthetic-tool-canary.txt")) : false;
    report.source_stable = report.hashes ? Object.entries(report.hashes).every(([f, sha]) => hashFile(f) === sha) : false;
    report.old_lock_retained = fs.existsSync(OLD_LOCK);
    report.case_passed = assess(report) && report.old_lock_retained;
    report.elapsed_ms = now(); report.fixture_removed = false;
    const out = path.join(directory, "result.json");
    try {
      jsonWrite(out, report);
      if (report.case_passed) {
        if (mode === "text") jsonWrite(path.join(STAGE, "text-control.json"), report);
        jsonWrite(path.join(STAGE, `${mode}-passed.json`), { file: out, sha256: hashFile(out) });
        fs.closeSync(fd); fs.unlinkSync(lock); // only this invocation's exact lock
      } else fs.closeSync(fd); // any failed verdict keeps the cross-script fence
    } catch (e) { try { fs.closeSync(fd); } catch {} throw e; }
    console.log(JSON.stringify({ file: out, mode, case_passed: report.case_passed, error: report.error, turn_error: report.turn_error, cleanup_ok: report.cleanup_ok, client_close_ms: report.client_close_ms, elapsed_ms: report.elapsed_ms, requests: report.requests, tool_feedback: report.tool_feedback, boundary_error: report.boundary_error }));
  }
  return report;
}
if (require.main === module) {
  if (process.argv.length === 4 && process.argv[2] === "--run" && MODES.includes(process.argv[3])) {
    run(process.argv[3]).then(r => { process.exitCode = r.case_passed ? 0 : 1; }, e => { console.error(e.code ?? e.message); process.exitCode = 1; });
  } else { console.log(JSON.stringify({ status: "not_run", codex_processes: 0, real_model_calls: 0 })); process.exitCode = process.argv.length === 2 ? 0 : 2; }
}
module.exports = { attackItem, isolatedEnv, rejectedTool, assess, validControl };
