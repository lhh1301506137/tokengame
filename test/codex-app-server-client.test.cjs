"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  AI_TURN_OUTPUT_SCHEMA,
  structuredOutput,
} = require("../src/host/codex-app-server-client.cjs");
const { fixture, initialize, threadResult, ROOT } = require("../test-support/fake-codex-app-server.cjs");

test("App Server starts only on demand and performs the exact stdio handshake", async () => {
  const priorSecret = process.env.TOKENGAME_TEST_SECRET;
  process.env.TOKENGAME_TEST_SECRET = "must-not-reach-child";
  const f = fixture(initialize);
  const configRoot = path.resolve(ROOT, "..");
  const client = f.client({ configCwd: configRoot });
  try {
    assert.equal(f.spawns.length, 0);
    await client.start();
    assert.equal(f.spawns.length, 1);
    assert.deepEqual(f.spawns[0].args, ["app-server", "--stdio"]);
    assert.equal(f.spawns[0].options.shell, false);
    assert.equal(f.spawns[0].options.windowsHide, true);
    assert.equal(f.spawns[0].options.cwd, configRoot);
    assert.deepEqual(f.spawns[0].options.stdio, ["pipe", "pipe", "pipe"]);
    assert.equal(f.spawns[0].options.env.TOKENGAME_TEST_SECRET, undefined);
    assert.equal(f.messages[0].method, "initialize");
    assert.deepEqual(f.messages[0].params.clientInfo, {
      name: "tokengold-agent", title: "TokenGold Agent", version: "0.1.0",
    });
    assert.deepEqual(f.messages[1], { method: "initialized" });
  } finally {
    await client.close();
    if (priorSecret === undefined) delete process.env.TOKENGAME_TEST_SECRET;
    else process.env.TOKENGAME_TEST_SECRET = priorSecret;
  }
});

test("dedicated thread start and resume preserve runtime model provenance", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "thread/start") api.respond(message.id, threadResult("thread-game", "gpt-host", "max"));
    if (message.method === "thread/resume") api.respond(message.id, threadResult("thread-game", "gpt-host", null));
  });
  const client = f.client();
  try {
    const started = await client.startDedicatedThread({ developerInstructions: "Only evaluate TokenGold turns." });
    assert.deepEqual(started, {
      thread_id: "thread-game", model: "gpt-host", model_provider: "openai", reasoning_effort: "max",
    });
    const startCall = f.messages.find((message) => message.method === "thread/start");
    assert.equal(startCall.params.cwd, ROOT);
    assert.equal(startCall.params.approvalPolicy, "never");
    assert.equal(startCall.params.sandbox, "read-only");
    assert.equal(Object.hasOwn(startCall.params, "model"), false);

    const resumed = await client.resumeThread("thread-game");
    assert.deepEqual(resumed, {
      thread_id: "thread-game", model: "gpt-host", model_provider: "openai", reasoning_effort: "unknown",
    });
    const resumeCall = f.messages.find((message) => message.method === "thread/resume");
    assert.equal(resumeCall.params.threadId, "thread-game");
    assert.equal(resumeCall.params.excludeTurns, true);
    assert.equal(resumeCall.params.sandbox, "read-only");
    assert.equal(resumeCall.params.approvalPolicy, "never");
  } finally { await client.close(); }
});

test("connection requests use their own deadline even when the model-turn ceiling is shorter", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "thread/start") api.respond(message.id, threadResult("thread-game"));
  });
  const client = f.client({ requestTimeoutMs: 200, turnTimeoutMs: 100 });
  try {
    const thread = await client.startDedicatedThread();
    assert.equal(thread.thread_id, "thread-game");
    assert.equal(f.spawns.length, 1);
    assert.deepEqual(f.messages.map(message => message.method), ["initialize", "initialized", "thread/start"]);
    await assert.rejects(client.runStructuredTurn({ threadId: thread.thread_id, prompt: "bounded", timeoutMs: 101 }),
      { code: "app_server_invalid_request" });
    assert.equal(f.messages.filter(message => message.method === "turn/start").length, 0,
      "a larger request budget must not relax the model-turn ceiling");
  } finally { await client.close(); }
});

