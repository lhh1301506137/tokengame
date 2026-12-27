"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { createSeatBudget } = require("../src/agent/seat-budget.cjs");
const { usageScopeDigest } = require("../src/shared/model-connection-file.cjs");
const { ModelCommandSurface } = require("../src/host/model-command-surface.cjs");
const { SeatCustody } = require("../src/host/seat-custody.cjs");
const { createTableModelClient } = require("../src/agent/table-model-client.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { actionBindingParams, chatBindingParams } = require("../test-support/action-binding.cjs");

const only = { question_only: true };
const thisHand = { question_only_hand: 1 };
const connection = { origin: "http://127.0.0.1:7802", token: "t".repeat(32) };
const policy = { mode: "on_request", per_hand: 2, per_session: 5 };
const receipt = { seat_id: "A", room_id: "R", room_binding_id: "B", hand_index: 1, reason: "no_pending_question" };
const response = result => new Response(JSON.stringify({ contract_version: CONTRACT_VERSION, ok: true, status: 200, result }));
const malformed = [{ question_only: 1 }, { question_only: false }, { question_only_hand: true },
  { question_only_hand: 0 }, { question_only_hand: -1 }, { question_only_hand: 1.5 },
  { question_only_hand: "1" }, { question_only_hand: 1e30 }, { ...only, ...thisHand },
  ...[true, false, "all", "1", null, -1, 1.5, 1e30, {}].map(skip_work => ({ skip_work })),
  { ...thisHand, skip_work: 1 }, { ...only, skip_work: "session" }];
const invalid = { code: "agent_table_command_failed" };

function table(t, gameId = "holdem") {
  let now = 1000;
  const core = new CommandSurface({ gameId, now: () => now, walletFile: ":memory:", deckFactory: standardDeck });
  const o = core.orchestrator;
  t.after(() => o.rooms.playerWallet.close());
  const a = core.dispatch("room.create", { player_id: "A", table_rules_version: o.game.rules_version });
  const b = core.dispatch("room.join", { player_id: "B", invite_code: a.invite_code });
  const send = (s, cmd, args = {}) => core.dispatch(cmd, {
    seat_id: s.seat.seat_id, recovery_credential: s.recovery_credential, ...args,
  });
  for (const s of [a, b]) {
    send(s, "seat.connect", { connection_id: s.seat.player_id });
    send(s, "room.confirm_public_scope", { acknowledged: true });
    send(s, "seat.ready", { ready: true });
  }
  function begin() {
    core.dispatch("hand.evaluate_start");
    now += o.rooms.firstHandStarted ? o.rooms.limits.interHandDisplayMs : o.rooms.limits.readyCountdownMs;
    assert.equal(core.dispatch("hand.start_if_due").started, true);
  }
  begin();
  function act(action, amount) {
    const actor = o.hand.publicProjection().actor_player_id === "A" ? a : b;
    send(actor, "hand.act", { action, amount, ...actionBindingParams(o) });
  }
  function ask(s = a, index = 0, options = {}) {
    return send(s, "chat.say", { text: questions[index].text, question_hand_id: o.hand.id,
      ...chatBindingParams(), ...options });
  }
  const take = (s = a, params = only) => send(s, "ai.take_intents", params);
  const start = (s, { intents: [{ intent_id, claim_token }] }) => send(s, "ai.start", { intent_id, claim_token });
  const silent = (s, turn) => send(s, "ai.resolve", { turn_id: turn.started.turn_id, decision: "silent" });
  return { core, o, a, b, send, ask, act, begin, take, start, silent, advance: ms => { now += ms; } };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " · 跳过开局和他人的同文提问，自己的问题无需先等一次冷却", t => {
    const { o, a, b, ask, take, start, silent, advance } = table(t, game);
    const room = o.rooms.requireRoom();
    const events = () => o.ai.events.filter(e => e.type === "SEAT_AI_EVALUATION_STARTED");
    const expected = { intents: [], skipped: { ...receipt, room_id: room.room_id,
      room_binding_id: room.room_binding_id, seat_id: a.seat.seat_id } };
    const before = o.ai.events.length;
    assert.deepEqual(take(), expected);
    assert.deepEqual(take(), { intents: [] });
    assert.equal(o.ai.events.length, before);
    ask(b);
    assert.deepEqual(take(), expected);
    assert.equal(events().length, 0);
    ask(a);
    const turn = start(a, take());
    assert.ok(pendingQuestion(turn.model_context));
    assert.equal(events().length, 1);
    silent(a, turn);
    // 真实开始过的回合即使静默，也仍然要等到第 5000 毫秒。
    advance(2000);
    ask(a, 1);
    advance(2999);
    assert.deepEqual(take(), { intents: [] });
    advance(1);
    const second = start(a, take());
    assert.ok(pendingQuestion(second.model_context));
    assert.equal(events()[1].at - events()[0].at, 5000);
  });
}

