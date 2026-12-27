"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { SeatAiStore, EVALUATION_LEASE_MS, LIVELY_V1 } = require("../src/authority/seat-ai-store.cjs");
const { ProbeError } = require("../src/authority/event-store.cjs");

const DEFAULT = { name: "我的 AI", avatar: "AI", maxPublicPerHand: 6, responseTimeoutMs: 25_000 };
const FAMILY = "👨‍👩‍👧‍👦";
const error = (code, status) => (failure) => failure instanceof ProbeError
  && failure.code === code && failure.status === status;

function fixture({ limits, seats = ["a"] } = {}) {
  let now = 1_000, seq = 0;
  const store = new SeatAiStore({ now: () => now, idFactory: () => String(++seq), limits });
  for (const seatId of seats) {
    store.registerSeat({ seatId, playerId: `player-${seatId}` });
    store.confirmDefaultPublicScope({ seatId, roomBindingId: "room", tableRulesVersion: "v1", acknowledged: true });
  }
  const f = {
    store, now: () => now, advance: (ms) => { now += ms; },
    configure: (configuration = DEFAULT, expectedRevision = 0, seatId = "a") =>
      store.configureSeatAi({ seatId, expectedRevision, configuration }),
    notify: (eventId = `source-${++seq}`) => store.notifyDomainEvent({ type: "BET", eventId, payload: {} }),
    start: (seatId = "a") => {
      const intent = f.notify().find((value) => value.seat_id === seatId);
      assert.equal(intent.accepted, true);
      return store.startEvaluation({ seatId, intentId: intent.intent_id });
    },
    resolve: (turn, decision = "public_speech", text = "本次公开发言", seatId = "a") =>
      store.resolveEvaluation({ seatId, turnId: turn.payload.turn_id, decision, text,
        roomBindingId: "room", tableRulesVersion: "v1" }),
  };
  return f;
}

test("配置修订从0递增，深拷贝返回且不产生公共配置事件", () => {
  const f = fixture();
  assert.equal(Object.hasOwn(f.store.seatState("a"), "configuration"), false);
  const before = f.store.events.length;
  const input = { ...DEFAULT };
  const result = f.configure(input);
  assert.deepEqual(result, { seat_id: "a", configuration: { revision: 1, name: "我的 AI", avatar: "AI",
    max_public_per_hand: 6, response_timeout_ms: 25_000 } });
  input.name = "输入被改写";
  result.configuration.name = "输出被改写";
  const view = f.store.seatState("a");
  assert.equal(view.configuration.name, DEFAULT.name);
  view.configuration.avatar = "X";
  assert.equal(f.store.seatState("a").configuration.avatar, "AI");
  assert.equal(f.store.events.length, before);
  assert.throws(() => f.configure(DEFAULT, 0), error("seat_ai_configuration_conflict", 409));
  assert.throws(() => f.configure(DEFAULT, 2), error("seat_ai_configuration_conflict", 409));
  assert.equal(f.configure({ ...DEFAULT, name: "新版" }, 1).configuration.revision, 2);
});

