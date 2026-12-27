"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { EVALUATION_LEASE_MS, LIVELY_V1 } = require("../src/authority/seat-ai-store.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams, chatBindingParams } = require("../test-support/action-binding.cjs");

// 内存命令面，两个真实引擎，手动时钟。只回填合成决策，不启动游戏客户端或模型。
function table(gameId) {
  let at = 1000, created;
  const surface = new CommandSurface({ gameId, now: () => at, deckFactory: standardDeck, walletFile: ":memory:" });
  const o = surface.orchestrator;
  const seats = new Map();
  const advance = ms => { at += ms; };
  const send = (seat, command, args = {}) => surface.dispatch(command, { ...seat, ...args });
  const connect = (seat, connection_id = "tab") => send(seat, "seat.connect", { connection_id });
  const disconnect = (seat, connection_id = "tab") => send(seat, "seat.disconnect", { connection_id });
  function join(player_id, online = true) {
    const fields = { player_id, initial_connection_required: true };
    const entry = created
      ? surface.dispatch("room.join", { ...fields, invite_code: created.invite_code })
      : (created = surface.dispatch("room.create", { ...fields, table_rules_version: o.game.rules_version }));
    const seat = { seat_id: entry.seat.seat_id, recovery_credential: entry.recovery_credential };
    if (online) connect(seat);
    send(seat, "room.confirm_public_scope", { acknowledged: true });
    seats.set(player_id, seat);
    return seat;
  }
  const a = join("A"), b = join("B");
  function begin(...players) {
    for (const seat of players) send(seat, "seat.ready", { ready: true });
    o.evaluateStart();
    advance(o.hand ? TABLE_LIFECYCLE_V1.interHandDisplayMs : TABLE_LIFECYCLE_V1.readyCountdownMs);
    assert.equal(surface.dispatch("hand.start_if_due").started, true);
  }
  const actor = () => seats.get(o.hand.publicProjection().actor_player_id);
  const fold = () => send(actor(), "hand.act", { action: "fold", ...actionBindingParams(o) });
  const say = (seat, text) => send(seat, "chat.say", { text, ...chatBindingParams() });
  const claim = seat => send(seat, "ai.take_intents").intents;
  function start(seat, intent = claim(seat)[0]) {
    assert.ok(intent, "应当存在一个可启动的本席待办");
    const { intent_id, claim_token } = intent;
    return send(seat, "ai.start", { intent_id, claim_token });
  }
  const answer = (seat, turn, text) => send(seat, "ai.resolve", {
    turn_id: turn.started.turn_id, decision: "public_speech", text,
  }).resolved;
  const state = seat => o.ai.seatState(seat.seat_id);
  const texts = () => o.ai.publicTimeline().map(item => item.payload.text);
  return { o, a, b, join, begin, send, connect, disconnect, advance, actor, fold, say, claim, start, answer, state, texts };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 未参局和中途加入席不接收行动或结算，弃牌后仍可聊天，手间新聊天对新席开放", () => {
    const f = table(game), c = f.join("C");
    f.say(f.a, "到齐了吗");
    const [before] = f.claim(c);
    assert.ok(before);
    f.begin(f.a, f.b);
    assert.throws(() => f.start(c, before), { code: "intent_not_found" });
    assert.deepEqual(f.claim(c), []);
    const d = f.join("D");
    f.send(d, "seat.ready", { ready: true });
    f.say(f.a, "开始吧");
    for (const seat of [c, d]) assert.deepEqual(f.claim(seat), []);
    f.fold();
    for (const seat of [c, d]) assert.deepEqual(f.claim(seat), []);
    assert.equal(f.start(f.b).model_context.source_event.source_event_type, "HAND_SETTLED");
    f.say(c, "下手见");
    assert.equal(f.start(d).model_context.source_event.payload.text, "下手见");
    f.begin(c);
    const folded = f.actor();
    f.fold();
    assert.equal(f.o.rooms.handActive, true);
    f.say(folded, "我先看你们玩");
    f.advance(LIVELY_V1.aiMinEvaluationIntervalMs);
    const turn = f.start(folded);
    assert.equal(turn.model_context.source_event.payload.text, "我先看你们玩");
    assert.equal(f.answer(folded, turn, "留点筹码也好").text, "留点筹码也好");
  });

  test(game + " 暂离在结算时生效，清掉在途及合并待办，重新准备后按新手唤醒", () => {
    const f = table(game), c = f.join("C");
    f.begin(f.a, f.b, c);
    f.send(c, "seat.sit_out_after_hand");
    f.say(f.a, "下一手歇会儿");
    const old = f.start(c);
    assert.equal(old.model_context.source_event.payload.text, "下一手歇会儿");
    f.fold();
    assert.equal(f.state(c).has_pending_context, true);
    f.fold();
    assert.equal(f.state(c).mode, "ON");
    assert.equal(f.state(c).has_pending_context, false);
    assert.equal(f.state(c).active_turn_id, null);
    f.advance(LIVELY_V1.aiMinEvaluationIntervalMs);
    f.say(f.b, "暂离期间");
    assert.deepEqual(f.claim(c), []);
    assert.equal(f.answer(c, old, "旧回复").reason, "turn_cancelled");
    f.begin();
    assert.deepEqual(f.claim(c), []);
    f.fold();
    f.begin(c);
    assert.equal(f.start(c).model_context.source_event.hand_index, 3);
    assert.ok(!f.texts().includes("旧回复"));
  });

  test(game + " 最后一条连接丢失才取消在途和已领取任务，重新连接不重放，迟到回复不覆盖新回合", () => {
    const f = table(game);
    f.begin(f.a, f.b);
    f.connect(f.a, "second");
    const old = f.start(f.a);
    f.say(f.b, "刚才那步");
    f.disconnect(f.a);
    assert.equal(f.state(f.a).active_turn_id, old.started.turn_id);
    assert.equal(f.state(f.a).has_pending_context, true);
    const [claimed] = f.claim(f.b);
    f.disconnect(f.b);
    f.disconnect(f.a, "second");
    assert.equal(f.state(f.a).active_turn_id, null);
    assert.equal(f.state(f.a).has_pending_context, false);
    assert.throws(() => f.start(f.b, claimed), { code: "intent_not_found" });
    f.connect(f.b);
    f.send(f.a, "seat.recover");
    f.advance(LIVELY_V1.aiMinEvaluationIntervalMs);
    f.say(f.b, "已恢复凭据但还没连接");
    f.connect(f.a);
    assert.deepEqual(f.claim(f.a), []);
    f.say(f.b, "重新连接后");
    const fresh = f.start(f.a);
    assert.equal(fresh.model_context.source_event.payload.text, "重新连接后");
    f.disconnect(f.a, "second");
    assert.equal(f.answer(f.a, old, "旧回复").reason, "turn_cancelled");
    assert.equal(f.state(f.a).status, "THINKING");
    assert.equal(f.state(f.a).active_turn_id, fresh.started.turn_id);
    assert.equal(f.answer(f.a, fresh, "新回复").text, "新回复");
    assert.equal(f.state(f.a).ai_published_this_hand, 1);
    assert.deepEqual(f.texts().slice(-2), ["重新连接后", "新回复"]);
  });

  test(game + " 手内离桌不能重新开 AI 或发送公开新消息，原玩家再入新席不得继承旧工作", () => {
    const f = table(game);
    f.begin(f.a, f.b);
    const leaving = f.actor(), player = f.o.requirePlayerId(leaving.seat_id);
    const peer = leaving === f.a ? f.b : f.a;
    const old = f.start(leaving);
    assert.equal(f.send(leaving, "seat.leave").fenced, true);
    assert.throws(() => f.send(leaving, "ai.set_mode", { mode: "ON" }), { code: "seat_leaving" });
    assert.throws(() => f.say(leaving, "离桌后"), { code: "seat_leaving" });
    assert.equal(f.send(leaving, "chat.say", {
      ...chatBindingParams(), text: "只在本地", channel: "LOCAL_CONTROL",
    }).local_control, true);
    f.say(peer, "还在吗");
    assert.deepEqual(f.claim(leaving), []);
    assert.equal(f.answer(leaving, old, "离桌后").reason, "seat_ai_off");
    f.o.applyPendingFold(leaving.seat_id);
    assert.equal(f.o.hand.status, "complete");
    const replacement = f.join(player);
    assert.notEqual(replacement.seat_id, leaving.seat_id);
    assert.deepEqual(f.claim(replacement), []);
    assert.throws(() => f.answer(replacement, old, "旧回合"), { code: "turn_not_active" });
    assert.throws(() => f.claim(leaving), { code: "seat_credential_revoked" });
    assert.deepEqual(f.texts(), ["还在吗"]);
  });

  test(game + " 旧手在途回复必须丢弃，当前手最新事件仍可领取，初次连接前没有历史待办", () => {
    const f = table(game), c = f.join("C", false);
    f.say(f.b, "第一次连接之前");
    f.connect(c);
    assert.deepEqual(f.claim(c), []);
    f.begin(f.a, f.b);
    const old = f.start(f.a);
    f.fold();
    f.begin();
    f.advance(LIVELY_V1.aiMinEvaluationIntervalMs);
    assert.equal(f.answer(f.a, old, "上一手").reason, "hand_advanced");
    assert.equal(f.state(f.a).ai_published_this_hand, 0);
    const next = f.start(f.a);
    assert.equal(next.model_context.source_event.hand_index, 2);
    assert.equal(f.answer(f.a, next, "当前手").text, "当前手");
    assert.deepEqual(f.texts(), ["第一次连接之前", "当前手"]);
  });
}

test("已被租约回收的回复不覆盖后续评估状态", () => {
  const f = table("holdem");
  f.say(f.a, "第一次");
  const old = f.start(f.a);
  f.advance(EVALUATION_LEASE_MS + 1);
  f.say(f.a, "第二次");
  const fresh = f.start(f.a);
  assert.equal(f.answer(f.a, old, "早就过时了").reason, "turn_reclaimed");
  assert.equal(f.state(f.a).status, "THINKING");
  assert.equal(f.answer(f.a, fresh, "现在").text, "现在");
});

for (const command of ["chat.say", "ai.set_mode"]) {
  test(command + " 在保留窗刚到期、未运行 tick 时拒绝旧凭据", () => {
    const f = table("holdem");
    f.send(f.a, "ai.set_mode", { mode: "OFF" });
    f.disconnect(f.a);
    f.advance(TABLE_LIFECYCLE_V1.recoveryRetentionMs);
    const args = command === "chat.say" ? { text: "过期消息", ...chatBindingParams() } : { mode: "ON" };
    assert.throws(() => f.send(f.a, command, args), { code: "seat_credential_revoked" });
    assert.equal(f.state(f.a).mode, "OFF");
    assert.deepEqual(f.texts(), []);
  });
}
