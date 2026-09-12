#!/usr/bin/env node
"use strict";
const { LocalAgent } = require("./agent/server.cjs");
const path = require("node:path");
const { createCodexGameDriver, GAME_SOURCE_POLICY } = require("./host/codex-game-driver.cjs");
const { createManagedClientFactory } = require("./host/managed-codex-client.cjs");
const { defaultStateDirectory } = require("./agent/device-state.cjs");
const { parseLaunchArgs, readLaunchEnvironment } = require("./agent/launch-config.cjs");

function configuredDriverFactory(environment = process.env, workingDirectory = process.cwd(), dependencies = {}) {
  if (environment.TOKENGAME_AGENT_CODEX !== "1") return null;
  const executable = environment.TOKENGAME_CODEX_EXECUTABLE;
  const cwd = environment.TOKENGAME_CODEX_CWD || workingDirectory;
  const configCwd = environment.TOKENGAME_CODEX_CONFIG_CWD || cwd;
  if ([executable, cwd, configCwd].some((value) => typeof value !== "string" || !path.isAbsolute(value))
    || !dependencies || Object.getPrototypeOf(dependencies) !== Object.prototype
    || Object.keys(dependencies).some(key => key !== "clientFactory")
    || !(dependencies.clientFactory === undefined || typeof dependencies.clientFactory === "function")) {
    throw Object.assign(new Error("agent_driver_invalid"), { code: "agent_driver_invalid" });
  }
  // Trusted local injection only; neither HTTP nor environment text can select
  // a factory or relax the source policy. Capture it before returning the factory.
  let clientFactory = dependencies.clientFactory;
  if (!clientFactory) {
    try {
      if (process.platform !== "win32" || process.arch !== "x64") throw new Error("unsupported host");
      clientFactory = createManagedClientFactory({
        packageDirectory: environment.TOKENGAME_CODEX_MANAGED_PACKAGE,
        runRoot: path.join(defaultStateDirectory(environment), "managed-runs"), env: { ...environment },
      });
    } catch { throw Object.assign(new Error("agent_driver_invalid"), { code: "agent_driver_invalid" }); }
  }
  const clientOptions = Object.freeze({ codexExecutable: executable, cwd, configCwd, sourcePolicy: GAME_SOURCE_POLICY });
  return ({ taskStore }) => createCodexGameDriver({ clientOptions }, { taskStore, clientFactory });
}

async function main(args = process.argv.slice(2)) {
  if (Array.isArray(args) && args.length === 1 && args[0] === "--help") {
    process.stdout.write("用法：npm run agent -- [--config <本机启动配置绝对路径>]\n无配置参数时保留原环境变量方式；显式文件只用于本次启动，不修改宿主设置。\n");
    return;
  }
  const parsed = parseLaunchArgs(args);
  if (!parsed) { process.exitCode = 2; process.stderr.write("TokenGold Agent: arguments_invalid\n"); return; }
  let driverFactory;
  try {
    const environment = parsed.config === null ? process.env : readLaunchEnvironment(parsed.config);
    driverFactory = configuredDriverFactory(environment);
  } catch {
    process.exitCode = 1;
    process.stderr.write("TokenGold Agent: startup_configuration_invalid；检查 --config 文件或运行 agent:check，未启动服务。\n");
    return;
  }
  const agent = new LocalAgent({}, { driverFactory });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { if ((await agent.stop()).cleanup_ok !== true) throw new Error("cleanup"); }
    catch { process.exitCode = 1; process.stderr.write("TokenGold Agent: cleanup_failed\n"); }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await agent.start();
    if (!stopping) process.stdout.write(`TokenGold Agent: http://127.0.0.1:7810 (driver ${
      driverFactory ? "configured" : "not configured"
    })\n`);
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write(`TokenGold Agent: ${error.agentError ? error.code : "startup_failed"}\n`);
    await stop();
  }
}
if (require.main === module) void main();
module.exports = { configuredDriverFactory, main };
