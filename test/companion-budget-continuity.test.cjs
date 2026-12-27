"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSeatBudget } = require("../src/agent/seat-budget.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { usageScopeDigest } = require("../src/shared/model-connection-file.cjs");

const origin = "http://127.0.0.1:7802";
const policy = { mode: "standard", per_hand: 3, per_session: 4 };
const emptyHand = (index, delta = {}) => ({ hand_index: index, calls: 0, published: 0,
  silent: 0, discarded: 0, unknown: 0, skipped_mode: 0, skipped_budget: 0, ...delta });
function context({ index = 1, room = "room-private", seat = "seat-private", type = "RAISE", event = "event-private" } = {}) {
  return { schema: "tokengame.seat-ai-context.v1", seat_id: seat, player_id: "player-private",
    source_event: { hand_index: index, source_event_id: event, source_event_type: type },
    room: { room: { room_binding_id: room }, hand_index: index } };
}

// No real agent or listener. The transport still exercises the production
// projection and checks the turn used on the runner's single resolve path.
function companion(t, sessions, { url = origin, key = "a", limits = policy, isAuthorized, canEvaluate, usageScope } = {}) {
  const calls = [], resolutions = [];
  let task, serial = 0;
  const runner = createSeatRunner({
    connection: { origin: url, token: key.repeat(43) }, usageSessions: sessions, usageScope,
    ...(limits && { usagePolicy: limits }), isAuthorized,
    driver: {
      canEvaluate,
      async evaluate({ modelContext }) {
        calls.push(modelContext.turn_id);
        if (task.evaluate) await task.evaluate();
        return { output: task.silent ? { kind: "silent" } : { kind: "public_speech", text: "模拟搭档原文" } };
      },
    },
    async fetchImpl(_url, { body }) {
      const { command, params } = JSON.parse(body);
      const reply = result => new Response(JSON.stringify({ contract_version: CONTRACT_VERSION, status: 200, ok: true, result }));
      if (command === "ai.take_intents") {
        return reply({ seats_polled: 1, intents: [{ accepted: true, intent_id: "intent-" + ++serial }] });
      }
      const model = { turn_id: "turn-" + key + "-" + serial, ...context(task), ...task.context };
      const base = { turn_id: model.turn_id, seat_id: model.seat_id, hand_index: model.source_event.hand_index,
        source_event_id: model.source_event.source_event_id };
      if (command === "ai.start") return reply({ started: { ...base, ...task.start }, model_context: model });
      assert.equal(command, "ai.resolve");
      resolutions.push(params);
      if (task.resolve) return reply({ resolved: await task.resolve(base, params) });
      return reply({ resolved: params.decision === "silent" ? { ...base, turn_id: params.turn_id } : { ...base, text: params.text,
        speaker_type: "SEAT_AI", scope: "TABLE_PUBLIC", poker_action_effect: null } });
    },
  });
  t.after(() => runner.stop());
  return { runner, calls, resolutions, tick(input = {}) { task = input; return runner.tick(); } };
}

test("本手单独核对四种结果、两种跳过，换手清零，整场保留未确认", async t => {
  const f = companion(t, new Map(), { limits: { ...policy, per_hand: 4 } });
  assert.equal(f.runner.handUsage(), null);
  await f.tick({ type: "HAND_SETTLED" });
  assert.deepEqual(f.runner.handUsage(), emptyHand(1, { skipped_mode: 1 }));
  await f.tick();
  await f.tick({ silent: true });
  await f.tick({ resolve: (base, { decision }) => ({ turn_id: base.turn_id, seat_id: base.seat_id,
    decision, reason: "response_timeout" }) });
  await f.tick({ resolve: ({ turn_id }) => ({ turn_id }) });
  await f.tick();
  const saved = f.runner.handUsage();
  assert.deepEqual(saved, emptyHand(1, { calls: 4, published: 1, silent: 1, discarded: 1, unknown: 1,
    skipped_mode: 1, skipped_budget: 1 }));
  assert.ok(Object.isFrozen(saved));
  assert.equal(f.calls.length, 4);
  assert.equal(f.resolutions.length, 6);
  await f.tick({ index: 2 });
  assert.deepEqual(f.runner.handUsage(), emptyHand(2, { skipped_budget: 1 }));
  assert.equal(saved.hand_index, 1);
  assert.deepEqual(f.runner.usage(), { policy: { ...policy, per_hand: 4 }, hand_index: 2, hand_calls: 0,
    calls: 4, published: 1, silent: 1, discarded: 1, unknown: 1, skipped_mode: 1, skipped_budget: 2 });
});

