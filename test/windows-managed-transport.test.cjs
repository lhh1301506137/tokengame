"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const { LIMITS, QUEUE_LIMIT, frame, verifyManagedReceipt, createManagedTransport } = require("../src/host/windows-managed-transport.cjs");
const config = () => ({ supervisor: "C:/owned/supervisor.exe", executable: "C:/owned/fake.exe", cwd: "C:/owned/host", proofDirectory: "C:/owned/proof", args: ["app-server", "--stdio"], env: { SAFE: "fixture" } });
const options = () => ({ cwd: config().cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
const tick = () => new Promise(resolve => setImmediate(resolve));
function receipt(runId) {
  return { schema: "tokengold.managed-host.v1", run_id: runId, passed: true, limits: { ...LIMITS }, reason: "input_end",
    root_pid: 11, assignment_succeeded: true, root_membership_confirmed: true, resumed: true,
    root_exit_confirmed: true, root_exit_code: 0, members_at_cleanup: [11, 12], final_pids: [],
    group_empty_confirmed: true, handles_closed: true, termination_requested: true, cleanup_ms: 30, elapsed_ms: 50,
    heartbeats: 2, events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })),
    stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, failed: false, input_bytes: 0, stdout_bytes: 0, stderr_bytes: 0 } };
}
function fixture({ blocked = false } = {}) {
  const raw = new EventEmitter(), writes = [], kills = [], calls = [], pending = []; let r, renewal, cleared = 0;
  Object.assign(raw, { pid: 12, stdout: new PassThrough(), stderr: new PassThrough(),
    stdin: blocked ? new Writable({ write(data, encoding, cb) { writes.push(Buffer.from(data)); pending.push(cb); } }) : new Writable({ write(data, encoding, cb) { writes.push(Buffer.from(data)); cb(); } }),
    kill(signal) { kills.push(signal); return true; } });
  const cfg = config();
  const transport = createManagedTransport(cfg, {
    spawn: (...args) => { calls.push(args); r = receipt(args[1][1]); return raw; },
    readReceipt: () => r,
    setInterval: (fn, ms) => { assert.equal(ms, 2000); renewal = fn; return { unref() {} }; },
    clearInterval: () => { cleared++; },
  });
  const start = () => transport.spawn(config().executable, config().args, options());
  const finish = async () => {
    raw.stdout.end(); raw.stderr.end(); await tick(); raw.emit("close", 0, null); return transport.active.done;
  };
  return { cfg, transport, start, raw, writes, calls, kills, finish, pending, renew: () => renewal(), get cleared() { return cleared; }, get receipt() { return r; } };
}

test("frames are bounded binary envelopes, never parse host input as control", () => {
  for (const kind of [1, 3, 4]) assert.deepEqual([...frame(kind)], [kind, 0, 0, 0, 0]);
  const input = Buffer.from([4, 0, 0, 0, 0]); const output = frame(2, input);
  assert.equal(output[0], 2); assert.equal(output.readUInt32LE(1), 5); assert.deepEqual(output.subarray(5), input);
  assert.equal(frame(2, Buffer.alloc(LIMITS.frame_bytes)).length, LIMITS.frame_bytes + 5);
  for (const [kind, data] of [[0, Buffer.alloc(0)], [5, Buffer.alloc(0)], [1, Buffer.from("x")], [2, Buffer.alloc(0)], [2, Buffer.alloc(LIMITS.frame_bytes + 1)]]) {
    assert.throws(() => frame(kind, data), { code: "app_server_io_error" });
  }
});

test("receipt validation requires full owned Job, actual pumps and exact versioned limits", () => {
  const valid = receipt("run"); assert.equal(verifyManagedReceipt(valid, "run"), true);
  for (const delta of [
    { schema: "tokengold.supervised-host.v2" }, { run_id: "old" }, { passed: false }, { limits: { ...LIMITS, lease_ms: 20000 } },
    { reason: "lease_expired" }, { reason: "io_error" }, { root_pid: 0 }, { root_exit_code: -1 }, { root_exit_code: 2 ** 32 },
    { cleanup_ms: 1500 }, { cleanup_ms: -1 }, { elapsed_ms: 1 }, { heartbeats: -1 }, { final_pids: [12] }, { members_at_cleanup: [12, 12] },
    { members_at_cleanup: Array.from({ length: 65 }, (_, i) => i + 1) }, { events: [] }, { events: [...valid.events].reverse() },
    ...["assignment_succeeded", "root_membership_confirmed", "resumed", "root_exit_confirmed", "group_empty_confirmed", "handles_closed", "termination_requested"].map(k => ({ [k]: false })),
  ]) assert.equal(verifyManagedReceipt({ ...valid, ...delta }, "run"), false, JSON.stringify(delta));
  for (const delta of [{ input_eof: false }, { stdout_eof: false }, { stderr_eof: false }, { pumps_joined: false }, { failed: true }, { input_bytes: -1 }, { stdout_bytes: LIMITS.output_bytes, stderr_bytes: 1 }]) {
    assert.equal(verifyManagedReceipt({ ...valid, stdio: { ...valid.stdio, ...delta } }, "run"), false);
  }
  for (const reason of ["stop", "owner_eof"]) assert.equal(verifyManagedReceipt({ ...valid, reason }, "run"), true);
});