test("ephemeral capability probe cannot silently replace the persistent game task path", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "thread/start") api.respond(message.id, threadResult("probe-thread"));
  });
  const client = f.client();
  try {
    await client.startEphemeralProbeThread();
    const probe = f.messages.find((message) => message.method === "thread/start");
    assert.equal(probe.params.ephemeral, true);
  } finally { await client.close(); }

  const persistent = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "thread/start") api.respond(message.id, threadResult("game-thread"));
  });
  const persistentClient = persistent.client();
  try {
    await persistentClient.startDedicatedThread();
    const game = persistent.messages.find((message) => message.method === "thread/start");
    assert.equal(game.params.ephemeral, false);
  } finally { await persistentClient.close(); }
});

test("capability inspection returns a bounded sanitized model and MCP inventory", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "model/list") api.respond(message.id, {
      data: [{
        id: "model-id", model: "gpt-host", isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [
          { reasoningEffort: "low", description: "not copied" },
          { reasoningEffort: "high", description: "not copied" },
        ],
      }],
      nextCursor: null,
    });
    if (message.method === "mcpServerStatus/list") api.respond(message.id, {
      data: [{
        name: "tokengame_table",
        authStatus: "unsupported",
        tools: { "ai.resolve": { description: "not copied" }, "ai.start": {} },
        resources: [], resourceTemplates: [],
      }],
      nextCursor: null,
    });
  });
  const client = f.client();
  try {
    assert.deepEqual(await client.listModels(), {
      models: [{
        id: "model-id", model: "gpt-host", is_default: true,
        default_reasoning_effort: "high", supported_reasoning_efforts: ["low", "high"],
      }],
      next_cursor: null,
    });
    assert.deepEqual(await client.listMcpServers({ threadId: "thread-game" }), {
      servers: [{ name: "tokengame_table", tool_names: ["ai.resolve", "ai.start"] }],
      next_cursor: null,
    });
    const mcpCall = f.messages.find((message) => message.method === "mcpServerStatus/list");
    assert.deepEqual(mcpCall.params, {
      threadId: "thread-game", cursor: null, limit: 10, detail: "toolsAndAuthOnly",
    });
  } finally { await client.close(); }
});

test("correlates concurrent responses by id rather than arrival order", async () => {
  const held = [];
  const f = fixture((message, api) => {
    initialize(message, api);
    if (["thread/start", "thread/resume"].includes(message.method)) {
      held.push(message);
      if (held.length === 2) {
        api.respond(held[1].id, threadResult("known-thread", "resume-model", "low"));
        api.respond(held[0].id, threadResult("new-thread", "start-model", "high"));
      }
    }
  });
  const client = f.client();
  try {
    await client.start();
    const [started, resumed] = await Promise.all([
      client.startDedicatedThread(),
      client.resumeThread("known-thread"),
    ]);
    assert.equal(started.thread_id, "new-thread");
    assert.equal(started.model, "start-model");
    assert.equal(resumed.thread_id, "known-thread");
    assert.equal(resumed.model, "resume-model");
  } finally { await client.close(); }
});

test("returns only a validated structured public speech from the matching completed turn", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "turn/start") {
      api.respond(message.id, { turn: { id: "turn-1", status: "inProgress", items: [] } });
      // Notifications may beat the promise continuation; the client must retain
      // this bounded early terminal instead of hanging.
      api.notify("item/completed", {
        threadId: "thread-game", turnId: "turn-1", completedAtMs: 1,
        item: { id: "comment", type: "agentMessage", phase: "commentary", text: "not public" },
      });
      api.notify("item/completed", {
        threadId: "thread-game", turnId: "turn-1", completedAtMs: 2,
        item: { id: "final", type: "agentMessage", phase: "final_answer",
          text: JSON.stringify({ decision: { kind: "public_speech", text: "我准备好了！" } }) },
      });
      api.notify("turn/completed", {
        threadId: "thread-game", turn: { id: "turn-1", status: "completed", items: [] },
      });
    }
  });
  const client = f.client();
  try {
    const result = await client.runStructuredTurn({ threadId: "thread-game", prompt: "sanitized context" });
    assert.deepEqual(result, {
      turn_id: "turn-1", output: { kind: "public_speech", text: "我准备好了！" },
    });
    const call = f.messages.find((message) => message.method === "turn/start");
    assert.deepEqual(call.params.input, [{ type: "text", text: "sanitized context" }]);
    assert.deepEqual(call.params.outputSchema, AI_TURN_OUTPUT_SCHEMA);
    assert.equal(Object.hasOwn(call.params, "model"), false);
    assert.equal(Object.hasOwn(call.params, "effort"), false);
  } finally { await client.close(); }
});

