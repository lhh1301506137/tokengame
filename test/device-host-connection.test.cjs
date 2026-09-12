"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const { LocalAgent } = require("../src/agent/server.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { AGENT_LIMITS } = require("../src/shared/agent-protocol.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { fixture: appServer, initialize, threadResult, ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");

const ORIGIN = "https://device.example";
const TOKEN = "PRIVATE_DEVICE_TEST_SEAT_" + "a".repeat(32);
const deferred = () => Promise.withResolvers();
const flush = () => new Promise((resolve) => setImmediate(resolve));
const privateResult = () => ({ status: "completed", visibility: "private", text: "准备好了，开始吧。",
  test_id: randomUUID(), response_elapsed_ms: 12,
  runtime: { host: "codex_app_server", model: "fake", model_provider: "fake", reasoning_effort: "high", source: "fake" } });
const fakeDriver = (overrides = {}) => ({ async connect() {}, async evaluate() { throw new Error("device evaluation forbidden"); },
  status: () => ({ state: "ready" }), async testAiResponse() { return privateResult(); },
  async close() { return { cleanup_ok: true }; }, ...overrides });
const fakeRunner = (overrides = {}) => ({ start() {}, status: () => ({ busy: false }),
  async stop() { return { cleanup_ok: true }; }, ...overrides });

test("managed pre-spawn diagnoses survive HTTP, while unknown cleanup keeps precedence", async t => {
  for (const [hostCode, agentCode, cleanup] of [
    ["app_server_managed_capacity", "agent_managed_capacity", true],
    ["app_server_managed_package_unavailable", "agent_managed_package_unavailable", true],
    ["app_server_managed_capacity", "agent_cleanup_failed", false],
    ["arbitrary-private-value", "agent_driver_failed", true],
  ]) {
    const failure = Object.assign(new Error("PRIVATE_PATH_OR_MODEL_TEXT"), { driverError: true, code: "driver_host_failed", host_code: hostCode });
    const f = await fixture(t, { driverFactory: () => fakeDriver({ async connect() { throw failure; }, async close() { return { cleanup_ok: cleanup }; } }) });
    const grant = await f.authorize(); const result = await f.op(grant, "host.connect");
    assert.equal(result.body.code, agentCode); assert.equal(JSON.stringify(result.body).includes("PRIVATE"), false);
    if (cleanup) { const activated = await f.activate(grant); assert.equal(activated.body.code, agentCode); }
  }
});

