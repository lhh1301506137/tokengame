"use strict";

// 只运行前端的真实队列、状态和渲染函数。设备存储、HTTP、计时器均为内存替身。
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");
const source = file => fs.readFileSync(path.resolve(__dirname, "../web/table", file), "utf8");
const table = source("table.js");
const panel = source("player-panel.mjs");
const flush = () => new Promise(resolve => setImmediate(resolve));
const account = (balance, table_chips = null, id = "owner") => ({
  player: { id, nickname: "小舟", avatar: "舟", balance, table_chips, buy_in: 200, partners: [], played: 0 }
});

function page() {
  const nodes = new Map(), timers = new Map(), calls = [];
  const element = () => ({
    value: "", dataset: {}, textContent: "",
    addEventListener(name, handler) { this[name] = handler; },
    append(...items) { for (const n of items) if (n?.id) nodes.set(n.id, n); },
    replaceChildren() {}, focus() {}
  });
  const get = id => {
    if (!nodes.has(id) && !["entry-wallet-template", "retry-wallet"].includes(id)) nodes.set(id, element());
    return nodes.get(id) ?? null;
  };
  const p = vm.createContext({
    document: { getElementById: get, createElement: element, hidden: false },
    indexedDB: {}, state: { workspace: "game", sessionToken: null, pendingEntry: null },
    playerReadFailure: "", entryInFlight: false, handLibrary: null, cashOutNotice: null, soloChoices: null,
    lookupInFlight: false, clearError() {}, renderEntryAiChoice() {}, renderReceipt: () => false,
    newBrowserKey: () => "entry-key", inspectEntry(entry) { entry.status = "ready"; },
    AbortSignal: { timeout: ms => ({ ms }) },
    post(route, data, options) {
      const result = Promise.withResolvers();
      calls.push({ route, data, signal: options?.signal, ...result });
      return result.promise;
    },
    async loadPlayerPanel() { return p.playerPanel; },
    setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimeout(callback) { timers.delete(callback); }
  });
  vm.runInContext(panel.replace(/^export /gm, "") + '\nlocalRecord = async name => name === "key" ? "mock" : undefined;', p);
  p.playerPanel = p.createPlayerPanel({ post: p.post, changed() {}, errorText: error => error.message });
  for (const fn of ["renderBuyInNotice", "displayCashOut", "stageEntry", "entryConnectionIssue"]) {
    const start = table.indexOf("function " + fn + "(");
    assert.ok(start >= 0);
    vm.runInContext(table.slice(start, table.indexOf("\n}", start) + 2), p);
  }
  vm.runInContext(table.slice(table.indexOf("let walletReadPending"), table.indexOf("function writeWorkspaceUrl")), p);
  const fire = () => {
    assert.equal(timers.size, 1);
    const [callback] = timers.keys();
    timers.delete(callback);
    return callback();
  };
  return Object.assign(p, { get, calls, timers, fire });
}

test("买入和结算后另读余额，旧查询完成不会覆盖新读或让回访误用旧值", async () => {
  const p = page();
  const first = p.reloadPlayer();
  await flush();
  p.calls[0].resolve(account(1000));
  await first;
  const old = p.reloadPlayer();
  await flush();
  const fresh = p.reloadPlayer(true);
  await flush();
  const follow = p.playerPanel.read();
  p.calls[1].resolve(account(930));
  await old;
  await flush();
  assert.equal(p.calls.length, 3);
  assert.equal(p.get("player-balance").textContent, "1,000", "等待新回执时不应画出先前在途的 930");
  assert.equal(p.playerPanel.read(), follow, "旧读取的 finally 不能清空新查询");
  p.calls[2].resolve(account(800, 200));
  await fresh;
  assert.equal((await follow).balance, 800);
  assert.equal(p.get("player-balance").textContent, "800");
  assert.equal(p.get("player-chips").textContent, "200");
  assert.ok(p.calls.every(c => c.route === "/api/player/read" && c.signal?.ms === 10_000));
  assert.match(table.match(/^function enterTable\(result\)[\s\S]*?^}/m)?.[0], /reloadPlayer\(true\);/);
  assert.match(table, /lastPlayerSettlement = settled;\s+reloadPlayer\(true\);/);
  assert.match(table, /renderInvite\(null\);\s+reloadPlayer\(true\);/);
});

