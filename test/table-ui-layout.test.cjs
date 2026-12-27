"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "web/table/index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "web/table/table.css"), "utf8");
const js = fs.readFileSync(path.join(root, "web/table/table.js"), "utf8");

test("邀请码呈现可重复恢复，离桌或无邀请码的加入回执会清除旧文字", () => {
  const vm = require("node:vm");
  const source = js.match(/^function renderInvite\(code\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(source, "必须执行实际呈现函数");
  const nodes = Object.fromEntries(["invite-code", "invite-wrap", "copy-invite", "copy-invitation"].map(id => [id, {}]));
  const context = vm.createContext({ el: id => nodes[id], tableShield: { enabled: false }, hostedInvite: null, inviteGeneration: 0 });
  vm.runInContext(source, context);
  for (const code of ["first-invite", null, "next-invite", undefined, "", "   ", 123, "<b>plain text</b>"]) {
    context.code = code;
    vm.runInContext("renderInvite(code)", context);
    const available = typeof code === "string" && code.trim() !== "";
    assert.equal(nodes["invite-code"].textContent, available ? code : "");
    assert.equal(nodes["invite-wrap"].hidden, !available);
    assert.equal(nodes["copy-invite"].disabled, !available);
    assert.equal(nodes["copy-invite"].textContent, "复制");
    assert.equal(nodes["invite-code"].innerHTML, undefined);
    assert.equal(context.hostedInvite, available ? code : null);
    context.tableShield.enabled = true;
    vm.runInContext("renderInvite(code)", context);
    assert.equal(nodes["invite-code"].textContent, available ? "已隐藏" : "");
    assert.equal(context.hostedInvite, available ? code : null);
    context.tableShield.enabled = false;
  }
});

test("本席手动接入收进折叠区，恢复撤销仍可见且高级下载共享表单", () => {
  const config = html.indexOf('id="config-main"'), normal = html.indexOf('id="model-seat-connection"');
  const advanced = html.indexOf('id="model-connection-panel"');
  assert.ok(normal > config && advanced > normal);
  const ordinary = html.slice(normal, advanced);
  for (const id of ["model-connect-seat", "model-consent", "model-unbind", "model-connection-state", "model-profile-version"])
    assert.ok(ordinary.includes(`id="${id}"`), `${id}应在普通卡片`);
  const manual = ordinary.match(/<details\b[^>]*id="model-manual-controls"[^>]*>([\s\S]*?)<\/details>/);
  assert.ok(manual, "手动接入有原生折叠入口");
  assert.match(manual[1], /id="model-bind-form"/);
  assert.match(manual[1], /id="model-connect-seat"/);
  assert.doesNotMatch(manual[1], /id="model-(?:recover-seat|unbind)"/,
    "恢复和撤销不得藏入手动接入折叠区");
  assert.match(html, /id="model-bind-download"[^>]*form="model-bind-form"/);
  assert.doesNotMatch(ordinary.slice(0, ordinary.indexOf("</section>")), /<code>|下载回退文件|connection:activate/);
  assert.doesNotMatch(html.slice(html.lastIndexOf("<details", advanced), html.indexOf(">", advanced)), /\bopen\b/);
});

test("TokenGold 平台壳按游戏、AI、系统分组且私人牌桌拥有建房入口", () => {
  assert.match(html, /id="entry-view"[^>]*data-surface="setup"/);
  assert.match(html, /id="table-main"[^>]*data-surface="game"/);
  assert.match(html, /class="brand" aria-label="TokenGold"/);
  assert.match(html, /class="game-workspace"/);
  assert.match(html, /class="table-stage"/);
  assert.match(html, /class="table-felt"/);
  assert.match(html, /class="side-panel" aria-label="公开时间线"/);
  assert.match(html, /id="nav-games-label">游戏</);
  assert.match(html, /id="nav-library" aria-controls="library-main">[\s\S]*?游戏库/);
  assert.match(html, /id="library-main"[^>]*data-surface="library"/);
  assert.match(html, /id="nav-game"[\s\S]*?aria-controls="entry-view table-main"/);
  assert.doesNotMatch(html.match(/id="nav-game"[^>]*>/)?.[0] ?? "", /\bdisabled\b/,
    "未入桌时私人牌桌导航也必须可用");
  assert.match(html, /id="nav-ai-label">AI</);
  assert.match(html, /id="nav-studio"[^>]*aria-controls="ai-studio-main"/);
  assert.match(html, /id="nav-system-label">系统</);
  assert.match(html, /id="nav-settings"[^>]*aria-controls="config-main"/);
  assert.match(html, /id="config-main"[^>]*data-surface="settings"/);
  assert.ok(html.indexOf('id="create-form"') < html.indexOf('id="ai-studio-main"'),
    "创建/加入只能留在私人牌桌入口，不得塞进设置或 AI 工作室");
  assert.doesNotMatch(html, /Codex Poker Table|CODEX TABLE PROTOCOL/,
    "产品页不应伪装成 Codex 官方客户端");
});

test("连接与设备提供本机 Agent 向导并诚实区分候选接线与真实验证", () => {
  const settingsAt = html.indexOf('id="model-connection-panel"');
  const configAt = html.indexOf('id="config-main"');
  const tableAt = html.indexOf('id="table-main"');
  const tableEnd = html.indexOf("</main>", tableAt);
  assert.ok(configAt > tableEnd && settingsAt > configAt,
    "本人设置不能继续占用主牌桌");
  assert.ok(settingsAt > html.indexOf('id="connection-title"'), "连接控件必须归入连接与设备章节");
  assert.match(html, /连接我的 AI/);
  assert.match(html, /测试 AI 响应/);
  const wizard = html.match(/<section\b[^>]*id="agent-wizard"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(wizard);
  assert.match(wizard, /id="agent-test-ai"[^>]*aria-describedby="agent-test-cost"/);
  assert.match(wizard, /id="agent-test-cost"[^>]*>[^<]*一次模型[^<]*宿主额度[^<]*仅你可见/);
  assert.match(wizard, /id="agent-private-result"/);
  assert.match(html, /id="agent-seat-status"/);
  const steps = html.match(/<ol class="agent-steps">([\s\S]*?)<\/ol>/)[1];
  assert.deepEqual([...steps.matchAll(/<li id="agent-step-([^"]+)"/g)].map(m => m[1]), ["local", "origin", "driver", "ai"]);
  assert.doesNotMatch(steps, /本席/);
  assert.match(steps, /Codex Desktop[\s\S]*?已支持/);
  assert.match(steps, /Claude Code[\s\S]*?联调中/);
  assert.match(steps, /自定义模型 API[\s\S]*?7812[\s\S]*?网页不收密钥/);
  assert.match(wizard, /<option value="api">自定义模型 API/);
  assert.doesNotMatch(wizard, /<(input|textarea)\b[^>]*(?:api[-_]?key|密钥)/i);
  assert.doesNotMatch(steps, /<(input|select|button)\b/);
  assert.match(html, /停止等待不等于撤销(?:本席)?授权/);
  assert.match(html, /id="model-connect-seat"[^>]*>接入本席 AI</);
  assert.match(html, /id="model-bind-download"[^>]*>下载手动连接文件</);
  assert.match(js, /activating: "正在接入本席"/);
  assert.match(js, /resuming: "正在恢复本席控制"/);
  assert.match(js, /testing: "正在测试 AI 响应"/);
  assert.match(html, /id="model-recover-seat"[^>]*>恢复本席 AI</);
  assert.match(html, /旧窗口将失去本席控制/);
  assert.doesNotMatch(html, /测试 AI 响应（尚未开放）/);
  assert.match(html, /id="agent-progress"[^>]*max="4"/);
  const detailsTag = html.slice(html.lastIndexOf("<details", settingsAt), html.indexOf(">", settingsAt) + 1);
  assert.doesNotMatch(detailsTag, /\bopen\b/, "本人设置必须默认折叠");
  assert.ok(html.indexOf('id="actions"') < tableEnd, "真人动作区必须留在牌桌主区");
  for (const id of ["model-bind-form", "modelWakeForm", "model-consent", "modelWakeConsent"]) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, "不能克隆连接表单或授权框");
  }
});

function functionSource(name) {
  const source = js.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"))?.[0];
  assert.ok(source, `执行实际${name}函数`);
  return source;
}

test("本手结束但结算仍待确认时不展示派奖，收到同手确认后再展示", () => {
  const vm = require("node:vm");
  const nodes = new Map();
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset:{}, replaceChildren() {} });
    return nodes.get(id);
  };
  const ctx = vm.createContext({ el, cardNode: () => assert.fail("本例无公牌"),
    handResult: () => ({ title: "第 1 席赢得 3", detail: "对手弃牌" }) });
  vm.runInContext(functionSource("renderBoard"), ctx);
  const view = { room: { board_slots:0, hand_active:true }, hand:{status:"complete", hand_id:"h"} };
  ctx.renderBoard(view);
  assert.equal(el("result-winners").textContent, "本手结算中");
  assert.equal(el("street").textContent, "结算中");
  view.room.hand_active = false;
  ctx.renderBoard(view);
  assert.equal(el("result-winners").textContent, "第 1 席赢得 3");
  assert.equal(el("street").textContent, "已结算");
});

