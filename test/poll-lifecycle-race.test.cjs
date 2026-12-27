"use strict";

// 终结性会话转换与后台轮询的竞态（B.2）。
//
// 缺陷的形状：页面点了「离桌」或「模拟掉线」，请求在飞，而 700 毫秒一跳的
// setInterval(refresh) 照常触发。那一跳带着即将作废的凭据与即将被摘掉的 connection_id。
//
// 两种后果，严重程度不同：
//
//   离桌   -> 凭据已作废，服务端回 403，浏览器为每个 4xx 自己打一条控制台错误。
//             表现为「偶发 403」：撞不撞上取决于点击落在 700 毫秒周期的哪个位置。
//
//   掉线   -> 更坏。轮询同时是心跳，而 touchConnection 对一个已被摘掉的 id 会重新建连
//             （拔网线场景要的行为）。于是那一跳把刚刚的掉线**撤销**了：同桌看到的掉线
//             标记闪一下就没，保留窗根本没开始走。丢掉响应挡不住它——请求已经到了。
//
// 本文件钉两件事：
//   1. 权威/协调器侧的事实，也就是「为什么这条竞态有害」。这部分能真跑。
//   2. web/table/table.js 的真实轮询片段在 VM 中运行，用可控响应/定时器验证时序。
//      少量 DOM 事件接线仍保留源码断言；本文件不冒充真实浏览器验收。

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");

const CLIENT = path.join(__dirname, "..", "web", "table", "table.js");
const RULES = "table-rules-v1";

function deck() {
  return stackedDeck([
    "As", "Kd", "Qh", "Jc", "Ts", "9d",
    "2c", "3d", "4h", "5s", "6c",
    "7d", "8h", "9s", "Tc", "Jd", "Qs", "Kh", "Ac", "2h", "3s",
  ]);
}

