"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createShield, invitation, parseInvitation } = require("../web/table/room-tools.js");

test("只在本页同一建桌或邀请草稿中记住不带助手的选择，切换和入桌后失效", () => {
  const choose = require("../web/table/room-tools.js").entryChoices;
  const draft = choose();
  const create = { kind:"create", body:{ game_id:"holdem" } };
  const join = { kind:"join", body:{ invite_code:"abc" } };
  assert.equal(draft.restore(join), false);
  draft.remember(join, true);
  draft.remember(create, true);
  assert.equal(draft.restore({ ...join, body:{ ...join.body, nickname:"x" } }), true);
  assert.equal(draft.restore({ ...create, body:{ ...create.body, max_seats:2 } }), true);
  assert.equal(choose().restore(join), false);
  assert.equal(draft.restore({ kind:"join", body:{ invite_code:"another" } }), false);
  assert.equal(draft.restore(join), false);
  assert.equal(draft.restore({ kind:"create", body:{ game_id:"zhajinhua" } }), false);
  assert.equal(draft.restore(create), false);
  draft.remember(join, true);
  draft.remember(join, false);
  assert.equal(draft.restore(join), false);
  draft.remember(create, true);
  draft.remember(join, true);
  draft.clear();
  assert.equal(draft.restore(join) || draft.restore(create), false);
});

test("入座预告只展示当前可用载体的预算，手动选择、状态过期和占用时不承诺自动接入", () => {
  const { partnerPlan } = require("../web/table/room-tools.js");
  const plan = (patch = {}, options = {}) => partnerPlan({ agent:{ approved:true, autoSeatBinding:true,
    deviceDriverReady:true, usageSupported:true, ...patch }, host:"Claude Code", budget:"仅我提问。", compatible:true, ...options });
  assert.match(plan(), /Claude Code.*尝试接入.*仅我提问.*消耗/);
  const api = plan({ companion: { host: "api" } }, { host: "自定义模型 API" });
  assert.match(api, /自定义模型 API.*尝试接入.*仅我提问.*服务商计费/);
  assert.doesNotMatch(api, /宿主额度/);
  assert.doesNotMatch(plan({ usageSupported:false }), /仅我提问/);
  assert.match(plan({}, { solo:true }), /不自动接入/);
  assert.match(plan({}, { compatible:false }), /不支持/);
  assert.match(plan({ seatSlotOccupied:true }), /其他席位/);
  assert.match(plan({ autoSeatBinding:false }), /手动接入/);
  for (const patch of [{ busy:true },{ state:"stale" },{ state:"error" },{ approved:false },{ deviceDriverReady:false }])
    assert.doesNotMatch(plan(patch), /Claude Code|仅我提问/);
});

const code = "zt_08-".repeat(7) + "x";
const origin = "https://table.example.test";
test("聊天快照只复用当前房间和当前席位的已接收版本，冲突后下一帧取全量", () => {
  const { chatRequest, acceptChat } = require("../web/table/room-tools.js");
  const cursor = "v1." + "1".repeat(64), other = "v1." + "2".repeat(64);
  const seat = { room: { room_id: "here" }, viewer_seat_id: "a" };
  for (const overrides of [{ chat_cursor: other }, { view: { ...seat, room: { room_id: "elsewhere" } } },
    { view: { ...seat, viewer_seat_id: "b" } }, { view: { ...seat, messages: [] } },
    { chat_cursor: null }, { chat_unchanged: false }]) {
    const old = { ...seat, messages: [{ sequence: 7, text: "仅此页" }] };
    acceptChat({ view: old, chat_cursor: cursor }, null);
    assert.deepEqual(chatRequest(old), { chat_cursor: cursor });
    const bad = { view: { ...seat }, chat_cursor: cursor, chat_unchanged: true, ...overrides };
    assert.throws(() => acceptChat(bad, old), /chat_snapshot/);
    assert.deepEqual(chatRequest(old), { chat_cursor: "v1" });
    assert.equal(old.messages.length, 1);
    assert.ok(!bad.view.messages?.length);
  }
});

