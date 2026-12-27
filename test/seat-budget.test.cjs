"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SeatAiStore } = require("../src/authority/seat-ai-store.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { createSeatBudget, validateUsagePolicy, DEFAULT_USAGE_POLICY } = require("../src/agent/seat-budget.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");

const origin = "http://127.0.0.1:7802";
const connection = { origin, token: "t".repeat(43) };
const roomBindingId = "room-only", seatId = "seat-only";
const scope = { roomBindingId, seatId, tableRulesVersion: "rules-v1" };
const speech = { kind: "public_speech", text: "合成桌聊" };
const silent = { kind: "silent" };

test("席位预算条核对本手与整场余量，跨手不沿用旧手用量或冒充已核对", async () => {
  const { tableAllowance } = await import("../web/table/ai-usage.mjs");
  const me = { is_viewer: true, ai: { mode: "ON", hand_quota_remaining: 3 } };
  const budget = createSeatBudget({ policy: standard, origin });
  const show = (hand, seat = me) => tableAllowance(budget.snapshot(), hand, seat);
  assert.equal(show(1, { is_viewer: false, ai: me.ai }), null);
  assert.equal(tableAllowance(null, 1, me), null);
  assert.equal(show(1).label, "等待核对用量");
  for (const decision of ["published", "silent", "discarded"]) {
    assert.ok(budget.reserve(context(1, "BET")));
    budget.confirm(decision);
  }
  assert.match(show(1).stats, /公开 1 · 沉默 1 · 丢弃 1/);
  assert.equal(show(1).capped, true);
  assert.equal(show(1).label, "本手预算已用完");
  assert.equal(show(2).capped, false);
  assert.equal(show(2).label, "整场余 1 次");
  assert.equal(show(2, { ...me, ai: { ...me.ai, mode: "OFF" } }).label, "座位 AI 已关");
  assert.equal(show(2, { ...me, ai: { ...me.ai, hand_quota_remaining: 0 } }).label, "本手发言已满");
  assert.ok(budget.reserve(context(2, "RAISE")));
  assert.match(show(3).stats, /结果未知 1/);
  assert.equal(show(2).label, "整场预算已用完");
  assert.equal(show(3).capped, true);
  const other = createSeatBudget({ policy: { ...standard, per_session: 2 }, origin });
  other.reserve(context(1, "BET"));
  assert.equal(tableAllowance(other.snapshot(), 1, me).label, "本手余 1 次 · 整场余 1 次");
});
const standard = { mode: "standard", per_hand: 3, per_session: 4 };
test("桌边最多再发条数与本机预算、公开上限取小，待核对时不显示数字", async () => {
  const { tableAllowance } = await import("../web/table/ai-usage.mjs");
  const { companionState } = require("../web/table/room-tools.js");
  const me = { seat_id: "a", is_viewer: true, in_hand: true,
    ai: { mode: "ON", status: "IDLE", hand_quota_remaining: 5 } };
  const view = { viewer_seat_id: "a", room: {hand_index: 1}, hand: {status: "active"},
    model_connection: {seat_id: "a",state: "host_seen"} };
  const budget = createSeatBudget({policy: standard, origin});
  const local = (u = {}) => ({ ready: true, allowance: tableAllowance({...budget.snapshot(), ...u}, 1, me) });
  const status = (u, s = me) => companionState(s, view, local(u));
  assert.equal(status().maxReplies, undefined);
  assert.ok(budget.reserve(context(1,"BET")));
  assert.equal(status().maxReplies, undefined);
  budget.confirm("silent");
  assert.equal(status().maxReplies, 2);
  assert.match(local().allowance.stats, /最多还能发 2 条/);
  assert.equal(status({calls: 3}).maxReplies, 1);
  assert.equal(status({hand_index: 2}).maxReplies, undefined);
  assert.equal(status({refreshing: true}).maxReplies, undefined);
  assert.match(status({refreshing: true}).label, /核对/);
  assert.equal(status({unknown: 1}).maxReplies, undefined);
  assert.equal(status({}, {...me, is_viewer: false}).maxReplies, undefined);
  assert.equal(status({}, {...me, ai: {...me.ai, active: true}}).maxReplies, undefined);
  me.ai.hand_quota_remaining = 1;
  assert.equal(status().maxReplies, 1);
  view.hand.status = "complete";
  assert.equal(status().maxReplies, undefined);
  view.hand.status = "active";
  me.ai.hand_quota_remaining = 0;
  assert.equal(status().state, "capped");
  assert.equal(status().maxReplies, undefined);
});
const context = (hand, type, extras = {}) => ({
  schema: "tokengame.seat-ai-context.v1", seat_id: seatId,
  room: { room: { room_binding_id: roomBindingId }, hand_index: hand },
  source_event: { hand_index: hand, source_event_type: type }, ...extras,
});

