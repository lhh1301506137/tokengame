"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");
const source = name => fs.readFileSync(path.resolve(__dirname, "../web/table", name), "utf8");
const experience = source("table-experience.js");
const addNoteSource = source("table.js").match(/^async function addReviewNote\([\s\S]*?^}/m)[0];

function review(getSpeechFrames, hooks={}) {
  const nodes = new Map(), jobs = [], drafts = [], visits = [];
  const node = id => ({
    value: "", textContent: "", open: false, maxLength: 500,
    classList: { toggle() {} }, closest() { return {}; }, setAttribute(k, v) { this[k]=v; },
    children: [], append(item) { this.children.push(item); },
    focus() { this.focused=true; }, scrollIntoView() { this.scrolled=true; },
    addEventListener(event, fn) { this["on" + event] = fn; },
    click() { if (!this.disabled) return this.onclick?.(); },
    querySelectorAll() { return []; },
    replaceChildren(...items) {
      this.children=items;
      if (id === "review-choice") {
        this.options = items.map(item => item.value);
        this.value = this.options[0] ?? "";
      }
    },
    showModal() { this.open = true; },
    // 原生 close 事件异步分发，允许先重新打开再送达旧事件。
    close() { this.open = false; },
    lastElementChild: { scrollIntoView() {} }
  });
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, node(id));
    return nodes.get(id);
  };
  const p = vm.createContext({
    TokenGoldCompanion: require("../src/shared/companion-presets.js"),
    el, document: { addEventListener() {}, createElement: node },
    Option: class { constructor(text, value) { this.value = value; } },
    state: { profileLoaded: false, studioEditRevision: 0 }, agentUiEpoch: 1,
    agentUiView: () => ({ approved: true }), crypto: { randomUUID: () => "draft" },
    profileRules: { games: [{ id: "holdem", name: "德州扑克" }, { id: "zhajinhua", name: "炸金花" }] },
    runStudioAction: async action => {
      assert.equal(action, "read");
      const job = Promise.withResolvers();
      jobs.push(job);
      await job.promise;
      p.state.profileLoaded = true;
    },
    addModuleDraft: item => drafts.push(item),
    selectWorkspace: scope => visits.push(scope)
  });
  vm.runInContext(experience + "\n" + addNoteSource, p);
  const playback = p.TokenGoldPlay.mount({ el, getSpeechFrames, labels: {}, describeProfile: () => "仅添加到草稿",
    addNote: p.addReviewNote, ...hooks });
  function render(n, { game = "holdem", active = false, actor = false } = {}) {
    const seats = [{ seat_id: "a", seat: 1, nickname: "小舟", start: 100, end: 110, net: 10 }];
    const hand = { hand_id: "h" + n, hand_index: n, seats, actions: [], board: [] };
    playback.render({ last_review: hand, seats, messages: [], viewer_seat_id: "a",
      action_panel: { is_actor: actor }, room: { game_id: game },
      hand: { hand_id: active ? "next" : hand.hand_id, status: active ? "active" : "complete" } });
  }
  const dialog = el("hand-review"), note = el("review-note"), submit = el("review-draft");
  return {
    el, dialog, note, submit, render, drafts, visits, jobs, reset: playback.reset, show: playback.render,
    returnHere: playback.returnToSpeech,
    open: () => el("open-review").click(), close: () => el("review-close").click(),
    write(text) { note.value = text; note.oninput(); },
    pick(n) { const picker = el("review-choice"); picker.value = "h" + n; picker.onchange(); }
  };
}

