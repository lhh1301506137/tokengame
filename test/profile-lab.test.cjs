"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../web/table/ai-profile-rules.js")();

const profileId = "00000000-0000-4000-8000-000000000123";
const slot = n => "e97a2490-9f84-4b59-a863-c84b7c83f47" + n;
const moduleText = (n, scope, text, enabled = true) => ({
  id: slot(n), kind: "growth_note", name: "笔记 " + n, scope, enabled, config: { text },
});
function saved(n, edit = () => {}) {
  const content = rules.defaultProfileContent();
  edit(content);
  return rules.validateProfile({ schema: rules.schemaFor(content), profile_id: profileId, revision: n, content });
}

async function mount(options = {}) {
  const { createProfileLab } = await import("../web/table/profile-lab.mjs");
  const doc = {
    defaultView: { confirm: options.confirm ?? (() => { throw Error("意外确认"); }) },
    createElement(tag) {
      return {
        tag, ownerDocument: doc, children: [], events: {}, attrs: {}, textContent: "", value: "",
        focus() { doc.activeElement = this; },
        scrollIntoView() { doc.scrollTarget = this; },
        addEventListener(type, handler) { this.events[type] = handler; },
        setAttribute(key, value) { this.attrs[key] = value; },
        append(child) { this.children.push(child); child.parentElement = this; },
        replaceChildren() { this.children = []; this.value = ""; },
        set innerHTML(_) { throw Error("禁止 HTML 注入"); },
      };
    },
  };
  const root = doc.createElement("section"), drafts = [], reads = [];
  const draftPanel = doc.createElement("section");
  const lab = createProfileLab({ root, draftPanel, locateDraft:options.locateDraft,
    backToReview: options.backToReview, onLoad: options.onLoad ?? (revision => reads.push(revision)),
    adjust: options.adjust, trialNote: options.trialNote, trialStamp: options.trialStamp, undoTrial: options.undoTrial,
    ask:options.ask ?? (info => doc.defaultView.confirm(info.detail)),
    onDraft: options.onDraft ?? (p => { drafts.push(p); }) });
  const all = (node = root) => [node, ...node.children.flatMap(all)];
  const find = selector => all().find(n => n.id === selector || n.className === selector);
  const contents = (node = root) => all(node).map(n => n.textContent).join(" ");
  const change = (id, value) => { const select = find("lab-" + id); select.value = value; select.events.change(); };
  const click = id => find("lab-" + id).events.click();
  return { ...lab, root, draftPanel, find, click, contents, change, drafts, reads };
}

test("保存摘要随可用性清空，选择历史版不会更换保存前对照的基线",async()=>{
  const t=await mount(), box=t.draftPanel;
  const head=saved(3,c=>{c.global.name="本机昵称";});
  const old=saved(1,c=>{c.global.persona="历史人格";});
  const draft=structuredClone(head.content);
  draft.global.persona="很长的私密人格";
  const args={draft,profile:head,versions:[head,old],compareDraft:true};
  t.render(args);
  assert.match(t.contents(box),/第 3 版.*人格提示词/);
  assert.doesNotMatch(t.contents(box),/私密人格|本机昵称|历史人格/);
  t.change("version","1"); t.change("target","saved");
  assert.match(t.contents(box),/第 3 版.*人格提示词/);
  for(const extra of [{compareDraft:false},{busy:true},{draft:null},{draft:head.content}]){
    t.render({...args,...extra});
    assert.equal(box.hidden,true);assert.equal(t.contents(box),"");
    t.render(args);
    assert.equal(box.hidden,false);
  }
  t.clear();assert.equal(box.hidden,true);assert.equal(t.contents(box),"");
});

