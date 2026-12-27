"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const alice = "TG-" + randomUUID(), bob = "TG-" + randomUUID();
const labels = { look: "看牌", raise_stake: "加一档", raise: "加注", compare: "比牌", fold: "弃牌", call: "跟注", check: "过牌" };

function sample(number = 1, game = "holdem", player = alice) {
  const holdem = game === "holdem";
  return {
    viewer_seat_id: "own-secret", profile_key: "key-secret", messages: [{ text: "桌聊内容" }],
    seats: [{ seat_id: "own-secret", seat_index: 2, player_id: player, is_viewer: true, hole_cards: ["As", "Qs"] }],
    room: { game_id: game, room_id: "room-secret", invite: "invite-secret" },
    last_review: {
      hand_id: "hand-" + number + "-" + randomUUID(), hand_index: number, omitted: 0,
      seats: [
        { seat_id: "peer-secret", seat: 1, start: 180, end: 183, net: 3, nickname: "朋友昵称" },
        { seat_id: "own-secret", seat: 3, start: 220, end: 217, net: -3, nickname: "我的昵称", profile_key: "key-secret" },
      ],
      actions: holdem ? [
        { seat: 3, action: "call", paid: 1, to: 2, player_id: player },
        { street: "flop", board: ["Ah", "Ts", "2d"], prompt: "助手设定" },
        { seat: 1, action: "check", automatic: true },
        { street: "turn", board: ["Ah", "Ts", "2d", "7c"] },
        { seat: 3, action: "fold" },
      ] : [
        { seat: 1, action: "raise", paid: 2 },
        { street: "round_2" }, { seat: 3, action: "look" }, { seat: 1, action: "compare", paid: 4 },
      ],
      board: holdem ? ["Ah", "Ts", "2d", "7c"] : [], prompt: "助手设定",
    },
  };
}

test("保存比牌对象和出局者的匿名席号，拒绝无效目标并剔除自由文本", async () => {
  const { extractPublicHand } = await import("../web/table/hand-library.mjs");
  const view = sample(3, "zhajinhua");
  const last = view.last_review.actions.at(-1);
  assert.equal(extractPublicHand(view, alice).actions.at(-1).target, undefined);
  Object.assign(last, { target: 3, eliminated: 1, label: "不保存" });
  assert.deepEqual(extractPublicHand(view, alice).actions.at(-1), { seat: 1, action: "compare", paid: 4, target: 3, eliminated: 1 });
  for (const [target, eliminated] of [[1, 1], [2, 1], [3, 4], ["3", 1], [3, "玩家"]]) {
    Object.assign(last, { target, eliminated });
    assert.equal(extractPublicHand(view, alice), null);
  }
});

function storage() {
  const raw = new Map();
  return {
    raw, setItem: (k, v) => raw.set(k, v), getItem: k => raw.get(k) ?? null,
    removeItem: k => raw.delete(k), data: () => JSON.parse([...raw.values()][0]),
  };
}

async function mount(store = storage(), options = {}) {
  const { createHandLibrary } = await import("../web/table/hand-library.mjs");
  const win = {
    localStorage: store, allows: false, confirm() { win.calls++; return win.allows; }, calls: 0,
    addEventListener(event, fn) { this[event] = fn; },
  };
  const doc = {
    defaultView: win,
    createElement(tag) {
      return {
        ownerDocument: doc, tag, events: {}, children: [], attrs: {},
        addEventListener(event, fn) { this.events[event] = fn; },
        setAttribute(k, value) { this.attrs[k] = value; },
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; this.content = ""; },
        set textContent(text) { this.content = text; this.children = []; },
        get textContent() { return (this.content ?? "") + this.children.map(n => n.textContent ?? n).join(""); },
      };
    },
  };
  const root = doc.createElement("section");
  const read = item => [item, ...item.children.filter(c => typeof c === "object").flatMap(read)];
  const find = name => read(root).find(n => n.className?.split(" ").includes(name) || n.id === name || n.tag === name);
  const previewed = [];
  const reviewRating = doc.createElement("section");
  const preview = (...args) => previewed.push(args);
  const api = createHandLibrary({ root, labels, preview, reviewRating, previewFromTable: preview, ask:() => win.confirm(), ...options });
  const click = label => {
    const btn = read(root).find(t => t.tag === "button" && t.textContent === label);
    assert.ok(btn && !btn.disabled, label);
    return btn.events.click();
  };
  const toggle = value => {
    const input = find("hand-library-save");
    input.checked = value;
    input.events.change();
  };
  const filter = game => {
    const select = find("select");
    select.value = game;
    select.events.change();
  };
  const feedbackButton = (id, onTable = false) => read(onTable ? reviewRating : find("library-rating"))
    .find(btn => btn.attrs["data-rating"] === id);
  const inspect = (onTable=false) => read(onTable ? reviewRating : find("library-rating"))
    .find(btn => Object.hasOwn(btn.attrs,"data-feedback-preview"));
  return { ...api, win, root, toggle, filter, click, find, store, feedbackButton, previewed, reviewRating, inspect };
}

