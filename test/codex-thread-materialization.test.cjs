"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { fixture, initialize, threadResult, ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");
const flush = () => new Promise(resolve => setImmediate(resolve));
const { assessMaterialized, main } = require("../test-support/empty-thread-diagnostic.cjs");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { DeviceState } = require("../src/agent/device-state.cjs");
function store() {
  let saved = null;
  return { load: () => structuredClone(saved), save: v => { saved = structuredClone(v); } };
}
test("new dedicated materialization selects legacy before the host chooses its default", async () => {
  const f = fixture((q, api) => {
    if (q.method === "thread/read") { api.reject(q.id); return; }
    initialize(q, api);
    if (q.method === "thread/start") {
      const result = threadResult("new-game"); result.thread.historyMode = q.params.historyMode ?? "paginated";
      api.respond(q.id, result);
    }
  }), client = f.client();
  try {
    const connected = client.startDedicatedThread({ materialize: true }); connected.catch(() => {});
    await flush();
    assert.equal(f.messages.find(q => q.method === "thread/start").params.historyMode, "legacy");
    await connected;
    assert.deepEqual(f.messages.map(q => q.method), ["initialize", "initialized", "thread/start", "thread/name/set"]);
  } finally { await client.close(); }
});
const nameAck = () => ({});
function wire(taskStore, nameReply = (q, api) => api.respond(q.id, nameAck()), durable = new Set()) {
  const f = fixture((q, api) => {
    if (q.method === "thread/name/set") { nameReply(q, api, durable); return; }
    initialize(q, api);
    if (q.method === "thread/start") api.respond(q.id, threadResult("new-game"));
    if (q.method === "thread/resume") {
      if (durable.has(q.params.threadId)) api.respond(q.id, threadResult(q.params.threadId));
      else api.reject(q.id);
    }
  });
  const driver = createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT } }, {
    taskStore, clientFactory: () => f.client(),
  });
  return { f, driver };
}

test("new driver waits for legacy naming before owned; zero-turn reconnect resumes the same durable ID", async () => {
  const saved = store(), durable = new Set();
  let acknowledge;
  const a = wire(saved, (q, api) => {
    assert.deepEqual(q.params, { threadId: "new-game", name: "TokenGold 游戏助手" });
    acknowledge = () => { durable.add(q.params.threadId); api.respond(q.id, nameAck()); };
  }, durable);
  let completed = false;
  const connected = a.driver.connect().then(r => { completed = true; return r; });
  try {
    await flush();
    assert.equal(typeof acknowledge, "function");
    assert.equal(saved.load().state, "creating");
    assert.equal(completed, false);
    acknowledge();
    assert.equal((await connected).state, "ready");
    assert.equal(saved.load().state, "owned");
    assert.equal(a.f.messages.filter(q => q.method === "turn/start").length, 0);
    assert.deepEqual(a.f.messages.map(q => q.method), ["initialize", "initialized", "thread/start", "thread/name/set"]);
  } finally { await a.driver.close(); await connected.catch(() => {}); }
  const original = saved.load(), b = wire(saved, () => assert.fail("resume must not rename or materialize"), durable);
  try {
    assert.equal((await b.driver.connect()).state, "ready");
    assert.deepEqual(saved.load(), original);
    assert.deepEqual(b.f.messages.map(q => q.method), ["initialize", "initialized", "thread/resume"]);
  } finally { await b.driver.close(); }
});

test("naming rejection or invalid ACK retain creating without replacement or model turn", async () => {
  for (const bad of ["reject", null, [], false, "ok", { ok: true }, { thread: { id: "new-game" } }]) {
    const saved = store(), a = wire(saved, (q, api) => bad === "reject" ? api.reject(q.id) : api.respond(q.id, bad));
    try {
      await assert.rejects(a.driver.connect(), { code: "driver_host_failed" });
      assert.equal(saved.load().state, "creating");
      assert.equal(a.driver.status().state, "failed");
      assert.equal(a.f.messages.filter(q => q.method === "turn/start").length, 0);
      await assert.rejects(a.driver.connect(), { code: "driver_task_outcome_unknown" });
      assert.equal(a.f.spawns.length, 1);
    } finally { await a.driver.close(); }
    const b = wire(saved);
    try {
      await assert.rejects(b.driver.connect(), { code: "driver_task_outcome_unknown" });
      assert.equal(b.f.spawns.length, 0);
    } finally { await b.driver.close(); }
  }
});

