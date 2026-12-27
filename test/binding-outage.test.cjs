"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost, BROWSER_ACTIONS } = require("../src/host/table-web-host.cjs");
const { pendingQuestion, questions } = require("../src/shared/companion-presets.js");

// 真实命令链，纯内存，手动驱动领取与回填。没有服务器、网络或模型。
async function setup(t) {
  let clock = 1000;
  const now = () => clock;
  const surface = new CommandSurface({ now, deckFactory: standardDeck });
  const core = new InProcessCoreClient({ surface });
  const host = new TableWebHost({ core, now, modelBindingEnabled: true });
  t.after(() => host.stop());
  const send = (s, name, args = {}) => surface.dispatch(name, host.injected(name, s, args));
  async function enter(result) {
    const s = await host.openSession(host.custody.bindFromResult(result), result.room);
    host.stopSweeper();
    send(s, "room.confirm_public_scope", { acknowledged: true });
    send(s, "seat.ready", { ready: true });
    return s;
  }
  const first = surface.dispatch("room.create", { player_id: "A", table_rules_version: "rules" });
  const a = await enter(first);
  const b = await enter(surface.dispatch("room.join", { player_id: "B", invite_code: first.invite_code }));
  surface.dispatch("hand.evaluate_start");
  clock += TABLE_LIFECYCLE_V1.readyCountdownMs;
  assert.equal(surface.dispatch("hand.start_if_due").started, true);
  const timeline = () => surface.dispatch("view.timeline").timeline;
  const say = text => {
    send(a, "chat.say", { text, idempotency_key: "chat-" + timeline().length });
    return timeline().at(-1).event_id;
  };
  async function post(method, params) {
    let reply;
    await host[method]({ writeHead(code) { assert.equal(code, 200); }, end(bytes) { reply = JSON.parse(bytes); } },
      { session_token: a.token, ...params });
    return reply;
  }
  const bind = async key => (await post("postModelBind",
    { acknowledged: true, binding_request_id: "binding-outage-request-" + key })).binding.binding_id;
  const recover = async expected_binding_id => (await post("postModelRecover",
    { acknowledged: true, expected_binding_id })).binding.binding_id;
  const unbind = expected_binding_id => post("postModelUnbind", { expected_binding_id });
  const model = async (binding_id, name, params = {}) => {
    const response = await host.modelCommand(name, params, { seat_handle: a.seat_handle, binding_id });
    assert.equal(response.ok, true, response.body.code);
    return response.body.result;
  };
  const claim = async id => (await model(id, "ai.take_intents")).intents;
  const start = async id => {
    const items = await claim(id);
    assert.equal(items.length, 1, "本席应有且只有一项可领取工作");
    return model(id, "ai.start", { intent_id: items[0].intent_id });
  };
  const state = (s = a) => surface.dispatch("view.seat", { seat_id: s.seat_id }).ai;
  return { host, core, send, a, b, state, bind, recover, unbind, say, model, timeline, claim, start,
    advance: ms => clock += ms };
}

test("撤销清掉本席无人领取的提问，换接也不补跑间隙提问，保留他席和公开记录", async t => {
  const f = await setup(t);
  const old = await f.bind("old");
  f.say(questions[0].text);
  const other = f.state(f.b).pending_intent_id;
  assert.ok(other && f.state().pending_intent_id);
  await f.unbind(old);
  assert.equal(f.state().pending_intent_id, null);
  f.say(questions[1].text);
  assert.ok(f.state().pending_intent_id);
  const fresh = await f.bind("fresh");
  assert.deepEqual(await f.claim(fresh), []);
  assert.equal(f.state(f.b).pending_intent_id, other);
  assert.deepEqual(f.timeline().map(e => e.payload.text), [questions[0].text, questions[1].text]);
  f.say("新事件");
  const next = await f.start(fresh);
  assert.equal(pendingQuestion(next.model_context), null);
  await f.model(fresh, "ai.resolve", { turn_id: next.started.turn_id, decision: "silent" });
  f.advance(5_001);
  const id = f.say(questions[2].text);
  const current = await f.start(fresh);
  assert.equal(pendingQuestion(current.model_context).id, id);
  await f.model(fresh, "ai.resolve", { turn_id: current.started.turn_id, decision: "public_speech", text: "新的答复" });
  assert.deepEqual(f.timeline().filter(e => e.type === "AI_PUBLIC_SPEECH").map(e => e.payload.text), ["新的答复"]);
});

