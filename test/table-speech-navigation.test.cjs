"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const table = path.resolve(__dirname, "../web/table");
const source = fs.readFileSync(path.join(table, "table.js"), "utf8");

// 执行牌桌本身的气泡、时间线和事件处理函数。布局、点击和键盘交给四席浏览器验收。
function page() {
  const document = { activeElement: null, hidden: false, createElement: type => new Element(type) };
  class Element {
    constructor(type) {
      this.tag = type;
      this.dataset = {};
      this.children = [];
      this.style = { setProperty() {} };
      this.isConnected = true;
    }
    append(...nodes) {
      for (const node of nodes) node.parentElement = this;
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      for (const node of this.children) node.parentElement = null;
      this.children = [];
      this.append(...nodes);
    }
    insertBefore(node, before) {
      if (node.parentElement) node.remove();
      node.parentElement = this;
      node.isConnected = true;
      this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
    }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
      this.parentElement = null;
      this.isConnected = false;
    }
    get lastElementChild() { return this.children.at(-1) ?? null; }
    contains(node) {
      for (; node; node = node.parentElement) if (node === this) return true;
      return false;
    }
    getBoundingClientRect() {
      const bottom = list.top + list.clientHeight - (this === list ? 0 : 18);
      return { top: this === list ? list.top : bottom - 55, bottom, left: 10, right: 300 };
    }
    addEventListener(name, fn) { this[name] = fn; }
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    focus(opts) { assert.equal(opts.preventScroll, true); document.activeElement = this; }
    scrollIntoView(opts) { this.alignment = opts.block; }
    child(name) { return this.children.find(node => node.className === name); }
    querySelector(selector) { return this.child(selector.slice(1)); }
  }
  const ids = Object.fromEntries(["timeline", "timeline-title", "new-messages", "open-table-chat", "chat-unread",
    "my-questions", "my-questions-panel",
    "question-feedback", "question-summary", "question-hint",
    "missed-ai", "missed-ai-count", "missed-ai-open", "missed-ai-dismiss", "nav-game",
    "speech-review", "speech-review-origin", "speech-review-state", "speech-review-return", "actions", "board",
    "say-form", "say-text", "table-main", "raise-amount", "chat-reply", "chat-direct", "chat-general"]
    .map(id => [id, new Element(id)]));
  ids["speech-review"].hidden = true;
  ids["my-questions-panel"].hidden = true;
  const list = Object.assign(ids.timeline, { top: 100, clientHeight: 160, scrollHeight: 460 });
  let offset = 300;
  Object.defineProperty(list, "scrollTop", {
    get: () => offset, set: value => { offset = Math.max(0, Math.min(value, list.scrollHeight - list.clientHeight)); }
  });
  const window = Object.assign(new Element("window"), { innerHeight: 580,
    visualViewport: Object.assign(new Element("viewport"), { height: 580, offsetTop: 0 }) });
  document.elementFromPoint = (_, y) => {
    const rect = list.lastElementChild?.getBoundingClientRect();
    return rect && y >= rect.top && y <= rect.bottom ? list.lastElementChild : list;
  };
  const seats = [1, 3].map(seat_index => ({
    seat_id: "seat-" + seat_index, seat_index, locally_hidden: {}, player_identity: { nickname: "小蓝" }
  }));
  const messages = [0, 1, 1].map((index, i) => ({
    sequence: 20 + i, text: "同一句话".repeat(30), seat_id: seats[index].seat_id, seat_index: seats[index].seat_index,
    speaker_type: i === 2 ? "SEAT_AI" : "PLAYER", hand_index: 1, age_ms: 30, hidden: false,
    ...(i === 2 && { ai_identity: { name: "小蓝", avatar: "小蓝" }, late: true, based_on_street: "flop" })
  }));
  for (const seat of seats) seat.recent_speech = messages.filter(m => m.seat_id === seat.seat_id);
  const view = { room: { room_id: "table-1" }, viewer_seat_id: "viewer", seats, messages,
    action_panel: { max_text_graphemes: 140 } };
  const actions = [];
  const context = vm.createContext({
    selectWorkspace(name) { context.state.workspace = name; ids["table-main"].hidden = name !== "game"; },
    document, window, el: id => ids[id], state: { view, sessionToken: "test" }, followingLatest: true, updateCounter() {},
    TokenGoldCompanion: require("../src/shared/companion-presets.js"),
    play: require("../web/table/table-experience.js"),
    ResizeObserver: class { constructor(fn) { this.fn = fn; } observe(node) { node.resize = this.fn; } },
    seatDeparture: null, seatLinkChange: null, AbortSignal, refresh() {},
    act(command, data) { actions.push([command, { ...data }]); },
    playerName: seat => seat.player_identity.nickname, graphemeLength: text => [...text].length,
    tag: (textContent, className) => ({ textContent, className, dataset: {} })
  });
  vm.runInContext(source.slice(source.indexOf("const pendingVisibility ="), source.indexOf("function hideButton(")), context);
  for (const name of ["latestSpeech", "publicAiName", "aiRow", "updateAiStatus", "jumpToSpeech", "seatBubbleNode", "bubbleNode",
    "focusSpeechRow", "showMissedAi", "speechInSight", "openMissedAi",
    "showMyQuestions", "syncMyQuestions", "openMyQuestion", "showQuestionFeedback",
    "openSpeechReview", "clearSpeechReview", "syncSpeechReview", "validReviewRow", "focusTableActions",
    "speechForRenderKey", "showChatUnread", "openUnreadReply", "timelineAtEnd", "syncChatRead", "syncQuestionProgress", "renderTimeline",
    "renderSeats", "appendRestoreControls", "hideButton"]) {
    const fn = source.match(new RegExp("^function " + name + "\\([\\s\\S]*?^}", "m"))?.[0];
    assert.ok(fn, "缺少实际函数 " + name);
    vm.runInContext(fn, context);
  }
  vm.runInContext(source.slice(source.indexOf('el("new-messages").addEventListener'),
    source.indexOf('el("toggle-room-details").addEventListener')), context);
  const render = () => context.renderTimeline(view);
  const bubble = seat => context.seatBubbleNode(context.latestSpeech(seat), seat);
  render();
  return { ids, context, document, window, view, seats, list, render, bubble, actions };
}

function unseen() {
  const p = page();
  const { view, context, render, list } = p;
  const [a,b,ai] = view.messages;
  const question = { ...a, player_id:"one", text:context.TokenGoldCompanion.questions[0].text };
  view.room.hand_index = 1;
  view.viewer_seat_id = a.seat_id;
  view.messages = [question,b];
  render();
  list.top = 850;
  view.messages = [{...question, reply_sequence:23},b,
    {...ai,seat_id:a.seat_id,player_id:"one",sequence:23,question_sequence:question.sequence},
    {...b,sequence:24}];
  render();
  return p;
}

function questionPage() {
  const p = unseen();
  const {view,ids,render} = p;
  const [mine, other, reply] = view.messages;
  const me = view.seats[0];
  me.player_id = "one";
  view.hand = {status:"active"};
  view.messages = [
    mine,
    {...other, text:mine.text, player_id:"two", reply_sequence:22},
    {...reply, seat_id:other.seat_id, player_id:"two", sequence:22, question_sequence:21},
    reply,
    {...mine, sequence:24, reply_sequence:undefined},
    {...reply, sequence:25, question_sequence:undefined}
  ].map(m => ({...m, channel:"TABLE_PUBLIC", at:m.sequence*100}));
  view.question_progress = [{sequence:24,state:"waiting"}];
  render();
  ids["say-text"].value = "没有发出的想法";
  const button = ids["my-questions"], panel = ids["my-questions-panel"];
  assert.equal(button.textContent,"我的问答 2");
  button.click();
  return {...p, button, panel};
}

test("本席桌面反馈按排队、评估、未回复显示，定位原话保留草稿且不干扰出牌", () => {
  const {ids,view,context:c,button,render,document,actions} = questionPage();
  const banner = ids["question-feedback"], title = ids["question-summary"], hint = ids["question-hint"];
  const preset = c.TokenGoldCompanion.questions;
  button.click();
  view.messages.push(...[1,3].map((n,i)=>({...view.messages[4],sequence:26+i,text:preset[n].text})));
  view.question_progress = [{sequence:24,state:"active"},{sequence:26,state:"replaced"},{sequence:27,state:"waiting"}];
  render();
  assert.equal(banner.hidden,false);
  assert.equal(banner.dataset.phase,"waiting");
  assert.equal(banner.dataset.sequence,"27");
  assert.match(title.textContent,/来点吐槽.*等待评估/);
  assert.match(hint.textContent,/看局势.*评估中.*算代价.*已被替换/);
  banner.click();
  assert.equal(document.activeElement,c.state.timeline.rows.get(27));
  ids["speech-review-return"].click();
  assert.equal(document.activeElement,ids.actions);
  view.question_progress[0].state = "closed";
  view.question_progress[2].state = "active";
  c.renderTimeline(view,view);
  assert.equal(banner.dataset.phase,"active");
  assert.match(title.textContent,/来点吐槽.*评估中/);
  view.question_progress[2].state = "closed";
  banner.click();
  assert.equal(document.activeElement,ids.actions,"旧按钮未确认进度变化");
  c.renderTimeline(view,view);
  assert.equal(document.activeElement,ids.actions);
  assert.match(title.textContent,/来点吐槽.*未公开回复/);
  assert.doesNotMatch(title.textContent + hint.textContent,/沉默|超时|失败|拒绝/);
  assert.equal(ids["say-text"].value,"没有发出的想法");
  assert.deepEqual(actions,[]);
  view.hand.status = "complete";
  c.renderTimeline(view,view);
  assert.equal(banner.hidden,true);
  assert.equal(banner.dataset.sequence,undefined);
  assert.equal(title.textContent + hint.textContent,"");
});

