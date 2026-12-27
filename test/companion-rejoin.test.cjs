"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { questions } = require("../src/shared/companion-presets.js");
const { gameSnapshot, snapshot, DRIVER_LIMITS } = require("../src/host/game-ai-contract.cjs");

const table = fs.readFileSync(require.resolve("../web/table/table.js"), "utf8");
const sendSource = table.match(/^async function sendSpeech\(reaction\)[\s\S]*?^}/m)[0];

function screen() {
  const sent = [], errors = [], input = { value: "" };
  const state = { sessionToken: "s", view: { hand: { hand_id: "h1", status: "active" }, action_panel: {} } };
  const view = {
    TokenGoldCompanion: { questions }, state, sent, errors, input,
    el: () => input, canSpeak: () => true, clearError() {}, updateCounter() {}, refresh() {},
    showError: (_, e) => errors.push(e.message), graphemeLength: s => Array.from(s).length,
    AbortController, setTimeout, clearTimeout, pendingSpeech: null, uncertainSpeech: null, speechEditRevision: 0,
    async act(command, payload) {
      assert.equal(command, "chat.say");
      sent.push(payload);
      if (view.beforeReply) await view.beforeReply();
      if (view.failure) throw view.failure;
    },
  };
  vm.runInNewContext(sendSource, view);
  return view;
}

for (const typed of [false, true]) {
  test((typed ? "手输" : "快捷") + "提问丢回执，本手复用原请求，跨手同一句单独发送", async () => {
    for (const { text } of questions) {
      const v = screen();
      v.input.value = text;
      const send = () => v.sendSpeech(typed ? undefined : text);
      v.failure = new Error("lost");
      assert.equal(await send(), false);
      assert.equal(v.sent.length, 1);
      assert.match(v.errors[0], /不会自动重发/);
      v.beforeReply = () => { v.state.view.hand = { hand_id: "h2", status: "active" }; };
      assert.equal(await send(), false);
      assert.equal(v.sent.length, 2);
      assert.equal(v.input.value, text);
      v.failure = null;
      assert.equal(await send(), true);
      const [first, retry, fresh] = v.sent;
      assert.deepEqual(v.sent.map(p => p.question_hand_id), ["h1", "h1", "h2"]);
      assert.equal(first.idempotency_key, retry.idempotency_key);
      assert.notEqual(retry.idempotency_key, fresh.idempotency_key);
      assert.equal(v.input.value, typed ? "" : text);
    }
  });
}

test("手输和快捷预设成功都等发送后的牌桌视图，刷新被替换时不重复快捷发送，聊天不受阻", async () => {
  for (const typed of [true,false]) {
    const v = screen();
    v.input.value = questions[0].text;
    assert.equal(await v.sendSpeech(typed ? undefined : questions[0].text),true);
    assert.equal(v.state.questionSync?.hand,"h1");
    assert.equal(await v.sendSpeech(questions[0].text),false);
    assert.equal(await v.sendSpeech(questions[1].text),false);
    v.input.value = "普通公开聊天";
    assert.equal(await v.sendSpeech(),true);
    assert.equal(await v.sendSpeech("👏"),true);
    assert.equal(await v.sendSpeech(questions[0].text),false);
    v.state.view.hand.hand_id = "h2";
    assert.equal(await v.sendSpeech(questions[0].text),true);
    assert.deepEqual(v.sent.map(m => m.text),[questions[0].text,"普通公开聊天","👏",questions[0].text]);
  }
});

test("快捷提问在发言回执与新视图之间仍锁定，用户无需再点一次", async () => {
  const v = screen(), started = Promise.withResolvers(), next = Promise.withResolvers();
  v.refresh = () => { started.resolve(); return next.promise; };
  v.canSpeak = () => !v.pendingSpeech;
  const first = v.sendSpeech(questions[0].text);
  await started.promise;
  assert.ok(v.pendingSpeech);
  assert.equal(await v.sendSpeech(questions[0].text),false);
  next.resolve();
  assert.equal(await first,true);
  assert.equal(v.pendingSpeech,null);
  assert.equal(v.sent.length,1);
});