test("construction is inert, config is captured and every spawn parameter is checked", async () => {
  const f = fixture(); assert.equal(f.calls.length, 0);
  f.cfg.args[0] = "changed"; f.cfg.env.SAFE = "changed";
  for (const [file, args, opts] of [["C:/bad.exe", config().args, options()], [config().executable, ["bad"], options()],
    [config().executable, config().args, { ...options(), shell: true }], [config().executable, config().args, { ...options(), cwd: "C:/other" }],
    [config().executable, config().args, { ...options(), stdio: "inherit" }]]) {
    assert.throws(() => f.transport.spawn(file, args, opts), { code: "app_server_invalid_configuration" });
  }
  assert.equal(f.calls.length, 0); const child = f.start();
  assert.deepEqual(f.calls[0][1].slice(2), [config().executable, config().cwd, ...config().args]);
  assert.deepEqual(f.calls[0][2], { cwd: config().proofDirectory, env: config().env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  assert.throws(f.start, { code: "app_server_invalid_configuration" });
  child.stdin.end(); assert.equal((await f.finish()).acknowledged, true); assert.ok(f.cleared > 0);
});

test("renewals and many RPC inputs keep one process, with no captured body in status", async () => {
  const f = fixture(), child = f.start();
  for (let i = 0; i < 20; ++i) { f.renew(); child.stdin.write(`private-prompt-${i}\n`); }
  await tick(); assert.equal(f.calls.length, 1); assert.equal(f.writes.filter(x => x[0] === 1).length, 21);
  assert.equal(f.writes.filter(x => x[0] === 2).length, 20);
  f.raw.stdout.write("私有输出"); f.raw.stderr.write("private-error");
  f.receipt.stdio.stdout_bytes = Buffer.byteLength("私有输出"); f.receipt.stdio.stderr_bytes = Buffer.byteLength("private-error");
  child.stdin.end(); const result = await f.finish(); assert.equal(result.acknowledged, true);
  assert.doesNotMatch(JSON.stringify(result), /private-|私有/); assert.equal(Object.hasOwn(result, "receipt"), false);
});

test("in-flight stop overrides EOF grace once and requires matching stop proof", async () => {
  for (const matched of [true, false]) {
    const f = fixture(), child = f.start(); child.stdin.end(); child.kill(); child.kill(); await tick();
    assert.equal(f.writes.filter(x => x[0] === 3).length, 1); assert.equal(f.writes.filter(x => x[0] === 4).length, 1);
    assert.equal(f.raw.stdin.writableEnded, true); assert.equal(f.kills.length, 0);
    if (matched) f.receipt.reason = "stop";
    assert.equal((await f.finish()).acknowledged, matched);
  }
});

test("destroying active RPC input requests a stop, not a successful close", async () => {
  const f = fixture(), child = f.start(); let closes = 0; child.on("close", () => closes++);
  child.stdin.destroy(); await tick(); assert.equal(f.writes.filter(x => x[0] === 4).length, 1);
  f.raw.emit("exit", 0, null); assert.equal(closes, 0);
  f.receipt.reason = "stop"; await f.finish(); assert.equal(closes, 1);
});

test("cancellation discards buffered RPC writes instead of draining them after STOP", async () => {
  const f = fixture({ blocked: true }), child = f.start();
  child.stdin.write("first\n"); child.stdin.write("must-not-send\n");
  child.kill();
  while (f.pending.length > 0) { f.pending.shift()(); await tick(); }
  assert.equal(f.writes.filter(x => x[0] === 2).length, 1);
  assert.equal(f.writes.filter(x => x[0] === 4).length, 1);
  assert.equal(f.kills.length, 0); f.receipt.reason = "stop";
  assert.equal((await f.finish()).acknowledged, true);
});

test("bad bytes, stale receipts, stream errors and forced kills cannot become close ACKs", async () => {
  for (const mode of ["bytes", "stale", "stdio", "forced", "missing_eof"]) {
    const f = fixture(), child = f.start(); let closes = 0; child.on("close", () => closes++);
    if (mode === "bytes") f.receipt.stdio.stdout_bytes = 1;
    if (mode === "stale") f.receipt.run_id = "previous";
    if (mode === "stdio") f.raw.stderr.emit("error", Error("secret-file-path"));
    if (mode === "forced") child.kill("SIGKILL");
    if (mode === "missing_eof") { f.raw.emit("close", 0, null); f.raw.stdout.destroy(); f.raw.stderr.destroy(); }
    else await f.finish();
    const result = await f.transport.active.done; assert.equal(result.acknowledged, false, mode); assert.equal(closes, 0);
    assert.doesNotMatch(JSON.stringify(result), /secret-file-path/);
  }
});

test("both output streams share a cap; input frames and queued data fail closed", async () => {
  for (const mode of ["output", "frame", "queue"]) {
    const f = fixture({ blocked: mode === "queue" }), child = f.start();
    if (mode === "output") { f.raw.stdout.write(Buffer.alloc(LIMITS.output_bytes)); f.raw.stderr.write("x"); }
    if (mode === "frame") child.stdin.write(Buffer.alloc(LIMITS.frame_bytes + 1));
    if (mode === "queue") for (let i = 0; i < QUEUE_LIMIT / LIMITS.frame_bytes + 1; ++i) child.stdin.write(Buffer.alloc(LIMITS.frame_bytes));
    assert.ok(f.kills.includes("SIGKILL"), mode); assert.equal((await f.finish()).acknowledged, false);
  }
});

test("invalid or remote paths and malformed trusted injections have no side effects", () => {
  for (const delta of [{ supervisor: "/implicit" }, { executable: "\\\\server\\share\\a.exe" }, { cwd: "C:relative" }, { proofDirectory: null },
    { args: Array(17).fill("x") }, { args: [null] }, { env: { "X=Y": "x" } }, { env: { X: "a\0b" } }, { extra: true }]) {
    assert.throws(() => createManagedTransport({ ...config(), ...delta }), { code: "app_server_invalid_configuration" });
  }
  assert.throws(() => createManagedTransport(config(), { spawn: "untrusted" }), { code: "app_server_invalid_configuration" });
});