test("第一手收牌先不记录结算 ID，钱包提交后相同手只重读一次", () => {
  const vm = require("node:vm");
  const reads = [];
  const ctx = vm.createContext({ lastPlayerSettlement: "", reloadPlayer: force => reads.push(force) });
  vm.runInContext(functionSource("refreshSettlement"), ctx);
  const v = { room:{hand_active:true}, hand:{status:"complete", hand_id:"h1"} };
  ctx.refreshSettlement(v);
  assert.deepEqual(reads, []);
  v.room.hand_active = false;
  v.last_review = {hand_id:"h1"};
  ctx.refreshSettlement(v);
  ctx.refreshSettlement(v);
  assert.deepEqual(reads, [true]);
  ctx.refreshSettlement({room:{hand_active:true}, hand:{status:"active",hand_id:"h3"},last_review:{hand_id:"h2"}});
  assert.deepEqual(reads, [true, true]);
});

test("Codex 预览丢失片段时等待完整链接，粘贴只接受本牌桌授权片段", () => {
  const vm = require("node:vm");
  const origin = "http://127.0.0.1:7802";
  const marker = origin + "/?from=codex";
  const complete = marker + "#tg-session=secondary." + "u".repeat(43);
  const history = { state: null, replaceState(state, _title, url) { this.state = state; this.url = url; } };
  const context = vm.createContext({ URL, history, location: new URL(origin) });
  const fragmentPattern = js.match(/^const CODEX_LINK_FRAGMENT = .+;$/m)?.[0];
  assert.ok(fragmentPattern);
  vm.runInContext([fragmentPattern, functionSource("rememberSessionEntry"), functionSource("sessionEntryFromLocation"),
    functionSource("readPastedSessionLink")].join("\n"), context);
  assert.equal(context.sessionEntryFromLocation(), null);
  context.location = new URL(marker);
  assert.equal(context.sessionEntryFromLocation().ticket, "");
  assert.notEqual(context.sessionEntryFromLocation().fromHistory, true);
  assert.equal(context.readPastedSessionLink(marker), null);
  assert.equal(context.readPastedSessionLink(complete.replace("7802", "7999")), null);
  assert.equal(context.readPastedSessionLink(complete).instance, "secondary");
  context.location = new URL(complete);
  assert.equal(context.sessionEntryFromLocation().instance, "secondary");
  assert.deepEqual(JSON.parse(JSON.stringify(history.state)), { tgSessionInstance: "secondary" });
  assert.equal(history.url.href, origin + "/?page=settings");
  context.location = history.url;
  assert.deepEqual({ ...context.sessionEntryFromLocation() }, { instance: "secondary", ticket: "", fromHistory: true });
  history.state.existing = 1;
  context.rememberSessionEntry(null);
  assert.deepEqual(JSON.parse(JSON.stringify(history.state)), {existing:1});
  context.location=history.url;
  assert.equal(context.sessionEntryFromLocation(),null);
});

