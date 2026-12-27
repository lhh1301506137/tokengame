#!/usr/bin/env node
"use strict";
const fs = require("node:fs"), path = require("node:path");
const { buildManagedHost, localAbsolute, requireDirectory } = require("./host/managed-host-package.cjs");
const { SCHEMA, MULTI_HOST_SCHEMA, validateLaunchConfig, launchEnvironment, readLaunchEnvironment } = require("./agent/launch-config.cjs");
const { inspectAgentSetup } = require("./check-agent.cjs");
const { DRIVER_HOSTS } = require("./host/game-ai-contract.cjs");

function parsePrepareArgs(args) {
  if (!Array.isArray(args)) return null;
  const options = {}, flags = { "--executable": "executable", "--cwd": "cwd", "--config-cwd": "config_cwd", "--directory": "directory",
    "--host": "host", "--port": "port", "--state-directory": "state_directory" };
  for (let i = 0; i < args.length; i += 2) {
    const key = Object.hasOwn(flags, args[i]) ? flags[args[i]] : null, value = args[i + 1];
    if (!key || Object.hasOwn(options, key) || typeof value !== "string" || !value || value.startsWith("--")) return null;
    options[key] = value;
  }
  return ["executable", "cwd", "directory"].every(key => Object.hasOwn(options, key)) ? options : null;
}
function prepareAgent(options, environment = process.env, dependencies = {}) {
  // Same fixed builder and checker as manual preparation. No driver creation,
  // user configuration edits, discovery, downloads, or persistent env changes.
  const directory = localAbsolute(options.directory);
  requireDirectory(path.dirname(directory));
  const modern = options.host !== undefined || options.port !== undefined || options.state_directory !== undefined;
  const selectedHost = options.host ?? DRIVER_HOSTS.CODEX_APP_SERVER;
  const config = validateLaunchConfig({ schema: modern ? MULTI_HOST_SCHEMA : SCHEMA, enable_driver: true, executable: options.executable,
    cwd: options.cwd, managed_package: path.join(directory, "host"),
    ...(selectedHost === DRIVER_HOSTS.CODEX_APP_SERVER ? { config_cwd: options.config_cwd ?? options.cwd } : {}),
    ...(modern ? { host: selectedHost, instance: { port: Number(options.port ?? (selectedHost === DRIVER_HOSTS.CLAUDE_CODE ? 7811 : 7810)),
      state_directory: options.state_directory ?? path.join(directory, "state") } } : {}) });
  if (selectedHost === DRIVER_HOSTS.CLAUDE_CODE && options.config_cwd !== undefined) throw Error("setup_preflight_failed");
  const env = launchEnvironment(config, environment);
  const preflight = inspectAgentSetup({ ...env, TOKENGAME_CODEX_MANAGED_PACKAGE: undefined, TOKENGAME_CLAUDE_MANAGED_PACKAGE: undefined }, config.cwd);
  if (!preflight.checks.filter(row => !["package", "factory"].includes(row.id)).every(row => row.status === "pass")) throw Error("setup_preflight_failed");
  fs.mkdirSync(directory, { mode: 0o700 });
  requireDirectory(directory);
  buildManagedHost({ directory: config.managed_package }, dependencies);
  if (inspectAgentSetup(env, config.cwd).status !== "configuration_checks_passed") throw Error("setup_preflight_failed");
  const file = path.join(directory, "agent-launch.json"), fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(config, null, 2) + "\n"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  // Read exactly what future check/start commands will use, not only the object
  // from before writing. Failure leaves this new directory for inspection.
  const saved = readLaunchEnvironment(file, environment);
  if (inspectAgentSetup(saved, config.cwd).status !== "configuration_checks_passed") throw Error("setup_preflight_failed");
  return { file, status: "configuration_prepared", codex_started: false, real_model_calls: 0 };
}
function main(args = process.argv.slice(2), options = {}) {
  const stdout = options.stdout ?? process.stdout, stderr = options.stderr ?? process.stderr;
  if (Array.isArray(args) && (args.length === 0 || (args.length === 1 && args[0] === "--help"))) {
    stdout.write("用法：npm run agent:prepare -- --executable <程序绝对路径> --cwd <游戏目录> [--config-cwd <配置来源目录>] --directory <全新准备目录>\n可选：--host codex|claude_code --port <端口> --state-directory <独立状态目录>；Claude 默认使用7811及准备目录内的独立状态。\n仅构建并保存本机启动配置；不启动服务或模型，不修改宿主设置。路径由本人明确提供。\n");
    return 0;
  }
  const parsed = parsePrepareArgs(args);
  if (!parsed) { stderr.write("准备参数无效；使用 --help 查看必需路径，不会执行准备。\n"); return 2; }
  try {
    prepareAgent(parsed, options.env ?? process.env, options.dependencies);
    stdout.write("启动配置已保存到所选新目录的 agent-launch.json；尚未启动或验证真实AI。\n以后在项目目录运行 npm run agent:check -- --config <该文件绝对路径>；通过后运行 npm run agent -- --config <同一文件>。\n该文件仅供本机使用，包含路径，不要上传或分享。\n");
    return 0;
  } catch {
    stderr.write("准备未完成：请检查程序、游戏/配置目录、全新目标目录及本机编译器。已有或部分结果均保留，不覆盖、不自动重试；未启动宿主或模型。\n");
    return 1;
  }
}
if (require.main === module) process.exitCode = main();
module.exports = { parsePrepareArgs, prepareAgent, main };
