"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { HoldemHand, stackedDeck } = require("../src/game/holdem.cjs");
const { desktopTableData, desktopGamePrompt } = require("../src/host/desktop-table-prompt.cjs");
const { gameSnapshot } = require("../src/host/game-ai-contract.cjs");
const { analyze } = require("../src/shared/card-insight.js");

function create(stacks, smallBlind = 1, bigBlind = 2) {
  return new HoldemHand({
    id: "sample-price", tableId: "price", dealerIndex: 0, smallBlind, bigBlind,
    seats: stacks.map((stack, i) => ({ id: "abcd"[i], label: "abcd"[i], stack })),
    actionTimeoutMs: 30_000, deck: stackedDeck([]), now: () => 1_000,
  });
}

function actor(hand, id = hand.publicProjection().actor_player_id) {
  return { schema: "tokengame.seat-ai-context.v1", player_id: id, source_event: { hand_index: 1 },
    hand: hand.publicProjection(id) };
}

test("唯一可行动者不用补满短盲，模型两条路径只提示实际可跟部分", () => {
  for (const [stacks, small, big, expected] of [
    [[200,1,1], 1,2,1], [[200,5,7], 5,10,7], [[200,2,3], 5,10,3], [[200,7],5,10,2],
    [[200,200,3],5,10,10], [[5,10,10],5,10,5], [[1,1,1],1,2,1],
  ]) {
    const context = actor(create(stacks, small, big));
    const call = context.hand.legal_actions.find(a => a.type === "call");
    assert.equal(call.amount, expected);
    const companion = { insight: "price" };
    const desktop = JSON.parse(desktopGamePrompt(context, companion).split("本手牌局状态：")[1]);
    const regular = JSON.parse(gameSnapshot({ model_context: context, ai_profile: { companion } }));
    assert.deepEqual(desktop.companion, regular.local_hints);
    assert.deepEqual(desktop.companion.analysis, { call_cost: expected, ...(call.all_in && { call_all_in: true }) });
    assert.equal(desktop.current_bet, big);
    assert.equal(context.hand.current_bet, big);
  }
});

test("已弃牌者不提供响应或抬高承诺，仍可响应则保留整额，未轮到自己不给报价", () => {
  const data = desktopTableData(actor(create([200,5,7], 5,10)));
  data.seats.push({ seat:4, status:"folded", bet_on_street:10, stack:200 });
  assert.deepEqual(analyze(data,"price"), {call_cost:7});
  data.seats[3].status = "active";
  assert.deepEqual(analyze(data,"price"), {call_cost:10});
  data.acting_seat=4;
  assert.equal(analyze(data,"price"), null);
  data.acting_seat=1;
  data.seats[3].status="folded";
  data.seats[2].bet_on_street = undefined;
  assert.equal(analyze(data,"price"), null);
});

test("不同盲注和人数的连续行动逐次对照规则引擎，含跟到全下、对手弃牌、翻牌后重置", t => {
  let hands = 0, quotes = 0, capped = 0, free = 0, all = 0;
  const streets = new Set();
  for (const [small,big] of [[1,2],[5,10]]) {
    for (const size of [2,3,4]) {
      for (const a of [1,2,5,7,10,13,100]) for (const b of [1,2,3,5,7,11,20]) {
        for (const c of [1,3,5,7,10,30]) {
          if (size === 2 && c !== 1) continue;
          const hand = create([a,b,c,50].slice(0,size), small, big);
          hands++;
          let turn = 0;
          while (hand.status === "active") {
            assert.ok(++turn < 65);
            const context = actor(hand), v = context.hand;
            const call = v.legal_actions.find(a=>a.type==="call");
            const check = v.legal_actions.some(a=>a.type==="check");
            const info = analyze(desktopTableData(context),"price");
            assert.equal(info.call_cost, check ? 0 : call.amount);
            assert.equal(!!info.call_all_in, !!call?.all_in);
            const mine = v.seats.find(s=>s.id===context.player_id);
            if(info.call_cost < Math.min(mine.stack, v.current_bet - mine.round_commitment)) capped++;
            if(check) free++;
            if(info.call_all_in) all++;
            quotes++;
            streets.add(v.street);
            const choice = ["all_in", "raise", "fold", "call", "bet", "check", "call"][(hands+turn)%7];
            const move = v.legal_actions.find(a=>a.type===choice) ?? call ?? {type:"check"};
            hand.act({playerId:context.player_id, type:move.type, ...(move.min_to && {amount:move.min_to})});
          }
        }
      }
    }
  }
  t.diagnostic(JSON.stringify({ hands, quotes, capped, free, all }));
  assert.ok(hands > 1200 && quotes > 2500 && capped > 50 && free > 0 && all > 0);
  assert.deepEqual([...streets].sort(), ["flop","preflop","river","turn"]);
});