test("手内离桌后即使缓存显示未入座也重查，连续失败停止并保留手动核对，不重发交易", async () => {
  const p = page();
  const before = p.reloadPlayer();
  await flush();
  p.calls[0].resolve(account(1000));
  await before;
  p.displayCashOut({ owner: "owner", state: "pending" });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const pending = attempt === 1 ? p.reloadPlayer(true) : p.fire();
    await flush();
    p.calls[attempt].reject(new Error("timeout"));
    await pending;
    assert.equal(p.get("cash-out-status").dataset.pending, "true");
    assert.equal(p.timers.size, attempt < 3 ? 1 : 0);
  }
  p.observeWallet();
  assert.equal(p.timers.size, 0);
  const retry = p.get("retry-wallet");
  assert.equal(retry.hidden, false);
  const resumed = retry.click();
  assert.equal(retry.disabled, true);
  await flush();
  p.calls.at(-1).resolve(account(930));
  await resumed;
  assert.equal(retry.hidden, true);
  assert.equal(p.timers.size, 0);
  assert.match(p.get("cash-out-status").textContent, /本手已结算.*930/);
  assert.equal(p.calls.length, 5);
  assert.ok(p.calls.every(c => c.route === "/api/player/read"));
});

test("原座位为零筹码也需等待释放，重试旧请求不会显示再次扣款或余额不足", async () => {
  const p = page();
  p.displayCashOut({ owner: "owner", state: "pending" });
  p.stageEntry("create", {});
  await flush();
  p.calls[0].resolve(account(80, 0));
  await flush();
  const accept = p.get("scope-accept"), notice = p.get("scope-buyin");
  assert.equal(accept.disabled, true);
  assert.match(notice.textContent, /原座位/);
  assert.equal(p.get("cash-out-status").dataset.pending, "true");
  p.cashOutNotice = null;
  p.renderBuyInNotice();
  assert.match(notice.textContent, /原座位/);
  p.state.pendingEntry.submitted = true;
  p.renderBuyInNotice();
  assert.equal(accept.disabled, false);
  assert.match(notice.textContent, /不会重复扣款/);
  assert.doesNotMatch(notice.textContent, /余额不足|→/);
  p.state.pendingEntry.submitted = false;
  p.document.hidden = true;
  p.observeWallet();
  assert.equal(p.timers.size, 0);
  p.document.hidden = false;
  p.observeWallet();
  const current = p.fire();
  await flush();
  p.calls[1].resolve(account(310));
  await current;
  assert.equal(p.timers.size, 0);
  assert.equal(accept.disabled, false);
  assert.match(notice.textContent, /310 → 110/);
});

test("保存资料同样有时限，失败后不再写入，新的余额查询仍可完成", async () => {
  const p = page();
  const first = p.reloadPlayer();
  await flush();
  p.calls[0].resolve(account(800));
  await first;
  const save = p.playerPanel.entry("临时昵称");
  await flush();
  assert.equal(p.calls[1].route, "/api/player/save");
  assert.equal(p.calls[1].signal.ms, 10_000);
  p.calls[1].reject(new Error("timeout"));
  await assert.rejects(save, /timeout/);
  const read = p.reloadPlayer(true);
  await flush();
  assert.equal(p.calls[2].route, "/api/player/read");
  p.calls[2].resolve(account(800));
  await read;
  assert.equal(p.calls.length, 3);
});

