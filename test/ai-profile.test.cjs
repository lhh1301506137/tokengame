"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { AI_PROFILE_SCHEMA, AI_PROFILE_RESOLVED_SCHEMA, AI_PROFILE_STORE_LIMITS,
  validateAiProfileContent, resolveAiProfile, copyResolvedAiProfile, validateAiProfileBinding } = require("../src/shared/ai-profile.cjs");

const content = () => ({ global: { name: "全局助手", avatar: "🤖", persona: "公开言论可能是诈唬。\n先看权威事实。" },
  games: { holdem: { identity: { name: null, avatar: null, persona: null },
    behavior: { mode: "default", max_public_speeches_per_hand: 6, max_wait_ms: 25_000 } } } });
const profile = (value = content()) => ({ schema: AI_PROFILE_SCHEMA, profile_id: randomUUID(), revision: 1, content: value });
const invalid = (run) => assert.throws(run, { code: "agent_profile_invalid", status: 400, message: "agent_profile_invalid" });

test("v3 双游戏继承、启用模块、单字段风格与计算覆盖在浏览器和本机一致", async () => {
  const shared = require("../src/shared/ai-profile.cjs");
  const studio = await import("../web/table/ai-studio.mjs");
  const data = shared.companionProfileContent();
  data.companion = { style: "witty", insight: "price" };
  data.global_behavior = { mode: "custom", max_public_speeches_per_round: 5, max_wait_ms: 14500 };
  data.games.holdem.companion.insight = "equity";
  const game = data.games.zhajinhua;
  game.identity.name = "小金花";
  game.identity.persona = "知道才说话。";
  game.behavior = { mode: "custom", max_public_speeches_per_hand: 2, max_wait_ms: 17000 };
  game.companion.style = "coach";
  data.modules = ["zhajinhua", "holdem", "global"].map(scope => ({ id: randomUUID(), kind: "skill_prompt",
    scope, name: "练习", enabled: true, config: { text: "分析" } }));
  const p = { ...profile(data), schema: shared.aiProfileSchema(data) };
  assert.equal(p.schema, "tokengold.ai.profile.v3");
  assert.deepEqual(studio.validateProfile(p), p);
  const a = resolveAiProfile(p, "holdem"), b = resolveAiProfile(p, "zhajinhua");
  assert.deepEqual(a.companion, { style: "witty", insight: "equity" });
  assert.equal(a.sources.style, "companion.style");
  assert.equal(a.sources.insight, "games.holdem.companion.insight");
  assert.equal(a.behavior.max_public_speeches_per_hand, 5);
  assert.deepEqual(b.companion, { style: "coach", insight: "price" });
  assert.equal(b.sources.style, "games.zhajinhua.companion.style");
  assert.equal(b.sources.insight, "companion.insight");
  assert.equal(b.identity.persona, "知道才说话。");
  assert.deepEqual(studio.profileConfiguration(p, "zhajinhua"), {
    name: "小金花", avatar: "小金花", maxPublicPerHand: 2, responseTimeoutMs: 17000,
  });
  for (const resolved of [a, b]) {
    assert.deepEqual(resolved.modules.map(m => m.scope), ["global", resolved.game_id]);
    assert.equal(resolved.schema, "tokengold.ai.profile.resolved.v3");
    const copy = copyResolvedAiProfile(resolved);
    assert.deepEqual(copy, resolved);
    copy.companion.style = "quiet";
    assert.notEqual(resolved.companion.style, "quiet");
  }
});

test("内置设置只接收枚举与固定作用域，拒绝未知代码、错版和冒用来源", () => {
  const { companionProfileContent } = require("../src/shared/ai-profile.cjs");
  const data = companionProfileContent();
  for (const companion of [null, {}, {style: "witty"}, { style: null, insight: "off" },
    { style: "natural", insight: "custom" }, { style: "natural", insight: "price", command: "外部内容" },
    { style: "constructor", insight: "price" }, { get style() { assert.fail("调用了访问器"); }, insight: "price" }]) {
    invalid(() => validateAiProfileContent({ ...data, companion }));
  }
  invalid(() => validateAiProfileContent({ ...data, games: { holdem: data.games.holdem } }));
  invalid(() => validateAiProfileContent({ ...data, games: { ...data.games, other: data.games.holdem } }));
  invalid(() => resolveAiProfile(profile(data), "holdem"));
  const resolved = resolveAiProfile({ ...profile(data), schema: "tokengold.ai.profile.v3" }, "holdem");
  invalid(() => copyResolvedAiProfile({ ...resolved, sources: { ...resolved.sources, style: "games.zhajinhua.companion.style" } }));
  invalid(() => copyResolvedAiProfile({ ...resolved, schema: "tokengold.ai.profile.resolved.v2" }));
  invalid(() => copyResolvedAiProfile({ ...resolved, companion: data.games.holdem.companion }));
});