test("浏览器前进后退只切换页面，随后刷新和入桌不丢本页所选助手，也不复活旧会话", () => {
  const vm = require("node:vm");
  for (const instance of ["api", "secondary", "primary"]) {
    const history = {
      state: null,
      replaceState(state, _, url) { this.state = state; ctx.location = new URL(url); },
      pushState(state, _, url) { this.replaceState(state, _, url); },
    };
    const ctx = vm.createContext({ URL, history, location: new URL("http://127.0.0.1:7802/"),
      el: () => ({ value: "holdem" }), roomPage: "create", state: { sessionToken: null },
      selectWorkspace() {}, chooseGame() {}, gameCatalog: [{ id: "holdem" }],
      sessionEntry: null, selectedAgentInstance: instance });
    vm.runInContext(["rememberManualAgentInstance", "manualAgentInstanceFromHistory",
      "sessionEntryFromLocation", "writeWorkspaceUrl", "restoreWorkspaceUrl"].map(functionSource).join("\n"), ctx);
    const reload = () => ctx.sessionEntryFromLocation()?.instance ?? ctx.manualAgentInstanceFromHistory() ?? "primary";
    ctx.writeWorkspaceUrl("settings");
    ctx.rememberManualAgentInstance(instance);
    assert.equal(reload(), instance);
    for (const old of [null, { tgAgentInstance: "secondary" }, { tgSessionInstance: "primary" }]) {
      history.replaceState(old, "", "http://127.0.0.1:7802/?room=join");
      ctx.restoreWorkspaceUrl({ type: "popstate" });
      assert.equal(reload(), instance);
      assert.equal(ctx.sessionEntryFromLocation(), null);
      ctx.state.sessionToken = "never-save-credentials";
      ctx.writeWorkspaceUrl("game", true);
      assert.equal(reload(), instance);
      assert.ok(!JSON.stringify(history.state).includes("never-save"));
      ctx.state.sessionToken = null;
    }
    ctx.sessionEntry = { instance: "secondary", ticket: "secret-not-in-history" };
    ctx.selectedAgentInstance = "secondary";
    history.replaceState({ tgAgentInstance: "api", tgReturn: { room: "join" } }, "", "http://127.0.0.1:7802/?page=settings");
    ctx.restoreWorkspaceUrl({ type: "popstate" });
    assert.deepEqual({ ...ctx.sessionEntryFromLocation() }, { instance: "secondary", ticket: "", fromHistory: true });
    assert.deepEqual(JSON.parse(JSON.stringify(history.state)), { tgSessionInstance: "secondary", tgReturn: { room: "join" } });
    assert.equal(ctx.roomPage, "join");
    ctx.sessionEntry = { instance: "primary", ticket: "", missingFragment: true };
    ctx.selectedAgentInstance = "primary";
    history.replaceState({ tgAgentInstance: "api", tgSessionInstance: "secondary" }, "", "http://127.0.0.1:7802/?page=studio");
    ctx.restoreWorkspaceUrl({ type: "popstate" });
    assert.equal(ctx.location.searchParams.get("page"), "studio");
    assert.deepEqual({ ...ctx.sessionEntryFromLocation() }, { ...ctx.sessionEntry });
    assert.equal(ctx.manualAgentInstanceFromHistory(), null);
    assert.equal(history.state.tgSessionInstance, undefined);
  }
});

