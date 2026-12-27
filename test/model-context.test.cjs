"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { InProcessCoreClient, HttpCoreClient } = require("../src/host/core-client.cjs");
const { LIVELY_V1 } = require("../src/authority/seat-ai-store.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { fitModelTimeline } = require("../src/shared/model-timeline.cjs");

async function setup(t, transport = "in_process", extra = {}, count = 2) {
  let at = 1_000_000;
  const surface = new CommandSurface({
    now: () => at,
    deckFactory: () => stackedDeck(["As", "Kd", "Qh", "Jc", "Ts", "9d", "2c", "3d", "4h", "5s", "6c"]),
    ...extra,
  });
  let core = new InProcessCoreClient({ surface });
  if (transport === "http") {
    const server = createCommandServer({ surface, dueWork: false, internalToken: "model-context-core" });
    const address = await server.start({ port: 0 });
    t.after(() => server.stop());
    core = new HttpCoreClient({ origin: address, token: "model-context-core" });
  }
  const a = await core.dispatch("room.create", { player_id: "context-a", table_rules_version: "context-rules" });
  const b = await core.dispatch("room.join", { player_id: "context-b", invite_code: a.invite_code });
  const entries = [a, b];
  while (entries.length < count) {
    entries.push(await core.dispatch("room.join", { player_id: "context-" + entries.length, invite_code: a.invite_code }));
  }
  const act = (entry, command, params = {}) => core.dispatch(command, {
    seat_id: entry.seat.seat_id, recovery_credential: entry.recovery_credential, ...params,
  });
  for (const entry of entries) {
    await act(entry, "room.confirm_public_scope", { acknowledged: true });
    await act(entry, "seat.connect", { connection_id: `${entry.seat.player_id}-conn` });
    await act(entry, "seat.ready");
  }
  await core.dispatch("hand.evaluate_start");
  at += 3_500;
  assert.equal((await core.dispatch("hand.start_if_due")).started, true);
  const say = (entry, text) => act(entry, "chat.say", { text, idempotency_key: require("node:crypto").randomUUID() });
  return { surface, core, a, b, entries, act, say, advance: (ms) => { at += ms; } };
}

for (const transport of ["in_process", "http"]) {
  test(`${transport}: ai.start 同步返回当前权威上下文和本席手牌，不用旧 claim 快照`, async (t) => {
    const f = await setup(t, transport);
    const claim = (await f.act(f.a, "ai.take_intents")).intents;
    assert.equal(claim.length, 1);
    const old = claim[0];
    await f.say(f.b, "newest-authoritative-source");
    const start = await f.act(f.a, "ai.start", { intent_id: old.intent_id, claim_token: old.claim_token,
      context: { payload: { text: "model-forged-context" } } });
    assert.equal(start.started.seat_id, f.a.seat.seat_id);
    assert.equal(Object.hasOwn(start.started, "model_context"), false);
    const context = start.model_context;
    assert.ok(context, "旧实现只有 started，缺少供模型推理的本席上下文");
    assert.equal(context.schema, "tokengame.seat-ai-context.v1");
    assert.equal(context.seat_id, f.a.seat.seat_id);
    assert.equal(context.player_id, "context-a");
    assert.equal(context.turn_id, start.started.turn_id);
    assert.equal(context.source_event.source_event_id, start.started.source_event_id);
    assert.notEqual(context.source_event.source_event_id, old.context.source_event_id);
    assert.equal(context.source_event.payload.text, "newest-authoritative-source");
    assert.equal(JSON.stringify(context).includes("model-forged-context"), false);
    assert.deepEqual(context.hand, (await f.act(f.a, "view.hand")).hand);
    assert.equal(context.hand.seats.length, 2);
    const own = context.hand.seats.find((seat) => seat.id === "context-a");
    const opponent = context.hand.seats.find((seat) => seat.id === "context-b");
    assert.equal(own.hole_cards.length, 2);
    assert.equal(opponent.hole_cards, null);
    assert.equal(context.timeline_total, 1);
    assert.equal(context.timeline.length, 1);
    assert.equal(context.timeline_truncated, false);
    assert.deepEqual(context.room, (await f.core.dispatch("view.projection")).room);
    const otherClaims = (await f.act(f.b, "ai.take_intents")).intents;
    assert.equal(otherClaims.length, 1);
    const other = await f.act(f.b, "ai.start", { intent_id: otherClaims[0].intent_id, claim_token: otherClaims[0].claim_token });
    assert.equal(other.model_context.hand.seats.find((seat) => seat.id === "context-a").hole_cards, null);
    assert.equal(other.model_context.hand.seats.find((seat) => seat.id === "context-b").hole_cards.length, 2);
    const events = (await f.core.dispatch("view.ai_events")).events;
    const startedEvents = events.filter((event) => event.type === "SEAT_AI_EVALUATION_STARTED");
    assert.equal(startedEvents.length, 2);
    assert.equal(JSON.stringify(events).includes("model_context"), false);
    assert.equal(JSON.stringify(events).includes("hole_cards"), false);
    const publicHand = (await f.core.dispatch("view.projection")).public_hand;
    assert.equal(publicHand.seats.length, 2);
    for (const seat of publicHand.seats) assert.equal(seat.hole_cards, null);
    context.source_event.payload.text = "mutated-copy";
    context.hand.seats[0].hole_cards = ["2s", "2h"];
    assert.equal(f.surface.orchestrator.ai.seats.get(f.a.seat.seat_id).active_turn.context.payload.text, "newest-authoritative-source");
  });
}

test("上下文时间线最近50条，同时声明总数和截断，不伪称完整历史", async (t) => {
  const f = await setup(t, "in_process", { aiLimits: { ...LIVELY_V1, playerMaxPerHand: 100, playerMaxPerRollingWindow: 100 } });
  for (let i = 0; i < 56; i += 1) await f.say(f.a, `timeline-message-${i}`);
  const claim = (await f.act(f.a, "ai.take_intents")).intents;
  assert.equal(claim.length, 1);
  const result = await f.act(f.a, "ai.start", { intent_id: claim[0].intent_id, claim_token: claim[0].claim_token });
  assert.ok(result.model_context, "必须有权威上下文");
  assert.equal(result.model_context.timeline.length, 50);
  assert.equal(result.model_context.timeline_total, 56);
  assert.equal(result.model_context.timeline_truncated, true);
  assert.equal(result.model_context.timeline[0].payload.text, "timeline-message-6");
  assert.equal(result.model_context.timeline.at(-1).payload.text, "timeline-message-55");
});

async function startForA(f) {
  const claim = (await f.act(f.a, "ai.take_intents")).intents;
  assert.equal(claim.length, 1);
  const { intent_id, claim_token } = claim[0];
  return f.act(f.a, "ai.start", { intent_id, claim_token });
}

test("长桌只读取模型窗口内的消息，旧聊天仍可全量回看，新房不继承旧计数", async t => {
  const f = await setup(t);
  const ai = f.surface.orchestrator.ai;
  for (let i = 0; i < 72; i++) {
    ai.record("PLAYER_PUBLIC_SPEECH", { text: "旧消息" + i, speaker_type: "PLAYER", seat_id: f.b.seat.seat_id });
    ai.record("SEAT_AI_MODE_UNCHANGED", { mode: "ON" });
  }
  const old = ai.events.find(e => e.type === "PLAYER_PUBLIC_SPEECH");
  let reads = 0;
  Object.defineProperty(old.payload, "text", {
    enumerable: true, get() { reads++; return "旧消息0"; },
  });
  await f.say(f.b, "最新消息");
  const { model_context: c } = await startForA(f);
  assert.equal(reads, 0, "模型不应读取已落在窗口外的旧消息正文");
  assert.equal(c.timeline_total, 73);
  assert.equal(c.timeline[0].payload.text, "旧消息23");
  assert.equal(c.timeline.at(-1).payload.text, "最新消息");
  c.timeline.at(-1).payload.text = "篡改";
  const full = ai.publicTimeline();
  assert.equal(full.length, 73);
  assert.equal(full[0].payload.text, "旧消息0");
  assert.equal(full.at(-1).payload.text, "最新消息");
  ai.resetState();
  assert.deepEqual(ai.modelSpeechWindow(), { timeline: [], total: 0 });
});

test("进程内返回的聊天回执不能改写原事件或之后的模型上下文", async t => {
  const f = await setup(t);
  const first = await f.say(f.b, "牌桌原文");
  first.published.text = "改写回执";
  assert.equal((await f.core.dispatch("view.timeline")).timeline.at(-1).payload.text, "牌桌原文");
  const { started, model_context: c } = await startForA(f);
  assert.equal(c.timeline.at(-1).payload.text, "牌桌原文");
  started.turn_id = "改变启动回执";
  const events = (await f.core.dispatch("view.ai_events")).events;
  assert.equal(events.find(e => e.type === "SEAT_AI_EVALUATION_STARTED").payload.turn_id, c.turn_id);
});

test("进程内首发和多次重试的回执互相独立，同键只发一次", async t => {
  const f = await setup(t);
  const submit = () => f.act(f.a, "chat.say", { idempotency_key: "one-chat", text: "一次" });
  const first = await submit();
  const expected = structuredClone(first.published);
  first.published.text = "改首发";
  const replay = await submit();
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.published, expected);
  replay.published.text = "改重试";
  assert.deepEqual((await submit()).published, expected);
  assert.equal((await f.core.dispatch("view.timeline")).timeline.length, 1);
});

