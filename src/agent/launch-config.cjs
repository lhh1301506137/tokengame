"use strict";

// Local operator input only. Never load a configuration implicitly from a
// webpage, repository, environment variable, or the current directory.
const { localAbsolute, readRegular } = require("../host/managed-host-package.cjs");
const SCHEMA = "tokengold.agent.launch.v1";
const PATH_FIELDS = Object.freeze({ executable: "TOKENGAME_CODEX_EXECUTABLE", cwd: "TOKENGAME_CODEX_CWD",
  config_cwd: "TOKENGAME_CODEX_CONFIG_CWD", managed_package: "TOKENGAME_CODEX_MANAGED_PACKAGE" });
const invalid = () => Object.assign(new Error("launch_config_invalid"), { launchConfigError: true });

function validateLaunchConfig(value) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).length !== 6 || value.schema !== SCHEMA || value.enable_driver !== true
    || !["schema", "enable_driver", ...Object.keys(PATH_FIELDS)].every(key => Object.hasOwn(value, key))) throw invalid();
  const copy = { schema: SCHEMA, enable_driver: true };
  for (const key of Object.keys(PATH_FIELDS)) {
    if (typeof value[key] !== "string" || /[\x00-\x1f\x7f]/u.test(value[key])) throw invalid();
    copy[key] = localAbsolute(value[key]);
  }
  return copy;
}
function launchEnvironment(value, environment) {
  const config = validateLaunchConfig(value), result = { ...environment, TOKENGAME_AGENT_CODEX: "1" };
  for (const [key, variable] of Object.entries(PATH_FIELDS)) result[variable] = config[key];
  return result;
}
function readLaunchEnvironment(file, environment = process.env) {
  try {
    const bytes = readRegular(localAbsolute(file), 32 * 1024);
    return launchEnvironment(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), environment);
  } catch { throw invalid(); }
}
function parseLaunchArgs(args, allowJson = false) {
  if (!Array.isArray(args)) return null;
  const result = { config: null, json: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json" && allowJson && !result.json) result.json = true;
    else if (args[i] === "--config" && result.config === null && typeof args[i + 1] === "string"
      && args[i + 1].length > 0 && !args[i + 1].startsWith("--")) result.config = args[++i];
    else return null;
  }
  return result;
}
module.exports = { SCHEMA, validateLaunchConfig, launchEnvironment, readLaunchEnvironment, parseLaunchArgs };
