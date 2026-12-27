"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const table = fs.readFileSync(path.resolve(__dirname, "../web/table/table.js"), "utf8");
function page(bindings = {}) {
  const context = vm.createContext({ ...bindings });
  for (const name of ["tableViewportShift", "revealTableInput", "placeSeatMenu",
                      "closeOtherSeatMenu", "seatChatMenu", "scheduleTableViewport"]) {
    const start = table.indexOf("function " + name + "(");
    const end = table.indexOf("\n}", start);
    assert.ok(start >= 0 && end > start);
    vm.runInContext(table.slice(start, end + 2), context);
  }
  return context;
}

const rect = (top, bottom) => ({ top, bottom, height: bottom - top });
const node = (top, bottom) => ({
  isConnected: true, closest() { return null; }, getClientRects: () => [rect(top, bottom)],
  getBoundingClientRect: () => rect(top, bottom)
});

test("键盘高度变化按可视窗口的起点滚动，容不下整栏时只保留输入框", () => {
  const { tableViewportShift: shift } = page();
  const form = rect(160, 300), input = rect(210, 252);
  assert.equal(shift(form, input, 150, 150), 0);
  assert.equal(shift(form, input, 180, 150), -20);
  assert.equal(shift(form, input, 100, 150), 50);
  assert.equal(shift(form, input, 140, 100), 12);
  assert.equal(shift(form, input, 220, 90), -10);
  assert.equal(shift(form, input, 0, 0), 0);
});

function layout() {
  const scroll = [], focus = node(270, 300), field = node(20, 225), play = node(0, 350);
  const board = node(130, 170), hand = node(95, 134);
  const nodes = { "say-form": node(260, 335), actions: node(245, 325),
    "raise-row": node(262, 305), board: { closest: () => board } };
  nodes.actions.closest = () => play;
  play.querySelector = () => field;
  field.querySelector = () => hand;
  field.scrollTop = 24;
  const viewport = { width: 568, height: 230, offsetTop: 120, scale: 1 };
  const p = page({
    window: { visualViewport: viewport, scrollBy({ top }) { scroll.push(top); } },
    document: { activeElement: focus }, getComputedStyle: () => ({flexDirection: "column-reverse"}),
    el: id => nodes[id]
  });
  return { p, nodes, focus, field, viewport, scroll };
}

test("横屏先保住整桌，再保公牌与自己底牌，极小时只保数额行", () => {
  const { p, focus, field, viewport, scroll } = layout();
  focus.id = "actions";
  p.revealTableInput();
  assert.equal(field.scrollTop, 0);
  assert.deepEqual(scroll, [-25]);
  viewport.height = 305;
  p.revealTableInput();
  viewport.height = 350;
  p.revealTableInput();
  assert.deepEqual(scroll, [-25, -100, -120]);
  focus.id = "raise-amount";
  viewport.offsetTop = 232;
  viewport.height = 60;
  p.revealTableInput();
  assert.deepEqual(scroll, [-25, -100, -120, 13]);
});

test("聊天输入保留发送键，缩放、失效输入和桌面宽屏不抢滚动", () => {
  const { p, focus, viewport, scroll } = layout();
  focus.id = "say-text";
  viewport.offsetTop = 30;
  p.revealTableInput();
  assert.deepEqual(scroll, [75]);
  viewport.scale = 1.4;
  p.revealTableInput();
  viewport.scale = 1;
  viewport.width = 1280;
  p.revealTableInput();
  viewport.width = 390;
  focus.id = "nickname";
  p.revealTableInput();
  focus.id = "say-text";
  focus.closest = () => ({ inert: true });
  p.revealTableInput();
  focus.closest = () => null;
  focus.isConnected = false;
  p.revealTableInput();
  assert.deepEqual(scroll, [75]);
});

