"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { LocalAgent } = require("../src/agent/server.cjs");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { AGENT_LIMITS, DEFAULT_AGENT_PORT } = require("../src/shared/agent-protocol.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { LIVELY_V1 } = require("../src/authority/seat-ai-store.cjs");

function profileContent(name = "档案一") {
  return { global: { name, avatar: "AI", persona: "不公开的本机人格" }, games: { holdem: {
    identity: { name: "德扑名称", avatar: null, persona: null },
    behavior: { mode: "custom", max_public_speeches_per_hand: 6, max_wait_ms: 1000 },
  } } };
}

test("同来源不同grant不能读取、诊断或撤销另一标签页的本席活动", async (t) => {
  const peer = await table(t);
  const f = await fixture(t, { dependencies: { driverFactory: () => fakeDriver(), runnerFactory: () => fakeRunner() } });
  const owner = await f.authorize(peer.origin);
  const saved = f.agent.device.saveAiProfile(profileContent(), { expectedRevision: 0 });
  const activation = await f.operation(owner, "seat.activate", { connection: peer.connection,
    profile_binding: { profile_id: saved.profile_id, revision: 1, configuration_revision: 1 } });
  const active = await f.send("/v1/seats/activate", activation, owner);
  assert.equal(active.status, 200);
  const other = await f.authorize(peer.origin);
  assert.notEqual(other.auth, owner.auth);
  const status = await f.status(other);
  assert.deepEqual(status.body.seat, { state: "in_use" });
  assert.equal(status.body.gates.driver, false);
  assert.equal(status.body.gates.seat_credential, false);
  const calls = peer.calls();
  const diagnostic = await f.send("/v1/diagnostics/check", {
    schema: "tokengold.agent.status.request.v1", request_id: randomUUID(),
  }, other);
  assert.deepEqual(diagnostic.body.seat, { state: "in_use" });
  assert.equal(peer.calls(), calls, "另一个grant不能用此入口检查并清理owner的席位");
  const revoke = await f.operation(other, "seat.revoke", { activation_id: active.body.activation_id });
  assert.equal((await f.send("/v1/seats/revoke", revoke, other)).status, 403);
  assert.equal(f.agent.active.id, active.body.activation_id);
  assert.equal((await f.status(owner)).body.seat.profile_revision, 1);
  const ownRevoke = await f.operation(owner, "seat.revoke", { activation_id: active.body.activation_id });
  assert.equal((await f.send("/v1/seats/revoke", ownRevoke, owner)).status, 200);
});

test("激活的档案绑定先校验本机当前版本，错误不碰牌桌或driver", async (t) => {
  const peer = await table(t);
  let factories = 0;
  const f = await fixture(t, { dependencies: { driverFactory() { factories++; return fakeDriver(); },
    runnerFactory: () => fakeRunner() } });
  const grant = await f.authorize(peer.origin);
  const saved = f.agent.device.saveAiProfile(profileContent(), { expectedRevision: 0 });
  const correct = { profile_id: saved.profile_id, revision: saved.revision, configuration_revision: 1 };
  for (const binding of [{ ...correct, profile_id: randomUUID() }, { ...correct, revision: 2 }]) {
    const request = await f.operation(grant, "seat.activate", { connection: peer.connection, profile_binding: binding });
    const result = await f.send("/v1/seats/activate", request, grant);
    assert.equal(result.body.code, "agent_profile_conflict");
    assert.equal(result.status, 409);
  }
  const deep = { nested: null }; let cursor = deep;
  for (let n = 0; n < 1500; n++) cursor = cursor.nested = { nested: null };
  for (const binding of [null, { ...correct, extra: true }, { ...correct, configuration_revision: 0 },
    { ...correct, revision: deep }]) {
    const request = await f.operation(grant, "seat.activate", { connection: peer.connection, profile_binding: binding });
    const result = await f.send("/v1/seats/activate", request, grant);
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "agent_profile_invalid");
  }
  assert.equal(peer.calls(), 0); assert.equal(factories, 0);
  assert.equal(f.agent.active, null);
});

test("档案在激活期间保存新版本，不替换本次快照；回执及状态只报本次修订", async (t) => {
  const entered = deferred(), release = deferred();
  const peer = await table(t, async (_req, response) => {
    entered.resolve(); await release.promise;
    response.writeHead(200, { "content-type": "application/json" }); response.end('{"ok":true,"binding":"active"}');
  });
  let received;
  const f = await fixture(t, { dependencies: { driverFactory: () => fakeDriver(),
    runnerFactory: (input) => { received = input; return fakeRunner(); } } });
  const grant = await f.authorize(peer.origin);
  const saved = f.agent.device.saveAiProfile(profileContent(), { expectedRevision: 0 });
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection,
    profile_binding: { profile_id: saved.profile_id, revision: 1, configuration_revision: 4 } });
  const activating = f.send("/v1/seats/activate", body, grant);
  await entered.promise;
  f.agent.device.saveAiProfile(profileContent("新全局名称"), { expectedRevision: 1 });
  release.resolve();
  const activated = await activating;
  assert.equal(activated.status, 200); assert.equal(activated.body.profile_revision, 1);
  assert.equal(received.profileSnapshot.identity.name, "德扑名称");
  assert.equal(received.profileSnapshot.identity.persona, "不公开的本机人格");
  assert.equal(received.profileSnapshot.revision, 1); assert.equal(received.configurationRevision, 4);
  assert.equal(f.agent.device.readAiProfile().revision, 2);
  const status = await f.status(grant);
  assert.equal(status.body.seat.profile_revision, 1);
  assert.doesNotMatch(JSON.stringify(status.body), /profile_id|persona|不公开|德扑名称/);
  assert.deepEqual((await f.send("/v1/seats/activate", body, grant)).body, activated.body);
});

test("旧无档案绑定的激活不自动读取本机档案，不伪装已经采用", async (t) => {
  const peer = await table(t); let received;
  const f = await fixture(t, { dependencies: { driverFactory: () => fakeDriver(),
    runnerFactory(input) { received = input; return fakeRunner(); } } });
  f.agent.device.readAiProfile = () => { assert.fail("legacy path must not import profile"); };
  const { grant, body } = await activateFixture(f, peer);
  const reply = await f.send("/v1/seats/activate", body, grant);
  assert.equal(Object.hasOwn(reply.body, "profile_revision"), false);
  assert.equal(Object.hasOwn(received, "profileSnapshot"), false);
  assert.equal(Object.hasOwn((await f.status(grant)).body.seat, "profile_revision"), false);
});

