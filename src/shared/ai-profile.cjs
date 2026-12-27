"use strict";

const { types: { isProxy } } = require("node:util");
const { agentError } = require("./agent-protocol.cjs");

const AI_PROFILE_SCHEMA = "tokengold.ai.profile.v1";
const AI_PROFILE_RESOLVED_SCHEMA = "tokengold.ai.profile.resolved.v1";
const AI_PROFILE_STORE_SCHEMA = "tokengold.agent.ai-profile-store.v1";
const AI_PROFILE_STORE_LIMITS = Object.freeze({ revisions: 64, bytes: 1024 * 1024 });
const AI_PROFILE_LIMITS = Object.freeze({
  name: Object.freeze({ minGraphemes: 1, maxGraphemes: 10, maxCodeUnits: 256 }),
  avatar: Object.freeze({ minGraphemes: 1, maxGraphemes: 4, maxCodeUnits: 64 }),
  persona: Object.freeze({ minGraphemes: 0, maxGraphemes: 500, maxCodeUnits: 4096 }),
  maxPublicSpeechesPerHand: 12, minWaitMs: 1000, maxWaitMs: 25_000,
  defaultPublicSpeechesPerHand: 6, defaultWaitMs: 25_000,
});
const rules = require("../../web/table/ai-profile-rules.js")({ isProxy,
  invalid() { throw agentError("agent_profile_invalid", 400); } });

module.exports = { AI_PROFILE_SCHEMA, AI_PROFILE_RESOLVED_SCHEMA, AI_PROFILE_STORE_SCHEMA,
  AI_PROFILE_STORE_LIMITS, AI_PROFILE_LIMITS, aiProfileSchema: rules.schemaFor,
  defaultProfileContent: rules.defaultProfileContent, validateAiProfileContent: rules.validateProfileContent,
  companionProfileContent: rules.companionProfileContent,
  resolveAiProfile: rules.resolveAiProfile, copyResolvedAiProfile: rules.copyResolvedAiProfile,
  validateAiProfileBinding: rules.validateProfileBinding };