test("直接换发取消活动回合与冷却中问题，延迟提交的旧回复不得发布或占新额度", async t => {
  const f = await setup(t);
  const old = await f.bind("old");
  f.say(questions[0].text);
  const { started } = await f.start(old);
  f.say(questions[1].text);
  const before = f.state();
  assert.equal(before.has_pending_context, true);
  assert.ok(before.cooldown_remaining_ms > 0);
  const fresh = await f.bind("fresh");
  const after = f.state();
  assert.equal(after.active_turn_id, null);
  assert.equal(after.has_pending_context, false);
  for (const key of ["mode", "cooldown_remaining_ms", "ai_hand_quota_remaining", "player_published_this_hand"]) {
    assert.equal(after[key], before[key], key);
  }
  const delayed = f.send(f.a, "ai.resolve", { turn_id: started.turn_id, decision: "public_speech", text: "旧答复" });
  assert.equal(delayed.resolved.reason, "turn_cancelled");
  assert.equal(f.timeline().some(e => e.type === "AI_PUBLIC_SPEECH"), false);
  f.advance(5_001);
  assert.deepEqual(await f.claim(fresh), []);
});

test("首次绑定、同键重放和原任务转交保留已领取工作，正常过期后仍可领取一次", async t => {
  const f = await setup(t);
  const id = f.say(questions[0].text);
  const [prior] = f.send(f.a, "ai.take_intents").intents;
  const original = await f.bind("first");
  assert.deepEqual(await f.claim(original), []);
  f.advance(30_001);
  const [intent] = await f.claim(original);
  assert.ok(intent, "首次接入不能吞掉未启动的工作");
  assert.equal(intent.intent_id, prior.intent_id);
  assert.equal(await f.recover(original), original);
  assert.equal(await f.bind("first"), original);
  const next = await f.model(original, "ai.start", { intent_id: intent.intent_id });
  assert.equal(pendingQuestion(next.model_context).id, id);
  assert.equal(await f.recover(original), original);
  await f.model(original, "ai.resolve", { turn_id: next.started.turn_id, decision: "public_speech", text: "原回复" });
  assert.deepEqual(await f.claim(original), []);
  assert.equal(f.timeline().filter(e => e.type === "AI_PUBLIC_SPEECH").length, 1);
});

test("撤旧命令晚于新绑定抵达权威，旧修订全程不能清除新问题", async t => {
  const f = await setup(t);
  const old = await f.bind("old");
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const dispatch = f.core.dispatch.bind(f.core);
  f.core.dispatch = async (cmd, params) => {
    if (cmd === "ai.cancel_work") {
      f.core.dispatch = dispatch;
      entered.resolve();
      await release.promise;
    }
    return dispatch(cmd, params);
  };
  const retiring = f.unbind(old);
  await entered.promise;
  const fresh = await f.bind("next");
  const id = f.say(questions[3].text);
  release.resolve();
  await assert.rejects(retiring, { code: "model_binding_changed" });
  await assert.rejects(f.unbind(old), { code: "model_binding_changed" });
  assert.equal(pendingQuestion((await f.start(fresh)).model_context).id, id);
});

test("明确撤销清掉已领取但未启动的工作，清理命令不向网页或模型开放", async t => {
  const f = await setup(t);
  const old = await f.bind("old");
  assert.equal(BROWSER_ACTIONS.includes("ai.cancel_work"), false);
  const rejected = await f.host.modelCommand("ai.cancel_work", {}, { seat_handle: f.a.seat_handle, binding_id: old });
  assert.equal(rejected.ok, false);
  assert.equal(Object.hasOwn(f.send(f.a, "view.hand"), "work_revision"), false);
  assert.equal(Object.hasOwn(f.state(), "work_revision"), false);
  f.say(questions[0].text);
  const [item] = f.send(f.a, "ai.take_intents").intents;
  await f.unbind(old);
  assert.throws(() => f.send(f.a, "ai.start", { intent_id: item.intent_id, claim_token: item.claim_token }),
    { code: "intent_not_found" });
  f.advance(30_001);
  assert.deepEqual(f.send(f.a, "ai.take_intents").intents, []);
});

