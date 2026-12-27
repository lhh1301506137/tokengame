"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const { HoldemHand, stackedDeck } = require("../src/game/holdem.cjs");
const sizing = require("../web/table/wager-sizing.js");
const play = require("../web/table/table-experience.js");

const first = { min: 4, max: 200, current: 2, pot: 3, committed: 1, stack: 199, call: 1 };
const values = data => sizing.quote(data).sizes.map(s => [s.label, s.to]);

test("半池和一池按补齐后的底池计算，盲注只付一次，相同金额合并", () => {
  assert.deepEqual(values(first), [["最小", 4], ["一池", 6], ["全下", 200]]);
  assert.deepEqual(sizing.quote(first).preview(6), { extra: 5, remaining: 194 });
  const unposted = { ...first, committed: 0, stack: 200, call: 2 };
  assert.deepEqual(values(unposted), [["最小", 4], ["半池", 5], ["一池", 7], ["全下", 200]]);
  assert.deepEqual(values({ ...unposted, stack: 6, max: 6 }), [["最小", 4], ["半池", 5], ["全下", 6]]);
  assert.deepEqual(values({ ...unposted, stack: 4, max: 4 }), [["全下", 4]]);
  assert.deepEqual(values({ ...unposted, max: 5 }), [["最小", 4], ["最大", 5]]);
  assert.deepEqual(values({ ...unposted, current: 0, min: 2, call: 0, pot: 18 }),
    [["最小", 2], ["半池", 9], ["一池", 18], ["全下", 200]]);
});

test("拒绝无效成本、越界金额和不完整的筹码投影", () => {
  for (const field of Object.keys(first)) {
    for (const bad of [null, undefined, -1, "5", NaN, 4.1, Infinity]) {
      assert.equal(sizing.quote({ ...first, [field]: bad }), null);
    }
  }
  for (const diff of [{ call: 0 }, { min: 2 }, { max: 3 }, { stack: 198 }, { pot: Number.MAX_SAFE_INTEGER }]) {
    assert.equal(sizing.quote({ ...first, ...diff }), null);
  }
  for (const n of [3, 201, 5.1, NaN, "6", Infinity]) assert.equal(sizing.quote(first).preview(n), null);
});

test("快捷金额与引擎公开投影一致，包含小盲、大盲、二次加注和翻牌后下注", () => {
  const cases = [
    { action: "raise", before: [] },
    { action: "raise", before: [["call"]] },
    { action: "raise", before: [["raise",8],["raise",16]] },
    { action: "bet", before: [["call"],["check"]] },
  ];
  for (const {action, before} of cases) {
    const setup = () => {
      const hand = new HoldemHand({ id:"sizing", seats:[{id:"a",stack:200},{id:"b",stack:200}],
        dealerIndex:0, smallBlind:1, bigBlind:2, actionTimeoutMs:30000, deck:stackedDeck([]), now:()=>10 });
      for (const [type,amount] of before) hand.act({ playerId:hand.publicProjection().actor_player_id, type, amount });
      return hand;
    };
    const hand = setup();
    const playerId = hand.publicProjection().actor_player_id;
    const h = hand.publicProjection(playerId);
    const mine = h.seats.find(s => s.id === playerId);
    const a = h.legal_actions.find(a => a.type === action);
    const quote = sizing.quote({ min:a.min_to, max:a.max_to, pot:h.pot_total, current:h.current_bet,
      call:h.legal_actions.find(a=>a.type==="call")?.amount ?? 0, committed:mine.round_commitment, stack:mine.stack });
    assert.ok(quote.sizes.length > 1);
    for (const {to, size} of quote.sizes) {
      const copy = setup();
      const cost = quote.preview(to);
      copy.act({ playerId, type:action, amount:to });
      const next = copy.publicProjection(playerId);
      assert.equal(next.pot_total, h.pot_total + cost.extra);
      assert.equal(next.seats.find(s => s.id === playerId).stack, cost.remaining);
      assert.equal(Boolean(play.risk({legal_actions:h.legal_actions}, action, to)), size === "all-in");
    }
  }
});

test("好友桌快捷按钮只改草稿，轮询保留数值，手动输入或滑动更新预览，旧按钮失效", () => {
  const source = fs.readFileSync(require.resolve("../web/table/table.js"), "utf8");
  const code = source.slice(source.indexOf("const ACTION_LABELS ="), source.indexOf("function submitSizedAction("));
  const node = () => ({ dataset:{}, hidden:false, value:"", attrs:{},
    get validity() { return { valid: this.value !== "" && Number.isInteger(this.valueAsNumber)
      && this.valueAsNumber >= Number(this.min) && this.valueAsNumber <= Number(this.max) }; },
    get valueAsNumber() { return Number(this.value); },
    getAttribute(key) { return this.attrs[key]; }, setAttribute(key,v) { this.attrs[key]=v; },
    addEventListener(name, fn) { this[name] = fn; }, replaceChildren(...items) { this.children=items; }, focus() {} });
  const nodes = {}, el = id => nodes[id] ??= node();
  const view = {hand:{status:"active",pot_total:3,hand_id:"h",revision:1},seats:[{is_viewer:true,stack:199,committed_this_round:1}],
    action_panel:{is_actor:true,hand_id:"h",expected_revision:1,current_bet:2,legal_actions:[
      {type:"call",amount:1},{type:"raise",min_to:4,max_to:200},{type:"all_in",to:200},
    ]}};
  const context = vm.createContext({ view, state:{view}, el, play, actionClocks:new WeakMap(),
    document:{createElement:node}, TokenGoldWagerSizing:sizing, submitAction:() => assert.fail("自动出牌") });
  vm.runInContext(code,context);
  const render = () => vm.runInContext("renderActions(view)",context);
  const open = () => {
    const toggle = el("action-buttons").children.find(item=>item.dataset.action==="raise");
    toggle.click({currentTarget:toggle,detail:0});
  };
  const presets = el("raise-presets"), input = el("raise-amount"), slider = el("raise-slider");
  render();
  open();
  const pot = presets.children.find(b=>b.dataset.size==="pot");
  pot.click();
  assert.equal(el("raise-cost").textContent,"再投入 5，剩 194");
  assert.equal(slider.value, "6");
  render();
  assert.equal(input.value,"6");
  assert.equal(presets.children[1],pot);
  assert.equal(pot.getAttribute("aria-pressed"),"true");
  input.value = "";
  input.input();
  assert.equal(pot.getAttribute("aria-pressed"),"false");
  assert.match(el("raise-cost").textContent,/整数/);
  slider.value = "200";
  slider.input();
  assert.equal(input.value,"200");
  assert.equal(el("raise-submit").textContent,"确认全下");
  assert.equal(el("raise-cost").textContent,"再投入 199，剩 0");
  view.action_panel.expected_revision++;
  view.hand.revision++;
  render();
  assert.equal(el("raise-row").hidden,true);
  open();
  pot.click();
  assert.equal(input.value,"4");
  assert.equal(el("raise-submit").textContent,"确认加注");
  assert.equal(el("raise-cost").textContent,"再投入 3，剩 196");
});
