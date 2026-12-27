"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { LOCAL_TEST_WINDOW_MS } = require("../src/shared/test-table-timing.cjs");
const TOKEN = "t".repeat(32);
const { resolveAiProfile, defaultProfileContent } = require("../src/shared/ai-profile.cjs");

function resolvedProfile() {
  return resolveAiProfile({ schema: "tokengold.ai.profile.v1", profile_id: "01234567-89ab-4def-8123-0123456789ab",
    revision: 1, content: { global: { name: "全局", avatar: "AI", persona: "不公开的人格" }, games: { holdem: {
      identity: { name: "扑克助手", avatar: null, persona: null },
      behavior: { mode: "custom", max_public_speeches_per_hand: 6, max_wait_ms: 1000 },
    } } } }, "holdem");
}

function configuredContext() {
  return { source_event: { ai_configuration: { revision: 3, name: "扑克助手", avatar: "AI",
    max_public_per_hand: 4, response_timeout_ms: 1000 }, response_deadline_at: 5000 } };
}

test("runner 每回合核对权威修订与房间收紧额度，调用者及driver不能改写后续快照", async () => {
  const snapshot = resolvedProfile(), calls = [], inputs = [];
  const runner = createSeatRunner({ connection: { origin: "http://127.0.0.1:7802", token: TOKEN },
    profileSnapshot: snapshot, configurationRevision: 3, now: () => 0,
    driver: { async evaluate(input) {
      inputs.push(structuredClone({ profile: input.aiProfile, timeout: input.timeoutMs }));
      input.aiProfile.identity.persona = "被改写";
      input.aiProfile.behavior.max_wait_ms = 9999;
      return { output: { kind: "public_speech", text: "好牌！" } };
    } }, fetchImpl: async (_url, options) => {
      const command = JSON.parse(options.body); calls.push(command);
      if (command.command === "ai.take_intents") return response({ ok: true,
        result: { seats_polled: 1, intents: [{ accepted: true, intent_id: "intent-profile" }] } });
      if (command.command === "ai.start") return response({ ok: true,
        result: { started: { turn_id: "turn-profile" }, model_context: configuredContext() } });
      return response({ ok: true, result: { resolved: { turn_id: "turn-profile" } } });
    } });
  snapshot.identity.persona = "调用者改写";
  snapshot.behavior.max_wait_ms = 25_000;
  assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
  assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
  assert.equal(inputs.length, 2);
  for (const input of inputs) {
    assert.equal(input.profile.identity.persona, "不公开的人格");
    assert.equal(input.profile.sources.name, "games.holdem.identity.name");
    assert.equal(input.timeout, 1000);
  }
  assert.equal(calls.filter(c => c.command === "ai.resolve").length, 2);
  assert.doesNotMatch(JSON.stringify(calls), /persona|profile_id|不公开/);
  assert.doesNotMatch(JSON.stringify(runner.status()), /persona|profile_id|不公开/);
  assert.deepEqual(await runner.stop(), { cleanup_ok: true });
});

for (const [label, change] of [
  ["缺配置", c => { delete c.source_event.ai_configuration; }],
  ["另一修订", c => { c.source_event.ai_configuration.revision++; }],
  ["另一昵称", c => { c.source_event.ai_configuration.name = "别人的AI"; }],
  ["另一头像", c => { c.source_event.ai_configuration.avatar = "B"; }],
  ["放宽等待", c => { c.source_event.ai_configuration.response_timeout_ms = 25000; }],
  ["放宽额度", c => { c.source_event.ai_configuration.max_public_per_hand = 7; }],
  ["无效额度", c => { c.source_event.ai_configuration.max_public_per_hand = 0; }],
  ["缺截止", c => { delete c.source_event.response_deadline_at; }],
]) {
  test(`runner ${label}不调模型、不重试，只为已知turn回填一次silent`, async () => {
    const context = configuredContext(); change(context);
    const f = fixture({ profileSnapshot: resolvedProfile(), configurationRevision: 3,
      override: (request) => request.command === "ai.start" ? response({ ok: true,
        result: { started: { turn_id: "turn-1" }, model_context: context } }) : undefined });
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 1 });
    assert.equal(f.evaluations(), 0);
    assert.deepEqual(f.fatals, ["agent_profile_binding_mismatch"]);
    assert.deepEqual(f.calls.at(-1).params, { turn_id: "turn-1", decision: "silent" });
    assert.deepEqual(await f.runner.tick(), { claimed: 0, resolved: 0 });
    assert.equal(f.calls.length, 3);
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
  });
}

