"use strict";

const path = require("node:path");
const readline = require("node:readline");
const { defaultStateDirectory } = require("./agent/device-state.cjs");
const { LocalAgent } = require("./agent/server.cjs");
const { createApiGameDriver, validateApiConfig } = require("./host/api-game-driver.cjs");

const DEFAULT_API_AGENT_PORT = 7812;
const ENV_URL = "TOKENGOLD_API_URL";
const ENV_MODEL = "TOKENGOLD_API_MODEL";
const ENV_KEY = "TOKENGOLD_API_KEY";

function cliError(code, message) {
  const error = new Error(message ?? code);
  error.code = code;
  error.cliError = true;
  return error;
}

function apiStateDirectory() {
  return path.join(defaultStateDirectory(), "api");
}

function helpText() {
  return [
    "TokenGold API 搭档本机启动（仅限好友内测，需自行提供兼容 Chat Completions 的 HTTPS 服务）",
    "",
    "用法：",
    "  node src/run-api-agent.cjs",
    "  node src/run-api-agent.cjs --help",
    "",
    "重要提醒：",
    "  - 主动私测与牌局评估都会请求你指定的模型服务，可能产生计费并消耗你自己的模型额度。",
    "  - 密钥边界：API Key 仅作为 Authorization: Bearer 请求头发给你指定的 HTTPS 服务，绝不发给网页或牌桌服务，不记日志、不写磁盘。",
    "  - 发送范围：仅发送当前牌局的白名单状态、你的手牌、预设快捷互动与风格偏好；不会发送原始自由聊天或本机标识，也不会使用工具调用。",
    "  - 本进程不会自动执行私测、不会自动创建会话，也不会读取 .env 或其他应用的密钥。",
    "",
    "终端个人配置（密钥禁止通过命令行参数传入）：",
    `  - 可提前设置环境变量：${ENV_URL}（完整 HTTPS 接口地址）、${ENV_MODEL}（模型名）、${ENV_KEY}（API 密钥）。`,
    "  - 若未设置环境变量，直接在交互式终端运行即可按提示逐项输入；密钥输入不回显、不记日志、不写磁盘。",
    "",
    "网页配对与退出：",
    `  - 启动后仅监听本机 http://127.0.0.1:${DEFAULT_API_AGENT_PORT}，使用独立状态目录 api，打开牌桌页面按指引完成本机配对即可。`,
    "  - 随时按 Ctrl+C 退出，程序会恢复终端状态并清理本机连接。",
    "",
  ].join("\n");
}

function readVisibleInput(promptText, { stdin, stdout }) {
  if (!stdin?.isTTY) return Promise.reject(cliError("api_tty_required", "缺少交互式终端，无法安全输入配置。"));
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: stdin, output: stdout, terminal: true });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      rl.close();
      fn(value);
    };
    rl.once("SIGINT", () => {
      stdout.write("\n");
      finish(reject, cliError("api_input_cancelled", "已取消输入。"));
    });
    rl.once("close", () => finish(reject, cliError("api_input_cancelled", "输入已中止。")));
    rl.question(promptText, answer => finish(resolve, answer.trim()));
  });
}

function readHiddenInput(promptText, { stdin, stdout }) {
  if (!stdin?.isTTY || typeof stdin.setRawMode !== "function") {
    return Promise.reject(cliError("api_tty_required", "当前终端不支持无回显模式，无法安全输入密钥。"));
  }
  return new Promise((resolve, reject) => {
    const previousRaw = Boolean(stdin.isRaw);
    try {
      const enabled = stdin.setRawMode(true);
      if (enabled === false || stdin.isRaw === false) {
        return reject(cliError("api_tty_required", "终端无法启用无回显模式，已拒绝输入密钥。"));
      }
    } catch {
      return reject(cliError("api_tty_required", "终端无法启用无回显模式，已拒绝输入密钥。"));
    }
    let buffer = "";
    let settled = false;
    let escaping = false;

    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      stdin.removeListener("error", onError);
      process.removeListener("SIGINT", onSigint);
      try { stdin.setRawMode(previousRaw); } catch { /* ignore tty restore */ }
      stdin.pause?.();
    };

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      stdout.write("\n");
      fn(value);
    };

    const onSigint = () => finish(reject, cliError("api_input_cancelled", "已取消输入。"));
    const onEnd = () => finish(reject, cliError("api_input_cancelled", "输入已中止。"));
    const onError = () => finish(reject, cliError("api_input_failed", "读取终端输入失败。"));
    const onData = chunk => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003" || ch === "\u0004") return finish(reject, cliError("api_input_cancelled", "已取消输入。"));
        if (ch === "\r" || ch === "\n") return finish(resolve, buffer);
        if (ch === "\u001b") { escaping = true; continue; }
        if (escaping) {
          if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "~") escaping = false;
          continue;
        }
        if (ch === "\u007f" || ch === "\u0008") {
          buffer = buffer.slice(0, -1);
          continue;
        }
        if (ch.charCodeAt(0) >= 0x20) buffer += ch;
      }
    };

    stdout.write(promptText);
    stdin.resume?.();
    stdin.on("data", onData);
    stdin.once("end", onEnd);
    stdin.once("error", onError);
    process.once("SIGINT", onSigint);
  });
}

