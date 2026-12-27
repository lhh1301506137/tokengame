"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { recoverySummary } = require("../web/table/table-experience.js");

function view(hand = {}, isActor = false) {
  return {
    room: { room_id:"test-room", game_id:"holdem", hand_index:3 },
    viewer_seat_id:"self",
    hand: { hand_id:"h3", revision:3, status:"active", street:"flop", pot_total:4, ...hand },
    seats: [{ seat_id:"self", hand_status:"active", hole_cards:["Ac", "Kd"] }],
    action_panel: { is_actor:isActor },
  };
}
function completed(actions = []) {
  const next = view({ revision:6, status:"complete" });
  next.last_review = {
    hand_id:"h3", hand_index:3, omitted:0, actions,
    seats:[{ seat_id:"other", seat:1, net:5 }, { seat_id:"self", seat:3, nickname:"私密昵称", net:-5 }],
  };
  return next;
}

test("只对原房间原席位的有效新投影提示，不重播已看到的结果", () => {
  const before = view(), after = view({ revision:4, pot_total:12 }, true);
  assert.equal(recoverySummary(before, after), "底池 4 → 12 · 轮到你");
  for (const operand of [null, {}, before, after]) assert.equal(recoverySummary(operand, operand), "");
  for (const other of [
    { ...after, room:{ ...after.room, room_id:"different" } },
    { ...after, room:{ ...after.room, game_id:"zhajinhua" } },
    { ...after, viewer_seat_id:"other" }, { ...after, room:{ ...after.room, hand_index:2 } },
    { ...after, room:{ ...after.room, hand_index:4 } }, view({ hand_id:"h1" }, true),
    view({ revision:2 }, true), view({status:"unexpected"}, true),
  ]) assert.equal(recoverySummary(before, other), "");
  assert.equal(recoverySummary(completed(), completed()), "");
  assert.equal(recoverySummary(view(), view({}, true)), "轮到你");
  assert.equal(recoverySummary(view({}, true), view({revision:4})), "等待其他玩家行动");
});

test("同手只报实际阶段、底池与当前行动，不复述牌面、昵称或推断弃牌原因", () => {
  const before = view(), after = view({ revision:4, street:"turn", board:["Qc"], pot_total:10 }, true);
  assert.equal(recoverySummary(before, after), "已到转牌 · 底池 4 → 10 · 轮到你");
  after.hand.street = "恶意标签";
  after.hand.pot_total = "AK";
  after.action_panel.is_actor = false;
  assert.equal(recoverySummary(before, after), "");
  after.seats[0].hand_status = "folded";
  assert.equal(recoverySummary(before, after), "本手已弃牌");
  before.room.game_id = after.room.game_id = "zhajinhua";
  before.hand.round = 1;
  after.hand.round = 3;
  assert.equal(recoverySummary(before, after), "已到第 3 轮 · 本手已出局");
});

test("结算按当手真实席号取自动行动与盈亏，街次标记不算行动", () => {
  const next = completed([
    { seat:3, action:"call" }, { seat:1, action:"check" }, { street:"flop", board:["Qs"] },
    { seat:3, action:"check", automatic:true }, { seat:1, action:"fold", automatic:true },
  ]);
  assert.equal(recoverySummary(view({}, true), next), "第 3 手自动过牌，净输 5");
  next.last_review.actions.push({seat:3, action:"fold", automatic:true});
  assert.equal(recoverySummary(view({}, true), next), "第 3 手自动弃牌，净输 5");
  next.last_review.omitted = 1;
  assert.equal(recoverySummary(view(), next), "第 3 手已结算，净输 5");
  next.last_review.omitted = 0;
  next.last_review.seats[1].net = 7;
  assert.equal(recoverySummary(view({revision:null}), next), "第 3 手已结算，净赢 7");
  next.last_review.seats[1].net = 0;
  assert.equal(recoverySummary(view({revision:6}), next), "第 3 手已结算，持平");
});

test("旧手已发生的自动过牌、另一席位或别手的回放均不能解释这次断线", () => {
  const next = completed([
    { seat:3, action:"check", automatic:true }, { street:"turn" }, { seat:1, action:"bet" },
    { seat:3, action:"call" }, { seat:1, action:"check", automatic:true },
  ]);
  const before = view();
  assert.equal(recoverySummary(before, next), "第 3 手已结算，净输 5");
  next.last_review.hand_id = "h2";
  assert.equal(recoverySummary(before, next), "第 3 手已结算");
  next.last_review.hand_id = "h3";
  next.last_review.seats.pop();
  assert.equal(recoverySummary(before, next), "第 3 手已结算");
});

test("跨手仅在旧手刚结算且回放对应时显示原净额，不把旧行动当成本手建议", () => {
  const after = view({hand_id:"h4", revision:1, street:"preflop", pot_total:3}, true);
  after.room.hand_index = 4;
  after.last_review = completed().last_review;
  assert.equal(recoverySummary(view(), after), "第 3 手已结算，净输 5 · 第 4 手轮到你");
  assert.equal(recoverySummary(completed(), after), "第 4 手轮到你");
  after.last_review.hand_index = 2;
  assert.equal(recoverySummary(view(), after), "第 4 手轮到你");
});

test("跨过多手只报告确认的房间进度，不把上一份复盘的自动行动或净额套用到缺口", () => {
  const before = view();
  const after = view({hand_id:"h5", revision:1, street:"preflop", pot_total:3}, true);
  after.room.hand_index = 5;
  const review = completed([{seat:3, action:"fold", automatic:true}]).last_review;
  after.last_review = { ...review, hand_id:"h4", hand_index:4 };
  assert.equal(recoverySummary(before, after), "第 3 手 → 第 5 手轮到你");
  // 即使带着过时的第 3 手复盘，也不能拿它代替离线期间的完整经过。
  after.last_review = review;
  assert.equal(recoverySummary(before, after), "第 3 手 → 第 5 手轮到你");
  after.hand.hand_id = "h7";
  after.room.hand_index = 7;
  after.hand.status = "complete";
  after.last_review = { ...review, hand_id:"h7", hand_index:7 };
  assert.equal(recoverySummary(before, after), "第 3 手 → 第 7 手已结算");
  assert.equal(recoverySummary(completed(), after), "第 3 手 → 第 7 手已结算");
});

test("开局前或暂离期间跨过多手也能看桌上进度，不推断本人参与", () => {
  const before = view(), after = view({hand_id:"h6", round:2});
  before.room.game_id = after.room.game_id = "zhajinhua";
  after.room.hand_index = 6;
  after.seats[0].in_hand = false;
  assert.equal(recoverySummary(before, after), "第 3 手 → 第 6 手已开始");
  before.hand = null;
  before.room.hand_index = 0;
  assert.equal(recoverySummary(before, after), "开局前 → 第 6 手已开始");
  after.room.hand_index = 1;
  assert.equal(recoverySummary(before, after), "第 1 手已开始");
});