test("重绑换令牌和同一来源尾斜杠不会补额度，换房、换席、换来源各自独立", async t => {
  const sessions = new Map(), limits = { ...policy, per_hand: 1 };
  const first = companion(t, sessions, { limits });
  await first.tick();
  await first.runner.stop();
  const again = companion(t, sessions, { limits, url: origin + "/", key: "b" });
  await again.tick();
  assert.equal(again.calls.length, 0);
  assert.deepEqual(again.runner.handUsage(), emptyHand(1, { calls: 1, published: 1, skipped_budget: 1 }));
  for (const [url, input] of [[origin, { room: "second" }], [origin, { seat: "second" }],
    ["http://127.0.0.1:7803", {}]]) {
    const next = companion(t, sessions, { limits, url, key: "c" });
    await next.tick({ ...input, silent: true });
    assert.deepEqual(next.runner.handUsage(), emptyHand(1, { calls: 1, silent: 1 }));
  }
  assert.equal(sessions.size, 4);
  assert.equal(again.runner.usage().published, 1);
});

test("重绑摘要只能找回同来源同房同席的已有账本，首份上下文须再核对房间、席位和原绑定", async t => {
  const sessions = new Map(), usageScope = usageScopeDigest("first", "seat-private");
  const model = (id = "first", binding = "room-private") => ({
    room: { room: { room_id: id, room_binding_id: binding }, hand_index: 1 },
  });
  const first = companion(t, sessions, { usageScope });
  assert.equal(sessions.size, 0);
  await first.tick({ context: model(), silent: true });
  const usage = first.runner.usage();
  assert.equal(usage.calls, 1);
  await first.runner.stop();
  for (const opts of [{}, { usageScope, url: "http://127.0.0.1:7803" },
    { usageScope: usageScopeDigest("other", "seat-private") }, { usageScope: usageScopeDigest("first", "new-seat") }]) {
    const next = companion(t, sessions, opts);
    assert.equal(next.runner.handUsage(), null);
    assert.equal(next.runner.usage().calls, 0);
    assert.equal(sessions.size, 1);
  }
  for (const context of [model("other"), model("first", "new-binding"), { ...model(), seat_id: "new-seat" }, {}]) {
    const next = companion(t, sessions, { usageScope, url: origin + "/", key: "b" });
    assert.deepEqual(next.runner.usage(), usage);
    assert.deepEqual(next.runner.handUsage(), emptyHand(1, { calls: 1, silent: 1 }));
    await next.tick({ context });
    assert.equal(next.runner.status().code, "agent_table_command_failed");
    assert.deepEqual(next.calls, []);
    assert.deepEqual(next.resolutions, [{ turn_id: "turn-b-1", decision: "silent" }]);
    assert.deepEqual(next.runner.usage(), usage);
    assert.equal(sessions.size, 1);
  }
  const other = companion(t, sessions, { usageScope: usageScopeDigest("other", "seat-private") });
  await other.tick({ context: model("other") });
  assert.equal(other.runner.status().code, "agent_table_command_failed", "同一绑定不能挪给另一房间");
  assert.equal(other.runner.usage().calls, 0);
  const fresh = companion(t, sessions, { usageScope: usageScopeDigest("first", "new-seat") });
  await fresh.tick({ context: { ...model(), seat_id: "new-seat" } });
  assert.deepEqual(fresh.runner.handUsage(), emptyHand(1, { calls: 1, published: 1 }));
  assert.equal(sessions.size, 2);
  assert.deepEqual(first.runner.usage(), usage);
});

test("旧手的丢弃回执晚于新手，只修正整场，不能核销新手未决用量", async t => {
  const sessions = new Map(), old = companion(t, sessions), next = companion(t, sessions, { key: "b" });
  const resolving = Promise.withResolvers(), release = Promise.withResolvers();
  const pending = old.tick({ resolve: async (base, { decision }) => {
    resolving.resolve();
    await release.promise;
    return { turn_id: base.turn_id, seat_id: base.seat_id, decision, reason: "hand_advanced",
      started_hand_index: 1, current_hand_index: 2 };
  } });
  try {
    await resolving.promise;
    assert.deepEqual(old.runner.handUsage(), emptyHand(1, { calls: 1, unknown: 1 }));
    await next.tick({ index: 2, resolve: ({ turn_id }) => ({ turn_id }) });
  } finally { release.resolve(); }
  await pending;
  assert.deepEqual(next.runner.handUsage(), emptyHand(2, { calls: 1, unknown: 1 }));
  assert.equal(next.runner.usage().discarded, 1);
  assert.equal(next.runner.usage().unknown, 1);
  await next.tick({ index: 2, silent: true });
  assert.deepEqual(next.runner.handUsage(), emptyHand(2, { calls: 2, unknown: 1, silent: 1 }));
});

