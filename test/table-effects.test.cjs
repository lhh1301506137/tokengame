"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const createEffects = require("../web/table/table-effects.js");
const createFoley = require("../web/table/table-foley.js");

// 原生 DOM / Web Audio 的最小记录器。按产品实际刷新方式逐帧更换席位与牌面节点。
function harness({ reduced = false, audio = true, foley = false, saved = {} } = {}) {
  const env = new EventTarget(), document = new EventTarget(), media = new EventTarget();
  const ids = new Map(), runs = [], notes = [], prefs = new Map();
  const clips = [], gains = [], requests = [];
  for (const [key, value] of Object.entries(saved)) prefs.set("tokengold.table." + key + ".v1", value);
  class Element extends EventTarget {
    constructor(className) {
      super();
      this.className = className;
      this.dataset = {};
      this.style = {};
      this.children = [];
    }
    setAttribute(key, value) { this[key === "class" ? "className" : key] = value; }
    replaceChildren(...children) { this.children = []; this.append(...children); }
    contains(target) { return this === target || this.children.some(node => node.contains(target)); }
    focus() { if (!this.disabled && !this.hidden) document.activeElement = this; }
    closest() { return null; }
    prepend(child) { this.children.unshift(child); child.parent = this; }
    append(...children) { this.children.push(...children); for (const child of children) child.parent = this; }
    remove() { this.parent.children = this.parent.children.filter(n => n !== this); }
    querySelectorAll(query) {
      if (query === ".card-face:not(.back)") return this.children.filter(n => n.visibleFace);
      const name = query.split(" ").at(-1).slice(1);
      return this.children.flatMap(child => [
        ...(child.className === name ? [child] : []), ...child.querySelectorAll(query),
      ]);
    }
    querySelector(query) { return this.querySelectorAll(query)[0] ?? null; }
    getBoundingClientRect() {
      if (this.className === "table-stage") return { left: 0, top: 0, width: 820, height: 440 };
      return { left: 20, top: this.className === "seat-player" ? 200 : 50, width: 40, height: 20 };
    }
    animate(frames, timing) {
      const a = { target: this, frames, timing, startTime: null, cancel() { this.cancelled = true; } };
      runs.push(a);
      return a;
    }
  }
  for (const id of ["table-main", "seats", "board", "hand-result", "actions", "action-deadline",
    "pot-total", "table-motion", "table-sound", "table-audio-controls", "table-timbre",
    "table-volume", "table-volume-value", "table-chat-sound"]) ids.set(id, new Element(id));
  const el = id => ids.get(id);
  const stage = new Element("table-stage");
  el("table-main").append(stage);
  stage.append(el("board"), el("seats"));
  document.getElementById = el;
  document.body = new Element("body");
  document.activeElement = document.body;
  document.createElementNS = (_, name) => new Element(name);
  document.createElement = name => new Element(name);
  env.document = document;
  env.performance = { time: 800, now() { return this.time; } };
  env.matchMedia = () => media;
  media.matches = reduced;
  env.localStorage = { getItem: key => prefs.get(key), setItem: (key, value) => prefs.set(key, value) };
  if (foley) env.TokenGoldTableFoley = context => {
    const sample = createFoley(context);
    return (name, times, travel, recipients) => {
      requests.push({ name, times });
      return sample(name, times, travel, recipients);
    };
  };
  if (audio) env.AudioContext = class {
    state = "running";
    currentTime = 2;
    createBuffer(channels, length, rate) {
      assert.equal(channels, 1);
      if (foley === "unavailable") throw new Error("no buffer");
      if (foley === "cold") {
        this.currentTime += .015;
        env.performance.time += 15;
      }
      const data = new Float32Array(length);
      return { getChannelData: () => data, duration: length / rate };
    }
    createBufferSource() {
      const clip = { connect(to) { this.to = to; }, disconnect() { this.detached = true; }, start(at) { this.at = at; } };
      clips.push(clip);
      return clip;
    }
    createOscillator() {
      const note = {
        frequency: {}, start(at) { this.startAt = at; }, stop(at) { this.stopAt = at; },
        connect() {}, disconnect() { this.detached = true; },
      };
      notes.push(note);
      return note;
    }
    createGain() {
      const node = { gain: {
        setValueAtTime(value) { this.value = value; },
        exponentialRampToValueAtTime() {},
        setTargetAtTime(value) { this.value = value; },
      }, connect() {}, disconnect() {} };
      gains.push(node);
      return node;
    }
  };
  const effects = createEffects(env);
  const player = i => ({
    seat_id: "seat" + i, seat_index: i, player_id: "player" + i, committed_this_hand: 0, in_hand: true,
    ai: { active: false }, locally_hidden: {}, recent_speech: [],
    get hole_cards() { assert.fail("动效不得读取底牌"); },
  });
  const view = {
    room: { room_id: "room", hand_index: 0 }, viewer_seat_id: "seat0", hand: null, seats: [player(0)],
    action_panel: { is_actor: false, legal_actions: [], action_deadline_at: 70000 }, messages: [],
  };
  function hand(index = 1) {
    view.room.hand_index = index;
    view.hand = { hand_id: "hand" + index, revision: 1, status: "active", board: [] };
  }
  function render(ms = 30000) {
    el("board").children = view.hand?.board.map(() => new Element("public-card")) ?? [];
    el("seats").children = view.seats.map(seat => {
      const n = new Element("seat");
      n.dataset.seatId = seat.seat_id;
      const row = new Element("seat-ai-row");
      const avatar = new Element("ai-avatar");
      avatar.textContent = seat.avatar ?? "✦";
      row.append(avatar);
      const player = new Element("seat-player");
      player.append(new Element("seat-avatar"));
      const bubble = new Element("seat-bubble");
      const last = seat.recent_speech.findLast(item => !item.hidden);
      bubble.dataset.speaker = last?.speaker_type;
      bubble.dataset.hidden = String(!last);
      bubble.append(new Element("seat-bubble-text"));
      const hole = new Element("seat-hole");
      if (seat.is_dealer) player.append(new Element("dealer"));
      for (let i = 0; i < (view.room.private_cards ?? 2); i++) {
        const card = new Element("card-face");
        card.visibleFace = seat.painted === true;
        hole.append(card);
      }
      n.append(player, hole, row, bubble);
      return n;
    });
    const start = runs.length;
    effects.render(view, ms);
    return runs.slice(start).map(a => a.target.className);
  }
  function fire(target, type, fields) {
    const event = Object.assign(new Event(type, { cancelable: true }), fields);
    assert.ok(target.dispatchEvent(event), "动效不能阻止用户操作");
  }
  return { Element, env, el, view, player, hand, runs, render, stage, effects, notes, prefs, media, fire, clips, gains, requests };
}

test("入座、发牌及全下多街只随新状态触发，换手立即清掉旧动画和筹码", () => {
  const t = harness();
  assert.deepEqual(t.render(), ["seat-player"]);
  t.view.seats.push(t.player(1));
  assert.deepEqual(t.render(), ["seat-player"]);
  t.hand();
  assert.deepEqual(t.render(), Array(4).fill(["table-fx-card", "card-face"]).flat());
  assert.deepEqual(t.render(), []);
  t.view.hand.revision++;
  t.view.seats[0].committed_this_hand = 8;
  assert.deepEqual(t.render(), ["table-flying-chip"]);
  const chip = t.stage.querySelector(".table-flying-chip");
  assert.equal(chip["aria-hidden"], "true");
  t.runs.at(-1).onfinish();
  assert.equal(t.stage.querySelector(".table-flying-chip"), null);
  t.view.hand.revision++;
  Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player1"] }, board: [1, 2, 3, 4, 5] });
  t.view.seats[1].committed_this_hand = 8;
  const result = t.render();
  assert.equal(result.filter(n => n === "table-flying-chip").length, 2);
  assert.equal(result.filter(n => n === "hand-result").length, 1);
  assert.deepEqual(t.runs.filter(a => a.target.className === "public-card").map(a => a.timing.delay), [0, 40, 80, 170, 295]);
  assert.deepEqual(t.render(), []);
  t.hand(2);
  assert.deepEqual(t.render(), Array(4).fill(["table-fx-card", "card-face"]).flat());
  assert.equal(t.stage.querySelectorAll(".table-flying-chip").length, 0);
  assert.ok(t.runs.filter(a => a.target.className === "public-card").every(a => a.cancelled));
  assert.equal(t.notes.length, 0);
  assert.equal(t.prefs.size, 0);
});