async function reviewLink(custom = {}) {
  const { speechFrames,decisionScenes }=await import("../web/table/replay-theater.mjs");
  const samples=[], visits=[];
  let refusal="",gone=0;
  const r=review(speechFrames,{
    getDecisions:h=>decisionScenes(h,require("../src/shared/card-insight.js").analyze),
    rehearseDecision:sample=>{samples.push(JSON.parse(JSON.stringify(sample)));return refusal;},
    showWorkspace:scope=>visits.push(scope),forgetDecision:()=>gone++, ...custom
  });
  const seats=[{seat:1,seat_id:"other",start:200,end:202,net:2},{seat:2,seat_id:"own",start:200,end:198,net:-2}];
  const h={hand_id:"secret-key",hand_index:7,seats,opening:{dealer:1,posted:[
    {seat:1,kind:"small_blind",paid:1},{seat:2,kind:"big_blind",paid:2}]},omitted:0,
    actions:[{seat:1,action:"raise",paid:7,to:8},{seat:2,action:"fold"}],board:[]};
  const msg={sequence:55,hand_index:7,hidden:false,seat_id:"own",seat_index:1,player_id:"private-player",
    text:"测试公开句",speaker_type:"SEAT_AI",channel:"TABLE_PUBLIC",based_on_street:"preflop",late:false,
    review_steps:{hand_id:h.hand_id,start:0,published:1}};
  function refresh(changes={}) {
    r.show({last_review:h,viewer_seat_id:"own",seats:[{seat_id:"own",seat_index:1,is_viewer:true,player_id:msg.player_id}],
      room:{game_id:"holdem",room_id:"same"},action_panel:{is_actor:false},
      hand:{hand_id:h.hand_id,status:"complete"},messages:[msg],...changes});
  }
  const button=r.el("context-rehearse"),panel=r.el("review-context");
  refresh();r.open();panel.open=true;
  return {r,samples,visits,button,panel,refresh,msg,refuse:s=>refusal=s,gone:()=>gone};
}

test("个人提问定位可返回，轮询保留展开和笔记，旧按钮、回退、隐藏和离桌不能重开原话",async()=>{
  const {r,refresh,msg,panel}=await reviewLink();
  const q={sequence:40,at:0,hand_index:7,hidden:false,seat_id:"own",seat_index:1,player_id:msg.player_id,
    text:"搭档，这手怎么看？",speaker_type:"PLAYER",channel:"TABLE_PUBLIC",reply_sequence:55};
  const a={...msg,at:2000,question_sequence:q.sequence,review_steps:{...msg.review_steps,asked:0}};
  const update=(hidden=false)=>refresh({room:{game_id:"holdem",room_id:"same",hand_index:7,hand_active:false},
    messages:[q,{...a,hidden}]});
  const area=r.el("review-prompts"),list=r.el("prompt-list"),back=r.el("context-return");
  const link=()=>list.children[0].children.find(c=>c.className==="prompt-jump");
  update();
  assert.equal(area.hidden,false);
  assert.equal(list.children[0]["data-phase"],"answered");
  area.open=true; panel.open=false; r.write("保留笔记");
  const original=link();
  update();assert.equal(link(),original);assert.equal(area.open,true);
  original.click();assert.equal(panel.open,true);assert.equal(back.hidden,false);assert.ok(back.focused);
  back.click();assert.ok(original.focused);assert.ok(original.scrolled);
  r.el("review-back").click();assert.ok(area.hidden);assert.equal(list.children.length,0);assert.ok(back.hidden);
  r.el("review-next").click();assert.ok(!area.hidden);area.open=true;panel.open=false;
  original.click();assert.equal(panel.open,false);
  link().click();assert.ok(panel.open);
  update(true);assert.ok(area.hidden);assert.ok(back.hidden);
  assert.equal(list.children.length,0);assert.equal(r.el("prompt-summary").textContent,"");
  assert.equal(r.note.value,"保留笔记");
  update();r.close();r.dialog.onclose();assert.ok(area.hidden);assert.equal(list.children.length,0);
  r.open();assert.equal(list.children.length,1);r.reset();assert.equal(list.children.length,0);
  assert.equal(r.el("prompt-summary").textContent,"");
});

