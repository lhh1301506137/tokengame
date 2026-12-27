"use strict";

// 真实命令面和两席投影。时钟固定，故同一毫秒的行动不能靠时间戳排先后。
const assert = require("node:assert/strict");
const test = require("node:test");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { questions } = require("../src/shared/companion-presets.js");
const { build } = require("../src/host/table-view-model.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { actionBindingParams, chatBindingParams } = require("../test-support/action-binding.cjs");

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
  const read = (s = a) => send(s, "view.timeline", { viewer_seat_id: s.seat.seat_id }).timeline;
  function view(s = a, timeline = read(s), localHidden) {
    const projection = core.dispatch("view.projection");
    return build({ roomState: projection.room, publicHand: projection.public_hand, publicStep: projection.public_step,
      privateHand: send(s, "view.hand").hand, viewerSeatId: s.seat.seat_id, timeline, localHidden, now,
      timelineViewerSeatId: s.seat.seat_id });
  }
  function act(action, amount) {
    const actor = o.hand.publicProjection().actor_player_id === "A" ? a : b;
    send(actor, "hand.act", { action, amount, ...actionBindingParams(o) });
  }
  function ask(s = a, index = 0, options = {}) {
    return send(s, "chat.say", { text: questions[index].text, question_hand_id: o.hand.id,
      ...chatBindingParams(), ...options });
  }
  function start(s = a) {
    const [{ intent_id, claim_token }] = send(s, "ai.take_intents").intents;
    return send(s, "ai.start", { intent_id, claim_token });
  }
  function answer(turn, s = a) {
    return send(s, "ai.resolve", { turn_id: turn.started.turn_id, decision: "public_speech",
      text: "合成回复", asked: 99, review_steps: { asked: 99 }, question_sequence: 999 }).resolved;
  }
  return { a, b, o, core, begin, send, ask, act, start, answer, read, view, advance: ms => { now += ms; } };
}

const noPosition = value => assert.doesNotMatch(JSON.stringify(value), /"asked"|"questionPosition"|question_started_at|question_queue_ms/);

test("本席按牌桌起评时刻区分排队和助手处理，不采纳发送方提供的时长", t => {
  const f = table(t);
  f.ask(f.a, 0, { question_started_at: 0 });
  f.advance(231);
  const turn = f.start();
  f.advance(3482);
  const resolved = f.send(f.a, "ai.resolve", { turn_id: turn.started.turn_id, decision: "public_speech",
    text: "看好你的筹码。", question_started_at: 2, question_queue_ms: 5000 });
  noPosition([resolved, f.o.ai.publicTimeline(), f.read(f.b), f.view(f.b), f.view().seats]);
  const [ask, answer] = f.read();
  assert.equal(answer.payload.question_started_at, ask.at + 231);
  assert.equal(answer.at - answer.payload.question_started_at, 3482);
  assert.equal(f.view().messages[1].question_queue_ms, 231);
  assert.equal(f.view().messages[1].question_started_at, undefined);
  for (const invalid of [undefined, null, 0.5, String(ask.at), ask.at-1, answer.at+1]) {
    const raw = f.read();
    raw[1].payload.question_started_at = invalid;
    const visible = f.view(f.a, raw).messages[1];
    assert.equal(visible.question_queue_ms, undefined);
    assert.equal(visible.review_steps.asked, 0);
  }
  f.act("fold");
  f.begin();
  assert.equal(f.view().messages[1].question_queue_ms, 231);
});

test("德扑提问在开局，排队期间加注、跟注、发翻牌，评估期间又发生行动，仅本人可回看三处落点", t => {
  const f = table(t), id = f.o.hand.id;
  const key = { idempotency_key: "first" };
  noPosition(f.ask(f.a, 0, key));
  f.act("raise", 8);
  f.act("call");
  assert.equal(f.ask(f.a, 0, key).replay, true);
  const turn = f.start();
  noPosition(turn);
  f.act("check");
  const { review_steps, question_sequence } = f.answer(turn);
  assert.deepEqual(review_steps, { hand_id: id, start: 3, published: 4 });
  f.act("fold");
  const owner = f.view(), peer = f.view(f.b);
  for (const { messages: [q, reply] } of [owner, peer]) {
    assert.equal(q.reply_sequence, reply.sequence);
    assert.equal(reply.question_sequence, q.sequence);
    assert.equal(q.sequence, question_sequence);
    assert.equal(q.at, reply.at);
    assert.equal(q.review_steps, undefined);
  }
  assert.deepEqual(owner.messages[1].review_steps, { ...review_steps, asked: 0 });
  assert.equal(owner.messages[1].question_queue_ms, 0);
  assert.deepEqual(peer.messages[1].review_steps, review_steps);
  noPosition([peer, owner.seats, f.read(f.b), f.core.dispatch("view.timeline"),
    f.core.dispatch("view.timeline", { viewer_seat_id: f.a.seat.seat_id }),
    f.core.dispatch("view.projection"), f.o.ai.events, f.send(f.a, "view.hand", { review_after: 0 }),
    f.start(f.b).model_context]);
  f.begin();
  assert.equal(f.view().messages[1].review_steps.asked, 0);
  f.advance(f.o.ai.limits.aiMinEvaluationIntervalMs);
  f.ask();
  noPosition(f.start().model_context);
});

