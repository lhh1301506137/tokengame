"use strict";

// 仅列出运行必需的源码文件。不要改成按目录、扩展名、Git 状态或忽略规则拷贝。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { crc32, deflateRawSync } = require("node:zlib");
const { MANIFEST, QUICK_PLAY } = require("./friend-start.cjs");
const ROOT = path.resolve(__dirname, "..");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const files = (dir, names) => names.trim().split(/\s+/).map(name => dir + "/" + name);
const FILES = Object.freeze([
  "scripts/friend-start.cjs", "scripts/friend-ai.cjs", "scripts/friend-codex.cjs", "scripts/friend-maintenance.cjs",
  "plugins/tokengame/codex/bind-session.cjs",
  "web/table/review-check.js",
  ...files("src", "run-beta.cjs run-agent.cjs run-api-agent.cjs check-agent.cjs prepare-agent.cjs"),
  ...files("src/agent", "device-state.cjs driver-failure.cjs launch-config.cjs managed-maintenance.cjs seat-budget.cjs seat-runner.cjs server.cjs table-model-client.cjs"),
  ...files("src/authority", "action-ledger.cjs command-server.cjs command-surface.cjs due-work.cjs event-store.cjs host-surface.cjs player-wallet.cjs policy-epoch.cjs room-directory.cjs room-store.cjs seat-ai-store.cjs table-orchestrator.cjs"),
  "src/contract/adapter-contract.cjs",
  ...files("src/game", "holdem.cjs playing-cards.cjs registry.cjs zhajinhua.cjs"),
  ...files("src/host", "ai-lifecycle-receipts.cjs api-game-driver.cjs claude-code-game-driver.cjs claude-code-transport.cjs codex-app-server-client.cjs codex-desktop-session.cjs desktop-table-prompt.cjs codex-game-driver.cjs codex-queue-sender.cjs codex-queue-transport.cjs core-client.cjs game-ai-contract.cjs managed-codex-client.cjs managed-host-package.cjs model-command-surface.cjs model-wake-session.cjs remote-wake-broker.cjs seat-custody.cjs table-view-model.cjs table-web-host.cjs windows-managed-host.cs windows-managed-transport.cjs"),
  ...files("src/shared", "agent-protocol.cjs ai-profile.cjs companion-presets.js card-insight.js contract-version.cjs endpoints.cjs game-catalog.js game-task-state.cjs http.cjs model-connection-file.cjs model-timeline.cjs question-claim.cjs test-table-timing.cjs tokens.cjs"),
  ...files("web/table", "agent-connection.mjs ai-profile-rules.js ai-studio.mjs ai-usage.mjs companion-feedback.mjs first-play.css first-play.mjs game-library.css game-library.mjs hand-guide.js hand-insights.mjs hand-library.css hand-library.mjs replay-theater.mjs index.html module-exchange.mjs player-panel.mjs practice.html practice.css showdown.css practice.mjs practice-worker.mjs practice-core.mjs rank-guide.js profile-lab.css profile-lab.mjs room-tools.js invitation-ui.js connection-guide.js studio-companion.js studio-companion.css table-effects.css table-motion.js table-foley.js table-effects.js table-experience.css table-experience.js table.css table.js wager-sizing.js wake-controls.mjs"),
]);

function sourceFile(root, name) {
  let item = root;
  for (const part of name.split("/")) {
    item = path.join(item, part);
    const stats = fs.lstatSync(item);
    if (stats.isSymbolicLink() || (!stats.isDirectory() && (!stats.isFile() || stats.nlink !== 1 || stats.size > 2 ** 21))) {
      throw new Error("拒绝打包链接或异常文件 " + name);
    }
  }
  const bytes = fs.readFileSync(item);
  let source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (source.includes("\0") || /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|gh[pousr]_)[\w-]{20,}|(?:api_key|model_token|session_token|access_token)["']?\s*[:=]\s*["'][a-z0-9_-]{24,}["']/i.test(source)) {
    throw new Error("拒绝打包疑似凭据或非文本文件 " + name);
  }
  // 仅开发探针用的固定回退值不随包分发。好友入口只用进程内内核，不开放命令服务。
  if (name === "src/authority/command-server.cjs") {
    const marker = 'const DEFAULT_AUTHORITY_TOKEN = "local-probe-only-authority-token";';
    if (!source.includes(marker)) throw new Error("请复核开发探针的默认令牌设置。");
    source = source.replace(marker, 'const DEFAULT_AUTHORITY_TOKEN = require("node:crypto").randomBytes(32).toString("hex");');
    return Buffer.from(source);
  }
  return bytes;
}

function launcher(mode) {
  return Buffer.from([
    "@echo off", "setlocal DisableDelayedExpansion", "chcp 65001 >nul", 'cd /d "%~dp0" 2>nul || goto extract',
    'if not exist "scripts\\friend-start.cjs" goto extract', 'if not exist "' + MANIFEST + '" goto extract',
    ...(mode === "maintenance" ? ['if not exist "scripts\\friend-maintenance.cjs" goto extract'] : []),
    'set "NODE_OPTIONS="', 'set "NODE_PATH="',
    'node -e "const v=process.versions.node.split(\'.\').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=13)?0:1)" 2>nul',
    // cmd 在连续的 UTF-8 中文命令行间可能跳过下一行开头。把静态提示放在同一条命令里。
    "if errorlevel 1 (", "  echo " + [...QUICK_PLAY,
      "本机开桌或使用助手需要 Node.js 22.13.0 或更新版本。当前未找到可用版本，安装后请再运行 01-Check.cmd。",
    ].join(" & echo "),
    "  pause", "  exit /b 1", ")",
    // 仅预检使用内存 SQLite，避免预期的实验性提示盖过下一步。保留其他警告与失败退出码。
    mode === "maintenance" ? "node scripts\\friend-maintenance.cjs"
      : "node " + (mode === "check" ? "--disable-warning=ExperimentalWarning " : "") + "scripts\\friend-start.cjs " + mode,
    'set "RESULT=%ERRORLEVEL%"', "pause", "exit /b %RESULT%", "",
    ":extract", "echo 请将原始 ZIP 完整解压到新的本机目录，再打开 TokenGold-Alpha 文件夹，双击 01-Check.cmd。",
    "pause", "exit /b 1", "",
  ].join("\r\n"));
}