test("引擎收牌后等房间记账完成，同一版本的派奖只演出一次", () => {
  const t = harness();
  t.view.seats.push(t.player(1));
  t.render();
  t.hand();
  t.render();
  t.view.room.hand_active = true;
  Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player1"] } });
  assert.deepEqual(t.render(), []);
  t.view.room.hand_active = false;
  assert.ok(t.render().includes("hand-result"));
  assert.deepEqual(t.render(), []);
});

test("轮到自己和临期各提醒一次，重复轮询、时间抖动及过期投影不会重播", () => {
  const t = harness();
  t.hand();
  assert.deepEqual(t.render(), []);
  Object.assign(t.view.action_panel, { is_actor: true, legal_actions: [{ type: "check" }] });
  t.view.hand.revision = 3;
  assert.deepEqual(t.render(), ["actions", "table-fx-ring"]);
  assert.deepEqual(t.render(5000), ["action-deadline"]);
  assert.equal(t.el("table-main").dataset.timeWarning, "true");
  assert.deepEqual(t.render(5100), []);
  assert.deepEqual(t.render(4800), []);
  t.view.hand.revision = 2;
  t.view.hand.board = [1, 2, 3];
  assert.deepEqual(t.render(), []);
  t.view.hand.revision = 4;
  t.view.action_panel.action_deadline_at += 30000;
  assert.deepEqual(t.render(), [...Array(3).fill(["table-fx-card", "public-card"]).flat(), "actions", "table-fx-ring"]);
  assert.equal(t.el("table-main").dataset.timeWarning, "false");
});

test("只重建座位时也能绘制搭档，隐藏不露头像，同一节点不重复插入或重播", () => {
  const t = harness(), seat = t.view.seats[0], { Element } = t;
  const node = new Element("seat"), row = new Element("seat-ai-row"), avatar = new Element("ai-avatar");
  avatar.textContent = "✦";
  row.append(avatar);
  node.append(row);
  for (const key of ["seat", "ai"]) {
    seat.locally_hidden = { [key]: true };
    t.effects.decorateSeat(node, seat);
    assert.equal(node.querySelector(".table-companion"), null);
  }
  seat.locally_hidden = {};
  t.effects.decorateSeat(node, seat);
  t.effects.decorateSeat(node, seat);
  assert.equal(avatar.hidden, true);
  assert.equal(row.children.filter(c=>c.className==="table-companion").length, 1);
  assert.equal(t.runs.length, 0);
  assert.doesNotThrow(()=>t.effects.decorateSeat({querySelector(){ throw Error("unavailable"); }}, seat));
});

test("搭档只响应权威思考状态和新增可见发言，保留个性头像，本地隐藏不做提示", () => {
  const t = harness();
  t.hand();
  const seat = t.view.seats[0];
  seat.avatar = "月";
  t.render();
  assert.equal(t.stage.querySelector(".table-companion")["aria-hidden"], "true");
  assert.ok(!t.stage.querySelector(".ai-avatar").hidden);
  seat.ai.active = true;
  assert.deepEqual(t.render(), ["table-companion"]);
  assert.deepEqual(t.render(), []);
  seat.ai.active = false;
  const speak = { speaker_type: "SEAT_AI", sequence: 5, age_ms: 150, get text() { assert.fail("不能读消息内容"); } };
  seat.recent_speech.push(speak);
  t.view.messages.push(speak);
  assert.deepEqual(t.render(), ["table-companion", "table-fx-ring", "seat-bubble"]);
  const entry = t.runs.at(-1);
  for (const frame of entry.frames) {
    assert.equal(frame.translate, undefined, "气泡不能越过行间隙");
    assert.ok(Number(frame.scale) > 0 && Number(frame.scale) <= 1);
  }
  assert.deepEqual(t.render(), []);
  seat.locally_hidden.ai = true;
  speak.sequence++;
  assert.deepEqual(t.render(), []);
  assert.equal(t.stage.querySelector(".table-companion"), null);
  seat.locally_hidden.ai = false;
  assert.deepEqual(t.render(), []);
  speak.age_ms = 8000;
  speak.sequence++;
  assert.deepEqual(t.render(), []);
});

test("音效须主动启用，切后台立即静音，恢复、重进与换房不补播上一帧", () => {
  const t = harness();
  const button = t.el("table-sound");
  t.hand();
  t.render();
  t.fire(button, "click");
  assert.equal(button["aria-pressed"], "true");
  assert.equal(t.notes.length, 2);
  t.view.hand.board = [1, 2, 3];
  t.render();
  assert.equal(t.notes.length, 4);
  assert.ok(t.notes.every(n => n.stopAt > n.startAt && n.stopAt - n.startAt < .2));
  t.env.document.hidden = true;
  t.fire(t.env.document, "visibilitychange");
  assert.ok(t.notes.every(n => n.detached));
  t.view.hand.board.push(4);
  assert.deepEqual(t.render(), []);
  t.env.document.hidden = false;
  t.fire(t.env.document, "visibilitychange");
  assert.deepEqual(t.render(), []);
  t.view.room.room_id = "another";
  t.view.hand.board.push(5);
  assert.deepEqual(t.render(), []);
  assert.equal(t.notes.length, 4);
  t.fire(button, "click");
  t.hand(2);
  t.render();
  assert.equal(t.notes.length, 4);
  assert.deepEqual([...t.prefs], [["tokengold.table.sound.v1", "off"]]);
});

test("桌面音色和音量只改本页，静音调整不建声卡，旧版开声保留简洁提示", () => {
  const t = harness({ foley: true });
  const select = t.el("table-timbre"), volume = t.el("table-volume");
  assert.equal(select.value, "foley");
  assert.equal(volume.value, "65");
  volume.value = "25";
  t.fire(volume, "input");
  t.fire(volume, "change");
  t.fire(select, "change");
  t.render();
  assert.equal(t.gains.length, 0);
  assert.equal(t.el("table-volume-value").textContent, "25%");
  assert.equal(t.prefs.get("tokengold.table.volume.v1"), "25");
  t.fire(t.el("table-sound"), "click");
  assert.equal(t.gains[0].gain.value, 25 / 65);
  t.hand();
  t.render();
  assert.equal(t.clips[0].to, t.gains[0]);
  volume.value = "80";
  t.fire(volume, "input");
  assert.equal(t.gains[0].gain.value, 80 / 65);
  assert.equal(t.clips.length, 1);
  select.value = "simple";
  t.fire(select, "change");
  assert(t.clips[0].detached);
  assert.equal(t.prefs.get("tokengold.table.timbre.v1"), "simple");
  assert.deepEqual(t.notes.slice(-2).map(n => n.frequency.value), [1080, 1440]);
  assert.equal(harness({ foley: true, saved: { sound: "on" } }).el("table-timbre").value, "simple");
  const restored = harness({ foley: true, saved: { sound: "on", timbre: "foley", volume: "2500" } });
  assert.equal(restored.el("table-timbre").value, "foley");
  assert.equal(restored.el("table-volume").value, "65");
  assert(harness({ audio: false }).el("table-audio-controls").hidden);
});