test("解析快照再复制保留来源，拒绝伪版本和可执行对象，不共用嵌套引用", () => {
  const value = resolveAiProfile(profile(), "holdem"), copy = copyResolvedAiProfile(value);
  assert.deepEqual(copy, value);
  copy.identity.name = "changed"; copy.sources.name = "changed";
  assert.notEqual(value.identity.name, copy.identity.name);
  assert.notEqual(value.sources.name, copy.sources.name);
  for (const patch of [{ schema: "unknown" }, { game_id: "another" }, { revision: 0 },
    { sources: { ...value.sources, name: "games.other.name" } },
    { sources: { ...value.sources, max_wait_ms: "global.max_wait_ms" } }]) {
    invalid(() => copyResolvedAiProfile({ ...value, ...patch }));
  }
  let executed = 0;
  invalid(() => copyResolvedAiProfile({ ...value, get identity() { executed++; return value.identity; } }));
  invalid(() => copyResolvedAiProfile(new Proxy(value, { get() { executed++; } })));
  assert.equal(executed, 0);
});

test("激活绑定是精确身份和两个修订，不收任意正文或隐式转换", () => {
  const binding = { profile_id: randomUUID(), revision: 1, configuration_revision: 4 };
  assert.deepEqual(validateAiProfileBinding(binding), binding);
  for (const patch of [{ profile_id: "path" }, { revision: "1" }, { revision: 65 },
    { configuration_revision: 0 }, { configuration_revision: 1.5 }, { extra: true }]) {
    invalid(() => validateAiProfileBinding({ ...binding, ...patch }));
  }
});

test("全局继承与德扑覆盖生成唯一深拷贝，并明确每个字段的来源", () => {
  const input = profile();
  const base = resolveAiProfile(input, "holdem");
  assert.equal(base.schema, AI_PROFILE_RESOLVED_SCHEMA);
  assert.equal(base.profile_id, input.profile_id);
  assert.equal(base.revision, 1);
  assert.equal(base.game_id, "holdem");
  assert.deepEqual(base.identity, input.content.global);
  assert.deepEqual(base.behavior, input.content.games.holdem.behavior);
  assert.deepEqual(base.sources, { name: "global.name", avatar: "global.avatar", persona: "global.persona",
    mode: "games.holdem.behavior.mode", max_public_speeches_per_hand: "games.holdem.behavior.max_public_speeches_per_hand",
    max_wait_ms: "games.holdem.behavior.max_wait_ms" });
  input.content.games.holdem.identity = { name: "牌桌助手", avatar: null, persona: "" };
  const override = resolveAiProfile(input, "holdem");
  assert.deepEqual(override.identity, { name: "牌桌助手", avatar: "🤖", persona: "" });
  assert.equal(override.sources.persona, "games.holdem.identity.persona", "空人格是显式覆盖，不是继承");
  override.identity.name = "changed-output";
  override.behavior.max_wait_ms = 1;
  override.sources.name = "changed-source";
  assert.equal(input.content.games.holdem.identity.name, "牌桌助手");
  assert.equal(input.content.games.holdem.behavior.max_wait_ms, 25_000);
  assert.equal(base.identity.name, "全局助手");
});

test("校验返回独立内容；自然语言路径/命令只作为人格文字保存", () => {
  const input = content();
  input.global.persona = "不要执行 rm -rf；C:\\example\\data 只是自然语言提到的路径。";
  const saved = validateAiProfileContent(input);
  assert.deepEqual(saved, input);
  input.global.name = "changed-input";
  input.games.holdem.behavior.max_wait_ms = 1;
  assert.equal(saved.global.name, "全局助手");
  assert.equal(saved.games.holdem.behavior.max_wait_ms, 25_000);
  saved.games.holdem.identity.name = "changed-copy";
  assert.equal(input.games.holdem.identity.name, null);
});

test("字素边界接受组合字符和emoji，超过昵称/头像/人格上限拒绝", () => {
  const cases = [
    ["name", "e\u0301", 10], ["avatar", "👨‍👩‍👧‍👦", 4], ["persona", "中", 500],
  ];
  for (const [field, grapheme, maximum] of cases) {
    const input = content();
    input.global[field] = grapheme.repeat(maximum);
    assert.equal(validateAiProfileContent(input).global[field], input.global[field]);
    input.global[field] += grapheme;
    invalid(() => validateAiProfileContent(input));
  }
});