for (const view of ["view.room_events", "view.ai_events"]) {
  test(view + " 返回独立的诊断快照，写入副本不能污染日志", async t => {
    const f = await setup(t);
    const events = (await f.core.dispatch(view)).events;
    assert.ok(events.length > 0);
    events[0].payload.test_only = true;
    assert.equal((await f.core.dispatch(view)).events[0].payload.test_only, undefined);
  });
}

test("命令只认已登记的名称", async t => {
  const f = await setup(t);
  assert.throws(() => f.surface.dispatch("toString"), { code: "unknown_command" });
});

const bytes = value => Buffer.byteLength(JSON.stringify(value), "utf8");

test("共享裁剪按 JSON 转义后的精确字节执行，完整保留问题和来源，不改输入", () => {
  const rows = ["旧话", questions[0].text, "换行\n\"\\", "新话👋"].map((text, i) => ({
    event_id: "event-" + i, payload: { text },
  }));
  const context = {
    source_event: { question_event_id: rows[1].event_id, source_event_id: rows[3].event_id, payload: rows[3].payload },
    timeline: rows, timeline_total: rows.length, timeline_truncated: false,
  };
  const original = structuredClone(context);
  const droppedOne = { ...context, timeline: rows.slice(1), timeline_truncated: true };
  assert.deepEqual(fitModelTimeline(context, bytes(context)), context);
  assert.deepEqual(fitModelTimeline(context, bytes(context) - 1), droppedOne);
  assert.deepEqual(fitModelTimeline(context, bytes(droppedOne)), droppedOne);
  assert.deepEqual(fitModelTimeline(context, bytes(droppedOne) - 1), { ...droppedOne, timeline: [rows[1], rows[3]] });
  const necessary = { ...droppedOne, timeline: [rows[1]] };
  assert.deepEqual(fitModelTimeline(context, -1), necessary);
  assert.deepEqual(fitModelTimeline(necessary, 0), necessary);
  assert.deepEqual(context, original);
});

