"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../web/table/practice.mjs"), "utf8");
const body = source.slice(source.indexOf("function practiceCue("), source.indexOf("const audio = practiceAudio("));
const { practiceCue, practiceAudio, practiceClips, practiceResultAt } =
  vm.runInNewContext(body + "\n({practiceCue,practiceAudio,practiceClips,practiceResultAt})",
    { TokenGoldTableMotion: require("../web/table/table-motion.js") });

test("训练的结果亮起与结果音等待最后一张落定，不按旧固定延时抢先", () => {
  assert.equal(practiceResultAt([{name:"all_in"},{name:"board",flips:[0,40,80,170,295],delay:100}]),630);
  assert.equal(practiceResultAt([{name:"call"},{name:"board",flips:[0],delay:100}]),335);
  assert.equal(practiceResultAt([{name:"fold"}]),255);
  assert.equal(practiceResultAt([]),0);
});

test("反馈只来自本次已确认的操作，重开与撤回不会误播结算或上一步", () => {
  const initial = { hand:{ board: [], status:"active" }, history:[] };
  const after = (type, paid = 0, board = []) => ({
    history:[{ action:{ type }, paid }], hand:{ board, status:"active" },
  });
  const done = { ...after("fold"), hand:{ board:[], status:"complete" }, net:-1 };
  assert.equal(practiceCue("start", null, initial), "deal");
  assert.equal(practiceCue("retry", done, initial), "deal");
  assert.equal(practiceCue("next", done, initial), "deal");
  assert.equal(practiceCue("undo", done, initial), "undo");
  for (const op of ["revisit", "repeat_decision", "restore"]) {
    assert.equal(practiceCue(op, done, initial), "undo");
    assert.equal(practiceCue(op, initial, done), "undo");
  }
  assert.equal(practiceCue("move", initial, initial), "");
  assert.equal(practiceCue("move", initial, after("look")), "reveal");
  assert.equal(practiceCue("move", initial, after("compare", 4)), "wager");
  assert.equal(practiceCue("bot", initial, after("call", 7, ["5d","2s","Tc"])), "board");
  assert.equal(practiceCue("bot", initial, after("check")), "check");
  assert.equal(practiceCue("bot", initial, after("fold")), "fold");
  for (const [net, cue] of [[-2,"lose"], [0,"tie"], [4,"win"]]) {
    assert.equal(practiceCue("move",initial,{...done, net}),cue);
  }
});

test("练习由本次回执安排声音，动作与多街并存，升档和轮次不模拟公牌", () => {
  const before = { hand: { board: [], round: 1, seats: [{ id: "p1", stack: 15 }] } };
  const view = { config: { game: "holdem" }, hand: { board: [] }, history: [] };
  const names = cue => structuredClone(practiceClips(cue, before, view));
  assert.deepEqual(names("deal"), [{ name: "deal" }]);
  assert.deepEqual(names("undo"), []);
  view.history.push({ action: { type: "call", playerId: "p1" }, paid: 15 });
  view.hand.board = [1, 2, 3, 4, 5];
  assert.deepEqual(names("win"), [{ name: "all_in" },
    { name: "board", flips: [0, 40, 80, 170, 295], delay: 100 }]);
  view.config.game = "zhajinhua";
  view.hand = { board: [], round: 2 };
  assert.deepEqual(names("deal"), [{ name: "dealThree" }]);
  view.history[0].action.type = "raise_stake";
  assert.deepEqual(names("wager"), [{ name: "raise" }, { name: "round", delay: 125 }]);
  view.hand.round = 1;
  view.history[0].action.type = "compare";
  assert.deepEqual(names("lose"), [{ name: "compare" }]);
});

