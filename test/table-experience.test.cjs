"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const fs = require("node:fs");
const { capabilities, reviewLines, describeStep, netLabel, risk, riskPrompt } = require("../web/table/table-experience.js");
const { reviewChat, replyTime, pairedSpeech } = require("../web/table/table-experience.js");

test("全下、最大尺寸、短筹跟注与可过牌时弃牌均拦截，过期确认作废", async () => {
  const nodes = {}, el = id => nodes[id] ??= { addEventListener(name, fn) { this[name] = fn; },
    showModal() { this.open = true; }, close() { this.open = false; } };
  const panel = { legal_actions: [{ type:"check" }, { type:"all_in", to: 90 }], hand_id:"hand-2", is_actor:true, expected_revision:1 };
  const prompt = riskPrompt(el);
  const warning = risk(panel, "fold");
  assert.match(warning.title, /免费过牌/);
  assert.ok(risk(panel, "raise", 90));
  assert.ok(risk(panel, "all_in", 90));
  assert.equal(risk(panel, "bet", 80), null);
  assert.equal(risk(panel, "check"), null);
  assert.ok(risk({legal_actions:[{type:"call",amount:4,all_in:true}]}, "call"));
  const pending = prompt.ask(warning, panel, 12000);
  prompt.update({ ...panel, expected_revision: 2 }, 10000);
  el("risk-confirm").click();
  assert.equal(await pending, false);
  assert.equal(el("action-risk").open, false);
  const valid = prompt.ask(warning, panel, 6000);
  el("risk-confirm").click();
  assert.equal(await valid, true);
});

test("多人比牌以席号区分同名，遮蔽隐藏者，过期或取消的选择不能跨局提交", async () => {
  const nodes = {};
  const doc = { createElement: () => ({ ownerDocument: doc, children: [], dataset: {},
    set textContent(value) { this.label = value; this.children = []; },
    addEventListener(name, fn) { this[name] = fn; }, append(...items) { this.children.push(...items); },
    showModal() { this.open = true; }, close() { this.open = false; } }) };
  const el = id => nodes[id] ??= doc.createElement();
  const seats = ["me","p2","p3","p4"].map((player_id, seat_index) => ({
    player_id, seat_index, is_viewer: !seat_index, in_hand: true, player_identity: { nickname: "同名" },
    locally_hidden: { seat: seat_index === 3 },
  }));
  const panel = { hand_id: "h", expected_revision: 3, is_actor: true,
    legal_actions: ["p4", "p2", "p3"].map(target_player_id => ({type:"compare", target_player_id, amount:8})) };
  const prompt = riskPrompt(el);
  const options = el("compare-targets");
  const pending = prompt.choose(panel, 9000, seats);
  assert.deepEqual(options.children.map(row => [row.dataset.targetSeat, ...row.children.map(c => c.label)]),
    [["2", "第 2 席 · 同名", "比牌 8"], ["3", "第 3 席 · 同名", "比牌 8"], ["4", "第 4 席 · 已隐藏", "比牌 8"]]);
  const stale = options.children[0];
  assert.equal(await prompt.choose(panel, 5000, seats), false);
  el("risk-confirm").click();
  assert.equal(el("action-risk").open, true);
  el("action-risk").cancel();
  assert.equal(await pending, false);
  assert.equal(options.children.length, 0);
  for (const invalidate of [
    () => prompt.update({...panel, hand_id:"next"}, 3000, seats),
    () => prompt.update({...panel, expected_revision:4}, 3000, seats),
    () => prompt.update({...panel, is_actor:false}, 3000, seats),
    () => prompt.update({...panel, legal_actions:panel.legal_actions.slice(1)}, 3000, seats),
    () => prompt.update(panel, 3000, seats.slice(0,3)),
    () => prompt.update(panel, 0, seats),
    () => prompt.close(),
  ]) {
    const choice = prompt.choose(panel, 5000, seats);
    invalidate();
    assert.equal(await choice, false);
    assert.equal(el("action-risk").open, false);
  }
  const valid = prompt.choose(panel, 3000, seats);
  stale.click();
  prompt.update(panel, 1500, seats);
  assert.equal(el("action-risk").open, true);
  options.children[1].click();
  assert.equal(await valid, "p3");
  assert.equal(await prompt.choose(panel, 0, seats), false);
  assert.equal(await prompt.choose(panel, 5000, seats.slice(0,2)), false);
});