test("runner 非法档案与配置修订在任何请求前拒绝", () => {
  const base = { connection: { origin: "http://127.0.0.1:7802", token: TOKEN },
    driver: { evaluate() { assert.fail("no driver"); } }, fetchImpl() { assert.fail("no HTTP"); } };
  for (const params of [{ profileSnapshot: resolvedProfile() }, { configurationRevision: 1 },
    { profileSnapshot: resolvedProfile(), configurationRevision: 0 },
    { profileSnapshot: { ...resolvedProfile(), persona: "extra" }, configurationRevision: 1 }]) {
    assert.throws(() => createSeatRunner({ ...base, ...params }), { code: "agent_profile_binding_mismatch" });
  }
});

function response(body, status = 200) {
  return new Response(JSON.stringify({ contract_version: CONTRACT_VERSION, status, ...body }), {
    status, headers: { "content-type": "application/json" },
  });
}

test("席位 runner 串行执行 take → start → evaluate → resolve，driver 只收到本席上下文", async () => {
  const calls = [];
  const driverSignals = [];
  const responses = [
    { ok: true, result: { seats_polled: 1, intents: [{ accepted: true, intent_id: "intent-1" }] } },
    { ok: true, result: { started: { turn_id: "turn-1" },
      model_context: { hand: { board: ["As"], seats: [{ id: "self", hole_cards: ["Ah", "Ad"] }] } } } },
    { ok: true, result: { resolved: { turn_id: "turn-1" } } },
  ];
  const driver = {
    async evaluate(input) {
      driverSignals.push(input.signal);
      assert.deepEqual(input.modelContext.hand.board, ["As"]);
      assert.deepEqual(input.aiProfile, { identity: { persona: defaultProfileContent().global.persona } });
      return { output: { kind: "public_speech", text: "我有点东西。" } };
    },
  };
  const runner = createSeatRunner({
    connection: { origin: "http://127.0.0.1:7802", token: TOKEN },
    driver,
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return response(responses.shift() ?? { ok: true, result: { seats_polled: 1, intents: [] } });
    },
  });
  assert.deepEqual(await runner.tick(), { claimed: 1, resolved: 1 });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((entry) => entry.body.command),
    ["ai.take_intents", "ai.start", "ai.resolve"]);
  assert.deepEqual(calls[2].body.params, { turn_id: "turn-1", decision: "public_speech", text: "我有点东西。" });
  assert.equal(calls[0].options.headers["x-tokengame-model-token"], TOKEN);
  assert.equal(driverSignals.length, 1);
  assert.equal(driverSignals[0] instanceof AbortSignal, true);
  assert.deepEqual(await runner.stop(), { cleanup_ok: true });
});

test("席位 runner 停止会取消正在运行的 driver 回合，并仍只尝试一次 silent 回填", async () => {
  let resolveEvaluation;
  const commands = [];
  const driver = {
    evaluate({ signal }) {
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
        resolveEvaluation = resolve;
      });
    },
  };
  const runner = createSeatRunner({
    connection: { origin: "http://127.0.0.1:7802", token: TOKEN },
    driver, pollMs: 10,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      commands.push(body);
      if (body.command === "ai.take_intents") {
        return response({ ok: true, result: { seats_polled: 1, intents: [{ accepted: true, intent_id: "intent-2" }] } });
      }
      if (body.command === "ai.start") {
        return response({ ok: true, result: { started: { turn_id: "turn-2" },
          model_context: { safe: true } } });
      }
      return response({ ok: true, result: { resolved: { turn_id: "turn-2" } } });
    },
  });
  const tick = runner.tick();
  while (!resolveEvaluation) await new Promise((resolve) => setImmediate(resolve));
  await runner.stop();
  await tick;
  assert.deepEqual(commands.at(-1).params, { turn_id: "turn-2", decision: "silent" });
  assert.equal(commands.filter((entry) => entry.command === "ai.resolve").length, 1);
  resolveEvaluation?.({ output: { kind: "silent" } });
});

function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}