function button() {
  return {
    attrs:{ "aria-pressed":"false" },
    getAttribute(k) { return this.attrs[k]; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(k, fn) { this[k] = fn; },
  };
}

function fixture(state = "running", extras = {}) {
  const control = button(), label = {};
  const contexts = [];
  class Channel {
    constructor() {
      this.state = state;
      this.voices = [];
      this.currentTime = .01;
      contexts.push(this);
    }
    close() { this.state = "closed"; return Promise.resolve(); }
    resume() { return new Promise(resolve => { this.ready = () => { this.state = "running"; resolve(); }; }); }
    createGain() {
      return { connect() {}, disconnect() {}, gain:{
        setValueAtTime() {}, linearRampToValueAtTime(value) { assert.ok(value > 0 && value <= .05); },
        exponentialRampToValueAtTime() {},
      }};
    }
    createOscillator() {
      const voice = { frequency:{setValueAtTime() {}}, connect() {},
        disconnect() { this.released = true; }, start(t) { this.time = t; },
        stop(t) { this.end = t; } };
      this.voices.push(voice);
      return voice;
    }
  }
  const sounds = practiceAudio(control, label, {AudioContext:Channel, ...extras});
  return { control, label, contexts, sounds };
}

test("不自动开声，逐次播放短音，暂停、静音和关闭立即收尾，重开不串入旧声源", async () => {
  const { control, contexts, sounds } = fixture();
  sounds.play("deal");
  assert.equal(contexts.length, 0);
  await control.click();
  const first = contexts[0];
  assert.equal(control.getAttribute("aria-pressed"), "true");
  assert.deepEqual(first.voices, []);
  sounds.play("undo");
  assert.deepEqual(first.voices, []);
  sounds.play("board");
  assert.equal(first.voices.length, 3);
  assert.ok(first.voices.every(n => n.time < n.end && n.end < .5));
  first.voices[0].onended();
  assert.ok(first.voices[0].released);
  sounds.silence();
  assert.ok(first.voices.every(n => n.released));
  sounds.play("win");
  assert.equal(first.voices.length, 7);
  await control.click();
  assert.equal(first.state, "closed");
  assert.ok(first.voices.every(n => n.released));
  assert.equal(control.getAttribute("aria-pressed"), "false");
  sounds.play("fold");
  assert.equal(first.voices.length, 7);
  await control.click();
  sounds.play("fold");
  assert.equal(contexts[1].voices.length, 2);
  sounds.close();
  assert.equal(contexts[1].state, "closed");
  assert.ok(contexts[1].voices.every(n=>n.released));
});

test("练习拟音与胜负短提示不抢声，暂停取消未来声音，设备拒绝采样后保留原短音", async () => {
  const t = fixture("running", { TokenGoldTableFoley: require("../web/table/table-foley.js") });
  await t.control.click();
  const audio = t.contexts[0];
  audio.createBuffer = (_mono, n) => ({ getChannelData: () => new Float32Array(n) });
  audio.createBufferSource = () => audio.createOscillator();
  const before = { hand: { seats: [], board: [1, 2, 3] } };
  const after = { config: { game: "holdem" }, hand: { status: "complete", board: [1, 2, 3, 4, 5] },
    history: [{ action: { type: "all_in" }, paid: 25 }] };
  t.sounds.play("lose", before, after);
  assert.equal(audio.voices.length, 4);
  assert(audio.voices[0].buffer && audio.voices[1].buffer);
  assert(audio.voices[1].time > audio.voices[0].time);
  assert(audio.voices[2].time > audio.voices[1].time + .15);
  t.sounds.silence();
  assert(audio.voices.every(n => n.released));
  audio.createBufferSource = () => { throw Error("设备不支持采样"); };
  t.sounds.play("deal", null, { ...after, hand: { status: "active" } });
  assert.equal(audio.voices.length, 6);
  assert.equal(t.control.getAttribute("aria-pressed"), "true");
  t.sounds.close();
  assert(audio.voices.every(n => n.released));
});

test("等待浏览器解锁期间可取消，晚到许可不能重新开启声音", async () => {
  const { control, contexts, sounds } = fixture("suspended");
  const pending = control.click();
  sounds.play("reveal");
  assert.equal(contexts[0].voices.length, 0);
  await control.click();
  contexts[0].ready();
  await pending;
  assert.equal(control.getAttribute("aria-pressed"), "false");
  sounds.play("board");
  assert.equal(contexts[0].voices.length, 0);
  const next = control.click();
  contexts[1].ready();
  await next;
  assert.equal(control.getAttribute("aria-pressed"), "true");
  sounds.close();
});

test("无音频设备或合成失败时保持静音，不向对局抛错", async () => {
  const buttonWithoutDevice = button(), label = {};
  const muted = practiceAudio(buttonWithoutDevice, label, {});
  await buttonWithoutDevice.click();
  muted.play("wager");
  assert.equal(label.textContent, "不可用");
  assert.equal(buttonWithoutDevice.getAttribute("aria-pressed"), "false");
  const { control, contexts, sounds } = fixture();
  await control.click();
  contexts[0].createGain = () => { throw new Error("设备故障"); };
  sounds.play("win");
  assert.equal(control.getAttribute("aria-pressed"), "false");
  assert.equal(contexts[0].state, "closed");
});
