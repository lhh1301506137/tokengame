"use strict";

// 仅内存命令面、可控时钟和合成发言。按公开事件序号核对关联，不用文字猜测。
const assert = require("node:assert/strict");
const test = require("node:test");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { SeatAiStore, EVALUATION_LEASE_MS } = require("../src/authority/seat-ai-store.cjs");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { LOCAL_TEST_WINDOW_MS } = require("../src/shared/test-table-timing.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams, chatBindingParams } = require("../test-support/action-binding.cjs");

function questionClock({ configured = true, testWindowMs, handBasis } = {}) {
  let now = 1000;
  const store = new SeatAiStore({ now: () => now, testWindowMs });
  const scope = { seatId: "A", tableRulesVersion: "v1", roomBindingId: "room" };
  store.registerSeat({ seatId: "A", playerId: "alice" });
  store.confirmDefaultPublicScope({ ...scope, acknowledged: true });
  if (configured) store.configureSeatAi({ seatId: "A", expectedRevision: 0,
    configuration: { name: "助手", avatar: "AI", maxPublicPerHand: 3, responseTimeoutMs: 1000 } });
  store.startHand();
  const ask = index => store.submitPlayerText({ ...scope, text: questions[index].text }).published.sequence;
  const sequence = ask(0);
  const intent = store.findWorkItemBySeat("A");
  const turnId = store.startEvaluation({ seatId: "A", intentId: intent.intent_id, handBasis }).payload.turn_id;
  return {
    store, ask, sequence, turnId,
    advance(ms) { now += ms; },
    progress: () => store.viewerTimeline("A").question_progress ?? [],
    resolve: () => store.resolveEvaluation({ ...scope, turnId, handBasis, decision: "public_speech", text: "合成回答" }),
  };
}

for (const windowMs of [1000, LOCAL_TEST_WINDOW_MS]) {
  test("响应窗口 " + windowMs + "ms 在截止当拍关闭原提问，保留真实租约、额度和下一问", () => {
    const f = questionClock({ testWindowMs: windowMs === 1000 ? undefined : windowMs });
    const waiting = f.ask(1);
    const expected = state => [{ sequence: f.sequence, state }, { sequence: waiting, state: "waiting" }];
    f.advance(windowMs - 1);
    assert.deepEqual(f.progress(), expected("active"));
    f.advance(1);
    const before = f.store.seatState("A");
    const events = f.store.events.length;
    assert.equal(before.active_turn_id, f.turnId);
    assert.equal(before.ai_hand_quota_remaining, 3);
    assert.deepEqual(f.progress(), expected("closed"));
    assert.deepEqual(f.store.seatState("A"), before);
    assert.equal(f.store.events.length, events);
    assert.deepEqual(f.store.reclaimExpiredEvaluations(), []);
    f.advance(1);
    assert.deepEqual(f.progress(), expected("closed"));
    assert.equal(f.resolve().payload.reason, "response_timeout");
    assert.equal(f.store.seatState("A").ai_hand_quota_remaining, 3);
    assert.deepEqual(f.progress(), expected("closed"));
  });
}

test("截止前一毫秒仍可关联公开回复，未配置响应截止不自行缩短租约", () => {
  for (const configured of [true, false]) {
    const f = questionClock({ configured });
    f.advance((configured ? 1000 : EVALUATION_LEASE_MS) - 1);
    assert.deepEqual(f.progress(), [{ sequence: f.sequence, state: "active" }]);
    assert.equal(f.resolve().payload.question_sequence, f.sequence);
    assert.deepEqual(f.progress(), []);
  }
});

test("起评时已结束但结算事件尚未派发，不以旧待办替结算感言挂靠原问题", () => {
  const f = questionClock({ handBasis: { hand_id: "one", step: 1, status: "complete" } });
  assert.deepEqual(f.progress(), [{ sequence: f.sequence, state: "closed" }]);
  assert.equal(f.store.evaluationContext("A", f.turnId).question_event_id, undefined);
  const { payload } = f.resolve();
  assert.equal(payload.based_on_settlement, true);
  assert.equal(payload.question_sequence, undefined);
});

function table(gameId) {
  let now = 1000;
  const surface = new CommandSurface({ gameId, now: () => now, deckFactory: standardDeck, walletFile: ":memory:" });
  const o = surface.orchestrator;
  const a = surface.dispatch("room.create", { player_id: "A", table_rules_version: o.game.rules_version });
  const b = surface.dispatch("room.join", { player_id: "B", invite_code: a.invite_code });
  const send = (seat, command, args = {}) => surface.dispatch(command,
    { seat_id: seat.seat.seat_id, recovery_credential: seat.recovery_credential, ...args });
  for (const seat of [a, b]) {
    send(seat, "room.confirm_public_scope", { acknowledged: true });
    send(seat, "seat.connect", { connection_id: seat.seat.player_id });
    send(seat, "seat.ready", { ready: true });
  }
  surface.dispatch("hand.evaluate_start");
  now += TABLE_LIFECYCLE_V1.readyCountdownMs;
  assert.equal(surface.dispatch("hand.start_if_due").started, true);
  const timeline = (seat = a) => send(seat, "view.timeline", { viewer_seat_id: seat.seat.seat_id });
  const take = () => {
    const { intents } = send(a, "ai.take_intents");
    assert.equal(intents.length, 1);
    const { intent_id, claim_token } = intents[0];
    return { intent_id, claim_token };
  };
  return {
    ask(index) {
      send(a, "chat.say", { text: questions[index].text, ...chatBindingParams() });
      return timeline().timeline.at(-1).sequence;
    },
    take, start: (intent = take()) => send(a, "ai.start", intent),
    publish: (turn, text) => send(a, "ai.resolve", { turn_id: turn.started.turn_id, decision: "public_speech", text }).resolved,
    fold() {
      const actor = o.hand.publicProjection().actor_player_id === "A" ? a : b;
      send(actor, "hand.act", { action: "fold", ...actionBindingParams(o) });
      assert.equal(o.hand.status, "complete");
    },
    progress() {
      assert.equal(timeline(b).question_progress, undefined);
      return timeline().question_progress ?? [];
    },
  };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 已领取未起评的问题不再关联后来的独立结算感言", () => {
    const f = table(game);
    const first = f.ask(0), second = f.ask(1);
    const claimed = f.take();
    const previous = { sequence: first, state: "replaced" };
    assert.deepEqual(f.progress(), [previous, { sequence: second, state: "waiting" }]);
    f.fold();
    assert.deepEqual(f.progress(), [previous, { sequence: second, state: "closed" }]);
    const turn = f.start(claimed);
    assert.equal(turn.model_context.source_event.source_event_type, "HAND_SETTLED");
    assert.equal(pendingQuestion(turn.model_context), null);
    const result = f.publish(turn, "本手结算感言");
    assert.equal(result.based_on_settlement, true);
    assert.equal(result.question_sequence, undefined);
    assert.equal(turn.model_context.source_event.question_event_id, undefined);
    assert.deepEqual(f.progress(), [previous, { sequence: second, state: "closed" }]);
  });

  test(game + " 保留结算前已起评问题的回复，另一个排队问题独立关闭", () => {
    const f = table(game);
    const first = f.ask(0), turn = f.start(), second = f.ask(1);
    assert.ok(pendingQuestion(turn.model_context));
    f.fold();
    const closed = { sequence: second, state: "closed" };
    assert.deepEqual(f.progress(), [{ sequence: first, state: "active" }, closed]);
    const result = f.publish(turn, "结算前开始的回答");
    assert.equal(result.question_sequence, first);
    assert.equal(result.basis_change, "settled");
    assert.deepEqual(f.progress(), [closed]);
  });
}