// 与 test/table-web-host.test.cjs 同一套搭法：注入时钟 + 进程内核心 + 真的 HTTP。
// 走 HTTP 而不是直接调方法，因为要测的正是「一条请求到达服务端之后发生了什么」。
async function withHost(t) {
  const at = { now: 1_000_000 };
  const surface = new CommandSurface({ deckFactory: deck, now: () => at.now });
  const core = new InProcessCoreClient({ surface });
  const host = new TableWebHost({ core, now: () => at.now });
  const origin = await host.start({ port: 0 });
  t.after(() => host.stop());
  const post = async (route, body) => {
    const response = await fetch(`${origin}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { host, core, post };
}

// 一席入座并确认公开范围，返回会话令牌。
async function seatOne(post) {
  const created = (await post("/api/room/create", {
    player_id: "p1", table_rules_version: RULES,
  })).body;
  await post("/api/action", {
    session_token: created.session_token,
    command: "room.confirm_public_scope",
    params: { acknowledged: true },
  });
  return created.session_token;
}

// 会话当前的连接数。从协调器自己的会话表读，不从视图猜。
function connectionCount(host, token) {
  const session = host.sessions.get(token);
  if (session === undefined) throw new Error("找不到会话");
  return session.connections.size;
}

function clientSource() {
  return fs.readFileSync(CLIENT, "utf8");
}

// 去掉注释再断言。注释里出现 stopPolling 不算实现。
function clientCode() {
  return clientSource()
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").map((line) => line.replace(/\/\/.*$/, "")).join("\n");
}

// 取某个 addEventListener 回调的函数体。按括号配对切，不用正则数括号。
function handlerBody(code, anchor) {
  const start = code.indexOf(anchor);
  assert.notEqual(start, -1, `找不到 ${anchor}`);
  const open = code.indexOf("{", start);
  assert.notEqual(open, -1, `${anchor} 后面没有函数体`);
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === "{") depth += 1;
    else if (code[i] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  throw new Error(`${anchor} 的函数体没有闭合`);
}

test("客户端：post 把中止句柄真的交给了 fetch", async () => {
  const source = clientCode().match(/^async function post\([\s\S]*?^}/m)?.[0];
  assert.ok(source, "找不到客户端 post");
  const requests = [];
  const ctx = vm.createContext({
    fetch: async (route, options) => {
      requests.push({ route, options });
      return { ok: true, async json() { return { ok: true }; } };
    },
  });
  vm.runInContext(source, ctx);
  for (const [route, inviteSite] of [["/api/view"], ["/api/room/preview", "ab12345678ef"]]) {
    const control = new AbortController();
    await ctx.post(route, {}, { signal: control.signal, inviteSite });
    const request = requests.at(-1);
    assert.equal(request.route, route);
    assert.equal(request.options.signal, control.signal);
    assert.equal(request.options.headers["x-tokengold-invitation-site"], inviteSite);
    control.abort();
    assert.equal(request.options.signal.aborted, true);
  }
  await ctx.post("/api/view", {});
  assert.equal(Object.hasOwn(requests.at(-1).options, "signal"), false);
});

test("协调器：掉线之后一次带 connection_id 的轮询会把连接重新建起来", async (t) => {
  // 这一条不是缺陷，是 touchConnection 的既定行为（拔网线场景要它，理由写在
  // table-web-host.cjs 那个方法上）。写在这里是因为它正是「掉线时那条已在飞的轮询」
  // 有害的原因——没有这条事实，客户端的顺序就只是风格问题。
  const { host, post } = await withHost(t);
  const token = await seatOne(post);
  // room.create 自己就开了一个连接（openSession），所以这里数增量而不是绝对值。
  const baseline = connectionCount(host, token);
  const connectionId = "conn-race-1";

  await post("/api/view", { session_token: token, connection_id: connectionId });
  const afterPoll = connectionCount(host, token);
  assert.equal(afterPoll, baseline + 1,
    `前提：一次带新 id 的轮询多建一个连接（基线 ${baseline}，实际 ${afterPoll}）`);

  const off = await post("/api/session/disconnect", {
    session_token: token, connection_id: connectionId,
  });
  assert.equal(off.body.connection_count, afterPoll - 1,
    `掉线应当只摘掉这一个连接：${JSON.stringify(off.body)}`);
  const afterDisconnect = connectionCount(host, token);
  assert.equal(afterDisconnect, afterPoll - 1);

  // 那条已经在飞的轮询：同一个 connection_id，掉线之后才到。
  await post("/api/view", { session_token: token, connection_id: connectionId });
  assert.equal(connectionCount(host, token), afterDisconnect + 1,
    "轮询把连接重新建起来了。这就是客户端必须先停轮询再发掉线的原因——"
    + "丢掉响应挡不住它，请求已经到了");
});

test("协调器：离桌之后再拉视图会被拒，而不是给出一份陈旧视图", async (t) => {
  // 403 的来源。给出陈旧视图更坏（玩家以为自己还在桌上），所以这一条同时是反面断言。
  const { post } = await withHost(t);
  const token = await seatOne(post);
  await post("/api/view", { session_token: token, connection_id: "conn-race-2" });

  const left = await post("/api/action", {
    session_token: token, command: "seat.leave", params: {},
  });
  assert.equal(left.body.ok, true, `离桌本身应当成功：${JSON.stringify(left.body)}`);

  const after = await post("/api/view", {
    session_token: token, connection_id: "conn-race-2",
  });
  assert.equal(after.status >= 400, true,
    `离桌后拉视图应当被拒，实际 HTTP ${after.status} ${JSON.stringify(after.body)}`);
  assert.equal(after.body.ok, false);
  assert.equal(typeof after.body.code, "string", "被拒要给出错误码，客户端靠它决定收摊");
});

test("客户端：离桌处理器先停轮询再发 seat.leave", () => {
  const code = clientCode();
  for (const anchor of ['el("leave-btn").addEventListener', 'el("scope-decline").addEventListener']) {
    assert.ok(handlerBody(code, anchor).includes("await leaveCurrentSeat()"), `${anchor} 必须调用共用收尾路径`);
  }
  const body = handlerBody(code, "async function leaveCurrentSeat");
  const stop = body.indexOf("stopPolling()");
  const leave = body.indexOf('act("seat.leave"');
  assert.notEqual(stop, -1, "离桌处理器里没有 stopPolling()");
  assert.notEqual(leave, -1, "离桌处理器里没有 seat.leave");
  assert.ok(stop < leave,
    "stopPolling() 必须在 seat.leave 之前。反过来的话 await 期间那一跳轮询会带着"
    + "即将作废的凭据出去，撞出 403");
});

test("客户端：掉线处理器先停轮询再发 disconnect", () => {
  const body = handlerBody(clientCode(), 'el("simulate-disconnect").addEventListener');
  const stop = body.indexOf("stopPolling()");
  const post = body.indexOf('"/api/session/disconnect"');
  assert.notEqual(stop, -1, "掉线处理器里没有 stopPolling()");
  assert.notEqual(post, -1, "掉线处理器里没有 disconnect 请求");
  assert.ok(stop < post,
    "stopPolling() 必须在 disconnect 之前。反过来的话那一跳轮询会把刚掉的线重新接上");
});

test("客户端：两个处理器在失败路径上都把轮询接回去", () => {
  // 停了不接回去的后果不显眼但很坏：页面从此静止，而玩家看到的是一张不再更新的牌桌
  // ——比报错更糟，它看起来是正常的。
  for (const anchor of ["async function leaveCurrentSeat",
    'el("simulate-disconnect").addEventListener']) {
    const body = handlerBody(clientCode(), anchor);
    const catchAt = body.indexOf("catch");
    assert.notEqual(catchAt, -1, `${anchor} 没有 catch`);
    const tail = body.slice(catchAt);
    assert.ok(tail.includes("startPolling()"),
      `${anchor} 的失败路径没有把轮询接回去`);
  }
});

test("客户端：stopPolling 会掐掉已经在飞的那一次", () => {
  const code = clientCode();
  const body = handlerBody(code, "function stopPolling");
  assert.ok(body.includes("clearInterval"), "stopPolling 应当清掉 interval");
  assert.ok(body.includes("abort()"),
    "stopPolling 还要中止已经在飞的那一次：clearInterval 拦得住「下一次」，"
    + "拦不住「这一次」，而出问题的恰恰是这一次");
});

test("客户端：refresh 拿到结果之后会确认这条结果还有人要", () => {
  const body = handlerBody(clientCode(), "async function refresh");
  assert.ok(body.includes("AbortController"), "refresh 应当为本次拉取建一个中止句柄");
  // 只检查整个函数会假绿：catch 的错误围栏也含同一句。成功响应必须在首次写入
  // wakeControls/state.view 之前自行核对控制器身份，否则删掉成功围栏的变异仍会被 catch
  // 里的字符串遮住。这里把检查窗口收窄到「请求已返回 → 第一次交付结果」。
  const resultAt = body.indexOf("const result = await post");
  const deliveryAt = body.indexOf("wakeControls?.acceptView");
  assert.notEqual(resultAt, -1, "refresh 没有发出视图请求");
  assert.ok(deliveryAt > resultAt, "refresh 应在请求返回后才交付视图");
  const successFence = body.slice(resultAt, deliveryAt);
  assert.ok(successFence.includes("state.pollAbort !== controller"),
    "refresh 应当在 await 之后确认自己还是当前那一次——否则两条重叠响应里后到的"
    + "那条会把新画面覆盖回旧的");
  assert.ok(successFence.includes("session !== state.sessionToken")
    && successFence.includes("generation !== state.viewGeneration"),
  "成功响应还必须属于同一会话与同一视图世代");
  assert.ok(body.includes("AbortError"),
    "自己掐掉的那一次不该被当成故障显示");
});

test("客户端：refresh 不去掐上一次轮询，重叠靠围栏处理", () => {
  // 重叠时中止上一次也能保证不覆盖，但那会为每次重叠制造一条 net::ERR_ABORTED，
  // 而噪声会淹掉真的网络失败——浏览器验收的网络证据检查就是这么先红的。
  //
  // 围栏丢掉旧响应的效果一样，代价是零，而且让那条已经发出的轮询自然完成对服务端有用
  //（它同时是心跳）。需要中止的只有终结转换，那时请求本身对服务端有副作用。
  const body = handlerBody(clientCode(), "async function refresh");
  assert.equal(body.includes("state.pollAbort.abort()"), false,
    "refresh 里不该中止上一次轮询；重叠由 await 之后那道围栏处理");
  // 反面：中止能力必须仍然存在于 stopPolling，否则「不在 refresh 里中止」就变成
  //「根本不中止」，而 B.2 的根因修复正依赖那一次中止。
  const stop = handlerBody(clientCode(), "function stopPolling");
  assert.ok(stop.includes("abort()"),
    "stopPolling 仍必须中止飞行中的那一次——那是离桌 403 与静默撤销掉线的根因修复");
});

test("客户端：轮询周期没有被顺手改掉", () => {
  // 反面。上面几条都在动轮询这一块，而把 700 改大也能让竞态「看起来消失」——
  // 那是把窗口调窄，不是把窗口关掉。
  const code = clientCode();
  assert.ok(code.includes("setInterval(pollIfIdle, 700)"),
    "轮询周期应当仍是 700 毫秒；调大它只是让竞态更难撞上，不是修好");
});

// 不复制 refresh 实现，不等真实 700ms：执行产品 state 与整个轮询段，
// 只替换网络、计时器和渲染边界。每次 tick 是原 setInterval 的一拍。
function pollPage(t) {
  const source = clientSource();
  const stateStart = source.indexOf("const VIEW_TIMEOUT_MIN_MS =");
  const stateEnd = source.indexOf("\n};", stateStart) + 3;
  const pollStart = source.indexOf("function startPolling()");
  const pollEnd = source.indexOf("\nconst TERMINAL_SESSION_CODES", pollStart);
  assert.ok(stateStart >= 0 && stateEnd > stateStart && pollStart >= 0 && pollEnd > pollStart);
  const requests = [], rendered = [], accepted = [], errors = [], intervals = new Map();
  const connectionStates = [];
  let nextTimer = 0, now = 0;
  const context = vm.createContext({
    DEFAULT_APPEARANCE: {}, initialProfile: require("../src/shared/ai-profile.cjs").defaultProfileContent(), AbortController,
    seatDeparture: null,
    Date: { now: () => now },
    document: { hidden: false },
    setConnState: (kind) => connectionStates.push(kind),
    handSubmission: null,
    actionPrompt: { close() { context.closed = true; } },
    renderActions() { context.locked = run("state.checkingTurn"); },
    showChatTurn() {},
    wakeControls: { viewTicket: () => ({}), acceptView: (_ticket, view) => accepted.push(view) },
    post(route, body, { signal }) {
      assert.equal(route, "/api/view");
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      requests.push({ body, signal, resolve, reject });
      return promise;
    },
    setInterval(callback, ms) {
      assert.equal(ms, 700, "仍使用既有轮询周期");
      const id = ++nextTimer;
      intervals.set(id, callback);
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    el: (id) => id === "conn-state" ? { dataset:{ state:connectionStates.at(-1) } } : id,
    clearError() {},
    showError: (_node, error) => errors.push(error.code),
    render: (view) => rendered.push(view),
    maybeAutoConnectSeat() {},
    explain: (error) => error.code,
    returnToEntry() { run("stopPolling(); state.sessionToken = null; state.view = null"); },
  });
  const codesEnd = source.indexOf("];", pollEnd) + 2;
  assert.ok(codesEnd > pollEnd);
  const visibilityStart = source.indexOf("const pendingVisibility =");
  const visibilityEnd = source.indexOf("function hideButton(", visibilityStart);
  assert.ok(visibilityStart >= 0 && visibilityEnd > visibilityStart);
  new vm.Script([source.slice(stateStart, stateEnd), source.slice(visibilityStart, visibilityEnd),
    source.slice(pollStart, codesEnd)].join("\n"), { filename: CLIENT }).runInContext(context);
  const run = (code) => vm.runInContext(code, context);
  run("state.sessionToken = 'synthetic-session'; state.connectionId = 'synthetic-connection'");
  const flush = () => new Promise(setImmediate);
  t.after(async () => {
    run("stopPolling()");
    intervals.clear();
    for (const request of requests) request.reject(Object.assign(new Error("cancelled"), { name: "AbortError" }));
    await flush();
  });
  return { run, requests, rendered, accepted, errors, intervals, flush, connectionStates,
    advance(ms) { now += ms; },
    tick() { for (const callback of [...intervals.values()]) void callback(); },
    async respond(index, tag) {
      assert.ok(requests[index], `请求 ${index} 确实已发出`);
      requests[index].resolve({ view: { tag, seats:[{is_viewer:true}], hand:null,
        action_panel:{is_actor:false,legal_actions:[]}, model_connection: { state: tag } } });
      await flush();
    },
  };
}

test("只有提问成功之后发起并被采用的视图能开放下一次快捷提问", async t => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.run("state.questionSync = {hand:'h'}");
  await page.respond(0,"before");
  assert.ok(page.run("state.questionSync"));
  page.run("void refresh()");
  page.run("state.questionSync = {hand:'h'}");
  await page.respond(1,"before-second");
  assert.ok(page.run("state.questionSync"));
  page.run("void refresh();void refresh()");
  await page.respond(2,"superseded");
  assert.ok(page.run("state.questionSync"));
  page.requests[3].resolve({view:{seats:[],hand:null}});
  await page.flush();
  assert.ok(page.run("state.questionSync"));
  page.run("void refresh()");
  await page.respond(4,"accepted");
  assert.equal(page.run("state.questionSync"),null);
});

test("损坏的席位或手牌不写进当前视图，也不交给助手，下一次正常轮询恢复", async t => {
  const page = pollPage(t);
  page.run("startPolling()");
  await page.respond(0, "original");
  const valid = page.run("state.view");
  const bad = [null, {seats: "nope", hand:null}, {seats:[], hand:null},
    {seats:[null], hand:null}, {seats:[{}]}, {seats:[{}], hand:[]},
    {seats:[{}], room:{hand_active:true}, hand:null}].map(frame=>frame&&({...valid,...frame,
      hand:frame.hand}));
  const active={...valid,hand:{status:"active",hand_id:"h",revision:4}};
  const actor={is_actor:true,hand_id:"h",expected_revision:4,legal_actions:[{type:"call",amount:4}]};
  for (const action_panel of [null,{...actor,legal_actions:null},{...actor,legal_actions:[null]},
    {...actor,hand_id:"old"},{...actor,expected_revision:3}]) bad.push({...active,action_panel});
  for (const view of bad) {
    page.tick();
    page.requests.at(-1).resolve({view});
    await page.flush();
    assert.equal(page.connectionStates.at(-1), "syncing");
    assert.equal(page.run("state.view"), valid);
    assert.equal(page.errors.at(-1), "invalid_table_view");
  }
  assert.equal(page.errors.length,bad.length);
  assert.equal(page.rendered.length,1);
  assert.equal(page.accepted.length,1);
  page.tick();
  await page.respond(bad.length + 1, "updated");
  assert.equal(page.run("state.view.tag"), "updated");
  assert.equal(page.connectionStates.at(-1), "connected");
  assert.equal(page.accepted.length,2);
});

test("慢于三拍的自动轮询不被下一拍替换，持续有新视图应用", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  assert.equal(page.requests.length, 1);
  page.tick(); page.tick(); page.tick();
  await page.respond(0, "host_seen");
  assert.equal(page.rendered.length, 1, "慢请求完成后必须实际交付视图，不能每拍失去接收资格");
  assert.equal(page.requests.length, 1, "请求未完时自动拍应跳过，不能持续替换 controller");
  assert.equal(page.accepted.length, 1);
  assert.equal(page.run("state.view.model_connection.state"), "host_seen");
  page.tick();
  assert.equal(page.requests.length, 2, "完成后下一拍仍会拉取，不把页面永远锁在首帧");
  await page.respond(1, "unbound");
  assert.equal(page.rendered.length, 2);
  assert.equal(page.run("state.view.model_connection.state"), "unbound");
});

test("切回牌桌时丢弃卡住的请求，立即显示新席位，迟到的旧响应无法回滚", async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.advance(5_999);
  page.run("syncVisibleTable()");
  assert.equal(page.requests.length, 1);
  page.run("document.hidden = true");
  page.advance(1);
  page.run("syncVisibleTable()");
  assert.equal(page.requests[0].signal.aborted, false);
  page.run("document.hidden = false; syncVisibleTable(); syncVisibleTable()");
  assert.equal(page.requests.length, 2);
  assert.equal(page.requests[0].signal.aborted, true);
  assert.equal(page.requests[1].signal.aborted, false);
  assert.deepEqual(page.connectionStates, ["syncing"]);
  await page.respond(1, "two-seats");
  await page.respond(0, "one-seat");
  assert.equal(page.run("state.view.tag"), "two-seats");
  assert.deepEqual(page.connectionStates, ["syncing", "connected"]);
  page.run("stopPolling(); syncVisibleTable()");
  assert.equal(page.requests.length, 2, "离桌之后的窗口事件不能复活旧席位");
});

test("后台确认失效，切回立即取新帧，旧请求即使在六秒内先完成也不能解锁", async t => {
  const page = pollPage(t);
  page.run("startPolling()");
  await page.respond(0, "active");
  page.run('state.view.hand={status:"active"}; document.hidden=true; syncVisibleTable({type:"visibilitychange"})');
  assert.equal(page.run("closed"),true);
  page.tick();
  page.advance(740);
  page.run('document.hidden=false; syncVisibleTable({type:"visibilitychange"}); syncVisibleTable()');
  assert.equal(page.requests.length,3);
  assert.equal(page.run("locked && state.checkingTurn"),true);
  await page.respond(1,"hidden");
  assert.equal(page.run("state.view.tag"),"active");
  assert.equal(page.run("state.checkingTurn"),true);
  await page.respond(2,"fresh");
  assert.equal(page.run("state.checkingTurn"),false);
  assert.deepEqual(page.accepted.map(v=>v.tag),["active","fresh"]);
  page.run('state.view.hand={status:"active"}; syncVisibleTable({type:"pageshow",persisted:true})');
  assert.equal(page.run("state.checkingTurn"),true);
  page.run("stopPolling()");
  assert.equal(page.run("state.checkingTurn"),false);
});

test("双窗口重新聚焦超过一拍才强制核对，连续聚焦不能把新请求一直挤掉",async t=>{
  const page=pollPage(t);
  page.run("startPolling()");
  await page.respond(0,"visible");
  page.run('state.view.hand={status:"active"}; state.lastSyncAt=Date.now()');
  page.tick();
  page.advance(699);
  page.run('syncVisibleTable({type:"focus"})');
  assert.equal(page.requests.length,2);
  page.advance(1);
  page.run('syncVisibleTable({type:"focus"});syncVisibleTable({type:"focus"})');
  assert.equal(page.requests.length,3);
  assert.equal(page.run("state.checkingTurn"),true);
  await page.respond(2,"focused");
  await page.respond(1,"background");
  assert.equal(page.run("state.view.tag"),"focused");
  assert.equal(page.run("state.checkingTurn"),false);
});

test("页面冻结后响应先于计时器恢复，过期帧不能冒充新行动", async t => {
  const page = pollPage(t);
  page.run("startPolling()");
  await page.respond(0,"original");
  page.tick();
  page.advance(6000);
  await page.respond(1,"expired");
  assert.equal(page.run("state.view.tag"),"original");
  assert.deepEqual(page.connectionStates,["connected","syncing"]);
  assert.equal(page.run("state.viewTimeoutMs"),12000);
  page.tick();
  page.advance(8999);
  await page.respond(2,"fresh");
  assert.deepEqual(page.rendered.map(v=>v.tag),["original","fresh"]);
});

test("旧请求超时不影响仍在时限内的显式刷新", async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.advance(4_000);
  const explicit = page.run("refresh()");
  page.advance(2_100);
  page.tick();
  assert.equal(page.requests.length, 2);
  assert.equal(page.requests[0].signal.aborted, true);
  assert.equal(page.requests[1].signal.aborted, false);
  assert.deepEqual(page.connectionStates, []);
  await page.respond(0, "old");
  await page.respond(1, "new");
  await explicit;
  assert.deepEqual(page.rendered.map(view => view.tag), ["new"]);
});

test("持续慢于初始超时的网络仍能交付名单，恢复快速响应后缩回等待", async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.advance(6_001);
  page.tick();
  page.advance(9_000);
  page.tick();
  assert.equal(page.requests.length, 2);
  await page.respond(1, "slow-but-online");
  assert.equal(page.run("state.view.tag"), "slow-but-online");
  page.tick();
  page.advance(9_000);
  page.tick();
  assert.equal(page.requests.length, 3);
  await page.respond(2, "still-online");
  page.tick();
  await page.respond(3, "fast-again");
  assert.equal(page.run("state.viewTimeoutMs"), 6_000);
});

test("操作后显式 refresh 发新请求且等待应用，不复用操作前旧轮询", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  const fresh = page.run("refresh()");
  assert.equal(page.requests.length, 2, "显式刷新不能被自动单飞规则吞掉");
  page.tick(); page.tick();
  await page.respond(0, "host_seen");
  assert.equal(page.rendered.length, 0, "旧请求也不能暂时交付给 wakeControls 或渲染");
  assert.equal(page.accepted.length, 0);
  page.tick();
  await page.respond(1, "unbound");
  await fresh;
  assert.equal(page.rendered.length, 1, "await refresh 结束必须已应用这次操作后的响应");
  assert.equal(page.requests.length, 2, "自动拍与旧请求 finally 都不能取代操作后的显式请求");
  assert.equal(page.run("state.view.model_connection.state"), "unbound");
  assert.ok(page.requests.every((request) => !request.signal.aborted), "正常重叠不制造取消噪声");
});

test("显式刷新乱序：最新结果先应用，迟到成功及终态错误都不覆盖", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  const middle = page.run("refresh()"), newest = page.run("refresh()");
  assert.equal(page.requests.length, 3);
  await page.respond(2, "newest");
  await newest;
  await page.respond(0, "oldest");
  page.tick();
  assert.equal(page.requests.length, 4);
  page.requests[1].reject(Object.assign(new Error("old session"), { code: "web_session_unknown" }));
  await middle;
  assert.equal(page.run("state.sessionToken"), "synthetic-session");
  assert.equal(page.run("state.view.tag"), "newest");
  assert.equal(page.rendered.length, 1);
  assert.equal(page.accepted.length, 1);
  assert.equal(page.errors.length, 0);
  page.tick();
  assert.equal(page.requests.length, 4, "迟到错误的 finally 不能清空新请求");
  await page.respond(3, "after-newest");
  assert.equal(page.rendered.length, 2);
});

for (const transition of ["leave", "disconnect"]) test(`停止轮询后 ${transition} 不留旧心跳或被显式刷新复活`, { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  const explicit = page.run("refresh()");
  assert.equal(page.requests.length, 2);
  page.run("stopPolling()");
  assert.ok(page.requests.every((request) => request.signal.aborted), "终结转换必须取消全部在飞视图请求");
  // 模拟 disconnect HTTP 仍在途：尚未写 disconnected，也不能发新心跳。
  const afterStop = page.run("refresh()");
  page.tick();
  assert.equal(page.requests.length, 2, "先断言没有新心跳，不能等待一条本不该发出的请求");
  await afterStop;
  page.run(transition === "leave" ? "state.sessionToken = null; state.view = null" : "state.disconnected = true");
  await page.respond(0, "late-old");
  await page.respond(1, "late-explicit");
  await explicit;
  assert.equal(page.rendered.length, 0);
  assert.equal(page.accepted.length, 0);
  assert.equal(page.errors.length, 0);
  assert.equal(page.intervals.size, 0);
});

test("换会话与授权世代仍拒收旧视图，新一代可以继续刷新", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.run("state.sessionToken = 'new-session'; state.connectionId = 'new-connection'");
  await page.respond(0, "old-session");
  assert.equal(page.rendered.length, 0);
  page.tick();
  assert.equal(page.requests.length, 2);
  assert.equal(page.requests[1].body.session_token, "new-session");
  assert.equal(page.requests[1].body.connection_id, "new-connection");
  page.run("state.viewGeneration += 1");
  await page.respond(1, "old-generation");
  assert.equal(page.rendered.length, 0);
  page.tick();
  assert.equal(page.requests.length, 3);
  await page.respond(2, "new-generation");
  assert.equal(page.rendered.length, 1);
  assert.equal(page.run("state.view.tag"), "new-generation");
});

test("当前非终态网络失败后下一拍仍刷新，当前终态失败停止并回入口", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.requests[0].reject(Object.assign(new Error("network"), { code: "network" }));
  await page.flush();
  assert.deepEqual(page.errors, ["network"]);
  assert.deepEqual(page.connectionStates, ["syncing"]);
  page.tick();
  assert.equal(page.requests.length, 2);
  page.requests[1].reject(Object.assign(new Error("gone"), { code: "seat_credential_revoked" }));
  await page.flush();
  assert.equal(page.run("state.sessionToken"), null);
  assert.equal(page.intervals.size, 0);
  page.tick();
  assert.equal(page.requests.length, 2);
});

test("空房已回收，旧页面收到 room_not_found 即释放会话且不再发送心跳", async t => {
  const page = pollPage(t);
  page.run("startPolling()");
  page.requests[0].reject(Object.assign(new Error("retired"), {code:"room_not_found"}));
  await page.flush();
  assert.equal(page.run("state.sessionToken"),null);
  assert.equal(page.intervals.size,0);
  page.run("syncVisibleTable()");
  assert.equal(page.requests.length,1);
});

test("启动 interval 前显式刷新仍可用，启动时不取代它且完成后继续自动拍", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  const initial = page.run("refresh()");
  assert.equal(page.requests.length, 1, "尚未启动不等于已停止，不能误封初始显式刷新");
  page.run("startPolling(); startPolling()");
  page.tick();
  assert.equal(page.intervals.size, 1);
  assert.equal(page.requests.length, 1);
  await page.respond(0, "initial");
  await initial;
  assert.equal(page.rendered.length, 1);
  page.tick();
  assert.equal(page.requests.length, 2);
  await page.respond(1, "next");
  assert.equal(page.rendered.length, 2);
});

test("没有 interval 的显式请求也能停止，重新启动不受旧 finally 或停止标记阻断", { timeout: 2_000 }, async (t) => {
  const page = pollPage(t);
  const initial = page.run("refresh()");
  assert.equal(page.requests.length, 1);
  page.run("stopPolling(); stopPolling()");
  assert.equal(page.requests[0].signal.aborted, true);
  const afterStop = page.run("refresh()");
  assert.equal(page.requests.length, 1, "已停止时不再发请求");
  await afterStop;
  page.run("startPolling()");
  assert.equal(page.requests.length, 2);
  await page.respond(0, "cancelled-initial");
  await initial;
  page.tick();
  assert.equal(page.requests.length, 2, "旧 finally 不解除重启后的占用");
  assert.equal(page.rendered.length, 0);
  await page.respond(1, "restarted");
  assert.equal(page.rendered.length, 1);
  assert.equal(page.run("state.view.tag"), "restarted");
});