async function resolveApiConfig({ env = process.env, stdin = process.stdin, stdout = process.stdout } = {}) {
  let endpoint = typeof env[ENV_URL] === "string" ? env[ENV_URL] : "";
  let model = typeof env[ENV_MODEL] === "string" ? env[ENV_MODEL] : "";
  let apiKey = typeof env[ENV_KEY] === "string" ? env[ENV_KEY] : "";

  const missing = [];
  if (!endpoint) missing.push(ENV_URL);
  if (!model) missing.push(ENV_MODEL);
  if (!apiKey) missing.push(ENV_KEY);

  if (missing.length > 0 && !stdin?.isTTY) {
    throw cliError("api_missing_config", `未检测到交互式终端且缺少环境变量：${missing.join(", ")}`);
  }
  if (!apiKey && typeof stdin?.setRawMode !== "function") {
    throw cliError("api_tty_required", "当前终端不支持无回显模式，已拒绝输入密钥。");
  }

  if (!endpoint) endpoint = await readVisibleInput("请输入完整 HTTPS 接口地址（如 https://.../v1/chat/completions）：", { stdin, stdout });
  if (!model) model = await readVisibleInput("请输入模型名称：", { stdin, stdout });
  if (!apiKey) apiKey = await readHiddenInput("请输入 API 密钥（输入不回显）：", { stdin, stdout });

  return validateApiConfig({ endpoint, model, apiKey });
}

function createApiDriverFactory(config, { fetchImpl } = {}) {
  const validated = validateApiConfig(config);
  const factory = () => createApiGameDriver(validated, fetchImpl ? { fetchImpl } : {});
  factory.apiCompanion = true;
  return factory;
}

function formatStartupError(code, port) {
  if (code === "api_input_cancelled") return "已取消启动。";
  if (code === "api_cli_args_forbidden") return "禁止通过命令行参数传入配置或密钥，请使用环境变量或交互式终端输入（--help 查看说明）。";
  if (code === "api_missing_config") return "缺少必要环境变量且当前无交互式终端，已拒绝启动。";
  if (code === "api_tty_required") return "当前终端不支持或无法启用无回显模式，已拒绝输入密钥。";
  if (code === "driver_configuration_invalid") return "API 配置无效：请填写完整 HTTPS Chat Completions 路径（不含用户信息、查询串或片段）、最长 100 字符的模型名和不含空格的可见 ASCII 密钥。请勿把密钥混入地址或模型名。";
  if (code === "cleanup_failed") return `TokenGold API 搭档清理失败（端口 ${port}）。`;
  return `TokenGold API 搭档启动失败（${code}，端口 ${port}）。`;
}

async function main({
  argv = process.argv.slice(2),
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  port = DEFAULT_API_AGENT_PORT,
  stateDirectory = apiStateDirectory(),
  fetchImpl,
  AgentClass = LocalAgent,
  installSignals = true,
} = {}) {
  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(helpText());
    return { ok: true, help: true, exitCode: 0 };
  }
  if (argv.length > 0) {
    stderr.write(`${formatStartupError("api_cli_args_forbidden", port)}\n`);
    if (installSignals) process.exitCode = 1;
    return { ok: false, code: "api_cli_args_forbidden", exitCode: 1 };
  }

  let config;
  try {
    config = await resolveApiConfig({ env, stdin, stdout });
  } catch (error) {
    const code = error?.code ?? "startup_failed";
    const exitCode = code === "api_input_cancelled" ? 130 : 1;
    stderr.write(`${error?.cliError && error.code === "api_missing_config" ? error.message : formatStartupError(code, port)}\n`);
    if (installSignals) process.exitCode = exitCode;
    return { ok: false, code, exitCode };
  }

  const driverFactory = createApiDriverFactory(config, fetchImpl ? { fetchImpl } : {});
  const agent = new AgentClass({ port, stateDirectory }, { driverFactory });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      if ((await agent.stop()).cleanup_ok !== true) throw new Error("cleanup");
    } catch {
      if (installSignals) process.exitCode = 1;
      stderr.write(`${formatStartupError("cleanup_failed", port)}\n`);
    }
  };
  if (installSignals) {
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  }
  try {
    await agent.start();
    if (!stopping) {
      stdout.write(`TokenGold API Agent: ${agent.origin} (model: ${config.model})\n`);
    }
    return { ok: true, agent, stop, driverFactory, exitCode: 0 };
  } catch (error) {
    const code = error?.agentError ? error.code : "startup_failed";
    if (installSignals) process.exitCode = 1;
    stderr.write(`${formatStartupError(code, port)}\n`);
    await stop();
    return { ok: false, code, exitCode: 1 };
  }
}

if (require.main === module) void main();

module.exports = {
  DEFAULT_API_AGENT_PORT,
  apiStateDirectory,
  helpText,
  readVisibleInput,
  readHiddenInput,
  resolveApiConfig,
  createApiDriverFactory,
  main,
};
