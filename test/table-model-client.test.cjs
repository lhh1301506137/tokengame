"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createTableModelClient } = require("../src/agent/table-model-client.cjs");
const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");

const connection = { origin: "http://127.0.0.1:7802", token: "t".repeat(32) };
function envelope(result) { return { contract_version: CONTRACT_VERSION, ok: true, status: 200, result }; }
function json(value, status = 200) { return new Response(JSON.stringify(value), { status }); }
function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}

test("客户端复用严格 origin/token 规则并保存连接快照，拒绝 URL 规范化绕过", async () => {
  for (const origin of ["http://example.com", "https://example.com/path/..", "https://u:p@example.com",
    "https://example.com/?secret=x", "https://example.com/#x", "https://example.com\\", " https://example.com"]) {
    assert.throws(() => createTableModelClient({ connection: { ...connection, origin } }),
      { code: "agent_invalid_configuration" });
  }
  for (const token of ["token", "a".repeat(257), "t".repeat(32) + "\n", "t".repeat(31) + "/"]) {
    assert.throws(() => createTableModelClient({ connection: { ...connection, token } }),
      { code: "agent_invalid_configuration" });
  }
  const mutable = { ...connection, origin: "https://example.com/" };
  const requests = [];
  const client = createTableModelClient({ connection: mutable, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return json(envelope({ seats_polled: 1, intents: [] }));
  } });
  mutable.origin = "https://attacker.invalid";
  mutable.token = "changed";
  await client.call("ai.take_intents");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://example.com/api/model/command");
  assert.equal(requests[0].options.headers["x-tokengame-model-token"], connection.token);
  assert.equal(requests[0].options.redirect, "error");
});

test("UTF8 按单字节分块仍完整还原中文/emoji，返回仅 runner 所需字段", async () => {
  const expected = { text: "你好😀𠮷牌桌", seats: [{ hole_cards: ["Ah", "Ad"] }] };
  const bytes = Buffer.from(JSON.stringify(envelope({ started: { turn_id: "turn-1", seat_id: "private-seat" },
    model_context: expected, unrelated: "discard" })));
  const client = createTableModelClient({ connection, fetchImpl: async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  })) });
  assert.deepEqual(await client.call("ai.start", { intent_id: "intent-1" }),
    { ok: true, body: { result: { started: { turn_id: "turn-1" }, model_context: expected } } });
});

test("拒绝无效、截断 UTF8 和超大响应，不吞错误继续解析", async () => {
  for (const bytes of [Uint8Array.of(0xc3, 0x28), Uint8Array.of(0xf0, 0x9f), Buffer.alloc(64 * 1024 + 1, 32)]) {
    const client = createTableModelClient({ connection, fetchImpl: async () => new Response(bytes) });
    await assert.rejects(client.call("ai.take_intents"), { code: "agent_table_command_failed" });
  }
});

test("版本、HTTP 状态、ok 与信封字段必须一致", async () => {
  const valid = envelope({ seats_polled: 1, intents: [] });
  const { contract_version: _version, ...missingVersion } = valid;
  for (const value of [missingVersion, { ...valid, contract_version: CONTRACT_VERSION + 1 },
    { ...valid, status: 201 }, { ...valid, ok: false, code: "rejected" }, { ...valid, raw_secret: connection.token },
    null, [], { ...valid, result: null }]) {
    const client = createTableModelClient({ connection, fetchImpl: async () => json(value) });
    await assert.rejects(client.call("ai.take_intents"), { code: "agent_table_command_failed" });
  }
});

test("领取只接受一席最多一个合法待办，拒绝混杂失败和非法命令参数", async () => {
  for (const result of [{ intents: [] }, { seats_polled: 2, intents: [] },
    { seats_polled: 1, intents: [{ intent_id: "x" }] },
    { seats_polled: 1, intents: [{ intent_id: "x", accepted: true }, { intent_id: "y", accepted: true }] },
    { seats_polled: 1, intents: [], failures: [{ code: "denied" }] }]) {
    const client = createTableModelClient({ connection, fetchImpl: async () => json(envelope(result)) });
    await assert.rejects(client.call("ai.take_intents"), { code: "agent_table_command_failed" });
  }
  let calls = 0;
  const client = createTableModelClient({ connection, fetchImpl: async () => { calls += 1; } });
  for (const [command, params] of [["view.hand", {}], ["ai.start", { intent_id: "x", seat_id: "other" }],
    ["ai.resolve", { turn_id: "x", decision: "silent", text: "not silent" }]]) {
    await assert.rejects(client.call(command, params), { code: "agent_invalid_request" });
  }
  assert.equal(calls, 0);
});

test("失败信封只返回稳定错误字段，不返回 details、令牌或上游正文", async () => {
  const client = createTableModelClient({ connection, fetchImpl: async () => json({
    contract_version: CONTRACT_VERSION, ok: false, status: 403, code: "model_auth_rejected",
    details: { model_token: connection.token, path: "C:/private" },
  }, 403) });
  assert.deepEqual(await client.call("ai.take_intents"),
    { ok: false, body: { code: "model_auth_rejected", status: 403 } });
});

