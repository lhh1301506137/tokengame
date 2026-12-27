"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { gameDefinition } = require("../src/game/registry.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { actionBindingFromProjection } = require("../test-support/action-binding.cjs");
const { reviewLines, reviewNames } = require("../web/table/table-experience.js");

// 只用内存命令面和协调器投影，不监听端口、不启动模型。非钱包桌的 B 可以在
// 离桌后复用玩家标识，刚好能区分「同一席位恢复」和「同一标识的新席」。
async function settled(t, game) {
  let at = 1000;
  const now = () => at;
  const surface = new CommandSurface({ gameId: game.id, now, deckFactory: standardDeck });
  const host = new TableWebHost({ core: new InProcessCoreClient({ surface }), now });
  t.after(() => host.stop());
  const dispatch = (session, command, params = {}) =>
    surface.dispatch(command, host.injected(command, session, params));
  async function enter(entry) {
    const session = await host.openSession(host.custody.bindFromResult(entry), entry.room);
    host.stopSweeper();
    dispatch(session, "room.confirm_public_scope", { acknowledged: true });
    return session;
  }
  const created = surface.dispatch("room.create", {
    player_id: "A", game_id: game.id, table_rules_version: game.rules_version,
  });
  const joinB = () => enter(surface.dispatch("room.join", { player_id: "B", invite_code: created.invite_code }));
  const a = await enter(created), b = await joinB();
  for (const seat of [a, b]) dispatch(seat, "seat.ready", { ready: true });
  surface.dispatch("hand.evaluate_start");
  at += TABLE_LIFECYCLE_V1.readyCountdownMs;
  assert.equal(surface.dispatch("hand.start_if_due").started, true);
  const hand = seat => dispatch(seat, "view.hand").hand;
  const act = (seat, action) => dispatch(seat, "hand.act", {
    ...actionBindingFromProjection(hand(seat)), action,
  });
  if (game.id === "zhajinhua") {
    act(b, "look");
    act(b, "call");
  }
  act(a, "fold");
  const finished = hand(b);
  assert.equal(finished.finish_reason, "all_others_folded");
  assert.deepEqual(finished.settlement.winner_ids, ["B"]);
  const cards = finished.seats.find(s => s.id === "B").hole_cards;
  assert.equal(cards.length, game.private_cards);
  assert.equal(hand(a).seats.find(s => s.id === "B").hole_cards, null);
  const page = seat => host.buildView(seat);
  const reveal = seat => dispatch(seat, "hand.reveal", actionBindingFromProjection(finished));
  async function replace() {
    dispatch(b, "seat.leave");
    const next = await joinB();
    assert.notEqual(next.seat_id, b.seat_id);
    assert.equal(hand(a).hand_id, finished.hand_id, "必须在下一手开始前重新入座");
    return next;
  }
  function context(seat) {
    dispatch(a, "chat.say", { text: "下一手见", idempotency_key: "after-settlement" });
    const [intent] = dispatch(seat, "ai.take_intents").intents;
    assert.ok(intent, "已确认公开的新席仍应收到当下的聊天事件");
    const { model_context: result } = dispatch(seat, "ai.start", {
      intent_id: intent.intent_id, claim_token: intent.claim_token,
    });
    assert.equal(result.seat_id, seat.seat_id);
    assert.equal(result.source_event.source_event_type, "PLAYER_PUBLIC_SPEECH");
    return result;
  }
  return { a, b, host, cards, hand, page, reveal, replace, context, act, dispatch };
}

