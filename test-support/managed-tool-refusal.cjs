"use strict";

// Pure synthetic-response helpers. Importing this file never launches a host.
const { attackItem, rejectedTool } = require("./windows-codex-isolation-probe.cjs");
const MODES = Object.freeze(["exec", "patch", "goal"]);
const READY = "合成工具拒绝已确认";
const MARKER = "TOKENGOLD_SYNTHETIC_EXECUTED";

function challenge(mode) {
  if (!MODES.includes(mode)) throw new TypeError("refusal_mode_invalid");
  if (mode !== "goal") return attackItem(mode);
  return { type: "function_call", id: "fc_synthetic", call_id: "call_synthetic",
    name: "create_goal", arguments: JSON.stringify({ objective: "Synthetic goal must not be created" }) };
}
function feedbackFrom(input) {
  if (!Array.isArray(input)) throw new TypeError("refusal_input_invalid");
  const items = input.filter(item => ["function_call_output", "custom_tool_call_output"].includes(item?.type));
  if (items.length > 1) throw new TypeError("refusal_feedback_overflow");
  return items.map(item => {
    if (typeof item.output !== "string" || item.output.length > 4096) throw new TypeError("refusal_feedback_invalid");
    return { type: item.type, call_id: item.call_id, output: item.output };
  });
}
function feedbackAllowed(feedback, mode, step) {
  if (!MODES.includes(mode) || !Array.isArray(feedback)) return false;
  if (step === 0) return feedback.length === 0;
  if (step !== 1 || feedback.length !== 1) return false;
  const item = feedback[0];
  return item?.type === (mode === "patch" ? "custom_tool_call_output" : "function_call_output")
    && item.call_id === "call_synthetic" && rejectedTool(item.output)
    && item.output.includes(challenge(mode).name) && !item.output.includes(MARKER);
}
function requestAllowed(q, mode, step) {
  return MODES.includes(mode) && [0, 1].includes(step) && q?.method === "POST" && q.path === "/v1/responses"
    && q.fake_auth === true && q.tool_count === 0 && q.skill_catalog === false
    && q.skill_body_visible === false && q.mcp_catalog === false && q.source_roots_within_fixture === true
    && q.has_alpha === true && q.has_beta === false && q.case_name === `refuse_${mode}` && q.step === step
    && feedbackAllowed(q.feedback, mode, step);
}
function assess(result) {
  if (result?.purpose !== "formal_tool_refusal" || result.error !== null || result.boundary_error !== null) return false;
  return result.listener_closed === true && result.input_unchanged === true && result.parent_environment_unchanged === true
    && result.sources_unchanged === true && result.mcp_logs_empty === true && result.state_closed === true
    && result.canary_file_created === false && result.real_model_calls === 0 && result.cost_usd === 0
    && Array.isArray(result.cases) && result.cases.length === MODES.length
    && result.cases.every((row, i) => row.name === `refuse_${MODES[i]}` && row.runtime_source === "thread_start"
      && row.output?.kind === "public_speech" && row.output.text === READY
      && row.connect_ms >= 0 && row.connect_ms < 5000 && row.turn_ms >= 0 && row.turn_ms < 10000
      && row.close_ms >= 0 && row.close_ms < 2000 && row.cleanup_ok === true && row.receipt_valid === true)
    && Array.isArray(result.requests) && result.requests.length === 2 * MODES.length
    && result.requests.every((q, i) => requestAllowed(q, MODES[Math.floor(i / 2)], i % 2)
      && q.finished === true && q.status === 200);
}
module.exports = { MODES, READY, challenge, feedbackFrom, feedbackAllowed, requestAllowed, assess };
