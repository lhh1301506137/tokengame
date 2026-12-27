"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { equity, score, samples } = require("../src/shared/card-insight.js");
const { standardDeck, evaluateBest } = require("../src/game/holdem.cjs");
const { rankThree } = require("../src/game/zhajinhua.cjs");

function pack(category, tiebreak) {
  return (category << 20) + tiebreak.reduce((n, rank) => n * 16 + rank, 0);
}
function reference(cards) {
  if (cards.length === 3) {
    const [category, ...kickers] = rankThree(cards);
    return pack(category, kickers);
  }
  const { category, tiebreak } = evaluateBest(cards);
  return pack(category, tiebreak);
}

test("本机牌力与权威炸金花逐一核对全部 22100 种三张组合", () => {
  const deck = standardDeck();
  let n = 0;
  for (let i = 0; i < 50; i++) for (let j = i + 1; j < 51; j++) for (let k = j + 1; k < 52; k++) {
    const cards = [deck[i], deck[j], deck[k]];
    assert.equal(score(cards), reference(cards), cards.join(" "));
    n++;
  }
  assert.equal(n, 22100);
});

test("五至七张对照德扑权威牌型和踢脚，含两组三条、三对、低顺、同花及四条", () => {
  for (const line of [
    "As Ks Qs Js Ts 9s 2s", "Ah 2h 3h 4h 5h 6d 7d", "Ah 2c 3d 4d 5h", "Kc Kh Kd 2c 2h 2s 9d",
    "As Ah Kh Ks 6s 6c Qs", "3d 3s 3c 4s 5c 6h 7c", "Ks Kh Kd Kc 2c 2h 3h", "Ks 8s 7s 4s 3s 2s",
    "Ts Th 8h 8c 8s 9d Jc", "6h 7h 8h 9h As 3h 5c",
  ]) {
    const cards = line.split(" ");
    assert.equal(score(cards), reference(cards), line);
  }
  let seed = 9133;
  const deck = standardDeck();
  for (let n = 0; n < 5000; n++) {
    for (let i = 0; i < 7; i++) {
      seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
      const j = i + Math.floor(seed / 4294967296 * (52 - i));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const cards = deck.slice(0, 5 + n % 3);
    assert.equal(score(cards), reference(cards), cards.join(" "));
  }
});

test("单挑河牌列举所有 990 种手牌，独赢、共同获胜和均分权益不混同", () => {
  const board = ["As", "Ks", "Qs", "Js", "Ts"];
  const own = ["2h", "7d"];
  const tie = equity({ game: "holdem", own, board, opponents: 1 });
  assert.deepEqual(tie, { method: "exact", opponents: 1, samples: 990, win_pct: 0, tie_pct: 100, share_pct: 50, made_hand: "同花顺" });
  assert.deepEqual(equity({ game: "holdem", own: ["As", "7d"], board: ["2h", ...board.slice(1)], opponents: 1 }),
    { ...tie, win_pct: 100, tie_pct: 0, share_pct: 100 });
  assert.equal(equity({ game: "holdem", own, board, opponents: 3 }).share_pct, 25);
  assert.equal(equity({ game: "holdem", own, board, opponents: 2 }).share_pct, 33.33);
});

test("炸金花明牌可以估计，闷牌、缺牌、错牌和伪造范围均不可算", () => {
  const known = { game: "zhajinhua", own: ["As", "Ac", "Ah"], board: [], opponents: 1, looked: true };
  assert.deepEqual(equity(known), { method: "exact", opponents: 1, samples: 18424,
    win_pct: 100, tie_pct: 0, share_pct: 100, made_hand: "豹子" });
  for (const extra of [{ looked: false }, { looked: null }, { own: null }, { board: ["3c"] },
    { opponents: 0 }, { opponents: 4 }, { own: ["2c", "3d", "2c"] }, { game: "new" }]) {
    assert.equal(equity({ ...known, ...extra }), null);
  }
  for (const other of [null, ["7s", "2c"], ["3s", "3s", "Qd"], ["3s", "3d", "Aa"], Array(3)]) assert.equal(score(other), null);
});

test("抽样不访问任何对手手牌，刷新、换牌序和更换玩家不会重掷", () => {
  const info = { game: "holdem", own: ["Ad", "Ac"], board: [], opponents: 1 };
  const first = equity(info);
  assert.equal(first.method, "sample");
  assert.equal(first.samples, samples);
  assert.ok(first.win_pct > 80 && first.win_pct < 90);
  assert.deepEqual(first, equity({ ...info, own: ["Ac", "Ad"], get seats() { assert.fail("不要读牌桌"); } }));
  const board = ["3s", "4s", "9h"];
  assert.deepEqual(equity({ ...info, board }), equity({ ...info, board: [...board].reverse() }));
  assert.equal(equity({ ...info, board: ["3s", "4s", "Ad"] }), null);
  assert.equal(equity({ ...info, board: board.slice(0, 2) }), null);
  assert.equal(equity({ ...info, opponents: 2 }).made_hand, null);
  assert.ok(equity({ ...info, opponents: 3 }).win_pct < first.win_pct);
});
