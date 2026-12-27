import * as shared from "./ai-profile-rules.js";

const rules = shared.default ? shared.default() : globalThis.TokenGoldProfileRules;
const { exact } = rules;
const fail = (code) => { throw Object.assign(new Error(code), { code }); };
export const { defaultProfileContent, validateProfileContent, validateProfile, validateProfileBinding } = rules;
export function profileConfiguration(input, gameId = "holdem") {
  const { identity, behavior } = rules.resolveAiProfile(input, gameId);
  return { name: identity.name, avatar: identity.avatar,
    maxPublicPerHand: behavior.max_public_speeches_per_hand, responseTimeoutMs: behavior.max_wait_ms };
}
// 旧版数字可以超出新合同：保留在编辑区，由显式保存报错，不静默改写旧值。
export function importLegacyDraft(input) {
  const draft = exact(input, ["name", "avatar", "persona", "mode", "maxSpeeches", "maxWaitSeconds"]);
  if (["name", "avatar", "persona", "mode"].some((key) => typeof draft[key] !== "string")
    || !Number.isFinite(draft.maxSpeeches) || !Number.isFinite(draft.maxWaitSeconds)) fail("agent_profile_invalid");
  const content = defaultProfileContent();
  content.global = { name: draft.name, avatar: draft.avatar, persona: draft.persona };
  content.games.holdem.behavior = { mode: draft.mode,
    max_public_speeches_per_hand: draft.maxSpeeches, max_wait_ms: draft.maxWaitSeconds * 1000 };
  return content;
}

// Each awaited step is fenced by the page's seat/session generation. No persona
// or device profile id is sent to the table authority.
export async function configureProfileForSeat(profile, { expectedRevision, seatId, configure, isCurrent, gameId = "holdem" }) {
  const saved = profile === null ? null : validateProfile(profile);
  const defaults = defaultProfileContent();
  const configuration = saved ? profileConfiguration(saved, gameId) : {
    name: defaults.global.name, avatar: defaults.global.name,
    maxPublicPerHand: defaults.games.holdem.behavior.max_public_speeches_per_hand,
    responseTimeoutMs: defaults.games.holdem.behavior.max_wait_ms,
  };
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !isCurrent()) fail("model_binding_changed");
  const result = await configure({ expected_revision: expectedRevision, configuration });
  if (!isCurrent()) fail("model_binding_changed");
  // Receipt validation is deliberately stricter than merely accepting HTTP 200.
  const receipt = result?.result, accepted = receipt?.configuration;
  try {
    exact(result, ["ok", "result"]);
    exact(receipt, ["seat_id", "configuration"]);
    exact(accepted, ["revision", "name", "avatar", "max_public_per_hand", "response_timeout_ms"]);
  } catch { fail("model_configuration_invalid"); }
  if (result?.ok !== true || receipt?.seat_id !== seatId || accepted?.revision !== expectedRevision + 1
    || accepted.name !== configuration.name || accepted.avatar !== configuration.avatar
    || accepted.response_timeout_ms !== configuration.responseTimeoutMs
    || !Number.isSafeInteger(accepted.max_public_per_hand) || accepted.max_public_per_hand < 1
    || accepted.max_public_per_hand > configuration.maxPublicPerHand) fail("model_configuration_invalid");
  return saved ? { profile_id: saved.profile_id, revision: saved.revision, configuration_revision: accepted.revision,
    ...(gameId === "holdem" ? {} : { game_id: gameId }) } : null;
}
