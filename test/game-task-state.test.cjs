"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { GAME_TASK_SCHEMA, isGameTaskState } = require("../src/shared/game-task-state.cjs");
const { ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-game-task-"));
  const stores = [];
  t.after(() => {
    for (const store of stores) store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  function open() {
    const state = new DeviceState(directory);
    state.open();
    stores.push(state);
    return state;
  }
  return { directory, open };
}
const actual = {
  thread_id: "only-owned-task", model: "configured", model_provider: "provider", reasoning_effort: "max",
};
const record = (state = "owned") => ({
  schema: GAME_TASK_SCHEMA, binding: "a".repeat(64), state,
  runtime: state === "creating" ? null : { ...actual },
});
function driver(state, overrides = {}, options = {}) {
  const calls = [];
  const client = {
    async start() { calls.push("start"); },
    async startDedicatedThread() {
      calls.push("new");
      assert.equal(state.readGameTask().state, "creating", "reserve must be durable BEFORE task creation");
      return { ...actual };
    },
    async resumeThread(id) { calls.push(["resume", id]); return { ...actual }; },
    async close() { calls.push("close"); return { cleanup_ok: true }; },
    ...overrides,
  };
  return {
    calls,
    instance: createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT, ...options } },
      { clientFactory() { calls.push("spawn"); return client; },
        taskStore: { load: () => state.readGameTask(), save: (value) => state.saveGameTask(value) } }),
  };
}

test("device storage keeps task metadata private, bounded and under the existing exclusive lock", (t) => {
  const f = fixture(t), state = f.open();
  assert.equal(state.readGameTask(), null);
  state.approve("https://table.example");
  const deviceBefore = fs.readFileSync(path.join(f.directory, "device.json"), "utf8");
  state.saveGameTask(record());
  const saved = state.readGameTask();
  assert.deepEqual(saved, record());
  saved.runtime.thread_id = "mutated-copy";
  assert.equal(state.readGameTask().runtime.thread_id, actual.thread_id);
  assert.equal(fs.readFileSync(path.join(f.directory, "device.json"), "utf8"), deviceBefore);
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ["agent.lock", "device.json", "game-task.json"]);
  assert.throws(() => new DeviceState(f.directory).open(), { code: "agent_already_running" });
  state.close();
  assert.throws(() => state.readGameTask(), { code: "agent_state_unavailable" });
  assert.throws(() => state.saveGameTask(record()), { code: "agent_state_unavailable" });
  const reopened = f.open();
  assert.deepEqual(reopened.readGameTask(), record());
});

test("invalid/oversized task metadata is not interpreted as an empty slot or overwritten", (t) => {
  const f = fixture(t), state = f.open();
  for (const value of [
    {}, { ...record(), schema: "future-v2" }, { ...record(), binding: "not-a-hash" },
    { ...record(), binding: ["a".repeat(64)] },
    { ...record(), runtime: null }, { ...record("creating"), runtime: actual },
    { ...record(), secret: "forbidden" }, { ...record(), runtime: { ...actual, token: "forbidden" } },
    { ...record(), runtime: { ...actual, thread_id: "" } },
  ]) {
    assert.equal(isGameTaskState(value), false);
    assert.throws(() => state.saveGameTask(value), { code: "agent_state_unavailable" });
  }
  const target = path.join(f.directory, "game-task.json");
  for (const content of ['{"schema":"future-v2"}', "x".repeat(17 * 1024)]) {
    fs.writeFileSync(target, content);
    assert.throws(() => state.readGameTask(), { code: "agent_state_unavailable" });
    assert.equal(fs.readFileSync(target, "utf8"), content);
  }
});

test("new driver and storage instances resume exactly the durably owned task, not a replacement", async (t) => {
  const f = fixture(t), firstState = f.open(), first = driver(firstState);
  try {
    const status = await first.instance.connect();
    assert.equal(status.task_persistence, "local_store");
    assert.equal(firstState.readGameTask().state, "owned");
    assert.doesNotMatch(JSON.stringify(status), /only-owned-task|thread_id|binding/);
  } finally { await first.instance.close(); firstState.close(); }
  const secondState = f.open(), second = driver(secondState);
  try {
    const status = await second.instance.connect();
    assert.equal(status.runtime.source, "thread_resume");
    assert.deepEqual(second.calls, ["spawn", "start", ["resume", actual.thread_id]]);
  } finally { await second.instance.close(); }
});

test("unknown creation outcome remains blocked after restart without another host process", async (t) => {
  const f = fixture(t), firstState = f.open();
  const first = driver(firstState, { async startDedicatedThread() { throw new Error("receipt lost"); } });
  await assert.rejects(first.instance.connect(), { code: "driver_host_failed" });
  assert.equal(firstState.readGameTask().state, "creating");
  await first.instance.close();
  firstState.close();
  const second = driver(f.open());
  try {
    await assert.rejects(second.instance.connect(), { code: "driver_task_outcome_unknown" });
    assert.deepEqual(second.calls, []);
  } finally { await second.instance.close(); }
});

test("reservation and commit failures do not create duplicates or report ready", async (t) => {
  const f = fixture(t), state = f.open(), save = state.saveGameTask.bind(state);
  state.saveGameTask = () => { throw new Error("private filesystem details"); };
  const first = driver(state);
  await assert.rejects(first.instance.connect(), { code: "driver_state_unavailable" });
  assert.equal(first.calls.includes("new"), false);
  await first.instance.close();
  state.saveGameTask = (value) => {
    if (value.state === "owned") throw new Error("commit failed");
    save(value);
  };
  const second = driver(state);
  await assert.rejects(second.instance.connect(), { code: "driver_state_unavailable" });
  assert.equal(state.readGameTask().state, "creating");
  assert.equal(second.instance.status().state, "failed");
  await assert.rejects(second.instance.connect(), { code: "driver_task_outcome_unknown" });
  assert.equal(second.calls.filter((call) => call === "new").length, 1);
  await second.instance.close();
});

test("changed trusted binding fails before spawn; no caller can redirect the saved task", async (t) => {
  const f = fixture(t), state = f.open(), first = driver(state);
  await first.instance.connect();
  await first.instance.close();
  const second = driver(state, {}, { cwd: path.resolve(ROOT, "..") });
  try {
    await assert.rejects(second.instance.connect(), { code: "driver_task_binding_mismatch" });
    assert.deepEqual(second.calls, []);
    assert.equal(state.readGameTask().runtime.thread_id, actual.thread_id);
  } finally { await second.instance.close(); }
});

test("unconfirmed host cleanup persists a fail-closed fence across restart", async (t) => {
  const f = fixture(t), state = f.open();
  const first = driver(state, { async close() { return { cleanup_ok: false }; } });
  await first.instance.connect();
  assert.deepEqual(await first.instance.close(), { cleanup_ok: false });
  assert.equal(state.readGameTask().state, "cleanup_unconfirmed");
  state.close();
  const second = driver(f.open());
  await assert.rejects(second.instance.connect(), { code: "driver_cleanup_unconfirmed" });
  assert.deepEqual(second.calls, []);
  assert.deepEqual(await second.instance.close(), { cleanup_ok: false });
});
