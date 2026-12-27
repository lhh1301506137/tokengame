"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {report, encode, parse, compare} = require("../web/table/review-check.js");
const seat = (n,start=200,net=0) => ({seat:n,seat_id:"secret-"+n,start,end:start+net,net,
  nickname:"我的昵称",profile_key:"不公开",cards:["AS","KC"]});
const hand = (index=1,seats=[seat(3,200,1),seat(1,200,-1)]) => ({
  hand_id:"hand-secret", hand_index:index, seats, actions:["私密"], board:["JS"]
});
const msg=(seatNo,seq,extra={})=>({seat_id:"secret-"+seatNo,sequence:seq,channel:"TABLE_PUBLIC",hidden:false,
  speaker_type:"SEAT_AI",hand_index:1,text:"原文",model:"model-secret",...extra});
const view=(messages=[],game_id="holdem")=>({room:{game_id,room_id:"room-secret"},messages,player_id:"player-secret"});
const data=(messages=[],index=1,game)=>report([hand(index)],view(messages,game));
const head="TokenGold 同桌核对 v1 · 德州扑克";
const blank=head+"\n第1手 | 1席 200→199，3席 200→201 | AI 无";
test("只复制参与席号及筹码，AI 只取本手明确可见公开消息，按序去重",()=>{
  const source=[msg(3,19),msg(1,5),msg(3,19),msg(1,15),msg(1,2,{hand_index:2}),
    msg(3,7,{hidden:true}),msg(3,8,{hidden:undefined}),msg(3,9,{channel:"PRIVATE"}),
    msg(3,11,{channel:undefined}),msg(3,12,{speaker_type:"PLAYER"})];
  const input=view(source), hands=[hand()], before=structuredClone({hands,input});
  const result=report(hands.values(),input);
  assert.deepEqual(result,{game:"holdem",hands:[{index:1,seats:[{seat:1,start:200,end:199},{seat:3,start:200,end:201}],order:[1,1,3]}]});
  assert.equal(encode(result),blank.replace("无","1 1 3"));
  assert.deepEqual(parse(" "+encode(result).replace("\n","\r\n")+"\n"),result);
  assert.deepEqual({hands,input},before);
  assert.equal(encode(data()),blank);
});
test("同一序号冲突、未参与的席号、缺少序号或过量的发言标记待确认，绝不报全席一致",()=>{
  for(const list of [[msg(1,2),msg(3,2)],[msg(1,1),msg(2,2)],[msg(1,0)],[msg(3,2.5)],
      Array.from({length:65},(_,i)=>msg(1,i+1))]){
    const result=data(list);
    assert.equal(result.hands[0].order,null);
    assert.equal(encode(result),blank.replace("无","待确认"));
    assert.deepEqual(parse(encode(result)),result);
    assert.equal(compare(result,result).rows[0].ai,"顺序待确认");
    assert.equal(compare(result,result).complete,0);
  }
  assert.equal(data(Array.from({length:64},(_,i)=>msg(1,i+1))).hands[0].order.length,64);
});
test("两种游戏仅取最近十二手，跨手换人按当手席位映射，异序输入可还原",()=>{
  const list=Array.from({length:15},(_,i)=>hand(15-i));
  list[0].seats[0].seat_id="later";
  const input=view([msg(3,2,{hand_index:4,seat_departed:true}),msg(3,10,{seat_id:"later",hand_index:15})],"zhajinhua");
  const result=report(list,input);
  assert.equal(result.hands.length,12);
  assert.equal(result.hands[0].index,4);
  assert.deepEqual(result.hands[0].order,[3]);
  assert.deepEqual(result.hands.at(-1),{...result.hands[0],index:15});
  assert.match(encode(result),/^TokenGold 同桌核对 v1 · 炸金花\n第4手/);
  assert.deepEqual(parse(encode(result)),result);
  assert.match(compare(result,data()).error,/游戏不同/);
});
test("四人含破产席，部分重叠只比较共同手号，未见或只见一席时无全席结论",()=>{
  const four=hand(1,[seat(4,3,-3),seat(2,4,-4),seat(3,5,6),seat(1,1,1)]);
  const voices=[4,3,2,1].map((n,i)=>msg(n,1+i));
  const a=report([four,hand(2),hand(4),hand(5)],view([...voices,msg(1,11,{hand_index:5})]));
  const b=report([four,hand(3),hand(4),hand(5)],view([...voices,msg(1,11,{hand_index:5})]));
  const diff=compare(parse(encode(a)),parse(encode(b)));
  assert.equal(diff.common,3);
  assert.equal(diff.differences,0);
  assert.equal(diff.complete,1);
  assert.deepEqual(diff.rows.map(r=>r.state),["complete","missing","missing","partial","partial"]);
  assert.deepEqual(diff.rows.slice(1,3).map(r=>r.result),["仅本页有","仅好友有"]);
  assert.deepEqual(diff.rows.slice(3).map(r=>r.ai),["双方均未见","顺序相同，未确认全席"]);
  assert.equal(compare(data(),data([],2)).common,0);
});
test("发言者相同但顺序或次数不同、起止筹码不同但净额相同也分别报差异",()=>{
  const a=data([msg(1,1),msg(3,2)]);
  for (const b of [data([msg(3,1),msg(1,2)]),data([msg(1,1),msg(3,2),msg(1,3)]),data()]) {
    const comparison=compare(a,b);
    assert.equal(comparison.differences,1);
    assert.equal(comparison.complete,0);
    assert.deepEqual(comparison.rows,[{index:1,state:"difference",result:"结算相同",ai:"顺序不同"}]);
  }
  const b=report([hand(1,[seat(1,201,-1),seat(3,199,1)])],view([]));
  assert.equal(compare(data(),b).rows[0].result,"结算不同");
  assert.equal(compare(data(),b).differences,1);
});
test("不合规的结算和未识别的游戏不生成核对单",()=>{
  for(const hands of [[],[hand(0)],[hand(),hand()],[hand(1,[seat(1)])],
    [hand(1,[seat(1),seat(1)])],[hand(1,[seat(1),{...seat(2),seat_id:"secret-1"}])],
    [hand(1,[seat(1),seat(5)])],[hand(1,[seat(1),seat(2,1,1)])],
    [hand(1,[seat(1),{...seat(3),net:2}])],[hand(1,[seat(1,-1),seat(3)])],
    [hand(1,[seat(1,0),seat(3,0)])],[hand(1,[seat(1,Number.MAX_SAFE_INTEGER),seat(3)])]]){
    assert.equal(report(hands,view()),null);
  }
  assert.equal(report([hand()],view([],"other")),null);
  assert.equal(encode(null),"");
});
test("核对整单拒绝多余内容、越界、非参与者、溢出和重复手牌，不回显粘贴内容",()=>{
  const row=blank.slice(head.length);
  for (const s of [null,7,"",head,blank+"\n密钥",blank+" ".repeat(4097),
      blank.replace("v1","v2"),blank.replace("第1","第01"),blank.replace("第1","第0"),
      blank.replace("第1","第9007199254740992"),blank+"\n"+blank,
      blank+row,blank.replace("第1","第2")+row,
      head+Array.from({length:13},(_,i)=>row.replace("第1","第"+(i+1))).join(""),
      blank.replace("无","2"),blank.replace("无","1  3"),blank.replace("无",Array(65).fill("1").join(" ")),
      blank.replace("无","<img src=x>"),blank.replace("199","198"),blank.replace("199","-1"),
      blank.replace("3席","1席"),blank.replace("1席","4席"),blank.replace("3席","5席"),
      blank.replace("200→199","0→0").replace("200→201","0→0"),
      blank.replace("1席 200→199，","").replace("201","200"),blank.replace("200","0200")]){
    assert.equal(parse(s),null,String(s).slice(0,120));
    assert.equal(compare(data(),parse(s)).error,"请粘贴完整核对单，包含标题、每手结算和 AI 席号。");
  }
});
