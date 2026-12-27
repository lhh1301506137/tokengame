"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const api = import("../web/table/hand-insights.mjs");
const hand = (net, actions, fields = {}) => ({ mine: 1, game: "holdem", number: 9,
  omitted: 0, id: "not-for-analysis", player_id: "private", seats: [{ seat: 1, net, hole_cards: ["Ac", "4h"] },
    { seat: 2, net: -net, name: "never send" }], board: ["Kd", "As", "Qc"], actions, ...fields });

test("只算本人操作，净结果含省略步骤的手牌，自动与主动分开；结果不带标识、牌面或文本", async () => {
  const { analyzeHands, suggestions } = await api;
  const report = analyzeHands([
    hand(0, [{ seat: 2, action: "call" }, { seat: 1, action: "fold", automatic: true }]),
    hand(-35, [{ seat: 1, action: "all_in" }], { omitted: 1 }),
    hand(36, [{ seat: 1, action: "call" }, { street: "flop" }, { seat: 1, action: "call", nickname: "private" }]),
    hand(8, [{ seat: 2, action: "all_in" }, { seat: 1, action: "bet" }]),
  ]);
  assert.deepEqual(report.nets, [0, -35, 36, 8]);
  assert.equal(report.scale, 36);
  assert.deepEqual([report.up, report.flat, report.down, report.skipped, report.moves, report.automatic], [2,1,1,1,3,1]);
  assert.deepEqual(report.patterns.map(p => p.key), ["call", "bet", "automatic"]);
  assert.deepEqual(report.patterns[0].entries, [{ index: 2, step: 1 }, { index: 2, step: 3 }]);
  assert.equal(report.patterns.at(-1).entries[0].step, 2);
  assert.doesNotMatch(JSON.stringify([report,suggestions(report)]), /never send|Ac|Kd|private|not-for-analysis|fold|all_in/);
  assert.deepEqual(suggestions(report).map(s => s.value), ["price", "coach", "quiet"]);
});
test("两款游戏的加注分别统计，主动比牌只算发起者，省略和未知样本不会推导调整", async () => {
  const { analyzeHands, suggestions } = await api;
  const z = { game: "zhajinhua" };
  const both = analyzeHands([
    hand(0, [{ seat: 1, action: "raise" }]),
    hand(0, [{ seat: 1, action: "raise" }, { seat: 1, action: "raise_stake" },
      { seat: 2, action: "compare", target: 1 }, { seat: 1, action: "compare", target: 2 }], z),
  ]);
  assert.equal(both.scale, 1);
  assert.deepEqual(both.patterns.map(s => [s.key, s.entries.length]), [["raise",1],["raise_stake",2],["compare",1]]);
  assert.ok(suggestions(both)[0].why.includes("比牌"));
  assert.deepEqual(suggestions(analyzeHands([])), []);
  assert.deepEqual(suggestions(analyzeHands([hand(20, [{ seat: 1, action: "compare" }], { ...z, omitted: 6 }),
    hand(3, [{ seat: 2, action: "call" }, { seat: 1, action: "__proto__" }])])), []);
});