test("每个改动生成独立的非提交按钮，已移除和已隐藏的变动不能再定位",async()=>{
  const calls=[], t=await mount({locateDraft:(...args)=>calls.push(args)});
  const draft=rules.companionProfileContent();
  draft.global.name="只在表单里";
  draft.games.holdem.companion.style="witty";
  t.render({profile:null,draft,compareDraft:true});
  const card=t.draftPanel.children[1].children[0];
  const button=card.children.find(n=>n.attrs["data-draft-field"]==="name");
  assert.equal(button.type,"button");
  assert.equal(button.attrs["data-draft-game"],"holdem");
  assert.match(button.attrs["aria-label"],/德州扑克.*昵称.*全局/);
  assert.doesNotMatch(button.attrs["aria-label"],/只在表单里/);
  button.events.click();
  assert.equal(calls.length,0);
  button.isConnected=true;
  button.events.click();
  assert.deepEqual(calls,[["holdem","name",{scope:"global",control:"ai-profile-name"},"全局"]]);
  t.clear();button.events.click();
  assert.equal(calls.length,1);
  assert.deepEqual(t.reads,[]);assert.deepEqual(t.drafts,[]);
});

function rehearsal(gameId="holdem", step=4) {
  return {gameId, number:71, step, points:[
    {step:1,stage:"翻牌前",cards:[],caption:"首轮公开状态",price:"跟注需补 1"},
    {step:4,stage:"翻牌",cards:gameId==="holdem"?["10♠","A♥","3♦"]:[],caption:"这一街公开状态",price:"跟注需补 8"},
  ]};
}

async function setupTrial(game="holdem",legacy=true) {
  const note={},requests=[],stamp={epoch:3,edit:2,clean:true};
  let draft=legacy ? rules.defaultProfileContent() : rules.companionProfileContent();
  const lab=await mount({adjust:id=>assert.equal(id,game),trialNote:note,trialStamp:()=>({...stamp}),
    undoTrial:(id,changes,guard)=>{ requests.push({id,changes,guard});return true; }});
  const draw=(extra={})=>lab.render({draft,...extra});
  draw();assert.ok(lab.rehearse(rehearsal(game)));
  const input=(key,value,scope=game)=>{
    lab.trialEdit("ai-"+scope+"-"+key,value);
    stamp.edit++;
    if(!draft.companion) draft=rules.companionProfileContent();
    (scope==="global"?draft:draft.games[scope]).companion[key]=value||null;
    draw();
  };
  const adjust=()=>lab.click("adjust"), undo=()=>lab.click("undo-trial");
  return {lab,note,stamp,requests,draw,input,adjust,undo,
    summary:()=>lab.find("lab-trial-summary").textContent,button:lab.find("lab-undo-trial")};
}

test("首次启用计算预先说明风格联动，重复调整保留继承原值，不送入整份档案",async()=>{
  const t=await setupTrial();
  assert.ok(t.button.hidden && t.note.hidden);
  t.adjust();
  assert.match(t.note.textContent,/自然/);
  t.input("insight","price");t.input("insight","price");
  assert.match(t.summary(),/德州扑克.*继承全局.*跟注成本.*自然/s);
  assert.ok(!t.button.hidden);
  t.lab.finishTrial();
  assert.ok(t.note.hidden);
  t.adjust();t.input("insight","equity");t.input("style","quiet");
  assert.match(t.summary(),/惜字如金/);
  t.undo();
  assert.equal(t.requests.length,1);
  assert.equal(t.lab.root.ownerDocument.activeElement,t.lab.find("lab-hand-title"));
  assert.equal(t.lab.root.ownerDocument.scrollTarget,t.lab.find("lab-hand-title"));
  assert.deepEqual(t.requests[0],{id:"holdem",changes:[
    {key:"style",before:"",after:"quiet"},{key:"insight",before:"",after:"equity"}
  ],guard:{epoch:3,edit:6,clean:true}});
  assert.ok(t.button.hidden);
  t.undo();
  assert.equal(t.requests.length,1);
  assert.deepEqual([t.lab.reads,t.lab.drafts],[[],[]]);
});

test("第二次试调选回继承，input 和 change 都到达时也不会留下多余的撤回",async()=>{
  const t=await setupTrial("holdem",false);
  t.adjust();t.input("insight","price");t.lab.finishTrial();
  t.adjust();t.input("insight","");t.input("insight","");
  assert.ok(t.button.hidden);
  assert.equal(t.summary(),"");
  t.undo();assert.equal(t.requests.length,0);
  t.input("insight","equity");t.undo();
  assert.deepEqual(t.requests[0].changes,[{key:"insight",before:"",after:"equity"}]);
});