function fixture({ hold, override, driverOutput, canEvaluate, ...options } = {}) {
  const entered = deferred();
  const gate = deferred();
  const calls = [];
  const fatals = [];
  const signals = [];
  const timeouts = [];
  let evaluations = 0;
  const runner = createSeatRunner({
    connection: { origin: "http://127.0.0.1:7802", token: TOKEN },
    onFatal: (code) => fatals.push(code),
    ...options,
    driver: { canEvaluate, async evaluate(input) {
      evaluations += 1;
      timeouts.push(input.timeoutMs);
      signals.push(input.signal);
      if (hold === "evaluate") { entered.resolve(); await gate.promise; }
      if (driverOutput instanceof Error) throw driverOutput;
      return driverOutput ?? { output: { kind: "public_speech", text: "中文😀" } };
    } },
    fetchImpl: async (_url, input) => {
      const request = JSON.parse(input.body);
      calls.push(request);
      signals.push(input.signal);
      if (hold === request.command) { entered.resolve(); await gate.promise; }
      const custom = override?.(request);
      if (custom instanceof Error) throw custom;
      if (custom) return custom;
      if (request.command === "ai.take_intents") return response({ ok: true,
        result: { seats_polled: 1, intents: [{ accepted: true, intent_id: "intent-1" }] } });
      if (request.command === "ai.start") return response({ ok: true,
        result: { started: { turn_id: "turn-1" }, model_context: { public_text: "中文😀" } } });
      return response({ ok: true, result: { resolved: { turn_id: request.params.turn_id } } });
    },
  });
  return { runner, calls, entered, gate, fatals, signals, timeouts, evaluations: () => evaluations };
}

test("启动回执已过期或不足一毫秒时仅静默释放，下一条新消息仍能使用本手唯一额度", async () => {
  let clock = 1_000_000, turn = 0;
  const delays = [1500, 1000, 999.5, 999];
  const f = fixture({ now: () => clock, profileSnapshot: resolvedProfile(), configurationRevision: 3,
    usagePolicy: { mode: "standard", per_hand: 1, per_session: 1 },
    override({ command, params }) {
      if (command === "ai.take_intents") clock += 2000; // 领任务的等待发生在权威启动之前。
      if (command === "ai.start") {
        clock += delays[turn++];
        const context = configuredContext();
        const started = { turn_id: "turn-" + turn, seat_id: "s", hand_index: 1, source_event_id: "e-" + turn };
        const model_context = { schema: "tokengame.seat-ai-context.v1", seat_id: "s", turn_id: started.turn_id,
          room: { room: { room_binding_id: "r" }, hand_index: 1 },
          source_event: { ...context.source_event, source_event_type: "PLAYER_PUBLIC_SPEECH", hand_index: 1,
            source_event_id: started.source_event_id } };
        return response({ ok: true, result: { started, model_context } });
      }
      if (command === "ai.resolve") {
        const resolved = { turn_id: params.turn_id, seat_id: "s", ...(turn < 4
          ? { reason: "response_timeout", decision: params.decision }
          : { hand_index: 1, source_event_id: "e-4", scope: "TABLE_PUBLIC", speaker_type: "SEAT_AI",
            text: params.text, poker_action_effect: null }) };
        return response({ ok: true, result: { resolved } });
      }
    } });
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 1 });
    assert.deepEqual(f.calls.at(-1).params, { turn_id: "turn-" + i, decision: "silent" });
    assert.equal(f.evaluations(), 0);
    assert.equal(f.runner.usage().calls, 0);
  }
  assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 1 });
  assert.deepEqual(f.timeouts, [1]);
  assert.equal(f.runner.usage(true).skipped_expired, 3);
  assert.equal(f.runner.handUsage(true).skipped_expired, 3);
  assert.equal(f.runner.handUsage(true).skipped_mode, 0);
  assert.deepEqual(f.runner.handUsage(), { hand_index: 1, calls: 1, published: 1, silent: 0, discarded: 0,
    unknown: 0, skipped_mode: 3, skipped_budget: 0 });
  assert.equal(f.calls.filter(c => c.command === "ai.resolve").length, 4);
  assert.deepEqual(f.fatals, []);
  assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
});

