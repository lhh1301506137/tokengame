"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SeatAiStore } = require("../src/authority/seat-ai-store.cjs");
const { createSeatBudget } = require("../src/agent/seat-budget.cjs");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { desktopTableData } = require("../src/host/desktop-table-prompt.cjs");

const policy = { mode: "on_request", per_hand: 4, per_session: 10 };
const scope = { tableRulesVersion: "table-rules-v1", roomBindingId: "room-one" };
const person = seat => "player-" + seat;

function fixture() {
  let now = 5000;
  const ai = new SeatAiStore({ now: () => now });
  for (const seatId of ["A", "B"]) {
    ai.registerSeat({ seatId, playerId: person(seatId) });
    ai.confirmDefaultPublicScope({ ...scope, seatId, acknowledged: true });
  }
  ai.startHand();
  let sequence = 0;
  const say = (who, text) => ai.submitPlayerText({ seatId: who, text, ...scope }).published;
  const action = () => ai.notifyDomainEvent({ type: "RAISE", eventId: "bet-" + ++sequence });
  const start = (seatId = "A") => {
    const intent = ai.findWorkItemBySeat(seatId);
    const turn = ai.startEvaluation({ seatId, intentId: intent.intent_id }).payload;
    return {
      schema: "tokengame.seat-ai-context.v1", seat_id: seatId, player_id: person(seatId), turn_id: turn.turn_id,
      source_event: ai.evaluationContext(seatId, turn.turn_id),
      room: { room: { room_binding_id: scope.roomBindingId }, hand_index: turn.hand_index },
      hand: { contract: "tokengame.holdem-hand.v1", status: "active", street: "preflop", board: [],
        actor_player_id: person("B"), pot_total: 3, current_bet: 2,
        seats: ["A", "B"].map((s, i) => ({ id: person(s), seat_id: s, status: "active",
          seat_index: i, stack: 200, round_commitment: i + 1, hole_cards: s === seatId ? ["As", "Js"] : null })) },
      timeline: ai.publicTimeline(),
    };
  };
  const finish = data => ai.resolveEvaluation({ ...scope, seatId: data.seat_id, turnId: data.turn_id, decision: "silent" });
  return { ai, say, action, start, finish, advance: () => { now += 6000; ai.promotePendingContexts(); } };
}

test("问题进度只给本人，开始前新问题取代旧问题，开始后只替换尚未处理的一条", () => {
  const f = fixture();
  const mine = () => f.ai.viewerTimeline("A").question_progress ?? [];
  const a = f.say("A", questions[1].text);
  assert.deepEqual(mine(), [{ sequence: a.sequence, state: "waiting" }]);
  assert.equal(f.ai.viewerTimeline("B").question_progress, undefined);
  const next = f.say("A", questions[0].text);
  const prior = { sequence: a.sequence, state: "replaced" };
  f.say("B", questions[0].text);
  f.action();
  assert.deepEqual(mine(), [prior, { sequence: next.sequence, state: "waiting" }]);
  const first = f.start();
  assert.notEqual(first.source_event.source_event_id, next.event_id);
  const queued = f.say("A", questions[2].text);
  f.advance();
  const third = f.say("A", questions[3].text);
  f.action();
  const later = [{ sequence: queued.sequence, state: "replaced" }, { sequence: third.sequence, state: "waiting" }];
  assert.deepEqual(mine(), [prior, { sequence: next.sequence, state: "active" }, ...later]);
  const speak = turn => f.ai.resolveEvaluation({ ...scope, seatId: "A", turnId: turn.turn_id,
    decision: "public_speech", text: "同一句话", question_sequence: 999 }).payload;
  assert.equal(speak(first).question_sequence, next.sequence);
  assert.deepEqual(mine(), [prior, ...later]);
  f.advance();
  const second = f.start();
  assert.equal(pendingQuestion(second).id, third.event_id);
  assert.equal(speak(second).question_sequence, third.sequence);
  assert.deepEqual(mine(), [prior, later[0]]);
  f.advance(); f.action();
  assert.equal(speak(f.start()).question_sequence, undefined, "自主发言不挂靠旧问题");
  f.ai.startHand();
  assert.deepEqual(mine(), []);
  assert.deepEqual(f.ai.publicTimeline().filter(e => e.type === "AI_PUBLIC_SPEECH")
    .map(e => e.payload.question_sequence), [next.sequence, third.sequence, undefined]);
});