test("跳过仅限当前席位及指定手，已领取的租约和默认调用不受影响", t => {
  const { o, a, b, take, start } = table(t);
  assert.throws(() => o.ai.claimWork({}, { questionOnly: true }), { code: "invalid_field" });
  for (const bad of malformed) assert.throws(() => take(a, bad), { code: "invalid_field" });
  assert.throws(() => take(a, { ...only, expected_work_revision: -1 }), { code: "model_binding_changed" });
  const old = take(a, {});
  assert.ok(old.intents[0].claim_token);
  assert.deepEqual(take(a, only), { intents: [] });
  assert.ok(start(a, old).started.turn_id);
  assert.equal(take(b, { question_only_hand: 2 }).intents.length, 1);
});

test("末次预留保留加注与跟注后仍在排队的最新问题，结算不答旧问题", t => {
  const { a, b, ask, act, take, start, advance } = table(t);
  assert.equal(take(a, thisHand).skipped.hand_index, 1);
  ask(a);
  advance(2000);
  ask(a, 1);
  act("raise", 8);
  act("call");
  const ctx = start(a, take(a, thisHand)).model_context;
  assert.equal(pendingQuestion(ctx).id, ctx.timeline.filter(e=>e.type==="PLAYER_PUBLIC_SPEECH").at(-1).event_id);
  ask(b);
  act("fold");
  assert.equal(take(b).skipped.reason, "no_pending_question");
});

test("只信当前绑定的单席空结果，不在内部群取时启用筛选", async () => {
  const custody = new SeatCustody();
  const { seat_handle } = custody.bind({ seatId: "A", credential: "test-secret" });
  const scope = { seat_handle, binding_id: "owner" };
  let sent = 0, current = true, work = { intents: [], skipped: receipt };
  const surface = new ModelCommandSurface({ custody, scopeIsCurrent: () => current, request: async (_, p) => {
    sent++;
    assert.equal(p.seat_id, "A");
    if (work === null) current = false;
    return { ok: true, status: 200, body: { result: work ?? { intents: [], skipped: receipt } } };
  } });
  const take = (params, bound) => surface.call("ai.take_intents", params, bound);
  for (const q of [only, thisHand, { skip_work: 1 }, { skip_work: "session" }]) {
    await assert.rejects(take(q), { code: "invalid_field" });
  }
  for (const q of malformed) await assert.rejects(take(q, scope), { code: "invalid_field" });
  assert.equal(sent, 0);
  assert.deepEqual((await take(thisHand, scope)).body.result, { intents: [], skipped: receipt, seats_polled: 1 });
  await assert.rejects(take({}, scope), { code: "invalid_question_receipt" });
  for (work of [{ intents: [], skipped: { ...receipt, seat_id: "B" } }, { intents: [], skipped: { ...receipt, extra: true } },
    { intents: [], skipped: receipt, failures: [{}] }, { intents: [{}], skipped: receipt }, { skipped: receipt }]) {
    await assert.rejects(take(only, scope), { code: "invalid_question_receipt" });
  }
  work = null;
  await assert.rejects(take(only, scope), { code: "model_binding_changed" });
});

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " · 用尽本手后不再空跑评估或吞掉下一手的第一个事件", t => {
    const { a, b, o, ask, act, take, start, silent, advance, begin } = table(t, game);
    const scope = { skip_work: 1 };
    const record = { ...receipt, reason: "not_requested", seat_id: a.seat.seat_id,
      room_id: o.rooms.requireRoom().room_id, room_binding_id: o.rooms.requireRoom().room_binding_id };
    assert.throws(() => o.ai.claimWork({}, { skipWork: true }), { code: "invalid_field" });
    silent(a, start(a, take(a, {})));
    advance(5000);
    ask();
    const leased = take(b, {});
    const count = o.ai.events.length;
    assert.deepEqual(take(a, scope), { intents: [], skipped: record });
    assert.deepEqual(take(a, scope), { intents: [] });
    assert.deepEqual(take(b, { skip_work: "session" }), { intents: [] });
    assert.equal(o.ai.events.length, count);
    silent(b, start(b, leased));
    act("fold");
    begin();
    const second = start(a, take(a, scope));
    assert.equal(second.model_context.source_event.hand_index, 2);
    assert.equal(o.ai.events.filter(e=>e.type==="SEAT_AI_EVALUATION_STARTED" && e.payload.seat_id===record.seat_id).length, 2);
    advance(5000);
    assert.equal(take(b, { skip_work: "session" }).skipped.reason, "not_requested");
    assert.equal(take(b, {}).intents.length, 0);
  });
}

