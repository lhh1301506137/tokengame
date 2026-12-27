"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const page = fs.readFileSync(path.resolve(__dirname,"../web/table/table.js"),"utf8");

function fixture() {
  const nodes=new Map();
  const el=id=>{
    if(!nodes.has(id))nodes.set(id,{value:""});
    return nodes.get(id);
  };
  const state={workspace:"studio",studioEditRevision:5,studioCleanRevision:1};
  const agent={busy:false};
  const changes=[{key:"style",before:"",after:"quiet"},{key:"insight",before:"off",after:"price"}];
  for(const edit of changes) el("ai-holdem-"+edit.key).value=edit.after;
  el("ai-global-persona").value="其他修改";
  el("ai-zhajinhua-insight").value="equity";
  el("ai-global-style").value="analyst";
  const guard={epoch:3,edit:5,clean:true}, visits=[];
  const ctx={state,el,profileRules:require("../web/table/ai-profile-rules.js")(),agentUiEpoch:3,
    modelBindingBusy:false,seatDeparture:null,agentUiView:()=>agent,
    refreshStudioDraft:()=>visits.push("refresh"),renderStudioVersions:()=>visits.push("render")};
  const source=page.match(/^function undoStudioTrial\([\s\S]*?^}/m);
  assert.ok(source);
  vm.runInNewContext(source[0],ctx);
  return {ctx,changes,guard,agent,el,state,visits,run:(game="holdem")=>ctx.undoStudioTrial(game,changes,guard)};
}

test("一并恢复两项原下拉值，标记为未修改只适用于整个期间除试调外没有编辑",()=>{
  for(const [clean,rev,expected] of [[true,5,6],[false,5,1],[true,6,1]]) {
    const t=fixture();t.guard.clean=clean;t.state.studioEditRevision=rev;
    assert.equal(t.run(),true);
    assert.equal(t.el("ai-holdem-style").value,"");
    assert.equal(t.el("ai-holdem-insight").value,"off");
    assert.equal(t.el("ai-global-persona").value,"其他修改");
    assert.equal(t.el("ai-zhajinhua-insight").value,"equity");
    assert.equal(t.el("ai-global-style").value,"analyst");
    assert.equal(t.state.studioCleanRevision,expected);
    assert.equal(t.state.studioEditRevision,rev+1);
    assert.deepEqual(t.visits,["refresh","render"]);
    assert.equal(t.run(),false);
  }
});

test("撤回前先核对全部字段与当前工作面，任一过期或不合法都不改第一项",()=>{
  for(const change of [
    t=>t.el("ai-holdem-insight").value="equity",t=>t.ctx.agentUiEpoch++,
    t=>t.ctx.modelBindingBusy=true,t=>t.ctx.seatDeparture={},t=>t.agent.busy=true,
    t=>t.state.studioBusy=true,t=>t.state.studioInvalid=true,t=>t.state.workspace="game",
    t=>t.changes[1].key="persona",t=>t.changes[1].before="unknown",
    t=>t.changes[1]={...t.changes[0]},t=>t.changes.length=0
  ]) {
    const t=fixture();change(t);
    assert.equal(t.run(),false,String(change));
    assert.equal(t.el("ai-holdem-style").value,"quiet",String(change));
    assert.equal(t.state.studioEditRevision,5);
    assert.deepEqual(t.visits,[]);
  }
  const t=fixture();assert.equal(t.run("global"),false);
});

test("整份替换和成功读取基线即便没有替换草稿也使价格撤回过期。普通版本查看不换基线",()=>{
  const setter=page.match(/^function setStudioEditor\([\s\S]*?^}/m)[0];
  const update=page.match(/^async function runStudioAction\([\s\S]*?^}/m)[0];
  assert.match(setter,/profileLab\?\.endTrial\(\)/);
  const applied=update.indexOf("profileLab?.endTrial()");
  assert.ok(applied>update.indexOf("await local.saveProfile")&&applied<update.indexOf("state.savedProfile = profile;"));
});
