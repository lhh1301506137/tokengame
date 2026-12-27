"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { PassThrough } = require("node:stream");
const { rpcObserver, observeSpawn, rolloutState, assess, assessIdentity, main } = require("../test-support/empty-thread-diagnostic.cjs");
const { frame } = require("../src/host/windows-managed-transport.cjs");
const request = (observer, q) => observer.write(frame(2, Buffer.from(JSON.stringify(q) + "\n")));
const response = (observer, q) => observer.data(Buffer.from(JSON.stringify(q) + "\n"));
function success() {
  return { purpose: "empty_thread_diagnostic", case_passed: false, error: null, requests: 0, actual_codex: 2, real_model_calls: 0, cost_usd: 0,
    input_unchanged: true, sources_unchanged: true, parent_environment_unchanged: true, mcp_logs_empty: true, listener_closed: true, state_closed: true, task_unchanged: true,
    cases: [{ connected: true, cleanup_ok: true, receipt_valid: true, rpc: { complete: true, methods: ["initialize", "thread/start"], errors: [] } },
      { connected: false, cleanup_ok: true, receipt_valid: true, host_code: "app_server_request_rejected", rpc: { complete: true, methods: ["initialize", "thread/resume"], errors: [{ method: "thread/resume", category: "rollout_not_found" }] } }] };
}
test("passive parser handles fragmented frames and lines, preserving only correlated diagnostics", () => {
  const o = rpcObserver(), q = { id: 5, method: "thread/resume", params: { threadId: "owned-id", secret: "never_export" } };
  const bytes = frame(2, Buffer.from(JSON.stringify(q) + "\n"));
  for (const b of bytes) o.write(Buffer.from([b]));
  o.write(frame(1));
  const reply = Buffer.from(JSON.stringify({ id: 5, error: { code: -32600, message: "no rollout found for thread id owned-id" } }) + "\n");
  for (const b of reply) o.data(Buffer.from([b]));
  assert.equal(o.snapshot().complete, true); assert.deepEqual(o.snapshot().methods, ["thread/resume"]);
  assert.equal(o.snapshot().errors[0].category, "rollout_not_found"); assert.equal(o.snapshot().errors[0].rpc_code, -32600);
  assert.equal(JSON.stringify(o.snapshot()).includes("owned-id"), false); assert.equal(JSON.stringify(o.snapshot()).includes("never_export"), false);
  const other = rpcObserver(); request(other, q); response(other, { id: 5, error: { code: -32600, message: "no rollout found for thread id someone-else" } });
  assert.equal(other.snapshot().errors[0].category, "other_rpc_error");
});
test("observer failures and partial output cannot pass but never throw into the native process", () => {
  const o = rpcObserver(); assert.doesNotThrow(() => o.write(Buffer.from([99, 0, 0, 0, 0]))); assert.equal(o.snapshot().complete, false);
  const bad = rpcObserver(); assert.doesNotThrow(() => bad.data(Buffer.from("not-json\n"))); assert.equal(bad.snapshot().invalid, true);
  const partial = rpcObserver(); partial.data(Buffer.from("{")); assert.equal(partial.snapshot().complete, false);
  const pending = rpcObserver(); request(pending, { id: 1, method: "initialize" }); assert.equal(pending.snapshot().complete, false);
});
test("spawn observer forwards exact child, arguments, write result, callback and bytes", async () => {
  const child = { stdin: new PassThrough(), stdout: new PassThrough() }, seen = [], observed = [], args = ["native.exe", ["fixed"], { windowsHide: true }];
  const spawn = observeSpawn((...v) => { seen.push(v); return child; }, observed);
  assert.equal(spawn(...args), child); assert.deepEqual(seen, [args]);
  let forwarded; child.stdin.on("data", b => { forwarded = b; });
  const bytes = frame(2, Buffer.from('{"id":1,"method":"initialize"}\n'));
  await new Promise(resolve => { assert.equal(child.stdin.write(bytes, resolve), true); });
  assert.deepEqual(forwarded, bytes); child.stdout.write('{"id":1,"result":{}}\n');
  assert.equal(observed[0].snapshot().complete, true);
  child.stdin.destroy(); child.stdout.destroy();
});
test("rollout path evidence is confined to a synthetic root and records absent versus present", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tg-empty-rollout-")), file = path.join(root, "owned.jsonl");
  try {
    assert.equal(rolloutState({ id: "owned", path: file }, root), "absent");
    fs.writeFileSync(file, "synthetic", { flag: "wx" }); assert.equal(rolloutState({ id: "owned", path: file }, root), "present");
    assert.equal(rolloutState({ id: "other", path: path.resolve(root, "../outside.jsonl") }, root), "outside_fixture_rejected");
    assert.equal(rolloutState(null, root), "unknown");
  } finally { if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(root); }
});
test("diagnostic acceptance forbids hidden turns, substituted tasks, missing cleanup and fake integration success", () => {
  assert.equal(assess(success()), true); assert.equal(assess({ ...success(), case_passed: true }), false);
  for (const key of ["input_unchanged", "sources_unchanged", "parent_environment_unchanged", "mcp_logs_empty", "listener_closed", "state_closed", "task_unchanged"]) assert.equal(assess({ ...success(), [key]: false }), false, key);
  for (const key of ["requests", "actual_codex", "real_model_calls", "cost_usd"]) assert.equal(assess({ ...success(), [key]: 3 }), false, key);
  for (const key of ["cleanup_ok", "receipt_valid"]) { const r = success(); r.cases[1][key] = false; assert.equal(assess(r), false, key); }
  for (const method of ["turn/start", "thread/start", "thread/fork", "thread/inject_items"]) { const r = success(); r.cases[1].rpc.methods.push(method); assert.equal(assess(r), false, method); }
  const missing = success(); missing.cases[1].rpc.errors = []; assert.equal(assess(missing), false);
  const wrong = success(); wrong.cases[1].rpc.errors[0].method = "config/read"; assert.equal(assess(wrong), false);
  const incomplete = success(); incomplete.cases[1].rpc.complete = false; assert.equal(assess(incomplete), false);
  assert.equal(assess({ ...success(), cases: [] }), false);
});
test("default diagnostic entry has no actual host side effects", async () => {
  assert.deepEqual(await main([]), { exit: 0, status: "not_run" });
  assert.equal((await main(["--empty-resume", "bad"])).status, "not_run");
  assert.equal((await main(["--inspect-empty-host", "bad"])).status, "not_run");
});
test("host metadata keeps bounded correlated values, not raw initialize or arbitrary history fields", () => {
  const o = rpcObserver();
  response(o, { id: 9, result: { userAgent: "uncorrelated" } });
  assert.deepEqual(o.metadata(), { user_agent: "unknown", history_mode: "unknown" });
  request(o, { id: 1, method: "initialize" });
  response(o, { id: 1, result: { userAgent: "fixture/1.2.3", codexHome: "secret-path" } });
  request(o, { id: 2, method: "thread/start" });
  response(o, { id: 2, result: { thread: { id: "hidden", path: "hidden-path", historyMode: "legacy" } } });
  assert.deepEqual(o.metadata(), { user_agent: "fixture/1.2.3", history_mode: "legacy" });
  o.metadata().user_agent = "mutated";
  assert.equal(o.metadata().user_agent, "fixture/1.2.3");
  for (const bad of ["", "x".repeat(513), "line\nbreak", null]) {
    const a = rpcObserver(); request(a, { id: 1, method: "initialize" }); response(a, { id: 1, result: { userAgent: bad } });
    request(a, { id: 2, method: "thread/start" }); response(a, { id: 2, result: { thread: { historyMode: "private" } } });
    assert.deepEqual(a.metadata(), { user_agent: "unknown", history_mode: "unknown" });
  }
});
test("identity inspection cannot be confused with recovery or pass with missing isolation", () => {
  const r = success(); r.purpose = "empty_thread_host_identity"; r.actual_codex = 1; r.cases.length = 1;
  r.cases[0].rpc.methods = ["initialize", "initialized", "config/read", "skills/list", "config/read", "thread/start", "thread/name/set"];
  r.cases[0].host_metadata = { user_agent: "fixture/1.2.3", history_mode: "unknown" };
  assert.equal(assessIdentity(r), true); assert.equal(assess(r), false);
  for (const change of [q => q.cases[0].rpc.methods.push("thread/resume"), q => q.requests++,
    q => q.cases[0].receipt_valid = false, q => q.case_passed = true, q => q.input_unchanged = false,
    q => q.cases[0].host_metadata.user_agent = "unknown", q => q.cases.push(q.cases[0])]) {
    const q = structuredClone(r); change(q); assert.equal(assessIdentity(q), false);
  }
});
test("diagnostic Agent factory enforces the Windows transport boundary before any RPC", async t => {
  const { fixture, root } = require("../test-support/managed-package-fixture.cjs");
  const { createManagedClientFactory } = require("../src/host/managed-codex-client.cjs");
  const { configuredDriverFactory } = require("../src/run-agent.cjs");
  const pkg = fixture(t), work = root(t), runs = path.join(root(t), "runs"), observers = [];
  const env = { TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: path.join(work, "fake.exe").replaceAll("\\", "/"), TOKENGAME_CODEX_CWD: work.replaceAll("\\", "/"), TOKENGAME_CODEX_MANAGED_PACKAGE: pkg.dir.replaceAll("\\", "/") };
  let calls = 0;
  const clientFactory = createManagedClientFactory({ packageDirectory: pkg.dir, runRoot: runs, env }, { spawn: observeSpawn(() => { calls++; throw new Error("intentionally no native process"); }, observers) });
  const driver = configuredDriverFactory(env, work, { clientFactory })({ taskStore: { load: () => null, save: () => {} } });
  try {
    // The injected factory reaches the transport on both platforms. A POSIX
    // path must fail its drive-letter check before the Windows spawn hook.
    await assert.rejects(driver.connect(), { code: "driver_host_failed", host_code: "app_server_start_failed" });
    const attempts = fs.readdirSync(runs);
    assert.equal(attempts.length, 1);
    assert.match(attempts[0], /^run-[0-9a-f-]{36}$/);
    assert.equal(calls, process.platform === "win32" ? 1 : 0);
    assert.deepEqual(observers, []);
  }
  finally { assert.equal((await driver.close()).cleanup_ok, true); }
});