test("迟到提问被服务器拒收后保留草稿，不悄悄重发到新手", async () => {
  const v = screen();
  v.input.value = questions[0].text;
  v.failure = Object.assign(new Error("expired"), { code: "hand_mismatch", status: 409 });
  assert.equal(await v.sendSpeech(), false);
  assert.match(v.errors[0], /已经结束.*未发送/);
  assert.equal(v.input.value, questions[0].text);
  assert.equal(v.uncertainSpeech, null);
  assert.equal(v.sent.length, 1);
});

test("一般聊天和表情仍按原房间去重，回执未明时换手不重复发言", async () => {
  for (const reaction of [undefined, "👏"]) {
    const v = screen();
    v.input.value = "搭档，这手怎么看？多说点";
    v.failure = new Error("lost");
    await v.sendSpeech(reaction);
    v.state.view.hand.hand_id = "h2";
    v.failure = null;
    assert.equal(await v.sendSpeech(reaction), true);
    assert.ok(v.sent.every(p => !Object.hasOwn(p, "question_hand_id")));
    assert.equal(v.sent[0].idempotency_key, v.sent[1].idempotency_key);
  }
});

function busyTable() {
  return {
    ai_profile: { identity: { persona: "笑".repeat(3000) } },
    model_context: {
      schema: "tokengame.seat-ai-context.v1",
      source_event: { question_event_id: "q" },
      timeline_total: 40, timeline_truncated: false,
      timeline: Array.from({length:40}, (_,i) => ({
        event_id: i ? String(i) : "q",
        payload: { text: i ? "汉".repeat(340) : questions[0].text },
      })),
    },
  };
}
const rejected = e => e.code === "driver_input_invalid";

test("附本机人格后按最终字节限额重算，保留待答问题、最新整条发言和原始总数", () => {
  const input = busyTable(), original = structuredClone(input);
  assert.ok(Buffer.byteLength(JSON.stringify(input.model_context)) < 44 * 1024);
  assert.throws(() => snapshot(input), rejected);
  const wire = gameSnapshot(input);
  const { model_context: out, ai_profile } = JSON.parse(wire);
  assert.ok(Buffer.byteLength(wire) <= DRIVER_LIMITS.contextBytes);
  assert.equal(out.timeline_truncated, true);
  assert.equal(out.timeline_total, 40);
  assert.ok(out.timeline.length > 1 && out.timeline.length < 40);
  assert.deepEqual(out.timeline[0], original.model_context.timeline[0]);
  assert.deepEqual(out.timeline.slice(1), original.model_context.timeline.slice(1-out.timeline.length));
  assert.deepEqual(ai_profile, original.ai_profile);
  assert.deepEqual(input, original);
  const next = original.model_context.timeline[40-out.timeline.length];
  const expanded = { ...out, timeline: [out.timeline[0], next, ...out.timeline.slice(1)] };
  assert.throws(() => snapshot({ model_context: expanded, ai_profile }), rejected);
});

test("能放下的原样保留，不能用裁剪绕过原输入校验或其他协议上限", () => {
  const small = busyTable();
  delete small.ai_profile;
  assert.equal(gameSnapshot(small), snapshot(small));
  for (const modify of [
    c => { c.timeline[1].credential = "blocked"; },
    c => { Object.defineProperty(c.timeline[1], "unsafe", { get() { throw Error("getter invoked"); } }); },
    c => { c.timeline[0].payload.text = "z".repeat(49152); },
    c => { c.schema = "custom"; },
    c => { c.timeline_total = 39; },
    c => { c.timeline_total = 100; c.timeline.push(...c.timeline.slice(1, 13)); },
    c => { delete c.timeline_total; },
  ]) {
    const input = busyTable();
    modify(input.model_context);
    assert.throws(() => gameSnapshot(input), rejected);
  }
});
