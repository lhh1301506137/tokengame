"use strict";
// Reuses the existing Windows Job/receipt implementation. Only the CLI wire
// format differs: send one streaming user message, then EOF after its result.
const fs = require("node:fs"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { TextDecoder } = require("node:util");
const { buildClaudeRequest } = require("./claude-code-game-driver.cjs");
const { DRIVER_LIMITS, GAME_INSTRUCTIONS, sessionTestMessage, record, keys, driverError } = require("./game-ai-contract.cjs");
const { LOCAL_TEST_WINDOW_MS } = require("../shared/test-table-timing.cjs");
const { localAbsolute, requireDirectory, readRegular, readManagedHostPackage } = require("./managed-host-package.cjs");
const { createManagedTransport, verifyManagedReceipt } = require("./windows-managed-transport.cjs");

const STREAM_LINE_LIMIT = 256 * 1024;
const MANAGED_JOB_EXIT_CODE = 73;
const contains = (a, b) => { const rel = path.relative(a, b); return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`)); };
function streamArgs(request, config) {
  const args = request?.args;
  if (!Array.isArray(args)) throw driverError("driver_input_invalid");
  const mode = args.includes("--no-session-persistence") ? "ephemeral" : args.includes("--resume") ? "resume" : "start";
  const sessionFlag = mode === "resume" ? "--resume" : "--session-id";
  const sessionId = args[args.indexOf(sessionFlag) + 1];
  // Only two request families. Rebuild and match every argument below,
  // including the exact private prompt for this persistence mode.
  const diagnostic = args.at(-1) !== GAME_INSTRUCTIONS;
  if (typeof sessionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(sessionId)
    || typeof request.stdin !== "string" || (diagnostic && mode !== "ephemeral" && sessionTestMessage(request.stdin) === null)
    || Buffer.byteLength(request.stdin) > 50 * 1024) throw driverError("driver_input_invalid");
  const expected = buildClaudeRequest(config, sessionId, request.stdin, diagnostic, mode);
  if (!keys(request, Object.keys(expected)) || Object.keys(request).length !== Object.keys(expected).length
    || !Object.keys(expected).every(key => JSON.stringify(request[key]) === JSON.stringify(expected[key]))) {
    throw driverError("driver_input_invalid");
  }
  // 16 arguments fit the existing supervisor's unchanged limit. Equals-form
  // also preserves an explicitly empty --tools value without a shell.
  return { sessionId, args: ["--print", "--input-format=stream-json", "--output-format=stream-json", "--verbose",
    `--json-schema=${args[args.indexOf("--json-schema") + 1]}`, "--safe-mode", "--tools=", "--strict-mcp-config",
    '--mcp-config={"mcpServers":{}}', "--disable-slash-commands", "--no-chrome", "--permission-mode=dontAsk",
    "--permission-prompts=none", ...(mode === "ephemeral" ? ["--no-session-persistence"] : []),
    `${sessionFlag}=${sessionId}`, `--append-system-prompt=${args.at(-1)}`] };
}

function inspectClaudeHost(options) {
  try {
    if (process.platform !== "win32" || process.arch !== "x64") throw Error("unsupported");
    const config = Object.freeze({ executable: localAbsolute(options.executable), cwd: requireDirectory(options.cwd),
      packageDirectory: localAbsolute(options.packageDirectory), runRoot: localAbsolute(options.runRoot) });
    if (contains(config.packageDirectory, config.runRoot) || contains(config.runRoot, config.packageDirectory)) throw Error("overlap");
    requireDirectory(path.dirname(config.executable));
    const stat = fs.lstatSync(config.executable);
    if (path.extname(config.executable).toLowerCase() !== ".exe" || !stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error("executable");
    return { config, installed: readManagedHostPackage(config.packageDirectory) };
  } catch { throw driverError("driver_configuration_invalid"); }
}
function createClaudeCodeTransport(options, dependencies = {}) {
  if (!keys(options, ["executable", "cwd", "packageDirectory", "runRoot", "env", "testWindowMs"])
    || (options.testWindowMs !== undefined && options.testWindowMs !== LOCAL_TEST_WINDOW_MS)
    || !record(options.env) || !keys(dependencies, ["createTransport"])) throw driverError("driver_configuration_invalid");
  const { config, installed } = inspectClaudeHost(options);
  const env = Object.fromEntries(Object.entries(options.env).filter(([key]) => !key.toUpperCase().startsWith("TOKENGAME_")));
  const make = dependencies.createTransport ?? createManagedTransport;
  if (typeof make !== "function" || !Object.entries(env).every(([key, value]) => key && !/[=\0]/.test(key)
    && typeof value === "string" && !value.includes("\0"))) throw driverError("driver_configuration_invalid");
  let active = null, closed = false, cleanupOk = true, closePromise = null;
  const responseLimitMs = options.testWindowMs ?? DRIVER_LIMITS.responseMs;

  function checkCapacity() {
    let count;
    try {
      requireDirectory(config.runRoot, true);
      count = fs.readdirSync(config.runRoot).length;
    } catch { throw driverError("driver_host_failed"); }
    if (count >= 128) {
      throw Object.assign(driverError("driver_host_failed"), { host_code: "app_server_managed_capacity" });
    }
  }

  async function run(request, input = {}) {
    if (closed) throw driverError("driver_closed");
    if (active) throw driverError("driver_busy");
    if (!cleanupOk) throw driverError("driver_cleanup_unconfirmed");
    if (!keys(input, ["signal", "timeoutMs"]) || !(input.signal instanceof AbortSignal)
      || !Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > responseLimitMs) throw driverError("driver_input_invalid");
    if (input.signal.aborted) throw driverError("driver_cancelled");
    const wire = streamArgs(request, config);
    checkCapacity();
    let directory, managed;
    try {
      const current = readManagedHostPackage(config.packageDirectory);
      if (current.binary_sha256 !== installed.binary_sha256) throw Error("changed");
      directory = path.join(config.runRoot, `run-${randomUUID()}`);
      fs.mkdirSync(directory, { mode: 0o700 });
      managed = make({ supervisor: current.executable, executable: config.executable, cwd: config.cwd,
        proofDirectory: directory, args: wire.args, env });
    } catch { throw driverError("driver_host_failed"); }
    const operation = { done: null, child: null };
    active = operation;
    let child, terminal = null, errorCode = null, stderrBytes = 0, pending = "", timer;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const fail = (code, hostCode) => {
      if (!errorCode) {
        errorCode = driverError(code);
        if (hostCode) errorCode.host_code = hostCode;
      }
      try { child?.kill("SIGTERM"); } catch { cleanupOk = false; }
    };
    const abort = () => fail("driver_cancelled");
    const line = text => {
      if (errorCode) return;
      const size = Buffer.byteLength(text);
      if (size > STREAM_LINE_LIMIT) { fail("driver_response_invalid", "app_server_output_limit"); return; }
      if (!text.trim()) return;
      let value;
      try { value = JSON.parse(text); } catch { fail("driver_response_invalid"); return; }
      if (!record(value)) { fail("driver_response_invalid"); return; }
      if (value.type === "result") {
        if (size > request.maxOutputBytes) { fail("driver_response_invalid", "app_server_output_limit"); return; }
        if (terminal !== null) { fail("driver_response_invalid"); return; }
        terminal = text;
        // End only AFTER the terminal. Ending earlier gives the existing
        // supervisor an EOF cleanup request while the model is still running.
        child.stdin.end();
        clearTimeout(timer);
        timer = setTimeout(() => fail("driver_cleanup_unconfirmed"), 1800);
      }
    };
    try {
      child = managed.spawn(config.executable, wire.args, { cwd: config.cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      operation.child = child;
      child.stdout.on("data", chunk => {
        if (errorCode) return;
        // The supervisor bounds total stdout and stderr. Read each verbose frame
        // under the line limit and retain only the separately bounded result.
        try {
          pending += decoder.decode(chunk, { stream: true });
          let index;
          while ((index = pending.indexOf("\n")) !== -1) { const text = pending.slice(0, index); pending = pending.slice(index + 1); line(text); }
          if (Buffer.byteLength(pending) > STREAM_LINE_LIMIT) fail("driver_response_invalid", "app_server_output_limit");
        } catch { fail("driver_response_invalid"); }
      });
      child.stderr.on("data", chunk => {
        stderrBytes += Buffer.byteLength(chunk);
        if (stderrBytes > request.maxOutputBytes) fail("driver_response_invalid", "app_server_output_limit");
      });
      child.on("error", () => fail("driver_host_failed"));
      child.stdin.on("error", () => fail("driver_host_failed"));
      input.signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => fail("driver_response_timeout"), input.timeoutMs);
      operation.done = managed.active.done;
      child.stdin.write(JSON.stringify({ type: "user", session_id: wire.sessionId, parent_tool_use_id: null,
        message: { role: "user", content: request.stdin } }) + "\n");
      const stopped = await operation.done;
      try { pending += decoder.decode(); if (pending.trim()) line(pending); }
      catch { fail("driver_response_invalid"); }
      cleanupOk = cleanupOk && stopped.acknowledged === true;
      if (!cleanupOk) throw driverError("driver_cleanup_unconfirmed");
      const proof = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readRegular(path.join(directory, "managed-receipt.json"), 128 * 1024)));
      if (!verifyManagedReceipt(proof, stopped.run_id)) throw driverError("driver_cleanup_unconfirmed");
      if (errorCode) throw errorCode;
      if (!terminal || proof.reason !== "input_end") throw driverError("driver_response_invalid");
      // Only receipt of a complete result sends END. The supervisor may then
      // reap Claude while it is still doing CLI teardown past its EOF grace.
      const managedAfterResult = proof.root_exit_code === MANAGED_JOB_EXIT_CODE
        && proof.members_at_cleanup.includes(proof.root_pid);
      return Object.freeze({ exitCode: proof.root_exit_code, stdout: terminal, cleanup_ok: true,
        ...(managedAfterResult && { managedAfterResult: true }) });
    } catch (error) {
      if (error?.code === "driver_cleanup_unconfirmed") cleanupOk = false;
      if (operation.done) {
        fail(error?.driverError ? error.code : "driver_host_failed");
        const receipt = await operation.done;
        cleanupOk = cleanupOk && receipt.acknowledged === true;
      } else if (child) cleanupOk = false;
      if (!cleanupOk) throw driverError("driver_cleanup_unconfirmed");
      throw error?.driverError ? error : driverError("driver_host_failed");
    } finally {
      clearTimeout(timer); input.signal.removeEventListener("abort", abort);
      if (active === operation) active = null;
    }
  }
  function close() {
    if (closePromise) return closePromise;
    closed = true;
    const current = active;
    if (current?.child) current.child.kill("SIGTERM");
    closePromise = (async () => {
      if (current?.done) {
        let timer;
        try {
          const stopped = await Promise.race([current.done, new Promise(resolve => { timer = setTimeout(() => resolve(null), 1800); })]);
          cleanupOk = cleanupOk && stopped?.acknowledged === true;
        } catch { cleanupOk = false; }
        finally { clearTimeout(timer); }
      }
      return Object.freeze({ cleanup_ok: cleanupOk });
    })();
    return closePromise;
  }
  return Object.freeze({ kind: "managed_claude_cli", checkCapacity, run, close });
}
module.exports = { createClaudeCodeTransport, inspectClaudeHost, streamArgs };
