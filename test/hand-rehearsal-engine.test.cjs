"use strict";
// Only engine inputs (public legal actions before a move) and emitted events.
// Compare them with the numbers that survive the separate anonymous replay projection.
const test = require("node:test");
const assert = require("node:assert/strict");
const { HoldemHand, stackedDeck } = require("../src/game/holdem.cjs");
const { ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");
const { analyze } = require("../src/shared/card-insight.js");

function openingFor(hand, poker, dealer) {
  const post = (i,kind) => ({seat:i+1,kind,paid:hand.seats[i].total_commitment});
  return {dealer:dealer+1,posted:poker ? [post(hand.smallBlindIndex,"small_blind"),post(hand.bigBlindIndex,"big_blind")]
    : hand.seats.map((_,i)=>post(i,"ante"))};
}

function decisionsFor(game, size, n) {
  const poker = game==="holdem", Ctor = poker ? HoldemHand : ZhajinhuaHand;
  const seats = Array.from({length:size},(_,i)=>({id:String(i+1),label:"seat "+i,stack:3+((i*19+n*7)%67)}));
  const dealerIndex=n%size;
  const hand = new Ctor({id:"local-"+n,tableId:"local", seats, dealerIndex,
    deck:stackedDeck([]), now:()=>1000,actionTimeoutMs:30000});
  const opening=openingFor(hand,poker,dealerIndex), actions=[], expected=[];
  hand.drainEvents();
  while(hand.status==="active") {
    assert.ok(actions.length<128);
    const id=hand.seats[hand.actorIndex].id, view = hand.publicProjection(id);
    const list=view.legal_actions;
    const call=list.find(a=>a.type==="call"), compare=list.find(a=>a.type==="compare");
    const balance=hand.seats[hand.actorIndex].stack;
    const how = poker ? ["raise","bet","call","call","check","all_in","fold","check","call"]
      : ["look","raise_stake","call","call","look","compare","fold","call"];
    const preferred=how[(n+actions.length*3+Number(id))%how.length];
    const action=list.find(a=>a.type===preferred) ?? list.find(a=>a.type==="check") ?? call ?? list[0];
    expected.push({mine:Number(id),step:actions.length+1,board:view.board.length,balance,
      paid:hand.seats.reduce((a,s)=>a+s.total_commitment,0),
      due:call?.amount ?? (poker ? 0 : null), compare: compare?.amount, allIn:call?.amount===balance});
    hand.act({playerId:id,type:action.type,...(action.min_to&&{amount:action.min_to}),
      ...(action.target_player_id&&{targetPlayerId:action.target_player_id})});
    for(const {type,payload} of hand.drainEvents()){
      if(type==="PLAYER_ACTION")actions.push({seat:Number(payload.player_id),action:payload.action,
        paid:payload.paid,...(payload.target_player_id&&{target:Number(payload.target_player_id),eliminated:Number(payload.eliminated_player_id)})});
      if(type==="STREET_DEALT")actions.push({street:payload.street});
    }
  }
  const result = hand.publicProjection();
  const history={opening,game,omitted:0,actions,board:result.board,seats:result.seats.map((row,i)=>({
      seat:i+1,start:seats[i].stack,end:row.stack,net:row.stack-seats[i].stack}))};
  return {history, expected};
}

for(const game of ["holdem","zhajinhua"]) test(game+" 两到四席，牌谱每一决定的余筹、公共牌与成本逐一核对当时的合法动作",async t=>{
  const {decisionScenes}=await import("../web/table/replay-theater.mjs");
  let hands=0,points=0,all=0,comparisons=0;
  for(const size of [2,3,4])for(let n=0;n<64;n++){
    const {history,expected}=decisionsFor(game,size,n);
    hands++;
    for(let mine=1;mine<=size;mine++){
      const actual=decisionScenes({...history,mine},analyze);
      const actions=expected.filter(e=>e.mine===mine);
      assert.equal(actual.length,actions.length,JSON.stringify({game,size,n,mine}));
      for(const [i,point] of actual.entries()){
        const original=actions[i];
        assert.equal(point.step,original.step);
        assert.equal(point.cards.length,original.board);
        assert.equal(point.caption.split(/[·\n]/).slice(0,2).join("·").trim(),
          "已投入合计 "+original.paid+" · 我还剩 "+original.balance);
        const cost=point.price.match(/跟注需补 (\d+)/);
        assert.equal(cost ? Number(cost[1]) : point.price==="无需补筹码" ? 0 : null,original.due);
        const compare=point.price.match(/比牌需付 (\d+)/);
        assert.equal(compare ? Number(compare[1]) : undefined,original.compare);
        assert.equal(point.price.includes("全下"),original.allIn);
        if(original.allIn)all++;
        if(compare)comparisons++;
        points++;
      }
    }
  }
  t.diagnostic(JSON.stringify({game,hands,points,all,comparisons}));
  assert.ok(points>500 && all>0);
  if(game==="zhajinhua")assert.ok(comparisons>100);
});
