"use strict";

// 配置接线的真实 HTTP 边界。模型回填均由本测试写固定文本，不调用 driver 或真实模型。
const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { CommandSurface, SEAT_AUTHORIZED } = require("../src/authority/command-surface.cjs");
const { createCommandServer, DEFAULT_AUTHORITY_TOKEN } = require("../src/authority/command-server.cjs");
const { CREDENTIAL_COMMANDS, HOST_COMMANDS, HUMAN_COMMANDS, MODEL_COMMANDS } = require("../src/authority/host-surface.cjs");
const { InProcessCoreClient, HttpCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost, BROWSER_ACTIONS, MODEL_COMMAND_TOKEN_HEADER } = require("../src/host/table-web-host.cjs");
const { requestEnvelope } = require("../src/contract/adapter-contract.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");
const viewModel = require("../src/host/table-view-model.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { LOCAL_TEST_WINDOW_MS } = require("../src/shared/test-table-timing.cjs");

const CONFIGURATION = Object.freeze({ name: " 我的 AI ", avatar: "🦊", maxPublicPerHand: 6, responseTimeoutMs: 25_000 });
const configurationParams = (expectedRevision = 0, overrides = {}) => ({
  expected_revision: expectedRevision, configuration: { ...CONFIGURATION, ...overrides },
});
const acceptedConfiguration = (revision = 1, overrides = {}) => ({
  revision, name: CONFIGURATION.name, avatar: CONFIGURATION.avatar,
  max_public_per_hand: 6, response_timeout_ms: 25_000, ...overrides,
});
const resultOf = (response) => {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.ok, true);
  return response.body.result;
};