test("预演仅给出当前主动决定的公开场景，删除、切换玩家或另一页移除时立即失效", async()=>{
  const {decisionScenes}=await import("../web/table/replay-theater.mjs");
  for(const cleanup of ["remove","change","storage","race","denied","legacy","broken"]){
    const store=storage(), requests=[];
    let clearCount=0;
    const ui=await mount(store, {theater:{decisionScenes,close(){}},
      rehearse:s=>{requests.push(s);return cleanup==="denied" ? "本轮不可用":"";},
      forgetHand:()=>clearCount++});
    ui.setPlayer(alice);
    ui.toggle(true);
    const view=sample(8);
    // 小盲补 1，翻牌大盲下注 1，随后弃牌。
    view.last_review.actions=[{seat:3,action:"call",paid:1},{street:"flop"},{seat:1,action:"bet",paid:1},{seat:3,action:"fold"}];
    view.last_review.board.length=3;
    Object.assign(view.last_review.seats[0],{end:182,net:2});
    Object.assign(view.last_review.seats[1],{end:218,net:-2});
    if(cleanup!=="legacy")view.last_review.opening={dealer:3,posted:[
      {kind:"big_blind",seat:1,paid:2},{kind:"small_blind",seat:3,paid:1}]};
    ui.observe(view);
    const original=store.data();
    ui.click("开局");ui.click("下一步");
    if(cleanup==="race")store.raw.clear();
    ui.click("用这手预演");
    if(["race","legacy"].includes(cleanup)){
      assert.deepEqual(requests,[]);
      assert.match(ui.find("library-status").textContent,/更新|缺少完整/);
      continue;
    }
    assert.deepEqual(original,store.data());
    assert.equal(requests.length,1);
    assert.deepEqual(Object.keys(requests[0]).sort(),["gameId","number","points","step"]);
    assert.equal(requests[0].step,1);
    assert.equal(requests[0].gameId,"holdem");
    assert.equal(requests[0].number,8);
    assert.equal(requests[0].points.length,2);
    assert.doesNotMatch(JSON.stringify(requests),/secret|TG-|昵称|桌聊|设定|private|feedback|As|Qs|savedAt|net/);
    if(cleanup==="denied")assert.match(ui.find("library-status").textContent,/不可用/);
    if(cleanup==="remove"){ui.win.allows=true;await ui.click("删除本手");}
    else if(cleanup==="change")ui.setPlayer(bob);
    else if(cleanup==="broken"){store.getItem=()=>{throw Error("unreadable")};ui.refresh();}
    else {store.raw.clear();ui.win.storage({key:null});}
    assert.equal(clearCount,cleanup==="denied"?0:1,cleanup);
  }
});

test("反馈必须来自本人操作。牌桌和匿名回放无偏好，牌谱不会接收服务端夹带的评价", async () => {
  const ui = await mount();
  const view = sample();
  view.last_review.feedback = "humor";
  ui.setPlayer(alice);
  ui.toggle(true);
  ui.observe(view);
  ui.reviewFeedback(view, view.last_review);
  const before = ui.store.data().hands[0];
  assert.equal(before.feedback, undefined);
  ui.feedbackButton("shorter",true).events.click();
  const after = ui.store.data().hands[0];
  assert.deepEqual(after, { ...before, feedback:"shorter" });
  assert.equal(ui.feedbackButton("shorter").attrs["aria-pressed"], "true");
  assert.equal(ui.feedbackButton("shorter",true).attrs["aria-pressed"], "true");
  const { replayDocument } = await import("../web/table/replay-theater.mjs");
  assert.equal(await replayDocument(after, "holdem"), await replayDocument(before,"holdem"));
  assert.deepEqual(ui.previewed, []);
  ui.inspect().events.click();
  assert.deepEqual(ui.previewed, [["holdem","style","quiet"]]);
  const reload = await mount(ui.store);
  reload.setPlayer(alice);
  assert.equal(reload.feedbackButton("shorter").attrs["aria-pressed"], "true");
  reload.click("撤销反馈");
  assert.deepEqual(reload.store.data().hands[0],before);
  assert.equal(reload.find("rating-summary").hidden,true);
});

test("未开启牌谱的桌边预览不落盘，操作期间禁用跳转，换手、切换玩家或关闭后清空", async () => {
  const ui = await mount(), view = sample(12,"zhajinhua");
  ui.setPlayer(alice);
  ui.observe(view);
  ui.reviewFeedback(view,view.last_review);
  ui.feedbackButton("price",true).events.click();
  view.hand = {status:"active"};
  ui.reviewFeedback(view,view.last_review);
  assert.equal(ui.inspect(true).disabled,true);
  ui.inspect(true).events.click();
  assert.deepEqual(ui.previewed,[]);
  view.hand = {status:"complete"};
  ui.reviewFeedback(view,view.last_review);
  ui.inspect(true).events.click();
  assert.deepEqual(ui.previewed,[["zhajinhua","insight","price"]]);
  ui.reviewFeedback(view,sample(13,"zhajinhua").last_review);
  assert.equal(ui.feedbackButton("price",true).attrs["aria-pressed"],"false");
  ui.feedbackButton("humor",true).events.click();
  ui.reviewFeedback(null,null);
  assert.ok(ui.reviewRating.hidden);
  ui.reviewFeedback(view,view.last_review);
  assert.equal(ui.feedbackButton("humor",true).attrs["aria-pressed"],"false");
  ui.setPlayer(bob);
  ui.reviewFeedback(view,view.last_review);
  assert.ok(ui.reviewRating.hidden);
  assert.equal(ui.store.raw.size,0);
});

