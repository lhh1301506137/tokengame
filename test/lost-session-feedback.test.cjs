"use strict";

// 执行页面的轮询、恢复、钱包核对和入座提示。DOM、网络、玩家资料和时钟都在内存中。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.resolve(__dirname, "../web/table/table.js"), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));
const lost = () => Object.assign(new Error("unknown"), { code: "web_session_unknown", status: 403 });
const wallet = (balance, table_chips = null, id = "me") => ({ id, balance, table_chips, buy_in: 200 });

function page() {
  const nodes = {}, timers = new Map(), calls = [], reads = [], saved = [];
  const element = () => ({
    dataset: {}, textContent: "", addEventListener(name, handler) { this[name] = handler; },
    setAttribute(name, value) { this[name] = value; },
    append(_, item) { nodes[item.id] = item; }
  });
  const el = id => id === "retry-wallet" ? nodes[id] ?? null : nodes[id] ??= element();
  const stub = () => {};
  const state = {
    workspace: "game", sessionToken: "session", connectionId: "tab", seatId: "seat",
    disconnected: false, pendingEntry: null, pollRequests: new Map(), polling: null,
    view: { seats: [{ player_id: "other" }, { is_viewer: true, player_id: "me" }] }
  };
  const playerPanel = {
    player: wallet(1000), report: stub,
    async read({ fresh }) {
      const response = Promise.withResolvers();
      reads.push({ fresh, ...response });
      return this.player = await response.promise;
    }
  };
  const p = vm.createContext({
    state, calls, reads, saved, timers, el, playerPanel, indexedDB: {}, document: { hidden: false, createElement: element },
    AbortController, AbortSignal: { timeout: stub }, newBrowserKey: () => "new-tab",
    seatLinkChange: null, seatDeparture: null, handLibrary: null, playerReadFailure: "", entryInFlight: false,
    wakeControls: null, replay: null, replayPlayer: null, pendingSpeech: null, actionPrompt: null,
    studioResume: { clears: 0, clear() { this.clears++; } },
    departurePrompt: { close() { state.exitClosed = true; } },
    tableShield: null, usagePanel: null, entryReceipt: null, soloChoices: null, cashOutNotice: null,
    agentRawView: stub, renderAgentConnection: stub, renderWorkspace: stub, renderInvite: stub, renderSeatControls: stub,
    writeWorkspaceUrl: stub, setFundsHint: stub, updateShieldButton: stub, renderEntryAiChoice: stub,
    rememberSession: token => saved.push(token), setConnState: stub, loadPlayerPanel: async () => playerPanel,
    startPolling() { state.started = true; }, cancelAutomaticSeat() { state.cancelled = true; },
    post(route, body) {
      const response = Promise.withResolvers();
      calls.push({ route, body, ...response });
      return response.promise;
    },
    setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
    fire(delay) {
      assert.equal(timers.size, 1);
      const [callback] = timers.keys();
      assert.equal(timers.get(callback), delay);
      timers.delete(callback);
      return callback();
    }
  });
  function load(start, end = "\n}", keep = 2) {
    const a = source.indexOf(start), b = source.indexOf(end, a);
    assert.ok(a >= 0 && b > a, start);
    vm.runInContext(source.slice(a, b + keep), p);
  }
  load("const MESSAGES =", "function clearError(node)", 0);
  load("const TERMINAL_SESSION_CODES", "];");
  load("const pendingVisibility =", "function hideButton(", 0);
  load("let walletReadPending", "function writeWorkspaceUrl", 0);
  load('el("simulate-reconnect").addEventListener', "\n});", 4);
  for (const name of ["clearError", "entryConnectionIssue", "setEntryDecision", "resetEntryPreview", "returnToEntry", "displayCashOut", "renderBuyInNotice",
    "renderLinkControls", "beginLinkChange", "stopPolling", "refresh", "resumeIfPossible", "showChatUnread", "showMissedAi", "clearSpeechReview", "showMyQuestions", "showQuestionFeedback"]) {
    load((["resumeIfPossible", "refresh"].includes(name) ? "async " : "") + "function " + name + "(");
  }
  return p;
}

