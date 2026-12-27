"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { root, fixture } = require("../test-support/managed-package-fixture.cjs");
const { inspectManagedRuns, archiveManagedRuns } = require("../src/agent/managed-maintenance.cjs");
const { MULTI_HOST_SCHEMA } = require("../src/agent/launch-config.cjs");
const { wizard } = require("../scripts/friend-maintenance.cjs");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { LIMITS } = require("../src/host/windows-managed-transport.cjs");
function receipt() { return { schema: "tokengold.managed-host.v1", run_id: randomUUID(), limits: LIMITS, passed: true, reason: "input_end",
  root_pid: 100, assignment_succeeded: true, root_membership_confirmed: true, resumed: true, root_exit_confirmed: true, root_exit_code: 0,
  members_at_cleanup: [], final_pids: [], group_empty_confirmed: true, handles_closed: true, termination_requested: true, cleanup_ms: 1, elapsed_ms: 20, heartbeats: 1,
  events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })),
  stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, failed: false, input_bytes: 1, stdout_bytes: 1, stderr_bytes: 0 } }; }
function add(directory, value = receipt(), container = "managed-runs") {
  const name = `run-${randomUUID()}`, dir = path.join(directory, container, name); fs.mkdirSync(dir, { recursive: true });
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

function prepare(t, base, instance, host) {
  const directory = root(t), file = path.join(base, "TokenGold-Assistant-" + instance, "assistant", "agent-launch.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const config = { schema: MULTI_HOST_SCHEMA, host, enable_driver: true, executable: path.join(base, "fake.exe"),
    cwd: base, ...(host === "codex" ? { config_cwd: base } : {}), managed_package: path.join(base, "host"),
    instance: { port: instance === "A" ? 7810 : 7811, state_directory: directory } };
  fs.writeFileSync(file, JSON.stringify(config));
  return { directory, file, config };
}
async function maintain(base, selection, confirmation, change, interactive = true) {
  const output = []; let prompts = 0;
  const code = await wizard({ base, interactive, say: text => output.push(text), async ask(text) {
    output.push(text);
    if (++prompts === 1) return selection;
    change?.();
    return confirmation;
  } });
  return { code, prompts, text: output.join("\n") };
}
test("好友维护只使用本人明确选择的配置，无交互、未确认、配置不符或被占用时不移动", async t => {
  const base = root(t), a = prepare(t, base, "A", "codex"), b = prepare(t, base, "B", "claude_code");
  const left = add(a.directory), right = add(b.directory, receipt(), "claude-runs");
  const cancelled = await maintain(base, "A", "archive");
  assert.match(cancelled.text, /助手 A · Codex · 7810.*只读检查/);
  assert.equal(cancelled.prompts, 2);
  assert.deepEqual(fs.readdirSync(a.directory), ["managed-runs"]);
  assert.equal((await maintain(base, "B", "ARCHIVE", null, false)).prompts, 0);
  const lock = path.join(b.directory, "agent.lock");
  fs.writeFileSync(lock, "stale");
  const blocked = await maintain(base, "B", "ARCHIVE");
  assert.match(blocked.text, /发现锁/);
  assert.equal(blocked.prompts, 1);
  assert.equal(fs.readFileSync(lock, "utf8"), "stale");
  const changed = await maintain(base, "A", "ARCHIVE", () => fs.copyFileSync(b.file, a.file));
  assert.equal(changed.code, 1);
  assert.equal((await maintain(base, "A", "ARCHIVE")).prompts, 1);
  for (const file of ["relative/agent-launch.json", path.join(base, "missing", "agent-launch.json"), "http://example.org/agent-launch.json"]) {
    const result = await maintain(base, file, "ARCHIVE");
    assert.equal(result.code, 1);
    assert.ok(!result.text.includes(file));
  }
  assert.ok(fs.existsSync(left.dir) && fs.existsSync(right.dir));
});
test("Claude 检查后替换同名回执或出现新锁均拒绝，不接受不完整终态、硬链接或未知宿主", async t => {
  const base = root(t), { directory, file } = prepare(t, base, "B", "claude_code");
  const target = { stateDirectory: directory, host: "claude_code" };
  const good = add(directory, receipt(), "claude-runs"), record = path.join(good.dir, "managed-receipt.json");
  const damaged = add(directory, { ...receipt(), group_empty_confirmed: false }, "claude-runs");
  const linked = add(directory, receipt(), "claude-runs");
  fs.linkSync(path.join(linked.dir, "managed-receipt.json"), path.join(directory, "linked.json"));
  add(directory, { ...receipt(), run_id: [randomUUID()] }, "claude-runs");
  assert.throws(() => inspectManagedRuns({ ...target, host: "other" }));
  assert.equal(inspectManagedRuns(target).unconfirmed, 3);
  const preview = await maintain(base, '"' + file + '"', "ARCHIVE", () => fs.writeFileSync(record, JSON.stringify(receipt())));
  assert.equal(preview.prompts, 2);
  assert.equal(preview.code, 1);
  assert.ok(fs.existsSync(good.dir) && fs.existsSync(damaged.dir));
  const lock = path.join(directory, "agent.lock");
  assert.equal((await maintain(base, "B", "ARCHIVE", () => fs.writeFileSync(lock, "busy"))).code, 1);
  assert.equal(fs.readFileSync(lock, "utf8"), "busy");
  assert.ok(!fs.existsSync(path.join(directory, "claude-archive")));
});
test("维护 CLI 兼容旧命令，显式 --config 只归档该助手的有效回执，不回退到其他实例", t => {
  const base = root(t), { directory, file } = prepare(t, base, "B", "claude_code");
  const other = add(directory), selected = add(directory, receipt(), "claude-runs");
  const old = path.join(base, "TokenGold", "Agent", "v1");
  const original = add(old);
  const cli = (...args) => spawnSync(process.execPath, [path.resolve(__dirname, "../src/maintain-managed-host.cjs"), ...args],
    { encoding: "utf8", windowsHide: true, timeout: 10000, env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: base,
      XDG_STATE_HOME: base, HOME: base, TOKENGAME_AGENT_STATE_DIRECTORY: directory } });
  if (process.platform === "win32") assert.equal(JSON.parse(cli("inspect").stdout).used, 1);
  assert.equal(cli("archive-confirmed", "--config", file, "--config", file).status, 2);
  assert.equal(cli("archive-confirmed", "--config", "invalid").status, 1);
  assert.equal(JSON.parse(cli("inspect", "--config", file).stdout).confirmed, 1);
  assert.ok(fs.existsSync(selected.dir));
  const result = cli("archive-confirmed", "--config", file);
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.match(report.archive_relative, /^claude-archive\//);
  assert.ok(!result.stdout.includes(directory));
  assert.ok(fs.existsSync(path.join(directory, report.archive_relative, selected.name, "managed-receipt.json")));
  assert.ok(fs.existsSync(other.dir) && fs.existsSync(original.dir));
});

// Exercise the production allocation limits, then deliberately stop at a fake
// transport boundary. The fixture binary is text, never a host or a model.
for (const host of ["codex", "claude_code"]) test(host + " 满 128 项时拦截，显式归档后可再次申请，其他容器和会话原样保留",
  { skip: process.platform !== "win32" || process.arch !== "x64" }, async t => {
    const base = root(t), claude = host === "claude_code", instance = claude ? "B" : "A";
    const { directory, config } = prepare(t, base, instance, host);
    const container = claude ? "claude-runs" : "managed-runs", runRoot = path.join(directory, container);
    const other = add(directory, receipt(), claude ? "managed-runs" : "claude-runs");
    for (let i = 0; i < 127; i++) add(directory, receipt(), container);
    const bad = add(directory, { ...receipt(), passed: false }, container);
    const device = new DeviceState(directory); device.open(); device.saveGameTask(task("owned")); device.close();
    const game = path.join(directory, "game-task.json"), original = fs.readFileSync(game);
    fs.writeFileSync(config.executable, "fake");
    const options = { packageDirectory: fixture(t).dir, runRoot, env: {} }, attempts = [];
    async function attempt() {
      if (claude) {
        const { createClaudeCodeTransport } = require("../src/host/claude-code-transport.cjs");
        const { buildClaudeRequest } = require("../src/host/claude-code-game-driver.cjs");
        const cli = { executable: config.executable, cwd: base };
        const client = createClaudeCodeTransport({ ...options, ...cli }, {
          createTransport(value) { attempts.push(value.proofDirectory); throw Error("synthetic boundary"); },
        });
        try {
          await assert.rejects(client.run(buildClaudeRequest(cli, randomUUID(), "fixture", false),
            { signal: new AbortController().signal, timeoutMs: 1000 }));
        } finally { await client.close(); }
      } else {
        const { createManagedClientFactory } = require("../src/host/managed-codex-client.cjs");
        const factory = createManagedClientFactory(options, {
          spawn(file, args, opts) { attempts.push(opts.cwd); throw Error("synthetic boundary"); },
        });
        const client = factory({ codexExecutable: config.executable, cwd: base, sourcePolicy: "disable_local_candidate" });
        try { await assert.rejects(client.start()); } finally { await client.close(); }
      }
    }
    await attempt();
    assert.deepEqual(attempts, []);
    assert.equal(fs.readdirSync(runRoot).length, 128);
    const outcome = await maintain(base, instance, "ARCHIVE");
    assert.equal(outcome.code, 0, outcome.text);
    assert.match(outcome.text, /占用 128 \/ 128，可归档 127，未确认 1/);
    assert.ok(outcome.text.includes(claude ? "Claude Code · 7811" : "Codex · 7810"));
    assert.ok(outcome.text.includes(claude ? "claude-archive/" : "managed-archive/"));
    assert.deepEqual(fs.readdirSync(runRoot), [bad.name]);
    assert.ok(fs.existsSync(other.dir));
    assert.deepEqual(fs.readFileSync(game), original);
    await attempt();
    assert.equal(attempts.length, 1);
    assert.equal(path.dirname(attempts[0]), runRoot);
    assert.equal(fs.readdirSync(runRoot).length, 2);
  });