test("标签只作用于所选手，按游戏筛选，正向反馈没有修改建议，非法枚举不恢复", async () => {
  const ui = await mount();
  ui.setPlayer(alice); ui.toggle(true);
  for (const [n,game,id] of [[1,"holdem","helpful"],[2,"zhajinhua","reason"],[3,"holdem","humor"]]) {
    const view = sample(n,game);
    ui.observe(view);
    ui.reviewFeedback(view,view.last_review);
    ui.feedbackButton(id,true).events.click();
  }
  assert.deepEqual(ui.store.data().hands.map(h=>h.feedback),["humor","reason","helpful"]);
  ui.filter("holdem");
  assert.doesNotMatch(ui.find("rating-summary").textContent,/多讲原因/);
  ui.click("刚刚好 · 1");
  assert.equal(ui.inspect().hidden,true);
  ui.click("多讲原因");
  ui.inspect().events.click();
  assert.deepEqual(ui.previewed,[["holdem","style","coach"]]);
  ui.filter("zhajinhua");
  assert.match(ui.find("rating-summary").textContent,/多讲原因/);
  assert.equal(ui.feedbackButton("reason").attrs["aria-pressed"],"true");
  ui.feedbackButton("humor").events.click();
  ui.inspect().events.click();
  assert.deepEqual(ui.previewed.at(-1),["zhajinhua","style","witty"]);
  for (const raw of ["__proto__","secret",["humor"],{label:"helpful"}]){
    const data = ui.store.data();
    data.hands[1].feedback = raw;
    ui.store.setItem([...ui.store.raw.keys()][0],JSON.stringify(data));
    ui.refresh();
    assert.equal(ui.find("rating-summary").hidden,true);
    assert.equal(ui.inspect().hidden,true);
    assert.equal(ui.find("library-list").children.length,1);
  }
});

test("同一手异步评价冲突保留先写的值，已删除、已清空、换玩家后不回写",async()=>{
  const a=await mount(), b=await mount(a.store);
  const queue=[];
  a.setPlayer(alice);a.toggle(true);a.observe(sample());
  b.setPlayer(alice);
  b.win.navigator={locks:{request(k,fn){queue.push(fn);return Promise.resolve();}}};
  b.click("多讲原因");
  a.click("想要简短");
  queue.shift()();
  assert.equal(a.store.data().hands[0].feedback,"shorter");
  assert.match(b.find("library-status").textContent,/另一页面/);
  b.click("多讲原因");
  b.setPlayer(bob); b.setPlayer(alice);
  queue.shift()();
  assert.equal(a.store.data().hands[0].feedback,"shorter");
  b.click("多点幽默");
  a.win.allows=true; await a.click("删除本手");
  queue.shift()();
  assert.deepEqual(a.store.data().hands,[]);
  a.observe(sample(2)); b.refresh();
  b.click("先算代价"); await a.click("清空牌谱"); queue.shift()();
  assert.equal(a.store.raw.size,0);
  assert.ok(b.find("rating-summary").hidden);
});

test("本机写入失败不显示成功、不切换选项，延迟反馈不会误写刚切换的另一手",async()=>{
  const ui=await mount(),view=sample();
  ui.setPlayer(alice);ui.toggle(true);ui.observe(view);ui.observe(sample(2));
  ui.reviewFeedback(view,view.last_review);
  const save=ui.store.setItem;
  ui.store.setItem=()=>{throw Error("full");};
  ui.feedbackButton("shorter",true).events.click();
  assert.match(ui.reviewRating.textContent,/未能保存/);
  assert.equal(ui.feedbackButton("shorter",true).attrs["aria-pressed"],"false");
  ui.store.setItem=save;
  const queue=[];
  ui.win.navigator={locks:{request(k,fn){queue.push(fn);return Promise.resolve();}}};
  ui.feedbackButton("shorter",true).events.click();
  ui.reviewFeedback(null,null);
  ui.find("library-list").children[0].events.click();
  queue.shift()();
  assert.deepEqual(ui.store.data().hands.map(h=>h.feedback),[undefined,"shorter"]);
  assert.equal(ui.feedbackButton("shorter").attrs["aria-pressed"],"false");
});

function deepPots() {
  const v = sample(2);
  const hand = v.last_review;
  const end = [7, 1, 792, 0];
  hand.seats = [203, 199, 198, 200].map((start, i) => ({
    seat: i + 1, seat_id: i === 2 ? "own-secret" : "other-secret-" + i, start, end: end[i], net: end[i] - start,
  }));
  hand.opening = { dealer: 2, posted: [
    { seat: 3, paid: 1, kind: "small_blind" }, { seat: 4, paid: 2, kind: "big_blind" },
  ] };
  hand.actions = [203, 199, 197, 198].map((paid, i) => ({ seat: i + 1, action: i ? "call" : "all_in", paid }));
  hand.distribution = {
    pots: [
      { amount: 792, eligible: [1, 2, 3, 4], awards: [{ seat: 3, amount: 792, player_id: "secret-id" }] },
      { amount: 3, eligible: [1, 2, 4], awards: [{ seat: 1, amount: 2, odd: true }, { seat: 2, amount: 1 }] },
      { amount: 2, eligible: [1, 4], awards: [{ seat: 1, amount: 2 }], cards: ["secret-card"] },
    ],
    refunds: [{ seat: 1, amount: 3, nickname: "secret-nick" }],
    notes: "secret-note",
  };
  return v;
}

