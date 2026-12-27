"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

const env = {};
vm.runInNewContext(fs.readFileSync(require.resolve("../web/table/studio-companion.js"),"utf8"),env);
function mount() {
  const state = {scope:"global", epoch:1, seat:"A", edit:3, dirty:true};
  const nodes = new Map(), focus = [], tabs = [];
  function el(id) {
    if (!nodes.has(id)) nodes.set(id,{
      id, hidden:false, disabled:false, isConnected:true, textContent:"", events:{}, dataset:{},
      get value(){ throw Error("位置不应读取玩家内容"); },
      addEventListener(type, listener){this.events[type]=listener;},
      closest(selector){return selector==="#ai-module-list" && this.module ? el("ai-module-list") : null;},
      setSelectionRange(...args){this.restored=args;},
    });
    return nodes.get(id);
  }
  const form=el("ai-profile-form");
  form.contains=node=>node.isConnected;
  const api=env.TokenGoldStudioCompanion.mountResume({el, snapshot:()=>({...state}),
    selectTab:scope=>{tabs.push(scope);state.scope=scope;},focus:item=>focus.push(item.id)});
  const panel=el("studio-resume-panel"), label=el("studio-resume-label");
  const event=(type,target)=>form.events[type]({target});
  const edit=(id="ai-profile-persona", type="input")=>{state.edit++;event(type,el(id));return el(id);};
  function away(){api.workspace(false);api.workspace(true);}
  api.workspace(true);
  return {state,el,api,panel,label,focus,tabs,event,edit,away,
    resume:()=>el("studio-resume").events.click(),dismiss:()=>el("studio-resume-dismiss").events.click()};
}

test("只有离开再返回工作室才提供继续编辑。刷新不抢焦点，主动继续仅恢复原反向选区",()=>{
  const t=mount(),input=t.edit();
  assert.equal(t.panel.hidden,true);
  Object.assign(input,{selectionStart:3,selectionEnd:9,selectionDirection:"backward",scrollTop:44});
  t.api.workspace(true);
  assert.equal(t.panel.hidden,true);
  t.api.workspace(false);
  input.scrollTop=0;
  assert.equal(t.panel.hidden,true);
  t.api.workspace(true);
  t.api.workspace(true);
  assert.equal(t.panel.hidden,false);
  assert.equal(t.label.textContent,"全局档案 · 人格提示词");
  assert.deepEqual(t.focus,[]);
  t.state.scope="holdem";
  t.resume();
  assert.deepEqual(t.tabs,["global"]);
  assert.deepEqual(t.focus,["ai-profile-persona"]);
  assert.deepEqual(input.restored,[3,9,"backward"]);
  assert.equal(input.scrollTop,44);
  assert.equal(t.panel.hidden,true);
  t.resume();
  assert.equal(t.tabs.length,1);
});

test("点忽略后不再出现，继续编辑新字段才能重新记录",()=>{
  const t=mount();t.edit();t.away();t.dismiss();t.away();t.resume();
  assert.equal(t.panel.hidden,true);
  assert.deepEqual(t.focus,["studio-title"]);
  t.edit("ai-profile-avatar");t.away();
  assert.match(t.label.textContent,/文字头像/);
  t.resume();
  assert.equal(t.focus.at(-1),"ai-profile-avatar");
});

test("只跟随最近一次编辑，跨游戏保留目标范围，选择框不调用文本选区接口",()=>{
  const t=mount();t.edit();t.away();
  t.state.scope="zhajinhua";
  const input=t.edit("ai-zhajinhua-style","change");
  assert.equal(t.panel.hidden,true);
  t.away(); t.state.scope="global";
  assert.match(t.label.textContent,/炸金花.*风格/);
  t.resume();
  assert.deepEqual(t.tabs,["zhajinhua"]);
  assert.equal(input.restored,undefined);
  assert.deepEqual(t.focus,["ai-zhajinhua-style"]);
});