test("单条聊天无法装入时保留完整来源，时间线如实报告省略", () => {
  const source = { source_event_id: "event", payload: { text: "👨‍👩‍👧‍👦".repeat(100) } };
  const context = {
    source_event: source, timeline: [{ event_id: "event", payload: source.payload }],
    timeline_total: 1, timeline_truncated: false,
  };
  const minimal = { ...context, timeline: [], timeline_truncated: true };
  assert.deepEqual(fitModelTimeline(context, bytes(minimal)), minimal);
});

for (const gameId of ["holdem", "zhajinhua"]) {
  test(gameId + " 四席长聊天按整个 JSON 的 UTF-8 字节裁剪，保留本人问题和最新来源", async t => {
    const f = await setup(t, "in_process", { gameId }, 4);
    for (let i = 0; i < 6; i++) {
      if (i === 3) f.advance(LIVELY_V1.playerRollingWindowMs);
      for (const entry of f.entries) {
        const text = i === 0 && entry === f.a ? questions[0].text : "👨‍👩‍👧‍👦".repeat(100);
        await f.say(entry, text);
      }
    }
    const timeline = f.surface.orchestrator.ai.publicTimeline();
    assert.equal(timeline.length, 24);
    const result = await startForA(f);
    const context = result.model_context;
    const envelope = { ok: true, status: 200, contract_version: CONTRACT_VERSION, result };
    assert.ok(bytes({ ...context, timeline }) > 64 * 1024, "不裁剪时应超过模型客户端上限");
    assert.ok(bytes(context) <= 44 * 1024);
    assert.ok(bytes(envelope) < 64 * 1024);
    assert.equal(context.timeline_total, timeline.length);
    assert.equal(context.timeline_truncated, true);
    assert.ok(context.timeline.length > 1 && context.timeline.length < timeline.length);
    assert.deepEqual(context.timeline, [timeline[0], ...timeline.slice(1 - context.timeline.length)]);
    assert.equal(context.source_event.source_event_id, timeline.at(-1).event_id);
    assert.deepEqual(context.source_event.payload, timeline.at(-1).payload);
    assert.equal(pendingQuestion(context)?.id, timeline[0].event_id);
    assert.deepEqual(context.hand, (await f.act(f.a, "view.hand")).hand);
    assert.deepEqual(f.surface.orchestrator.ai.publicTimeline(), timeline);
    const answer = await f.act(f.a, "ai.resolve", { turn_id: result.started.turn_id, decision: "silent" });
    assert.equal(answer.resolved.source_event_id, timeline.at(-1).event_id);
    assert.equal(f.surface.orchestrator.ai.seatState(f.a.seat.seat_id).active_turn_id, null);
  });
}