async function waitingTrial(custom={}) {
  const samples=[];
  const t=await reviewLink({rehearseDecision:(sample,mode)=>{samples.push([JSON.parse(JSON.stringify(sample)),mode]);},...custom});
  const {r,msg}=t;
  const board=["2s","Jh","Td","9h"];
  const h={hand_id:"trial-key",hand_index:8,board,omitted:0,
    seats:[{seat:1,seat_id:"other",start:200,end:208,net:8},{seat:2,seat_id:"own",start:200,end:192,net:-8}],
    opening:{dealer:2,posted:[{seat:2,kind:"small_blind",paid:1},{seat:1,kind:"big_blind",paid:2}]},
    actions:[{seat:2,action:"raise",paid:7,to:8},{seat:1,action:"call",paid:6},
      {street:"flop",board:board.slice(0,3)},{seat:1,action:"check"},{seat:2,action:"check"},
      {street:"turn",board},{seat:1,action:"bet",paid:10},{seat:2,action:"fold"}]};
  const q={...msg,hand_index:8,sequence:63,speaker_type:"PLAYER",text:"搭档，这手怎么看？",at:5,reply_sequence:66};
  delete q.review_steps;
  const a={...msg,hand_index:8,sequence:66,at:65,late:true,question_sequence:63,
    review_steps:{hand_id:h.hand_id,asked:0,start:2,published:5}};
  const update=(more={})=>t.refresh({room:{room_id:"same",game_id:"holdem",hand_active:false,hand_index:8},
    hand:{hand_id:h.hand_id,status:"complete"},last_review:h,messages:[q,a],...more});
  const area=r.el("review-prompts");
  function controls(){
    const nodes=r.el("prompt-list").children[0]?.children.find(n=>n.className==="prompt-trial")?.children;
    return {button:nodes?.at(-2),picker:nodes?.length===4 ? nodes[1] : null,hint:nodes?.at(-1)};
  }
  update();
  const picker=r.el("review-choice");
  picker.value=h.hand_id;picker.onchange();
  area.open=true;
  return {...t,area,q,a,update,samples,controls};
}

test("回到提问时恢复选中的第二个决定、焦点、筛选和草稿。只带此前公开信息",async()=>{
  const {r,area,controls,update,samples,visits,button:after}=await waitingTrial();
  r.el("review-questions").click();
  r.write("临时笔记");
  const {picker,button}=controls();
  assert.deepEqual(picker.children.map(n=>n.value),["1","5"]);
  picker.value="5";update();
  assert.equal(controls().button,button);
  button.click();
  assert.deepEqual(visits,["studio"]);
  const [[sample,mode]]=samples;
  assert.equal(mode,"before-reply");
  assert.deepEqual({...sample,points:[]},{origin:"table",gameId:"holdem",number:8,step:5,points:[]});
  assert.equal(sample.points.length,1);
  assert.deepEqual(sample.points[0].cards,["2♠","J♥","10♦"]);
  assert.doesNotMatch(JSON.stringify(sample),/9♥|own|private|测试公开句|临时笔记|搭档|弃牌|208|手牌|trial-key/);
  r.dialog.onclose();update();assert.ok(r.returnHere());
  assert.ok(area.open && controls().button.focused && controls().button.scrolled);
  assert.equal(controls().picker.value,"5");
  assert.equal(r.note.value,"临时笔记");
  assert.equal(r.el("review-questions")["aria-pressed"],"true");
  assert.deepEqual(visits,["studio","game"]);
  button.click();assert.equal(samples.length,1);
  controls().picker.value="1";controls().button.click();
  assert.deepEqual(samples[1][0].points[0].cards,[]);
  assert.equal(samples[1][0].points[0].price,"跟注需补 1");
  assert.doesNotMatch(samples[1][0].points[0].caption,/加注/);
  r.dialog.onclose();assert.ok(r.returnHere());
  r.el("review-context").open=true;
  after.click();
  assert.equal(samples[2][0].step,8);assert.equal(samples[2][1],undefined);
  assert.equal(r.jobs.length+r.drafts.length,0);
});

test("等待试调保留复盘中的错误，不错选下一步，旧控件和进行中的牌局失效",async()=>{
  const {r,controls,area,update,samples}=await waitingTrial({getDecisions:()=>[{step:8}]});
  const {button,hint,picker}=controls();
  button.click();assert.match(hint.textContent,/无法核对/);
  assert.ok(r.dialog.open);assert.equal(samples.length,0);
  picker.value="8";button.click();assert.equal(samples.length,0);
  area.open=false;button.click();assert.equal(samples.length,0);
  area.open=true;update({hand:{status:"active"}});
  assert.ok(controls().button.disabled && controls().picker.disabled);
  assert.match(controls().hint.textContent,/本手结束/);
  update();assert.ok(!controls().button.disabled);
  assert.equal(controls().hint.textContent.includes("无法核对"),false);
  const locked=await waitingTrial({rehearseDecision:()=>"正在保存旧档案"});
  locked.controls().button.click();
  assert.equal(locked.controls().hint.textContent,"正在保存旧档案");
  assert.ok(locked.r.dialog.open);
});

