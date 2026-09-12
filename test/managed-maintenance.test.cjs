"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { root } = require("../test-support/managed-package-fixture.cjs");
const { inspectManagedRuns, archiveManagedRuns } = require("../src/agent/managed-maintenance.cjs");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { LIMITS } = require("../src/host/windows-managed-transport.cjs");
function receipt() { return { schema: "tokengold.managed-host.v1", run_id: randomUUID(), limits: LIMITS, passed: true, reason: "input_end",
  root_pid: 100, assignment_succeeded: true, root_membership_confirmed: true, resumed: true, root_exit_confirmed: true, root_exit_code: 0,
  members_at_cleanup: [], final_pids: [], group_empty_confirmed: true, handles_closed: true, termination_requested: true, cleanup_ms: 1, elapsed_ms: 20, heartbeats: 1,
  events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })),
  stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, failed: false, input_bytes: 1, stdout_bytes: 1, stderr_bytes: 0 } }; }
function add(directory, value = receipt()) {
  const name = `run-${randomUUID()}`, dir = path.join(directory, "managed-runs", name); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "managed-receipt.json"), JSON.stringify(value)); return { name, dir };
}
const task = state => ({ schema: "tokengold.agent.game-task.v1", binding: "a".repeat(64), state,
  runtime: state === "creating" ? null : { thread_id: "original-task", model: "fake", model_provider: "none", reasoning_effort: "unknown" } });

test("inspect is read-only, bounded and never repairs a malformed or redirected container", t => {
  const directory = root(t); assert.equal(inspectManagedRuns({ stateDirectory: directory }).used, 0); assert.deepEqual(fs.readdirSync(directory), []);
  add(directory); assert.equal(inspectManagedRuns({ stateDirectory: directory }).confirmed, 1);
  assert.equal(fs.existsSync(path.join(directory, "agent.lock")), false); assert.equal(fs.existsSync(path.join(directory, "device.json")), false);
  const other = root(t); fs.symlinkSync(directory, path.join(other, "managed-runs"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => inspectManagedRuns({ stateDirectory: other }), { code: "agent_maintenance_failed" });
});
test("full container archives only verified receipts, frees capacity and preserves task history bytes", t => {
  const directory = root(t), device = new DeviceState(directory); device.open(); device.saveGameTask(task("owned")); device.close();
  const before = fs.readFileSync(path.join(directory, "game-task.json"));
  for (let i = 0; i < 128; i++) add(directory);
  const bad = add(directory, { ...receipt(), passed: false });
  assert.equal(inspectManagedRuns({ stateDirectory: directory }).used, 129);
  const result = archiveManagedRuns({ stateDirectory: directory });
  assert.equal(result.status, "completed"); assert.equal(result.archived_confirmed, 128); assert.equal(result.unconfirmed, 1);
  assert.equal(inspectManagedRuns({ stateDirectory: directory }).used, 1); assert.equal(fs.existsSync(bad.dir), true);
  assert.deepEqual(fs.readFileSync(path.join(directory, "game-task.json")), before);
  const archive = path.join(directory, result.archive_relative); assert.equal(fs.readdirSync(archive).length, 129);
  const plan = JSON.parse(fs.readFileSync(path.join(archive, "plan.json"), "utf8")); assert.equal(plan.items.length, 128);
  for (const item of plan.items) assert.ok(fs.existsSync(path.join(archive, item.name, "managed-receipt.json")));
  assert.equal(fs.existsSync(path.join(directory, "agent.lock")), false);
});
test("active or stale lock prevents any archive and stays byte-identical", t => {
  const directory = root(t); add(directory); const device = new DeviceState(directory); device.open();
  const file = path.join(directory, "agent.lock"), before = fs.readFileSync(file);
  try { assert.throws(() => archiveManagedRuns({ stateDirectory: directory }), { code: "agent_already_running" }); assert.deepEqual(fs.readFileSync(file), before); }
  finally { device.close(); }
  fs.writeFileSync(file, "unknown-old-owner");
  assert.throws(() => archiveManagedRuns({ stateDirectory: directory }), { code: "agent_already_running" });
  assert.equal(fs.readFileSync(file, "utf8"), "unknown-old-owner"); assert.equal(fs.existsSync(path.join(directory, "managed-archive")), false);
});
test("unknown device or seat task state blocks maintenance instead of erasing a fence", t => {
  for (const scope of ["device", "seat"]) {
    const directory = root(t); add(directory); const device = new DeviceState(directory); device.open();
    if (scope === "device") device.saveGameTask(task("creating"));
    else device.seatGameTaskStore({ origin: "http://127.0.0.1:7802", token: "a".repeat(32) }).save(task("creating"));
    device.close();
    assert.throws(() => archiveManagedRuns({ stateDirectory: directory }));
    assert.equal(fs.existsSync(path.join(directory, "managed-archive")), false); assert.equal(inspectManagedRuns({ stateDirectory: directory }).used, 1);
  }
});
test("empty, corrupt, extra-file and linked run directories stay in place", t => {
  const directory = root(t), bad = add(directory, {}), extra = add(directory), linked = path.join(directory, "managed-runs", `run-${randomUUID()}`);
  fs.writeFileSync(path.join(extra.dir, "unknown.txt"), "preserve"); fs.symlinkSync(bad.dir, linked, process.platform === "win32" ? "junction" : "dir");
  fs.mkdirSync(path.join(directory, "managed-runs", `run-${randomUUID()}`));
  const result = archiveManagedRuns({ stateDirectory: directory }); assert.equal(result.archived_confirmed, 0); assert.equal(result.unconfirmed, 4);
  assert.equal(fs.readFileSync(path.join(extra.dir, "unknown.txt"), "utf8"), "preserve"); assert.equal(result.archive_relative, null);
});
test("a receipt replaced during a batch stops before moving the changed entry", t => {
  const directory = root(t); add(directory); add(directory); let calls = 0;
  const result = archiveManagedRuns({ stateDirectory: directory }, { rename(source, target) {
    fs.renameSync(source, target); calls++;
    const left = fs.readdirSync(path.join(directory, "managed-runs"))[0];
    fs.writeFileSync(path.join(directory, "managed-runs", left, "managed-receipt.json"), "{}");
  } });
  assert.equal(calls, 1); assert.equal(result.status, "partial_unknown"); assert.equal(result.archived_confirmed, 1);
  assert.equal(fs.readdirSync(path.join(directory, "managed-runs")).length, 1);
});
test("rename side effect followed by failure stays unknown, keeps recovery plan and never retries", t => {
  const directory = root(t); add(directory); let calls = 0;
  const result = archiveManagedRuns({ stateDirectory: directory }, { rename(source, target) { calls++; fs.renameSync(source, target); throw Error("after-effect"); } });
  assert.equal(calls, 1); assert.equal(result.status, "partial_unknown"); assert.equal(result.archived_confirmed, 0);
  assert.equal(fs.readdirSync(path.join(directory, result.archive_relative)).length, 2); assert.equal(fs.existsSync(path.join(directory, "agent.lock")), false);
});