for (const [label, mutate] of [
  ["null", (v) => { v.configuration = null; }],
  ["数组", (v) => { v.configuration = []; }],
  ["继承原型", (v) => { v.configuration = Object.assign(Object.create({ permission: true }), DEFAULT); }],
  ["未知字段", (v) => { v.configuration.command = "PRIVATE_COMMAND"; }],
  ["persona", (v) => { v.configuration.persona = "PRIVATE_PERSONA"; }],
  ["档案ID", (v) => { v.configuration.profile_id = "PRIVATE_PROFILE"; }],
  ["外层未知字段", (v) => { v.profile_id = "PRIVATE_PROFILE"; }],
  ["symbol", (v) => { v.configuration[Symbol("private")] = "PRIVATE"; }],
  ["缺少头像", (v) => { delete v.configuration.avatar; }],
  ["负修订", (v) => { v.expectedRevision = -1; }],
  ["文本修订", (v) => { v.expectedRevision = "0"; }],
  ["溢出修订", (v) => { v.expectedRevision = Number.MAX_SAFE_INTEGER; }],
  ["空昵称", (v) => { v.configuration.name = ""; }],
  ["空白昵称", (v) => { v.configuration.name = " \t "; }],
  ["昵称换行", (v) => { v.configuration.name = "a\nb"; }],
  ["昵称NUL", (v) => { v.configuration.name = "a\0b"; }],
  ["昵称非文本", (v) => { v.configuration.name = 123; }],
  ["昵称11字素", (v) => { v.configuration.name = "😀".repeat(11); }],
  ["昵称码元超限", (v) => { v.configuration.name = "a" + "\u0301".repeat(256); }],
  ["昵称非法Unicode", (v) => { v.configuration.name = "\ud800"; }],
  ["空头像", (v) => { v.configuration.avatar = ""; }],
  ["头像5字素", (v) => { v.configuration.avatar = FAMILY.repeat(5); }],
  ["头像码元超限", (v) => { v.configuration.avatar = "a" + "\u0301".repeat(64); }],
  ["头像非法Unicode", (v) => { v.configuration.avatar = "\udc00"; }],
  ["头像换行", (v) => { v.configuration.avatar = "A\r"; }],
  ["条数为0", (v) => { v.configuration.maxPublicPerHand = 0; }],
  ["条数超过12", (v) => { v.configuration.maxPublicPerHand = 13; }],
  ["条数小数", (v) => { v.configuration.maxPublicPerHand = 1.5; }],
  ["条数文本", (v) => { v.configuration.maxPublicPerHand = "6"; }],
  ["条数NaN", (v) => { v.configuration.maxPublicPerHand = NaN; }],
  ["等待小于1秒", (v) => { v.configuration.responseTimeoutMs = 999; }],
  ["等待大于25秒", (v) => { v.configuration.responseTimeoutMs = 25_001; }],
  ["等待小数", (v) => { v.configuration.responseTimeoutMs = 1000.5; }],
  ["等待文本", (v) => { v.configuration.responseTimeoutMs = "25000"; }],
]) {
  test(`配置边界拒绝${label}，不泄露正文且不提交修订`, () => {
    const f = fixture();
    const input = { seatId: "a", expectedRevision: 0, configuration: { ...DEFAULT } };
    mutate(input);
    const before = f.store.seatState("a");
    assert.throws(() => f.store.configureSeatAi(input), (failure) => {
      assert.equal(error("seat_ai_configuration_invalid", 400)(failure), true);
      assert.equal(failure.details, undefined);
      assert.doesNotMatch(String(failure), /PRIVATE/);
      return true;
    });
    assert.deepEqual(f.store.seatState("a"), before);
  });
}

test("配置拒绝访问器且不执行getter，合法Unicode字素边界可提交", () => {
  const f = fixture();
  let reads = 0;
  const configuration = { ...DEFAULT };
  Object.defineProperty(configuration, "name", { enumerable: true, get() { reads++; return "X"; } });
  assert.throws(() => f.configure(configuration), error("seat_ai_configuration_invalid", 400));
  const input = { seatId: "a", expectedRevision: 0 };
  Object.defineProperty(input, "configuration", { enumerable: true, get() { reads++; return DEFAULT; } });
  assert.throws(() => f.store.configureSeatAi(input), error("seat_ai_configuration_invalid", 400));
  assert.equal(reads, 0);
  assert.equal(f.configure({ ...DEFAULT, name: "😀".repeat(10), avatar: FAMILY.repeat(4) }).configuration.revision, 1);
});

test("姓名和头像统一拒绝全部换行字符，但保留合法文本原有空格", () => {
  for (const field of ["name", "avatar"]) {
    for (const newline of ["\r", "\n", "\v", "\f", "\u0085", "\u2028", "\u2029"]) {
      const f = fixture();
      assert.throws(() => f.configure({ ...DEFAULT, [field]: `A${newline}` }),
        error("seat_ai_configuration_invalid", 400));
    }
  }
  const f = fixture();
  assert.equal(f.configure({ ...DEFAULT, name: " A ", avatar: " B " }).configuration.name, " A ");
  assert.equal(f.store.seatState("a").configuration.avatar, " B ");
});

