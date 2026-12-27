"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");
const { checkTable, LocalAgent } = require("../src/agent/server.cjs");
const { AGENT_LIMITS, AGENT_POLICY_VERSION } = require("../src/shared/agent-protocol.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
const { MODEL_CONNECTION_SCHEMA } = require("../src/shared/endpoints.cjs");
const { USAGE_SCOPE_HEADER, usageScopeDigest } = require("../src/shared/model-connection-file.cjs");

const origin = "http://127.0.0.1:7802", token = "m".repeat(43);
const connection = { schema: MODEL_CONNECTION_SCHEMA, table_origin: origin, model_token: token };
const active = () => Response.json({ ok: true, binding: "active" }, {
  headers: { [USAGE_SCOPE_HEADER]: usageScopeDigest("room", "seat") },
});
const reply = result => Response.json({ contract_version: CONTRACT_VERSION, ok: true, status: 200, result });
const never = () => new Promise(() => {});
const byNextTurn = task => Promise.race([task, new Promise((_, reject) =>
  setImmediate(() => reject(new Error("检查仍在等待已中断的传输"))))]);

for (const stage of ["fetch", "read", "reader.cancel", "body.cancel"]) {
  test(`核验期间 ${stage} 失联，截止后不等底层释放，不重发`, async t => {
    const clock = new AbortController(), entered = Promise.withResolvers();
    t.mock.method(AbortSignal, "timeout", ms => {
      assert.equal(ms, AGENT_LIMITS.checkMs);
      return clock.signal;
    });
    let calls = 0, releases = 0;
    function stall() { entered.resolve(); return never(); }
    const checked = checkTable({ origin, token }, new AbortController().signal, () => {
      calls++;
      if (stage === "fetch") return stall();
      if (stage === "body.cancel") return { ok: false, body: { cancel: stall } };
      return { ok: true, body: { getReader: () => ({
        read: stage === "read" ? stall : () => ({ done: true }),
        cancel: stage === "reader.cancel" ? stall : never,
        releaseLock() { releases++; },
      }) } };
    });
    const result = assert.rejects(checked, { code: "agent_table_check_failed" });
    await entered.promise;
    clock.abort();
    await byNextTurn(result);
    assert.equal(calls, 1);
    assert.equal(releases, ["read", "reader.cancel"].includes(stage) ? 1 : 0);
  });
}

test("核验截止时计时器尚未调度，迟到成功也不能恢复连接", async t => {
  const clock = { at: 0 };
  t.mock.method(performance, "now", () => clock.at);
  await assert.rejects(checkTable({ origin, token }, new AbortController().signal, () => {
    clock.at = AGENT_LIMITS.checkMs;
    return active();
  }), { code: "agent_table_check_failed" });
});

// No listener, device files or model. Exercise the real agent, runner and
// response projection with an in-memory transport and a synthetic driver.
function fixture(t, fetchImpl) {
  let evaluations = 0;
  const agent = new LocalAgent({}, { fetchImpl, driverFactory: () => ({
    async connect() {}, status() { return { state: "ready" }; },
    async evaluate() { evaluations++; return { output: { kind: "public_speech", text: "仅发一次" } }; },
    async testAiResponse() { assert.fail("不应私测"); },
    async close() { return { cleanup_ok: true }; },
  }) });
  agent.origin = "http://127.0.0.1:" + agent.port;
  agent.device.value = { enabled: true, policy_version: AGENT_POLICY_VERSION, approved_origins: [origin] };
  agent.device.seatGameTaskStore = () => ({});
  t.after(() => agent.stop());
  const verifier = "a".repeat(43);
  function grant() {
    const value = { origin, id: randomUUID(), expires: Date.now() + 60000,
      hash: createHash("sha256").update(verifier).digest("base64url") };
    agent.grants.set(value.id, value);
    return value;
  }
  const owner = grant(), next = grant();
  async function diagnose(receive = () => {}) {
    const req = Readable.from([Buffer.from(JSON.stringify({
      schema: "tokengold.agent.status.request.v1", request_id: randomUUID(),
    }))]);
    const headers = { host: "127.0.0.1:" + agent.port, origin, authorization: "TokenGold " + owner.id + "." + verifier,
      "content-type": "application/json", "x-tokengold-agent-protocol": "1" };
    Object.assign(req, { method: "POST", url: "/v1/diagnostics/check", headers, rawHeaders: Object.entries(headers).flat() });
    let status;
    await agent.handle(req, { writeHead(code) { status = code; }, end(payload) { receive(JSON.parse(payload)); } });
    return status;
  }
  return { agent, owner, next, diagnose, evaluations: () => evaluations };
}

test("激活诊断进行中本席失败，取消的牌桌读取不覆盖实际原因，重新激活清除旧原因", async t => {
  const began = Promise.withResolvers(), release = Promise.withResolvers();
  let checks = 0;
  const { agent, owner, diagnose } = fixture(t, url => {
    if (!url.endsWith("/api/model/check")) return reply({ seats_polled: 1, intents: [] });
    if (++checks !== 2) return active();
    began.resolve();
    return release.promise;
  });
  await agent.activate(owner, { connection });
  const seat = agent.active;
  let result;
  const pending = diagnose(body => { result = body; });
  await began.promise;
  agent.failSeat(seat, "driver_response_timeout");
  try { assert.equal(await byNextTurn(pending), 503); }
  finally { release.resolve(active()); }
  assert.deepEqual(result, { ok: false, code: "driver_response_timeout" });
  await agent.driverCleanup;
  assert.equal(agent.seatFailure(owner), "driver_response_timeout");
  await agent.activate(owner, { connection });
  agent.failSeat(seat, "app_server_output_limit");
  assert.ok(agent.active);
  await agent.clearSeat();
  assert.equal(agent.seatFailure(owner), null);
});

test("续接检查失联，截止后解除原席暂停，不能换授权或自动重试", async t => {
  const clock = new AbortController(), entered = Promise.withResolvers();
  let checks = 0, claims = 0;
  const { agent, owner, next } = fixture(t, url => {
    if (!url.endsWith("/api/model/check")) { claims++; return reply({ seats_polled: 1, intents: [] }); }
    if (++checks === 1) return active();
    entered.resolve();
    return never();
  });
  await agent.activate(owner, { connection });
  const seat = agent.active, runner = seat.runner;
  await runner.tick();
  t.mock.method(AbortSignal, "timeout", () => clock.signal);
  const resume = assert.rejects(agent.resumeSeat(next, { connection }), { code: "agent_table_check_failed" });
  await entered.promise;
  const before = claims;
  await runner.tick();
  assert.equal(claims, before);
  clock.abort();
  await byNextTurn(resume);
  assert.equal(agent.active, seat);
  assert.equal(seat.grant, owner);
  await runner.tick();
  assert.equal(claims, before + 1);
  assert.equal(checks, 2);
});

for (const [handover, lost] of [["none", true], ["next", true], ["back", true], ["back", false]]) {
  test(`诊断迟到${lost ? "失败" : "成功"}只影响原控制权下的席位，转交情况 ${handover}`, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let checks = 0;
    const { agent, owner, next, diagnose } = fixture(t, async url => {
      if (!url.endsWith("/api/model/check")) return reply({ seats_polled: 1, intents: [] });
      if (++checks !== 2) return active();
      entered.resolve(); await release.promise;
      if (lost) throw new Error("诊断回程中断");
      return active();
    });
    await agent.activate(owner, { connection });
    const seat = agent.active, pending = diagnose();
    await entered.promise;
    try {
      if (handover !== "none") await agent.resumeSeat(next, { connection });
      if (handover === "back") await agent.resumeSeat(owner, { connection });
    } finally { release.resolve(); }
    assert.equal(await pending, lost ? 502 : 409);
    const current = handover === "next" ? next : owner;
    assert.equal(agent.active, handover === "none" ? null : seat);
    assert.equal(agent.status(origin, current).gates.driver, handover !== "none");
  });
}

