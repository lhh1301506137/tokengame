"use strict";

const http = require("node:http");
const { randomBytes, randomUUID, createHash, timingSafeEqual } = require("node:crypto");
const { DeviceState } = require("./device-state.cjs");
const { driverFailure } = require("./driver-failure.cjs");
const { validateAiProfileContent, resolveAiProfile, validateAiProfileBinding } = require("../shared/ai-profile.cjs");
const { createSeatRunner } = require("./seat-runner.cjs");
const { connectionOrigin, parseModelConnection } = require("../shared/model-connection-file.cjs");
const { CONTRACT_VERSION } = require("../shared/contract-version.cjs");
const { AGENT_LIMITS: LIMITS, DEFAULT_AGENT_PORT, AGENT_PROTOCOL,
  OPERATIONS, UUID, agentError, fields, uuid } = require("../shared/agent-protocol.cjs");

const hash = (text) => createHash("sha256").update(text).digest("base64url");
const secret = () => randomBytes(32).toString("base64url");
function equal(left, right) {
  return typeof left === "string" && typeof right === "string" && left.length === right.length
    && timingSafeEqual(Buffer.from(left), Buffer.from(right));
}
function originValue(raw) {
  try {
    if (typeof raw !== "string" || /[,\s]/.test(raw) || connectionOrigin(raw) !== raw) throw new Error("origin");
    return raw;
  } catch { throw agentError("agent_origin_rejected", 403); }
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function digest(value) {
  const sorted = (v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sorted(v[key])])) : v;
  return hash(JSON.stringify(sorted(value)));
}
function readBody(request) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    const cleanup = () => {
      clearTimeout(timer);
      request.off("data", data); request.off("end", end); request.off("aborted", abort); request.off("error", abort);
    };
    const fail = (error) => { cleanup(); request.resume(); reject(error); };
    const data = (chunk) => {
      bytes += chunk.length;
      if (bytes > LIMITS.bodyBytes) return fail(agentError("agent_body_rejected", 413));
      chunks.push(chunk);
    };
    const end = () => {
      cleanup();
      try { resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch { reject(agentError("agent_invalid_request")); }
    };
    const abort = () => fail(agentError("agent_body_rejected", 400));
    const timer = setTimeout(() => fail(agentError("agent_body_rejected", 408)), LIMITS.bodyMs);
    request.on("data", data); request.on("end", end); request.on("aborted", abort); request.on("error", abort);
  });
}

async function checkTable(connection, signal, fetchImpl = fetch) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(LIMITS.checkMs)]);
  let reader;
  try {
    const response = await fetchImpl(`${connection.origin}/api/model/check`, {
      method: "POST", redirect: "error", signal: bounded,
      headers: { "content-type": "application/json", "x-tokengame-model-token": connection.token },
      body: JSON.stringify({ contract_version: CONTRACT_VERSION }),
    });
    if (!response.ok || response.redirected || !response.body) {
      await response.body?.cancel();
      throw new Error("rejected");
    }
    reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > LIMITS.checkBytes) throw new Error("oversize");
      chunks.push(Buffer.from(next.value));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (bounded.aborted || !body || Object.keys(body).length !== 2 || body.ok !== true || body.binding !== "active") {
      throw new Error("invalid response");
    }
  } catch { throw agentError("agent_table_check_failed", 502); }
  finally { if (reader) { try { await reader.cancel(); } catch { /* Best effort body cleanup. */ } reader.releaseLock(); } }
}

