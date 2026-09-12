"use strict";

const { CONTRACT_VERSION } = require("../shared/contract-version.cjs");
const { connectionOrigin } = require("../shared/model-connection-file.cjs");

const COMMANDS = Object.freeze(["ai.take_intents", "ai.start", "ai.resolve"]);
const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;

function clientError(code) {
  return Object.assign(new Error(code), { code, tableClientError: true });
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateConnection(connection) {
  if (!record(connection) || typeof connection.token !== "string"
    || !/^[A-Za-z0-9_-]{32,256}$/.test(connection.token)) {
    throw clientError("agent_invalid_configuration");
  }
  try { return { origin: connectionOrigin(connection.origin), token: connection.token }; }
  catch { throw clientError("agent_invalid_configuration"); }
}

function identifier(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function projectResult(command, params, result) {
  if (!record(result)) throw clientError("agent_table_command_failed");
  if (command === "ai.take_intents") {
    if (result.seats_polled !== 1 || !Array.isArray(result.intents) || result.intents.length > 1
      || (result.failures !== undefined && (!Array.isArray(result.failures) || result.failures.length > 0))
      || result.intents.some((intent) => !record(intent) || intent.accepted !== true || !identifier(intent.intent_id))) {
      throw clientError("agent_table_command_failed");
    }
    return { intents: result.intents.map(({ intent_id }) => ({ intent_id })) };
  }
  if (command === "ai.start") {
    if (!record(result.started) || !identifier(result.started.turn_id) || !record(result.model_context)) {
      throw clientError("agent_table_command_failed");
    }
    return { started: { turn_id: result.started.turn_id }, model_context: result.model_context };
  }
  if (!record(result.resolved) || result.resolved.turn_id !== params.turn_id) {
    throw clientError("agent_table_command_failed");
  }
  return { resolved: { turn_id: result.resolved.turn_id } };
}

function createTableModelClient({ connection, fetchImpl = fetch,
  now = () => performance.now(), setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  const { origin, token } = validateConnection(connection);
  if ([fetchImpl, now, setTimeoutImpl, clearTimeoutImpl].some((value) => typeof value !== "function")) {
    throw clientError("agent_invalid_configuration");
  }

  async function call(command, params = {}, { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (!COMMANDS.includes(command) || !record(params)
      || (signal !== undefined && !(signal instanceof AbortSignal))
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 25_000) {
      throw clientError("agent_invalid_request");
    }
    const keys = command === "ai.take_intents" ? [] : command === "ai.start" ? ["intent_id"]
      : params.decision === "silent" ? ["turn_id", "decision"] : ["turn_id", "decision", "text"];
    if (Object.keys(params).length !== keys.length || Object.keys(params).some((key) => !keys.includes(key))
      || (command === "ai.start" && !identifier(params.intent_id))
      || (command === "ai.resolve" && (!identifier(params.turn_id)
        || !["silent", "public_speech"].includes(params.decision)
        || (params.decision === "public_speech" && (typeof params.text !== "string" || !params.text.trim()
          || params.text.length > 4096))))) throw clientError("agent_invalid_request");
    if (signal?.aborted) throw clientError("agent_activation_cancelled");
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    const deadlineAt = now() + timeoutMs;
    let rejectDeadline;
    const deadline = new Promise((_resolve, reject) => { rejectDeadline = reject; });
    const timer = setTimeoutImpl(() => {
      controller.abort();
      rejectDeadline(clientError("agent_table_command_failed"));
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    async function bounded(promise) {
      const result = await Promise.race([promise, deadline]);
      if (now() >= deadlineAt) throw clientError("agent_table_command_failed");
      return result;
    }
    let response;
    try {
      response = await bounded(fetchImpl(`${origin}/api/model/command`, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          "x-tokengame-model-token": token,
        },
        body: JSON.stringify({ contract_version: CONTRACT_VERSION, command, params }),
        signal: controller.signal,
      }));
      if (!response.body || response.redirected || typeof response.body.getReader !== "function"
        || !Number.isInteger(response.status) || response.status < 200 || response.status > 599) {
        throw clientError("agent_table_command_failed");
      }
      const reader = response.body.getReader();
      let bytes = 0;
      let text = "";
      const decoder = new TextDecoder("utf-8", { fatal: true });
      try {
        for (;;) {
          const part = await bounded(reader.read());
          if (part.done) break;
          if (!(part.value instanceof Uint8Array)) throw clientError("agent_table_command_failed");
          bytes += part.value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) throw clientError("agent_table_command_failed");
          text += decoder.decode(part.value, { stream: true });
        }
        text += decoder.decode();
      } finally {
        // Cancellation must not wait forever for a broken body source to clean up.
        try { void Promise.resolve(reader.cancel()).catch(() => {}); } catch { /* Best effort. */ }
        try { reader.releaseLock(); } catch { /* The fetch signal also cancels the body. */ }
      }
      let body;
      try { body = JSON.parse(text); } catch { throw clientError("agent_table_command_failed"); }
      const envelopeKeys = body?.ok === true ? ["contract_version", "ok", "status", "result"]
        : ["contract_version", "ok", "status", "code", "details"];
      if (!record(body) || body.contract_version !== CONTRACT_VERSION || body.status !== response.status
        || body.ok !== response.ok || typeof body.ok !== "boolean"
        || Object.keys(body).some((key) => !envelopeKeys.includes(key))
        || (body.ok === false && (typeof body.code !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(body.code)))) {
        throw clientError("agent_table_command_failed");
      }
      // Do not return headers, raw text, URLs or the connection token to the runner.
      const projected = body.ok ? { result: projectResult(command, params, body.result) }
        : { code: body.code, status: body.status };
      // A complete late start receipt still permits one silent release. The runner
      // checks its authorization after this await before using any model context.
      return Object.freeze({ ok: body.ok, body: projected });
    } catch (error) {
      if (error?.tableClientError) throw error;
      if (signal?.aborted) throw clientError("agent_activation_cancelled");
      throw clientError("agent_table_command_failed");
    } finally {
      controller.abort();
      clearTimeoutImpl(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  return Object.freeze({ call });
}

module.exports = { COMMANDS, createTableModelClient };
