"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const theater = import("../web/table/replay-theater.mjs");
const library = import("../web/table/hand-library.mjs");
const secret = "</script><img src=x onerror=evil()> PRIVATE-CANARY";
function hand() {
  return {
    number:14, mine:4, savedAt:1234, id:secret, chat:secret, hole_cards:["As","Ad"],
    seats:[{seat:1,start:80,end:89,net:9,nickname:secret,seat_id:secret},
      {seat:4,start:109,end:100,net:-9,profile_key:secret}],
    opening:{dealer:4,posted:[{seat:4,kind:"small_blind",paid:1,extra:secret},
      {seat:1,kind:"big_blind",paid:2}],room:secret},
    actions:[{seat:4,action:"raise",paid:8,to:9,automatic:true,token:secret},{seat:1,action:"call",paid:7},
      {street:"flop",board:[secret]},{seat:1,action:"bet",paid:40},{seat:4,action:"fold"}],
    board:["2s","Jh","Td"], omitted:0,
  };
}
test("匿名回放只带公开数字、枚举和公共牌，两席生成相同文件",async()=>{
  const { publicHand } = await library;
  const { replayDocument }=await theater;
  const a=hand(), b=hand();
  b.nickname="另一位";b.mine=1;b.savedAt+=1000;b.number=15;b.id="另一个标识";
  const projected=publicHand(a,"holdem");
  assert.deepEqual(Object.keys(projected).sort(),["actions","board","game","omitted","opening","seats"]);
  assert.deepEqual(projected.opening.posted[0],{seat:4,kind:"small_blind",paid:1});
  assert.deepEqual(projected.actions[0],{seat:4,action:"raise",paid:8,automatic:true});
  const html=await replayDocument(a,"holdem");
  assert.equal(html,await replayDocument(b,"holdem"));
  assert.doesNotMatch(html,/PRIVATE-CANARY|hole_cards|savedAt|profile_key|seat_id|另一位|另一个标识|onerror=|<iframe|unsafe-inline|unsafe-eval/);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/connect-src 'none'/);
  assert.deepEqual(JSON.parse(html.match(/<script id="replay-data" type="application\/json">([^<]+)<\/script>/)[1]),projected);
  const changed=await replayDocument({...a,board:["3s","8c","4h"]},"holdem");
  assert.notEqual(html,changed);
  for(const tag of ["script","style"]) {
    const blocks=[...html.matchAll(new RegExp("<"+tag+">([\\s\\S]*?)</"+tag+">","g"))];
    assert.equal(blocks.length,1);
    assert.ok(changed.includes(blocks[0][0]),"回放代码和样式不得随牌局内容变化");
    const sha=createHash("sha256").update(blocks[0][1]).digest("base64");
    assert.ok(html.includes(tag+"-src 'sha256-"+sha+"'"));
  }
});
test("开局强制投入只计一次，下注实时递减，最后动作与退回结算分开",async()=>{
  const { publicHand }=await library;
  const { replayFrames }=await theater;
  const input=publicHand(hand(),"holdem");
  const original=structuredClone(input);
  const frames=replayFrames(input);
  assert.deepEqual(input,original);
  assert.deepEqual(frames.map(f=>f.invested),[3,11,18,18,58,58,null]);
  assert.deepEqual(frames.map(f=>f.board.length),[0,0,0,3,3,3,3]);
  assert.deepEqual(frames[1].seats.map(s=>s.stack),[78,100]);
  assert.match(frames[1].label,/自动/);
  assert.equal(frames.at(-2).seats[0].stack,31);
  assert.ok(frames.at(-2).seats[1].out);
  assert.equal(frames.at(-2).end,undefined);
  assert.equal(frames.at(-1).seats[0].stack,89);
  assert.equal(frames.at(-1).seats[0].net,9);
  assert.match(frames.at(-1).label,/1 席 \+9/);
  for(const frame of frames.slice(0,-1)) {
    assert.equal(frame.invested+frame.seats.reduce((n,s)=>n+s.stack,0),189);
    assert.equal(frame.seats.some(s=>"net" in s),false);
  }
});
test("匿名记录缺失/少记/失真时仍可回看，但不能伪造中间余额",async()=>{
  const { publicHand }=await library;
  const { replayFrames }=await theater;
  for (const alter of [
    h=>delete h.opening,h=>h.omitted=4,h=>h.opening.dealer=2,
    h=>h.opening.posted[1].kind="small_blind",h=>h.opening.posted[1].seat=4,
    h=>h.opening.posted[1].paid=190,h=>delete h.actions[0].paid,
    h=>h.actions[0].paid=300,h=>h.actions[0].paid=2,h=>h.actions.at(-1).paid=3,
  ]) {
    const h=hand();alter(h);
    const frames=replayFrames(publicHand(h,"holdem"));
    assert.ok(frames.slice(0,-1).every(f=>f.invested===null && f.seats.every(s=>s.stack===null)));
    assert.equal(frames.at(-1).seats[1].stack,100);
  }
});
test("非白名单游戏、私密载荷伪装成动作或牌面、收支不平一律拒绝生成",async()=>{
  const {replayDocument}=await theater;
  await assert.rejects(replayDocument(hand(),"constructor"));
  for(const mutate of [
    h=>h.actions[0].action=secret,h=>h.actions[1].seat=2,h=>h.actions[1].paid=secret,
    h=>h.actions[2].street=secret,h=>h.board[0]=secret,h=>h.board[0]="Td",
    h=>{h.seats[0].end++;h.seats[0].net++;},h=>h.seats[1].seat=1,
  ]) {
    const h=hand();mutate(h);
    await assert.rejects(replayDocument(h,"holdem"),/invalid public hand/);
  }
});
test("炸金花按实际席号记底注、看牌与比牌出局，不带三张暗牌",async()=>{
  const { publicHand }=await library;
  const { replayFrames }=await theater;
  const input=hand();
  input.board=[];
  input.seats=[{seat:1,start:30,end:31,net:1},{seat:4,start:20,end:19,net:-1}];
  input.opening.posted=[1,4].map(seat=>({seat,kind:"ante",paid:1}));
  input.actions=[{seat:1,action:"look"},{seat:1,action:"compare",paid:4,target:4,eliminated:4}];
  const frames=replayFrames(publicHand(input,"zhajinhua"));
  assert.deepEqual(frames.map(f=>f.invested),[2,2,6,null]);
  assert.equal(frames[2].target,4);
  assert.ok(frames[2].seats[1].out);
  assert.match(frames[2].label,/4 席出局/);
  assert.ok(frames.every(f=>f.board.length===0));
});
test("教学回放不因没有主动动作吞掉开局或直接剧透摊牌",async()=>{
  const { publicHand }=await library;
  const { replayFrames }=await theater;
  const h=hand();
  h.seats=[{seat:1,start:1,end:1,net:0},{seat:4,start:1,end:1,net:0}];
  h.opening.posted[1].paid=1;h.board=["Ah","2c","5d","3h","4c"];h.actions=[];
  const frames=replayFrames(publicHand(h,"holdem"));
  assert.equal(frames.length,2);
  assert.deepEqual(frames[0].board,[]);
  assert.equal(frames[0].invested,2);
  assert.deepEqual(frames[1].board,h.board);
  assert.match(frames[1].label,/无变化/);
});