test("本机牌谱重开和离线回放只保留公开分配，平分零头只算一次，回退即清空", async () => {
  const { replayDocument } = await import("../web/table/replay-theater.mjs");
  const v = deepPots(), ui = await mount();
  ui.setPlayer(alice);
  ui.toggle(true);
  ui.observe(v);
  const saved = ui.store.data().hands[0];
  assert.deepEqual(saved.distribution.refunds, [{ seat: 1, amount: 3 }]);
  assert.deepEqual(saved.distribution.pots[1].awards, [{ seat: 1, amount: 2, odd: true }, { seat: 2, amount: 1 }]);
  assert.doesNotMatch(JSON.stringify(saved), /secret|nickname|player_id/);
  const html = await replayDocument(v.last_review, "holdem");
  assert.equal(html, await replayDocument(saved, "holdem"));
  assert.match(html, /"eligible":\[1,2,4\]/);
  assert.doesNotMatch(html, /secret|player_id|nickname/);
  const resumed = await mount(ui.store);
  resumed.setPlayer(alice);
  const section = resumed.find("pot-breakdown");
  assert.match(section.textContent, /投入 800 · 派奖 797 · 退回 3.*边池 1 · 3.*1 席分得 2（含零头 1）/);
  resumed.click("上一步");
  assert.ok(section.hidden);
  assert.equal(section.textContent, "");
  resumed.click("结算");
  assert.equal(section.hidden, false);
  assert.match(section.textContent, /1 席收回 3 筹码/);
});

test("分池、退款、资格、实得和投入有矛盾时保留牌谱，舍弃不可核对的明细", async () => {
  const { publicHand } = await import("../web/table/hand-library.mjs");
  for (const corrupt of [
    h => { h.omitted = 1; }, h => { delete h.opening; }, h => { delete h.distribution; },
    (_, d) => { d.pots[2].amount = 3; }, (_, d) => { d.pots[0].awards[0].seat = 4; },
    (_, d) => { d.pots[1].eligible = [2, 4]; }, (_, d) => { d.pots[2].eligible = [1, 3]; },
    (_, d) => { d.pots[0].eligible.push(4); }, (_, d) => { delete d.pots[1].awards[0].odd; },
    (_, d) => { d.pots[2].awards = [null]; }, (_, d) => { d.refunds[0].seat = 3; },
    (_, d) => { d.refunds = []; }, (_, d) => { d.refunds[0].amount = "3"; },
    h => { h.actions[2].action = "fold"; }, h => { h.actions[3].paid++; },
  ]) {
    const h = deepPots().last_review;
    corrupt(h, h.distribution);
    const safe = publicHand(h, "holdem");
    assert.ok(safe);
    assert.equal(safe.distribution, undefined, String(corrupt));
  }
});

test("本机牌谱默认不写，明确启用后只记录匿名公开步骤，重复投影和刷新不重计", async () => {
  const ui = await mount(), view = sample();
  assert.equal(ui.find("hand-library-save").disabled, true);
  ui.setPlayer(alice);
  assert.equal(ui.find("hand-library-save").checked, false);
  ui.observe(sample());
  assert.equal(ui.store.raw.size, 0);
  ui.toggle(true);
  ui.observe(view);
  ui.observe(structuredClone(view));
  const saved = ui.store.data();
  assert.equal(saved.hands.length, 1);
  assert.equal(saved.hands[0].mine, 3);
  assert.deepEqual(saved.hands[0].seats.map(s => [s.seat, s.net]), [[1, 3], [3, -3]]);
  assert.deepEqual(saved.hands[0].actions[0], { seat: 3, action: "call", paid: 1 });
  assert.doesNotMatch(JSON.stringify(saved), /TG-|secret|As|Qs|昵称|桌聊|助手设定|player_id|seat_id|profile_key/);
  const resumed = await mount(ui.store);
  resumed.setPlayer(alice);
  resumed.observe(view);
  assert.equal(resumed.store.data().hands.length, 1);
  assert.match(resumed.find("strong").textContent, /1 手 · 合计 -3/);
  assert.match(resumed.find("library-balances").textContent, /我 · 3 席.*220 → 217/);
  resumed.toggle(false);
  resumed.observe(sample(2));
  assert.equal(resumed.store.data().hands.length, 1);
});

