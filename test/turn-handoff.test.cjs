"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const play = require("../web/table/table-experience.js");
const { ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");

function view(revision = 1, legal = [{type:"call", amount:6, to:8}]) {
  return {
    hand: { status:"active", hand_id:"H", revision, street:"preflop" }, seats: [], room: { hand_index:1 },
    action_panel: { is_actor:true, hand_id:"H", expected_revision:revision, legal_actions:legal,
      current_bet:8, action_deadline_at:16000 },
  };
}

test("聊天报本次新增投入，短筹跟注标明全下，不把目标总额当作跟注额", () => {
  assert.equal(play.turnContext(view(), 1).label,"翻牌前 · 跟注 6");
  const v = view(2, [{type:"call", amount:3, to:5, all_in:true}]);
  v.hand.street = "river";
  assert.equal(play.turnContext(v, null).label, "河牌 · 跟注 3（全下）");
  for (const amount of [undefined, 0, 0.5, -1, "4"]) {
    v.action_panel.legal_actions = [{type:"call", amount, to:8}];
    assert.equal(play.turnContext(v, 500).label, "河牌");
  }
  v.action_panel.legal_actions = [{type:"fold"}];
  assert.equal(play.turnContext(v, 500).offer, "");
  v.action_panel.legal_actions.push({type:"check"});
  assert.equal(play.turnContext(v, 500).label, "河牌 · 可过牌");
});

test("炸金花同一行动者闷牌与看牌的合法价格不同，截止不变", () => {
  const h = new ZhajinhuaHand({ id:"Z", tableId:"table", seats:["A","B"].map(id=>({id,stack:50})),
    deck:stackedDeck(["As","Kd","Ah","Qd","Ad","8c"]), now:()=>7, actionTimeoutMs:100 });
  const cue = () => play.turnContext({hand:h.publicProjection("B"), action_panel:{
    hand_id:"Z", expected_revision:h.revision, is_actor:true, legal_actions:h.legalActions("B"),
  }},100).label;
  const deadline = h.actionDeadlineAt;
  assert.equal(cue(), "第 1 轮 · 跟注 1");
  h.act({playerId:"B", type:"look"});
  assert.equal(cue(), "第 1 轮 · 跟注 2");
  assert.equal(h.actionDeadlineAt,deadline);
});

test("非本人、无动作、过期、结算、错手和旧版都不报价格", () => {
  for (const ms of [0,-1,NaN]) assert.equal(play.turnContext(view(),ms),null);
  for (const patch of [{is_actor:false},{legal_actions:[]},{hand_id:"J"},{expected_revision:0}]) {
    const v = view();
    Object.assign(v.action_panel,patch);
    assert.equal(play.turnContext(v,500),null);
  }
  const v = view();
  v.hand.status = "complete";
  assert.equal(play.turnContext(v,500),null);
});

const source = fs.readFileSync(require.resolve("../web/table/table.js"),"utf8");
function sandbox() {
  const nodes = {};
  const el = id => nodes[id] ??= {dataset:{},textContent:"",hidden:true};
  el("conn-state").dataset.state = "connected";
  const state = {sessionToken:"s",view:view(),seatId:"self"};
  state.view.viewer_seat_id="self";
  el("workspace-shell").dataset.workspace = "game";
  el("workspace-title").textContent = "私人牌桌";
  let now = 10000, task = null;
  const calls = [], paints = [];
  const c = vm.createContext({
    play, el, state, AbortSignal, actionClocks:new WeakMap(), Date:{now:()=>now},
    turnClock:null, handSubmission:null, seatDeparture:null,
    departurePrompt:{update(){state.exitUpdates=(state.exitUpdates??0)+1;}},
    document:{title:""}, tableShield:{enabled:false}, roomPage:"create",
    actionPrompt:{update(){},ask:async()=>true}, act:async(...args)=>{
      calls.push(args);
      return {ok:true,result:{result:{accepted:true,hand_id:args[1].hand_id,revision:args[1].expected_revision+1}}};
    },
    refresh:async()=>{}, explain:e=>e.code, renderActions:(v,sent)=>paints.push([v,sent]),
    setTimeout(fn,ms) { return task = {fn,ms}; }, clearTimeout() { task=null; },
  });
  for (const name of ["rememberActionClock","remainingActionMs","showWorkspaceTurn","showChatTurn","scheduleTurnClock","returnForTurn","focusTableActions",
    "reconcileHandSubmission","clearError","submitAction"]) {
    const start = source.indexOf((name === "submitAction" ? "async " : "")+"function "+name+"(");
    assert.ok(start >= 0, name);
    vm.runInContext(source.slice(start,source.indexOf("\n}",start)+2),c);
  }
  const adopt = v => {
    c.reconcileHandSubmission(v,state.view);
    state.view = v;
  };
  const submit = (type="call",to=null) => c.submitAction(type,to,state.view.action_panel);
  return {c,el,state,adopt,submit,calls,paints,time:n=>{now=n;}, timer:()=>task};
}

test("工作室等四个页面只提示本席，标题不带牌面、手号、计时和金额，防窥不改标题", () => {
  const {c,el,state,time,calls} = sandbox();
  const strip = el("workspace-turn");
  const render = () => c.showChatTurn("connected",state.view);
  render();
  assert.equal(strip.hidden,true);
  assert.equal(c.document.title,"轮到你了 · TokenGold");
  for(const surface of ["settings","studio","profile","library"]) {
    el("workspace-shell").dataset.workspace = surface;
    el("workspace-title").textContent = surface;
    render();
    assert.equal(strip.hidden,false);
    assert.equal(strip.dataset.turn,"mine");
    assert.equal(el("workspace-turn-label").textContent,"轮到你了");
    assert.equal(el("workspace-turn-time").textContent,"6 秒");
    assert.equal(c.document.title,"轮到你了 · TokenGold");
    c.tableShield.enabled=true;
    render();
    assert.equal(c.document.title,surface+" · TokenGold");
    assert.equal(strip.hidden,false);
    c.tableShield.enabled=false;
  }
  time(11000);
  render();
  assert.equal(strip.dataset.turn,"urgent");
  assert.equal(c.document.title,"即将超时 · TokenGold");
  assert.equal(el("workspace-turn-time").textContent,"5 秒");
  time(15999); render();
  assert.equal(el("workspace-turn-time").textContent,"1 秒");
  time(16000); render();
  assert.equal(strip.hidden,true);
  assert.equal(el("workspace-turn-time").textContent,"");
  assert.equal(el("workspace-turn-label").textContent,"");
  assert.equal(c.document.title,"library · TokenGold");
  assert.deepEqual(calls,[]);
});

test("禁止在失联、未归属、提交、错版、换席、离桌与后台过期时沿用回桌入口", () => {
  for(const kind of ["session","seat","mismatch","disconnected","polling","departure","sync","sent","revision","expired","other","done","idle"]) {
    const {c,el,state,time,calls}=sandbox();
    el("workspace-shell").dataset.workspace="settings";
    el("workspace-title").textContent="设置";
    c.showChatTurn("connected",state.view);
    assert.equal(el("workspace-turn").hidden,false);
    if(kind==="session") state.sessionToken=null;
    if(kind==="seat") { state.seatId=null; state.view.viewer_seat_id=null; }
    if(kind==="mismatch") state.seatId="replacement";
    if(kind==="disconnected") state.disconnected=true;
    if(kind==="polling") state.pollingStopped=true;
    if(kind==="departure") c.seatDeparture={};
    if(kind==="sync") el("conn-state").dataset.state="syncing";
    if(kind==="sent") c.handSubmission={sent:true};
    if(kind==="revision") state.view.action_panel.expected_revision=98;
    if(kind==="expired") time(17000);
    if(kind==="other") state.view.action_panel.is_actor=false;
    if(kind==="done") state.view.hand.status="complete";
    if(kind==="idle") state.view=null;
    c.returnForTurn();
    assert.equal(el("workspace-turn").hidden,true,kind);
    assert.equal(c.document.title,"设置 · TokenGold",kind);
    assert.deepEqual(calls,[]);
  }
});

test("点回桌仅导航并定位，不点击具体行动。正常计时和旧回调使用同一入口", () => {
  const {c,el,state,calls,timer,time}=sandbox();
  const moved=[];
  const surface = el("workspace-shell").dataset;
  surface.workspace="studio";
  c.selectWorkspace = v=>{ surface.workspace=v; moved.push(v); c.showChatTurn("connected",state.view); };
  el("board").scrollIntoView=opts=>moved.push("board-"+opts.block);
  el("actions").scrollIntoView=opts=>moved.push("actions-"+opts.block);
  el("actions").focus=opts=>moved.push("focus-"+opts.preventScroll);
  c.scheduleTurnClock("connected",state.view);
  time(11000);
  timer().fn();
  assert.equal(el("workspace-turn").dataset.turn,"urgent");
  c.returnForTurn();
  assert.deepEqual(moved,["game","board-center","actions-nearest","focus-true"]);
  assert.equal(el("workspace-turn").hidden,true);
  assert.equal(el("workspace-turn-time").textContent,"");
  c.returnForTurn();
  assert.equal(moved.length,4);
  assert.deepEqual(calls,[]);
  assert.equal(state.view.hand.revision,1);
});

test("慢下行的同版心跳不可让已失效的出牌时钟复活，下一轮单独计时", () => {
  const {c,time} = sandbox();
  const a=view(), b=view(), fresh=view(2), extended=view(2);
  a.action_panel.remaining_ms=4000;
  c.rememberActionClock(a,null,10000);
  time(15000);
  b.action_panel.remaining_ms=4000;
  c.rememberActionClock(b,a,10000);
  assert.equal(c.remainingActionMs(b),0);
  fresh.action_panel.remaining_ms=3000;
  c.rememberActionClock(fresh,b,14800);
  assert.equal(c.remainingActionMs(fresh),2900);
  extended.action_panel.remaining_ms=5000;
  extended.action_panel.action_deadline_at=20000;
  c.rememberActionClock(extended,fresh,15000);
  assert.equal(c.remainingActionMs(extended),5000);
});

test("独立显示计时在最后五秒提醒、到期撤价并停止，不触发动作", () => {
  const {c,el,state,time,timer,calls} = sandbox();
  c.scheduleTurnClock("connected",state.view);
  assert.equal(timer().ms,1000);
  time(11000);
  timer().fn();
  assert.equal(el("return-to-action").dataset.turn,"urgent");
  assert.equal(el("turn-context").textContent,"翻牌前 · 跟注 6");
  time(16000);
  timer().fn();
  assert.equal(el("turn-return").textContent,"等待牌桌确认");
  assert.equal(el("turn-context").textContent,"");
  assert.equal(timer(),null);
  assert.equal(state.exitUpdates,2);
  assert.deepEqual(calls,[]);
});

test("旧帧计时器不能改写新会话、新视图或断线状态，组件缺失给出刷新提示", async () => {
  for (const change of [s=>s.sessionToken="t",s=>s.view=view(2),s=>s.disconnected=true]) {
    const {c,state,timer,paints}=sandbox();
    c.scheduleTurnClock("connected",state.view);
    change(state);
    timer().fn();
    assert.deepEqual(paints,[]);
    assert.equal(state.exitUpdates,undefined);
  }
  const {c,el,state,submit,calls}=sandbox();
  c.play={};
  c.showChatTurn("connected",state.view);
  assert.match(el("turn-return").textContent,/刷新/);
  await submit();
  assert.deepEqual(calls,[]);
});

test("出牌回执先到，旧版按钮继续锁定直至权威推进；二次加注可用", async () => {
  const {c,el,submit,calls,adopt}=sandbox();
  await submit("raise",8);
  assert.equal(el("turn-return").textContent,"正在确认出牌");
  assert.equal(el("turn-context").hidden,true);
  adopt(view());
  await submit("raise",9);
  assert.equal(calls.length,1);
  adopt(view(2));
  assert.equal(c.handSubmission,null);
  await submit("raise",10);
  assert.deepEqual(calls.map(args=>args[1].amount),[8,10]);
  assert.equal(calls[1][1].expected_revision,2);
});

test("轮询先接受看牌后新价格，旧回执不能隐藏新编辑或释放新票据", async () => {
  const {c,el,submit,adopt}=sandbox();
  const slow = Promise.withResolvers(), next = Promise.withResolvers();
  c.act=()=>slow.promise;
  const older=submit("look");
  await submit("look");
  adopt(view(2));
  el("raise-row").hidden=false;
  c.act=()=>next.promise;
  const live=submit("raise",10);
  const active=c.handSubmission;
  assert.equal(active.revision,2);
  slow.resolve({ok:true,result:{result:{accepted:true,hand_id:"H",revision:2}}});
  await older;
  assert.equal(el("raise-row").hidden,false);
  assert.equal(c.handSubmission,active);
  const v=view(2);
  v.action_panel.is_actor=false;
  adopt(v);
  assert.equal(c.handSubmission,null);
  next.resolve({ok:true,result:{result:{accepted:true,hand_id:"H",revision:3}}});
  await live;
});

test("动作确认过程中到期或换手，不送出本来要全下的命令", async () => {
  for(const changed of [false,true]) {
    const {c,submit,time,adopt,calls,state}=sandbox();
    c.actionPrompt.ask=async()=>{
      if(changed) adopt(view(2)); else time(16000);
      return true;
    };
    state.view.action_panel.legal_actions.push({type:"all_in",to:80});
    await submit("all_in",80);
    assert.deepEqual(calls,[]);
    assert.equal(c.handSubmission,null);
  }
});

test("隐藏页、回桌核对中、已停轮询时均不能从旧按钮出牌", async () => {
  for (const setup of [c=>c.document.hidden=true,c=>c.state.checkingTurn=true,c=>c.state.pollingStopped=true]) {
    const {c,submit,calls,state}=sandbox();
    setup(c);
    c.showChatTurn("connected",state.view);
    if (state.checkingTurn) assert.equal(c.el("turn-context").hidden,true);
    await submit();
    assert.deepEqual(calls,[]);
  }
});

test("错手、错版及不完整的成功包均按未知处理，同版新帧核对后可手动选择", async () => {
  const receipt={accepted:true,hand_id:"H",revision:2};
  for(const body of [{},{result:{result:receipt}},...[
    null,{...receipt,accepted:1},{...receipt,hand_id:"old"},{...receipt,revision:3}
  ].map(result=>({ok:true,result:{result}}))]){
    const {c,el,submit,adopt}=sandbox();
    let count=0;
    c.act=async()=>{count++;return body;};
    c.refresh=async()=>{adopt(view());};
    await submit();
    assert.equal(count,1);
    assert.match(el("action-issue").textContent,/未收到出牌确认/);
    assert.equal(c.handSubmission,null);
    await submit("raise",10);
    assert.equal(count,2);
  }
});

test("出牌结果未知，刷新被取代也要等成功采用新视图，再开放同版操作", async () => {
  const {c,el,submit,adopt}=sandbox();
  let count=0;
  c.act=async()=>{count++;throw new Error("offline");};
  await submit();
  assert.match(el("action-issue").textContent,/未收到出牌确认/);
  await submit("raise",10);
  assert.equal(count,1);
  adopt(view());
  assert.equal(c.handSubmission,null);
  assert.equal(count,1);
  await submit("raise",10);
  assert.equal(count,2);
});

test("未知回执只读核对，拒绝提示保留至行动改变；不自动重发", async () => {
  for (const status of [undefined,409]) {
    const {c,el,submit,adopt}=sandbox();
    let sent=0, refreshes=0;
    c.act=async()=>{sent++;throw Object.assign(new Error(),{status,code:"拒绝此动作"});};
    c.refresh=async()=>{refreshes++;adopt(view());};
    await submit();
    assert.equal(sent,1);
    assert.equal(refreshes,1);
    assert.equal(el("action-issue").hidden,false);
    assert.match(el("action-issue").textContent,status?/拒绝此动作/:/未收到出牌确认/);
    adopt(view(2));
    assert.equal(el("action-issue").hidden,true);
  }
});