test("AI 席位区分牌桌空闲、待核对与本机就绪，不把本机状态推断给对手", () => {
  const { companionState } = require("../web/table/room-tools.js");
  const mine = { is_viewer: true, seat_id: "mine", ai: { status: "IDLE", mode: "ON" } };
  const view = { viewer_seat_id: "mine", model_connection: { state: "unbound", seat_id: "mine" } };
  const status = (seat, raw = { ready: true }) => companionState(seat, view, raw);
  assert.equal(status(mine).state, "unbound");
  assert.equal(status(mine, { connecting: true }).state, "connecting");
  for (const state of ["host_seen", "awaiting_host"]) {
    view.model_connection.state = state;
    assert.equal(status(mine, {}).state, "pending");
    assert.equal(status(mine).state, "ready");
    assert.equal(status(mine, { ready: true, allowance: { capped: true, label: "用完" } }).state, "capped");
    const claimed = { ...mine, ai: { ...mine.ai, status: "THINKING" } };
    assert.deepEqual(status(claimed, { needsCheck: true }), { state: "pending", label: "连接待核对" });
    assert.equal(status({ ...claimed, is_viewer: false }, { needsCheck: true }).state, "thinking");
    assert.equal(companionState(claimed, { ...view, model_adapter: { attached: true } }, { needsCheck: true }).state, "thinking");
    const spent = { ready: true, allowance: { capped: true, label: "用完" }, settled: true };
    assert.deepEqual(status(claimed, spent), { state: "capped", label: "用完" });
    assert.equal(status(claimed, { ...spent, settled: false }).state, "thinking");
    assert.equal(status({ ...claimed, is_viewer: false }, spent).state, "thinking");
    const other = { ...mine, seat_id: "other", is_viewer: false };
    assert.deepEqual(status(other), { state: "public", label: "暂无动作" });
    view.room={hand_index:4};
    const speech={seat_id:"other",hand_index:4,channel:"TABLE_PUBLIC",hidden:false,speaker_type:"SEAT_AI"};
    view.messages=[speech];
    assert.equal(status(other).label,"本手已发言");
    assert.equal(status({...other,locally_hidden:{seat:true}}).state,"hidden");
    for(const change of [{hand_index:3},{hidden:true},{seat_id:"mine"},{speaker_type:"PLAYER"},{channel:"PRIVATE"}]){
      view.messages=[{...speech,...change}];
      assert.equal(status(other).label,"暂无动作");
    }
    view.messages=[];
    assert.equal(status({ ...other, ai: { ...other.ai, active: true } }).state, "thinking");
    assert.equal(status({ ...other, locally_hidden: { ai: true }, ai: { active: true } }).state, "hidden");
  }
  assert.equal(status({ ...mine, ai: { mode: "OFF" } }).state, "off");
  view.model_connection.seat_id = "wrong";
  assert.equal(status(mine).state, "unavailable");
  view.model_adapter = { attached: true, simulated: true };
  assert.equal(status(mine).label, "模拟助手");
});

test("只有本席同一连接的活动起止和同手公开次数减少会提示本机核对",()=>{
  const {usageEvent}=require("../web/table/room-tools.js");
  const seat={seat_id:"mine",is_viewer:true,ai:{mode:"ON",active:false,hand_quota_remaining:5}};
  const before={room:{hand_index:2},viewer_seat_id:"mine",model_connection:{binding_id:"one",seat_id:"mine",state:"host_seen"},
    seats:[seat,{seat_id:"other",is_viewer:false,ai:{active:false}}]};
  const update=(fn)=>{const next=structuredClone(before);fn(next,next.seats[0].ai);return next;};
  const start=update((v,a)=>a.active=true);
  assert.ok(usageEvent(before,start));
  assert.ok(usageEvent(start,before));
  assert.ok(usageEvent(before,update((v,a)=>a.hand_quota_remaining--)));
  assert.equal(usageEvent(null,start),false);
  for(const fn of [(v,a)=>a.hand_quota_remaining++, (v,a)=>a.cooldown_remaining_ms=2,
    v=>v.seats[1].ai.active=true, (v,a)=>{a.hand_quota_remaining--;v.room.hand_index++;},
    (v,a)=>{a.active=true;v.viewer_seat_id="other";}, (v,a)=>{a.active=true;v.model_connection.binding_id="two";},
    (v,a)=>{a.active=true;v.model_adapter={attached:true};}, (v,a)=>{a.active=true;a.mode="OFF";}]) {
    assert.equal(usageEvent(before,update(fn)),false);
  }
});
test("邀请把网址与邀请码分开，能粘贴到单行输入框，不带设备或会话信息", () => {
  for (const host of [origin, "http://127.0.0.1:7802", "http://[::1]:8020"]) {
    const text = invitation(host + "/?from=codex#tg-session=ignored", code);
    assert.equal(text.includes("仅限本机"), host !== origin);
    assert.equal(text.includes("session"), false);
    assert.equal(text.split("\n")[1], host + "/?room=join");
    for (const input of [text, text.replaceAll("\n", ""), text.replaceAll("\n", " "), code, "  " + code + "\n"]) {
      assert.deepEqual(parseInvitation(input, host), { code });
    }
    assert.ok(parseInvitation(text, "https://other.example").error);
  }
  for (const item of ["", code + code, code + "#", origin + "?invite=" + code, "#tg-session=" + code,
    "TokenGold 私人桌https://evil@table.example.test/?room=join邀请码：" + code, "<script>"]) {
    assert.ok(parseInvitation(item, origin).error);
  }
  assert.throws(() => invitation("file:///c:/something", code));
  assert.throws(() => invitation(origin, "<script>"));
});

