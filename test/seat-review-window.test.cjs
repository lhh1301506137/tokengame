"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams, chatBindingParams } = require("../test-support/action-binding.cjs");

function fixture(t, gameId = "holdem") {
  let at = 1000, invite;
  const surface = new CommandSurface({ gameId, walletFile: ":memory:", now: () => at, deckFactory: standardDeck });
  const o = surface.orchestrator;
  const { tick } = createDueWorkDriver({ orchestrator: o });
  t.after(() => o.rooms.playerWallet.close());
  const roster = new Map();
  const send = (auth, command, params) => surface.dispatch(command, { ...auth, ...params });
  function enter(n, create = false) {
    const profile_key = String(n).repeat(64);
    const { id } = surface.playerProfile("read", { profile_key });
    surface.playerProfile("save", { profile_key, nickname: "测试昵称" + n, avatar: "牌" });
    const row = create ? surface.dispatch("room.create", { profile_key, table_rules_version: o.game.rules_version })
      : surface.dispatch("room.join", { profile_key, invite_code: invite });
    if (create) invite = row.invite_code;
    const auth = { seat_id: row.seat.seat_id, recovery_credential: row.recovery_credential };
    roster.set(id, auth);
    send(auth, "seat.connect", { connection_id: "tab" });
    send(auth, "room.confirm_public_scope", { acknowledged: true });
    return auth;
  }
  function begin(...players) {
    for (const p of players) send(p, "seat.ready", { ready: true });
    o.evaluateStart();
    at += o.rooms.firstHandStarted ? o.rooms.limits.interHandDisplayMs : o.rooms.limits.readyCountdownMs;
    assert.equal(tick().started, true);
  }
  const actor = () => roster.get(o.hand.publicProjection().actor_player_id);
  const play = (action, params = {}) => send(actor(), "hand.act", { action, ...params, ...actionBindingParams(o) });
  function finish() {
    for (let n = 0; n < 3 && o.hand.status === "active"; n++) play("fold");
    assert.equal(o.hand.status, "complete");
  }
  const view = (p, review_after) => send(p, "view.hand", { review_after });
  const read = (p, after = 0) => view(p, after).review_window;
  return { o, send, enter, begin, actor, play, finish, view, read, tick,
    advance(ms) { at += ms; }, a: enter(1, true), b: enter(2) };
}