test("只用单调时钟收紧带截止的驱动时长，保留本机上限、独立测试窗和旧版行为", async () => {
  for (const [source, options, expected] of [
    [configuredContext().source_event, {}, 749],
    [configuredContext().source_event, { turnTimeoutMs: 500 }, 500],
    [{ response_deadline_at: 123, test_response_window_ms: LOCAL_TEST_WINDOW_MS },
      { testWindowMs: LOCAL_TEST_WINDOW_MS }, LOCAL_TEST_WINDOW_MS - 251],
    [{ response_deadline_at: 123, test_response_window_ms: LOCAL_TEST_WINDOW_MS }, {}, 25_000],
    [undefined, { turnTimeoutMs: 500 }, 500],
  ]) {
    let clock = 10_000;
    const f = fixture({ ...options, now: () => clock,
      canEvaluate() { clock += 0.5; return true; },
      override({ command }) {
        if (command !== "ai.start") return;
        clock += 250;
        return response({ ok: true, result: { started: { turn_id: "turn-1" }, model_context: { source_event: source } } });
      } });
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 1 });
    assert.deepEqual(f.timeouts, [expected]);
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
  }
});

for (const hold of ["ai.take_intents", "ai.start", "evaluate", "ai.resolve"]) {
  test(`stop 等待手动 tick 的 ${hold} 返回，迟到结果不追加公开或新回合`, async () => {
    const f = fixture({ hold });
    const tick = f.runner.tick();
    await f.entered.promise;
    assert.equal(f.runner.status().busy, true);
    let stopped = false;
    const stop = f.runner.stop().then((value) => { stopped = true; return value; });
    await Promise.resolve();
    assert.equal(stopped, false);
    assert.equal(f.signals.at(-1).aborted, true);
    f.gate.resolve();
    const outcome = await tick;
    assert.deepEqual(await stop, { cleanup_ok: true });
    assert.equal(f.runner.status().busy, false);
    const resolves = f.calls.filter((entry) => entry.command === "ai.resolve");
    assert.equal(resolves.length, hold === "ai.take_intents" ? 0 : 1);
    if (resolves.length) assert.equal(resolves[0].params.decision, hold === "ai.resolve" ? "public_speech" : "silent");
    assert.equal(outcome.resolved, resolves.length);
    assert.equal(f.evaluations(), ["evaluate", "ai.resolve"].includes(hold) ? 1 : 0);
    const count = f.calls.length;
    await f.runner.start();
    assert.deepEqual(await f.runner.tick(), { claimed: 0, resolved: 0 });
    assert.equal(f.calls.length, count);
  });
}

for (const hold of ["ai.take_intents", "ai.start", "evaluate"]) {
  test(`授权在 ${hold} 等待期间过期，下一边界终止并只清理已知回合`, async () => {
    let valid = true;
    const f = fixture({ hold, isAuthorized: () => valid });
    const tick = f.runner.tick();
    await f.entered.promise;
    valid = false;
    f.gate.resolve();
    await tick;
    assert.deepEqual(f.fatals, ["agent_grant_rejected"]);
    assert.equal(f.evaluations(), hold === "evaluate" ? 1 : 0);
    const resolves = f.calls.filter((entry) => entry.command === "ai.resolve");
    assert.equal(resolves.length, hold === "ai.take_intents" ? 0 : 1);
    if (resolves.length) assert.equal(resolves[0].params.decision, "silent");
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
    valid = true;
    const count = f.calls.length;
    await f.runner.start();
    await f.runner.tick();
    assert.equal(f.calls.length, count);
  });
}

test("并发 tick 与后台 loop 共用一个槽，私测占用时不领取且可恢复", async () => {
  let available = false;
  const f = fixture({ hold: "ai.take_intents", isAvailable: () => available });
  assert.deepEqual(await f.runner.tick(), { claimed: 0, resolved: 0 });
  assert.equal(f.calls.length, 0);
  assert.equal(f.runner.status().state, "ready");
  available = true;
  const first = f.runner.tick();
  assert.equal(f.runner.tick(), first);
  const loop = f.runner.start();
  await f.entered.promise;
  assert.equal(f.runner.tick(), first);
  assert.equal(f.calls.length, 1);
  f.gate.resolve();
  assert.deepEqual(await first, { claimed: 1, resolved: 1 });
  await f.runner.stop();
  await loop;
  assert.equal(f.calls.length, 3);
  assert.equal(f.evaluations(), 1);
});

