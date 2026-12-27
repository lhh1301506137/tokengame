"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { standardDeck, stackedDeck } = require("../src/game/holdem.cjs");
const { rankThree, compareScores, ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");

test("玩家可见的简版桌规说明单池与本轮加注限制", () => {
  const rules = require("../src/shared/game-catalog.js").find(g => g.id === "zhajinhua").rules;
  assert.match(rules, /无边池.*未获跟注的筹码不退回.*本轮已经行动的玩家不用再补注.*用尽筹码.*即摊牌/);
});

function hand(cards, seats = [50, 50], clock = { at: 0 }) {
  return new ZhajinhuaHand({ id: "Z", tableId: "test", seats: seats.map((stack, i) => ({ id: "ABCD"[i], stack })),
    deck: stackedDeck(cards), now: () => clock.at, actionTimeoutMs: 100 });
}

test("52 张牌的全部 22100 种三张组合，A23、花色同权和 235 桌规", () => {
  const deck = standardDeck(), counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 50; i++) for (let j = i + 1; j < 51; j++) for (let k = j + 1; k < 52; k++) {
    counts[rankThree([deck[i], deck[j], deck[k]])[0]]++;
  }
  assert.deepEqual(counts, [16440, 3744, 720, 1096, 48, 52]);
  assert.deepEqual(rankThree(["As","2d","3s"]), [2,3]);
  assert.deepEqual(rankThree(["Qs","Ks","As"]), [4,14]);
  assert.deepEqual(rankThree(["2d","3h","5s"]), [0,5,3,2]);
  assert.ok(compareScores(rankThree(["Ah","As","7d"]),rankThree(["Ac","Ad","6s"])) > 0);
  assert.deepEqual(rankThree(["Ah","Ks","7d"]),rankThree(["Ac","Kd","7s"]));
});

test("闷牌、看牌私密性、费用、到期时限与指定比牌", () => {
  const clock = { at: 5 };
  const h = hand(["As","Kd","Ah","Qd","Ad","8c"], [50,50], clock);
  const before = h.actionDeadlineAt;
  assert.ok(h.publicProjection("B").seats.every(s => s.hole_cards === null));
  clock.at += 13;
  h.act({ playerId: "B", type: "look" });
  assert.equal(h.actionDeadlineAt, before);
  assert.deepEqual(h.publicProjection("B").seats[1].hole_cards, ["As","Ah","Ad"]);
  assert.ok(h.publicProjection("A").seats.every(s => s.hole_cards === null));
  assert.ok(h.publicProjection().seats.every(s => s.hole_cards === null));
  assert.equal(h.legalActions("B").find(a => a.type === "call").amount, 2);
  assert.equal(h.legalActions("B").find(a => a.type === "compare").amount, 4);
  assert.throws(() => h.act({ playerId: "B", type: "compare", targetPlayerId: "B" }), { code: "illegal_action" });
  h.act({ playerId: "B", type: "raise_stake" });
  assert.equal(h.seats[1].stack, 45);
  h.act({ playerId: "A", type: "compare", targetPlayerId: "B" });
  assert.equal(h.finishReason, "comparison");
  assert.deepEqual(h.settlement.pots[0].awards, [{ player_id:"B", amount:10 }]);
  assert.ok(h.publicProjection().seats.every(s => s.hole_cards === null));
  assert.equal(h.seats.reduce((s,p) => s+p.stack,0),100);
});

test("多人同分比牌发起者出局，满十轮平分底池且按庄左分配余筹", () => {
  const tied = ["As","Ac","2d","Kh","Kd","7c","4c","4h","9h"];
  const first = hand(tied, [50,50,50]);
  first.act({playerId:"B", type:"compare", targetPlayerId:"C"});
  assert.equal(first.seats[1].folded, true);
  assert.equal(first.seats[2].folded, false);
  const h = hand(tied, [50,50,50]);
  while (h.status === "active") {
    const id = h.seats[h.actorIndex].id;
    h.act({ playerId: id, type: id === "A" ? "fold" : "call" });
  }
  assert.equal(h.round,10);
  assert.equal(h.finishReason,"showdown");
  assert.deepEqual(h.settlement.pots[0].awards,[{player_id:"B",amount:12},{player_id:"C",amount:11}]);
  assert.equal(h.publicProjection().seats.filter(s => s.hole_cards).length,2);
  assert.equal(h.seats.reduce((s,p) => s+p.stack,0),150);
});

test("耗尽筹码自动摊牌，超时弃牌，免费动作不能续时", () => {
  const short = hand([], [50,1]);
  assert.equal(short.finishReason,"showdown");
  assert.equal(short.settlement.total_pot,2);
  const clock = { at: 0 }, h = hand([], [50,50], clock);
  clock.at = 100;
  assert.throws(() => h.act({playerId:"B",type:"look"}), {code:"action_deadline_expired"});
  assert.equal(h.settleExpiredAction().status,"complete");
  assert.equal(h.settleExpiredAction(),null);
  assert.deepEqual(h.settlement.winner_ids,["A"]);
  assert.equal(h.publicProjection().seats[0].hole_cards,null);
  h.revealCards("A");
  assert.equal(h.publicProjection().seats[0].hole_cards.length,3);
});
