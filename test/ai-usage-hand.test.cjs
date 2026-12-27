"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const usage = import("../web/table/ai-usage.mjs");

test("发言预览取单手、整场、档案、标准房上限中的最小值，未知档案只能举例", async () => {
  const { speechPreview } = await usage;
  const policy = { mode:"standard", per_hand:12, per_session:30 };
  assert.match(speechPreview(policy, 12), /标准房 8 条.*最多发言 8 条/);
  assert.match(speechPreview(policy, 2), /按档案 2 条.*最多发言 2 条/);
  assert.match(speechPreview(policy), /默认档案 6 条.*最多发言 6 条/);
  assert.match(speechPreview({...policy, per_hand:3}, 6), /最多发言 3 条.*沉默/);
  assert.match(speechPreview({...policy, per_session:1}, 6), /最多发言 1 条/);
  assert.equal(speechPreview({...policy, per_hand:0}, 6), "");
});
test("入桌后已用次数及牌桌剩余名额优先，未确认的结果不推算发言余量", async () => {
  const { tableAllowance } = await usage;
  const { u, me } = fixture();
  assert.doesNotMatch(tableAllowance(u,3,me).stats, /还能发/);
  u.unknown = 0;
  assert.match(tableAllowance(u,3,me).stats, /还能发 1 条/);
  u.hand_calls = 0;
  me.ai.hand_quota_remaining = 2;
  assert.match(tableAllowance(u,3,me).stats, /还能发 2 条/);
  assert.doesNotMatch(tableAllowance(u,4,me).stats, /还能发/);
});

function fixture() {
  const u = {
    hand_index:3, hand_calls:2, calls:7, published:3, silent:2, discarded:1, unknown:1,
    skipped_mode:4, skipped_budget:1, policy:{mode:"standard",per_hand:3,per_session:30},
  };
  const me = { is_viewer:true, seat_id:"own-private-id", in_hand:true, connected:true, state:"ACTIVE",
    ai:{mode:"ON", status:"IDLE", hand_quota_remaining:4, active:false} };
  const view = { viewer_seat_id:me.seat_id, room:{hand_index:3}, hand:{status:"active"}, messages:[] };
  const message = { sequence:23, hand_index:3, speaker_type:"SEAT_AI", channel:"TABLE_PUBLIC",
    hidden:false, seat_id:me.seat_id, text:"private-message", player_nickname:"private-name" };
  return {u, me, view, message};
}

test("本手请求来自本机助手，公开次数只数同手本席可见消息，整场结果分开显示", async () => {
  const {tableAllowance} = await usage;
  const {u, me, view, message} = fixture();
  view.messages = [message, message, {...message,sequence:24,hidden:true},
    {...message,sequence:25,seat_id:"other"}, {...message,sequence:26,hand_index:2},
    {...message,sequence:27,channel:"PRIVATE"}, {...message,sequence:28,speaker_type:"PLAYER"},
    {...message,sequence:29,hand_index:undefined}, {...message,sequence:30,hidden:undefined}];
  const panel = () => tableAllowance(u, 3, me, view);
  const current = panel();
  assert.match(current.hand, /第 3 手 · 评估 2 次 · 可见发言 1 条/);
  assert.match(current.stats, /整场已评估 7 次 · 公开 3 · 沉默 2 · 丢弃 1/);
  assert.match(current.stats, /模式或会话跳过 4 次，超预算跳过 1 次/);
  assert.match(current.detail, /整场.*结果未知/);
  assert.doesNotMatch(JSON.stringify(current), /private|other|23 条|本手沉默/);
  me.locally_hidden = {ai:true};
  assert.match(panel().hand, /可见发言 0 条/);
  assert.match(panel().detail, /已隐藏/);
  me.locally_hidden = {};
  delete view.messages;
  assert.match(panel().hand, /发言待核对/);
  view.viewer_seat_id = "other";
  assert.equal(panel(), null);
  view.viewer_seat_id = me.seat_id;
  view.room.hand_index++;
  assert.equal(panel(), null);
  assert.equal(tableAllowance(u,4,{...me,is_viewer:false},view), null);
});

test("本席新活动等待本机回执时不展示旧余额，不推断发言耗用，已知用尽保持限制",async()=>{
  const {tableAllowance,usageSummary}=await usage;
  const {u,me,view,message}=fixture();
  view.messages=[message];u.refreshing=true;
  const panel=()=>tableAllowance(u,3,me,view);
  assert.equal(panel().refreshing,true);
  assert.doesNotMatch(JSON.stringify(panel()),/余 |评估 2|公开 1|留给提问/);
  assert.match(usageSummary({approved:true,usageSupported:true,seatUsage:u}),/正在核对/);
  u.calls=u.policy.per_session;
  assert.equal(panel().capped,true);
  assert.match(panel().label,/预算已用完/);
});

