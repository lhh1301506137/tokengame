"use strict";

// Strict, bounded transport for the Codex App Server JSONL protocol.
// Constructing this client performs no I/O. The current product path still uses
// the queue/MCP compatibility route; callers must explicitly call start().
const path = require("node:path");
const { spawn } = require("node:child_process");
const { TextDecoder } = require("node:util");
const { createHash } = require("node:crypto");
const { UUID } = require("../shared/agent-protocol.cjs");
const { createDesktopSessionRelay, TOOL_SERVER } = require("./codex-desktop-session.cjs");

const { AI_TURN_OUTPUT_SCHEMA, DRIVER_LIMITS, parseDecision, sessionTestMessage } = require("./game-ai-contract.cjs");
const LIMITS = Object.freeze({
  requestTimeoutMs: 25_000,
  turnTimeoutMs: 25_000,
  sessionTestTimeoutMs: DRIVER_LIMITS.codexSessionTestMs,
  cleanupTimeoutMs: 2_000,
  maxLineBytes: 1024 * 1024,
  maxOutputBytes: 4 * 1024 * 1024,
});
const PASSIVE_ITEM_TYPES = new Set(["userMessage", "agentMessage", "reasoning", "plan", "contextCompaction"]);
// Thread-local config overrides, grounded in the 0.153.4 config schema/source.
// Do not use features.tool_search: that compatibility flag is a no-op.
// These restrictions do not prove execution isolation or remove every tool.
const GAME_TOOL_RESTRICTIONS = Object.freeze({
  web_search: "disabled",
  "tools.experimental_request_user_input.enabled": false,
  "orchestrator.skills.enabled": false,
  "orchestrator.mcp.enabled": false,
  "agents.enabled": false,
  "features.multi_agent_v2": false,
  // Persistent game tasks must not inherit goal mutation/auto-continuation.
  "features.goals": false,
});
// Plugin startup work precedes thread/start. Disabling remote_plugin alone can
// fall back to local marketplace sync; close the parent gate too, at process
// startup. This explicit candidate is not a claim of installed-host isolation.
const SOURCE_POLICY_APP_SERVER_ARGS = Object.freeze([
  "app-server", "--stdio", "-c", "features.plugins=false", "-c", "features.remote_plugin=false",
]);

class AppServerFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) { throw new AppServerFailure(code); }
function record(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function absolute(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 32_768
    && path.isAbsolute(value) && !/[\0\r\n]/.test(value)
    && (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(value))
    && !/^[\\/]{2}/.test(value);
}
function shortText(value, upper) {
  return typeof value === "string" && value.length > 0 && value.length <= upper && !value.includes("\0");
}

function sourceText(value, upper = 256) {
  return shortText(value, upper) && !/[\x00-\x1f\x7f-\x9f]/.test(value);
}

function checkSourceDeadline(deadline) {
  if (performance.now() >= deadline) fail("app_server_request_timeout");
}

function extensionConfigSnapshot(result) {
  // The host omits layers when includeLayers=false (serde skips None).
  // Still reject raw layer data: this read deliberately did not request it.
  if (!record(result) || !record(result.config) || !record(result.origins)
    || (result.layers !== undefined && result.layers !== null)) {
    fail("app_server_source_snapshot_invalid");
  }
  const projectMap = (key) => {
    const entries = Object.hasOwn(result.config, key) ? result.config[key] : {};
    if (!record(entries) || Object.keys(entries).length > 256) fail("app_server_source_snapshot_invalid");
    return Object.entries(entries).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, item]) => {
      if (!sourceText(name) || !record(item) || (item.enabled !== undefined && typeof item.enabled !== "boolean")) {
        fail("app_server_source_snapshot_invalid");
      }
      // No command, URL, auth, environment, plugin body, or effective-default guess.
      return Object.freeze({ name, enabled: item.enabled ?? null });
    });
  };
  const origins = Object.entries(result.origins).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (origins.length > 1024) fail("app_server_source_snapshot_invalid");
  const versions = origins.map(([key, item]) => {
    if (!sourceText(key, 1024) || !record(item) || !sourceText(item.version, 1024)
      || !record(item.name) || !sourceText(item.name.type, 128) || Object.keys(item.name).length > 16) {
      fail("app_server_source_snapshot_invalid");
    }
    const source = Object.entries(item.name).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    if (source.some(([name, value]) => !sourceText(name, 128) || !(value === null || sourceText(value, 32768)))) {
      fail("app_server_source_snapshot_invalid");
    }
    return [key, item.version, source];
  });
  const mcpServers = Object.freeze(projectMap("mcp_servers"));
  const configuredPlugins = Object.freeze(projectMap("plugins"));
  // The version material may contain private paths: compare it only inside this
  // call, never export/persist/hash it into a player-visible status or prompt.
  return { mcpServers, configuredPlugins, comparison: JSON.stringify([mcpServers, configuredPlugins, versions]) };
}

function extensionSkillSnapshot(result, cwd) {
  if (!record(result) || !Array.isArray(result.data) || result.data.length !== 1) fail("app_server_source_snapshot_invalid");
  const entry = result.data[0];
  const normalized = value => process.platform === "win32" ? path.normalize(value).toLowerCase() : path.normalize(value);
  if (!record(entry) || !absolute(entry.cwd) || normalized(entry.cwd) !== normalized(cwd)
    || !Array.isArray(entry.skills) || entry.skills.length > 1024 || !Array.isArray(entry.errors)) {
    fail("app_server_source_snapshot_invalid");
  }
  if (entry.errors.length !== 0) fail("app_server_sources_incomplete");
  const seen = new Set();
  const paths = [];
  const skills = entry.skills.map(item => {
    if (!record(item) || !sourceText(item.name) || !sourceText(item.scope, 64) || !absolute(item.path)
      || typeof item.enabled !== "boolean" || !(item.pluginId === null || sourceText(item.pluginId))) {
      fail("app_server_source_snapshot_invalid");
    }
    const key = normalized(item.path);
    if (seen.has(key)) fail("app_server_source_snapshot_invalid");
    seen.add(key);
    paths.push(path.normalize(item.path));
    // Deliberately omit descriptions, paths, dependencies, and plugin identifiers.
    return Object.freeze({ name: item.name, scope: item.scope, enabled: item.enabled, plugin_owned: item.pluginId !== null });
  });
  return { skills: Object.freeze(skills), paths };
}