test("复盘摘要按席去重，隐藏和本手外的消息不计入，也不导出聊天或身份", () => {
  const { receipt } = require("../web/table/table-experience.js");
  const seats = [{seat_id:"own-private", nickname:"不导出昵称", net:7}, {seat_id:"second", net:-7}];
  const own = { speaker_type:"SEAT_AI", hand_index:3, seat_id:"own-private", text:"不导出正文" };
  const report = receipt([{seats,hand_index:3}], "own-private", [own, own, { ...own, seat_id:"second", hidden:true },
    {...own, seat_id:"spectator"}, { ...own, seat_id:"second", hand_index:2 }]);
  assert.match(report.summary, /1 手 · 本席合计 \+7/);
  assert.match(report.text, /可见 AI 发言席数 1\/2/);
  assert.doesNotMatch(report.text, /own-private|second|不导出/);
});

test("桌面实战、仅私测与独立游戏会话的能力说明保持区别", () => {
  const agent = { approved: true, deviceDriverReady: true, gameSession: { state: "desktop_game" } };
  assert.match(capabilities(agent), /仅本机德扑.*8.*读不到聊天原文.*不会发送/);
  assert.match(capabilities({ ...agent, companionCards: true }), /炸金花.*快捷提问.*不会发送/);
  assert.match(capabilities({ ...agent, busy: true }), /连接后/);
  agent.gameSession.state = "desktop_test_only";
  assert.match(capabilities(agent), /仅供私测/);
  agent.gameSession.state = "connected";
  assert.match(capabilities(agent), /以本席接入时读取/);
  const bound = { ...agent, companion: { settings: { source: "game_session" } } };
  assert.match(capabilities(bound), /^指定的游戏会话.*公开对话/);
  assert.match(capabilities(agent), /^独立游戏会话/);
  assert.match(capabilities({ ...agent, driverReady: true, seatProfileRevision: 5 }), /本席使用/);
  assert.doesNotMatch(capabilities({ ...agent, approved: false }), /本席使用/);
});

test("比牌回放显示发起、目标和出局席，旧记录仍可阅读", () => {
  const seats = new Map([[2, "小墨"], [4, "小五"]]);
  const event = { action: "compare", seat: 4, paid: 2 };
  assert.equal(describeStep(event, seats, { compare: "比牌" }), "小五 · 比牌 2");
  assert.equal(describeStep({ ...event, target: 2, eliminated: 4 }, seats, { compare: "比牌" }), "小五 与 小墨 比牌 2，小五 出局");
});

test("复盘的回应号按当手可见发言排列，显示当时牌局变化，不拼接隐藏或跨手原话", () => {
  const base = {hand_index:2, seat_id:"a", player_id:"p", player_nickname:"山", speaker_type:"PLAYER"};
  const ask = {...base, sequence:8, reply_sequence:11, text:"搭档，这手怎么看？"};
  const reply = {...base, speaker_type:"SEAT_AI", text:"看涨。", sequence:11, question_sequence:8, basis_change:"wager"};
  const before = {...base, sequence:7,text:"我先说的"};
  const prior = {...base, sequence:2,hand_index:1,text:"上手"};
  const lines = (q, change={}, hidden=true) => reviewLines([prior,{...before,hidden},q,{...reply,...change}],2);
  assert.equal(lines(ask).at(-1),"山 的搭档（回应第 1 条「看局势」 · 下注已变） · 看涨。");
  assert.match(lines(ask,{late:true,based_on_street:"round_3"},false).at(-1),/回应第 2 条「看局势」 · 延迟 · 基于第 3 轮/);
  for (const update of [{hidden:true},{hand_index:1},{player_id:"b"},{reply_sequence:12},{seat_id:"b"}]) {
    assert.equal(lines({...ask,...update}).at(-1),"山 的搭档（下注已变） · 看涨。");
  }
  assert.deepEqual(lines(ask,{hidden:true}),["山 · 搭档，这手怎么看？"]);
});

