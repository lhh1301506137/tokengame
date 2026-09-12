"use strict";
const fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { Writable } = require("node:stream");
const { AppServerFailure } = require("./codex-app-server-client.cjs");

const LIMITS = Object.freeze({ lease_ms: 10000, frame_bytes: 1024 * 1024, output_bytes: 4 * 1024 * 1024, cleanup_ms: 1500 });
const QUEUE_LIMIT = 2 * 1024 * 1024;
const failure = () => new AppServerFailure("app_server_io_error");
const plain = x => x !== null && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype;
const text = x => typeof x === "string" && x.length <= 4096 && !x.includes("\0");
const localPath = x => text(x) && /^[A-Za-z]:[\\/]/u.test(x) && path.win32.isAbsolute(x);

function frame(kind, data = Buffer.alloc(0)) {
  if (![1, 2, 3, 4].includes(kind) || !Buffer.isBuffer(data) || data.length > LIMITS.frame_bytes
    || (kind === 2 ? data.length === 0 : data.length !== 0)) throw failure();
  const result = Buffer.allocUnsafe(5 + data.length);
  result[0] = kind; result.writeUInt32LE(data.length, 1); data.copy(result, 5); return result;
}

function verifyManagedReceipt(r, runId) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const pid = n => count(n) && n > 0;
  if (!plain(r) || r.schema !== "tokengold.managed-host.v1" || r.run_id !== runId || r.passed !== true
    || !plain(r.limits) || Object.keys(r.limits).length !== 4 || !Object.entries(LIMITS).every(([k, v]) => r.limits[k] === v)
    || !["input_end", "stop", "owner_eof"].includes(r.reason) || !pid(r.root_pid)
    || !["assignment_succeeded", "root_membership_confirmed", "resumed", "root_exit_confirmed", "group_empty_confirmed", "handles_closed", "termination_requested"].every(k => r[k] === true)
    || !count(r.root_exit_code) || r.root_exit_code > 0xffffffff
    || !Number.isFinite(r.cleanup_ms) || r.cleanup_ms < 0 || r.cleanup_ms >= LIMITS.cleanup_ms
    || !Number.isFinite(r.elapsed_ms) || r.elapsed_ms < r.cleanup_ms || !count(r.heartbeats)
    || !Array.isArray(r.final_pids) || r.final_pids.length !== 0) return false;
  const members = r.members_at_cleanup, io = r.stdio;
  if (!Array.isArray(members) || members.length > 64 || !members.every(pid) || new Set(members).size !== members.length
    || !plain(io) || !["input_eof", "stdout_eof", "stderr_eof", "pumps_joined"].every(k => io[k] === true)
    || io.failed !== false || ![io.input_bytes, io.stdout_bytes, io.stderr_bytes].every(count)
    || io.stdout_bytes + io.stderr_bytes > LIMITS.output_bytes) return false;
  const names = ["created_suspended", "assigned", "resumed", "cleanup_begin"];
  return Array.isArray(r.events) && r.events.length === 4 && r.events.every((e, i) => e?.name === names[i]
    && Number.isFinite(e.at_ms) && e.at_ms >= 0 && e.at_ms <= r.elapsed_ms && (i === 0 || e.at_ms >= r.events[i - 1].at_ms));
}

