"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { localPrompt } = require("../web/table/table-experience.js");

function setup(){
  const nodes = new Map();
  const el = id => {
    if(!nodes.has(id)) nodes.set(id,{textContent:"",dataset:{},events:{},
      addEventListener(name, fn) { this.events[name]=fn; },
      showModal() { this.open=true; },close() { this.open=false; }});
    return nodes.get(id);
  };
  const modal=el("local-choice"),state={valid:true,turn:"还剩 7 秒",canReturn:true};
  let returns=0;
  const use=localPrompt(el,()=>{returns++;});
  const read=()=>({...state});
  const ask=(fn=read)=>use.ask({heading:"清空牌谱？",detail:"移除当前记录",action:"确认清空",danger:true},fn);
  const click=name=>el("local-"+name).events.click();
  return {state,ask,el,click,modal,update:use.update,close:use.close,returns:()=>returns};
}

test("本机确认重复打开、取消和过期关闭事件不会批准操作，也不会吞下一次确认", {timeout:1500},async()=>{
  const f=setup(),first=f.ask();
  assert.equal(f.modal.open,true);
  assert.equal(f.el("local-accept").dataset.danger,"true");
  assert.equal(await f.ask(),false);
  f.click("cancel");
  assert.equal(f.modal.open,false);
  assert.equal(await first,false);
  assert.equal(f.el("local-message").textContent,"");
  const next=f.ask();
  f.modal.events.close();
  assert.equal(f.modal.open,true);
  f.click("accept");f.click("accept");
  assert.equal(f.modal.open,false);
  assert.equal(await next,true);
  assert.equal(f.returns(),0);
});
test("确认点击必须复读，已变的内容即使恢复也无法沿用旧授权", {timeout:1500},async()=>{
  const f=setup(),first=f.ask();
  f.state.valid=false;
  f.click("accept");
  assert.equal(f.modal.open,true);
  assert.equal(f.el("local-accept").disabled,true);
  assert.equal(f.el("local-change").hidden,false);
  f.state.valid=true;f.update();f.click("accept");
  assert.equal(f.modal.open,true);
  f.close();
  assert.equal(await first,false);
});
test("回桌仅在本次轮到我时成立，最新倒计时不触发任何动作", {timeout:1500},async()=>{
  const f=setup(),first=f.ask();
  assert.equal(f.el("local-clock").textContent,"还剩 7 秒");
  f.state.turn="还剩 3 秒"; f.update();
  assert.equal(f.el("local-clock").textContent,"还剩 3 秒");
  assert.equal(f.returns(),0);
  f.state.canReturn=false;f.click("return");
  assert.equal(f.el("local-return").hidden,true);
  assert.equal(f.modal.open,true);
  assert.equal(f.returns(),0);
  f.state.canReturn=true;f.update();f.click("return");
  assert.equal(f.modal.open,false);
  assert.equal(f.returns(),1);
  assert.equal(await first,false);
});
test("Esc、外部关闭、无法显示、丢失数据和读取异常均不写入", {timeout:1500},async()=>{
  const f=setup();
  let prevented=false;
  const first=f.ask();
  f.modal.events.cancel({preventDefault(){prevented=true;}});
  assert.ok(prevented);
  assert.equal(f.modal.open,false);
  assert.equal(await first,false);
  const second=f.ask();
  f.modal.close();f.modal.events.close();
  assert.equal(await second,false);
  assert.equal(await f.ask(()=>null),false);
  assert.equal(await f.ask(()=>{throw Error("unavailable");}),false);
  f.modal.showModal=()=>{throw Error("hidden");};
  assert.equal(await f.ask(),false);
  assert.equal(f.el("local-title").textContent,"");
});