// 沿用原队列和真实按钮处理器，仅替换网络、座位存储和离开入口后的牌桌渲染。
const timeout = () => new DOMException("The operation timed out", "TimeoutError");
const rejected = (status, code) => Object.assign(new Error(code), { status, code });
async function joinPage(nickname = "小舟") {
  const p = page();
  let receipt;
  Object.assign(p, {
    AbortController, roomTools: require("../web/table/room-tools.js"),
    TokenGoldGames: require("../src/shared/game-catalog.js"),
    seatDeparture: null, usagePanel: null, agentUiView: () => ({}), deviceHostName() {}, gameSessionFitsTable() {},
    entryReceipt: { mark(key) { receipt = key; }, clear() { receipt = null; }, read: () => receipt },
    enterTable(result) {
      p.state.sessionToken = result.session_token;
      p.state.seatId = result.seat_id;
      p.entryReceipt.clear();
    },
    async refresh() { p.refreshes++; }, refreshes: 0
  });
  function load(from, until, keep = 0) {
    const start = table.indexOf(from), end = table.indexOf(until, start);
    assert.ok(start >= 0 && end > start, from);
    vm.runInContext(table.slice(start, end + keep), p);
  }
  load("function act(command,", "function entryConnectionIssue(");
  load("function presentPreview(", 'el("scope-retry").addEventListener');
  load("function renderEntryAiChoice(", 'el("scope-without-ai").addEventListener');
  load("function entryRefused(", "\n});", 4);
  const read = p.reloadPlayer();
  await flush();
  p.calls[0].resolve(account(1000));
  await read;
  p.stageEntry("join", { nickname, invite_code: "x".repeat(43) });
  const game = p.TokenGoldGames[0];
  const preview = { game_id: game.id, rules_version: game.rules_version, occupied: 1, max_seats: 2, hand_active: false, buy_in: 200 };
  const finishPreview = async (reply = preview) => {
    assert.equal(p.calls.at(-1).route, "/api/room/preview");
    p.calls.at(-1).resolve({ preview: reply });
    await flush();
  };
  return Object.assign(p, { preview, finishPreview, accept: p.get("scope-accept").click });
}

test("落座时服务变化，明确首次拒绝可返回修改，丢回执后遇到新进程仍保留查找原座位", async () => {
  for (const lost of [false, true]) {
    const p = await joinPage();
    await p.finishPreview();
    const pending = p.state.pendingEntry;
    pending.inviteSite = "a5".repeat(6);
    p.TokenGoldInvitations = { matches: async id => id === pending.inviteSite };
    for (const error of [...(lost ? [timeout()] : []), rejected(409, "invite_site_changed")]) {
      const send = p.accept();
      await flush();
      const request = p.calls.at(-1);
      assert.equal(request.route, "/api/room/join");
      assert.equal(request.data.inviteSite, undefined);
      request.reject(error);
      await send;
    }
    assert.equal(p.entryReceipt.read(), lost ? "entry-key" : null);
    assert.equal(pending.submitted, lost);
    if (lost) {
      assert.equal(p.get("scope-decline").textContent, "返回查找原座位");
      assert.match(p.get("scope-error").textContent, /可能已经保留/);
    } else {
      assert.equal(p.get("scope-accept").disabled, true);
      assert.equal(pending.previewIssue, "site");
      assert.match(p.get("scope-progress").textContent, /服务编号/);
    }
  }
});

test("入座后公开确认有超时，重试只补同一席确认，迟到响应不改下一会话", async () => {
  const p = await joinPage();
  await p.finishPreview();
  const first = p.accept();
  await flush();
  assert.equal(p.calls.at(-1).route, "/api/room/join");
  p.calls.at(-1).resolve({ session_token: "joined", seat_id: "seat" });
  await flush();
  const confirm = p.calls.at(-1);
  assert.equal(confirm.data.command, "room.confirm_public_scope");
  assert.equal(confirm.signal.ms, 10_000);
  assert.equal(p.get("scope-decline").disabled, true);
  assert.equal(p.get("scope-decline").textContent, "离开牌桌");
  confirm.reject(timeout());
  await first;
  assert.equal(p.get("scope-accept").disabled, false);
  assert.equal(p.get("scope-decline").disabled, false);
  assert.match(p.get("scope-error").textContent, /超时.*已入座.*重试确认.*不会再次买入/);
  const retry = p.accept();
  assert.equal(p.calls.at(-1).data.session_token, "joined");
  assert.equal(p.calls.at(-1).data.command, "room.confirm_public_scope");
  p.state.sessionToken = "replacement";
  p.get("scope-error").textContent = "新会话";
  p.calls.at(-1).reject(timeout());
  await retry;
  assert.equal(p.get("scope-error").textContent, "新会话");
  const next = p.accept();
  assert.equal(p.calls.at(-1).data.session_token, "replacement");
  p.state.sessionToken = "another";
  p.calls.at(-1).resolve({ok: true});
  await next;
  assert.equal(p.refreshes, 0, "旧席成功回执不应刷新新会话");
  assert.equal(p.calls.filter(call => call.route === "/api/room/join").length, 1);
  const current = p.accept();
  p.calls.at(-1).resolve({ok: true});
  await current;
  assert.equal(p.refreshes, 1);
});

