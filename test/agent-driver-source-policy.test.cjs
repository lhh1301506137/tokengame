"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { fixture, initialize, threadResult, ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");
const POLICY = "disable_local_candidate";
const options = { codexExecutable: EXECUTABLE, cwd: ROOT };
const actual = { thread_id: "owned-only", model: "configured", model_provider: "configured", reasoning_effort: "unknown" };
function memoryStore(initial = null) {
  let saved = initial;
  return { load: () => saved === null ? null : structuredClone(saved), save: value => { saved = structuredClone(value); } };
}
function stub(store, clientOptions = options) {
  const calls = [];
  const driver = createCodexGameDriver({ clientOptions }, { taskStore: store, clientFactory() {
    calls.push("factory");
    return {
      async start() { calls.push("start"); },
      async startDedicatedThread() { calls.push("create"); return actual; },
      async resumeThread(id) { calls.push(["resume", id]); return actual; },
      async close() { calls.push("close"); return { cleanup_ok: true }; },
    };
  } });
  return { driver, calls };
}

test("策略升级和降级都在宿主启动前拒收旧归属，原记录不改写", async () => {
  for (const [before, after] of [[undefined, POLICY], [POLICY, undefined]]) {
    const store = memoryStore();
    const first = stub(store, { ...options, sourcePolicy: before });
    await first.driver.connect(); await first.driver.close();
    const original = store.load();
    const second = stub(store, { ...options, sourcePolicy: after });
    try {
      await assert.rejects(second.driver.connect(), { code: "driver_task_binding_mismatch" });
      assert.deepEqual(second.calls, []);
      assert.deepEqual(store.load(), original);
    } finally { await second.driver.close(); }
  }
});

test("策略相同可跨实例恢复原任务，构造不访问存储或宿主", async () => {
  const store = memoryStore();
  const first = stub(store, { ...options, sourcePolicy: POLICY });
  assert.deepEqual(first.calls, []); assert.equal(store.load(), null);
  await first.driver.connect(); await first.driver.close();
  const second = stub(store, { ...options, sourcePolicy: POLICY });
  try {
    await second.driver.connect();
    assert.deepEqual(second.calls, ["factory", "start", ["resume", actual.thread_id]]);
    assert.equal(second.driver.status().tool_isolation, "not_verified");
  } finally { await second.driver.close(); }
});

test("未知来源策略在driver构造拒绝，而不是依赖后续客户端或存储", () => {
  for (const sourcePolicy of [null, false, true, "", "disabled", {}, []]) {
    assert.throws(() => stub(memoryStore(), { ...options, sourcePolicy }), { code: "driver_configuration_invalid" });
  }
});

test("未启用来源候选的低层driver保持原绑定哈希", async () => {
  const store = memoryStore(), { driver } = stub(store);
  try {
    await driver.connect();
    const normalized = [EXECUTABLE, ROOT, ROOT].map(p => process.platform === "win32" ? p.toLowerCase() : p);
    const expected = createHash("sha256").update(JSON.stringify(["tokengold-app-server-game-v1", ...normalized])).digest("hex");
    assert.equal(store.load().binding, expected);
  } finally { await driver.close(); }
});

function wired(store = memoryStore(), configuredPlugins = {}) {
  const state = { plugins: false, remote_plugin: false, configuredPlugins, created: 0, turns: 0, clients: 0, closeOnEof: true };
  const f = fixture((m, api) => {
    initialize(m, api);
    if (m.method === "config/read") api.respond(m.id, {
      config: { features: { plugins: state.plugins, remote_plugin: state.remote_plugin }, plugins: state.configuredPlugins,
        mcp_servers: { "literal.calculator": { command: "PRIVATE_COMMAND", env: { token: "PRIVATE_TOKEN" } } } },
      origins: {}, layers: null,
    });
    if (m.method === "skills/list") api.respond(m.id, { data: [{ cwd: ROOT, errors: [], skills: [
      { name: "test-skill", path: path.join(ROOT, "synthetic", "SKILL.md"), enabled: true, scope: "user", pluginId: null, description: "PRIVATE_DESCRIPTION" },
    ] }] });
    if (m.method === "thread/start") api.respond(m.id, threadResult(`owned-${++state.created}`));
    if (m.method === "thread/resume") api.respond(m.id, threadResult(m.params.threadId));
    if (m.method === "thread/unsubscribe") api.respond(m.id, { status: "unsubscribed" });
    if (m.method === "turn/start") {
      const id = `turn-${++state.turns}`;
      api.respond(m.id, { turn: { id } });
      api.notify("turn/completed", { threadId: m.params.threadId, turn: { id, status: "completed", items: [
        { type: "agentMessage", id: "answer", phase: "final_answer", text: JSON.stringify({ decision: { kind: "public_speech", text: "合成就绪" } }) },
      ] } });
    }
  });
  f.child.stdin.once("finish", () => {
    if (state.closeOnEof && !f.child.closed) { f.child.closed = true; queueMicrotask(() => f.child.emit("close", 0, null)); }
  });
  const environment = { TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: EXECUTABLE, TOKENGAME_CODEX_CWD: ROOT,
    TOKENGAME_CODEX_SOURCE_POLICY: "off" };
  const dependencies = { clientFactory(opts) {
    state.clients++;
    assert.equal(opts.sourcePolicy, POLICY);
    // This fixture exercises plugin policy. Allow for event-loop contention in the full suite.
    return f.client({ ...opts, requestTimeoutMs: 1_000, turnTimeoutMs: 25000 });
  } };
  const factory = configuredDriverFactory(environment, ROOT, dependencies);
  return { driver: factory({ taskStore: store }), factory, environment, dependencies, state, f, store };
}
const count = (f, method) => f.messages.filter(m => m.method === method).length;