test("连接摘要按真实消息去向分开显示原会话、模型来源、桌面转发和独立会话",()=>{
  const vm=require("node:vm");
  const ctx=vm.createContext({});
  vm.runInContext(functionSource("sessionRoute"),ctx);
  const route=(state,source="game_session",host="codex")=>ctx.sessionRoute({host,state},source);
  assert.equal(ctx.sessionRoute(null,"game_session"),"");
  assert.match(route("connected"),/指定的 Codex 游戏会话.*桌面聊天可能不会实时刷新/);
  assert.match(route("connected","bound_session"),/只跟随原聊天.*不会发回/);
  assert.match(route("connected","host_default"),/独立游戏会话/);
  assert.match(route("desktop_game"),/桌面转发.*消息发到这段聊天/);
  assert.match(route("desktop_game"),/私测消息.*牌况.*不转发自由聊天、人格或模块/);
  assert.match(route("desktop_test_only"),/不能上桌/);
  assert.match(route("resume_on_play","","claude_code"),/Claude Code/);
  assert.equal(route("connected","","unknown"),"");
  assert.equal(route("connected",null),"");
});

test("有授权、在桌或正操作时不能用新会话链接覆盖当前设备",()=>{
  const vm=require("node:vm");
  const ctx=vm.createContext({agentLoading:null,seatDeparture:null,modelBindingBusy:false,state:{studioBusy:false},agentConnection:{}});
  vm.runInContext(functionSource("canImportSessionLink"),ctx);
  const ready={canSelectAgent:true};
  assert.equal(ctx.canImportSessionLink(ready),true);
  for(const gate of [{busy:true},{canSelectAgent:false},{approvalUrl:"pending"},{seatSlotOccupied:true},{canDisconnect:true}]){
    assert.equal(ctx.canImportSessionLink({...ready,...gate}),false);
  }
});

test("结算按各池权威份额显示，区分赢家、平分零头、退回和未亮牌", () => {
  const vm = require("node:vm");
  const { evaluateBest } = require("../src/game/holdem.cjs");
  const context = vm.createContext({});
  vm.runInContext([functionSource("winningHandLabel"), functionSource("handResult")].join("\n"), context);
  context.playerName = s => s.player_identity.nickname;
  const seats = ["小鱼", "阿七"].map((nickname, index) => ({
    player_id: "p" + index, seat_index: index, player_identity: { nickname }, locally_hidden: {},
  }));
  const layout = (reason, pots, refunds = []) => context.handResult({
    status: "complete", finish_reason: reason, settlement: { pots, refunds },
  }, seats);
  const award = (player_id, amount) => ({ player_id, amount });
  const twoPair = evaluateBest(["Jc", "Ts", "Td", "3s", "8c", "5c", "Jh"]);
  const winningPot = { awards: [award("p0", 40)], winning_hand: twoPair };
  const showdown = layout("showdown", [winningPot]);
  assert.equal(showdown.title, "小鱼 赢得 40 筹码");
  assert.equal(layout("showdown", [{ awards: [award("private-id", 8)] }]).title, "已离桌玩家 赢得 8 筹码");
  assert.match(showdown.detail, /摊牌 · 两对（J、10）/);
  const board = ["Jd", "6c", "As", "Kc", "9d"];
  const evaluations = {
    p0: evaluateBest([...board, "2d", "Qc"]),
    p1: evaluateBest([...board, "Td", "4s"]),
  };
  const highCard = context.handResult({ status: "complete", settlement: {
    reason: "showdown", evaluations, pots: [{
      eligible_player_ids: ["p0", "p1"], awards: [award("p0", 40)], winning_hand: evaluations.p0,
    }],
  } }, seats);
  assert.match(highCard.detail, /Q 胜 J/);
  const fold = layout("all_others_folded", [{ awards: [award("p1", 4)] }], [award("p1", 12)]);
  assert.equal(fold.title, "阿七 赢得 4 筹码");
  assert.equal(fold.detail, "其他玩家弃牌 · 阿七 未获跟注，退回 12 筹码");
  const splitPot = { awards: [award("p0", 5), award("p1", 4)], winning_hand: twoPair };
  const split = layout("showdown", [splitPot]);
  assert.match(split.title, /小鱼 分得 5 筹码 · 阿七 分得 4 筹码/);
  assert.match(split.detail, /平分底池/);
  const side = layout("showdown", [splitPot, { awards: [award("p1", 12)], winning_hand: twoPair }]);
  assert.equal(side.title, "小鱼 赢得 5 筹码 · 阿七 赢得 16 筹码");
  assert.match(side.detail, /主池 小鱼 5、阿七 4.*边池 1 阿七 12/);
  const compact = context.handResult({ status: "complete", settlement: {
    pots: [splitPot, { awards: [award("p1", 12)] }], refunds: [award("p1", 2)],
  } }, seats, true);
  assert.equal(compact.title, "派奖 21 · 1 席得 5、2 席得 16");
  assert.equal(compact.detail, "主池 9 · 边池 12 · 退回 2");
  seats[1].player_identity.nickname = "小鱼";
  assert.match(layout("showdown", [winningPot]).title, /小鱼（第 1 席）/);
  seats[0].locally_hidden.seat = true;
  assert.equal(layout("showdown", [winningPot]).title, "第 1 席 赢得 40 筹码");
  assert.equal(context.handResult({ status: "active", settlement: { pots: [winningPot] } }, seats), null);
  assert.equal(context.handResult({ status: "complete" }, seats).title, "本手已结束");
  assert.equal(layout("showdown", [{ awards: [null] }]).detail, "暂无派奖明细");
  assert.equal(layout("showdown", [{ awards: [award("p0", "40")] }]).detail, "暂无派奖明细");
});

