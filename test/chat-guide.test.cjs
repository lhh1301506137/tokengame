"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { chatGuide, capabilities } = require("../web/table/table-experience.js");
const { questions, reactions, visibleQuestions, ownQuestion } = require("../src/shared/companion-presets.js");

function current() {
  const me = { is_viewer:true, seat_id:"a", connected:true, public_scope_confirmed:true, in_hand:true, state:"ACTIVE",
    ai:{ mode:"ON", hand_quota_remaining:3 } };
  const view = { viewer_seat_id:"a", room:{ hand_index:2, game_id:"holdem" },
    model_connection:{ state:"host_seen", seat_id:"a" }, hand:{ status:"active",hand_id:"this" },
    messages:[], question_progress:[] };
  const agent = { approved:true, busy:false, seat:"active", driverReady:true, companionCards:true,
    gameSession:{ state:"desktop_game", session_id:"PRIVATE" },
    seatUsage:{unknown:0, policy:{mode:"on_request"}} };
  return { me, view, agent, inspect:(text,cap)=>chatGuide(agent,view,me,cap,text) };
}

test("模型 API 在牌桌提示实际发送范围，普通聊天和快捷提问分开",()=>{
  const {agent, inspect} = current();
  agent.companion = {host:"api"};
  agent.gameSession = null;
  agent.deviceDriverReady = true;
  assert.match(capabilities(agent), /模型 API.*已知的牌.*计费.*聊天原文.*不会发送/);
  assert.match(inspect("我有一对").label,/API 搭档不读原文.*问 AI/);
  assert.match(inspect(reactions[0][0]).label,/API 搭档可识别/);
  assert.match(inspect("我有一对",{reserved:"session"}).label,/不读原文.*最后 1 次/);
  assert.equal(inspect(questions[0].text).tone,"question");
  assert.doesNotMatch(inspect("我有一对").label,/我有一对|桌面搭档/);
});

test("桌面会话只解释固定内容，不带出草稿或连接标识，首尾空格按聊天原样处理",()=>{
  const { inspect, agent } = current();
  for(const text of ["", "草稿 PRIVATE", "<img>", "搭档，看看？", "可以吗？"+questions[0].text]) {
    const guide=inspect(text);
    assert.equal(guide.hand,"this");
    assert.match(guide.label,/不读原文.*问 AI/);
    assert.doesNotMatch(JSON.stringify(guide),/PRIVATE|草稿|<img>|搭档，|可以吗/);
  }
  for (const q of questions) {
    const payload = { scope:"TABLE_PUBLIC",speaker_type:"PLAYER",player_id:"p",seat_id:"a",hand_index:2 };
    for(const text of [q.text," "+q.text,q.text+"　",q.text+"呀",q.text.slice(0,-1)]) {
      const input = inspect(text), classification = ownQuestion({...payload,text},"a","p",2);
      assert.equal(input.tone==="question",!!classification);
      if(classification) {
        assert.ok(input.label.includes(q.label) && input.label.includes("额度"));
        assert.ok(!input.label.includes(text));
      } else if(text.trim()===q.text) assert.match(input.label,/空格.*普通聊天/);
    }
  }
  for(const [text,meaning] of reactions) {
    assert.ok(inspect(text).label.includes(meaning));
    assert.match(inspect(text).label,/不触发提问/);
    assert.match(inspect(text+text).label,/不读原文/);
  }
  agent.seatUsage.policy.mode="active";
  assert.match(inspect("普通话").label,/仍可能评估/);
  assert.match(inspect("👏").label,/可能评估/);
});

test("排队目标锁定在当前玩家的公开原问题序号，已配对或隐藏的原话不会影响确认",()=>{
  const {view, me} = current();
  me.player_id = "x";
  view.seats = [me];
  const q = {sequence:10,text:questions[0].text,player_id:"x",seat_id:"a",channel:"TABLE_PUBLIC",hand_index:2,speaker_type:"PLAYER"};
  view.messages = [q];
  view.question_progress = [{sequence:10,state:"waiting"}];
  assert.deepEqual(visibleQuestions(view,true).waiting,{prompt:questions[0],sequence:10});
  for (const change of [{player_id:"foreign"},{channel:"PRIVATE"},{reply_sequence:17}]) {
    view.messages = [{...q,...change,get text(){assert.fail("不读无资格的内容");}}];
    assert.equal(visibleQuestions(view,true).waiting,null);
  }
  view.messages = [q];
  me.locally_hidden = {ai:true};
  assert.equal(visibleQuestions(view,true).waiting,null);
});