function createManagedTransport(config, dependencies = {}) {
  if (!plain(config) || Object.keys(config).some(k => !["supervisor", "executable", "cwd", "proofDirectory", "args", "env"].includes(k))
    || ![config.supervisor, config.executable, config.cwd, config.proofDirectory].every(localPath)
    || !Array.isArray(config.args) || config.args.length > 16 || !config.args.every(text)
    || !plain(config.env) || !Object.entries(config.env).every(([k, v]) => text(k) && k.length > 0 && !k.includes("=") && text(v))
    || !plain(dependencies) || Object.keys(dependencies).some(k => !["spawn", "readReceipt", "setInterval", "clearInterval"].includes(k))
    || Object.values(dependencies).some(v => typeof v !== "function")) throw new AppServerFailure("app_server_invalid_configuration");
  const { supervisor, executable, cwd, proofDirectory } = config;
  const args = [...config.args], env = { ...config.env };
  const spawnRaw = dependencies.spawn ?? spawn;
  const schedule = dependencies.setInterval ?? setInterval, unschedule = dependencies.clearInterval ?? clearInterval;
  const readReceipt = dependencies.readReceipt ?? (() => {
    const name = path.join(proofDirectory, "managed-receipt.json");
    // Read a bounded descriptor, rather than trusting a stat/read path race.
    const fd = fs.openSync(name, "r");
    try {
      const bytes = Buffer.alloc(128 * 1024 + 1);
      let size = 0, n;
      while (size < bytes.length && (n = fs.readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += n;
      if (size === bytes.length) throw failure();
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
    } finally { fs.closeSync(fd); }
  });
  let used = false, active = null;
  return Object.freeze({
    spawn(file, requested, options) {
      if (used || file !== executable || !Array.isArray(requested) || requested.length !== args.length || !args.every((v, i) => v === requested[i])
        || options?.cwd !== cwd || options.shell !== false || options.windowsHide !== true
        || !Array.isArray(options.stdio) || options.stdio.length !== 3 || !options.stdio.every(v => v === "pipe")) throw new AppServerFailure("app_server_invalid_configuration");
      used = true;
      const runId = randomUUID();
      const raw = spawnRaw(supervisor, ["run", runId, executable, cwd, ...args], { cwd: proofDirectory, env: { ...env }, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const child = new EventEmitter();
      // Status is deliberately metadata-only: no stdout/stderr/prompt/config copy.
      const state = { run_id: runId, code: null, signal: null, forced: false, io_failed: false, stop_requested: false,
        input_ended: false, stdout_ended: false, stderr_ended: false, stdout_bytes: 0, stderr_bytes: 0,
        acknowledged: false, reason: null };
      let ended = false, renewal = null, eofTimer = null;
      const stopTimers = () => { if (renewal !== null) unschedule(renewal); renewal = null; clearTimeout(eofTimer); eofTimer = null; };
      const force = () => {
        if (ended) return false;
        state.forced = true; stopTimers();
        try { raw.stdin.destroy(); } catch { /* unconfirmed */ }
        try { return raw.kill("SIGKILL"); } catch { return false; }
      };
      const ioFailure = () => {
        if (state.io_failed || ended) return;
        state.io_failed = true; force();
        // Normalize upstream errors; never emit paths, environment or raw messages.
        child.emit("error", failure());
      };
      const write = (kind, data, callback) => {
        if (ended || state.forced || raw.stdin.destroyed || raw.stdin.writableEnded
          || raw.stdin.writableLength + (data?.length ?? 0) + 5 > QUEUE_LIMIT) {
          callback?.(failure()); ioFailure(); return false;
        }
        try { return raw.stdin.write(frame(kind, data), error => { if (error) ioFailure(); callback?.(error ? failure() : undefined); }); }
        catch { callback?.(failure()); ioFailure(); return false; }
      };
      const requestStop = () => {
        if (ended || state.forced) return false;
        stopTimers();
        if (!state.stop_requested && !raw.stdin.writableEnded && !raw.stdin.destroyed) {
          state.stop_requested = true; write(4); raw.stdin.end();
          // Discard RPC writes that have not reached the control pipe. Their
          // later drain must not send data after STOP or manufacture an I/O fault.
          if (!input.destroyed) input.destroy();
        }
        return true;
      };
      const input = new Writable({
        highWaterMark: 64 * 1024,
        write(data, encoding, callback) { write(2, data, callback); },
        final(callback) {
          if (ended || state.stop_requested || state.forced) { callback(); return; }
          stopTimers(); state.input_ended = true; write(3, undefined, callback);
          // Keep the control pipe briefly open so an in-flight cancel can
          // override EOF grace. This timer is inside the caller's 2s budget.
          eofTimer = setTimeout(() => { eofTimer = null; if (!raw.stdin.destroyed && !raw.stdin.writableEnded) raw.stdin.end(); }, 300);
          eofTimer.unref?.();
        },
        destroy(error, callback) {
          if (!state.input_ended || error) requestStop();
          callback(error);
        },
      });
      const inputWrite = input.write.bind(input);
      input.write = (data, encoding, callback) => {
        const size = typeof data === "string" ? Buffer.byteLength(data, typeof encoding === "string" ? encoding : "utf8") : data?.byteLength;
        if (!Number.isSafeInteger(size) || size < 1 || size > LIMITS.frame_bytes || input.writableLength + size > QUEUE_LIMIT) {
          const notify = typeof encoding === "function" ? encoding : callback;
          if (typeof notify === "function") process.nextTick(notify, failure());
          ioFailure(); return false;
        }
        return inputWrite(data, encoding, callback);
      };
      Object.assign(child, { stdin: input, stdout: raw.stdout, stderr: raw.stderr, pid: raw.pid });
      child.kill = signal => signal === undefined || signal === "SIGTERM" ? requestStop() : force();
      // Internal listener prevents an unhandled error before the caller attaches.
      child.on("error", () => {}); input.on("error", ioFailure); raw.stdin.on("error", ioFailure);
      for (const name of ["stdout", "stderr"]) {
        raw[name].on("data", chunk => {
          state[`${name}_bytes`] += Buffer.byteLength(chunk);
          if (state.stdout_bytes + state.stderr_bytes > LIMITS.output_bytes) ioFailure();
        });
        raw[name].once("end", () => { state[`${name}_ended`] = true; });
        raw[name].on("error", ioFailure);
      }
      raw.once("error", ioFailure);
      raw.once("exit", (code, signal) => child.emit("exit", code, signal));
      const done = new Promise(resolve => raw.once("close", (code, signal) => {
        ended = true; stopTimers(); Object.assign(state, { code, signal });
        try {
          const receipt = readReceipt();
          state.acknowledged = !state.forced && !state.io_failed && code === 0 && signal === null
            && state.stdout_ended && state.stderr_ended && verifyManagedReceipt(receipt, runId)
            && (!state.stop_requested || receipt.reason === "stop")
            && receipt.stdio.stdout_bytes === state.stdout_bytes && receipt.stdio.stderr_bytes === state.stderr_bytes;
          if (state.acknowledged) state.reason = receipt.reason;
        } catch { /* no proof means no close ACK */ }
        if (state.acknowledged) child.emit("close", code, signal);
        else child.emit("error", failure());
        resolve(Object.freeze({ ...state }));
      }));
      active = Object.freeze({ child, done, status: () => Object.freeze({ ...state }) });
      renewal = schedule(() => write(1), 2000); renewal.unref?.();
      write(1);
      return child;
    },
    get active() { return active; },
  });
}
module.exports = { LIMITS, QUEUE_LIMIT, frame, verifyManagedReceipt, createManagedTransport };