test("勾选前已见的结算、暂停期间的结算及清空前的结算均不会在重新开启后补录", async () => {
  const store = storage();
  async function resume(view) {
    const ui = await mount(store);
    ui.setPlayer(alice);
    ui.observe(view);
    return ui;
  }
  const first = sample(1), second = sample(2), third = sample(3);
  let ui = await resume(first);
  ui.observe(sample(9, "holdem", bob));
  assert.equal(store.raw.size, 0);
  ui.toggle(true);
  const id = first.last_review.hand_id.slice(7);
  const { capture, ...record } = store.data();
  assert.match(capture, /^[0-9a-f]{32}$/);
  assert.deepEqual(record, { enabled: true, cursor: id, excluded: [id], hands: [] });
  ui = await resume(first);
  assert.deepEqual(store.data().hands, []);
  ui.observe(second);
  ui.toggle(false);
  const before = store.data();
  ui.observe(third);
  assert.deepEqual(store.data(), before);
  ui.toggle(true);
  ui = await resume(third);
  assert.deepEqual(store.data().hands.map(h => h.number), [2]);
  ui.win.allows = true;
  await ui.click("清空牌谱");
  assert.equal(store.raw.size, 0);
  ui.toggle(true);
  ui = await resume(third);
  assert.deepEqual(store.data().hands, []);
  const fourth = sample(4);
  ui.observe(fourth);
  assert.deepEqual(store.data().hands.map(h => h.number), [4]);
  ui.win.allows = true;
  await ui.click("删除本手");
  ui.toggle(false);
  ui.toggle(true);
  ui = await resume(fourth);
  assert.deepEqual(store.data().hands, []);
  ui.observe(sample(5));
  assert.deepEqual(store.data().hands.map(h => h.number), [5]);
});

test("未读到玩家身份时明确提示失败，切换身份后清除提示与旧玩家回放", async () => {
  const ui = await mount();
  const message = "玩家资料读取失败，请重新载入后再试。";
  ui.setPlayer(null, message);
  assert.equal(ui.find("library-status").textContent, message);
  assert.equal(ui.find("hand-library-save").disabled, true);
  ui.observe(sample());
  assert.equal(ui.store.raw.size, 0);
  ui.setPlayer(alice);
  ui.toggle(true);
  ui.observe(sample());
  ui.setPlayer(null, message);
  assert.equal(ui.find("library-status").textContent, message);
  assert.equal(ui.find("library-list").children.length, 0);
  assert.equal(ui.find("library-balances").textContent, "");
  ui.setPlayer(null);
  assert.match(ui.find("library-status").textContent, /正在读取/);
  ui.setPlayer(bob);
  assert.doesNotMatch(ui.find("library-status").textContent, /读取失败/);
  assert.equal(ui.find("hand-library-save").checked, false);
  assert.equal(ui.store.raw.size, 1);
});

test("两个标签写入时在同一把玩家锁中合并，删除、清空、撤销或切换身份后不写回旧档案", async () => {
  const store = storage(), a = await mount(store), b = await mount(store);
  const queue = [];
  const locks = {
    request(key, fn) {
      assert.equal(key, "tokengold.hand-library.v1." + alice);
      return new Promise(resolve => queue.push(() => { fn(); resolve(); }));
    },
  };
  for (const tab of [a, b]) {
    tab.win.navigator = { locks };
    tab.win.allows = true;
    tab.setPlayer(alice);
  }
  function flush() { while (queue.length) queue.shift()(); }
  a.observe(sample(1));
  assert.equal(queue.length, 0);
  a.toggle(true);
  flush();
  b.refresh();
  a.observe(sample(2));
  b.observe(sample(3));
  assert.equal(queue.length, 2);
  flush();
  assert.deepEqual(store.data().hands.map(h => h.number), [3, 2]);
  await a.click("删除本手");
  b.observe(sample(4));
  flush();
  assert.deepEqual(store.data().hands.map(h => h.number), [4, 3]);
  a.toggle(false);
  b.observe(sample(5));
  flush();
  assert.equal(store.data().enabled, false);
  assert.deepEqual(store.data().hands.map(h => h.number), [4, 3]);
  a.toggle(true);
  flush();
  b.refresh();
  b.observe(sample(6));
  b.setPlayer(bob);
  b.setPlayer(alice);
  flush();
  assert.deepEqual(store.data().hands.map(h => h.number), [4, 3]);
  await a.click("清空牌谱");
  b.observe(sample(7));
  flush();
  assert.equal(store.raw.size, 0);
  assert.equal(b.find("hand-library-save").checked, false);
});

test("已删除的手和暂停时跳过的手不会在游标前移后被另一标签页重新保存", async () => {
  const store = storage(), a = await mount(store), b = await mount(store);
  const one = sample(1), two = sample(2), three = sample(3), four = sample(4);
  a.setPlayer(alice);
  a.toggle(true);
  b.setPlayer(alice);
  a.observe(one);
  a.win.allows = true;
  await a.click("删除本手");
  a.observe(two);
  b.observe(one);
  assert.deepEqual(store.data().hands.map(h => h.number), [2]);
  a.toggle(false);
  const paused = store.data();
  a.observe(three);
  a.observe(four);
  assert.deepEqual(store.data(), paused);
  a.toggle(true);
  a.observe(sample(5));
  b.refresh();
  const before = store.data();
  for (const stale of [three, one, four]) b.observe(stale);
  assert.deepEqual(store.data(), before);
  const current = sample(6);
  current.review_window = { reviews: [one.last_review, three.last_review, sample(7).last_review] };
  b.observe(current);
  assert.deepEqual(store.data().hands.map(h => h.number), [6, 5, 2]);
  assert.doesNotMatch(JSON.stringify(store.data()), /secret|昵称|player_id|seat_id|profile_key|review_window/);
});

