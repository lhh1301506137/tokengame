"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { runProbe } = require("../test-support/codex-game-driver-probe.cjs");
const { ROOT, EXECUTABLE, fixture, initialize } = require("../test-support/fake-codex-app-server.cjs");
const ARGS = ["--live-private-ai-test", "--codex", EXECUTABLE, "--cwd", ROOT, "--state-directory", ROOT];
const createState = () => ({
  open() {}, close() {}, readGameTask() { return null; }, saveGameTask() {},
});

test("private model probe is disabled without explicit opt-in, including when paths are supplied", async () => {
  let called = 0, stateCalls = 0;
  for (const args of [[], ["--codex", EXECUTABLE, "--cwd", ROOT]]) {
    const result = await runProbe(args, {
      createState() { stateCalls += 1; return createState(); },
      createDriver() { called += 1; },
    });
    assert.equal(result.status, "disabled");
    assert.equal(result.real_host_evidence, "not_run");
  }
  assert.equal(called, 0);
  assert.equal(stateCalls, 0, "even failure-injection tests must not touch real user state");
});

test("invalid, duplicate or arbitrary task/model flags have zero side effects", async () => {
  let called = 0;
  for (const args of [
    ["--live-private-ai-test"], [...ARGS, "--live-private-ai-test"],
    ["--live-private-ai-test", "--codex", EXECUTABLE, "--cwd", ROOT],
    [...ARGS, "--thread", "development"], [...ARGS, "--model", "override"], ["--cwd"],
  ]) assert.equal((await runProbe(args, { createState, createDriver() { called += 1; } })).status, "invalid_arguments");
  assert.equal(called, 0);
});

test("probe invokes one private test, no evaluate; stdout result is sanitized and cleanup is observed", async () => {
  const calls = [];
  const result = await runProbe(ARGS, { createState, createDriver(options, dependencies) {
    assert.equal(typeof dependencies.taskStore.load, "function");
    assert.equal(typeof dependencies.taskStore.save, "function");
    calls.push(["construct", options]);
    return {
      async connect() { calls.push(["connect"]); },
      async testAiResponse(options) {
        calls.push(["test", options]);
        return { test_id: "test-only", runtime: { source: "diagnostic_thread_start" },
          setup_elapsed_ms: 5, response_elapsed_ms: 10, terminal_received: true,
          text: "NEVER PRINT OUTPUT", thread_id: "NEVER PRINT NATIVE ID", path: ROOT };
      },
      async close() { calls.push(["close"]); return { cleanup_ok: true }; },
    };
  } });
  assert.deepEqual(calls.map((c) => c[0]), ["construct", "connect", "test", "close"]);
  assert.equal(calls[2][1].timeoutMs, 25_000);
  assert.equal(result.status, "completed");
  assert.equal(result.table_commands, 0);
  assert.equal(result.public_speech_published, false);
  assert.doesNotMatch(JSON.stringify(result), /NEVER PRINT/);
  assert.equal(JSON.stringify(result).includes(ROOT), false);
});

test("failed or unknown probe outcome never retries and still observes cleanup", async () => {
  for (const cleanup of [true, false]) {
    let calls = 0, closes = 0;
    const result = await runProbe(ARGS, { createState, createDriver() { return {
      async connect() {},
      async testAiResponse() { calls += 1; throw new Error("private upstream error"); },
      async close() { closes += 1; return { cleanup_ok: cleanup }; },
    }; } });
    assert.equal(calls, 1); assert.equal(closes, 1);
    assert.equal(result.status, cleanup ? "failed" : "cleanup_unconfirmed");
    assert.equal(result.code, "probe_failed");
    assert.equal(result.real_host_evidence, "attempted_no_private_terminal");
    assert.equal(result.private_test_attempted, true);
    assert.equal(result.driver_connect_attempted, true);
    assert.ok(Number.isSafeInteger(result.elapsed_ms) && result.elapsed_ms >= 0);
    assert.doesNotMatch(JSON.stringify(result), /private upstream/);
  }
});

test("probe keeps the ownership lock when host cleanup cannot be confirmed", async () => {
  let unlocks = 0;
  const result = await runProbe(ARGS, {
    createState: () => ({ ...createState(), close() { unlocks += 1; } }),
    createDriver: () => ({
      async connect() {},
      async testAiResponse() { throw new Error("unknown terminal"); },
      async close() { return { cleanup_ok: false }; },
    }),
  });
  assert.equal(result.status, "cleanup_unconfirmed");
  assert.equal(unlocks, 0, "unknown live process must not free the cross-process lock");
});

test("state failure has no host calls and cannot be reported as an attempted model test", async () => {
  let hostCalls = 0;
  const result = await runProbe(ARGS, {
    createState: () => ({ ...createState(), open() { throw new Error("private path"); } }),
    createDriver() { hostCalls += 1; },
  });
  assert.equal(hostCalls, 0);
  assert.equal(result.stage, "state");
  assert.equal(result.real_host_evidence, "not_run");
  assert.equal(result.private_test_attempted, false);
});

for (const acknowledgeClose of [true, false]) {
  test(`probe records lifecycle at cleanup return without relabeling failure (${acknowledgeClose})`, async (t) => {
    const f = fixture(initialize);
    f.child.pid = 456;
    f.child.spawnargs = ["PRIVATE_ARGUMENT"];
    f.child.kill = () => {
      f.child.emit("exit", "PRIVATE_CODE", "PRIVATE_SIGNAL");
      if (acknowledgeClose) queueMicrotask(() => f.child.emit("close", 0, null));
      return true;
    };
    const result = await runProbe(ARGS, {
      createState, spawnHost: f.spawn,
      createDriver(options, dependencies) {
        const client = dependencies.clientFactory({ ...options.clientOptions, cleanupTimeoutMs: 10 });
        return {
          async connect() { await client.start(); throw new Error("PRIVATE_UPSTREAM"); },
          async testAiResponse() { assert.fail("no model method may be reached"); },
          async close() {
            // Only drive the two close phases. When a busy machine skips both
            // timers at once, the deadline can beat the fake child's microtask.
            t.mock.timers.enable({ apis: ["setTimeout"] });
            const closing = client.close();
            t.mock.timers.tick(5);
            await new Promise(resolve => setImmediate(resolve));
            t.mock.timers.tick(5);
            return closing;
          },
        };
      },
    });
    assert.equal(result.status, acknowledgeClose ? "failed" : "cleanup_unconfirmed");
    assert.equal(result.cleanup_ok, acknowledgeClose);
    assert.equal(result.private_test_attempted, false);
    assert.equal(result.process_lifecycle.processes.length, 1);
    const p = result.process_lifecycle.processes[0];
    assert.equal(p.pid, 456);
    assert.notEqual(p.exit_ms, null);
    assert.equal(p.close_ms !== null, acknowledgeClose);
    assert.equal(result.process_lifecycle.truncated, false);
    assert.equal(f.spawns.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
    const saved = JSON.stringify(result);
    f.child.emit("close", 0, null);
    assert.equal(JSON.stringify(result), saved, "late event does not rewrite the returned evidence");
  });
}
