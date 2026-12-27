"use strict";

// 朋友包的启动入口。只向现有牌桌传最小配置，不继承模型、令牌、外部内核和数据目录。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createInterface } = require("node:readline/promises");
const ROOT = path.resolve(__dirname, "..");
const MANIFEST = "SHA256SUMS.txt";
const packageVersion = "源码版";
const QUICK_PLAY = Object.freeze([
  "首次使用  双击 00-Open.html 选择开局方式。该页不会启动程序或调用模型。",
  "单人练习  双击 06-Practice.html，无需安装 Node.js，也不用联网。",
  "手动加入  打开可信房主给的 HTTPS 网址，点「邀请码加入」并输入邀请码。可选「这桌先不带 AI」，无需安装。",
]);

function aiPreparationHint(platform, arch, compilerFound) {
  const other = "Claude Code 选 4。使用自己的模型 API 选 6，无需编译器。仅在终端的不回显提示处输入密钥。";
  if (platform !== "win32" || arch !== "x64") {
    return "Codex 和 Claude Code 助手需要 Windows x64 和 x64 版 Node.js。当前环境仍可手动打牌。";
  }
  if (!compilerFound) {
    return "未找到 .NET Framework x64 编译器 csc.exe。首次准备 Codex 前请先检查此组件。已有本人配置可在 05-AI.cmd 选 1 检查。" + other;
  }
  return "已找到 .NET Framework x64 编译器。双击 05-AI.cmd，已有本人配置选 1，首次准备 Codex 选 2。输入 F 可查找商店版，D 可选默认私人目录。同机第二席选 3。" + other;
}

function verifyPackage(root) {
  let lines;
  try { lines = fs.readFileSync(path.join(root, MANIFEST), "utf8").trimEnd().split(/\r?\n/); }
  catch { throw new Error("无法读取 SHA256SUMS.txt。请将原始 ZIP 完整解压到新的本机目录。"); }
  const seen = new Set();
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  ([a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*)$/i.exec(line);
    if (!match || match[2].split("/").some(part => part === "." || part === "..") || seen.has(match[2])) {
      throw new Error("清单不完整，请重新解压到新目录。");
    }
    const [, digest, name] = match;
    seen.add(name);
    const file = path.join(root, name);
    let bytes;
    try { if (fs.lstatSync(file).isFile()) bytes = fs.readFileSync(file); }
    catch { throw new Error("清单中的文件缺失或无法读取。请将原始 ZIP 完整解压到新的本机目录。"); }
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== digest) {
      throw new Error("文件与清单不匹配，请用原始压缩包重新解压。");
    }
  }
  if (!["scripts/friend-start.cjs", "src/run-beta.cjs", "web/table/index.html", "web/table/table.js"].every(name => seen.has(name))) {
    throw new Error("缺少牌桌文件，请重新解压。");
  }
  return seen.size;
}

function check(mode) {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error("请先安装 Node.js 22.13.0 或更高版本。");
  const count = verifyPackage(ROOT);
  console.log("本机包版本 " + packageVersion + "。可与网页「连接排查」中的版本比对。");
  if (mode === "check") for (const line of QUICK_PLAY) console.log(line);
  console.log("已核对 " + count + " 个文件。Node.js " + process.versions.node + "。");
  try {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(":memory:");
    try { db.exec("SELECT 1"); } finally { db.close(); }
  } catch { throw new Error("本机牌桌检查未通过。请安装带内置 SQLite 的 Node.js 22.13.0 或更新版本后再运行 01-Check.cmd。"); }
  if (mode === "check") {
    console.log("开桌基础检查通过，SQLite 可用。未读取钱包或启动服务。");
    console.log("本机开桌  双击 02-Local.cmd。同机双人请使用两个独立的浏览器个人资料。");
    console.log("异地开桌  先准备指向 http://127.0.0.1:7802 的 HTTPS 转发，再双击 03-Host.cmd。程序不会开启隧道。");
  }
  if (mode === "check" || mode === "ai") {
    let compilerFound = false;
    if (process.platform === "win32" && process.arch === "x64") {
      try { compilerFound = fs.lstatSync("C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe").isFile(); }
      catch { /* 可选组件不可读不影响开桌。 */ }
    }
    console.log("可选 AI  " + aiPreparationHint(process.platform, process.arch, compilerFound));
    console.log("只想打牌可跳过 AI。未检查宿主、登录或授权，未调用模型。");
  }
}

function httpsRoot(value) {
  const { connectionOrigin } = require("../src/shared/model-connection-file.cjs");
  try {
    const origin = connectionOrigin(value);
    if (origin.startsWith("https://")) return origin;
  } catch { /* 错误中不回显用户输入。 */ }
  throw new Error("需要可信 HTTPS 根地址。不能包含账号、密码、路径、参数或邀请码。");
}

async function startTable({ port, origin, walletFile } = {}) {
  const { startBeta } = require("../src/run-beta.cjs");
  const { DEFAULT_TABLE_PORT } = require("../src/shared/endpoints.cjs");
  return startBeta({
    env: {
      TOKENGAME_WEB_HOST: "127.0.0.1",
      TOKENGAME_WEB_PORT: String(port ?? DEFAULT_TABLE_PORT),
      TOKENGAME_PUBLIC_ORIGIN: origin === undefined ? "" : httpsRoot(origin),
    },
    walletFile: walletFile ?? path.join(ROOT, ".tokengame-private", "players.sqlite"),
  });
}

async function main(mode) {
  check(mode);
  if (mode === "check") return;
  if (mode === "ai") return require("./friend-ai.cjs").main();
  if (mode !== "local" && mode !== "friends") throw new Error("请使用压缩包中的启动入口。");
  let origin;
  if (mode === "friends") {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log("只供可信好友内测。请先自行准备指向 http://127.0.0.1:7802 的 HTTPS 转发。");
      const answer = await prompt.question("输入已准备好的 HTTPS 根地址，留空并回车可取消。\n> ");
      if (!answer) return;
      origin = httpsRoot(answer);
    } finally { prompt.close(); }
  }
  const run = await startTable({ origin });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await run.close(); console.log("已停止牌桌。"); }
    catch { process.exitCode = 1; console.error("停止未确认，请检查本机端口状态。"); }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log("\n请在浏览器打开 " + run.publicOrigin);
  console.log(origin ? "让好友打开同一 HTTPS 地址，私下发送邀请码。本程序没有开启隧道。"
    : "此地址仅在本机可用。双人体验请用两个独立的浏览器个人资料。");
  console.log("房主创建私人牌桌，好友用邀请码加入。各自确认范围并准备。AI 完全可选。");
  console.log("对局中保持此窗口开启。结束时按 Ctrl+C，房间随之关闭。");
}

if (require.main === module) main(process.argv[2]).catch(error => {
  process.exitCode = 1;
  if (error.code === "EADDRINUSE") console.error("端口 7802 已被占用。请确认是否已打开另一个牌桌窗口。");
  else if (error.code) console.error("启动未完成，请检查解压是否完整、目录是否可写，再运行 01-Check.cmd。");
  else console.error(error.message);
});

module.exports = { verifyPackage, startTable, httpsRoot, MANIFEST, QUICK_PLAY, aiPreparationHint, packageVersion };
