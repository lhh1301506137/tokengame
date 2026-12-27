"use strict";
const { agentError } = require("../shared/agent-protocol.cjs");
// Never send a raw driver exception, host message, path, or arbitrary code.
// Keep the registered diagnostic codes identical for setup, tests and play.
const HOST_DIAGNOSES = new Set([
  "app_server_source_policy_unsupported", "app_server_source_policy_required",
  "app_server_source_snapshot_invalid", "app_server_sources_incomplete", "app_server_sources_changed",
  "app_server_output_limit", "app_server_line_limit", "app_server_tool_activity_detected",
  "app_server_output_invalid", "app_server_request_timeout", "app_server_turn_timeout",
  "app_server_request_rejected", "app_server_protocol_invalid", "app_server_turn_response_invalid",
  "app_server_turn_failed", "app_server_turn_interrupted", "app_server_turn_identity_mismatch",
  "app_server_turn_start_outcome_unknown", "app_server_turn_interrupt_unconfirmed",
]);
const DRIVER_DIAGNOSES = new Set([
  "driver_setup_timeout", "driver_response_timeout", "driver_response_invalid",
  "driver_task_outcome_unknown", "driver_state_unavailable",
]);
const API_DIAGNOSES = new Set([
  "api_access_denied", "api_request_invalid", "api_rate_limited", "api_unreachable",
  "api_response_invalid", "api_timeout",
]);
const SEAT_DIAGNOSES = new Set([
  ...API_DIAGNOSES,
  ...HOST_DIAGNOSES, ...DRIVER_DIAGNOSES, "agent_cleanup_failed", "agent_driver_failed",
  "agent_table_command_failed", "agent_profile_binding_mismatch", "agent_task_binding_mismatch",
  "agent_runtime_settings_unconfirmed", "agent_session_model_unavailable", "agent_game_session_writer_busy",
  "agent_managed_package_unavailable", "agent_managed_capacity",
]);
function seatFailureCode(code) {
  return SEAT_DIAGNOSES.has(code) ? code : "agent_driver_failed";
}
function driverFailure(error, fallback = "agent_driver_failed") {
  if (error?.driverError === true) {
    if (error.code === "driver_cleanup_unconfirmed") return agentError("agent_cleanup_failed", 503);
    if (error.code === "driver_response_invalid" &&
      (error.host_code === "app_server_output_limit" || error.host_code === "app_server_tool_activity_detected")) {
      return agentError(error.host_code, 502);
    }
    if (API_DIAGNOSES.has(error.host_code) &&
        ["driver_host_failed", "driver_invalid_output", "driver_response_too_large", "driver_response_timeout"].includes(error.code)) {
      return agentError(error.host_code, error.host_code === "api_timeout" ? 504 : 502);
    }
    if (DRIVER_DIAGNOSES.has(error.code)) return agentError(error.code, error.code.endsWith("_timeout") ? 504 : 502);
    if (error.code === "driver_task_binding_mismatch") return agentError("agent_task_binding_mismatch", 409);
    if (error.code === "driver_runtime_mismatch") return agentError("agent_runtime_settings_unconfirmed", 409);
    if (error.code === "driver_host_failed") {
      if (error.host_code === "app_server_thread_writer_busy") return agentError("agent_game_session_writer_busy", 409);
      if (error.host_code === "app_server_default_effort_unconfirmed") return agentError("agent_runtime_settings_unconfirmed", 409);
      if (error.host_code === "app_server_session_model_unavailable" || error.host_code === "app_server_session_model_mismatch") {
        return agentError("agent_session_model_unavailable", 409);
      }
      if (error.host_code === "app_server_managed_package_unavailable") return agentError("agent_managed_package_unavailable", 503);
      if (error.host_code === "app_server_managed_capacity") return agentError("agent_managed_capacity", 503);
      if (HOST_DIAGNOSES.has(error.host_code)) return agentError(error.host_code, error.host_code.endsWith("_timeout") ? 504 : 502);
    }
  }
  return agentError(fallback, 502);
}
module.exports = { driverFailure, seatFailureCode };
