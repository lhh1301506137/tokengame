#!/usr/bin/env node
"use strict";

// Read-only preparation check. Constructing the configured factory is allowed;
// calling it (or connecting a driver) is deliberately outside this command.
const fs = require("node:fs"), path = require("node:path");
const { localAbsolute, requireDirectory, readManagedHostPackage } = require("./host/managed-host-package.cjs");
const { configuredDriverFactory } = require("./run-agent.cjs");
const { DRIVER_HOSTS } = require("./host/game-ai-contract.cjs");
const { parseLaunchArgs, readLaunchEnvironment, agentInstanceOptions } = require("./agent/launch-config.cjs");

const MESSAGES = Object.freeze({
  node_ok: "Node 版本符合要求。", node_unsupported: "需要 Node.js 22 或更新版本。",
  host_ok: "当前为 Windows x64。", host_unsupported: "当前受管 Codex 接入仅支持 Windows x64；手动牌桌不受此限制。",
  opt_in_ok: "已显式配置 Codex driver 开关。", driver_disabled: "尚未启用：如要准备实验性 Codex 接入，在本终端设置 TOKENGAME_AGENT_CODEX=1；本命令不会代为启用。",
  executable_ok: "可执行文件可读；未执行，不证明它是兼容的 Codex。",
  executable_missing: "请设置 TOKENGAME_CODEX_EXECUTABLE 为本机 Codex 可执行文件的绝对路径。",
  executable_invalid: "TOKENGAME_CODEX_EXECUTABLE 不可用：应为本地绝对路径、非链接且可读的非空普通文件。",
  cwd_ok: "游戏工作目录存在。", cwd_invalid: "检查 TOKENGAME_CODEX_CWD；未设置时使用运行命令的当前目录。需要已有的本地绝对目录。",
  config_cwd_ok: "配置来源目录存在；未读取其中的配置或认证。",
  config_cwd_invalid: "检查 TOKENGAME_CODEX_CONFIG_CWD；未设置时使用游戏目录。需要已有的本地绝对目录。",
  package_ok: "受管程序包与当前仓库源码及清单摘要一致；这不是数字签名验证。",
  package_missing: "请先用 npm run agent:build-host -- <全新绝对目录> 构建，再设置 TOKENGAME_CODEX_MANAGED_PACKAGE。",
  package_invalid: "程序包缺失、损坏或已过期；核对 TOKENGAME_CODEX_MANAGED_PACKAGE，必要时显式构建到全新目录，不覆盖旧包。",
  factory_ok: "启动配置形状符合正式 Agent 工厂要求；尚未创建 driver。",
  factory_invalid: "正式工厂拒绝当前配置；检查环境变量类型、本机状态根，以及程序包目录不得与 managed-runs 相互包含。",
  not_checked: "前置条件未满足，本项未检查。",
});
const LIMITATIONS = Object.freeze([
  "未启动服务或Codex，未调用模型；不读取认证、项目配置正文、档案或任务记录。",
  "未检查端口占用、状态锁、任务恢复、回执容量、Codex版本/登录或宿主运行时模型设置。",
  "配置检查通过不等于AI连接、工具隔离、真实模型或好友验收通过。",
]);
const CLAUDE_CHECK_MESSAGES = Object.freeze({
  host: "当前 Claude 接入使用 Windows x64 进程管理程序。",
  opt_in: "Claude Code 启动开关需单独启用。",
  executable: "请选择 Claude Code 安装目录里的 .exe 程序。",
  factory: "正式 Agent 已识别 Claude Code 配置。",
  failed: "当前未通过，请核对 Claude 启动配置。",
  local_only: "只检查本机配置，未启动 Claude、模型或服务，未读取登录凭据。",
});

function inspectAgentSetup(environment = process.env, workingDirectory = process.cwd(), runtime = {}) {
  if (environment?.TOKENGAME_AGENT_HOST === DRIVER_HOSTS.CLAUDE_CODE) return inspectClaudeSetup(environment, workingDirectory, runtime);
  const checks = [];
  const add = (id, status, code) => checks.push({ id, status, code, message: MESSAGES[code] });
  const check = (id, code, action) => { try { action(); add(id, "pass", `${id}_ok`); } catch { add(id, "fail", code); } };
  const node = runtime.nodeVersion ?? process.versions.node;
  const nodeOk = typeof node === "string" && /^\d+\.\d+\.\d+$/.test(node) && Number(node.split(".")[0]) >= 22;
  const hostOk = (runtime.platform ?? process.platform) === "win32" && (runtime.arch ?? process.arch) === "x64";
  add("node", nodeOk ? "pass" : "fail", nodeOk ? "node_ok" : "node_unsupported");
  add("host", hostOk ? "pass" : "fail", hostOk ? "host_ok" : "host_unsupported");
  const enabled = environment?.TOKENGAME_AGENT_CODEX === "1";
  add("opt_in", enabled ? "pass" : "fail", enabled ? "opt_in_ok" : "driver_disabled");
  if (nodeOk && hostOk && enabled) {
    const executable = environment.TOKENGAME_CODEX_EXECUTABLE;
    if (!executable) add("executable", "fail", "executable_missing");
    else check("executable", "executable_invalid", () => {
      const file = localAbsolute(executable); requireDirectory(path.dirname(file));
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error("invalid");
      const fd = fs.openSync(file, "r"); try { if (!fs.fstatSync(fd).isFile()) throw Error("invalid"); } finally { fs.closeSync(fd); }
    });
    const cwd = environment.TOKENGAME_CODEX_CWD || workingDirectory;
    const configCwd = environment.TOKENGAME_CODEX_CONFIG_CWD || cwd;
    check("cwd", "cwd_invalid", () => requireDirectory(cwd));
    check("config_cwd", "config_cwd_invalid", () => requireDirectory(configCwd));
    if (!environment.TOKENGAME_CODEX_MANAGED_PACKAGE) add("package", "fail", "package_missing");
    else check("package", "package_invalid", () => readManagedHostPackage(environment.TOKENGAME_CODEX_MANAGED_PACKAGE));
    if (checks.every(row => row.status === "pass")) check("factory", "factory_invalid", () => {
      if (typeof configuredDriverFactory(environment, workingDirectory) !== "function") throw Error("invalid");
    });
    else add("factory", "skipped", "not_checked");
  } else for (const id of ["executable", "cwd", "config_cwd", "package", "factory"]) add(id, "skipped", "not_checked");
  return { schema: "tokengold.agent.setup-check.v1", status: checks.every(row => row.status === "pass") ? "configuration_checks_passed" : "not_ready",
    checks, limitations: [...LIMITATIONS], read_only: true, codex_started: false, real_model_calls: 0 };
}

