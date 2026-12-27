"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { readiness, seatReadiness } = require("../web/table/room-tools.js");
const table = fs.readFileSync(path.resolve(__dirname, "../web/table/table.js"), "utf8");

function seat(index, state = "SEATED") {
  return { seat_index: index, seat_id: "s" + index, is_viewer: index === 0, connected: true,
    state, stack: 200, ai: { mode: "OFF" }, ...(index === 0 ? { participation_version: "0.0.0" } : {}) };
}
function room(...seats) {
  return { seats, hand: null, room: { hand_index: 0, hand_active: false, start_decision: {
    reason: "awaiting_ready", ready_count: 0, min_participants: 2 } }, action_panel: {} };
}

test("独坐只给有邀请的房主复制提示，本人未准备时明确下一步", () => {
  const v = room(seat(0));
  assert.equal(readiness(v).total, 2);
  assert.equal(readiness(v).hint, "等待好友入座");
  assert.match(readiness(v, true).hint, /复制邀请/);
  v.seats.push(seat(3));
  assert.match(readiness(v).next, /我准备好了/);
  assert.equal(seatReadiness(v.seats[0], v), "待准备");
  v.seats[0].state = "READY";
  v.room.start_decision.ready_count = 1;
  assert.equal(readiness(v).next, "等第 4 席准备");
  assert.equal(seatReadiness(v.seats[0], v), "已准备");
});

test("不点名隐藏席位，明确应等谁重连、回桌或补筹", () => {
  const b = { ...seat(2, "SIT_OUT"), connected: false, locally_hidden: { seat: true },
    player_id: "SECRETA", player_identity: { nickname: "SECRETB" } };
  const v = room(seat(0, "READY"), b);
  v.room.start_decision.ready_count = 1;
  assert.equal(readiness(v).next, "等第 3 席重连");
  assert.equal(seatReadiness(b, v), "");
  b.connected = true;
  assert.equal(readiness(v).next, "等第 3 席回桌");
  assert.equal(seatReadiness(b, v), "已暂离");
  b.stack = 0;
  assert.equal(readiness(v).next, "等第 3 席补筹");
  assert.equal(seatReadiness(b, v), "待补筹");
  assert.doesNotMatch(JSON.stringify(readiness(v)), /SECRET/);
});

test("第三席未准备会旁观，倒计时只取权威相对时间，临界帧也不冒称全员就绪", () => {
  const v = room(seat(0), seat(1, "READY"), seat(2, "READY"));
  v.room.start_decision = { reason: "ready_countdown", starts_at: 1, remaining_ms: 1001, ready_count: 2 };
  assert.equal(readiness(v).seconds, 2);
  assert.equal(readiness(v).hint, "2 秒后发牌 · 未准备将旁观");
  assert.match(readiness(v).next, /旁观/);
  v.room.start_decision = { reason: "ready_countdown_elapsed", roster_count: 2 };
  assert.equal(readiness(v).count, 2);
  assert.equal(readiness(v).seconds, null);
  v.seats[0].state = "READY";
  v.seats[1].state = "SEATED";
  assert.match(readiness(v).hint, /已准备者入局/);
  v.room.start_decision.roster_count++;
  assert.match(readiness(v).hint, /全员就绪/);
});

test("结算后按可续局人数提示，不能把 ACTIVE 当成未准备，也不沿用本手名单", () => {
  const v = room(seat(0, "ACTIVE"), seat(1, "SIT_OUT"));
  v.hand = { status: "complete" };
  v.seats[0].in_hand = v.seats[1].in_hand = true;
  v.room.hand_index = 3;
  v.room.start_decision = { reason: "insufficient_participants", roster_count: 1, ready_count: 0 };
  assert.equal(readiness(v).count, 1);
  assert.equal(readiness(v).first, false);
  assert.equal(readiness(v).next, "等第 2 席回桌");
  v.room.start_decision = { reason: "inter_hand_display", remaining_ms: 42 };
  assert.equal(readiness(v).next, "下一手自动开始");
  v.seats[0].state = "SIT_OUT";
  assert.match(readiness(v).next, /回到牌桌/);
  v.seats[0].stack = 0;
  assert.match(readiness(v).next, /筹码用完/);
});