test("额度拦截随本席重连，跨手恢复，整场用尽后新手也不领取，重新提高上限可继续", () => {
  const opts = { origin: "loop", sessions: new Map(), usageScope: usageScopeDigest("R", "A") };
  const open = (mode = "standard", per_session = 2) => createSeatBudget({ ...opts, policy: { mode, per_hand: 1, per_session } });
  const ctx = hand => ({ schema: "tokengame.seat-ai-context.v1", seat_id: "A", room: { room: receipt, hand_index: hand },
    source_event: { hand_index: hand, source_event_type: "RAISE" } });
  const skipped = { ...receipt, reason: "not_requested" };
  const ledger = open();
  assert.ok(ledger.reserve(ctx(0)));
  ledger.confirm("silent");
  assert.deepEqual(ledger.claimFilter(), { skip_work: 0 });
  assert.ok(ledger.reserve(ctx(1)));
  ledger.confirm("silent");
  const next = open();
  assert.deepEqual(next.claimFilter(), { skip_work: "session" });
  next.recordSkip(skipped);
  next.recordSkip({ ...skipped, hand_index: 2 });
  assert.equal(next.snapshot().calls, 2);
  assert.equal(next.snapshot().silent, 2);
  assert.equal(next.snapshot().skipped_budget, 2);
  assert.equal(next.handUsage().skipped_budget, 1);
  assert.equal(next.reserve(ctx(2)), false);
  const extra = open("standard", 5);
  assert.deepEqual(extra.claimFilter(), {});
  assert.ok(extra.reserve(ctx(2)));
  extra.confirm("silent");
  for (const mode of ["standard", "active", "eco"]) {
    const reopened = open(mode, 5);
    assert.deepEqual(reopened.claimFilter(), { skip_work: 2 });
    assert.throws(() => reopened.recordSkip({ ...skipped, hand_index: 3 }), invalid);
    assert.throws(() => reopened.recordSkip({ ...skipped, hand_index: 2, room_id: "other" }), invalid);
  }
  for (const mode of ["reserve", "on_request"]) {
    assert.deepEqual(open(mode, 5).claimFilter(), { ...only, skip_work: 2 });
    assert.deepEqual(open(mode, 3).claimFilter(), { skip_work: "session" });
  }
  assert.deepEqual(open("reserve", 4).claimFilter(), { ...only, skip_work: 2 });
  assert.ok(extra.reserve(ctx(3)));
  assert.equal(extra.snapshot().hand_calls, 1);
  assert.ok(extra.reserve(ctx(4)));
  const multi = createSeatBudget({ ...opts, policy: { mode: "reserve", per_hand: 2, per_session: 10 } });
  assert.deepEqual(multi.claimFilter(), { question_only_hand: 4 });
  const higher = createSeatBudget({ ...opts, policy: { mode: "active", per_hand: 2, per_session: 10 } });
  assert.ok(higher.reserve(ctx(4)));
  assert.deepEqual(multi.claimFilter(), { skip_work: 4 });
  assert.ok(multi.reserve(ctx(5)));
});

