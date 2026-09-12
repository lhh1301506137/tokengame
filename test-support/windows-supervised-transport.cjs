"use strict";
// Candidate seam only, not a product launcher or authorization to run a host.
const fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { SOURCE_POLICY_APP_SERVER_ARGS } = require("../src/host/codex-app-server-client.cjs");
const { wrapSyntheticSupervisor, sendStop } = require("./windows-app-server-probe.cjs");
const PROFILES = Object.freeze({
  synthetic: Object.freeze({ input_bytes: 16384, output_bytes: 16384, lifetime_ms: 10000 }),
  isolation: Object.freeze({ input_bytes: 65536, output_bytes: 4 * 1024 * 1024, lifetime_ms: 20000 })
});

function verifySupervisedReceipt(r, runId, profile = "synthetic") {
  if (typeof profile !== "string" || !Object.hasOwn(PROFILES, profile)) return false;
  const limits = PROFILES[profile];
  const pid = n => Number.isSafeInteger(n) && n > 0;
  if (!r || r.schema !== "tokengold.supervised-host.v2" || r.run_id !== runId || r.profile !== profile
    || !r.limits || Object.keys(r.limits).length !== 3 || !Object.entries(limits).every(([k, v]) => r.limits[k] === v)
    || r.passed !== true || r.error !== null || !pid(r.root_pid)
    || r.assignment_succeeded !== true || r.root_membership_confirmed !== true || r.resumed !== true
    || r.root_exit_confirmed !== true || !Number.isInteger(r.root_exit_code) || r.root_exit_code < 0 || r.root_exit_code > 0xffffffff
    || r.group_empty_confirmed !== true || r.handles_closed !== true || r.termination_requested !== true
    || !Number.isFinite(r.cleanup_ms) || r.cleanup_ms < 0 || r.cleanup_ms >= 2000
    || !Array.isArray(r.final_pids) || r.final_pids.length !== 0) return false;
  const members = r.members_at_cleanup, io = r.stdio, events = r.events;
  if (!Array.isArray(members) || members.length > 64 || !members.every(pid) || new Set(members).size !== members.length
    || typeof r.stop_received !== "boolean" || r.reason !== (r.stop_received ? "stop" : "input_completed")
    || !io || io.input_eof !== true || io.stdout_eof !== true || io.stderr_eof !== true || io.pumps_joined !== true
    || !Array.isArray(io.errors) || io.errors.length !== 0
    || !Number.isSafeInteger(io.input_bytes) || io.input_bytes < 0 || io.input_bytes > limits.input_bytes
    || ![io.stdout_bytes, io.stderr_bytes].every(n => Number.isSafeInteger(n) && n >= 0 && n <= limits.output_bytes)
    || !Array.isArray(events)) return false;
  const names = ["created_suspended", "assigned", "resumed", "cleanup_begin"];
  return events.length === names.length && events.every((e, i) => e?.name === names[i]
    && Number.isFinite(e.at_ms) && e.at_ms >= 0 && (i === 0 || e.at_ms >= events[i - 1].at_ms));
}

function mayAcknowledgeSupervisedClose(state, runId, profile = "synthetic") {
  return state.code === 0 && state.signal === null && state.stdoutEnded === true && state.stderrEnded === true
    && verifySupervisedReceipt(state.receipt, runId, profile)
    && (!state.stop_requested || state.receipt.stop_received === true)
    && Buffer.byteLength(state.stdout) === state.receipt.stdio.stdout_bytes
    && Buffer.byteLength(state.stderr) === state.receipt.stdio.stderr_bytes;
}

function createSupervisedTransport(config, dependencies = {}) {
  // This configuration is supplied by trusted local test code, never by the
  // model/browser. It is frozen before the client's spawn request is received.
  const { supervisor, executable, cwd, proofDirectory } = config;
  const profile = config.profile ?? "synthetic";
  const validText = s => typeof s === "string" && s.length <= 4096 && !s.includes("\0");
  if (typeof profile !== "string" || !Object.hasOwn(PROFILES, profile) || ![supervisor, executable, cwd, proofDirectory].every(s => validText(s) && /^[A-Za-z]:[\\/]/u.test(s) && path.win32.isAbsolute(s))
    || !Array.isArray(config.args) || config.args.length > 16 || !config.args.every(validText)
    || !config.env || Object.getPrototypeOf(config.env) !== Object.prototype
    || !Object.entries(config.env).every(([k, v]) => validText(k) && k.length > 0 && !k.includes("=") && validText(v))) throw Error("supervised_config_invalid");
  const args = [...config.args], env = { ...config.env };
  const spawnRaw = dependencies.spawn ?? spawn;
  const read = dependencies.readReceipt ?? (() => {
    const file = path.join(proofDirectory, "supervised-receipt.json");
    if (fs.statSync(file).size > 128 * 1024) throw Error("supervised_receipt_overflow");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  });
  let active = null, used = false;
  const report = {};
  return {
    spawn(file, requested, options) {
      if (used || file !== executable || !Array.isArray(requested) || requested.length !== args.length || !args.every((a, i) => a === requested[i])
        || options?.cwd !== cwd || options.shell !== false || options.windowsHide !== true
        || !Array.isArray(options.stdio) || options.stdio.length !== 3 || !options.stdio.every(x => x === "pipe")) throw Error("supervised_spawn_not_allowed");
      used = true;
      const runId = randomUUID();
      const raw = spawnRaw(supervisor, ["run", runId, profile, executable, cwd, ...args], { cwd: proofDirectory, env: { ...env }, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      active = wrapSyntheticSupervisor(raw, runId, read,
        () => sendStop(supervisor, runId, proofDirectory, { ...env }, report, spawnRaw),
        (state, id) => mayAcknowledgeSupervisedClose(state, id, profile), PROFILES[profile].output_bytes);
      return active.child;
    },
    get active() { return active; },
    report
  };
}
// Trusted isolation-runner adapter only. It does not infer authorization,
// create configuration or change product defaults. Transport checks cwd/env.
function createStrictAppServerSpawn(transport, executable) {
  return (file, args, options) => {
    const allowed = [["app-server", "--stdio"], SOURCE_POLICY_APP_SERVER_ARGS];
    if (file !== executable || !Array.isArray(args)
      || !allowed.some(expected => args.length === expected.length && expected.every((a, i) => a === args[i]))) throw Error("supervised_client_args_invalid");
    return transport.spawn(file, [...args, "--strict-config"], options);
  };
}
module.exports = { PROFILES, verifySupervisedReceipt, mayAcknowledgeSupervisedClose, createSupervisedTransport, createStrictAppServerSpawn };