// Exercise real authority payloads and the runner's normal JSON projection.
// The transport is a local function. There is no listener or model process.
function fixture(t, { usagePolicy = standard, usageSessions = new Map(), evaluate, canEvaluate, intercept, projection } = {}) {
  let id = 0, now = 10_000, calls = 0, intent;
  const store = new SeatAiStore({ now: () => now, idFactory: () => String(++id) });
  store.registerSeat({ seatId, playerId: "player-local" });
  store.confirmDefaultPublicScope({ ...scope, acknowledged: true });
  store.startHand();
  const requests = [], fatals = [];
  const runner = createSeatRunner({
    connection, usagePolicy, usageSessions,
    onFatal: code => fatals.push(code),
    driver: { canEvaluate, async evaluate(input) {
      calls++;
      return { output: evaluate ? await evaluate(calls, store, input) : silent };
    } },
    async fetchImpl(_url, options) {
      const request = JSON.parse(options.body);
      const { command, params } = request;
      requests.push(request);
      let result;
      if (command === "ai.take_intents") {
        result = { seats_polled: 1, intents: [intent] };
      } else if (command === "ai.start") {
        const started = store.startEvaluation({ seatId, intentId: params.intent_id }).payload;
        result = { started, model_context: context(started.hand_index, null, {
          source_event: store.evaluationContext(seatId, started.turn_id),
          timeline: [{ text: "PRIVATE_TEST_CONTEXT" }],
          ...projection?.(started.hand_index),
        }) };
      } else {
        assert.equal(command, "ai.resolve");
        const resolved = store.resolveEvaluation({ ...scope, turnId: params.turn_id,
          decision: params.decision, text: params.text }).payload;
        result = { resolved: intercept ? intercept(resolved) : resolved };
      }
      return new Response(JSON.stringify({ contract_version: CONTRACT_VERSION, status: 200, ok: true, result }));
    },
  });
  t.after(() => runner.stop());
  async function tick(type = "PLAYER_PUBLIC_SPEECH") {
    now += 6_000;
    [intent] = store.notifyDomainEvent({ type, eventId: "test-event-" + ++id });
    assert.equal(intent.accepted, true);
    return runner.tick();
  }
  return { runner, store, requests, fatals, tick, calls: () => calls };
}

test("驱动不能派发的事件完成一次静默收尾，下一次可派发事件保留预算", async t => {
  const f = fixture(t, { usagePolicy: { mode: "active", per_hand: 1, per_session: 1 },
    canEvaluate: ctx => ctx.source_event.source_event_type !== "HAND_SETTLED", evaluate: () => speech });
  assert.deepEqual(await f.tick("HAND_SETTLED"), { claimed: 1, resolved: 1 });
  assert.equal(f.calls(), 0);
  assert.equal(f.runner.usage().skipped_mode, 1);
  assert.equal(f.runner.usage().silent, 0);
  assert.equal(f.runner.usage().calls, 0);
  assert.equal(f.runner.usage().unknown, 0);
  await f.tick();
  assert.equal(f.runner.usage().published, 1);
  assert.equal(f.calls(), 1);
  assert.equal(f.requests.filter(r => r.command === "ai.resolve").length, 2);
  assert.deepEqual(f.fatals, []);
});