test("切换工作室后必须仍是原问、原答和同一步，隐藏、换问、回合变化都释放临时预演",async()=>{
  for (const change of [
    ({q})=>{q.hidden=true;}, ({q})=>{q.reply_sequence=102;}, ({a})=>{a.seat_departed=true;},
    ({q,a})=>{q.sequence=a.question_sequence=60;}, ({a})=>{a.review_steps.asked=1;},
    t=>t.r.reset()
  ]) {
    const t=await waitingTrial();
    t.controls().button.click();t.r.dialog.onclose();
    change(t);t.update();
    assert.equal(t.r.returnHere(),false,String(change));
    assert.ok(t.gone()>0);
    assert.deepEqual(t.visits,["studio"]);
  }
});

test("本桌临时预演只传当前决定的匿名局面。返回定位原发言和笔记，不自动建草稿",async()=>{
  const {r,samples,visits,button,panel,refresh,refuse}=await reviewLink();
  r.write("还没整理的笔记");
  assert.equal(button.hidden,false);
  refuse("档案操作中");button.click();
  assert.ok(r.dialog.open);
  assert.equal(r.el("context-status").textContent,"档案操作中");
  refresh();assert.equal(r.el("context-status").textContent,"档案操作中");
  r.el("review-back").click();
  assert.ok(button.hidden);assert.equal(r.el("context-status").textContent,"");
  button.click();assert.equal(samples.length,1);
  r.el("review-next").click();refuse("");button.click();
  assert.ok(!r.dialog.open);
  const sample=samples.at(-1);
  assert.equal(samples.length,2);
  assert.deepEqual({...sample,points:[]},{gameId:"holdem",number:7,points:[],origin:"table",step:2});
  assert.equal(sample.points.length,1);
  assert.equal(sample.points[0].step,2);
  assert.match(sample.points[0].caption,/加注到 8（补 7）/);
  assert.equal(sample.points[0].price,"跟注需补 6");
  assert.doesNotMatch(JSON.stringify(sample),/secret|own|private|公开句|笔记|弃牌|202|seat_id/);
  r.dialog.onclose();refresh();
  assert.equal(r.returnHere(),true);
  assert.deepEqual(visits,["studio","game"]);
  assert.ok(r.dialog.open&&panel.open);
  assert.equal(r.el("context-quote").textContent,"测试公开句");
  assert.equal(r.note.value,"还没整理的笔记");
  assert.equal(r.jobs.length+r.drafts.length,0);
});

test("有多个主动决定只带入精确步骤。不能对账则保留复盘，不退回第一步",async()=>{
  const decisions=[{step:1,caption:"更早"},{step:3,caption:"更晚"}];
  const {r,samples,button}=await reviewLink({getDecisions:()=>decisions});
  button.click();
  assert.ok(r.dialog.open);
  assert.equal(samples.length,0);
  assert.match(r.el("context-status").textContent,/无法核对/);
  decisions.push({step:2,caption:"指定一步"});
  button.click();
  assert.deepEqual(samples[0].points,[decisions[2]]);
  assert.equal(r.dialog.open,false);
});

test("其他人已开局，仅确认坐出且没有参与新手的本人可以继续预演上一手",async()=>{
  function active(overrides={},actor=false){
    return {room:{room_id:"same",game_id:"holdem",hand_active:true},hand:{hand_id:"next",status:"active"},
      action_panel:{is_actor:actor},seats:[{seat_id:"own",player_id:"private-player",is_viewer:true,
        seat_index:1,state:"SIT_OUT",in_hand:false,...overrides}]};
  }
  const valid=await reviewLink();
  valid.refresh(active());valid.button.click();valid.r.dialog.onclose();valid.refresh(active());
  assert.equal(valid.gone(),0);
  assert.equal(valid.r.returnHere(),true);
  assert.equal(valid.r.el("context-quote").textContent,"测试公开句");
  for(const next of [active({in_hand:true}), active({in_hand:undefined}),active({state:"READY"}),
      active({state:"ACTIVE",sit_out_after_hand:true}),active({leave_requested:true}),active({},true)]){
    const invalid=await reviewLink();
    invalid.button.click();invalid.r.dialog.onclose();invalid.refresh(next);
    assert.equal(invalid.gone(),1);
    assert.equal(invalid.r.returnHere(),false);
  }
});