test("旋转与聚焦合并到同一帧，在帧内读取最新输入和打开的菜单", () => {
  const frames = [], calls = [];
  let open = "旧";
  const p = page({ tableViewportFrame: null, requestAnimationFrame: fn => frames.push(fn),
    el: () => ({ querySelector: () => open }) });
  p.placeSeatMenu = label => calls.push(label);
  p.revealTableInput = () => calls.push("输入");
  p.scheduleTableViewport();
  open = "新";
  p.scheduleTableViewport();
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(calls, ["输入", "新"]);
  p.scheduleTableViewport();
  assert.equal(frames.length, 1);
});

test("边席菜单受可视区和牌面共同约束，优先避开公牌", () => {
  const viewport = { offsetLeft: 25, offsetTop: 30, width: 435, height: 275 };
  const p = page({ window: { visualViewport: viewport } });
  const row = { offsetWidth: 180, offsetHeight: 60, style: {} };
  const field = { getClientRects: () => [{}], getBoundingClientRect: () => ({left: 12, right: 480, top: 0, bottom: 289}),
    querySelector: () => node(170, 212) };
  const trigger = { left: 40, top: 100, bottom: 130, width: 30 };
  const menu = { isConnected: true, open: true, getBoundingClientRect: () => trigger,
    querySelector: () => row, closest: () => field };
  p.placeSeatMenu(menu);
  assert.deepEqual(row.style, { left: "-15px", top: "-64px" });
  Object.assign(trigger, {left: 419, top: 245, bottom: 275});
  p.placeSeatMenu(menu);
  assert.deepEqual(row.style, { left: "-139px", top: "-64px" });
  Object.assign(trigger, {left: 190, top: 50, bottom: 80});
  p.placeSeatMenu(menu);
  assert.deepEqual(row.style, { left: "-75px", top: "34px" });
  menu.isConnected = false;
  trigger.left = 30;
  p.placeSeatMenu(menu);
  assert.equal(row.style.left, "-75px");
});

test("桌面无盒容器以实际牌面定位，左侧菜单不会落到平台导航栏", () => {
  const p = page({ window: { innerWidth: 1280, innerHeight: 980 } });
  const row = { offsetWidth: 152, offsetHeight: 155, style: {} };
  const stage = { getBoundingClientRect: () => ({left: 310, right: 995, top: 121, bottom: 693}) };
  const field = { getClientRects: () => [], getBoundingClientRect: () => ({left:0,right:0,top:0,bottom:0}),
    querySelector: () => node(382, 475) };
  const menu = { isConnected: true, open: true,
    getBoundingClientRect: () => ({left: 335, top: 380, bottom: 409, width: 29}),
    querySelector: () => row, closest: selector => selector === ".table-stage" ? stage : field };
  p.placeSeatMenu(menu);
  assert.deepEqual(row.style, { left: "-25px", top: "33px" });
});

test("菜单仅在外部点击或 Esc 时收起，整席隐藏后标题和读屏名都不显示昵称", () => {
  const element = () => ({
    setAttribute(key, value) { this[key] = value; }, append(...items) { this.children = items; },
    addEventListener(event, listener) { this[event] = listener; },
    focus() { this.focused = true; }, contains(child) { return this.children.includes(child); }
  });
  let menu;
  const p = page({ document: { createElement: element }, el: () => ({ querySelector: () => menu }),
    playerName: () => "长昵称玩家", hideButton: () => element() });
  for (const hidden of [true, false]) {
    menu = p.seatChatMenu({ seat_index: 2, locally_hidden: { seat: hidden } });
    const [summary, row] = menu.children;
    const caption = hidden ? "第 3 席" : "第 3 席 · 长昵称玩家";
    assert.equal(summary["aria-label"], caption + " 发言设置");
    assert.equal(row.children.at(-1).textContent, caption);
    menu.open = true;
    p.closeOtherSeatMenu({ target: row });
    assert.ok(menu.open);
    p.closeOtherSeatMenu({ target: element() });
    assert.equal(menu.open, false);
    menu.open = true;
    let stopped = false;
    menu.keydown({ key: "Escape", preventDefault() {}, stopPropagation() { stopped = true; } });
    assert.ok(stopped && summary.focused && !menu.open);
  }
});
