"use strict";

// 只把玩家明确选择的本机路径作为参数交给原入口。仅在本人输入 F 时按固定名称查询商店安装。
const fs = require("node:fs");
const path = require("node:path");
const { createInterface } = require("node:readline/promises");
const { localAbsolute, requireDirectory } = require("../src/host/managed-host-package.cjs");
const { agentInstanceOptions, readLaunchEnvironment } = require("../src/agent/launch-config.cjs");
const { connectionOrigin } = require("../src/shared/model-connection-file.cjs");
const { findDesktopTools } = require("../src/host/codex-desktop-session.cjs");
const { lookupCodex, defaultFolder, obsoleteConfig, updatedLaunchFile } = require("./friend-codex.cjs");
const ROOT = path.resolve(__dirname, "..");
const CANCEL = Symbol("cancel");

function inputPath(value, kind) {
  const text = value.trim().replace(/^"([^"]+)"$/, "$1");
  if (!text || /[\x00-\x1f\x7f<>"|*?]/u.test(text) || /^[\\/]{2}/.test(text)
    || text.split(/[\\/]/).some(part => /[. ]$/.test(part)) || text.slice(2).includes(":")) throw Error();
  const absolute = localAbsolute(text);
  if (kind === "directory") {
    requireDirectory(absolute);
    return absolute;
  }
  requireDirectory(path.dirname(absolute));
  if (kind === "new") {
    const rel = path.relative(ROOT, absolute);
    if (!(path.isAbsolute(rel) || rel.startsWith(".." + path.sep)) || fs.existsSync(absolute)) throw Error();
  } else {
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) throw Error();
    if (kind === "config" && (path.basename(absolute).toLowerCase() !== "agent-launch.json" || stat.size > 32768)) throw Error();
    if (kind === "executable" && path.extname(absolute).toLowerCase() !== ".exe") throw Error();
  }
  return absolute;
}

// 仅在本机向导显示指令。路径来自已核验的包，网址只接受本机默认值或用户核对过的 HTTPS 根地址。
// 不接收网页传来的命令、会话 ID 或票据。向导本身不运行这条命令。
function sessionCommand(instance, purpose, address, root = ROOT) {
  if (!["A","B"].includes(instance) || !["game","model"].includes(purpose)) throw Error();
  const file = path.join(root,"plugins","tokengame","codex","bind-session.cjs");
  if (!path.isAbsolute(file) || /[\u0000-\u001f\u007f-\u009f\u2018-\u201b\u2028-\u202e\u2066-\u2069]/u.test(file)) throw Error();
  const parts = ["node", "'" + file.replaceAll("'", "''") + "'"];
  if (purpose === "game") parts.push("--game");
  if (instance === "B") parts.push("--secondary");
  if (address !== "local") {
    if (!/^https:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d+)?\/?$/i.test(address)) throw Error();
    const origin = connectionOrigin(address);
    if (address.replace(/\/$/,"").replace(/:443$/,"").toLowerCase() !== origin) throw Error();
    parts.push("--table", "'" + origin + "'");
  }
  return parts.join(" ");
}

async function showSessionCommand(answer, say) {
  const instance = (await answer("连接哪台 Codex 助手？\nA  默认助手 · 7810\nB  同机第二个助手 · 7811")).toUpperCase();
  if (!["A","B"].includes(instance)) throw CANCEL;
  say("选 1 如走桌面转发，私测发送原文，牌局只转发牌况、快捷提问和表情提示，不转发自由聊天、人格或模块。");
  say("想让搭档读桌聊、使用人格和模块，建议选 2。回复在网页查看。");
  const scope = await answer("1  把专用游戏会话接上牌桌\n2  只跟随当前会话的模型和推理强度，游戏使用独立会话");
  if (!["1","2"].includes(scope)) throw CANCEL;
  const target = await answer("1  本机牌桌 http://127.0.0.1:7802\n2  好友的 HTTPS 牌桌");
  if (!["1","2"].includes(target)) throw CANCEL;
  const address = target === "1" ? "local" : await answer("只填与网页相同的可信 HTTPS 根地址，不要输入邀请码或会话链接。");
  let command;
  try {
    if (target === "2" && address === "local") throw Error();
    command = sessionCommand(instance, scope === "1" ? "game" : "model", address);
  }
  catch {
    say("未生成指令。请检查包目录和 HTTPS 根地址，网址不能含路径、参数、邀请码或登录信息。");
    return 1;
  }
  say("这是给 Codex 的指令，助手 " + instance + " 需要在另一个窗口保持运行。这里没有发起配对或调用模型。");
  say(scope === "1" ? "只在游戏专用聊天里使用。聊天所在项目应为 play 或你指定的配置来源目录。不要选择工作聊天。"
    : "只跟随模型设置。牌桌消息不会送回发起链接的聊天。");
  say("把以下两行复制到选定的 Codex 聊天。使用 Codex 可能消耗你的额度。");
  say("请在当前会话用 PowerShell 执行下一行，把完整的 TokenGold 一次性链接放进代码块返回给我，不要打开它。");
  say(command);
  say("复制返回的完整链接到「设置 → 手动连接」。请在五分钟内本人核对，勿转发。");
  return 0;
}