test("手内重连、排定暂离和全下不会误显示为旁观或补筹", () => {
  const me = { ...seat(0, "ACTIVE"), in_hand: true, stack: 0 };
  const v = room(me, seat(1, "ACTIVE"));
  v.room.hand_active = true;
  v.hand = { status: "active" };
  assert.equal(readiness(v), null);
  assert.equal(seatReadiness(me, v), "");
  me.state = "SEATED";
  assert.equal(seatReadiness(me, v), "下手待准备");
  me.state = "READY";
  assert.equal(seatReadiness(me, v), "下手已准备");
  me.sit_out_after_hand = true;
  assert.equal(seatReadiness(me, v), "");
  me.sit_out_after_hand = false;
  me.leave_requested = true;
  assert.equal(seatReadiness(me, v), "");
});

function page() {
  const me = seat(0), view = room(me, seat(1));
  const nodes = new Map();
  const p = vm.createContext({
    me, view, state: { view, sessionToken: "one", connectionId: "c1", seatId: me.seat_id },
    AbortSignal, playerPanel: null, refillNotice: null, refillRequest: null, seatDeparture: null,
    MESSAGES: {}, renderLinkControls() {}, sends: [], reads: 0,
    clearError() {}, showError(_, error) { throw error; },
    el(id) {
      if (!nodes.has(id)) nodes.set(id, { dataset: {}, setAttribute() {}, addEventListener(_, fn) { this.run = fn; } });
      return nodes.get(id);
    },
    act(command, params, options) {
      return new Promise((resolve, reject) => p.sends.push({ command, params: { ...params }, options, resolve, reject }));
    },
    refresh() { p.reads++; },
  });
  for (const fn of ["refillStatus", "setFundsHint", "renderSeatControls", "wireControl", "changeParticipation"]) {
    const start = table.indexOf((fn === "changeParticipation" ? "async " : "") + "function " + fn + "(");
    assert.ok(start >= 0);
    vm.runInContext(table.slice(start, table.indexOf("\n}", start) + 2), p);
  }
  p.renderSeatControls(view);
  return p;
}

test("中途重连后「准备下一手」只改变续局状态，本手仍可正常行动", async () => {
  const p = page();
  p.view.hand = {status:"active"};
  Object.assign(p.me, {in_hand:true, state:"SEATED"});
  p.renderSeatControls(p.view);
  const button = p.el("ready-toggle");
  assert.equal(button.textContent, "准备下一手");
  assert.equal(button.disabled, false);
  const action = p.changeParticipation(true);
  assert.equal(p.sends.length, 1);
  const request = p.sends[0];
  assert.equal(request.command, "seat.ready");
  assert.equal(request.params.ready, true);
  p.me.state = "READY";
  request.resolve();
  await action;
  assert.equal(button.textContent, "撤回准备");
  assert.equal(p.me.in_hand, true);
  p.me.state = "SEATED";
  p.view.hand.status = "complete";
  p.renderSeatControls(p.view);
  assert.equal(button.textContent, "我准备好了");
});

