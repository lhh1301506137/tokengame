"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { exitPlan, exitPrompt } = require("../web/table/table-experience.js");

function view() {
  return {
    viewer_seat_id:"a", room:{hand_index:4,hand_active:true}, hand:{hand_id:"4",street:"flop",status:"active"},
    action_panel:{is_actor:true, expected_revision:33}, messages:[{text:"private-sentinel"}],
    seats:[
      {seat_id:"b",is_viewer:false,in_hand:true,stack:240,private:["never-in-the-panel"]},
      {seat_id:"a",is_viewer:true,in_hand:true,stack:146,committed_this_hand:15,
        player_identity:{name:"private-name"},private:["never-in-the-panel"]},
    ],
  };
}
function fixture() {
  const nodes = {};
  function el(id) {
    return nodes[id] ??= { handlers:{}, textContent:"", addEventListener(type, fn){ this.handlers[type] = fn; },
      showModal(){ this.open = true; }, close(){ this.open = false; } };
  }
  const ask = exitPrompt(el);
  const state = { view:view(), ms:9999, online:true };
  const read = () => exitPlan(state.view, state.online, state.ms);
  const click = id => {
    const target = el("exit-" + id);
    if (id !== "recheck") return target.handlers.click();
    target.checked = !target.checked;
    target.handlers.change();
  };
  return { state, el, ask, click, read, open:() => ask.ask(read), modal:el("seat-exit") };
}
test("离桌信息只展示本席相关的状态、倒计时和测试筹码", () => {
  const v = view(), info = exitPlan(v,true,4001);
  assert.equal(info.situation,"第 4 手 · 轮到你");
  assert.equal(info.time,"还剩 5 秒");
  assert.equal(info.numbers,"桌上剩余 146  ·  本手已投 15");
  assert.match(info.outcome,/仍需你行动.*自动弃牌/);
  assert.match(info.refund,/本手结束后/);
  assert.doesNotMatch(JSON.stringify(info),/private-|never-in|240/);
  assert.equal(info.actor,true);
  assert.equal(exitPlan(null,true),null);
  assert.equal(exitPlan({...v,viewer_seat_id:"b"},true),null);
  v.seats.pop();
  assert.equal(exitPlan(v,true),null);
});
test("全下仍结算，已弃牌不再提醒自动弃牌，结算后不把历史投入算进当前金额", () => {
  const v = view(), me = v.seats[1];
  Object.assign(me,{all_in:true,stack:0});
  const allIn = exitPlan(v,true,0);
  assert.match(allIn.outcome,/已全下.*仍参与/);
  assert.equal(allIn.actor,false);
  assert.equal(allIn.time,"");
  assert.equal(allIn.offer,false);
  assert.match(allIn.numbers,/剩余 0/);
  me.hand_status = "folded";
  const folded = exitPlan(v,true,9999);
  assert.match(folded.outcome,/已弃牌/);
  assert.doesNotMatch(folded.outcome,/全下|自动弃/);
  v.hand.status = "complete";
  assert.equal(exitPlan(v,true).numbers,"");
  v.room.hand_active = false;
  const final = exitPlan(v,true,0);
  assert.match(final.situation,/已结算/);
  assert.equal(final.numbers,"桌上剩余 0");
  assert.match(final.refund,/实际余额/);
  delete me.player_identity;
  assert.equal(exitPlan(v,true).refund,"");
});
test("中途旁观、已暂离或已提出离桌，不暗示仍在场或可重复暂离", () => {
  const v = view(), me = v.seats[1];
  me.in_hand = false;
  const observer = exitPlan(v,true,2222);
  assert.match(observer.situation,/本手未参与/);
  assert.equal(observer.actor,false);
  assert.doesNotMatch(observer.outcome,/弃牌/);
  assert.equal(observer.offer,true);
  me.sit_out_after_hand = true;
  assert.equal(exitPlan(v,true).offer,false);
  me.sit_out_after_hand = false;
  me.state = "SIT_OUT";
  assert.equal(exitPlan(v,true).offer,false);
  me.state = "ACTIVE";
  me.leave_requested = true;
  assert.equal(exitPlan(v,true).offer,false);
  assert.match(exitPlan(v,true).situation,/已请求/);
});
test("断线、倒计时耗尽及异常筹码不得沿用旧金额、旧时间或错误报价", () => {
  const v = view();
  for (const p of [exitPlan(v,false,12346),exitPlan(v,true,0),exitPlan(v,true,-1)]) {
    assert.equal(p.actor,false);
    assert.equal(p.time,"");
    assert.equal(p.numbers,"");
    assert.equal(p.offer,false);
    assert.match(p.outcome,/等同步/);
  }
  Object.assign(v.seats[1],{stack:-1,committed_this_hand:1.2});
  assert.equal(exitPlan(v,true,null).numbers,"");
});
test("同一行动倒计时、聊天或对手资料变动不撤销意愿，重复打开和重复点击只完成一次", async () => {
  const f = fixture(), first = f.open();
  assert.equal(f.modal.open,true);
  assert.equal(await f.open(),null);
  assert.equal(f.el("exit-time").textContent,"还剩 10 秒");
  f.state.view.messages.push({text:"new"});
  f.state.view.action_panel.expected_revision++;
  f.state.view.seats[0].stack = 310;
  f.state.ms = 7900;
  f.ask.update();
  assert.equal(f.el("exit-time").textContent,"还剩 8 秒");
  assert.equal(f.el("exit-confirm").disabled,false);
  f.click("confirm"); f.click("confirm");
  assert.deepEqual(await first,{choice:"exit",version:f.read().version});
  assert.equal(f.modal.open,false);
  assert.equal(f.el("exit-numbers").textContent,"");
});
test("换手、换街、轮到我、全下、金额改变、断网和复网均须再次核对，确认点击本身也会复读", async () => {
  for (const change of [
    s => s.view.hand.hand_id = "5", s => s.view.hand.street = "turn", s => s.view.room.hand_index++,
    s => s.view.action_panel.is_actor = false, s => s.view.seats[1].all_in = true,
    s => s.view.seats[1].stack--, s => s.view.seats[1].committed_this_hand++,
    s => s.view.seats[1].participation_version = "4.1.9",
    s => s.online = false, s => s.ms = 0,
  ]) {
    const f = fixture(), ans = f.open();
    change(f.state);
    f.click("confirm");
    assert.equal(f.modal.open,true);
    assert.equal(f.el("exit-confirm").disabled,true);
    assert.equal(f.el("exit-recheck").hidden,false);
    // A second change on acknowledgement cannot be approved unseen.
    f.state.view.room.hand_index++;
    f.click("recheck");
    assert.equal(f.el("exit-confirm").disabled,true);
    f.ask.update();
    assert.equal(f.el("exit-confirm").disabled,true);
    f.click("recheck");
    assert.equal(f.el("exit-confirm").disabled,false);
    assert.equal(f.el("exit-recheck").hidden,false);
    f.click("recheck");
    assert.equal(f.el("exit-confirm").disabled,true);
    f.click("recheck");
    assert.equal(f.el("exit-confirm").disabled,false);
    f.click("confirm");
    assert.equal((await ans).choice,"exit");
  }
  const f = fixture(), ans = f.open();
  f.state.online = false; f.ask.update();
  assert.equal(f.el("exit-numbers").hidden,true);
  f.state.online = true; f.ask.update();
  assert.equal(f.el("exit-confirm").disabled,true);
  f.ask.close();
  assert.equal(await ans,null);
});
test("上下文消失、Esc、外部关闭与异常均取消，先前延迟的关闭事件不吞新确认", {timeout:1500}, async () => {
  const f = fixture(), first = f.open();
  let prevented = false;
  f.modal.handlers.cancel({preventDefault(){prevented=true;}});
  assert.ok(prevented);
  assert.equal(await first,null);
  const second = f.open();
  f.modal.handlers.close();
  assert.equal(f.modal.open,true);
  f.state.view = null;
  f.click("confirm");
  assert.equal(f.modal.open,false);
  assert.equal(await second,null);
  f.state.view = view();
  const third = f.open();
  f.modal.close(); f.modal.handlers.close();
  assert.equal(await third,null);
  f.modal.showModal = () => { throw new Error("unavailable"); };
  assert.equal(await f.open(),null);
  assert.equal(f.el("exit-situation").textContent,"");
});
test("返回和查看暂离仅指向控件，不能变成离桌", async () => {
  const f = fixture(), a = f.open();
  f.click("back");
  assert.equal((await a).choice,"back");
  const b = f.open();
  f.state.view.seats[1].sit_out_after_hand = true;
  f.click("sit");
  assert.equal(f.modal.open,true);
  f.state.view.seats[1].sit_out_after_hand = false;
  f.click("sit");
  assert.equal((await b).choice,"sit");
});