test("开局、轮到我、发言隐藏、跨桌和离桌都不能从旧入口恢复",async()=>{
  for(const stop of [{hand:{status:"active"}},{action_panel:{is_actor:true}},{messages:[]},
      {room:{game_id:"holdem",room_id:"same",hand_active:true}}, {room:{game_id:"zhajinhua",room_id:"same"}},
      {room:{game_id:"holdem",room_id:"other"}}, {viewer_seat_id:"other"}, null]){
    const {r,button,refresh,gone,visits}=await reviewLink();
    button.click();r.dialog.onclose();
    if(stop)refresh(stop);else r.reset();
    assert.equal(r.returnHere(),false);
    assert.ok(!r.dialog.open&&gone()>0);
    assert.deepEqual(visits,["studio"]);
  }
  const {button,refresh,samples,r}=await reviewLink();
  refresh({hand:{status:"active"}});
  assert.ok(button.disabled||button.hidden);
  button.click();assert.equal(samples.length,0);
  refresh();
  r.write("等待中");r.submit.click();
  assert.equal(button.disabled,true);
  button.click();assert.equal(samples.length,0);
  r.jobs[0].resolve();
});

test("本手发言回看不在草稿中填原话。隐藏、终止、迟到关闭和重新打开不残留上下文",async()=>{
  const { speechFrames }=await import("../web/table/replay-theater.mjs");
  const r=review(speechFrames),panel=r.el("review-context"),quote=r.el("context-quote");
  const seats=[{seat:1,seat_id:"a",start:200,end:199,net:-1},{seat:2,seat_id:"b",start:200,end:201,net:1}];
  const hand={hand_id:"one",hand_index:1,seats,opening:{dealer:1,posted:[
    {seat:1,kind:"small_blind",paid:1},{seat:2,kind:"big_blind",paid:2}]},omitted:0,actions:[{seat:1,action:"fold"}],board:[]};
  function show(hidden=false){
    r.show({last_review:hand,viewer_seat_id:"a",seats,room:{game_id:"holdem"},action_panel:{is_actor:false},
      hand:{hand_id:"one",status:"complete"},messages:[{sequence:8,hand_index:1,hidden,seat_id:"a",seat_index:0,
        text:"这手别急",speaker_type:"SEAT_AI",channel:"TABLE_PUBLIC",based_on_street:"preflop",late:false,
        review_steps:{hand_id:"one",start:0,published:0}}]});
  }
  const empty=()=>{
    assert.ok(panel.hidden&&!panel.open);
    for(const id of ["speaker","quote","start","finish","between","follow","position","count"]) {
      assert.equal(r.el("context-"+id).textContent,"",id);
    }
  };
  show();r.open();assert.equal(panel.hidden,false);panel.open=true;
  assert.equal(quote.textContent,"这手别急");assert.match(r.el("context-follow").textContent,/弃牌/);
  r.write("这段是我写的");show();assert.ok(panel.open);
  assert.doesNotMatch(r.el("review-receipt").value,/这手别急|review_steps|翻牌前/);
  show(true);empty();assert.equal(r.note.value,"这段是我写的");
  show();assert.ok(!panel.open&&!panel.hidden);
  r.close();r.open();r.dialog.onclose();assert.equal(quote.textContent,"这手别急");
  r.close();r.dialog.onclose();empty();
  r.open();r.reset();empty();
});

