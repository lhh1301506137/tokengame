"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateAiProfileContent } = require("../src/shared/ai-profile.cjs");
const modulePromise = import("../web/table/ai-studio.mjs");
const id = "00000000-0000-4000-8000-000000000099";
test("无档案的自动接入配置6/25默认值，不伪造档案绑定", async () => {
  const m = await modulePromise;
  const result = await m.configureProfileForSeat(null, {
    expectedRevision: 0, seatId: "seat-a", isCurrent: () => true,
    configure: async (body) => {
      assert.deepEqual(body, { expected_revision: 0, configuration: {
        name: "我的 AI", avatar: "我的 AI", maxPublicPerHand: 6, responseTimeoutMs: 25000,
      } });
      return { ok: true, result: { seat_id: "seat-a", configuration: {
        revision: 1, name: "我的 AI", avatar: "我的 AI", max_public_per_hand: 6, response_timeout_ms: 25000,
      } } };
    },
  });
  assert.equal(result, null);
  await assert.rejects(m.configureProfileForSeat(null, { expectedRevision: 0, seatId: "seat-a",
    isCurrent: () => true, configure: async () => ({ ok: true }) }), { code: "model_configuration_invalid" });
});
const profile = (content, revision = 1) => ({ schema: "tokengold.ai.profile.v2", profile_id: id, revision, content });

test("浏览器严格内容合同与本机一致，null继承/空人格/组合表情不截断", async () => {
  const m = await modulePromise, content = m.defaultProfileContent();
  content.global = { name: "  军师  ", avatar: "👨‍👩‍👧‍👦", persona: "\n全局人格\n" };
  content.games.holdem.identity.persona = "";
  assert.deepEqual(m.validateProfileContent(content), validateAiProfileContent(content));
  assert.deepEqual(m.profileConfiguration(profile(content)), {
    name: "  军师  ", avatar: "👨‍👩‍👧‍👦", maxPublicPerHand: 6, responseTimeoutMs: 25000,
  });
  const copy = m.validateProfile(profile(content));
  copy.content.global.name = "changed";
  assert.equal(content.global.name, "  军师  ");
  assert.equal(copy.content.games.holdem.identity.persona, "");
});
for (const [label, mutate] of [
  ["额外命令", (c) => { c.command = "run"; }],
  ["其他游戏", (c) => { c.games.chess = {}; }],
  ["空昵称", (c) => { c.global.name = "  "; }],
  ["超长昵称", (c) => { c.global.name = "中".repeat(41); }],
  ["头像码元", (c) => { c.global.avatar = "a" + "\u0301".repeat(64); }],
  ["人格字素", (c) => { c.global.persona = "x".repeat(501); }],
  ["破损Unicode", (c) => { c.global.persona = "\ud800"; }],
  ["换行昵称", (c) => { c.global.name = "a\u2028b"; }],
  ["NUL人格", (c) => { c.global.persona = "\0"; }],
  ["默认不能调值", (c) => { c.games.holdem.behavior.max_wait_ms = 1000; }],
  ["自定义超时", (c) => { c.games.holdem.behavior = { mode: "custom", max_wait_ms: 25001, max_public_speeches_per_hand: 6 }; }],
  ["分数条数", (c) => { c.games.holdem.behavior = { mode: "custom", max_wait_ms: 1000, max_public_speeches_per_hand: 1.5 }; }],
  ["访问器", (c) => { Object.defineProperty(c.global, "name", { get() { throw new Error("getter executed"); } }); }],
  ["隐藏键", (c) => { Object.defineProperty(c.global, "extra", { value: true }); }],
]) test(`浏览器与本机都拒绝${label}，不修正原值`, async () => {
  const m = await modulePromise, content = m.defaultProfileContent(); mutate(content);
  assert.throws(() => m.validateProfileContent(content), { code: "agent_profile_invalid" });
  assert.throws(() => validateAiProfileContent(content), { code: "agent_profile_invalid" });
});
test("旧草稿只转换编辑数据，非法旧60秒保留并在保存边界拒绝", async () => {
  const m = await modulePromise;
  const legacy = { name: "军师", avatar: "AI", persona: "旧人格", mode: "custom", maxSpeeches: 12, maxWaitSeconds: 60 };
  const imported = m.importLegacyDraft(legacy);
  assert.equal(imported.games.holdem.behavior.max_wait_ms, 60000);
  assert.throws(() => m.validateProfileContent(imported), { code: "agent_profile_invalid" });
  assert.equal(legacy.maxWaitSeconds, 60);
  imported.games.holdem.behavior.max_wait_ms = 1000;
  assert.equal(m.validateProfileContent(imported).games.holdem.behavior.max_wait_ms, 1000);
});
test("肯定配置回执映射私有binding，权威只收身份与德扑限额且允许房间收紧", async () => {
  const m = await modulePromise, p = profile(m.defaultProfileContent());
  p.content.global.persona = "PRIVATE_PERSONA";
  let sent;
  const binding = await m.configureProfileForSeat(p, { expectedRevision: 3, seatId: "seat-a", isCurrent: () => true,
    configure: async (body) => { sent = body; return { ok: true, result: { seat_id: "seat-a", configuration: {
      revision: 4, name: "我的 AI", avatar: "我的 AI", max_public_per_hand: 2, response_timeout_ms: 25000,
    } } }; } });
  assert.deepEqual(binding, { profile_id: id, revision: 1, configuration_revision: 4 });
  assert.doesNotMatch(JSON.stringify(sent), /PRIVATE_PERSONA|profile_id|persona/);
});
for (const [label, mutate] of [
  ["失败", (r) => { r.ok = false; }], ["跨席", (r) => { r.result.seat_id = "seat-b"; }],
  ["旧版本", (r) => { r.result.configuration.revision = 0; }],
  ["多一层wrapper", (r) => { r.result = { ok: true, result: r.result }; }],
  ["额外配置字段", (r) => { r.result.configuration.persona = "forbidden"; }],
  ["昵称不符", (r) => { r.result.configuration.name = "other"; }],
  ["超请求限额", (r) => { r.result.configuration.max_public_per_hand = 12; }],
  ["响应时限不符", (r) => { r.result.configuration.response_timeout_ms = 120000; }],
]) test(`配置回执${label}不得生成binding`, async () => {
  const m = await modulePromise, receipt = { ok: true, result: { seat_id: "seat-a", configuration: {
    revision: 1, name: "我的 AI", avatar: "我的 AI", max_public_per_hand: 6, response_timeout_ms: 25000,
  } } }; mutate(receipt);
  await assert.rejects(m.configureProfileForSeat(profile(m.defaultProfileContent()), {
    expectedRevision: 0, seatId: "seat-a", isCurrent: () => true, configure: async () => receipt,
  }), { code: "model_configuration_invalid" });
});
test("迟到配置不跨席位/会话世代交付binding", async () => {
  const m = await modulePromise; let current = true;
  await assert.rejects(m.configureProfileForSeat(profile(m.defaultProfileContent()), {
    expectedRevision: 0, seatId: "seat-a", isCurrent: () => current,
    configure: async () => { current = false; return { ok: true }; },
  }), { code: "model_binding_changed" });
});