test("拟音按动作复用采样，牌声和行动提醒可共存，切后台和换手立即静音，不补播", () => {
  const t = harness({ foley: true });
  t.fire(t.el("table-sound"), "click");
  t.render();
  t.view.seats.push(t.player(1));
  t.render();
  t.hand(); t.render();
  assert(t.clips[0].detached);
  t.view.seats[1].committed_this_hand = 2;
  t.render(); t.render();
  t.view.seats[1].committed_this_hand = 6;
  t.render();
  assert.equal(t.clips[2].buffer, t.clips[3].buffer);
  t.view.hand.board = [1, 2, 3];
  t.render();
  assert.deepEqual(t.requests.map(r => r.name), ["join", "deal", "wager", "wager", "board"]);
  assert.deepEqual(t.requests.at(-1).times, [0, 40, 80]);
  t.view.hand.board.push(4);
  Object.assign(t.view.action_panel, { is_actor: true, legal_actions: [{ type: "check" }] });
  t.render(); t.render(4000); t.render(3500);
  assert.deepEqual(t.notes.slice(-4).map(n => n.frequency.value), [659, 988, 784, 784]);
  assert.equal(t.clips.length, 6);
  assert.deepEqual(t.requests.at(-1), { name: "board", times: [0] });
  assert(t.notes.at(-4).startAt > t.clips.at(-1).at, "同帧的翻牌先于轮到本人");
  t.env.document.hidden = true;
  t.fire(t.env.document, "visibilitychange");
  assert(t.clips.every(c => c.detached));
  t.env.document.hidden = false;
  t.fire(t.env.document, "visibilitychange");
  t.render(3000);
  assert.equal(t.clips.length, 6);
  assert.equal(t.notes.length, 6);
});

test("全下同帧揭牌后分两拨收池，跳过会取消整段和迟到的拟音", () => {
  const t = harness({ foley: true });
  t.fire(t.el("table-sound"), "click");
  t.view.seats.push(t.player(1));
  t.hand(); t.render();
  Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player0", "player1"] }, board: [1, 2, 3, 4, 5] });
  t.render();
  const paid = t.runs.filter(a => a.target.dataset.trip === "collect");
  const board = t.runs.filter(a => a.target.className === "public-card");
  assert.equal(board.length, 5);
  assert.equal(paid.length, 2);
  assert.equal(paid[0].timing.delay, board.at(-1).timing.delay + board.at(-1).timing.duration);
  assert.equal(paid[1].timing.delay, paid[0].timing.delay + 235);
  assert.deepEqual(t.requests, [{ name: "split", times: [0, 40, 80, 170, 295] }]);
  assert.equal(t.clips[0].at, 2);
  assert.equal(t.clips[0].buffer.duration, 1.11);
  t.fire(t.el("table-main"), "keydown", { key: "Escape" });
  assert(t.clips[0].detached);
  assert(paid.every(a => a.cancelled));
  assert.equal(t.stage.querySelector(".table-flying-chip"), null);
  t.render(); assert.equal(t.clips.length, 1);
});

test("末次投入与收池同帧时先入池，首个领奖者不会拿到尚在路上的筹码", () => {
  const t = harness({ foley: true });
  t.fire(t.el("table-sound"), "click");
  t.view.seats.push(t.player(1));
  t.hand(); t.render();
  t.view.seats[0].committed_this_hand = 12;
  Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player1"] } });
  t.render();
  const stake = t.runs.find(a => a.target.dataset.trip === "stake");
  const collect = t.runs.find(a => a.target.dataset.trip === "collect");
  assert.equal(collect.timing.delay, stake.timing.duration);
  assert.equal(t.clips.at(-1).at, 2.315);
  assert.deepEqual(t.requests.map(r => r.name), ["payout"]);
});

test("多帧结算只等尚未翻完的部分，关闭动效则直接播放派奖，不用动画计时阻塞结算", () => {
  for (const reduced of [false, true]) {
    const t = harness({ foley: true, reduced });
    t.fire(t.el("table-sound"), "click");
    t.hand(); t.render();
    t.view.room.hand_active = true;
    Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player0"] }, board: [1, 2, 3, 4, 5] });
    t.render();
    t.env.performance.time += 124;
    t.view.room.hand_active = false;
    t.render();
    assert.deepEqual(t.requests.map(r => r.name), ["board", "payout"]);
    assert.equal(t.clips.at(-1).at, reduced ? 2 : 2.406);
    const flight = t.runs.find(a => a.target.dataset.trip === "collect");
    if (reduced) assert.equal(t.runs.length, 0);
    else assert.equal(flight.timing.delay, 406);
    t.fire(t.el("table-sound"), "click");
    assert(t.clips.every(c => c.detached));
  }
});

test("桌面拟音均为不同的有限非空采样，满格仍留余量，多人收池能听到独立的第二拨", () => {
  const sample = createFoley({ createBuffer(channels, length, rate) {
    assert.equal(channels, 1);
    const pcm = new Float32Array(length);
    return { rate, getChannelData: () => pcm };
  } });
  const signatures = new Set();
  for (const name of ["join", "wager", "board", "deal", "payout", "split", "dealThree", "ready", "leave",
    "offline", "back", "round", "fold", "check", "call", "bet", "raise", "all_in", "show",
    "look", "compare", "chat", "reaction"]) {
    const flips = name === "board" ? [0, 40, 80] : [];
    const buffer = sample(name, flips), data = buffer.getChannelData(0);
    assert.equal(buffer, sample(name, flips), "同类动作不重复生成");
    assert(data.length > 0 && data.length < buffer.rate);
    const peak = data.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
    assert(peak > (["chat", "reaction"].includes(name) ? .02 : .03) && peak * (100 / 65) < .17, name);
    const signature = require("node:crypto").createHash("sha256").update(data).digest("hex");
    assert(!signatures.has(signature), name + " 不应只是别名");
    signatures.add(signature);
    assert(Math.abs(data.at(-1)) < .001);
  }
  const single = sample("payout"), split = sample("split");
  for (const [clip, quiet] of [[single, false], [split, true]]) {
    const data = clip.getChannelData(0), rate = clip.rate;
    const active = (start, end) => data.subarray(rate * start, rate * end).some(x => Math.abs(x) > .003);
    assert(active(.03, .15));
    assert.equal(active(.20, .231), !quiet);
    assert(active(.26, .33));
  }
  assert.equal(sample("payout", [], 412), sample("payout", [], 72), "不同记账余时不增加缓存");
  const first = sample("fold");
  for (let i = 0; i < 50; i++) sample("board", [i * 2]);
  assert.notEqual(sample("fold"), first, "长桌不无限缓存时序组合");
  assert.deepEqual(sample("fold").getChannelData(0), first.getChannelData(0));
});

function tableWithAudio(options) {
  const t = harness({ foley: true, ...options });
  t.fire(t.el("table-sound"), "click");
  t.view.seats.push(t.player(1));
  t.hand();
  Object.assign(t.view.hand, { public_step: 0, recent_actions: [] });
  t.render();
  t.names = () => t.requests.map(({ name }) => name);
  t.advance = (...types) => {
    const h = t.view.hand;
    for (const type of types) {
      h.revision++; h.public_step++;
      if (type) h.recent_actions.push({ step: h.public_step, seat: 2,
        ...(typeof type === "string" ? { action: type } : type) });
    }
    h.recent_actions = h.recent_actions.filter(move => move.step > h.public_step - 8);
    t.render();
  };
  return t;
}

test("按公开位置区分每一次动作，最后一次弃牌与单人收池都能听到，仅结算后可自愿亮牌", () => {
  const t = tableWithAudio();
  t.view.seats[1].committed_this_hand = 12;
  t.advance("raise", "call");
  const twice = structuredClone(t.view.hand);
  t.render();
  assert.deepEqual(t.names(), ["raise", "call"]);
  assert(t.clips[0].at < t.clips[1].at);
  t.advance("check", "check");
  t.advance("bet");
  const current = t.view.hand;
  t.view.hand = twice; t.render();
  t.view.hand = current; t.render();
  assert.deepEqual(t.names(), ["raise", "call", "check", "check", "bet"]);
  Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player0"] } });
  t.advance("fold");
  assert.deepEqual(t.names().slice(-2), ["fold", "payout"]);
  assert(t.clips.at(-2).at < t.clips.at(-1).at);
  t.view.seats[0].voluntarily_revealed = true;
  t.render(); t.render();
  assert.deepEqual(t.names().slice(-3), ["fold", "payout", "show"]);
});