test("materialization is a fixed opt-in for dedicated starts, never ephemeral, resume, or arbitrary names", async () => {
  const f = fixture((q, api) => {
    initialize(q, api);
    if (["thread/start", "thread/resume"].includes(q.method)) api.respond(q.id, threadResult("original"));
  }), client = f.client();
  try {
    for (const input of [{ materialize: false }, { materialize: "true" }, { name: "custom" }, { historyMode: "legacy" }]) {
      await assert.rejects(client.startDedicatedThread(input), { code: "app_server_invalid_request" });
    }
    await assert.rejects(client.startEphemeralProbeThread({ materialize: true }), { code: "app_server_invalid_request" });
    await assert.rejects(client.resumeThread("original", { materialize: true }), { code: "app_server_invalid_request" });
    assert.equal(f.spawns.length, 0);
    await client.startDedicatedThread();
    await client.startEphemeralProbeThread();
    await client.resumeThread("original");
    assert.equal(f.messages.filter(q => q.method === "thread/name/set").length, 0);
    assert.equal(f.messages.filter(q => q.method === "turn/start").length, 0);
    for (const q of f.messages.filter(q => q.method.startsWith("thread/"))) assert.equal(Object.hasOwn(q.params, "historyMode"), false);
  } finally { await client.close(); }
});

test("tool activity in the naming ACK batch cannot produce ready or owned", async () => {
  const saved = store(), a = wire(saved, (q, api) => api.raw([
    JSON.stringify({ id: q.id, result: nameAck() }),
    JSON.stringify({ method: "item/started", params: { threadId: "new-game", turnId: "unexpected", item: { id: "x", type: "commandExecution" } } }),
    "",
  ].join("\n")));
  try {
    await assert.rejects(a.driver.connect(), { code: "driver_host_failed", host_code: "app_server_tool_activity_detected" });
    assert.equal(saved.load().state, "creating");
    assert.equal(a.f.messages.filter(q => q.method === "turn/start").length, 0);
  } finally { await a.driver.close(); }
});

test("cancelling while naming is pending does not save owned or retry", async () => {
  const saved = store(); let seen = false;
  const a = wire(saved, () => { seen = true; }), controller = new AbortController();
  const connected = a.driver.connect({ signal: controller.signal });
  const rejected = assert.rejects(connected, { code: "driver_cancelled" });
  rejected.catch(() => {});
  try {
    await flush(); assert.equal(seen, true); controller.abort(); await rejected;
    assert.equal(saved.load().state, "creating");
    assert.equal(a.f.spawns.length, 1);
    assert.equal(a.f.messages.filter(q => q.method === "turn/start").length, 0);
  } finally { controller.abort(); await a.driver.close(); await rejected; }
});

