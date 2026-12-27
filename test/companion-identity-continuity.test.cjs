"use strict";

// 前端真实事件处理和队列，配以内存页面、时钟和手动完成的响应。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");
const source = file => fs.readFileSync(path.resolve(__dirname, "../web/table", file), "utf8");
const table = source("table.js");
const panel = source("player-panel.mjs");
const flush = () => new Promise(resolve => setImmediate(resolve));
const profile = (balance, partners = [], id = "owner") => ({
  player: { id, nickname: "青梅", avatar: "青", balance, table_chips: 200, buy_in: 200, partners, played: 0 }
});

function page() {
  const nodes = new Map(), calls = [];
  const element = () => ({
    value: "", textContent: "", dataset: {}, isConnected: true,
    addEventListener(name, handler) { this[name] = handler; },
    setAttribute(name, value) { this[name] = value; },
    replaceChildren(...items) { this.children = items; }
  });
  const get = id => {
    if (id === "entry-wallet-template") return null;
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  function request(route, data, options) {
    const result = Promise.withResolvers();
    calls.push({ route, data, signal: options?.signal, ...result });
    return result.promise;
  }
  const p = vm.createContext({
    document: { getElementById: get, createElement: element }, now: 1000,
    AbortSignal: { timeout: ms => ({ ms }) }, seatDeparture: null, seatLinkChange: null,
    state: { sessionToken: "session", seatId: "a", connectionId: "original", polling: 1 },
    act: request, refreshed: 0, refresh() { p.refreshed++; }, tableShield: null,
    showError(target, error) { target.textContent = error.message; }
  });
  vm.runInContext(panel.replace(/^export /gm, "") +
    '\nlocalRecord = async name => name === "key" ? "mock" : undefined; Date.now = () => now;', p);
  p.player = p.createPlayerPanel({ post: request, changed() {}, errorText: error => error.message });
  vm.runInContext(table.slice(table.indexOf("const pendingVisibility ="), table.indexOf("function hideButton(")), p);
  for (const name of ["hideButton", "playerName", "paintHole", "stopPolling"]) {
    const start = table.indexOf("function " + name + "(");
    assert.ok(start >= 0);
    const end = name === "playerName" ? table.indexOf("\n", start) : table.indexOf("\n}", start) + 2;
    vm.runInContext(table.slice(start, end), p);
  }
  return Object.assign(p, { calls, get });
}

test("隐藏整席后，底牌朗读不泄露昵称，取消隐藏后恢复", () => {
  const p = page(), hole = p.get("hole");
  const seat = { seat_index: 2, player_identity: { nickname: "春雨" }, locally_hidden: { seat: true } };
  p.paintHole(hole, seat, {});
  assert.equal(hole["aria-label"], "第 3 席的底牌");
  seat.locally_hidden.seat = false;
  p.paintHole(hole, seat, {});
  assert.equal(hole["aria-label"], "春雨的底牌");
  p.paintHole(hole, { ...seat, is_viewer: true }, {});
  assert.equal(hole["aria-label"], "你的底牌");
});

test("本席隐藏操作有时限，重复点击只提交一次，失败可再试", async () => {
  const p = page(), button = p.hideButton("隐藏 AI", "显示 AI", "ai", "rival", false);
  const first = button.click();
  const repeated = button.click();
  assert.equal(p.calls.length, 1);
  await repeated;
  assert.equal(p.calls[0].route, "ai.hide_local");
  assert.equal(p.calls[0].signal.ms, 10_000);
  assert.deepEqual({ ...p.calls[0].data }, { target: "ai", target_id: "rival", hidden: true });
  p.calls[0].reject(new Error("未确认"));
  await first;
  assert.equal(p.get("global-error").textContent, "未确认");
  assert.equal(button.disabled, false);
  const retry = button.click();
  p.calls[1].resolve({});
  await retry;
  assert.equal(p.refreshed, 1);
});

test("发言重绘和离桌恢复入口继承在途状态，仍在原目标上显示失败并允许手动重试", async () => {
  for (const hidden of [false, true]) {
    const p = page();
    const paint = () => p.hideButton("隐藏 AI", "恢复搭档", "ai", "rival", hidden);
    const first = paint();
    const pending = first.click();
    first.isConnected = false;
    const replacement = paint();
    assert.equal(replacement.disabled, true);
    const repeated = replacement.click();
    assert.equal(p.calls.length, 1);
    await repeated;
    assert.equal(p.calls[0].data.hidden, !hidden);
    p.calls[0].reject(new Error("仍未确认"));
    await pending;
    assert.equal(p.get("global-error").textContent, "仍未确认");
    assert.equal(replacement.disabled, false);
    const retry = replacement.click();
    assert.equal(p.calls.length, 2);
    p.calls[1].resolve({});
    await retry;
    assert.equal(p.refreshed, 1);
  }
});

test("同一请求只锁同类型同目标，等待重读时也不重复提交，独立的新错误优先", async () => {
  const p = page(), refresh = Promise.withResolvers();
  p.refresh = () => refresh.promise;
  const make = (type, id) => p.hideButton("隐藏", "恢复", type, id, false);
  const first = make("ai", "x"), duplicate = make("ai", "x");
  const one = first.click();
  // 如果去重失效，第二次请求不会由测试自动完成。先核对请求数，避免等不到失败。
  const repeated = duplicate.click();
  assert.equal(p.calls.length, 1);
  await repeated;
  const two = make("seat", "x").click();
  const three = make("ai", "y").click();
  assert.deepEqual(p.calls.map(c => [c.data.target, c.data.target_id]), [["ai","x"], ["seat","x"], ["ai","y"]]);
  p.calls[0].resolve({});
  await flush();
  const repaint = make("ai", "x");
  assert.equal(repaint.disabled, true);
  const again = repaint.click();
  assert.equal(p.calls.length, 3);
  await again;
  p.calls[2].reject(new Error("新提示"));
  await three;
  p.calls[1].reject(new Error("旧提示"));
  await two;
  assert.equal(p.get("global-error").textContent, "新提示");
  refresh.resolve();
  await one;
  assert.equal(duplicate.disabled, false);
  assert.equal(repaint.disabled, false);
});

test("权威先确认后可立即反向操作，旧回执不报错、不重读、不解开新锁", async () => {
  for (const fail of [true, false]) {
    const p = page();
    const first = p.hideButton("隐藏", "恢复", "seat", "x", false);
    const pending = first.click();
    first.isConnected = false;
    const opposite = p.hideButton("隐藏", "恢复", "seat", "x", true);
    const next = opposite.click();
    assert.deepEqual(p.calls.map(c => c.data.hidden), [true, false]);
    if (fail) p.calls[0].reject(new Error("旧请求超时"));
    else p.calls[0].resolve({});
    await pending;
    assert.equal(p.refreshed, 0);
    assert.equal(p.get("global-error").textContent, "");
    assert.equal(opposite.disabled, true);
    p.calls[1].resolve({});
    await next;
    assert.equal(opposite.disabled, false);
    assert.equal(p.refreshed, 1);
  }
});

test("目标离开且没有同操作可重试时不把旧失败报给补位玩家", async () => {
  const p = page();
  const old = p.hideButton("隐藏", "恢复", "ai", "old", false);
  const pending = old.click();
  old.isConnected = false;
  const replacement = p.hideButton("隐藏", "恢复", "ai", "replacement", false);
  assert.ok(!replacement.disabled);
  p.calls[0].reject(new Error("旧席超时"));
  await pending;
  assert.equal(p.get("global-error").textContent, "");
});

test("原座重连或切换会话后同目标可再次使用，旧请求完成不能释放新锁", async () => {
  for (const change of [p => { p.state.polling++; }, p => { p.state.sessionToken = "new"; }]) {
    const p = page();
    const paint = () => p.hideButton("隐藏", "恢复", "player", "x", false);
    const old = paint(), pending = old.click();
    p.state.disconnected = true;
    await old.click();
    change(p);
    p.state.disconnected = false;
    const live = paint(), next = live.click();
    assert.equal(p.calls.length, 2);
    p.calls[0].reject(new Error("旧连接"));
    await pending;
    assert.equal(p.get("global-error").textContent, "");
    assert.equal(live.disabled, true);
    p.calls[1].resolve({});
    await next;
    assert.equal(live.disabled, false);
    assert.equal(p.refreshed, 1);
  }
  // 原座完全相同、控件被复用且提示为空时，也不能把旧错误写到新连接。
  const p = page(), reused = p.hideButton("隐藏", "恢复", "ai", "x", false);
  const old = reused.click();
  p.state.polling++;
  p.calls[0].reject(new Error("旧请求超时"));
  await old;
  assert.equal(p.get("global-error").textContent, "");
  assert.equal(reused.disabled, false);
  const retry = reused.click();
  assert.equal(p.calls.length, 2);
  p.calls[1].resolve({});
  await retry;
  assert.equal(p.refreshed, 1);
});

test("原座复用同一个按钮时，停止轮询立即解除旧请求的锁，新请求独立收尾", async () => {
  const p = page(), button = p.hideButton("隐藏", "恢复", "ai", "x", false);
  p.clearInterval = () => {};
  p.state.pollRequests = new Map();
  const old = button.click();
  assert.equal(button.disabled, true);
  p.stopPolling();
  assert.equal(button.disabled, false);
  p.state.pollingStopped = false;
  p.state.polling = 2;
  const current = button.click();
  assert.equal(p.calls.length, 2);
  p.calls[0].reject(new Error("旧请求超时"));
  await old;
  assert.equal(button.disabled, true);
  assert.equal(p.get("global-error").textContent, "");
  p.calls[1].resolve({});
  await current;
  assert.equal(button.disabled, false);
  assert.equal(p.refreshed, 1);
});

test("离桌、换席或恢复原座后，旧隐藏回执不能刷新新画面或写入旧错误", async () => {
  for (const change of [
    p => { p.state.sessionToken = "new"; },
    p => { p.state.seatId = "b"; },
    p => { p.state.connectionId = "resumed"; },
    p => { p.state.polling++; },
    p => { p.seatDeparture = {}; },
    p => { p.seatLinkChange = {}; },
    p => { p.state.disconnected = true; }
  ]) for (const failure of [false, true]) {
    const p = page(), button = p.hideButton("隐藏", "恢复", "seat", "old", true);
    const pending = button.click();
    change(p);
    p.get("global-error").textContent = "当前提示";
    if (failure) p.calls[0].reject(new Error("旧桌未确认"));
    else p.calls[0].resolve({});
    await pending;
    assert.equal(p.get("global-error").textContent, "当前提示");
    assert.equal(p.refreshed, 0);
  }
});

test("旧席失败不覆盖新反馈，新席即使只报告一次型号也按顺序提交", async () => {
  const p = page(), partner = p.player.recordPartner;
  const pending = partner("a", "codex", "m", () => p.state.seatId === "a");
  await flush();
  p.state.seatId = "b";
  const fresh = partner("b", "codex", "m");
  await partner("b", "codex", "m");
  assert.equal(p.calls.length, 1);
  p.calls[0].reject(new Error("旧席已离桌"));
  await pending;
  await flush();
  assert.equal(p.get("player-feedback").textContent, "");
  assert.deepEqual(p.calls.map(c => c.data.seat_id), ["a", "b"]);
  p.calls[1].resolve(profile(800));
  await fresh;
  await partner("b", "codex", "m");
  assert.equal(p.calls.length, 2);
  assert.match(table, /recordPartner\(state\.seatId,[^;]*binding === agentSeatBinding && !seatDeparture/);
});

test("失败冷却仅属于该席、宿主和型号，同一席的新提示也不能被旧失败覆盖", async () => {
  const p = page(), partner = p.player.recordPartner, feedback = p.get("player-feedback");
  const first = partner("a", "codex", "m");
  await flush();
  feedback.textContent = "资料已更新";
  p.calls[0].reject(new Error("暂不可用"));
  await first;
  assert.equal(feedback.textContent, "资料已更新");
  await partner("a", "codex", "m");
  assert.equal(p.calls.length, 1);
  for (const args of [["b", "codex", "m"], ["a", "claude_code", "m"], ["a", "codex", "n"]]) {
    const pending = partner(...args);
    await flush();
    const { data, resolve } = p.calls.at(-1);
    assert.deepEqual([data.seat_id, data.host, data.model], args);
    resolve(profile(800));
    await pending;
  }
  p.now += 30_000;
  const retry = partner("a", "codex", "m");
  await flush();
  assert.equal(p.calls.length, 5);
  p.calls.at(-1).reject(new Error("当前型号未记录"));
  await retry;
  assert.equal(feedback.textContent, "当前型号未记录");
});

test("只有型号回执时不凭旧席推断钱包余额和玩家身份", async () => {
  const p = page();
  const pending = p.player.recordPartner("a", "codex", "m", () => false);
  await flush();
  p.calls[0].resolve(profile(800));
  await pending;
  assert.equal(p.player.player, undefined);
  assert.equal(p.get("player-balance").textContent, "");
});

test("旧席已提交的真实上桌统计照收，只更新同一玩家的型号列表", async () => {
  const p = page();
  const read = p.player.read();
  await flush();
  p.calls[0].resolve(profile(810));
  await read;
  const known = [{ host: "codex", model: "m", seats: 1 }];
  for (const [seat, response] of [["a", profile(800, known)], ["b", profile(700, [], "other")]]) {
    const write = p.player.recordPartner(seat, "codex", "m", () => false);
    await flush();
    assert.equal(p.calls.at(-1).route, "/api/player/partner");
    p.calls.at(-1).resolve(response);
    await write;
    assert.equal(p.player.player.id, "owner");
    assert.equal(p.get("player-balance").textContent, "810");
    assert.deepEqual(p.player.player.partners, known);
    assert.equal(p.get("player-partners").children[0].textContent, "Codex · m · 1 席");
  }
});