test("下注、翻牌、再次行动和轮到自己落在同一次推送，均按事件位置播放且操作立即可用", () => {
  const t = tableWithAudio();
  Object.assign(t.view.action_panel, { is_actor: true, legal_actions: [{ type: "call" }] });
  t.view.hand.board = [1, 2, 3];
  t.advance("call", null, "bet");
  assert.deepEqual(t.names(), ["call", "bet", "board"]);
  assert.equal(t.clips[0].at, 2);
  assert.deepEqual(t.requests.at(-1).times, [90, 130, 170]);
  assert(t.clips[1].at > t.clips.at(-1).at + .17);
  assert(t.notes[2].startAt > t.clips[0].at);
  assert(t.notes[2].startAt <= 2.16);
  const pulse = t.runs.find(a => a.target.className === "actions");
  assert.equal(pulse.timing.delay, 160);
  assert.equal(t.notes[2].startAt, 2 + pulse.timing.delay / 1000);
  assert.equal(t.el("actions").disabled, undefined);
  t.render(4800); t.render(5100); t.render(4400);
  t.render(1150); t.render(1590); t.render(910); t.render(0);
  assert.deepEqual(t.notes.slice(2).map(n => n.frequency.value), [659, 988, 784, 784, 1046, 1046, 1046]);
  t.view.action_panel.is_actor = false;
  t.render(570); t.render(320);
  assert.equal(t.notes.length, 9);
});

test("跟到底按全下听，先有行动后发五张牌，不读私牌，不把投入增量再播一次", () => {
  const t = tableWithAudio();
  t.advance("all_in");
  Object.assign(t.view.hand, { status: "complete", board: [1, 2, 3, 4, 5],
    settlement: { winner_ids: ["player0", "player1"] } });
  t.view.seats[0].committed_this_hand = 200;
  t.advance({ action: "call", all_in: true }, null, null, null);
  assert.deepEqual(t.names(), ["all_in", "all_in", "split"]);
  assert.deepEqual(t.requests.at(-1).times, [90, 130, 170, 260, 385]);
  assert(t.clips.at(-1).buffer.duration > 1.11);
  assert.equal(t.runs.find(a => a.target.dataset.trip === "collect").timing.delay, 620);
});

test("关闭动画仍分得清全下、翻牌和平分，简洁提示也不会用单人收池代替平分", () => {
  for (const foley of [true, false]) {
    const t = tableWithAudio({ reduced: true, foley });
    Object.assign(t.view.hand, { board: [1, 2, 3, 4, 5], status: "complete",
      settlement: { winner_ids: ["player0", "player1"] } });
    t.advance("all_in", null, null, null);
    assert.equal(t.runs.length, 0);
    if (foley) assert.deepEqual(t.requests.at(-1), { name: "split", times: [90, 130, 170, 260, 385] });
    else {
      assert.deepEqual(t.notes.slice(2).map(n => n.frequency.value),
        [770, 970, 1280, 1560, 330, 440, 523, 659, 523, 659]);
      assert(t.notes.at(-4).startAt >= t.notes.at(-5).stopAt);
    }
  }
});

test("自己的 AI 与轮到自己同时到达时错开发声，聊天中途静音不取消行动提示", () => {
  const t = tableWithAudio();
  Object.assign(t.view.action_panel, { is_actor: true, legal_actions: [{ type: "call" }] });
  t.view.seats[0].recent_speech = [{ sequence: 1, speaker_type: "SEAT_AI", age_ms: 15 }];
  t.advance("raise");
  assert.deepEqual(t.notes.slice(2).map(n => n.frequency.value), [659, 988, 494, 622]);
  assert(t.notes[4].startAt >= t.notes[3].stopAt);
  const picker = t.el("table-chat-sound");
  picker.value = "off"; t.fire(picker, "change");
  assert(t.notes.slice(4).every(n => n.detached));
  assert(t.notes.slice(2, 4).every(n => !n.detached));
});

test("断线保留、回来、离桌及准备倒计时都是边沿触发，旁观者没有发牌声", () => {
  const t = harness({ foley: true });
  t.fire(t.el("table-sound"), "click");
  const other = t.player(1);
  other.connected = true;
  t.render();
  t.view.seats.push(other); t.render();
  other.connected = false; t.render(); t.render();
  other.connected = true; t.render(); t.render();
  t.view.seats.pop(); t.render(); t.render();
  t.view.seats.push(other); t.render();
  t.view.room.start_decision = { reason: "ready_countdown", remaining_ms: 2000 }; t.render();
  t.view.room.start_decision.remaining_ms = 120; t.render();
  t.hand();
  t.view.seats[0].in_hand = false;
  t.render();
  assert.deepEqual(t.requests.map(r => r.name), ["join", "offline", "back", "leave", "join", "ready"]);
});

test("炸金花发三张，换轮不翻公牌，看牌、升档和比牌各有反馈", () => {
  const t = tableWithAudio();
  t.hand(2);
  Object.assign(t.view.room, { private_cards: 3, game_id: "zhajinhua" });
  Object.assign(t.view.hand, { round: 1, recent_actions: [], public_step: 0 });
  t.render();
  t.advance("look"); t.advance("raise");
  t.view.hand.round = 2;
  t.advance("call", null);
  t.advance("compare");
  assert.deepEqual(t.names(), ["dealThree", "look", "raise", "call", "round", "compare"]);
  assert(t.clips[3].at < t.clips[4].at);
});

test("另一页在首次轮询前已经弃牌并亮牌，连续手号保留动作和结果，跳过一整手则静默同步", () => {
  const t = tableWithAudio();
  t.hand(2);
  Object.assign(t.view.hand, { status: "complete", settlement: { winner_ids: ["player0"] },
    public_step: 1, recent_actions: [{ seat: 2, step: 1, action: "fold" }] });
  t.view.seats[0].voluntarily_revealed = true;
  t.render(); t.render();
  assert.deepEqual(t.names(), ["fold", "show", "payout"]);
  assert(t.clips[0].at < t.clips[1].at && t.clips[1].at < t.clips[2].at);
  t.hand(4);
  t.view.hand.board = [1,2,3];
  t.render(); t.render();
  assert.deepEqual(t.names(), ["fold", "show", "payout"]);
});

test("缺窗、恢复、未知动作和换手不补发旧声音，密集到达时最多三个动作，跳过取消待播", () => {
  const t = tableWithAudio();
  t.advance("constructor", "join");
  t.advance(...Array(9).fill("raise"));
  assert.deepEqual(t.names(), []);
  t.advance("fold", "look", "check", "bet");
  assert.deepEqual(t.names(), ["look", "check", "bet"]);
  t.fire(t.el("table-main"), "keydown", { key: "Escape" });
  assert(t.clips[1].detached && t.clips[2].detached);
  t.effects.reset();
  t.advance("raise"); t.render();
  t.view.viewer_seat_id = "seat1"; t.advance("call");
  t.view.room.room_id = "other"; t.advance("call");
  assert.equal(t.clips.length, 3);
  t.fire(t.el("table-sound"), "click");
  t.advance("fold"); t.fire(t.el("table-sound"), "click"); t.render();
  assert.equal(t.clips.length, 3);
});

