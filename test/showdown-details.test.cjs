"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const {showdown} = require("../web/table/hand-guide.js");

function fixture(game = "holdem") {
  const three = game === "zhajinhua";
  const player = (id, n, hole_cards) => ({
    player_id: "secret-player-" + id, seat_id:"secret-token-" + id,
    seat_index:n-1, in_hand:true, hand_status:"active", hole_cards,
  });
  const a = player("a",4,three ? ["Kh","Kd","Ah"] : ["As","9h"]);
  const b = player("b",1,three ? ["Ks","Kc","Qh"] : ["Ac","8h"]);
  const board = three ? [] : ["Ad","2s","3s","4d","Kd"];
  const pot={amount:10,eligible_player_ids:[b.player_id,a.player_id],winner_ids:[a.player_id]};
  const seats=[b,a];
  const hand={hand_id:"test",board,status:"complete",finish_reason:"showdown",settlement:{pots:[pot]}};
  const last_review = {hand_id:"test",hand_index:5,board:[...board],
    seats:[a,b].map(s=>({seat:s.seat_index+1,seat_id:s.seat_id,nickname:"NEVER_CACHE_THIS"})),
    distribution:{pots:[{amount:10,eligible:[1,4],awards:[{seat:4,amount:10}]}]}};
  const room={game_id:game,hand_active:false,hand_index:5};
  const view={room,hand,seats,last_review};
  return {a,b,view,room,seats,hand,last_review,pot,
    get:()=>showdown(game,hand,seats,view)?.comparisons};
}

test("临时复盘只保留席号、排序后的成牌点数与解释，第二张踢脚牌决定胜负",()=>{
  const f=fixture();
  const summary=f.get();
  const [pot]=summary;
  assert.deepEqual(pot.rows.map(r=>[r.seat,r.won,r.faces,r.focus]),[
    [4,true,["A","A","K","9","4"],"9"],[1,false,["A","A","K","8","4"],"8"]
  ]);
  assert.match(pot.explanation,/第 2 张踢脚牌.*9 胜 8/);
  assert.doesNotMatch(JSON.stringify(summary),/secret|NEVER_CACHE|[2-9TJQKA][sdch]|[♣♠♥♦]|hole|nickname|seat_id|player_id|hand_id/);
  f.b.hole_cards.fill("X");
  assert.equal(pot.rows[1].faces.join(""),"AAK84");
  const [three]=fixture("zhajinhua").get();
  assert.deepEqual(three.rows.map(r=>r.faces),[["K","K","A"],["K","K","Q"]]);
  assert.match(three.explanation,/踢脚牌.*A 胜 Q/);
});

test("补回的旧手、换人、错池、非公开或冲突投影都不产生对比",()=>{
  assert.equal(fixture().get()?.length,1);
  for (const change of [
    f=>f.room.hand_active=true, f=>f.room.game_id="zhajinhua", f=>f.last_review.hand_index++,
    f=>f.last_review.hand_id="wrong", f=>f.last_review.board.reverse(), f=>f.last_review.seats[0].seat_id="new",
    f=>f.last_review.seats[0].seat=1, f=>f.last_review.seats[1].seat_id=f.a.seat_id,
    f=>f.last_review.distribution.pots[0].eligible.pop(), f=>f.last_review.distribution.pots[0].eligible=[1,1],
    f=>f.last_review.distribution.pots[0].awards[0].seat=1, f=>f.last_review.distribution.pots[0].amount=1,
    f=>f.last_review.distribution.pots.push({}), f=>delete f.last_review.distribution, f=>delete f.view.last_review,
    f=>f.b.in_hand=false, f=>f.a.hand_status="folded", f=>f.b.folded=true, f=>f.a.hole_cards=null,
    f=>f.seats.push({...f.a}), f=>f.b.seat_index=3, f=>f.hand.finish_reason="comparison",
    f=>f.last_review.seats.push({...f.last_review.seats[1]}),
    f=>f.seats.push({...f.a,seat_index:1,seat_id:"another"}),
    f=>f.seats.push({...f.a,player_id:"other"}), f=>f.last_review.seats[0].seat=3,
    f=>f.hand.finish_reason="all_others_folded", f=>f.hand.status="active", f=>f.pot.winner_ids=[f.b.player_id],
  ]) {
    const f=fixture();change(f);
    assert.ok(!f.get(),String(change));
  }
  const f=fixture("zhajinhua"); f.hand.finish_reason="comparison";
  assert.ok(!f.get());
});

