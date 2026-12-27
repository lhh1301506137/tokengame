"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { reviewChat, speechScenes, reviewPrompts, receipt } = require("../web/table/table-experience.js");
const { questions } = require("../src/shared/companion-presets.js");
const theater = import("../web/table/replay-theater.mjs");
const labels = {call:"跟注", check:"过牌", raise:"加注", fold:"弃牌"};

function fixture() {
  const board = ["2s","Jh","Td","9h"];
  const hand = {hand_id:"round",hand_index:4,board,omitted:0,
    seats:[{seat:1,seat_id:"A",start:200,end:192,net:-8},{seat:4,seat_id:"D",start:200,end:208,net:8}],
    opening:{dealer:1,posted:[{seat:1,kind:"small_blind",paid:1},{seat:4,kind:"big_blind",paid:2}]},
    actions:[{seat:1,action:"raise",paid:7,to:8},{seat:4,action:"call",paid:6},
      {street:"flop",board:board.slice(0,3)},{seat:4,action:"check"},{seat:1,action:"check"},
      {street:"turn",board},{seat:4,action:"bet",paid:10},{seat:1,action:"fold"}]};
  const owner = {seat_id:"A",player_id:"Alice",seat_index:0};
  const me = {...owner,is_viewer:true};
  const q = {...owner,sequence:2,hand_index:4,channel:"TABLE_PUBLIC",hidden:false,
    speaker_type:"PLAYER",text:questions[0].text,at:1000,reply_sequence:5};
  const a = {...owner,sequence:5,hand_index:4,channel:"TABLE_PUBLIC",hidden:false,
    speaker_type:"SEAT_AI",text:"这下有意思了。",question_sequence:2,at:4600,based_on_street:"preflop",
    late:true,review_steps:{hand_id:"round",asked:0,start:1,published:3}};
  const peer = {seat_id:"D",player_id:"Dan",seat_index:3};
  const wait = {...q,sequence:3,at:2040,reply_sequence:undefined};
  const view = {viewer_seat_id:"A",seats:[me, peer],hand:{hand_id:"round",status:"complete"},
    room:{hand_index:4,hand_active:false,game_id:"holdem"},question_progress:[{sequence:3,state:"closed"}],
    messages:[{...q,...peer,sequence:1,reply_sequence:4},q,wait,
      {...a,...peer,sequence:4,question_sequence:1,review_steps:{...a.review_steps}},a]};
  const read = async () => {
    const frames = (await theater).speechFrames(hand,view.room.game_id);
    const chat = reviewChat(view.messages,4,hand.seats,me,false);
    const scenes = speechScenes(hand,frames,view.messages,chat.speeches,me,hand.actions.length);
    return reviewPrompts(view,hand,frames,scenes,labels);
  };
  return {hand,q,a,wait,me,view,read};
}

test("仅在起评落点可信时提供分段，不把总耗时当成模型速度",async()=>{
  const f = fixture();
  const segments = async () => (await f.read())[0]?.details?.filter(s=>s.startsWith("排队 ")) ?? [];
  for (const q of [undefined,null,-1,1.2,"60",3601,Infinity]) {
    f.a.question_queue_ms = q;
    assert.deepEqual(await segments(),[]);
  }
  for (const [q, text] of [[0,"排队 0 毫秒 · 助手处理 3.6 秒"],[281,"排队 281 毫秒 · 助手处理 3.319 秒"],
    [1000,"排队 1 秒 · 助手处理 2.6 秒"],[3600,"排队 3.6 秒 · 助手处理 0 毫秒"]]) {
    f.a.question_queue_ms = q;
    assert.deepEqual(await segments(),[text]);
  }
  f.a.at = f.q.at-1;
  assert.deepEqual(await segments(),[]);
  f.a.at = 4600;
  delete f.a.review_steps.asked;
  assert.deepEqual(await segments(),[]);
});