test("聊天音按隐藏和发言偏好过滤，真人自己发送不响，本席与对方 AI 的短音方向相反", () => {
  const t = tableWithAudio();
  const [self, other] = t.view.seats;
  let seq = 0;
  const publish = (seat, speaker_type, text, extra) => {
    seat.recent_speech = [{ sequence: ++seq, age_ms: 135, speaker_type, text, ...extra }];
    t.env.performance.time += 920;
    t.render(); t.render();
  };
  publish(self, "PLAYER", "自己发的");
  publish(other, "PLAYER", "外面冷");
  publish(other, "PLAYER", "😂");
  publish(other, "PLAYER", "旧消息", { age_ms: 3000 });
  publish(other, "PLAYER", "隐藏", { hidden: true });
  other.locally_hidden.player = true;
  publish(other, "PLAYER", "👏");
  other.locally_hidden.player = false;
  t.render();
  assert.deepEqual(t.names(), ["chat", "reaction"]);
  const picker = t.el("table-chat-sound");
  picker.value = "ai"; t.fire(picker, "change");
  assert(t.clips.every(c => c.detached));
  publish(other, "PLAYER", "再说一句");
  publish(other, "SEAT_AI", "对面");
  publish(self, "SEAT_AI", "自己搭档");
  assert.deepEqual(t.notes.slice(2).map(n => n.frequency.value), [622, 494, 494, 622]);
  picker.value = "off"; t.fire(picker, "change");
  assert(t.notes.slice(2).every(n => n.detached));
  publish(self, "SEAT_AI", "静音");
  assert.equal(t.prefs.get("tokengold.table.chat-sound.v1"), "off");
  assert.equal(t.notes.length, 6);
  t.advance("check");
  assert.deepEqual(t.names(), ["chat", "reaction", "check"]);
});

test("多人抢话、刷屏和临期只保留重要提醒，取消隐藏不能补播，首屏只作基线", () => {
  const t = tableWithAudio();
  const [self, other] = t.view.seats;
  const msg = (sequence, speaker_type, text) => ({ sequence, speaker_type, text, age_ms: 10 });
  self.recent_speech = [msg(1, "SEAT_AI", "本席")];
  other.recent_speech = [msg(2, "SEAT_AI", "别席"), msg(3, "PLAYER", "❤️")];
  t.render();
  assert.deepEqual(t.notes.slice(2).map(n => n.frequency.value), [494, 622]);
  other.recent_speech.push(msg(4, "PLAYER", "刷屏")); t.render();
  t.env.performance.time += 800;
  t.render();
  other.locally_hidden.seat = true;
  other.recent_speech = [msg(5, "SEAT_AI", "静音席")]; t.render();
  other.recent_speech = []; t.render();
  other.locally_hidden.seat = false;
  other.recent_speech = [msg(5, "SEAT_AI", "恢复")]; t.render();
  Object.assign(t.view.action_panel, { is_actor: true, legal_actions: [{ type: "check" }] });
  other.recent_speech = [msg(6, "PLAYER", "👏")]; t.render(900);
  t.render(800);
  assert.deepEqual(t.names(), []);
  assert.deepEqual(t.notes.slice(4).map(n => n.frequency.value), [1046, 1046, 1046]);
});

test("拟音不可用就用简洁提示，保留玩家原选择，下一帧不重复尝试或重演", () => {
  const t = harness({ foley: "unavailable" });
  t.fire(t.el("table-sound"), "click");
  t.render(); t.hand(); t.render(); t.render();
  assert.deepEqual(t.notes.map(n => n.frequency.value), [659, 988, 184, 220]);
  assert.equal(t.el("table-timbre").value, "simple");
  assert(t.el("table-timbre").disabled);
  assert.equal(t.prefs.get("tokengold.table.timbre.v1"), "foley");
  t.view.hand.board = [1, 2, 3]; t.render();
  assert.equal(t.requests.length, 1);
  assert.equal(t.notes.length, 6);
});

test("系统减少动态效果和手动关闭均抑制位移动画；跳过不阻止点击或键盘", () => {
  const t = harness({ reduced: true, audio: false });
  assert.equal(t.el("table-sound").disabled, true);
  assert.equal(t.el("table-motion").disabled, true);
  assert.deepEqual(t.render(), []);
  t.hand();
  assert.deepEqual(t.render(), []);
  t.media.matches = false;
  t.fire(t.media, "change");
  t.view.seats[0].committed_this_hand = 3;
  assert.deepEqual(t.render(), ["table-flying-chip"]);
  t.fire(t.el("table-main"), "pointerdown");
  assert.equal(t.stage.querySelector(".table-flying-chip"), null);
  t.view.hand.board = [1, 2, 3];
  assert.deepEqual(t.render(), Array(3).fill(["table-fx-card", "public-card"]).flat());
  t.fire(t.el("table-main"), "keydown", { key: "Escape" });
  assert.ok(t.runs.every(a => a.cancelled));
  t.fire(t.el("table-motion"), "click");
  assert.equal(t.el("table-motion")["aria-pressed"], "false");
  t.hand(2);
  assert.deepEqual(t.render(), []);
  t.effects.reset();
  assert.equal(t.el("table-main").dataset.timeWarning, undefined);
});

test("公开问搭档复用发言确认，换手、关 AI 或尚未确认不能误发", async () => {
  const t = harness(), sent = [];
  t.env.TokenGoldCompanion = require("../src/shared/companion-presets.js");
  const root = t.env.document.createElement("div");
  const picker = t.effects.mountReactions({ root, send: text => sent.push(text) });
  const [toggle, panel] = root.children;
  const [hint, grid, , , confirm] = panel.children;
  picker.setDisabled(false);
  assert.equal(grid.hidden, true);
  picker.setDisabled(false, "first");
  assert.equal(grid.hidden, false);
  t.fire(toggle, "click");
  t.fire(grid.children[0], "click");
  assert.match(hint.textContent, /全桌可见.*这手怎么看/);
  assert.deepEqual(sent, []);
  picker.setDisabled(false, "next");
  t.fire(confirm, "click");
  assert.deepEqual(sent, []);
  t.fire(toggle, "click");
  t.fire(grid.children[3], "click");
  t.fire(confirm, "click");
  await Promise.resolve();
  assert.deepEqual(sent, ["搭档，来句吐槽？"]);
  picker.setDisabled(false, null);
  t.fire(toggle, "click");
  t.fire(grid.children[0], "click");
  t.fire(confirm, "click");
  assert.deepEqual(sent, ["搭档，来句吐槽？"]);
});

test("提问待发时进入预留状态须重选，预留范围刷新不误发、不动表情", async () => {
  const t = harness(), sent = [];
  const { questions } = t.env.TokenGoldCompanion = require("../src/shared/companion-presets.js");
  const root = t.env.document.createElement("div");
  const picker = t.effects.mountReactions({ root, send: text => sent.push(text) });
  const [toggle, panel] = root.children;
  const [help, group, grid, , confirm] = panel.children;
  const view = {viewer_seat_id:"a",room:{hand_index:1},hand:{hand_id:"h"}};
  picker.setDisabled(false,"h",view);
  t.fire(toggle,"click"); t.fire(group.children[0],"click");
  picker.setDisabled(false,"h",view,"hand");
  assert.equal(confirm.disabled,true);
  t.fire(confirm,"click");
  assert.deepEqual(sent,[]);
  t.fire(group.children[0],"click");
  assert.match(help.textContent,/本手最后 1 次/);
  picker.setDisabled(false,"h",view,"session");
  assert.equal(confirm.disabled,true);
  t.fire(group.children[1],"click");
  assert.match(help.textContent,/整场最后 1 次/);
  picker.setDisabled(false,"h",view,"session");
  assert.equal(confirm.disabled,false);
  t.fire(confirm,"click"); await Promise.resolve();
  assert.deepEqual(sent,[questions[1].text]);
  t.fire(toggle,"click"); t.fire(grid.children[0],"click");
  assert.match(help.textContent,/表情不占用/);
  picker.setDisabled(false,"h",view);
  t.fire(confirm,"click"); await Promise.resolve();
  assert.deepEqual(sent,[questions[1].text,grid.children[0].value]);
});