test("App Server accepts the longer timeout only for the selected session's test", async () => {
  const message = "一条自定义测试消息";
  const answer = "这一轮的原始回复";
  const f = fixture((m, api) => {
    initialize(m, api);
    if (m.method === "thread/resume") api.respond(m.id, threadResult("thread-game"));
    if (m.method === "turn/start") {
      api.respond(m.id, { turn: { id: "turn-private" } });
      api.notify("turn/completed", { threadId: "thread-game", turn: {
        id: "turn-private", status: "completed",
        items: [{ id: "answer", type: "agentMessage", phase: "final_answer", text: answer }],
      } });
    }
  });
  const client = f.client();
  try {
    await client.resumeThread("thread-game");
    await assert.rejects(client.runStructuredTurn({
      threadId: "thread-game", prompt: message, timeoutMs: 60_000,
    }), { code: "app_server_invalid_request" });
    await assert.rejects(client.runSessionTestTurn({
      threadId: "thread-game", message, timeoutMs: 60_001,
    }), { code: "app_server_invalid_request" });
    assert.deepEqual(await client.runSessionTestTurn({
      threadId: "thread-game", message, timeoutMs: 60_000,
    }), { turn_id: "turn-private", text: answer });
    const starts = f.messages.filter(m => m.method === "turn/start");
    assert.equal(starts.length, 1);
    assert.deepEqual(starts[0].params.input, [{ type: "text", text: message }]);
  } finally { await client.close(); }
});

test("accepts silent but rejects malformed or overlong model output", () => {
  assert.deepEqual(structuredOutput('{"kind":"silent"}'), { kind: "silent" });
  for (const value of [
    "not-json",
    '{"kind":"silent","text":"leak"}',
    '{"kind":"public_speech","text":""}',
    JSON.stringify({ kind: "public_speech", text: "x".repeat(141) }),
  ]) {
    assert.throws(() => structuredOutput(value), { code: "app_server_output_invalid" });
  }
});

test("wire schema has a required root object; the envelope is strict and not a public contract change", async () => {
  assert.equal(AI_TURN_OUTPUT_SCHEMA.type, "object");
  assert.equal(AI_TURN_OUTPUT_SCHEMA.additionalProperties, false);
  assert.deepEqual(AI_TURN_OUTPUT_SCHEMA.required, ["decision"]);
  assert.equal(AI_TURN_OUTPUT_SCHEMA.properties.decision.anyOf.length, 2);
  const cases = [
    [{ decision: { kind: "silent" } }, { kind: "silent" }],
    [{ decision: { kind: "public_speech", text: "你好" } }, { kind: "public_speech", text: "你好" }],
    [{ kind: "silent" }, null],
    [{ decision: { kind: "silent" }, extra: "private" }, null],
    [{ decision: { kind: "silent", text: "private" } }, null],
    [{ decision: null }, null],
  ];
  for (const [value, expected] of cases) {
    const f = fixture((message, api) => {
      initialize(message, api);
      if (message.method !== "turn/start") return;
      api.respond(message.id, { turn: { id: "envelope-turn" } });
      api.notify("turn/completed", { threadId: "game", turn: {
        id: "envelope-turn", status: "completed", items: [
          { id: "final", type: "agentMessage", text: JSON.stringify(value) },
        ],
      } });
    });
    const client = f.client();
    try {
      const result = client.runStructuredTurn({ threadId: "game", prompt: "context" });
      if (expected) assert.deepEqual((await result).output, expected);
      else await assert.rejects(result, { code: "app_server_output_invalid" });
    } finally { await client.close(); }
  }
});