test("同文同答按本席消息序号配对，排队、评估和公开后的动作只计入一段",async()=>{
  const f = fixture(), rows = await f.read();
  assert.deepEqual(rows.map(x=>[x.key,x.phase,x.jump]),[[2,"answered",5],[3,"closed",undefined]]);
  const [answered,closed] = rows;
  assert.equal(answered.question,f.q.text);
  assert.equal(answered.answer,f.a.text);
  assert.equal(answered.wait,"3.6 秒");
  assert.deepEqual(answered.waitingSteps,[1]);
  assert.deepEqual(closed,{key:3,question:f.q.text,phase:"closed"});
  const d = answered.details.join("\n");
  assert.match(d,/提问时 · 翻牌前 · 开局/);
  assert.match(d,/排队期间[^]*第 1 步 · 你 · 加注到 8（补 7）/);
  assert.match(d,/评估期间 · 共 2 步\n第 2 步 · 4 席 · 跟注 6\n第 3 步/);
  assert.match(d,/评估期间[^]*第 3 步 · 翻牌/);
  assert.match(d,/公开时 · 翻牌\n回复后 · 第 5 步 · 你 · 过牌$/);
  assert.equal(d.match(/第 1 步/g).length,1);
  assert.doesNotMatch(d,/弃牌|转牌|采纳|Alice|Dan/);
});

test("长间隔摘要明确标注节选，保留本人发言前动作、换街及后续首步",async()=>{
  const f=fixture();
  Object.assign(f.a.review_steps,{asked:0,start:6,published:7});
  f.a.based_on_street="turn";f.a.late=false;
  const [row]=await f.read();
  assert.deepEqual(row.waitingSteps,[1,5]);
  const text=row.details.join("\n");
  assert.match(text,/排队期间 · 共 6 步（节选）/);
  assert.match(text,/第 1 步 · 你 · 加注[^]*第 3 步 · 翻牌[^]*第 5 步 · 你 · 过牌[^]*第 6 步 · 转牌/);
  assert.match(text,/评估期间 · 第 7 步[^]*回复后 · 第 8 步 · 你 · 弃牌/);
  assert.doesNotMatch(text,/第 2 步|第 4 步/);
});

test("提问到公开无变化、对方行动、本人自动行动和公开后结果分开",async()=>{
  const f = fixture();
  const s = f.a.review_steps;
  Object.assign(s,{asked:1,start:1,published:1}); f.a.late=false;
  let d = (await f.read())[0].details.join("\n");
  assert.match(d,/提问到回复 · 翻牌前，牌局未变/);
  assert.doesNotMatch(d,/加注|排队期间|评估期间/);
  s.published=2;
  d=(await f.read())[0].details.join("\n");
  assert.match(d,/评估期间.*4 席 · 跟注 6/);
  assert.doesNotMatch(d,/牌局未变|排队期间/);
  f.hand.actions[4].automatic=true;
  Object.assign(s,{asked:1,start:3,published:5}); f.a.based_on_street="flop";
  d=(await f.read())[0].details.join("\n");
  assert.match(d,/排队期间[^]*第 3 步 · 翻牌/);
  assert.match(d,/评估期间[^]*第 5 步 · 你 · 过牌（自动）/);
  assert.match(d,/回复后 · 第 8 步 · 你 · 弃牌$/);
  assert.doesNotMatch(d,/牌局未变|主动过牌|采纳/);
});

test("旧回答、越界提问步数或不可信动作降级，不把排队时的加注当评估动作",async()=>{
  for(const bad of [-1,1.5,2,null,"0",undefined]){
    const f=fixture(); f.a.review_steps.asked=bad;
    const [row]=await f.read();
    assert.equal(row.jump,5);
    assert.equal(row.waitingSteps,undefined);
    assert.match(row.details.join(" "),/步骤未记录/);
    assert.doesNotMatch(row.details.join(" "),/排队期间|加注|牌局未变/);
  }
  for(const change of [f=>delete f.a.review_steps,f=>f.a.review_steps.published=100,
    f=>f.hand.omitted=1,f=>f.hand.opening=undefined]){
    const f=fixture();change(f);
    const [row]=await f.read();
    assert.equal(row.jump,undefined);
    assert.equal(row.waitingSteps,undefined);
    assert.equal(row.answer,f.a.text);
    assert.match(row.details.join(" "),/缺少完整的行动对照/);
    assert.doesNotMatch(row.details.join(" "),/牌局未变|第 [0-9] 步|排队期间/);
  }
});