test("超长组合字素按整条消息舍弃，保留连续的最新消息和完整来源", async t => {
  const f = await setup(t);
  const text = "字" + "\u20dd".repeat(4095);
  for (const entry of [f.a, f.b, f.a, f.b]) await f.say(entry, text);
  const timeline = f.surface.orchestrator.ai.publicTimeline();
  const { model_context: context } = await startForA(f);
  assert.ok(bytes(context) <= 44 * 1024);
  assert.equal(context.timeline_truncated, true);
  assert.equal(context.timeline_total, 4);
  assert.ok(context.timeline.length > 0 && context.timeline.length < 4);
  assert.deepEqual(context.timeline, timeline.slice(-context.timeline.length));
  assert.equal(context.source_event.payload.text, text);
});

test("尚未处理的本人提问超出最近 50 条，保留原事件及最新 49 条", async t => {
  const f = await setup(t, "in_process", { aiLimits: { playerMaxPerHand: 100, playerMaxPerRollingWindow: 100 } });
  await f.say(f.a, questions[1].text);
  for (let i = 0; i < 55; i++) await f.say(f.b, "桌聊-" + i);
  const timeline = f.surface.orchestrator.ai.publicTimeline();
  const { model_context: context } = await startForA(f);
  assert.equal(context.timeline_total, 56);
  assert.equal(context.timeline_truncated, true);
  assert.equal(pendingQuestion(context)?.id, timeline[0].event_id);
  assert.deepEqual(context.timeline, [timeline[0], ...timeline.slice(-49)]);
});