const indexes = window => window.reviews.map(r => r.hand_index);

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 复盘窗口只在原席通过认证并明确请求时返回，动作与分池保留，私牌、昵称和聊天不入历史", t => {
    const f = fixture(t, game);
    assert.deepEqual(f.view(f.a, 0), { hand: null });
    f.begin(f.a, f.b);
    const secretCards = f.o.hand.seats.flatMap(s => s.hole_cards ?? s.cards);
    assert.equal(secretCards.length, game === "holdem" ? 4 : 6);
    f.send(f.a, "chat.say", { text: "聊天不进复盘", ...chatBindingParams() });
    if (game === "holdem") {
      f.play("all_in");
      f.play("call");
    } else {
      f.play("look");
      const target = f.o.hand.seats.find(s => s.id !== f.o.hand.publicProjection().actor_player_id);
      f.play("compare", { target_player_id: target.id });
    }
    const plain = f.send(f.a, "view.hand");
    assert.deepEqual(Object.keys(plain), ["hand"]);
    for (const after of [undefined, null, false, [], {}, "0", -1, 0.5, NaN, Infinity, 1, 2, Number.MAX_SAFE_INTEGER + 1]) {
      assert.deepEqual(f.view(f.a, after), plain);
    }
    assert.throws(() => f.view({ ...f.a, recovery_credential: f.b.recovery_credential }, 0),
      { code: "recovery_credential_rejected" });
    const result = f.view(f.a, 0);
    assert.deepEqual(result.hand, plain.hand);
    const review = f.o.projection().last_review;
    assert.ok(review.seats.every(s => s.nickname.startsWith("测试昵称")));
    const expected = { ...review, seats: review.seats.map(({ nickname, ...rest }) => rest) };
    assert.deepEqual(result.review_window, { after: 0, first: 1, through: 1, reviews: [expected] });
    const wire = JSON.stringify(result.review_window);
    assert.doesNotMatch(wire, /测试昵称|聊天不进复盘|nickname|player_id|hole_cards|credential|token|invite|profile_key/);
    for (const value of [...secretCards, f.a.recovery_credential, f.b.recovery_credential]) {
      assert.equal(wire.includes(JSON.stringify(value)), false);
    }
    result.review_window.reviews[0].actions.length = 0;
    result.review_window.reviews[0].seats[0].end = -1;
    result.review_window.reviews[0].distribution.pots.length = 0;
    assert.deepEqual(f.read(f.b).reviews, [expected]);
    assert.deepEqual(f.o.projection().last_review, review);
    for (const command of ["view.projection", "view.seat", "view.timeline", "view.room_events", "view.ai_events"]) {
      const raw = f.send(f.a, command, { review_after: 0 });
      assert.doesNotMatch(JSON.stringify(raw), /"review_window"|"reviews"/);
    }
    const [{ intent_id, claim_token }] = f.send(f.b, "ai.take_intents").intents;
    const ai = f.send(f.b, "ai.start", { intent_id, claim_token, review_after: 0 });
    assert.doesNotMatch(JSON.stringify(ai.model_context), /"review_window"|"reviews"|"last_review"/);
  });

  test(game + " 连续 14 手仅保留最新 12 手，游标排除已看记录，新开手与动作重放不改变窗口", t => {
    const f = fixture(t, game);
    for (let n = 1; n <= 14; n++) {
      f.begin(...(n === 1 ? [f.a, f.b] : []));
      if (n > 1) assert.equal(f.read(f.a).through, n - 1);
      const actor = f.actor(), params = { action: "fold", ...actionBindingParams(f.o) };
      f.send(actor, "hand.act", params);
      assert.equal(f.send(actor, "hand.act", params).replay, true);
      const current = f.read(f.a, n - 1);
      assert.deepEqual(indexes(current), [n]);
      assert.equal(current.first, n);
      assert.equal(current.through, n);
      assert.equal(f.read(f.a, n), undefined);
    }
    const window = f.read(f.a, 1);
    assert.deepEqual([window.after, window.first, window.through], [1, 3, 14]);
    assert.deepEqual(indexes(window), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    assert.deepEqual(indexes(f.read(f.b, 12)), [13, 14]);
    f.begin();
    assert.deepEqual(f.read(f.a, 1), window);
  });

  test(game + " 旁观、暂离跳过手号，离席围栏立即阻止补发，同一玩家重用相同席号不能继承", t => {
    const f = fixture(t, game);
    const c = f.enter(3);
    f.begin(f.a, f.b);
    f.finish();
    assert.deepEqual(f.read(c), { after: 0, first: 1, through: 1, reviews: [] });
    f.begin(c);
    f.send(f.a, "seat.sit_out_after_hand");
    f.finish();
    f.begin();
    f.finish();
    assert.deepEqual(indexes(f.read(f.a)), [1, 2]);
    assert.deepEqual(indexes(f.read(f.b)), [1, 2, 3]);
    assert.deepEqual(indexes(f.read(c)), [2, 3]);
    f.begin(f.a);
    f.send(f.a, "seat.leave");
    assert.deepEqual(f.view(f.a, 0), f.send(f.a, "view.hand"));
    assert.equal(f.read(f.a), undefined);
    f.tick();
    f.finish();
    assert.throws(() => f.read(f.a), { code: "seat_credential_revoked" });
    const fresh = f.enter(1);
    assert.notEqual(fresh.seat_id, f.a.seat_id);
    const oldSeat = f.o.rooms.seatState(f.a.seat_id), newSeat = f.o.rooms.seatState(fresh.seat_id);
    assert.equal(oldSeat.player_id, newSeat.player_id);
    assert.equal(oldSeat.seat_index, newSeat.seat_index);
    assert.deepEqual(f.read(fresh), { after: 0, first: 1, through: 4, reviews: [] });
    f.begin(fresh);
    f.finish();
    assert.deepEqual(indexes(f.read(fresh)), [5]);
    assert.deepEqual(indexes(f.read(f.b)), [1, 2, 3, 4, 5]);
  });
}

test("保留期内恢复原席可补看，过期未走表也拒绝旧凭据；复用编排器开新房不带入上桌记录", t => {
  const f = fixture(t);
  f.begin(f.a, f.b);
  f.finish();
  f.send(f.a, "seat.disconnect", { connection_id: "tab" });
  f.advance(119_999);
  f.send(f.a, "seat.connect", { connection_id: "again" });
  assert.deepEqual(indexes(f.read(f.a)), [1]);
  f.send(f.a, "seat.disconnect", { connection_id: "again" });
  f.advance(120_000);
  assert.throws(() => f.read(f.a), { code: "seat_credential_revoked" });
  f.send(f.b, "seat.leave");
  const a = f.enter(1, true), b = f.enter(2);
  assert.equal(f.read(a), undefined);
  f.begin(a, b);
  f.finish();
  assert.deepEqual(indexes(f.read(a)), [1]);
});

test("引擎已结束但钱包尚未完成时只返回前一手，续结算后只追加一次", t => {
  const f = fixture(t);
  f.begin(f.a, f.b);
  f.finish();
  f.begin();
  const wallet = f.o.rooms.playerWallet;
  const settle = wallet.settle;
  wallet.settle = () => {
    wallet.settle = settle;
    throw Object.assign(new Error("wallet busy"), { code: "wallet_store_busy" });
  };
  assert.throws(() => f.play("fold"), { code: "wallet_store_busy" });
  assert.equal(f.o.hand.status, "complete");
  assert.equal(f.o.rooms.handActive, true);
  assert.deepEqual(indexes(f.read(f.b)), [1]);
  assert.equal(f.read(f.a, 1), undefined);
  f.tick();
  f.tick();
  assert.deepEqual(indexes(f.read(f.a)), [1, 2]);
});

test("中间缺少一手复盘时不能用更晚的手冒充连续记录，完整窗口替换缺口后恢复", t => {
  const f = fixture(t);
  f.begin(f.a, f.b);
  f.finish();
  f.begin();
  f.o.review = null;
  f.finish();
  assert.equal(f.read(f.a), undefined);
  for (let n = 3; n <= 14; n++) {
    f.begin();
    f.finish();
    if (n < 14) assert.equal(f.read(f.a), undefined);
  }
  assert.deepEqual(indexes(f.read(f.a)), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
});