test("网页只接受本人已验证时间线，旧核心即使回传步骤也不公开提问落点", async t => {
  const f = table(t);
  f.ask();
  f.answer(f.start());
  const core = new InProcessCoreClient({ surface: f.core });
  const host = new TableWebHost({ core, now: f.o.now });
  t.after(() => host.stop());
  const s = host.registerSession(host.custody.bindFromResult(f.a), f.a.room);
  const normal = await host.buildView(s);
  assert.equal(normal.messages[1].review_steps.asked, 0);
  const dispatch = core.dispatch.bind(core);
  core.dispatch = async (cmd, params) => {
    const result = await dispatch(cmd, params);
    if (cmd === "view.projection") delete result.table_revision;
    return cmd === "view.timeline" ? { timeline: result.timeline } : result;
  };
  const legacy = await host.buildView(s);
  noPosition(legacy);
  assert.equal(legacy.messages[1].question_sequence, legacy.messages[0].sequence);
});

test("炸金花只认实际生效的最后一问，保留看牌后同一步起评、结算时才公开的回复", t => {
  const f = table(t, "zhajinhua");
  f.ask();
  f.act("look");
  f.o.submitPlayerText({ seatId: f.a.seat.seat_id, text: questions[1].text, idempotencyKey: "new",
    questionPosition: { hand_index: 1, hand_id: f.o.hand.id, step: 0 } });
  const turn = f.start();
  f.act("fold");
  f.answer(turn);
  const [old, question, reply] = f.view().messages;
  assert.equal(old.reply_sequence, undefined);
  assert.equal(reply.question_sequence, question.sequence);
  assert.equal(reply.basis_change, "settled");
  assert.deepEqual(reply.review_steps, { hand_id: f.o.hand.id, asked: 1, start: 1, published: 2 });
});

test("同文两席各自有独立提问步骤，隐藏任一端不返回定位，解除后恢复", t => {
  const f = table(t);
  f.ask();
  f.act("call");
  f.ask(f.b);
  f.answer(f.start(f.b), f.b);
  f.answer(f.start());
  assert.deepEqual(f.view().messages.slice(2).map(m => m.review_steps.asked), [undefined, 0]);
  assert.deepEqual(f.view(f.b).messages.slice(2).map(m => m.review_steps.asked), [1, undefined]);
  assert.deepEqual(f.view(f.b).messages.slice(2).map(m => m.question_queue_ms), [0, undefined]);
  for (const target of ["player", "ai", "seat"]) {
    const target_id = target === "player" ? "A" : f.a.seat.seat_id;
    f.send(f.a, "ai.hide_local", { target, target_id });
    noPosition(f.read());
    noPosition(f.view());
    f.send(f.a, "ai.hide_local", { target, target_id, hidden: false });
    assert.equal(f.view().messages.at(-1).review_steps.asked, 0);
  }
});

test("旧记录或错配不补造提问步骤，不能凭单边隐藏、他席输入或不合法步骤泄露", t => {
  const f = table(t);
  f.ask();
  f.act("call");
  f.answer(f.start());
  const timeline = f.read();
  const [q, a] = timeline;
  assert.equal(a.payload.review_steps.asked, 0);
  noPosition(f.view(f.b, timeline));
  noPosition(f.view(f.a, [a]));
  noPosition(f.view(f.a, timeline, { players: ["A"] }));
  for (const mutate of [
    (q, a) => { delete a.payload.review_steps.asked; },
    (q, a) => { a.payload.review_steps.asked = -1; },
    (q, a) => { a.payload.review_steps.asked = 0.5; },
    (q, a) => { a.payload.review_steps.asked = 2; },
    (q, a) => { a.payload.review_steps.published = 0; },
    (q, a) => { a.payload.question_sequence = q.sequence - 1; },
    q => { q.payload.hand_index++; },
    q => { q.payload.channel = "LOCAL_CONTROL"; },
    q => { q.payload.text += "？"; },
    q => { q.locally_hidden_for_viewer = true; },
    (q, a) => { a.locally_hidden_for_viewer = true; },
  ]) {
    const rows = structuredClone([q, a]);
    mutate(...rows);
    noPosition(f.view(f.a, rows));
  }
  assert.equal(f.read()[1].payload.review_steps.asked, 0);
});

test("普通文本和未起评的手间独立感言都不定位", t => {
  for (const settled of [false, true]) {
    const f = table(t);
    if (settled) { f.ask(); f.act("fold"); }
    else f.ask(f.a, 0, { text: questions[0].text + "再说一句" });
    f.answer(f.start());
    noPosition(f.view());
    assert.equal(f.view().messages.at(-1).question_sequence, undefined);
  }
});

test("动作前缀截断即撤下定位，截断后新提问也不回填", t => {
  for (const before of [false, true]) {
    const f = table(t);
    if (before) { f.ask(); f.answer(f.start()); }
    // 通过编排层实际的保留上限模拟超长手，避免对引擎可达步数作假设。
    for (let i = 0; i < 128; i++) f.o.recordReviewAction({ seat: 1, action: "check", paid: 0 });
    if (before) assert.equal(f.view().messages.at(-1).review_steps.asked, 0);
    f.o.recordReviewAction({ seat: 2, action: "check", paid: 0 });
    assert.equal(f.o.review.omitted, 1);
    if (!before) { f.ask(); f.answer(f.start()); }
    assert.ok(f.view().messages.at(-1).question_sequence);
    noPosition(f.view());
  }
});

test("定位只随保留的十二手复盘存在，窗口移出不删除原有问答", t => {
  const f = table(t);
  f.ask();
  f.answer(f.start());
  f.act("fold");
  for (let i = 2; i <= 12; i++) { f.begin(); f.act("fold"); }
  assert.equal(f.view().messages[1].review_steps.asked, 0);
  f.begin(); f.act("fold");
  const [q, reply] = f.view().messages;
  assert.equal(q.reply_sequence, reply.sequence);
  assert.equal(reply.question_sequence, q.sequence);
  assert.equal(reply.review_steps.start, 0);
  noPosition(reply);
});
