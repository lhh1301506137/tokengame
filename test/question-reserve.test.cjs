"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createSeatBudget, DEFAULT_USAGE_POLICY, validateUsagePolicy } = require("../src/agent/seat-budget.cjs");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const usage = import("../web/table/ai-usage.mjs");
const { chatGuide } = require("../web/table/table-experience.js");

function scene(hand = 1, type = "SEAT_ACTION_WINDOW_OPENED", game = "holdem") {
  return {
    schema:"tokengame.seat-ai-context.v1", seat_id:"A", player_id:"me",
    room:{room:{room_binding_id:"room-1",game_id:game},hand_index:hand,
      seats:[{seat_id:"A",player_id:"me",state:"ACTIVE",connected:true}]},
    hand:{status:"active",seats:[{id:"me",seat_id:"A"}]},
    source_event:{source_event_type:type,source_event_id:"trigger",hand_index:hand},
    timeline:[], recent_table_events:[],
  };
}
function ask(hand = 1, index = 0, override = {}, game) {
  const c = scene(hand,"PLAYER_PUBLIC_SPEECH",game);
  c.source_event.source_event_id = "q-"+hand+"-"+index;
  c.timeline.push({event_id:c.source_event.source_event_id,type:"PLAYER_PUBLIC_SPEECH",
    payload:{speaker_type:"PLAYER",scope:"TABLE_PUBLIC",hand_index:hand,seat_id:"A",player_id:"me",
      text:questions[index].text,...override}});
  return c;
}
function ledger(per_hand=3, per_session=30, sessions=new Map(), mode="reserve") {
  return createSeatBudget({policy:{mode,per_hand,per_session}, origin:"local",sessions});
}

test("默认策略保持原样，预留在最后一次前沿用标准的开局、换街和行动合并规则", () => {
  assert.deepEqual(DEFAULT_USAGE_POLICY,{mode:"standard",per_hand:3,per_session:30});
  assert.throws(()=>validateUsagePolicy({...DEFAULT_USAGE_POLICY,mode:"reserved"}));
  for(const type of ["SEAT_ACTION_WINDOW_OPENED","RAISE","ALL_IN","STREET_ADVANCED","BET",
    "PLAYER_PUBLIC_SPEECH","HAND_SETTLED","CHECK"]) {
    for (const last of [null,{type:"player_action",action:"bet"},{type:"player_action",action:"call"},
      {type:"street_advanced"}]) {
      const c=scene(1,type);
      if(last)c.recent_table_events=[last];
      const normal = ledger(3,30,new Map(),"standard");
      assert.equal(ledger().reserve(c),normal.reserve(c),type+" "+JSON.stringify(last));
    }
  }
  assert.ok(ledger(1,1,new Map(),"standard").reserve(scene()));
  assert.equal(ledger(1,1,new Map(),"on_request").reserve(scene()),false);
});

test("德扑和炸金花都能给本人提问留下单手最后一次，其他人的原句和普通聊天用不了", () => {
  for(const game of ["holdem","zhajinhua"]) for(const i of questions.keys()) {
    const l=ledger();
    assert.ok(l.reserve(scene(1,"SEAT_ACTION_WINDOW_OPENED",game))); l.confirm("silent");
    assert.ok(l.reserve(scene(1,"RAISE",game))); l.confirm("discarded");
    for(const c of [scene(1,"STREET_ADVANCED",game),scene(1,"ALL_IN",game),
      ask(1,i,{seat_id:"B",player_id:"them"},game),ask(1,i,{speaker_type:"SEAT_AI"},game),
      ask(1,i,{scope:"PRIVATE"},game),ask(1,i,{text:questions[i].text+" "},game),
      ask(1,i,{text:"👏"},game),ask(1,i,{hand_index:2},game)]) {
      assert.equal(l.reserve(c),false);
    }
    assert.deepEqual([l.snapshot().calls,l.snapshot().skipped_mode,l.snapshot().skipped_budget],[2,8,0]);
    const mine=ask(1,i,{},game);
    mine.source_event={source_event_type:"SEAT_ACTION_WINDOW_OPENED",source_event_id:"check",
      hand_index:1,question_event_id:mine.timeline[0].event_id};
    mine.recent_table_events=[{type:"player_action",action:"check"}];
    assert.ok(pendingQuestion(mine));
    assert.ok(l.reserve(mine));
    assert.equal(l.reserve(ask(1,(i+1)%4,{},game)),false);
    assert.deepEqual([l.snapshot().unknown,l.snapshot().skipped_budget],[1,1]);
    l.confirm("published");
    assert.equal(l.handUsage().published,1);
    assert.ok(l.reserve(scene(2,"BET",game)));
    assert.equal(l.snapshot().hand_calls,1);
  }
});