test("桌面把十点显示为 10，暗牌没有可读点数或花色", () => {
  const vm = require("node:vm");
  const context = vm.createContext({ document: { createElement: () => ({
    dataset: {}, classList: { add() {} }, setAttribute(name, value) { this[name] = value; },
  }) } });
  const card = vm.runInContext(`(${functionSource("cardNode")})`, context);
  for (const code of ["Td", "10d"]) {
    const ten = card(code);
    assert.equal(ten.textContent, "10♦");
    assert.equal(ten.dataset.rank, "10");
    assert.equal(ten["aria-label"], "10 方块");
  }
  const back = card(null);
  assert.equal(back["aria-label"], "暗牌");
  assert.deepEqual(back.dataset, {});
});

test("逐字段预览使用字素和纯文本，继承切换不擦掉独立编辑", () => {
  const vm = require("node:vm"), nodes = new Map();
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, { value: "", checked: false, textContent: "", dataset: {} });
    return nodes.get(id);
  };
  const state = { studioScope: "holdem" };
  const context = vm.createContext({ el, state, segmenter: new Intl.Segmenter(undefined, { granularity: "grapheme" }) });
  vm.runInContext(`${functionSource("graphemeLength")}\n${functionSource("renderStudioPreview")}`, context);
  for (const [key, value] of [["name", "<img src=x>"], ["avatar", "👨‍👩‍👧‍👦"], ["persona", "👨‍👩‍👧‍👦"]]) {
    el(`ai-profile-${key}`).value = value;
    el(`ai-holdem-${key}`).value = `独立${key}`;
    el(`ai-inherit-${key}`).checked = true;
  }
  vm.runInContext("renderStudioPreview()", context);
  assert.equal(el("ai-preview-name").textContent, "<img src=x>");
  assert.equal(el("ai-preview-name").innerHTML, undefined);
  assert.equal(el("ai-preview-avatar").textContent, "👨‍👩‍👧‍👦");
  assert.equal(el("ai-global-persona-count").textContent, "1/500");
  assert.equal(el("ai-holdem-persona-count").textContent, "1/500");
  for (const key of ["name", "avatar", "persona"]) {
    assert.equal(el(`ai-holdem-${key}`).value, `独立${key}`);
    assert.equal(el(`ai-holdem-${key}`).hidden, true);
    assert.equal(el(`ai-effective-${key}`).hidden, false);
    assert.equal(el(`ai-effective-${key}`).textContent, el(`ai-profile-${key}`).value);
  }
  el("ai-inherit-name").checked = false;
  el("ai-inherit-persona").checked = false;
  el("ai-holdem-persona").value = "";
  vm.runInContext("renderStudioPreview()", context);
  assert.equal(el("ai-preview-name").textContent, "独立name");
  assert.equal(el("ai-holdem-name").hidden, false);
  assert.equal(el("ai-effective-name").hidden, true);
  assert.equal(el("ai-preview-avatar").textContent, "👨‍👩‍👧‍👦");
  assert.equal(el("ai-holdem-persona-count").textContent, "0/500");
  state.studioScope = "global";
  vm.runInContext("renderStudioPreview()", context);
  assert.equal(el("ai-preview-name").textContent, "<img src=x>");
  assert.equal(el("ai-holdem-name").value, "独立name");
});