test("真实HTTP：工作室档案保存→真人配置→Agent→runner→权威公开，保存新版不改当前人格", async (t) => {
  let at = 1_000_000;
  const beta = await startBeta({ surface: new CommandSurface({ now: () => at }), env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "",
    TOKENGAME_REMOTE_WAKE: "0", TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_PUBLIC_ORIGIN: "" } });
  t.after(() => beta.close());
  const post = async (route, body) => (await fetch(beta.origin + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const a = await post("/api/room/create", { player_id: "profile-agent" });
  assert.equal(a.ok, true);
  const action = (command, params) => post("/api/action", { session_token: a.session_token, command, params });
  assert.equal((await action("room.confirm_public_scope", { acknowledged: true })).ok, true);
  const inputs = []; let runner, holdEvaluation = false;
  const evaluating = deferred();
  const f = await fixture(t, { dependencies: {
    driverFactory: () => fakeDriver({ async evaluate(input) {
      inputs.push(input);
      if (holdEvaluation) {
        await new Promise((resolve) => {
          input.signal.addEventListener("abort", resolve, { once: true });
          evaluating.resolve();
        });
      }
      // Even a driver returning public output after cancellation cannot publish it.
      return { output: { kind: "public_speech", text: "档案接线，脚本回复。" } };
    } }),
    runnerFactory: (options) => {
      runner = createSeatRunner({ ...options, now: () => at });
      // Exercise the real tick explicitly. No background scheduling or real host claim.
      return { ...runner, start() {} };
    },
  } });
  const grant = await f.authorize(beta.origin);
  const save = await f.operation(grant, "profile.save", { content: profileContent(), expected_revision: 0 });
  const saved = await f.send("/v1/profile/save", save, grant);
  assert.equal(saved.status, 200);
  const configured = await action("ai.configure", { expected_revision: 0, configuration: {
    name: "德扑名称", avatar: "AI", maxPublicPerHand: 6, responseTimeoutMs: 1000,
  } });
  assert.equal(configured.ok, true, JSON.stringify(configured));
  const configurationRevision = configured.result.configuration.revision;
  const bound = await post("/api/model/bind", { session_token: a.session_token,
    acknowledged: true, binding_request_id: randomUUID() });
  assert.equal(bound.ok, true);
  const activation = await f.operation(grant, "seat.activate", { connection: bound.connection,
    profile_binding: { profile_id: saved.body.profile.profile_id, revision: 1, configuration_revision: configurationRevision } });
  const activated = await f.send("/v1/seats/activate", activation, grant);
  assert.equal(activated.status, 200);
  const next = profileContent("新档案"); next.global.persona = "下次才采用的人格";
  const changed = await f.operation(grant, "profile.save", { content: next, expected_revision: 1 });
  assert.equal((await f.send("/v1/profile/save", changed, grant)).status, 200);
  const speech = await action("chat.say", { text: "助手，说一句。", idempotency_key: randomUUID() });
  assert.equal(speech.ok, true, JSON.stringify(speech));
  assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].aiProfile.revision, 1);
  assert.equal(inputs[0].aiProfile.identity.persona, "不公开的本机人格");
  assert.equal(inputs[0].timeoutMs, 1000);
  assert.equal(inputs[0].modelContext.source_event.ai_configuration.revision, configurationRevision);
  const timeline = beta.surface.orchestrator.ai.publicTimeline();
  const messages = timeline.filter(e => e.type === "AI_PUBLIC_SPEECH");
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].payload.ai_identity, { name: "德扑名称", avatar: "AI" });
  assert.doesNotMatch(JSON.stringify(timeline), /persona|profile_id|不公开的本机人格|下次才采用/);
  assert.equal(JSON.stringify(inputs).includes(bound.connection.model_token), false);
  assert.equal(JSON.stringify(inputs).includes(a.session_token), false);
  // Local cancellation must settle the known turn while its table token is valid.
  at += LIVELY_V1.aiMinEvaluationIntervalMs;
  holdEvaluation = true;
  assert.equal((await action("chat.say", { text: "取消这次回答。", idempotency_key: randomUUID() })).ok, true);
  const pending = runner.tick();
  await evaluating.promise;
  const revoke = await f.operation(grant, "seat.revoke", { activation_id: activated.body.activation_id });
  const revoked = await f.send("/v1/seats/revoke", revoke, grant);
  assert.equal(revoked.status, 200, JSON.stringify(revoked));
  assert.deepEqual(await pending, { claimed: 1, resolved: 1 });
  assert.equal(f.agent.active, null);
  assert.deepEqual(await runner.stop(), { cleanup_ok: true });
  assert.equal((await post("/api/model/unbind", { session_token: a.session_token })).ok, true);
  assert.equal(beta.surface.orchestrator.ai.publicTimeline().filter(e => e.type === "AI_PUBLIC_SPEECH").length, 1);
});

const sha = (v) => createHash("sha256").update(v).digest("base64url");
const fresh = () => randomBytes(32).toString("base64url");
const TOKEN = "MODEL_PRIVATE_SENTINEL_" + "a".repeat(32);
const ORIGIN = "https://table.example";

async function rawRequest(origin, { method = "GET", route = "/v1/discovery", headers, body, finish = true } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(origin + route, { method, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => {
        request.destroy();
        resolve({ status: response.statusCode, body: JSON.parse(text) });
      });
    });
    request.on("error", reject);
    if (finish) request.end(body);
    else { request.flushHeaders(); if (body) request.write(body); }
  });
}

