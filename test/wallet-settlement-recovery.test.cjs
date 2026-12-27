"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { TableOrchestrator } = require("../src/authority/table-orchestrator.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { stackedDeck } = require("../src/game/playing-cards.cjs");
const { actionBinding } = require("../test-support/action-binding.cjs");
const { confirmAllSeats } = require("../test-support/public-scope.cjs");

function fixture(t, gameId, { count = 2, startingStack = 200 } = {}) {
  let at = 1000;
  const table = new TableOrchestrator({
    now: () => at, gameId, startingStack, walletFile: ":memory:", deckFactory: () => stackedDeck([]),
  });
  const { rooms } = table, wallet = rooms.playerWallet;
  t.after(() => wallet.close());
  const profiles = new Map();
  let invite;
  for (let n = 0; n < count; n++) {
    const key = (n + 1).toString().repeat(64);
    const read = () => wallet.profile("read", { profile_key: key }, startingStack);
    const playerIdentity = wallet.identity(key, true);
    const bound = n === 0
      ? table.createRoom({ playerIdentity, hostPlayerId: playerIdentity.id, tableRulesVersion: table.game.rules_version })
      : table.joinRoom({ playerIdentity, playerId: playerIdentity.id, inviteCode: invite });
    invite ??= bound.invite?.invite_code;
    profiles.set(playerIdentity.id, read);
  }
  const ids = rooms.occupiedSeats().map(s => s.seat_id);
  confirmAllSeats(table, ids);
  for (const seatId of ids) {
    rooms.markConnected({ seatId, connectionId: "test" });
    table.setSeatAiMode({ seatId, mode: "OFF" });
    table.setReady({ seatId, ready: true });
  }
  const { tick } = createDueWorkDriver({ orchestrator: table });
  table.evaluateStart();
  at += rooms.limits.readyCountdownMs;
  const profile = id => profiles.get(id)();
  const fold = () => ({ playerId: table.hand.seats[table.hand.actorIndex].id, type: "fold", ...actionBinding(table) });
  const events = type => rooms.events.filter(e => e.type === type);
  function verifySettlement() {
    const last = table.projection().last_review;
    assert.equal(last.hand_id, table.hand.id);
    assert.equal(last.hand_index, 1);
    assert.deepEqual(last.board, table.hand.board ?? []);
    assert.deepEqual(last.seats.map(s => s.end), table.hand.seats.map(s => s.stack));
    assert.deepEqual(last.distribution.pots.map(p => p.amount), table.hand.settlement.pots.map(p => p.amount));
    assert.equal(events("SEAT_STACKS_SETTLED").length, 1);
    assert.equal(events("HAND_SETTLED").length, 1);
    for (const { id } of table.hand.seats) {
      assert.deepEqual(profile(id).game_stats[gameId], {
        played: 1, won: Number(table.hand.settlement.winner_ids.includes(id)),
      });
    }
    return last;
  }
  function verifyNext() {
    assert.equal(rooms.interHandEndsAt, at + rooms.limits.interHandDisplayMs);
    at += rooms.limits.interHandDisplayMs - 1;
    assert.equal(tick().started, false);
    verifySettlement();
    at++;
    assert.equal(tick().started, true);
    assert.equal(rooms.handIndex, 2);
    assert.equal(table.projection().last_review.hand_index, 1);
  }
  return { table, rooms, wallet, profile, fold, events, tick, verifySettlement, verifyNext, advance(ms) { at += ms; } };
}

