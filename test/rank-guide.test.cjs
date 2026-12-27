"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { createLesson } = require("../web/table/rank-guide.js");
const guide = require("../web/table/hand-guide.js");
const { HoldemHand, evaluateBest, standardDeck } = require("../src/game/holdem.cjs");
const { ZhajinhuaHand, rankThree } = require("../src/game/zhajinhua.cjs");

const names = {
  holdem: ["同花顺", "四条", "葫芦", "同花", "顺子", "三条", "两对", "一对", "高牌"],
  zhajinhua: ["豹子", "同花顺", "同花", "顺子", "对子", "单张"],
};
const answers = {
  holdem: ["you", "split", "you", "other", "other", "you", "split", "you"],
  zhajinhua: ["other", "you", "you", "other", "you", "split", "other", "you"],
};

// 只在测试中构造发牌顺序。逐个动作交给正式引擎执行，不能用出题算法自证。
function play(game, q) {
  const holdem = game === "holdem";
  const seats = ["you", "other"].map(id => ({ id, stack: 200 }));
  const dealerIndex = q.challenger === "you" ? 1 : 0;
  const left = dealerIndex ? q.you : q.other, right = dealerIndex ? q.other : q.you;
  const deck = left.flatMap((v, i) => [v, right[i]]);
  const tail = standardDeck().filter(c => !deck.includes(c) && !q.board.includes(c));
  if (holdem) deck.push(tail.pop(), ...q.board.slice(0, 3), tail.pop(), q.board[3], tail.pop(), q.board[4]);
  const Hand = holdem ? HoldemHand : ZhajinhuaHand;
  const hand = new Hand({ seats, dealerIndex, deck: deck.concat(tail), now: () => 1 });
  assert.deepEqual(hand.seats.map(s => s.hole_cards ?? s.cards), [q.you, q.other]);
  let moves = 0;
  while (hand.status === "active") {
    assert.ok(moves++ < 20);
    const playerId = hand.seats[hand.actorIndex].id;
    if (q.challenger) {
      assert.equal(playerId, q.challenger);
      hand.act({ playerId, type: "compare", targetPlayerId: playerId === "you" ? "other" : "you" });
    } else {
      const type = hand.legalActions(playerId).some(a => a.type === "check") ? "check" : "call";
      hand.act({ playerId, type });
    }
  }
  assert.equal(moves, holdem ? 8 : q.challenger ? 1 : 20);
  if (holdem) assert.deepEqual(hand.board, q.board);
  const winners = hand.settlement.winner_ids;
  assert.equal(hand.seats[0].stack + hand.seats[1].stack, 400);
  if (winners.length === 2) assert.deepEqual(hand.seats.map(s => s.stack), [200, 200]);
  return winners.length === 2 ? "split" : winners[0];
}

for (const game of Object.keys(names)) {
  test(game + " 速查从强到弱覆盖每一类，牌例逐项核对正式引擎", () => {
    const lesson = createLesson(game, guide);
    assert.deepEqual(lesson.ranks.map(entry => entry.name), names[game]);
    for (const [i, { cards, note }] of lesson.ranks.entries()) {
      assert.equal(cards.length, game === "holdem" ? 5 : 3);
      assert.equal(new Set(cards).size, cards.length);
      const rank = game === "holdem" ? evaluateBest(cards).category : rankThree(cards)[0];
      assert.equal(rank, names[game].length - 1 - i);
      assert.ok(note.length >= 8);
    }
    assert.throws(() => createLesson(game, { made: () => ({ category:-1 }) }), /规则不一致/);
  });

  test(game + " 八道题先隐藏答案，正式牌局逐手结算一致，最佳组合与平分可解释", () => {
    const lesson = createLesson(game, guide);
    for (const [i, answer] of answers[game].entries()) {
      const q = lesson.view();
      assert.equal(q.index, i + 1);
      assert.equal(q.count, 8);
      assert.equal(q.result, null);
      assert.equal(q.answered, i);
      assert.equal(q.last, i === 7);
      assert.equal(q.challenger, game === "zhajinhua" ? [null,null,null,null,null,null,"you","other"][i] : null);
      assert.equal(play(game, q), answer);
      assert.equal(lesson.next(), false);
      assert.equal(lesson.choose(answer), true);
      assert.equal(lesson.choose("split"), false);
      const after = lesson.view();
      assert.equal(after.result.winner, answer);
      assert.equal(after.result.pick, answer);
      assert.equal(after.answered, i + 1);
      assert.equal(after.mistakes, 0);
      assert.ok(after.result.note.length >= 10);
      for (const [seat, hand] of [["you", after.result.mine], ["other", after.result.theirs]]) {
        const cards = [...q[seat], ...q.board];
        assert.ok(hand.best.every(c => cards.includes(c)));
        if (game === "holdem") {
          const expected = evaluateBest(cards);
          assert.deepEqual([hand.category, ...hand.tie], [expected.category, ...expected.tiebreak]);
          assert.deepEqual(evaluateBest(hand.best).tiebreak, expected.tiebreak);
          assert.equal(hand.boardOnly, [1, 6].includes(i));
        } else assert.deepEqual([hand.category, ...hand.tie], rankThree(cards));
      }
      assert.equal(lesson.next(), !q.last);
    }
    assert.equal(lesson.again(true), false);
    assert.equal(lesson.again(), true);
    assert.equal(lesson.view().answered, 0);
  });

  test(game + " 错题可单独重练，不能提前重开、答两次或通过外部快照改题", () => {
    const lesson = createLesson(game, guide);
    const first = lesson.view();
    first.you[0] = "invalid";
    assert.notEqual(lesson.view().you[0], "invalid");
    assert.equal(lesson.choose("other-player"), false);
    assert.equal(lesson.again(), false);
    for (const [i, answer] of answers[game].entries()) {
      assert.equal(lesson.choose(i === 0 || i === 7 ? "split" : answer), true);
      if (i < 7) assert.equal(lesson.again(true), false);
      lesson.next();
    }
    assert.equal(lesson.view().mistakes, 2);
    assert.ok(lesson.again(true));
    assert.equal(lesson.view().retry, true);
    assert.equal(lesson.view().count, 2);
    assert.equal(lesson.view().mistakes, 0);
    assert.equal(lesson.view().result, null);
    assert.equal(lesson.choose("split"), true);
    assert.equal(lesson.choose(answers[game][0]), false);
    assert.ok(lesson.next());
    assert.equal(lesson.choose("you"), true);
    assert.equal(lesson.view().mistakes, 1);
    assert.ok(lesson.again(true));
    assert.equal(lesson.view().count, 1);
    assert.ok(lesson.choose(answers[game][0]));
    assert.equal(lesson.view().mistakes, 0);
    assert.ok(lesson.again());
    assert.equal(lesson.view().count, 8);
    assert.equal(lesson.view().retry, false);
  });
}

test("不支持的游戏不提供错位牌例，学习组件无网络、练习线程或用户存储接口", () => {
  for (const game of ["chess", "constructor", "__proto__", null]) {
    assert.equal(createLesson(game, guide), null);
    assert.equal(guide.categoryName(game, 0), null);
  }
  assert.equal(guide.categoryName("holdem", "1"), null);
  assert.equal(guide.categoryName("holdem", 9), null);
  assert.doesNotMatch(readFileSync(require.resolve("../web/table/rank-guide.js"), "utf8"),
    /\b(?:fetch|Worker|WebSocket|postMessage|localStorage|sessionStorage|indexedDB|document|location|innerHTML|eval|require)\b/);
});
