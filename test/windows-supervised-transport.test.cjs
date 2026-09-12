"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { SOURCE_POLICY_APP_SERVER_ARGS } = require("../src/host/codex-app-server-client.cjs");
const { PROFILES, verifySupervisedReceipt, mayAcknowledgeSupervisedClose, createSupervisedTransport, createStrictAppServerSpawn } = require("../test-support/windows-supervised-transport.cjs");
function receipt(id = "run", profile = "synthetic") {
  return { schema: "tokengold.supervised-host.v2", profile, limits: { ...PROFILES[profile] }, run_id: id, passed: true, error: null, root_pid: 11,
    assignment_succeeded: true, root_membership_confirmed: true, resumed: true, root_exit_confirmed: true, root_exit_code: 0,
    members_at_cleanup: [11, 12, 13, 14, 15], final_pids: [], group_empty_confirmed: true, handles_closed: true,
    termination_requested: true, stop_received: false, reason: "input_completed", cleanup_ms: 100,
    stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, errors: [], input_bytes: 0, stdout_bytes: 3, stderr_bytes: 3 },
    events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })) };
}
function observation(id) { return { code: 0, signal: null, stdout: "abc", stderr: "err", stdoutEnded: true, stderrEnded: true, receipt: receipt(id) }; }
function rawChild() {
  const raw = new EventEmitter(); raw.pid = 123;
  for (const name of ["stdin", "stdout", "stderr"]) raw[name] = new PassThrough();
  raw.kill = () => true;
  return raw;
}
const config = () => ({ supervisor: "C:\\owned\\supervisor.exe", executable: "C:\\owned\\fake.exe", cwd: "C:\\owned\\host", proofDirectory: "C:\\owned\\proof", args: ["app-server", "--stdio"], env: { SystemRoot: "C:\\Windows" } });
const options = () => ({ cwd: config().cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { DO_NOT_FORWARD: "secret-fixture" } });

test("generic receipt binds run, root ownership, bounded complete job and actual pumps", () => {
  assert.equal(verifySupervisedReceipt(receipt(), "run"), true);
  for (const members of [[], [22], Array.from({ length: 64 }, (_, i) => i + 1)]) {
    assert.equal(verifySupervisedReceipt({ ...receipt(), members_at_cleanup: members }, "run"), true);
  }
  for (const delta of [
    { run_id: "other" }, { schema: "legacy" }, { root_pid: 0 }, { passed: false }, { error: "failed" },
    { assignment_succeeded: false }, { root_membership_confirmed: false }, { resumed: false }, { root_exit_confirmed: false },
    { root_exit_code: -1 }, { root_exit_code: null }, { root_exit_code: 2 ** 32 }, { group_empty_confirmed: false },
    { handles_closed: false }, { termination_requested: false }, { final_pids: [22] }, { final_pids: null },
    { cleanup_ms: 2000 }, { cleanup_ms: NaN }, { cleanup_ms: -1 }, { members_at_cleanup: null },
    { members_at_cleanup: [22, 22] }, { members_at_cleanup: [0] }, { members_at_cleanup: Array.from({ length: 65 }, (_, i) => i + 1) },
    { reason: "root_exit" }, { stop_received: null }, { stop_received: true }, { events: [] }, { events: [null] },
    { events: [...receipt().events].reverse() }
  ]) assert.equal(verifySupervisedReceipt({ ...receipt(), ...delta }, "run"), false, JSON.stringify(delta));
  for (const delta of [{ input_eof: false }, { stdout_eof: false }, { stderr_eof: false }, { pumps_joined: false }, { errors: ["failed"] }, { stdout_bytes: 16385 }, { input_bytes: -1 }]) {
    const r = receipt(); Object.assign(r.stdio, delta); assert.equal(verifySupervisedReceipt(r, "run"), false);
  }
});

test("close proof requires actual EOF, byte counts and stop observed when requested", () => {
  assert.equal(mayAcknowledgeSupervisedClose(observation(), "run"), true);
  for (const delta of [{ code: 1 }, { signal: "SIGTERM" }, { stdoutEnded: false }, { stderrEnded: false }, { stdout: "" }, { stderr: "" }, { receipt: null }, { stop_requested: true }]) {
    assert.equal(mayAcknowledgeSupervisedClose({ ...observation(), ...delta }, "run"), false);
  }
  const r = receipt(); Object.assign(r, { stop_received: true, reason: "stop", root_exit_code: 73 });
  assert.equal(mayAcknowledgeSupervisedClose({ ...observation(), receipt: r, stop_requested: true }, "run"), true);
});