function localSourceConfigSnapshot(result) {
  const snapshot = extensionConfigSnapshot(result);
  const value = result.config;
  // Installed-plugin metadata is not evidence of active plugin execution.
  // Keep the mandatory process-gate acknowledgements below and disable every
  // configured plugin in the task; discovered plugin-owned skills still fail.
  for (const key of ["apps", "hooks"]) {
    if (value[key] === undefined || value[key] === null) continue;
    if (!record(value[key])) fail("app_server_source_snapshot_invalid");
    if (Object.keys(value[key]).length !== 0) fail("app_server_source_policy_unsupported");
  }
  if (value.features !== undefined && value.features !== null) {
    if (!record(value.features)) fail("app_server_source_snapshot_invalid");
    for (const key of ["apps", "connectors", "plugins", "hooks", "codex_hooks", "plugin_hooks", "remote_plugin"]) {
      if (value.features[key] !== undefined && value.features[key] !== false) fail("app_server_source_policy_unsupported");
    }
  }
  // Serialized raw features need not contain effective defaults. Both plugin
  // gates default to enabled in the pinned source: omission is not false.
  if (value.features?.plugins !== false || value.features?.remote_plugin !== false) {
    fail("app_server_source_policy_unsupported");
  }
  // ConfigToml serializes an unconfigured Option<SkillsConfig> as null.
  // This only normalizes the top-level option, not malformed nested fields.
  const skills = value.skills === undefined || value.skills === null ? {} : value.skills;
  if (!record(skills)) fail("app_server_source_snapshot_invalid");
  if ((skills.include_instructions !== undefined && typeof skills.include_instructions !== "boolean")
    || (skills.max_context_tokens !== undefined && (!Number.isSafeInteger(skills.max_context_tokens) || skills.max_context_tokens < 1))) {
    fail("app_server_source_snapshot_invalid");
  }
  if (Object.keys(skills).some(key => !["config", "bundled", "include_instructions", "max_context_tokens"].includes(key))) {
    fail("app_server_source_policy_unsupported");
  }
  if (skills.bundled !== undefined && (!record(skills.bundled)
    || Object.keys(skills.bundled).some(key => key !== "enabled")
    || (skills.bundled.enabled !== undefined && typeof skills.bundled.enabled !== "boolean"))) {
    fail("app_server_source_policy_unsupported");
  }
  const configuredRules = skills.config === undefined ? [] : skills.config;
  if (!Array.isArray(configuredRules) || configuredRules.length > 1024) fail("app_server_source_snapshot_invalid");
  const rules = configuredRules.map(item => {
    if (!record(item) || Object.keys(item).some(key => !["name", "path", "enabled"].includes(key))
      || typeof item.enabled !== "boolean" || Object.hasOwn(item, "name") === Object.hasOwn(item, "path")
      || (Object.hasOwn(item, "path") ? !absolute(item.path) : !sourceText(item.name))) {
      fail("app_server_source_policy_unsupported");
    }
    return Object.hasOwn(item, "path")
      ? { path: path.normalize(item.path), enabled: item.enabled } : { name: item.name, enabled: item.enabled };
  });
  return { ...snapshot, rules, comparison: JSON.stringify([snapshot.comparison, rules]) };
}

function localSourceOverrides(configSnapshot, skillSnapshot) {
  if (skillSnapshot.skills.some(item => item.plugin_owned || !["user", "repo", "system", "admin"].includes(item.scope))) {
    fail("app_server_source_policy_unsupported");
  }
  const rules = new Map();
  for (const item of [...configSnapshot.rules, ...skillSnapshot.paths.map(value => ({ path: value }))]) {
    const selector = Object.hasOwn(item, "path") ? "path" : "name";
    const key = selector === "path" && process.platform === "win32" ? item.path.toLowerCase() : item[selector];
    rules.set(`${selector}:${key}`, Object.freeze({ [selector]: item[selector], enabled: false }));
  }
  return Object.freeze({
    "features.plugins": false,
    "features.remote_plugin": false,
    "skills.include_instructions": false,
    "skills.bundled.enabled": false,
    "skills.config": Object.freeze([...rules.values()]),
    ...(configSnapshot.configuredPlugins.length === 0 ? {} : {
      plugins: Object.freeze(Object.fromEntries(configSnapshot.configuredPlugins.map(item => [item.name, Object.freeze({ enabled: false })]))),
    }),
    // Only this fixed root is a dotted-path override. Names are literal table
    // keys, including dots, quotes and __proto__; never interpolate them.
    mcp_servers: Object.freeze(Object.fromEntries(configSnapshot.mcpServers.map(item => [item.name, Object.freeze({ enabled: false })]))),
  });
}

function configured(options, dependencies) {
  if (!record(options) || !record(dependencies)
    || Object.keys(options).some((key) => !["codexExecutable", "cwd", "configCwd", "sourcePolicy", "sourceThreadId", "adoptedThreadId", "desktopRelay", ...Object.keys(LIMITS)].includes(key))
    || Object.keys(dependencies).some((key) => key !== "spawn")
    || !absolute(options.codexExecutable) || !absolute(options.cwd)
    || [options.sourceThreadId, options.adoptedThreadId].some(id => id !== undefined && (typeof id !== "string" || !UUID.test(id)))
    || (options.sourceThreadId && options.adoptedThreadId)
    || !(options.sourcePolicy === undefined || options.sourcePolicy === "disable_local_candidate")
    || (options.adoptedThreadId && options.sourcePolicy !== "disable_local_candidate")
    || (options.desktopRelay !== undefined && (!record(options.desktopRelay) || !options.adoptedThreadId
      || typeof options.desktopRelay.callerId !== "string" || !UUID.test(options.desktopRelay.callerId)
      || options.desktopRelay.callerId.toLowerCase() === options.adoptedThreadId.toLowerCase()
      || !record(options.desktopRelay.server)))
    || !(options.configCwd === undefined || absolute(options.configCwd))) fail("app_server_invalid_configuration");
  const out = {
    codexExecutable: options.codexExecutable,
    cwd: options.cwd,
    configCwd: options.configCwd ?? options.cwd,
    sourcePolicy: options.sourcePolicy,
    sourceThreadId: options.sourceThreadId?.toLowerCase(),
    adoptedThreadId: options.adoptedThreadId?.toLowerCase(),
    desktopRelay: options.desktopRelay,
  };
  for (const [key, upper] of Object.entries(LIMITS)) {
    const value = options[key] ?? upper;
    if (!Number.isSafeInteger(value) || value < 1 || value > upper) fail("app_server_invalid_configuration");
    out[key] = value;
  }
  const spawnImpl = dependencies.spawn ?? spawn;
  if (typeof spawnImpl !== "function") fail("app_server_invalid_configuration");
  return { config: Object.freeze(out), spawnImpl };
}

function runtimeThread(result) {
  if (!record(result) || !record(result.thread) || !shortText(result.thread.id, 256)
    || !shortText(result.model, 256) || !shortText(result.modelProvider, 256)
    || !(result.reasoningEffort === null || result.reasoningEffort === undefined
      || shortText(result.reasoningEffort, 64))) fail("app_server_thread_response_invalid");
  return Object.freeze({
    thread_id: result.thread.id,
    model: result.model,
    model_provider: result.modelProvider,
    reasoning_effort: result.reasoningEffort ?? "unknown",
  });
}

function validInitializeResponse(result) {
  return record(result)
    && absolute(result.codexHome)
    && shortText(result.platformFamily, 64)
    && shortText(result.platformOs, 64)
    && shortText(result.userAgent, 512);
}

function structuredOutput(text) {
  const decision = parseDecision(text);
  if (!decision) fail("app_server_output_invalid");
  return decision;
}

