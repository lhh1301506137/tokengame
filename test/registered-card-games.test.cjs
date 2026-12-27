"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { gameCatalog, gameDefinition } = require("../src/game/registry.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");

// The contract for private card tables. No per-title import or default rules:
// enrollment must exercise the actual engine selected by the authority.
const catalog = gameCatalog();
const cards = new Set(standardDeck());
const amount = rows => rows.reduce((sum, row) => sum + row.amount, 0);

test("私人牌桌目录不能漏掉引擎、重复注册或允许页面改写桌规", () => {
  assert.ok(catalog.length >= 2);
  assert.equal(new Set(catalog.map(g => g.id)).size, catalog.length);
  for (const item of catalog) {
    const game = gameDefinition(item.id);
    assert.match(item.id, /^[a-z][a-z0-9_]*$/);
    assert.ok(item.name && item.rules && item.rules_version && item.first_play);
    assert.ok(Number.isInteger(item.board_slots) && item.board_slots >= 0);
    assert.ok(Number.isInteger(item.private_cards) && item.private_cards > 0);
    assert.equal(typeof game.Hand, "function");
    assert.equal(typeof game.Rotation, "function");
    assert.ok(Object.isFrozen(game));
    assert.equal("Hand" in item || "Rotation" in item, false);
    gameCatalog().find(g => g.id === item.id).rules = "changed";
    assert.equal(gameDefinition(item.id).rules, item.rules);
  }
  assert.throws(() => gameDefinition("not_a_game"), { code: "unknown_game" });
});

function auditView(hand, game, seats) {
  const view = hand.publicProjection();
  const active = view.status === "active";
  assert.deepEqual(view.legal_actions, []);
  assert.ok(view.board.length <= game.board_slots);
  assert.equal(view.seats.length, seats.length);
  const visible = [...view.board];
  const hidden = new Set(cards);
  for (const card of view.board) hidden.delete(card);
  for (const { id } of seats) {
    const personal = hand.publicProjection(id);
    assert.deepEqual(personal.legal_actions, hand.legalActions(id));
    assert.equal(personal.legal_actions.length > 0, active && id === view.actor_player_id);
    const own = personal.seats.find(s => s.id === id).hole_cards;
    if (own !== null) {
      assert.equal(own.length, game.private_cards);
      visible.push(...own);
    }
    assert.deepEqual(personal.board, view.board);
    for (const seat of personal.seats) {
      if (seat.id !== id) assert.deepEqual(seat, view.seats.find(s => s.id === seat.id));
    }
    if (active) {
      // Also catch leaks in a new field outside the documented card arrays.
      JSON.stringify(personal, (_, value) => {
        if (hidden.has(value)) assert.ok(own?.includes(value), "视图混入其他席的私牌或未发的牌");
        return value;
      });
    }
  }
  assert.ok(visible.every(card => cards.has(card)));
  assert.equal(visible.length, new Set(visible).size);
  let total = 0;
  for (const seat of view.seats) {
    assert.ok(Number.isSafeInteger(seat.stack) && seat.stack >= 0);
    assert.ok(Number.isSafeInteger(seat.total_commitment) && seat.total_commitment >= 0);
    if (active || seat.status === "folded") assert.equal(seat.hole_cards, null);
    total += seat.stack;
  }
  assert.equal(total + (active ? view.pot_total : 0), seats.reduce((sum, s) => sum + s.stack, 0));
  return view;
}

function settle(hand, original, final) {
  assert.equal(final.status, "complete");
  assert.equal(final.actor_player_id, null);
  assert.equal(final.action_deadline_at, null);
  const { pots, refunds, total_pot: total } = final.settlement;
  assert.equal(total, final.pot_total);
  assert.equal(amount(pots) + amount(refunds), total);
  const returned = new Map(original.map(s => [s.id, 0]));
  for (const pot of pots) {
    assert.equal(amount(pot.awards), pot.amount);
    for (const a of pot.awards) assert.ok(pot.winner_ids.includes(a.player_id));
  }
  for (const item of [...refunds, ...pots.flatMap(p => p.awards)]) {
    assert.ok(returned.has(item.player_id) && Number.isSafeInteger(item.amount) && item.amount >= 0);
    returned.set(item.player_id, returned.get(item.player_id) + item.amount);
  }
  for (const seat of final.seats) {
    const starting = original.find(s => s.id === seat.id).stack;
    assert.equal(seat.stack, starting - seat.total_commitment + returned.get(seat.id));
  }
  assert.equal(hand.settleExpiredAction(), null);
  assert.throws(() => hand.act({ playerId: original[0].id, type: "fold" }));
  assert.deepEqual(hand.publicProjection(), final, "结算后不能再行动或重复派奖");
  assert.equal(hand.drainEvents().filter(e => e.type === "HAND_COMPLETED").length, 1);
}

for (const item of catalog) {
  for (const n of [2, 3, 4]) {
    test(item.name + " " + n + " 席共用接入检查，逐席可见性、轮转、超时、跟注、下注与结算", () => {
      const game = gameDefinition(item.id);
      const rotation = new game.Rotation();
      const seats = Array.from({ length: n }, (_, i) => ({
        id: "player-" + i, seat_id: "seat-" + i, seat_index: i, stack: 80 + i * 7,
      }));
      const dealers = new Set();
      const exercised = new Set();
      for (let index = 0; index < Math.max(n, 3); index++) {
        const dealerIndex = rotation.dealerIndexFor(seats);
        if (index < n) dealers.add(dealerIndex);
        let now = 1234;
        const deck = standardDeck();
        const offset = index * 7;
        const hand = new game.Hand({ id: "hand-" + index, tableId: "test", seats: structuredClone(seats),
          dealerIndex, deck: deck.slice(offset).concat(deck.slice(0, offset)), now: () => now, actionTimeoutMs: 100 });
        let view = auditView(hand, game, seats);
        assert.equal(view.street, game.initial_street);
        assert.equal(view.dealer_player_id, seats[dealerIndex].id);
        assert.equal(view.status, "active");
        let turns = 0;
        while (view.status === "active") {
          assert.ok(++turns <= 128, "有限局面未结束");
          const actor = view.actor_player_id;
          const other = seats.find(s => s.id !== actor);
          const legal = hand.legalActions(actor);
          assert.throws(() => hand.act({ playerId: other.id, type: "fold" }));
          assert.deepEqual(hand.publicProjection(), view, "未轮到的操作改变了牌局");
          assert.ok(view.action_deadline_at > now);
          if (index === 0) {
            now = view.action_deadline_at - 1;
            assert.equal(hand.settleExpiredAction(), null);
            assert.deepEqual(hand.publicProjection(), view);
            now++;
            assert.ok(hand.settleExpiredAction());
            exercised.add("timeout");
          } else {
            const choices = index === 1 ? ["look", "check", "call"] :
              turns === 1 ? ["raise", "raise_stake", "bet"] : ["compare", "call", "check"];
            const move = choices.map(t => legal.find(a => a.type === t)).find(Boolean);
            assert.ok(move, "需为此游戏提供一条可执行的跟注或主动竞价路径");
            exercised.add(move.type);
            hand.act({ playerId: actor, type: move.type, amount: move.min_to, targetPlayerId: move.target_player_id });
          }
          const next = auditView(hand, game, seats);
          assert.ok(next.revision > view.revision);
          view = next;
        }
        settle(hand, seats, view);
        rotation.recordHand(seats, hand);
      }
      assert.equal(dealers.size, n);
      assert.ok(exercised.has("timeout") && exercised.has("call"));
    });
  }
}