test("不把关闭、沉默、取消、回收及手间普通聊天算成公开回答。换手不带回在途问题", () => {
  for (const end of ["silent", "cancel", "off", "lease", "next"]) {
    const f = fixture(), mine = () => f.ai.viewerTimeline("A").question_progress ?? [];
    const entry = f.say("A", questions[1].text), first = f.start();
    if (end === "silent") f.finish(first);
    if (end === "cancel") f.ai.cancelSeatWork("A");
    if (end === "off") f.ai.setSeatAiMode({ seatId: "A", mode: "OFF" });
    if (end === "lease") for (let i=0; i<21; i++) f.advance();
    if (end === "next") f.ai.startHand();
    assert.deepEqual(mine(), end === "next" ? [] : [{ sequence: entry.sequence, state: "closed" }], end);
    if (end !== "silent") {
      f.ai.resolveEvaluation({ ...scope, seatId: "A", turnId: first.turn_id, decision: "public_speech", text: "未送达" });
    }
    assert.equal(f.ai.publicTimeline().length, 1);
    if (end === "off") {
      f.say("A", questions[0].text);
      assert.equal(mine().length, 1);
    }
  }
  const f = fixture();
  f.ai.submitPlayerText({ ...scope, seatId: "A", text: questions[0].text, handActive: false });
  assert.equal(f.ai.viewerTimeline("A").question_progress, undefined);
  f.say("A", "搭档，这手怎么看？试试");
  assert.equal(f.ai.viewerTimeline("A").question_progress, undefined);
});

test("每条快捷原句仅授权本席。额度不因同一事件重放或重连重复扣款", () => {
  for (const q of questions) {
    const f = fixture(), sessions = new Map();
    const entry = f.say("A", q.text);
    const a = f.start(), b = f.start("B");
    const instance = () => createSeatBudget({ policy, sessions, origin: "private" });
    const seat = instance();
    assert.equal(pendingQuestion(a).id, entry.event_id);
    assert.equal(pendingQuestion(b), null);
    assert.equal(instance().reserve(b), false);
    assert.equal(seat.reserve(a), true);
    assert.equal(instance().reserve(a), false);
    assert.equal(seat.snapshot().calls, 1);
    assert.ok(!JSON.stringify(seat.snapshot()).includes(entry.event_id));
    f.finish(a); f.advance(); f.action();
    const next = f.start();
    assert.equal(next.source_event.question_event_id, undefined);
    assert.equal(seat.reserve(next), false, "不能从旧时间线自动答第二遍");
  }
});

test("密集桌聊和行动只合并本人最后一次待答问题，保留最新牌局来源和固定桌面意图", () => {
  const f = fixture();
  f.say("A", questions[1].text);
  const latest = f.say("A", questions[0].text);
  for (const text of ["🤔", "😂", questions[3].text]) f.say("B", text);
  f.action();
  const data = f.start();
  assert.equal(data.source_event.source_event_type, "RAISE");
  assert.equal(data.source_event.question_event_id, latest.event_id);
  assert.equal(pendingQuestion(data).prompt, questions[0]);
  const rendered = desktopTableData(data);
  assert.deepEqual(rendered.table_cues.at(-1), { seat: 1, question: questions[0].meaning, current: true });
  assert.equal(rendered.table_cues.length, 3);
  assert.ok(!JSON.stringify(rendered).includes(questions[0].text));
  assert.equal(createSeatBudget({ policy }).reserve(data), true);
});