test("切换问答不扰动成长草稿，旧窗口迟到关闭、刷新隐藏和换手时不残留其他问答", () => {
  const r = review(), filter=r.el("review-questions"), list=r.el("review-chat"), clock=r.el("review-timing");
  const seats = [{seat_id:"a",player_id:"A",seat:1,net:2,start:100,end:102}];
  function show(n, hide = false) {
    const base = {seat_id:"a",player_id:"A",hand_index:n,channel:"TABLE_PUBLIC",hidden:false};
    r.show({last_review:{hand_id:"h"+n,hand_index:n,seats,actions:[],board:[]},seats,messages:[
      {...base,at:500,sequence:1,speaker_type:"PLAYER",text:"先坐会儿"},
      {...base,at:1000,sequence:2,speaker_type:"PLAYER",text:"搭档，这手怎么看？",reply_sequence:3},
      {...base,at:3510,sequence:3,speaker_type:"SEAT_AI",text:"我看好你。",question_sequence:2,hidden:hide},
    ],viewer_seat_id:"a",action_panel:{is_actor:false},room:{game_id:"holdem"},
    hand:{hand_id:"h"+n,status:"complete"}});
  }
  show(1); r.open(); r.write("只在这手的笔记");
  assert.equal(filter.hidden,false);
  assert.match(clock.textContent,/提问到公开 2.5 秒/);
  assert.match(list._shown,/先坐会儿.+回应第 2 条/);
  filter.click();
  assert.doesNotMatch(list._shown,/先坐会儿/);
  assert.match(list._shown,/搭档 · 提问后 2.5 秒/);
  assert.equal(r.note.value,"只在这手的笔记");
  assert.equal(r.el("review-clock-note").hidden,false);
  show(1);
  assert.equal(filter.textContent,"查看全部对话");
  r.close(); r.open(); r.dialog.onclose();
  assert.equal(filter.textContent,"只看我的问答");
  assert.match(list._shown,/先坐会儿/);
  filter.click(); show(1,true);
  assert.equal(filter.hidden,true);
  assert.equal(r.el("review-clock-note").hidden,true);
  assert.equal(clock.textContent,"");
  assert.match(list._shown,/先坐会儿/);
  assert.doesNotMatch(list._shown,/我看好你|提问后/);
  show(1); assert.equal(filter.textContent,"只看我的问答");
  filter.click(); show(2); r.pick(2);
  assert.match(list._shown,/先坐会儿/);
  assert.equal(r.note.value,"");
  r.pick(1); assert.equal(r.note.value,"只在这手的笔记");
  r.pick(2); filter.click(); r.close(); r.dialog.onclose();
  assert.equal(clock.textContent,"");
  assert.equal(r.el("review-speech-summary").textContent,"");
  assert.equal(filter.hidden,true);
  assert.equal(list._shown,"[]");
  r.open(); filter.click(); r.reset();
  assert.equal(list._shown,"[]");
  assert.equal(clock.textContent,"");
  assert.equal(filter.hidden,true);
});

test("关闭复盘清除聊天、行动和余额区的旧姓名与正文，保留本手笔记", () => {
  const r=review();
  const seats=[{seat_id:"a",seat:1,nickname:"阿念",net:2,start:5,end:7}];
  const action={action:"call",seat:1,paid:2};
  r.show({last_review:{hand_id:"h1", hand_index:1, seats, actions:[action], board:[]}, seats,
    messages:[{hand_index:1, seat_id:"a", player_nickname:"阿念", speaker_type:"PLAYER", text:"留在本桌"}],
    viewer_seat_id:"a", action_panel:{is_actor:false}, room:{game_id:"holdem"},
    hand:{hand_id:"h1",status:"complete"}});
  r.open();
  r.write("我的草稿");
  assert.match(r.el("review-chat")._shown,/留在本桌/);
  assert.match(r.el("review-actions")._shown,/阿念/);
  r.close();
  r.dialog.onclose();
  assert.equal(r.el("review-chat")._shown,"[]");
  assert.equal(r.el("review-actions")._shown,"[]");
  assert.equal(r.el("review-balances").textContent,"");
  r.open();
  assert.equal(r.note.value,"我的草稿");
  assert.match(r.el("review-chat")._shown,/留在本桌/);
});

