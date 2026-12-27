"use strict";

const DEFAULT_AGENT_PORT = 7810;
const AGENT_PROTOCOL = "1";
const AGENT_POLICY_VERSION = 3;
const AGENT_LIMITS = Object.freeze({
  bodyBytes: 32 * 1024, bodyMs: 2_000, checkBytes: 1024, checkMs: 3_000,
  pairingMs: 120_000, grantMs: 8 * 60 * 60_000, nonceMs: 30_000,
  operationMs: 10 * 60_000, localSessionMs: 5 * 60_000,
  pairings: 16, grants: 64, challenges: 128, operations: 128, localSessions: 16,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPERATIONS = Object.freeze(["seat.activate", "seat.resume", "seat.revoke", "origin.disconnect", "host.connect", "ai.test",
  "profile.save", "profile.restore", "game_session.connect", "game_session.test"]);
function agentError(code, status = 400) {
  return Object.assign(new Error(code), { code, status, agentError: true });
}
function fields(value, schema, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.schema !== schema || Object.keys(value).length !== keys.length + 1
    || Object.keys(value).some((key) => key !== "schema" && !keys.includes(key))) {
    throw agentError("agent_invalid_request");
  }
}
function uuid(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw agentError("agent_invalid_request");
  return value.toLowerCase();
}
module.exports = { DEFAULT_AGENT_PORT, AGENT_PROTOCOL, AGENT_POLICY_VERSION, AGENT_LIMITS,
  UUID, OPERATIONS, agentError, fields, uuid };