function fixture({ stored = null, fail = false } = {}) {
  const jobs = [], cancelled = new Set(), changes = [];
  let clock = 5, saved = stored;
  const shield = createShield({
    storage() {
      if (fail) throw new Error("denied");
      return { getItem: () => saved, setItem: (name, value) => { saved = value; } };
    },
    now: () => clock, changed: () => changes.push(shield.showing),
    schedule(fn, wait) { assert.equal(wait, 3000); jobs.push(fn); return jobs.length; },
    cancel(id) { cancelled.add(id); },
  });
  return { shield, jobs, cancelled, changes, step(n) { clock += n; }, saved: () => saved };
}
const seat = Object.freeze({ seat_id: "a", is_viewer: true, hole_cards: Object.freeze(["Ah", "2c"]) });
const view = (row = seat, hand_id = "one") => ({ hand: { hand_id }, seats: [row] });

test("底牌遮罩不影响规则数据，临时查看不向机器视图开放，三秒后即便失去计时器也收起", () => {
  const { shield, jobs, changes, step, saved } = fixture();
  shield.sync(view());
  assert.equal(shield.enabled, false);
  assert.equal(shield.maskSeat(seat), seat);
  assert.equal(shield.set(true), true);
  assert.equal(saved(), "1");
  assert.equal(shield.canPeek, true);
  assert.deepEqual(shield.maskSeat(seat).hole_cards, [null, null]);
  assert.deepEqual(seat.hole_cards, ["Ah","2c"]);
  const other = { ...seat, is_viewer: false };
  assert.equal(shield.maskSeat(other), other);
  shield.peek();
  step(2999); shield.sync(view());
  assert.equal(shield.maskSeat(seat), seat);
  assert.deepEqual(shield.maskSeat(seat, true).hole_cards, [null, null]);
  step(1);
  assert.deepEqual(shield.maskSeat(seat).hole_cards, [null, null]);
  jobs[0]();
  assert.deepEqual(changes, [false, true, false]);
});

test("新手、换席、离桌、失焦和闷牌不能沿用临时查看，迟到的定时器不影响下次查看", () => {
  const { shield, jobs, cancelled } = fixture({ stored: "1" });
  const blind = { ...seat, hole_cards: null };
  for (const next of [view(seat, "two"), view({ ...seat, seat_id: "b" }), view(blind), null]) {
    shield.sync(view()); shield.peek(); assert.equal(shield.showing, true);
    shield.sync(next);
    assert.equal(shield.showing, false);
    assert.deepEqual(shield.maskSeat(seat).hole_cards, [null, null]);
  }
  shield.sync(view(blind)); shield.peek(); assert.equal(shield.canPeek, false);
  assert.equal(shield.maskSeat(blind), blind);
  shield.sync(view()); shield.peek(); shield.hide();
  assert.equal(shield.showing, false);
  shield.peek();
  for (const fn of jobs.slice(0, -1)) fn();
  assert.ok(cancelled.has(1));
  assert.equal(shield.showing, true);
  shield.peek(); assert.equal(shield.showing, false);
  shield.set(false); assert.equal(shield.canPeek, false);
});

test("禁用存储仍可临时保护，其他页不能帮当前页取消保护", () => {
  const { shield } = fixture({ fail: true });
  assert.equal(shield.set(true), false);
  const event = { key: "tokengold.table.shield.v1", newValue: "0" };
  shield.fromStorage(event);
  assert.equal(shield.enabled, true);
  shield.set(false);
  shield.fromStorage({ ...event, newValue: "1" });
  assert.equal(shield.enabled, true);
});