test("丢回执后遭遇限流仍能查找原座，明确满桌才复原选择和返回按钮", async () => {
  const p = await joinPage();
  await p.finishPreview();
  p.get("scope-without-ai").checked = true;
  for (const error of [timeout(), rejected(429, "rate_limit"), rejected(409, "room_full")]) {
    const send = p.accept();
    await flush();
    const call = p.calls.at(-1);
    assert.equal(call.route, "/api/room/join");
    assert.equal(call.data.without_ai, true);
    assert.equal(call.data.entry_key, "entry-key");
    call.reject(error);
    await send;
    if (error.status === 409) break;
    assert.equal(p.entryReceipt.read(), "entry-key");
    assert.equal(p.get("scope-without-ai").disabled, true);
    assert.equal(p.get("scope-decline").textContent, "返回查找原座位");
    assert.match(p.get("scope-error").textContent, /可能已经保留/);
    if (error.status === 429) assert.match(p.get("scope-error").textContent, /频繁/);
    p.get("scope-without-ai").checked = false;
  }
  assert.equal(p.entryReceipt.read(), null);
  assert.equal(p.get("scope-decline").textContent, "先不加入");
  assert.doesNotMatch(p.get("scope-note").textContent, /查找/);
  assert.match(p.get("scope-progress").textContent, /满/);
  assert.equal(p.get("scope-accept").disabled, true);
  assert.equal(p.get("scope-retry").hidden, false);
});

test("首次钱包断网和改名超时区分提交阶段，数据未核实时不发入座请求", async () => {
  const first = page();
  const reading = first.reloadPlayer();
  await flush();
  first.calls[0].reject(new TypeError("Failed to fetch"));
  await reading;
  assert.match(first.get("join-wallet").textContent, /检查网络.*重新查询钱包/);
  const p = await joinPage("新昵称");
  await p.finishPreview();
  const saving = p.accept();
  await flush();
  assert.equal(p.calls.at(-1).route, "/api/player/save");
  p.calls.at(-1).reject(timeout());
  await saving;
  assert.match(p.get("scope-error").textContent, /超时.*未提交入座/);
  assert.equal(p.calls.some(call => call.route === "/api/room/join"), false);
  assert.equal(p.entryReceipt.read(), undefined);
});

test("邀请预览区分游戏版本、邀请失效和连接中断，全部禁止买入", async () => {
  for (const reason of ["version", "invite", "offline"]) {
    const p = await joinPage();
    if (reason === "version") await p.finishPreview({ ...p.preview, rules_version: "unsupported" });
    else {
      p.calls.at(-1).reject(reason === "invite" ? rejected(403, "invite_rejected") : new TypeError("Failed to fetch"));
      await flush();
    }
    assert.match(p.get("scope-progress").textContent, reason === "version" ? /刷新页面.*版本/
      : reason === "invite" ? /邀请已失效/ : /检查网络/);
    assert.equal(p.get("scope-accept").disabled, true);
    await p.accept();
    assert.deepEqual(p.calls.map(call => call.route), ["/api/player/read", "/api/room/preview"]);
  }
});