function collect(root = ROOT) {
  const entries = new Map(FILES.map(name => [name, sourceFile(root, name)]));
  for (const [name, bytes] of entries) {
    const source = bytes.toString("utf8");
    for (const [, ref] of source.matchAll(/(?:require|import)\(["'](\.[^"']+)["']\)/g)) {
      const target = path.posix.join(path.posix.dirname(name), ref);
      if (!entries.has(target)) throw new Error("需要核对运行依赖白名单 " + target);
    }
    if (name === "src/host/table-web-host.cjs") {
      for (const [, ref] of source.matchAll(/"\/[^"]*": \["([^"]+)", "(?:text|application)\//g)) {
        if (!entries.has(path.posix.join("web/table", ref))) throw new Error("需要核对网页白名单 " + ref);
      }
    }
  }
  // A reproducible comparison between the host page and a friend's local package.
  // Hash unstamped runtime files only. Archive integrity still uses the final SHA256.
  const version = digest(Array.from(entries, ([name, bytes]) => name + " " + digest(bytes) + "\n").join("")).slice(0, 12);
  const placeholder = 'const packageVersion = "源码版";';
  for (const file of ["scripts/friend-start.cjs", "web/table/connection-guide.js"]) {
    const original = entries.get(file).toString("utf8");
    if (original.split(placeholder).length !== 2) throw new Error("请复核程序版本标记 " + file);
    entries.set(file, Buffer.from(original.replace(placeholder, 'const packageVersion = "' + version + '";')));
  }
  const start = sourceFile(root, "docs/friends-start.html").toString("utf8");
  if (start.split("{{VERSION}}").length !== 2) throw new Error("请复核开局指南的版本标记");
  entries.set("00-Open.html", Buffer.from(start.replace("{{VERSION}}", version)));
  const manual = sourceFile(root, "docs/FRIENDS-ALPHA.md").toString("utf8");
  entries.set("00-START-HERE.txt", Buffer.from("\uFEFF" + manual.replace(/^\uFEFF/, "").replace(/\r?\n/g,"\r\n")));
  entries.set("01-Check.cmd", launcher("check"));
  entries.set("02-Local.cmd", launcher("local"));
  entries.set("03-Host.cmd", launcher("friends"));
  entries.set("04-Join.cmd", Buffer.from([
    "@echo off", "chcp 65001 >nul",
    "echo 手动加入无需安装 Node.js。打开房主提供的 HTTPS 地址，选邀请码加入，输入邀请码，确认公开范围并准备。AI 可选，详见 00-Open.html。",
    "pause", "exit /b 0", "",
  ].join("\r\n")));
  entries.set("05-AI.cmd", launcher("ai"));
  entries.set("06-Practice.html", require("./offline-practice.cjs").buildOfflinePractice(entries));
  entries.set("07-Maintenance.cmd", launcher("maintenance"));
  entries.set(MANIFEST, Buffer.from(Array.from(entries, ([name, bytes]) => digest(bytes) + "  " + name + "\n").join("")));
  return entries;
}

// 固定顺序、固定 DOS 日期、仅常规文件的 ZIP32。无需下载工具或将整个工作树交给压缩程序。
function archive(entries) {
  const data = [], directory = [];
  let offset = 0;
  for (const [name, bytes] of entries) {
    const filename = Buffer.from("TokenGold-Alpha/" + name);
    const payload = deflateRawSync(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    data.push(local, filename, payload);
    directory.push(central, filename);
    offset += local.length + filename.length + payload.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(directory.reduce((sum, part) => sum + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, ...directory, end]);
}

function build(out = path.join(ROOT, "artifacts", "friends-alpha")) {
  const entries = collect();
  const zip = archive(entries);
  const sha256 = digest(zip);
  const name = "TokenGold-Alpha-" + sha256.slice(0, 12) + ".zip";
  const file = path.join(out, name);
  fs.mkdirSync(out, { recursive: true });
  function writeOnce(target, bytes) {
    try { fs.writeFileSync(target, bytes, { flag: "wx" }); }
    catch (error) {
      if (error.code !== "EEXIST" || !fs.lstatSync(target).isFile() || !fs.readFileSync(target).equals(bytes)) throw error;
    }
  }
  writeOnce(file, zip);
  writeOnce(file + ".sha256", Buffer.from(sha256 + "  " + name + "\n"));
  const offline = entries.get("06-Practice.html");
  const offlineSha = digest(offline);
  const offlineName = "TokenGold-Practice-" + offlineSha.slice(0, 12) + ".html";
  const offlineFile = path.join(out,offlineName);
  writeOnce(offlineFile,offline);
  writeOnce(offlineFile + ".sha256",Buffer.from(offlineSha + "  " + offlineName + "\n"));
  return { file, sha256, count: entries.size, bytes: zip.length,
    practice: { file:offlineFile, sha256:offlineSha, bytes:offline.length } };
}

if (require.main === module) console.log(JSON.stringify(build(), null, 2));
module.exports = { build, collect, FILES, launcher };
