"use strict";
const { agentError } = require("../shared/agent-protocol.cjs");
function driverFailure(error, fallback = "agent_driver_failed") {
  if (error?.driverError === true) {
    if (error.code === "driver_task_binding_mismatch") return agentError("agent_task_binding_mismatch", 409);
    if (error.code === "driver_host_failed") {
      if (error.host_code === "app_server_managed_package_unavailable") return agentError("agent_managed_package_unavailable", 503);
      if (error.host_code === "app_server_managed_capacity") return agentError("agent_managed_capacity", 503);
    }
  }
  return agentError(fallback, 502);
}
module.exports = { driverFailure };
