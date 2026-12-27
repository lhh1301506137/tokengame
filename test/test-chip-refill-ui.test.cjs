"use strict";

// 在受控的异步时序里运行页面的实际函数。完整页面另由 seat-continuity-browser 校验。
const vm = require("node:vm");

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "web/table/index.html"), "utf8");
const client = fs.readFileSync(path.join(root, "web/table/table.js"), "utf8");

test("牌桌把补测试筹码做成独立按钮，并只服从权威投影资格", () => {
  assert.match(html, /id="refill-test-chips"/);
  assert.match(client, /const canRefill = me\.test_chip_refill_available === true;/);
  assert.match(client, /readyBtn\.disabled = me\.leave_requested === true \|\| canRefill \|\| \(me\.state === "ACTIVE" && !me\.sit_out_after_hand\);/);
  assert.match(client, /refillBtn\.hidden = !canRefill;/);
});

function page() {
  const nodes = new Map();
  const me = { seat_id: "s", is_viewer: true, player_id: "p", player_identity: {}, state: "SIT_OUT",
    stack: 0, ai: { mode: "OFF" }, test_chip_refill_available: true, test_chip_refill_amount: 200 };
  const view = { seats: [me], room: { hand_index: 3 }, action_panel: {} };
  const ctx = vm.createContext({
    me, view, AbortSignal, MESSAGES: {}, commands: [], reads: [], refreshes: 0,
    state: { view, sessionToken: "first", seatId: "s" },
    playerPanel: { player: { id: "p", table_chips: 0, balance: 800 } },
    refillRequest: null, refillNotice: null, seatDeparture: null, seatLinkChange: null, cashOutNotice: null,
    el(id) {
      if (!nodes.has(id)) nodes.set(id, { dataset: {}, setAttribute() {} });
      return nodes.get(id);
    },
    act(command, params) {
      ctx.commands.push([command, params.expected_hand_index]);
      return new Promise((resolve, reject) => Object.assign(ctx, { resolve, reject }));
    },
    async refresh() { ctx.refreshes++; },
    reloadPlayer(fresh) { ctx.reads.push(fresh); },
  });
  for (const name of ["refillStatus", "setFundsHint", "renderLinkControls", "renderSeatControls", "refillSeat", "displayCashOut"]) {
    const start = client.indexOf((name === "refillSeat" ? "async " : "") + "function " + name + "(");
    assert.ok(start >= 0, name);
    vm.runInContext(client.slice(start, client.indexOf("\n}", start) + 2), ctx);
  }
  ctx.renderSeatControls(view);
  return ctx;
}

test("补筹只发一条带手号的真人命令，刷新不会解锁，到账后等本人回桌", async () => {
  assert.match(client, /el\("refill-test-chips"\)\.addEventListener\("click", refillSeat\)/);
  const p = page();
  const hint = p.el("seat-funds-hint");
  assert.match(hint.textContent, /800 → 600/);
  assert.ok(p.el("ready-toggle").hidden);
  const sent = p.refillSeat();
  p.renderSeatControls(p.view);
  assert.ok(p.el("refill-test-chips").disabled);
  await p.refillSeat();
  Object.assign(p.me, { stack: 200, test_chip_refill_available: false });
  p.renderSeatControls(p.view);
  assert.ok(p.el("ready-toggle").disabled);
  p.resolve({ result: { refilled: { seat_id: "s", stack: 200, state: "SIT_OUT" } } });
  await sent;
  assert.deepEqual(p.commands, [["seat.refill_test_chips", 3]]);
  assert.deepEqual(p.reads, [true]);
  assert.match(hint.textContent, /已买入 200.*回到牌桌/);
  assert.equal(p.el("ready-toggle").disabled, false);
  p.view.room.hand_index++;
  p.renderSeatControls(p.view);
  assert.ok(hint.hidden);
});

test("回执丢失或不属于本人时只查状态，换会话后迟到的回应不能解锁新会话", async () => {
  for (const lost of [true, false]) {
    const p = page();
    const sent = p.refillSeat();
    if (lost) p.reject(new Error("network"));
    else p.resolve({ result: { refilled: { seat_id: "other", stack: 200, state: "SIT_OUT" } } });
    await sent;
    assert.equal(p.refreshes, 1);
    assert.equal(p.commands.length, 1);
    assert.match(p.el("seat-funds-hint").textContent, /没收到有效买入回执/);
  }
  const p = page();
  const old = p.refillSeat();
  p.state.sessionToken = "new";
  p.refillRequest = { seat: "s", hand: 5 };
  p.resolve({ result: { refilled: { seat_id: "s", stack: 200, state: "SIT_OUT" } } });
  await old;
  assert.equal(p.refillNotice, null);
  assert.equal(p.refillRequest.hand, 5);
  assert.equal(p.refreshes, 0);
  assert.deepEqual(p.reads, []);
});

test("本人余额不足提示离桌补足，不显示其他身份的余额", async () => {
  const p = page();
  const hint = p.el("seat-funds-hint");
  p.playerPanel.player.balance = 117;
  p.renderSeatControls(p.view);
  assert.match(hint.textContent, /117.*不足 200.*离桌/);
  await p.refillSeat();
  assert.equal(p.commands.length, 0);
  p.playerPanel.player.id = "someone";
  p.renderSeatControls(p.view);
  assert.doesNotMatch(hint.textContent, /117/);
  p.me.test_chip_refill_available = false;
  p.renderSeatControls(p.view);
  assert.match(hint.textContent, /本手结束后/);
  assert.ok(p.el("refill-test-chips").hidden);
});

test("手内离桌等待本人钱包同步，不把待退或他人余额说成到账，退回零有回执", () => {
  const p = page(), line = p.el("cash-out-status");
  const pending = { owner: "p", state: "pending", amount: 777 };
  for (const player of [null, { id: "other", balance: 540, table_chips: null }, p.playerPanel.player]) {
    p.displayCashOut(pending, player);
    assert.equal(line.dataset.pending, "true");
    assert.doesNotMatch(line.textContent, /\d|已退回|已结算/);
  }
  const synced = { id: "p", balance: 800, table_chips: null };
  p.displayCashOut(pending, synced);
  assert.match(line.textContent, /本手已结算 · 钱包余额 800/);
  p.displayCashOut({ owner: "p", state: "returned", amount: 0 }, synced);
  assert.match(line.textContent, /已退回 0 测试筹码 · 钱包余额 800/);
});