test("下注尺寸由玩家展开，同修订保留编辑，新修订和新手关闭并重置", () => {
  const vm = require("node:vm"), nodes = new Map();
  const node = () => ({ value: "", get validity() { return { valid: this.value !== "" }; }, dataset: {}, setAttribute(k, v) { this[k] = v; },
    addEventListener(k, fn) { this[k] = fn; }, replaceChildren(...items) { this.children = items; }, focus() {} });
  const el = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const context = vm.createContext({ el, state:{}, document: { createElement: node }, ACTION_LABELS: { raise: "加注" }, Date });
  context.actionClocks = new WeakMap();
  context.play = require("../web/table/table-experience.js");
  vm.runInContext([functionSource("configureSizing"), functionSource("openSizing"), functionSource("remainingActionMs"), functionSource("renderActions")].join("\n"), context);
  context.view = { hand: { status: "active", hand_id: "hand-one", revision: 1 }, action_panel: { is_actor: true, hand_id: "hand-one", expected_revision: 1,
    legal_actions: [{ type: "raise", min_to: 7, max_to: 151 }], action_deadline_at: null } };
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-amount").value, "7");
  assert.equal(el("raise-slider").min, "7");
  assert.equal(el("raise-slider").max, "151");
  assert.equal(el("raise-row").hidden, true);
  const toggle = el("action-buttons").children[0];
  toggle.click({ currentTarget: toggle, detail: 0 });
  assert.equal(el("raise-row").hidden, false);
  assert.equal(toggle["aria-expanded"], "true");
  el("raise-amount").value = "29";
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-amount").value, "29");
  assert.equal(el("raise-slider").value, "29");
  assert.equal(el("raise-row").hidden, false);
  context.state.checkingTurn = true;
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("actions").dataset.canAct,"false");
  assert.equal(el("actions").dataset.checking,"true");
  assert.ok(el("action-buttons").inert && el("raise-row").inert);
  assert.match(el("action-deadline").textContent,/正在核对/);
  context.state.checkingTurn = false;
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-row").inert,false);
  assert.equal(el("raise-row").hidden,false);
  assert.equal(el("raise-amount").value,"29");
  el("raise-amount").value = "";
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-amount").value, "", "同一行动的轮询不能把空草稿替换为最小下注");
  context.view.action_panel.expected_revision = 2;
  context.view.hand.revision = 2;
  context.view.action_panel.legal_actions[0].min_to = 13;
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-amount").value, "13");
  assert.equal(el("raise-row").hidden, true);
  el("raise-amount").value = "51";
  context.view.action_panel.hand_id = "hand-two";
  context.view.hand.hand_id = "hand-two";
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-amount").value, "13");
  context.view.action_panel.is_actor = false;
  vm.runInContext("renderActions(view)", context);
  assert.equal(el("raise-row").hidden, true);
});

test("下注确认拒绝无效输入，使用浏览器解析的完整整数提交", () => {
  const vm = require("node:vm");
  const sent = [];
  const input = { value: "", valueAsNumber: NaN, valid: false, reportValidity() { return this.valid; } };
  const elements = { "raise-submit": {}, "raise-amount": input,
    "raise-row": { hidden: false, dataset: { hand: "h", revision: "1", action: "bet" } } };
  const state = { view: { action_panel: { is_actor: true, hand_id: "h", expected_revision: 1 } } };
  const submit = vm.runInNewContext("(" + functionSource("submitSizedAction") + ")", { state, el: id => elements[id],
    submitAction: (type, amount) => sent.push({ type, amount }) });
  for (const [raw, number, valid] of [["4.9", 4.9, false], ["", NaN, false],
    ["1", 1, false], ["201", 201, false], ["2e1", 20, true]]) {
    Object.assign(input, { value: raw, valueAsNumber: number, valid });
    submit();
  }
  assert.deepEqual(sent, [{ type: "bet", amount: 20 }]);
});

test("聊天行动提醒跟随权威倒计时，过时、断线或换手不再催促", () => {
  const vm = require("node:vm"), nodes = new Map();
  const el = id => {
    if (!nodes.has(id)) nodes.set(id,{dataset:{},textContent:""});
    return nodes.get(id);
  };
  const view = {room:{hand_index:5},hand:{status:"active",hand_id:"h",revision:1,street:"flop"},
    action_panel:{is_actor:true,hand_id:"h",expected_revision:1,legal_actions:[{type:"check"}],action_deadline_at:999000}};
  const actionClocks = new WeakMap([[view, 15100]]);
  const context = vm.createContext({el,view,state:{},actionClocks,Date:{now:()=>10000},showWorkspaceTurn() {}});
  context.play = require("../web/table/table-experience.js");
  vm.runInContext(functionSource("remainingActionMs")+"\n"+functionSource("showChatTurn"),context);
  const observe = (mode, message, kind="connected") => {
    context.showChatTurn(kind,view);
    assert.equal(el("return-to-action").dataset.turn,mode);
    assert.equal(el("turn-return").textContent,message);
  };
  observe("mine","轮到你 · 6 秒");
  assert.equal(el("turn-context").textContent,"翻牌 · 可过牌");
  actionClocks.set(view,15000);
  observe("urgent","轮到你 · 5 秒");
  observe("syncing","同步中 · 计时继续","syncing");
  assert.equal(el("turn-context").textContent,"");
  actionClocks.set(view,9800);
  observe("syncing","等待牌桌确认");
  view.action_panel.legal_actions = [];
  observe("waiting","第 5 手 · 等待行动");
  view.hand.status="complete";
  observe("waiting","本手已结算");
  view.room.hand_active = true;
  observe("waiting","本手结算中");
  context.showChatTurn("idle",null);
  assert.equal(el("turn-return").textContent,"");
  assert.match(html,/id="turn-return" aria-live="off"/);
  assert.match(html,/<button type="button" class="table-jump" id="return-to-action" aria-controls="actions"/);
});

