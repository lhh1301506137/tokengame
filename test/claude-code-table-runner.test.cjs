"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path");
const { createClaudeCodeGameDriver } = require("../src/host/claude-code-game-driver.cjs");
const { AI_TEXT, openTableScenario } = require("../test-support/managed-table-scenario.cjs");

test("Claude候选经真实HTTP牌桌及席位runner形成同手公开事件；仅CLI传输为替身", { timeout: 15000 }, async () => {
  const scenario = await openTableScenario();
  let calls = 0, closes = 0;
  const driver = createClaudeCodeGameDriver({ executable: path.resolve("synthetic/claude.exe"), cwd: path.resolve("synthetic/game") }, {
    transportFactory: () => ({
      async run(request) {
        calls++;
        assert.equal(request.stdin.includes(scenario.connection.token), false);
        // Adapt only the existing observation format, never the model input or
        // authority. inspect() compares the snapshot to real ai.start context.
        scenario.inspect({ input: [{ role: "user", content: [{ type: "input_text", text: request.stdin }] }] });
        return { cleanup_ok: true, exitCode: 0, stdout: JSON.stringify({
          type: "result", subtype: "success", is_error: false, permission_denials: [],
          session_id: request.args[request.args.indexOf("--session-id") + 1],
          structured_output: { decision: { kind: "public_speech", text: AI_TEXT } },
        }) };
      },
      async close() { closes++; return { cleanup_ok: true }; },
    }),
  });
  try {
    await driver.connect();
    const summary = await scenario.run(driver);
    assert.equal(calls, 1); assert.equal(summary.model_inputs_checked, 1);
    assert.equal(summary.publication_checked, true);
    assert.equal(summary.public_count, 1); assert.equal(summary.start_count, 1);
    assert.equal(summary.claimed, 1); assert.equal(summary.resolved, 1);
    assert.equal(summary.idle_claimed, 0); assert.equal(summary.idle_resolved, 0);
    assert.equal(summary.runner_cleanup_ok, true); assert.equal(summary.beta_closed, true);
  } finally { await scenario.close(); assert.deepEqual(await driver.close(), { cleanup_ok: true }); }
  assert.equal(closes, 1);
});