test("配置拒绝代理且不执行其陷阱", () => {
  const f = fixture();
  let traps = 0;
  const proxy = (value) => new Proxy(value, { getPrototypeOf() { traps++; return Object.prototype; } });
  assert.throws(() => f.configure(proxy({ ...DEFAULT })), error("seat_ai_configuration_invalid", 400));
  assert.throws(() => f.store.configureSeatAi(proxy({ seatId: "a", expectedRevision: 0, configuration: DEFAULT })),
    error("seat_ai_configuration_invalid", 400));
  assert.equal(traps, 0);
  assert.equal(Object.hasOwn(f.store.seatState("a"), "configuration"), false);
});

test("存在在途回合时拒改，响应截止不等于清理租约到期", () => {
  const f = fixture();
  f.configure({ ...DEFAULT, responseTimeoutMs: 1000 });
  const turn = f.start();
  const context = f.store.evaluationContext("a", turn.payload.turn_id);
  assert.equal(context.response_deadline_at, f.now() + 1000);
  assert.equal(f.store.requireSeat("a").active_turn.lease_deadline_at, f.now() + EVALUATION_LEASE_MS);
  for (const elapsed of [0, 1000]) {
    f.advance(elapsed);
    const before = f.store.seatState("a");
    assert.throws(() => f.configure({ ...DEFAULT, name: "新版" }, 1), error("seat_ai_configuration_busy", 409));
    assert.deepEqual(f.store.seatState("a"), before);
  }
  assert.equal(f.store.reclaimExpiredEvaluations().length, 0);
  assert.equal(f.resolve(turn).payload.reason, "response_timeout");
  assert.equal(f.configure(DEFAULT, 1).configuration.revision, 2);
  assert.equal(f.store.seatState("a").ai_published_this_hand, 0);
});

test("配置快照绑定于ai.start且副本改写不会改变截止或公开身份", () => {
  const f = fixture(); f.configure();
  const intent = f.notify()[0];
  f.configure({ ...DEFAULT, name: "第二版", avatar: FAMILY, responseTimeoutMs: 1000 }, 1);
  const turn = f.store.startEvaluation({ seatId: "a", intentId: intent.intent_id });
  const context = f.store.evaluationContext("a", turn.payload.turn_id);
  assert.equal(context.ai_configuration.revision, 2);
  assert.equal(context.ai_configuration.response_timeout_ms, 1000);
  context.ai_configuration.name = "伪造";
  context.response_deadline_at += 100_000;
  assert.equal(f.store.evaluationContext("a", turn.payload.turn_id).response_deadline_at, 2000);
  const published = f.resolve(turn);
  assert.equal(published.payload.speaker_type, "SEAT_AI");
  assert.deepEqual(published.payload.ai_identity, { name: "第二版", avatar: FAMILY });
  assert.doesNotMatch(JSON.stringify(f.store.events), /persona|profile_id|configuration_snapshot|response_deadline_at/);
});

test("清理租约临界时刻才允许配置，回收不重置冷却或公开额度", () => {
  const f = fixture({ limits: { aiMinEvaluationIntervalMs: 150_000 } });
  f.configure();
  const turn = f.start();
  f.advance(EVALUATION_LEASE_MS - 1);
  assert.throws(() => f.configure(DEFAULT, 1), error("seat_ai_configuration_busy", 409));
  f.advance(1);
  assert.equal(f.configure(DEFAULT, 1).configuration.revision, 2);
  assert.equal(f.store.seatState("a").cooldown_remaining_ms, 30_000);
  assert.equal(f.store.seatState("a").ai_published_this_hand, 0);
  assert.equal(f.resolve(turn).payload.reason, "turn_reclaimed");
});

test("配置后的下一次评估重新绑定开始时刻，不沿用上次截止", () => {
  const f = fixture(); f.configure({ ...DEFAULT, responseTimeoutMs: 1000 });
  const first = f.start(); f.advance(1000);
  assert.equal(f.resolve(first).payload.reason, "response_timeout");
  f.advance(4000);
  const second = f.start();
  assert.equal(f.store.evaluationContext("a", second.payload.turn_id).response_deadline_at, f.now() + 1000);
  f.advance(999);
  assert.equal(f.resolve(second).type, "AI_PUBLIC_SPEECH");
});