test("重连摘要只在重新获得投影时出现，心跳不抹掉，行动后及离桌清除", () => {
  const vm = require("node:vm");
  const notice={textContent:"",hidden:true}, table={dataset:{stale:"true"}};
  const context = vm.createContext({el:id=>id==="table-main"?table:notice, play:require("../web/table/table-experience.js")});
  vm.runInContext(functionSource("showRecovery"),context);
  const a={room:{room_id:"one",game_id:"holdem",hand_index:2},viewer_seat_id:"a",
    hand:{hand_id:"hand",revision:1,status:"active",pot_total:3},action_panel:{is_actor:false}};
  const b={...a,hand:{...a.hand,revision:2,pot_total:8},action_panel:{is_actor:true}};
  context.showRecovery(a,b);
  assert.equal(notice.hidden,false);
  assert.equal(notice.textContent,"已恢复 · 底池 3 → 8 · 轮到你");
  table.dataset.stale="false";
  context.showRecovery(b,structuredClone(b));
  assert.equal(notice.hidden,false);
  context.showRecovery(b,{...b,hand:{...b.hand,revision:3}});
  assert.equal(notice.hidden,true);
  assert.equal(notice.textContent,"");
  table.dataset.stale="true";
  context.showRecovery(a,b);
  context.showRecovery(null,null);
  assert.equal(notice.hidden,true);
  assert.equal(notice.textContent,"");
});

test("倒计时不反复广播，读屏仅在行动归属变化时更新", () => {
  assert.match(html, /id="action-deadline"[^>]*role="timer"[^>]*aria-live="off"/);
  assert.match(html, /id="action-turn-status"[^>]*role="status"[^>]*aria-live="polite"/);
  const vm = require("node:vm"), nodes = new Map();
  const node = () => ({ value: "", validity: { valid: true }, dataset: {}, setAttribute() {}, addEventListener() {}, replaceChildren() {} });
  const el = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  let spoken = "", announcements = 0;
  Object.defineProperty(el("action-turn-status"), "textContent", {
    get: () => spoken, set: value => { spoken = value; announcements++; },
  });
  const context = vm.createContext({ el, state:{}, document: { createElement: node }, ACTION_LABELS: { raise: "加注" }, Date });
  context.actionClocks = new WeakMap();
  context.play = require("../web/table/table-experience.js");
  vm.runInContext([functionSource("configureSizing"), functionSource("openSizing"), functionSource("remainingActionMs"), functionSource("renderActions")].join("\n"), context);
  context.view = { hand: { status: "active", hand_id: "hand-one", revision: 1 }, action_panel: { is_actor: true, hand_id: "hand-one", expected_revision: 1,
    legal_actions: [{ type: "raise", min_to: 7, max_to: 151 }], action_deadline_at: Date.now() + 10000 } };
  vm.runInContext("renderActions(view)", context);
  assert.equal(spoken, "轮到你行动");
  const deadlineText = el("action-deadline").textContent;
  context.view.action_panel.action_deadline_at += 3000;
  vm.runInContext("renderActions(view)", context);
  assert.notEqual(el("action-deadline").textContent, deadlineText);
  assert.equal(announcements, 1, "倒计时文字变化不重复广播相同行动归属");
  context.view.action_panel.is_actor = false;
  vm.runInContext("renderActions(view)", context);
  assert.equal(spoken, "等待其他玩家行动");
  assert.equal(announcements, 2);
  context.view.hand.status = "settled";
  vm.runInContext("renderActions(view)", context);
  assert.equal(spoken, "准备好后开始下一手");
  assert.equal(announcements, 3);
  vm.runInContext("renderActions(view)", context);
  assert.equal(announcements, 3);
  context.view.hand.status = "active";
  const viewer = { is_viewer:true, in_hand:false, connected:true, stack:150 };
  context.view.seats = [viewer];
  for (const [state, label] of [["SIT_OUT","回到牌桌"], ["SEATED","我准备好了"], ["READY","已准备下一手"]]) {
    viewer.state = state;
    vm.runInContext("renderActions(view)", context);
    assert.ok(spoken.includes("本手旁观") && spoken.includes(label));
    assert.match(el("action-deadline").textContent, /对方剩余/);
  }
  viewer.in_hand = true;
  vm.runInContext("renderActions(view)", context);
  assert.equal(spoken, "等待其他玩家行动");
});