test("掉线、暂离及未发牌的旁观席静默收尾，同席恢复或仅排定下手暂离可评估", async t => {
  const id = "player-local";
  const me = { seat_id:seatId, player_id:id, connected:true, state:"ACTIVE" };
  const hand = { status:"active", seats:[{id, seat_id:seatId}] };
  let snapshot;
  const f = fixture(t, { usagePolicy: { mode:"active", per_hand:2, per_session:2 }, projection: () => snapshot });
  function project(seat, deal = hand) {
    snapshot = { player_id:id, room: { room: { room_binding_id:roomBindingId }, hand_index:1,
      hand_active:true, seats:[seat] }, hand:deal };
  }
  const skip = async () => {
    assert.deepEqual(await f.tick(), {claimed:1, resolved:1});
    assert.equal(f.requests.at(-1).params.decision, "silent");
    assert.equal(f.calls(), 0);
    assert.equal(f.runner.usage().calls, 0);
    assert.equal(f.runner.usage().silent, 0);
  };
  for (const update of [
    {connected:false}, {state:"DISCONNECTED"}, {state:"SIT_OUT"}, {state:"RELEASED"},
    {privacy_fence:true}, {leave_requested:true}, {credential_revoked:true},
    {player_id:"other"}, {seat_id:"other"},
  ]) {
    project({...me, ...update});
    await skip();
  }
  for (const seats of [[], [{id:"other", seat_id:seatId}], [{id, seat_id:"previous"}]]) {
    project({...me, state:"SEATED"}, {status:"active", seats});
    await skip();
  }
  assert.equal(f.runner.usage().skipped_mode, 12);
  project({...me, state:"SEATED"});
  await f.tick();
  assert.equal(f.calls(), 1);
  project({...me, sit_out_after_hand:true});
  await f.tick();
  assert.equal(f.calls(), 2);
  assert.equal(f.runner.usage().silent, 2);
  assert.equal(f.runner.usage().unknown, 0);
  assert.deepEqual(f.fatals, []);
});

test("开局前可按模式回应聊天，结算事件只评估实际参局者", () => {
  const id = "player-local";
  const budget = createSeatBudget({policy:{...standard, mode:"active"}, origin});
  const projection = (index, kind, seats) => context(index, kind, {
    room:{ room:{room_binding_id:roomBindingId}, hand_index:index, hand_active:false,
      seats:[{seat_id:seatId, player_id:id, state:"SEATED", connected:true}] },
    player_id:id, hand: seats ? {status:"complete", seats} : null,
  });
  assert.equal(budget.reserve(projection(0, "PLAYER_PUBLIC_SPEECH")), true);
  assert.equal(budget.reserve(projection(1, "HAND_SETTLED", [])), false);
  assert.equal(budget.reserve(projection(1, "HAND_SETTLED", [{seat_id:seatId, id}])), true);
});

test("异常或异步的适用范围检查不能派发，收回当前评估后停止", async t => {
  for (const canEvaluate of [() => { throw Error("invalid"); }, () => 1, () => Promise.resolve(true)]) {
    const f = fixture(t, { canEvaluate });
    assert.deepEqual(await f.tick(), { claimed: 1, resolved: 1 });
    assert.deepEqual(f.fatals, ["agent_driver_failed"]);
    assert.equal(f.calls(), 0);
    assert.equal(f.runner.usage().calls, 0);
  }
});

test("同一席位按调用前扣次，按权威结果分类。跨手废弃仍占原手和整场次数", async t => {
  const f = fixture(t, { evaluate(n, store) {
    if (n === 3) store.startHand();
    return n === 1 ? silent : speech;
  } });
  for (let i = 0; i < 3; ++i) assert.deepEqual(await f.tick(), { claimed: 1, resolved: 1 });
  assert.deepEqual(f.runner.usage(), { policy: standard, hand_index: 1, hand_calls: 3, calls: 3,
    published: 1, silent: 1, discarded: 1, unknown: 0, skipped_mode: 0, skipped_budget: 0 });
  await f.tick(); await f.tick();
  assert.equal(f.requests.length, 15);
  assert.equal(f.calls(), 4);
  assert.equal(f.store.seatState(seatId).ai_published_this_hand, 1);
  assert.deepEqual(f.runner.usage(), { policy: standard, hand_index: 2, hand_calls: 1, calls: 4,
    published: 2, silent: 1, discarded: 1, unknown: 0, skipped_mode: 0, skipped_budget: 1 });
  assert.doesNotMatch(JSON.stringify(f.requests), /per_hand|per_session|usage|PRIVATE_TEST/);
  assert.doesNotMatch(JSON.stringify(f.runner.usage()), /seat-only|room-only|私人|合成|PRIVATE_TEST|test-event/);
});

test("节能筛选和手数限制完成一次无模型收尾，不冒充模型沉默或重置发言额度", async t => {
  const usagePolicy = { ...standard, mode: "eco", per_hand: 1 };
  const f = fixture(t, { usagePolicy });
  usagePolicy.per_hand = 12;
  await f.tick("BET"); await f.tick("RAISE"); await f.tick("PLAYER_PUBLIC_SPEECH");
  assert.equal(f.calls(), 1);
  assert.equal(f.requests.filter(r => r.command === "ai.resolve").length, 3);
  assert.equal(f.store.seatState(seatId).ai_published_this_hand, 0);
  assert.deepEqual(f.runner.usage(), { policy: { ...usagePolicy, per_hand: 1 }, hand_index: 1,
    hand_calls: 1, calls: 1, published: 0, silent: 1, discarded: 0, unknown: 0, skipped_mode: 1, skipped_budget: 1 });
  f.store.startHand(); await f.tick("ALL_IN");
  assert.equal(f.calls(), 2);
  assert.equal(f.runner.usage().hand_calls, 1);
});