for (const status of [401, 403]) {
  for (const command of ["ai.take_intents", "ai.start", "ai.resolve"]) {
    test(`${command} 收到 ${status} 后停止，不将失败回执计为成功或无限轮询`, async () => {
      const f = fixture({ override: (request) => request.command === command
        ? response({ ok: false, code: "model_auth_rejected", details: { secret: TOKEN } }, status) : null });
      const result = await f.runner.tick();
      assert.equal(result.resolved, 0);
      assert.deepEqual(f.fatals, ["agent_grant_rejected"]);
      assert.deepEqual(await f.runner.stop(), { cleanup_ok: command === "ai.take_intents" });
      const count = f.calls.length;
      await f.runner.tick();
      await f.runner.start();
      assert.equal(f.calls.length, count);
      assert.ok(!JSON.stringify(f.runner.status()).includes(TOKEN));
    });
  }
}

const NO_START_CASES = [
  ["seat_ai_off", 409],
  ["intent_not_found", 404],
  ["intent_claim_superseded", 409],
  ["seat_turn_already_active", 409],
  ["evaluation_cooldown", 429],
  ["ai_hand_quota_exhausted", 429],
];

for (const [code, status] of NO_START_CASES) {
  test(`ai.start 的 ${code} 只放弃当前领取，下次权威重新授予后才启动`, async () => {
    let claims = 0;
    let starts = 0;
    const f = fixture({ override: (request) => {
      if (request.command === "ai.take_intents" && ++claims === 2) {
        return response({ ok: true, result: { seats_polled: 1, intents: [] } });
      }
      if (request.command === "ai.start" && ++starts === 1) {
        return response({ ok: false, code, details: { secret: TOKEN } }, status);
      }
      return null;
    } });
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 0 });
    assert.equal(f.evaluations(), 0);
    assert.deepEqual(f.calls.map(({ command }) => command), ["ai.take_intents", "ai.start"]);
    assert.deepEqual(f.runner.status(), { state: "ready", busy: false, stage: "idle", code: null, cleanup_ok: true });
    assert.deepEqual(f.fatals, []);
    assert.deepEqual(await f.runner.tick(), { claimed: 0, resolved: 0 });
    assert.equal(starts, 1, "空领取不能重用上一次 intent 或 claim");
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 1 });
    assert.deepEqual(f.calls.map(({ command }) => command),
      ["ai.take_intents", "ai.start", "ai.take_intents", "ai.take_intents", "ai.start", "ai.resolve"]);
    assert.equal(starts, 2);
    assert.equal(f.evaluations(), 1);
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
  });

  for (const command of ["ai.take_intents", "ai.resolve"]) {
    test(`${command} 的 ${code} 不能套用 ai.start 无副作用豁免`, async () => {
      const f = fixture({ override: (request) => request.command === command
        ? response({ ok: false, code }, status) : null });
      assert.equal((await f.runner.tick()).resolved, 0);
      assert.deepEqual(f.fatals, ["agent_table_command_failed"]);
      assert.deepEqual(await f.runner.stop(), { cleanup_ok: command === "ai.take_intents" });
      const count = f.calls.length;
      await f.runner.tick();
      await f.runner.start();
      assert.equal(f.calls.length, count);
    });
  }
}

for (const [label, rejection] of [
  ["未知409", () => response({ ok: false, code: "unknown_business_error" }, 409)],
  ["未知429", () => response({ ok: false, code: "unknown_business_error" }, 429)],
  ["已知码但错误状态", () => response({ ok: false, code: "seat_ai_off" }, 500)],
  ["已知码但鉴权拒绝", () => response({ ok: false, code: "seat_ai_off" }, 403)],
  ["多余信封字段", () => response({ ok: false, code: "seat_ai_off", retry: true }, 409)],
  ["状态与HTTP不符", () => response({ ok: false, code: "seat_ai_off", status: 429 }, 409)],
  ["缺失错误码", () => response({ ok: false }, 409)],
]) {
  test(`ai.start ${label}仍失败关闭，不能声称未创建回合`, async () => {
    const f = fixture({ override: (request) => request.command === "ai.start" ? rejection() : null });
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 0 });
    assert.equal(f.fatals.length, 1);
    assert.equal(f.runner.status().state, "failed");
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: false });
    assert.equal(f.evaluations(), 0);
    await f.runner.tick();
    await f.runner.start();
    assert.deepEqual(f.calls.map(({ command }) => command), ["ai.take_intents", "ai.start"]);
  });
}

