"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { verifyRpcReceipt, mayAcknowledgeClose, wrapSyntheticSupervisor, sendStop } = require("../test-support/windows-app-server-probe.cjs");

function receipt(mode = "eof") {
  return { schema: "tokengold.synthetic-rpc-family.v1", mode, passed: true, error: null,
    root_pid: 11, leaf_pid: 22, assignment_succeeded: true, resumed: true,
    root_exit_confirmed: true, root_exit_code: mode === "managed" ? 73 : 0, leaf_exit_code: mode.startsWith("managed") ? 73 : 0,
    stop_received: mode.startsWith("managed"), leaf_alive_at_stop: mode.startsWith("managed"), root_alive_at_stop: mode === "managed",
    before_pids: [11, 22, 33], after_root_exit_pids: mode.endsWith("orphan") ? [22, 33] : null,
    final_pids: [], exited_member_pids: [11, 22, 33], group_empty_confirmed: true,
    handles_closed: true, termination_requested: true, cleanup_ms: 25,
    stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, errors: [], input_bytes: 1, stdout_bytes: 3, stderr_bytes: 3 },
    events: [{ name: "root_exit_confirmed" }, { name: "protocol_released" }] };
}
function observation(mode = "eof") {
  return { code: 0, signal: null, receipt: receipt(mode), stdout: "abc", stderr: "err", stdoutEnded: true, stderrEnded: true };
}

test("RPC receipt needs exact ownership, EOF and bounded cleanup, not a pass label", () => {
  for (const mode of ["eof", "cancel", "orphan"]) assert.equal(verifyRpcReceipt(receipt(mode), mode), true);
  for (const changes of [
    { before_pids: [] }, { exited_member_pids: [11, 22] }, { exited_member_pids: [11, 22, 22] },
    { root_pid: 22 }, { before_pids: [11, 22, 33, 44, 55] }, { root_exit_code: 73 },
    { assignment_succeeded: false }, { resumed: false }, { handles_closed: false },
    { final_pids: [22] }, { group_empty_confirmed: false }, { cleanup_ms: 2000 },
    { cleanup_ms: NaN }, { error: "failed" }, { leaf_exit_code: 259 },
  ]) assert.equal(verifyRpcReceipt({ ...receipt(), ...changes }, "eof"), false, JSON.stringify(changes));
  for (const changes of [{ stdout_eof: false }, { stderr_eof: false }, { input_eof: false }, { pumps_joined: false }, { errors: ["failure"] }, { input_bytes: 16385 }, { stdout_bytes: 0 }]) {
    const r = receipt(); Object.assign(r.stdio, changes); assert.equal(verifyRpcReceipt(r, "eof"), false);
  }
  const orphan = receipt("orphan");
  for (const changes of [{ after_root_exit_pids: [] }, { after_root_exit_pids: [11, 22] }, { after_root_exit_pids: [33] }, { after_root_exit_pids: [22, 44] }, { events: [] }, { events: [null] }, { events: [...orphan.events].reverse() }]) {
    assert.equal(verifyRpcReceipt({ ...orphan, ...changes }, "orphan"), false);
  }
});

test("real close requires both stream ends, exit status and a matching receipt", () => {
  assert.equal(mayAcknowledgeClose(observation(), "eof"), true);
  for (const changes of [{ code: 1 }, { code: null }, { signal: "SIGTERM" }, { receipt: null }, { stdoutEnded: false }, { stderrEnded: false }, { stdout: "" }, { stderr: "" }]) {
    assert.equal(mayAcknowledgeClose({ ...observation(), ...changes }, "eof"), false);
  }
  assert.equal(mayAcknowledgeClose(observation(), "orphan"), false);
});

function rawChild() {
  const raw = new EventEmitter(); raw.pid = 123;
  for (const name of ["stdin", "stdout", "stderr"]) raw[name] = new PassThrough();
  raw.kill = () => true;
  return raw;
}
test("the client ACK is emitted only after real close and successful receipt validation", async () => {
  const raw = rawChild(), wrapped = wrapSyntheticSupervisor(raw, "eof", () => receipt());
  let closes = 0, exits = 0;
  wrapped.child.on("close", () => closes++); wrapped.child.on("exit", () => exits++);
  raw.stdout.end("abc"); raw.stderr.end("err");
  await new Promise(resolve => setImmediate(resolve));
  raw.emit("exit", 0, null); assert.equal(exits, 1); assert.equal(closes, 0);
  raw.emit("close", 0, null);
  assert.equal((await wrapped.done).acknowledged, true); assert.equal(closes, 1);
});

test("missing proof and failed supervisor cannot turn an OS close into client success", async () => {
  for (const failedReceipt of [null, { ...receipt(), group_empty_confirmed: false }]) {
    const raw = rawChild(), wrapped = wrapSyntheticSupervisor(raw, "eof", () => failedReceipt);
    let closes = 0; wrapped.child.on("close", () => closes++);
    raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve));
    wrapped.child.kill(); raw.emit("close", 0, null);
    const done = await wrapped.done;
    assert.equal(done.acknowledged, false); assert.equal(closes, 0); assert.deepEqual(done.kills, ["SIGTERM"]);
  }
});