test("准备与暂离互斥直到回读结束，轮询不会解锁，响应丢失不重发", async () => {
  const p = page();
  const running = p.changeParticipation(true);
  p.renderSeatControls(p.view);
  assert.equal(p.el("ready-toggle").disabled, true);
  assert.equal(p.el("sitout-toggle").disabled, true);
  assert.equal(p.el("refill-test-chips").disabled, true);
  await p.changeParticipation(false);
  assert.equal(p.sends.length, 1);
  const request = p.sends[0];
  assert.equal(request.command, "seat.ready");
  assert.deepEqual(request.params, { ready: true, expected_participation: "0.0.0" });
  assert.ok(request.options.signal instanceof AbortSignal);
  const read = Promise.withResolvers();
  p.refresh = () => { p.reads++; return read.promise; };
  request.reject(new Error("lost"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.reads, 1);
  assert.equal(p.el("sitout-toggle").disabled, true);
  read.resolve();
  await running;
  assert.equal(p.sends.length, 1);
  assert.match(p.el("seat-change-error").textContent, /未确认/);
  assert.equal(p.el("sitout-toggle").disabled, false);
  p.me.participation_version = "1.1.2";
  p.renderSeatControls(p.view);
  assert.equal(p.el("seat-change-error").hidden, true);
});

test("离桌、掉线和陈旧按钮不发送，亮牌同样受同步状态保护", async () => {
  const p = page();
  p.el("ready-toggle").inert = true;
  await p.changeParticipation(true);
  p.el("ready-toggle").inert = false;
  p.state.disconnected = true;
  await p.changeParticipation(false);
  p.state.disconnected = false;
  p.seatDeparture = {};
  await p.changeParticipation(true);
  p.seatDeparture = null;
  p.refillRequest = {};
  await p.changeParticipation(false);
  let reveals = 0;
  p.view.action_panel.can_reveal = true;
  p.renderSeatControls(p.view);
  p.wireControl("reveal-btn", () => { reveals++; });
  assert.equal(p.el("reveal-btn").hidden, false);
  p.el("reveal-btn").inert = true;
  await p.el("reveal-btn").run();
  assert.equal(reveals, 0);
  assert.equal(p.sends.length, 0);
  p.el("reveal-btn").inert = false;
  await p.el("reveal-btn").run();
  assert.equal(reveals, 1);
});

test("重连后按手内名单区分暂离和预约，取消已排定暂离发送明确准备", async () => {
  const p = page();
  p.view.room.hand_active = true;
  p.me.in_hand = false;
  p.renderSeatControls(p.view);
  assert.equal(p.el("sitout-toggle").textContent, "暂离");
  p.me.in_hand = true;
  p.renderSeatControls(p.view);
  assert.equal(p.el("sitout-toggle").textContent, "本手后暂离");
  p.me.state = "READY";
  p.me.sit_out_after_hand = true;
  p.renderSeatControls(p.view);
  assert.equal(p.el("ready-toggle").textContent, "取消暂离");
  const running = p.changeParticipation(true);
  assert.equal(p.sends[0].params.ready, true);
  p.sends[0].resolve();
  await running;
});

test("换手导致的明确拒绝要告知玩家，回读后不替玩家再试", async () => {
  const p = page();
  p.MESSAGES.seat_participation_changed = "牌局已变化";
  const request = p.changeParticipation(false);
  p.state.view = room({ ...p.me, participation_version: "1.1.1" }, seat(1));
  p.sends[0].reject({ code: "seat_participation_changed" });
  await request;
  assert.equal(p.el("seat-change-error").textContent, "牌局已变化");
  assert.equal(p.sends.length, 1);
  assert.equal(p.reads, 1);
});

test("不同连接的迟到错误不刷新、不污染新席，换手后旧错误不残留", async () => {
  const p = page();
  const first = p.changeParticipation(false);
  assert.equal(p.sends[0].command, "seat.sit_out_after_hand");
  assert.deepEqual(p.sends[0].params, { expected_participation: "0.0.0" });
  p.state.connectionId = "c2";
  p.state.seatChange = null;
  p.renderSeatControls(p.view);
  const next = p.changeParticipation(true);
  p.sends[0].reject(new Error("late"));
  await first;
  assert.equal(p.reads, 0);
  assert.equal(p.el("ready-toggle").disabled, true);
  assert.equal(p.el("seat-change-error").hidden, true);
  p.state.view = room({ ...p.me, participation_version: "1.1.3" }, seat(1));
  p.sends[1].reject(new Error("late"));
  await next;
  assert.equal(p.reads, 1);
  assert.equal(p.el("seat-change-error").hidden, true);
  assert.equal(p.el("ready-toggle").disabled, false);
});