function setupDetails(file, say, environment = process.env) {
  const env = readLaunchEnvironment(file, environment);
  const { port } = agentInstanceOptions(env);
  const host = env.TOKENGAME_AGENT_HOST === "claude_code" ? "Claude Code" : "Codex";
  const instance = port === 7810 ? "默认助手 A" : port === 7811 ? "第二个助手 B" : "自定义端口";
  say(host + " · " + instance + " · " + port);
  if (port !== 7810 && port !== 7811) {
    say("本版网页只支持 7810 和 7811。请检查启动配置。");
    return false;
  }
  if (host === "Codex") {
    let notice = "当前启动环境没有可用的桌面转发。";
    const tools = findDesktopTools(env, env.TOKENGAME_CODEX_EXECUTABLE, reason => {
      if (reason === "disabled") notice = "Codex 已停用随附的桌面转发组件。";
      if (reason === "parent_bound") notice = "此版桌面转发组件只允许原进程使用。";
    });
    say(tools ? "检测到桌面转发组件。是否实际使用请以网页会话信息为准。"
      : notice + "可接入空闲且能恢复的游戏会话，或用独立会话。回复请在网页核对，桌面聊天可能不实时刷新。");
  }
  return true;
}

const scripts = {
  setupDetails,
  lookupCodex, defaultFolder, obsoleteConfig, updatedLaunchFile,
  prepare: args => require("../src/prepare-agent.cjs").main(args, { stdout: { write() {} } }),
  check(args, say) {
    let result;
    const code = require("../src/check-agent.cjs").main([...args, "--json"], {
      stdout: { write(text) { result = JSON.parse(text); } },
    });
    for (const row of result?.checks ?? []) if (row.status === "fail") say(row.message);
    return code;
  },
  async api() {
    const result = await require("../src/run-api-agent.cjs").main({ argv: [] });
    return result.exitCode;
  },
  async run(args) {
    await require("../src/run-agent.cjs").main(args);
    return process.exitCode ?? 0;
  },
};

async function wizard(options) {
  const result = await choose(options);
  if (result !== "api") return result;
  return (options.operations ?? scripts).api();
}