function createCodexAppServerClient(options, dependencies = {}) {
  const { config, spawnImpl } = configured(options, dependencies);
  let child = null;
  let started = false;
  let closing = false;
  let closed = false;
  let toolActivityDetected = false;
  let startPromise = null;
  let inspectionPromise = null;
  let skillSourceEpoch = 0;
  let lastSkillSignal = null, lastSkillListAt = null, sourceChange = null;
  // An idle desktop thread may still have an active writer. Keep the first
  // observed status separate from the direct resume result and relay route.
  const adoption = config.adoptedThreadId ? {
    first_status: null, direct_resume: "not_attempted", relay: config.desktopRelay ? "available" : "unavailable",
  } : null;
  let sourcePolicyBusy = false;
  const preparedSourceTasks = new Map();
  const boundGameModels = new Map();
  let lastSessionModel;
  let sourceSessionTitle = null;
  let closePromise = null;
  let nextId = 1;
  let stdoutBuffer = Buffer.alloc(0);
  let outputBytes = 0;
  // Count wire bytes once per complete frame, including CRLF. Partial or
  // rejected frames remain in the total even if they cannot be classified.
  const buckets = { config_read: 0, skills_list: 0, thread_resume: 0, turn_start: 0,
    other_responses: 0, notifications: 0, stderr: 0 };
  let processEndedResolve;
  const processEnded = new Promise((resolve) => { processEndedResolve = resolve; });
  const pending = new Map();
  const turnWaiters = new Map();
  const turnItems = new Map();
  const earlyTerminals = new Map();
  const abandonedTurns = new Set();
  const terminalTurns = new Set();
  const probeThreads = new Set();
  // A completed turn or unsubscribe ACK is not proof that all host activity
  // has ended. Keep guarding every task this transport has actually used.
  const guardedThreads = new Set();
  const activeTurnThreads = new Map();
  const decoder = new TextDecoder("utf-8", { fatal: true });

  // Local diagnostics only. Never copy RPC arguments, paths, names, content,
  // fingerprints or the host's free-form error into a report.
  function localDiagnostics() {
    return Object.freeze({
      output_bytes: outputBytes, output_limit_bytes: config.maxOutputBytes,
      bytes: Object.freeze({ ...buckets, unclassified: outputBytes - Object.values(buckets).reduce((a, b) => a + b, 0) }),
      skill_notifications: skillSourceEpoch, last_skill_signal: lastSkillSignal,
      last_skills_list_ms: lastSkillListAt, source_change: sourceChange,
      ...(adoption && { adoption: Object.freeze({ ...adoption }) }),
    });
  }

  function sourceChanged(phase, epoch, comparisonChanged = null) {
    sourceChange = Object.freeze({ phase, skill_notifications: skillSourceEpoch - epoch,
      comparison_changed: comparisonChanged, terminal_received: phase === "terminal" });
    fail("app_server_sources_changed");
  }

  function requireAvailable() {
    if (toolActivityDetected) fail("app_server_tool_activity_detected");
    if (closed || closing) fail("app_server_unavailable");
  }

  async function sourcePolicyOperation(action) {
    if (!config.sourcePolicy) return action();
    if (sourcePolicyBusy) fail("app_server_source_policy_busy");
    sourcePolicyBusy = true;
    try { return await action(); } finally { sourcePolicyBusy = false; }
  }

  function rememberSourcePolicy(threadId, source) {
    if (!source) return;
    if (source.epoch !== skillSourceEpoch) sourceChanged("prepare", source.epoch);
    preparedSourceTasks.set(threadId, Object.freeze({ fingerprint: source.fingerprint, epoch: source.epoch }));
  }

  function rememberTurn(set, turnId) {
    set.add(turnId);
    if (set.size > 256) set.delete(set.values().next().value);
  }

  function discardTurn(turnId, abandoned = false) {
    if (!shortText(turnId, 256)) return;
    turnItems.delete(turnId);
    earlyTerminals.delete(turnId);
    if (abandoned) rememberTurn(abandonedTurns, turnId);
  }

  function rejectAll(code) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.signal?.removeEventListener("abort", entry.onAbort);
      entry.reject(new AppServerFailure(code));
    }
    pending.clear();
    for (const entry of turnWaiters.values()) {
      clearTimeout(entry.timer);
      entry.signal?.removeEventListener("abort", entry.onAbort);
      entry.reject(new AppServerFailure(code));
    }
    turnWaiters.clear();
    turnItems.clear();
    earlyTerminals.clear();
  }

  function terminate() {
    if (child === null) return;
    try { child.stdin.destroy(); } catch { /* close() reports the final state. */ }
    try { child.kill(); } catch { /* close() may still force stream cleanup. */ }
  }

  function fatal(code) {
    // An idle EOF drain is not a safety exemption. A tool event, unexpected
    // request or protocol failure during that grace must terminate now; the
    // existing close() promise still owns its original cleanup deadline.
    if (closed) return;
    closed = true;
    rejectAll(code);
    terminate();
  }

  function countOutput(chunk) {
    outputBytes += Buffer.byteLength(chunk);
    if (outputBytes > config.maxOutputBytes) {
      fatal("app_server_output_limit");
      return false;
    }
    return true;
  }

  function rememberItem(params) {
    if (!record(params) || !shortText(params.threadId, 256) || !shortText(params.turnId, 256)
      || !record(params.item)) return;
    if (abandonedTurns.has(params.turnId) || terminalTurns.has(params.turnId)) return;
    const item = params.item;
    if (item.type !== "agentMessage" || !shortText(item.id, 256) || !shortText(item.text, 16 * 1024)
      || ![undefined, null, "commentary", "final_answer"].includes(item.phase)) return;
    let items = turnItems.get(params.turnId);
    if (items === undefined) {
      if (turnItems.size >= 32) turnItems.delete(turnItems.keys().next().value);
      items = new Map();
      turnItems.set(params.turnId, items);
    }
    items.set(`${params.threadId}:${item.id}`, {
      id: item.id, threadId: params.threadId, text: item.text, phase: item.phase ?? null,
    });
  }

  function completeTurn(params) {
    if (!record(params) || !shortText(params.threadId, 256) || !record(params.turn)
      || !shortText(params.turn.id, 256) || !shortText(params.turn.status, 64)) return;
    const terminal = { threadId: params.threadId, turn: params.turn };
    if (abandonedTurns.has(params.turn.id)) {
      discardTurn(params.turn.id);
      return;
    }
    rememberTurn(terminalTurns, params.turn.id);
    const waiter = turnWaiters.get(params.turn.id);
    if (waiter === undefined) {
      if (earlyTerminals.size >= 32) earlyTerminals.delete(earlyTerminals.keys().next().value);
      earlyTerminals.set(params.turn.id, terminal);
      return;
    }
    turnWaiters.delete(params.turn.id);
    clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener("abort", waiter.onAbort);
    waiter.resolve(terminal);
  }

  function guardItems(threadId, items) {
    if (!guardedThreads.has(threadId) || !Array.isArray(items)) return;
    if (items.some((item) => !record(item) || !PASSIVE_ITEM_TYPES.has(item.type))) {
      // This is result rejection, not a pre-execution sandbox. Do not retain
      // tool arguments or let a valid final answer conceal reported activity.
      toolActivityDetected = true;
      fatal("app_server_tool_activity_detected");
    }
  }

  function notification(message) {
    if (message.method === "skills/changed") {
      skillSourceEpoch++;
      const cwd = message.params?.cwd;
      lastSkillSignal = Object.freeze({ at_ms: Date.now(),
        cwd_exact: typeof cwd === "string" && cwd.length ? cwd === config.cwd : null,
        skills_list_pending: [...pending.values()].some(entry => entry.method === "skills/list") });
    }
    const params = message.params;
    if (record(params)) {
      if (["item/started", "item/completed"].includes(message.method)) {
        guardItems(params.threadId, [params.item]);
      } else if (message.method === "turn/completed") {
        guardItems(params.threadId, params.turn?.items);
      }
    }
    if (toolActivityDetected) return;
    if (message.method === "item/completed") rememberItem(message.params);
    else if (message.method === "turn/completed") completeTurn(message.params);
    // Unknown notifications are forward-compatible and intentionally ignored.
  }

  function response(message, bytes) {
    if (!(Number.isSafeInteger(message.id) && message.id > 0)) {
      fatal("app_server_protocol_invalid");
      return;
    }
    const entry = pending.get(message.id);
    if (entry === undefined) {
      fatal("app_server_unknown_response_id");
      return;
    }
    if (entry.method === "skills/list") {
      buckets.skills_list += bytes;
      lastSkillListAt = Date.now();
    } else if (entry.method === "config/read") buckets.config_read += bytes;
    else if (entry.method === "thread/resume") buckets.thread_resume += bytes;
    else if (entry.method === "turn/start") buckets.turn_start += bytes;
    else buckets.other_responses += bytes;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener("abort", entry.onAbort);
    const hasResult = Object.prototype.hasOwnProperty.call(message, "result");
    const hasError = Object.prototype.hasOwnProperty.call(message, "error");
    if (hasResult === hasError || (hasError && !record(message.error))) {
      entry.reject(new AppServerFailure("app_server_protocol_invalid"));
      fatal("app_server_protocol_invalid");
    } else if (hasError) {
      const writerBusy = entry.resumedThreadId && message.error.code === -32600
        && message.error.message === `thread ${entry.resumedThreadId} already has an active writer`;
      if (adoption && entry.resumedThreadId === config.adoptedThreadId) {
        adoption.direct_resume = writerBusy ? "writer_busy" : "rejected";
      }
      entry.reject(new AppServerFailure(writerBusy ? "app_server_thread_writer_busy" : "app_server_request_rejected"));
    } else entry.resolve(message.result);
  }

  function consumeLine(line, bytes) {
    if (line.length === 0 || line.length > config.maxLineBytes) return fatal("app_server_protocol_invalid");
    let text;
    try { text = decoder.decode(line); } catch { return fatal("app_server_protocol_invalid"); }
    let message;
    try { message = JSON.parse(text); } catch { return fatal("app_server_protocol_invalid"); }
    if (!record(message)) return fatal("app_server_protocol_invalid");
    if (Object.prototype.hasOwnProperty.call(message, "id") && typeof message.method === "string") {
      // TokenGold's game task never accepts interactive server requests. It is
      // started read-only with approvalPolicy=never, so receiving one is a
      // capability mismatch, not a prompt to surface or auto-approve.
      return fatal("app_server_unexpected_server_request");
    }
    if (Object.prototype.hasOwnProperty.call(message, "id")) return response(message, bytes);
    if (typeof message.method === "string") {
      buckets.notifications += bytes;
      return notification(message);
    }
    return fatal("app_server_protocol_invalid");
  }

  function stdout(chunk) {
    if (closed || !countOutput(chunk)) return;
    stdoutBuffer = Buffer.concat([stdoutBuffer, Buffer.from(chunk)]);
    let newline;
    while ((newline = stdoutBuffer.indexOf(0x0a)) !== -1) {
      let line = stdoutBuffer.subarray(0, newline);
      stdoutBuffer = stdoutBuffer.subarray(newline + 1);
      if (line.at(-1) === 0x0d) line = line.subarray(0, -1);
      consumeLine(line, newline + 1);
      if (closed) return;
    }
    if (stdoutBuffer.length > config.maxLineBytes) fatal("app_server_line_limit");
  }

  function send(message) {
    if (child === null || closed || closing || child.stdin.destroyed) fail("app_server_unavailable");
    let line;
    try { line = `${JSON.stringify(message)}\n`; } catch { fail("app_server_invalid_request"); }
    if (Buffer.byteLength(line) > config.maxLineBytes) fail("app_server_request_too_large");
    try { child.stdin.write(line); } catch { fatal("app_server_io_error"); fail("app_server_io_error"); }
  }

  function request(method, params, requestOptions = {}) {
    if (!shortText(method, 128) || !record(params)) return Promise.reject(new AppServerFailure("app_server_invalid_request"));
    const timeoutMs = requestOptions.timeoutMs ?? config.requestTimeoutMs;
    const signal = requestOptions.signal;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > config.requestTimeoutMs
      || (signal !== undefined && !(signal instanceof AbortSignal))) {
      return Promise.reject(new AppServerFailure("app_server_invalid_request"));
    }
    if (signal?.aborted) return Promise.reject(new AppServerFailure("app_server_cancelled"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const settle = (code) => {
        const entry = pending.get(id);
        if (entry === undefined) return;
        pending.delete(id);
        clearTimeout(entry.timer);
        signal?.removeEventListener("abort", entry.onAbort);
        reject(new AppServerFailure(code));
      };
      const onAbort = () => settle("app_server_cancelled");
      const timer = setTimeout(() => settle("app_server_request_timeout"), timeoutMs);
      const resumedThreadId = method === "thread/resume" ? params.threadId : null;
      pending.set(id, { resolve, reject, timer, signal, onAbort, resumedThreadId, method });
      signal?.addEventListener("abort", onAbort, { once: true });
      try { send({ id, method, params }); } catch (error) {
        settle(error instanceof AppServerFailure ? error.code : "app_server_io_error");
      }
    });
  }

  function waitTurn(threadId, turnId, timeoutMs, signal) {
    if (signal?.aborted) {
      discardTurn(turnId, true);
      return Promise.reject(new AppServerFailure("app_server_cancelled"));
    }
    const early = earlyTerminals.get(turnId);
    if (early !== undefined) {
      earlyTerminals.delete(turnId);
      return Promise.resolve(early);
    }
    return new Promise((resolve, reject) => {
      const settle = (code) => {
        const entry = turnWaiters.get(turnId);
        if (entry === undefined) return;
        turnWaiters.delete(turnId);
        clearTimeout(entry.timer);
        signal?.removeEventListener("abort", entry.onAbort);
        discardTurn(turnId, true);
        reject(new AppServerFailure(code));
      };
      const onAbort = () => settle("app_server_cancelled");
      const timer = setTimeout(() => settle("app_server_turn_timeout"), timeoutMs);
      turnWaiters.set(turnId, { threadId, resolve, reject, timer, signal, onAbort });
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function terminalText(terminal) {
    if (!record(terminal) || !record(terminal.turn) || !shortText(terminal.turn.id, 256)) {
      fail("app_server_turn_failed");
    }
    const id = terminal.turn.id;
    const items = new Map([...(turnItems.get(id) ?? new Map())]
      .filter(([, item]) => item.threadId === terminal.threadId));
    turnItems.delete(id);
    earlyTerminals.delete(id);
    if (terminal.turn.status !== "completed") {
      fail(terminal?.turn?.status === "interrupted" ? "app_server_turn_interrupted" : "app_server_turn_failed");
    }
    for (const item of Array.isArray(terminal.turn.items) ? terminal.turn.items : []) {
      if (record(item) && item.type === "agentMessage" && shortText(item.id, 256)
        && shortText(item.text, 16 * 1024) && [undefined, null, "commentary", "final_answer"].includes(item.phase)) {
        items.set(`${terminal.threadId}:${item.id}`, {
          id: item.id, threadId: terminal.threadId, text: item.text, phase: item.phase ?? null,
        });
      }
    }
    const messages = [...items.values()];
    const final = messages.filter((item) => item.phase === "final_answer").at(-1)
      ?? messages.filter((item) => item.phase === null).at(-1);
    return final?.text;
  }

  function structuredReply(text) {
    let envelope;
    try { envelope = JSON.parse(text); } catch { fail("app_server_output_invalid"); }
    if (!record(envelope) || Object.keys(envelope).length !== 1 || !Object.hasOwn(envelope, "decision")) {
      fail("app_server_output_invalid");
    }
    return structuredOutput(JSON.stringify(envelope.decision));
  }

  async function start() {
    requireAvailable();
    if (started) return;
    if (startPromise !== null) return startPromise;
    startPromise = (async () => {
      try {
        child = spawnImpl(config.codexExecutable, config.sourcePolicy
          ? [...SOURCE_POLICY_APP_SERVER_ARGS] : ["app-server", "--stdio"], {
          // Codex discovers trusted project configuration from the process
          // root. The dedicated game task may intentionally use a narrower
          // repository cwd, so these paths cannot be silently conflated.
          cwd: config.configCwd,
          env: Object.fromEntries(Object.entries(process.env)
            .filter(([key]) => !key.toUpperCase().startsWith("TOKENGAME_"))),
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        // Only trusted, pre-spawn managed rejections retain their exact cause.
        if (error instanceof AppServerFailure && ["app_server_managed_package_unavailable", "app_server_managed_capacity"].includes(error.code)) throw error;
        fail("app_server_start_failed");
      }
      if (!record(child) || !child.stdin || !child.stdout || !child.stderr
        || typeof child.once !== "function" || typeof child.kill !== "function") {
        child = null;
        fail("app_server_start_failed");
      }
      child.stdout.on("data", stdout);
      child.stderr.on("data", (chunk) => {
        if (closed) return;
        buckets.stderr += Buffer.byteLength(chunk);
        countOutput(chunk);
      });
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        stream.on("error", () => fatal("app_server_io_error"));
      }
      child.once("error", () => fatal("app_server_process_error"));
      child.once("close", (code, signal) => {
        processEndedResolve({ code, signal });
        if (!closing && !closed) fatal("app_server_process_closed");
      });
      const initialized = await request("initialize", {
        clientInfo: { name: "tokengold-agent", title: "TokenGold Agent", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      requireAvailable();
      if (!validInitializeResponse(initialized)) fail("app_server_initialize_invalid");
      send({ method: "initialized" });
      started = true;
    })().catch((error) => {
      if (!closing && !closed) fatal(error instanceof AppServerFailure ? error.code : "app_server_start_failed");
      throw error;
    });
    return startPromise;
  }

  // Only the locally issued binding can name a source. Keep its display title
  // separate from all execution settings. Never use the preview or messages.
  async function readSessionModel({ signal } = {}) {
    lastSessionModel = undefined;
    sourceSessionTitle = null;
    const sessionId = config.sourceThreadId ?? config.adoptedThreadId;
    if (!sessionId) fail("app_server_invalid_request");
    await start();
    let reply;
    try {
      reply = await request("thread/read", { threadId: sessionId, includeTurns: false }, { signal });
    } catch (error) {
      if (signal?.aborted || error.code !== "app_server_request_rejected") throw error;
      fail("app_server_session_model_unavailable");
    }
    const thread = reply?.thread;
    if (!record(thread) || thread.id !== sessionId || !Array.isArray(thread.turns) || thread.turns.length
      || ![thread.model, thread.modelProvider, thread.reasoningEffort].every(value =>
        typeof value === "string" && value !== "unknown" && /^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,127}$/.test(value))) {
      fail("app_server_session_model_unavailable");
    }
    if (config.adoptedThreadId) {
      adoption.first_status ??= ["idle", "notLoaded", "active"].includes(thread.status?.type) ? thread.status.type : "unknown";
      const normalize = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
      if (!absolute(thread.cwd) || ![config.cwd, config.configCwd].some(cwd => normalize(cwd) === normalize(thread.cwd))
        || !["idle", "notLoaded"].includes(thread.status?.type)) fail("app_server_session_model_unavailable");
    }
    sourceSessionTitle = sourceText(thread.name, 160) ? thread.name.trim() || null : null;
    lastSessionModel = Object.freeze({ model: thread.model, model_provider: thread.modelProvider, reasoning_effort: thread.reasoningEffort });
    return lastSessionModel;
  }
  function requireSelection(selection) {
    const followsSession = config.sourceThreadId || config.adoptedThreadId;
    if (followsSession ? (!selection || selection !== lastSessionModel) : selection !== undefined) {
      fail("app_server_invalid_request");
    }
  }
  function preparedRuntime(result, selection) {
    const actual = runtimeThread(result);
    if (selection) {
      if (actual.thread_id === config.sourceThreadId || Object.keys(selection).some(key => actual[key] !== selection[key])) {
        fail("app_server_session_model_mismatch");
      }
    }
    return actual;
  }
  async function startThread(input, ephemeral, selection) {
    requireSelection(selection);
    if ((!ephemeral && config.adoptedThreadId)
      || !record(input) || Object.keys(input).some((key) => key !== "developerInstructions" && key !== "materialize")
      || (Object.hasOwn(input, "materialize") && (ephemeral || input.materialize !== true))
      || (input.developerInstructions !== undefined && !shortText(input.developerInstructions, 16 * 1024))) {
      fail("app_server_invalid_request");
    }
    return sourcePolicyOperation(async () => {
      await start();
      requireAvailable();
      const source = config.sourcePolicy ? await readExtensionSources({ policy: true }) : null;
      requireAvailable();
      const result = await request("thread/start", {
        cwd: config.cwd,
        ...(selection && { model: selection.model, modelProvider: selection.model_provider, allowProviderModelFallback: false }),
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral,
        // Only fresh persistent game tasks opt into the supported rollout path.
        // Never migrate existing tasks or change a temporary probe's default.
        ...(input.materialize === true ? { historyMode: "legacy" } : {}),
        environments: [],
        dynamicTools: [],
        selectedCapabilityRoots: [],
        config: { ...GAME_TOOL_RESTRICTIONS, ...source?.overrides, ...(selection && { model_reasoning_effort: selection.reasoning_effort }) },
        developerInstructions: input.developerInstructions ?? null,
      });
      requireAvailable();
      const runtime = preparedRuntime(result, selection);
      if (runtime.thread_id === config.adoptedThreadId) fail("app_server_thread_identity_mismatch");
      guardedThreads.add(runtime.thread_id);
      if (input.materialize === true) {
        // In 0.153.4 legacy naming awaits rollout persistence; paginated naming
        // does not. Reject an ignored mode instead of running a hidden warmup.
        if (result.thread.historyMode !== "legacy" || result.thread.ephemeral !== false) fail("app_server_thread_response_invalid");
        const named = await request("thread/name/set", { threadId: runtime.thread_id, name: "TokenGold 游戏助手" });
        requireAvailable();
        if (!record(named) || Object.keys(named).length !== 0) fail("app_server_thread_response_invalid");
      }
      rememberSourcePolicy(runtime.thread_id, source);
      if (selection) boundGameModels.set(runtime.thread_id, selection);
      if (ephemeral) probeThreads.add(runtime.thread_id);
      return runtime;
    });
  }

  async function startDedicatedThread(input = {}, selection) { return startThread(input, false, selection); }

  // A no-turn capability probe must not litter the user's task history. This
  // separate method makes the non-persistent semantic explicit and keeps the
  // product game-task path permanently persistent.
  async function startEphemeralProbeThread(input = {}, selection) { return startThread(input, true, selection); }

  async function releaseProbeThread(threadId) {
    return sourcePolicyOperation(async () => {
      requireAvailable();
      if (!probeThreads.has(threadId)) fail("app_server_invalid_request");
      preparedSourceTasks.delete(threadId);
      const result = await request("thread/unsubscribe", { threadId }, {
        timeoutMs: Math.min(config.requestTimeoutMs, config.turnTimeoutMs, config.cleanupTimeoutMs),
      });
      requireAvailable();
      if (!record(result) || !["unsubscribed", "notLoaded", "notSubscribed"].includes(result.status)) {
        fail("app_server_thread_response_invalid");
      }
      probeThreads.delete(threadId);
      boundGameModels.delete(threadId);
      preparedSourceTasks.delete(threadId);
      // ACK is subscription release, not proof of immediate thread unload.
      return Object.freeze({ subscription_released: true });
    });
  }

  async function listModels() {
    await start();
    const result = await request("model/list", { limit: 100, includeHidden: false });
    if (!record(result) || !Array.isArray(result.data)
      || !(result.nextCursor === undefined || result.nextCursor === null || shortText(result.nextCursor, 4_096))) {
      fail("app_server_model_list_invalid");
    }
    const models = result.data.map((item) => {
      if (!record(item) || !shortText(item.id, 256) || !shortText(item.model, 256)
        || typeof item.isDefault !== "boolean" || !shortText(item.defaultReasoningEffort, 64)
        || !Array.isArray(item.supportedReasoningEfforts)) fail("app_server_model_list_invalid");
      const efforts = item.supportedReasoningEfforts.map((option) => {
        const effort = record(option) ? option.reasoningEffort : undefined;
        if (!shortText(effort, 64)) fail("app_server_model_list_invalid");
        return effort;
      });
      return Object.freeze({
        id: item.id,
        model: item.model,
        is_default: item.isDefault,
        default_reasoning_effort: item.defaultReasoningEffort,
        supported_reasoning_efforts: Object.freeze(efforts),
      });
    });
    return Object.freeze({
      models: Object.freeze(models),
      next_cursor: result.nextCursor ?? null,
    });
  }

  async function listMcpServers(input = {}) {
    if (!record(input) || Object.keys(input).some((key) => !["threadId", "cursor", "limit"].includes(key))
      || !(input.threadId === undefined || input.threadId === null || shortText(input.threadId, 256))
      || !(input.cursor === undefined || input.cursor === null || shortText(input.cursor, 4_096))) {
      fail("app_server_invalid_request");
    }
    const limit = input.limit ?? 10;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) fail("app_server_invalid_request");
    await start();
    const result = await request("mcpServerStatus/list", {
      threadId: input.threadId ?? null,
      cursor: input.cursor ?? null,
      limit,
      detail: "toolsAndAuthOnly",
    });
    if (!record(result) || !Array.isArray(result.data)
      || !(result.nextCursor === undefined || result.nextCursor === null || shortText(result.nextCursor, 4_096))) {
      fail("app_server_mcp_list_invalid");
    }
    const servers = result.data.map((item) => {
      if (!record(item) || !shortText(item.name, 256) || !record(item.tools)) {
        fail("app_server_mcp_list_invalid");
      }
      const toolNames = Object.keys(item.tools);
      if (toolNames.length > 1_024 || toolNames.some((name) => !shortText(name, 256))) {
        fail("app_server_mcp_list_invalid");
      }
      return Object.freeze({ name: item.name, tool_names: Object.freeze(toolNames.sort()) });
    });
    return Object.freeze({
      servers: Object.freeze(servers),
      next_cursor: result.nextCursor ?? null,
    });
  }

  async function readExtensionSources({ policy = false, readDefaultEffort = false, signal, expiresAt = Infinity } = {}) {
    await start();
    requireAvailable();
    const deadline = Math.min(expiresAt, performance.now() + config.requestTimeoutMs);
    const epoch = skillSourceEpoch;
    const read = async (method, params) => {
      requireAvailable();
      if (signal?.aborted) fail("app_server_cancelled");
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) fail("app_server_request_timeout");
      const result = await request(method, params, { timeoutMs: Math.min(config.requestTimeoutMs, remaining), signal });
      requireAvailable();
      if (signal?.aborted) fail("app_server_cancelled");
      if (performance.now() >= deadline) fail("app_server_request_timeout");
      return result;
    };
    const params = { cwd: config.cwd, includeLayers: false };
    const configSnapshot = policy ? localSourceConfigSnapshot : extensionConfigSnapshot;
    const readConfig = async () => {
      const result = await read("config/read", params);
      const snapshot = configSnapshot(result);
      if (!readDefaultEffort) return snapshot;
      const defaultEffort = result.config.model_reasoning_effort ?? null;
      if (defaultEffort !== null && (typeof defaultEffort !== "string" || defaultEffort === "unknown"
        || !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,63}$/.test(defaultEffort))) fail("app_server_default_effort_unconfirmed");
      return { ...snapshot, defaultEffort };
    };
    const before = await readConfig();
    const skills = extensionSkillSnapshot(await read("skills/list", { cwds: [config.cwd], forceReload: true }), config.cwd);
    const after = await readConfig();
    if (before.defaultEffort !== after.defaultEffort) fail("app_server_default_effort_unconfirmed");
    if (before.comparison !== after.comparison || epoch !== skillSourceEpoch) {
      sourceChanged("snapshot", epoch, before.comparison !== after.comparison);
    }
    const overrides = policy ? localSourceOverrides(after, skills) : null;
    // Only an in-memory digest survives task preparation, not config origins,
    // private paths or raw source records. Never expose it to the driver/UI.
    const fingerprint = policy ? createHash("sha256").update(JSON.stringify([
      after.comparison, skills.skills.map((item, index) => [skills.paths[index], item]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
    ])).digest("hex") : null;
    // Projection and comparison consume the same budget as the three reads.
    checkSourceDeadline(deadline);
    const report = Object.freeze({
      schema: "tokengold.host.extension-sources.v1",
      scope: "configured_mcp_plugins_and_discovered_skills",
      complete: false,
      isolation_verified: false,
      mcp_servers: after.mcpServers,
      configured_plugins: after.configuredPlugins,
      skills: skills.skills,
    });
    return { report, fingerprint, overrides, epoch, deadline, defaultEffort: after.defaultEffort };
  }

  function inspectExtensionSources(...args) {
    if (args.length !== 0) return Promise.reject(new AppServerFailure("app_server_invalid_request"));
    if (inspectionPromise !== null) return inspectionPromise;
    inspectionPromise = (async () => {
      const source = await readExtensionSources();
      requireAvailable();
      checkSourceDeadline(source.deadline);
      return source.report;
    })().finally(() => { inspectionPromise = null; });
    return inspectionPromise;
  }

  async function resumeThread(threadId, input = {}, selection) {
    requireSelection(selection);
    if (threadId === config.sourceThreadId || (config.adoptedThreadId && threadId !== config.adoptedThreadId)) {
      fail("app_server_invalid_request");
    }
    if (!shortText(threadId, 256) || !record(input)
      || Object.keys(input).some((key) => key !== "developerInstructions")
      || (input.developerInstructions !== undefined && !shortText(input.developerInstructions, 16 * 1024))) {
      fail("app_server_invalid_request");
    }
    return sourcePolicyOperation(async () => {
      // A new preparation attempt supersedes the old receipt, including when
      // the host rejects it or its outcome cannot be confirmed.
      if (config.sourcePolicy) preparedSourceTasks.delete(threadId);
      if (selection) boundGameModels.delete(threadId);
      await start();
      requireAvailable();
      const source = config.sourcePolicy ? await readExtensionSources({ policy: true, readDefaultEffort: !selection }) : null;
      // Resuming an empty saved game can lose the host default that a new probe receives.
      const effort = selection?.reasoning_effort ?? source?.defaultEffort;
      requireAvailable();
      if (adoption && threadId === config.adoptedThreadId) adoption.direct_resume = "unconfirmed";
      const result = await request("thread/resume", {
        threadId,
        ...(selection && { model: selection.model, modelProvider: selection.model_provider }),
        cwd: config.cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        developerInstructions: input.developerInstructions ?? null,
        excludeTurns: true,
        config: { ...GAME_TOOL_RESTRICTIONS, ...source?.overrides, ...(effort && { model_reasoning_effort: effort }) },
      });
      requireAvailable();
      const runtime = preparedRuntime(result, selection);
      if (runtime.thread_id !== threadId) fail("app_server_thread_identity_mismatch");
      if (adoption && threadId === config.adoptedThreadId) adoption.direct_resume = "confirmed";
      if (!selection && effort && runtime.reasoning_effort !== effort) fail("app_server_default_effort_unconfirmed");
      if (selection) boundGameModels.set(threadId, selection);
      guardedThreads.add(threadId);
      rememberSourcePolicy(threadId, source);
      return runtime;
    });
  }

  let desktopRelay;
  async function connectDesktopRelay(selection, signal) {
    requireSelection(selection);
    if (!config.desktopRelay || desktopRelay) fail("app_server_invalid_request");
    return sourcePolicyOperation(async () => {
      const { callerId, server } = config.desktopRelay;
      adoption.relay = "attempted";
      const worker = await request("thread/read", { threadId: callerId, includeTurns: false }, { signal });
      if (worker?.thread?.id !== callerId || worker.thread.status?.type !== "notLoaded") fail("app_server_thread_writer_busy");
      const sources = await readExtensionSources({ policy: true, signal });
      const connection = await request("thread/resume", {
        threadId: callerId, cwd: config.configCwd, excludeTurns: true,
        approvalPolicy: "on-request", sandbox: "read-only",
        config: { ...GAME_TOOL_RESTRICTIONS, ...sources.overrides, "features.hooks": false,
          "features.codex_hooks": false, "features.plugin_hooks": false, "features.apps": false,
          "features.connectors": false, mcp_servers: { ...sources.overrides.mcp_servers, [TOOL_SERVER]: server } },
      }, { signal });
      if (connection?.thread?.id !== callerId) fail("app_server_thread_identity_mismatch");
      const relay = createDesktopSessionRelay({ callerId, targetId: config.adoptedThreadId, request, fail });
      await relay.connect(signal);
      desktopRelay = relay;
      adoption.relay = "connected";
      return Object.freeze({ thread_id: config.adoptedThreadId, ...selection });
    });
  }

  async function runDesktopSessionTest({ message, signal }) {
    const prompt = sessionTestMessage(message);
    if (!desktopRelay || prompt === null || !(signal instanceof AbortSignal)) fail("app_server_invalid_request");
    return sourcePolicyOperation(() => desktopRelay.test(prompt, signal));
  }

  async function runDesktopGameTurn({ modelContext, signal, preferences }) {
    if (!desktopRelay || !(signal instanceof AbortSignal)) fail("app_server_invalid_request");
    return sourcePolicyOperation(async () => {
      const result = await desktopRelay.play(modelContext, signal, preferences);
      return result === null ? null : Object.freeze({ turn_id: result.turn_id, output: structuredOutput(result.text) });
    });
  }

  async function runTurnInternal(input, sessionTest = false) {
    if (!record(input) || Object.keys(input).some((key) => !["threadId", "prompt", "signal", "timeoutMs"].includes(key))
      || !shortText(input.threadId, 256) || !shortText(input.prompt, 64 * 1024)
      || (input.signal !== undefined && !(input.signal instanceof AbortSignal))) fail("app_server_invalid_request");
    const turnLimit = sessionTest ? config.sessionTestTimeoutMs : config.turnTimeoutMs;
    const timeoutMs = input.timeoutMs ?? turnLimit;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > turnLimit) {
      fail("app_server_invalid_request");
    }
    if (input.signal?.aborted) fail("app_server_cancelled");
    const boundModel = boundGameModels.get(input.threadId);
    if ((config.sourceThreadId || config.adoptedThreadId) && !boundModel) fail("app_server_invalid_request");
    if (input.threadId === config.sourceThreadId || (sessionTest
      && (!guardedThreads.has(input.threadId) || probeThreads.has(input.threadId)))) fail("app_server_invalid_request");
    const expectedSources = config.sourcePolicy ? preparedSourceTasks.get(input.threadId) : null;
    if (config.sourcePolicy && !expectedSources) fail("app_server_source_policy_required");
    if (expectedSources && expectedSources.epoch !== skillSourceEpoch) sourceChanged("before_turn", expectedSources.epoch);
    await start();
    if (input.signal?.aborted) fail("app_server_cancelled");
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const deadline = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const expiresAt = performance.now() + timeoutMs;
    const beganAt = Date.now();
    let turnId = null;
    let turnStartSent = false;
    // Register before turn/start: item events can arrive before its ACK gives
    // us a turn ID. The security guard outlives a turn; the in-flight counts
    // separately prevent treating an active transport as idle during close.
    guardedThreads.add(input.threadId);
    activeTurnThreads.set(input.threadId, (activeTurnThreads.get(input.threadId) ?? 0) + 1);
    try {
      if (expectedSources) {
        const source = await readExtensionSources({ policy: true, signal: controller.signal, expiresAt });
        requireAvailable();
        // A notification can arrive after the snapshot resolves, before this
        // continuation runs. Check the live generation before spending a turn.
        if (source.fingerprint !== expectedSources.fingerprint || skillSourceEpoch !== expectedSources.epoch) {
          sourceChanged("before_dispatch", expectedSources.epoch, source.fingerprint !== expectedSources.fingerprint);
        }
        if (controller.signal.aborted || performance.now() >= expiresAt) fail("app_server_turn_timeout");
      }
      turnStartSent = true;
      const startResult = await request("turn/start", {
        threadId: input.threadId,
        ...(boundModel && { model: boundModel.model, effort: boundModel.reasoning_effort }),
        environments: [],
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        input: [{ type: "text", text: input.prompt }],
        ...(!sessionTest && { outputSchema: AI_TURN_OUTPUT_SCHEMA }),
      }, { timeoutMs: Math.max(1, Math.min(config.requestTimeoutMs, timeoutMs,
        expectedSources ? Math.ceil(expiresAt - performance.now()) : timeoutMs)), signal: controller.signal });
      // Fatal output may arrive in the same chunk after the start response.
      // Never install a new waiter on a transport whose fatal() drained it.
      requireAvailable();
      if (!record(startResult) || !record(startResult.turn) || !shortText(startResult.turn.id, 256)) {
        fail("app_server_turn_response_invalid");
      }
      turnId = startResult.turn.id;
      guardItems(input.threadId, startResult.turn.items);
      requireAvailable();
      const remaining = Math.max(1, timeoutMs - (Date.now() - beganAt));
      const terminal = await waitTurn(input.threadId, turnId, remaining, controller.signal);
      requireAvailable();
      if (controller.signal.aborted || Date.now() - beganAt >= timeoutMs
        || (expectedSources && performance.now() >= expiresAt)) fail("app_server_turn_timeout");
      if (terminal.threadId !== input.threadId || terminal.turn.id !== turnId) fail("app_server_turn_identity_mismatch");
      if (expectedSources && expectedSources.epoch !== skillSourceEpoch) sourceChanged("terminal", expectedSources.epoch);
      const text = terminalText(terminal);
      if (sessionTest) {
        if (!shortText(text, 4096) || !text.trim()) fail("app_server_output_invalid");
        return Object.freeze({ turn_id: turnId, text });
      }
      return Object.freeze({ turn_id: turnId, output: structuredReply(text) });
    } catch (error) {
      const turnExpired = timedOut || error?.code === "app_server_turn_timeout"
        || (expectedSources && performance.now() >= expiresAt);
      if (turnStartSent && turnId === null && [
        "app_server_cancelled",
        "app_server_request_timeout",
        "app_server_turn_response_invalid",
      ].includes(error?.code)) {
        fatal("app_server_turn_start_outcome_unknown");
      }
      if (turnId !== null) discardTurn(turnId, turnExpired || input.signal?.aborted);
      if (turnId !== null && (turnExpired || input.signal?.aborted)) {
        void request("turn/interrupt", { threadId: input.threadId, turnId }, {
          timeoutMs: Math.min(config.requestTimeoutMs, config.turnTimeoutMs, 1_000),
        }).catch(() => fatal("app_server_turn_interrupt_unconfirmed"));
      }
      if (toolActivityDetected) fail("app_server_tool_activity_detected");
      if (turnExpired) fail("app_server_turn_timeout");
      if (input.signal?.aborted) fail("app_server_cancelled");
      throw error;
    } finally {
      const activeCount = activeTurnThreads.get(input.threadId) - 1;
      if (activeCount === 0) activeTurnThreads.delete(input.threadId);
      else activeTurnThreads.set(input.threadId, activeCount);
      clearTimeout(deadline);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  function runStructuredTurn(input) { return sourcePolicyOperation(() => runTurnInternal(input)); }
  function runSessionTestTurn(input) {
    return sourcePolicyOperation(() => {
      if (!record(input) || Object.keys(input).some(key => !["threadId", "signal", "timeoutMs", "message"].includes(key))) {
        fail("app_server_invalid_request");
      }
      const { message, ...turn } = input;
      const prompt = sessionTestMessage(message);
      if (prompt === null) fail("app_server_invalid_request");
      return runTurnInternal({ ...turn, prompt }, true);
    });
  }

  async function close() {
    if (closePromise !== null) return closePromise;
    closePromise = (async () => {
      // Idle stdio EOF lets the host release its own tasks and inherited
      // handles. An immediate kill can prevent that drain (notably Windows).
      // Fatal transports and in-flight operations retain immediate termination.
      const canDrain = !closed && pending.size === 0 && activeTurnThreads.size === 0;
      closing = true;
      rejectAll("app_server_closed");
      if (child === null) { closed = true; return Object.freeze({ cleanup_ok: true }); }
      let timer, graceTimer;
      const acknowledged = processEnded.then(() => true);
      // One deadline covers both graceful drain and signal-based cleanup.
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), config.cleanupTimeoutMs);
      });
      let graceMs = canDrain ? Math.floor(config.cleanupTimeoutMs / 2) : 0;
      try { child.stdin.end(); } catch { graceMs = 0; }
      let cleanupOk = false;
      if (graceMs > 0) {
        cleanupOk = await Promise.race([
          acknowledged, deadline,
          new Promise((resolve) => { graceTimer = setTimeout(() => resolve(false), graceMs); }),
        ]);
        clearTimeout(graceTimer);
      }
      if (!cleanupOk) {
        try { child.kill(); } catch { /* only close can confirm cleanup. */ }
        cleanupOk = await Promise.race([acknowledged, deadline]);
      }
      clearTimeout(timer);
      if (!cleanupOk) {
        try { child.kill("SIGKILL"); } catch { /* still false */ }
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
          try { stream.destroy(); } catch { /* still false */ }
        }
      }
      closed = true;
      probeThreads.clear();
      guardedThreads.clear();
      preparedSourceTasks.clear();
      boundGameModels.clear();
      return Object.freeze({ cleanup_ok: cleanupOk });
    })();
    return closePromise;
  }

  return Object.freeze({
    start,
    localDiagnostics,
    readSessionModel,
    sourceSessionTitle: () => closing || closed ? null : sourceSessionTitle,
    listModels,
    listMcpServers,
    inspectExtensionSources,
    startDedicatedThread,
    startEphemeralProbeThread,
    releaseProbeThread,
    resumeThread, connectDesktopRelay, runDesktopSessionTest, runDesktopGameTurn,
    runStructuredTurn,
    runSessionTestTurn,
    close,
  });
}

module.exports = {
  LIMITS,
  SOURCE_POLICY_APP_SERVER_ARGS,
  AI_TURN_OUTPUT_SCHEMA,
  AppServerFailure,
  createCodexAppServerClient,
  structuredOutput,
};
