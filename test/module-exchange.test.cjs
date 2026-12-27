"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../web/table/ai-profile-rules.js")();
const exchange = import("../web/table/module-exchange.mjs");
const original = {
  id: "f17ed122-c505-422f-ae0f-b30769e18d19", kind: "growth_note", name: "一次复盘",
  scope: "holdem", enabled: true, config: { text: '线索 "不完整" 👋\n<script>window.shouldNotRun()</script>' },
};
const moduleFile = source => new Blob([source], { type: "application/json" });

test("单个模块只携带文字字段与适用范围，重新选范围后生成全新、未启用的可编辑草稿", async () => {
  const { exportModule, readModuleFile, createModuleDraft } = await exchange;
  const json = exportModule({ ...original, profile_id: "hidden", player_id: "private" }, rules);
  const parsed = await readModuleFile(moduleFile(json), rules);
  assert.deepEqual(parsed, { schema: "tokengold.ai.module.v1", kind: original.kind, scope: original.scope,
    name: original.name, text: original.config.text });
  assert.ok(!json.includes(original.id));
  assert.ok(Object.isFrozen(parsed));
  const draft = createModuleDraft(parsed, "zhajinhua", rules);
  assert.notEqual(draft.id, original.id);
  assert.notEqual(draft.id, createModuleDraft(parsed, "global", rules).id);
  assert.deepEqual(draft, { ...original, id: draft.id, scope: "zhajinhua", enabled: false });
  assert.deepEqual(rules.validateProfileContent({ ...rules.defaultProfileContent(), modules: [draft] }).modules[0], draft);
  assert.throws(() => createModuleDraft(parsed, "", rules));
  assert.throws(() => createModuleDraft(parsed, "other", rules));
  draft.config.text = "改写";
  assert.equal(parsed.text, original.config.text);
});

test("文件在读取前限大小，拒绝无效 UTF-8、重复键、额外权限或身份、越界字素和不支持的模块", async () => {
  const { exportModule, readModuleFile, maxModuleBytes } = await exchange;
  let reads = 0;
  for (const size of [0, maxModuleBytes + 1, NaN, "8"]) {
    await assert.rejects(readModuleFile({ size, async arrayBuffer() { reads++; } }, rules));
  }
  assert.equal(reads, 0);
  const data = JSON.parse(exportModule(original, rules));
  for (const patch of [{ kind: "mcp" }, { id: original.id }, { enabled: false }, { tools: [] }, { schema: "v2" },
    { name: "x".repeat(25) }, { text: "👋".repeat(501) }, { text: "\0" }, { text: [] }, { text: " \n " },
    { scope: "fictional" }, { name: null }, { text: undefined }, { name: { value: "secret" } }]) {
    await assert.rejects(readModuleFile(moduleFile(JSON.stringify({ ...data, ...patch })), rules));
  }
  const json = JSON.stringify(data);
  for (const source of ["null", "{", "[" + json + "]", new Uint8Array([0xc0, 0xaf]),
    '{"scope":"global",' + json.slice(1), '{"__proto__":{},' + json.slice(1), '{"na\\u006de":42,' + json.slice(1)]) {
    await assert.rejects(readModuleFile(moduleFile(source), rules));
  }
  assert.throws(() => exportModule({ ...original, config: { text: " " } }, rules));
});

const { fakeRoot } = require("../test-support/usage-dom.cjs");

test("模板、导入、重新换档和迟到文件都不能自动写入。仅用户选定范围并再次点击才产生停用草稿", async () => {
  const { mountModuleExchange, exportModule } = await exchange;
  const { root, button, all, status } = fakeRoot();
  let items = [];
  const panel = mountModuleExchange(root, { rules, getModules: () => items, addDraft(draft) { items.push(draft); } });
  button("预览模板").click();
  const target = all("select").at(-1), add = button("加入停用草稿");
  assert.equal(add.disabled, true);
  assert.equal(items.length, 0);
  const file = all("input")[0];
  const upload = data => {
    file.files = [data];
    file.dispatchEvent(new Event("change"));
  };
  const json = exportModule(original, rules);
  let finish;
  upload({ size: Buffer.byteLength(json), arrayBuffer: () => new Promise(done => { finish = done; }) });
  items = [];
  panel.render();
  finish(await moduleFile(json).arrayBuffer());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(all("textarea")[0].value, "");
  upload(moduleFile(json));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(all("textarea")[0].value, original.config.text);
  assert.equal(all("script").length, 0);
  assert.equal(items.length, 0);
  assert.equal(target.value, "");
  target.value = "global"; target.dispatchEvent(new Event("change"));
  assert.equal(add.disabled, false);
  add.click(); add.click();
  assert.equal(items.length, 1);
  assert.equal(items[0].scope, "global");
  assert.equal(items[0].enabled, false);
  assert.match(status(), /已加入停用草稿/);
  button("预览导出").click();
  items[0].config.text = "用户刚修改过";
  button("下载这份 JSON").click();
  assert.match(status(), /重新预览/);
  assert.equal(all("a").length, 0);
});