test("手输和选择面板共用本席可见进度，能分辨重复发言与替换等待位",()=>{
  const { view, inspect } = current();
  view.messages=questions.map((q,i)=>({sequence:10+i,text:q.text,speaker_type:"PLAYER",seat_id:"a",hand_index:2}));
  view.question_progress=questions.map((q,i)=>({sequence:10+i,state:["active","waiting","closed","replaced"][i]}));
  assert.deepEqual(visibleQuestions(view), {active:questions[0],waiting:questions[1]});
  for(const q of questions.slice(0,2)) assert.match(inspect(q.text).label,/重复公开/);
  assert.match(inspect(questions[3].text).label,/替换等待中的「算代价」/);
  for(const change of [{hidden:true},{speaker_type:"SEAT_AI"},{seat_id:"b"},{hand_index:1},{sequence:500}]) {
    const messages=view.messages.map(m=>({...m,...change,get text(){assert.fail("不能读取不属于本席本手的正文");}}));
    assert.deepEqual(visibleQuestions({...view,messages}),{active:null,waiting:null});
  }
  view.room.hand_index++;
  assert.equal(inspect(questions[1].text).tone,"question");
});

test("独立会话按已生效的模式提示，未识别的载体不承诺可以读原文",()=>{
  const {agent,inspect}=current();
  for (const session of ["connected","awaiting_first_turn","resume_on_play"]) {
    agent.gameSession.state=session;
    agent.seatUsage.policy.mode="on_request";
    assert.match(inspect("共享内容").label,/可读对话.*仅.*触发/);
    agent.seatUsage.policy.mode="standard";
    assert.match(inspect("共享内容").label,/可读公开对话.*沉默/);
  }
  agent.gameSession=null;
  assert.doesNotMatch(inspect("保留").label,/可读|桌面/);
  agent.seatUsage=null;
  assert.doesNotMatch(inspect("保留").label,/仅|可读|桌面/);
  agent.gameSession={state:"desktop_test_only"};
  assert.equal(inspect("保留").hand,null);
  agent.gameSession={state:"desktop_game"};
  agent.companionCards=false;
  assert.match(inspect("保留").label,/旧版/);
  assert.equal(inspect(questions[0].text).hand,null);
});

test("仅显示当前已确认的活动席，解绑、换席、忙碌和脱离牌局不保留提问状态",()=>{
  for(const change of [
    f=>{f.me.is_viewer=false}, f=>{f.me.seat_id="replacement"},f=>{f.view.viewer_seat_id="other"},
    f=>{f.me.leave_requested=true},f=>{f.me.public_scope_confirmed=false},f=>{f.me.connected=false},
    f=>{f.view.model_adapter={attached:true}}, f=>{f.view.model_connection=null},
    f=>{f.view.model_connection.seat_id="b"},f=>{f.view.model_connection.state="unbound"}
  ]){
    const f=current(); change(f);
    assert.deepEqual(f.inspect(questions[0].text),{hand:null,label:"",tone:"paused"});
  }
  for(const change of [
    {busy:true},{driverReady:false},{approved:false},{seat:"in_use"},{seat:"material_accepted_waiting_driver"}
  ]){
    const f=current(); Object.assign(f.agent,change);
    const d=f.inspect(questions[0].text);
    assert.equal(d.hand,null); assert.match(d.label,/待核对/);
  }
  for(const change of [
    f=>{f.me.ai.mode="OFF"},f=>{f.me.ai.hand_quota_remaining=0},f=>{f.me.state="SIT_OUT"},
    f=>{f.me.in_hand=false},f=>{f.view.hand=null},f=>{f.view.hand.status="complete"},f=>{f.view.hand.hand_id=null}
  ]) {
    const f=current();change(f);
    const d=f.inspect(questions[0].text);
    assert.equal(d.hand,null); assert.ok(d.label);
    assert.doesNotMatch(d.label,/消耗额度/);
  }
});

test("最后一次评估仍在途，停止新问题但不把待确认说成沉默",()=>{
  const {agent,inspect}=current();
  assert.match(inspect(questions[0].text,{refreshing:true}).label,/核对调用次数/);
  const cap={capped:true,label:"本手预算已用完"};
  const before=inspect(questions[0].text,cap);
  assert.equal(before.hand,null); assert.match(before.label,/本手预算已用完.*仍可聊天/);
  agent.seatUsage.unknown=1;
  assert.match(inspect(questions[0].text,cap).label,/结果待确认/);
  assert.equal(inspect(questions[0].text,{capped:false}).hand,"this");
});
