"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { analyze } = require("../src/shared/card-insight.js");
const scenes = async (h, fn = analyze) => (await import("../web/table/replay-theater.mjs")).decisionScenes(h, fn);

function two() {
  return {
    game:"holdem", mine:1, number:7, id:"private-id", omitted:0, chat:["机密"], savedAt:123, feedback:"humor",
    seats:[
      {seat:1, start:200, end:190, net:-10, nickname:"名字",hole_cards:["As","Ac"]},
      {seat:4, start:200, end:210, net:10, nickname:"朋友"},
    ],
    opening:{dealer:1,posted:[{seat:1,kind:"small_blind",paid:1},{seat:4,kind:"big_blind",paid:2}]},
    board:["2c","Th","Ks","Qd","9s"],
    actions:[
      {seat:1,action:"call",paid:1,player_id:"private-id"},
      {seat:4,action:"check",automatic:true},
      {street:"flop"}, {seat:4,action:"bet",paid:8},
      {seat:1,action:"call",paid:8},
      {street:"turn"}, {seat:4,action:"check"}, {seat:1,action:"check",automatic:true},
      {street:"river"}, {seat:4,action:"check"}, {seat:1,action:"check"},
    ],
  };
}

function three() {
  return {
    game:"zhajinhua", mine:4, number:4, omitted:0, board:[],
    seats:[{seat:2,start:100,end:105,net:5},{seat:4,start:100,end:95,net:-5}],
    opening:{dealer:2,posted:[{seat:2,kind:"ante",paid:1},{seat:4,kind:"ante",paid:1}]},
    actions:[{seat:4,action:"look"}, {seat:4,action:"raise",paid:4}, {seat:2,action:"call",paid:2},
      {street:"round_2"},{seat:4,action:"fold"}],
  };
}

test("只还原手动操作前这一帧，公开牌按街揭开。不给工作室标识、最终输赢或未来动作", async () => {
  const history = two();
  const copy = structuredClone(history);
  const prices = [];
  const committed = [];
  const points = await scenes(history, (data,level) => {
    assert.equal(level,"price");
    assert.ok(!data.own_cards && !data.board);
    committed.push(data.seats.map(s=>s.bet_on_street));
    prices.push(analyze(data,level));
    return prices.at(-1);
  });
  assert.deepEqual(history,copy);
  assert.deepEqual(points.map(p=>p.step),[1,5,11]);
  assert.deepEqual(prices, [{call_cost:1},{call_cost:8},{call_cost:0}]);
  assert.deepEqual(committed, [[1,2],[0,8],[0,0]]);
  assert.deepEqual(points.map(p=>p.price),["跟注需补 1","跟注需补 8","无需补筹码"]);
  assert.match(points[0].caption,/合计 3 · 我还剩 199/);
  assert.match(points[1].caption,/合计 12 · 我还剩 198\n此前 · 第 4 席 · 下注 8/);
  assert.deepEqual(points.map(p=>p.cards),[[],["2♣","10♥","K♠"],["2♣","10♥","K♠","Q♦","9♠"]]);
  assert.doesNotMatch(JSON.stringify(points),/机密|朋友|名字|As|Ac|private|humor|净额|210/);
  assert.deepEqual(Object.keys(points[0]).sort(), ["caption","cards","price","stage","step"]);
  const other = two();
  other.actions.splice(4,Infinity,{seat:1,action:"fold"});
  other.seats = [{seat:1,start:200,end:198,net:-2},{seat:4,start:200,end:202,net:2}];
  other.board.length=3;
  assert.deepEqual(await scenes(other),points.slice(0,2));
});

test("闷牌、看牌后、跨轮底价和比牌费用以对应时刻为准，未看牌不猜手牌",async()=>{
  const points=await scenes(three());
  assert.deepEqual(points.map(p=>p.stage),["第 1 轮 · 闷牌","第 1 轮 · 已看牌","第 2 轮 · 已看牌"]);
  assert.deepEqual(points.map(p=>p.price),["跟注需补 1 · 主动比牌需付 2","跟注需补 2 · 主动比牌需付 4","跟注需补 4 · 主动比牌需付 8"]);
  assert.match(points[2].caption,/合计 8 · 我还剩 95 · 底价 2/);
  const h=three();
  Object.assign(h.seats[1],{start:8,end:3});
  assert.equal((await scenes(h)).at(-1).price,"余筹不足以跟注");
  h.seats[1].start=9; h.seats[1].end=4;
  assert.equal((await scenes(h)).at(-1).price,"跟注需补 4（全下）");
});

test("旧牌谱不猜名义大盲。只剩本人可以行动时跟至在局对手的实际金额",async()=>{
  const h=two();
  h.board=[];
  h.seats[1]={seat:4,start:2,end:3,net:1};
  h.seats[0]={seat:1,start:200,end:199,net:-1};
  h.actions=[{seat:1,action:"fold"}];
  assert.equal((await scenes(h))[0].price,"跟注需补 1");
  h.seats.push({seat:2,start:50,end:50,net:0});
  assert.match((await scenes(h))[0].price,/缺少可靠/);
  h.seats[2]={seat:2,start:10,end:13,net:3};
  h.seats[1]={seat:4,start:2,end:0,net:-2};
  h.actions.unshift({seat:2,action:"raise",paid:8});
  assert.match((await scenes(h))[0].price,/缺少可靠/);
});

test("无投入明细、截断、错误街序、矛盾底价、错误玩家、没有可重看的主动操作不构造示例",async()=>{
  for(const edit of [h=>{delete h.opening;},h=>h.omitted=10,h=>h.mine=3,h=>h.mine="1",
      h=>h.actions[2].street="turn",h=>h.actions[0].paid=0,h=>h.actions[4].paid=10000,
      h=>h.actions.forEach(a=>a.automatic=true), h=>h.board.push("As")]){
    const h=two(); edit(h);assert.deepEqual(await scenes(h),[]);
  }
  for(const edit of [h=>h.actions[1].paid=2,h=>h.actions[2].paid=4,h=>h.opening.posted[0].paid=2,
      h=>h.actions[3].street="round_3",h=>h.actions.unshift({seat:4,action:"look"}),
      h=>h.actions[2]={seat:2,action:"compare",paid:4}]) {
    const h=three();edit(h);assert.deepEqual(await scenes(h),[]);
  }
  assert.ok((await scenes(two(), null)).every(p=>p.price.includes("缺少可靠")));
});