test("撤回只涉及有意试调的两项，原为显式关闭时与继承区分，普通修改优先",async()=>{
  const t=await setupTrial("zhajinhua",false);
  t.input("insight","off");
  t.adjust();t.input("style","coach");t.input("insight","price");
  t.lab.finishTrial();
  t.input("style","witty");
  t.input("style","coach");
  t.input("insight","equity","holdem");
  t.input("style","quiet","global");
  assert.match(t.summary(),/炸金花/);
  assert.doesNotMatch(t.summary(),/自然|惜字如金/);
  t.undo();
  assert.deepEqual(t.requests[0].changes,[{key:"insight",before:"off",after:"price"}]);
  assert.equal(t.requests[0].id,"zhajinhua");
  assert.notEqual(t.requests[0].guard.edit,t.stamp.edit);
});

test("切换来源、换设备、回示例或清空均撤下试调，忙碌、无效和只读预演不能误撤",async()=>{
  for(const end of [
    t=>t.lab.endTrial(),t=>t.lab.clear(),t=>t.lab.forgetHand(),
    t=>t.lab.change("game","zhajinhua"),t=>t.lab.click("examples"),
    t=>t.lab.rehearse(rehearsal()),t=>t.draw({testOnly:true}),t=>t.draw({profile:saved(2)}),
    t=>{t.stamp.epoch++;t.draw();}
  ]) {
    const t=await setupTrial();
    t.adjust();t.input("insight","price");end(t);
    assert.ok(t.note.hidden&&t.button.hidden,String(end));
    assert.equal(t.summary(),"",String(end));
    t.undo();assert.equal(t.requests.length,0);
  }
  const t=await setupTrial("holdem",false);
  t.adjust();t.input("style","analyst");t.draw({busy:true});
  assert.ok(t.button.disabled);t.undo();
  t.draw({draft:null});t.undo();assert.equal(t.requests.length,0);
  t.draw();t.undo();assert.equal(t.requests.length,1);
});

test("已保存的档案只对比已选版本，切回草稿再撤回，新的档案修订使旧操作失效",async()=>{
  const t=await setupTrial("holdem",false),profile=saved(2);
  t.draw({profile});assert.ok(t.lab.rehearse(rehearsal()));
  t.adjust();
  const draft=rules.companionProfileContent();
  t.lab.trialEdit("ai-holdem-insight","equity");
  draft.games.holdem.companion.insight="equity";t.lab.render({profile,draft});
  t.lab.change("target","saved");assert.ok(t.button.hidden);t.undo();
  t.lab.change("target","draft");assert.equal(t.button.hidden,false);
  t.lab.render({profile:saved(3),draft});
  assert.ok(t.button.hidden);t.undo();assert.equal(t.requests.length,0);
});