function practice(game, board, cards, ...pots){
  const seats=cards.map((s,i)=>({id:"p"+i,hole_cards:s.split(" ")}));
  const hand={status:"complete",finish_reason:"showdown",board:board?board.split(" "):[],seats,settlement:{
    pots:pots.map(([e,w])=>({eligible_player_ids:e.map(i=>"p"+i),winner_ids:w.map(i=>"p"+i)}))}};
  return showdown(game,hand,seats,"practice")?.comparisons;
}
const both = [[0,1],[0,1]], first=[[0,1],[0]];
test("顺子按实际牌头从大到小摆放，A 可以垫底，平分不标出虚假决胜牌",()=>{
  const [wheel]=practice("holdem","2h 3h 4d 5c Ks",["Ad Jc","Kh Ts"],first);
  assert.deepEqual(wheel.rows[0].faces,["5","4","3","2","A"]);
  assert.match(wheel.explanation,/顺子.*一对/);
  assert.ok(wheel.rows.every(r=>r.focus===null));
  const [low]=practice("zhajinhua","",["As 2d 3d","5h 3s 4c"],[[0,1],[1]]);
  assert.deepEqual(low.rows.map(r=>r.faces),[["5","4","3"],["3","2","A"]]);
  assert.equal(low.rows[1].focus,"3");
  const [tie]=practice("holdem","2h 3h 4d 5c 6s",["Ad Jc","Kh Ts"],both);
  assert.match(tie.explanation,/公共牌/);
  assert.ok(tie.rows.every(r=>r.won&&r.focus===null));
  const [ties]=practice("holdem","2h 3h 4d 5c Ks",["Ad Jc","Ah Ts"],both);
  assert.match(ties.explanation,/平分/);
  assert.doesNotMatch(ties.explanation,/公共牌/);
  assert.deepEqual(ties.rows[1].faces,["5","4","3","2","A"]);
});

test("按每池资格比较，只标注最强两档相同牌型的决定点。下位相同牌力享有一致标记",()=>{
  const pots=practice("holdem","Ad Kd 3s 4d 5c",["As Ah","Kc Kh","7s 8h"],[[0,1,2],[0]],[[1,2],[1]]);
  assert.deepEqual(pots.map(p=>p.rows.map(r=>r.seat)),[[1,2,3],[2,3]]);
  assert.deepEqual(pots[0].rows.map(r=>r.focus),["A","K",null]);
  assert.deepEqual(pots[1].rows.map(r=>r.won),[true,false]);
  const [tie]=practice("zhajinhua","",["Ad Jc 5s","As Jd 4s","Ah Js 4h"],[[0,1,2],[0]]);
  assert.deepEqual(tie.rows.map(r=>r.focus),["5","4","4"]);
  assert.match(tie.explanation,/第 3 张.*5 胜 4/);
  const [twoPair]=practice("holdem","Ad Kd 7s 4d 2c",["As Kh","Ah 7d"],first);
  assert.deepEqual(twoPair.rows[0].faces,["A","A","K","K","7"]);
  assert.match(twoPair.explanation,/小对.*K 胜 7/);
  const [full]=practice("holdem","Ad Ac Ah Kd 3d",["Ks Qd","3s 8h"],first);
  assert.deepEqual(full.rows[0].faces,["A","A","A","K","K"]);
  assert.match(full.explanation,/对子.*K 胜 3/);
});
