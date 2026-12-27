"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { USAGE_SCOPE_HEADER } = require("../src/shared/model-connection-file.cjs");
const deferred = () => Promise.withResolvers();
async function observed(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("expected fixture boundary was not reached")), 1000);
  })]); } finally { clearTimeout(timer); }
}
const content = (persona = "原人格") => ({ global: { name: "军师", avatar: "AI", persona },
  games: { holdem: { identity: { name: null, avatar: null, persona: null },
    behavior: { mode: "default", max_public_speeches_per_hand: 6, max_wait_ms: 25000 } } } });

async function fixture(t, options = {}) {
  let at = Date.now(), agent, runner;
  const counts = { connects: 0, closes: 0, runners: 0, evaluations: 0, tests: 0, checks: 0 };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-seat-recovery-"));
  const surface = new CommandSurface({ now: () => at });
  const core = new InProcessCoreClient({ surface });
  const host = new TableWebHost({ core, now: () => at, modelBindingEnabled: true });
  t.after(async () => {
    options.release?.();
    const result = await agent?.stop();
    await host.stop();
    const target = path.resolve(directory), temp = path.resolve(os.tmpdir()) + path.sep;
    assert.ok(target.startsWith(temp) && path.basename(target).startsWith("tokengold-seat-recovery-"));
    if (!agent || result.cleanup_ok) fs.rmSync(target, { recursive: true });
    if (agent) assert.equal(result.cleanup_ok, true);
  });
  const origin = await host.start({ port: 0 });
  const table = async (route, body) => {
    const r = await fetch(origin + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const act = (session, command, params = {}) => table("/api/action", { session_token: session, command, params });
  const a = (await table("/api/room/create", { player_id: "recovery_a", table_rules_version: "table-rules-v1" })).body;
  assert.equal(a.ok, true);
  const b = (await table("/api/room/join", { player_id: "recovery_b", invite_code: a.invite_code })).body;
  assert.equal(b.ok, true);
  for (const seat of [a, b]) assert.equal((await act(seat.session_token, "room.confirm_public_scope", { acknowledged: true })).status, 200);
  const bind = async (session) => {
    const r = await table("/api/model/bind", { session_token: session, acknowledged: true, binding_request_id: randomUUID() });
    assert.equal(r.status, 200); return r.body;
  };
  const bound = await bind(a.session_token);
  agent = new LocalAgent({ stateDirectory: directory, port: 0 }, {
    now: () => at,
    fetchImpl: async (url, init) => {
      if (url.endsWith("/api/model/check")) counts.checks++;
      return options.fetchWrapper ? options.fetchWrapper(url, init, fetch) : fetch(url, init);
    },
    driverFactory: options.noDriver ? null : () => ({
      async connect() { counts.connects++; }, status() { return { state: "ready" }; },
      async evaluate(input) {
        counts.evaluations++;
        assert.equal(JSON.stringify(input).includes(bound.connection.model_token), false);
        return options.evaluate ? options.evaluate(input) : { output: { kind: "public_speech", text: "恢复协议脚本气泡" } };
      },
      async testAiResponse() { counts.tests++; throw new Error("no private model invocation"); },
      async close() { counts.closes++; return { cleanup_ok: true }; },
    }),
    runnerFactory: (input) => {
      counts.runners++;
      runner = createSeatRunner(input);
      // Real model command lifecycle, but no background schedule or real model.
      return { ...runner, start() {} };
    },
  });
  await agent.start();
  const send = async (route, body, grant) => {
    const r = await fetch(agent.origin + route, { method: "POST", headers: {
      "content-type": "application/json", "x-tokengold-agent-protocol": "1", Origin: grant?.origin ?? origin,
      ...(grant?.auth ? { Authorization: grant.auth } : {}),
    }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const authorize = async (target = origin) => {
    agent.device.approve(target);
    const verifier = randomBytes(32).toString("base64url"), g = { origin: target };
    const pair = await send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1", request_id: randomUUID(),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), challenge_method: "S256" }, g);
    assert.equal(pair.status, 200);
    const r = await send(`/v1/pairings/${pair.body.pairing_id}/complete`, {
      schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: verifier,
    }, g);
    assert.equal(r.status, 200);
    return { ...g, auth: `TokenGold ${r.body.grant_id}.${verifier}`, value: agent.grants.get(r.body.grant_id) };
  };
  const request = async (grant, operation, extra = {}) => {
    const c = await send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1", request_id: randomUUID(), operation }, grant);
    assert.equal(c.status, 200);
    return { schema: `tokengold.agent.${operation}.v1`, operation_id: randomUUID(),
      challenge_id: c.body.challenge_id, nonce: c.body.nonce, ...extra };
  };
  const routes = { "seat.activate": "/v1/seats/activate", "seat.resume": "/v1/seats/resume", "seat.revoke": "/v1/seats/revoke",
    "host.connect": "/v1/host/connect", "origin.disconnect": "/v1/origin/disconnect" };
  const op = async (grant, operation, extra) => send(routes[operation], await request(grant, operation, extra), grant);
  const status = async (grant) => (await send("/v1/status", { schema: "tokengold.agent.status.request.v1", request_id: randomUUID() }, grant)).body;
  const recover = (session = a.session_token, bindingId = bound.binding.binding_id) => table("/api/model/recover", {
    session_token: session, expected_binding_id: bindingId, acknowledged: true,
  });
  const old = await authorize();
  if (!options.noDriver && !options.legacySeat) assert.equal((await op(old, "host.connect")).status, 200);
  let profileBinding;
  if (options.profile) {
    const profile = agent.device.saveAiProfile(content(), { expectedRevision: 0 });
    const config = await act(a.session_token, "ai.configure", { expected_revision: 0, configuration: {
      name: "军师", avatar: "AI", maxPublicPerHand: 6, responseTimeoutMs: 25000,
    } });
    assert.equal(config.status, 200);
    profileBinding = { profile_id: profile.profile_id, revision: 1, configuration_revision: config.body.result.configuration.revision };
  }
  const activation = await request(old, "seat.activate", { connection: bound.connection,
    ...(options.limits && { usage_policy: options.limits }),
    ...(profileBinding ? { profile_binding: profileBinding } : {}) });
  const active = await send(routes["seat.activate"], activation, old);
  assert.equal(active.status, 200);
  const fresh = await authorize();
  return { agent, host, core, counts, a, b, bound, old, fresh, activation, act, table, bind, send, op, request, status, recover,
    authorize, runner: () => runner, advance: (ms) => { at += ms; } };
}

for (const legacy of [false, true]) test(`同席换令牌重绑，${legacy ? "旧桌等首次权威事件核对" : "新桌首次事件前恢复已耗尽额度"}`, async t => {
  const limits = { mode: "standard", per_hand: 1, per_session: 1 };
  const routes = [], commands = [];
  let malformed = false;
  const f = await fixture(t, { legacySeat: true, limits, async fetchWrapper(url, init, send) {
    routes.push(new URL(url).pathname);
    if (url.endsWith("/api/model/command")) {
      const { command, params } = JSON.parse(init.body);
      commands.push([command, params.skip_work]);
    }
    if (!url.endsWith("/api/model/check")) return send(url, init);
    assert.equal(init.headers[USAGE_SCOPE_HEADER], "v1");
    if (legacy) delete init.headers[USAGE_SCOPE_HEADER];
    const response = await send(url, init);
    if (!malformed) return response;
    return new Response(response.body, { headers: { [USAGE_SCOPE_HEADER]: "v1.bad" } });
  } });
  const speak = text => f.act(f.b.session_token, "chat.say", { text, idempotency_key: randomUUID() });
  assert.equal(f.agent.usageSessions.size, 0);
  assert.equal((await speak("第一次提问")).status, 200);
  assert.deepEqual(await f.runner().tick(), { claimed: 1, resolved: 1 });
  const usage = f.runner().usage(true), hand = f.runner().handUsage(true);
  assert.equal(usage.calls, 1);
  assert.equal(f.counts.evaluations, 1);
  assert.equal((await f.op(f.old, "seat.revoke", { activation_id: f.agent.active.id })).status, 200);
  const { connection } = await f.bind(f.a.session_token);
  assert.notEqual(connection.model_token, f.bound.connection.model_token);
  const activate = () => f.op(f.fresh, "seat.activate", { connection, usage_policy: limits });
  if (!legacy) {
    malformed = true;
    assert.equal((await activate()).body.code, "agent_table_check_failed");
    assert.equal(f.counts.connects, 1);
    malformed = false;
  }
  routes.length = 0;
  assert.equal((await activate()).status, 200);
  assert.deepEqual(routes, ["/api/model/check"]);
  assert.equal(f.agent.usageSessions.size, 1);
  if (legacy) {
    assert.equal(f.runner().usage().hand_index, null);
    assert.equal(f.runner().handUsage(), null);
  } else {
    assert.deepEqual(f.runner().usage(true), usage);
    assert.deepEqual(f.runner().handUsage(true), hand);
  }
  f.advance(5001);
  assert.equal((await speak("下一条公开消息")).status, 200);
  commands.length = 0;
  // 新桌在认证检查后就知道整场额度已尽。旧桌直到启动一次权威回合
  // 才能认出原席并静默清理。两条路径都不能再调模型。
  assert.deepEqual(await f.runner().tick(), legacy ? { claimed: 1, resolved: 1 } : { claimed: 0, resolved: 0 });
  assert.deepEqual(commands, legacy
    ? [["ai.take_intents", undefined], ["ai.start", undefined], ["ai.resolve", undefined]]
    : [["ai.take_intents", "session"]]);
  assert.deepEqual(await f.runner().tick(), { claimed: 0, resolved: 0 });
  assert.deepEqual(commands.at(-1), ["ai.take_intents", "session"]);
  assert.equal(f.counts.evaluations, 1);
  assert.deepEqual(f.runner().usage(true), { ...usage, skipped_budget: 1 });
});

test("刷新协议：真人取回原绑定后只转移控制，不换token/driver/runner/人格快照", async (t) => {
  const f = await fixture(t, { profile: true });
  const seat = f.agent.active, host = f.agent.hostConnection, before = { ...f.counts };
  f.agent.device.saveAiProfile(content("尚未采用的新人格"), { expectedRevision: 1 });
  seat.aiTest = host.aiTest = true; seat.aiTestId = host.aiTestId = randomUUID();
  assert.equal((await f.status(f.fresh)).seat.state, "in_use");
  const recovered = await f.recover();
  assert.equal(recovered.status, 200);
  assert.deepEqual(recovered.body, f.bound, "恢复不能铸造第二份绑定");
  const body = await f.request(f.fresh, "seat.resume", { connection: recovered.body.connection });
  const resumed = await f.send("/v1/seats/resume", body, f.fresh);
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.activation_id, seat.id);
  assert.equal(resumed.body.profile_revision, 1);
  assert.equal(f.agent.active, seat); assert.equal(f.agent.hostConnection, host);
  assert.equal(seat.grant, f.fresh.value); assert.equal(host.grant, f.fresh.value);
  assert.equal(seat.profileSnapshot.identity.persona, "原人格");
  assert.deepEqual(f.counts, { ...before, checks: before.checks + 1 });
  assert.deepEqual((await f.send("/v1/seats/resume", body, f.fresh)).body, resumed.body);
  assert.equal(f.counts.checks, before.checks + 1, "同操作回执重放不再核验或转交");
  const current = await f.status(f.fresh), previous = await f.status(f.old);
  assert.equal(current.gates.driver, true); assert.equal(current.gates.ai_test, false);
  assert.equal(current.host_connection.driver_ready, true); assert.equal(current.host_connection.ai_test, false);
  assert.deepEqual(previous.seat, { state: "in_use" });
  assert.deepEqual(previous.host_connection, { state: "in_use", driver_ready: false, ai_test: false });
  assert.doesNotMatch(JSON.stringify({ current, previous, response: resumed.body }), /model_token|原人格|profile_id|thread_id/);
  assert.equal((await f.send("/v1/seats/activate", f.activation, f.old)).body.code, "agent_activation_cancelled");
  assert.equal((await f.op(f.old, "seat.revoke", { activation_id: seat.id })).body.code, "agent_activation_rejected");
  assert.equal((await f.op(f.fresh, "seat.revoke", { activation_id: seat.id })).status, 200);
  assert.equal(f.agent.active, null); assert.equal(f.agent.hostConnection, host);
});

test("默认未配置driver也可恢复材料控制，但不伪造设备或模型就绪", async (t) => {
  const f = await fixture(t, { noDriver: true });
  const result = await f.op(f.fresh, "seat.resume", { connection: f.bound.connection });
  assert.equal(result.status, 200); assert.equal(result.body.state, "material_accepted_waiting_driver");
  const status = await f.status(f.fresh);
  assert.equal(status.gates.seat_credential, true); assert.equal(status.gates.driver, false);
  assert.equal(status.host_connection.state, "inactive"); assert.equal(f.agent.hostConnection, null);
  assert.equal(f.counts.connects, 0); assert.equal(f.counts.evaluations, 0); assert.equal(f.counts.runners, 0);
});

for (const kind of ["wrong_seat", "wrong_binding", "revoked", "rotated", "left", "model_as_player"]) {
  test(`取回原绑定拒绝${kind}，没有新绑定`, async (t) => {
    const f = await fixture(t);
    let session = f.a.session_token, id = f.bound.binding.binding_id;
    if (kind === "wrong_seat") session = f.b.session_token;
    if (kind === "model_as_player") session = f.bound.connection.model_token;
    if (kind === "wrong_binding") id = "model-binding-" + randomUUID();
    if (kind === "revoked") await f.table("/api/model/unbind", { session_token: session });
    if (kind === "rotated") await f.bind(session);
    if (kind === "left") await f.act(session, "seat.leave");
    const size = f.host.modelBindings.size, binding = [...f.host.modelBindings.values()][0];
    const result = await f.recover(session, id);
    assert.equal(result.status, 403); assert.equal(result.body.connection, undefined);
    assert.equal(f.host.modelBindings.size, size); assert.equal([...f.host.modelBindings.values()][0], binding);
  });
}

test("取回原绑定严格输入，不接受自动确认或额外字段", async (t) => {
  const f = await fixture(t);
  const valid = { session_token: f.a.session_token, expected_binding_id: f.bound.binding.binding_id, acknowledged: true };
  for (const body of [{ ...valid, acknowledged: false }, { ...valid, extra: true }, { session_token: valid.session_token }]) {
    assert.equal((await f.table("/api/model/recover", body)).status, 400);
  }
  assert.equal(f.host.modelBindings.size, 1);
});

for (const action of ["unbind", "rotate"]) test(`真人核验期间${action}，旧成功不能取回旧能力`, { timeout: 5000 }, async (t) => {
  const release = deferred(), entered = deferred();
  const f = await fixture(t, { release: release.resolve });
  const dispatch = f.core.dispatch.bind(f.core);
  let holding = true;
  f.core.dispatch = async (...args) => {
    const result = await dispatch(...args);
    if (holding && args[0] === "view.hand") { entered.resolve(); await release.promise; }
    return result;
  };
  const pending = f.recover(); await observed(entered.promise);
  holding = false;
  if (action === "unbind") await f.table("/api/model/unbind", { session_token: f.a.session_token });
  else await f.bind(f.a.session_token);
  release.resolve();
  const result = await pending;
  assert.equal(result.status, 403); assert.equal(result.body.connection, undefined);
});

for (const kind of ["other_token", "other_origin", "revoked_binding", "invalid_connection"]) {
  test(`恢复控制拒绝${kind}，不改变原席且不调用模型`, async (t) => {
    const f = await fixture(t);
    const seat = f.agent.active, host = f.agent.hostConnection, before = { ...f.counts };
    let connection = f.bound.connection, grant = f.fresh;
    if (kind === "other_token") connection = (await f.bind(f.b.session_token)).connection;
    if (kind === "other_origin") { grant = await f.authorize("https://other.example"); connection = { ...connection, table_origin: grant.origin }; }
    if (kind === "revoked_binding") await f.table("/api/model/unbind", { session_token: f.a.session_token });
    if (kind === "invalid_connection") connection = { ...connection, cwd: "forbidden" };
    const result = await f.op(grant, "seat.resume", { connection });
    assert.notEqual(result.status, 200);
    assert.equal(f.agent.active, seat); assert.equal(seat.grant, f.old.value); assert.equal(f.agent.hostConnection, host);
    assert.equal(f.counts.evaluations, 0); assert.equal(f.counts.connects, before.connects); assert.equal(f.counts.closes, 0);
    assert.equal(f.counts.checks, before.checks + (kind === "revoked_binding" ? 1 : 0));
  });
}

test("恢复挑战绑定grant/operation；参数冲突或已转交的旧回执拒绝", async (t) => {
  const f = await fixture(t);
  const body = await f.request(f.fresh, "seat.resume", { connection: f.bound.connection });
  assert.equal((await f.send("/v1/seats/resume", body, f.old)).body.code, "agent_challenge_rejected");
  assert.equal((await f.send("/v1/seats/resume", { ...body, profile_binding: {} }, f.fresh)).body.code, "agent_invalid_request");
  assert.equal((await f.send("/v1/seats/resume", body, f.fresh)).status, 200);
  assert.equal((await f.send("/v1/seats/resume", { ...body, nonce: "different" }, f.fresh)).body.code, "agent_operation_conflict");
  const next = await f.authorize();
  assert.equal((await f.op(next, "seat.resume", { connection: f.bound.connection })).status, 200);
  assert.equal((await f.send("/v1/seats/resume", body, f.fresh)).body.code, "agent_activation_cancelled");
  assert.equal(f.agent.active.grant, next.value);
});

test("恢复后旧grant过期不停止新归属，新grant撤权仍清理同一资源", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.op(f.fresh, "seat.resume", { connection: f.bound.connection })).status, 200);
  const seat = f.agent.active, host = f.agent.hostConnection;
  f.old.value.expires = 0;
  assert.equal((await f.status(f.fresh)).gates.driver, true);
  assert.equal(f.agent.active, seat); assert.equal(f.agent.hostConnection, host);
  assert.equal(f.counts.closes, 0);
  assert.equal((await f.op(f.fresh, "origin.disconnect")).status, 200);
  assert.equal(f.agent.active, null); assert.equal(f.agent.hostConnection, null);
  assert.equal(f.counts.closes, 2);
});

for (const blocked of ["cleanup", "private_test", "foreign_host"]) test(`恢复遇${blocked}不转移也不产生远端检查`, async (t) => {
  const f = await fixture(t);
  const seat = f.agent.active, host = f.agent.hostConnection, before = f.counts.checks;
  if (blocked === "cleanup") f.agent.driverCleanupOk = false;
  if (blocked === "private_test") seat.testing = true;
  if (blocked === "foreign_host") host.grant = f.fresh.value;
  try {
    assert.notEqual((await f.op(f.fresh, "seat.resume", { connection: f.bound.connection })).status, 200);
    assert.equal(seat.grant, f.old.value); assert.equal(f.counts.checks, before);
  } finally { f.agent.driverCleanupOk = true; seat.testing = false; host.grant = f.old.value; }
});

for (const event of ["revoke", "disconnect", "new_grant_expired", "old_grant_expired", "timeout", "second_resume"]) {
  test(`核验在途${event}不被迟到成功覆盖`, { timeout: 5000 }, async (t) => {
    let holding = false;
    const entered = deferred(), release = deferred();
    const f = await fixture(t, { release: release.resolve, fetchWrapper: async (url, init, next) => {
      const response = await next(url, init);
      if (holding && url.endsWith("/api/model/check")) { entered.resolve(); await release.promise; }
      return response;
    } });
    const seat = f.agent.active;
    const body = await f.request(f.fresh, "seat.resume", { connection: f.bound.connection });
    holding = true;
    const pending = f.send("/v1/seats/resume", body, f.fresh);
    await observed(entered.promise);
    assert.deepEqual(await f.runner().tick(), { claimed: 0, resolved: 0 }, "核验期间不能新领取");
    assert.equal((await f.op(f.old, "host.connect")).body.code, "agent_driver_in_use");
    if (event === "revoke") assert.equal((await f.op(f.old, "seat.revoke", { activation_id: seat.id })).status, 200);
    if (event === "disconnect") assert.equal((await f.op(f.old, "origin.disconnect")).status, 200);
    if (event === "new_grant_expired") f.fresh.value.expires = 0;
    if (event === "old_grant_expired") f.old.value.expires = 0;
    if (event === "timeout") f.advance(3000);
    if (event === "second_resume") assert.equal((await f.op(f.fresh, "seat.resume", { connection: f.bound.connection })).body.code, "agent_driver_in_use");
    holding = false; release.resolve();
    const result = await pending;
    if (event === "second_resume") { assert.equal(result.status, 200); assert.equal(seat.grant, f.fresh.value); }
    else { assert.notEqual(result.status, 200); assert.notEqual(seat.grant, f.fresh.value); }
    assert.equal(f.counts.evaluations, 0);
  });
}

test("旧式直接本席在恢复核验期间不能启动私测", { timeout: 5000 }, async (t) => {
  let holding = false;
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { legacySeat: true, release: release.resolve, fetchWrapper: async (url, init, next) => {
    const response = await next(url, init);
    if (holding && url.endsWith("/api/model/check")) { entered.resolve(); await release.promise; }
    return response;
  } });
  assert.equal(f.agent.hostConnection, null);
  const seat = f.agent.active;
  holding = true;
  const pending = f.op(f.fresh, "seat.resume", { connection: f.bound.connection });
  await observed(entered.promise);
  const result = await f.send("/v1/ai/test", await f.request(f.old, "ai.test"), f.old);
  // Release before asserting so the failing regression still cleans up normally.
  holding = false; release.resolve();
  const resumed = await pending;
  assert.equal(result.body.code, "agent_driver_not_ready");
  assert.equal(f.counts.tests, 0);
  assert.equal(resumed.status, 200);
  assert.equal(f.agent.active, seat); assert.equal(seat.grant, f.fresh.value);
  assert.equal((await f.status(f.fresh)).gates.ai_test, false);
});