test("从发言预演只接受指定的一步。清理本机牌谱、退出本桌和换游戏分别处理",async()=>{
  let backs=0;
  const lab=await mount({backToReview:()=>{backs++;return true;}});
  lab.render({draft:rules.defaultProfileContent()});
  const fromTable={...rehearsal(),origin:"table"};
  assert.equal(lab.rehearse(fromTable),false);
  assert.equal(lab.rehearse({...fromTable,step:1}),false);
  fromTable.points=fromTable.points.slice(1);
  assert.equal(lab.rehearse({...fromTable,step:2}),false);
  assert.equal(lab.rehearse(fromTable),true);
  assert.match(lab.contents(),/第 71 手 · 第 4 步前/);
  assert.doesNotMatch(lab.contents(),/首轮公开状态|1 \/ 1 次决定/);
  const back=lab.find("lab-back-review");
  assert.equal(back.textContent,"返回这条发言");
  assert.match(lab.contents(),/发言后我的首次主动决定/);
  assert.ok(lab.rehearse(fromTable,"before-reply"));
  assert.equal(back.textContent,"返回这条提问");
  assert.match(lab.contents(),/我出牌时，搭档还没回复/);
  assert.doesNotMatch(lab.contents(),/发言后我的首次主动决定/);
  assert.ok(!back.hidden && lab.find("lab-next").hidden && lab.find("lab-previous").hidden);
  lab.forgetHand("library");
  assert.match(lab.contents(),/这一街公开状态/);
  lab.click("back-review");
  assert.equal(backs,1);
  assert.doesNotMatch(lab.contents(),/第 71 手|这一街公开状态/);
  assert.ok(back.hidden);
  lab.rehearse(rehearsal());
  assert.ok(!lab.find("lab-next").hidden && back.hidden);
  lab.forgetHand("table");
  assert.match(lab.contents(),/这一街公开状态/);
  lab.click("back-review");
  assert.equal(backs,1);
  lab.rehearse(fromTable);
  assert.equal(back.textContent,"返回这条发言");
  lab.change("game","zhajinhua");
  assert.ok(back.hidden);
  lab.change("game","holdem");
  assert.doesNotMatch(lab.contents(),/这一街公开状态/);
  assert.deepEqual([lab.reads,lab.drafts],[[],[]]);
});

test("无保存版也能对照进入预演时的计算与发言设置，不缓存旧人格或模块，按当前载体解释",async()=>{
  const lab=await mount({backToReview:()=>true});
  const draft=rules.companionProfileContent();
  draft.global.persona="旧自由文本";
  draft.modules.push(moduleText(1,"global","旧模块原文"));
  lab.render({draft});
  const table={...rehearsal(),origin:"table"};table.points.shift();
  assert.ok(lab.rehearse(table));
  const panel=()=>lab.contents(lab.find("lab-simulation"));
  assert.doesNotMatch(panel(),/进入预演时的草稿/);
  draft.global.persona="当前人格";
  draft.modules=[];
  draft.games.holdem.companion={style:"quiet",insight:"price"};
  lab.render({draft});
  assert.match(panel(),/进入预演时的草稿.*不附加跟注成本.*编辑区草稿.*跟注需补 8.*当前人格/s);
  assert.doesNotMatch(lab.contents(),/旧自由文本|旧模块原文/);
  lab.render({draft,desktop:true});
  assert.doesNotMatch(panel(),/进入预演时的草稿|当前人格|跟注需补/);
  lab.render({draft,desktop:"cards-v1"});
  assert.match(panel(),/进入预演时的草稿.*跟注需补 8/s);
  assert.doesNotMatch(panel(),/当前人格/);
  lab.forgetHand("table");
  assert.doesNotMatch(lab.contents(),/进入预演时的草稿|跟注需补 8/);
  assert.ok(lab.rehearse(table));
  assert.doesNotMatch(lab.contents(),/进入预演时的草稿/);
  assert.deepEqual([lab.reads,lab.drafts],[[],[]]);
});