test("撤权后已派发的迟到结果只能清理，不记作主动沉默，不挪到新席", async t => {
  const sessions = new Map(), started = Promise.withResolvers(), finish = Promise.withResolvers();
  const first = companion(t, sessions);
  const pending = first.tick({ evaluate() { started.resolve(); return finish.promise; } });
  await started.promise;
  const stopping = first.runner.stop();
  const next = companion(t, sessions, { key: "b" });
  try { await next.tick({ seat: "next-seat" }); }
  finally { finish.resolve(); }
  await Promise.all([pending, stopping]);
  assert.deepEqual(first.resolutions, [{ decision: "silent", turn_id: "turn-a-1" }]);
  assert.deepEqual(first.runner.handUsage(), emptyHand(1, { calls: 1, unknown: 1 }));
  assert.deepEqual(next.runner.handUsage(), emptyHand(1, { calls: 1, published: 1 }));
  const again = companion(t, sessions, { key: "c", limits: { ...policy, per_session: 1 } });
  await again.tick();
  assert.equal(again.calls.length, 0);
  assert.deepEqual(again.runner.handUsage(), emptyHand(1, { calls: 1, unknown: 1, skipped_budget: 1 }));
});

test("评估资格检查中授权到期，在扣次及模型调用前终止", async t => {
  let valid = true;
  const f = companion(t, new Map(), { isAuthorized: () => valid, canEvaluate() { valid = false; return true; } });
  await f.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.runner.usage().calls, 0);
  assert.equal(f.runner.status().code, "agent_grant_rejected");
  assert.deepEqual(f.resolutions, [{ decision: "silent", turn_id: "turn-a-1" }]);
});

test("开始回执和上下文跨席、跨手、错事件、错回合，原回合仅静默释放", async t => {
  for (const start of [{ seat_id: "foreign" }, { hand_index: 2 }, { source_event_id: "other" }, { turn_id: "other" }]) {
    const f = companion(t, new Map());
    await f.tick({ start });
    assert.equal(f.calls.length, 0);
    assert.equal(f.runner.usage().calls, 0);
    assert.equal(f.runner.status().code, "agent_table_command_failed");
    assert.deepEqual(f.resolutions, [{ decision: "silent", turn_id: start.turn_id ?? "turn-a-1" }]);
  }
});

test("只允许本次扣费者确认一次，不抢重绑前仍待核实的结果", () => {
  const sessions = new Map();
  const previous = createSeatBudget({ origin, sessions }), next = createSeatBudget({ origin, sessions });
  assert.ok(previous.reserve(context()));
  assert.equal(next.reserve(context(), false), false);
  next.confirm("published");
  assert.equal(next.snapshot().published, 0);
  assert.ok(next.reserve(context({ event: "next" })));
  next.confirm("silent");
  next.confirm("silent");
  assert.equal(previous.snapshot().unknown, 1);
  previous.confirm("published");
  assert.deepEqual(next.handUsage(), emptyHand(1, { calls: 2, published: 1, silent: 1, skipped_mode: 1 }));
});

test("即使没有自定义预算，本机助手的共享账本也必须验证房间和席位", async t => {
  const sessions = new Map();
  const f = companion(t, sessions, { limits: null });
  await f.tick({ context: { schema: undefined } });
  assert.equal(f.calls.length, 0);
  assert.equal(f.runner.status().code, "agent_table_command_failed");
  assert.equal(f.runner.handUsage(), null);
  assert.equal(sessions.size, 0);
  assert.deepEqual(f.resolutions, [{ decision: "silent", turn_id: "turn-a-1" }]);
});

test("跨手丢弃须有同一手的启动依据和确实递增的手号，错误回执仍待核实", async t => {
  for (const extra of [{}, { started_hand_index: 0, current_hand_index: 2 },
    { started_hand_index: 1, current_hand_index: 1 }, { started_hand_index: 1, current_hand_index: "2" }]) {
    const f = companion(t, new Map());
    await f.tick({ resolve: ({ turn_id, seat_id }, { decision }) =>
      ({ turn_id, seat_id, decision, reason: "hand_advanced", ...extra }) });
    assert.deepEqual(f.runner.handUsage(), emptyHand(1, { calls: 1, unknown: 1 }));
    assert.equal(f.runner.usage().discarded, 0);
    assert.equal(f.resolutions.length, 1);
  }
});