function busy() {
  // SQLite 的扩展码 SQLITE_BUSY_SNAPSHOT，低八位为 SQLITE_BUSY。
  throw Object.assign(new Error("synthetic busy"), { code: "ERR_SQLITE_ERROR", errcode: 517 });
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 末行动记账受阻和提交后回执丢失，时钟只续结算，不重打动作或重复加战绩", t => {
    const { table, rooms, wallet, tick, fold, advance, events, verifySettlement, verifyNext } = fixture(t, game);
    table.startHand();
    let attempts = 0;
    const settle = wallet.settle.bind(wallet);
    wallet.settle = (...args) => {
      attempts++;
      if (attempts === 1) busy();
      settle(...args);
      if (attempts === 2) busy();
    };
    const action = fold();
    assert.throws(() => table.act(action), { errcode: 517 });
    assert.equal(table.hand.status, "complete");
    assert.equal(rooms.handActive, true);
    assert.equal(table.projection().last_review, undefined);
    assert.equal(table.act(action).replay, true);
    assert.equal(attempts, 1);
    advance(10000);
    assert.throws(tick, { errcode: 517 });
    assert.equal(events("HAND_SETTLED").length, 0);
    advance(10000);
    assert.equal(tick().started, false);
    assert.equal(attempts, 3);
    assert.equal(table.act(action).replay, true);
    const last = verifySettlement();
    assert.deepEqual(last.actions.map(s => s.action), ["fold"]);
    verifyNext();
    assert.equal(attempts, 3);
    assert.throws(() => table.act(action), { code: "hand_mismatch" });
  });

  test(game + " 两席申请离桌，第二笔退款失败时整批回滚，恢复后其余暂离和展示照常完成", t => {
    const { table, rooms, wallet, profile, tick, fold, advance, events, verifySettlement, verifyNext } =
      fixture(t, game, { count: 4 });
    table.startHand();
    const departing = [];
    for (let i = 0; i < 2; i++) {
      const action = fold();
      table.act(action);
      const seatId = table.playerToSeat.get(action.playerId);
      assert.deepEqual(rooms.leaveTable({ seatId }).cash_out, { state: "pending" });
      departing.push(action.playerId);
    }
    const final = fold();
    const remaining = table.hand.seats.find(s => !s.folded && s.id !== final.playerId);
    const seatId = table.playerToSeat.get(remaining.id);
    rooms.requestSitOutAfterHand({ seatId });
    const refund = wallet.cashOut.bind(wallet);
    let attempts = 0;
    wallet.cashOut = (...args) => {
      if (++attempts === 2) busy();
      return refund(...args);
    };
    assert.throws(() => table.act(final), { errcode: 517 });
    assert.equal(rooms.handActive, true);
    assert.equal(rooms.evaluateStart().can_start, false);
    assert.equal(events("SEAT_RELEASED").length, 0);
    assert.equal(events("HAND_SETTLED").length, 0);
    for (const id of departing) {
      assert.equal(profile(id).balance, 800);
      assert.equal(profile(id).table_chips, table.hand.seats.find(s => s.id === id).stack);
    }
    advance(9000);
    assert.equal(tick().started, false);
    assert.equal(attempts, 4);
    assert.equal(rooms.seatState(seatId).state, "SIT_OUT");
    assert.equal(events("SEAT_RELEASED").length, 2);
    for (const id of departing) {
      assert.equal(profile(id).balance, 800 + table.hand.seats.find(s => s.id === id).stack);
      assert.equal(profile(id).table_chips, null);
    }
    assert.deepEqual(verifySettlement().actions.map(s => s.action), ["fold", "fold", "fold"]);
    table.setReady({ seatId, ready: true });
    verifyNext();
    assert.equal(attempts, 4);
  });

  test(game + " 首手强制投入即自动摊牌，记账恢复后保留开局、全部街道和完整分池", t => {
    const { table, wallet, tick, verifySettlement } = fixture(t, game, { startingStack: 1 });
    const original = wallet.settle.bind(wallet);
    wallet.settle = () => { wallet.settle = original; busy(); };
    assert.throws(() => table.startHand(), { errcode: 517 });
    tick();
    const last = verifySettlement();
    assert.deepEqual(last.opening.posted.map(s => s.paid), [1, 1]);
    assert.deepEqual(last.actions.map(s => s.street), game === "holdem" ? ["flop", "turn", "river"] : []);
  });
}

test("超时处置已经弃牌，恢复不再重复自动行动", t => {
  const { table, wallet, tick, advance, verifySettlement } = fixture(t, "holdem");
  table.startHand();
  const original = wallet.settle.bind(wallet);
  wallet.settle = () => { wallet.settle = original; busy(); };
  advance(table.actionTimeoutMs);
  assert.throws(tick, { errcode: 517 });
  tick();
  assert.deepEqual(verifySettlement().actions.map(s => [s.action, s.automatic]), [["fold", true]]);
});

test("内存 SQLite 真实锁冲突在写入后回滚，释放锁后仅补结算并保留完整展示窗", t => {
  const { table, wallet, tick, advance, fold, profile, verifySettlement, verifyNext } = fixture(t, "holdem");
  table.startHand();
  // 在同一内存连接的临时测试表保留读游标。写入战绩后、提交前清理测试表会收到
  // SQLite 自己产生的 SQLITE_LOCKED，走产品事务原有的回滚路径。
  wallet.db.exec("CREATE TEMP TABLE busy_fixture(n); INSERT INTO busy_fixture VALUES(1),(2)");
  const cursor = wallet.db.prepare("SELECT n FROM temp.busy_fixture").iterate();
  const transaction = wallet.transaction.bind(wallet);
  wallet.transaction = operation => transaction(db => {
    const result = operation(db);
    db.exec("DROP TABLE temp.busy_fixture");
    return result;
  });
  try {
    assert.equal(cursor.next().done, false);
    assert.throws(() => table.act(fold()), { code: "ERR_SQLITE_ERROR", errcode: 6 });
    for (const { id } of table.hand.seats) {
      assert.deepEqual(profile(id).game_stats.holdem, { played: 0, won: 0 });
      assert.equal(profile(id).table_chips, 200);
    }
  } finally {
    cursor.return();
  }
  advance(5000);
  assert.equal(tick().started, false);
  assert.deepEqual(verifySettlement().actions.map(s => s.action), ["fold"]);
  verifyNext();
});

test("账本拒绝不一致结算时不猜测为可恢复故障，也不开下一手", t => {
  const { table, wallet, tick, advance, fold, events } = fixture(t, "holdem");
  table.startHand();
  let attempts = 0;
  wallet.settle = () => { attempts++; throw Object.assign(new Error("invalid"), { code: "settlement_invalid" }); };
  assert.throws(() => table.act(fold()), { code: "settlement_invalid" });
  advance(20000);
  assert.equal(tick().started, false);
  assert.equal(attempts, 1);
  assert.equal(events("HAND_SETTLED").length, 0);
});
