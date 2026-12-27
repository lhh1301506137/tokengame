"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { TableOrchestrator } = require("../src/authority/table-orchestrator.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { stackedDeck } = require("../src/game/playing-cards.cjs");
const { actionBinding } = require("../test-support/action-binding.cjs");
const { confirmAllSeats } = require("../test-support/public-scope.cjs");

function room({ players = [1, 2, 3, 4], cards = [], ...options } = {}) {
  let now = 1000, id = 0;
  const table = new TableOrchestrator({
    now: () => now, idFactory: () => "id-" + ++id, tokenFactory: () => "secret-" + ++id,
    deckFactory: () => stackedDeck(cards), ...options,
  });
  const player = n => "private-player-" + n;
  const host = table.createRoom({ hostPlayerId: player(1), tableRulesVersion: table.game.rules_version });
  const seats = [host.seat, ...[2, 3, 4].map(n => table.joinRoom({
    playerId: player(n), inviteCode: host.invite.invite_code,
  }).seat)];
  confirmAllSeats(table, seats.map(s => s.seat_id));
  for (const [index, { seat_id: seatId }] of seats.entries()) {
    table.rooms.markConnected({ seatId, connectionId: "conn-" + index });
    table.setSeatAiMode({ seatId, mode: "OFF" });
    if (players.includes(index + 1)) table.setReady({ seatId, ready: true });
  }
  table.evaluateStart();
  function begin() {
    now += TABLE_LIFECYCLE_V1.readyCountdownMs;
    table.startHand();
  }
  begin();
  return {
    begin,
    act(n, type, amount) {
      table.act({ playerId: player(n), type, amount, ...actionBinding(table) });
    },
    review: () => table.projection().last_review,
  };
}

test("四席两手从正常买入打出两层边池，分池零头、退款与实得额可逐席核对", () => {
  // 第二手按 3、4、1、2 发牌。3 的对子赢主池，1 和 2 平分第一边池，1 赢第二边池。
  const { act, review, begin } = room({ cards: [
    "As", "8s", "Ks", "Kh", "Ad", "7d", "Js", "Jh",
    "2c", "3c", "4d", "5h", "6s", "9c", "Tc", "Qd",
  ] });
  assert.equal(review(), undefined);
  act(4, "fold");
  act(1, "raise", 20);
  act(2, "fold");
  act(3, "fold");
  const first = review();
  assert.deepEqual(first.seats.map(s => s.end), [203, 199, 198, 200]);
  assert.deepEqual(first.distribution, {
    pots: [{ amount: 5, eligible: [1], awards: [{ seat: 1, amount: 5 }] }],
    refunds: [{ seat: 1, amount: 18 }],
  });
  begin();
  act(1, "all_in");
  act(2, "call");
  act(3, "call");
  assert.deepEqual(review(), first);
  act(4, "call");
  const second = review();
  assert.deepEqual(second.distribution, {
    pots: [
      { amount: 792, eligible: [1, 2, 3, 4], awards: [{ seat: 3, amount: 792 }] },
      { amount: 3, eligible: [1, 2, 4], awards: [{ seat: 1, amount: 2, odd: true }, { seat: 2, amount: 1 }] },
      { amount: 2, eligible: [1, 4], awards: [{ seat: 1, amount: 2 }] },
    ],
    refunds: [{ seat: 1, amount: 3 }],
  });
  assert.deepEqual(second.seats.map(s => s.end), [7, 1, 792, 0]);
  assert.doesNotMatch(JSON.stringify(second.distribution), /player|id-|secret|cards|hand|nickname|As|Kh/);
  second.distribution.pots[1].awards[0].amount = 99;
  assert.equal(review().distribution.pots[1].awards[0].amount, 2);
});

test("暂离留下席号空缺时，弃牌的死钱算入底池，退款和派奖都指向开手席号", () => {
  const { act, review } = room({ players: [1, 3, 4] });
  act(1, "fold");
  act(3, "raise", 17);
  act(4, "fold");
  assert.deepEqual(review().distribution, {
    pots: [{ amount: 4, eligible: [3], awards: [{ seat: 3, amount: 4 }] }],
    refunds: [{ seat: 3, amount: 15 }],
  });
});

test("炸金花底注耗尽时自动结算，真实分得零头的空缺后席位保留标记", () => {
  const { review } = room({ gameId: "zhajinhua", players: [1, 3, 4], startingStack: 1,
    cards: ["Ks", "Kh", "8s", "Kd", "Kc", "8c", "Jh", "Js", "2d"] });
  assert.deepEqual(review().distribution, {
    pots: [{ amount: 3, eligible: [1, 3, 4], awards: [{ seat: 3, amount: 2, odd: true }, { seat: 4, amount: 1 }] }],
    refunds: [],
  });
});