test("问题反馈仅限本手。新问题已答后不复活旧进度，断网与旧投影不能误跳", () => {
  const {ids,context:c,view,render,button,document} = questionPage();
  const banner = ids["question-feedback"];
  button.click();
  c.state.disconnected = true;
  banner.click();
  assert.equal(document.activeElement,null);
  c.state.disconnected = false;
  view.question_progress = [{sequence:24,state:"closed"}];
  c.renderTimeline(view,view);
  assert.equal(banner.dataset.phase,"closed");
  view.messages.push({...view.messages[0],sequence:26,reply_sequence:27},{...view.messages[3],sequence:27,question_sequence:26});
  render();
  assert.equal(banner.hidden,true);
  assert.equal(ids["question-hint"].textContent,"");
  assert.equal(button.hidden,false);
  view.room.hand_index = 2;
  c.renderTimeline(view,view);
  assert.equal(banner.hidden,true);
  view.messages.push({...view.messages[4],sequence:28,hand_index:2});
  view.question_progress = [{sequence:28,state:"waiting"}];
  banner.click();
  assert.equal(document.activeElement,null);
  render();
  assert.equal(banner.dataset.sequence,"28");
  view.messages.at(-1).hidden = true;
  banner.click();
  assert.equal(document.activeElement,null);
  render();
  assert.equal(banner.hidden,true);
});

