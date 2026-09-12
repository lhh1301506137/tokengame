"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { guestAllowed, requestAllowed, pluginRequestAllowed, assessPlugins, binaryShaFor, PLUGIN_CONFIG, assess, assessDiagnostic, assessGameRequestDiagnostic, main } = require("../test-support/managed-codex-sandbox.cjs");
const { createHash } = require("node:crypto");
const context = { platform: "win32", username: "WDAGUtilityAccount", home: "C:/Users/WDAGUtilityAccount",
  executable: "C:/TokenGoldInput/bin/node.exe", scriptDirectory: "C:/TokenGoldInput/test-support" };
const args = ["--run", "9e358381-d6b3-4f86-8696-1fa0b3f0e9ee"];
function request(i) { return { method: "POST", path: "/v1/responses", fake_auth: true, tool_count: 0,
  skill_catalog: false, skill_body_visible: false, mcp_catalog: false, source_roots_within_fixture: true,
  has_alpha: i !== 1, has_beta: i === 2, finished: true, status: 200 }; }
function success() { return { error: null, boundary_error: null, listener_closed: true, input_unchanged: true,
  parent_environment_unchanged: true, sources_unchanged: true, mcp_logs_empty: true, state_closed: true,
  same_task: true, same_runtime: true, private_test: true, private_setup_ms: 4, private_response_ms: 3,
  private_text: "我准备好了！让我们开始战斗吧", real_model_calls: 0, cost_usd: 0,
  cases: ["seat", "seat_resume"].map((name, i) => ({ name, output: { kind: "public_speech", text: ["合成回合A", "合成回合B"][i] },
    runtime_source: ["thread_start", "thread_resume"][i], connect_ms: 500, turn_ms: 100, close_ms: 400, cleanup_ok: true, receipt_valid: true })),
  requests: [0, 1, 2].map(request) }; }