test("同席跨手、切换模式和重连沿用整场记录，整场最后一次也只供本人提问", () => {
  const sessions=new Map(), start=ledger(6,3,sessions,"standard");
  assert.ok(start.reserve(scene(1))); start.confirm("published");
  assert.ok(start.reserve(ask(2,1))); start.confirm("silent");
  const next=ledger(6,3,sessions);
  assert.equal(next.reserve(scene(2,"RAISE")),false);
  assert.equal(next.reserve(ask(2,1)),false,"已有借记的问题不能触发第二次");
  assert.equal(next.reserve(scene(3,"BET")),false);
  assert.equal(next.reserve(ask(3,0,{player_id:"not-me"})),false);
  assert.equal(next.snapshot().calls,2);
  assert.ok(next.reserve(ask(3,2))); next.confirm("silent");
  assert.equal(ledger(6,3,sessions).reserve(ask(4,3)),false);
  assert.equal(next.snapshot().calls,3);
  assert.equal(next.snapshot().skipped_budget,1);
});

test("只剩一次时拒绝已失效、来不及处理或无法送达的提问，没发出就不扣次数", () => {
  for (const [hand,total] of [[1,30],[3,1],[1,1]]) {
    const l=ledger(hand,total);
    for (const type of ["SEAT_ACTION_WINDOW_OPENED","PLAYER_PUBLIC_SPEECH","ALL_IN","HAND_SETTLED"]) {
      assert.equal(l.reserve(scene(1,type)),false);
    }
    const mine=ask();
    assert.equal(l.reserve(mine,false),false);
    mine.room.seats[0].connected=false;
    assert.equal(l.reserve(mine),false);
    mine.room.seats[0].connected=true;
    mine.hand.status="complete";
    assert.equal(l.reserve(mine),false);
    mine.hand.status="active";
    assert.equal(l.reserve(mine,true,{expired:true}),false);
    assert.equal(l.snapshot(true).skipped_expired,1);
    assert.equal(l.snapshot().calls,0);
    assert.ok(l.reserve(mine));
    assert.equal(l.snapshot().unknown,1);
    assert.equal(l.reserve(ask(1,2)),false);
  }
});

function live() {
  const me={seat_id:"A",is_viewer:true,public_scope_confirmed:true,connected:true,state:"ACTIVE",
    in_hand:true,ai:{mode:"ON",hand_quota_remaining:3,status:"IDLE"}};
  const view={room:{hand_index:3},viewer_seat_id:"A",messages:[],hand:{status:"active",hand_id:"own-hand"},
    model_connection:{state:"host_seen",seat_id:"A"}};
  const agent={approved:true,busy:false,seat:"active",driverReady:true,companionCards:true,gameSession:{state:"desktop_game"}};
  return {me,view,agent};
}
test("提问提示只依据本席当前回执，过期、禁用、未核对和上限优先，普通聊天不会耗掉预留",async()=>{
  const {validateSeatUsage,tableAllowance}=await usage;
  const {me,view,agent}=live();
  const l=ledger(2,10);
  l.reserve(scene(3)); l.confirm("silent");
  const u=agent.seatUsage=validateSeatUsage(l.snapshot(),l.handUsage());
  const status=()=>tableAllowance(u,3,me,view);
  assert.equal(status().reserved,"hand");
  assert.equal(status().capped,false);
  assert.match(status().label,/本手.*1 次.*提问/);
  assert.match(status().detail,/问 AI/);
  const hint=draft=>chatGuide(agent,view,me,status(),draft);
  assert.match(hint("你好").label,/留给.*提问/);
  assert.match(hint("🤔").label,/留给.*提问/);
  assert.match(hint(questions[1].text).label,/最后 1 次/);
  assert.equal(hint(questions[1].text).tone,"question");
  assert.match(hint(" "+questions[1].text).label,/空格/);
  agent.gameSession.state="connected";
  assert.match(hint("普通闲聊").label,/留给.*提问/);
  const total=tableAllowance({...u,policy:{...u.policy,per_hand:6,per_session:2}},3,me,view);
  assert.equal(total.reserved,"session");
  assert.match(total.label,/整场.*1 次.*提问/);
  assert.equal(tableAllowance({...u,hand_index:2},3,me,view).reserved,undefined);
  // Yesterday's one remaining session call must not look allocated in the
  // new hand merely because the computed session cap is still one.
  for(const hand_index of [null,2]){
    const old={...u,hand_index,policy:{...u.policy,per_session:2}};
    assert.equal(tableAllowance(old,3,me,view).reserved,undefined);
  }
  for(const change of [{connected:false},{in_hand:false},{state:"SIT_OUT"}]){
    assert.equal(tableAllowance(u,3,{...me,...change},view).reserved,undefined);
  }
  assert.equal(tableAllowance({...u,hand_index:null},3,me,view).reserved,undefined);
  view.hand.status="complete";
  assert.equal(status().reserved,undefined);
  view.hand.status="active";
  me.ai.hand_quota_remaining=0;
  assert.equal(status().capped,true);
  assert.equal(status().reserved,undefined);
  assert.equal(hint(questions[1].text).hand,null);
  me.ai.hand_quota_remaining=2;
  me.ai.mode="OFF";
  assert.equal(status().reserved,undefined);
  me.ai.mode="ON";
  assert.equal(tableAllowance({...u,calls:10},3,me,view).reserved,undefined);
  assert.equal(tableAllowance({...u,hand_calls:2},3,me,view).reserved,undefined);
  assert.equal(tableAllowance(u,3,{...me,is_viewer:false},view),null);
});
