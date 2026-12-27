"use strict";

const { randomUUID } = require("node:crypto");
const { desktopGamePrompt, desktopRelayState } = require("./desktop-table-prompt.cjs");
const { parseDecision } = require("./game-ai-contract.cjs");

const MAX_TIMEOUT_MS = 25_000;
const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_ENDPOINT_LENGTH = 2048;
const MAX_API_KEY_LENGTH = 2048;
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/;
const VISIBLE_ASCII_PATTERN = /^[\x21-\x7e]+$/;
const SUSPECT_MODEL_SECRET = /^(?:sk-|rk-|pk-|ak-|bearer\b)/i;
const PRIVATE_TEST_PROMPT = "这是一次 TokenGold 本机搭档连接私测，请用一句简短自然的中文回复确认你已连通，不要调用任何工具，也不要输出代码或多余标记。";

function driverError(code, status = 0) {
  const error = new Error(code);
  // Return only fixed diagnoses to the local Agent. Never forward a URL,
  // provider message, header, or failed response body.
  if (code === "driver_host_failed") {
    error.host_code = status === 401 || status === 403 ? "api_access_denied"
      : status === 400 || status === 404 || status === 422 ? "api_request_invalid"
      : status === 429 ? "api_rate_limited" : "api_unreachable";
  } else if (code === "driver_response_timeout") error.host_code = "api_timeout";
  else if (code === "driver_invalid_output" || code === "driver_response_too_large") {
    error.host_code = "api_response_invalid";
  }
  error.code = code;
  error.driverError = true;
  return error;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function containsSecret(text, apiKey) {
  if (typeof text !== "string" || typeof apiKey !== "string" || !apiKey) return false;
  if (text.includes(apiKey)) return true;
  if (apiKey.length >= 6) {
    if (text.toLowerCase().includes(apiKey.toLowerCase())) return true;
    const encoded = encodeURIComponent(apiKey);
    if (encoded !== apiKey && text.includes(encoded)) return true;
  }
  return false;
}

function decodePercentOnce(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
}

function collectUrlVariants(seeds) {
  const out = new Set();
  for (const seed of seeds) {
    if (typeof seed !== "string" || !seed) continue;
    out.add(seed);
    let current = seed;
    for (let i = 0; i < 3; i += 1) {
      const next = decodePercentOnce(current);
      if (next === current) break;
      out.add(next);
      current = next;
    }
  }
  return [...out];
}

function buildEndpointCandidates(rawEndpoint, canonicalEndpoint) {
  const parsed = new URL(canonicalEndpoint);
  const slash = typeof rawEndpoint === "string" ? rawEndpoint.indexOf("/", 8) : -1;
  const rawOrigin = slash > 8 ? rawEndpoint.slice(0, slash) : "";
  return Object.freeze(collectUrlVariants([canonicalEndpoint, rawEndpoint, parsed.origin, rawOrigin]));
}

function containsEndpoint(text, candidates) {
  if (typeof text !== "string" || !text || !Array.isArray(candidates)) return false;
  const lower = text.toLowerCase();
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (lower.includes(candidate.toLowerCase())) return true;
    const encoded = encodeURIComponent(candidate);
    if (encoded !== candidate && lower.includes(encoded.toLowerCase())) return true;
  }
  return false;
}

function containsSensitiveOutput(text, apiKey, endpointCandidates) {
  return containsSecret(text, apiKey) || containsEndpoint(text, endpointCandidates);
}

function validateApiConfig(input) {
  if (!isRecord(input)) throw driverError("driver_configuration_invalid");
  const { endpoint, model, apiKey } = input;
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH
    || !endpoint.startsWith("https://") || endpoint.startsWith("https:///") || endpoint.includes("\\")
    || /[\x00-\x20\x7f]/.test(endpoint) || endpoint.includes("?") || endpoint.includes("#")) {
    throw driverError("driver_configuration_invalid");
  }
  if (typeof model !== "string" || !MODEL_PATTERN.test(model) || SUSPECT_MODEL_SECRET.test(model)) {
    throw driverError("driver_configuration_invalid");
  }
  if (typeof apiKey !== "string" || apiKey.length === 0 || apiKey.length > MAX_API_KEY_LENGTH
    || !VISIBLE_ASCII_PATTERN.test(apiKey)) {
    throw driverError("driver_configuration_invalid");
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw driverError("driver_configuration_invalid");
  }
  if (parsed.protocol !== "https:" || !parsed.hostname
    || parsed.username !== "" || parsed.password !== "" || /\/\/[^/]*@/.test(endpoint)
    || parsed.search !== "" || parsed.hash !== ""
    || !parsed.pathname || parsed.pathname === "/") {
    throw driverError("driver_configuration_invalid");
  }
  const urlForms = collectUrlVariants([endpoint, parsed.href, parsed.pathname]);
  if (model === apiKey || containsSecret(model, apiKey) || urlForms.some(form => containsSecret(form, apiKey))) {
    throw driverError("driver_configuration_invalid");
  }
  return Object.freeze({
    endpoint: parsed.href,
    model,
    apiKey,
  });
}