test("工作室用同一次决定对比两种档案，仅已选的计算提示附上成本，不调用模型或改动编辑区",async()=>{
  const lab=await mount();
  const content=rules.companionProfileContent();
  content.companion.style="analyst";
  content.global.persona="我的自由设定";
  const profile=rules.validateProfile({schema:rules.schemaFor(content),revision:1,profile_id:profileId,content});
  const draft=structuredClone(content);
  draft.games.holdem.companion={style:"quiet",insight:"equity"};
  const original=structuredClone(draft);
  lab.render({profile,draft});
  assert.equal(lab.rehearse(rehearsal()),true);
  const visible=()=>lab.contents(lab.find("lab-simulation"));
  assert.ok(lab.find("lab-scene").parentElement.hidden);
  assert.match(visible(),/第 71 手 · 决定前.*2 \/ 2 次决定 · 翻牌.*这一街公开状态/s);
  assert.doesNotMatch(visible(),/首轮公开状态|翻牌是/);
  assert.match(visible(),/10♠ A♥ 3♦/);
  assert.equal(visible().match(/跟注需补 8/g).length,1);
  assert.match(visible(),/不附加跟注成本/);
  assert.match(visible(),/无法还原|不能还原胜率估算/);
  assert.match(visible(),/优先讲有依据的数字/);
  assert.match(visible(),/只在本席提问/);
  assert.ok(lab.find("lab-next").disabled && !lab.find("lab-previous").disabled);
  lab.click("previous");
  assert.doesNotMatch(visible(),/这一街公开状态|跟注需补 8|10♠/);
  assert.match(visible(),/首轮公开状态.*跟注需补 1/s);
  assert.ok(!lab.find("lab-next").disabled && lab.find("lab-previous").disabled);
  lab.click("next");
  lab.change("target","saved");
  assert.doesNotMatch(visible(),/跟注需补/);
  lab.change("target","draft");
  lab.render({profile,draft,desktop:"cards-v1"});
  assert.match(visible(),/跟注需补 8/);
  assert.doesNotMatch(visible(),/我的自由设定/);
  lab.render({profile,draft,desktop:true});
  assert.match(visible(),/不接收内置风格和计算/);
  assert.doesNotMatch(visible(),/我的自由设定|跟注需补 8/);
  lab.click("examples");
  assert.doesNotMatch(visible(),/第 71 手|公开状态/);
  assert.equal(lab.find("lab-scene").parentElement.hidden,false);
  assert.deepEqual(draft,original);
  assert.deepEqual([lab.drafts,lab.reads],[[],[]]);
  lab.render({draft});
  assert.ok(lab.rehearse(rehearsal()));
  lab.clear();
  lab.render({draft});
  assert.doesNotMatch(lab.contents(),/第 71 手|公开状态|10♠/);
});

test("更换游戏、切换为私测、清除牌谱和退出授权后不复用上一手预演",async()=>{
  const draft=rules.companionProfileContent();
  draft.games.zhajinhua.companion.insight="price";
  for(const action of ["game","private","clear","forget"]){
    const lab=await mount();
    assert.equal(lab.rehearse(rehearsal()),false);
    lab.render({draft});
    assert.equal(lab.rehearse(rehearsal("zhajinhua",7)),true);
    assert.equal(lab.find("lab-game").value,"zhajinhua");
    assert.match(lab.contents(),/首轮公开状态.*跟注需补 1/s);
    if(action==="game"){lab.change("game","holdem");lab.change("game","zhajinhua");}
    if(action==="private"){lab.render({draft,testOnly:true});assert.equal(lab.rehearse(rehearsal()),false);}
    if(action==="clear")lab.clear();
    if(action==="forget")lab.forgetHand();
    assert.doesNotMatch(lab.contents(),/第 71 手|公开状态|跟注需补/);
    lab.render({draft});
    assert.doesNotMatch(lab.contents(),/第 71 手|公开状态|跟注需补/);
    assert.ok(lab.find("lab-hand").hidden);
  }
});

test("忙碌、无效草稿、空历史或未知游戏拒绝接入，修改草稿不丢决策位置",async()=>{
  const draft=rules.companionProfileContent();
  const lab=await mount();
  lab.render({draft,busy:true});
  assert.equal(lab.rehearse(rehearsal()),false);
  lab.render({draft:null});
  assert.equal(lab.rehearse(rehearsal()),false);
  lab.render({draft});
  assert.equal(lab.rehearse({...rehearsal(),points:[]}),false);
  assert.equal(lab.rehearse(rehearsal("unknown")),false);
  assert.equal(lab.rehearse(rehearsal()),true);
  lab.render({draft:null});
  assert.doesNotMatch(lab.contents(),/第 71 手|公开状态/);
  draft.companion.insight="price";
  lab.render({draft});
  assert.match(lab.contents(),/这一街公开状态.*跟注需补 8/s);
});