function answeredPair(sequence, at, ms, seat = "a") {
  const visible = { hand_index: 3, seat_id: seat, player_id: "player-" + seat,
    player_nickname: "同名", hidden: false, channel: "TABLE_PUBLIC" };
  return [
    { ...visible, sequence, at, reply_sequence: sequence + 5, speaker_type: "PLAYER", text: "搭档，这手怎么看？" },
    { ...visible, sequence: sequence + 5, question_sequence: sequence, at: at + ms, speaker_type: "SEAT_AI", text: "回答" + sequence },
  ];
}

test("本席问答按提问顺序成对显示，引用号重排，纯文本全文不混入他席计时", () => {
  const me = { seat_id: "a", player_id: "player-a" }, roster = [me, { seat_id: "b" }];
  const [q1,a1] = answeredPair(10,1000,3000);
  const [q2,a2] = answeredPair(11,1020,500);
  const [other,otherReply] = answeredPair(12,1000,999,"b");
  const visible = [q1,q2,other,{...otherReply,late:true},a2,{...a1,basis_change:"wager"}];
  const full = reviewChat(visible,3,roster,me,false);
  assert.equal(full.filtered, false);
  assert.equal(full.lines.length,6);
  assert.equal(full.count,2);
  assert.match(full.lines[5],/回应第 1 条「看局势」 · 下注已变 · 提问后 3.0 秒/);
  assert.match(full.lines[3],/回应第 3 条「看局势」 · 延迟/);
  assert.doesNotMatch(full.lines[3],/提问后/);
  const mine = reviewChat(visible,3,roster,me,true);
  assert.equal(mine.filtered, true);
  assert.equal(mine.lines.length,4);
  assert.equal(mine.summary,"我的问答 2 组 · 等待中位数 1.8 秒 · 评估期间局势有变 1 组");
  assert.equal(mine.lines[1],"搭档 · 提问后 3.0 秒 · 下注已变\n回答10");
  assert.equal(mine.lines[3],"搭档 · 提问后 0.5 秒\n回答11");
  assert.deepEqual(mine.lines.filter((_,i)=>i%2===0),[q1,q2].map(q=>"你\n"+q.text));
  assert.ok(!mine.lines.join("").includes("回答12"));
  assert.deepEqual(reviewChat(visible,3,roster,me,false),full);
});

