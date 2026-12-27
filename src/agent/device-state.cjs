"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { types: { isProxy } } = require("node:util");
const { connectionOrigin } = require("../shared/model-connection-file.cjs");
const { agentError, AGENT_POLICY_VERSION, UUID } = require("../shared/agent-protocol.cjs");
const { isGameTaskState, isGameSessionId } = require("../shared/game-task-state.cjs");
const { aiProfileSchema, AI_PROFILE_STORE_SCHEMA, AI_PROFILE_STORE_LIMITS,
  validateAiProfileContent } = require("../shared/ai-profile.cjs");

const PRIVATE_FILE_BYTES = 16 * 1024;
const SEAT_GAME_TASK_SCHEMA = "tokengold.agent.seat-game-tasks.v1";
// 64 records fit even when every valid runtime string needs JSON escaping.
const SEAT_GAME_TASK_LIMITS = Object.freeze({ entries: 64, bytes: 512 * 1024 });

function defaultStateDirectory(environment = process.env) {
  if (process.platform === "win32") {
    if (!environment.LOCALAPPDATA) throw agentError("agent_state_unavailable", 503);
    return path.join(environment.LOCALAPPDATA, "TokenGold", "Agent", "v1");
  }
  return process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "TokenGold", "Agent", "v1")
    : path.join(environment.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "tokengold", "agent", "v1");
}

// Walk existing ancestors too: a fixed filename below a junction is not a fixed target.
function ensureDirectory(directory) {
  const parent = path.dirname(directory);
  if (parent !== directory) ensureDirectory(parent);
  if (!fs.existsSync(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw agentError("agent_state_unavailable", 503);
}
function readRegular(file, maxBytes = PRIVATE_FILE_BYTES, encoding = "utf8") {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    throw agentError("agent_state_unavailable", 503);
  }
  return fs.readFileSync(file, encoding);
}
function validate(value) {
  if (!value || value.schema !== "tokengold.agent.device.v1" || Object.keys(value).length !== 4
    || typeof value.enabled !== "boolean" || !Number.isSafeInteger(value.policy_version)
    || !Array.isArray(value.approved_origins) || value.approved_origins.length > 32) {
    throw agentError("agent_state_unavailable", 503);
  }
  for (const origin of value.approved_origins) {
    if (connectionOrigin(origin) !== origin) throw agentError("agent_state_unavailable", 503);
  }
  if (new Set(value.approved_origins).size !== value.approved_origins.length) {
    throw agentError("agent_state_unavailable", 503);
  }
  return { ...value, approved_origins: [...value.approved_origins] };
}

function validateSeatGameTasks(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || !Object.hasOwn(value, "schema") || !Object.hasOwn(value, "entries")
    || value.schema !== SEAT_GAME_TASK_SCHEMA || Object.keys(value).length !== 2
    || !Array.isArray(value.entries) || value.entries.length > SEAT_GAME_TASK_LIMITS.entries
    || value.entries.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry)
      || !Object.hasOwn(entry, "scope") || !Object.hasOwn(entry, "task")
      || Object.keys(entry).some(key => !["scope", "task", "game_origin", "adopted_thread_id"].includes(key))
      || (Object.hasOwn(entry, "game_origin") && connectionOrigin(entry.game_origin) !== entry.game_origin)
      || typeof entry.scope !== "string" || !/^[a-f0-9]{64}$/.test(entry.scope)
      || !isGameTaskState(entry.task)
      || (Object.hasOwn(entry, "adopted_thread_id") && (!entry.game_origin
        || typeof entry.adopted_thread_id !== "string" || !UUID.test(entry.adopted_thread_id)
        || (entry.task.runtime !== null && entry.task.runtime.thread_id !== entry.adopted_thread_id))))
    || new Set(value.entries.map((entry) => entry.scope)).size !== value.entries.length) {
    throw agentError("agent_state_unavailable", 503);
  }
  return value;
}

function assertOtherTasksResolved(registry, scope = null) {
  if (registry.entries.some((entry) => entry.scope !== scope && !["owned", "allocated", "resume_pending"].includes(entry.task.state))) {
    throw agentError("agent_state_unavailable", 503);
  }
}