test("只接受当前策略明确跳过的手号，和下一手只答问的限制可同时生效", async () => {
  let reply = { ...receipt, reason: "not_requested" };
  const client = createTableModelClient({ connection, fetchImpl: async () =>
    response({ seats_polled: 1, intents: [], skipped: reply }) });
  const take = params => client.call("ai.take_intents", params);
  const mixed = { ...only, skip_work: 1 };
  for (const p of [{ skip_work: 1 }, { skip_work: "session" }, mixed]) {
    assert.deepEqual((await take(p)).body.result.skipped, reply);
  }
  for (const p of [{}, only, { skip_work: 2 }, { ...only, skip_work: 2 }]) await assert.rejects(take(p), invalid);
  reply = { ...reply, hand_index: 2 };
  await assert.rejects(take(mixed), invalid);
  reply = { ...receipt, hand_index: 2 };
  assert.deepEqual((await take(mixed)).body.result.skipped, reply);
  await assert.rejects(take({ skip_work: "session" }), invalid);
  await assert.rejects(take({ skip_work: 1, text: "never" }), { code: "agent_invalid_request" });
});

test("助手只接受约定字段、匹配手号和无任务的跳过回执", async () => {
  let sent = 0, work;
  const client = createTableModelClient({ connection, fetchImpl: async () => { sent++; return response(work); } });
  const take = params => client.call("ai.take_intents", params);
  for (const q of [...malformed, { ...only, text: "ignored" }, { ...thisHand, seat_id: "A" }]) {
    await assert.rejects(take(q), { code: "agent_invalid_request" });
  }
  assert.equal(sent, 0);
  work = { seats_polled: 1, intents: [], skipped: receipt };
  assert.deepEqual((await take(thisHand)).body.result, { intents: [], skipped: receipt });
  await assert.rejects(take({}), invalid);
  await assert.rejects(take({ question_only_hand: 2 }), invalid);
  for (const skipped of [null, { ...receipt, reason: "ok" }, { ...receipt, text: "do not forward" },
    { ...receipt, hand_index: -1 }, { ...receipt, hand_index: 0.1 }, { ...receipt, room_id: null },
    { ...receipt, seat_id: "" }, { ...receipt, room_binding_id: "bad space" }]) {
    work = { seats_polled: 1, intents: [], skipped };
    await assert.rejects(take(only), invalid);
  }
  work = { seats_polled: 1, intents: [{ accepted: true, intent_id: "i" }], skipped: receipt };
  await assert.rejects(take(only), invalid);
});

test("跳过只记本席与本手，不算调用、静默或未知，重连不重置，跨房跨席倒退被拒", () => {
  const sessions = new Map();
  const usageScope = usageScopeDigest("R", "A");
  const open = () => createSeatBudget({ policy, origin: "loop", sessions, usageScope });
  const budget = open();
  for (const key of ["room_id", "seat_id"]) assert.throws(() => budget.recordSkip({ ...receipt, [key]: "other" }), invalid);
  assert.equal(sessions.size, 0);
  budget.recordSkip({ ...receipt, hand_index: 0 });
  budget.recordSkip(receipt);
  const next = open();
  assert.equal(next.snapshot().skipped_mode, 2);
  assert.equal(next.handUsage().skipped_mode, 1);
  for (const key of ["calls", "silent", "unknown", "published", "hand_calls"]) assert.equal(next.snapshot()[key], 0);
  for (const key of ["room_binding_id", "room_id", "seat_id"]) {
    assert.throws(() => next.recordSkip({ ...receipt, [key]: "other" }), invalid);
  }
  assert.throws(() => next.recordSkip({ ...receipt, hand_index: 0 }), invalid);
  assert.equal(next.snapshot().skipped_mode, 2);
  assert.equal(sessions.size, 1);
});