for (const timeout of [1000, 25_000]) {
  for (const offset of [-1, 0, 1]) {
    test(`配置等待${timeout}ms：截止${offset < 0 ? "前" : offset === 0 ? "等于" : "之后"}精确判断`, () => {
      const f = fixture(); f.configure({ ...DEFAULT, responseTimeoutMs: timeout });
      const turn = f.start();
      f.advance(timeout + offset);
      const at = f.now();
      const result = f.resolve(turn);
      assert.equal(result.type, offset < 0 ? "AI_PUBLIC_SPEECH" : "SEAT_AI_OUTPUT_DISCARDED");
      if (offset >= 0) assert.equal(result.payload.reason, "response_timeout");
      assert.equal(f.store.seatState("a").ai_published_this_hand, offset < 0 ? 1 : 0);
      assert.equal(f.store.seatState("a").active_turn_id, null);
      assert.equal(f.now(), at, "公开判断不推进时钟");
    });
  }
}

test("六条成功公开后第七条拒绝，silent与失败不计数", () => {
  const f = fixture(); f.configure();
  f.resolve(f.start(), "silent"); f.advance(5000);
  assert.throws(() => f.resolve(f.start(), "public_speech", "字".repeat(141)), error("message_too_long", 400));
  f.advance(5000);
  assert.equal(f.store.seatState("a").ai_published_this_hand, 0);
  for (let n = 1; n <= 6; n++) {
    assert.equal(f.resolve(f.start()).type, "AI_PUBLIC_SPEECH");
    assert.equal(f.store.seatState("a").ai_hand_quota_remaining, 6 - n);
    f.advance(5000);
  }
  assert.deepEqual(f.notify(), [{ seat_id: "a", accepted: false, reason: "ai_hand_quota_exhausted" }]);
  assert.deepEqual(f.store.claimIntents({ seatId: "a" }), []);
  assert.equal(f.store.publicTimeline().length, 6);
  assert.equal(f.store.events.filter((event) => event.type === "SEAT_AI_SILENT").length, 1);
});

for (const roomLimit of [2, 8]) {
  test(`配置请求12条仍受房间${roomLimit}条限制，降低配置不产生负剩余额度`, () => {
    const f = fixture({ limits: { aiMaxPublicPerHand: roomLimit } });
    assert.equal(f.configure({ ...DEFAULT, maxPublicPerHand: 12 }).configuration.max_public_per_hand, roomLimit);
    for (let n = 0; n < roomLimit; n++) { f.resolve(f.start()); f.advance(5000); }
    assert.equal(f.notify()[0].reason, "ai_hand_quota_exhausted");
    f.configure({ ...DEFAULT, maxPublicPerHand: 1 }, 1);
    assert.equal(f.store.seatState("a").ai_published_this_hand, roomLimit);
    assert.equal(f.store.seatState("a").ai_hand_quota_remaining, 0);
  });
}

test("降低配置后的既有工作项不能领取或启动，调高不重置来源与已公开数", () => {
  const f = fixture(); f.configure();
  f.resolve(f.start()); f.advance(5000);
  const intent = f.notify("same-source")[0];
  f.configure({ ...DEFAULT, maxPublicPerHand: 1 }, 1);
  assert.deepEqual(f.store.claimIntents({ seatId: "a" }), []);
  assert.throws(() => f.store.startEvaluation({ seatId: "a", intentId: intent.intent_id }),
    error("ai_hand_quota_exhausted", 429));
  f.configure(DEFAULT, 2);
  assert.deepEqual(f.notify("same-source"), []);
  assert.equal(f.store.seatState("a").ai_published_this_hand, 1);
  const claimed = f.store.claimIntents({ seatId: "a" });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].intent_id, intent.intent_id);
});

test("配置修改保留冷却、手序与pending，促进仍使用当前有效限额", () => {
  const f = fixture(); f.configure();
  f.resolve(f.start());
  assert.equal(f.notify()[0].reason, "cooldown");
  const before = f.store.seatState("a");
  f.configure({ ...DEFAULT, maxPublicPerHand: 1 }, 1);
  const after = f.store.seatState("a");
  for (const key of ["hand_index", "ai_published_this_hand", "cooldown_remaining_ms", "context_revision", "has_pending_context"]) {
    assert.equal(after[key], before[key], key);
  }
  f.advance(4999);
  assert.equal(f.store.promotePendingContexts().length, 0);
  assert.equal(f.store.seatState("a").has_pending_context, true);
  f.advance(1);
  assert.equal(f.store.promotePendingContexts().length, 0);
  assert.equal(f.store.seatState("a").has_pending_context, false);
  assert.equal(f.store.claimIntents({ seatId: "a" }).length, 0);
});