test("有问 AI 时键盘先进入提问，方向键跟随两列三列，等待同步时仍可选表情", () => {
  const t = harness(), doc = t.env.document;
  t.env.TokenGoldCompanion = require("../src/shared/companion-presets.js");
  const root = doc.createElement("div");
  const picker = t.effects.mountReactions({ root, send: () => assert.fail("导航不能发布") });
  const [toggle, panel] = root.children;
  const [,group,grid,cancel] = panel.children;
  const move = (key, target) => {
    const event = Object.assign(new Event("keydown",{cancelable:true}),{key});
    Object.defineProperty(event,"target",{value:doc.activeElement});
    root.dispatchEvent(event);
    assert.equal(doc.activeElement,target);
    assert.equal(event.defaultPrevented,true);
  };
  picker.setDisabled(false,"h");
  t.fire(toggle,"click");
  assert.equal(doc.activeElement,group.children[0]);
  move("ArrowDown",group.children[2]);
  move("ArrowDown",grid.children[0]);
  move("ArrowRight",grid.children[1]);
  move("ArrowRight",grid.children[2]);
  move("ArrowUp",group.children[3]);
  move("ArrowRight",grid.children[0]);
  move("ArrowLeft",group.children[3]);
  t.fire(cancel,"click");
  picker.setDisabled(false,"h",undefined,null,true);
  t.fire(toggle,"click");
  assert.equal(doc.activeElement,grid.children[0]);
  move("ArrowUp",grid.children[3]);
});

test("替换确认绑定具体排队序号，换成同文的新问题也须重选，预留额度和替换同时可见", async () => {
  const t = harness(), sent = [];
  const { questions } = t.env.TokenGoldCompanion = require("../src/shared/companion-presets.js");
  const root = t.env.document.createElement("div");
  const picker = t.effects.mountReactions({ root, send: text => sent.push(text) });
  const [toggle,panel] = root.children;
  const [hint,group,grid,,confirm] = panel.children;
  const view = {viewer_seat_id:"a",room:{hand_index:1},hand:{hand_id:"h"},messages:[]};
  const sync = (n, locked=false) => {
    view.messages = [{sequence:n,hand_index:1,seat_id:"a",speaker_type:"PLAYER",text:questions[1].text}];
    view.question_progress = [{sequence:n,state:"waiting"}];
    picker.setDisabled(false,"h",view,"session",locked);
  };
  picker.setDisabled(false,"h",view,"session");
  t.fire(toggle,"click");
  t.fire(group.children[0],"click");
  sync(5);
  assert.match(hint.textContent,/重新选择/);
  assert.equal(confirm.disabled,true);
  t.fire(group.children[0],"click");
  assert.equal(confirm.textContent,"替换并提问");
  assert.match(hint.textContent,/将替换等待中的「算代价」.*仍公开.*整场最后 1 次/);
  sync(5);
  assert.equal(confirm.disabled,false);
  sync(7);
  assert.equal(confirm.disabled,true);
  t.fire(confirm,"click");
  assert.deepEqual(sent,[]);
  t.fire(group.children[0],"click");
  sync(7,true);
  assert.ok(group.children.every(item => item.disabled));
  assert.match(hint.textContent,/正在同步提问/);
  t.fire(group.children[2],"click");
  t.fire(confirm,"click");
  assert.deepEqual(sent,[]);
  t.fire(grid.children[0],"click");
  sync(8);
  assert.equal(group.children[0].disabled,false);
  t.fire(confirm,"click");
  await Promise.resolve();
  assert.deepEqual(sent,["👏"]);
});

test("问搭档只锁本席同手的在途原句，提示等待问题会被替换，回执不自动解锁旧选择", async () => {
  const t = harness(), sent = [];
  const { questions } = t.env.TokenGoldCompanion = require("../src/shared/companion-presets.js");
  const root = t.env.document.createElement("div");
  const picker = t.effects.mountReactions({ root, send: text => sent.push(text) });
  const [toggle, panel] = root.children;
  const [help, group, grid, , confirm] = panel.children;
  const view = { viewer_seat_id: "a", room:{hand_index:4}, hand:{hand_id:"hand"},
    messages:questions.map((q,i)=>({ hand_index:4, seat_id:"a", sequence:i+5, speaker_type:"PLAYER", text:q.text })),
    question_progress:[{sequence:5,state:"active"},{sequence:6,state:"waiting"},{sequence:7,state:"replaced"}] };
  const sync = () => picker.setDisabled(false, "hand", view);
  sync();
  assert.match(group.children[0].textContent, /看局势.*评估中/);
  assert.match(group.children[1].textContent, /算代价.*等待中/);
  t.fire(toggle, "click");
  for (const button of group.children.slice(0,2)) {
    t.fire(button, "click");
    assert.equal(confirm.disabled, true);
    assert.match(help.textContent, /暂不重复/);
    t.fire(confirm,"click");
    assert.deepEqual(sent, []);
  }
  t.fire(group.children[3], "click");
  assert.equal(confirm.disabled,false);
  assert.match(help.textContent, /替换.*算代价/);
  t.fire(group.children[1], "click");
  view.question_progress.pop(); view.question_progress.pop(); sync();
  assert.equal(confirm.disabled,true);
  t.fire(confirm, "click");
  t.fire(group.children[1], "click");
  assert.match(help.textContent, /当前评估结束/);
  t.fire(confirm,"click");
  await Promise.resolve();
  assert.deepEqual(sent, [questions[1].text]);
  const [source] = view.messages;
  for (const changed of [{hidden:true},{hand_index:3},{seat_id:"b"},{speaker_type:"SEAT_AI"}]) {
    view.messages[0] = { ...source,...changed }; sync();
    assert.equal(group.children[0].textContent, "看局势");
  }
  view.messages[0] = source; sync();
  t.fire(toggle, "click");
  t.fire(grid.children[0], "click");
  t.fire(confirm,"click");
  await Promise.resolve();
  assert.equal(sent[1],"👏");
  picker.reset();
  assert.equal(group.children[0].textContent, "看局势");
});

function reactionHarness(send) {
  const t = harness();
  const doc = t.env.document;
  const root = doc.createElement("div");
  const picker = t.effects.mountReactions({ root, send });
  const [toggle, panel] = root.children;
  const [hint, grid, cancel, confirm] = panel.children;
  const click = node => t.fire(node, "click");
  return { ...t, doc, root, picker, toggle, panel, hint, options: grid.children, cancel, confirm, click };
}

test("表情需明确公开发送，选择、取消、Escape、焦点移出和换房都不会误发", () => {
  const sent = [];
  const t = reactionHarness(emoji => sent.push(emoji));
  assert.equal(t.toggle.disabled, true);
  t.click(t.toggle);
  assert.ok(t.panel.hidden);
  t.picker.setDisabled(false);
  t.click(t.toggle);
  assert.match(t.hint.textContent, /全桌可见.*一次发言/);
  assert.equal(t.toggle["aria-expanded"], "true");
  assert.equal(t.doc.activeElement, t.options[0]);
  assert.ok(t.confirm.disabled);
  assert.equal(t.options.length, 6);
  assert.ok([t.toggle, t.confirm, t.cancel, ...t.options].every(n => n.type === "button"));
  const key = Object.assign(new Event("keydown", { cancelable: true }), { key: "ArrowDown" });
  Object.defineProperty(key, "target", { value: t.options[0] });
  t.root.dispatchEvent(key);
  assert.equal(t.doc.activeElement, t.options[3]);
  t.click(t.options[3]);
  assert.equal(t.confirm.disabled, false);
  t.click(t.options[1]);
  assert.equal(t.options[3]["aria-pressed"], "false");
  assert.equal(t.options[1]["aria-pressed"], "true");
  assert.ok(t.confirm.textContent.includes(t.options[1].value));
  const esc = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  t.root.dispatchEvent(esc);
  assert.equal(esc.defaultPrevented, true);
  assert.equal(t.doc.activeElement, t.toggle);
  assert.ok(t.panel.hidden);
  for (const dismiss of [() => t.click(t.cancel), () => t.fire(t.doc, "pointerdown"),
    () => t.fire(t.doc, "focusin"), () => t.effects.reset(), () => t.picker.setDisabled(true)]) {
    t.click(t.toggle);
    assert.ok(!t.panel.hidden && t.confirm.disabled);
    t.click(t.options[2]);
    dismiss();
    assert.ok(t.panel.hidden);
    assert.ok(t.confirm.disabled);
    t.click(t.confirm);
  }
  assert.deepEqual(sent, []);
});