test("轮询确认原会话不可用，只核对钱包。零在桌筹码仍要等座位释放，余额变化不冒充退款回执", async () => {
  const p = page(), line = p.el("cash-out-status");
  p.state.timeline = {missed: new Map([[7,"seat"]]), catchUp: Symbol(), replies: [], review:{sequence:5}, rows:new Map()};
  p.el("speech-review-origin").textContent="第 2 手 · 河牌";
  p.state.timeline.questions = new Map([[4, {reply:5}]]);
  p.state.questionSync = {hand:"expired"};
  p.el("question-summary").textContent = "评估中";
  Object.assign(p.el("my-questions-panel"), {hidden:false, children:[{}], replaceChildren() { this.children = []; }});
  p.el("timeline").inert = true;
  p.showMissedAi();
  p.showChatUnread(1);
  assert.equal(p.el("missed-ai-count").textContent, "1");
  const work = p.refresh();
  p.calls[0].reject(lost());
  await work;
  await flush();
  assert.equal(p.state.sessionToken, null);
  assert.equal(p.state.view, null);
  assert.equal(p.state.timeline, null);
  assert.equal(p.el("missed-ai").hidden, true);
  assert.equal(p.el("missed-ai-count").textContent, "");
  assert.equal(p.el("speech-review").hidden, true);
  assert.equal(p.el("speech-review-origin").textContent, "");
  assert.equal(p.el("my-questions").hidden, true);
  assert.equal(p.state.questionSync, null);
  assert.equal(p.el("question-feedback").hidden,true);
  assert.equal(p.el("question-summary").textContent,"");
  assert.equal(p.el("my-questions-panel").hidden, true);
  assert.equal(p.el("my-questions-panel").children.length, 0);
  assert.equal(p.el("timeline").inert, false);
  assert.equal(p.el("chat-unread").hidden, true);
  assert.ok(p.state.pollingStopped && p.state.cancelled);
  assert.equal(p.state.exitClosed,true);
  assert.equal(p.studioResume.clears, 1);
  assert.deepEqual(p.saved, [null]);
  assert.match(p.el("entry-error").textContent, /核对钱包/);
  assert.doesNotMatch(p.el("entry-error").textContent, /重新加入|邀请码/);
  assert.match(line.textContent, /尚未核实/);
  p.state.pendingEntry = { status: "ready" };
  for (const [i, chips] of [200, 0, null].entries()) {
    if (i) p.fire(3000);
    await flush();
    assert.equal(p.reads[i].fresh, true);
    p.reads[i].resolve(wallet(chips === null ? 935 : 800, chips));
    await flush();
    assert.equal(line.hidden, false);
    assert.equal(line.dataset.pending, String(chips !== null));
    assert.equal(p.el("scope-accept").disabled, chips !== null);
    for (const id of ["join-seat", "create-seat"]) assert.equal(p.el(id).disabled, chips !== null);
    assert.doesNotMatch(line.textContent, /已离桌|已结算|已退回|已到账/);
    if (chips !== null) assert.match(line.textContent, new RegExp("钱包余额 800.*在桌 " + chips + " "));
  }
  assert.match(line.textContent, /当前无在桌筹码.*800 → 935/);
  assert.equal(p.el("entry-error").textContent, "");
  assert.equal(p.timers.size, 0);
  assert.deepEqual(p.calls.map(c => c.route), ["/api/view"]);
});

test("启动恢复遇到瞬断保留原会话重试，确认失效后只显示本机钱包实读余额", async () => {
  const p = page();
  p.state.sessionToken = p.state.seatId = p.state.view = null;
  const work = p.resumeIfPossible("original");
  p.calls[0].reject(Object.assign(new Error("unavailable"), { status: 503 }));
  await flush();
  assert.equal(p.state.sessionToken, "original");
  assert.equal(p.studioResume.clears, 0);
  assert.deepEqual(p.saved, []);
  p.fire(1000);
  await flush();
  assert.deepEqual(p.calls[1].body, p.calls[0].body);
  p.calls[1].reject(lost());
  await work;
  await flush();
  p.reads[0].resolve(wallet(981));
  await flush();
  assert.equal(p.studioResume.clears, 1);
  assert.match(p.el("cash-out-status").textContent, /当前无在桌筹码 · 钱包余额 981$/);
  assert.deepEqual(p.calls.map(c => c.route), ["/api/session/resume", "/api/session/resume"]);
  assert.equal(p.timers.size, 0);
});

test("同一协调器短暂超时后可继续原席，不误报失效或清除凭据", async () => {
  const p = page();
  p.state.sessionToken = p.state.seatId = p.state.view = null;
  const work = p.resumeIfPossible("original");
  p.calls[0].reject(Object.assign(new Error("timeout"), { status: 408 }));
  await flush();
  p.fire(1000);
  await flush();
  p.calls[1].resolve({ connection_id: "new-tab", seat_id: "seat" });
  await work;
  await flush();
  p.reads[0].resolve(wallet(800, 200));
  await flush();
  assert.equal(p.state.sessionToken, "original");
  assert.equal(p.state.seatId, "seat");
  assert.equal(p.state.started, true);
  assert.equal(p.studioResume.clears, 0);
  assert.deepEqual(p.saved, []);
  assert.equal(p.el("cash-out-status").textContent, "");
  assert.equal(p.el("entry-error").textContent, "");
  assert.equal(p.timers.size, 0);
});

test("手动重连确认失效，钱包连续三次异常后可手动查。不同玩家余额不能用来确认原座位", async () => {
  const p = page();
  p.state.disconnected = true;
  const work = p.el("simulate-reconnect").click();
  p.calls[0].reject(lost());
  await work;
  assert.equal(p.studioResume.clears, 1);
  for (const [i, delay] of [0, 6000, 12000].entries()) {
    if (delay) p.fire(delay);
    await flush();
    p.reads[i].reject(new Error("offline"));
    await flush();
  }
  assert.equal(p.timers.size, 0);
  const line = p.el("cash-out-status");
  assert.match(line.textContent, /个人面板重新查询钱包/);
  const manual = p.el("retry-wallet").click();
  await flush();
  p.reads[3].resolve(wallet(741, null, "other"));
  await manual;
  assert.match(line.textContent, /与原座位不符/);
  assert.doesNotMatch(line.textContent, /741|已退回|已结算/);
  assert.deepEqual(p.calls.map(c => c.route), ["/api/session/resume"]);
});

test("新标签页仅查到玩家仍在桌时，等待释放并显示真实余额。迟到查询不能覆盖新席", async () => {
  const p = page();
  p.state.sessionToken = p.state.view = null;
  const read = p.reloadPlayer();
  await flush();
  p.reads[0].resolve(wallet(375, 92));
  await read;
  assert.match(p.el("cash-out-status").textContent, /钱包余额 375.*在桌 92/);
  const pending = p.fire(3000);
  await flush();
  p.state.sessionToken = "new";
  p.displayCashOut(null);
  p.reads[1].resolve(wallet(440));
  await pending;
  assert.equal(p.el("cash-out-status").hidden, true);
  assert.equal(p.timers.size, 0);
});