test("同桌同文只看本席有效提问，未答不猜，定位旧问和旧答只读目标", () => {
  const {panel,button,context:c,list,document,ids,actions} = questionPage();
  assert.deepEqual(panel.children.map(row => row.dataset.sequence), ["24","20"]);
  assert.equal(button["aria-expanded"],"true");
  const [pending, answered] = panel.children;
  assert.equal(pending.child("my-question-reply").disabled,true);
  assert.equal(pending.child("my-question-reply").textContent,"等待评估");
  assert.match(answered.children[0].textContent, /翻牌 · #20 · 等待 0.3 秒/);
  assert.match(answered.child("my-question-caution").textContent, /延迟/);
  assert.equal(list.inert,true);
  const chat = c.state.timeline;
  document.elementFromPoint = () => document.activeElement?.child("bubble-text") ?? list.lastElementChild;
  list.top = 30;
  chat.unread = new Set([22,23,25]);
  chat.missed = new Map([[23,"seat-1"],[25,"seat-1"]]);
  c.followingLatest = true;
  c.syncChatRead();
  assert.deepEqual([...chat.unread],[22,23,25]);
  answered.child("my-question-ask").click();
  assert.equal(document.activeElement,chat.rows.get(20));
  assert.equal(list.inert,false);
  assert.equal(panel.hidden,true);
  assert.match(ids["speech-review-origin"].textContent,/我的提问/);
  assert.deepEqual([...chat.unread],[22,23,25]);
  button.click();
  panel.children[1].child("my-question-reply").click();
  assert.equal(document.activeElement,chat.rows.get(23));
  assert.deepEqual([...chat.unread],[22,25]);
  assert.deepEqual([...chat.missed.keys()],[25]);
  ids["speech-review-return"].click();
  assert.equal(document.activeElement,ids.actions);
  assert.equal(ids["say-text"].value,"没有发出的想法");
  assert.deepEqual(actions,[]);
});

test("问答随进度与公开配对更新，不抢输入和列表焦点，换手只留完整问答", () => {
  const {panel,button,context:c,view,render,document,ids} = questionPage();
  const first = panel.children[0], ask = first.child("my-question-ask");
  ask.focus({preventScroll:true});
  for (const [state, text] of [["active","评估中"],["replaced","已换为新问题"],["closed","未公开回复"]]) {
    view.question_progress = [{sequence:24,state}];
    c.renderTimeline(view,view);
    assert.equal(first.child("my-question-reply").textContent,text);
    assert.equal(document.activeElement,ask);
  }
  view.messages[4].reply_sequence = 26;
  view.messages.push({...view.messages[3],sequence:26,question_sequence:24,text:"<b>原话</b>"});
  render();
  assert.equal(first,panel.children[0]);
  assert.equal(first.child("my-question-reply").disabled,false);
  assert.equal(first.child("my-question-reply").textContent,"AI  ·  <b>原话</b>");
  assert.equal(document.activeElement,ask);
  view.hand.status = "complete";
  c.renderTimeline(view,view);
  assert.match(first.child("my-question-caution").textContent,/已结束/);
  view.hand.status = "active";
  view.room.hand_index = 2;
  c.renderTimeline(view,view);
  assert.equal(panel.children.length,2);
  assert.match(first.child("my-question-caution").textContent,/仅供回顾/);
  first.child("my-question-ask").click();
  assert.match(ids["speech-review-state"].textContent,/已结束/);
  button.click();
  let prevented = false;
  panel.keydown({key:"Escape",preventDefault(){prevented=true;}});
  assert.ok(prevented && panel.hidden);
  assert.equal(document.activeElement,button);
  assert.equal(ids["say-text"].value,"没有发出的想法");
});

test("待答问题在阅读中收到回执，保持定位；仅进度问题换手立即撤下", () => {
  for (const answered of [false,true]) {
    const {panel,context:c,view,render,document,ids,button} = questionPage();
    panel.children[0].child("my-question-ask").click();
    assert.match(ids["speech-review-state"].textContent,/等待评估/);
    if (answered) {
      view.messages[4].reply_sequence = 26;
      view.messages.push({...view.messages[3],sequence:26,question_sequence:24});
      render();
      assert.equal(document.activeElement,c.state.timeline.rows.get(24));
      assert.match(ids["speech-review-state"].textContent,/已公开回复/);
    }
    view.room.hand_index++;
    c.renderTimeline(view,view);
    assert.equal(ids["speech-review"].hidden,!answered);
    assert.equal(button.textContent,answered ? "我的问答 2" : "我的问答 1");
  }
});

test("旧按钮不能穿透失联、核对、换桌换席和单边隐藏；清除失效预览", () => {
  for (const mode of ["offline","stale","checking","room","seat","hidden","unpaired","other","removed","oldButton"]) {
    const {view,panel,context:c,button,render,ids,document,actions} = questionPage();
    const old = panel.children[1].child("my-question-reply");
    if (mode === "offline") c.state.disconnected = true;
    if (mode === "stale") ids["table-main"].dataset.stale = "true";
    if (mode === "checking") c.state.checkingTurn = true;
    if (mode === "room") view.room.room_id = "other";
    if (mode === "seat") view.viewer_seat_id = "other";
    if (mode === "hidden") view.messages[3].hidden = true;
    if (mode === "unpaired") view.messages[0].reply_sequence = 25;
    if (mode === "other") view.seats[0].player_id = "other";
    if (mode === "removed") view.messages.splice(0,1);
    if (mode === "oldButton") { button.click(); button.click(); }
    old.click();
    assert.equal(document.activeElement,null,mode);
    assert.equal(c.state.timeline.review,null,mode);
    assert.equal(actions.length,0);
    render();
    if (["hidden","unpaired","removed"].includes(mode)) {
      assert.deepEqual(panel.children.map(row=>row.dataset.sequence),["24"]);
    }
    if (["seat","other","room"].includes(mode)) assert.ok(panel.hidden && !panel.children.length,mode);
  }
});

test("面板打开时新问靠前且保留未读，旧按钮不能跳到另一条已存在的回复", () => {
  const {context:c,view,render,document,ids,panel,list} = questionPage();
  const pending = panel.children[0].child("my-question-ask");
  const old = panel.children[1].child("my-question-reply");
  pending.focus({preventScroll:true});
  list.top = 50;
  view.messages.push({...view.messages[4],sequence:30},{...view.messages[3],sequence:31,question_sequence:undefined});
  view.question_progress.push({sequence:30,state:"active"});
  render();
  assert.deepEqual(panel.children.map(row => row.dataset.sequence),["30","24","20"]);
  assert.equal(document.activeElement,pending);
  assert.ok(c.state.timeline.unread.has(31));
  // 模拟新投影刚到、页面尚未刷新。旧回复仍在，另一条已显示在聊天里的同席发言变为目标。
  view.messages[0].reply_sequence = 25;
  delete view.messages[3].question_sequence;
  view.messages[5].question_sequence = 20;
  old.click();
  assert.equal(document.activeElement,pending);
  assert.equal(c.state.timeline.review,null);
  ids["new-messages"].click();
  assert.ok(!list.inert && panel.hidden);
  assert.equal(document.activeElement,list.lastElementChild);
  assert.equal(ids["say-text"].value,"没有发出的想法");
});

test("等待中只用本手公开预设提问且身份完整，不信同文、非公开或过期进度", () => {
  for (const override of [{hand_index:2},{player_id:"two"},{seat_id:"seat-3"},{channel:"PRIVATE"},{hidden:true},
    {text:"普通聊天"},{reply_sequence:999},{speaker_type:"SEAT_AI"}]) {
    const {view,context:c} = questionPage();
    Object.assign(view.messages[4],override);
    const index = c.play.myQuestions(view,new Map(view.messages.map(item=>[item.sequence,item])));
    assert.deepEqual([...index.keys()],[20]);
  }
  for (const hide of ["ai","player","seat"]) {
    const {view,render,panel,button} = questionPage();
    view.seats[0].locally_hidden[hide] = true;
    render();
    assert.equal(button.hidden,true);
    assert.ok(panel.hidden && !panel.children.length);
  }
});

test("聊天只在自己完整的回答上计时，提问时间改变时更新对应行，缺失时撤掉", () => {
  const {view, list, render} = unseen();
  view.seats[0].player_id = "one";
  view.messages = view.messages.map((m,i)=>({...m,channel:"TABLE_PUBLIC",at:1000 + 840*i}));
  const times = () => list.children.map(row=>row.child("bubble-head").child("reply-time")?.textContent);
  render();
  assert.deepEqual(times(), [undefined,undefined,"提问后 1.7 秒",undefined]);
  const answer = list.children[2];
  render();
  assert.equal(list.children[2],answer);
  view.messages[0] = {...view.messages[0],at:1580};
  render();
  assert.equal(times()[2],"提问后 1.1 秒");
  view.messages[0] = {...view.messages[0],hidden:true};
  render();
  assert.ok(times().every(v=>!v));
  view.messages[0] = {...view.messages[0],hidden:false};
  view.viewer_seat_id = view.seats[1].seat_id;
  render();
  assert.ok(times().every(v=>!v));
});

test("对局区提醒自己的新回答，点开只定位回复，后续未读与未发草稿保留", () => {
  const { ids,document,list,context } = unseen();
  const nav=ids["open-table-chat"], jump=ids["chat-reply"];
  assert.equal(ids["chat-unread"].textContent,"2");
  assert.equal(ids["chat-direct"].hidden,false);
  assert.equal(jump.hidden,false);
  assert.match(nav["aria-label"],/本手搭档回复.*2 条/);
  assert.equal(document.activeElement,null);
  ids["say-text"].value="还没写完";
  list.top=90;
  list.scrollTop=18;
  nav.click();
  assert.equal(document.activeElement,list.children[2]);
  assert.equal(ids["chat-unread"].textContent,"1");
  assert.equal(jump.hidden,true);
  assert.equal(ids["chat-general"].hidden,false);
  assert.equal(context.followingLatest,false);
  assert.equal(ids["say-text"].value,"还没写完");
  ids["new-messages"].click();
  assert.equal(ids["chat-unread"].hidden,true);
  assert.equal(context.followingLatest,true);
});

test("未读问题的主动跳转仅限本手本席。隐藏、断线、换手、换桌不借用原入口", () => {
  for (const key of ["viewer","hand","room","hidden","actor","stale","old","unpaired","source"]) {
    const { ids, view, context, document, render }=unseen();
    if (key==="stale") ids["table-main"].dataset.stale="true";
    if (key==="viewer") view.viewer_seat_id="other";
    if (key==="room") view.room.room_id="new";
    if (key==="hand") view.room.hand_index++;
    if (key==="source") view.messages[0].hidden=true;
    if (key==="hidden") view.messages[2].hidden=true;
    if (key==="actor") { view.messages[2].seat_id=view.messages[0].seat_id="other"; }
    if (key==="old") { view.messages[2].hand_index=view.messages[0].hand_index=3; }
    if (key==="unpaired") delete view.messages[0].reply_sequence;
    if (["actor","old","source","hidden","unpaired"].includes(key)) render();
    ids["chat-reply"].click();
    assert.equal(document.activeElement,null,key);
    if (key==="hand") context.renderTimeline(view,view); // 无聊天增量的换手
    if (key==="room" || key==="viewer") render();
    if (key!=="stale") assert.equal(ids["chat-reply"].hidden,true,key);
    if (key==="hand") assert.equal(ids["chat-unread"].textContent,"2");
  }
});

test("连接变化时只隐藏快捷入口，不抹掉已到的公开回复或未读数", () => {
  const {ids,context}=unseen();
  for(const stale of [true,false]) {
    ids["table-main"].dataset.stale=String(stale);
    context.showChatUnread(2);
    assert.equal(ids["chat-reply"].hidden,stale);
    assert.equal(ids["chat-unread"].textContent,"2");
    assert.equal(ids["chat-direct"].hidden,stale);
  }
});

test("未读总数不变时也切换搭档入口，回到末尾撤掉提示", () => {
  const { ids, view, list, render, document, context }=unseen();
  view.messages[0].hidden=true;
  render();
  assert.equal(ids["chat-unread"].textContent,"2");
  assert.equal(ids["chat-reply"].hidden,true);
  view.messages[0].hidden=false;
  render();
  assert.equal(ids["chat-reply"].hidden,false);
  list.top=60;
  ids["chat-reply"].click();
  assert.equal(document.activeElement,list.children[2]);
  assert.equal(context.state.timeline.unread.size,0);
  assert.equal(context.state.timeline.replies.length,0);
  assert.equal(ids["chat-reply"].hidden,true);
  assert.equal(ids["chat-direct"].hidden,true);
});

test("多句回复离开视窗后可逐句定位，不读掉仍在下方的其他消息",()=>{
  const {ids,document,view,list,render}=unseen();
  view.messages.push({...view.messages[0],sequence:25,reply_sequence:26},
    {...view.messages[2],sequence:26,question_sequence:25},{...view.messages[1],sequence:27});
  render();
  assert.equal(ids["chat-unread"].textContent,"4");
  list.scrollTop=10;
  for(const [seq,count] of [[26,"3"],[23,"2"]]){
    ids["chat-reply"].click();
    assert.equal(document.activeElement._seq,seq);
    assert.equal(ids["chat-unread"].textContent,count);
  }
  assert.equal(ids["chat-reply"].hidden,true);
  assert.equal(ids["new-messages"].hidden,false);
});

test("公开问答可双向定位，只连到原席同手那一次。读旧话、断线、换桌和隐藏不串线", () => {
  const { view, render, document, context, list, ids } = page();
  const text = context.TokenGoldCompanion.questions[1].text;
  const a = { ...view.messages[0], text, player_id: "same" };
  const b = { ...view.messages[1], text, player_id: "other", reply_sequence: 24 };
  const c = { ...b, hand_index: 2, sequence: 22, reply_sequence: undefined };
  const reply = { ...view.messages[2], sequence: 24, player_id: "other", question_sequence: 21 };
  view.messages = [a,b,c,reply];
  render();
  const [first, original, other, answer] = list.children;
  assert.equal(first._link, undefined);
  assert.equal(other._link, undefined);
  const forward = original.child("bubble-head").child("bubble-reference");
  const back = answer.child("bubble-reference");
  assert.equal(back["aria-controls"], "timeline");
  assert.ok(back.textContent.includes(text));
  assert.equal(forward.type, "button");
  back.click();
  assert.equal(document.activeElement, original);
  assert.equal(context.followingLatest, false);
  forward.click();
  assert.equal(document.activeElement, answer);
  assert.equal(context.followingLatest, true);
  ids["table-main"].dataset.stale = "true";
  back.click();
  assert.equal(document.activeElement, answer);
  ids["table-main"].dataset.stale = "false";
  for (const invalid of [{hidden:true}, {reply_sequence:23}, {seat_id:"changed"}, {player_id:"replace"},
    {hand_index:2}, {speaker_type:"SEAT_AI"}, {text:"普通聊天"}, {sequence: 25}]) {
    view.messages = [a, {...b, ...invalid}, c, reply];
    render();
    assert.ok(list.children.every(node => !node._link), JSON.stringify(invalid));
    assert.ok(!list.lastElementChild._key.includes(text));
  }
  view.messages = [b,reply];
  view.room.room_id = "next";
  render();
  back.click();
  assert.equal(document.activeElement, answer);
  // 旧房间的回复尚未淡出，与新房间共享序号和正文，也不能跳到新房间的问题。
  list.append(answer);
  back.click();
  assert.equal(document.activeElement, answer, "仍在列表的上一桌引用失效");
  answer.remove();
  view.messages = [b, {...reply, hidden:true}];
  render();
  assert.ok(list.children.every(row => !row._link));
  assert.ok(!list.lastElementChild._key.includes(text));
});

test("无新发言的心跳也更新本人提问状态，不重建原话、不影响对手和未读，换手清除", () => {
  const { view, context, list, render } = page();
  view.viewer_seat_id = view.messages[0].seat_id;
  view.messages[0].text = context.TokenGoldCompanion.questions[0].text;
  render();
  list.scrollTop = 12;
  list.scroll();
  const first = list.children[0];
  for (const [phase, label] of [["waiting","等待评估"],["active","评估中"],["replaced","已换为新问题"],
    ["closed","未公开回复"],["other",undefined]]) {
    const question_progress = view.messages.map(m => ({ sequence: m.sequence, state: phase }));
    context.renderTimeline({ ...view, question_progress },view);
    assert.equal(list.children[0],first);
    assert.equal(first.child("question-progress")?.textContent, label);
    assert.ok(list.children.slice(1).every(node => !node.child("question-progress")));
    assert.equal(context.state.timeline.unread.size,0);
    assert.equal(list.scrollTop,12);
  }
  context.renderTimeline({ ...view, question_progress: [{ sequence:20, state:"waiting" }] }, view);
  const old = first.child("question-progress");
  assert.ok(old);
  context.renderTimeline({ ...view, room:{ ...view.room, hand_index:2 } }, view);
  assert.equal(first.child("question-progress"),undefined);
});

test("心跳沿用同一份聊天时保留气泡和滚动，发言与提问控件仍重新计算", () => {
  const { view, context, list, ids } = page();
  const old = list.children[0];
  list.scrollTop = 80;
  let calls = 0;
  context.updateCounter = () => calls++;
  context.speechForRenderKey = () => { throw Error("重复处理聊天"); };
  context.renderTimeline({ ...view, action_panel: { max_text_graphemes: 32 } }, view);
  assert.equal(ids["say-text"].dataset.max, "32");
  assert.equal(calls, 1);
  assert.equal(list.children[0], old);
  assert.equal(list.scrollTop, 80);
});

test("即使消息数组沿用，换桌或换席不能继承上一席的未读与气泡节点", () => {
  for (const change of [{viewer_seat_id:"seat-1"}, {room:{room_id:"table-2"}}]) {
    const p = page();
    p.list.scrollTop = 12;
    p.list.scroll();
    p.view.messages.push({ ...p.view.messages[0], sequence: 23 });
    p.render();
    checkUnread(p, 1);
    const old = p.list.children[0];
    p.context.renderTimeline({...p.view,...change},p.view);
    checkUnread(p, 0);
    assert.notEqual(p.list.children[0],old);
  }
});

test("同名同文的两席和同席搭档按序号聚焦原话，仅显示一个 AI 徽标", () => {
  const { bubble, seats, list, document } = page();
  for (const [index, rowIndex, number] of [[0, 0, 2], [1, 2, 4]]) {
    const item = bubble(seats[index]), link = item.child("seat-speech-link");
    assert.equal(link.tag, "button");
    assert.equal(link.type, "button");
    assert.equal(link["aria-controls"], "timeline");
    assert.equal(item.child("seat-bubble-number").textContent, number + "席");
    assert.ok(link["aria-label"].includes("第 " + number + " 席"));
    const row = list.children[rowIndex];
    row.offsetHeight = index ? 200 : 84;
    link.click();
    assert.equal(document.activeElement, row);
    assert.equal(row.tabIndex, -1);
    assert.equal(row.alignment, index ? "start" : "center");
    assert.equal(row.child("bubble-head").child("bubble-seat").textContent, "第 " + number + " 席");
    assert.equal(row.child("bubble-text").textContent, "同一句话".repeat(30));
    assert.equal(item.children.filter(c => c.className === "ai-badge").length, index);
    if (index) assert.equal(item.child("late").textContent, "延迟 · 基于翻牌");
  }
  const css = fs.readFileSync(path.join(table, "table.css"), "utf8");
  assert.doesNotMatch(css, /\.seat-bubble\[data-speaker="SEAT_AI"\]::before\s*\{[^}]*content:\s*"AI/);
});

test("两处 AI 气泡只显示一条权威依据提示，同轮变化不冒充跨街，跨街和跨轮优先", () => {
  const { bubble, seats, list, view, render } = page();
  const message = view.messages[2];
  for (const [late, based_on_street, basis_change, label] of [
    [false, "flop", "wager", "下注已变"],
    [false, "flop", "action", "已有新动作"],
    [false, "flop", "settled", "基于结算前"],
    [true, "preflop", "wager", "延迟 · 基于翻牌前"],
    [true, "turn", "action", "延迟 · 基于转牌"],
    [true, "river", "settled", "延迟 · 基于河牌"],
    [true, "round_1", "action", "延迟 · 基于第 1 轮"],
    [true, "round_10", undefined, "延迟 · 基于第 10 轮"]
  ]) {
    Object.assign(message, { late, based_on_street, basis_change });
    render();
    const beside = bubble(seats[1]), row = list.children[2];
    for (const node of [beside, row]) assert.equal(node.dataset.late, String(late));
    assert.equal(beside.child("late").dataset.short, late ? "延迟" : basis_change === "settled" ? "结算" : "已变");
    const link = beside.child("seat-speech-link");
    assert.ok(link.title.includes(label));
    assert.ok(link["aria-label"].includes(label));
    for (const node of [beside, row.child("bubble-head")]) {
      assert.deepEqual(node.children.filter(c => c.className === "late").map(c => c.textContent), [label]);
    }
  }
});

test("多人桌短标签对应发言后的变化，跳转按钮保留完整时效", () => {
  const { seats, view, context } = page();
  for (const [after_publication, short, full] of [
    ["advanced", "已变", "发言后局势已变"], ["settled", "结算", "发言后已结算"]
  ]) {
    const entry = { ...view.messages[2], late: false, after_publication };
    const beside = context.seatBubbleNode(entry, seats[1]);
    assert.equal(beside.child("late").dataset.short, short);
    assert.equal(beside.child("late").textContent, full);
    assert.ok(beside.child("seat-speech-link")["aria-label"].includes(full));
    assert.equal(context.seatBubbleNode({ ...entry, hidden:true }, seats[1]).child("late"), undefined);
  }
});

test("隐藏发言和玩家无依据标签，未知标记不回显，未知跨街仅标延迟", () => {
  const { list, seats, view, render, context } = page();
  const base = view.messages[2];
  const check = (fields, expected) => {
    const message = { ...base, late: false, ...fields };
    view.messages[2] = message;
    render();
    const beside = context.seatBubbleNode(message, seats[1]);
    for (const node of [beside, list.children[2].child("bubble-head")]) {
      assert.equal(node.child("late")?.textContent, expected);
    }
  };
  for (const late of [false, true]) {
    check({ late, hidden: true, basis_change: "settled" });
    check({ late, speaker_type: "PLAYER", hidden: false, basis_change: "wager" });
  }
  for (const invalid of [undefined, "__proto__", "constructor", "非公开数据", "round_0", "round_11", ["wager"]]) {
    check({ speaker_type: "SEAT_AI", basis_change: invalid });
    check({ late: true, based_on_street: invalid, basis_change: "action" }, "延迟");
  }
});

test("本地隐藏、气泡已退出或切换、断线、找不到同席原话均不跳转", () => {
  for (const change of [
    ({ ids }) => { ids["table-main"].dataset.stale = "true"; },
    ({ seats }) => { seats[1].locally_hidden.seat = true; },
    ({ seats }) => { seats[1].recent_speech.length = 0; },
    ({ seats }) => { seats[1].recent_speech.pop(); },
    ({ seats }) => { seats[1].recent_speech.at(-1).hidden = true; },
    ({ list }) => { list.children.pop(); },
    ({ list }) => { list.children.at(-1).dataset.hidden = "true"; },
    ({ list }) => { list.children.at(-1).dataset.seatId = "other"; },
    (_, link) => { link.isConnected = false; }
  ]) {
    const p = page(), link = p.bubble(p.seats[1]).child("seat-speech-link");
    change(p, link);
    link.click();
    assert.equal(p.document.activeElement, null, String(change));
    assert.equal(p.context.followingLatest, true);
    assert.ok(p.list.children.every(row => !row.alignment));
  }
  const p = page();
  p.seats[0].recent_speech[0].hidden = true;
  assert.equal(p.bubble(p.seats[0]).child("seat-speech-link"), undefined);
});

test("定位后即便接近底部也不被新发言拉走，主动回最新后恢复跟随", () => {
  const { bubble, seats, list, ids, context, view, render, document } = page();
  ids["say-text"].value = "草稿";
  ids["raise-amount"].value = "24";
  bubble(seats[0]).child("seat-speech-link").click();
  const row = document.activeElement;
  list.scrollTop = 285;
  list.scroll();
  assert.equal(context.followingLatest, false);
  view.messages.push({ ...view.messages[0], sequence: 23 });
  render();
  assert.equal(list.scrollTop, 285);
  assert.equal(list.children[0], row);
  assert.equal(ids["new-messages"].hidden, false);
  assert.equal(ids["say-text"].value, "草稿");
  assert.equal(ids["raise-amount"].value, "24");
  document.activeElement = ids["new-messages"];
  ids["new-messages"].click();
  assert.equal(list.scrollTop, list.scrollHeight - list.clientHeight);
  assert.equal(context.followingLatest, true);
  assert.equal(ids["new-messages"].hidden, true);
  assert.equal(document.activeElement, list.lastElementChild);
});

function checkUnread(p, count) {
  const badge = p.ids["chat-unread"], button = p.ids["new-messages"];
  assert.equal(p.context.state.timeline.unread.size, count);
  assert.equal(badge.hidden, !count);
  assert.equal(badge.textContent, count ? String(count) : "");
  assert.equal(button.hidden, !count);
  assert.equal(button.textContent, count ? count + " 条新消息 ↓" : "新消息 ↓");
  assert.equal(p.ids["open-table-chat"]["aria-label"], count ? "牌桌对话，" + count + " 条未读消息" : "牌桌对话");
}

test("桌面失焦但仍可见时不自动已读，聚焦和看到末条后独立保留 AI 原话", () => {
  const p = page();
  const { view, document, render, ids, context } = p;
  document.hasFocus = ()=>false;
  view.messages.push({...view.messages[2],sequence:23},{...view.messages[1],sequence:24});
  render();
  checkUnread(p,2);
  document.hasFocus = ()=>true;
  context.state.checkingTurn = true;
  context.syncChatRead();
  checkUnread(p,2);
  context.state.checkingTurn = false;
  ids["table-main"].dataset.stale = "true";
  context.syncChatRead();
  checkUnread(p,2);
  ids["table-main"].dataset.stale = "false";
  context.syncChatRead();
  checkUnread(p,0);
  assert.equal(ids["missed-ai-count"].textContent,"1");
  assert.equal(ids["missed-ai"].hidden,false);
});

test("发言回看独立跟进换手和同步状态，复用同一批聊天也会撤掉旧说明", () => {
  const {view,context:c,document,list,render,ids,actions}=page();
  view.room.hand_index=1;
  view.hand={status:"active"};
  const ai=view.messages[2];
  ai.late=false;
  render();
  const row=list.lastElementChild;
  const open=row.child("bubble-head").child("speech-source");
  assert.equal(open.textContent,"翻牌");
  assert.equal(open.type,"button");
  open.click();
  assert.equal(document.activeElement,row);
  assert.equal(ids["speech-review"].hidden,false);
  assert.equal(ids["speech-review-origin"].textContent,"第 1 手 · 翻牌");
  assert.match(ids["speech-review-state"].textContent,/以当前牌面/);
  assert.equal(row.dataset.review,"true");
  assert.equal(c.followingLatest,false);
  assert.deepEqual(Object.keys(c.state.timeline.review).sort(),["hand","seat","sequence"]);
  view.room.hand_index=2;
  c.renderTimeline(view,view);
  assert.match(ids["speech-review-state"].textContent,/已结束/);
  assert.equal(list.lastElementChild,row);
  for (const stale of [true,false]) {
    ids["table-main"].dataset.stale=String(stale);
    c.renderTimeline(view,view);
    assert.equal(ids["speech-review-state"].textContent.includes("待确认"),stale);
  }
  list.scrollTop=5;
  list.scroll();
  ids["say-text"].value="还没发";
  view.messages.push({...view.messages[1],sequence:23});
  render();
  assert.equal(list.scrollTop,5);
  checkUnread({ids,context:c},1);
  ids["speech-review-return"].click();
  assert.equal(c.followingLatest,true);
  assert.equal(list.scrollTop,300);
  assert.equal(ids["speech-review"].hidden,true);
  assert.equal(row.dataset.review,undefined);
  assert.equal(ids["speech-review-origin"].textContent,"");
  assert.equal(ids["speech-review-state"].textContent,"");
  assert.equal(ids["say-text"].value,"还没发");
  assert.equal(document.activeElement,ids.actions);
  assert.deepEqual(actions,[]);
});

test("同手替换行延续回看焦点，仍在列表里的同号旧按钮也不能重开",()=>{
  const {view,ids,document,list,render}=page();
  view.room.hand_index=1;
  view.hand={status:"active"};
  const ai=view.messages[2];
  ai.late=false;
  render();
  const initialRow=list.lastElementChild;
  const button=initialRow.child("bubble-head").child("speech-source");
  button.click();
  ai.after_publication="advanced";
  render();
  assert.equal(document.activeElement,list.lastElementChild);
  assert.equal(list.lastElementChild.dataset.review,"true");
  assert.match(ids["speech-review-state"].textContent,/发言后局势已变/);
  document.activeElement=ids["say-text"];
  ai.after_publication="settled";
  view.hand.status="complete";
  render();
  assert.equal(document.activeElement,ids["say-text"]);
  assert.match(ids["speech-review-state"].textContent,/已结束/);
  ids["new-messages"].click();
  assert.equal(ids["speech-review"].hidden,true);
  button.click();
  assert.equal(ids["speech-review"].hidden,true,"脱落旧按钮不再有效");
  // 单独检验行映射。即使过渡期间同号旧节点尚留在列表中，也只接受当前映射的节点。
  list.append(initialRow);
  button.click();
  assert.equal(ids["speech-review"].hidden,true,"同号旧按钮不再有效");
});

test("来源席位和行上的席位不一致时，不能继续把原有说明挂到别人的话上",()=>{
  const {view,context:c,ids,list}=page();
  list.lastElementChild.child("bubble-head").child("speech-source").click();
  assert.ok(c.state.timeline.review);
  // DOM 尚未更换，独立核对投影和已定位节点，不能只看行标记。
  const other={...view.messages[2],seat_id:"seat-new"};
  c.state.view={...view,messages:[...view.messages.slice(0,2),other]};
  c.syncSpeechReview();
  assert.equal(c.state.timeline.review,null);
  assert.equal(ids["speech-review"].hidden,true);
});

test("隐藏、滚出、来源变化、换房和换席都清掉回看，聊天只引用当前可见 AI",()=>{
  for (const mode of ["hidden","drop","seat","hand","player","room","viewer"]) {
    const {view,ids,list,render,context:c}=page();
    const ai=view.messages[2];
    const button=list.lastElementChild.child("bubble-head").child("speech-source");
    assert.ok(!list.children[0].child("bubble-head").child("speech-source"));
    button.click();
    assert.ok(c.state.timeline.review);
    if (mode==="hidden") ai.hidden=true;
    if (mode==="drop") view.messages.pop();
    if (mode==="seat") ai.seat_id="seat-new";
    if (mode==="hand") ai.hand_index=9;
    if (mode==="player") ai.speaker_type="PLAYER";
    if (mode==="room") view.room.room_id="other";
    if (mode==="viewer") view.viewer_seat_id="other";
    render();
    assert.equal(ids["speech-review"].hidden,true,mode);
    assert.equal(c.state.timeline.review,null,mode);
    assert.equal(ids["speech-review-state"].textContent,"",mode);
    if (mode==="hidden") assert.equal(list.lastElementChild.child("bubble-head").child("speech-source"),undefined);
    button.click();
    assert.equal(ids["speech-review"].hidden,true);
  }
});

test("离开牌桌后的同文 AI 逐条定位，跨手保留、按实际席位核对，最新消息不覆盖旧话", () => {
  const {view, document, render, ids, context, list, actions} = page();
  context.selectWorkspace("studio");
  ids["say-text"].value="待发草稿";
  document.activeElement=ids["say-text"];
  const ai=view.messages[2];
  view.messages.push({...ai,seat_id:view.viewer_seat_id,sequence:23},{...ai,sequence:24},
    {...view.messages[0],sequence:25},{...ai,hidden:true,sequence:26});
  render();
  assert.equal(ids["missed-ai-count"].textContent,"2");
  assert.equal(document.activeElement,ids["say-text"]);
  view.room.hand_index=2;
  context.renderTimeline(view,view);
  assert.equal(ids["missed-ai-count"].textContent,"2");
  document.elementFromPoint=()=>ids["table-main"];
  ids["missed-ai-open"].click();
  assert.equal(ids["missed-ai-count"].textContent,"2","正文被挡不能吞回看");
  for (const [seq,left] of [[23,"1"],[24,""]]) {
    const row=context.state.timeline.rows.get(seq);
    document.elementFromPoint=()=>row.child("bubble-text");
    ids["missed-ai-open"].click();
    assert.equal(context.state.workspace,"game");
    assert.equal(document.activeElement,row);
    assert.ok(list.contains(row));
    assert.equal(ids["missed-ai-count"].textContent,left);
    assert.equal(row.alignment,"center");
    assert.equal(ids["say-text"].value,"待发草稿");
    assert.deepEqual(actions,[]);
  }
  assert.equal(ids["missed-ai"].hidden,true);
  view.messages.push({...ai,sequence:27});
  render();
  assert.equal(ids["missed-ai"].hidden,true,"人在桌前不多发回看");
});

test("只回看仍可见的本桌 AI。隐藏再恢复、滑出历史、换房换席不复活，略过不改历史", () => {
  for (const mode of ["seat","room","hidden","drop","skip"]) {
    const {view,document,render,ids,context,list,actions}=page();
    document.hidden=true;
    view.messages.push({...view.messages[2],sequence:23});
    render();
    document.hidden=false;
    assert.equal(ids["missed-ai-count"].textContent,"1");
    if(mode==="seat") view.viewer_seat_id="other";
    if(mode==="room") view.room.room_id="other";
    if(mode==="hidden") view.messages.at(-1).hidden=true;
    if(mode==="drop") view.messages.pop();
    if(mode==="skip") {
      const current=list.lastElementChild;
      ids["missed-ai-dismiss"].click();
      assert.equal(list.lastElementChild,current);
      assert.equal(context.state.timeline.unread.size,1);
      assert.deepEqual(actions,[]);
    }
    render();
    assert.equal(ids["missed-ai"].hidden,true,mode);
    document.hidden=true;
    if(mode==="hidden")view.messages.at(-1).hidden=false;
    render();
    assert.equal(ids["missed-ai"].hidden,true,mode);
  }
});

test("回看按钮不跳转到旧房、旧席、失效节点或待核对的牌桌，恢复后可正常使用",()=>{
  for(const mode of ["room","viewer","stale","checking","owner","row","hidden","removed","stopped","speaker","offline","leaving"]) {
    const {view,document,render,ids,context,list}=page();
    context.selectWorkspace("settings");
    view.messages.push({...view.messages[2],sequence:23});
    render();
    const row=list.lastElementChild;
    document.elementFromPoint=()=>row.child("bubble-text");
    if(mode==="room")view.room.room_id="other";
    if(mode==="viewer")view.viewer_seat_id="other";
    if(mode==="stale")ids["table-main"].dataset.stale="true";
    if(mode==="checking")context.state.checkingTurn=true;
    if(mode==="owner")row.dataset.seatId="other";
    if(mode==="row")row._seq=27;
    if(mode==="hidden")row.dataset.hidden="true";
    if(mode==="removed")row.remove();
    if(mode==="stopped")context.state.pollingStopped=true;
    if(mode==="speaker")row.dataset.speaker="PLAYER";
    if(mode==="offline")context.state.disconnected=true;
    if(mode==="leaving")context.seatDeparture={};
    ids["missed-ai-open"].click();
    assert.equal(context.state.workspace,"settings",mode);
    assert.equal(ids["missed-ai-count"].textContent,"1",mode);
  }
});

// 运行客户端真实轮询。在请求起点、切回、回执之间分别控制时序，不用延时猜测。
function delayedChat() {
  const p = page(), { context, view, ids } = p;
  const pending = [];
  Object.assign(view, {hand:null,action_panel:{is_actor:false,legal_actions:[]}});
  Object.assign(context.state, { workspace:"game", polling:null, pollAbort:null, lastSyncAt:null,
    pollRequests:new Map(), viewTimeoutMs:6000 });
  Object.assign(context, {
    AbortController, wakeControls:null, handSubmission:null, initialSeatBindingId:null, VIEW_TIMEOUT_MIN_MS:6000, VIEW_TIMEOUT_MAX_MS:10000,
    post(route) {
      assert.equal(route,"/api/view");
      return new Promise(resolve=>pending.push(resolve));
    },
    render:context.renderTimeline, renderWorkspace(){ ids["table-main"].hidden=context.state.workspace!=="game"; },
    profileLab:null, showChatTurn(){}, setConnState(){}, clearError(){}, maybeAutoConnectSeat(){},
    TERMINAL_SESSION_CODES:[], showError(node, error){ assert.equal(error.code,"invalid_table_view"); }
  });
  ids["conn-state"] = {dataset:{state:"connected"}};
  for (const name of ["refresh","syncVisibleTable","selectWorkspace"]) {
    const fn=source.match(new RegExp("^(?:async )?function "+name+"\\([\\s\\S]*?^}", "m"))[0];
    vm.runInContext(fn,context);
  }
  const answer = (extra=[])=>{
    const current=context.state.view;
    pending.shift()({view:{...current,messages:extra.length ? current.messages.concat(extra) : current.messages}});
  };
  return {...p,answer,pending};
}

test("切回后的第一张有效牌况补记迟到的 AI，后台旧请求和坏帧不能提前结束回看",async()=>{
  for (const origin of ["visibilitychange","focus","workspace","pageshow"]) {
    const {context:c,ids,view,answer,pending}=delayedChat();
    c.selectWorkspace("studio",false);
    const old=c.refresh();
    if(origin==="workspace") c.selectWorkspace("game",false);
    else {
      c.state.workspace="game";
      ids["table-main"].hidden=false;
      c.syncVisibleTable({type:origin,persisted:origin==="pageshow"});
    }
    answer();
    await old;
    const broken=c.refresh();
    pending.shift()({view:{}});
    await broken;
    const first=c.refresh();
    answer([{...view.messages[2],sequence:23},...Array.from({length:15},(_,i)=>({...view.messages[1],sequence:24+i}))]);
    await first;
    assert.equal(ids["missed-ai-count"].textContent,"1",origin);
    const normal=c.refresh();
    answer([{...view.messages[2],sequence:39}]);
    await normal;
    assert.deepEqual([...c.state.timeline.missed.keys()],[23]);
    assert.deepEqual(c.state.pollRequests.size,0);
  }
});

test("回桌核对没有聊天增量也结束补记，连续两次离开各核对一次",async()=>{
  const {context:c,ids,view,answer}=delayedChat();
  c.syncVisibleTable({type:"focus"});
  const first=c.refresh();
  c.syncVisibleTable({type:"visibilitychange"});
  answer();
  await first;
  const second=c.refresh();
  answer([{...view.messages[2],sequence:23}]);
  await second;
  assert.equal(ids["missed-ai-count"].textContent,"1");
  ids["missed-ai-dismiss"].click();
  c.syncVisibleTable({type:"focus"});
  const unchanged=c.refresh();
  answer();
  await unchanged;
  const normal=c.refresh();
  answer([{...view.messages[2],sequence:24}]);
  await normal;
  assert.equal(ids["missed-ai"].hidden,true);
});

test("从桌边点开错过的一条 AI 原话也只消除对应计数",()=>{
  const {view,document,ids,seats,context,bubble,render}=page();
  const newest={...view.messages[2],sequence:24};
  document.hidden=true;
  view.messages.push({...newest,sequence:23}, newest);
  seats[1].recent_speech.push(newest);
  render();
  document.hidden=false;
  const row=context.state.timeline.rows.get(24);
  document.elementFromPoint=()=>row.child("bubble-text");
  const link=bubble(seats[1]);
  context.jumpToSpeech(link,seats[1].seat_id,24);
  assert.equal(document.activeElement,row);
  assert.equal(ids["missed-ai-count"].textContent,"1");
  assert.deepEqual([...context.state.timeline.missed.keys()],[23]);
});

test("窄屏聊天在屏外或只露出标题时提醒，看到末条才清除，不干扰牌桌焦点", () => {
  const p = page();
  const { list, ids, view, render, window, document } = p;
  document.activeElement = ids["raise-amount"];
  list.top = 610;
  list.scrollHeight += 90;
  view.messages.push({ ...view.messages[0], sequence: 23 });
  render();
  checkUnread(p, 1);
  assert.equal(list.scrollTop, 300);
  list.top = 495;
  window.scroll({ target: document });
  checkUnread(p, 1);
  assert.equal(document.activeElement, ids["raise-amount"]);
  list.top = 170;
  ids["open-table-chat"].click();
  assert.equal(document.activeElement, ids["timeline-title"]);
  assert.equal(ids["say-form"].alignment, "end");
  assert.equal(list.scrollTop, 390);
  checkUnread(p, 0);
  view.messages.push({ ...view.messages[1], sequence: 24 });
  list.scrollHeight += 80;
  render();
  checkUnread(p, 0);
  assert.equal(list.scrollTop, 470);
});

test("看历史时切换设置再回来保留位置和未读，打开聊天也不直接越过旧话", () => {
  const p = page();
  const { list, ids, view, render, window } = p;
  list.scrollTop = 25;
  list.scroll();
  view.messages.push({ ...view.messages[0], sequence: 23 });
  render();
  checkUnread(p, 1);
  ids["table-main"].hidden = true;
  list.clientHeight = list.scrollHeight = 0;
  list.resize();
  list.scroll();
  view.messages.push({ ...view.messages[1], sequence: 24 });
  render();
  checkUnread(p, 2);
  ids["table-main"].hidden = false;
  list.clientHeight = 160;
  list.scrollHeight = 650;
  list.resize();
  window.scroll({ target: p.document });
  ids["open-table-chat"].click();
  assert.equal(list.scrollTop, 25);
  checkUnread(p, 2);
  ids["new-messages"].click();
  assert.equal(list.scrollTop, 490);
  checkUnread(p, 0);
});

test("后台、遮挡和软键盘裁切时不清未读，可见后无需新轮询也能回到最新", () => {
  const p = page();
  const { list, ids, view, render, window, document } = p;
  const hit = document.elementFromPoint;
  document.hidden = true;
  list.scrollHeight += 50;
  view.messages.push({ ...view.messages[1], sequence: 23 });
  render();
  window.visibilitychange();
  checkUnread(p, 1);
  assert.equal(list.scrollTop, 300);
  document.hidden = false;
  document.elementFromPoint = () => ids["table-main"];
  window.visibilitychange();
  checkUnread(p, 1);
  assert.equal(list.scrollTop, 300);
  document.elementFromPoint = hit;
  window.visualViewport.height = 240;
  window.visualViewport.resize();
  checkUnread(p, 1);
  window.visualViewport.height = 580;
  document.elementFromPoint = () => list;
  window.visualViewport.resize();
  checkUnread(p, 1);
  document.elementFromPoint = hit;
  window.scroll({ target: p.document });
  assert.equal(list.scrollTop, 350);
  checkUnread(p, 0);
});

test("失焦后积累新消息，向下只读一部分时保留位置和未读，真正到底才恢复跟随", () => {
  for (const focusedOnScroll of [false, true]) {
    const p = page();
    const { list, document, window, context, view, render } = p;
    document.hasFocus = () => false;
    list.scrollHeight += 180;
    view.messages.push({ ...view.messages[2], sequence: 23 }, { ...view.messages[0], sequence: 24 });
    render();
    checkUnread(p, 2);
    // 先前程序滚动的延迟通知没有改变位置，无需暂停跟随。
    list.scroll();
    assert.equal(context.followingLatest, true);
    document.hasFocus = () => focusedOnScroll;
    list.scrollTop += 45;
    list.scroll();
    assert.equal(context.followingLatest, false);
    document.hasFocus = () => true;
    window.focus();
    list.resize();
    assert.equal(list.scrollTop, 345);
    checkUnread(p, 2);
    list.scrollHeight += 60;
    view.messages.push({ ...view.messages[1], sequence: 25 });
    render();
    assert.equal(list.scrollTop, 345);
    checkUnread(p, 3);
    list.scrollTop = list.scrollHeight;
    list.scroll();
    assert.equal(context.followingLatest, true);
    checkUnread(p, 0);
  }
});

test("对话栏缩短后收到先前的向下滚动回调，仍跟随新消息，主动上翻才暂停", () => {
  for (const drift of [0, 5]) {
    const p = page();
    const { list, context, view, render, ids } = p;
    list.scrollHeight += 80;
    view.messages.push({ ...view.messages[0], sequence: 23 });
    render();
    assert.equal(list.scrollTop, 380);
    // 预设提问和操作提示改变可用高度，浏览器这时才派发上次跟底的 scroll。
    list.clientHeight -= 56;
    list.scrollTop += drift;
    list.scroll();
    assert.equal(context.followingLatest, true);
    assert.equal(list.scrollTop, 436);
    view.messages.push({ ...view.messages[2], sequence: 24 });
    list.scrollHeight += 70;
    render();
    assert.equal(list.scrollTop, 506);
    checkUnread(p, 0);
    list.scrollTop -= 15;
    list.scroll();
    list.clientHeight -= 20;
    list.resize();
    view.messages.push({ ...view.messages[2], sequence: 25 });
    list.scrollHeight += 60;
    render();
    assert.equal(list.scrollTop, 491);
    checkUnread(p, 1);
    ids["new-messages"].click();
    assert.equal(list.scrollTop, 586);
    checkUnread(p, 0);
  }
});

test("定位旧话后程序滚动不清未读，手动滚到底即使焦点还在旧话也恢复跟随", () => {
  const p = page();
  const { list, view, bubble, seats, render, document, window } = p;
  bubble(seats[0]).child("seat-speech-link").click();
  const row = document.activeElement;
  list.scroll();
  assert.equal(p.context.followingLatest, false);
  view.messages.push({ ...view.messages[0], sequence: 23 });
  list.scrollHeight += 80;
  render();
  checkUnread(p, 1);
  list.scrollTop = 365;
  window.scroll({ target: list });
  list.scroll();
  assert.equal(list.scrollTop, 365);
  checkUnread(p, 1);
  list.scrollTop = 379.5;
  list.scroll();
  assert.equal(document.activeElement, row);
  checkUnread(p, 0);
  view.messages.push({ ...view.messages[2], sequence: 24 });
  list.scrollHeight += 70;
  render();
  assert.equal(list.scrollTop, 450);
  checkUnread(p, 0);
});

test("本人发言不算未读，本席搭档和别席玩家各算一条，隐藏再恢复不重复计数", () => {
  const p = page();
  const { list, view, render } = p;
  list.scrollTop = 12;
  list.scroll();
  view.messages.push({ ...view.messages[0], seat_id: view.viewer_seat_id, sequence: 23 });
  render();
  checkUnread(p, 0);
  const ai = { ...view.messages[2], seat_id: view.viewer_seat_id, sequence: 24 };
  const other = { ...view.messages[0], sequence: 25 };
  view.messages.push(ai, other, { ...other, hidden: true, sequence: 26 });
  render();
  checkUnread(p, 2);
  ai.hidden = true;
  render();
  checkUnread(p, 1);
  ai.hidden = false;
  render();
  checkUnread(p, 1);
  assert.equal(list.scrollTop, 12);
});

test("离桌消息显示原席号和原搭档，隐藏标题不带旧昵称或搭档名", () => {
  const { list, view, render } = page();
  const old = view.messages[2];
  old.player_nickname = "原玩家";
  old.ai_identity = { name: "旧搭档", avatar: "旧" };
  old.seat_departed = true;
  view.seats[1] = { ...view.seats[1], seat_id: "replacement", player_identity: { nickname: "补位者" } };
  render();
  const head = () => list.children[2].child("bubble-head");
  assert.equal(head().child("bubble-seat").textContent, "第 4 席 · 已离桌");
  assert.equal(head().child("bubble-who").textContent, "旧 旧搭档 · 原玩家");
  old.hidden = true;
  render();
  assert.equal(head().child("bubble-who").textContent, "已隐藏");
  assert.equal(list.children[2].dataset.hidden, "true");
  old.hidden = false;
  old.seat_index = null;
  old.ai_identity = null;
  old.player_nickname = null;
  old.player_id = "internal-id";
  render();
  assert.equal(head().child("bubble-seat").textContent, "已离桌");
  assert.equal(head().child("bubble-who").textContent, "玩家 的搭档");
});

test("两边默认搭档不混名，头像跟随昵称时只显示一次，自定义头像与署名仍可见", () => {
  const { seats, bubble, render, list, context } = page();
  const seat = seats[1], entry = seat.recent_speech.at(-1);
  seat.ai = { configuration: { name: "我的 AI", avatar: "我的 AI" } };
  entry.ai_identity = seat.ai.configuration;
  const row = () => context.aiRow(seat, { state: "public", label: "本手已发言" });
  render();
  assert.equal(row().child("ai-avatar").textContent, "✦");
  assert.equal(row().child("ai-name").textContent, "小蓝 的搭档");
  assert.equal(bubble(seat).child("seat-bubble-who").textContent, "小蓝 的搭档");
  assert.equal(list.lastElementChild.child("bubble-head").child("bubble-who").textContent, "小蓝 的搭档");
  seat.is_viewer = true;
  assert.equal(row().child("ai-name").textContent, "我的搭档");
  seat.ai.configuration.avatar = "♣";
  assert.equal(row().child("ai-avatar").textContent, "♣");
  assert.equal(bubble(seat).child("seat-bubble-who").textContent, "♣ 小蓝 的搭档");
  seat.ai.configuration.name = "小刺猬";
  assert.equal(row().child("ai-name").textContent, "小刺猬");
  assert.equal(bubble(seat).child("seat-bubble-who").textContent, "♣ 小刺猬");
  seat.ai.configuration.avatar = "小刺猬";
  assert.equal(row().child("ai-avatar").textContent, "✦");
  seat.locally_hidden.ai = true;
  assert.equal(row().child("ai-name").title, "已隐藏");
  assert.equal(row().child("ai-avatar").textContent, "·");
});

test("隐藏玩家或 AI 后两处气泡只留中性信息，正文和署名不进入节点或缓存键，恢复仍可定位", () => {
  for (const ai of [false, true]) {
    const { bubble, seats, render, list, context } = page();
    const seat = seats[ai ? 1 : 0];
    const entry = seat.recent_speech.at(-1);
    seat.recent_speech = [entry];
    seat.player_identity.nickname = entry.player_nickname = "原始昵称";
    if (ai) entry.ai_identity = { name: "原始搭档", avatar: "原始头像" };
    entry.text = "隐藏前原话";
    render();
    const row = () => list.children.find(item => item._seq === entry.sequence);
    assert.equal(row().child("bubble-text").textContent, entry.text);
    entry.hidden = seat.locally_hidden[ai ? "ai" : "player"] = true;
    render();
    const beside = bubble(seat), head = row().child("bubble-head");
    for (const item of [beside, row()]) {
      assert.equal(item.dataset.hidden, "true");
      assert.match(item.child("hidden-note").textContent, /已被你隐藏/);
      const serialized = JSON.stringify(item, (key, value) => key === "parentElement" ? undefined : value);
      assert.doesNotMatch(serialized, /原始昵称|原始搭档|原始头像|隐藏前原话/);
    }
    assert.doesNotMatch(JSON.stringify(context.speechForRenderKey(entry)), /原始昵称|原始搭档|原始头像|隐藏前原话/);
    for (const item of [beside, head]) {
      assert.equal(item.child("bubble-seat").textContent, "第 " + (seat.seat_index + 1) + " 席");
      assert.equal(item.child("ai-badge")?.textContent, ai ? "AI" : undefined);
    }
    assert.equal(beside.child("seat-speech-link"), undefined);
    assert.equal(entry.text, "隐藏前原话");
    entry.hidden = seat.locally_hidden[ai ? "ai" : "player"] = false;
    render();
    assert.equal(row().child("bubble-text").textContent, entry.text);
    assert.equal(bubble(seat).child("seat-bubble-text").textContent, entry.text);
    assert.equal(bubble(seat).child("seat-speech-link").dataset.sequence, String(entry.sequence));
  }
});

test("搭档用量回执原地更新状态和次数，发言动画与底牌不被打断，隐藏或换手仍替换旧席", () => {
  const { ids, document, context, view } = page();
  ids.seats = document.createElement("ol");
  const me = view.seats[1];
  for (const seat of view.seats) seat.ai = { configuration: { name: "我的 AI", avatar: "猫" } };
  me.is_viewer = true;
  view.hand = { hand_id: "first", status: "active" };
  let mine = { state: "ready", label: "核对用量中" };
  const other = { state: "public", label: "暂无动作" };
  Object.assign(context, {
    tableShield: null, seatRenderKeys: new WeakMap(),
    visualSeatLayout: seats => seats.map((seat, position) => ({ seat, position })),
    companionDisplay: seat => seat.locally_hidden.ai ? { state: "hidden", label: "已在本页隐藏" }
      : seat.is_viewer ? mine : other,
    seatNode(seat, _view, _position, companion) {
      const node = document.createElement("li");
      node.dataset.seatId = seat.seat_id;
      const row = context.aiRow(seat, companion);
      row.append(Object.assign(document.createElement("svg"), { className: "table-companion" }));
      node.append(row, ...["seat-bubble", "seat-hole"].map(className =>
        Object.assign(document.createElement("div"), { className })));
      return node;
    },
  });
  const render = () => { context.renderSeats(view); return ids.seats.children[1]; };
  const first = render(), row = first.child("seat-ai-row");
  const icon = row.child("table-companion"), speech = first.child("seat-bubble"), hole = first.child("seat-hole");
  const peer = ids.seats.children[0].child("seat-ai-row");
  mine = { state: "ready", label: "已接入", maxReplies: 2 };
  other.label = "本手已发言";
  assert.ok(render() === first, "回执不应替换整席");
  assert.equal(row.child("ai-status").textContent, "已接入");
  assert.equal(peer.child("ai-status").textContent, "本手已发言");
  assert.match(peer.child("ai-status").title, /公开活动/);
  const quota = row.child("ai-quota");
  assert.equal(quota.textContent, "最多再发 2 条");
  mine.maxReplies = 1;
  render();
  assert.equal(row.child("ai-quota"), quota);
  assert.equal(quota.textContent, "最多再发 1 条");
  mine = { state: "capped", label: "本手预算已用完" };
  assert.ok(render() === first);
  assert.equal(row.dataset.connection, "capped");
  assert.equal(row.child("ai-status").textContent, mine.label);
  assert.equal(row.child("ai-quota"), undefined);
  assert.equal(first.child("seat-ai-row").child("table-companion"), icon);
  assert.equal(first.child("seat-bubble"), speech);
  assert.equal(first.child("seat-hole"), hole);
  me.locally_hidden.ai = true;
  const hidden = render();
  assert.ok(hidden !== first);
  assert.equal(hidden.child("seat-ai-row").child("ai-name").textContent, "已隐藏");
  assert.equal(hidden.child("seat-ai-row").child("hidden-note").textContent, "已在本页隐藏");
  view.hand.hand_id = "second";
  assert.ok(render() !== hidden);
});

test("座位渲染缓存不保留隐藏发言的正文、署名或头像", () => {
  const { ids, document, context, view } = page();
  ids.seats = document.createElement("ol");
  ids.seats.querySelector = () => null;
  Object.assign(context, {
    tableShield: null, seatRenderKeys: new WeakMap(),
    visualSeatLayout: seats => seats.map((seat, position) => ({ seat, position })),
    companionDisplay: () => null, seatNode: () => document.createElement("li")
  });
  const muted = view.messages[2];
  Object.assign(muted, { hidden: true, text: "屏蔽原文", player_nickname: "屏蔽昵称",
    ai_identity: { name: "屏蔽搭档", avatar: "屏蔽头像" } });
  view.seats[1].recent_speech = [muted];
  context.renderSeats(view);
  const key = context.seatRenderKeys.get(ids.seats.children[1]);
  assert.doesNotMatch(key, /屏蔽/);
  assert.equal(JSON.parse(key).at(-1).recent_speech.hidden, true);
});

test("隐藏整席后同号补位的未读独立，离桌旧话只按实际隐藏项提供恢复，恢复不重报", async () => {
  const { list, view, ids, render, context, actions } = page();
  list.scrollTop = 25;
  list.scroll();
  const oldSeat = view.seats[1];
  oldSeat.locally_hidden.seat = true;
  assert.equal(context.latestSpeech(oldSeat), undefined);
  for (const m of oldSeat.recent_speech) m.hidden = true;
  const old = view.messages[2];
  old.restore_targets = ["ai", "seat"];
  const controls = index => list.children[index].child("restore-hidden")?.children;
  render();
  assert.equal(controls(2), undefined);
  const replacement = { ...oldSeat, seat_id: "replacement", player_id: "new-player", locally_hidden: {}, recent_speech: [] };
  view.seats[1] = replacement;
  for (const m of oldSeat.recent_speech) m.seat_departed = true;
  render();
  assert.equal(controls(1), undefined);
  assert.deepEqual(controls(2).map(button => button.dataset.hideTarget), ["ai", "seat"]);
  assert.equal(controls(2)[0]["aria-pressed"], undefined);
  await controls(2)[0].click();
  view.messages[1].player_id = "former-player";
  view.messages[1].restore_targets = ["player"];
  old.restore_targets = ["seat"];
  render();
  assert.deepEqual(controls(2).map(button => button.dataset.hideTarget), ["seat"]);
  await controls(2)[0].click();
  await controls(1)[0].click();
  assert.deepEqual(actions, [
    ["ai.hide_local", { target: "ai", target_id: oldSeat.seat_id, hidden: false }],
    ["ai.hide_local", { target: "seat", target_id: oldSeat.seat_id, hidden: false }],
    ["ai.hide_local", { target: "player", target_id: "former-player", hidden: false }]
  ]);
  assert.equal(ids["new-messages"].hidden, true);
  const fresh = { ...view.messages[0], sequence: 23, seat_index: old.seat_index, seat_id: replacement.seat_id };
  view.messages.push(fresh);
  render();
  assert.equal(ids["new-messages"].hidden, false);
  old.hidden = false;
  render();
  assert.equal(controls(2), undefined);
  assert.equal(ids["new-messages"].hidden, false);
  fresh.hidden = true;
  render();
  assert.equal(ids["new-messages"].hidden, true);
  view.messages[1].hidden = false;
  render();
  assert.equal(ids["new-messages"].hidden, true);
});

test("翻看历史时隐藏的新发言及恢复旧发言都不提醒，隐藏或移出最后一条可见未读后撤下提醒", () => {
  const { list, ids, view, render } = page();
  list.scrollTop = 25;
  list.scroll();
  const reminder = ids["new-messages"];
  const ai = { ...view.messages[2], sequence: 23, hidden: true };
  view.messages.push(ai);
  render();
  assert.equal(reminder.hidden, true);
  ai.hidden = false;
  render();
  assert.equal(reminder.hidden, true);
  const moved = { ...view.messages[0], sequence: 24 };
  const latest = { ...ai, sequence: 25 };
  view.messages.push(moved, latest);
  render();
  assert.equal(reminder.hidden, false);
  moved.hidden = true;
  render();
  assert.equal(reminder.hidden, false);
  latest.hidden = true;
  render();
  assert.equal(reminder.hidden, true);
  latest.hidden = false;
  render();
  assert.equal(reminder.hidden, true);
  const extra = { ...latest, sequence: 26 };
  view.messages.push(extra);
  render();
  assert.equal(reminder.hidden, false);
  view.messages.pop();
  render();
  assert.equal(reminder.hidden, true);
  view.messages.push(extra);
  render();
  assert.equal(reminder.hidden, true);
  assert.equal(list.scrollTop, 25);
});

test("手动或点击回最新后不重复提醒，换桌或自己换座后清除上一席的未读与序号", () => {
  for (const changed of ["room", "seat"]) {
    const { list, ids, view, render } = page();
    const reminder = ids["new-messages"];
    const readHistory = () => { list.scrollTop = 15; list.scroll(); };
    readHistory();
    view.messages.push({ ...view.messages[0], sequence: 23 });
    render();
    assert.equal(reminder.hidden, false);
    if (changed === "room") reminder.click();
    else { list.scrollTop = 300; list.scroll(); }
    readHistory();
    render();
    assert.equal(reminder.hidden, true);
    view.messages.push({ ...view.messages[0], sequence: 24 });
    render();
    assert.equal(reminder.hidden, false);
    if (changed === "room") view.room.room_id = "table-2";
    else view.viewer_seat_id = view.messages[0].seat_id;
    view.messages = [view.messages[0]];
    render();
    assert.equal(reminder.hidden, true);
    assert.equal(list.children[0].dataset.viewer, String(changed === "seat"));
    readHistory();
    view.messages.push({ ...view.messages[0], sequence: 21, seat_id: "other" });
    render();
    assert.equal(reminder.hidden, false);
  }
});