async function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-"));
  let now = Date.now();
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 },
    { now: () => now, ...options.dependencies });
  await agent.start();
  t.after(async () => { await agent.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  async function send(route, body, { origin = ORIGIN, auth, headers = {}, method = "POST" } = {}) {
    const response = await fetch(agent.origin + route, {
      method, headers: { "content-type": "application/json", "x-tokengold-agent-protocol": "1",
        ...(origin === null ? {} : { Origin: origin }), ...(auth ? { Authorization: auth } : {}), ...headers },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }
  async function begin(origin = ORIGIN, verifier = fresh()) {
    const result = await send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1",
      request_id: randomUUID(), code_challenge: sha(verifier), challenge_method: "S256" }, { origin });
    assert.equal(result.status, 200);
    return { ...result.body, origin, verifier };
  }
  async function approvalPage(id) {
    const response = await fetch(`${agent.origin}${id ? `/pair/${id}` : "/"}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    const csrf = JSON.parse(html.match(/const csrf=("(?:[^"\\]|\\.)*")/)[1]);
    return { csrf, cookie: response.headers.get("set-cookie").split(";")[0], html, headers: response.headers };
  }
  async function approve(pair, decision = "approve") {
    const page = await approvalPage(pair.pairing_id);
    const result = await send(`/v1/local/pairings/${pair.pairing_id}/decision`,
      { csrf_token: page.csrf, decision }, { origin: agent.origin, headers: { cookie: page.cookie } });
    assert.equal(result.status, 200);
  }
  async function complete(pair) {
    return send(`/v1/pairings/${pair.pairing_id}/complete`, {
      schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: pair.verifier,
    }, { origin: pair.origin });
  }
  async function authorize(origin = ORIGIN) {
    const pair = await begin(origin);
    if (pair.state !== "approved_origin") await approve(pair);
    const result = await complete(pair);
    assert.equal(result.status, 200);
    return { origin, auth: `TokenGold ${result.body.grant_id}.${pair.verifier}`, pair };
  }
  async function operation(grant, op, extra = {}) {
    const challenge = await send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1",
      request_id: randomUUID(), operation: op }, grant);
    assert.equal(challenge.status, 200);
    return { schema: `tokengold.agent.${op}.v1`, operation_id: randomUUID(),
      challenge_id: challenge.body.challenge_id, nonce: challenge.body.nonce, ...extra };
  }
  const status = (grant) => send("/v1/status", { schema: "tokengold.agent.status.request.v1", request_id: randomUUID() }, grant);
  return { agent, directory, send, begin, complete, authorize, approve, approvalPage, operation, status,
    advance: (ms) => { now += ms; } };
}

async function table(t, handler) {
  let calls = 0;
  const server = http.createServer(async (request, response) => {
    calls++;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    assert.equal(request.url, "/api/model/check");
    assert.equal(request.headers["x-tokengame-model-token"], TOKEN);
    assert.deepEqual(JSON.parse(raw), { contract_version: CONTRACT_VERSION });
    if (handler) await handler(request, response);
    else { response.writeHead(200, { "content-type": "application/json" }); response.end('{"ok":true,"binding":"active"}'); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, connection: { schema: "tokengame.model-connection.v1", table_origin: origin, model_token: TOKEN },
    calls: () => calls, server };
}

test("Agent 构造无文件/监听 I/O，默认端口固定且拒绝公网绑定", () => {
  const directory = path.join(os.tmpdir(), `absent-agent-${randomUUID()}`);
  const agent = new LocalAgent({ stateDirectory: directory });
  assert.equal(agent.server, null);
  assert.equal(fs.existsSync(directory), false);
  assert.equal(agent.port, DEFAULT_AGENT_PORT);
  for (const host of ["0.0.0.0", "localhost", "::", "192.168.0.1"]) {
    assert.throws(() => new LocalAgent({ host }), { code: "agent_invalid_configuration" });
  }
});

test("发现只有最小能力，未配对不能查看设备或激活", async (t) => {
  const f = await fixture(t);
  const found = await f.send("/v1/discovery", null, { method: "GET" });
  assert.equal(found.status, 200);
  assert.deepEqual(found.body.capabilities, { seat_activation: true, driver: false, ai_test: false, device_connection: false, auto_seat_binding: false, seat_recovery: true });
  assert.equal(found.body.origin_state, "approval_required");
  const exposed = found.headers.get("access-control-expose-headers").toLowerCase().split(/,\s*/);
  assert.ok(exposed.includes("x-tokengold-question-reserve"));
  assert.equal(found.headers.get("x-tokengold-question-reserve"), "v1");
  assert.doesNotMatch(JSON.stringify(found.body), /"(?:thread|cwd|token|device(?!_connection")|model|approved_origins)[^"]*":/);
  assert.equal((await f.status({ origin: ORIGIN })).status, 403);
  assert.equal((await f.send("/v1/seats/activate", {})).status, 403);
});

test("Host、Origin、转发头及预检严格限定", async (t) => {
  const f = await fixture(t);
  for (const origin of ["null", "http://remote.example", "https://table.example/", "https://table.example/path",
    "https://a.example,https://b.example"]) {
    assert.equal((await f.send("/v1/discovery", null, { origin, method: "GET" })).status, 403);
  }
  for (const headers of [{ Host: `localhost:${f.agent.port}` }, { "X-Forwarded-Host": "x" }, { Forwarded: "for=x" }]) {
    assert.equal((await rawRequest(f.agent.origin, { headers: { Origin: ORIGIN, ...headers } })).status, 403);
  }
  assert.equal((await rawRequest(f.agent.origin, { headers: [
    "Host", `127.0.0.1:${f.agent.port}`, "Origin", ORIGIN, "Origin", ORIGIN,
  ] })).status, 403);
  const preflight = await f.send("/v1/pairings/begin", null, { method: "OPTIONS", headers: {
    "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-tokengold-agent-protocol",
    "Access-Control-Request-Private-Network": "true",
  } });
  assert.equal(preflight.status, 200);
  assert.equal(preflight.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
  assert.equal(preflight.headers.get("cache-control"), "no-store");
  assert.equal((await f.send("/v1/status", null, { method: "OPTIONS",
    headers: { "Access-Control-Request-Method": "POST" } })).status, 403);
  assert.equal((await f.send("/v1/pairings/begin", null, { method: "OPTIONS",
    headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "x-execute" } })).status, 400);
});

test("配对需要本机点击和 verifier，设备信任不自动授权新 Origin", async (t) => {
  const f = await fixture(t);
  const pair = await f.begin();
  assert.equal((await f.complete(pair)).body.code, "agent_pairing_pending");
  const page = await f.approvalPage(pair.pairing_id);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(page.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  assert.match(page.html, /https:\/\/table\.example/);
  assert.equal((await f.complete(pair)).status, 409, "GET确认页不得批准");
  for (const opts of [
    { origin: ORIGIN, headers: { cookie: page.cookie } },
    { origin: f.agent.origin }, { origin: f.agent.origin, headers: { cookie: "tg_agent_local=wrong" } },
  ]) {
    assert.equal((await f.send(`/v1/local/pairings/${pair.pairing_id}/decision`,
      { csrf_token: page.csrf, decision: "approve" }, opts)).status, 403);
  }
  await f.approve(pair);
  assert.equal((await f.complete({ ...pair, verifier: fresh() })).status, 403);
  const success = await f.complete(pair);
  assert.equal(success.status, 200);
  assert.deepEqual((await f.complete(pair)).body, success.body, "完成配对可以重取同一非秘密grant元数据");
  const other = await f.begin("https://other.example");
  assert.equal(other.state, "pending_local_approval");
  assert.equal((await f.complete(other)).status, 409);
});

test("本机确认令牌绑定到该次配对，不能用于另一来源或总开关", async (t) => {
  const f = await fixture(t);
  const first = await f.begin(), second = await f.begin("https://second.example");
  const page = await f.approvalPage(first.pairing_id);
  const opts = { origin: f.agent.origin, headers: { cookie: page.cookie } };
  assert.equal((await f.send(`/v1/local/pairings/${second.pairing_id}/decision`,
    { csrf_token: page.csrf, decision: "approve" }, opts)).status, 403);
  assert.equal((await f.send("/v1/local/device/disable",
    { csrf_token: page.csrf, decision: "disable" }, opts)).status, 403);
  assert.equal((await f.send(`/v1/local/pairings/${first.pairing_id}/decision`,
    { csrf_token: page.csrf, decision: "approve" }, opts)).status, 200);
  assert.equal((await f.complete(second)).body.code, "agent_pairing_pending");
});

test("请求格式、声明与流式超大请求体、未发完的请求均有界拒绝", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  for (const headers of [
    { "content-type": "text/plain" }, { "x-tokengold-agent-protocol": "2" },
  ]) {
    assert.equal((await f.send("/v1/pairings/begin", {}, { headers })).status, 400);
  }
  const headers = { Origin: ORIGIN, "content-type": "application/json", "x-tokengold-agent-protocol": "1" };
  for (const bodyHeaders of [
    { "content-length": String(AGENT_LIMITS.bodyBytes + 1) },
    { "transfer-encoding": "chunked" },
  ]) {
    const result = await rawRequest(f.agent.origin, { method: "POST", route: "/v1/pairings/begin",
      headers: { ...headers, ...bodyHeaders }, body: "x".repeat(AGENT_LIMITS.bodyBytes + 1) });
    assert.equal(result.status, 413);
    assert.equal(result.body.code, "agent_body_rejected");
  }
  const stalled = await rawRequest(f.agent.origin, { method: "POST", route: "/v1/pairings/begin",
    headers: { ...headers, "transfer-encoding": "chunked" }, body: "{", finish: false });
  assert.equal(stalled.status, 408);
  assert.equal(stalled.body.code, "agent_body_rejected");
  assert.equal(f.agent.pairs.size, 0);
});

test("拒绝、过期、错误来源和请求额外执行字段全部拒绝", async (t) => {
  const f = await fixture(t);
  const denied = await f.begin();
  await f.approve(denied, "deny");
  assert.equal((await f.complete(denied)).status, 403);
  const expired = await f.begin();
  f.advance(AGENT_LIMITS.pairingMs + 1);
  assert.equal((await f.complete(expired)).status, 403);
  const grant = await f.authorize();
  assert.equal((await f.status({ ...grant, origin: "https://other.example" })).status, 403);
  for (const field of ["cwd", "command", "executable", "thread_id", "model", "reasoning_effort", "path"]) {
    const invalid = await f.send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1",
      request_id: randomUUID(), code_challenge: sha(fresh()), challenge_method: "S256", [field]: "forbidden" });
    assert.equal(invalid.status, 400);
  }
  f.advance(AGENT_LIMITS.grantMs + 1);
  assert.equal((await f.status(grant)).status, 403);
});

test("只持久化来源批准，重启不复活席位或明文 grant", async (t) => {
  const peer = await table(t);
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  assert.equal((await f.send("/v1/seats/activate", body, grant)).status, 200);
  const files = fs.readdirSync(f.directory);
  assert.deepEqual(files.sort(), ["agent.lock", "device.json"]);
  for (const file of files) {
    const text = fs.readFileSync(path.join(f.directory, file), "utf8");
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes(grant.pair.verifier));
    assert.doesNotMatch(text, /connection|thread_id|model_token|grant_id/);
  }
  await f.agent.stop();
  const next = new LocalAgent({ stateDirectory: f.directory, port: 0 });
  await next.start();
  t.after(() => next.stop());
  assert.equal(next.active, null);
  assert.equal(next.grants.size, 0);
  assert.equal(next.device.approved(peer.origin), true);
  await next.stop();
});

test("真实 HTTP 材料校验、单席隔离、重复请求无额外副作用，撤销后旧成功不能重放", async (t) => {
  const peer = await table(t);
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const [one, duplicate] = await Promise.all([
    f.send("/v1/seats/activate", body, grant), f.send("/v1/seats/activate", body, grant),
  ]);
  assert.equal(one.status, 200);
  assert.deepEqual(duplicate.body, one.body);
  assert.equal(peer.calls(), 1);
  assert.equal(one.body.state, "material_accepted_waiting_driver");
  const state = await f.status(grant);
  assert.equal(state.body.gates.driver, false);
  assert.equal(state.body.gates.ai_test, false);
  assert.ok(!JSON.stringify(state.body).includes(TOKEN));
  const changed = await f.send("/v1/seats/activate", { ...body, connection: { ...peer.connection, model_token: "b".repeat(40) } }, grant);
  assert.equal(changed.body.code, "agent_operation_conflict");
  const second = await f.operation(grant, "seat.activate", { connection: peer.connection });
  assert.equal((await f.send("/v1/seats/activate", second, grant)).body.code, "agent_seat_in_use");
  const revoke = await f.operation(grant, "seat.revoke", { activation_id: one.body.activation_id });
  assert.equal((await f.send("/v1/seats/revoke", revoke, grant)).status, 200);
  assert.equal(f.agent.active, null);
  assert.equal((await f.send("/v1/seats/activate", body, grant)).body.code, "agent_activation_cancelled");
  assert.equal(peer.calls(), 1);
});

test("nonce 绑定操作、来源、grant、有效期并只消费一次", async (t) => {
  const peer = await table(t);
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  assert.equal((await f.send("/v1/seats/activate", { ...body, nonce: fresh() }, grant)).status, 403);
  const otherGrant = await f.authorize(peer.origin);
  assert.equal((await f.send("/v1/seats/activate", body, otherGrant)).status, 403);
  const wrongOperation = { schema: "tokengold.agent.seat.revoke.v1", operation_id: randomUUID(),
    challenge_id: body.challenge_id, nonce: body.nonce, activation_id: randomUUID() };
  assert.equal((await f.send("/v1/seats/revoke", wrongOperation, grant)).status, 403);
  assert.equal((await f.send("/v1/seats/activate", body, grant)).status, 200);
  assert.equal((await f.send("/v1/seats/activate", { ...body, operation_id: randomUUID() }, grant)).status, 403);
  const expired = await f.operation(grant, "seat.revoke", { activation_id: f.agent.active.id });
  f.advance(AGENT_LIMITS.nonceMs + 1);
  assert.equal((await f.send("/v1/seats/revoke", expired, grant)).status, 403);
});

test("材料严格解析且不同 Origin 的 token 不发送到网络", async (t) => {
  const peer = await table(t);
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  for (const connection of [
    { ...peer.connection, extra: "x" }, { ...peer.connection, model_token: "bad" },
    { ...peer.connection, table_origin: ORIGIN }, { ...peer.connection, schema: "unknown" },
  ]) {
    const body = await f.operation(grant, "seat.activate", { connection });
    assert.equal((await f.send("/v1/seats/activate", body, grant)).status, 400);
  }
  assert.equal(peer.calls(), 0);
  assert.equal(f.agent.active, null);
});

test("表端拒绝、重定向、坏 JSON 或超大输出都不形成激活", async (t) => {
  for (const mode of ["denied", "redirect", "json", "oversize"]) {
    await t.test(mode, async (t) => {
      const peer = await table(t, (_req, res) => {
        if (mode === "denied") { res.writeHead(403); res.end("{}"); }
        if (mode === "redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/" }); res.end(); }
        if (mode === "json") { res.writeHead(200); res.end("not json"); }
        if (mode === "oversize") { res.writeHead(200); res.end("x".repeat(2048)); }
      });
      const f = await fixture(t);
      const grant = await f.authorize(peer.origin);
      const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
      const result = await f.send("/v1/seats/activate", body, grant);
      assert.equal(result.status, 502);
      assert.deepEqual(result.body, { ok: false, code: "agent_table_check_failed" });
      assert.equal(f.agent.active, null);
    });
  }
});

test("撤销 validating 席位后迟到成功不能恢复它", async (t) => {
  let release, reached;
  const pending = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { reached = resolve; });
  const peer = await table(t, async (_req, res) => {
    reached(); await pending; res.writeHead(200); res.end('{"ok":true,"binding":"active"}');
  });
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const activating = f.send("/v1/seats/activate", body, grant);
  await entered;
  const state = await f.status(grant);
  assert.equal(state.body.seat.state, "validating");
  const revoke = await f.operation(grant, "seat.revoke", { activation_id: state.body.seat.activation_id });
  assert.equal((await f.send("/v1/seats/revoke", revoke, grant)).status, 200);
  release();
  assert.equal((await activating).body.ok, false);
  assert.equal(f.agent.active, null);
});

test("校验期间授权过期，即使表端成功也不能残留活动席位", async (t) => {
  let release, reached;
  const pending = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { reached = resolve; });
  const peer = await table(t, async (_req, res) => {
    reached(); await pending; res.end('{"ok":true,"binding":"active"}');
  });
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const activating = f.send("/v1/seats/activate", body, grant);
  await entered;
  f.advance(AGENT_LIMITS.grantMs + 1);
  release();
  assert.equal((await activating).body.code, "agent_activation_cancelled");
  assert.equal(f.agent.active, null);
});

test("已激活席位的授权过期后，下一请求清除该席位", async (t) => {
  const peer = await table(t);
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  assert.equal((await f.send("/v1/seats/activate", body, grant)).status, 200);
  const seat = f.agent.active;
  f.advance(AGENT_LIMITS.grantMs + 1);
  assert.equal((await f.status(grant)).status, 403);
  assert.equal(f.agent.active, null);
  assert.equal(seat.connection, null);
  assert.equal(seat.controller.signal.aborted, true);
});

test("真实表端不返回响应时检查截止并释放席位", { timeout: 10_000 }, async (t) => {
  const peer = await table(t, () => {});
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const result = await f.send("/v1/seats/activate", body, grant);
  assert.equal(result.body.code, "agent_table_check_failed");
  assert.equal(peer.calls(), 1);
  assert.equal(f.agent.active, null);
});

test("诊断重新校验失败会清除旧材料，不能继续显示检查通过", async (t) => {
  let accepted = true;
  const peer = await table(t, (_req, res) => {
    res.writeHead(accepted ? 200 : 403);
    res.end(accepted ? '{"ok":true,"binding":"active"}' : "{}");
  });
  const f = await fixture(t);
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  assert.equal((await f.send("/v1/seats/activate", body, grant)).status, 200);
  accepted = false;
  assert.equal((await f.send("/v1/diagnostics/check", { schema: "tokengold.agent.status.request.v1", request_id: randomUUID() }, grant)).status, 502);
  assert.equal((await f.status(grant)).body.gates.seat_credential, false);
});

test("设备总开关撤销所有 grant，来源断开只撤销自身", async (t) => {
  const f = await fixture(t);
  const a = await f.authorize(), b = await f.authorize("https://second.example");
  const revoke = await f.operation(a, "origin.disconnect");
  assert.equal((await f.send("/v1/origin/disconnect", revoke, a)).status, 200);
  assert.equal((await f.status(a)).status, 403);
  assert.equal((await f.status(b)).status, 200);
  const page = await f.approvalPage();
  assert.equal((await f.send("/v1/local/device/disable", { csrf_token: page.csrf, decision: "disable" },
    { origin: f.agent.origin, headers: { cookie: page.cookie } })).status, 200);
  assert.equal((await f.status(b)).status, 403);
  assert.equal(f.agent.device.value.enabled, false);
});

test("容量与时效有界，不驱逐未过期 nonce", async (t) => {
  const f = await fixture(t);
  const grant = await f.authorize();
  for (let i = 0; i < 16; i++) await f.operation(grant, "seat.activate", { connection: {} });
  const full = await f.send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1",
    request_id: randomUUID(), operation: "seat.activate" }, grant);
  assert.equal(full.body.code, "agent_capacity");
  f.advance(AGENT_LIMITS.nonceMs + 1);
  await f.operation(grant, "seat.activate", { connection: {} });
});

test("同目录双实例和端口冲突失败关闭，不破坏首实例锁", async (t) => {
  const f = await fixture(t);
  const duplicate = new LocalAgent({ stateDirectory: f.directory, port: 0 });
  await assert.rejects(duplicate.start(), { code: "agent_already_running" });
  assert.equal(fs.existsSync(path.join(f.directory, "agent.lock")), true);
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-collision-"));
  t.after(() => fs.rmSync(otherDir, { recursive: true, force: true }));
  const collision = new LocalAgent({ stateDirectory: otherDir, port: f.agent.port });
  await assert.rejects(collision.start(), { code: "agent_listen_failed" });
  assert.equal(fs.existsSync(path.join(otherDir, "agent.lock")), false);
  assert.equal((await f.send("/v1/discovery", null, { method: "GET" })).status, 200);
});

test("start 与 stop 交叠不会残留端口或锁", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-stop-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 });
  const starting = agent.start();
  const rejected = assert.rejects(starting, { code: "agent_listen_failed" });
  await agent.stop();
  await rejected;
  assert.equal(agent.server.listening, false);
  assert.equal(fs.existsSync(path.join(directory, "agent.lock")), false);
});

test("损坏状态不会被加载或覆盖", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "device.json"), '{"schema":"unexpected"}');
  const store = new DeviceState(dir);
  assert.throws(() => store.open(), { code: "agent_state_unavailable" });
  assert.equal(fs.existsSync(path.join(dir, "agent.lock")), false);
  assert.equal(fs.readFileSync(path.join(dir, "device.json"), "utf8"), '{"schema":"unexpected"}');
});

test("旧策略批准不自动继承，重新批准只保留本次来源", async (t) => {
  const f = await fixture(t);
  await f.agent.stop();
  const file = path.join(f.directory, "device.json");
  fs.writeFileSync(file, JSON.stringify({ schema: "tokengold.agent.device.v1", policy_version: 0,
    enabled: true, approved_origins: [ORIGIN, "https://old.example"] }));
  const next = new DeviceState(f.directory);
  next.open();
  try {
    assert.equal(next.approved(ORIGIN), false);
    next.approve(ORIGIN);
    assert.equal(next.approved(ORIGIN), true);
    assert.equal(next.approved("https://old.example"), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).approved_origins, [ORIGIN]);
  } finally { next.close(); }
});

test("状态目录经链接跳到别处时拒绝，不写入目标目录", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-link-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "target"), link = path.join(dir, "link");
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  const state = new DeviceState(path.join(link, "agent"));
  assert.throws(() => state.open(), { code: "agent_state_unavailable" });
  assert.deepEqual(fs.readdirSync(target), []);
});

test("Agent 与实际私人房鉴权闭环，无 AI 意图或模型调用", async (t) => {
  const beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0" } });
  t.after(() => beta.close());
  const post = async (route, body) => (await fetch(beta.origin + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const created = await post("/api/room/create", { player_id: "agent-integration" });
  assert.equal(created.ok, true);
  assert.equal((await post("/api/action", { session_token: created.session_token, command: "room.confirm_public_scope",
    params: { acknowledged: true } })).ok, true);
  const bound = await post("/api/model/bind", { session_token: created.session_token,
    acknowledged: true, binding_request_id: randomUUID() });
  assert.equal(bound.ok, true);
  const f = await fixture(t);
  const grant = await f.authorize(beta.origin);
  const body = await f.operation(grant, "seat.activate", { connection: bound.connection });
  const checked = await f.send("/v1/seats/activate", body, grant);
  assert.equal(checked.status, 200);
  assert.equal(beta.host.modelSurface.trackedCount, 0);
  assert.equal(beta.host.modelAdapter, null);
  assert.equal((await post("/api/model/unbind", { session_token: created.session_token })).ok, true);
  const diagnostic = await f.send("/v1/diagnostics/check",
    { schema: "tokengold.agent.status.request.v1", request_id: randomUUID() }, grant);
  assert.equal(diagnostic.status, 502);
  assert.equal(f.agent.active, null);
});

test("已注入的 Codex driver 在本席材料通过后接入，私有 AI 测试不进入牌桌", async (t) => {
  const beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0" } });
  t.after(() => beta.close());
  const post = async (route, body) => (await fetch(beta.origin + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const created = await post("/api/room/create", { player_id: "driver-agent" });
  assert.equal((await post("/api/action", { session_token: created.session_token,
    command: "room.confirm_public_scope", params: { acknowledged: true } })).ok, true);
  const bound = await post("/api/model/bind", { session_token: created.session_token,
    acknowledged: true, binding_request_id: randomUUID() });
  const calls = { connect: 0, test: 0, close: 0, start: 0, stop: 0 };
  const driver = {
    async connect() { calls.connect++; },
    async evaluate() { throw new Error("private test must not evaluate"); },
    status() { return { state: "ready", task_persistence: "memory_only" }; },
    async testAiResponse() {
      calls.test++;
      return {
        schema: "tokengold.driver.private-test.v1", test_id: randomUUID(), status: "completed",
        visibility: "private", text: "我准备好了！让我们开始战斗吧", response_elapsed_ms: 12,
        runtime: { host: "codex_app_server", model: "fake", model_provider: "fake",
          reasoning_effort: "medium", source: "fake" },
      };
    },
    async close() { calls.close++; return { cleanup_ok: true }; },
  };
  const agent = await fixture(t, {
    dependencies: {
      driverFactory: () => driver,
      runnerFactory: () => ({
        start() { calls.start++; },
        status() { return { busy: false }; },
        async stop() { calls.stop++; return { cleanup_ok: true }; },
      }),
    },
  });
  const grant = await agent.authorize(beta.origin);
  const activation = await agent.operation(grant, "seat.activate", { connection: bound.connection });
  const activated = await agent.send("/v1/seats/activate", activation, grant);
  assert.equal(activated.status, 200);
  assert.equal(activated.body.state, "active");
  assert.equal(calls.connect, 1);
  assert.equal(calls.start, 1);
  const status = await agent.status(grant);
  assert.equal(status.body.gates.driver, true);
  assert.equal(status.body.gates.ai_test, false);

  const challenge = await agent.operation(grant, "ai.test");
  const tested = await agent.send("/v1/ai/test", challenge, grant);
  assert.equal(tested.status, 200);
  assert.equal(tested.body.schema, "tokengold.agent.ai.test.result.v1");
  assert.equal(tested.body.visibility, "private");
  assert.equal(tested.body.text, "我准备好了！让我们开始战斗吧");
  assert.equal(calls.test, 1);
  assert.equal((await agent.status(grant)).body.gates.ai_test, true);
  assert.equal(beta.host.modelSurface.trackedCount, 0);

  const revoked = await agent.operation(grant, "seat.revoke", { activation_id: activated.body.activation_id });
  const result = await agent.send("/v1/seats/revoke", revoked, grant);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, state: "inactive", cleanup_ok: true });
  assert.equal(calls.stop, 1);
  assert.equal(calls.close, 1);
});

test("driver 接入失败不会把材料通过误报成就绪", async (t) => {
  const peer = await table(t);
  const agent = await fixture(t, {
    dependencies: {
      driverFactory: () => ({
        async connect() { throw Object.assign(new Error("host"), { code: "driver_host_failed" }); },
        async evaluate() {},
        status() { return { state: "failed" }; },
        async testAiResponse() {},
        async close() { return { cleanup_ok: true }; },
      }),
    },
  });
  const grant = await agent.authorize(peer.origin);
  const body = await agent.operation(grant, "seat.activate", { connection: peer.connection });
  const result = await agent.send("/v1/seats/activate", body, grant);
  assert.equal(result.status, 502);
  assert.deepEqual(result.body, { ok: false, code: "agent_driver_failed" });
  assert.equal(agent.agent.active, null);
});

test("真实 Agent 激活将两个已验证的本席绑定交给不同持久存储，重连只恢复原绑定", async (t) => {
  const beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0" } });
  t.after(() => beta.close());
  const post = async (route, body) => (await fetch(beta.origin + route, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json();
  const a = await post("/api/room/create", { player_id: "scoped-agent-a" });
  assert.equal(a.ok, true);
  const b = await post("/api/room/join", { player_id: "scoped-agent-b", invite_code: a.invite_code });
  assert.equal(b.ok, true);
  const connections = [];
  for (const session of [a, b]) {
    assert.equal((await post("/api/action", { session_token: session.session_token,
      command: "room.confirm_public_scope", params: { acknowledged: true } })).ok, true);
    const bound = await post("/api/model/bind", { session_token: session.session_token,
      acknowledged: true, binding_request_id: randomUUID() });
    assert.equal(bound.ok, true);
    connections.push(bound.connection);
  }
  assert.notEqual(connections[0].model_token, connections[1].model_token);
  let checked = 0, factoryCalls = 0, nextTask = 0;
  const stores = [], resumed = [], requests = [], tasks = new Set();
  const f = await fixture(t, { dependencies: {
    async fetchImpl(...args) {
      const response = await fetch(...args);
      if (response.ok) checked++;
      return response;
    },
    driverFactory(options) {
      assert.equal(checked, ++factoryCalls, "table check must finish before selecting task storage");
      assert.deepEqual(Object.keys(options), ["taskStore"]);
      const store = options.taskStore;
      assert.deepEqual(Object.keys(store), ["load", "save"]);
      stores.push(store);
      return createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT } }, {
        taskStore: store,
        clientFactory(options) {
          requests.push(options);
          const actual = (id) => ({ thread_id: id, model: "fake", model_provider: "fake", reasoning_effort: "medium" });
          return {
            async start() {},
            async startDedicatedThread(input) {
              assert.equal(store.load().state, "creating");
              requests.push(input);
              const id = `agent-owned-${++nextTask}`;
              tasks.add(id);
              return actual(id);
            },
            async resumeThread(id, input) {
              assert.equal(tasks.has(id), true);
              requests.push(input);
              resumed.push(id);
              return actual(id);
            },
            async close() { return { cleanup_ok: true }; },
          };
        },
      });
    },
    runnerFactory: () => fakeRunner(),
  } });
  const grant = await f.authorize(beta.origin);
  const selected = [];
  for (const connection of [connections[0], connections[1], connections[0]]) {
    const request = await f.operation(grant, "seat.activate", { connection });
    const result = await f.send("/v1/seats/activate", request, grant);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.state, "active");
    selected.push(stores.at(-1).load().runtime.thread_id);
    const status = await f.status(grant);
    assert.equal(status.body.gates.driver, true);
    assert.equal(status.body.gates.ai_test, false);
    const revoke = await f.operation(grant, "seat.revoke", { activation_id: result.body.activation_id });
    assert.equal((await f.send("/v1/seats/revoke", revoke, grant)).body.cleanup_ok, true);
  }
  assert.equal(checked, 3);
  assert.equal(factoryCalls, 3);
  assert.equal(nextTask, 2);
  assert.notEqual(selected[0], selected[1]);
  assert.equal(selected[2], selected[0]);
  assert.deepEqual(resumed, [selected[0]]);
  assert.equal(beta.host.modelSurface.trackedCount, 0);
  const saved = fs.readFileSync(path.join(f.directory, "seat-game-tasks.json"), "utf8");
  assert.equal(JSON.parse(saved).entries.length, 2);
  assert.equal(fs.existsSync(path.join(f.directory, "game-task.json")), false);
  for (const secret of [a.session_token, b.session_token, ...connections.map((item) => item.model_token)]) {
    assert.equal(saved.includes(secret), false);
    assert.equal(JSON.stringify(requests).includes(secret), false);
  }
  for (const entry of JSON.parse(saved).entries) assert.equal(JSON.stringify(requests).includes(entry.scope), false);
});

test("牌桌鉴权拒绝时 Agent 不选择任务作用域、不调用 driver 且不分配任务文件", async (t) => {
  const peer = await table(t, (request, response) => {
    response.writeHead(403, { "content-type": "application/json" });
    response.end('{"ok":false}');
  });
  let stores = 0, factories = 0;
  const f = await fixture(t, { dependencies: { driverFactory() { factories++; return fakeDriver(); } } });
  f.agent.device.seatGameTaskStore = () => { stores++; throw new Error("unexpected allocation"); };
  const grant = await f.authorize(peer.origin);
  const request = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const result = await f.send("/v1/seats/activate", request, grant);
  assert.equal(result.body.code, "agent_table_check_failed");
  assert.equal(peer.calls(), 1);
  assert.equal(stores, 0);
  assert.equal(factories, 0);
  assert.equal(f.agent.active, null);
  assert.equal(fs.existsSync(path.join(f.directory, "seat-game-tasks.json")), false);
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function privateResult() {
  return { status: "completed", visibility: "private", text: "我准备好了！让我们开始战斗吧",
    test_id: randomUUID(), response_elapsed_ms: 12,
    runtime: { host: "codex_app_server", model: "fake", model_provider: "fake",
      reasoning_effort: "medium", source: "diagnostic_thread_start" } };
}
function fakeDriver(overrides = {}) {
  return { async connect() {}, async evaluate() { throw new Error("unexpected evaluation"); },
    status() { return { state: "ready" }; }, async testAiResponse() { return privateResult(); },
    async close() { return { cleanup_ok: true }; }, ...overrides };
}
function fakeRunner(overrides = {}) {
  return { start() {}, status() { return { busy: false }; },
    async stop() { return { cleanup_ok: true }; }, ...overrides };
}

test("新版连接回执只展示宿主与档案种类；旧页面仍收 v1", async t => {
  const f = await fixture(t, { dependencies: { driverFactory: () => fakeDriver({ hostKind: "claude_code" }) } });
  const grant = await f.authorize();
  const connect = async (headers = {}) => f.send("/v1/host/connect", await f.operation(grant, "host.connect"),
    { ...grant, headers });
  const headers = { accept: "application/vnd.tokengold.host-connection.v2+json, application/json" };
  const old = await connect();
  assert.equal(old.body.schema, "tokengold.agent.host.connection.v1");
  assert.equal(Object.hasOwn(old.body, "companion"), false);
  const first = await connect(headers);
  assert.equal(first.body.schema, "tokengold.agent.host.connection.v2");
  assert.equal(first.body.connection_id, old.body.connection_id);
  assert.deepEqual(first.body.companion, { host: "claude_code", profile: "default" });
  f.agent.device.saveAiProfile(profileContent("私人昵称"), { expectedRevision: 0 });
  const saved = await connect(headers);
  assert.deepEqual(saved.body.companion, { host: "claude_code", profile: "saved" });
  assert.doesNotMatch(JSON.stringify(saved.body), /私人昵称|profile_id|persona/);
  f.agent.device.readAiProfile = () => { throw new Error("unavailable"); };
  assert.equal((await connect(headers)).body.companion.profile, "unknown");
});
async function activateFixture(f, peer) {
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const result = await f.send("/v1/seats/activate", body, grant);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return { grant, body, id: result.body.activation_id };
}

test("默认 launcher 的 null driverFactory 可启动且不声明模型能力", async (t) => {
  const f = await fixture(t, { dependencies: { driverFactory: configuredDriverFactory({}) } });
  assert.deepEqual((await f.send("/v1/discovery", null, { method: "GET" })).body.capabilities,
    { seat_activation: true, driver: false, ai_test: false, device_connection: false, auto_seat_binding: false, seat_recovery: true });
  assert.deepEqual(await f.agent.stop(), { cleanup_ok: true });
});

test("确认清理后可再次激活；材料模式和 driver 模式均不被初始空 Promise 永久卡住", async (t) => {
  for (const enabled of [false, true]) await t.test(String(enabled), async (t) => {
    const peer = await table(t);
    const f = await fixture(t, { dependencies: enabled
      ? { driverFactory: () => fakeDriver(), runnerFactory: () => fakeRunner() } : {} });
    const { grant, id } = await activateFixture(f, peer);
    const body = await f.operation(grant, "seat.revoke", { activation_id: id });
    assert.deepEqual((await f.send("/v1/seats/revoke", body, grant)).body,
      { ok: true, state: "inactive", cleanup_ok: true });
    const second = await f.operation(grant, "seat.activate", { connection: peer.connection });
    assert.equal((await f.send("/v1/seats/activate", second, grant)).status, 200);
    assert.deepEqual(await f.agent.stop(), { cleanup_ok: true });
    assert.equal(fs.existsSync(path.join(f.directory, "agent.lock")), false);
  });
});

test("runner 或 driver 清理未知时不谎报撤销成功，不再激活且保留独占锁", async (t) => {
  for (const failed of ["runner", "driver", "driver_throw"]) await t.test(failed, async (t) => {
    const peer = await table(t);
    const f = await fixture(t, { dependencies: {
      driverFactory: () => fakeDriver({ async close() {
        if (failed === "driver_throw") throw new Error("private raw failure");
        return { cleanup_ok: failed !== "driver" };
      } }),
      runnerFactory: () => fakeRunner({ async stop() { return { cleanup_ok: failed !== "runner" }; } }),
    } });
    const { grant, id } = await activateFixture(f, peer);
    const body = await f.operation(grant, "seat.revoke", { activation_id: id });
    assert.deepEqual((await f.send("/v1/seats/revoke", body, grant)).body,
      { ok: false, code: "agent_cleanup_failed" });
    const again = await f.operation(grant, "seat.activate", { connection: peer.connection });
    assert.equal((await f.send("/v1/seats/activate", again, grant)).body.code, "agent_cleanup_failed");
    assert.deepEqual(await f.agent.stop(), { cleanup_ok: false });
    assert.equal(fs.existsSync(path.join(f.directory, "agent.lock")), true);
    const duplicate = new LocalAgent({ stateDirectory: f.directory, port: 0 });
    await assert.rejects(duplicate.start(), { code: "agent_already_running" });
  });
});

test("撤销发生在 driver.connect 等待中时，迟到 ready 不得启动 runner", { timeout: 5_000 }, async (t) => {
  const peer = await table(t), entered = deferred(), finished = deferred();
  let starts = 0, closes = 0;
  const f = await fixture(t, { dependencies: {
    driverFactory: () => fakeDriver({ async connect() { entered.resolve(); await finished.promise; },
      async close() { closes++; finished.resolve(); return { cleanup_ok: true }; } }),
    runnerFactory: () => fakeRunner({ start() { starts++; } }),
  } });
  const grant = await f.authorize(peer.origin);
  const body = await f.operation(grant, "seat.activate", { connection: peer.connection });
  const pending = f.send("/v1/seats/activate", body, grant);
  await entered.promise;
  const revoke = await f.operation(grant, "seat.revoke", { activation_id: f.agent.active.id });
  assert.equal((await f.send("/v1/seats/revoke", revoke, grant)).status, 200);
  assert.equal((await pending).body.code, "agent_activation_cancelled");
  assert.equal(starts, 0);
  assert.equal(closes, 1);
  assert.equal(f.agent.active, null);
});

test("没有网页轮询时授权到期仍取消后台 driver 和 runner", { timeout: 5_000 }, async (t) => {
  const peer = await table(t), stopped = deferred();
  let checks, closed = false;
  const f = await fixture(t, { dependencies: {
    driverFactory: () => fakeDriver({ async close() { closed = true; return { cleanup_ok: true }; } }),
    runnerFactory: (options) => { checks = options; return fakeRunner({
      async stop() { stopped.resolve(); return { cleanup_ok: true }; },
    }); },
  } });
  await activateFixture(f, peer);
  assert.equal(checks.isAuthorized(), true);
  f.advance(AGENT_LIMITS.grantMs + 1);
  assert.equal(checks.isAuthorized(), false);
  await stopped.promise;
  assert.equal(await f.agent.driverCleanup, true);
  assert.equal(closed, true);
  assert.equal(f.agent.active, null);
});

test("私测与后台回合互斥，重复操作只调用一次，失败与过期回放不能沿用绿灯", async (t) => {
  const peer = await table(t), entered = deferred(), released = deferred();
  let busy = true, calls = 0, options;
  const f = await fixture(t, { dependencies: {
    driverFactory: () => fakeDriver({ async testAiResponse() {
      calls++; entered.resolve(); await released.promise;
      if (calls > 1) throw new Error("raw private failure");
      return privateResult();
    } }),
    runnerFactory: (input) => { options = input; return fakeRunner({ status: () => ({ busy }) }); },
  } });
  const { grant } = await activateFixture(f, peer);
  let body = await f.operation(grant, "ai.test");
  assert.equal((await f.send("/v1/ai/test", body, grant)).body.code, "agent_driver_not_ready");
  assert.equal(calls, 0);
  busy = false;
  body = await f.operation(grant, "ai.test");
  const first = f.send("/v1/ai/test", body, grant);
  await entered.promise;
  assert.equal(options.isAvailable(), false);
  assert.equal(options.isAuthorized(), true);
  const duplicate = f.send("/v1/ai/test", body, grant);
  released.resolve();
  const result = await first;
  assert.equal(result.status, 200);
  assert.deepEqual((await duplicate).body, result.body);
  assert.equal(calls, 1);
  assert.equal(options.isAvailable(), true);
  assert.equal((await f.status(grant)).body.gates.ai_test, true);
  const next = await f.operation(grant, "ai.test");
  assert.equal((await f.send("/v1/ai/test", next, grant)).body.code, "agent_ai_test_failed");
  assert.equal((await f.status(grant)).body.gates.ai_test, false);
  assert.equal((await f.send("/v1/ai/test", body, grant)).body.code, "agent_activation_cancelled");
});

test("私测在撤销后迟到不返回正文且不能跨 grant 复用", async (t) => {
  const peer = await table(t), entered = deferred(), released = deferred();
  const f = await fixture(t, { dependencies: {
    driverFactory: () => fakeDriver({ async testAiResponse() {
      entered.resolve(); await released.promise; return privateResult();
    }, async close() { released.resolve(); return { cleanup_ok: true }; } }),
    runnerFactory: () => fakeRunner(),
  } });
  const { grant, id } = await activateFixture(f, peer);
  const other = await f.authorize(peer.origin);
  const otherBody = await f.operation(other, "ai.test");
  assert.equal((await f.send("/v1/ai/test", otherBody, other)).body.code, "agent_driver_not_ready");
  const body = await f.operation(grant, "ai.test");
  const pending = f.send("/v1/ai/test", body, grant);
  await entered.promise;
  const revoke = await f.operation(grant, "seat.revoke", { activation_id: id });
  assert.equal((await f.send("/v1/seats/revoke", revoke, grant)).status, 200);
  assert.deepEqual((await pending).body, { ok: false, code: "agent_activation_cancelled" });
});

test("来源断开或设备关闭在慢清理前就撤销免确认配对资格", { timeout: 5_000 }, async (t) => {
  for (const operation of ["origin.disconnect", "device.disable"]) await t.test(operation, async (t) => {
    const peer = await table(t), entered = deferred(), released = deferred();
    const f = await fixture(t, { dependencies: {
      driverFactory: () => fakeDriver({ async close() {
        entered.resolve(); await released.promise; return { cleanup_ok: true };
      } }), runnerFactory: () => fakeRunner(),
    } });
    const { grant } = await activateFixture(f, peer);
    let pending;
    if (operation === "origin.disconnect") {
      const body = await f.operation(grant, operation);
      pending = f.send("/v1/origin/disconnect", body, grant);
    } else {
      const page = await f.approvalPage();
      pending = f.send("/v1/local/device/disable", { csrf_token: page.csrf, decision: "disable" },
        { origin: f.agent.origin, headers: { cookie: page.cookie } });
    }
    await entered.promise;
    try {
      assert.equal(f.agent.device.approved(peer.origin), false);
      const pair = await f.begin(peer.origin);
      assert.equal(pair.state, "pending_local_approval");
      assert.equal((await f.complete(pair)).body.code, "agent_pairing_pending");
      assert.equal(f.agent.grants.size, 0);
      assert.equal((await f.status(grant)).status, 403);
    } finally { released.resolve(); }
    assert.equal((await pending).status, 200);
    assert.equal(f.agent.grants.size, 0);
  });
});