test("receipt read errors settle as unconfirmed rather than crashing the close callback", async () => {
  const raw = rawChild(), wrapped = wrapSyntheticSupervisor(raw, "eof", () => { throw Error("synthetic-read-failure"); });
  let closes = 0; wrapped.child.on("close", () => closes++);
  raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve));
  assert.doesNotThrow(() => raw.emit("close", 0, null));
  assert.equal((await wrapped.done).acknowledged, false); assert.equal(closes, 0);
});

test("managed stop requires live owned targets and their actual termination codes", () => {
  for (const mode of ["managed", "managed-orphan"]) {
    const r = receipt(mode);
    assert.equal(verifyRpcReceipt(r, mode), true);
    for (const changes of [{ stop_received: false }, { leaf_alive_at_stop: false }, { root_alive_at_stop: !r.root_alive_at_stop }, { leaf_exit_code: 0 }, { root_exit_code: mode === "managed" ? 0 : 73 }]) {
      assert.equal(verifyRpcReceipt({ ...r, ...changes }, mode), false, JSON.stringify(changes));
    }
  }
});

test("managed kill sends once, preserves supervisor, and waits for delivery plus group proof", { timeout: 1000 }, async () => {
  const raw = rawChild(); let rawKills = 0, sends = 0, confirm;
  raw.kill = () => { rawKills++; return true; };
  const delivery = new Promise(resolve => { confirm = resolve; });
  const wrapped = wrapSyntheticSupervisor(raw, "managed", () => receipt("managed"), () => { sends++; return delivery; });
  let closes = 0; wrapped.child.on("close", () => closes++);
  wrapped.child.kill(); wrapped.child.kill();
  raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends, 1); assert.equal(rawKills, 0);
  raw.emit("close", 0, null); assert.equal(closes, 0);
  confirm(true);
  const result = await wrapped.done;
  assert.equal(closes, 1); assert.equal(result.acknowledged, true); assert.equal(result.stop_confirmed, true);
  assert.equal(wrapped.child.kill(), false); assert.equal(sends, 1);
});

test("failed or thrown stop delivery cannot be hidden by a valid group receipt", async () => {
  for (const send of [() => false, () => { throw Error("delivery-failed"); }, () => Promise.reject(Error("delivery-rejected"))]) {
    const raw = rawChild(), wrapped = wrapSyntheticSupervisor(raw, "managed", () => receipt("managed"), send);
    let closes = 0; wrapped.child.on("close", () => closes++);
    wrapped.child.kill(); raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve));
    raw.emit("close", 0, null);
    assert.equal((await wrapped.done).acknowledged, false); assert.equal(closes, 0);
  }
});

test("SIGKILL fallback cannot be relabelled by late stop success and a valid receipt", async () => {
  const raw = rawChild(); let kills = 0; raw.kill = () => { kills++; return true; };
  const wrapped = wrapSyntheticSupervisor(raw, "managed", () => receipt("managed"), () => true);
  wrapped.child.kill(); wrapped.child.kill("SIGKILL");
  raw.stdout.end("abc"); raw.stderr.end("err"); await new Promise(resolve => setImmediate(resolve));
  raw.emit("close", 0, null);
  assert.equal((await wrapped.done).acknowledged, false); assert.equal(kills, 1);
});

test("stop sender uses the fixed private-event operation and requires real close", async () => {
  const raw = rawChild(), report = {}; let call, clock = 10, settled = false;
  const pending = sendStop("fixture.exe", "owned-id", "owned-dir", {}, report, (...args) => { call = args; return raw; }, () => clock);
  void pending.then(() => { settled = true; });
  assert.deepEqual(call, ["fixture.exe", ["signal-stop", "owned-id"], { cwd: "owned-dir", env: {}, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }]);
  raw.emit("exit", 0, null); await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  clock = 30; raw.emit("close", 0, null);
  assert.equal(await pending, true); assert.equal(report.stop_sender.wall_ms, 20);
});

test("stop sender deadline does not renew on a late close", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const raw = rawChild(), report = {}; let clock = 0, kills = 0;
  raw.kill = () => { kills++; return true; };
  const pending = sendStop("fixture.exe", "owned-id", "owned-dir", {}, report, () => raw, () => clock);
  clock = 500; t.mock.timers.tick(500);
  assert.equal(await pending, false); assert.equal(kills, 1);
  assert.equal(report.stop_sender.timed_out, true); assert.equal(report.stop_sender.close_confirmed, false);
  clock = 700; raw.emit("close", 0, null);
  assert.equal(await pending, false); assert.equal(report.stop_sender.close_confirmed, false);
  assert.deepEqual(report.stop_sender.late_close, { exit: 0, signal: null, wall_ms: 700 });
});

test("stop sender rejects nonzero exit, unexpected output, and a passed clock deadline", async () => {
  for (const kind of ["exit", "output", "deadline"]) {
    const raw = rawChild(), report = {}; let clock = 0;
    const pending = sendStop("fixture.exe", "owned-id", "owned-dir", {}, report, () => raw, () => clock);
    if (kind === "output") raw.stdout.write("unexpected");
    if (kind === "deadline") clock = 501;
    raw.emit("close", kind === "exit" ? 65 : 0, null);
    assert.equal(await pending, false, kind);
  }
});