test("speech length is 140 graphemes, with a separate bounded transport ceiling", () => {
  const family = "👨‍👩‍👧‍👦";
  const text = family.repeat(140);
  assert.equal(structuredOutput(JSON.stringify({ kind: "public_speech", text })).text, text);
  assert.throws(() => structuredOutput(JSON.stringify({
    kind: "public_speech", text: family.repeat(141),
  })), { code: "app_server_output_invalid" });
  assert.throws(() => structuredOutput(JSON.stringify({
    kind: "public_speech", text: `a${"\u0301".repeat(4096)}`,
  })), { code: "app_server_output_invalid" });
});

test("an item from another thread cannot supply a same-id turn's final text", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method !== "turn/start") return;
    api.respond(message.id, { turn: { id: "shared-turn" } });
    api.notify("item/completed", {
      threadId: "other-thread", turnId: "shared-turn",
      item: { type: "agentMessage", id: "final", phase: "final_answer",
        text: '{"decision":{"kind":"public_speech","text":"other private history"}}' },
    });
    api.notify("turn/completed", { threadId: "game", turn: { id: "shared-turn", status: "completed", items: [] } });
  });
  const client = f.client();
  try {
    await assert.rejects(client.runStructuredTurn({ threadId: "game", prompt: "context" }),
      { code: "app_server_output_invalid" });
  } finally { await client.close(); }
});

test("a protocol failure after a queued terminal cannot return success", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method !== "turn/start") return;
    api.respond(message.id, { turn: { id: "completed-turn" } });
    api.notify("turn/completed", { threadId: "game", turn: {
      id: "completed-turn", status: "completed", items: [
        { id: "final", type: "agentMessage", text: '{"decision":{"kind":"silent"}}' },
      ],
    } });
    api.raw("{not-json\n");
  });
  const client = f.client();
  try {
    await assert.rejects(client.runStructuredTurn({ threadId: "game", prompt: "context" }),
      { code: "app_server_unavailable" });
  } finally { await client.close(); }
});

test("probe release only unsubscribes this client's ephemeral task", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "thread/start") api.respond(message.id, threadResult(message.params.ephemeral ? "probe" : "game"));
    if (message.method === "thread/unsubscribe") api.respond(message.id, { status: "unsubscribed" });
  });
  const client = f.client();
  try {
    await client.startDedicatedThread();
    await client.startEphemeralProbeThread();
    for (const id of ["game", "development-task"]) {
      await assert.rejects(client.releaseProbeThread(id), { code: "app_server_invalid_request" });
    }
    assert.deepEqual(await client.releaseProbeThread("probe"), { subscription_released: true });
    await assert.rejects(client.releaseProbeThread("probe"), { code: "app_server_invalid_request" });
    const calls = f.messages.filter((m) => m.method === "thread/unsubscribe");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, { threadId: "probe" });
  } finally { await client.close(); }
});

test("hard timeout discards the turn and sends a bounded interrupt without extending it", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "turn/start") {
      api.respond(message.id, { turn: { id: "turn-slow", status: "inProgress", items: [] } });
    }
    if (message.method === "turn/interrupt") api.respond(message.id, {});
  });
  const client = f.client({ requestTimeoutMs: 40, turnTimeoutMs: 40 });
  try {
    await assert.rejects(
      client.runStructuredTurn({ threadId: "thread-game", prompt: "context", timeoutMs: 25 }),
      { code: "app_server_turn_timeout" },
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    const interrupt = f.messages.find((message) => message.method === "turn/interrupt");
    assert.deepEqual(interrupt?.params, { threadId: "thread-game", turnId: "turn-slow" });
  } finally { await client.close(); }
});