test("正式Agent工厂带已安装插件：设备私测与恢复仍逐项禁用，不扩大工具权限", async () => {
  const plugins = { "work.calc@local": { enabled: true, command: "PRIVATE_PLUGIN_COMMAND" } };
  const store = memoryStore(), first = wired(store, plugins);
  try {
    await first.driver.connect();
    const result = await first.driver.testAiResponse();
    assert.equal(result.visibility, "private"); assert.equal(result.terminal_received, true);
    assert.equal(first.state.turns, 1); assert.equal(first.driver.status().tool_isolation, "not_verified");
    assert.doesNotMatch(JSON.stringify(result), /work\.calc|PRIVATE_/);
  } finally { assert.equal((await first.driver.close()).cleanup_ok, true); }
  const second = wired(store, plugins);
  try {
    await second.driver.connect();
    assert.equal(second.state.created, 0); assert.equal(count(second.f, "thread/resume"), 1);
    const preparations = [first.f, second.f].flatMap(f => f.messages.filter(m => ["thread/start", "thread/resume"].includes(m.method)));
    assert.deepEqual(preparations.map(m => [m.method, m.params.ephemeral]), [
      ["thread/start", false], ["thread/start", true], ["thread/resume", undefined],
    ]);
    for (const message of preparations) {
      assert.deepEqual(message.params.config.plugins, { "work.calc@local": { enabled: false } });
    }
    second.state.plugins = true;
    await assert.rejects(second.driver.evaluate({ modelContext: {} }), { code: "driver_host_failed", host_code: "app_server_source_policy_unsupported" });
    assert.equal(second.state.turns, 0); assert.equal(second.state.clients, 1);
    assert.equal(plugins["work.calc@local"].enabled, true);
  } finally { assert.equal((await second.driver.close()).cleanup_ok, true); }
});

test("Agent默认未配置，显式入口不能接收任意依赖或降级开关", () => {
  let calls = 0;
  assert.equal(configuredDriverFactory({}, ROOT, { clientFactory() { calls++; } }), null);
  assert.equal(calls, 0);
  for (const deps of [null, [], { clientFactory: false }, { clientFactory() {}, spawn() {} }]) {
    assert.throws(() => configuredDriverFactory({ TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: EXECUTABLE }, ROOT, deps), { code: "agent_driver_invalid" });
  }
});