test("没有保存版也能预演，草稿无效时禁止复用上次的私人正文", async () => {
  const lab = await mount();
  const draft = rules.defaultProfileContent();
  draft.global.persona = "只在本机检查的样例";
  lab.render({ profile: null, versions: [], draft });
  assert.match(lab.contents(), /暂无保存版.*只在本机检查的样例/s);
  assert.ok(lab.find("lab-load").hidden && lab.find("lab-apply").hidden);
  draft.global.name = "";
  lab.render({ profile: null, draft });
  assert.match(lab.contents(), /修正编辑区/);
  assert.doesNotMatch(lab.contents(), /只在本机检查的样例/);
  assert.equal(lab.find("lab-simulation").hidden, true);
  assert.deepEqual(lab.reads, []);
});

test("参照版按点击加载，拒绝无关档案和未知字段，失败后留在选择处", async () => {
  const lab = await mount();
  const profile = saved(3);
  const older = saved(1, c => { c.global.persona = "仅旧版可见"; });
  const args = { profile, draft: profile.content };
  lab.render({ ...args, versions: [profile] });
  assert.equal(lab.find("lab-version").value, "3");
  assert.deepEqual(lab.find("lab-version").children.map(n => n.value), ["3", "2", "1"]);
  lab.change("version", "1");
  assert.deepEqual(lab.reads, []);
  assert.equal(lab.find("lab-load").hidden, false);
  await lab.click("load");
  assert.deepEqual(lab.reads, [1]);
  assert.match(lab.contents(), /未读到此版/);
  for (const wrong of [{ ...older, profile_id: slot(7) }, { ...older, extra: true }]) {
    lab.render({ ...args, versions: [wrong] });
    assert.doesNotMatch(lab.contents(), /仅旧版可见/);
    assert.equal(lab.find("lab-apply").hidden, true);
  }
  lab.render({ ...args, versions: [older, profile] });
  assert.match(lab.contents(lab.find("lab-diff")), /仅旧版可见/);
  lab.change("version", "2");
  assert.doesNotMatch(lab.contents(), /仅旧版可见/);
  assert.deepEqual(lab.drafts, []);
});

test("按实际继承比较人格、头像来源与毫秒限制，支持分开查看已保存版和未保存的草稿", async () => {
  const lab = await mount();
  const profile = saved(2), old = saved(1, c => { c.global.persona = "旧语气"; });
  const draft = structuredClone(profile.content);
  draft.games.holdem.identity = { name: draft.global.name, avatar: "鱼", persona: "德扑专属语气" };
  draft.games.holdem.behavior = { mode: "custom", max_wait_ms: 2350, max_public_speeches_per_hand: 2 };
  lab.render({ profile, versions: [old], draft });
  const diff = () => lab.contents(lab.find("lab-diff"));
  assert.match(diff(), /昵称 · 仅来源变化/);
  assert.match(diff(), /跟随昵称/);
  assert.match(diff(), /德州扑克专属\n德扑专属语气/);
  assert.match(diff(), /2\.35 秒/);
  assert.match(diff(), /2 条/);
  lab.change("version", "1");
  lab.change("target", "saved");
  assert.match(diff(), /旧语气/);
  assert.doesNotMatch(diff(), /德扑专属语气|2\.35 秒/);
  lab.change("version", "2");
  lab.change("target", "draft");
  lab.change("game", "zhajinhua");
  assert.equal(diff().trim(), "");
  assert.match(lab.contents(), /两边的适用配置相同/);
  assert.doesNotMatch(lab.contents(), /德扑专属语气/);
});

