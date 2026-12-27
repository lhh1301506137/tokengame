"use strict";

// The browser and Local Agent share the exact same data contract. Only the
// Node boundary accepts arbitrary in-process objects and needs a proxy guard.
function createAiProfileRules({ isProxy = () => false, invalid = () => {
  throw Object.assign(new Error("agent_profile_invalid"), { code: "agent_profile_invalid" });
} } = {}) {
  const v1 = "tokengold.ai.profile.v1", v2 = "tokengold.ai.profile.v2";
  const resolvedV1 = "tokengold.ai.profile.resolved.v1", resolvedV2 = "tokengold.ai.profile.resolved.v2";
  const v3 = "tokengold.ai.profile.v3", resolvedV3 = "tokengold.ai.profile.resolved.v3";
  const presets = typeof module === "object" && module.exports
    ? require("../../src/shared/companion-presets.js") : globalThis.TokenGoldCompanion;
  const companionKeys = ["style", "insight"];
  // Adding a new title must not invalidate existing stored v3 revisions.
  const cardGames = ["holdem", "zhajinhua"];
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const persona = "你是我嘴快心细的游戏搭档。先用一句话讲清局势，有好梗再补一刀。对手想了半天才过牌，你可以说「铺垫这么久，我还以为要收门票。」拿不准就直说，别编胜率，也别抖我的底牌。只调侃打法，最后怎么走让我拍板。";
  const perHand = "max_public_speeches_per_hand", perRound = "max_public_speeches_per_round";
  const games = typeof module === "object" && module.exports
    ? require("../../src/shared/game-catalog.js")
    : globalThis.TokenGoldGames ?? [{ id: "holdem", name: "德州扑克" }];
  const knownGame = id => games.some(game => game.id === id);
  const maxModules = 8;
  const identityKeys = ["name", "avatar", "persona"];

  function plain(value) {
    if (!value || typeof value !== "object" || isProxy(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  }
  function exact(value, keys) {
    plain(value);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(descriptors).length !== keys.length || keys.some((key) =>
      !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key], "value") || !descriptors[key].enumerable)) invalid();
    return Object.fromEntries(keys.map((key) => [key, descriptors[key].value]));
  }
  function text(value, limit, units, multiline = false) {
    if (typeof value !== "string" || value.length > units || !value.isWellFormed() || value.includes("\0")
      || (!multiline && (!value.trim() || /[\r\n\v\f\u0085\u2028\u2029]/u.test(value)))) invalid();
    let count = 0;
    for (const _ of segmenter.segment(value)) if (++count > limit) invalid();
    return value;
  }
  function identity(value, { nullable = false, auto = false, longName = false, resolved = false } = {}) {
    const fields = exact(value, identityKeys);
    for (const key of identityKeys) {
      const part = fields[key];
      if (nullable && part === null) continue;
      if (key === "name") text(part, longName ? 40 : 10, 256);
      else if (key === "persona") text(part, 500, 4096, true);
      else if (!(auto && part === "") && !(resolved && part === fields.name)) text(part, 4, 64);
    }
    return fields;
  }
  function defaults(key) { return { mode: "default", [key]: 6, max_wait_ms: 25000 }; }
  function behavior(value, key) {
    const data = exact(value, ["mode", key, "max_wait_ms"]);
    if (!["default", "custom"].includes(data.mode) || !Number.isSafeInteger(data[key]) || data[key] < 1 || data[key] > 12
      || !Number.isSafeInteger(data.max_wait_ms) || data.max_wait_ms < 1000 || data.max_wait_ms > 25000
      || (data.mode === "default" && (data[key] !== 6 || data.max_wait_ms !== 25000))) invalid();
    return data;
  }
  function modules(value, appliedTo) {
    if (!value || isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
      || value.length > maxModules) invalid();
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(descriptors).length !== value.length + 1) invalid();
    const result = [], ids = new Set();
    for (let i = 0; i < value.length; i++) {
      const slot = descriptors[i];
      if (!slot?.enumerable || !Object.hasOwn(slot, "value")) invalid();
      const item = exact(slot.value, ["id", "kind", "name", "scope", "enabled", "config"]);
      if (typeof item.id !== "string" || !uuid.test(item.id) || ids.has(item.id)
        || !["skill_prompt", "growth_note"].includes(item.kind) || (item.scope !== "global" && !knownGame(item.scope))
        || typeof item.enabled !== "boolean" || (appliedTo && (!item.enabled || !["global", appliedTo].includes(item.scope)))) invalid();
      ids.add(item.id);
      text(item.name, 24, 192);
      const config = exact(item.config, ["text"]);
      text(config.text, 500, 2048, true);
      if (item.enabled && !config.text.trim()) invalid();
      result.push({ ...item, config });
    }
    return result;
  }
  function defaultProfileContent() {
    return { global: { name: "我的 AI", avatar: "", persona }, games: { holdem: {
      identity: { name: null, avatar: null, persona: null }, behavior: defaults(perHand),
    } }, global_behavior: defaults(perRound), modules: [] };
  }
  function companion(value, nullable = false) {
    const data = exact(value, companionKeys);
    for (const key of companionKeys) {
      if (nullable && data[key] === null) continue;
      if (!presets?.[key + "s"].some(item => item.id === data[key])) invalid();
    }
    return data;
  }
  function defaultCompanion() { return { style: "natural", insight: "off" }; }
  function defaultGame() {
    return { identity: { name: null, avatar: null, persona: null }, behavior: defaults(perHand),
      companion: { style: null, insight: null } };
  }
  function companionProfileContent() {
    return { ...defaultProfileContent(), companion: defaultCompanion(),
      games: Object.fromEntries(cardGames.map(id => [id, defaultGame()])) };
  }
  function schemaFor(content) {
    plain(content);
    if (Object.hasOwn(content, "companion")) return v3;
    return Object.hasOwn(content, "global_behavior") ? v2 : v1;
  }
  function validateProfileContent(input, { stored = false } = {}) {
    const version = schemaFor(input), modern = version !== v1, builtIn = version === v3;
    const additional = builtIn ? ["companion"] : [];
    const data = exact(input, modern ? ["global", "games", "global_behavior", "modules", ...additional] : ["global", "games"]);
    const sections = exact(data.games, builtIn ? cardGames : ["holdem"]);
    const options = { auto: modern, longName: !modern && stored };
    const content = { global: identity(data.global, options), games: {} };
    for (const [id, section] of Object.entries(sections)) {
      const game = exact(section, ["identity", "behavior", ...additional]);
      content.games[id] = { identity: identity(game.identity, { ...options, nullable: true }),
        behavior: behavior(game.behavior, perHand),
        ...(builtIn && { companion: companion(game.companion, true) }) };
    }
    if (builtIn) content.companion = companion(data.companion);
    if (modern) {
      content.global_behavior = behavior(data.global_behavior, perRound);
      content.modules = modules(data.modules);
      // Leave room for the authenticated request and response envelopes.
      if (new TextEncoder().encode(JSON.stringify(content)).byteLength > 28 * 1024) invalid();
    }
    return content;
  }
  function checkIdRevision(object) {
    if (typeof object.profile_id !== "string" || !uuid.test(object.profile_id)
      || !Number.isSafeInteger(object.revision) || object.revision < 1 || object.revision > 64) invalid();
  }
  function validateProfile(input) {
    const p = exact(input, ["schema", "profile_id", "revision", "content"]);
    checkIdRevision(p);
    if (p.schema !== schemaFor(p.content)) invalid();
    return { ...p, content: validateProfileContent(p.content, { stored: true }) };
  }
  function resolveAiProfile(input, gameId) {
    const p = validateProfile(input);
    if (!knownGame(gameId)) invalid();
    const modern = p.schema !== v1, builtIn = p.schema === v3, content = p.content;
    const game = content.games[gameId] ?? defaultGame();
    const effective = {}, sources = {};
    for (const key of identityKeys) {
      const inherited = game.identity[key] === null;
      effective[key] = inherited ? content.global[key] : game.identity[key];
      sources[key] = inherited ? "global." + key : "games." + gameId + ".identity." + key;
    }
    // Preserve old revisions on disk. Only their public seat name uses the new limit.
    if (!modern) {
      const shorten = (name) => Array.from(segmenter.segment(name), (s) => s.segment).slice(0, 10).join("");
      const prefix = shorten(effective.name);
      effective.name = prefix.trim() ? prefix : shorten(effective.name.trimStart());
    }
    if (modern && effective.avatar === "") effective.avatar = effective.name;
    let chosen = game.behavior;
    const useGlobal = modern && chosen.mode === "default";
    if (useGlobal) {
      const g = content.global_behavior;
      chosen = { mode: g.mode, [perHand]: g[perRound], max_wait_ms: g.max_wait_ms };
    }
    for (const key of Object.keys(chosen)) sources[key] = useGlobal
      ? "global_behavior." + (key === perHand ? perRound : key) : "games." + gameId + ".behavior." + key;
    const settings = {};
    if (builtIn) for (const key of companionKeys) {
      const inherited = game.companion[key] === null;
      settings[key] = inherited ? content.companion[key] : game.companion[key];
      sources[key] = inherited ? "companion." + key : "games." + gameId + ".companion." + key;
    }
    return { schema: builtIn ? resolvedV3 : modern ? resolvedV2 : resolvedV1, profile_id: p.profile_id, revision: p.revision,
      game_id: gameId, identity: effective, behavior: chosen, sources,
      ...(builtIn && { companion: settings }),
      ...(modern ? { modules: ["global", gameId].flatMap(scope => content.modules.filter(item => item.enabled && item.scope === scope)) } : {}) };
  }
  function copyResolvedAiProfile(input) {
    plain(input);
    const modern = Object.hasOwn(input, "modules"), builtIn = modern && Object.hasOwn(input, "companion");
    const value = exact(input, ["schema", "profile_id", "revision", "game_id", "identity", "behavior", "sources",
      ...(modern ? ["modules"] : []), ...(builtIn ? ["companion"] : [])]);
    checkIdRevision(value);
    if (!knownGame(value.game_id) || value.schema !== (builtIn ? resolvedV3 : modern ? resolvedV2 : resolvedV1)) invalid();
    value.identity = identity(value.identity, { resolved: modern });
    value.behavior = behavior(value.behavior, perHand);
    value.sources = exact(value.sources, [...identityKeys, "mode", perHand, "max_wait_ms", ...(builtIn ? companionKeys : [])]);
    if (builtIn) {
      value.companion = companion(value.companion);
      for (const key of companionKeys) {
        if (!["companion." + key, "games." + value.game_id + ".companion." + key].includes(value.sources[key])) invalid();
      }
    }
    for (const key of identityKeys) {
      if (!["global." + key, "games." + value.game_id + ".identity." + key].includes(value.sources[key])) invalid();
    }
    const inherited = modern && value.sources.mode === "global_behavior.mode";
    for (const key of Object.keys(value.behavior)) {
      const expected = inherited ? "global_behavior." + (key === perHand ? perRound : key) : "games." + value.game_id + ".behavior." + key;
      if (value.sources[key] !== expected) invalid();
    }
    if (modern) value.modules = modules(value.modules, value.game_id);
    return value;
  }
  function validateProfileBinding(input) {
    plain(input);
    const hasGame = Object.hasOwn(input, "game_id");
    const binding = exact(input, ["profile_id", "revision", "configuration_revision", ...(hasGame ? ["game_id"] : [])]);
    if (hasGame && !knownGame(binding.game_id)) invalid();
    checkIdRevision(binding);
    if (!Number.isSafeInteger(binding.configuration_revision) || binding.configuration_revision < 1) invalid();
    return binding;
  }
  return { exact, schemaFor, defaultProfileContent, validateProfileContent, validateProfile, resolveAiProfile,
    copyResolvedAiProfile, validateProfileBinding, maxModules, persona, games, presets, defaultCompanion, companionProfileContent };
}

if (typeof module === "object" && module.exports) module.exports = createAiProfileRules;
else globalThis.TokenGoldProfileRules = createAiProfileRules();