test("预留的本手和全桌最后一次分别适用，普通模式照旧", () => {
  const ledger = (mode = "reserve", per_hand = 2, per_session = 4) =>
    createSeatBudget({ policy: { mode, per_hand, per_session }, origin: "loop" });
  const ctx = hand => ({ schema: "tokengame.seat-ai-context.v1", seat_id: "A",
    room: { room: { room_id: "R", room_binding_id: "B" }, hand_index: hand },
    source_event: { hand_index: hand, source_event_type: "RAISE" } });
  for (const mode of ["standard", "active", "eco"]) {
    const budget = ledger(mode, 1, 1);
    assert.deepEqual(budget.claimFilter(), {});
    assert.throws(() => budget.recordSkip(receipt), invalid);
  }
  assert.deepEqual(ledger("reserve", 1).claimFilter(), only);
  assert.deepEqual(ledger("reserve", 5, 1).claimFilter(), only);
  const budget = ledger();
  assert.deepEqual(budget.claimFilter(), {});
  assert.equal(budget.reserve(ctx(1)), true);
  assert.deepEqual(budget.claimFilter(), thisHand);
  budget.recordSkip(receipt);
  assert.throws(() => budget.recordSkip({ ...receipt, hand_index: 2 }), invalid);
  assert.equal(budget.reserve(ctx(1)), false);
  assert.equal(budget.reserve(ctx(2)), true);
  assert.deepEqual(budget.claimFilter(), { question_only_hand: 2 });
  assert.equal(budget.reserve(ctx(3)), true);
  assert.deepEqual(budget.claimFilter(), only);
  assert.equal(budget.reserve(ctx(4)), false);
  assert.equal(budget.snapshot().calls, 3);
});

test("首次没有范围提示也不可换房，额度耗尽的跳过独立记账，换手后恢复", () => {
  const budget = createSeatBudget({ policy: { ...policy, per_hand: 1 }, origin: "loop" });
  budget.recordSkip(receipt);
  assert.throws(() => budget.recordSkip({ ...receipt, room_id: "different" }), invalid);
  const context = { schema: "tokengame.seat-ai-context.v1", seat_id: "A", player_id: "me",
    room: { room: { room_id: "R", room_binding_id: "B" }, hand_index: 1 },
    hand: { status: "active", seats: [{ id: "me", seat_id: "A" }] },
    source_event: { hand_index: 1, source_event_type: "PLAYER_PUBLIC_SPEECH", source_event_id: "q1" },
    timeline: [{ type: "PLAYER_PUBLIC_SPEECH", event_id: "q1", payload: { speaker_type: "PLAYER", scope: "TABLE_PUBLIC",
      hand_index: 1, seat_id: "A", player_id: "me", text: questions[0].text } }] };
  assert.ok(budget.reserve(context));
  budget.confirm("silent");
  budget.recordSkip(receipt);
  assert.equal(budget.handUsage().skipped_budget, 1);
  assert.equal(budget.handUsage().skipped_mode, 1);
  budget.recordSkip({ ...receipt, hand_index: 2 });
  assert.equal(budget.handUsage().skipped_budget, 0);
  assert.equal(budget.handUsage().skipped_mode, 1);
  assert.equal(budget.snapshot().calls, 1);
  assert.equal(budget.snapshot().silent, 1);
});

test("运行器跳过不领租约，旧服务未识别过滤时仍由本地预算兜底", async () => {
  const calls = [];
  let turn = 0, evaluations = 0;
  const runner = createSeatRunner({ connection, usagePolicy: policy,
    driver: { async evaluate() { evaluations++; } }, fetchImpl: async (_, init) => {
      const { command, params } = JSON.parse(init.body);
      calls.push({ command, params });
      if (command === "ai.take_intents") return response({ seats_polled: 1, ...(++turn === 1 ?
        { intents: [], skipped: receipt } : { intents: [{ accepted: true, intent_id: "intent-1" }] }) });
      if (command === "ai.start") return response({ started: { turn_id: "turn-1" }, model_context: {
        schema: "tokengame.seat-ai-context.v1", seat_id: "A", room: { room: receipt, hand_index: 1 },
        source_event: { hand_index: 1, source_event_type: "RAISE" } } });
      return response({ resolved: { turn_id: "turn-1" } });
    } });
  try {
    assert.deepEqual(await runner.tick(), { claimed: 0, resolved: 0 });
    assert.deepEqual(calls, [{ command: "ai.take_intents", params: only }]);
    assert.equal(runner.usage().skipped_mode, 1);
    assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
    assert.equal(calls.at(-1).params.decision, "silent");
    assert.equal(evaluations, 0);
    assert.equal(runner.usage().skipped_mode, 2);
    assert.equal(runner.usage().silent, 0);
  } finally { await runner.stop(); }
});