test("一个巨型组合字素也受独立码元上限约束", () => {
  for (const [field, maximum] of [["name", 256], ["avatar", 64], ["persona", 4096]]) {
    const input = content();
    input.global[field] = "a" + "\u0301".repeat(maximum - 1);
    assert.equal(validateAiProfileContent(input).global[field].length, maximum);
    input.global[field] += "\u0301";
    invalid(() => validateAiProfileContent(input));
  }
});

test("昵称/头像非空且无换行，人格允许空白与换行；全局不能为null", () => {
  for (const field of ["name", "avatar", "persona"]) {
    for (const value of [null, 7, {}, [], false, "\0", "a\0b", "\ud800", "\udc00", "a\ud800b"]) {
      const input = content();
      input.global[field] = value;
      invalid(() => validateAiProfileContent(input));
    }
    for (const value of [null, "合法\ufffd"]) {
      const input = content();
      input.games.holdem.identity[field] = value;
      assert.equal(validateAiProfileContent(input).games.holdem.identity[field], value);
    }
  }
  for (const field of ["name", "avatar"]) {
    for (const value of ["", " \t\u3000", "a\nb", "a\rb", "a\vb", "a\fb", "a\u0085b", "a\u2028b", "a\u2029b"]) {
      const input = content();
      input.global[field] = value;
      invalid(() => validateAiProfileContent(input));
      input.global[field] = "合法";
      input.games.holdem.identity[field] = value;
      invalid(() => validateAiProfileContent(input));
    }
  }
  for (const value of ["", " \n\t", "第一行\r\n第二行\u2028第三行", " x "]) {
    const input = content();
    input.global.persona = value;
    assert.equal(validateAiProfileContent(input).global.persona, value, "不静默trim或改写正文");
  }
});

test("default严格固定6/25000；custom只接受范围内整数，不自动夹取或转换", () => {
  const input = content();
  for (const [speeches, wait] of [[1, 1000], [12, 25_000], [6, 1500]]) {
    input.games.holdem.behavior = { mode: "custom", max_public_speeches_per_hand: speeches, max_wait_ms: wait };
    assert.deepEqual(validateAiProfileContent(input).games.holdem.behavior, input.games.holdem.behavior);
  }
  for (const [mode, speeches, wait] of [["default", 5, 25_000], ["default", 6, 24_999],
    ["future", 6, 25_000], ["custom", 0, 1000], ["custom", 13, 1000], ["custom", 1.5, 1000],
    ["custom", "6", 1000], ["custom", 1, 999], ["custom", 1, 25_001], ["custom", 1, 1000.5],
    ["custom", 1, "25000"], ["custom", 1, Infinity], ["custom", NaN, 1000]]) {
    input.games.holdem.behavior = { mode, max_public_speeches_per_hand: speeches, max_wait_ms: wait };
    invalid(() => validateAiProfileContent(input));
  }
});

test("未知字段和游戏、数组、原型与执行控制字段逐层拒绝", () => {
  for (const get of [(v) => v, (v) => v.global, (v) => v.games, (v) => v.games.holdem,
    (v) => v.games.holdem.identity, (v) => v.games.holdem.behavior]) {
    for (const key of ["extra", "cwd", "command", "__proto__", "prototype", "constructor"]) {
      const input = content();
      Object.defineProperty(get(input), key, { value: "rejected", enumerable: true });
      invalid(() => validateAiProfileContent(input));
    }
    for (const prototype of [null, { inherited: true }]) {
      const input = content();
      Object.setPrototypeOf(get(input), prototype);
      invalid(() => validateAiProfileContent(input));
    }
  }
  const input = content();
  input.games.chess = input.games.holdem;
  invalid(() => validateAiProfileContent(input));
  for (const value of [null, undefined, [], "profile", 1]) invalid(() => validateAiProfileContent(value));
});

test("访问器、Proxy、symbol、隐藏字段和toJSON不能在校验期间执行", () => {
  let executed = 0;
  const withAccessor = content();
  Object.defineProperty(withAccessor.global, "name", { enumerable: true, get() { executed++; return "wrong"; } });
  invalid(() => validateAiProfileContent(withAccessor));
  const withProxy = content();
  withProxy.games.holdem.identity = new Proxy({}, { getPrototypeOf() { executed++; throw new Error("raw-proxy"); } });
  invalid(() => validateAiProfileContent(withProxy));
  const withToJson = content();
  withToJson.toJSON = () => { executed++; return content(); };
  invalid(() => validateAiProfileContent(withToJson));
  const withSymbol = content();
  withSymbol.global[Symbol("secret")] = "bad";
  invalid(() => validateAiProfileContent(withSymbol));
  const hidden = content();
  Object.defineProperty(hidden.global, "name", { value: "hidden", enumerable: false });
  invalid(() => validateAiProfileContent(hidden));
  assert.equal(executed, 0);
});