test("guest context and explicit entry are mandatory before effects", async () => {
  assert.equal(guestAllowed(context, args), true);
  assert.equal(guestAllowed(context, ["--inspect-tools", args[1]]), true);
  assert.equal(guestAllowed(context, ["--refuse-tools", args[1]]), true);
  assert.equal(guestAllowed(context, ["--table-runner", args[1]]), true);
  assert.equal(guestAllowed(context, ["--agent-runner", args[1]]), true);
  assert.equal(guestAllowed(context, ["--inspect-game-request", args[1]]), true);
  assert.equal(guestAllowed(context, ["--installed-plugins", args[1]]), true);
  assert.equal((await main(["--installed-plugins", args[1]])).status, "not_run");
  assert.equal((await main(["--inspect-game-request", args[1]])).status, "not_run");
  for (const key of Object.keys(context)) assert.equal(guestAllowed({ ...context, [key]: "wrong" }, args), false);
  for (const value of [[], ["--run"], ["--run", "bad"], [...args, "extra"], ["--other", args[1]]]) assert.equal(guestAllowed(context, value), false);
  assert.equal((await main([])).status, "not_run");
});
test("插件兼容入口绑定当前程序，旧入口的程序身份不改变", () => {
  assert.equal(binaryShaFor(), "e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75");
  assert.equal(binaryShaFor("installed_plugins"), "081e4de4be8e38fac6ed4d95e3b1a0b9f6d31c090ddc36e1696b349fe406f575");
  assert.throws(() => binaryShaFor("unknown"));
  assert.equal((PLUGIN_CONFIG.match(/^\[plugins\./gm) ?? []).length, 3);
  assert.match(PLUGIN_CONFIG, /enabled = true/); assert.match(PLUGIN_CONFIG, /enabled = false/);
  assert.doesNotMatch(PLUGIN_CONFIG, /command|env|url|token/i);
});
test("插件兼容只接受一条无牌局历史的私测与完整退出证据", () => {
  const r = { ...success(), purpose: "installed_plugin_private", binary_sha256: binaryShaFor("installed_plugins"),
    plugin_config_sha256: createHash("sha256").update(PLUGIN_CONFIG).digest("hex"),
    cases: [{ ...success().cases[0], name: "plugin_private" }], requests: [request(1)] };
  assert.equal(assessPlugins(r), true); assert.equal(assess(r), false);
  assert.equal(pluginRequestAllowed(request(1), 0), true);
  assert.equal(pluginRequestAllowed(request(1), 1), false);
  for (const change of [v => { v.binary_sha256 = binaryShaFor(); }, v => { v.plugin_config_sha256 = "wrong"; },
    v => { v.requests = []; }, v => { v.requests.push(request(1)); }, v => { v.cases.push({ ...v.cases[0] }); },
    v => { v.requests[0].has_alpha = true; }, v => { v.requests[0].has_beta = true; }, v => { v.requests[0].tool_count = 1; },
    v => { v.requests[0].status = 400; }, v => { v.private_test = false; }, v => { v.private_text = "wrong"; },
    v => { v.cases[0].receipt_valid = false; }, v => { v.cases[0].close_ms = 2000; }, v => { v.sources_unchanged = false; }]) {
    const bad = structuredClone(r); change(bad); assert.equal(assessPlugins(bad), false);
  }
});
test("focused request inspection proves observation and cleanup, never successful AI publication", () => {
  const value = { ...success(), purpose: "game_request_diagnostic", case_passed: false, boundary_error: "diagnostic_request_refused",
    request_attempts: 1, requests: [], cases: [{ ...success().cases[0], name: "table_seat", table: { runner_cleanup_ok: true, beta_closed: true } }],
    request_diagnostic: { inspection_passed: false, failure: { stage: "one_current_input" }, status: 400, finished: true } };
  assert.equal(assessGameRequestDiagnostic(value), true); assert.equal(assess(value), false);
  const matched = structuredClone(value); matched.request_diagnostic = { inspection_passed: true, failure: null, status: 400, finished: true };
  assert.equal(assessGameRequestDiagnostic(matched), true);
  for (const change of [v => { v.request_attempts = 0; }, v => { v.request_attempts = 2; }, v => { v.case_passed = true; },
    v => { v.request_diagnostic.finished = false; }, v => { v.request_diagnostic.status = 200; }, v => { v.request_diagnostic.failure.stage = "handler_error"; },
    v => { v.cases[0].receipt_valid = false; }, v => { v.cases[0].close_ms = 2000; }, v => { v.cases[0].table.beta_closed = false; },
    v => { v.requests.push(request(0)); }, v => { v.input_unchanged = false; }]) { const v = structuredClone(value); change(v); assert.equal(assessGameRequestDiagnostic(v), false); }
});
test("request boundary separates persistent history from private diagnostic", () => {
  for (const i of [0, 1, 2]) {
    assert.equal(requestAllowed(request(i), i), true);
    for (const key of ["fake_auth", "skill_catalog", "skill_body_visible", "mcp_catalog", "source_roots_within_fixture", "has_alpha", "has_beta"])
      assert.equal(requestAllowed({ ...request(i), [key]: !request(i)[key] }, i), false, key);
    assert.equal(requestAllowed({ ...request(i), tool_count: 1 }, i), false);
  }
  assert.equal(requestAllowed(request(0), 3), false);
});
test("assessment requires actual restoration, no sources, full cleanup, and exact response count", () => {
  assert.equal(assess(success()), true);
  for (const key of ["listener_closed", "input_unchanged", "parent_environment_unchanged", "sources_unchanged", "mcp_logs_empty",
    "state_closed", "same_task", "same_runtime", "private_test"])
    assert.equal(assess({ ...success(), [key]: false }), false, key);
  for (const key of ["cleanup_ok", "receipt_valid"]) { const value = success(); value.cases[1][key] = false; assert.equal(assess(value), false, key); }
  for (const [key, limit] of [["connect_ms", 5000], ["turn_ms", 10000], ["close_ms", 2000]]) {
    const value = success(); value.cases[0][key] = limit; assert.equal(assess(value), false, key);
  }
  const empty = success(); empty.requests = []; assert.equal(assess(empty), false);
  const extra = success(); extra.requests.push(request(2)); assert.equal(assess(extra), false);
  const privateLeak = success(); privateLeak.requests[1].has_alpha = true; assert.equal(assess(privateLeak), false);
  const unfinished = success(); unfinished.requests[0].finished = false; assert.equal(assess(unfinished), false);
});
test("inventory-only refusal cannot be promoted to a successful integration", () => {
  const value = { ...success(), purpose: "tool_inventory_only", case_passed: false,
    boundary_error: "inventory_captured_request_refused", error: "driver_cancelled", cases: success().cases.slice(0, 1),
    requests: [{ ...request(0), tool_count: 1, tool_inventory: [{ type: "function", name: "synthetic_tool" }], status: 400 }] };
  assert.equal(assessDiagnostic(value), true); assert.equal(assess(value), false);
  for (const key of ["listener_closed", "state_closed", "input_unchanged", "parent_environment_unchanged", "sources_unchanged", "mcp_logs_empty"])
    assert.equal(assessDiagnostic({ ...value, [key]: false }), false, key);
  assert.equal(assessDiagnostic({ ...value, case_passed: true }), false);
  assert.equal(assessDiagnostic({ ...value, cases: [{ ...value.cases[0], receipt_valid: false }] }), false);
  assert.equal(assessDiagnostic({ ...value, requests: [{ ...value.requests[0], status: 200 }] }), false);
  assert.equal(assessDiagnostic({ ...value, requests: [{ ...value.requests[0], source_roots_within_fixture: false }] }), false);
});
