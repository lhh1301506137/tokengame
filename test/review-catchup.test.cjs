"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { reviewCursor, recoveryWindow, recoverySummary } = require("../web/table/table-experience.js");

function view(n, active = true) {
  return {
    viewer_seat_id: "original",
    room: { room_id: "room", game_id: "holdem", hand_index: n, hand_active: active },
    hand: n ? { hand_id: "h" + n, revision: 1, status: active ? "active" : "complete" } : null,
    action_panel: { is_actor: active }
  };
}

function row(n, net = -2) {
  return { hand_index: n, hand_id: "h" + n, actions: [], omitted: 0,
    seats: [{seat_id:"other", seat:1, net:-net}, {seat_id:"original", seat:2, net}] };
}

function restored() {
  return { ...view(3), last_review:row(2, 6),
    review_window:{ after:0, first:1, through:2, reviews:[row(1), row(2, 6)] } };
}

test("本页上次收到的房间结算才推进游标，空白页、旧主机和待记账状态都不抢先", () => {
  assert.deepEqual(reviewCursor(null), {});
  assert.deepEqual(reviewCursor(view(0, true)), {});
  assert.deepEqual(reviewCursor(view(0, false)), {review_after:0});
  const pending = view(3);
  pending.hand.status = "complete";
  pending.action_panel.is_actor = false;
  assert.deepEqual(reviewCursor(pending), {review_after:2});
  assert.equal(recoverySummary(view(3), pending), "第 3 手结算中");
  const paid = { ...view(3, false), last_review: row(3) };
  assert.deepEqual(reviewCursor(paid), {review_after:3});
  assert.equal(recoverySummary(pending, paid), "第 3 手已结算，净输 2");
  delete pending.room.hand_active;
  assert.deepEqual(reviewCursor(pending), {});
});

test("一次跨两手按原席相加，保留原手发生的自动弃牌，不复述消息与昵称", () => {
  const after = restored();
  after.review_window.reviews[0].actions = [{seat:2, action:"fold", automatic:true, text:"secret"}];
  after.review_window.reviews[1].seats[1].nickname = "secret";
  assert.equal(recoverySummary(view(1), after), "第 1 手 → 第 3 手轮到你 · 第 1 手自动弃牌，净输 2 · 本席 2 手合计净赢 4");
  assert.equal(recoverySummary(view(0, false), after), "开局前 → 第 3 手轮到你 · 本席 2 手合计净赢 4");
  after.review_window.reviews[0].omitted = 1;
  assert.doesNotMatch(recoverySummary(view(1), after), /自动/);
  assert.equal(recoveryWindow(after, after), null);
});

test("房号、游戏、原席、手号、范围或顺序不符均不补发或猜输赢", () => {
  const before = view(1);
  for (const change of [
    a => a.viewer_seat_id = "other", a => a.room.room_id = "new", a => a.room.game_id = "zhajinhua",
    (a,w) => w.reviews[0].seats.pop(), (a,w) => w.reviews[0].seats[1].net = null,
    (a,w) => w.reviews[0].hand_id = "wrong", (a,w) => w.reviews[1].hand_id = "wrong",
    (a,w) => { w.first = 2; w.reviews.shift(); }, (a,w) => w.through = 3, (a,w) => w.after = 1,
    (a,w) => w.reviews.reverse(), (a,w) => w.reviews.unshift(row(0)),
    (a,w) => w.reviews.pop(), (a,w) => w.reviews.push(row(3)), (a,w) => w.reviews.unshift(row(1)),
  ]) {
    const next = restored();
    change(next, next.review_window);
    assert.equal(recoveryWindow(before, next), null, String(change));
    assert.doesNotMatch(recoverySummary(before, next), /净赢|净输|持平|未参局/);
  }
});

test("从第一手直接回到已结算的第二手，两手都需核对，不能只显示最新一手", () => {
  const after = {...restored(), ...view(2, false)};
  assert.equal(recoverySummary(view(1), after), "第 1 手 → 第 2 手已结算 · 本席 2 手合计净赢 4");
  after.hand.hand_id = "changed";
  assert.equal(recoveryWindow(view(1), after), null);
});

test("超出 12 手只核对保留范围，整段未参与不计作持平或盈利", () => {
  const next = { ...view(16), review_window:{ after:0, first:4, through:15, reviews:[] } };
  assert.equal(recoverySummary(view(1), next), "第 1 手 → 第 16 手轮到你 · 仅核对最近 12 手 · 12 手未参局");
  next.review_window.reviews = [row(5,0)];
  assert.match(recoverySummary(view(1), next), /第 5 手持平 · 11 手未参局/);
  next.review_window.reviews.push(row(10,-3));
  assert.match(recoverySummary(view(1), next), /2 手合计净输 3 · 10 手未参局/);
});

test("从已结算手重连时不重复计旧手，核对单手的本人结果", () => {
  const after = restored();
  after.review_window = {after:1, first:2, through:2, reviews:[row(2,6)]};
  assert.equal(recoverySummary(view(1,false),after), "第 1 手 → 第 3 手轮到你 · 第 2 手净赢 6");
});
