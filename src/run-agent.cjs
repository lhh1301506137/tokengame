#!/usr/bin/env node
"use strict";
const { LocalAgent } = require("./agent/server.cjs");
const path = require("node:path");
const { createCodexGameDriver, GAME_SOURCE_POLICY } = require("./host/codex-game-driver.cjs");
const { createManagedClientFactory } = require("./host/managed-codex-client.cjs");
const { findDesktopTools } = require("./host/codex-desktop-session.cjs");
const { createClaudeCodeGameDriver } = require("./host/claude-code-game-driver.cjs");
const { createClaudeCodeTransport, inspectClaudeHost } = require("./host/claude-code-transport.cjs");
const { defaultStateDirectory } = require("./agent/device-state.cjs");
const { DRIVER_HOSTS } = require("./host/game-ai-contract.cjs");
const { LOCAL_TEST_WINDOW_MS } = require("./shared/test-table-timing.cjs");
const { parseLaunchArgs, readLaunchEnvironment, agentInstanceOptions, managedDirectories } = require("./agent/launch-config.cjs");
const invalidDriver = () => Object.assign(new Error("agent_driver_invalid"), { code: "agent_driver_invalid" });

function configuredDriverFactory(environment = process.env, workingDirectory = process.cwd(), dependencies = {}) {
  if (dependencies?.testWindowMs !== undefined && dependencies.testWindowMs !== LOCAL_TEST_WINDOW_MS) throw invalidDriver();
  const testWindowMs = dependencies?.testWindowMs;
  if (environment.TOKENGAME_AGENT_HOST === DRIVER_HOSTS.CLAUDE_CODE) {
    if (environment.TOKENGAME_AGENT_CLAUDE !== "1" || environment.TOKENGAME_AGENT_CODEX === "1") throw invalidDriver();
    const executable = environment.TOKENGAME_CLAUDE_EXECUTABLE, cwd = environment.TOKENGAME_CLAUDE_CWD || workingDirectory;
    if (![executable, cwd, environment.TOKENGAME_CLAUDE_MANAGED_PACKAGE].every(v => typeof v === "string" && path.isAbsolute(v))
      || !dependencies || Object.getPrototypeOf(dependencies) !== Object.prototype
      || Object.keys(dependencies).some(key => !["claudeTransportFactory", "testWindowMs"].includes(key))
      || !(dependencies.claudeTransportFactory === undefined || typeof dependencies.claudeTransportFactory === "function")) throw invalidDriver();
    const instance = agentInstanceOptions(environment);
    const options = Object.freeze({ executable, cwd, packageDirectory: environment.TOKENGAME_CLAUDE_MANAGED_PACKAGE,
      runRoot: path.join(instance.stateDirectory ?? defaultStateDirectory(environment), managedDirectories(environment.TOKENGAME_AGENT_HOST).runs), env: { ...environment }, testWindowMs });
    if (!dependencies.claudeTransportFactory) {
      try { inspectClaudeHost(options); } catch { throw invalidDriver(); }
    }
    const transportFactory = dependencies.claudeTransportFactory ?? (() => createClaudeCodeTransport(options));
    const driverOptions = Object.freeze({ executable, cwd, testWindowMs });
    const factory = ({ taskStore, gameSession } = {}) => {
      if (gameSession && /^(?:1|true|yes|on)$/i.test(options.env.CLAUDE_CODE_SKIP_PROMPT_HISTORY ?? "")) {
        throw invalidDriver();
      }
      return createClaudeCodeGameDriver(driverOptions, { transportFactory, ...(gameSession ? { taskStore } : {}) });
    };
    return Object.assign(factory, { gameSessions: { host: DRIVER_HOSTS.CLAUDE_CODE, canTest: true,
      binding: () => createClaudeCodeGameDriver.taskBinding(driverOptions) } });
  }
  if (environment.TOKENGAME_AGENT_HOST !== undefined && environment.TOKENGAME_AGENT_HOST !== DRIVER_HOSTS.CODEX_APP_SERVER) throw invalidDriver();
  if (environment.TOKENGAME_AGENT_CODEX !== "1") return null;
  if (environment.TOKENGAME_AGENT_CLAUDE === "1") throw invalidDriver();
  const executable = environment.TOKENGAME_CODEX_EXECUTABLE;
  const cwd = environment.TOKENGAME_CODEX_CWD || workingDirectory;
  const configCwd = environment.TOKENGAME_CODEX_CONFIG_CWD || cwd;
  if ([executable, cwd, configCwd].some((value) => typeof value !== "string" || !path.isAbsolute(value))
    || !dependencies || Object.getPrototypeOf(dependencies) !== Object.prototype
    || Object.keys(dependencies).some(key => !["clientFactory", "testWindowMs"].includes(key))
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
        runRoot: path.join(agentInstanceOptions(environment).stateDirectory ?? defaultStateDirectory(environment), managedDirectories(environment.TOKENGAME_AGENT_HOST).runs), env: { ...environment },
      });
    } catch { throw Object.assign(new Error("agent_driver_invalid"), { code: "agent_driver_invalid" }); }
  }
  const clientOptions = Object.freeze({ codexExecutable: executable, cwd, configCwd, sourcePolicy: GAME_SOURCE_POLICY });
  const desktopTools = findDesktopTools(environment, executable);
  const factory = ({ taskStore, sourceThreadId, adoptedThreadId, desktopCallerId }) => createCodexGameDriver({
    testWindowMs,
    clientOptions: sourceThreadId || adoptedThreadId ? { ...clientOptions, sourceThreadId, adoptedThreadId,
      ...(desktopTools && adoptedThreadId && desktopCallerId
        && { desktopRelay: Object.freeze({ callerId: desktopCallerId, server: desktopTools }) }) } : clientOptions,
  }, { taskStore, clientFactory });
  return Object.assign(factory, { supportsSessionBinding: true, supportsGameAdoption: true, supportsDesktopRelay: !!desktopTools,
    gameSessions: { host: DRIVER_HOSTS.CODEX_APP_SERVER, canTest: true, canRetryWriter: true, binding: sourceThreadId =>
      createCodexGameDriver.taskBinding(sourceThreadId ? { ...clientOptions, sourceThreadId } : clientOptions) } });
}