test("动作后代次、座位、编辑版本或脏状态变化，老入口不得恢复",()=>{
  for(const patch of [{epoch:7},{seat:null},{seat:"B"},{edit:8},{dirty:false}]) {
    const t=mount();t.edit();t.away();
    Object.assign(t.state,patch);t.resume();
    assert.deepEqual(t.tabs,[],JSON.stringify(patch));
    assert.equal(t.panel.hidden,true);
    assert.equal(t.label.textContent,"");
  }
});

test("已禁用、移除、失去座位以及已清理的输入均不跳转",()=>{
  for(const mode of ["disabled","removed","clear","notSeated","away"]) {
    const t=mount();
    if(mode==="notSeated")t.state.seat=null;
    const input=t.edit();t.away();
    if(mode==="disabled")input.disabled=true;
    if(mode==="removed")input.isConnected=false;
    if(mode==="clear")t.api.clear();
    if(mode==="away")t.api.workspace(false);
    t.resume();
    assert.equal(t.panel.hidden,true);
    assert.deepEqual(t.focus,[]);
  }
});

test("不把试算、气泡位置、版本输入、历史预演或保存动作当作档案字段",()=>{
  for(const id of ["ai-trial-players","ai-bubble-align","ai-restore-revision","lab-game","ai-profile-save","ai-profile-secret",""]) {
    const t=mount();
    t.edit(id);t.away();
    assert.equal(t.panel.hidden,true,id);
  }
});

test("行为开关、继承开关和数字框只使用固定字段名",()=>{
  for(const [scope,id] of [["holdem","ai-max-wait"],["global","ai-global-max-speeches"],
     ["zhajinhua","ai-zhajinhua-behavior-custom"],["holdem","ai-inherit-persona"],["zhajinhua","ai-zhajinhua-inherit-name"]]){
    const t=mount();t.state.scope=scope;t.edit(id);t.away();
    assert.equal(t.panel.hidden,false,id);
    t.resume();assert.deepEqual(t.focus,[id]);
  }
});

test("模块控件必须来自实际模块列表，替换列表节点后不能指向同序号的其他模块",()=>{
  const t=mount();t.state.scope="modules";
  const input=t.el("");input.dataset.field="text";
  t.edit("");t.away();
  assert.equal(t.panel.hidden,true);
  input.module=true;
  t.edit("");t.away();
  assert.match(t.label.textContent,/能力与成长.*配置内容/);
  input.isConnected=false;t.resume();
  assert.deepEqual(t.focus,[]);
});

test("输入后直接切页可以恢复零位置光标，继续后再次回桌会记住最新光标",()=>{
  const t=mount(),input=t.edit("ai-profile-name");
  Object.assign(input,{selectionStart:0,selectionEnd:0,selectionDirection:"none"});
  t.away();t.resume();assert.deepEqual(input.restored,[0,0,"none"]);
  input.selectionStart=input.selectionEnd=2;
  t.away();t.resume();assert.deepEqual(input.restored,[2,2,"none"]);
});

test("未入座和已保存时的输入，不会在入桌或后续出现脏状态时获得入口",()=>{
  for(const patch of [{seat:null},{dirty:false}]) {
    const t=mount();
    Object.assign(t.state,patch);t.edit();
    t.state.seat="A"; t.state.dirty=true;
    t.away();
    assert.equal(t.panel.hidden,true);
  }
});

test("切回原标签时若目标仍隐藏，停止定位并清理入口",()=>{
  const t=mount(),input=t.edit();
  t.away();
  input.closest=selector=>selector==="[hidden]" ? {} : null;
  t.resume();t.away();
  assert.deepEqual(t.focus,[]);
  assert.equal(t.panel.hidden,true);
});

test("未入座或没有未保存编辑时，不读取输入控件信息",()=>{
  for(const patch of [{seat:null},{dirty:false}]) {
    const t=mount();
    Object.assign(t.state,patch);
    t.event("input",{get id(){throw Error("不应检查输入控件");}});
    assert.equal(t.panel.hidden,true);
  }
});