for (const lost of ["ai.take_intents", "ai.start", "ai.resolve"]) {
  test(`${lost} 回执丢失后助手进程仍活着，席位离线，原调用保留未确认且不重发`, async t => {
    const commands = [], entered = Promise.withResolvers(), release = Promise.withResolvers();
    const { agent, owner, evaluations } = fixture(t, async (url, init) => {
      if (url.endsWith("/api/model/check")) return active();
      const { command } = JSON.parse(init.body);
      commands.push(command);
      if (command === lost) { entered.resolve(); await release.promise; throw new Error(token); }
      if (command === "ai.take_intents") return reply({ seats_polled: 1, intents: [{ accepted: true, intent_id: "intent" }] });
      return reply({ started: { turn_id: "turn" }, model_context: {
        schema: "tokengame.seat-ai-context.v1", seat_id: "seat", turn_id: "turn",
        room: { room: { room_id: "room", room_binding_id: "binding" }, hand_index: 1 },
        source_event: { hand_index: 1, source_event_type: "RAISE", source_event_id: "event" },
      } });
    });
    await agent.activate(owner, { connection });
    const runner = agent.active.runner;
    await entered.promise;
    const running = runner.start();
    release.resolve();
    await running;
    await agent.driverCleanup;
    const status = agent.status(origin, owner, false, true, true);
    assert.equal(status.agent, "ready");
    assert.equal(status.seat.state, "inactive");
    assert.equal(status.gates.driver, false);
    assert.equal(status.gates.seat_credential, false);
    assert.equal(agent.driverCleanupOk, lost === "ai.take_intents");
    if (lost !== "ai.take_intents") {
      await assert.rejects(agent.activate(owner, { connection }), { code: "agent_cleanup_failed" });
    }
    await runner.tick();
    assert.equal(commands.filter(name => name === lost).length, 1);
    const expected = lost === "ai.resolve" ? 1 : 0;
    assert.equal(evaluations(), expected);
    assert.equal(runner.usage().calls, expected);
    assert.equal(runner.usage().unknown, expected);
    assert.equal(runner.usage().published, 0);
    assert.equal(agent.usageSessions.size, expected);
  });
}