test("多手补回按手号去重并保留已选草稿，同手优先用有昵称的常规复盘", () => {
  const r = review(), picker = r.el("review-choice");
  const row = n => ({ hand_id: "h" + n, hand_index: n, seats: [{ seat_id: "a", seat: 1, net: 1, start: 5, end: 6 }],
    board: [], actions: [] });
  function settled(n, after, actor = false) {
    const last = row(n);
    last.seats[0].nickname = "小舟";
    const first = Math.max(n - 11, after + 1);
    return { last_review: last, seats: last.seats, viewer_seat_id: "a", messages: [],
      room: { room_id: "t", game_id: "holdem", hand_index: n, hand_active: false },
      action_panel: { is_actor: actor }, hand: { hand_id: last.hand_id, status: "complete" },
      ...(after && { review_window: { after, first, through: n,
        reviews: Array.from({length: n - first + 1}, (_, i) => row(i + first)) } }) };
  }
  r.show(settled(1, 0));
  r.open();
  r.write("记着第一手");
  const v = settled(4, 1);
  r.show(v); r.show(v);
  assert.deepEqual(picker.options, ["h4", "h3", "h2", "h1"]);
  assert.equal(picker.value, "h1");
  assert.equal(r.note.value, "记着第一手");
  r.pick(3);
  assert.doesNotMatch(r.el("review-balances").textContent, /undefined|小舟/);
  r.pick(4);
  assert.match(r.el("review-balances").textContent, /小舟/);
  r.show(settled(17, 4));
  assert.equal(picker.value, "h17");
  assert.equal(r.note.value, "");
  assert.deepEqual(picker.options, Array.from({length: 12}, (_, i) => "h" + (17 - i)));
  assert.match(r.el("review-gap").textContent, /更早.*第 6 至 17 手/);
  r.show(settled(18, 17, true));
  assert.equal(r.dialog.open, false);
  r.reset();
  assert.deepEqual(picker.options, []);
  assert.equal(r.el("review-gap").textContent, "");
});

test("关闭后立即重开同一手，旧读取不写草稿、不跳转、不解锁第二次操作", async () => {
  const r = review();
  r.render(2);
  r.open();
  r.write("转牌先看投入");
  const old = r.submit.click();
  assert.equal(r.submit.disabled, true);
  r.close();
  r.open();
  assert.equal(r.note.value, "转牌先看投入");
  assert.equal(r.submit.disabled, false);
  const next = r.submit.click();
  r.dialog.onclose();
  r.jobs[0].resolve();
  await old;
  assert.equal(r.dialog.open, true);
  assert.equal(r.submit.disabled, true);
  assert.equal(r.note.value, "转牌先看投入");
  assert.deepEqual(r.drafts, []);
  assert.deepEqual(r.visits, []);
  r.jobs[1].resolve();
  await next;
  assert.deepEqual(r.visits, ["studio"]);
  assert.equal(r.drafts.length, 1);
  assert.equal(r.drafts[0].name, "德州扑克 · 第 2 手");
  assert.equal(r.drafts[0].config.text, "转牌先看投入");
  assert.equal(r.dialog.open, false);
  r.open();
  assert.equal(r.note.value, "");
});

test("切手、重写或下一手进行后回到相同内容，迟到的档案读取不重新取得许可", async () => {
  for (const change of [
    r => { r.pick(1); r.pick(2); },
    r => { r.write("新版"); r.write("原文"); },
    r => { r.render(2, { active: true }); r.render(3); },
    r => { r.render(2, { active: true, actor: true }); r.render(2); r.open(); },
    r => { r.close(); r.dialog.onclose(); r.open(); }
  ]) {
    const r = review();
    r.render(1);
    r.render(2);
    r.open();
    r.write("原文");
    const old = r.submit.click();
    change(r);
    r.jobs[0].resolve();
    await old;
    assert.equal(r.dialog.open, true);
    assert.equal(r.note.value, "原文");
    assert.equal(r.submit.disabled, false);
    assert.deepEqual(r.drafts, []);
    assert.deepEqual(r.visits, []);
  }
});

test("换桌重用同一手号，旧失败不覆盖新说明，当前失败可重试并保留游戏范围", async () => {
  const r = review();
  r.render(1);
  r.open();
  r.write("少说两句");
  const prior = r.submit.click();
  r.reset();
  r.render(1, { game: "zhajinhua" });
  r.open();
  assert.equal(r.note.value, "");
  r.write("少说两句");
  const current = r.submit.click();
  r.jobs[0].reject(new Error("旧桌读取失败"));
  await prior;
  assert.equal(r.el("review-help").textContent, "仅添加到草稿");
  assert.equal(r.submit.disabled, true);
  r.jobs[1].reject(new Error("读取失败"));
  await current;
  assert.equal(r.el("review-help").textContent, "读取失败");
  assert.equal(r.note.value, "少说两句");
  const retry = r.submit.click();
  r.render(1, { game: "zhajinhua" });
  r.jobs[2].resolve();
  await retry;
  assert.deepEqual(r.visits, ["studio"]);
  assert.equal(r.drafts.length, 1);
  assert.equal(r.drafts[0].scope, "zhajinhua");
  assert.equal(r.drafts[0].name, "炸金花 · 第 1 手");
});