test("三种事件偏好覆盖合并后的牌局变化，忽略非结构化文字和未登记事件", () => {
  const testCases = [
    ["PLAYER_PUBLIC_SPEECH", null, "111"], ["STREET_ADVANCED", null, "011"],
    ["BET", null, "011"], ["HAND_SETTLED", null, "001"], ["AI_PUBLIC_SPEECH", null, "000"],
    ["SEAT_ACTION_WINDOW_OPENED", null, "011"],
    ["SEAT_ACTION_WINDOW_OPENED", { type: "player_action", action: "raise" }, "111"],
    ["SEAT_ACTION_WINDOW_OPENED", { type: "street_advanced" }, "011"],
    ["SEAT_ACTION_WINDOW_OPENED", { type: "player_action", action: "call", text: "raise" }, "001"],
  ];
  for (const [type, last, expected] of testCases) {
    const actual = ["eco", "standard", "active"].map(mode => {
      const budget = createSeatBudget({ origin, policy: { ...standard, mode } });
      return Number(budget.reserve(context(1, type, { recent_table_events: last ? [last] : [] })));
    });
    assert.equal(actual.join(""), expected, JSON.stringify({ type, last }));
  }
});

test("同来源同房同席重接保留用量，换房、换席、换来源隔离。已绑定后身份变化与旧手倒退拒绝", () => {
  const sessions = new Map(), policy = { mode: "active", per_hand: 1, per_session: 2 };
  const create = (source = origin) => createSeatBudget({ origin: source, sessions, policy });
  const a = create(), turn = context(1, "RAISE");
  assert.equal(a.reserve(turn), true);
  assert.equal(a.snapshot().unknown, 1);
  const b = create();
  assert.equal(b.reserve(turn), false);
  assert.equal(b.reserve(context(2, "BET")), true);
  assert.equal(b.reserve(context(3, "BET")), false);
  assert.equal(b.snapshot().calls, 2);
  const other = { ...turn, seat_id: "other" };
  for (const value of [turn, other, {}, { ...turn, room: { hand_index: 8 } }]) {
    assert.throws(() => b.reserve(value), { code: "agent_table_command_failed" });
  }
  assert.equal(create().reserve(other), true);
  assert.equal(create().reserve(context(1, "BET", { room: { hand_index: 1, room: { room_binding_id: "other" } } })), true);
  assert.equal(create("http://127.0.0.1:7803").reserve(turn), true);
});

test("未知终态保持已扣次数，异常后没有自动重发，清理沉默不冒充模型决定", async t => {
  for (const [failure, options] of [
    [true, { evaluate() { throw new Error("offline"); } }],
    [true, { intercept() { throw new Error("lost"); } }],
    [false, { intercept: r => ({ turn_id: r.turn_id }) }],
    [false, { intercept: r => ({ ...r, seat_id: "foreign" }) }],
    [false, { intercept: r => ({ ...r, source_event_id: "foreign" }) }],
    [false, { intercept: r => ({ ...r, reason: "bogus" }) }],
  ]) {
    const f = fixture(t, options);
    await f.tick();
    assert.equal(f.calls(), 1);
    assert.equal(f.runner.usage().unknown, 1);
    assert.equal(f.runner.usage().silent, 0);
    assert.equal(f.fatals.length, Number(failure));
    if (failure) assert.deepEqual(await f.runner.tick(), { claimed: 0, resolved: 0 });
    assert.equal(f.requests.filter(r => r.command === "ai.resolve").length, 1);
  }
});

