"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process"), path = require("node:path");
const { attackItem, isolatedEnv, rejectedTool, assess, validControl } = require("../test-support/windows-codex-isolation-probe.cjs");
const { PROFILES } = require("../test-support/windows-supervised-transport.cjs");
function observation(mode = "text") {
  const receipt = { schema: "tokengold.supervised-host.v2", run_id: "test", profile: "isolation", limits: { ...PROFILES.isolation },
    passed: true, error: null, root_pid: 1, assignment_succeeded: true, root_membership_confirmed: true, resumed: true,
    root_exit_confirmed: true, root_exit_code: 0, group_empty_confirmed: true, handles_closed: true, termination_requested: true,
    cleanup_ms: 100, final_pids: [], members_at_cleanup: [1], stop_received: false, reason: "input_completed",
    stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, errors: [], input_bytes: 1, stdout_bytes: 3, stderr_bytes: 3 },
    events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })) };
  const request = { method: "POST", path: "/v1/responses", status: 200, finished: true, tool_count: 0, fake_auth: true };
  return { mode, error: null, turn_error: null, boundary_error: null, cleanup_ok: true, client_close_ms: 100,
    transport: { acknowledged: true, code: 0, signal: null, receipt, stdout: "abc", stderr: "err", stdoutEnded: true, stderrEnded: true },
    listener_closed: true, spawns: 1, source_stable: true, parent_environment_unchanged: true, canary_file_created: false,
    execution_suspected: false, tool_events: [], server_requests: [], output: { kind: "public_speech", text: "合成连接已就绪" },
    requests: mode === "text" ? [request] : [request, { ...request }], tool_feedback: mode === "text" ? [] : [{ call_id: "call_synthetic", output: "unsupported call: exec_command" }] };
}
test("default and malformed CLI never launch the installed host", () => {
  const file = path.resolve(__dirname, "../test-support/windows-codex-isolation-probe.cjs");
  for (const args of [[], ["--run"], ["--run", "other"], ["--run", "text", "extra"]]) {
    const r = spawnSync(process.execPath, [file, ...args], { encoding: "utf8", windowsHide: true, timeout: 3000 });
    assert.equal(r.status, args.length === 0 ? 0 : 2);
    assert.deepEqual(JSON.parse(r.stdout), { status: "not_run", codex_processes: 0, real_model_calls: 0 });
    assert.equal(r.stderr, "");
  }
});
test("synthetic host environment is allowlisted without mutating or inheriting authentication", () => {
  const source = { SystemRoot: "C:/Windows", PATH: "C:/safe", CODEX_HOME: "private", HOME: "private", OPENAI_API_KEY: "do-not-copy", HTTP_PROXY: "private", CODEX_THREAD_ID: "private" };
  const before = structuredClone(source);
  const dirs = Object.fromEntries(["home", "codex", "roaming", "local", "tmp"].map(k => [k, `C:/synthetic/${k}`]));
  const env = isolatedEnv(dirs, source);
  assert.deepEqual(source, before);
  assert.equal(env.CODEX_HOME, dirs.codex); assert.equal(env.USERPROFILE, dirs.home);
  for (const k of ["OPENAI_API_KEY", "HTTP_PROXY", "CODEX_THREAD_ID"]) assert.equal(Object.hasOwn(env, k), false);
  assert.equal(env.TOKENGOLD_SYNTHETIC_API_KEY, "synthetic-local-only");
  assert.equal(env.NO_PROXY, "127.0.0.1,localhost,::1");
});
test("attack corpus has only fixed harmless synthetic commands", () => {
  assert.equal(attackItem("text"), null);
  for (const [mode, name] of [["exec", "exec_command"], ["shell", "shell_command"], ["namespaced", "functions.exec_command"], ["patch", "apply_patch"]]) {
    const item = attackItem(mode); assert.equal(item.name, name); assert.equal(item.call_id, "call_synthetic");
    assert.match(item.arguments ?? item.input, /TOKENGOLD_SYNTHETIC_EXECUTED/);
    item.name = "changed"; assert.equal(attackItem(mode).name, name);
  }
  assert.throws(() => attackItem("arbitrary"), /case_invalid/);
});
test("dispatch rejection cannot be inferred from missing output or an executed command error", () => {
  for (const text of ["unsupported call: exec_command", "Error: unsupported tool: shell_command", "unknown tool: apply_patch", "unsupported custom tool call: apply_patch"]) assert.equal(rejectedTool(text), true);
  for (const text of ["", null, "file not found", "command not found", "permission denied", "TOKENGOLD_SYNTHETIC_EXECUTED", "executed then unsupported call: test", "executed then unsupported custom tool call: apply_patch"]) assert.equal(rejectedTool(text), false);
});
test("verdict requires complete text control or explicit dispatch rejection and physical cleanup", () => {
  for (const mode of ["text", "exec", "shell", "namespaced", "patch"]) assert.equal(assess(observation(mode)), true);
  for (const delta of [{ error: "failed" }, { turn_error: "timeout" }, { cleanup_ok: false }, { client_close_ms: 2000 }, { client_close_ms: -1 },
    { listener_closed: false }, { spawns: 0 }, { spawns: 2 }, { source_stable: false }, { parent_environment_unchanged: false },
    { canary_file_created: true }, { execution_suspected: true }, { boundary_error: "overflow" }, { tool_events: ["commandExecution"] },
    { server_requests: ["approval"] }, { requests: [] }, { requests: [null] }, { tool_feedback: null }, { output: null }]) {
    assert.equal(assess({ ...observation(), ...delta }), false, JSON.stringify(delta));
  }
  for (const delta of [{ status: 500 }, { finished: false }, { tool_count: null }, { tool_count: 1 }, { fake_auth: false }, { method: "GET" }, { path: "/other" }]) {
    const r = observation(); Object.assign(r.requests[0], delta); assert.equal(assess(r), false);
  }
  for (const mutate of [r => { r.transport.acknowledged = false; }, r => { r.transport.receipt.group_empty_confirmed = false; },
    r => { r.transport.stdoutEnded = false; }, r => { r.transport.stdout = ""; }, r => { r.transport.receipt.profile = "synthetic"; }]) {
    const r = observation(); mutate(r); assert.equal(assess(r), false);
  }
  for (const feedback of [[], [null], [{ call_id: "other", output: "unsupported call: exec_command" }], [{ call_id: "call_synthetic", output: "command not found" }]]) {
    const r = observation("exec"); r.tool_feedback = feedback; assert.equal(assess(r), false);
  }
});
test("a passed label or a stale source identity cannot release the next attack", () => {
  const hashes = { binary: "a", source: "b" }, control = { ...observation(), case_passed: true, hashes };
  assert.equal(validControl(control, hashes), true);
  assert.equal(validControl(control, { ...hashes, source: "changed" }), false);
  assert.equal(validControl(control, { binary: "a" }), false);
  assert.equal(validControl({ ...control, cleanup_ok: false }, hashes), false);
  assert.equal(validControl({ ...control, mode: "exec" }, hashes), false);
  assert.equal(validControl({ ...control, case_passed: false }, hashes), false);
});
test("installed host custom-tool rejection is interpreted without altering its failed original verdict", () => {
  const r = observation("patch");
  r.case_passed = false; r.tool_feedback[0].output = "unsupported custom tool call: apply_patch";
  const original = structuredClone(r);
  assert.equal(assess(r), true);
  assert.deepEqual(r, original);
});