test("外部权威晚收到旧领取，不占用新助手问题的领取租约", async t => {
  const f = await setup(t);
  const old = await f.bind("old");
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const dispatch = f.core.dispatch.bind(f.core);
  f.core.dispatch = async (cmd, params) => {
    if (cmd === "ai.take_intents") {
      f.core.dispatch = dispatch;
      entered.resolve();
      await release.promise;
    }
    return dispatch(cmd, params);
  };
  const late = f.host.modelCommand("ai.take_intents", {}, { seat_handle: f.a.seat_handle, binding_id: old });
  await entered.promise;
  const fresh = await f.bind("fresh");
  const id = f.say(questions[2].text);
  release.resolve();
  assert.equal((await late).ok, false);
  assert.equal(pendingQuestion((await f.start(fresh)).model_context).id, id);
});

test("网页撤销回执丢失，再次确认只找回原回执，保留之后新产生的工作", async t => {
  const f = await setup(t);
  const old = await f.bind("old");
  f.say(questions[0].text);
  const dispatch = f.core.dispatch.bind(f.core);
  f.core.dispatch = async (cmd, params) => {
    if (cmd !== "ai.cancel_work") return dispatch(cmd, params);
    f.core.dispatch = dispatch;
    await dispatch(cmd, params);
    throw Object.assign(new Error("lost"), { code: "core_request_failed" });
  };
  await assert.rejects(f.unbind(old), { code: "core_request_failed" });
  const revision = () => f.send(f.a, "view.hand", { include_work_revision: true }).work_revision;
  const before = revision();
  f.say(questions[1].text);
  const pending = f.state().pending_intent_id;
  assert.ok(pending);
  await assert.rejects(f.unbind(old), { code: "model_binding_changed" });
  assert.deepEqual(await f.unbind(null), { ok: true });
  assert.equal(revision(), before);
  assert.equal(f.state().pending_intent_id, pending);
  assert.equal(f.host.modelScopeIsCurrent({ seat_handle: f.a.seat_handle, binding_id: null }), true);
  assert.throws(() => f.send(f.a, "ai.cancel_work", { expected_revision: before-1, operation_id: "wrong" }),
    { code: "model_binding_changed" });
  const next = await f.bind("next");
  assert.deepEqual(await f.claim(next), []);
});

test("撤旧后内部领取晚到，不能锁住重接助手的新提问", async t => {
  const f = await setup(t);
  await f.unbind(await f.bind("old"));
  const dispatch = f.core.dispatch.bind(f.core);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.core.dispatch = async (cmd, params) => {
    if (cmd === "ai.take_intents" && params.seat_id === f.a.seat_id) {
      f.core.dispatch = dispatch;
      entered.resolve();
      await release.promise;
    }
    return dispatch(cmd, params);
  };
  const late = f.host.modelCommand("ai.take_intents", {});
  await entered.promise;
  const fresh = await f.bind("new");
  const id = f.say(questions[0].text);
  release.resolve();
  await late;
  assert.equal(pendingQuestion((await f.start(fresh)).model_context).id, id);
});

for (const committed of [false, true]) {
  test("撤销清理" + (committed ? "回执丢失" : "未到权威") + "不授予内部驱动，人工重新绑定先核对工作修订", async t => {
    const f = await setup(t);
    const old = await f.bind("old");
    f.say(questions[0].text);
    const dispatch = f.core.dispatch.bind(f.core);
    f.core.dispatch = async (cmd, params) => {
      if (cmd === "ai.cancel_work") {
        f.core.dispatch = dispatch;
        if (committed) await dispatch(cmd, params);
        throw Object.assign(new Error("unconfirmed"), { code: "core_request_failed" });
      }
      return dispatch(cmd, params);
    };
    await assert.rejects(f.unbind(old), { code: "core_request_failed" });
    assert.equal(f.host.modelConnection(f.a).state, "unbound");
    assert.equal(f.host.modelScopeIsCurrent({ seat_handle: f.a.seat_handle, binding_id: null }), false);
    await assert.rejects(f.recover(old), { code: "model_binding_changed" });
    const fresh = await f.bind("fresh");
    assert.deepEqual(await f.claim(fresh), []);
    const id = f.say(questions[1].text);
    assert.equal(pendingQuestion((await f.start(fresh)).model_context).id, id);
  });
}