test("发布出口再次检查房间限额，不能仅依靠启动前的额度", () => {
  const f = fixture({ limits: { aiMaxPublicPerHand: 8 } }); f.configure();
  f.resolve(f.start()); f.advance(5000);
  const turn = f.start();
  f.store.limits = Object.freeze({ ...f.store.limits, aiMaxPublicPerHand: 1 });
  f.store.confirmDefaultPublicScope({ seatId: "a", roomBindingId: "room", tableRulesVersion: "v1", acknowledged: true });
  assert.throws(() => f.resolve(turn), error("ai_hand_quota_exhausted", 429));
  assert.equal(f.store.publicTimeline().length, 1);
});

test("配置与计数按席隔离，跨席意图仍拒绝", () => {
  const f = fixture({ seats: ["a", "b"] });
  f.configure({ ...DEFAULT, maxPublicPerHand: 1 });
  f.configure({ ...DEFAULT, name: "B", maxPublicPerHand: 2 }, 0, "b");
  const intents = f.notify(); assert.equal(intents.length, 2);
  assert.throws(() => f.store.startEvaluation({ seatId: "b", intentId: intents[0].intent_id }),
    error("intent_seat_mismatch", 403));
  const turn = f.store.startEvaluation({ seatId: "a", intentId: intents[0].intent_id }); f.resolve(turn);
  assert.equal(f.store.seatState("a").ai_hand_quota_remaining, 0);
  assert.equal(f.store.seatState("b").ai_hand_quota_remaining, 2);
  assert.equal(f.store.seatState("b").configuration.revision, 1);
});

test("配置回合仍遵守跨手、OFF与取消拒绝，重新确认不能重置计数", () => {
  for (const mode of ["hand", "off", "cancel"]) {
    const f = fixture(); f.configure();
    f.resolve(f.start()); f.advance(5000);
    const turn = f.start();
    if (mode === "hand") f.store.startHand();
    else {
      f.store.setSeatAiMode({ seatId: "a", mode: "OFF" });
      if (mode === "cancel") f.store.setSeatAiMode({ seatId: "a", mode: "ON" });
    }
    const result = f.resolve(turn);
    assert.equal(result.type, "SEAT_AI_OUTPUT_DISCARDED");
    assert.equal(result.payload.reason, { hand: "hand_advanced", off: "seat_ai_off", cancel: "turn_cancelled" }[mode]);
    f.store.confirmDefaultPublicScope({ seatId: "a", roomBindingId: "new-room", tableRulesVersion: "v2", acknowledged: true });
    assert.equal(f.store.seatState("a").configuration.revision, 1);
    assert.equal(f.store.seatState("a").ai_published_this_hand, mode === "hand" ? 0 : 1);
  }
});

test("未配置旧路径保持8条、120秒租约和原上下文/公共形状", () => {
  const f = fixture();
  const state = f.store.seatState("a");
  assert.equal(state.ai_hand_quota_remaining, LIVELY_V1.aiMaxPublicPerHand);
  assert.equal(Object.hasOwn(state, "configuration"), false);
  const turn = f.start();
  const context = f.store.evaluationContext("a", turn.payload.turn_id);
  assert.equal(Object.hasOwn(context, "ai_configuration"), false);
  assert.equal(Object.hasOwn(context, "response_deadline_at"), false);
  f.advance(30_000); f.store.advanceStreet({ street: "flop" });
  const published = f.resolve(turn);
  assert.equal(published.type, "AI_PUBLIC_SPEECH");
  assert.equal(published.payload.late_annotation, "延迟 · 基于前一街");
  assert.equal(Object.hasOwn(published.payload, "ai_identity"), false);
  const next = f.store.claimIntents({ seatId: "a" })[0];
  const active = f.store.startEvaluation({ seatId: "a", intentId: next.intent_id, claimToken: next.claim_token });
  f.advance(EVALUATION_LEASE_MS - 1); assert.equal(f.store.reclaimExpiredEvaluations().length, 0);
  f.advance(1); assert.equal(f.store.reclaimExpiredEvaluations().length, 1);
  assert.equal(f.resolve(active).payload.reason, "turn_reclaimed");
});