test("等待期间的预演严格排除提问前、回复后、对方、发牌与自动决定",async()=>{
  const f=fixture();
  const choices = async (asked,start,published,street,late) => {
    Object.assign(f.a.review_steps,{asked,start,published});
    Object.assign(f.a,{based_on_street:street,late});
    return (await f.read())[0].waitingSteps;
  };
  assert.deepEqual(await choices(0,0,1,"preflop",false),[1]);
  assert.equal(await choices(1,1,1,"preflop",false),undefined);
  assert.equal(await choices(1,3,4,"flop",false),undefined);
  assert.deepEqual(await choices(1,3,5,"flop",false),[5]);
  f.hand.actions[4].automatic=true;
  assert.equal(await choices(1,3,5,"flop",false),undefined);
  assert.deepEqual(await choices(0,1,7,"preflop",true),[1]);
  assert.deepEqual(await choices(0,1,8,"preflop",true),[1,8]);
  assert.equal(await choices(0,1,8,"preflop",false),undefined);
});

test("本手未答只按本人当前进度显示，下一手不补猜，但保留可核对的历史回答",async()=>{
  for(const state of ["replaced","active","waiting","closed"]){
    const f=fixture();
    f.view.question_progress[0].state=state;
    assert.deepEqual((await f.read())[1],{key:3,question:f.wait.text,phase:state});
    for (const change of [()=>f.view.room.hand_active=true,()=>f.view.hand.status="active",
      ()=>f.view.hand.hand_id="other",()=>f.view.room.hand_index=5]){
      f.view.room.hand_active=false;f.view.hand={status:"complete",hand_id:"round"};
      change();
      assert.deepEqual((await f.read()).map(x=>x.key),[2]);
    }
  }
  const f=fixture();f.view.messages=f.view.messages.filter(m=>m===f.wait);
  assert.deepEqual(await f.read(),[{key:3,question:f.wait.text,phase:"closed"}]);
  f.view.question_progress=[];assert.deepEqual(await f.read(),[]);
});

test("隐藏、换席、同号新玩家、序号冲突与错手不暴露私人复盘",async()=>{
  for(const change of [f=>f.me.is_viewer=false,f=>f.me.is_viewer="yes",f=>f.me.seat_index=1,f=>f.me.player_id="Another",
    f=>f.me.locally_hidden={ai:true},f=>f.me.locally_hidden={player:true},f=>f.me.locally_hidden={seat:true},
    f=>f.hand.seats[0].seat_id="new",f=>f.hand.seats[0].seat=2,
    f=>f.hand.seats.push({...f.hand.seats[0]}),f=>f.view.viewer_seat_id="D"]){
    const f=fixture();change(f);assert.deepEqual(await f.read(),[],String(change));
  }
  for(const change of [f=>f.a.seat_departed=true,f=>f.q.seat_index=3,f=>f.a.seat_index=3,
    f=>f.q.hidden=true,f=>f.a.hidden=true,f=>f.q.channel="OTHER",f=>f.a.hand_index=3,
    f=>f.q.reply_sequence=4,f=>f.a.question_sequence=3,f=>f.a.review_steps.hand_id="different",
    f=>f.view.messages.push({...f.q}),f=>f.view.messages.push({...f.a})]){
    const f=fixture();change(f);
    assert.deepEqual((await f.read()).map(r=>r.key),[3],String(change));
  }
});

test("公开摘要、分享回放和本机牌谱不吸收本人进度和提问落点",async()=>{
  const f=fixture(), before=structuredClone(f.view);
  const saved=structuredClone(f.hand);
  const [{publicHand,extractPublicHand},{replayDocument}]=await Promise.all([import("../web/table/hand-library.mjs"),theater]);
  const content=async(extra={})=>{
    const hand={...f.hand,hand_id:"hand-4-09c5d46d-ac2d-4078-a45b-e80fcbc81ca3",...extra};
    const saved=extractPublicHand({...f.view,last_review:hand},"Alice",14000);
    assert.equal(saved?.mine,1);
    return [receipt([hand],"A",f.view.messages),publicHand(hand,"holdem"),saved,await replayDocument(hand,"holdem")];
  };
  const original=await content();
  await f.read();
  assert.deepEqual(f.hand,saved);assert.deepEqual(f.view,before);
  assert.deepEqual(await content({messages:f.view.messages,question_progress:f.view.question_progress,
    review_steps:f.a.review_steps,asked:0}),original);
  f.view.question_progress=[];delete f.a.review_steps.asked;
  assert.deepEqual(await content(),original);
  assert.doesNotMatch(JSON.stringify(original),/这下有意思了|这手怎么看|question_progress|review_steps|Alice|Dan|未公开回复|asked/);
});
