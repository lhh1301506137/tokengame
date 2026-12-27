"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), { EventEmitter } = require("node:events"), { Writable, PassThrough } = require("node:stream");
const { fixture, root } = require("../test-support/managed-package-fixture.cjs");
const { createManagedClientFactory } = require("../src/host/managed-codex-client.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { LIMITS } = require("../src/host/windows-managed-transport.cjs");
const SOURCE_POLICY = "disable_local_candidate";
function memory() { let saved = null; return { load: () => structuredClone(saved), save: value => { saved = structuredClone(value); } }; }
function harness(t) {
  const pkg = fixture(t), workspace = root(t), runs = path.join(root(t), "runs"), calls = [], messages = [];
  const state = { proof: true, created: 0, turns: 0, sourceOk: true };
  const options = { codexExecutable: path.join(workspace, "fake.exe"), cwd: workspace, sourcePolicy: SOURCE_POLICY, cleanupTimeoutMs: 40 };
  const factory = createManagedClientFactory({ packageDirectory: pkg.dir, runRoot: runs,
    env: { SAFE: "kept", TOKENGAME_PRIVATE: "must-not-leave-agent", TokenGame_other: "also-private" } }, { spawn(file, args, opts) {
    calls.push({ file, args, opts }); const child = new EventEmitter(); let input = Buffer.alloc(0), outputBytes = 0, rpcBytes = 0, stopping = false;
    Object.assign(child, { pid: 321, stdout: new PassThrough(), stderr: new PassThrough() });
    function emit(value) { const text = JSON.stringify(value) + "\n"; outputBytes += Buffer.byteLength(text); child.stdout.write(text); }
    function rpc(m) {
      messages.push(m); const reply = result => emit({ id: m.id, result });
      if (m.method === "initialize") reply({ codexHome: workspace, userAgent: "synthetic", platformFamily: "windows", platformOs: "win32" });
      else if (m.method === "config/read") reply({ config: { features: { plugins: !state.sourceOk, remote_plugin: false } }, origins: {} });
      else if (m.method === "skills/list") reply({ data: [{ cwd: workspace, skills: [], errors: [] }] });
      else if (m.method === "thread/start" || m.method === "thread/resume") reply({ thread: { id: m.method === "thread/resume" ? m.params.threadId : `game-${++state.created}`, ephemeral: false, historyMode: "legacy" }, model: "fake", modelProvider: "none" });
      else if (m.method === "thread/name/set") reply({});
      else if (m.method === "thread/unsubscribe") reply({ status: "unsubscribed" });
      else if (m.method === "turn/start") {
        const id = `turn-${++state.turns}`; reply({ turn: { id } });
        emit({ method: "turn/completed", params: { threadId: m.params.threadId, turn: { id, status: "completed", items: [
          { type: "agentMessage", id: "answer", phase: "final_answer", text: JSON.stringify({ decision: { kind: "public_speech", text: "合成就绪" } }) },
        ] } } });
      }
    }
    child.stdin = new Writable({ write(data, encoding, callback) {
      input = Buffer.concat([input, data]);
      while (input.length >= 5 && input.length >= input.readUInt32LE(1) + 5) {
        const length = input.readUInt32LE(1), kind = input[0], payload = input.subarray(5, 5 + length); input = input.subarray(5 + length);
        if (kind === 2) { rpcBytes += length; rpc(JSON.parse(payload.toString().trim())); }
        if (kind === 4) stopping = true;
      }
      callback();
    } });
    child.stdin.on("finish", () => {
      if (state.proof) fs.writeFileSync(path.join(opts.cwd, "managed-receipt.json"), JSON.stringify({
        schema: "tokengold.managed-host.v1", run_id: args[1], limits: LIMITS, passed: true, reason: stopping ? "stop" : "input_end",
        root_pid: 100, assignment_succeeded: true, root_membership_confirmed: true, resumed: true, root_exit_confirmed: true,
        root_exit_code: 0, members_at_cleanup: [], final_pids: [], group_empty_confirmed: true, handles_closed: true,
        termination_requested: true, cleanup_ms: 1, elapsed_ms: 20, heartbeats: 1,
        events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })),
        stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, failed: false, input_bytes: rpcBytes, stdout_bytes: outputBytes, stderr_bytes: 0 },
      }), { flag: "wx" });
      child.stdout.end(); child.stderr.end(); setImmediate(() => child.emit("close", 0, null));
    });
    child.kill = () => { child.stdout.end(); child.stderr.end(); setImmediate(() => child.emit("close", 1, "SIGKILL")); return true; };
    return child;
  } });
  return { pkg, workspace, runs, calls, messages, state, options, factory };
}
test("Agent managed setup is inert and never falls back when the package is missing", { skip: process.platform !== "win32" }, t => {
  const parent = root(t), environment = { TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: path.join(parent, "fake.exe"),
    TOKENGAME_CODEX_MANAGED_PACKAGE: path.join(parent, "missing"), LOCALAPPDATA: parent };
  assert.throws(() => configuredDriverFactory({ ...environment, TOKENGAME_CODEX_MANAGED_PACKAGE: undefined }, parent), { code: "agent_driver_invalid" });
  // process.env is not a plain Object on Windows; copy its enumerable strings.
  const carrierEnv = Object.assign(Object.create({ carrier: true }), environment);
  const make = configuredDriverFactory(carrierEnv, parent), driver = make({ taskStore: memory() });
  assert.equal(driver.status().state, "disconnected"); assert.deepEqual(fs.readdirSync(parent), []);
  return assert.rejects(driver.connect(), { code: "driver_host_failed", host_code: "app_server_managed_package_unavailable" }).then(async () => {
    assert.deepEqual(fs.readdirSync(parent), []); assert.equal((await driver.close()).cleanup_ok, true);
  });
});
test("managed factory runs source checks and structured turns without forwarding Agent variables", { skip: process.platform !== "win32" }, async t => {
  // This checks the source policy and a complete receipt. Like the two-client
  // case below, allow time for a Windows filesystem write and both EOF events.
  const h = harness(t); assert.equal(h.calls.length, 0);
  const client = h.factory({ ...h.options, cleanupTimeoutMs: 1000 });
  assert.equal(fs.existsSync(h.runs), false);
  try {
    const game = await client.startDedicatedThread(); const result = await client.runStructuredTurn({ threadId: game.thread_id, prompt: "private-fixture" });
    assert.equal(result.output.text, "合成就绪"); assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].args.slice(4), ["app-server", "--stdio", "-c", "features.plugins=false", "-c", "features.remote_plugin=false"]);
    assert.deepEqual(h.calls[0].opts.env, { SAFE: "kept" }); assert.notEqual(h.calls[0].opts.cwd, h.workspace);
    assert.ok(h.messages.filter(m => m.method === "config/read").length >= 4);
  } finally { assert.equal((await client.close()).cleanup_ok, true); }
});
test("different clients have exclusive receipt directories and original task history is resumed", { skip: process.platform !== "win32" }, async t => {
  const h = harness(t), store = memory();
  const make = () => createCodexGameDriver({ clientOptions: { ...h.options, cleanupTimeoutMs: 1000 } }, { clientFactory: h.factory, taskStore: store });
  const first = make(); await first.connect(); const original = store.load(); await first.close();
  const second = make();
  try { await second.connect(); assert.equal(store.load().runtime.thread_id, original.runtime.thread_id); }
  finally { assert.equal((await second.close()).cleanup_ok, true); }
  assert.equal(h.calls.length, 2); assert.notEqual(h.calls[0].opts.cwd, h.calls[1].opts.cwd); assert.equal(h.state.created, 1);
  assert.equal(h.messages.filter(m => m.method === "thread/resume").length, 1);
});
test("package mutation after client construction is rejected again before spawn and run allocation", { skip: process.platform !== "win32" }, async t => {
  const h = harness(t), client = h.factory(h.options);
  fs.appendFileSync(path.join(h.pkg.dir, "managed-host.exe"), "changed");
  await assert.rejects(client.start(), { code: "app_server_managed_package_unavailable" });
  assert.equal(h.calls.length, 0); assert.equal(fs.existsSync(h.runs), false); assert.equal((await client.close()).cleanup_ok, true);
});
test("a full or redirected receipt container is rejected without launching a process", { skip: process.platform !== "win32" }, async t => {
  for (const mode of ["full", "link"]) {
    const h = harness(t);
    if (mode === "full") { fs.mkdirSync(h.runs); for (let i = 0; i < 128; i++) fs.mkdirSync(path.join(h.runs, String(i))); }
    else fs.symlinkSync(h.workspace, h.runs, "junction");
    const client = h.factory(h.options); await assert.rejects(client.start(), { code: mode === "full" ? "app_server_managed_capacity" : "app_server_start_failed" });
    assert.equal(h.calls.length, 0); await client.close();
  }
});
test("missing cleanup receipt reaches the existing persistent fence, never a new host retry", { skip: process.platform !== "win32" }, async t => {
  const h = harness(t), store = memory(); h.state.proof = false;
  const make = () => createCodexGameDriver({ clientOptions: h.options }, { clientFactory: h.factory, taskStore: store });
  const first = make(); await first.connect(); assert.equal((await first.close()).cleanup_ok, false);
  assert.equal(store.load().state, "cleanup_unconfirmed"); const second = make();
  await assert.rejects(second.connect(), { code: "driver_cleanup_unconfirmed" }); assert.equal(h.calls.length, 1); await second.close();
});
