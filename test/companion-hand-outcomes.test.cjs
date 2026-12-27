"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const api = import("../web/table/ai-usage.mjs");
const raw = { policy: {mode: "on_request", per_hand: 3, per_session: 30}, hand_index: 4, hand_calls: 1,
  calls: 5, published: 1, silent: 2, discarded: 1, unknown: 1, skipped_mode: 5, skipped_budget: 3 };
const hand = { hand_index: 4, calls: 1, published: 0, silent: 1, discarded: 0,
  unknown: 0, skipped_mode: 2, skipped_budget: 0 };
const me = { seat_id: "own", is_viewer: true, connected: true, state: "ACTIVE", in_hand: true,
  ai: { mode: "ON", status: "IDLE", hand_quota_remaining: 4 } };
const view = { room: { hand_index: 4 }, viewer_seat_id: "own", hand: { status: "active" }, messages: [] };
test("本手回执必须能与整场账本逐项对应，拒绝跨手、越界、额外字段和非整数", async () => {
  const { validateSeatUsage } = await api;
  for (const value of [null, { ...hand, hand_index: 5 }, { ...hand, calls: 0, silent: 0 },
    { ...hand, skipped_mode: 6 }, { ...hand, skipped_mode: 0.5 }, { ...hand, skipped_budget: -1 },
    { ...hand, unknown: 1 }, { ...hand, private_text: "" }, { ...hand, skipped_mode: "2" }]) {
    assert.throws(() => validateSeatUsage(raw, value), { code: "agent_response_invalid" });
  }
  const blank = { ...raw, hand_index: null, hand_calls: 0 };
  assert.equal(validateSeatUsage(blank, null).outcomes, undefined);
  assert.ok(Object.isFrozen(validateSeatUsage(raw, hand).outcomes));
});
test("仅协商计时的本手回执显示超时未调用，不能冒充沉默或消耗次数", async () => {
  const { validateSeatUsage, tableAllowance } = await api;
  const totals = { ...raw, calls: 4, hand_calls: 0, silent: 1, skipped_expired: 2 };
  const local = { ...hand, calls: 0, silent: 0, skipped_expired: 1 };
  const meter = tableAllowance(validateSeatUsage(totals, local, true), 4, me, view);
  assert.match(meter.stats, /超时未调用 2/);
  assert.match(meter.detail, /尚未调用模型/);
  const cooling = { ...me, ai: { ...me.ai, cooldown_remaining_ms: 2000 } };
  assert.match(tableAllowance(validateSeatUsage(totals, local, true), 4, cooling, view).detail, /尚未调用模型.*间隔/);
  assert.deepEqual(meter.outcomes, ["超时未调用 1", "按模式或范围跳过 2"]);
  assert.match(meter.label, /本手余 3 次/);
  assert.throws(() => validateSeatUsage(totals, local), { code: "agent_response_invalid" });
  assert.throws(() => validateSeatUsage(raw, hand, true), { code: "agent_response_invalid" });
  for (const n of [-1, 0.5, 3, null]) {
    assert.throws(() => validateSeatUsage(totals, { ...local, skipped_expired: n }, true), { code: "agent_response_invalid" });
  }
});

test("上手未确认只显示在整场统计，本手所有结果独立展示，旧助手不猜沉默", async () => {
  const { validateSeatUsage, tableAllowance } = await api;
  const show = (changes, seat = me) => tableAllowance(validateSeatUsage(raw,
    { ...hand, silent: 0, ...changes }), 4, seat, view);
  const meter = show({ silent: 1 });
  assert.deepEqual(meter.outcomes, ["沉默 1", "按模式或范围跳过 2"]);
  assert.match(meter.detail, /选择了沉默/);
  assert.match(meter.stats, /未知 1/);
  assert.match(show({ discarded: 1 }).detail, /未被牌桌采用/);
  assert.match(show({ unknown: 1 }).detail, /未收到回执/);
  assert.match(show({ published: 1 }).detail, /已确认发言/);
  assert.match(show({ published: 1 }, { ...me, locally_hidden: { ai: true } }).detail, /隐藏/);
  const legacy = tableAllowance(validateSeatUsage(raw), 4, me, view);
  assert.equal(legacy.outcomes, undefined);
  assert.doesNotMatch(legacy.detail, /选择了沉默/);
});
test("席位和本手未同步时清掉上一手明细，旧额度不干扰新的提问", async () => {
  const { validateSeatUsage, tableAllowance } = await api;
  const usage = validateSeatUsage(raw, hand);
  assert.equal(tableAllowance(usage, 4, me, { ...view, viewer_seat_id: "other" }), null);
  assert.equal(tableAllowance(usage, 4, { ...me, is_viewer: false }, view), null);
  const next = tableAllowance(usage, 5, me, { ...view, room: { hand_index: 5 } });
  assert.equal(next.outcomes, undefined);
  assert.match(next.detail, /同步/);
  assert.doesNotMatch(next.label, /本手余/);
  const before = tableAllowance(usage, 4, me, { ...view, hand: null });
  assert.equal(before.outcomes, undefined);
  assert.match(before.detail, /开局后/);
});

