"use strict";

// Diagnostics only. No payload listeners, process control, timers or I/O.
// An observed exit is not a cleanup receipt. Snapshots never update in place.
const { performance } = require("node:perf_hooks");
const MAX_PROCESSES = 4;

function createChildLifecycleObserver({ now = () => performance.now() } = {}) {
  const began = now();
  const validOrigin = Number.isFinite(began) && began >= 0;
  const entries = [], removers = [], seen = new WeakSet();
  let truncated = false, detached = false;
  function elapsed() {
    const current = now();
    if (!validOrigin || !Number.isFinite(current)) return null;
    const value = current - began;
    const rounded = Math.round(value * 1000) / 1000;
    return Number.isFinite(rounded) && rounded >= 0 ? rounded : null;
  }
  function observe(child) {
    if (detached || seen.has(child)) return child;
    seen.add(child);
    if (entries.length >= MAX_PROCESSES) { truncated = true; return child; }
    const entry = { pid: Number.isSafeInteger(child.pid) && child.pid > 0 ? child.pid : null,
      spawn_ms: null, exit_ms: null, close_ms: null,
      stdin_close_ms: null, stdout_end_ms: null, stdout_close_ms: null,
      stderr_end_ms: null, stderr_close_ms: null };
    entries.push(entry);
    const bind = (source, event, key) => {
      if (!source || typeof source.once !== "function" || typeof source.off !== "function") return;
      const handler = () => { entry[key] = elapsed(); };
      source.once(event, handler);
      removers.push(() => source.off(event, handler));
    };
    bind(child, "spawn", "spawn_ms");
    bind(child, "exit", "exit_ms");
    bind(child, "close", "close_ms");
    bind(child.stdin, "close", "stdin_close_ms");
    for (const name of ["stdout", "stderr"]) {
      bind(child[name], "end", `${name}_end_ms`);
      bind(child[name], "close", `${name}_close_ms`);
    }
    return child;
  }
  function snapshot() {
    return { schema: "tokengold.child-lifecycle.v1", truncated, detached,
      // Offsets are relative to observer creation, not the caller's run start.
      // Only callers sharing this exact clock may align origin + event offset.
      clock: { basis: "supplied_monotonic_clock", origin_ms: validOrigin ? began : null },
      processes: entries.map((entry) => ({ ...entry })) };
  }
  function detach() {
    if (detached) return;
    detached = true;
    for (const remove of removers) remove();
    removers.length = 0;
  }
  return { observe, snapshot, detach };
}

module.exports = { createChildLifecycleObserver };