test("原评估在转交前已启动，恢复保持同一个runner且最终只公开一次", { timeout: 5000 }, async (t) => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { release: release.resolve, evaluate: async () => {
    entered.resolve(); await release.promise;
    return { output: { kind: "public_speech", text: "恢复后同一评估只说一次" } };
  } });
  for (const player of [f.a, f.b]) assert.equal((await f.act(player.session_token, "seat.ready", { ready: true })).status, 200);
  await f.core.dispatch("hand.evaluate_start"); f.advance(3500);
  assert.equal((await f.core.dispatch("hand.start_if_due")).started, true);
  const tick = f.runner().tick(); await observed(entered.promise);
  const before = { ...f.counts }, runner = f.agent.active.runner;
  assert.equal((await f.op(f.fresh, "seat.resume", { connection: f.bound.connection })).status, 200);
  assert.equal(f.agent.active.runner, runner); assert.equal(f.counts.connects, before.connects);
  release.resolve(); assert.deepEqual(await tick, { claimed: 1, resolved: 1 });
  const view = await f.core.dispatch("view.projection");
  assert.equal(view.public_timeline.length, 1);
  assert.equal(view.public_timeline[0].payload.text, "恢复后同一评估只说一次");
  assert.equal(f.counts.evaluations, 1); assert.equal(f.counts.tests, 0);
});