test("只交给聊天入口一个表情，发送中不能重复提交，失败无重试且不能越过外部禁用", async () => {
  const sent = [];
  let finish;
  const t = reactionHarness(emoji => {
    sent.push(emoji);
    if (sent.length === 2) return Promise.reject(new Error("公开发言结果未知"));
    return new Promise(resolve => { finish = resolve; });
  });
  const send = () => { t.click(t.toggle); t.click(t.options[0]); t.click(t.confirm); };
  t.picker.setDisabled(false);
  send();
  assert.equal(t.toggle.disabled, true);
  assert.equal(t.panel.hidden, true);
  t.picker.setDisabled(false);
  send();
  assert.deepEqual(sent, ["👏"]);
  t.picker.setDisabled(true);
  finish(false);
  await Promise.resolve();
  assert.equal(t.toggle.disabled, true);
  t.picker.setDisabled(false);
  send();
  await Promise.resolve();
  assert.equal(t.toggle.disabled, false);
  assert.deepEqual(sent, ["👏", "👏"]);
  send();
  finish(true);
  await Promise.resolve();
  assert.deepEqual(sent, ["👏", "👏", "👏"]);
  assert.ok(t.panel.hidden && t.confirm.disabled);
});

test("换桌释放旧表情请求的锁，迟到回执不能解锁新发送或抢回新桌焦点", async () => {
  const pending = [];
  const t = reactionHarness(() => new Promise(resolve => pending.push(resolve)));
  function submit() {
    t.click(t.toggle);
    t.click(t.options[0]);
    t.confirm.focus();
    t.click(t.confirm);
    t.doc.activeElement = t.doc.body;
    assert.equal(t.toggle.disabled, true);
  }
  t.render();
  t.picker.setDisabled(false);
  submit();
  t.picker.setDisabled(true);
  t.effects.reset();
  assert.equal(t.toggle.disabled, true);
  t.picker.setDisabled(false);
  assert.equal(t.toggle.disabled, false);
  t.view.room.room_id = "第二桌";
  t.render();
  submit();
  assert.equal(pending.length, 2);
  pending[0](true);
  await Promise.resolve();
  assert.equal(t.toggle.disabled, true);
  assert.equal(t.doc.activeElement, t.doc.body);
  pending[1](true);
  await Promise.resolve();
  assert.equal(t.toggle.disabled, false);
  assert.equal(t.doc.activeElement, t.toggle);
  submit();
  t.view.room.room_id = "第三桌";
  t.render();
  assert.equal(t.toggle.disabled, false);
  pending[2](false);
  await Promise.resolve();
  assert.equal(t.doc.activeElement, t.doc.body);
});

test("等待表情回执时用户离开控件，保留用户的新焦点或空焦点", async () => {
  let finish;
  const t = reactionHarness(() => new Promise(resolve => { finish = resolve; }));
  t.picker.setDisabled(false);
  const draft = t.doc.createElement("input");
  for (const move of [() => draft.focus(), () => t.fire(t.doc, "pointerdown"),
    () => t.fire(t.doc, "focusin"), () => { t.doc.hasFocus = () => false; }]) {
    t.click(t.toggle);
    t.click(t.options[2]);
    t.confirm.focus();
    t.click(t.confirm);
    t.doc.activeElement = t.doc.body;
    move();
    const next = t.doc.activeElement;
    finish(true);
    await Promise.resolve();
    assert.equal(t.doc.activeElement, next);
    assert.equal(t.toggle.disabled, false);
  }
});

test("仅新鲜可见且独立的真人表情在原气泡和头像上反馈，不读隐藏内容或重复播放", () => {
  const t = harness();
  t.hand();
  const seat = t.view.seats[0];
  const post = { sequence: 3, text: "😂", speaker_type: "PLAYER", age_ms: 100 };
  seat.recent_speech.push(post);
  assert.deepEqual(t.render(), []);
  assert.equal(t.stage.querySelector(".seat-bubble").dataset.reaction, "true");
  seat.locally_hidden.ai = true;
  post.sequence++;
  assert.deepEqual(t.render(), ["seat-bubble-text", "seat-avatar", "table-fx-ring", ...Array(5).fill("table-fx-spark")]);
  assert.deepEqual(t.render(), []);
  post.sequence++;
  post.text = "😂 好牌";
  assert.deepEqual(t.render(), []);
  assert.equal(t.stage.querySelector(".seat-bubble").dataset.reaction, undefined);
  post.text = "👏";
  post.age_ms = 3100;
  post.sequence++;
  assert.deepEqual(t.render(), []);
  post.age_ms = 0;
  t.media.matches = true;
  post.sequence++;
  assert.deepEqual(t.render(), []);
  assert.equal(t.stage.querySelector(".seat-bubble").dataset.reaction, "true");
  t.media.matches = false;
  Object.defineProperty(post, "text", { get() { assert.fail("隐藏内容不能参与表情判定"); } });
  for (const mode of ["player", "seat", "entry"]) {
    post.sequence++;
    seat.locally_hidden = { [mode]: true };
    post.hidden = mode === "entry";
    assert.deepEqual(t.render(), []);
    assert.equal(t.el("table-main").dataset.timeWarning, "false", "没有被动效降级处理捕获的异常");
    assert.equal(t.stage.querySelector(".seat-bubble").dataset.reaction, undefined);
  }
});

function motionRuns(t, name, effect) {
  return t.runs.filter(a => a.target.className === name && (!effect || a.target.dataset.effect === effect));
}

test("四席发牌以庄家下一位为首，跳过空席和暂离，庄标只在真实换庄时移动", () => {
  const t = harness();
  t.view.seats = [t.player(3), t.player(0), t.player(2), t.player(1)];
  const [four, one, three] = t.view.seats;
  three.in_hand = false;
  four.is_dealer = true;
  t.hand();
  t.render();
  one.is_dealer = true;
  four.is_dealer = false;
  t.hand(2);
  t.render();
  const deal = motionRuns(t, "table-fx-card", "deal");
  assert.deepEqual(deal.map(a => a.timing.delay), [24,126,48,150,0,102]);
  assert.equal(motionRuns(t, "table-fx-dealer").length, 1);
  assert.deepEqual(t.render(), []);
  for (const a of deal) {
    assert.equal(a.target.textContent, undefined);
    assert.equal(a.target["aria-hidden"], "true");
    assert.deepEqual(Object.keys(a.target.dataset), ["effect"]);
  }
  t.fire(t.env, "resize");
  assert.equal(t.stage.children.length, 2);
  assert(deal.every(a => a.cancelled));
  t.view.room.private_cards = 3;
  t.hand(3);
  t.render();
  assert.deepEqual(motionRuns(t, "table-fx-card", "deal").slice(6).map(a => a.timing.delay),
    [24,126,226,48,150,250,0,102,202]);
  assert.equal(motionRuns(t, "table-fx-dealer").length, 1);
});