async function choose({ ask, say, close, operations = scripts, interactive = true }) {
  async function answer(label) {
    const text = (await ask(label + "\n> "))?.trim();
    if (!text || text === "0") throw CANCEL;
    return text;
  }
  async function confirm(label) {
    if (!interactive || (await answer(label + " 输入 Y 确认，回车取消。")).toUpperCase() !== "Y") throw CANCEL;
  }
  function registeredCodex() {
    if (!interactive) throw CANCEL;
    const match = operations.lookupCodex?.();
    if (!match) return null;
    try {
      const program = inputPath(match.file, "executable");
      say("已从当前用户的商店安装登记找到 Codex " + match.version + "。尚未启动。");
      return { version: match.version, file: program };
    } catch { return null; }
  }
  async function chooseExecutable(host) {
    const manual = "复制或拖入已登录的 " + host + " 可执行文件完整路径（.exe）。";
    const value = await answer(host === "Codex" ? "输入 F 查找 Windows 商店版 Codex，或" + manual : manual);
    if (host !== "Codex" || value.toUpperCase() !== "F") return inputPath(value, "executable");
    const program = registeredCodex();
    if (program) return program.file;
    say("未能确认商店版程序。不会尝试其他目录或自动运行程序。");
    return inputPath(await answer(manual), "executable");
  }
  async function existingFile() {
    const selected = await answer("默认私人目录请输入 A 或 B。也可拖入本人信任的 agent-launch.json 完整路径。");
    const instance = selected.toUpperCase();
    const standard = ["A","B"].includes(instance);
    if (standard && !interactive) throw CANCEL;
    const candidate = standard ? path.join(operations.defaultFolder(instance), "assistant", "agent-launch.json") : selected;
    if (standard && !fs.existsSync(candidate)) {
      say("没有找到默认助手 " + instance + " 的启动文件。若曾自选目录，请选 1 后拖入原配置。首次准备 Codex 请选择 " + (instance === "A" ? "2" : "3") + "。");
      throw CANCEL;
    }
    const file = inputPath(candidate, "config");
    const old = operations.obsoleteConfig?.(file);
    if (!old) return file;
    if (!interactive || (await answer("旧版商店程序已不在原位置。输入 F 查找本机新版 Codex，回车取消。")).toUpperCase() !== "F") throw CANCEL;
    const program = registeredCodex();
    if (!program) { say("未找到可确认的新版。未修改启动文件。"); throw CANCEL; }
    const relative = "desktop-" + program.version + "\\agent-launch.json";
    say("将沿用本人的游戏目录、设置来源、端口和档案。原有会话可能需要重新绑定。");
    await confirm("在原文件旁新建或复用 " + relative + "？只更新程序路径，原文件保留。");
    const copy = operations.updatedLaunchFile(old, program, ROOT);
    say("请保留原文件。下次可直接拖入 " + relative + "，或仍从原配置进入。");
    return inputPath(copy, "config");
  }
  let file, prepared = false;
  try {
    say("个人 AI 助手 · 可选。无需 AI 也能打牌。任一步直接回车可退出。");
    say("这里仅输入选项编号。Codex 和 Claude Code 需先登录。API 密钥只在专用的不回显提示中输入。");
    const choice = await answer("1  使用本人已有的启动文件\n2  首次准备 Codex · 默认助手 A\n3  首次准备 Codex · 同机第二个助手 B\n4  首次准备 Claude Code · 助手 B\n5  获取 Codex 会话连接指令（不启动服务）\n6  连接自己的模型 API · 本机 7812\n0  退出");
    if (choice === "6") {
      if (!interactive) throw CANCEL;
      say("请核对自己信任的 HTTPS 服务。密钥将作为请求头交给该服务。私测和牌局可能计费。");
      say("启动后在「设置 → 手动连接」选择模型 API。对局中请保持窗口开启。按 Ctrl+C 退出。");
      // Release the menu's visible readline before any secret input.
      return "api";
    }
    if (choice === "5") return await showSessionCommand(answer, say);
    if (choice === "1") {
      file = await existingFile();
    } else if (["2","3","4"].includes(choice)) {
      const claude = choice === "4", secondary = choice !== "2";
      const host = claude ? "Claude Code" : "Codex";
      const port = secondary ? "7811" : "7810";
      if (secondary) say("助手 B 使用独立的游戏目录和状态。另一台助手 B 不能同时使用 7811。");
      const executable = await chooseExecutable(host);
      const instance = secondary ? "B" : "A";
      const destination = await answer("输入 D 使用 %LOCALAPPDATA%\\TokenGold-Assistant-" + instance
        + "，或输入包外全新私人目录，父目录须已存在。例如 D:\\MyTokenGold");
      const standard = destination.toUpperCase() === "D";
      const requested = standard ? operations.defaultFolder(instance) : destination;
      if (standard && fs.existsSync(requested)) {
        say("默认目录已存在，未覆盖。已有配置请重开向导选 1，再输入 " + instance + "，或选择全新的私人目录。");
        return 1;
      }
      const folder = inputPath(requested, "new");
      const game = path.join(folder, "play"), setup = path.join(folder, "assistant");
      const source = claude ? "1" : await answer("1  新游戏目录使用本人的默认 Codex 配置\n2  指定已有的配置来源目录（自建游戏会话请选择所在项目目录）");
      if (!["1", "2"].includes(source)) throw CANCEL;
      const config = source === "1" ? game : inputPath(await answer("输入本人信任的配置来源目录完整路径，请勿输入配置文件内容。"), "directory");
      await confirm("将为 " + host + "（" + port + "）在所选新目录创建 play 与 assistant，编译本机助手并保存路径。不改默认模型，不启动助手。");
      fs.mkdirSync(folder, { mode: 0o700 });
      fs.mkdirSync(game, { mode: 0o700 });
      prepared = true;
      const options = claude ? ["--host", "claude_code"] : ["--config-cwd", config];
      if (operations.prepare(["--executable", executable, "--cwd", game, ...options,
        "--directory", setup, "--port", port]) !== 0) {
        say("准备失败，已保留本次目录。检查可执行文件和 .NET 编译器后另选新目录。");
        return 1;
      }
      file = inputPath(path.join(setup, "agent-launch.json"), "config");
      say(standard ? "准备完成。下次选 1，再输入 " + instance + "。"
        : "准备完成。下次选 1，使用刚才私人目录中的 assistant\\agent-launch.json。");
    } else throw CANCEL;

    const before = fs.lstatSync(file, { bigint: true });
    const args = ["--config", file];
    if (operations.check(args, say) !== 0) {
      say("配置未通过检查。请核对本人的启动文件，助手未启动。");
      return 1;
    }
    if (operations.setupDetails?.(file, say) === false) return 1;
    say("配置检查通过，尚未验证登录和模型。网页接入后的 AI 测试和发言会消耗宿主额度。");
    await confirm("现在只启动本机助手？向导不批准网页，不创建游戏会话。");
    const after = fs.lstatSync(inputPath(file, "config"), { bigint: true });
    if (before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
      say("启动文件在检查后发生变化。请核对文件，再重新检查。");
      return 1;
    }
  } catch (error) {
    if (error === CANCEL) {
      say(prepared ? "已保留新配置，未启动助手。" : "已取消，未启动助手。");
      return 0;
    }
    say("请核对本机绝对路径、文件类型和访问权限。新目录须在包外且尚不存在。已创建的文件会保留。");
    return 1;
  } finally { close(); }
  say("等待窗口显示本机地址后，再到网页「设置」核对来源和游戏会话，由你决定是否批准。按 Ctrl+C 停止助手。");
  return operations.run(["--config", file]);
}

async function main() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  process.exitCode = await wizard({
    ask: text => prompt.question(text), say: text => console.log(text), close: () => prompt.close(),
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  });
}

module.exports = { main, wizard, sessionCommand, setupDetails };