test("candidate freezes trusted config, ignores caller env, validates exact spawn and only launches once", async () => {
  const input = config(), raw = rawChild(), calls = []; let r;
  const transport = createSupervisedTransport(input, {
    spawn: (...args) => { calls.push(args); r = receipt(args[1][1]); return raw; }, readReceipt: () => r
  });
  assert.equal(calls.length, 0);
  input.args[0] = "changed"; input.env.SystemRoot = "changed";
  for (const [file, args, opts] of [
    ["C:\\not-allowed.exe", config().args, options()], [config().executable, ["other"], options()],
    [config().executable, config().args, { ...options(), cwd: "C:\\other" }],
    [config().executable, config().args, { ...options(), shell: true }],
    [config().executable, config().args, { ...options(), stdio: "inherit" }],
  ]) assert.throws(() => transport.spawn(file, args, opts), /not_allowed/);
  assert.equal(calls.length, 0);
  const child = transport.spawn(config().executable, config().args, options());
  assert.equal(calls[0][0], config().supervisor);
  assert.deepEqual(calls[0][1].slice(2), ["synthetic", config().executable, config().cwd, ...config().args]);
  assert.deepEqual(calls[0][2], { cwd: config().proofDirectory, env: config().env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  assert.throws(() => transport.spawn(config().executable, config().args, options()), /not_allowed/);
  let closes = 0; child.on("close", () => closes++);
  raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve));
  raw.emit("exit", 0, null); assert.equal(closes, 0); raw.emit("close", 0, null);
  assert.equal((await transport.active.done).acknowledged, true); assert.equal(closes, 1);
});

test("isolation profile has fixed independent byte and lifetime limits, never trusts a receipt override", () => {
  assert.deepEqual(PROFILES.isolation, { input_bytes: 65536, output_bytes: 4194304, lifetime_ms: 20000 });
  const r = receipt("run", "isolation");
  Object.assign(r.stdio, { input_bytes: 65536, stdout_bytes: 4194304, stderr_bytes: 4194304 });
  assert.equal(verifySupervisedReceipt(r, "run", "isolation"), true);
  assert.equal(verifySupervisedReceipt(r, "run"), false);
  for (const profile of ["missing", ["isolation"], null]) assert.equal(verifySupervisedReceipt(r, "run", profile), false);
  for (const delta of [{ schema: "tokengold.supervised-host.v1" }, { profile: "synthetic" }, { limits: null }, { limits: { ...r.limits, lifetime_ms: 21000 } }, { limits: { ...r.limits, input_bytes: 131072 } }]) {
    assert.equal(verifySupervisedReceipt({ ...r, ...delta }, "run", "isolation"), false);
  }
  for (const [key, max] of [["input_bytes", 65536], ["stdout_bytes", 4194304], ["stderr_bytes", 4194304]]) {
    const altered = structuredClone(r); altered.stdio[key] = max + 1;
    assert.equal(verifySupervisedReceipt(altered, "run", "isolation"), false);
  }
  assert.throws(() => { PROFILES.isolation.input_bytes = 0; }, TypeError);
});

test("strict adapter changes only the trusted suffix and profile stays frozen", async () => {
  const raw = rawChild(), calls = []; let r;
  const input = { ...config(), profile: "isolation", args: [...config().args, "--strict-config"] };
  const transport = createSupervisedTransport(input, { spawn: (...args) => { calls.push(args); r = receipt(args[1][1], "isolation"); return raw; }, readReceipt: () => r });
  const injected = createStrictAppServerSpawn(transport, input.executable);
  input.profile = "synthetic";
  assert.throws(() => injected(input.executable, ["app-server", "--stdio", "--strict-config"], options()), /args_invalid/);
  assert.throws(() => injected("C:\\other.exe", config().args, options()), /args_invalid/);
  assert.equal(calls.length, 0);
  const original = config().args; injected(input.executable, original, options());
  assert.deepEqual(original, config().args);
  assert.deepEqual(calls[0][1].slice(2), ["isolation", input.executable, input.cwd, ...config().args, "--strict-config"]);
  raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve)); raw.emit("close", 0, null);
  assert.equal((await transport.active.done).acknowledged, true);
  assert.throws(() => createSupervisedTransport({ ...config(), profile: ["isolation"] }), /config_invalid/);
});