for (const stage of ["fetch", "body"]) {
  test(`取消传到实际 fetch 的 ${stage} 阶段，释放监听器且不泄露错误正文`, async () => {
    const entered = deferred();
    let actualSignal;
    const caller = new AbortController();
    let listeners = 0;
    const add = caller.signal.addEventListener.bind(caller.signal);
    const remove = caller.signal.removeEventListener.bind(caller.signal);
    caller.signal.addEventListener = (...args) => { listeners += 1; return add(...args); };
    caller.signal.removeEventListener = (...args) => { listeners -= 1; return remove(...args); };
    const client = createTableModelClient({ connection, fetchImpl: async (_url, options) => {
      actualSignal = options.signal;
      if (stage === "fetch") return new Promise((_resolve, reject) => {
        actualSignal.addEventListener("abort", () => reject(new Error(connection.token)), { once: true });
        entered.resolve();
      });
      return new Response(new ReadableStream({ start(controller) {
        actualSignal.addEventListener("abort", () => controller.error(new Error(connection.token)), { once: true });
        entered.resolve();
      } }));
    } });
    const call = client.call("ai.take_intents", {}, { signal: caller.signal });
    await entered.promise;
    caller.abort();
    await assert.rejects(call, { code: "agent_activation_cancelled", message: "agent_activation_cancelled" });
    assert.equal(actualSignal.aborted, true);
    assert.equal(listeners, 0);
    await assert.rejects(client.call("ai.take_intents", {}, { signal: caller.signal }),
      { code: "agent_activation_cancelled" });
  });
}

test("完整晚到 start 回执仍可交给 runner 清理，客户端不重新请求", async () => {
  const entered = deferred();
  const gate = deferred();
  let calls = 0;
  let actualSignal;
  const caller = new AbortController();
  const client = createTableModelClient({ connection, fetchImpl: async (_url, input) => {
    calls += 1;
    actualSignal = input.signal;
    entered.resolve();
    await gate.promise;
    return json(envelope({ started: { turn_id: "turn-1" }, model_context: { text: "late" } }));
  } });
  const call = client.call("ai.start", { intent_id: "intent-1" }, { signal: caller.signal });
  await entered.promise;
  caller.abort();
  gate.resolve();
  const result = await call;
  assert.equal(result.body.result.started.turn_id, "turn-1");
  assert.equal(actualSignal.aborted, true);
  assert.equal(calls, 1);
});

for (const stage of ["fetch", "body"]) {
  test(`${stage} 卡住时仍有确定截止，取消 fetch 且不等待悬挂的 reader.cancel`, async () => {
    const entered = deferred();
    let at = 0;
    let timerCallback;
    let clears = 0;
    let signal;
    let cancels = 0;
    let releases = 0;
    const client = createTableModelClient({ connection, now: () => at,
      setTimeoutImpl: (callback, ms) => { assert.equal(ms, 20); timerCallback = callback; return 7; },
      clearTimeoutImpl: (id) => { assert.equal(id, 7); clears += 1; },
      fetchImpl: (_url, input) => {
        signal = input.signal;
        if (stage === "fetch") { entered.resolve(); return new Promise(() => {}); }
        return { ok: true, status: 200, redirected: false, body: { getReader() { return {
          read() { entered.resolve(); return new Promise(() => {}); },
          cancel() { cancels += 1; return new Promise(() => {}); },
          releaseLock() { releases += 1; },
        }; } } };
      },
    });
    let settled = false;
    const pending = client.call("ai.take_intents", {}, { timeoutMs: 20 });
    const checked = assert.rejects(pending, { code: "agent_table_command_failed" }).then(() => { settled = true; });
    await entered.promise;
    at = 19;
    await Promise.resolve();
    assert.equal(settled, false);
    at = 20;
    timerCallback();
    await checked;
    assert.equal(signal.aborted, true);
    assert.equal(clears, 1);
    assert.equal(cancels, stage === "body" ? 1 : 0);
    assert.equal(releases, stage === "body" ? 1 : 0);
  });
}

test("响应刚到单调截止时刻而计时器尚未执行，也不能接收为成功", async () => {
  let at = 0;
  let signal;
  let clears = 0;
  const client = createTableModelClient({ connection, now: () => at,
    setTimeoutImpl: () => 9, clearTimeoutImpl: () => { clears += 1; },
    fetchImpl: async (_url, input) => {
      signal = input.signal;
      at = 25;
      return json(envelope({ seats_polled: 1, intents: [] }));
    },
  });
  await assert.rejects(client.call("ai.take_intents", {}, { timeoutMs: 25 }),
    { code: "agent_table_command_failed" });
  assert.equal(signal.aborted, true);
  assert.equal(clears, 1);
});