test("本人提问后紧接跟注窗口，五种模式都优先处理并跨模式去重", () => {
  for (const mode of ["standard", "eco", "active", "reserve", "on_request"]) {
    const f = fixture(), sessions = new Map();
    const budget = next => createSeatBudget({ policy: { ...policy, mode: next }, sessions, origin: "private" });
    const question = f.say("A", questions[0].text);
    f.ai.notifyDomainEvent({ type: "SEAT_ACTION_WINDOW_OPENED", eventId: "after-call" });
    const data = f.start();
    data.recent_table_events = [{ type: "player_action", action: "call" }];
    assert.equal(data.source_event.source_event_type, "SEAT_ACTION_WINDOW_OPENED");
    assert.equal(pendingQuestion(data).id, question.event_id);
    const first = budget(mode);
    assert.equal(first.reserve(data, false), false, "仍须可调用宿主");
    assert.equal(first.reserve(data), true, mode);
    for (const after of ["eco", "standard", "active", "reserve", "on_request"]) {
      assert.equal(budget(after).reserve(data), false, mode + " -> " + after);
    }
    assert.equal(first.snapshot().calls, 1);
    assert.equal(first.snapshot().hand_calls, 1);
    f.finish(data);
    f.advance();
    f.ai.notifyDomainEvent({ type: "SEAT_ACTION_WINDOW_OPENED", eventId: "after-check" });
    const next = f.start();
    next.recent_table_events = [{ type: "player_action", action: "check" }];
    assert.equal(pendingQuestion(next), null);
    assert.equal(first.reserve(next), mode === "active", "旧问题不能改变后续行动窗口的模式筛选");
  }
});

test("在途及冷却合并不会吞掉新问题，换手清空未处理的提问", () => {
  const f = fixture();
  f.action(); const first = f.start();
  const entry = f.say("A", questions[2].text);
  f.action(); f.finish(first);
  f.say("B", questions[0].text);
  f.advance();
  const next = f.start();
  assert.equal(pendingQuestion(next).id, entry.event_id);
  f.finish(next);
  f.say("A", questions[3].text); f.ai.startHand(); f.advance(); f.action();
  assert.equal(pendingQuestion(f.start()), null);
});

test("过期、模式跳过和已处理的提问分开计数，超时不提前消费提问", () => {
  const f = fixture();
  f.say("A", questions[1].text);
  const data = f.start();
  const budget = createSeatBudget({ policy });
  assert.equal(budget.reserve(data, false, { expired: true }), false);
  assert.equal(budget.reserve(data, true, { expired: true }), false);
  assert.equal(budget.snapshot(true).calls, 0);
  assert.equal(budget.snapshot(true).skipped_expired, 1);
  assert.equal(budget.handUsage(true).skipped_mode, 1);
  assert.equal(budget.reserve(data), true);
  assert.equal(budget.reserve(data, true, { expired: true }), false);
  assert.equal(budget.snapshot(true).skipped_expired, 1);
  assert.equal(budget.handUsage().skipped_mode, 3);
});

test("缺证据、对方冒名、表情、其他手和非完整原句都不能触发仅本人提问", () => {
  for (const text of ["😎", "搭档", "@" + questions[1].text, questions[2].text + "继续"]) {
    const f = fixture();
    f.say("A", text);
    assert.equal(createSeatBudget({ policy }).reserve(f.start()), false);
  }
  const f = fixture();
  f.say("A", questions[1].text);
  const data = f.start();
  for (const edit of [
    c => { c.timeline = []; }, c => { c.timeline[0].payload.seat_id = "B"; },
    c => { c.timeline[0].payload.player_id = person("B"); },
    c => { c.timeline[0].payload.hand_index = 0; },
    c => { c.timeline[0].payload.speaker_type = "SEAT_AI"; },
    c => { c.timeline[0].payload.scope = "PRIVATE"; },
    c => { c.hand.seats = c.hand.seats.slice(1); },
    c => { c.hand.status = "complete"; }, c => { c.source_event.question_event_id = "other"; },
    c => { c.timeline.push(...Array.from({ length: 50 }, () => ({}))); },
  ]) {
    const broken = structuredClone(data);
    edit(broken);
    const ledger = createSeatBudget({ policy });
    assert.equal(ledger.reserve(broken), false, edit.toString());
    assert.equal(ledger.snapshot().calls, 0);
    assert.equal(ledger.snapshot().skipped_mode, 1);
  }
  const uncapped = createSeatBudget({ policy });
  assert.equal(uncapped.reserve({ source_event: {} }), false);
  assert.equal(uncapped.reserve(data, false), false);
  assert.equal(uncapped.reserve(data), true);
});