test("模块按游戏生效顺序显示，排除未启用的配置，不把其他游戏的正文放入预演", async () => {
  const lab = await mount();
  const profile = saved(1, c => {
    c.modules = [moduleText(1, "holdem", "旧笔记"), moduleText(2, "global", "移除的提示"),
      moduleText(3, "zhajinhua", "仅炸金花"), moduleText(4, "global", "停用的提示", false)];
  });
  const draft = structuredClone(profile.content);
  draft.modules[0].config.text = "<img onerror=alert(1)>";
  draft.modules[1].enabled = false;
  draft.modules.push(moduleText(5, "global", "新笔记"));
  lab.render({ profile, draft });
  const text = lab.contents(lab.find("lab-diff"));
  assert.match(text, /新增模块/);
  assert.match(text, /移除模块/);
  assert.match(text, /修改模块/);
  assert.match(text, /<img onerror=alert\(1\)>/);
  assert.doesNotMatch(lab.contents(), /仅炸金花|停用的提示|00000000-0000|e97a2490/);
  const pair = lab.find("lab-simulation").children.at(-1);
  assert.match(lab.contents(pair.children[1]), /新笔记[\s\S]+<img/);
  lab.change("game", "zhajinhua");
  assert.match(lab.contents(), /仅炸金花/);
  assert.doesNotMatch(lab.contents(), /旧笔记|<img/);
  draft.modules.push(moduleText(6, "global", "第二条"));
  const newer = saved(2, c => { c.modules = draft.modules.slice().reverse(); });
  lab.render({ profile: newer, draft });
  assert.match(lab.contents(), /模块顺序/);
});

test("模型 API 的两种游戏预演不误报桌面会话或暴露未发送的档案", async () => {
  const lab = await mount();
  const profile = saved(1, c => { c.global.persona = "独立会话提示"; c.modules = [moduleText(1, "global", "私人笔记")]; });
  lab.render({ profile, draft: profile.content, desktop: "api" });
  for (const game of ["holdem", "zhajinhua"]) {
    lab.change("game", game);
    assert.match(lab.contents(), /模型 API.*快捷提问/);
    assert.match(lab.contents(), /计算 · /);
    assert.doesNotMatch(lab.contents(), /桌面转发|独立会话提示|私人笔记|这把我可不让你了/);
  }
});

test("预演共用示例场景，桌面转发不展示虚构的模型输入或回复", async () => {
  const lab = await mount();
  const profile = saved(1, c => { c.global.persona = "独立会话提示"; c.modules = [moduleText(1, "global", "私人笔记")]; });
  lab.render({ profile, draft: profile.content });
  lab.change("scene", "1");
  assert.equal(lab.contents().match(/翻牌是/g)?.length, 2);
  lab.change("game", "zhajinhua");
  assert.equal(lab.contents().match(/你还没看牌/g)?.length, 2);
  lab.render({ profile, draft: profile.content, desktop: true });
  assert.match(lab.contents(), /不支持桌面转发/);
  lab.render({ profile, draft: profile.content, desktop: "cards-v1" });
  assert.match(lab.contents(), /炸金花.*快捷提问/);
  assert.equal(lab.contents().match(/你还没看牌/g)?.length, 2);
  assert.doesNotMatch(lab.contents(), /不支持桌面转发|独立会话提示|私人笔记/);
  lab.change("game", "holdem");
  lab.change("scene", "0");
  assert.match(lab.contents(), /感知聊天事件/);
  assert.doesNotMatch(lab.contents(), /独立会话提示|私人笔记|这把我可不让你了/);
  assert.match(lab.contents(), /不调用模型/);
  lab.render({ profile, draft: profile.content, desktop: "desktop_test_only" });
  assert.equal(lab.find("lab-scene").parentElement.hidden, true);
  assert.match(lab.contents(), /仅供私测，无法参与牌局/);
  assert.doesNotMatch(lab.contents(), /独立会话提示|私人笔记|感知聊天事件/);
  assert.deepEqual(lab.reads, []);
});

test("确认替换草稿时切换版本、编辑、忙碌或断开，都不能载入旧目标", async () => {
  const profile=saved(3), old=saved(1,c=>{c.global.name="旧版本";}), other=saved(2,c=>{c.global.name="前版本";});
  for (const which of ["selection","edit","busy","clear","cancel","okay"]) {
    let decide, check, detail;
    const lab=await mount({ask:(info, current)=>{
      check=current;
      detail=info.detail;
      return new Promise(resolve=>{decide=resolve;});
    }});
    const draft=structuredClone(profile.content);
    draft.global.name="新编辑";
    const args={profile,draft,versions:[old,other]};
    lab.render(args);
    lab.change("version","1");
    const waiting=lab.click("apply");
    assert.ok(check());
    assert.equal(lab.drafts.length,0);
    assert.doesNotMatch(detail,/旧版本|前版本|新编辑/);
    if(which==="selection")lab.change("version","2");
    if(which==="edit")lab.render({...args,draft:other.content});
    if(which==="busy")lab.render({...args,busy:true});
    if(which==="clear")lab.clear();
    assert.equal(!!check(),["cancel","okay"].includes(which));
    decide(which!=="cancel");
    await waiting;
    assert.deepEqual(lab.drafts,which==="okay"?[old]:[]);
  }
});