test("AI 工作室显式读写本机档案与继承覆盖，能力和记忆不伪装为已交付", () => {
  const studioAt = html.indexOf('id="ai-studio-main"');
  const settingsAt = html.indexOf('id="config-main"');
  const studio = html.slice(studioAt, settingsAt);
  assert.ok(studioAt > 0 && settingsAt > studioAt);
  for (const id of ["ai-profile-name", "ai-profile-avatar", "ai-profile-persona",
    "ai-behavior-default", "ai-behavior-custom", "ai-max-speeches", "ai-max-wait"]) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} 必须恰好一份`);
  }
  assert.match(studio, /id="ai-max-speeches"[^>]*value="6"/);
  assert.match(studio, /id="ai-max-wait"[^>]*value="25"/);
  const order = ["ai-holdem-panel", "ai-preview-panel", "ai-global-behavior-panel", "ai-modules-panel", "ai-archive"];
  assert.deepEqual(order.map(id => studio.indexOf('id="' + id + '"')).sort((a, b) => a - b),
    order.map(id => studio.indexOf('id="' + id + '"')));
  assert.match(studio, /id="ai-module-add"/);
  assert.match(studio, /data-field="scope"/);
  assert.doesNotMatch(studio, /type="file"|<button[^>]*>\s*(?:安装|训练|打开市场)/);
  for (const action of ["read", "save", "restore", "import"]) assert.match(studio, new RegExp(`id="ai-profile-${action}"`));
  for (const key of ["name", "avatar", "persona"]) assert.match(studio, new RegExp(`id="ai-inherit-${key}"`));
  for (const scope of ["global", "holdem", "modules"]) {
    assert.match(studio, new RegExp(`<button\\b(?=[^>]*id="ai-${scope}-tab")(?=[^>]*role="tab")[^>]*>`));
    assert.match(studio, new RegExp(`id="ai-${scope}-panel"[^>]*role="tabpanel"`));
  }
  assert.match(js, /wired_to_table_ai:\s*agentUiView\(\)\.approved/);
  assert.doesNotMatch(js, /writeLocalPreference\(AI_STUDIO_STORAGE_KEY/);
  assert.match(js, /AI_STUDIO_STORAGE_KEY\s*=\s*"tokengold\.ai-studio\.v1"/);
});

test("主题和字号是有界本机偏好，不与席位会话共用持久存储", () => {
  for (const scope of ["connection", "appearance"]) {
    assert.match(html, new RegExp(`<button\\b(?=[^>]*id="settings-${scope}-tab")(?=[^>]*role="tab")[^>]*>`));
    assert.match(html, new RegExp(`id="${scope}-panel"[^>]*role="tabpanel"`));
  }
  assert.match(html, /data-theme="system" data-font-size="medium"/);
  assert.match(html, /id="appearance-theme"[\s\S]*?value="system"[\s\S]*?value="light"[\s\S]*?value="dark"/);
  assert.match(html, /id="appearance-font-size"[\s\S]*?value="small"[\s\S]*?value="medium"[\s\S]*?value="large"/);
  assert.match(css, /:root\[data-resolved-theme="dark"\]/);
  assert.match(css, /:root\[data-font-size="small"\]/);
  assert.match(css, /:root\[data-font-size="large"\]/);
  assert.match(js, /APPEARANCE_STORAGE_KEY\s*=\s*"tokengold\.appearance\.v1"/);
  assert.match(js, /sessionStorage\.setItem\(SESSION_STORAGE_KEY, token\)/,
    "会话令牌继续只使用标签页级 sessionStorage");
  assert.doesNotMatch(js, /localStorage\?*\.setItem\(SESSION_STORAGE_KEY|localStorage\.setItem\(SESSION_STORAGE_KEY/,
    "席位会话令牌不得进入外观偏好的 localStorage");
});

test("席位由当前查看者和实际 1–4 席生成视觉位置，单挑不是固定身份布局", () => {
  assert.match(js, /1:\s*\["bottom"\]/);
  assert.match(js, /2:\s*\["bottom",\s*"top"\]/);
  assert.match(js, /3:\s*\["bottom",\s*"left",\s*"right"\]/);
  assert.match(js, /4:\s*\["bottom",\s*"left",\s*"top",\s*"right"\]/);
  assert.match(js, /findIndex\(\(seat\) => seat\.is_viewer\)/);
  assert.match(js, /li\.dataset\.position = position/);
  assert.doesNotMatch(css, /data-seat(?:-id)?=["']?[abcd]["']?/i,
    "CSS 不得按固定 a/b/c/d 身份摆座位");
});

test("椭圆牌桌在窄屏仍按查看者摆座，行动区与同一份公共聊天可互达", () => {
  assert.match(css, /color-scheme:\s*light/);
  assert.match(css, /\.table-felt\s*\{[\s\S]*?border-radius:\s*50%/);
  for (const position of ["top", "bottom", "left", "right"]) {
    assert.match(css, new RegExp(`\\.seat\\[data-position="${position}"\\]`));
  }
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.board-area\s*\{[^}]*grid-row:\s*2/);
  assert.match(html, /id="open-table-chat" aria-controls="timeline"/);
  assert.match(html, /id="return-to-action" aria-controls="actions"/);
  assert.match(css, /\.actions\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.seat-bubble\[data-speaker="SEAT_AI"\]/);
  assert.match(css, /\.bubble\[data-speaker="SEAT_AI"\]/);
});

test("机器视图说明当前工作面、席数与设置开合且不恢复旧牌桌接口", () => {
  assert.match(js, /surface:\s*state\.workspace === "game" && state\.sessionToken === null \? "setup" : state\.workspace/);
  assert.match(js, /seat_count:\s*state\.view\?\.seats\?\.length \?\? 0/);
  assert.match(js, /settings_open:\s*state\.workspace === "settings",/);
  assert.match(js, /advanced_connection_open:\s*state\.workspace === "settings"[\s\S]*?model-connection-panel/);
  assert.match(js, /studio_open:\s*state\.workspace === "studio"/);
  assert.match(js, /scope_confirmation_open:\s*el\("scope-gate"\)\.hidden === false/);
  assert.doesNotMatch(js, /\/api\/table\//, "不能恢复旧固定席位 API");
  assert.doesNotMatch(js, /URLSearchParams|location\.search/, "不能恢复 URL 凭据入口");
});