test("插件候选监督接合只接受完整固定向量，缺项、反转、追加和跨模式均零启动", async () => {
  const args = ["app-server", "--stdio", "-c", "features.plugins=false", "-c", "features.remote_plugin=false"];
  assert.deepEqual(SOURCE_POLICY_APP_SERVER_ARGS, args);
  assert.equal(Object.isFrozen(SOURCE_POLICY_APP_SERVER_ARGS), true);
  const raw = rawChild(), calls = []; let r;
  const input = { ...config(), profile: "isolation", args: [...args, "--strict-config"] };
  const transport = createSupervisedTransport(input, {
    spawn: (...values) => { calls.push(values); r = receipt(values[1][1], "isolation"); return raw; }, readReceipt: () => r,
  });
  const injected = createStrictAppServerSpawn(transport, input.executable);
  const bad = [[], args.slice(0, -2), args.slice(2), [...args, "--strict-config"], [...args, "-c", "model=other"],
    args.map(a => a === "features.plugins=false" ? "features.plugins=true" : a),
    args.map(a => a === "features.remote_plugin=false" ? "features.remote_plugin=true" : a)];
  for (const value of bad) assert.throws(() => injected(input.executable, value, options()), /args_invalid/);
  assert.throws(() => injected(input.executable, config().args, options()), /spawn_not_allowed/);
  assert.equal(calls.length, 0);
  injected(input.executable, [...args], options());
  assert.deepEqual(calls[0][1].slice(2), ["isolation", input.executable, input.cwd, ...args, "--strict-config"]);
  raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve)); raw.emit("close", 0, null);
  assert.equal((await transport.active.done).acknowledged, true);
});

test("profiled wrapper retains wide output but still rejects the next byte beyond its cap", async () => {
  for (const size of [32768, 4194305]) {
    const raw = rawChild(); let r; const kills = []; raw.kill = signal => { kills.push(signal); return true; };
    const transport = createSupervisedTransport({ ...config(), profile: "isolation" }, { spawn: (file, args) => { r = receipt(args[1], "isolation"); return raw; }, readReceipt: () => r });
    transport.spawn(config().executable, config().args, options());
    r.stdio.stdout_bytes = size; raw.stdout.end(Buffer.alloc(size, 120)); raw.stderr.end("err");
    await new Promise(resolve => setImmediate(resolve)); raw.emit("close", 0, null);
    const result = await transport.active.done;
    assert.equal(result.acknowledged, size === 32768);
    assert.equal(result.forced, size > 4194304);
    assert.equal(kills.includes("SIGKILL"), size > 4194304);
    assert.equal(result.stdout.length, size === 32768 ? size : 0);
  }
});

test("candidate cannot reuse a stale run receipt and reader failure stays unconfirmed", async () => {
  for (const reader of [() => receipt("old-run"), () => { throw Error("unreadable"); }]) {
    const raw = rawChild(); const transport = createSupervisedTransport(config(), { spawn: () => raw, readReceipt: reader });
    transport.spawn(config().executable, config().args, options());
    raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve)); raw.emit("close", 0, null);
    assert.equal((await transport.active.done).acknowledged, false);
  }
});

test("malformed trusted configuration fails without a spawn", () => {
  for (const delta of [{ supervisor: "relative" }, { cwd: "relative" }, { cwd: "\\implicit-drive" }, { executable: "\\\\server\\share\\fake.exe" }, { executable: "C:\\a\0b" }, { proofDirectory: "" }, { args: [null] }, { args: Array(17).fill("a") }, { env: { A: null } }, { env: { "A=B": "value" } }]) {
    assert.throws(() => createSupervisedTransport({ ...config(), ...delta }, { spawn: () => { throw Error("should_not_spawn"); } }), /config_invalid/);
  }
});
