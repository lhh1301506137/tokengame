"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { reviewChat, speechScenes } = require("../web/table/table-experience.js");
const theater = import("../web/table/replay-theater.mjs");
const library = import("../web/table/hand-library.mjs");

function fixture() {
  const board = ["2s","Jh","Td","9h"];
  const hand = { hand_id:"hand-X", hand_index:4, omitted:0, board, hole_cards:["Ad","Ah"],
    seats:[{seat:1,seat_id:"A",start:200,end:192,net:-8,nickname:"private-name"},
      {seat:4,seat_id:"D",start:200,end:208,net:8}],
    opening:{dealer:1,posted:[{seat:1,kind:"small_blind",paid:1},{seat:4,kind:"big_blind",paid:2}]},
    actions:[{seat:1,action:"raise",paid:7,to:8},{seat:4,action:"call",paid:6},
      {street:"flop",board:board.slice(0,3)},{seat:4,action:"check"},{seat:1,action:"check"},
      {street:"turn",board},{seat:4,action:"bet",paid:10},{seat:1,action:"fold"}]};
  const me = { seat_id:"A", player_id:"PA" };
  const speech = { ...me, hand_index:4, hidden:false, seat_index:0, sequence:9, text:"别急", speaker_type:"SEAT_AI",
    channel:"TABLE_PUBLIC", based_on_street:"preflop",late:true,review_steps:{hand_id:hand.hand_id,start:1,published:3} };
  const question = {...me, seat_index:0, hand_index:4, sequence:7, channel:"TABLE_PUBLIC",hidden:false,
    speaker_type:"PLAYER",text:"搭档，这手怎么看？",reply_sequence:9};
  const messages = [question,{...speech,seat_id:"D",player_id:"PD",seat_index:3,sequence:8,text:"先观察",
    review_steps:{hand_id:hand.hand_id,start:0,published:0},late:false},speech];
  speech.question_sequence=7;
  const f={hand,me,question,messages,speech,game:"holdem"};
  f.run=async (step=hand.actions.length,filtered=false)=>{
    const { speechFrames } = await theater;
    const chat=reviewChat(messages,hand.hand_index,hand.seats,me,filtered);
    return speechScenes(hand,speechFrames(hand,f.game),messages,chat.speeches,me,step);
  };
  return f;
}

test("评估、公开、本人下一次行动分别截止到对应步骤，不借用后来发出的转牌或输赢",async()=>{
  const f=fixture();
  const [first,answer]=await f.run();
  assert.equal(first.quote,"先观察");
  assert.match(first.start,/开局.*翻牌前/);
  assert.match(first.post,/未变/);
  assert.equal(first.between,"");
  assert.equal(answer.quote,"别急");
  assert.match(answer.start,/第 1 步.*翻牌前/);
  assert.match(answer.start,/加注到 8（补 7）/);
  assert.doesNotMatch(answer.start,/2♠|跟注|9♥/);
  assert.match(answer.post,/第 3 步.*翻牌/);
  assert.match(answer.post,/2♠.*J♥.*10♦/);
  assert.match(answer.between,/跟注.*6[\s\S]+翻牌/);
  assert.match(answer.follow,/第 5 步.*过牌/);
  assert.doesNotMatch(JSON.stringify(answer),/9♥|9h|private-name|hand-X|Ad|弃牌|结算|192|208/);
  assert.equal((await f.run(2)).length,1);
  assert.equal((await f.run(3))[1].follow,"");
  assert.equal((await f.run(4))[1].follow,"");
  assert.equal((await f.run(5))[1].follow,answer.follow);
  assert.equal((await f.run(0))[0].quote,"先观察");
  assert.deepEqual(await f.run(8,true),[answer]);
  assert.doesNotMatch(await (await theater).replayDocument(f.hand,"holdem"),/别急|review_steps|speechFrames/);
  assert.doesNotMatch(JSON.stringify((await library).publicHand(f.hand,"holdem")),/别急|review_steps|private-name/);
});

