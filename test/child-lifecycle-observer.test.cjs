"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createChildLifecycleObserver } = require("../test-support/child-lifecycle-observer.cjs");
function child() {
  return Object.assign(new EventEmitter(), { pid: 123,
    stdin: new EventEmitter(), stdout: new EventEmitter(), stderr: new EventEmitter() });
}

test("observer records fixed lifecycle metadata without reading output or controlling the child", () => {
  let tick = 100;
  const observer = createChildLifecycleObserver({ now: () => tick });
  assert.deepEqual(observer.snapshot().processes, []);
  const p = child();
  p.spawnargs = ["SECRET_ARGUMENT"]; p.env = { KEY: "SECRET_ENV" };
  assert.equal(observer.observe(p), p);
  assert.equal(p.stdout.listenerCount("data"), 0);
  assert.equal(p.stderr.listenerCount("data"), 0);
  assert.equal(p.listenerCount("error"), 0, "do not turn unhandled errors into handled ones");
  p.emit("spawn");
  tick += 5; p.emit("exit", "SECRET_EXIT", "SECRET_SIGNAL");
  const before = observer.snapshot();
  assert.equal(before.processes[0].spawn_ms, 0);
  assert.equal(before.processes[0].exit_ms, 5);
  assert.equal(before.processes[0].close_ms, null);
  assert.equal(before.processes[0].stdout_close_ms, null);
  tick += 3; p.stdin.emit("close"); p.stdout.emit("end"); p.stdout.emit("close");
  p.stderr.emit("end"); p.stderr.emit("close"); p.emit("close");
  const after = observer.snapshot();
  for (const key of ["close_ms", "stdin_close_ms", "stdout_end_ms", "stdout_close_ms", "stderr_end_ms", "stderr_close_ms"])
    assert.equal(after.processes[0][key], 8);
  assert.equal(before.processes[0].close_ms, null);
  assert.doesNotMatch(JSON.stringify(after), /SECRET/);
  assert.equal(Object.hasOwn(after, "cleanup_ok"), false);
  observer.detach();
});

test("late close cannot change an earlier snapshot and detach removes only owned listeners", () => {
  let tick = 1;
  const observer = createChildLifecycleObserver({ now: () => tick });
  const p = child(), other = () => {};
  p.on("close", other); observer.observe(p); observer.observe(p);
  assert.equal(observer.snapshot().processes.length, 1);
  assert.equal(p.listenerCount("close"), 2);
  observer.detach(); observer.detach();
  assert.deepEqual(p.listeners("close"), [other]);
  assert.equal(p.stdout.listenerCount("end"), 0);
  tick += 1; p.emit("close");
  assert.equal(observer.snapshot().processes[0].close_ms, null);
  observer.observe(child());
  assert.equal(observer.snapshot().processes.length, 1);
});

test("unknown time, pid and missing streams are not inferred as success", () => {
  const observer = createChildLifecycleObserver({ now: () => NaN });
  const p = new EventEmitter(); p.pid = "SECRET_PID";
  observer.observe(p); p.emit("exit");
  assert.equal(observer.snapshot().processes[0].pid, null);
  assert.equal(observer.snapshot().processes[0].exit_ms, null);
  assert.equal(observer.snapshot().processes[0].close_ms, null);
  observer.detach();
});

test("process inventory is bounded, duplicate observations do not consume slots", () => {
  const observer = createChildLifecycleObserver();
  const p = child(); observer.observe(p); observer.observe(p);
  for (let i = 0; i < 20; i++) observer.observe(child());
  assert.equal(observer.snapshot().processes.length, 4);
  assert.equal(observer.snapshot().truncated, true);
  observer.detach();
});

test("snapshots identify the supplied clock origin without confusing it with event offsets", () => {
  let tick = 250.125;
  const observer = createChildLifecycleObserver({ now: () => tick });
  const p = child(); observer.observe(p);
  tick = 300.5; p.emit("spawn");
  const before = observer.snapshot();
  assert.deepEqual(before.clock, { basis: "supplied_monotonic_clock", origin_ms: 250.125 });
  assert.equal(before.processes[0].spawn_ms, 50.375);
  assert.equal(before.clock.origin_ms + before.processes[0].spawn_ms, tick);
  before.clock.origin_ms = 999;
  assert.equal(observer.snapshot().clock.origin_ms, 250.125);
  tick = 301.5; p.emit("exit");
  assert.equal(before.processes[0].exit_ms, null);
  observer.detach();
});

test("an invalid clock origin cannot produce apparently valid lifecycle offsets", () => {
  for (const origin of [NaN, Infinity, -1, "100"]) {
    let tick = origin;
    const observer = createChildLifecycleObserver({ now: () => tick });
    const p = child(); observer.observe(p);
    tick = 200; p.emit("exit");
    assert.equal(observer.snapshot().clock.origin_ms, null);
    assert.equal(observer.snapshot().processes[0].exit_ms, null);
    observer.detach();
  }
  for (const current of [NaN, Infinity, "200", 99, Number.MAX_VALUE]) {
    let tick = 100;
    const observer = createChildLifecycleObserver({ now: () => tick });
    const p = child(); observer.observe(p); tick = current; p.emit("exit");
    assert.equal(observer.snapshot().processes[0].exit_ms, null);
    observer.detach();
  }
});
