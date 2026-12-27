"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const source = fs.readFileSync(path.resolve(__dirname, "../web/table/table.js"), "utf8");

function setup(offline) {
  const handlers = {}, nodes = {}, requests = [], updates = [];
  const state = { disconnected: offline, sessionToken: "one", connectionId: "tab", seatId: "s", view: null };
  const ctx = vm.createContext({
    state, requests, updates, AbortSignal, seatLinkChange: null, seatDeparture: null,
    TERMINAL_SESSION_CODES: ["expired"], explain: e => e.message,
    el: id => nodes[id] ??= { addEventListener: (_, f) => { handlers[id] = f; } },
    stopPolling: () => updates.push("stop"), startPolling: () => updates.push("start"),
    returnToEntry: () => updates.push("exit"), showError: () => updates.push("error"),
    setConnState: kind => updates.push(kind),
    post: (route, body, options) => new Promise((resolve, reject) => requests.push({ route, body, options, resolve, reject })),
  });
  const start = source.indexOf("function renderLinkControls()");
  const end = source.indexOf("\n});", source.indexOf('el("simulate-reconnect").addEventListener', start));
  assert.ok(start > 0 && end > start);
  vm.runInContext(source.slice(start, end + 4), ctx);
  ctx.renderLinkControls();
  ctx.click = () => handlers[offline ? "simulate-reconnect" : "simulate-disconnect"]();
  return ctx;
}

for (const offline of [true, false]) {
  const label = offline ? "手动重连" : "手动断开";
  test(label + "同页共用原连接且状态刷新不会重复发起", async () => {
    const p = setup(offline);
    const work = p.click();
    p.renderLinkControls();
    assert.ok(p.el("simulate-reconnect").disabled && p.el("simulate-disconnect").disabled);
    await p.click();
    assert.equal(p.requests.length, 1);
    const r = p.requests[0];
    assert.equal(r.body.connection_id, "tab");
    assert.ok(r.options.signal instanceof AbortSignal);
    r.resolve({ connection_id: "tab", seat_id: "s", session_token: "one" });
    await work;
    assert.equal(p.state.disconnected, !offline);
    assert.equal(p.seatLinkChange, null);
    assert.equal(p.el("simulate-reconnect").disabled, offline);
    assert.deepEqual(p.updates, offline ? ["syncing", "start"] : ["stop", "syncing", "offline"]);
  });
  test(label + "被新席替换后迟到的成功或失效回执无权修改页面和按钮", async () => {
    for (const stale of ["sessionToken", "connectionId", "seatId", "ticket"]) {
      for (const failure of [false, true]) {
        const p = setup(offline);
        const work = p.click(), receipt = p.requests[0];
        if (stale === "ticket") p.seatLinkChange = { seat: "another" };
        else p.state[stale] = "another";
        const current = p.seatLinkChange;
        p.updates.length = 0;
        if (failure) receipt.reject(Object.assign(new Error(), { code: "expired" }));
        else receipt.resolve({ connection_id: "tab", seat_id: "s", session_token: "one" });
        await work;
        assert.equal(p.seatLinkChange, current);
        assert.equal(p.state.disconnected, offline);
        assert.deepEqual(p.updates, []);
      }
    }
  });
  test(label + "遇到超时不自动重发，离桌中暂停操作", async () => {
    const p = setup(offline);
    p.seatDeparture = {};
    await p.click();
    assert.equal(p.requests.length, 0);
    p.seatDeparture = null;
    const work = p.click();
    p.requests[0].reject(new Error("timeout"));
    await work;
    assert.equal(p.requests.length, 1);
    assert.equal(p.state.disconnected, offline);
    assert.deepEqual(p.updates, offline ? ["error"] : ["stop", "syncing", "error", "start"]);
    assert.equal(p.seatLinkChange, null);
  });
}

test("手动重连收到错窗或错席响应时保持断开", async () => {
  for (const key of ["connection_id", "seat_id", "session_token"]) {
    const p = setup(true);
    const work = p.click();
    p.requests[0].resolve({ connection_id: "tab", seat_id: "s", session_token: "one", [key]: "wrong" });
    await work;
    assert.equal(p.state.disconnected, true);
    assert.equal(p.state.connectionId, "tab");
    assert.deepEqual(p.updates, ["error"]);
  }
});
