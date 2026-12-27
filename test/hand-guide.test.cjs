"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { made, showdown } = require("../web/table/hand-guide.js");
const { evaluateBest, evaluateFive, standardDeck } = require("../src/game/holdem.cjs");
const { rankThree } = require("../src/game/zhajinhua.cjs");

const three = "zhajinhua";
function pot(eligible_player_ids, ...winner_ids) { return { eligible_player_ids, winner_ids }; }
const player = (id, ...hole_cards) => ({ id, hole_cards });
function ended(board, ...pots) { return { status: "complete", finish_reason: "showdown", board, settlement: { pots } }; }

test("私有提示拒绝暗牌、未发全和非法牌面；A2345 牌头为 5，A23 为 3", () => {
  for (const board of [null, [], ["Ah"], ["Ad", "2c", "Ah"], ["Ac", "3a", "Js"]]) {
    assert.equal(made("holdem", ["Ah", "2h"], board), null);
  }
  assert.equal(made("holdem", [null, null], ["Ah", "2s", "3c"]), null);
  assert.equal(made(three, null, []), null);
  assert.equal(made(three, ["3c", "Ah", "2s"], ["4d"]), null);
  assert.equal(made(three, ["3c", "Ah", "2s"], []).label, "顺子 · 3 高");
  assert.equal(made("holdem", ["Ah", "3d"], ["2c", "4s", "5s"]).label, "顺子 · 5 高");
  assert.equal(made("holdem", ["Kh", "Ks"], ["Kd", "8s", "8h"]).label, "葫芦 · K 带 8");
});

test("三种公共牌张数和三张牌的解释逐项比对引擎，组成不含重复或未知牌", () => {
  const source = standardDeck();
  let seed = 4321;
  for (let n = 0; n < 1200; n++) {
    const deck = [...source];
    for (let i = 0; i < 7; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = i + seed % (52 - i);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const hand = made(three, deck.slice(0, 3), []);
    assert.deepEqual([hand.category, ...hand.tie], rankThree(deck.slice(0, 3)));
    const board = deck.slice(2, 5 + n % 3);
    const best = evaluateBest(deck.slice(0, 2 + board.length));
    const hint = made("holdem", deck.slice(0, 2), board);
    assert.equal(hint.category, best.category);
    assert.deepEqual(hint.tie, best.tiebreak);
    assert.equal(hint.best.length, 5);
    assert.deepEqual(evaluateFive(hint.best).tiebreak, best.tiebreak);
    assert.equal(evaluateFive(hint.best).category, best.category);
    assert.ok(hint.best.every(card => deck.indexOf(card) < 2 + board.length));
  }
});

test("公开摊牌解释对子踢脚、公共牌平分和相同牌力的不同组合", () => {
  const seats = [player("A","As","9h"), player("B","Ac","8h")];
  const h = ended(["Ad","2s","3s","4d","Kd"], pot(["A","B"],"A"));
  const result = showdown("holdem", h, seats);
  assert.match(result.reason, /一对.*踢脚牌 9 胜 8/);
  assert.equal(result.best.includes("8h"), false);
  const shared = ended(["2s","3c","4c","5s","6h"], pot(["A","B"],"A","B"));
  assert.deepEqual(showdown("holdem", shared, seats).best, shared.board);
  assert.match(showdown("holdem", shared, seats).reason, /公共牌平分/);
  const double = ended(["2s","3c","4c","5s","Qd"], pot(["A","B"],"A","B"));
  assert.deepEqual(showdown("holdem", double, seats).best, []);
  assert.match(showdown("holdem", double, seats).reason, /牌力相同/);
});

test("主池与边池按各自获奖者解释，不把不同赢家标成唯一组合", () => {
  const seats = [player("A","As","Ah"), player("B","Kc","Kh"), player("C","7s","8h")];
  const h = ended(["Ad","Kd","3s","4d","5c"], pot(["A","B","C"],"A"), pot(["B","C"],"B"));
  const result = showdown("holdem", h, seats);
  assert.match(result.reason, /主池.*三条.*边池 1.*三条/);
  assert.deepEqual(result.best, []);
  const sweep = showdown("holdem", ended(h.board, pot(["A","B","C"],"A"), pot(["A","B"],"A")), seats);
  assert.equal(sweep.lines.length, 2);
  assert.equal(sweep.reason, "主池和边池 · " + sweep.lines[0].reason);
});

test("未到摊牌、残缺或矛盾的公共投影不产生胜负提示", () => {
  const seats = [player("A","As","9h"), player("B","Ac","8h")];
  const board = ["Ad","2s","3s","4d","Kd"];
  const h = ended(board, pot(["A","B"],"A"));
  assert.equal(showdown("holdem", { ...h, status: "active" }, seats), null);
  assert.equal(showdown("holdem", { ...h, board: board.slice(0, 4) }, seats), null);
  assert.equal(showdown("holdem", h, [seats[0], player("B","As","8h")]), null);
  for (const bad of [pot(["A","A"],"A"), pot(["A","B"],"A","A"), pot(["A","B"],"A","B"), pot(["B"],"A")]) {
    assert.equal(showdown("holdem", ended(board, bad), seats), null);
  }
  assert.equal(showdown("holdem", ended(board, pot(["A",""], "A")), [seats[0], player("","Ac","8h")]), null);
  const shared = ended(["2s","3c","4c","5s","6h"], pot(["A","B"],"A"));
  assert.equal(showdown("holdem", shared, seats), null);
});

test("炸金花仅解释正式摊牌，不读取比牌、弃牌或未知底牌，冲突时不覆盖权威", () => {
  const seats = [player("A","As","Ad","Ah"), player("B","2c","3c","4c")];
  const h = ended([], pot(["A","B"], "A"));
  assert.match(showdown(three, h, seats).reason, /豹子.*胜 同花顺/);
  for (const finish_reason of ["comparison", "all_others_folded", null]) {
    assert.equal(showdown(three, { ...h, finish_reason }, seats), null);
  }
  for (const bad of [{ hole_cards: null }, { status: "folded" }, { hole_cards: ["Ah","Ad","As"] }, { in_hand: false }]) {
    assert.equal(showdown(three, h, [seats[0], { ...seats[1], ...bad }]), null);
  }
  assert.equal(showdown(three, ended([], pot(["A","B"], "B")), seats), null);
});