for (const reason of ["stop", "expired"]) {
  test(`正常拒绝迟到前 ${reason} 仍是终态，不会恢复调度`, async () => {
    let authorized = true;
    const f = fixture({ hold: "ai.start", isAuthorized: () => authorized,
      override: (request) => request.command === "ai.start"
        ? response({ ok: false, code: "seat_ai_off" }, 409) : null });
    const tick = f.runner.tick();
    await f.entered.promise;
    const stopped = reason === "stop" ? f.runner.stop() : null;
    authorized = false;
    f.gate.resolve();
    assert.deepEqual(await tick, { claimed: 1, resolved: 0 });
    assert.deepEqual(f.fatals, reason === "stop" ? [] : ["agent_grant_rejected"]);
    assert.deepEqual(await (stopped ?? f.runner.stop()), { cleanup_ok: true });
    authorized = true;
    await f.runner.start();
    await f.runner.tick();
    assert.equal(f.calls.length, 2);
    assert.equal(f.evaluations(), 0);
  });
}

for (const command of ["ai.take_intents", "ai.start", "ai.resolve"]) {
  test(`${command} 传输结果未知不重发，未知启动或结算不声称清理成功`, async () => {
    const f = fixture({ override: (request) => request.command === command ? new Error(TOKEN) : null });
    const result = await f.runner.tick();
    assert.equal(result.resolved, 0);
    assert.deepEqual(f.fatals, ["agent_table_command_failed"]);
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: command === "ai.take_intents" });
    const count = f.calls.length;
    await f.runner.tick();
    assert.equal(f.calls.length, count);
    assert.ok(!JSON.stringify(f.runner.status()).includes(TOKEN));
  });
}

for (const resolved of [undefined, {}, { turn_id: "other-turn" }]) {
  test(`缺失或错配 resolved 回执 ${JSON.stringify(resolved)} 不算成功`, async () => {
    const f = fixture({ override: (request) => request.command === "ai.resolve"
      ? response({ ok: true, result: { resolved } }) : null });
    assert.equal((await f.runner.tick()).resolved, 0);
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: false });
    assert.equal(f.calls.filter((entry) => entry.command === "ai.resolve").length, 1);
  });
}

for (const output of [new Error(TOKEN), { output: { kind: "public_speech", text: "" } }]) {
  test(`模型${output instanceof Error ? "失败" : "非法输出"}停止调度，并用真实 silent 回执释放一次`, async () => {
    const f = fixture({ driverOutput: output });
    assert.deepEqual(await f.runner.tick(), { claimed: 1, resolved: 1 });
    assert.equal(f.fatals.length, 1);
    assert.equal(f.fatals[0], output instanceof Error ? "agent_driver_failed" : "driver_response_invalid");
    assert.deepEqual(f.calls.at(-1).params, { turn_id: "turn-1", decision: "silent" });
    assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
    await f.runner.tick();
    assert.equal(f.calls.length, 3);
  });
}

test("stop 自身等待一次 silent 清理回执，清理失败保持未知且不再次发布", async () => {
  const entered = deferred();
  const finish = deferred();
  let ownerStop;
  const f = fixture({ driverOutput: new Error("private-model-error"),
    onFatal: () => { ownerStop = f.runner.stop(); },
    override: (request) => {
      if (request.command !== "ai.resolve") return null;
      assert.equal(request.params.decision, "silent");
      entered.resolve();
      return finish.promise;
    },
  });
  const tick = f.runner.tick();
  await entered.promise;
  let done = false;
  ownerStop.then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(f.runner.status().busy, true);
  finish.resolve(response({ ok: false, code: "turn_not_active" }, 409));
  assert.equal((await tick).resolved, 0);
  assert.deepEqual(await ownerStop, { cleanup_ok: false });
  assert.equal(f.calls.filter((entry) => entry.command === "ai.resolve").length, 1);
});

test("授权在 resolve 回执返回前过期，保留已确认效果并停止后续调度", async () => {
  let valid = true;
  const f = fixture({ hold: "ai.resolve", isAuthorized: () => valid });
  const tick = f.runner.tick();
  await f.entered.promise;
  valid = false;
  f.gate.resolve();
  assert.equal((await tick).resolved, 1);
  assert.deepEqual(f.fatals, ["agent_grant_rejected"]);
  assert.deepEqual(await f.runner.stop(), { cleanup_ok: true });
  await f.runner.tick();
  assert.equal(f.calls.length, 3);
});