function resolveTimeout(timeoutMs) {
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.min(Math.max(1, Math.floor(timeoutMs)), MAX_TIMEOUT_MS);
  }
  return MAX_TIMEOUT_MS;
}

function raceAbort(promise, signal, getAbortError) {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(getAbortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(getAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function toUint8Array(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (typeof chunk === "string") return new TextEncoder().encode(chunk);
  throw driverError("driver_invalid_output");
}

async function readBoundedText(response, signal, getAbortError) {
  const contentType = response.headers?.get?.("content-type");
  if (typeof contentType === "string" && /\btext\/event-stream\b/i.test(contentType)) {
    response.body?.cancel?.().catch(() => {});
    throw driverError("driver_invalid_output");
  }
  const contentLength = response.headers?.get?.("content-length");
  if (typeof contentLength === "string" && contentLength.trim() !== "") {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
      response.body?.cancel?.().catch(() => {});
      throw driverError("driver_response_too_large");
    }
  }
  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const onAbort = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", onAbort, { once: true });
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const step = await raceAbort(Promise.resolve().then(() => {
          if (signal.aborted) throw getAbortError();
          return reader.read();
        }), signal, getAbortError);
        if (!step || step.done) break;
        if (step.value === undefined || step.value === null) continue;
        const bytes = toUint8Array(step.value);
        total += bytes.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          reader.cancel().catch(() => {});
          throw driverError("driver_response_too_large");
        }
        chunks.push(bytes);
      }
    } catch (error) {
      if (error?.driverError) throw error;
      if (signal.aborted) throw getAbortError();
      throw driverError("driver_host_failed");
    } finally {
      signal.removeEventListener("abort", onAbort);
      try { reader.releaseLock(); } catch { /* ignore lock release */ }
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      combined.set(part, offset);
      offset += part.byteLength;
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(combined);
    } catch {
      throw driverError("driver_invalid_output");
    }
  }
  if (typeof response.text === "function") {
    let raw;
    try {
      raw = await raceAbort(Promise.resolve().then(() => {
        if (signal.aborted) throw getAbortError();
        return response.text();
      }), signal, getAbortError);
    } catch (error) {
      if (error?.driverError) throw error;
      if (signal.aborted) throw getAbortError();
      throw driverError("driver_host_failed");
    }
    if (typeof raw !== "string") throw driverError("driver_invalid_output");
    if (Buffer.byteLength(raw, "utf8") > MAX_RESPONSE_BYTES) throw driverError("driver_response_too_large");
    return raw;
  }
  throw driverError("driver_invalid_output");
}

function extractAssistantContent(rawBody, apiKey, endpointCandidates) {
  if (typeof rawBody !== "string" || rawBody.length === 0) throw driverError("driver_invalid_output");
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw driverError("driver_invalid_output");
  }
  if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length !== 1) {
    throw driverError("driver_invalid_output");
  }
  const choice = payload.choices[0];
  if (!isRecord(choice) || choice.finish_reason !== "stop") {
    throw driverError("driver_invalid_output");
  }
  const message = choice.message;
  if (!isRecord(message) || message.role !== "assistant") {
    throw driverError("driver_invalid_output");
  }
  if (message.tool_calls !== undefined && message.tool_calls !== null
    && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0)) {
    throw driverError("driver_invalid_output");
  }
  if (message.function_call !== undefined && message.function_call !== null) {
    throw driverError("driver_invalid_output");
  }
  if (message.refusal !== undefined && message.refusal !== null && message.refusal !== "") {
    throw driverError("driver_invalid_output");
  }
  if (typeof message.content !== "string" || message.content.includes("\0") || message.content.trim().length === 0) {
    throw driverError("driver_invalid_output");
  }
  if (containsSensitiveOutput(message.content, apiKey, endpointCandidates)) {
    throw driverError("driver_invalid_output");
  }
  return message.content;
}