async function fixture(t, transport, options = {}) {
  let at = 1_000_000;
  const now = () => at;
  const surface = new CommandSurface({ ...options, now, deckFactory: () => stackedDeck([
    "As", "Kd", "Qh", "Jc", "Ts", "9d", "2c", "3d", "4h", "5s", "6c",
  ]) });
  let service = null;
  let host = null;
  // 一个清理钩子保证先停协调器，再释放它使用的核心端口；启动中途失败同样收尾。
  t.after(async () => {
    try { if (host !== null) await host.stop(); }
    finally { if (service !== null) await service.stop(); }
  });
  let core;
  if (transport === "http") {
    service = createCommandServer({ surface, dueWork: false });
    const coreOrigin = await service.start({ host: "127.0.0.1", port: 0 });
    core = new HttpCoreClient({ origin: coreOrigin, token: DEFAULT_AUTHORITY_TOKEN });
  } else {
    core = new InProcessCoreClient({ surface });
  }
  host = new TableWebHost({ core, now, modelBindingEnabled: true });
  const origin = await host.start({ port: 0 });
  const post = async (route, body, headers = {}) => {
    const response = await fetch(`${origin}${route}`, { method: "POST",
      headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const act = (seat, command, params = {}) => post("/api/action", { session_token: seat?.session_token, command, params });
  const view = async (seat) => {
    const response = await post("/api/view", { session_token: seat.session_token, connection_id: seat.connection_id });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.view;
  };
  const created = await post("/api/room/create", { player_id: "p1", table_rules_version: "rules-v1" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const joined = await post("/api/room/join", { player_id: "p2", invite_code: created.body.invite_code });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const seats = [created.body, joined.body];
  for (const seat of seats) resultOf(await act(seat, "room.confirm_public_scope", { acknowledged: true }));
  const bind = async (seat) => {
    const response = await post("/api/model/bind", { session_token: seat.session_token,
      acknowledged: true, binding_request_id: randomUUID() });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.connection.model_token;
  };
  const model = (token, command, params = {}) => post("/api/model/command", requestEnvelope(command, params),
    { [MODEL_COMMAND_TOKEN_HEADER]: token });
  const start = async (token) => {
    const taken = resultOf(await model(token, "ai.take_intents"));
    assert.equal(taken.seats_polled, 1);
    assert.ok(taken.intents.length > 0, "真实权威必须产生可领取工作");
    return resultOf(await model(token, "ai.start", { intent_id: taken.intents[0].intent_id }));
  };
  const begin = async () => {
    for (const seat of seats) resultOf(await act(seat, "seat.ready", { ready: true }));
    await core.dispatch("hand.evaluate_start");
    at += TABLE_LIFECYCLE_V1.readyCountdownMs;
    assert.equal((await core.dispatch("hand.start_if_due")).started, true);
  };
  const auth = (seat) => ({ seat_id: seat.seat_id,
    recovery_credential: surface.orchestrator.rooms.requireSeat(seat.seat_id).recovery_credential });
  return { surface, core, host, origin, now, advance: (ms) => { at += ms; }, seats, act, view, bind, model, start, begin, auth };
}

test("the local test hand and its two replies use 60 seconds without changing the saved profile", async t => {
  const f = await fixture(t, "in_process", { actionTimeoutMs: LOCAL_TEST_WINDOW_MS, testWindowMs: LOCAL_TEST_WINDOW_MS });
  const [a, b] = f.seats;
  for (const seat of [a, b]) {
    assert.equal(resultOf(await f.act(seat, "ai.configure", configurationParams())).configuration.response_timeout_ms, 25_000);
  }
  const [tokenA, tokenB] = await Promise.all([f.bind(a), f.bind(b)]);
  await f.begin();
  const opened = f.now();
  const releaseB = await f.start(tokenB);
  assert.equal(releaseB.model_context.hand.action_deadline_at, opened + LOCAL_TEST_WINDOW_MS);
  assert.equal(releaseB.model_context.source_event.response_deadline_at, opened + LOCAL_TEST_WINDOW_MS);
  const runner = createSeatRunner({ connection: { origin: f.origin, token: tokenA }, testWindowMs: LOCAL_TEST_WINDOW_MS, now: f.now,
    driver: { async evaluate({ timeoutMs, modelContext }) {
      assert.equal(timeoutMs, LOCAL_TEST_WINDOW_MS);
      assert.equal(modelContext.source_event.test_response_window_ms, LOCAL_TEST_WINDOW_MS);
      f.advance(40_000);
      return { output: { kind: "public_speech", text: "四十秒仍然可以发言。" } };
    } } });
  t.after(() => runner.stop());
  assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
  f.advance(20_000);
  const expired = resultOf(await f.model(tokenB, "ai.resolve", {
    turn_id: releaseB.started.turn_id, decision: "public_speech", text: "第六十秒已经到期。",
  }));
  assert.equal(expired.resolved.turn_id, releaseB.started.turn_id);
  const discarded = f.surface.orchestrator.ai.events.find(event =>
    event.type === "SEAT_AI_OUTPUT_DISCARDED" && event.payload.turn_id === releaseB.started.turn_id);
  assert.equal(discarded?.payload.reason, "response_timeout");
  for (const seat of [a, b]) assert.deepEqual((await f.view(seat)).messages.map(m => m.text), ["四十秒仍然可以发言。"]);
});

test("ai.configure 仅归真人/宿主/本席凭据/浏览器清单，不开放模型命令", () => {
  for (const list of [SEAT_AUTHORIZED, HOST_COMMANDS, HUMAN_COMMANDS, CREDENTIAL_COMMANDS, BROWSER_ACTIONS]) {
    assert.equal(list.filter((command) => command === "ai.configure").length, 1);
  }
  assert.equal(MODEL_COMMANDS.includes("ai.configure"), false);
});

test("命令只直接委派三个内核字段并原样返回；无凭据不能调用内核", () => {
  const surface = new CommandSurface();
  const created = surface.dispatch("room.create", { player_id: "p1", table_rules_version: "rules-v1" });
  const configuration = { ...CONFIGURATION };
  const calls = [];
  const receipt = { seat_id: created.seat.seat_id, configuration: acceptedConfiguration() };
  surface.orchestrator.ai.configureSeatAi = (input) => { calls.push(input); return receipt; };
  const params = { seat_id: created.seat.seat_id, recovery_credential: created.recovery_credential,
    expected_revision: 0, configuration, persona: "不能转交", profile_id: "不能转交" };
  assert.throws(() => surface.dispatch("ai.configure", { ...params, recovery_credential: undefined }), { code: "invalid_field" });
  assert.equal(calls.length, 0);
  assert.strictEqual(surface.dispatch("ai.configure", params), receipt);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { seatId: created.seat.seat_id, expectedRevision: 0, configuration });
  assert.strictEqual(calls[0].configuration, configuration, "不在命令面重新解析/替换内核规则");
});

for (const transport of ["in_process", "http"]) {
  test(`${transport}: 真人未开手即可配置本席，视图显示净化配置且另一席保持旧路径`, async (t) => {
    const f = await fixture(t, transport);
    const [a, b] = f.seats;
    const initial = await f.view(a);
    assert.equal(initial.seats.length, 2);
    for (const seat of initial.seats) assert.equal(seat.ai.configuration, null);
    const beforeEvents = f.surface.orchestrator.ai.events.length;
    const response = resultOf(await f.act(a, "ai.configure", configurationParams()));
    assert.deepEqual(response, { seat_id: a.seat_id, configuration: acceptedConfiguration() });
    assert.equal(f.surface.orchestrator.ai.events.length, beforeEvents, "配置不生成公开交流事件");
    for (const viewer of [a, b]) {
      const view = await f.view(viewer);
      assert.equal(view.room.hand_active, false);
      assert.deepEqual(view.seats.find((seat) => seat.seat_id === a.seat_id).ai.configuration, acceptedConfiguration());
      assert.equal(view.seats.find((seat) => seat.seat_id === b.seat_id).ai.configuration, null);
      assert.equal(view.messages.length, 0);
      const serialized = JSON.stringify(view);
      for (const secret of [a.session_token, b.session_token, f.auth(a).recovery_credential, f.auth(b).recovery_credential,
        "persona", "profile_id"]) assert.equal(serialized.includes(secret), false);
    }
    assert.equal(Object.hasOwn((await f.core.dispatch("view.seat", { seat_id: b.seat_id })).ai, "configuration"), false);
  });

  test(`${transport}: 缺会话、模型凭据、跨席和伪造/缺席位凭据不能配置`, async (t) => {
    const f = await fixture(t, transport);
    const [a, b] = f.seats;
    const token = await f.bind(a);
    const before = f.surface.orchestrator.ai.seatState(a.seat_id);
    for (const seat of [undefined, { session_token: "unknown" }, { session_token: token }]) {
      const denied = await f.act(seat, "ai.configure", configurationParams());
      assert.equal(denied.status, 403);
      assert.equal(denied.body.code, "web_session_unknown");
    }
    for (const [injection, code] of [
      [{ seat_id: b.seat_id }, "seat_id_not_model_supplied"],
      [{ recovery_credential: f.auth(b).recovery_credential }, "credential_not_model_supplied"],
    ]) {
      const denied = await f.act(a, "ai.configure", { ...configurationParams(), ...injection });
      assert.equal(denied.status, 400);
      assert.equal(denied.body.code, code);
    }
    const modelDenied = await f.model(token, "ai.configure", configurationParams());
    assert.equal(modelDenied.status, 400);
    assert.equal(modelDenied.body.code, "command_not_model_facing");
    for (const [auth, code] of [
      [{ seat_id: a.seat_id }, "invalid_field"],
      [{ seat_id: a.seat_id, recovery_credential: "forged" }, "recovery_credential_rejected"],
      [{ seat_id: a.seat_id, recovery_credential: f.auth(b).recovery_credential }, "recovery_credential_rejected"],
    ]) await assert.rejects(f.core.dispatch("ai.configure", { ...configurationParams(), ...auth }), { code });
    assert.deepEqual(f.surface.orchestrator.ai.seatState(a.seat_id), before);
    assert.equal(f.surface.orchestrator.ai.seatState(b.seat_id).configuration, undefined);
    resultOf(await f.act(a, "ai.configure", configurationParams()));
  });

  test(`${transport}: 内核校验、修订冲突和在途忙态原样穿过 HTTP，不清零计数`, async (t) => {
    const f = await fixture(t, transport);
    const [a] = f.seats;
    for (const invalid of [{ persona: "PRIVATE_PERSONA_CANARY" }, { profile_id: "PRIVATE_PROFILE_CANARY" },
      { maxPublicPerHand: 13 }, { responseTimeoutMs: 25_001 }]) {
      const denied = await f.act(a, "ai.configure", configurationParams(0, invalid));
      assert.equal(denied.status, 400);
      assert.equal(denied.body.code, "seat_ai_configuration_invalid");
      assert.equal(JSON.stringify(denied.body).includes("CANARY"), false);
    }
    assert.deepEqual(resultOf(await f.act(a, "ai.configure", configurationParams(0, { maxPublicPerHand: 12 }))).configuration,
      acceptedConfiguration(1, { max_public_per_hand: 8 }));
    for (const expected of [0, 2]) {
      const conflict = await f.act(a, "ai.configure", configurationParams(expected));
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.code, "seat_ai_configuration_conflict");
    }
    const token = await f.bind(a);
    await f.begin();
    const started = await f.start(token);
    const busy = await f.act(a, "ai.configure", configurationParams(1));
    assert.equal(busy.status, 409);
    assert.equal(busy.body.code, "seat_ai_configuration_busy");
    assert.deepEqual(started.model_context.source_event.ai_configuration, acceptedConfiguration(1, { max_public_per_hand: 8 }));
    assert.equal(started.model_context.source_event.response_deadline_at, f.now() + 25_000);
    assert.equal(started.model_context.ai_configuration, undefined, "不移动 source_event 下的冻结快照");
    resultOf(await f.model(token, "ai.resolve", { turn_id: started.started.turn_id, decision: "public_speech", text: "配置接线脚本回执" }));
    resultOf(await f.act(a, "ai.configure", configurationParams(1, { maxPublicPerHand: 1 })));
    const ai = (await f.view(a)).seats.find((seat) => seat.is_viewer).ai;
    assert.equal(ai.configuration.revision, 2);
    assert.equal(ai.configuration.max_public_per_hand, 1);
    assert.equal(ai.hand_quota_remaining, 0, "配置不能重置已公开的一条");
    assert.ok(ai.cooldown_remaining_ms > 0, "配置不能清除冷却");
  });

  test(`${transport}: AI 身份来自已接纳回合，旧无档案输出无身份且保持原截止语义`, async (t) => {
    const f = await fixture(t, transport);
    const [a, b] = f.seats;
    resultOf(await f.act(a, "ai.configure", configurationParams()));
    const tokenA = await f.bind(a);
    const tokenB = await f.bind(b);
    await f.begin();
    const startedA = await f.start(tokenA);
    const startedB = await f.start(tokenB);
    assert.equal(startedB.model_context.source_event.ai_configuration, undefined);
    assert.equal(startedB.model_context.source_event.response_deadline_at, undefined);
    resultOf(await f.model(tokenA, "ai.resolve", { turn_id: startedA.started.turn_id, decision: "public_speech", text: "第一版的公开身份" }));
    resultOf(await f.act(a, "ai.configure", configurationParams(1, { name: "第二版", avatar: "B" })));
    let view = await f.view(a);
    assert.equal(view.messages.length, 1);
    assert.deepEqual(view.messages[0].ai_identity, { name: CONFIGURATION.name, avatar: CONFIGURATION.avatar });
    assert.equal(view.messages[0].speaker_type, "SEAT_AI");
    const mine = view.seats.find((seat) => seat.is_viewer);
    assert.equal(mine.ai.configuration.name, "第二版");
    assert.equal(mine.recent_speech.length, 1);
    assert.deepEqual(mine.recent_speech[0].ai_identity, view.messages[0].ai_identity);
    // 这里测试的是两人仍在看桌时旧版 AI 的迟到语义。没有玩家轮询时，
    // 分进程连接会先失效并取消该回合，另由 authority-lease-in-hand 覆盖。
    const beforeWait = f.now();
    for (let i = 0; i < 6; i++) {
      f.advance(5000);
      await Promise.all([f.view(a), f.view(b)]);
    }
    assert.equal(f.now() - beforeWait, 30_000);
    assert.equal(f.surface.orchestrator.rooms.events.some(e => e.type === "SEAT_CONNECTION_CLOSED"), false);
    resultOf(await f.model(tokenB, "ai.resolve", { turn_id: startedB.started.turn_id, decision: "public_speech", text: "旧路径同手迟到仍可公开" }));
    view = await f.view(b);
    assert.equal(view.messages.length, 2);
    assert.equal(view.messages[1].speaker_type, "SEAT_AI");
    assert.equal(Object.hasOwn(view.messages[1], "ai_identity"), false);
    for (const secret of [tokenA, tokenB, "profile_id", "persona", "response_deadline_at", "configuration_snapshot"]) {
      assert.equal(JSON.stringify(view).includes(secret), false);
    }
  });

  test(`${transport}: 未跑到期驱动的过期席位也不能用旧凭据提交配置`, async (t) => {
    const f = await fixture(t, transport);
    const [a] = f.seats;
    const auth = f.auth(a);
    resultOf(await f.act(a, "seat.disconnect", { connection_id: a.connection_id }));
    f.advance(TABLE_LIFECYCLE_V1.recoveryRetentionMs - 1);
    assert.deepEqual((await f.core.dispatch("ai.configure", { ...auth, ...configurationParams() })).configuration,
      acceptedConfiguration(), "保留窗截止前一毫秒仍属本席");
    f.advance(1);
    await assert.rejects(f.core.dispatch("ai.configure", { ...auth, ...configurationParams(1) }), { code: "seat_credential_revoked" });
    assert.equal(f.surface.orchestrator.ai.seatState(a.seat_id).configuration.revision, 1);
  });
}

test("净化投影仅保留配置五字段和 AI 身份两字段，不传递对象引用或扩展字段", () => {
  const configuration = { ...acceptedConfiguration(), persona: "PRIVATE_PERSONA_CANARY", profile_id: "PRIVATE_PROFILE_CANARY" };
  const identity = { name: "<img src=x onerror=alert(1)>", avatar: "🦊", persona: "PRIVATE_PERSONA_CANARY", profile_id: "PRIVATE_PROFILE_CANARY" };
  const input = { now: 1000, roomState: { seats: [{ seat_id: "a", player_id: "p1" }] },
    aiStates: { a: { configuration } }, timeline: [
      { sequence: 1, at: 1000, payload: { seat_id: "a", speaker_type: "SEAT_AI", text: "AI", ai_identity: identity } },
      { sequence: 2, at: 1000, payload: { seat_id: "a", speaker_type: "PLAYER", text: "真人", ai_identity: identity } },
    ] };
  const view = viewModel.build(input);
  assert.equal(view.seats.length, 1);
  assert.deepEqual(view.seats[0].ai.configuration, acceptedConfiguration());
  assert.equal(view.messages.length, 2);
  assert.deepEqual(view.messages[0].ai_identity, { name: identity.name, avatar: identity.avatar });
  assert.equal(Object.hasOwn(view.messages[1], "ai_identity"), false, "真人消息不能冒充 AI 身份");
  assert.equal(JSON.stringify(view).includes("PRIVATE_"), false);
  view.seats[0].ai.configuration.name = "修改返回值";
  view.messages[0].ai_identity.avatar = "X";
  assert.equal(configuration.name, CONFIGURATION.name);
  assert.equal(identity.avatar, "🦊");
  assert.equal(view.seats[0].recent_speech[0].ai_identity.avatar, "🦊");
  const speech = viewModel.buildSeatSpeech([{ at: 1000, seat_id: "a", speaker_type: "SEAT_AI", ai_identity: identity }],
    1000, new Set(["a"])).get("a");
  assert.equal(speech.length, 1);
  assert.deepEqual(speech[0].ai_identity, { name: identity.name, avatar: identity.avatar });
  for (const invalid of [null, [], {}, { ...acceptedConfiguration(), name: { persona: "PRIVATE_PERSONA_CANARY" } },
    { ...acceptedConfiguration(), revision: "1" }, { ...acceptedConfiguration(), response_timeout_ms: {} }]) {
    input.aiStates.a.configuration = invalid;
    assert.equal(viewModel.build(input).seats[0].ai.configuration, null);
  }
  input.timeline[0].payload.ai_identity = { name: {}, avatar: "X" };
  assert.equal(Object.hasOwn(viewModel.build(input).messages[0], "ai_identity"), false);
});