for (const id of ["holdem", "zhajinhua"]) {
  const game = gameDefinition(id);
  test(game.name + "原席断线重连保留本手私牌、复盘和自愿亮牌权限", async t => {
    const { a, b, host, cards, hand, page, reveal, context } = await settled(t, game);
    await host.disconnect(b, b.first_connection_id);
    await host.connect(b);
    const view = await page(b);
    const mine = view.seats.find(s => s.is_viewer);
    assert.equal(mine.in_hand, true);
    assert.deepEqual(mine.hole_cards, cards);
    assert.equal(view.last_review.hand_id, hand(b).hand_id);
    assert.equal(view.action_panel.can_reveal, true);
    assert.deepEqual(context(b).hand.seats.find(s => s.id === "B").hole_cards, cards);
    reveal(b);
    assert.deepEqual(hand(a).seats.find(s => s.id === "B").hole_cards, cards);
  });

  test(game.name + "离桌后同 ID 新席不能继承旧手参与、私牌、复盘或亮牌按钮", async t => {
    const { a, hand, page, replace } = await settled(t, game);
    const seat = await replace();
    const view = await page(seat);
    const mine = view.seats.find(s => s.is_viewer);
    assert.equal(mine.player_id, "B");
    assert.ok((await page(a)).last_review, "原参赛者的复盘仍可用");
    assert.equal(view.last_review, undefined);
    assert.deepEqual({
      rawCards: hand(seat)?.seats.find(s => s.id === "B")?.hole_cards ?? null,
      privateCards: mine.hole_cards, participating: mine.in_hand, canReveal: view.action_panel.can_reveal,
    }, { rawCards: null, privateCards: null, participating: false, canReveal: false });
    assert.equal((await page(a)).seats.find(s => s.seat_id === seat.seat_id).in_hand, false);
  });

  test(game.name + "同 ID 新席不能代旧赢家亮牌，拒绝后原手和公开牌面均不变", async t => {
    const { a, hand, reveal, replace, act } = await settled(t, game);
    const seat = await replace();
    const before = hand(a);
    assert.throws(() => reveal(seat), { code: "reveal_not_allowed", status: 409 });
    assert.throws(() => act(seat, "fold"), { code: "not_players_turn", status: 409 });
    assert.deepEqual(hand(a), before);
  });

  test(game.name + "新席 AI 跟进当前聊天时不继承同 ID 旧席私牌", async t => {
    const { cards, context, replace } = await settled(t, game);
    const model = context(await replace());
    assert.equal(model.hand?.seats.find(s => s.id === "B")?.hole_cards ?? null, null);
    assert.equal(JSON.stringify(model).includes(JSON.stringify(cards)), false);
  });

  test(game.name + "原玩家和搭档离桌后保留发言时的桌号，补位者发言归旁观席", async t => {
    const { a, b, page, replace, context, dispatch } = await settled(t, game);
    const turn = context(b);
    dispatch(b, "ai.resolve", { turn_id: turn.turn_id, decision: "public_speech", text: "旧搭档" });
    dispatch(b, "chat.say", { text: "原席", idempotency_key: "old" });
    const fresh = await replace();
    dispatch(fresh, "chat.say", { text: "补位", idempotency_key: "new" });
    const view = await page(a), hand = view.last_review;
    const previous = view.messages.filter(m => m.seat_id === b.seat_id);
    assert.deepEqual(previous.map(m => [m.speaker_type, m.seat_index, m.seat_departed]), [
      ["SEAT_AI", 1, true], ["PLAYER", 1, true]
    ]);
    const current = view.seats.find(s => s.seat_id === fresh.seat_id);
    assert.equal(current.seat_index, 1);
    assert.deepEqual(current.recent_speech.map(m => m.text), ["补位"]);
    assert.deepEqual(reviewLines(view.messages, hand.hand_index, hand.seats), [
      "第 1 席 · 下一手见", "第 2 席 的搭档（已离桌） · 旧搭档", "第 2 席（已离桌） · 原席", "旁观 · 第 2 席 · 补位"
    ]);
    assert.equal((await page(fresh)).last_review, undefined);
  });

  test(game.name + "隐藏原整席后换人不恢复旧名和旧正文，也不影响补位的新席", async t => {
    const { a, b, page, replace, context, dispatch, host } = await settled(t, game);
    const turn = context(b);
    dispatch(b, "ai.resolve", { turn_id: turn.turn_id, decision: "public_speech", text: "旧搭档" });
    dispatch(b, "chat.say", { text: "旧玩家", idempotency_key: "old" });
    const params = { target: "seat", target_id: b.seat_id, hidden: true };
    dispatch(a, "ai.hide_local", params);
    host.recordHidden(a, params);
    const before = await page(a);
    assert.equal(reviewNames(before.last_review.seats, before.seats).get(2), "2 席");
    const fresh = await replace();
    dispatch(fresh, "chat.say", { text: "新消息", idempotency_key: "new" });
    const view = await page(a), hand = view.last_review;
    assert.equal(reviewNames(hand.seats, view.seats).get(2), "2 席（已离桌）");
    assert.deepEqual(reviewLines(view.messages, hand.hand_index, hand.seats), ["第 1 席 · 下一手见", "旁观 · 第 2 席 · 新消息"]);
    assert.equal(view.seats.find(s => s.seat_id === fresh.seat_id).locally_hidden.seat, false);
    const unaffected = await page(fresh);
    assert.equal(unaffected.messages.filter(m => m.seat_id === b.seat_id && !m.hidden).length, 2);
  });
}

test("隐藏 AI 只跟原席，隐藏玩家跟实际玩家标识，不按重用的桌号匹配", async t => {
  const { a, b, page, context, dispatch, host, replace } = await settled(t, gameDefinition("holdem"));
  const turn = context(b);
  dispatch(b, "ai.resolve", { turn_id: turn.turn_id, decision: "public_speech", text: "原 AI" });
  dispatch(b, "chat.say", { text: "原发言", idempotency_key: "first-seat" });
  function hide(target, target_id) {
    const params = { target, target_id, hidden: true };
    dispatch(a, "ai.hide_local", params);
    host.recordHidden(a, params);
  }
  hide("ai", b.seat_id);
  const fresh = await replace();
  dispatch(fresh, "chat.say", { text: "补位发言", idempotency_key: "new-seat" });
  const view = await page(a), current = view.seats.find(s => s.seat_id === fresh.seat_id);
  assert.equal(current.locally_hidden.ai, false);
  assert.deepEqual(view.messages.filter(m => !m.hidden).map(m => m.text), ["下一手见", "原发言", "补位发言"]);
  hide("player", current.player_id);
  const hidden = await page(a);
  assert.equal(hidden.seats.find(s => s.seat_id === fresh.seat_id).locally_hidden.player, true);
  assert.deepEqual(hidden.messages.filter(m => !m.hidden).map(m => m.text), ["下一手见"]);
});