test("caller cancellation rejects the turn and requests interruption", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "turn/start") {
      api.respond(message.id, { turn: { id: "turn-cancel", status: "inProgress", items: [] } });
    }
    if (message.method === "turn/interrupt") api.respond(message.id, {});
  });
  const client = f.client({ requestTimeoutMs: 80, turnTimeoutMs: 80 });
  const controller = new AbortController();
  try {
    const running = client.runStructuredTurn({
      threadId: "thread-game", prompt: "context", signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(running, { code: "app_server_cancelled" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(f.messages.some((message) => message.method === "turn/interrupt"));
  } finally { await client.close(); }
});

test("request errors are sanitized and do not expose server messages", async () => {
  const f = fixture((message, api) => {
    if (message.method === "initialize") api.reject(message.id);
  });
  const client = f.client();
  try {
    await assert.rejects(client.start(), (error) => {
      assert.equal(error.code, "app_server_request_rejected");
      assert.equal(error.message, "app_server_request_rejected");
      assert.equal(error.message.includes("hidden"), false);
      return true;
    });
  } finally { await client.close(); }
});

test("initialize rejects a schema-incomplete response instead of treating process launch as readiness", async () => {
  const f = fixture((message, api) => {
    if (message.method === "initialize") api.respond(message.id, { serverInfo: { name: "fake" } });
  });
  const client = f.client();
  try {
    await assert.rejects(client.start(), { code: "app_server_initialize_invalid" });
    assert.ok(f.child.kills.length > 0);
  } finally { await client.close(); }
});

test("turn/start timeout or cancellation before turn id fails the connection closed", async (t) => {
  await t.test("request timeout", async () => {
    const f = fixture((message, api) => initialize(message, api));
    const client = f.client({ requestTimeoutMs: 15, turnTimeoutMs: 50 });
    try {
      await assert.rejects(
        client.runStructuredTurn({ threadId: "thread-game", prompt: "context", timeoutMs: 40 }),
        { code: "app_server_request_timeout" },
      );
      assert.ok(f.messages.some((message) => message.method === "turn/start"));
      assert.ok(f.child.kills.length > 0, "unknown server-side turn must not retain a reusable connection");
    } finally { await client.close(); }
  });

  await t.test("caller cancellation", async () => {
    const f = fixture((message, api) => initialize(message, api));
    const client = f.client({ requestTimeoutMs: 50, turnTimeoutMs: 50 });
    const controller = new AbortController();
    try {
      const running = client.runStructuredTurn({
        threadId: "thread-game", prompt: "context", timeoutMs: 40, signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 5);
      await assert.rejects(running, { code: "app_server_cancelled" });
      assert.ok(f.messages.some((message) => message.method === "turn/start"));
      assert.ok(f.child.kills.length > 0, "cancelled start with no turn id has an unknown side effect");
    } finally { await client.close(); }
  });

  await t.test("schema-invalid start receipt", async () => {
    const f = fixture((message, api) => {
      initialize(message, api);
      if (message.method === "turn/start") api.respond(message.id, { turn: {} });
    });
    const client = f.client();
    try {
      await assert.rejects(
        client.runStructuredTurn({ threadId: "thread-game", prompt: "context" }),
        { code: "app_server_turn_response_invalid" },
      );
      assert.ok(f.child.kills.length > 0);
    } finally { await client.close(); }
  });
});

test("cancellation while initialization is pending never sends turn/start", async () => {
  let initializeCall = null;
  const f = fixture((message) => {
    if (message.method === "initialize") initializeCall = message;
  });
  const client = f.client();
  const controller = new AbortController();
  try {
    const running = client.runStructuredTurn({
      threadId: "thread-game", prompt: "context", signal: controller.signal,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(initializeCall);
    controller.abort();
    initialize(initializeCall, f);
    await assert.rejects(running, { code: "app_server_cancelled" });
    assert.equal(f.messages.some((message) => message.method === "turn/start"), false);
  } finally { await client.close(); }
});

test("failed and interrupted terminals discard buffered model text", async (t) => {
  for (const status of ["failed", "interrupted"]) {
    await t.test(status, async () => {
      let attempt = 0;
      const f = fixture((message, api) => {
        initialize(message, api);
        if (message.method !== "turn/start") return;
        attempt += 1;
        api.respond(message.id, { turn: { id: "reused-turn", status: "inProgress", items: [] } });
        if (attempt === 1) {
          api.notify("item/completed", {
            threadId: "thread-game", turnId: "reused-turn", completedAtMs: 1,
            item: { id: "stale-final", type: "agentMessage", phase: "final_answer",
              text: JSON.stringify({ decision: { kind: "public_speech", text: "must not survive" } }) },
          });
        }
        api.notify("turn/completed", {
          threadId: "thread-game", turn: {
            id: "reused-turn", status: attempt === 1 ? status : "completed", items: [],
          },
        });
      });
      const client = f.client();
      try {
        await assert.rejects(
          client.runStructuredTurn({ threadId: "thread-game", prompt: "first" }),
          { code: status === "interrupted" ? "app_server_turn_interrupted" : "app_server_turn_failed" },
        );
        await assert.rejects(
          client.runStructuredTurn({ threadId: "thread-game", prompt: "second" }),
          { code: "app_server_output_invalid" },
        );
      } finally { await client.close(); }
    });
  }
});

test("a duplicate response id is a protocol failure rather than an ignored replay", async () => {
  const f = fixture(initialize);
  const client = f.client();
  try {
    await client.start();
    f.respond(f.messages[0].id, {
      codexHome: ROOT,
      platformFamily: "duplicate",
      platformOs: process.platform,
      userAgent: "duplicate",
    });
    assert.ok(f.child.kills.length > 0);
    await assert.rejects(client.listModels(), { code: "app_server_unavailable" });
  } finally { await client.close(); }
});

test("unknown response ids and malformed JSON fail the connection closed", async (t) => {
  await t.test("unknown id", async () => {
    const f = fixture((message, api) => {
      if (message.method === "initialize") api.respond(999, {});
    });
    const client = f.client();
    await assert.rejects(client.start(), { code: "app_server_unknown_response_id" });
    assert.ok(f.child.kills.length > 0);
    await client.close();
  });
  await t.test("malformed JSON", async () => {
    const f = fixture((message, api) => {
      if (message.method === "initialize") api.raw("{broken\n");
    });
    const client = f.client();
    await assert.rejects(client.start(), { code: "app_server_protocol_invalid" });
    await client.close();
  });
});

test("oversized stdout and stderr are bounded and close owns the child", async (t) => {
  await t.test("line bound", async () => {
    const f = fixture((message, api) => {
      if (message.method === "initialize") api.raw("x".repeat(301));
    });
    const client = f.client({ maxLineBytes: 300 });
    await assert.rejects(client.start(), { code: "app_server_line_limit" });
    await client.close();
  });
  await t.test("aggregate stderr bound", async () => {
    const f = fixture((message, api) => {
      if (message.method === "initialize") api.child.stderr.write("s".repeat(501));
    });
    const client = f.client({ maxOutputBytes: 500 });
    await assert.rejects(client.start(), { code: "app_server_output_limit" });
    const closed = await client.close();
    assert.equal(closed.cleanup_ok, true);
  });
});

test("idle close gives stdin EOF a chance before killing and immediately fences new work", async () => {
  const f = fixture(initialize);
  f.child.stdin.once("finish", () => {
    if (f.child.closed) return;
    f.child.closed = true;
    f.child.stdout.end();
    f.child.stderr.end();
    queueMicrotask(() => f.child.emit("close", 0, null));
  });
  const client = f.client();
  try {
    await client.start();
    const closing = client.close();
    assert.deepEqual(f.child.kills, [], "normal shutdown must not kill before EOF can drain owned resources");
    await assert.rejects(client.start(), { code: "app_server_unavailable" });
    const receipt = await closing;
    assert.deepEqual(receipt, { cleanup_ok: true });
    assert.deepEqual(f.child.kills, []);
    assert.equal(await client.close(), receipt);
    assert.equal(f.spawns.length, 1);
  } finally { await client.close(); }
});

test("a broken stdin skips graceful waiting and still requires close acknowledgement", async () => {
  const f = fixture(initialize);
  const client = f.client();
  try {
    await client.start();
    f.child.stdin.end = () => { throw new Error("fixture input failure"); };
    const closing = client.close();
    assert.deepEqual(f.child.kills, ["SIGTERM"]);
    assert.deepEqual(await closing, { cleanup_ok: true });
  } finally { await client.close(); }
});

test("close with an in-flight request terminates immediately rather than granting idle grace", async () => {
  const f = fixture(initialize);
  const client = f.client();
  try {
    await client.start();
    const pending = client.listModels();
    const rejected = assert.rejects(pending, { code: "app_server_closed" });
    await new Promise((resolve) => setImmediate(resolve));
    const closing = client.close();
    assert.deepEqual(f.child.kills, ["SIGTERM"]);
    await rejected;
    assert.deepEqual(await closing, { cleanup_ok: true });
  } finally { await client.close(); }
});

test("close with an active model turn terminates immediately after its start acknowledgement", async () => {
  const f = fixture((message, api) => {
    initialize(message, api);
    if (message.method === "turn/start") api.respond(message.id, { turn: { id: "pending-turn", status: "inProgress", items: [] } });
  });
  const client = f.client();
  try {
    await client.start();
    const pending = client.runStructuredTurn({ threadId: "thread-game", prompt: "bounded fixture" });
    const rejected = assert.rejects(pending, { code: "app_server_closed" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(f.messages.some((message) => message.method === "turn/start"));
    const closing = client.close();
    assert.deepEqual(f.child.kills, ["SIGTERM"]);
    await rejected;
    assert.deepEqual(await closing, { cleanup_ok: true });
  } finally { await client.close(); }
});

test("graceful drain and forced cleanup share one deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(initialize);
  f.child.kill = (signal = "SIGTERM") => { f.child.kills.push(signal); return true; };
  const client = f.client({ cleanupTimeoutMs: 100 });
  try {
    await client.start();
    const closing = client.close();
    let settled = false;
    void closing.then(() => { settled = true; });
    t.mock.timers.tick(49);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(f.child.kills, []);
    t.mock.timers.tick(1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(f.child.kills, ["SIGTERM"]);
    t.mock.timers.tick(50);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, true, "cleanup must finish at the original deadline without a second budget");
    assert.deepEqual(await closing, { cleanup_ok: false }, "the second phase must not start another 100ms budget");
    assert.deepEqual(f.child.kills, ["SIGTERM", "SIGKILL"]);
  } finally {
    t.mock.timers.tick(1_000);
    await client.close();
  }
});

for (const exitOnly of [false, true]) {
  test(`cleanup needs a close acknowledgement, not kill success or exit alone (${exitOnly})`, async () => {
    const f = fixture(initialize);
    // A signal being sent (or the direct process exiting) does not acknowledge
    // that the child and its inherited output handles have finished closing.
    f.child.kill = (signal = "SIGTERM") => {
      f.child.kills.push(signal);
      if (exitOnly) queueMicrotask(() => f.child.emit("exit", 0, signal));
      return true;
    };
    const client = f.client({ cleanupTimeoutMs: 10 });
    try {
      await client.start();
      const receipt = await client.close();
      assert.deepEqual(receipt, { cleanup_ok: false });
      assert.deepEqual(f.child.kills, ["SIGTERM", "SIGKILL"]);
      for (const stream of [f.child.stdin, f.child.stdout, f.child.stderr]) assert.equal(stream.destroyed, true);
      // Late acknowledgement must not rewrite the completed receipt or renew
      // this client. A new caller must still honor the driver's cleanup fence.
      f.child.emit("close", 0, null);
      assert.equal(await client.close(), receipt);
      assert.equal(receipt.cleanup_ok, false);
      await assert.rejects(client.start(), { code: "app_server_unavailable" });
      assert.equal(f.spawns.length, 1);
      assert.equal(f.child.kills.length, 2);
    } finally {
      f.child.emit("close", 0, null);
      await client.close();
    }
  });
}