test("不同席位的筹码和声音逐笔对齐，同席只保留最新标签，断档和重复不补飞", () => {
  const t = tableWithAudio();
  t.view.seats.reverse();
  t.view.hand.board.push("Ac", "Qc", "Ts");
  t.advance({ seat: 1, action: "call" }, null, { seat: 2, action: "bet" });
  const starts = motionRuns(t, "table-flying-chip");
  assert.deepEqual(starts.map(a => [a.target.dataset.move, a.timing.delay]), [["call",0],["bet",236]]);
  assert.deepEqual(t.clips.slice(0,2).map(clip => clip.at), starts.map(a => 2 + a.timing.delay / 1000));
  assert.deepEqual(motionRuns(t, "table-fx-card","flip").map(a => a.timing.delay), [90,130,170]);
  assert.deepEqual(motionRuns(t, "public-card").map(a => [a.timing.duration, a.timing.easing]),
    Array(3).fill([235,"linear"]));
  const captions = motionRuns(t, "table-fx-caption");
  assert.deepEqual(captions.map(a => a.target.textContent), ["跟注","下注"]);
  t.advance({ seat: 1, action: "raise" }, { seat: 1, action: "call", all_in: true });
  assert.equal(motionRuns(t, "table-fx-caption").length, 3);
  assert.equal(captions[0].cancelled, true);
  assert.equal(captions[1].cancelled, undefined);
  captions[0].oncancel();
  assert.deepEqual(t.stage.querySelectorAll(".table-fx-caption").map(n => n.textContent), ["下注","全下"]);
  t.view.seats[1].committed_this_hand = 70;
  assert.deepEqual(t.render(), []);
  t.advance("call",null,null,null,null,null,null,null,"bet");
  assert.equal(motionRuns(t, "table-flying-chip").length, 4);
  t.env.document.hidden = true;
  t.fire(t.env.document, "visibilitychange");
  assert.equal(t.stage.children.length, 2);
  assert(t.runs.every(a => a.cancelled));
  t.env.document.hidden = false;
  assert.deepEqual(t.render(), []);
});

test("看牌只翻本席已画正面，弃牌只飞对应数量的空白背面，减少动态无残留", () => {
  const t = tableWithAudio();
  t.view.room.private_cards = 3;
  t.view.seats[1].painted = true; // 即使旧画面残留正面，旁观者的看牌动作也不能翻面
  t.advance("look");
  assert.equal(motionRuns(t, "table-fx-card").length, 0);
  t.advance({ seat: 1, action: "look" });
  assert.equal(motionRuns(t, "table-fx-card").length, 0);
  t.view.seats[0].painted = true;
  t.advance({ seat: 1, action: "look" });
  assert.deepEqual(motionRuns(t, "table-fx-card", "flip").map(a => a.timing.delay), [0,48,96]);
  t.advance("raise", {seat:1,action:"fold"});
  const folds = motionRuns(t,"table-fx-card","fold");
  assert.deepEqual(folds.map(a => a.timing.delay), [90,108,126]);
  assert(folds.every(a => a.target.textContent === undefined));
  assert.deepEqual(motionRuns(t,"table-fx-caption").slice(-2).map(a => a.target.textContent), ["升档","弃牌"]);
  t.media.matches = true;
  t.fire(t.media,"change");
  assert.equal(t.stage.children.length, 2);
  const n = t.runs.length;
  t.advance("compare");
  assert.equal(t.runs.length,n);
  assert.equal(t.names().at(-1), "compare");
});

test("已公开摊牌先翻再分，每份在落点庆祝，提前切走取消未播放的收池声", () => {
  const t = tableWithAudio();
  t.view.seats[1].painted = true;
  Object.assign(t.view.hand, { status:"complete", settlement:{winner_ids:["player0","player1"]} });
  t.advance("call");
  const payouts = motionRuns(t,"table-flying-chip").filter(a=>a.target.dataset.trip === "collect");
  assert.deepEqual(payouts.map(a=>a.timing.delay), [373,608]);
  assert.equal(t.clips.at(-1).at, 2.373);
  assert.deepEqual(motionRuns(t,"table-fx-ring","winner").map(a=>a.timing.delay), [648,883]);
  assert.equal(motionRuns(t,"table-fx-spark","winner").length,18);
  assert.equal(motionRuns(t,"table-fx-rim").length,1);
  t.fire(t.el("table-main"),"pointerdown");
  assert.equal(t.clips.at(-1).detached,true);
  assert.equal(t.stage.children.length,2);
});

test("三到四席分池逐笔有声，简洁音和拟音的收池数目都跟随赢家数", () => {
  const sample = createFoley({ createBuffer(_channels, length, rate) {
    const data = new Float32Array(length);
    return { rate, getChannelData: () => data };
  } });
  const stacks = n => sample("split", [], 0, n);
  const burst = (s, ms) => s.getChannelData(0).slice(ms*32, (ms+55)*32).some(x=>Math.abs(x)>.006);
  assert.notEqual(stacks(2),stacks(3));
  assert.notEqual(stacks(3),stacks(4));
  assert.equal(burst(stacks(3),466),false);
  assert.equal(burst(stacks(4),466),true);
  for (const n of [2,3,4]) for (const simple of [false,true]) {
    const t = tableWithAudio({ saved: { timbre: simple ? "simple" : "foley" } });
    while (t.view.seats.length < n) t.view.seats.push(t.player(t.view.seats.length));
    t.effects.reset();
    t.render();
    Object.assign(t.view.hand,{status:"complete",settlement:{winner_ids:t.view.seats.map(s=>s.player_id)}});
    t.render();
    const runs = motionRuns(t,"table-flying-chip");
    assert.equal(runs.length,n);
    assert.equal(motionRuns(t,"table-fx-spark","winner").length, n * 9);
    for (const [i, a] of runs.entries()) {
      const ms = i * (n === 2 ? 235 : 135);
      assert.equal(a.timing.delay,140 + ms);
      if (simple) assert.equal(Math.round((t.notes[2+i*2].startAt-2)*1000), 140+ms);
      else {
        assert.equal(t.clips.length,1);
        assert.equal(t.clips[0].at,2.14);
        assert.deepEqual(t.clips[0].buffer.getChannelData(0),stacks(n).getChannelData(0));
        assert(burst(stacks(n),ms));
      }
    }
  }
});

test("一帧内同时翻牌和自己搭档发言，桌边提醒与声音共用延迟，跳过不播旧话", () => {
  const t = tableWithAudio({saved:{"chat-sound":"ai"}});
  t.view.hand.board = ["2c","9d","Qc"];
  t.view.seats[0].recent_speech.push({sequence:2, age_ms:50, speaker_type:"SEAT_AI"});
  t.advance(null);
  const voice = t.notes.find(n=>n.frequency.value === 494);
  const tick = motionRuns(t,"table-fx-ring","speech");
  assert.equal(tick.length,1);
  assert.equal(voice.startAt,2.42);
  for (const e of [tick[0],motionRuns(t,"table-companion")[0],motionRuns(t,"seat-bubble")[0]]) {
    assert.equal(e.timing.delay,420);
  }
  t.fire(t.el("table-main"), "keydown", {key:"Escape"});
  assert(voice.detached);
  assert(tick[0].cancelled);
  assert.deepEqual(t.render(),[]);
});

test("最后一秒只在本人计时内高亮，跳过后切换房间不复用旧提示", () => {
  const t=tableWithAudio();
  Object.assign(t.view.action_panel,{is_actor:true,legal_actions:["call"]});
  t.render(4300);
  assert.deepEqual(t.render(1200),["action-deadline"]);
  assert.equal(t.el("table-main").dataset.timeFinal,"true");
  assert.deepEqual(t.render(1050),[]);
  t.view.room.room_id = "new";
  t.view.action_panel.is_actor=false;
  t.render();
  assert.equal(t.el("table-main").dataset.timeFinal,"false");
  t.effects.reset();
  assert.equal(t.el("table-main").dataset.timeFinal,undefined);
});

test("冷启动同帧合成两段声音，第一笔投入和翻面都等到合成结束再取同一起点", () => {
  const t = tableWithAudio({foley:"cold"});
  t.view.hand.board.push("Ac", "Qc", "Ts");
  t.advance("call",null);
  assert.equal(t.env.performance.time,830);
  assert.equal(t.clips.length,2);
  assert(t.clips.every(c=>Math.abs(c.at-2.03)<.0001));
  const runs = t.runs.filter(a=>a.target.dataset.trip || a.target.className==="public-card");
  assert.equal(runs.length,4);
  assert(runs.every(a=>a.startTime===830));
  assert.deepEqual(runs.map(a=>a.timing.delay),[0,90,130,170]);
});