function inspectClaudeSetup(environment, workingDirectory, runtime) {
  const checks = [];
  const add = (id, action, message) => {
    try { action(); checks.push({ id, status: "pass", code: `${id}_ok`, message }); }
    catch { checks.push({ id, status: "fail", code: "agent_driver_invalid", message: `${message} ${CLAUDE_CHECK_MESSAGES.failed}` }); }
  };
  add("node", () => { const version = runtime.nodeVersion ?? process.versions.node;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || Number(version.split(".")[0]) < 22) throw Error(); }, "需要 Node.js 22 或更新版本。");
  add("host", () => { if ((runtime.platform ?? process.platform) !== "win32" || (runtime.arch ?? process.arch) !== "x64") throw Error(); }, CLAUDE_CHECK_MESSAGES.host);
  add("opt_in", () => { if (environment.TOKENGAME_AGENT_CLAUDE !== "1" || environment.TOKENGAME_AGENT_CODEX === "1") throw Error(); }, CLAUDE_CHECK_MESSAGES.opt_in);
  add("executable", () => {
    const file = localAbsolute(environment.TOKENGAME_CLAUDE_EXECUTABLE); requireDirectory(path.dirname(file));
    const stat = fs.lstatSync(file);
    if (path.extname(file).toLowerCase() !== ".exe" || !stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error();
    fs.accessSync(file, fs.constants.R_OK);
  }, CLAUDE_CHECK_MESSAGES.executable);
  add("cwd", () => requireDirectory(environment.TOKENGAME_CLAUDE_CWD || workingDirectory), "独立游戏工作目录需要存在。");
  add("instance", () => agentInstanceOptions(environment), "第二实例需要独立端口与状态目录。");
  add("package", () => readManagedHostPackage(environment.TOKENGAME_CLAUDE_MANAGED_PACKAGE), "进程管理程序包应与当前源码一致。");
  add("factory", () => { if (typeof configuredDriverFactory(environment, workingDirectory) !== "function") throw Error(); }, CLAUDE_CHECK_MESSAGES.factory);
  return { schema: "tokengold.agent.setup-check.v1", status: checks.every(row => row.status === "pass") ? "configuration_checks_passed" : "not_ready",
    checks, limitations: [CLAUDE_CHECK_MESSAGES.local_only, "登录、模型、工具限制及牌桌响应仍需实际连接验证。"],
    read_only: true, codex_started: false, claude_started: false, real_model_calls: 0 };
}

function main(args = process.argv.slice(2), options = {}) {
  const stdout = options.stdout ?? process.stdout, stderr = options.stderr ?? process.stderr;
  if (Array.isArray(args) && args.length === 1 && args[0] === "--help") {
    stdout.write("用法：npm run agent:check [-- --json] [-- --config <本机启动配置绝对路径>]\n只读检查启动配置；不启动服务、Codex、Claude 或模型，不保存或输出本机路径和秘密。\n"); return 0;
  }
  const parsed = parseLaunchArgs(args, true);
  if (!parsed) {
    stderr.write("参数无效。用法：npm run agent:check -- [--json] [--config <本机启动配置绝对路径>]\n"); return 2;
  }
  try {
    const environment = options.env ?? process.env;
    const env = parsed.config === null ? environment : readLaunchEnvironment(parsed.config, environment);
    const result = inspectAgentSetup(env, options.cwd ?? process.cwd(), options.runtime);
    if (parsed.json) stdout.write(JSON.stringify(result) + "\n");
    else {
      stdout.write("TokenGold 启动配置检查（只读）\n");
      for (const row of result.checks) stdout.write(`[${{ pass: "通过", fail: "待处理", skipped: "未检查" }[row.status]}] ${row.message}\n`);
      stdout.write(result.status === "configuration_checks_passed" ? "配置检查通过；如要启动，请使用相同环境或 --config 文件运行 npm run agent，再在网页设置中本人连接。\n" : "尚未准备完成；按上面提示处理，不要删除状态文件或锁来绕过。\n");
      for (const note of result.limitations) stdout.write(`${note}\n`);
    }
    return result.status === "configuration_checks_passed" ? 0 : 1;
  } catch {
    stderr.write("启动配置检查未完成；没有启动Codex或修改配置。请检查本机环境变量和读取权限。\n");
    return 1;
  }
}
if (require.main === module) process.exitCode = main();
module.exports = { inspectAgentSetup, main };