test("materialization evidence requires an actual file, two clean connections and only exact zero-turn RPCs", () => {
  const r = { purpose: "empty_thread_materialization", case_passed: false, error: null,
    requests: 0, actual_codex: 2, real_model_calls: 0, cost_usd: 0,
    input_unchanged: true, sources_unchanged: true, parent_environment_unchanged: true,
    mcp_logs_empty: true, listener_closed: true, state_closed: true, task_unchanged: true,
    cases: [
      { connected: true, rollout_after_close: "present", host_metadata: { history_mode: "legacy" }, cleanup_ok: true, receipt_valid: true, rpc: { complete: true,
        methods: ["initialize", "initialized", "config/read", "skills/list", "config/read", "thread/start", "thread/name/set"], errors: [] } },
      { connected: true, cleanup_ok: true, receipt_valid: true, rpc: { complete: true,
        methods: ["initialize", "initialized", "config/read", "skills/list", "config/read", "thread/resume"], errors: [] } },
    ] };
  assert.equal(assessMaterialized(r), true);
  for (const alter of [
    q => { q.cases[0].rollout_after_close = "absent"; },
    q => { q.cases[0].host_metadata.history_mode = "paginated"; },
    q => { delete q.cases[0].host_metadata; },
    q => { q.cases[1].connected = false; q.cases[1].host_code = "app_server_request_rejected"; q.cases[1].rpc.errors = [{ method: "thread/resume" }]; },
    q => { q.cases[0].rpc.methods.pop(); },
    q => { q.cases[0].rpc.methods.push("turn/start"); },
    q => { q.cases[1].rpc.methods.push("thread/start"); },
    q => { q.task_unchanged = false; },
    q => { q.cases[1].receipt_valid = false; },
    q => { q.requests = 1; },
    q => { q.purpose = "empty_thread_diagnostic"; },
  ]) { const changed = structuredClone(r); alter(changed); assert.equal(assessMaterialized(changed), false); }
});

test("materialization native entry rejects use outside its fixed isolated guest", async () => {
  assert.deepEqual(await main([]), { exit: 0, status: "not_run" });
  assert.deepEqual(await main(["--materialized-resume", "not-a-run"]), { exit: 2, status: "not_run" });
});

test("unsupported start history modes and nonpersistent tasks fail before a naming request", async () => {
  for (const alteration of [q => { q.thread.historyMode = "paginated"; }, q => { delete q.thread.historyMode; },
    q => { q.thread.ephemeral = true; }, q => { delete q.thread.ephemeral; }]) {
    const result = threadResult("new-game"); alteration(result);
    const f = fixture((q, api) => { initialize(q, api); if (q.method === "thread/start") api.respond(q.id, result); });
    const client = f.client();
    try {
      await assert.rejects(client.startDedicatedThread({ materialize: true }), { code: "app_server_thread_response_invalid" });
      assert.deepEqual(f.messages.map(q => q.method), ["initialize", "initialized", "thread/start"]);
    } finally { await client.close(); }
  }
});

test("device and seat stores persist only after checked naming ACK and reopen the same task", async t => {
  for (const scope of ["device", "seat"]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-read-store-")), states = [], drivers = [];
    t.after(async () => {
      for (const d of drivers) await d.close();
      for (const s of states) s.close();
      assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
      assert.match(path.basename(directory), /^tokengold-read-store-/);
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const connection = { origin: "https://table.example", token: "a".repeat(40) };
    const open = () => {
      const state = new DeviceState(directory); state.open(); states.push(state);
      return { state, taskStore: scope === "device" ? { load: () => state.readGameTask(), save: v => state.saveGameTask(v) } : state.seatGameTaskStore(connection) };
    };
    const first = open(), durable = new Set(); let acknowledge;
    const a = wire(first.taskStore, (q, api) => { acknowledge = () => { durable.add(q.params.threadId); api.respond(q.id, nameAck()); }; }, durable);
    drivers.push(a.driver); const pending = a.driver.connect();
    try {
      await flush(); assert.equal(first.taskStore.load().state, "creating"); acknowledge(); await pending;
      assert.equal(first.taskStore.load().state, "owned");
      const original = first.taskStore.load(); await a.driver.close(); first.state.close();
      const second = open(), b = wire(second.taskStore, () => assert.fail("must resume only"), durable); drivers.push(b.driver);
      await b.driver.connect(); assert.deepEqual(second.taskStore.load(), original);
      assert.deepEqual(b.f.messages.map(q => q.method), ["initialize", "initialized", "thread/resume"]);
      if (scope === "seat") assert.equal(second.state.seatGameTaskStore({ ...connection, token: "b".repeat(40) }).load(), null);
    } finally { await a.driver.close(); await pending.catch(() => {}); }
  }
});