test("预算面板只保存已确认的有效编辑，不把本席用量留在另一席或无授权状态", async () => {
  const { mountAiUsage, readUsagePreference } = await import("../web/table/ai-usage.mjs");
  const { root, all, button, status } = fakeRoot();
  const panel = mountAiUsage(root);
  assert.doesNotThrow(() => panel.renderTable(null));
  const [hand, session] = all("input");
  const save = button("保存下次接入预算");
  hand.value = "0"; save.click();
  assert.equal(readUsagePreference().saved, false);
  hand.value = "1"; session.value = "10"; all("select")[0].value = "eco";
  panel.render({ busy: true });
  assert.equal(save.disabled, true);
  panel.render({ busy: false });
  save.click();
  assert.deepEqual(readUsagePreference().policy, { mode: "eco", per_hand: 1, per_session: 10 });
  const view = { approved: true, usageSupported: true, driverReady: true, seat: "active",
    seatUsage: { policy: readUsagePreference().policy, hand_index: 1, hand_calls: 1, calls: 1,
      published: 1, silent: 0, discarded: 0, unknown: 0, skipped_mode: 0, skipped_budget: 1 } };
  panel.render(view);
  assert.match(status(), /本手额度已用完/);
  for (const changes of [{ approved: false }, { seat: "in_use" }, { driverReady: false }, { busy: true }]) {
    panel.render({ ...view, ...changes });
    assert.doesNotMatch(status(), /本手额度|已公开/);
  }
  panel.render(view);
  button("恢复默认预算").click();
  assert.deepEqual(readUsagePreference().policy, { mode: "standard", per_hand: 3, per_session: 30 });
  assert.equal(readUsagePreference().saved, false);
});

test("调用预算单手示例按两种上限中较小者分配，模式、空值和超限输入逐项核对", async () => {
  const { budgetPlan } = await import("../web/table/ai-usage.mjs");
  for (const mode of ["standard", "eco", "active", "reserve", "on_request"]) {
    for (const hand of [1, 2, 3, 12]) for (const session of [1, 2, 9, 300]) {
      const { shared, reserved } = budgetPlan(mode, hand, session);
      const limit = Math.min(hand, session);
      assert.equal(shared + reserved, limit);
      assert.equal(reserved, mode === "reserve" ? 1 : mode === "on_request" ? limit : 0);
    }
  }
  for (const x of ["none", "constructor", null, {}, ["eco"]]) assert.equal(budgetPlan(x, 1, 1), null);
  for (const x of [0, -1, 1.25, NaN, null, "1", undefined]) {
    assert.equal(budgetPlan("reserve", x, 10), null);
    assert.equal(budgetPlan("active", 1, x), null);
  }
  assert.equal(budgetPlan("reserve", 13, 2), null);
  assert.equal(budgetPlan("reserve", 1, 301), null);
});

test("编辑预算即时预览，不影响已保存的策略。接入中禁止保存与重置，旧助手说明原因", async t => {
  const { mountAiUsage, readUsagePreference, budgetIssue } = await import("../web/table/ai-usage.mjs");
  const { root, all, button, status } = fakeRoot();
  let saved = 0;
  const card = mountAiUsage(root, null, () => saved++);
  const change = (el, value) => { el.value = value; el.dispatchEvent(new Event("input")); };
  const save = button("保存下次接入预算"), reset = button("恢复默认预算");
  const [mode] = all("select"), [hand, session] = all("input");
  const slots = all("span").find(el => el.className === "usage-slots");
  const allocation = all("span").find(el => el.className === "usage-allocation");
  const view = { approved: true, usageSupported: true };
  t.after(() => { card.render(view); reset.click(); });
  change(mode, "reserve");
  assert.deepEqual(slots.children.map(el => el.className), ["usage-shared","usage-shared","usage-question"]);
  change(session, "1");
  assert.equal(allocation.textContent, "仅供提问 1 次");
  change(hand, "");
  assert.equal(slots.children.length, 0);
  assert.equal(allocation.textContent, "");
  save.click();
  assert.equal(saved, 0);
  change(hand, "3");
  card.render(view, true);
  for (const field of [mode, hand, session, save, reset]) assert.ok(field.disabled);
  for (const field of [save, reset]) field.dispatchEvent(new Event("click"));
  assert.equal(saved, 0);
  assert.equal(readUsagePreference().saved, false);
  card.render(view);
  save.click();
  assert.equal(saved, 1);
  assert.match(card.entryBudget(), /给提问留一次/);
  assert.match(card.studioBudget(12), /整场 1 次.*档案 12 条.*最多发言 1 条/);
  assert.match(card.studioBudget(0), /请输入/);
  card.render(view);
  assert.match(status(), /不支持给提问/);
  assert.equal(budgetIssue({...view,questionReserve:true}), "");
  assert.equal(budgetIssue({...view,approved:false}), "");
  reset.click();
  assert.equal(slots.children.length, 3);
  assert.equal(allocation.textContent, "最多自动评估 3 次");
  assert.match(card.entryBudget(1), /评估每手最多 3 次.*按档案 1 条.*最多发言 1 条/);
  assert.match(card.studioBudget(6), /每手 3 次评估.*最多发言 3 条/);
  assert.equal(budgetIssue(view), "");
});