test("另一页面关停采集，锁内才发现已暂停时也记住这手的跳过标识", async () => {
  const store = storage(), a = await mount(store), b = await mount(store);
  a.setPlayer(alice);
  a.toggle(true);
  b.setPlayer(alice);
  a.toggle(false);
  const paused = store.data(), old = sample(1);
  b.observe(old);
  b.observe(sample(2));
  assert.deepEqual(store.data(), paused);
  b.toggle(true);
  b.observe(sample(3));
  a.refresh();
  a.observe(old);
  assert.deepEqual(store.data().hands.map(h => h.number), [3]);
});

test("重新开启后，旧授权下等待玩家锁的写入不能穿过暂停或清空", async () => {
  for (const clear of [false, true]) {
    const store = storage(), a = await mount(store), b = await mount(store), pending = [];
    a.setPlayer(alice);
    a.toggle(true);
    b.setPlayer(alice);
    const initial = store.data().capture;
    // 暂存旧的操作，模拟等锁期间另一标签已完成一次授权切换。
    b.win.navigator = { locks: { request: (_, fn) => new Promise(resolve => pending.push(() => { fn(); resolve(); })) } };
    const old = sample(1);
    b.observe(old);
    assert.equal(pending.length, 1);
    if (clear) {
      a.win.allows = true;
      await a.click("清空牌谱");
      assert.equal(store.raw.size, 0);
    } else a.toggle(false);
    a.toggle(true);
    assert.notEqual(store.data().capture, initial);
    a.observe(sample(2));
    const enabled = store.data();
    b.refresh();
    pending.shift()();
    assert.deepEqual(store.data(), enabled);
    b.observe(sample(3));
    assert.equal(pending.length, 1);
    pending.shift()();
    assert.deepEqual(store.data().hands.map(h => h.number), [3, 2]);
    b.observe(old);
    while (pending.length) pending.shift()();
    assert.deepEqual(store.data().hands.map(h => h.number), [3, 2]);
  }
});

test("旧版游标缺少对应牌谱时仍防补录，跳过名单有界且无效数据不会覆盖原件", async () => {
  const store = storage(), ui = await mount(store), key = "tokengold.hand-library.v1." + alice;
  const old = sample(1), id = old.last_review.hand_id.slice(7);
  store.setItem(key, JSON.stringify({ enabled: true, cursor: id, hands: [] }));
  ui.setPlayer(alice);
  ui.observe(sample(2));
  ui.observe(old);
  assert.deepEqual(store.data().hands.map(h => h.number), [2]);
  ui.toggle(false);
  for (let i = 3; i < 60; i++) ui.observe(sample(i));
  ui.toggle(true);
  const good = store.data();
  assert.equal(good.excluded.length, 50);
  for (const bad of [{ capture: "secret" }, { excluded: ["secret"] }, { excluded: [...good.excluded, id] }]) {
    const raw = JSON.stringify({ ...good, ...bad });
    store.setItem(key, raw);
    ui.refresh();
    assert.equal(ui.find("hand-library-save").disabled, true);
    ui.observe(sample(61));
    assert.equal(store.getItem(key), raw);
  }
});

test("旁观、冒用、未知动作、非公开牌与错误账本均不能进入记录", async () => {
  const { extractPublicHand } = await import("../web/table/hand-library.mjs");
  for (const change of [
    v => v.seats[0].player_id = bob, v => v.seats[0].is_viewer = false, v => v.seats[0].seat_index = 1,
    v => v.last_review.seats[1].seat_id = "other", v => v.last_review.seats[1].seat = 1,
    v => v.last_review.seats[1].net = 3, v => v.last_review.seats[1].start++,
    v => v.last_review.hand_id = "hand-1-private-key", v => v.last_review.board = ["Ah", "Kd"],
    v => v.last_review.board = ["Qd", "Qd", "Qd"], v => v.last_review.actions[0].action = "昵称",
    v => v.last_review.actions[0].paid = "密钥", v => v.last_review.actions[1].street = "toString",
    v => v.last_review.actions[2].seat = 2, v => v.last_review.actions = Array(129).fill(v.last_review.actions[0]),
    v => v.room.game_id = "future", v => v.room.game_id = "zhajinhua",
  ]) {
    const view = sample();
    change(view);
    assert.equal(extractPublicHand(view, alice), null);
  }
});