test("预演只指向本人发言后、当前进度前的第一个主动决定，不从自动动作或同号座位推断",async()=>{
  const own=()=>{
    const f=fixture();
    Object.assign(f.me,{is_viewer:true,seat_index:0});
    return f;
  };
  const f=own();
  const [other,mine]=await f.run();
  assert.equal(other.decision,undefined);
  assert.equal(mine.decision,5);
  assert.equal((await f.run(4,true))[0].decision,undefined);
  assert.equal((await f.run(5,true))[0].decision,5);
  f.hand.actions[4].automatic=true;
  const [auto]=await f.run(7,true);
  assert.match(auto.follow,/自动/);
  assert.equal(auto.decision,undefined);
  assert.equal((await f.run(8,true))[0].decision,8);
  f.hand.actions[7].automatic=true;
  assert.equal((await f.run(8,true))[0].decision,undefined);
  for(const change of [
    x=>x.speech.seat_departed=true,x=>x.me.seat_index=2,x=>x.me.is_viewer=false,
    x=>x.me.player_id="other",x=>delete x.me.player_id,
    x=>{delete x.me.player_id; delete x.speech.player_id;},
    x=>{x.speech.review_steps.published=5;x.hand.actions[7].automatic=true;}
  ]) {
    const x=own(); change(x);
    const row=(await x.run()).find(s=>s.quote==="别急");
    assert.ok(row && !row.decision,String(change));
  }
});

test("公开发言以同手原席和完整步骤为准，缺失、隐藏、补位或时序矛盾不猜测",async()=>{
  for(const change of [
    f=>f.speech.hidden=true, f=>delete f.speech.hidden, f=>f.speech.channel="PRIVATE",
    f=>f.speech.speaker_type="PLAYER", f=>f.speech.seat_id="new", f=>f.speech.seat_index=3,
    f=>f.speech.hand_index=5, f=>f.speech.review_steps.hand_id="Y",
    f=>delete f.speech.review_steps, f=>f.speech.review_steps.start=4, f=>f.speech.review_steps.start=-1,
    f=>f.speech.review_steps.published=3.5, f=>f.speech.review_steps.published=9,
    f=>f.speech.based_on_street="turn", f=>f.speech.late=false,
    f=>f.hand.omitted=1, f=>f.hand.seats[1].seat_id="A", f=>f.hand.actions[2].board.reverse(),
    f=>f.hand.actions[2].board.push("9h"), f=>f.hand.actions[2].street="river",
    f=>f.hand.actions[2].board.pop(), f=>f.hand.actions[5].street="flop",
    f=>f.messages.push({...f.speech}), f=>f.speech.sequence=0,
    f=>f.me.locally_hidden={ai:true}, f=>f.me.locally_hidden={seat:true}
  ]){
    const f=fixture(); change(f);
    assert.ok(!(await f.run()).some(r=>r.quote==="别急"),String(change));
  }
  const f=fixture();
  f.question.hidden=true;
  assert.deepEqual((await f.run()).map(row=>row.quote),["先观察","别急"]);
  f.speech.seat_departed=true;
  assert.match((await f.run())[1].speaker,/已离桌/);
});

test("炸金花跨轮公开只显示已公开的动作，结算之后没有未来行动",async()=>{
  const f=fixture();f.game="zhajinhua";
  const h=f.hand;
  h.board=[];h.opening.posted=[1,4].map(seat=>({seat,kind:"ante",paid:1}));
  h.actions=[{seat:1,action:"look"},{seat:1,action:"call",paid:2},{seat:4,action:"call",paid:1},
    {street:"round_2",board:[]},{seat:1,action:"fold",automatic:true}];
  h.seats[0].end=197;h.seats[0].net=-3;h.seats[1].end=203;h.seats[1].net=3;
  const m=f.speech;m.based_on_street="round_1";m.review_steps.published=4;
  // 三张牌游戏没有公共牌。跳过一轮无法靠牌面长度或投入校验发现。
  h.actions[3].street="round_3";
  assert.deepEqual(await f.run(5,true),[]);
  h.actions[3].street="round_2";
  const [s]=await f.run(5,true);
  assert.match(s.start,/第 1 轮/);
  assert.match(s.start,/看牌/);
  assert.match(s.post,/第 2 轮/);
  assert.match(s.follow,/弃牌.*自动/);
  assert.doesNotMatch(JSON.stringify(s),/Ad|Ah|暗牌|A♦/);
  m.review_steps.published=5;
  const [after]=await f.run(5,true);
  assert.match(after.post,/已结算/);
  assert.equal(after.follow,"");
  m.review_steps.start=5;m.based_on_street="round_2";m.late=false;
  assert.match((await f.run(5,true))[0].start,/已结算/);
  assert.deepEqual(await f.run(4,true),[]);
});