test("忙时拒绝载入，覆盖脏草稿必须确认，回调得到独立副本", async () => {
  const confirms = [];
  const lab = await mount({ confirm: text => { confirms.push(text); return confirms.length > 1; } });
  const profile = saved(2), old = saved(1, c => { c.global.name = "历史搭档"; });
  const draft = structuredClone(profile.content);
  draft.global.name = "我的草稿";
  const args = { profile, draft, versions: [old] };
  lab.render({ ...args, busy: true });
  lab.change("version", "1");
  await lab.click("apply");
  assert.equal(confirms.length, 0);
  lab.render(args);
  await lab.click("apply");
  assert.deepEqual(lab.drafts, []);
  await lab.click("apply");
  assert.deepEqual(lab.drafts, [old]);
  lab.drafts[0].content.global.name = "再改";
  assert.equal(old.content.global.name, "历史搭档");
  assert.equal(draft.global.name, "我的草稿");
  assert.match(lab.contents(), /另行保存档案/);
  lab.render({ ...args, draft: profile.content });
  await lab.click("apply");
  assert.equal(confirms.length, 2);
  assert.equal(lab.drafts.length, 2);
});

test("等待历史读取时阻止重复请求，撤权后清空内容并丢弃迟到结果", async () => {
  let finish, attempts = 0;
  const lab = await mount({ onLoad: () => new Promise(resolve => { attempts++; finish = resolve; }) });
  const profile = saved(2, c => { c.global.name = "已读取姓名"; });
  lab.render({ profile, draft: profile.content });
  lab.change("version", "1");
  const request = lab.click("load");
  await lab.click("load");
  assert.equal(attempts, 1);
  assert.equal(lab.find("lab-load").disabled, true);
  lab.clear();
  finish();
  await request;
  assert.equal(lab.root.hidden, true);
  assert.doesNotMatch(lab.contents(), /已读取姓名|读取第 1 版|当前）/);
  lab.render({ profile, draft: profile.content });
  assert.equal(lab.find("lab-version").value, "2");
  assert.ok(lab.find("lab-load").hidden);
  assert.deepEqual(lab.drafts, []);
});

test("显式加载历史版本后维持选择，预演沿用旧档兼容限制，载回完整昵称", async () => {
  const current = saved(2);
  const older = saved(1, c => {
    delete c.global_behavior;
    delete c.modules;
    c.global.name = "一二三四五六七八九十保留";
    c.global.avatar = "老";
  });
  const args = { profile: current, versions: [current], draft: current.content };
  const lab = await mount({ onLoad: async revision => {
    assert.equal(revision, 1);
    lab.render({ ...args, busy: true });
    lab.render({ ...args, versions: [current, older] });
  } });
  lab.render(args);
  lab.change("version", "1");
  await lab.click("load");
  assert.equal(lab.find("lab-version").value, "1");
  assert.equal(lab.find("lab-load").hidden, true);
  assert.match(lab.contents(), /已读取，编辑区未改变/);
  assert.match(lab.contents(), /一二三四五六七八九十/);
  assert.doesNotMatch(lab.contents(), /十保留/);
  await lab.click("apply");
  assert.equal(lab.drafts[0].content.global.name, older.content.global.name);
  const another = { ...current, profile_id: slot(8) };
  lab.render({ ...args, profile: another, versions: [another] });
  assert.equal(lab.find("lab-version").value, "2");
  assert.doesNotMatch(lab.contents(), /一二三四五|已载入第/);
});