function createApiGameDriver(options = {}, { fetchImpl = fetch } = {}) {
  const rawConfig = isRecord(options)
    ? { endpoint: options.endpoint, model: options.model, apiKey: options.apiKey }
    : options;
  let state = "idle";
  let config = null;
  let endpointCandidates = null;
  let runtime = null;
  let lastDesktopKey = null;
  const inflight = new Set();

  function status() {
    return {
      state,
      runtime: state === "ready" ? runtime : null,
    };
  }

  async function connect({ signal } = {}) {
    if (signal?.aborted) throw driverError("driver_cancelled");
    if (state === "closed") throw driverError("driver_cancelled");
    if (typeof fetchImpl !== "function") throw driverError("driver_configuration_invalid");
    const validated = validateApiConfig(rawConfig);
    config = validated;
    endpointCandidates = buildEndpointCandidates(rawConfig.endpoint, validated.endpoint);
    runtime = Object.freeze({
      host: "api",
      model: validated.model,
      model_provider: "chat_completions",
      reasoning_effort: "unknown",
      source: "local_api",
    });
    lastDesktopKey = null;
    state = "ready";
    return status();
  }

  // Pure preflight only; never mutates state or issues network requests.
  function canEvaluate(modelContext) {
    if (state !== "ready") throw driverError("driver_not_connected");
    const relay = desktopRelayState(modelContext);
    if (!relay.valid) return false;
    return !(relay.pureFreeChat && relay.key !== null && relay.key === lastDesktopKey);
  }

  async function requestCompletion(prompt, { timeoutMs, signal } = {}) {
    if (state !== "ready" || !config) throw driverError("driver_not_connected");
    if (signal?.aborted) throw driverError("driver_cancelled");
    const controller = new AbortController();
    let abortCode = null;
    const triggerAbort = code => {
      if (!abortCode) abortCode = code;
      if (!controller.signal.aborted) controller.abort();
    };
    const getAbortError = () => driverError(abortCode ?? "driver_cancelled");
    const onExternalAbort = () => triggerAbort("driver_cancelled");
    if (signal) signal.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => triggerAbort("driver_response_timeout"), resolveTimeout(timeoutMs));
    timer.unref?.();

    const entry = { abort: () => triggerAbort("driver_cancelled"), done: null };
    const run = (async () => {
      try {
        let response;
        try {
          response = await raceAbort(Promise.resolve().then(() => {
            if (state !== "ready" || controller.signal.aborted) throw getAbortError();
            return fetchImpl(config.endpoint, {
              method: "POST",
              redirect: "error",
              signal: controller.signal,
              headers: {
                "content-type": "application/json",
                "accept": "application/json",
                "authorization": `Bearer ${config.apiKey}`,
              },
              body: JSON.stringify({
                model: config.model,
                stream: false,
                messages: [{ role: "user", content: prompt }],
              }),
            });
          }), controller.signal, getAbortError);
        } catch (error) {
          if (error?.driverError) throw error;
          if (controller.signal.aborted) throw getAbortError();
          throw driverError("driver_host_failed");
        }
        if (!response || response.redirected === true || response.status !== 200) {
          response?.body?.cancel?.().catch(() => {});
          throw driverError("driver_host_failed", response?.status);
        }
        const rawBody = await readBoundedText(response, controller.signal, getAbortError);
        if (state !== "ready" || controller.signal.aborted) throw getAbortError();
        return extractAssistantContent(rawBody, config.apiKey, endpointCandidates);
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", onExternalAbort);
        inflight.delete(entry);
      }
    })();
    entry.done = run.catch(() => {});
    inflight.add(entry);
    return run;
  }

  async function testAiResponse({ signal, timeoutMs } = {}) {
    if (state !== "ready" || !config || !runtime) throw driverError("driver_not_connected");
    const startedAt = Date.now();
    const text = await requestCompletion(PRIVATE_TEST_PROMPT, { signal, timeoutMs });
    if (text.trim().length === 0 || text.length > 4096 || containsSensitiveOutput(text, config.apiKey, endpointCandidates)) {
      throw driverError("driver_invalid_output");
    }
    if (state !== "ready") throw driverError("driver_cancelled");
    return {
      status: "completed",
      visibility: "private",
      text,
      test_id: randomUUID(),
      response_elapsed_ms: Math.max(0, Date.now() - startedAt),
      runtime,
    };
  }

  async function evaluate({ modelContext, aiProfile, timeoutMs, signal } = {}) {
    if (state !== "ready" || !config || !runtime) throw driverError("driver_not_connected");
    if (signal?.aborted) throw driverError("driver_cancelled");
    const relay = desktopRelayState(modelContext);
    const prompt = relay.valid ? desktopGamePrompt(modelContext, aiProfile?.companion) : null;
    if (!relay.valid || !prompt) {
      return { output: Object.freeze({ kind: "silent" }), runtime };
    }
    const content = await requestCompletion(prompt, { timeoutMs, signal });
    const decision = parseDecision(content);
    if (!decision) throw driverError("driver_invalid_output");
    if (decision.kind === "public_speech" && containsSensitiveOutput(decision.text, config.apiKey, endpointCandidates)) {
      throw driverError("driver_invalid_output");
    }
    if (state !== "ready") throw driverError("driver_cancelled");
    lastDesktopKey = relay.key;
    return { output: decision, runtime };
  }

  async function close() {
    state = "closed";
    lastDesktopKey = null;
    const pending = [...inflight];
    for (const entry of pending) entry.abort();
    await Promise.allSettled(pending.map(entry => entry.done));
    return { cleanup_ok: inflight.size === 0 };
  }

  return {
    hostKind: "api",
    connect,
    status,
    canEvaluate,
    testAiResponse,
    evaluate,
    close,
  };
}

module.exports = {
  createApiGameDriver,
  validateApiConfig,
  MAX_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
};