test("不同游戏和同手号独立记录，回放逐街揭示公共牌，切换玩家立即清空原视图", async () => {
  const ui = await mount();
  ui.setPlayer(alice);
  ui.toggle(true);
  ui.observe(sample());
  ui.observe(sample(1, "zhajinhua"));
  assert.equal(ui.store.data().hands.length, 2);
  assert.match(ui.find("strong").textContent, /2 手 · 合计 -6/);
  ui.filter("holdem");
  assert.equal(ui.find("library-list").children.length, 1);
  ui.click("开局");
  assert.equal(ui.find("library-balances").hidden, true);
  assert.equal(ui.find("library-board").textContent, "尚无公共牌");
  ui.click("下一步");
  assert.match(ui.find("library-current").textContent, /跟注 1/);
  ui.click("下一步");
  assert.equal(ui.find("library-board").textContent, "A♥10♠2♦");
  ui.click("下一步");
  assert.match(ui.find("library-current").textContent, /过牌（自动）/);
  ui.click("结算");
  assert.equal(ui.find("library-board").textContent, "A♥10♠2♦7♣");
  assert.equal(ui.find("library-balances").hidden, false);
  ui.filter("zhajinhua");
  assert.equal(ui.find("library-board").hidden, true);
  ui.click("开局");
  ui.click("下一步");
  assert.match(ui.find("library-current").textContent, /加一档 2/);
  ui.click("下一步");
  assert.match(ui.find("library-current").textContent, /第 2 轮/);
  ui.setPlayer(bob);
  assert.equal(ui.find("library-list").children.length, 0);
  assert.equal(ui.find("library-balances").textContent, "");
  assert.equal(ui.find("hand-library-save").checked, false);
  ui.toggle(true);
  ui.observe(sample(5, "holdem", bob));
  assert.equal(ui.store.raw.size, 2);
  ui.setPlayer(null);
  assert.equal(ui.find("hand-library-save").disabled, true);
  assert.equal(ui.find("library-list").children.length, 0);
  ui.setPlayer(alice);
  assert.equal(ui.find("library-list").children.length, 2);
});

test("最近 50 手，单手与全部删除均可取消，刷新后不恢复已删记录，清空关闭记录", async () => {
  const ui = await mount(), newest = sample(52);
  ui.setPlayer(alice);
  ui.toggle(true);
  for (let i = 1; i < 52; i++) ui.observe(sample(i));
  ui.observe(newest);
  assert.equal(ui.store.data().hands.length, 50);
  assert.equal(ui.store.data().hands.at(-1).number, 3);
  ui.find("library-row").events.click();
  await ui.click("删除本手");
  assert.equal(ui.store.data().hands.length, 50);
  ui.win.allows = true;
  await ui.click("删除本手");
  assert.equal(ui.store.data().hands.length, 49);
  const reload = await mount(ui.store);
  reload.setPlayer(alice);
  reload.observe(newest);
  assert.equal(ui.store.data().hands.length, 49);
  await reload.click("清空牌谱");
  assert.equal(ui.store.data().hands.length, 49);
  reload.win.allows = true;
  await reload.click("清空牌谱");
  reload.observe(sample(53));
  assert.equal(ui.store.raw.size, 0);
  assert.equal(reload.find("hand-library-save").checked, false);
  assert.equal(reload.win.calls, 2);
});

test("清空获准后仍按玩家锁内实读核对，其他页新结算或更新的反馈必须保留", async () => {
  for (const action of ["清空牌谱","删除本手"]) {
    const a=await mount(), b=await mount(a.store), held=[];
    a.setPlayer(alice); a.toggle(true); a.observe(sample(1));
    b.setPlayer(alice);
    a.win.allows=true;
    a.win.navigator={locks:{request:(_,fn)=>new Promise(resolve=>held.push(()=>{ fn(); resolve(); }))}};
    await a.click(action);
    assert.equal(held.length,1);
    if(action==="清空牌谱") b.observe(sample(2,"zhajinhua"));
    else b.click("先算代价");
    const expected=a.store.data();
    held.shift()();
    assert.deepEqual(a.store.data(),expected);
    assert.match(a.find("library-status").textContent,/变化/);
  }
});
test("仅删除未改变的这手，保留等待期间新增的其他手", async () => {
  const a=await mount(), b=await mount(a.store), held=[];
  a.setPlayer(alice); a.toggle(true); a.observe(sample(1)); b.setPlayer(alice);
  a.win.allows=true;
  a.win.navigator={locks:{request:(_,fn)=>new Promise(resolve=>held.push(()=>{ fn(); resolve(); }))}};
  await a.click("删除本手");
  b.observe(sample(2));
  held.shift()();
  assert.deepEqual(a.store.data().hands.map(h=>h.number),[2]);
});
test("异步确认不跟随切换后的玩家或已变的当前手，提示不携带底牌和玩家标识", async () => {
  for(const kind of ["owner","target","capture","whole"]) {
    let resolve, question, unchanged;
    const a=await mount(storage(),{ask:(info,check)=>{question=info; unchanged=check; return new Promise(done=>{resolve=done;});}});
    a.setPlayer(alice); a.toggle(true); a.observe(sample(1)); a.observe(sample(2,"zhajinhua"));
    const pending=a.click(kind==="owner"||kind==="whole"?"清空牌谱":"删除本手");
    assert.ok(question?.danger);
    assert.match(question.detail,kind==="owner"||kind==="whole"?/共 2 手/:/德州.*第 1 手/);
    if(kind==="target")assert.match(question.detail,/反馈/);
    assert.ok(unchanged());
    assert.doesNotMatch(JSON.stringify(question),/secret|TG-|As|Qs|玩家昵称/);
    if(kind==="owner"){a.setPlayer(bob);a.setPlayer(alice);}
    if(kind==="target")a.filter("zhajinhua");
    if(kind==="capture"){a.toggle(false);a.toggle(true);}
    if(kind==="whole")a.observe(sample(3));
    assert.equal(unchanged(),false);
    const expected=a.store.data();
    resolve(true); await pending;
    assert.deepEqual(a.store.data(),expected);
  }
});
test("损坏的原文可清除，等锁期间被替换或拒绝读取时不能删",async()=>{
  for(const kind of ["unchanged","repair","blocked"]) {
    const a=await mount(), key="tokengold.hand-library.v1."+alice, queue=[];
    a.store.setItem(key,"{");
    a.setPlayer(alice);a.win.allows=true;
    a.win.navigator={locks:{request:(_,fn)=>new Promise(resolve=>queue.push(()=>{fn();resolve();}))}};
    await a.click("清空牌谱");
    if(kind==="repair")a.store.setItem(key,"[");
    if(kind==="blocked")a.store.getItem=()=>{throw new Error("not available");};
    queue.shift()();
    if(kind==="unchanged")assert.equal(a.store.raw.size,0);
    else assert.equal(a.store.raw.get(key),kind==="repair"?"[":"{");
  }
});

