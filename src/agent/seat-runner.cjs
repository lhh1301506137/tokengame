"use strict";

const { createTableModelClient } = require("./table-model-client.cjs");
const { copyResolvedAiProfile } = require("../shared/ai-profile.cjs");

const DEFAULT_POLL_MS = 250;
const DEFAULT_TURN_MS = 25_000;
// Only ai.start has these explicit no-start refusals. SeatAiStore checks them
// before consuming the intent or creating a turn; HTTP status alone proves neither.
const NO_START_REFUSALS = Object.freeze({
  seat_ai_off: 409,
  intent_not_found: 404,
  intent_claim_superseded: 409,
  seat_turn_already_active: 409,
  evaluation_cooldown: 429,
  ai_hand_quota_exhausted: 429,
});

function runnerError(code) {
  return Object.assign(new Error(code), { code, agentRunnerError: true });
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalize(output) {
  if (!record(output) || !record(output.output)) throw runnerError("agent_ai_test_failed");
  const decision = output.output;
  if (decision.kind === "silent" && Object.keys(decision).length === 1) {
    return { decision: "silent" };
  }
  if (decision.kind === "public_speech" && Object.keys(decision).length === 2
    && typeof decision.text === "string" && decision.text.trim().length > 0 && decision.text.length <= 4096
    && [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(decision.text)].length <= 140) {
    return { decision: "public_speech", text: decision.text };
  }
  throw runnerError("agent_ai_test_failed");
}

function createSeatRunner({
  connection,
  driver,
  fetchImpl,
  aiProfile = {},
  profileSnapshot,
  configurationRevision,
  pollMs = DEFAULT_POLL_MS,
  turnTimeoutMs = DEFAULT_TURN_MS,
  isAuthorized = () => true,
  isAvailable = () => true,
  onFatal = () => {},
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  if (!driver || typeof driver.evaluate !== "function" || typeof isAuthorized !== "function"
    || typeof isAvailable !== "function" || typeof onFatal !== "function") throw runnerError("agent_driver_invalid");
  if (!Number.isSafeInteger(pollMs) || pollMs < 10 || pollMs > 5_000
    || !Number.isSafeInteger(turnTimeoutMs) || turnTimeoutMs < 1 || turnTimeoutMs > 25_000) {
    throw runnerError("agent_driver_invalid");
  }
  const table = createTableModelClient({ connection, fetchImpl });
  let profile = null;
  if (profileSnapshot !== undefined || configurationRevision !== undefined) {
    try {
      profile = copyResolvedAiProfile(profileSnapshot);
      if (!Number.isSafeInteger(configurationRevision) || configurationRevision < 1) throw new Error("revision");
    } catch { throw runnerError("agent_profile_binding_mismatch"); }
  }
  const responseTimeoutMs = profile ? Math.min(turnTimeoutMs, profile.behavior.max_wait_ms) : turnTimeoutMs;
  let stopped = false;
  let fatalCode = null;
  let running = null;
  let inFlight = null;
  let stopPromise = null;
  let timer = null;
  let resolveWait = null;
  let controller = null;
  let cleanupOk = true;
  let stage = "idle";

  function interrupt() {
    stopped = true;
    controller?.abort();
    if (timer !== null) clearTimeoutImpl(timer);
    timer = null;
    resolveWait?.();
    resolveWait = null;
  }

  function fatal(code) {
    if (fatalCode !== null) return;
    fatalCode = code;
    interrupt();
    // The owner may begin stop()/driver.close() here. Do not await the tick's
    // own cleanup, and never forward an upstream exception or model text.
    try { onFatal(code); } catch { /* The terminal fence remains in force. */ }
  }

  function authorized() {
    if (stopped) return false;
    try { if (isAuthorized() === true) return true; } catch { /* Fail closed. */ }
    fatal("agent_grant_rejected");
    return false;
  }

  function accepted(reply) {
    if (reply.ok) return true;
    fatal([401, 403].includes(reply.body.status) ? "agent_grant_rejected" : "agent_table_command_failed");
    return false;
  }

  async function runTick() {
    const outcome = { claimed: 0, resolved: 0 };
    if (!authorized()) return outcome;
    try {
      const available = isAvailable();
      if (available === false) return outcome;
      if (available !== true) { fatal("agent_driver_failed"); return outcome; }
    }
    catch { fatal("agent_driver_failed"); return outcome; }
    controller = new AbortController();
    let turnId = null;
    let resolveAttempted = false;
    let startPending = false;

    async function resolveOnce(decision, cleanup = false) {
      if (resolveAttempted) return;
      resolveAttempted = true;
      stage = cleanup ? "cleanup" : "resolve";
      const reply = await table.call("ai.resolve", { turn_id: turnId, ...decision },
        cleanup ? {} : { signal: controller.signal });
      if (!accepted(reply)) return;
      cleanupOk = true;
      outcome.resolved += 1;
      authorized(); // Expiry after an acknowledged effect stops the next tick; it cannot undo the effect.
    }

    try {
      stage = "claim";
      const claim = await table.call("ai.take_intents", {}, { signal: controller.signal });
      if (!authorized() || !accepted(claim)) return outcome;
      const intents = claim.body.result.intents;
      outcome.claimed = intents.length;
      if (intents.length === 0 || !authorized()) return outcome;
      stage = "start";
      startPending = true;
      cleanupOk = false;
      const started = await table.call("ai.start", { intent_id: intents[0].intent_id }, { signal: controller.signal });
      startPending = false;
      if (!started.ok) {
        if (NO_START_REFUSALS[started.body.code] === started.body.status) {
          cleanupOk = true;
          authorized();
          // Discard this claim. A later tick must ask the authority for work
          // again, including a fresh claim if it reissues the same intent ID.
          // Do not clear another active turn or retry this start in-place.
          return outcome;
        }
        // Even a credential refusal may follow the start effect at the host's
        // final authorization check. Without a known turn, cleanup stays unknown.
        accepted(started);
        return outcome;
      }
      turnId = started.body.result.started.turn_id;
      if (!authorized()) {
        await resolveOnce({ decision: "silent" }, true);
        return outcome;
      }
      const modelContext = started.body.result.model_context;
      if (profile) {
        const configuration = modelContext.source_event?.ai_configuration;
        if (!record(configuration) || configuration.revision !== configurationRevision
          || configuration.name !== profile.identity.name || configuration.avatar !== profile.identity.avatar
          || configuration.response_timeout_ms !== profile.behavior.max_wait_ms
          || !Number.isSafeInteger(configuration.max_public_per_hand) || configuration.max_public_per_hand < 1
          || configuration.max_public_per_hand > profile.behavior.max_public_speeches_per_hand
          || !Number.isSafeInteger(modelContext.source_event.response_deadline_at)) {
          fatal("agent_profile_binding_mismatch");
          await resolveOnce({ decision: "silent" }, true);
          return outcome;
        }
      }
      let decision = { decision: "silent" };
      stage = "evaluate";
      try {
        const output = await driver.evaluate({ modelContext,
          aiProfile: profile ? copyResolvedAiProfile(profile) : aiProfile,
          timeoutMs: responseTimeoutMs, signal: controller.signal });
        if (authorized()) decision = normalize(output);
      } catch (error) {
        if (authorized()) fatal(error?.agentRunnerError ? "agent_ai_test_failed" : "agent_driver_failed");
      }
      // The final publication fence also covers a result delivered after stop.
      const canPublish = authorized();
      await resolveOnce(canPublish ? decision : { decision: "silent" }, !canPublish);
    } catch {
      if (startPending || resolveAttempted) cleanupOk = false;
      // Every table command mutates state. A lost reply must not cause the same
      // claim/start/resolve to be submitted again under an unknown outcome.
      if (!stopped) fatal("agent_table_command_failed");
      if (turnId !== null && !resolveAttempted) {
        try { await resolveOnce({ decision: "silent" }, true); }
        catch { cleanupOk = false; }
      }
    } finally {
      controller = null;
      stage = stopped ? "stopped" : "idle";
    }
    return outcome;
  }

  function tick() {
    if (inFlight !== null) return inFlight;
    if (stopped) return Promise.resolve({ claimed: 0, resolved: 0 });
    // Reserve synchronously so the loop and manual callers share one slot.
    inFlight = Promise.resolve().then(runTick).finally(() => { inFlight = null; });
    return inFlight;
  }

  async function delay() {
    if (stopped) return;
    await new Promise((resolve) => {
      resolveWait = resolve;
      timer = setTimeoutImpl(() => {
        timer = null; resolveWait = null; resolve();
      }, pollMs);
      timer?.unref?.();
    });
  }

  async function loop() {
    while (!stopped) {
      await tick();
      await delay();
    }
  }

  function start() {
    if (running !== null) return running;
    if (stopped) return stopPromise ?? Promise.resolve();
    running = Promise.resolve().then(loop).finally(() => { running = null; });
    return running;
  }

  function stop() {
    if (stopPromise !== null) return stopPromise;
    interrupt();
    stopPromise = Promise.allSettled([inFlight, running]).then(() => Object.freeze({ cleanup_ok: cleanupOk }));
    return stopPromise;
  }

  function status() {
    return Object.freeze({ state: fatalCode !== null ? "failed" : stopped ? "stopped" : "ready",
      busy: inFlight !== null, stage, code: fatalCode, cleanup_ok: cleanupOk });
  }

  return Object.freeze({ start, tick, stop, status });
}

module.exports = { createSeatRunner };