test("收起的搭档卡按本手回执显示，预算耗尽不抹掉沉默", async () => {
  const {validateSeatUsage,tableAllowance}=await api;
  const usage=validateSeatUsage({...raw,policy:{...raw.policy,per_hand:1}},hand);
  const show=(u=usage,seat=me,v=view)=>tableAllowance(u,4,seat,v)?.result;
  assert.equal(show(),"本手沉默");
  assert.match(tableAllowance(usage,4,me,view).label,/本手预算已用完/);
  for(const [key,label] of [["discarded","未采用"],["unknown","待核实"],["published",undefined]]) {
    assert.equal(show(validateSeatUsage(raw,{...hand,silent:0,[key]:1})),label);
  }
  const skipped=(mode,budget,expired)=>validateSeatUsage({...raw,skipped_expired:1,hand_calls:0},
    {...hand,calls:0,silent:0,skipped_mode:mode,skipped_budget:budget,skipped_expired:expired},true);
  assert.equal(show(skipped(0,1,0)),"预算跳过");
  assert.equal(show(skipped(0,0,1)),"超时未调用");
  assert.equal(show(skipped(1,0,0)),"本手未调用");
  assert.equal(show(skipped(0,1,1)),"本手未调用");
  assert.equal(show(skipped(0,0,0)),undefined);
  assert.equal(show(validateSeatUsage(raw)),undefined);
  for(const state of [{connected:false},{state:"SIT_OUT"},{state:"DISCONNECTED"},{in_hand:false},
    {public_scope_confirmed:false},{locally_hidden:{seat:true}},{locally_hidden:{ai:true}},
    {ai:{...me.ai,mode:"OFF"}},{ai:{...me.ai,active:true}},{ai:{...me.ai,status:"DEGRADED"}},
    {ai:{...me.ai,status:"OFFLINE"}}]) assert.equal(show(usage,{...me,...state}),undefined);
  const msg={speaker_type:"SEAT_AI",seat_id:"own",channel:"TABLE_PUBLIC",hidden:false,sequence:1,hand_index:4};
  for (const state of [{viewer_seat_id:"other"},{room:{hand_index:5}},{hand:null},{messages:null},{messages:[msg]}])
    assert.equal(show(usage,me,{...view,...state}),undefined);
  assert.equal(show(usage,me,{...view,messages:[{...msg,seat_id:"other"}]}),"本手沉默");
  assert.equal(tableAllowance(usage,5,me,{...view,room:{hand_index:5}}).result,undefined);
});

test("本手沉默和未采用并存时，分开计次并保留预算提示，不能反推最近一条提问的结果", async () => {
  const { validateSeatUsage, tableAllowance } = await api;
  const totals = { ...raw, hand_calls: 3, policy: { ...raw.policy, per_session: 5 } };
  const mixed = { ...hand, calls: 3, silent: 2, discarded: 1 };
  const show = (h = mixed, seat = me, v = view) =>
    tableAllowance(validateSeatUsage(totals, h), 4, seat, v);
  const meter = show();
  assert.equal(meter.result, "沉默 2 · 未采用 1");
  assert.equal(meter.label, "整场预算已用完");
  assert.match(meter.detail, /都计入评估次数.*不会自动重发.*重新接入不会清零/);
  assert.doesNotMatch(meter.detail, /先后|本次提问|最近|丢失|取消|最后一次/);
  const waiting = show({ ...mixed, silent: 1, unknown: 1 });
  assert.equal(waiting.result, "待核实");
  assert.match(waiting.detail, /未收到回执/);
  assert.equal(show({ ...mixed, silent: 1, published: 1 }).result, undefined);
  for (const seat of [{ ...me, ai: { ...me.ai, active: true } }, { ...me, connected: false },
    { ...me, locally_hidden: { ai: true } }]) {
    assert.equal(show(mixed, seat).result, undefined);
    assert.doesNotMatch(show(mixed, seat).detail, /都计入评估次数/);
  }
  const reserve = validateSeatUsage({ ...totals, policy: { mode: "reserve", per_session: 30, per_hand: 4 } }, mixed);
  assert.match(tableAllowance(reserve, 4, me, view).detail, /都计入评估次数.*留给你/);
});