// 只提示本次选择的端口。锁可能来自上次异常退出，不能据此认定某个进程仍在运行。
function reportAgentFailure(code, port) {
  let hint = "";
  if (code === "agent_already_running" || code === "agent_listen_failed") {
    hint = code === "agent_already_running"
      ? "发现助手状态锁，本次未启动。可能已有助手运行，也可能上次退出未完成。"
      : "本机端口监听失败，本次未启动。";
    hint += `\n请核对原 TokenGold 助手窗口的启动配置和端口（本次选择 ${port}）。确认是同一助手且运行正常时，可直接使用。`
      + "\n如需重启，请在原窗口按 Ctrl+C，等它正常退出。找不到原窗口、无法正常退出或锁仍在时，请保留现场并反馈错误码，不要删锁或强行结束进程。";
  } else if (code === "cleanup_failed" || code === "agent_cleanup_failed") {
    hint = "无法确认本机助手已安全退出。请保留现场并反馈错误码，不要删锁、删除任务记录或直接重启。";
  } else if (code === "agent_state_unavailable") {
    hint = "无法读取或保存助手状态，请核对启动配置和目录权限。请保留现场并反馈错误码，不要删锁或删除任务记录。";
  }
  process.stderr.write(`TokenGold Agent: ${code}\n`);
  if (hint) process.stderr.write(hint + "\n仍可在网页勾选「这桌先不带 AI」手动打牌。\n");
}

async function main(args = process.argv.slice(2)) {
  if (Array.isArray(args) && args.length === 1 && args[0] === "--help") {
    process.stdout.write("用法：npm run agent -- [--config <本机启动配置绝对路径>]\n无配置参数时保留原环境变量方式；显式文件只用于本次启动，不修改宿主设置。\n");
    return;
  }
  const parsed = parseLaunchArgs(args);
  if (!parsed) { process.exitCode = 2; process.stderr.write("TokenGold Agent: arguments_invalid\n"); return; }
  let driverFactory, instance;
  try {
    const environment = parsed.config === null ? process.env : readLaunchEnvironment(parsed.config);
    driverFactory = configuredDriverFactory(environment);
    instance = agentInstanceOptions(environment);
  } catch {
    process.exitCode = 1;
    process.stderr.write("TokenGold Agent: startup_configuration_invalid；检查 --config 文件或运行 agent:check，未启动服务。\n");
    return;
  }
  const agent = new LocalAgent(instance, { driverFactory });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { if ((await agent.stop()).cleanup_ok !== true) throw new Error("cleanup"); }
    catch { process.exitCode = 1; reportAgentFailure("cleanup_failed", instance.port); }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await agent.start();
    if (!stopping) process.stdout.write(`TokenGold Agent: ${agent.origin} (driver ${
      driverFactory ? "configured" : "not configured"
    })\n`);
  } catch (error) {
    process.exitCode = 1;
    reportAgentFailure(error.agentError ? error.code : "startup_failed", instance.port);
    await stop();
  }
}
if (require.main === module) void main();
module.exports = { configuredDriverFactory, main };
