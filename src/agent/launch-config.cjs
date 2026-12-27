"use strict";

// Local operator input only. Never load a configuration implicitly from a
// webpage, repository, environment variable, or the current directory.
const { localAbsolute, readRegular } = require("../host/managed-host-package.cjs");
const { DRIVER_HOSTS, publicDriverHost } = require("../host/game-ai-contract.cjs");
const SCHEMA = "tokengold.agent.launch.v1";
const MULTI_HOST_SCHEMA = "tokengold.agent.launch.v2";
const PATH_FIELDS = Object.freeze({ executable: "TOKENGAME_CODEX_EXECUTABLE", cwd: "TOKENGAME_CODEX_CWD",
  config_cwd: "TOKENGAME_CODEX_CONFIG_CWD", managed_package: "TOKENGAME_CODEX_MANAGED_PACKAGE" });
const invalid = () => Object.assign(new Error("launch_config_invalid"), { launchConfigError: true });

function validateLaunchConfig(value) {
  if (value?.schema === MULTI_HOST_SCHEMA) {
    const needsConfigCwd = value.host === DRIVER_HOSTS.CODEX_APP_SERVER;
    const fields = ["schema", "host", "enable_driver", "executable", "cwd", "managed_package", "instance",
      ...(needsConfigCwd ? ["config_cwd"] : [])];
    if (Object.getPrototypeOf(value) !== Object.prototype || publicDriverHost(value.host) === "unknown"
      || value.enable_driver !== true || Object.keys(value).length !== fields.length
      || !fields.every(key => Object.hasOwn(value, key)) || !value.instance
      || Object.getPrototypeOf(value.instance) !== Object.prototype || Object.keys(value.instance).length !== 2
      || !Number.isSafeInteger(value.instance.port) || value.instance.port < 1024 || value.instance.port > 65535) throw invalid();
    if ([value.executable, value.cwd, value.managed_package, value.instance.state_directory,
      ...(needsConfigCwd ? [value.config_cwd] : [])].some(v => typeof v !== "string" || /[\x00-\x1f\x7f]/u.test(v))) throw invalid();
    try {
      return { schema: MULTI_HOST_SCHEMA, host: value.host, enable_driver: true,
        executable: localAbsolute(value.executable), cwd: localAbsolute(value.cwd), managed_package: localAbsolute(value.managed_package),
        ...(needsConfigCwd ? { config_cwd: localAbsolute(value.config_cwd) } : {}),
        instance: { port: value.instance.port, state_directory: localAbsolute(value.instance.state_directory) } };
    } catch { throw invalid(); }
  }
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
  const config = validateLaunchConfig(value), result = { ...environment };
  if (config.schema === MULTI_HOST_SCHEMA) {
    const useClaudeCode = config.host === DRIVER_HOSTS.CLAUDE_CODE;
    Object.assign(result, { TOKENGAME_AGENT_HOST: config.host, TOKENGAME_AGENT_CODEX: useClaudeCode ? "0" : "1",
      TOKENGAME_AGENT_CLAUDE: useClaudeCode ? "1" : "0", TOKENGAME_AGENT_PORT: String(config.instance.port),
      TOKENGAME_AGENT_STATE_DIRECTORY: config.instance.state_directory });
    const prefix = useClaudeCode ? "TOKENGAME_CLAUDE_" : "TOKENGAME_CODEX_";
    for (const [key, suffix] of Object.entries({ executable: "EXECUTABLE", cwd: "CWD", managed_package: "MANAGED_PACKAGE" })) result[prefix + suffix] = config[key];
    if (!useClaudeCode) result.TOKENGAME_CODEX_CONFIG_CWD = config.config_cwd;
    return result;
  }
  result.TOKENGAME_AGENT_HOST = DRIVER_HOSTS.CODEX_APP_SERVER; result.TOKENGAME_AGENT_CODEX = "1"; result.TOKENGAME_AGENT_CLAUDE = "0";
  // v1 always owned the default port and state. A v2 B terminal must not
  // redirect a subsequently selected v1 A file into the second seat.
  delete result.TOKENGAME_AGENT_PORT;
  delete result.TOKENGAME_AGENT_STATE_DIRECTORY;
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
function agentInstanceOptions(environment = process.env) {
  const port = environment.TOKENGAME_AGENT_PORT === undefined ? 7810 : Number(environment.TOKENGAME_AGENT_PORT);
  const state = environment.TOKENGAME_AGENT_STATE_DIRECTORY;
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || (port !== 7810 && state === undefined)) throw invalid();
  try { return { port, ...(state === undefined ? {} : { stateDirectory: localAbsolute(state) }) }; }
  catch { throw invalid(); }
}
// Startup and offline maintenance must agree on the selected host's directories.
const MAIN_DIRS = Object.freeze({ runs: "managed-runs", archive: "managed-archive" });
const SECOND_DIRS = Object.freeze({ runs: "claude-runs", archive: "claude-archive" });
function managedDirectories(host = DRIVER_HOSTS.CODEX_APP_SERVER) {
  if (host === DRIVER_HOSTS.CODEX_APP_SERVER) return MAIN_DIRS;
  if (host === DRIVER_HOSTS.CLAUDE_CODE) return SECOND_DIRS;
  throw invalid();
}
module.exports = { SCHEMA, MULTI_HOST_SCHEMA, validateLaunchConfig, launchEnvironment, readLaunchEnvironment, parseLaunchArgs, agentInstanceOptions, managedDirectories };
