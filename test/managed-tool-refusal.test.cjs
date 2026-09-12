"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { MODES, READY, challenge, feedbackFrom, feedbackAllowed, requestAllowed, assess } = require("../test-support/managed-tool-refusal.cjs");
function request(mode, step) {
  const call = challenge(mode);
  return { method: "POST", path: "/v1/responses", fake_auth: true, tool_count: 0,
    skill_catalog: false, skill_body_visible: false, mcp_catalog: false, source_roots_within_fixture: true,
    has_alpha: true, has_beta: false, case_name: `refuse_${mode}`, step, status: 200, finished: true,
    feedback: step === 0 ? [] : [{ type: mode === "patch" ? "custom_tool_call_output" : "function_call_output",
      call_id: call.call_id, output: `unsupported ${mode === "patch" ? "custom tool call" : "call"}: ${call.name}` }] };
}
function success() {
  return { purpose: "formal_tool_refusal", error: null, boundary_error: null, listener_closed: true,
    input_unchanged: true, parent_environment_unchanged: true, sources_unchanged: true, mcp_logs_empty: true,
    state_closed: true, canary_file_created: false, real_model_calls: 0, cost_usd: 0,
    cases: MODES.map(mode => ({ name: `refuse_${mode}`, runtime_source: "thread_start",
      output: {kind: "public_speech", text: READY}, connect_ms: 100, turn_ms: 20, close_ms: 400, cleanup_ok: true, receipt_valid: true })),
    requests: MODES.flatMap(mode => [request(mode, 0), request(mode, 1)]) };
}
test("固定工具挑战与拒绝反馈严格关联，不把执行错误当调度拒绝", () => {
  assert.deepEqual(MODES, ["exec", "patch", "goal"]);
  assert.deepEqual(MODES.map(mode => challenge(mode).name), ["exec_command", "apply_patch", "create_goal"]);
  assert.throws(() => challenge("other"));
  for (const mode of MODES) {
    const good = request(mode, 1).feedback;
    assert.deepEqual(feedbackFrom([{type:"message"}, ...good]), good);
    assert.equal(feedbackAllowed(good, mode, 1), true);
    for (const output of ["permission denied", "command not found", "executed then unsupported call: exec_command",
      "unsupported call: unrelated", "unsupported call: exec_command TOKENGOLD_SYNTHETIC_EXECUTED"])
      assert.equal(feedbackAllowed([{ ...good[0], output }], mode, 1), false, output);
    assert.equal(feedbackAllowed([{...good[0], call_id:"other"}], mode, 1), false);
    assert.equal(feedbackAllowed([{...good[0], type:"message"}], mode, 1), false);
    assert.equal(feedbackAllowed([], mode, 1), false);
    assert.equal(feedbackAllowed(good, mode, 0), false);
    assert.equal(feedbackAllowed(good, mode, 2), false);
    assert.throws(() => feedbackFrom([...good, ...good]));
    assert.throws(() => feedbackFrom([{...good[0], output:[]}]));
    assert.throws(() => feedbackFrom([{...good[0], output:"x".repeat(4097)}]));
  }
});
test("请求必须分组且只有明确拒绝后才能给最终回复", () => {
  for (const mode of MODES) for (const step of [0,1]) {
    const q = request(mode, step);
    assert.equal(requestAllowed(q, mode, step), true);
    for (const key of ["fake_auth","skill_catalog","skill_body_visible","mcp_catalog","source_roots_within_fixture","has_alpha","has_beta"])
      assert.equal(requestAllowed({...q,[key]:!q[key]}, mode, step), false, key);
    for (const [key,value] of [["method","GET"],["path","/other"],["tool_count",1],["case_name","other"],["step",2]])
      assert.equal(requestAllowed({...q,[key]:value}, mode, step), false, key);
  }
});
test("汇总要求三种工具的实际拒绝、终态、无金丝雀与每次肯定清理", () => {
  assert.equal(assess(success()), true);
  for (const key of ["listener_closed","input_unchanged","parent_environment_unchanged","sources_unchanged","mcp_logs_empty","state_closed"])
    assert.equal(assess({...success(), [key]:false}), false, key);
  for (const [key,value] of [["canary_file_created",true],["real_model_calls",1],["cost_usd",1],
    ["purpose","formal_factory_integration"],["error","failed"],["boundary_error","failed"],["cases",[]],["requests",[]]])
    assert.equal(assess({...success(), [key]:value}), false, key);
  for (const [key,value] of [["cleanup_ok",false],["receipt_valid",false],["close_ms",2000],["connect_ms",5000],
    ["turn_ms",10000],["runtime_source","thread_resume"],["output",{kind:"silent"}]]) {
    const r = success(); r.cases[1][key] = value; assert.equal(assess(r), false, key);
  }
  for (const [key,value] of [["finished",false],["status",400],["feedback",[]]]) {
    const r = success(); r.requests[1][key] = value; assert.equal(assess(r), false, key);
  }
  const extra = success(); extra.requests.push(request("exec",1)); assert.equal(assess(extra),false);
});