test("拒绝存储、损坏记录、超额写入及其他标签撤销不阻断牌桌或覆写记录", async () => {
  const store = storage(), ui = await mount(store);
  const blocked = () => { throw new Error("unavailable"); };
  Object.defineProperty(ui.win, "localStorage", { get: blocked });
  ui.setPlayer(alice);
  assert.equal(ui.find("hand-library-save").disabled, true);
  ui.observe(sample());
  assert.match(ui.find("library-status").textContent, /无法读取/);
  const local = await mount(store);
  local.setPlayer(alice);
  local.toggle(true);
  local.observe(sample());
  const key = [...store.raw.keys()][0];
  const saved = store.getItem(key);
  store.setItem(key, "{");
  local.refresh();
  local.observe(sample(2));
  assert.equal(store.getItem(key), "{");
  store.setItem(key, saved);
  local.refresh();
  store.setItem(key, JSON.stringify({ ...store.data(), enabled: false }));
  local.observe(sample(3));
  assert.equal(store.data().hands.length, 1);
  local.toggle(true);
  store.setItem = blocked;
  local.observe(sample(4));
  assert.equal(store.data().hands.length, 1);
  assert.match(local.find("library-status").textContent, /保存失败/);
  store.removeItem = blocked;
  local.win.allows = true;
  await local.click("清空牌谱");
  assert.equal(store.data().hands.length, 1);
  assert.match(local.find("library-status").textContent, /清空失败/);
});

test("两个权威引擎的真实结算与手牌投影可在本地匿名回放，摊牌后不保留底牌", async t => {
  const { TableOrchestrator } = require("../src/authority/table-orchestrator.cjs");
  const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
  const { build } = require("../src/host/table-view-model.cjs");
  const { actionBinding } = require("../test-support/action-binding.cjs");
  const { confirmAllSeats } = require("../test-support/public-scope.cjs");
  const { standardDeck } = require("../src/game/playing-cards.cjs");
  const ui = await mount();
  ui.setPlayer(alice);
  ui.toggle(true);
  for (const gameId of ["holdem", "zhajinhua"]) {
    let now = 1000;
    const table = new TableOrchestrator({ gameId, walletFile: ":memory:", deckFactory: standardDeck, now: () => now });
    t.after(() => table.rooms.playerWallet.close());
    const room = table.createRoom({ hostPlayerId: alice, tableRulesVersion: table.game.rules_version });
    const peer = table.joinRoom({ playerId: bob, inviteCode: room.invite.invite_code });
    const seats = [room.seat.seat_id, peer.seat.seat_id];
    confirmAllSeats(table, seats);
    for (const seatId of seats) {
      table.rooms.markConnected({ seatId, connectionId: "c-" + seatId });
      table.setSeatAiMode({ seatId, mode: "OFF" });
      table.setReady({ seatId, ready: true });
    }
    table.evaluateStart();
    now += TABLE_LIFECYCLE_V1.readyCountdownMs;
    table.startHand();
    const actions = gameId === "holdem" ? ["call", ...Array(7).fill("check")] : ["look", "call", "compare"];
    for (const type of actions) {
      const playerId = table.hand.seats[table.hand.actorIndex].id;
      table.act({ playerId, type, ...actionBinding(table),
        ...(type === "compare" && { targetPlayerId: playerId === alice ? bob : alice }) });
    }
    const { room: roomState, public_hand: publicHand, last_review } = table.projection();
    const view = build({ roomState, publicHand, privateHand: table.seatHandView(seats[0]), viewerSeatId: seats[0] });
    ui.observe({ ...view, last_review });
    const hand = ui.store.data().hands[0];
    assert.equal(hand?.game, gameId);
    assert.equal(hand.mine, 1);
    assert.deepEqual(hand.board, last_review.board);
    assert.deepEqual(hand.actions.filter(a => a.action).map(a => a.action), actions);
    for (const id of [alice, bob, ...seats]) assert.equal(JSON.stringify(hand).includes(id), false);
    assert.equal(JSON.stringify(hand).includes("hole_cards"), false);
  }
  assert.equal(ui.store.data().hands.length, 2);
});