test("换手时分别核对账本和牌桌。未同步不算零次，不能把上一手数字留到本手", async () => {
  const {tableAllowance} = await usage;
  const {u, me, view, message} = fixture();
  view.messages.push(message);
  view.room.hand_index = 4;
  const panel = () => tableAllowance(u,view.room.hand_index,me,view);
  assert.equal(panel().hand, "第 4 手 · 评估次数待核对 · 可见发言 0 条");
  assert.match(panel().detail, /同步/);
  u.hand_index = null;
  assert.match(panel().hand, /评估次数待核对/);
  assert.doesNotMatch(panel().stats, /已评估|沉默|未知/);
  u.hand_index = 4;
  u.hand_calls = 0;
  assert.match(panel().hand, /评估 0 次/);
  view.hand = null;
  view.room.hand_index = 0;
  assert.equal(panel().hand, "");
  assert.match(panel().detail, /开局后/);
});

test("展示当前状态和可执行建议，不从整场沉默或跳过次数猜本手未响应原因", async () => {
  const {tableAllowance} = await usage;
  const {u, me, view} = fixture();
  u.unknown = 0;
  u.silent = 3;
  const panel = () => tableAllowance(u,3,me,view);
  assert.match(panel().detail, /无法从整场统计判断/);
  u.policy.mode = "on_request";
  u.hand_calls = 0;
  assert.match(panel().detail, /问 AI.*全桌可见/);
  me.ai.cooldown_remaining_ms = 500;
  assert.match(panel().detail, /连续提问可能合并/);
  me.ai.cooldown_remaining_ms = 0;
  u.hand_calls = 3;
  me.ai.active = true;
  assert.equal(panel().capped,true);
  assert.match(panel().detail,/正在处理牌桌事件/);
  me.ai.active = false;
  assert.match(panel().detail,/下一手/);
  u.policy.per_session = u.calls;
  assert.match(panel().detail,/重新接入不会清零/);
  u.policy.per_session = 30;
  u.hand_calls = 0;
  me.ai.hand_quota_remaining = 0;
  assert.match(panel().detail,/恢复公开发言/);
  me.ai.hand_quota_remaining = 1;
  me.in_hand = false;
  assert.match(panel().detail,/没有入局/);
  for (const [state, detail] of [["SEATED", /我准备好了/], ["SIT_OUT", /回到牌桌/], ["READY", /已准备下一手/]]) {
    me.state = state;
    assert.match(panel().detail, detail);
  }
  me.state = "ACTIVE";
  me.in_hand = true;
  me.sit_out_after_hand = true;
  assert.match(panel().detail,/问 AI/);
  me.state = "SIT_OUT";
  assert.match(panel().detail,/已暂离/);
  me.connected = false;
  assert.match(panel().detail,/掉线/);
  me.connected = true;
  me.state = "ACTIVE";
  view.hand.status = "complete";
  assert.match(panel().detail,/已结算/);
  me.ai.mode = "OFF";
  assert.match(panel().detail,/关闭/);
});

test("折叠用量卡在重复投影时保持展开，解绑后清空所有统计", async () => {
  const {mountAiUsage} = await usage;
  const {u,me,view} = fixture();
  const document = {createElement(tag) {
    return Object.assign(new EventTarget(), { tag, ownerDocument:document, textContent:"", children:[], dataset:{},
      replaceChildren() {this.children = [];}, setAttribute(k,v) {this[k] = v;}, append(node) {this.children.push(node);} });
  }};
  const root = document.createElement("div"), meter = document.createElement("details");
  const nodes = ["companion-remaining","companion-activity","companion-stats","companion-result"].map(id =>
    Object.assign(document.createElement("p"), {id}));
  nodes[1].before = node => nodes.splice(1,0,node);
  meter.querySelector = id => nodes.find(n=> "#" + n.id === id);
  const card = mountAiUsage(root,meter);
  const current = () => card.renderTable(card.tableAllowance(u,3,me,view));
  current();
  meter.open = true;
  current();
  assert.equal(meter.open,true);
  assert.equal(nodes.length,5);
  card.renderTable({result:"本手沉默"});
  assert.equal(nodes[4].textContent,"本手沉默");
  assert.equal(nodes[4].hidden,false);
  current();
  assert.equal(nodes[4].hidden,true);
  assert.equal(nodes[4].textContent,"");
  assert.equal(meter.open,true);
  assert.match(nodes[1].textContent,/评估 2 次/);
  card.renderTable(null);
  assert.equal(meter.open,false);
  assert.equal(meter.hidden,true);
  assert.ok(nodes.every(node=>node.textContent === ""));
});
