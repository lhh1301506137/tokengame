// 浏览器档案边界：只处理数据，不存储、不调用模型。规则与 shared/ai-profile.cjs 对齐。
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (code = "agent_profile_invalid") => { throw Object.assign(new Error(code), { code }); };
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function exact(value, keys) {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) fail();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== keys.length || keys.some((key) =>
    !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key], "value") || !descriptors[key].enumerable)) fail();
  return Object.fromEntries(keys.map((key) => [key, descriptors[key].value]));
}
function text(value, key) {
  const [maxGraphemes, maxUnits] = { name: [40, 256], avatar: [4, 64], persona: [500, 4096] }[key];
  if (typeof value !== "string" || value.length > maxUnits || !value.isWellFormed() || value.includes("\0")
    || (key !== "persona" && (!value.trim() || /[\r\n\v\f\u0085\u2028\u2029]/u.test(value)))) fail();
  let count = 0;
  for (const _ of segmenter.segment(value)) if (++count > maxGraphemes) fail();
  return value;
}
function identity(value, nullable) {
  return Object.fromEntries(Object.entries(exact(value, ["name", "avatar", "persona"]))
    .map(([key, value]) => [key, nullable && value === null ? null : text(value, key)]));
}
export function defaultProfileContent() {
  return { global: { name: "我的 AI", avatar: "AI", persona: "" }, games: { holdem: {
    identity: { name: null, avatar: null, persona: null },
    behavior: { mode: "default", max_public_speeches_per_hand: 6, max_wait_ms: 25000 },
  } } };
}
export function validateProfileContent(input) {
  const value = exact(input, ["global", "games"]), games = exact(value.games, ["holdem"]);
  const game = exact(games.holdem, ["identity", "behavior"]);
  const behavior = exact(game.behavior, ["mode", "max_public_speeches_per_hand", "max_wait_ms"]);
  const { mode, max_public_speeches_per_hand: count, max_wait_ms: wait } = behavior;
  if (!["default", "custom"].includes(mode) || !Number.isSafeInteger(count) || count < 1 || count > 12
    || !Number.isSafeInteger(wait) || wait < 1000 || wait > 25000
    || (mode === "default" && (count !== 6 || wait !== 25000))) fail();
  return { global: identity(value.global, false), games: { holdem: {
    identity: identity(game.identity, true), behavior,
  } } };
}
export function validateProfile(input) {
  const profile = exact(input, ["schema", "profile_id", "revision", "content"]);
  if (profile.schema !== "tokengold.ai.profile.v1" || typeof profile.profile_id !== "string"
    || !UUID.test(profile.profile_id) || !Number.isSafeInteger(profile.revision)
    || profile.revision < 1 || profile.revision > 64) fail();
  return { ...profile, content: validateProfileContent(profile.content) };
}
export function validateProfileBinding(input) {
  const binding = exact(input, ["profile_id", "revision", "configuration_revision"]);
  if (typeof binding.profile_id !== "string" || !UUID.test(binding.profile_id)
    || !Number.isSafeInteger(binding.revision) || binding.revision < 1 || binding.revision > 64
    || !Number.isSafeInteger(binding.configuration_revision) || binding.configuration_revision < 1) fail();
  return binding;
}
export function profileConfiguration(input) {
  const profile = validateProfile(input), game = profile.content.games.holdem;
  return { name: game.identity.name ?? profile.content.global.name,
    avatar: game.identity.avatar ?? profile.content.global.avatar,
    maxPublicPerHand: game.behavior.max_public_speeches_per_hand, responseTimeoutMs: game.behavior.max_wait_ms };
}
// 旧版数字可以超出新合同：保留在编辑区，由显式保存报错，不静默改写旧值。
export function importLegacyDraft(input) {
  const draft = exact(input, ["name", "avatar", "persona", "mode", "maxSpeeches", "maxWaitSeconds"]);
  if (["name", "avatar", "persona", "mode"].some((key) => typeof draft[key] !== "string")
    || !Number.isFinite(draft.maxSpeeches) || !Number.isFinite(draft.maxWaitSeconds)) fail();
  const content = defaultProfileContent();
  content.global = { name: draft.name, avatar: draft.avatar, persona: draft.persona };
  content.games.holdem.behavior = { mode: draft.mode,
    max_public_speeches_per_hand: draft.maxSpeeches, max_wait_ms: draft.maxWaitSeconds * 1000 };
  return content;
}

// Each awaited step is fenced by the page's seat/session generation. No persona
// or device profile id is sent to the table authority.
export async function configureProfileForSeat(profile, { expectedRevision, seatId, configure, isCurrent }) {
  const saved = profile === null ? null : validateProfile(profile);
  const defaults = defaultProfileContent();
  const configuration = saved ? profileConfiguration(saved) : {
    name: defaults.global.name, avatar: defaults.global.avatar,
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
  return saved ? { profile_id: saved.profile_id, revision: saved.revision, configuration_revision: accepted.revision } : null;
}