class LocalAgent {
  constructor({ stateDirectory, port = DEFAULT_AGENT_PORT, host = "127.0.0.1" } = {}, dependencies = {}) {
    if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw agentError("agent_invalid_configuration");
    }
    if (dependencies.driverFactory != null && typeof dependencies.driverFactory !== "function") {
      throw agentError("agent_invalid_configuration");
    }
    if (dependencies.runnerFactory !== undefined && typeof dependencies.runnerFactory !== "function") {
      throw agentError("agent_invalid_configuration");
    }
    this.port = port;
    this.device = new DeviceState(stateDirectory);
    this.now = dependencies.now ?? Date.now;
    this.fetch = dependencies.fetchImpl ?? fetch;
    this.driverFactory = dependencies.driverFactory ?? null;
    this.runnerFactory = dependencies.runnerFactory ?? createSeatRunner;
    this.server = null;
    this.origin = null;
    this.closed = false;
    this.stopPromise = null;
    this.listening = null;
    this.bootId = randomUUID();
    this.pairs = new Map();
    this.grants = new Map();
    this.challenges = new Map();
    this.operations = new Map();
    this.localSessions = new Map();
    this.active = null;
    this.hostConnection = null;
    this.hostGeneration = 0;
    this.driverCleanup = Promise.resolve(true);
    this.driverCleanupOk = true;
    this.cleanupPending = 0;
    this.cleanupFailed = false;
    this.generation = 0;
  }
  sweep() {
    for (const map of [this.pairs, this.grants, this.challenges, this.operations, this.localSessions]) {
      for (const [key, entry] of map) {
        if (entry.expires <= this.now() && entry.pending !== true) map.delete(key);
      }
    }
    if (this.active && !this.grantValid(this.active.grant)) this.clearSeat();
    if (this.hostConnection && !this.grantValid(this.hostConnection.grant)) this.clearHost();
  }
  send(response, status, body, origin, extra = {}) {
    if (response.destroyed || response.writableEnded) return;
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "x-content-type-options": "nosniff", "content-length": Buffer.byteLength(payload),
      ...(origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {}), ...extra,
    });
    response.end(payload);
  }
  authenticate(request, origin) {
    const match = /^TokenGold ([0-9a-f-]{36})\.([A-Za-z0-9_-]{43,128})$/.exec(request.headers.authorization ?? "");
    const grant = match && this.grants.get(match[1]);
    if (!this.grantValid(grant) || grant.origin !== origin || !equal(grant.hash, hash(match[2]))) {
      throw agentError("agent_grant_rejected", 403);
    }
    return grant;
  }
  grantValid(grant) {
    return !!grant && this.grants.get(grant.id) === grant && grant.expires > this.now()
      && this.device.approved(grant.origin);
  }
  seatCurrent(seat) {
    return !!seat && !this.closed && this.active === seat && seat.generation === this.generation
      && !seat.controller.signal.aborted && this.grantValid(seat.grant);
  }
  hostCurrent(host) {
    return !!host && !this.closed && this.hostConnection === host && host.generation === this.hostGeneration
      && !host.controller.signal.aborted && this.grantValid(host.grant);
  }
  hostWorking() {
    return !!this.hostConnection && (this.hostConnection.state === "connecting" || this.hostConnection.testing === true);
  }
  seatBusy() {
    if (!this.active) return false;
    if (!["active", "material_accepted_waiting_driver"].includes(this.active.state) || this.active.testing || this.active.resuming) return true;
    try { return !!this.active.runner && this.active.runner.status().busy !== false; }
    catch { return true; }
  }
  watchHost(host) {
    host.expiryTimer = setTimeout(() => {
      if (this.hostConnection !== host) return;
      if (!this.hostCurrent(host)) void this.clearHost();
      else this.watchHost(host);
    }, Math.max(1, Math.min(1_000, host.grant.expires - this.now())));
    host.expiryTimer.unref?.();
  }
  watchSeat(seat) {
    // Expiry must cancel background work even when no browser polls status.
    seat.expiryTimer = setTimeout(() => {
      if (this.active !== seat) return;
      if (!this.seatCurrent(seat)) void this.clearSeat();
      else this.watchSeat(seat);
    }, Math.max(1, Math.min(1_000, seat.grant.expires - this.now())));
    seat.expiryTimer.unref?.();
  }
  begin(origin, body) {
    fields(body, "tokengold.agent.pair.begin.v1", ["request_id", "code_challenge", "challenge_method"]);
    const requestId = uuid(body.request_id);
    if (body.challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(body.code_challenge)) {
      throw agentError("agent_invalid_request");
    }
    let pair = [...this.pairs.values()].find((p) => p.origin === origin && p.requestId === requestId);
    if (pair && pair.hash !== body.code_challenge) throw agentError("agent_operation_conflict", 409);
    if (!pair) {
      if (this.pairs.size >= LIMITS.pairings
        || [...this.pairs.values()].filter((p) => p.origin === origin).length >= 5) throw agentError("agent_capacity", 429);
      pair = { id: randomUUID(), origin, requestId, hash: body.code_challenge,
        expires: this.now() + LIMITS.pairingMs, state: this.device.approved(origin) ? "approved_origin" : "pending_local_approval" };
      this.pairs.set(pair.id, pair);
    }
    return { ok: true, schema: "tokengold.agent.pair.pending.v1", pairing_id: pair.id,
      state: pair.state, expires_at: new Date(pair.expires).toISOString(), approval_url: `${this.origin}/pair/${pair.id}` };
  }
  complete(origin, id, body) {
    fields(body, "tokengold.agent.pair.complete.v1", ["request_id", "code_verifier"]);
    uuid(body.request_id);
    const pair = this.pairs.get(id);
    if (!pair || pair.origin !== origin || pair.expires <= this.now()
      || typeof body.code_verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(body.code_verifier)
      || !equal(pair.hash, hash(body.code_verifier))) throw agentError("agent_pairing_rejected", 403);
    if (pair.state === "denied") throw agentError("agent_pairing_rejected", 403);
    if (!["approved_origin", "approved"].includes(pair.state) || !this.device.approved(origin)) {
      throw agentError("agent_pairing_pending", 409);
    }
    if (!pair.grant) {
      if (this.grants.size >= LIMITS.grants) throw agentError("agent_capacity", 429);
      pair.grant = { id: randomUUID(), hash: pair.hash, origin, expires: this.now() + LIMITS.grantMs };
      this.grants.set(pair.grant.id, pair.grant);
    }
    return { ok: true, schema: "tokengold.agent.grant.v1", grant_id: pair.grant.id,
      expires_at: new Date(pair.grant.expires).toISOString() };
  }
  challenge(grant, body) {
    fields(body, "tokengold.agent.challenge.request.v1", ["request_id", "operation"]);
    uuid(body.request_id);
    if (!OPERATIONS.includes(body.operation)) throw agentError("agent_invalid_request");
    if (this.challenges.size >= LIMITS.challenges
      || [...this.challenges.values()].filter((c) => c.grantId === grant.id).length >= 16) {
      throw agentError("agent_capacity", 429);
    }
    const id = randomUUID(), nonce = secret(), expires = this.now() + LIMITS.nonceMs;
    this.challenges.set(id, { grantId: grant.id, operation: body.operation, hash: hash(nonce), expires });
    return { ok: true, schema: "tokengold.agent.challenge.v1", challenge_id: id, nonce,
      operation: body.operation, expires_at: new Date(expires).toISOString() };
  }
  status(origin, grant) {
    const own = this.active?.origin === origin && this.active.grant === grant ? this.active : null;
    let driverReady = false;
    if (own?.driver && own.state === "active") {
      try { driverReady = own.driver.status?.().state === "ready"; } catch { driverReady = false; }
    }
    const host = this.hostConnection;
    let hostReady = false;
    const ownHost = host?.grant === grant && this.hostCurrent(host) ? host : null;
    if (ownHost?.state === "connected") {
      try { hostReady = ownHost.driver.status().state === "ready"; } catch { /* Unproven readiness. */ }
    }
    const hostTest = hostReady && ownHost.aiTest === true;
    return { ok: true, schema: "tokengold.agent.status.v2", boot_id: this.bootId, agent: "ready",
      device: { enabled: this.device.value.enabled, trust: "approved_driver_not_verified" },
      host_connection: ownHost ? { state: ownHost.state, connection_id: ownHost.id,
        driver_ready: hostReady, ai_test: hostTest, test_id: hostTest ? ownHost.aiTestId : null }
        : { state: host ? "in_use" : "inactive", driver_ready: false, ai_test: false },
      seat: own ? { state: own.state, activation_id: own.id,
        ...(own.profileSnapshot ? { profile_revision: own.profileSnapshot.revision } : {}) }
        : { state: this.active ? "in_use" : "inactive" },
      gates: { loopback: true, origin_grant: true,
        seat_credential: ["material_accepted_waiting_driver", "active"].includes(own?.state),
        driver: driverReady, ai_test: driverReady && own?.aiTest === true }, manual_fallback: true };
  }
  clearSeat() {
    this.generation += 1;
    const seat = this.active;
    this.active = null;
    if (!seat) return this.driverCleanup;
    clearTimeout(seat.expiryTimer);
    seat.controller.abort();
    seat.connection = null;
    seat.aiTest = false;
    seat.aiTestId = null;
    // Closing the driver in parallel interrupts its current turn; waiting for
    // runner.stop first could otherwise leave stop waiting on that same turn.
    return this.trackCleanup([seat.runner ? () => seat.runner.stop() : null, seat.driver ? () => seat.driver.close() : null]);
  }
  clearHost() {
    this.hostGeneration += 1;
    const host = this.hostConnection;
    this.hostConnection = null;
    if (!host) return this.driverCleanup;
    clearTimeout(host.expiryTimer);
    host.controller.abort();
    host.aiTest = false;
    host.aiTestId = null;
    return this.trackCleanup([host.driver ? () => host.driver.close() : null]);
  }
  clearResources(origin) {
    if (!origin || this.active?.origin === origin) this.clearSeat();
    if (!origin || this.hostConnection?.origin === origin) this.clearHost();
    return this.driverCleanup;
  }
  trackCleanup(actions) {
    this.cleanupPending++;
    this.driverCleanupOk = false;
    const cleanup = Promise.all(actions.map(async (action) => {
      if (!action) return true;
      try {
        return (await action())?.cleanup_ok === true;
      } catch { return false; }
    })).then((results) => results.every(Boolean));
    this.driverCleanup = Promise.all([this.driverCleanup, cleanup]).then(([previous, current]) => {
      this.cleanupPending--;
      this.cleanupFailed ||= !previous || !current;
      this.driverCleanupOk = !this.cleanupFailed && this.cleanupPending === 0;
      return !this.cleanupFailed;
    });
    return this.driverCleanup;
  }
  async connectHost(grant) {
    if (!this.driverFactory) throw agentError("agent_driver_not_ready", 409);
    if (!this.driverCleanupOk) throw agentError("agent_cleanup_failed", 503);
    if (this.hostWorking() || this.seatBusy() || (this.active && this.active.grant !== grant)) {
      throw agentError("agent_driver_in_use", 409);
    }
    const old = this.hostConnection;
    if (old) {
      if (old.grant === grant && this.hostCurrent(old) && old.driver.status().state === "ready") {
        return { ok: true, schema: "tokengold.agent.host.connection.v1", connection_id: old.id, state: "connected" };
      }
      if (old.origin !== grant.origin || this.active) throw agentError("agent_driver_in_use", 409);
      const cleaning = this.clearHost(), generation = this.hostGeneration;
      if (!(await cleaning)) throw agentError("agent_cleanup_failed", 503);
      if (this.closed || !this.grantValid(grant)) throw agentError("agent_activation_cancelled", 409);
      if (this.hostConnection || this.active || this.hostGeneration !== generation || !this.driverCleanupOk) {
        throw agentError("agent_driver_in_use", 409);
      }
    }
    const host = { id: randomUUID(), origin: grant.origin, grant, state: "connecting",
      controller: new AbortController(), generation: ++this.hostGeneration, aiTest: false, aiTestId: null };
    this.hostConnection = host;
    this.watchHost(host);
    try {
      const driver = this.driverFactory({ taskStore: {
        load: () => this.device.readGameTask(), save: (value) => this.device.saveGameTask(value),
      } });
      host.driver = driver;
      if (!driver || ["connect", "evaluate", "testAiResponse", "status", "close"].some((key) => typeof driver[key] !== "function")) {
        throw agentError("agent_driver_invalid");
      }
      await driver.connect({ signal: host.controller.signal });
      if (!this.hostCurrent(host)) throw agentError("agent_activation_cancelled", 409);
      if (driver.status().state !== "ready") throw agentError("agent_driver_failed", 502);
      host.state = "connected";
      return { ok: true, schema: "tokengold.agent.host.connection.v1", connection_id: host.id, state: host.state };
    } catch (error) {
      if (this.hostConnection === host && !(await this.clearHost())) throw agentError("agent_cleanup_failed", 503);
      if (error?.agentError) throw error;
      throw driverFailure(error, error?.code === "driver_cancelled" ? "agent_activation_cancelled" : "agent_driver_failed");
    }
  }
  async activate(grant, body) {
    const origin = grant.origin;
    let profileSnapshot;
    let configurationRevision;
    if (Object.hasOwn(body, "profile_binding")) {
      const binding = validateAiProfileBinding(body.profile_binding);
      const profile = this.device.readAiProfile();
      if (profile?.profile_id !== binding.profile_id || profile?.revision !== binding.revision) {
        throw agentError("agent_profile_conflict", 409);
      }
      profileSnapshot = resolveAiProfile(profile, "holdem");
      configurationRevision = binding.configuration_revision;
    }
    let connection;
    try { connection = parseModelConnection(JSON.stringify(body.connection), { explicitOrigin: origin }); }
    catch { throw agentError("agent_invalid_request"); }
    if (this.active) throw agentError("agent_seat_in_use", 409);
    if (!this.driverCleanupOk) throw agentError("agent_cleanup_failed", 503);
    if (this.hostWorking()) throw agentError("agent_driver_in_use", 409);
    const seat = { id: randomUUID(), origin, grant, state: "validating", connection, profileSnapshot,
      controller: new AbortController(), generation: ++this.generation };
    this.active = seat;
    this.watchSeat(seat);
    try {
      await checkTable(connection, seat.controller.signal, this.fetch);
      if (!this.seatCurrent(seat)) {
        throw agentError("agent_activation_cancelled", 409);
      }
      if (this.driverFactory) {
        let driver;
        try {
          driver = this.driverFactory({
            taskStore: this.device.seatGameTaskStore(connection),
          });
          seat.driver = driver;
          if (!driver || typeof driver.connect !== "function" || typeof driver.testAiResponse !== "function"
            || typeof driver.evaluate !== "function" || typeof driver.close !== "function" || typeof driver.status !== "function") {
            throw agentError("agent_driver_invalid");
          }
          await driver.connect({ signal: seat.controller.signal });
          if (!this.seatCurrent(seat)) throw agentError("agent_activation_cancelled", 409);
          if (driver.status().state !== "ready") throw agentError("agent_driver_failed");
          const runner = this.runnerFactory({
            connection,
            driver,
            ...(profileSnapshot ? { profileSnapshot, configurationRevision } : {}),
            fetchImpl: this.fetch,
            isAuthorized: () => this.seatCurrent(seat),
            isAvailable: () => seat.testing !== true && seat.resuming !== true && !this.hostWorking() && this.driverCleanupOk,
            onFatal: () => { if (this.active === seat) void this.clearSeat(); },
          });
          seat.runner = runner;
          if (!runner || typeof runner.start !== "function" || typeof runner.stop !== "function"
            || typeof runner.status !== "function") {
            throw agentError("agent_driver_invalid");
          }
          seat.state = "active";
          seat.aiTest = false;
          const running = runner.start();
          Promise.resolve(running).catch(() => { if (this.active === seat) void this.clearSeat(); });
        } catch (error) {
          if (error?.agentError) throw error;
          throw driverFailure(error, error?.code === "driver_cancelled" ? "agent_activation_cancelled"
            : error?.code === "driver_configuration_invalid" ? "agent_driver_invalid" : "agent_driver_failed");
        }
      } else {
        seat.state = "material_accepted_waiting_driver";
      }
      if (!this.seatCurrent(seat)) throw agentError("agent_activation_cancelled", 409);
      return { ok: true, schema: "tokengold.agent.seat.activation.v1",
        activation_id: seat.id, state: seat.state,
        ...(profileSnapshot ? { profile_revision: profileSnapshot.revision } : {}) };
    } catch (error) {
      if (this.active === seat && !(await this.clearSeat())) throw agentError("agent_cleanup_failed", 503);
      throw error;
    }
  }
  async resumeSeat(grant, body) {
    let connection;
    try { connection = parseModelConnection(JSON.stringify(body.connection), { explicitOrigin: grant.origin }); }
    catch { throw agentError("agent_invalid_request"); }
    const seat = this.active, host = this.hostConnection;
    if (!this.seatCurrent(seat) || seat.origin !== grant.origin || !seat.connection
      || connection.origin !== seat.connection.origin || !equal(connection.token, seat.connection.token)) {
      throw agentError("agent_activation_rejected", 403);
    }
    if (!this.driverCleanupOk) throw agentError("agent_cleanup_failed", 503);
    if (!["active", "material_accepted_waiting_driver"].includes(seat.state) || seat.testing || seat.resuming
      || this.hostWorking() || (host && (!this.hostCurrent(host) || host.grant !== seat.grant))) {
      throw agentError("agent_driver_in_use", 409);
    }
    const previousGrant = seat.grant, hostGeneration = this.hostGeneration;
    const deadline = this.now() + LIMITS.checkMs;
    seat.resuming = true;
    try {
      await checkTable(connection, seat.controller.signal, this.fetch);
      if (this.now() >= deadline) throw agentError("agent_table_check_failed", 502);
      if (!this.seatCurrent(seat) || seat.grant !== previousGrant || !this.grantValid(grant)
        || this.hostConnection !== host || this.hostGeneration !== hostGeneration
        || (host && (!this.hostCurrent(host) || host.grant !== previousGrant)) || !this.driverCleanupOk) {
        throw agentError("agent_activation_cancelled", 409);
      }
      // No await between validating and transferring ownership. The same
      // runner, frozen persona and any already-started turn remain in place.
      seat.grant = grant;
      seat.aiTest = false; seat.aiTestId = null;
      if (host) { host.grant = grant; host.aiTest = false; host.aiTestId = null; }
      return { ok: true, schema: "tokengold.agent.seat.activation.v1", activation_id: seat.id, state: seat.state,
        ...(seat.profileSnapshot ? { profile_revision: seat.profileSnapshot.revision } : {}) };
    } finally { seat.resuming = false; }
  }
  operation(grant, body, operation) {
    const extra = operation === "seat.activate" ? ["connection", ...(Object.hasOwn(body ?? {}, "profile_binding") ? ["profile_binding"] : [])]
      : operation === "seat.resume" ? ["connection"]
      : operation === "seat.revoke" ? ["activation_id"]
      : operation === "profile.save" ? ["content", "expected_revision"]
        : operation === "profile.restore" ? ["revision", "expected_revision"] : [];
    const schema = { "seat.activate": "seat.activate", "seat.resume": "seat.resume", "seat.revoke": "seat.revoke",
      "origin.disconnect": "origin.disconnect", "host.connect": "host.connect", "ai.test": "ai.test",
      "profile.save": "profile.save", "profile.restore": "profile.restore" }[operation];
    fields(body, `tokengold.agent.${schema}.v1`, ["operation_id", "challenge_id", "nonce", ...extra]);
    uuid(body.operation_id); uuid(body.challenge_id);
    if (operation === "seat.activate" && Object.hasOwn(body, "profile_binding")) validateAiProfileBinding(body.profile_binding);
    if (operation === "seat.resume") {
      // Validate before recursive fingerprinting; a deep malformed connection
      // must be rejected, not treated as arbitrary operation data.
      try { parseModelConnection(JSON.stringify(body.connection), { explicitOrigin: grant.origin }); }
      catch { throw agentError("agent_invalid_request"); }
    }
    if (operation === "seat.revoke") uuid(body.activation_id);
    // Fingerprints recurse through plain data. Reject malformed profile trees
    // and scalar fields first, rather than letting a small/deep JSON body overflow.
    if (typeof body.nonce !== "string") throw agentError("agent_challenge_rejected", 403);
    if (operation === "profile.save" || operation === "profile.restore") {
      if (!Number.isSafeInteger(body.expected_revision) || body.expected_revision < 0
        || (operation === "profile.restore" && (!Number.isSafeInteger(body.revision) || body.revision < 1))) {
        throw agentError("agent_profile_invalid", 400);
      }
      if (operation === "profile.save") validateAiProfileContent(body.content);
    }
    const key = `${grant.id}:${body.operation_id}`, fingerprint = digest(body);
    const old = this.operations.get(key);
    if (old) {
      if (old.hash !== fingerprint || old.operation !== operation) throw agentError("agent_operation_conflict", 409);
      return old.promise.then((result) => {
        if (operation === "profile.save" || operation === "profile.restore") {
          const current = this.device.readAiProfile();
          if (current?.profile_id !== result.profile.profile_id || current?.revision !== result.profile.revision) {
            throw agentError("agent_profile_conflict", 409);
          }
        }
        if ((["seat.activate", "seat.resume"].includes(operation) && (this.active?.id !== result.activation_id
          || this.active?.grant !== grant || !this.seatCurrent(this.active)))
          || (operation === "host.connect" && (!this.hostCurrent(this.hostConnection)
            || this.hostConnection.grant !== grant || this.hostConnection.id !== result.connection_id
            || this.hostConnection.state !== "connected" || this.hostConnection.driver.status().state !== "ready"))
          || (operation === "ai.test" && !this.testReceiptCurrent(grant, result))) {
          throw agentError("agent_activation_cancelled", 409);
        }
        return result;
      });
    }
    const challenge = this.challenges.get(body.challenge_id);
    if (!challenge || challenge.grantId !== grant.id || challenge.operation !== operation
      || challenge.expires <= this.now() || typeof body.nonce !== "string"
      || !equal(challenge.hash, hash(body.nonce))) throw agentError("agent_challenge_rejected", 403);
    if (this.operations.size >= LIMITS.operations) throw agentError("agent_capacity", 429);
    this.challenges.delete(body.challenge_id);
    const entry = { hash: fingerprint, operation, expires: this.now() + LIMITS.operationMs, pending: true };
    this.operations.set(key, entry);
    entry.promise = Promise.resolve().then(async () => {
      if (this.closed || !this.grantValid(grant)) throw agentError("agent_grant_rejected", 403);
      if (operation === "profile.save" || operation === "profile.restore") {
        const profile = operation === "profile.save"
          ? this.device.saveAiProfile(body.content, { expectedRevision: body.expected_revision })
          : this.device.restoreAiProfile(body.revision, { expectedRevision: body.expected_revision });
        return { ok: true, schema: "tokengold.agent.profile.result.v1", profile };
      }
      if (operation === "seat.activate") return this.activate(grant, body);
      if (operation === "seat.resume") return this.resumeSeat(grant, body);
      if (operation === "host.connect") return this.connectHost(grant);
      if (operation === "seat.revoke") {
        if (!this.active || this.active.origin !== grant.origin || this.active.grant !== grant || this.active.id !== body.activation_id) {
          throw agentError("agent_activation_rejected", 403);
        }
        if (!(await this.clearSeat())) throw agentError("agent_cleanup_failed", 503);
      } else if (operation === "ai.test") {
        return this.testAi(grant, body);
      } else {
        const cleaning = this.clearResources(grant.origin);
        for (const [id, g] of this.grants) if (g.origin === grant.origin) this.grants.delete(id);
        for (const [id, pair] of this.pairs) if (pair.origin === grant.origin) this.pairs.delete(id);
        let persistenceError;
        try { this.device.disconnectOrigin(grant.origin); }
        catch (error) {
          this.device.value.approved_origins = this.device.value.approved_origins.filter((item) => item !== grant.origin);
          persistenceError = error;
        }
        const cleanupOk = await cleaning;
        if (!cleanupOk) throw agentError("agent_cleanup_failed", 503);
        if (persistenceError) throw persistenceError;
      }
      return { ok: true, state: "inactive", cleanup_ok: true };
    }).finally(() => { entry.pending = false; });
    return entry.promise;
  }
  testReceiptCurrent(grant, result) {
    const device = result.scope === "device", owner = device ? this.hostConnection : this.active;
    return !!owner && (device ? this.hostCurrent(owner) && owner.id === result.connection_id : this.seatCurrent(owner))
      && owner.grant === grant && owner.aiTest === true && owner.aiTestId === result.test_id;
  }
  async testAi(grant) {
    const device = !!this.hostConnection;
    const seat = device ? this.hostConnection : this.active;
    if (device && (seat.grant !== grant || this.hostWorking() || this.seatBusy())) {
      throw agentError("agent_driver_in_use", 409);
    }
    if (!this.driverCleanupOk) throw agentError("agent_cleanup_failed", 503);
    if (!seat || seat.grant !== grant || !(device ? this.hostCurrent(seat) : this.seatCurrent(seat))
      || seat.state !== (device ? "connected" : "active") || !seat.driver
      || seat.testing || (!device && (seat.resuming || seat.runner.status().busy !== false))) {
      throw agentError("agent_driver_not_ready", 409);
    }
    seat.aiTest = false;
    seat.aiTestId = null;
    seat.testing = true;
    try {
      const result = await seat.driver.testAiResponse({ signal: seat.controller.signal });
      if (!result || result.status !== "completed" || result.visibility !== "private"
        || typeof result.text !== "string" || result.text.trim().length === 0 || result.text.length > 4096
        || typeof result.test_id !== "string" || !UUID.test(result.test_id)
        || !Number.isSafeInteger(result.response_elapsed_ms) || result.response_elapsed_ms < 0
        || !result.runtime || typeof result.runtime !== "object" || Array.isArray(result.runtime)
        || Object.keys(result.runtime).length !== 5
        || ["host", "model", "model_provider", "reasoning_effort", "source"].some((key) =>
          typeof result.runtime[key] !== "string" || result.runtime[key].length === 0
            || result.runtime[key].length > 256 || /[\0\r\n]/.test(result.runtime[key]))) {
        throw new Error("invalid private test result");
      }
      // A model's prose is not a trusted place to hide control metadata.
      const text = result.text.toLowerCase();
      if ([result.test_id, seat.id, grant.id].some((id) => text.includes(id.toLowerCase()))) {
        throw new Error("private control id echoed");
      }
      if (!(device ? this.hostCurrent(seat) : this.seatCurrent(seat))) {
        throw agentError("agent_activation_cancelled", 409);
      }
      seat.aiTest = true;
      seat.aiTestId = result.test_id;
      return {
        ok: true, schema: `tokengold.agent.ai.test.result.v${device ? 2 : 1}`, status: result.status,
        ...(device ? { scope: "device", connection_id: seat.id } : {}),
        visibility: result.visibility, text: result.text,
        test_id: result.test_id, response_elapsed_ms: result.response_elapsed_ms,
        runtime: result.runtime,
      };
    } catch (error) {
      seat.aiTest = false;
      seat.aiTestId = null;
      if ((device ? this.hostConnection : this.active) === seat
        && !(await (device ? this.clearHost() : this.clearSeat()))) throw agentError("agent_cleanup_failed", 503);
      if (error?.agentError) throw error;
      throw driverFailure(error, "agent_ai_test_failed");
    } finally {
      seat.testing = false;
    }
  }
  localPage(request, response, id) {
    const pair = id ? this.pairs.get(id) : null;
    if (id && !pair) throw agentError("agent_pairing_rejected", 403);
    if (request.headers["sec-fetch-dest"] && request.headers["sec-fetch-dest"] !== "document") {
      throw agentError("agent_local_rejected", 403);
    }
    if (this.localSessions.size >= LIMITS.localSessions) throw agentError("agent_capacity", 429);
    const cookie = secret(), csrf = secret(), nonce = secret();
    this.localSessions.set(hash(cookie), { csrf: hash(csrf), pairingId: id ?? null, expires: this.now() + LIMITS.localSessionMs });
    const path = id ? `/v1/local/pairings/${id}/decision` : "/v1/local/device/disable";
    const intro = pair
      ? `<h1>连接 TokenGold</h1><p>允许这个网页使用本机 TokenGold Agent：</p><p><strong>${escapeHtml(pair.origin)}</strong></p><p>首次允许会启用本机游戏连接权限；模型任务仍受本机 driver 配置和本席授权约束。</p><p>允许后，这个网页也可以读取、保存和恢复本机 AI 基础档案（昵称、头像文字、人格与游戏偏好）。保存档案不会自动发送到牌桌，也不会调用模型。</p>`
        + "<p>此批准适用于 TokenGold 平台的可信好友测试。设备连接后，进入并确认房间公开范围时，会自动接入你的本席 AI：读取自己的底牌和公开牌局/聊天，以 AI 身份公开回复并消耗宿主额度，不能替你下注。会读取已保存档案，不采用未保存草稿。可在设置中断开本网页授权，或在本机管理页关闭设备连接；旧版批准需要重新确认一次。</p>"
      : "<h1>本机 TokenGold Agent</h1><p>关闭设备连接会撤销所有网页授权，并清除当前本地席位。</p>";
    const payload = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>TokenGold 本机授权</title><body>${intro}<button id="approve">${pair ? "允许连接" : "关闭设备连接"}</button>${pair ? '<button id="deny">拒绝</button>' : ""}<p id="result" role="status"></p><script nonce="${nonce}">
const csrf=${JSON.stringify(csrf)}, route=${JSON.stringify(path)};
async function decide(decision) {
  document.querySelectorAll('button').forEach(b=>b.disabled=true);
  try {
    const r=await fetch(route,{method:'POST',headers:{'content-type':'application/json','x-tokengold-agent-protocol':'1'},body:JSON.stringify({csrf_token:csrf,decision})});
    const receipt=await r.json().catch(()=>null);
    document.getElementById('result').textContent=r.ok&&receipt?.ok===true?'已处理，可以关闭此页。':'操作失败，请重新打开本机确认页。';
  } catch {document.getElementById('result').textContent='本机服务不可达。';}
}
document.getElementById('approve').onclick=()=>decide(${JSON.stringify(pair ? "approve" : "disable")});
const deny=document.getElementById('deny'); if(deny) deny.onclick=()=>decide('deny');
</script></body></html>`;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "set-cookie": `tg_agent_local=${cookie}; HttpOnly; SameSite=Strict; Path=/`,
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      "x-frame-options": "DENY", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" });
    response.end(payload);
  }
  async localDecision(request, id, body) {
    if (!body || Array.isArray(body) || Object.keys(body).length !== 2
      || typeof body.csrf_token !== "string" || !["approve", "deny", "disable"].includes(body.decision)) {
      throw agentError("agent_local_rejected", 403);
    }
    const cookies = (request.headers.cookie ?? "").split(";").map((c) => c.trim()).filter((c) => c.startsWith("tg_agent_local="));
    const session = cookies.length === 1 && this.localSessions.get(hash(cookies[0].slice("tg_agent_local=".length)));
    if (!session || session.expires <= this.now() || session.pairingId !== (id ?? null)
      || !equal(session.csrf, hash(body.csrf_token))) {
      throw agentError("agent_local_rejected", 403);
    }
    this.localSessions.delete(hash(cookies[0].slice("tg_agent_local=".length)));
    if (id) {
      const pair = this.pairs.get(id);
      if (!pair || pair.expires <= this.now() || pair.state !== "pending_local_approval" || body.decision === "disable") {
        throw agentError("agent_pairing_rejected", 403);
      }
      if (body.decision === "approve") this.device.approve(pair.origin);
      pair.state = body.decision === "approve" ? "approved" : "denied";
    } else {
      if (body.decision !== "disable") throw agentError("agent_local_rejected", 403);
      // Stop local use first even if the durable revocation fails.
      const cleaning = this.clearResources(); this.grants.clear(); this.pairs.clear();
      let persistenceError;
      try { this.device.disable(); }
      catch (error) { this.device.value.enabled = false; persistenceError = error; }
      const cleanupOk = await cleaning;
      if (!cleanupOk) throw agentError("agent_cleanup_failed", 503);
      if (persistenceError) throw persistenceError;
    }
    return { ok: true };
  }
  async handle(request, response) {
    let origin = null;
    try {
      if (this.closed) throw agentError("agent_unavailable", 503);
      this.sweep();
      const headers = request.rawHeaders.map((h, i) => i % 2 === 0 ? h.toLowerCase() : null).filter(Boolean);
      if (request.headers.host !== `127.0.0.1:${this.port}`
        || ["host", "origin", "authorization", "content-type", "x-tokengold-agent-protocol"].some((h) => headers.filter((x) => x === h).length > 1)
        || headers.some((h) => h === "forwarded" || h.startsWith("x-forwarded-"))) throw agentError("agent_host_rejected", 403);
      if (request.headers.origin !== undefined) origin = originValue(request.headers.origin);
      const url = new URL(request.url, this.origin);
      if (url.origin !== this.origin || url.search || url.hash || !request.url.startsWith("/")) {
        throw agentError("agent_invalid_request");
      }
      const route = url.pathname;
      const complete = /^\/v1\/pairings\/([0-9a-f-]{36})\/complete$/.exec(route);
      const page = /^\/pair\/([0-9a-f-]{36})$/.exec(route);
      const decision = /^\/v1\/local\/pairings\/([0-9a-f-]{36})\/decision$/.exec(route);
      const local = decision || route === "/v1/local/device/disable";
      const publicRoute = route === "/v1/discovery" || route === "/v1/pairings/begin" || complete;
      const protectedRoute = ["/v1/status", "/v1/challenges", "/v1/seats/activate", "/v1/seats/resume", "/v1/seats/revoke",
        "/v1/origin/disconnect", "/v1/diagnostics/check", "/v1/host/connect", "/v1/ai/test",
        "/v1/profile/read", "/v1/profile/save", "/v1/profile/restore"].includes(route);
      if (request.method === "GET" && (page || route === "/")) {
        if (origin && origin !== this.origin) throw agentError("agent_local_rejected", 403);
        return this.localPage(request, response, page?.[1]);
      }
      if (!publicRoute && !protectedRoute && !local) throw agentError("agent_route_rejected", 404);
      if (request.method === "OPTIONS") {
        if (!origin || local || (!publicRoute && !this.device.approved(origin))) throw agentError("agent_origin_rejected", 403);
        const expected = route === "/v1/discovery" ? "GET" : "POST";
        const requested = (request.headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map((h) => h.trim()).filter(Boolean);
        if (request.headers["access-control-request-method"] !== expected
          || requested.some((h) => !["content-type", "x-tokengold-agent-protocol", "authorization"].includes(h))) {
          throw agentError("agent_invalid_request");
        }
        return this.send(response, 200, { ok: true }, origin, {
          "access-control-allow-methods": expected,
          "access-control-allow-headers": "Content-Type, X-TokenGold-Agent-Protocol, Authorization",
          ...(request.headers["access-control-request-private-network"] === "true" ? { "access-control-allow-private-network": "true" } : {}),
        });
      }
      if (route === "/v1/discovery" && request.method === "GET") {
        return this.send(response, 200, { ok: true, schema: "tokengold.agent.discovery.v1", protocol: { min: 1, max: 1 },
          agent_version: "0.1.0", boot_id: this.bootId,
          origin_state: origin && this.device.approved(origin) ? "approved" : "approval_required",
           capabilities: { seat_activation: true, driver: this.driverFactory !== null,
             ai_test: this.driverFactory !== null, device_connection: this.driverFactory !== null,
             auto_seat_binding: this.driverFactory !== null, seat_recovery: true } }, origin);
      }
      if (request.method !== "POST" || !origin || request.headers["x-tokengold-agent-protocol"] !== AGENT_PROTOCOL
        || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers["content-type"] ?? "")) {
        throw agentError("agent_invalid_request");
      }
      if (local && origin !== this.origin) throw agentError("agent_local_rejected", 403);
      const grant = protectedRoute ? this.authenticate(request, origin) : null;
      if (Number(request.headers["content-length"]) > LIMITS.bodyBytes) throw agentError("agent_body_rejected", 413);
      const body = await readBody(request);
      if (this.closed) throw agentError("agent_unavailable", 503);
      if (grant && this.authenticate(request, origin) !== grant) throw agentError("agent_grant_rejected", 403);
      let result;
      if (local) result = await this.localDecision(request, decision?.[1], body);
      else if (route === "/v1/pairings/begin") result = this.begin(origin, body);
      else if (complete) result = this.complete(origin, complete[1], body);
      else if (route === "/v1/challenges") result = this.challenge(grant, body);
      else if (route === "/v1/profile/read") {
        fields(body, "tokengold.agent.profile.read.v1", ["request_id"]); uuid(body.request_id);
        result = { ok: true, schema: "tokengold.agent.profile.result.v1", profile: this.device.readAiProfile() };
      }
      else if (route === "/v1/status" || route === "/v1/diagnostics/check") {
        fields(body, "tokengold.agent.status.request.v1", ["request_id"]); uuid(body.request_id);
        if (route === "/v1/diagnostics/check" && this.active?.origin === origin && this.active.grant === grant) {
          const seat = this.active;
          try { await checkTable(seat.connection, seat.controller.signal, this.fetch); }
          catch (error) {
            if (this.active === seat && !(await this.clearSeat())) throw agentError("agent_cleanup_failed", 503);
            throw error;
          }
          if (!this.seatCurrent(seat)) throw agentError("agent_activation_cancelled", 409);
        }
        result = this.status(origin, grant);
      } else {
        const op = { "/v1/seats/activate": "seat.activate", "/v1/seats/resume": "seat.resume", "/v1/seats/revoke": "seat.revoke",
          "/v1/origin/disconnect": "origin.disconnect", "/v1/host/connect": "host.connect", "/v1/ai/test": "ai.test",
          "/v1/profile/save": "profile.save", "/v1/profile/restore": "profile.restore" }[route];
        if (!op) throw agentError("agent_route_rejected", 404);
        result = await this.operation(grant, body, op);
      }
      if (this.closed) throw agentError("agent_unavailable", 503);
      if (grant && route !== "/v1/origin/disconnect") this.authenticate(request, origin);
      return this.send(response, 200, result, local ? null : origin);
    } catch (error) {
      const failure = error?.agentError ? error : agentError("agent_internal_error", 500);
      this.send(response, failure.status, { ok: false, code: failure.code }, origin);
    }
  }
  async start() {
    if (this.server || this.closed) throw agentError("agent_unavailable", 503);
    this.device.open();
    this.server = http.createServer((req, res) => { void this.handle(req, res); });
    this.server.maxConnections = 128;
    this.server.headersTimeout = 5_000;
    this.server.requestTimeout = 5_000;
    this.server.keepAliveTimeout = 1_000;
    try {
      this.listening = new Promise((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(this.port, "127.0.0.1", resolve);
      });
      await this.listening;
      if (this.closed) throw agentError("agent_unavailable", 503);
      this.port = this.server.address().port;
      this.origin = `http://127.0.0.1:${this.port}`;
       return { origin: this.origin, driver_ready: this.driverFactory !== null };
    } catch {
      await this.stop();
      throw agentError("agent_listen_failed", 503);
    }
  }
  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.closed = true;
    this.clearResources();
    this.pairs.clear(); this.grants.clear(); this.challenges.clear(); this.localSessions.clear();
    this.stopPromise = (async () => {
      await this.listening?.catch(() => {});
      const cleanupOk = await this.driverCleanup;
      if (this.server?.listening) {
        await new Promise((resolve) => {
          this.server.close(resolve);
          this.server.closeAllConnections();
        });
      }
      this.operations.clear();
      // Unknown host/turn cleanup must not release this directory to a new
      // Agent, even if writing the driver's durable fence also failed.
      if (cleanupOk) this.device.close();
      return { cleanup_ok: cleanupOk };
    })();
    return this.stopPromise;
  }
}
module.exports = { LocalAgent, checkTable };