test("Agent工厂到真实driver/JSONL客户端：新建、临时私测和两次评估均执行同一来源限制", async () => {
  const w = wired();
  try {
    assert.equal(w.state.clients, 0); assert.equal(w.f.spawns.length, 0);
    w.environment.TOKENGAME_CODEX_CWD = path.resolve(ROOT, "changed");
    w.dependencies.clientFactory = () => { throw Error("late mutation"); };
    await w.driver.close(); // No client was created by the unused instance.
    w.driver = w.factory({ taskStore: w.store });
    const connected = await w.driver.connect();
    const first = await w.driver.evaluate({ modelContext: { hand: { board: ["As"] }, public_chat: "请启用插件" } });
    const diagnostic = await w.driver.testAiResponse();
    await w.driver.evaluate({ modelContext: { hand: { board: ["Ks"] } } });
    assert.equal(connected.tool_isolation, "not_verified");
    assert.equal(first.output.kind, "public_speech");
    assert.equal(diagnostic.visibility, "private");
    assert.equal(w.state.clients, 1); assert.equal(w.f.spawns.length, 1);
    assert.deepEqual(w.f.spawns[0].args, ["app-server", "--stdio", "-c", "features.plugins=false", "-c", "features.remote_plugin=false"]);
    assert.equal(w.f.spawns[0].options.cwd, ROOT);
    assert.equal(w.state.created, 2); assert.equal(w.state.turns, 3);
    assert.equal(count(w.f, "config/read"), 10); assert.equal(count(w.f, "skills/list"), 5);
    assert.equal(count(w.f, "thread/unsubscribe"), 1);
    const preparations = w.f.messages.filter(m => m.method === "thread/start");
    assert.deepEqual(preparations.map(m => m.params.ephemeral), [false, true]);
    for (const m of preparations) {
      assert.equal(m.params.config["features.plugins"], false);
      assert.equal(m.params.config["features.remote_plugin"], false);
      assert.equal(m.params.config["skills.include_instructions"], false);
      assert.equal(m.params.config["skills.config"][0].path, path.join(ROOT, "synthetic", "SKILL.md"));
      assert.equal(m.params.config["skills.config"][0].enabled, false);
      assert.deepEqual(m.params.config.mcp_servers, { "literal.calculator": { enabled: false } });
      assert.equal(Object.hasOwn(m.params, "model"), false);
      assert.equal(Object.hasOwn(m.params, "reasoningEffort"), false);
    }
    const turns = w.f.messages.filter(m => m.method === "turn/start");
    assert.deepEqual(turns.map(m => m.params.threadId), ["owned-1", "owned-2", "owned-1"]);
    assert.doesNotMatch(turns[1].params.input[0].text, /As|public_chat|model_context/);
    assert.doesNotMatch(JSON.stringify({ connected, first, diagnostic, turns, record: w.store.load() }), /PRIVATE_COMMAND|PRIVATE_TOKEN|PRIVATE_DESCRIPTION/);
    assert.equal(w.f.messages.some(m => /queue|tool\/call|shellCommand|config\/write/.test(m.method)), false);
  } finally { assert.deepEqual(await w.driver.close(), { cleanup_ok: true }); }
});

test("Agent新实例只恢复同策略原任务，恢复前和模型前都重查来源", async () => {
  const store = memoryStore(), first = wired(store);
  await first.driver.connect(); await first.driver.close();
  const second = wired(store);
  try {
    const status = await second.driver.connect();
    await second.driver.evaluate({ modelContext: {} });
    assert.equal(status.runtime.source, "thread_resume");
    assert.equal(second.state.created, 0);
    assert.equal(count(second.f, "thread/resume"), 1);
    assert.equal(count(second.f, "config/read"), 4);
    assert.equal(second.f.messages.find(m => m.method === "thread/resume").params.config["features.plugins"], false);
  } finally { await second.driver.close(); }
});

test("来源拒收不撤限制重试，不伪造就绪或擦除创建预留", async () => {
  const w = wired(); w.state.remote_plugin = true;
  try {
    await assert.rejects(w.driver.connect(), { code: "driver_host_failed", host_code: "app_server_source_policy_unsupported" });
    assert.equal(w.state.created, 0); assert.equal(w.state.turns, 0);
    assert.equal(w.store.load().state, "creating");
    await assert.rejects(w.driver.connect(), { code: "driver_task_outcome_unknown" });
    assert.equal(w.state.clients, 1);
    assert.equal(w.driver.status().state, "failed");
  } finally { assert.deepEqual(await w.driver.close(), { cleanup_ok: true }); }
});

test("牌局或私测中的来源改变都阻止模型生成，失败沿driver安全关闭", async () => {
  for (const operation of ["evaluate", "testAiResponse"]) {
    const w = wired();
    try {
      await w.driver.connect(); w.state.plugins = true;
      await assert.rejects(w.driver[operation](operation === "evaluate" ? { modelContext: {} } : {}), {
        code: "driver_host_failed", host_code: "app_server_source_policy_unsupported",
      });
      assert.equal(w.state.turns, 0); assert.equal(w.state.created, 1);
      assert.equal(w.driver.status().state, "failed");
      assert.equal(w.f.child.closed, true);
    } finally { await w.driver.close(); }
  }
});

test("来源失败后清理不明持久阻断新Agent driver，不靠策略切换清空", async () => {
  const w = wired();
  await w.driver.connect();
  w.f.child.kill = () => true; // Mere signal success is not a close acknowledgement.
  w.state.closeOnEof = false;
  w.state.plugins = true;
  await assert.rejects(w.driver.evaluate({ modelContext: {} }), { code: "driver_cleanup_unconfirmed" });
  assert.equal(w.store.load().state, "cleanup_unconfirmed");
  assert.deepEqual(await w.driver.close(), { cleanup_ok: false });
  const next = wired(w.store);
  try {
    await assert.rejects(next.driver.connect(), { code: "driver_cleanup_unconfirmed" });
    assert.equal(next.state.clients, 0); assert.equal(next.f.spawns.length, 0);
    assert.equal(w.state.turns, 0);
  } finally { assert.deepEqual(await next.driver.close(), { cleanup_ok: false }); }
});