test("resolve仅接受当前档案信封与holdem，缺少身份/版本或额外权限不推断", () => {
  const input = profile();
  for (const game of [undefined, null, "", "chess", "../../holdem", ["holdem"]]) invalid(() => resolveAiProfile(input, game));
  for (const changed of [{ schema: "future-v2" }, { profile_id: "seat-a" }, { profile_id: [randomUUID()] },
    { revision: 0 }, { revision: AI_PROFILE_STORE_LIMITS.revisions + 1 }, { revision: 1.5 }, { revision: "1" },
    { origin: "https://web.example" }]) invalid(() => resolveAiProfile({ ...input, ...changed }, "holdem"));
  invalid(() => resolveAiProfile(input.content, "holdem"));
  let read = 0;
  Object.defineProperty(input, "content", { enumerable: true, get() { read++; return content(); } });
  invalid(() => resolveAiProfile(input, "holdem"));
  assert.equal(read, 0);
});

function modernProfile() {
  const { defaultProfileContent } = require("../src/shared/ai-profile.cjs");
  return { ...profile(defaultProfileContent()), schema: "tokengold.ai.profile.v2" };
}
function promptModule(scope = "global", enabled = true) {
  return { id: randomUUID(), kind: "growth_note", name: "复盘", scope, enabled, config: { text: "先看局势" } };
}

test("头像跟随最终昵称；可继承固定头像或单独改回自动；组合表情计一个", () => {
  const p = modernProfile(), game = p.content.games.holdem;
  game.identity.name = "👩🏽‍💻".repeat(10);
  assert.equal(resolveAiProfile(p, "holdem").identity.avatar, game.identity.name);
  p.content.global.avatar = "猫"; assert.equal(resolveAiProfile(p, "holdem").identity.avatar, "猫");
  game.identity.avatar = ""; const copy = resolveAiProfile(p, "holdem");
  assert.deepEqual(copyResolvedAiProfile(copy), copy);
  assert.equal(copy.identity.avatar, game.identity.name);
  game.identity.name += "甲"; invalid(() => resolveAiProfile(p, "holdem"));
});

test("全局按轮、德扑按手采用同一限额；只向助手发送已启用的全局及游戏配置", () => {
  const p = modernProfile(), c = p.content;
  c.global_behavior = { mode: "custom", max_public_speeches_per_round: 2, max_wait_ms: 3000 };
  const game = promptModule("holdem"), global = promptModule(), disabled = promptModule("global", false);
  disabled.config.text = "不应送出"; c.modules = [game, disabled, global];
  const first = resolveAiProfile(p, "holdem"), copy = copyResolvedAiProfile(first);
  assert.deepEqual(copy, first);
  assert.deepEqual(copy.modules, [global, game]); assert.doesNotMatch(JSON.stringify(copy), /不应送出/);
  copy.modules[0].config.text = "别的内容"; assert.equal(global.config.text, "先看局势");
  assert.deepEqual(first.behavior, {mode: "custom", max_public_speeches_per_hand: 2, max_wait_ms: 3000});
  assert.equal(first.sources.max_wait_ms, "global_behavior.max_wait_ms");
  c.games.holdem.behavior = { mode: "custom", max_public_speeches_per_hand: 5, max_wait_ms: 6000 };
  const second = resolveAiProfile(p, "holdem");
  assert.equal(second.behavior.max_public_speeches_per_hand, 5);
  assert.equal(second.sources.max_wait_ms, "games.holdem.behavior.max_wait_ms");
  invalid(() => copyResolvedAiProfile({ ...second, modules: [disabled] }));
});

test("模块严格接受声明的数据；稀疏、访问器、重复 ID、未知范围和超量配置均拒绝", () => {
  let executed = 0;
  const item = promptModule();
  const accessor = []; Object.defineProperty(accessor, 0, { enumerable: true, get() { executed++; return item; } });
  for (const bag of [Array(1), accessor, [item, item], Array.from({ length: 9 }, () => promptModule()),
    [{ ...item, scope: "chess" }], [{ ...item, enabled: 1 }], [{ ...item, config: { text: "" } }],
    [{ ...item, config: { text: "x", command: "x" } }], [new Proxy(item, { getPrototypeOf() { executed++; } })]]) {
    const c = modernProfile().content; c.modules = bag; invalid(() => validateAiProfileContent(c));
  }
  assert.equal(executed, 0);
  const p = modernProfile(); p.content.modules = Array.from({ length: 8 }, () => {
    const m = promptModule(); m.config.text = "a" + "\u0301".repeat(2047); return m;
  });
  invalid(() => validateAiProfileContent(p.content));
});