test("旧手的 intent 在新手不能启动，也不能以错误路径拿到新手私有上下文", async (t) => {
  const f = await setup(t);
  const claim = (await f.act(f.a, "ai.take_intents")).intents;
  assert.equal(claim.length, 1);
  const hand = (await f.core.dispatch("view.projection")).public_hand;
  const actor = hand.actor_player_id === "context-a" ? f.a : f.b;
  await f.act(actor, "hand.act", { action: "fold", hand_id: hand.hand_id, expected_revision: hand.revision, idempotency_key: "fold-previous-hand-context" });
  for (const entry of [f.a, f.b]) await f.act(entry, "seat.ready");
  f.advance(20_000);
  await f.core.dispatch("hand.evaluate_start");
  f.advance(3_500);
  assert.equal((await f.core.dispatch("hand.start_if_due")).started, true);
  await assert.rejects(f.act(f.a, "ai.start", { intent_id: claim[0].intent_id, claim_token: claim[0].claim_token }),
    (error) => error.code === "intent_not_found" && !JSON.stringify(error).includes("model_context"));
});

test("model_context 保留既有自愿亮牌与摊牌公开规则，不另造手牌裁剪", async (t) => {
  const f = await setup(t);
  let hand = (await f.core.dispatch("view.projection")).public_hand;
  const loser = hand.actor_player_id === "context-a" ? f.a : f.b;
  const winner = loser === f.a ? f.b : f.a;
  await f.act(loser, "hand.act", { action: "fold", hand_id: hand.hand_id, expected_revision: hand.revision, idempotency_key: "context-fold-visibility" });
  let claim = (await f.act(loser, "ai.take_intents")).intents;
  assert.equal(claim.length, 1);
  const concealed = await f.act(loser, "ai.start", { intent_id: claim[0].intent_id, claim_token: claim[0].claim_token });
  assert.equal(concealed.model_context.hand.seats.find((seat) => seat.id === winner.seat.player_id).hole_cards, null);
  await f.act(loser, "ai.resolve", { turn_id: concealed.started.turn_id, decision: "silent" });
  hand = (await f.core.dispatch("view.projection")).public_hand;
  await f.act(winner, "hand.reveal", { hand_id: hand.hand_id, expected_revision: hand.revision, idempotency_key: "context-voluntary-reveal" });
  f.advance(5_001);
  await f.say(winner, "voluntary-reveal-visible");
  claim = (await f.act(loser, "ai.take_intents")).intents;
  assert.equal(claim.length, 1);
  const revealed = await f.act(loser, "ai.start", { intent_id: claim[0].intent_id, claim_token: claim[0].claim_token });
  assert.equal(revealed.model_context.hand.seats.find((seat) => seat.id === winner.seat.player_id).hole_cards.length, 2);

  const showdown = await setup(t);
  for (let i = 0; i < 2; i += 1) {
    const current = (await showdown.core.dispatch("view.projection")).public_hand;
    const actor = current.actor_player_id === "context-a" ? showdown.a : showdown.b;
    await showdown.act(actor, "hand.act", { action: i === 0 ? "all_in" : "call", hand_id: current.hand_id,
      expected_revision: current.revision, idempotency_key: `context-showdown-${i}` });
  }
  const publicHand = (await showdown.core.dispatch("view.projection")).public_hand;
  assert.equal(publicHand.status, "complete");
  // The all-in loser automatically sits out. Only the still-participating
  // seat can evaluate the settlement. Both hands are public at showdown.
  const state = entry => showdown.surface.orchestrator.rooms.seatState(entry.seat.seat_id);
  const participants = [showdown.a, showdown.b];
  const bust = participants.find(entry => state(entry).stack === 0);
  const remaining = participants.find(entry => state(entry).stack > 0);
  assert.ok(bust && remaining);
  assert.equal(state(bust).state, "SIT_OUT");
  assert.deepEqual((await showdown.act(bust, "ai.take_intents")).intents, []);
  const claims = (await showdown.act(remaining, "ai.take_intents")).intents;
  assert.equal(claims.length, 1);
  const settled = await showdown.act(remaining, "ai.start", { intent_id: claims[0].intent_id, claim_token: claims[0].claim_token });
  assert.equal(settled.model_context.seat_id, remaining.seat.seat_id);
  assert.equal(settled.model_context.source_event.source_event_type, "HAND_SETTLED");
  assert.equal(settled.model_context.hand.seats.length, 2);
  for (const seat of settled.model_context.hand.seats) assert.equal(seat.hole_cards.length, 2);
});