async function fixture(t, dependencies = {}) {
  const { beforeCleanup = () => {}, ...agentDependencies } = dependencies;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-device-host-"));
  let now = Date.now(), fetches = 0, runners = 0;
  const drivers = [];
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 }, {
    now: () => now,
    fetchImpl: async () => { fetches++; return new Response('{"ok":true,"binding":"active"}'); },
    driverFactory: () => { const driver = fakeDriver(); drivers.push(driver); return driver; },
    runnerFactory: () => { runners++; return fakeRunner(); }, ...agentDependencies,
  });
  await agent.start();
  t.after(async () => {
    // Release synthetic gates before stop, including after a failed assertion.
    // A later t.after hook is too late when this hook already awaits the gate.
    beforeCleanup();
    await agent.stop();
    // Only this fixture's newly-created private temporary directory is removed.
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function send(route, body, grant, method = "POST") {
    const r = await fetch(agent.origin + route, { method, headers: {
      "content-type": "application/json", "x-tokengold-agent-protocol": "1", Origin: grant?.origin ?? ORIGIN,
      ...(grant?.auth ? { Authorization: grant.auth } : {}),
    }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  }
  async function authorize(origin = ORIGIN) {
    const verifier = randomBytes(32).toString("base64url");
    agent.device.approve(origin);
    const pair = await send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1", request_id: randomUUID(),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), challenge_method: "S256" }, { origin });
    assert.equal(pair.status, 200);
    const r = await send(`/v1/pairings/${pair.body.pairing_id}/complete`, {
      schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: verifier,
    }, { origin });
    assert.equal(r.status, 200);
    return { origin, auth: `TokenGold ${r.body.grant_id}.${verifier}`, value: agent.grants.get(r.body.grant_id) };
  }
  async function request(grant, operation, extra = {}) {
    const c = await send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1", request_id: randomUUID(), operation }, grant);
    assert.equal(c.status, 200, JSON.stringify(c.body));
    return { schema: `tokengold.agent.${operation}.v1`, operation_id: randomUUID(),
      challenge_id: c.body.challenge_id, nonce: c.body.nonce, ...extra };
  }
  const routes = { "host.connect": "/v1/host/connect", "ai.test": "/v1/ai/test", "seat.activate": "/v1/seats/activate",
    "seat.revoke": "/v1/seats/revoke", "origin.disconnect": "/v1/origin/disconnect" };
  const op = async (grant, operation, extra) => send(routes[operation], await request(grant, operation, extra), grant);
  const status = (grant) => send("/v1/status", { schema: "tokengold.agent.status.request.v1", request_id: randomUUID() }, grant);
  const activate = (grant) => op(grant, "seat.activate", { connection: {
    schema: "tokengame.model-connection.v1", table_origin: grant.origin, model_token: TOKEN,
  } });
  return { agent, directory, drivers, send, authorize, request, op, status, activate,
    counts: () => ({ fetches, runners }), advance: (ms) => { now += ms; } };
}

test("无房间即可连接和私测；状态读取零driver启动，零表端请求/runner/公开事件", async (t) => {
  let connects = 0, tests = 0;
  const f = await fixture(t, { driverFactory: () => fakeDriver({
    async connect() { connects++; }, async testAiResponse() { tests++; return privateResult(); },
  }) });
  const grant = await f.authorize();
  const found = await f.send("/v1/discovery", null, grant, "GET");
  assert.equal(found.body.capabilities.device_connection, true);
  const before = await f.status(grant);
  assert.equal(before.body.schema, "tokengold.agent.status.v2");
  assert.deepEqual(before.body.host_connection, { state: "inactive", driver_ready: false, ai_test: false });
  assert.equal(connects, 0);
  const body = await f.request(grant, "host.connect");
  const connected = await f.send("/v1/host/connect", body, grant);
  assert.equal(connected.status, 200);
  assert.deepEqual((await f.send("/v1/host/connect", body, grant)).body, connected.body);
  assert.deepEqual((await f.op(grant, "host.connect")).body, connected.body);
  assert.equal(connects, 1);
  const request = await f.request(grant, "ai.test");
  const result = await f.send("/v1/ai/test", request, grant);
  assert.equal(result.status, 200);
  assert.equal(result.body.schema, "tokengold.agent.ai.test.result.v2");
  assert.equal(result.body.scope, "device");
  assert.equal(result.body.connection_id, connected.body.connection_id);
  assert.equal(result.body.visibility, "private");
  assert.deepEqual((await f.send("/v1/ai/test", request, grant)).body, result.body);
  assert.equal(tests, 1);
  const status = (await f.status(grant)).body;
  assert.deepEqual(status.host_connection, { state: "connected", connection_id: connected.body.connection_id,
    driver_ready: true, ai_test: true, test_id: result.body.test_id });
  assert.deepEqual(status.seat, { state: "inactive" });
  assert.deepEqual(status.gates, { loopback: true, origin_grant: true, seat_credential: false, driver: false, ai_test: false });
  assert.deepEqual(f.counts(), { fetches: 0, runners: 0 });
  assert.equal(f.agent.active, null, "no seat or publication surface exists");
  assert.doesNotMatch(JSON.stringify(status), /model_token|thread_id|cwd|PRIVATE_DEVICE_TEST/);
});

for (const id of ["test", "connection", "grant"]) test(`私测正文回显${id}控制ID时不返回正文或绿色`, async (t) => {
  let selected;
  const f = await fixture(t, { driverFactory: () => fakeDriver({ async testAiResponse() {
    const result = privateResult();
    result.text = `准备好了 ${(id === "test" ? result.test_id : selected).toUpperCase()}`;
    return result;
  } }) });
  const grant = await f.authorize();
  const connected = await f.op(grant, "host.connect");
  selected = id === "grant" ? grant.value.id : connected.body.connection_id;
  const result = await f.op(grant, "ai.test");
  assert.equal(result.body.ok, false);
  assert.equal(Object.hasOwn(result.body, "text"), false);
  assert.equal((await f.status(grant)).body.host_connection.ai_test, false);
});

test("host.connect严格参数、challenge、幂等冲突与容量门禁保持零副作用", async (t) => {
  let calls = 0;
  const f = await fixture(t, { driverFactory: () => { calls++; return fakeDriver(); } });
  const grant = await f.authorize();
  const body = await f.request(grant, "host.connect");
  for (const key of ["cwd", "model", "thread_id", "prompt", "connection"]) {
    assert.equal((await f.send("/v1/host/connect", { ...body, [key]: "web-control" }, grant)).body.code, "agent_invalid_request");
  }
  assert.equal((await f.send("/v1/host/connect", { ...body, nonce: "wrong" }, grant)).body.code, "agent_challenge_rejected");
  const wrong = await f.request(grant, "ai.test");
  assert.equal((await f.send("/v1/host/connect", { ...wrong, schema: body.schema }, grant)).body.code, "agent_challenge_rejected");
  assert.equal(calls, 0);
  assert.equal((await f.send("/v1/host/connect", body, grant)).status, 200);
  assert.equal((await f.send("/v1/host/connect", { ...body, nonce: "changed" }, grant)).body.code, "agent_operation_conflict");
  assert.equal((await f.send("/v1/host/connect", { ...body, operation_id: randomUUID() }, grant)).body.code, "agent_challenge_rejected");
  const next = await f.request(grant, "host.connect");
  while (f.agent.operations.size < AGENT_LIMITS.operations) f.agent.operations.set(randomUUID(), { expires: Infinity });
  assert.equal((await f.send("/v1/host/connect", next, grant)).body.code, "agent_capacity");
  assert.equal(calls, 1);
});

test("未配置driver仅拒绝设备连接，不创建宿主任务", async (t) => {
  const f = await fixture(t, { driverFactory: null });
  const grant = await f.authorize();
  assert.equal((await f.send("/v1/discovery", null, grant, "GET")).body.capabilities.device_connection, false);
  assert.equal((await f.op(grant, "host.connect")).body.code, "agent_driver_not_ready");
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ["agent.lock", "device.json"]);
});

test("同Origin其他grant不见设备证明；不同Origin不得抢占；换grant清旧连接并使旧成功失效", async (t) => {
  let closes = 0;
  const f = await fixture(t, { driverFactory: () => fakeDriver({ async close() { closes++; return { cleanup_ok: true }; } }) });
  const a = await f.authorize(), b = await f.authorize(), other = await f.authorize("https://other.example");
  const oldConnect = await f.request(a, "host.connect"), oldTest = await f.request(a, "ai.test");
  const old = await f.send("/v1/host/connect", oldConnect, a);
  assert.equal((await f.send("/v1/ai/test", oldTest, a)).status, 200);
  for (const grant of [b, other]) {
    assert.deepEqual((await f.status(grant)).body.host_connection, { state: "in_use", driver_ready: false, ai_test: false });
    assert.equal((await f.op(grant, "ai.test")).body.code, "agent_driver_in_use");
  }
  assert.equal((await f.op(other, "host.connect")).body.code, "agent_driver_in_use");
  assert.equal(closes, 0);
  const newer = await f.op(b, "host.connect");
  assert.equal(newer.status, 200);
  assert.notEqual(newer.body.connection_id, old.body.connection_id);
  assert.equal(closes, 1);
  assert.equal((await f.status(b)).body.host_connection.ai_test, false);
  assert.equal((await f.send("/v1/host/connect", oldConnect, a)).body.code, "agent_activation_cancelled");
  assert.equal((await f.send("/v1/ai/test", oldTest, a)).body.code, "agent_activation_cancelled");
});

test("设备connect准备期间席位创建/新connect/私测立即拒绝；重复同操作只准备一次", async (t) => {
  const entered = deferred(), release = deferred();
  let calls = 0;
  const f = await fixture(t, { beforeCleanup: () => release.resolve(),
    driverFactory: () => fakeDriver({ async connect() { calls++; entered.resolve(); await release.promise; } }) });
  t.after(() => release.resolve());
  const grant = await f.authorize(), body = await f.request(grant, "host.connect");
  const pending = f.send("/v1/host/connect", body, grant);
  await entered.promise;
  const state = (await f.status(grant)).body.host_connection;
  assert.equal(state.state, "connecting");
  assert.equal(state.driver_ready, false);
  assert.equal(state.test_id, null);
  assert.equal((await f.activate(grant)).body.code, "agent_driver_in_use");
  assert.equal((await f.op(grant, "host.connect")).body.code, "agent_driver_in_use");
  assert.equal((await f.op(grant, "ai.test")).body.code, "agent_driver_in_use");
  const duplicate = f.send("/v1/host/connect", body, grant);
  release.resolve();
  assert.deepEqual((await duplicate).body, (await pending).body);
  assert.equal(calls, 1);
  assert.deepEqual(f.counts(), { fetches: 0, runners: 0 });
});

test("席位创建/runner忙时设备操作互斥，设备私测同步阻止后续tick", async (t) => {
  const seatEntered = deferred(), seatRelease = deferred(), testEntered = deferred(), testRelease = deferred();
  let factories = 0, busy = false, options, tests = 0;
  const f = await fixture(t, {
    beforeCleanup: () => { seatRelease.resolve(); testRelease.resolve(); },
    driverFactory: () => ++factories === 1 ? fakeDriver({ async testAiResponse() {
      tests++; testEntered.resolve(); await testRelease.promise; return privateResult();
    } }) : fakeDriver({ async connect() { seatEntered.resolve(); await seatRelease.promise; } }),
    runnerFactory: (input) => { options = input; return fakeRunner({ status: () => ({ busy }) }); },
  });
  t.after(() => { seatRelease.resolve(); testRelease.resolve(); });
  const grant = await f.authorize(), other = await f.authorize();
  assert.equal((await f.op(grant, "host.connect")).status, 200);
  const activating = f.activate(grant);
  await seatEntered.promise;
  assert.equal((await f.op(grant, "ai.test")).body.code, "agent_driver_in_use");
  assert.equal((await f.op(grant, "host.connect")).body.code, "agent_driver_in_use");
  seatRelease.resolve();
  assert.equal((await activating).status, 200);
  assert.equal((await f.op(other, "host.connect")).body.code, "agent_driver_in_use");
  busy = true;
  assert.equal((await f.op(grant, "ai.test")).body.code, "agent_driver_in_use");
  assert.equal((await f.op(grant, "host.connect")).body.code, "agent_driver_in_use");
  assert.equal(tests, 0);
  busy = false;
  const pending = f.op(grant, "ai.test");
  await testEntered.promise;
  assert.equal(options.isAvailable(), false);
  assert.equal(options.isAuthorized(), true);
  assert.equal((await f.op(grant, "ai.test")).body.code, "agent_driver_in_use");
  testRelease.resolve();
  assert.equal((await pending).status, 200);
  assert.equal(tests, 1);
  assert.equal(options.isAvailable(), true);
  const state = (await f.status(grant)).body;
  assert.equal(state.host_connection.ai_test, true);
  assert.equal(state.gates.ai_test, false, "设备结果不升级本席私测");
});

test("新私测启动即清旧证明，旧成功不能覆盖当前测试或失败", async (t) => {
  const entered = deferred(), release = deferred();
  let tests = 0;
  const f = await fixture(t, { beforeCleanup: () => release.resolve(), driverFactory: () => fakeDriver({ async testAiResponse() {
    if (++tests === 2) { entered.resolve(); await release.promise; throw new Error("PRIVATE_FAILURE"); }
    return privateResult();
  } }) });
  const grant = await f.authorize();
  await f.op(grant, "host.connect");
  const old = await f.request(grant, "ai.test");
  assert.equal((await f.send("/v1/ai/test", old, grant)).status, 200);
  const pending = f.op(grant, "ai.test");
  await entered.promise;
  assert.equal((await f.status(grant)).body.host_connection.test_id, null);
  assert.equal((await f.send("/v1/ai/test", old, grant)).body.code, "agent_activation_cancelled");
  release.resolve();
  assert.deepEqual((await pending).body, { ok: false, code: "agent_ai_test_failed" });
  assert.deepEqual((await f.status(grant)).body.host_connection, { state: "inactive", driver_ready: false, ai_test: false });
});

test("相同grant重连后即使宿主复用test_id，旧操作也不能为新connection背书", async (t) => {
  const receipt = privateResult();
  const f = await fixture(t, { driverFactory: () => fakeDriver({ async testAiResponse() { return receipt; } }) });
  const grant = await f.authorize();
  const connectBody = await f.request(grant, "host.connect"), testBody = await f.request(grant, "ai.test");
  const first = await f.send("/v1/host/connect", connectBody, grant);
  assert.equal((await f.send("/v1/ai/test", testBody, grant)).status, 200);
  assert.equal(await f.agent.clearHost(), true);
  const second = await f.op(grant, "host.connect");
  assert.notEqual(first.body.connection_id, second.body.connection_id);
  assert.equal((await f.op(grant, "ai.test")).status, 200);
  assert.equal((await f.send("/v1/ai/test", testBody, grant)).body.code, "agent_activation_cancelled");
  assert.equal((await f.send("/v1/host/connect", connectBody, grant)).body.code, "agent_activation_cancelled");
});

test("换grant正在清理旧host时撤销，新连接不得在迟到清理之后启动", { timeout: 5_000 }, async (t) => {
  const entered = deferred(), release = deferred();
  let factories = 0;
  const f = await fixture(t, { beforeCleanup: () => release.resolve(), driverFactory: () => {
    factories++;
    return fakeDriver({ async close() { entered.resolve(); await release.promise; return { cleanup_ok: true }; } });
  } });
  const a = await f.authorize(), b = await f.authorize();
  await f.op(a, "host.connect");
  const pending = f.op(b, "host.connect");
  await entered.promise;
  const disconnect = f.op(b, "origin.disconnect");
  // Request an authenticated status to observe that the disconnect dispatch ran.
  while (f.agent.grants.size !== 0) await flush();
  assert.equal(f.agent.hostConnection, null);
  release.resolve();
  assert.equal((await disconnect).status, 200);
  assert.equal((await pending).body.ok, false);
  assert.equal(factories, 1);
});

test("真实runner在设备私测期间不领取，结束后仍只将牌桌上下文给席位driver", async (t) => {
  const entered = deferred(), release = deferred();
  let factoryCount = 0, runner, claims = 0, evaluations = 0, resolves = 0, timerId = 0;
  const f = await fixture(t, {
    beforeCleanup: () => release.resolve(),
    driverFactory: () => ++factoryCount === 1 ? fakeDriver({ async testAiResponse() {
      entered.resolve(); await release.promise; return privateResult();
    } }) : fakeDriver({ async evaluate(input) {
      evaluations++;
      assert.deepEqual(input.modelContext, { seat_fact: "private-to-seat" });
      return { output: { kind: "silent" } };
    } }),
    runnerFactory: (input) => {
      runner = createSeatRunner({ ...input, setTimeoutImpl: () => ++timerId, clearTimeoutImpl() {} });
      return runner;
    },
    async fetchImpl(url, options) {
      if (url.endsWith("/api/model/check")) return new Response('{"ok":true,"binding":"active"}');
      const request = JSON.parse(options.body);
      let result;
      if (request.command === "ai.take_intents") {
        claims++;
        result = { seats_polled: 1, intents: claims === 1 ? [] : [{ intent_id: "new-intent", accepted: true }] };
      } else if (request.command === "ai.start") {
        result = { started: { turn_id: "seat-turn" }, model_context: { seat_fact: "private-to-seat" } };
      } else {
        assert.equal(request.command, "ai.resolve");
        assert.equal(request.params.decision, "silent");
        resolves++;
        result = { resolved: { turn_id: "seat-turn" } };
      }
      return new Response(JSON.stringify({ contract_version: CONTRACT_VERSION, status: 200, ok: true, result }));
    },
  });
  const grant = await f.authorize();
  assert.equal((await f.op(grant, "host.connect")).status, 200);
  assert.equal((await f.activate(grant)).status, 200);
  await flush();
  assert.equal(claims, 1);
  assert.equal(runner.status().busy, false);
  const pending = f.op(grant, "ai.test");
  await entered.promise;
  assert.deepEqual(await runner.tick(), { claimed: 0, resolved: 0 });
  assert.equal(claims, 1);
  assert.equal(evaluations, 0);
  release.resolve();
  assert.equal((await pending).status, 200);
  assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
  assert.equal(claims, 2);
  assert.equal(evaluations, 1);
  assert.equal(resolves, 1);
});

test("设备与席位分别绑定grant和Origin，撤销其他来源只清理其席位", async (t) => {
  let closes = 0;
  const f = await fixture(t, { driverFactory: () => fakeDriver({ async close() { closes++; return { cleanup_ok: true }; } }) });
  const hostGrant = await f.authorize(), seatGrant = await f.authorize("https://seat.example");
  await f.op(hostGrant, "host.connect");
  await f.activate(seatGrant);
  assert.equal((await f.op(seatGrant, "origin.disconnect")).status, 200);
  assert.equal(f.agent.active, null);
  assert.equal(closes, 1);
  assert.equal((await f.status(hostGrant)).body.host_connection.state, "connected");
  assert.equal((await f.op(hostGrant, "origin.disconnect")).status, 200);
  assert.equal(closes, 2);
  assert.equal(f.agent.hostConnection, null);
});

for (const phase of ["connect", "test"]) test(`来源撤销期间${phase}迟到不能复活连接或返回私有正文`, async (t) => {
  const entered = deferred(), release = deferred();
  let signal, closes = 0;
  const overrides = {
    async close() { closes++; release.resolve(); return { cleanup_ok: true }; },
    [phase === "connect" ? "connect" : "testAiResponse"]: async (input) => {
      signal = input.signal; entered.resolve(); await release.promise; return privateResult();
    },
  };
  const f = await fixture(t, { beforeCleanup: () => release.resolve(), driverFactory: () => fakeDriver(overrides) });
  const grant = await f.authorize();
  if (phase === "test") await f.op(grant, "host.connect");
  const pending = f.op(grant, phase === "connect" ? "host.connect" : "ai.test");
  await entered.promise;
  assert.equal((await f.op(grant, "origin.disconnect")).status, 200);
  assert.equal(signal.aborted, true);
  const result = await pending;
  assert.equal(result.body.ok, false);
  assert.equal(Object.hasOwn(result.body, "text"), false);
  assert.equal(f.agent.hostConnection, null);
  assert.equal(closes, 1);
});

for (const mode of ["sweep", "watch"]) test(`设备grant到期通过${mode}清理，无浏览器轮询也能取消`, { timeout: 5_000 }, async (t) => {
  const closed = deferred();
  let signal;
  const f = await fixture(t, { driverFactory: () => fakeDriver({ async connect(input) { signal = input.signal; },
    async close() { closed.resolve(); return { cleanup_ok: true }; } }) });
  const grant = await f.authorize();
  await f.op(grant, "host.connect");
  await f.op(grant, "ai.test");
  f.advance(AGENT_LIMITS.grantMs + 1);
  if (mode === "sweep") f.agent.sweep();
  await closed.promise;
  assert.equal(signal.aborted, true);
  assert.equal(await f.agent.driverCleanup, true);
  assert.equal(f.agent.hostConnection, null);
});

for (const first of ["host", "seat"]) test(`两资源交错清理：${first}先完成不提前解除围栏`, async (t) => {
  const hostDone = deferred(), seatDone = deferred();
  let count = 0;
  const f = await fixture(t, { beforeCleanup: () => {
    hostDone.resolve({ cleanup_ok: true }); seatDone.resolve({ cleanup_ok: true });
  }, driverFactory: () => fakeDriver({ close: ++count === 1
    ? () => hostDone.promise : () => seatDone.promise }) });
  const grant = await f.authorize();
  await f.op(grant, "host.connect");
  await f.activate(grant);
  const cleaning = f.agent.clearResources();
  assert.equal(f.agent.hostConnection, null);
  assert.equal(f.agent.active, null);
  (first === "host" ? hostDone : seatDone).resolve({ cleanup_ok: true });
  await flush();
  assert.equal(f.agent.driverCleanupOk, false);
  assert.equal((await f.op(grant, "host.connect")).body.code, "agent_cleanup_failed");
  assert.equal((await f.activate(grant)).body.code, "agent_cleanup_failed");
  (first === "host" ? seatDone : hostDone).resolve({ cleanup_ok: true });
  assert.equal(await cleaning, true);
  assert.equal(f.agent.driverCleanupOk, true);
  assert.equal((await f.op(grant, "host.connect")).status, 200);
});

for (const failed of ["host", "seat", "undefined", "throw"]) test(`任一清理未知保留锁与围栏：${failed}`, async (t) => {
  let count = 0;
  const f = await fixture(t, { driverFactory: () => {
    const host = ++count === 1;
    return fakeDriver({ async close() {
      if (failed === "undefined" && host) return;
      if (failed === "throw" && host) throw new Error("PRIVATE_RAW");
      return { cleanup_ok: (failed === "host" && host) || (failed === "seat" && !host) ? false : true };
    } });
  } });
  const grant = await f.authorize();
  await f.op(grant, "host.connect");
  await f.activate(grant);
  assert.deepEqual(await f.agent.stop(), { cleanup_ok: false });
  assert.equal(f.agent.driverCleanupOk, false);
  const contender = new DeviceState(f.directory);
  assert.throws(() => contender.open(), { code: "agent_already_running" });
});

test("本机disable在等待前撤销两份资源和全部grant，清理均完成才回执", async (t) => {
  const release = deferred(), entered = deferred();
  let closes = 0;
  const f = await fixture(t, { beforeCleanup: () => release.resolve(), driverFactory: () => fakeDriver({ async close() {
    if (++closes === 2) entered.resolve(); await release.promise; return { cleanup_ok: true };
  } }) });
  const grant = await f.authorize();
  await f.op(grant, "host.connect");
  await f.activate(grant);
  const page = await fetch(f.agent.origin), html = await page.text();
  const csrf = JSON.parse(html.match(/const csrf=("(?:[^"\\]|\\.)*")/)[1]);
  const pending = fetch(f.agent.origin + "/v1/local/device/disable", { method: "POST", headers: {
    "content-type": "application/json", "x-tokengold-agent-protocol": "1", Origin: f.agent.origin,
    cookie: page.headers.get("set-cookie").split(";")[0],
  }, body: JSON.stringify({ csrf_token: csrf, decision: "disable" }) });
  await entered.promise;
  assert.equal(f.agent.hostConnection, null);
  assert.equal(f.agent.active, null);
  assert.equal(f.agent.grants.size, 0);
  assert.equal(f.agent.device.value.enabled, false);
  assert.equal((await f.status(grant)).status, 403);
  release.resolve();
  assert.equal((await pending).status, 200);
  assert.equal(closes, 2);
});

test("真实driver+JSONL假AppServer+临时文件：设备锚点独立于席位，私测仅新ephemeral任务", async (t) => {
  const sessions = [], tasks = new Map();
  let number = 0;
  const f = await fixture(t, { driverFactory: ({ taskStore }) => {
    const wire = appServer((message, api) => {
      initialize(message, api);
      if (message.method === "thread/start") {
        const id = `owned-${++number}`;
        tasks.set(id, { ephemeral: message.params.ephemeral, prompts: [] });
        api.respond(message.id, threadResult(id));
      } else if (message.method === "thread/resume") {
        assert.equal(tasks.has(message.params.threadId), true);
        api.respond(message.id, threadResult(message.params.threadId));
      } else if (message.method === "turn/start") {
        const thread = tasks.get(message.params.threadId);
        assert.equal(thread.ephemeral, true, "diagnostic turn may never use the persisted anchor or seat task");
        thread.prompts.push(message.params.input);
        api.respond(message.id, { turn: { id: "turn-test" } });
        api.notify("item/completed", { threadId: message.params.threadId, turnId: "turn-test",
          item: { type: "agentMessage", id: "reply", phase: "final_answer", text: '{"decision":{"kind":"public_speech","text":"准备好了。"}}' } });
        api.notify("turn/completed", { threadId: message.params.threadId, turn: { id: "turn-test", status: "completed", items: [] } });
      } else if (message.method === "thread/unsubscribe") api.respond(message.id, { status: "unsubscribed" });
    });
    sessions.push(wire);
    return createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT } },
      { taskStore, clientFactory: () => wire.client({ turnTimeoutMs: 25_000 }) });
  } });
  const grant = await f.authorize();
  assert.equal((await f.op(grant, "host.connect")).status, 200);
  const anchorPath = path.join(f.directory, "game-task.json"), anchor = fs.readFileSync(anchorPath, "utf8");
  assert.equal((await f.activate(grant)).status, 200);
  const seatFile = fs.readFileSync(path.join(f.directory, "seat-game-tasks.json"), "utf8");
  assert.equal(fs.readFileSync(anchorPath, "utf8"), anchor);
  assert.equal((await f.op(grant, "ai.test")).status, 200);
  assert.equal(sessions.length, 2);
  const created = [...tasks.entries()];
  assert.equal(created.length, 3);
  assert.equal(created.filter(([, v]) => v.ephemeral).length, 1);
  const anchorId = JSON.parse(anchor).runtime.thread_id;
  assert.equal(JSON.parse(seatFile).entries.length, 1);
  const seatId = JSON.parse(seatFile).entries[0].task.runtime.thread_id;
  assert.notEqual(anchorId, seatId);
  assert.equal(tasks.get(anchorId).prompts.length, 0);
  assert.equal(tasks.get(seatId).prompts.length, 0);
  assert.equal(sessions.flatMap((s) => s.messages).filter((m) => m.method === "turn/start").length, 1);
  assert.equal(f.counts().fetches, 1, "only explicit seat activation checks the table");
  assert.doesNotMatch(JSON.stringify(sessions.map((s) => s.messages)), new RegExp(TOKEN));
  assert.doesNotMatch(anchor + seatFile, new RegExp(TOKEN));
  const activationId = f.agent.active.id;
  await f.op(grant, "seat.revoke", { activation_id: activationId });
  const other = await f.authorize();
  assert.equal((await f.op(other, "host.connect")).status, 200);
  assert.equal(sessions.length, 3);
  assert.equal(sessions[2].messages.filter((m) => m.method === "thread/resume").length, 1);
  assert.equal(sessions[2].messages.find((m) => m.method === "thread/resume").params.threadId, anchorId);
});