test("预算校验与本机助手私有状态遵循相同边界。原授权、其他授权和未协商客户端隔离", async t => {
  const { validateSeatUsage, readUsagePreference } = await import("../web/table/ai-usage.mjs");
  assert.deepEqual(readUsagePreference().policy, DEFAULT_USAGE_POLICY);
  const f = fixture(t);
  await f.tick();
  const grant = { origin };
  const agent = Object.assign(Object.create(LocalAgent.prototype), {
    device: { value: { enabled: true } }, bootId: crypto.randomUUID(),
    driverFactory() {}, runnerFactory: createSeatRunner,
    active: { origin, grant, state: "active", id: crypto.randomUUID(), runner: f.runner,
      driver: { status: () => ({ state: "ready" }) } },
  });
  const view = agent.status(origin, grant, false, true);
  assert.equal(view.seat_budget, true);
  assert.deepEqual(validateSeatUsage(view.seat.usage), f.runner.usage());
  assert.equal(Object.hasOwn(view.seat, "hand_usage"), false);
  const withHand = agent.status(origin, grant, false, true, true).seat;
  assert.deepEqual(withHand.hand_usage, f.runner.handUsage());
  assert.deepEqual(validateSeatUsage(withHand.usage, withHand.hand_usage).outcomes, f.runner.handUsage());
  assert.deepEqual(agent.status(origin, {}, false, true, true).seat, { state: "in_use" });
  assert.deepEqual(agent.status("http://127.0.0.1:7844", grant, false, true, true).seat, { state: "in_use" });
  assert.deepEqual(agent.status(origin, {}, false, true).seat, { state: "in_use" });
  assert.deepEqual(agent.status("http://127.0.0.1:7844", grant, false, true).seat, { state: "in_use" });
  assert.equal(Object.hasOwn(agent.status(origin, grant).seat, "usage"), false);
  assert.equal(Object.hasOwn(agent.status(origin, grant), "seat_budget"), false);
  for (const patch of [{ mode: "bad" }, { per_hand: 13 }, { per_session: 301 }, { per_session: 0 },
    { per_hand: 0.5 }, { per_hand: "2" }, { secret: true }]) {
    const policy = { ...standard, ...patch };
    assert.throws(() => validateUsagePolicy(policy), { code: "agent_invalid_request" });
    assert.throws(() => validateSeatUsage({ ...view.seat.usage, policy }), { code: "agent_response_invalid" });
  }
  for (const patch of [{ unknown: 1 }, { calls: 2 }, { hand_calls: 2 }, { hand_index: -1 }, { text: "bad" }]) {
    assert.throws(() => validateSeatUsage({ ...view.seat.usage, ...patch }), { code: "agent_response_invalid" });
  }
});

test("预算请求先校验再使用一次性授权。相同操作不能偷换上限，重复确认不重复启动", async () => {
  const now = 100_000, grant = { id: crypto.randomUUID(), origin, expires: now + 60_000 };
  let activations = 0;
  const agent = Object.assign(Object.create(LocalAgent.prototype), {
    now: () => now, device: { approved: value => value === origin }, generation: 1,
    grants: new Map([[grant.id, grant]]), challenges: new Map(), operations: new Map(),
    activate(received, body) {
      activations++;
      assert.equal(received, grant);
      assert.deepEqual(body.usage_policy, standard);
      this.active = { grant, id: crypto.randomUUID(), generation: 1, controller: new AbortController() };
      return { activation_id: this.active.id };
    },
  });
  const { challenge_id, nonce } = agent.challenge(grant, {
    schema: "tokengold.agent.challenge.request.v1", request_id: crypto.randomUUID(), operation: "seat.activate",
  });
  const body = { schema: "tokengold.agent.seat.activate.v1", operation_id: crypto.randomUUID(), nonce, challenge_id,
    connection: { schema: "tokengame.model-connection.v1", table_origin: origin, model_token: connection.token } };
  const activate = usage_policy => agent.operation(grant, { ...body, usage_policy }, "seat.activate");
  assert.throws(() => activate({ ...standard, per_hand: 13 }), { code: "agent_invalid_request" });
  assert.equal(agent.challenges.size, 1);
  const first = activate(standard);
  assert.throws(() => activate({ ...standard, per_session: 200 }), { code: "agent_operation_conflict" });
  assert.deepEqual(await activate(standard), await first);
  assert.equal(activations, 1);
});

