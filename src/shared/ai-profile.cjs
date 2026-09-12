"use strict";

const { types: { isProxy } } = require("node:util");
const { agentError, UUID } = require("./agent-protocol.cjs");

const AI_PROFILE_SCHEMA = "tokengold.ai.profile.v1";
const AI_PROFILE_RESOLVED_SCHEMA = "tokengold.ai.profile.resolved.v1";
const AI_PROFILE_STORE_SCHEMA = "tokengold.agent.ai-profile-store.v1";
const AI_PROFILE_STORE_LIMITS = Object.freeze({ revisions: 64, bytes: 1024 * 1024 });
const AI_PROFILE_LIMITS = Object.freeze({
  name: Object.freeze({ minGraphemes: 1, maxGraphemes: 40, maxCodeUnits: 256 }),
  avatar: Object.freeze({ minGraphemes: 1, maxGraphemes: 4, maxCodeUnits: 64 }),
  persona: Object.freeze({ minGraphemes: 0, maxGraphemes: 500, maxCodeUnits: 4096 }),
  maxPublicSpeechesPerHand: 12, minWaitMs: 1000, maxWaitMs: 25_000,
  defaultPublicSpeechesPerHand: 6, defaultWaitMs: 25_000,
});
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function invalid() { throw agentError("agent_profile_invalid", 400); }

// Reject accessors before reading values, including non-enumerable and symbol
// properties. A proxy is executable input even when it claims a plain shape.
function exact(value, keys) {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== keys.length
    || keys.some((key) => !Object.hasOwn(descriptors, key)
      || !Object.hasOwn(descriptors[key], "value") || descriptors[key].enumerable !== true)) invalid();
  return Object.fromEntries(keys.map((key) => [key, descriptors[key].value]));
}

function text(value, field) {
  const limits = AI_PROFILE_LIMITS[field];
  if (typeof value !== "string" || value.length > limits.maxCodeUnits || !value.isWellFormed()
    || value.includes("\0") || (field !== "persona" && (!value.trim() || /[\r\n\v\f\u0085\u2028\u2029]/u.test(value)))) invalid();
  let count = 0;
  for (const _ of segmenter.segment(value)) if (++count > limits.maxGraphemes) invalid();
  if (count < limits.minGraphemes) invalid();
  return value;
}

function identity(value, nullable) {
  const fields = exact(value, ["name", "avatar", "persona"]);
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key,
    nullable && value === null ? null : text(value, key)]));
}

function validateAiProfileContent(input) {
  const content = exact(input, ["global", "games"]);
  const games = exact(content.games, ["holdem"]);
  const holdem = exact(games.holdem, ["identity", "behavior"]);
  const behavior = exact(holdem.behavior, ["mode", "max_public_speeches_per_hand", "max_wait_ms"]);
  const { mode, max_public_speeches_per_hand: speeches, max_wait_ms: waitMs } = behavior;
  if (!["default", "custom"].includes(mode)
    || !Number.isSafeInteger(speeches) || speeches < 1 || speeches > AI_PROFILE_LIMITS.maxPublicSpeechesPerHand
    || !Number.isSafeInteger(waitMs) || waitMs < AI_PROFILE_LIMITS.minWaitMs || waitMs > AI_PROFILE_LIMITS.maxWaitMs
    || (mode === "default" && (speeches !== AI_PROFILE_LIMITS.defaultPublicSpeechesPerHand
      || waitMs !== AI_PROFILE_LIMITS.defaultWaitMs))) invalid();
  return { global: identity(content.global, false), games: { holdem: {
    identity: identity(holdem.identity, true), behavior,
  } } };
}

function resolveAiProfile(input, gameId) {
  const profile = exact(input, ["schema", "profile_id", "revision", "content"]);
  if (profile.schema !== AI_PROFILE_SCHEMA || typeof profile.profile_id !== "string" || !UUID.test(profile.profile_id)
    || !Number.isSafeInteger(profile.revision) || profile.revision < 1 || profile.revision > AI_PROFILE_STORE_LIMITS.revisions
    || gameId !== "holdem") invalid();
  const content = validateAiProfileContent(profile.content), game = content.games.holdem;
  const effective = {}, sources = {};
  for (const key of ["name", "avatar", "persona"]) {
    const inherited = game.identity[key] === null;
    effective[key] = inherited ? content.global[key] : game.identity[key];
    sources[key] = inherited ? `global.${key}` : `games.holdem.identity.${key}`;
  }
  for (const key of Object.keys(game.behavior)) sources[key] = `games.holdem.behavior.${key}`;
  return { schema: AI_PROFILE_RESOLVED_SCHEMA, profile_id: profile.profile_id, revision: profile.revision,
    game_id: gameId, identity: effective, behavior: game.behavior, sources };
}

// A runner owns one detached snapshot. Validate again at that injectable seam,
// then copy only data: neither a caller nor a driver may mutate the next turn.
function copyResolvedAiProfile(input) {
  const value = exact(input, ["schema", "profile_id", "revision", "game_id", "identity", "behavior", "sources"]);
  if (value.schema !== AI_PROFILE_RESOLVED_SCHEMA) invalid();
  const resolved = resolveAiProfile({ schema: AI_PROFILE_SCHEMA, profile_id: value.profile_id,
    revision: value.revision, content: { global: value.identity, games: { holdem: {
      identity: { name: null, avatar: null, persona: null }, behavior: value.behavior,
    } } } }, value.game_id);
  const sources = exact(value.sources, Object.keys(resolved.sources));
  for (const key of ["name", "avatar", "persona"]) {
    if (![ `global.${key}`, `games.holdem.identity.${key}` ].includes(sources[key])) invalid();
  }
  for (const key of Object.keys(resolved.behavior)) {
    if (sources[key] !== `games.holdem.behavior.${key}`) invalid();
  }
  return { ...resolved, sources };
}

function validateAiProfileBinding(input) {
  const binding = exact(input, ["profile_id", "revision", "configuration_revision"]);
  if (typeof binding.profile_id !== "string" || !UUID.test(binding.profile_id)
    || !Number.isSafeInteger(binding.revision) || binding.revision < 1 || binding.revision > AI_PROFILE_STORE_LIMITS.revisions
    || !Number.isSafeInteger(binding.configuration_revision) || binding.configuration_revision < 1) invalid();
  return binding;
}

module.exports = { AI_PROFILE_SCHEMA, AI_PROFILE_RESOLVED_SCHEMA, AI_PROFILE_STORE_SCHEMA,
  AI_PROFILE_STORE_LIMITS, AI_PROFILE_LIMITS, validateAiProfileContent, resolveAiProfile,
  copyResolvedAiProfile, validateAiProfileBinding };
