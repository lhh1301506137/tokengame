"use strict";

// Local ownership metadata only. Never return this record to a browser/model.
const GAME_TASK_SCHEMA = "tokengold.agent.game-task.v1";
function exact(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Object.keys(value).length === fields.length
    && fields.every((key) => Object.hasOwn(value, key));
}
function isGameTaskState(value) {
  if (!exact(value, ["schema", "binding", "state", "runtime"])
    || value.schema !== GAME_TASK_SCHEMA || typeof value.binding !== "string"
    || !/^[a-f0-9]{64}$/.test(value.binding)
    || !["allocated", "creating", "owned", "resume_pending", "cleanup_unconfirmed"].includes(value.state)) return false;
  if (value.runtime === null) return ["creating", "cleanup_unconfirmed"].includes(value.state);
  if (value.state === "creating"
    || !exact(value.runtime, ["thread_id", "model", "model_provider", "reasoning_effort"])) return false;
  return Object.values(value.runtime).every((item) => typeof item === "string"
    && item.length > 0 && item.length <= 256 && !/[\0\r\n]/.test(item));
}
function isGameSessionId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/.test(value);
}
module.exports = { GAME_TASK_SCHEMA, isGameTaskState, isGameSessionId };