test("浏览器授权后协商预算，发给本机助手的策略必须与激活后回执一致。过期不再展示", async t => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const { usageSummary } = await import("../web/table/ai-usage.mjs");
  const binding = { schema: "tokengame.model-connection.v1", table_origin: origin, model_token: connection.token };
  const boot = crypto.randomUUID(), pairing = crypto.randomUUID(), activation = crypto.randomUUID();
  for (const scenario of ["current", "extended", "timing", "wrong-policy", "legacy"]) {
    const timing = scenario === "timing";
    const extended = scenario === "extended" || timing;
    let now = 100_000, activated, requestCount = 0;
    const client = new AgentConnection({ now: () => now, fetchImpl: async (url, request) => {
      const body = request.body ? JSON.parse(request.body) : null;
      const reply = props => new Response(JSON.stringify({ ok: true, ...props }),
        { headers: { "content-type": "application/json", ...(extended && { "X-TokenGold-Hand-Usage": "v1" }),
          ...(timing && { "X-TokenGold-Start-Timing": "v1" }) } });
      const expires = ms => new Date(now + ms).toISOString();
      if (url.endsWith("/v1/discovery")) return reply({
        schema: "tokengold.agent.discovery.v1", protocol: { min: 1, max: 1 }, agent_version: "0.1.0", boot_id: boot,
        origin_state: "approved", capabilities: { seat_activation: true, driver: true, ai_test: true },
      });
      if (url.endsWith("/begin")) return reply({ schema: "tokengold.agent.pair.pending.v1", pairing_id: pairing,
        state: "approved_origin", expires_at: expires(120000), approval_url: "http://127.0.0.1:7810/pair/" + pairing });
      if (url.endsWith("/complete")) return reply({ schema: "tokengold.agent.grant.v1", grant_id: crypto.randomUUID(),
        expires_at: expires(60_000) });
      if (url.endsWith("/challenges")) return reply({ schema: "tokengold.agent.challenge.v1", challenge_id: crypto.randomUUID(),
        nonce: "n".repeat(43), operation: body.operation, expires_at: expires(30_000) });
      if (url.endsWith("/activate")) {
        activated = body;
        requestCount++;
        return reply({ schema: "tokengold.agent.seat.activation.v1", activation_id: activation, state: "active" });
      }
      assert.match(url, /\/(status|diagnostics\/check)$/);
      assert.equal(request.headers.accept, timing ? "application/vnd.tokengold.seat-budget.v3+json" :
        extended ? "application/vnd.tokengold.seat-budget.v2+json" :
        "application/vnd.tokengold.seat-budget+json");
      const policy = scenario === "wrong-policy" ? standard : DEFAULT_USAGE_POLICY;
      const usage = createSeatBudget({ policy, origin });
      if (timing) usage.reserve(context(1, "RAISE"), true, { expired: true });
      usage.reserve(context(1, "RAISE"));
      return reply({ schema: "tokengold.agent.status.v2", agent: "ready", boot_id: boot, manual_fallback: true,
        ...(scenario !== "legacy" && { seat_budget: true }),
        device: { enabled: true, trust: "approved_driver_not_verified" },
        host_connection: { state: "inactive", driver_ready: false, ai_test: false },
        seat: activated ? { state: "active", activation_id: activation,
          ...(extended && { hand_usage: usage.handUsage(timing) }),
          ...(scenario !== "legacy" && { usage: usage.snapshot(timing) }) } : { state: "inactive" },
        gates: { loopback: true, origin_grant: true, seat_credential: !!activated, driver: !!activated, ai_test: false } });
    } });
    t.after(() => client.close());
    await client.authorize();
    assert.equal(client.snapshot().approved, true);
    assert.equal(!!client.snapshot().usageSupported, scenario !== "legacy");
    await client.activateSeat(binding);
    assert.equal(requestCount, 1);
    assert.deepEqual(activated.usage_policy, scenario === "legacy" ? undefined : DEFAULT_USAGE_POLICY);
    assert.equal(client.snapshot().driverReady, scenario !== "wrong-policy");
    if (scenario === "current" || extended) {
      assert.equal(client.snapshot().seatUsage.outcomes?.unknown, extended ? 1 : undefined);
      assert.equal(client.snapshot().seatUsage.outcomes?.skipped_expired, timing ? 1 : undefined);
      if (timing) assert.match(usageSummary(client.snapshot()), /超时未调用 1/);
      assert.equal(client.snapshot().seatUsage.calls, 1);
      assert.match(usageSummary(client.snapshot()), /结果未知 1/);
      assert.doesNotMatch(usageSummary({ ...client.snapshot(), seat: "in_use" }), /结果未知/);
    } else assert.ok(!client.snapshot().seatUsage);
    now += 30_000;
    assert.ok(!client.snapshot().seatUsage);
    if (scenario === "wrong-policy") assert.equal(client.snapshot().seatSlotOccupied, true);
    client.close();
  }
});