test("计时只用牌桌两个有效毫秒时间戳，缺失、倒序和其他来源不能变成零耗时", () => {
  const me = { seat_id:"a", player_id:"player-a" };
  const [q,a] = answeredPair(1,0,0);
  assert.equal(replyTime(0), "不足 0.1 秒");
  assert.equal(replyTime(99), "不足 0.1 秒");
  assert.equal(replyTime(100), "0.1 秒");
  assert.equal(replyTime(-1), "");
  const item = (question,reply) => pairedSpeech(reply,new Map([[1,question],[6,reply]]),me);
  assert.equal(item(q,a).waitMs,0);
  for (const at of [undefined,null,NaN,Infinity,-1,"0",0.25,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(item({...q,at},a).waitMs, undefined);
    assert.equal(item(q,{...a,at}).waitMs, undefined);
  }
  assert.equal(item({...q,at:2001},{...a,at:2000}).waitMs,undefined);
  const entries = [...answeredPair(1,2500,1900), ...answeredPair(20,100,7000),
    ...answeredPair(30,110,11500),...answeredPair(40,2000,-9)];
  entries[3].late = true;
  const result = reviewChat(entries,3,[me],me,true);
  assert.equal(result.summary,"我的问答 4 组 · 等待中位数 7.0 秒 · 1 组无计时 · 评估期间局势有变 1 组");
  assert.doesNotMatch(result.lines.at(-1),/提问后/);
  assert.equal(reviewChat([q,{...a,at:null}],3,[me],me,true).summary,"我的问答 1 组 · 1 组无计时");
});

test("无本席可见完整问答时退出筛选，禁止按昵称、位置、隐藏项或缺失的可见性推断", () => {
  const me = { seat_id:"a", player_id:"player-a" };
  const [q,a] = answeredPair(8,500,2244);
  const common = [{hidden:true},{hidden:undefined},{hand_index:4},{channel:"PRIVATE"},{channel:undefined},
    {seat_id:"new"},{player_id:"other"}];
  const none = result => {
    assert.equal(result.filtered,false);
    assert.equal(result.count,0);
    assert.equal(result.summary,"");
    assert.ok(!result.lines.join("").includes("提问后"));
  };
  for (const change of [...common,{reply_sequence:99},{text:"普通聊天"}]) {
    none(reviewChat([{...q,...change},a],3,[me],me,true));
  }
  for (const change of [...common,{question_sequence:1}]) none(reviewChat([q,{...a,...change}],3,[me],me,true));
  for (const viewer of [null,{...me,player_id:"new"},{...me,seat_id:"new"},
    ...["player","ai","seat"].map(key=>({...me,locally_hidden:{[key]:true}}))]) {
    none(reviewChat([q,a],3,[me],viewer,true));
  }
  none(reviewChat([q,a],3,[],me,true));
  const returning = { ...me, seat_id: "returning" };
  none(reviewChat([q,a],3,[me,returning],returning,true));
  assert.equal(reviewChat([q,a],3,[me],me,true).summary,"我的问答 1 组 · 提问到公开 2.2 秒");
});

test("复盘限定手号和可见聊天，底池平分与净赢分开", () => {
  const chat = { hand_index: 1, player_nickname: "东东", speaker_type: "SEAT_AI", text: "收手吧", late: true };
  assert.deepEqual(reviewLines([chat, { ...chat, hidden: true }, { ...chat, hand_index: 3 }], 1),
    ["东东 的搭档（延迟） · 收手吧"]);
  assert.deepEqual(reviewLines([chat], 2), []);
  const result = { seats: [0, 32, -32].map((net,i) => ({seat_id: i, net})) };
  assert.deepEqual([0,1,2,3].map(id => netLabel(result, id)), ["你本手持平", "你净赢 +32", "你净输 -32", ""]);
  assert.equal(describeStep({street:"turn", board:["Th","Ac","3s","9d"]}), "转牌  10♥  A♣  3♠  9♦");
  assert.equal(describeStep({street:"round_5"}), "第 5 轮");
});

test("短筹跟注只提供一种全下入口，跨设备时钟偏差不改变剩余秒数", () => {
  const source = fs.readFileSync(require.resolve("../web/table/table.js"), "utf8");
  const code = source.slice(source.indexOf("const ACTION_LABELS ="), source.indexOf("function openSizing("));
  const node = () => ({dataset:{}, replaceChildren(...children) { this.children = children; }, addEventListener() {}});
  const nodes = {}, el = id => nodes[id] ??= node();
  const view = { hand: { status: "active",hand_id:"h",revision:1 }, seats: [], action_panel: { is_actor:true,hand_id:"h",expected_revision:1, legal_actions:[
    { type:"fold" }, { type:"call", amount:5, all_in:true }, { type:"all_in", to:5 },
  ], action_deadline_at: 8000000 } };
  const context = vm.createContext({ document:{ createElement:node }, Date: { now: () => 50 }, state:{view},
    actionClocks:new WeakMap([[view, 16050]]), view, el, play:require("../web/table/table-experience.js") });
  vm.runInContext(code + "\nrenderActions(view)", context);
  assert.deepEqual(el("action-buttons").children.map(b => b.textContent), ["弃牌","跟注 5（全下）"]);
  assert.match(el("action-deadline").textContent, /16 秒 · 超时弃牌/);
  view.action_panel.legal_actions = [{type:"check"},{type:"all_in", to:100}];
  vm.runInContext("renderActions(view)",context);
  assert.equal(el("action-buttons").children[1].dataset.action,"all_in");
  assert.match(el("action-deadline").textContent, /超时过牌/);
});

test("实时发言与复盘分开标注，已迟到、非 AI 和本地隐藏不误报",()=>{
  const {speechBasisLabel,liveSpeechLabel}=require("../web/table/table-experience.js");
  const entry={speaker_type:"SEAT_AI",after_publication:"advanced"};
  assert.equal(liveSpeechLabel(entry),"发言后局势已变");
  assert.equal(speechBasisLabel(entry),"");
  assert.equal(liveSpeechLabel({...entry,after_publication:"settled"}),"发言后已结算");
  assert.equal(liveSpeechLabel({...entry,basis_change:"wager"}),"下注已变");
  assert.equal(liveSpeechLabel({...entry,late:true}),"延迟");
  for(const other of [{hidden:true},{speaker_type:"PLAYER"},{after_publication:"unknown"}])
    assert.equal(liveSpeechLabel({...entry,...other}),"");
});

test("回看依据用评估起点，结算前发起、结算后才发起和开局前不可混用",()=>{
  const {speechReview}=require("../web/table/table-experience.js");
  const a={speaker_type:"SEAT_AI",channel:"TABLE_PUBLIC",hand_index:1,based_on_street:"turn"};
  const v={room:{game_id:"holdem",hand_index:1},hand:{status:"active",street:"river"}};
  const review=fields=>speechReview({...a,...fields},v);
  assert.deepEqual(review({late:true}),{stage:"转牌",origin:"第 1 手 · 转牌",state:"发言时已换阶段 · 仅供回顾"});
  assert.equal(review({}).state,"本手发言 · 以当前牌面为准");
  for(const [fields,label] of [
    [{basis_change:"wager"},"下注已变"],[{basis_change:"action"},"已有新动作"],
    [{after_publication:"advanced"},"发言后局势已变"]
  ]) assert.equal(review(fields).state,label+" · 仅供回顾");
  v.hand.status="complete";
  assert.equal(review({basis_change:"settled"}).origin,"第 1 手 · 转牌");
  assert.equal(review({}).state,"该手已结束 · 仅供回顾");
  assert.equal(review({based_on_settlement:true}).origin,"第 1 手 · 结算后");
  assert.equal(review({based_on_settlement:"true"}).stage,"转牌");
  assert.equal(review({hand_index:0}).origin,"开局前");
  v.room.hand_index=3;v.hand.status="active";
  assert.equal(review({late:true}).state,"该手已结束 · 仅供回顾");
  assert.equal(review({hand_index:4}).state,"牌况未确认");
  for(const fields of [{hidden:true},{speaker_type:"PLAYER"},{channel:"PRIVATE"},{hand_index:-1},{hand_index:null}])
    assert.equal(review(fields),null);
  for(const x of [null,"constructor","round_1","用户文本"]) assert.equal(review({based_on_street:x}).stage,"阶段未记录");
  v.room.game_id="zhajinhua";
  assert.equal(review({based_on_street:"round_10"}).origin,"第 1 手 · 第 10 轮");
  for(const x of ["river","round_0","round_11","round_1xx"]) assert.equal(review({based_on_street:x}).stage,"阶段未记录");
});