function profileExpectedRevision(options) {
  if (!options || typeof options !== "object" || isProxy(options) || Array.isArray(options)
    || Object.getPrototypeOf(options) !== Object.prototype || Reflect.ownKeys(options).length !== 1) {
    throw agentError("agent_profile_invalid", 400);
  }
  const field = Object.getOwnPropertyDescriptor(options, "expectedRevision");
  if (!field || !Object.hasOwn(field, "value") || field.enumerable !== true
    || !Number.isSafeInteger(field.value) || field.value < 0) throw agentError("agent_profile_invalid", 400);
  return field.value;
}

function profileSnapshot(store, revision) {
  if (store === null) return null;
  const current = revision === undefined ? store.revisions.at(-1) : store.revisions[revision - 1];
  return { schema: aiProfileSchema(current.content), profile_id: store.profile_id, revision: current.revision,
    content: validateAiProfileContent(current.content, { stored: true }) };
}

class DeviceState {
  constructor(directory) {
    this.directory = directory;
    this.lock = null;
    this.value = null;
  }
  open() {
    if (this.lock !== null) throw agentError("agent_state_unavailable", 503);
    try {
      const directory = this.directory ?? defaultStateDirectory();
      if (!path.isAbsolute(directory)) throw agentError("agent_state_unavailable", 503);
      this.directory = path.resolve(directory);
      ensureDirectory(this.directory);
      const lockPath = path.join(this.directory, "agent.lock");
      let fd;
      try { fd = fs.openSync(lockPath, "wx", 0o600); }
      catch (error) {
        if (error.code === "EEXIST") throw agentError("agent_already_running", 409);
        throw error;
      }
      this.lock = { path: lockPath, content: JSON.stringify({ pid: process.pid, owner: randomUUID() }) };
      try { fs.writeFileSync(fd, this.lock.content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      const file = path.join(this.directory, "device.json");
      this.value = fs.existsSync(file) ? validate(JSON.parse(readRegular(file)))
        : { schema: "tokengold.agent.device.v1", policy_version: AGENT_POLICY_VERSION,
          enabled: false, approved_origins: [] };
    } catch (error) {
      if (this.lock !== null) this.close();
      if (error.agentError) throw error;
      throw agentError("agent_state_unavailable", 503);
    }
  }
  approved(origin) {
    return this.value?.enabled === true && this.value.policy_version === AGENT_POLICY_VERSION
      && this.value.approved_origins.includes(origin);
  }
  #assertOwned() {
    if (!this.lock || readRegular(this.lock.path) !== this.lock.content) throw new Error("lost lock");
    ensureDirectory(this.directory);
  }
  #write(name, value, maxBytes = PRIVATE_FILE_BYTES) {
    let temporary;
    try {
      this.#assertOwned();
      const file = path.join(this.directory, `${name}.json`);
      try { readRegular(file, maxBytes); } catch (error) {
        // lstat sees dangling symlinks; existsSync would mistake them for empty.
        if (error.code !== "ENOENT") throw error;
      }
      const serialized = `${JSON.stringify(value)}\n`;
      if (Buffer.byteLength(serialized) > maxBytes) throw new Error("oversize state");
      temporary = path.join(this.directory, `.${name}-${randomUUID()}.tmp`);
      const fd = fs.openSync(temporary, "wx", 0o600);
      try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temporary, file);
      temporary = null;
    } catch { throw agentError("agent_state_unavailable", 503); }
    finally { if (temporary) { try { fs.unlinkSync(temporary); } catch { /* Never scan other files. */ } } }
  }
  save(next) {
    const value = validate(next);
    this.#write("device", value);
    this.value = value;
  }
  // Raw reads never consult each other. The public stores enforce both fences.
  #readGameTask() {
    const file = path.join(this.directory, "game-task.json");
    let raw;
    try { raw = readRegular(file); } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    const value = JSON.parse(raw);
    if (!isGameTaskState(value)) throw new Error("invalid ownership");
    return value;
  }
  #readSeatGameTasks() {
    const file = path.join(this.directory, "seat-game-tasks.json");
    let raw;
    try { raw = readRegular(file, SEAT_GAME_TASK_LIMITS.bytes); } catch (error) {
      if (error.code === "ENOENT") return { schema: SEAT_GAME_TASK_SCHEMA, entries: [] };
      throw error;
    }
    return validateSeatGameTasks(JSON.parse(raw));
  }
  readGameTask() {
    try {
      this.#assertOwned();
      assertOtherTasksResolved(this.#readSeatGameTasks());
      return this.#readGameTask();
    } catch { throw agentError("agent_state_unavailable", 503); }
  }
  saveGameTask(value) {
    try {
      this.#assertOwned();
      if (!isGameTaskState(value)) throw new Error("invalid ownership");
      assertOtherTasksResolved(this.#readSeatGameTasks());
      this.#write("game-task", value);
    } catch { throw agentError("agent_state_unavailable", 503); }
  }
  boundDeviceGameTaskStore(sourceThreadId) {
    if (typeof sourceThreadId !== "string" || !UUID.test(sourceThreadId)) throw agentError("agent_state_unavailable", 503);
    return this.#scopedGameTaskStore(createHash("sha256").update(JSON.stringify([
      "tokengold-bound-device-game-task-v1", sourceThreadId,
    ])).digest("hex"));
  }
  seatGameTaskStore(connection, sourceThreadId) {
    let scope;
    try {
      const origin = connection?.origin, token = connection?.token;
      if (connectionOrigin(origin) !== origin || typeof token !== "string"
        || !/^[A-Za-z0-9_-]{32,256}$/.test(token)
        || (sourceThreadId !== undefined && (typeof sourceThreadId !== "string" || !UUID.test(sourceThreadId)))) throw new Error("invalid scope");
      // A local capability index, never a model input or a persistent profile ID.
      // Capture the digest now: later caller mutation cannot redirect this store.
      scope = createHash("sha256").update(JSON.stringify([
        "tokengold-seat-game-task-v1", origin, token, ...(sourceThreadId ? [sourceThreadId] : []),
      ])).digest("hex");
    } catch { throw agentError("agent_state_unavailable", 503); }
    return this.#scopedGameTaskStore(scope);
  }
  // Legacy entries were never bound to a website. Offer those only through a
  // granted loopback site and when the configured driver confirms their binding.
  #selectableTasks(origin, binding) {
    this.#assertOwned();
    const legacy = this.#readGameTask(), registry = this.#readSeatGameTasks();
    assertOtherTasksResolved(registry);
    if (legacy && legacy.state !== "owned") throw new Error("unresolved legacy task");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
    const entries = [...registry.entries].reverse().filter(entry =>
      entry.game_origin === origin || (loopback && !Object.hasOwn(entry, "game_origin")));
    if (legacy && loopback) entries.push({ scope: "device-default", task: legacy });
    return entries.filter(entry => entry.task.binding === binding && isGameSessionId(entry.task.runtime?.thread_id));
  }
  listGameSessions(origin, binding) {
    try {
      const seen = new Set();
      return this.#selectableTasks(origin, binding).flatMap(({ scope, task }) => {
        const id = task.runtime.thread_id;
        if (seen.has(id)) return [];
        seen.add(id);
        const state = { allocated: "awaiting_first_turn", owned: "saved", resume_pending: "resume_pending" }[task.state];
        return [{ key: scope, session_id: id, state }];
      });
    } catch { throw agentError("agent_state_unavailable", 503); }
  }
  desktopRelayCaller(origin, binding, targetId) {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) return undefined;
    try {
      return this.#selectableTasks(origin, binding).find(entry => !entry.adopted_thread_id
        && entry.task.state === "owned" && entry.task.runtime.thread_id !== targetId
        && UUID.test(entry.task.runtime.thread_id))?.task.runtime.thread_id;
    } catch { throw agentError("agent_state_unavailable", 503); }
  }
  selectedGameTaskStore(origin, binding, key, gameThreadId) {
    const sessions = this.listGameSessions(origin, binding);
    if (key === null) {
      return { store: this.#scopedGameTaskStore(createHash("sha256").update(randomUUID()).digest("hex"), origin) };
    }
    if (key === "adopt") {
      if (typeof gameThreadId !== "string" || !UUID.test(gameThreadId)) throw agentError("agent_game_session_not_found", 404);
      const existing = sessions.find(session => session.session_id === gameThreadId);
      if (existing) {
        const saved = this.selectedGameTaskStore(origin, binding, existing.key);
        if (!saved.adoptedThreadId) throw agentError("agent_game_session_already_managed", 409);
        return saved;
      }
      const scope = createHash("sha256").update(JSON.stringify(["adopt-game-v1", origin, binding, gameThreadId])).digest("hex");
      return { store: this.#scopedGameTaskStore(scope, origin, gameThreadId), adoptedThreadId: gameThreadId };
    }
    if (!sessions.some(session => session.key === key)) throw agentError("agent_game_session_not_found", 404);
    let adoptedThreadId;
    try { adoptedThreadId = this.#selectableTasks(origin, binding).find(entry => entry.scope === key)?.adopted_thread_id; }
    catch { throw agentError("agent_state_unavailable", 503); }
    const store = key === "device-default" ? {
      load: () => this.readGameTask(), save: value => this.saveGameTask(value),
    } : this.#scopedGameTaskStore(key, origin, adoptedThreadId);
    return { adoptedThreadId, store: Object.freeze({
      load: () => {
        const task = store.load();
        if (task === null) throw agentError("agent_game_session_not_found", 404);
        return task;
      },
      save: store.save,
    }) };
  }
  #scopedGameTaskStore(scope, gameOrigin = null, adoptedThreadId = undefined) {
    const read = () => {
      this.#assertOwned();
      const legacy = this.#readGameTask();
      if (legacy && legacy.state !== "owned") throw new Error("unresolved legacy task");
      const registry = this.#readSeatGameTasks();
      assertOtherTasksResolved(registry, scope);
      const entry = registry.entries.find((item) => item.scope === scope);
      if (!entry && registry.entries.length >= SEAT_GAME_TASK_LIMITS.entries) {
        throw new Error("task registry full");
      }
      return { registry, entry };
    };
    return Object.freeze({
      load: () => {
        try { return read().entry?.task ?? null; }
        catch { throw agentError("agent_state_unavailable", 503); }
      },
      save: (value) => {
        try {
          if (!isGameTaskState(value)) throw new Error("invalid ownership");
          const { registry, entry } = read();
          // A deadline can occur just after owned is durable but before the
          // driver installs its runtime. Keep that known ID when it fences
          // cleanup with a null runtime; never reject the uncertainty marker.
          const next = value.state === "cleanup_unconfirmed" && value.runtime === null && entry?.task.runtime
            ? { ...value, runtime: entry.task.runtime } : value;
          // A stale empty read cannot reserve again after another driver saved.
          // A cleanup fence cannot be cleared by a later write from that driver.
          const startingAllocated = entry?.task.state === "allocated" && next.state === "creating";
          const confirmedAdoption = adoptedThreadId && next.runtime?.thread_id === adoptedThreadId;
          if ((adoptedThreadId && next.runtime && !confirmedAdoption)
            || (!entry && next.state === "owned" && !confirmedAdoption) || (entry && (
            (next.state === "creating" && !startingAllocated) || next.state === "allocated"
            || next.binding !== entry.task.binding
            || (entry.task.state === "cleanup_unconfirmed" && next.state !== "cleanup_unconfirmed")
            || (!startingAllocated && entry.task.runtime && next.runtime?.thread_id !== entry.task.runtime.thread_id)))) {
            throw new Error("ownership transition rejected");
          }
          if (entry) entry.task = next;
          else registry.entries.push({ scope, task: next, ...(gameOrigin === null ? {} : { game_origin: gameOrigin }),
            ...(adoptedThreadId && { adopted_thread_id: adoptedThreadId }) });
          this.#write("seat-game-tasks", registry, SEAT_GAME_TASK_LIMITS.bytes);
        } catch { throw agentError("agent_state_unavailable", 503); }
      },
    });
  }
  #readAiProfileStore() {
    try {
      this.#assertOwned();
      let raw;
      try { raw = readRegular(path.join(this.directory, "ai-profile.json"), AI_PROFILE_STORE_LIMITS.bytes, null); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
      // Unlike lossy UTF-8 decoding, a corrupt byte stream must not silently
      // turn into different but valid profile text.
      if (raw.byteLength > AI_PROFILE_STORE_LIMITS.bytes) throw new Error("oversize profile store");
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
      if (!value || typeof value !== "object" || Array.isArray(value)
        || Object.keys(value).length !== 3 || value.schema !== AI_PROFILE_STORE_SCHEMA
        || typeof value.profile_id !== "string" || !UUID.test(value.profile_id)
        || !Array.isArray(value.revisions) || value.revisions.length < 1
        || value.revisions.length > AI_PROFILE_STORE_LIMITS.revisions) throw new Error("invalid profile store");
      for (const [index, entry] of value.revisions.entries()) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)
          || Object.keys(entry).length !== 2 || entry.revision !== index + 1
          || !Object.hasOwn(entry, "content")) throw new Error("invalid profile revision");
        entry.content = validateAiProfileContent(entry.content, { stored: true });
      }
      return value;
    } catch { throw agentError("agent_state_unavailable", 503); }
  }
  readAiProfile() {
    return profileSnapshot(this.#readAiProfileStore());
  }
  // Historical reads are tied to the same head the editor already loaded.
  // Returning a single snapshot never appends a revision or changes the seat.
  readAiProfileRevision(profileId, expectedRevision, revision) {
    if (typeof profileId !== "string" || !UUID.test(profileId)
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > AI_PROFILE_STORE_LIMITS.revisions
      || !Number.isSafeInteger(revision) || revision < 1 || revision > expectedRevision) {
      throw agentError("agent_profile_invalid", 400);
    }
    const current = this.#readAiProfileStore();
    if (current?.profile_id !== profileId || current.revisions.length !== expectedRevision) {
      throw agentError("agent_profile_conflict", 409);
    }
    return profileSnapshot(current, revision);
  }
  #appendAiProfile(store, content) {
    const revisions = store?.revisions ?? [];
    if (revisions.length >= AI_PROFILE_STORE_LIMITS.revisions) throw agentError("agent_profile_capacity", 429);
    const next = { schema: AI_PROFILE_STORE_SCHEMA, profile_id: store?.profile_id ?? randomUUID(),
      revisions: [...revisions, { revision: revisions.length + 1, content }] };
    if (Buffer.byteLength(`${JSON.stringify(next)}\n`) > AI_PROFILE_STORE_LIMITS.bytes) {
      throw agentError("agent_profile_capacity", 429);
    }
    this.#write("ai-profile", next, AI_PROFILE_STORE_LIMITS.bytes);
    // No cached profile is updated before the atomic write succeeds.
    return profileSnapshot(next);
  }
  saveAiProfile(content, options) {
    const expected = profileExpectedRevision(options);
    const snapshot = validateAiProfileContent(content);
    const current = this.#readAiProfileStore();
    if ((current?.revisions.length ?? 0) !== expected) throw agentError("agent_profile_conflict", 409);
    const previous = current?.revisions.at(-1).content;
    if (previous?.global_behavior && !snapshot.global_behavior) throw agentError("agent_profile_conflict", 409);
    if (previous?.companion && !snapshot.companion) throw agentError("agent_profile_conflict", 409);
    return this.#appendAiProfile(current, snapshot);
  }
  restoreAiProfile(revision, options) {
    const expected = profileExpectedRevision(options);
    if (!Number.isSafeInteger(revision) || revision < 1) throw agentError("agent_profile_invalid", 400);
    const current = this.#readAiProfileStore();
    if ((current?.revisions.length ?? 0) !== expected) throw agentError("agent_profile_conflict", 409);
    const previous = current?.revisions[revision - 1];
    if (!previous) throw agentError("agent_profile_invalid", 400);
    return this.#appendAiProfile(current, validateAiProfileContent(previous.content, { stored: true }));
  }
  approve(origin) {
    const origins = this.value.policy_version === AGENT_POLICY_VERSION ? this.value.approved_origins : [];
    const next = [...new Set([...origins, origin])];
    if (next.length > 32) throw agentError("agent_capacity", 429);
    this.save({ schema: "tokengold.agent.device.v1", enabled: true,
      policy_version: AGENT_POLICY_VERSION, approved_origins: next });
  }
  disconnectOrigin(origin) {
    this.save({ ...this.value, approved_origins: this.value.approved_origins.filter((item) => item !== origin) });
  }
  disable() {
    this.save({ schema: "tokengold.agent.device.v1", enabled: false,
      policy_version: AGENT_POLICY_VERSION, approved_origins: [] });
  }
  close() {
    if (!this.lock) return;
    const owned = this.lock;
    this.lock = null;
    try {
      if (readRegular(owned.path) !== owned.content) throw new Error("lost lock");
      fs.unlinkSync(owned.path);
    } catch { throw agentError("agent_cleanup_failed", 500); }
  }
}
module.exports = { DeviceState, defaultStateDirectory, SEAT_GAME_TASK_SCHEMA, SEAT_GAME_TASK_LIMITS };
