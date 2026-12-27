"use strict";

const { createHash } = require("node:crypto");

// 只处理已检查过的两个模块入口。左边是在线路径，右边是包内原件。
// 没有通用路径解析，也不从磁盘、网络或仓库的其他位置补依赖。
const pageImports = [
  ["/game-catalog.js", "src/shared/game-catalog.js"],
  ["/card-insight.js", "src/shared/card-insight.js"],
  ["/hand-guide.js", "web/table/hand-guide.js"],
  ["/rank-guide.js", "web/table/rank-guide.js"],
  ["/wager-sizing.js", "web/table/wager-sizing.js"],
  ["/table-motion.js", "web/table/table-motion.js"],
  ["/table-foley.js", "web/table/table-foley.js"],
];
const workerImports = [
  ["/practice/cards.mjs", "src/game/playing-cards.cjs"],
  ["/practice/holdem.mjs", "src/game/holdem.cjs"],
  ["/practice/zhajinhua.mjs", "src/game/zhajinhua.cjs"],
  ["/card-insight.js", "src/shared/card-insight.js"],
];
// 这几个双环境模块保留原文。每个闭包的 module 都是 undefined，
// 只能走浏览器分支。检查其余引用时仅豁免这些确切的 Node 分支。
const nodeBranches = new Map([
  ["src/game/playing-cards.cjs", ['nodeDeck ? require("node:crypto") : null']],
  ["src/game/holdem.cjs", ['nodeHoldem ? require("./playing-cards.cjs") : globalThis.TokenGoldPracticeCards']],
  ["src/game/zhajinhua.cjs", [
    'nodeThree ? require("./playing-cards.cjs") : globalThis.TokenGoldPracticeCards',
    'nodeThree ? require("../authority/event-store.cjs") : { ProbeError: globalThis.TokenGoldPracticeCards.CardRuleError }',
  ]],
  ["web/table/hand-guide.js", ['? require("../../src/shared/card-insight.js") : globalThis.TokenGoldCardInsight']],
  ["web/table/table-foley.js", ['? require("./table-motion.js") : globalThis.TokenGoldTableMotion']],
]);

function replaceOnce(source, marker, replacement, file) {
  if (source.split(marker).length !== 2) throw new Error("请复核离线练习入口或模块边界 " + file);
  return source.replace(marker, () => replacement);
}

function block(file, source, result = "") {
  let inspected = source.replace(/^\s*\/\/.*$/gm, "");
  for (const line of nodeBranches.get(file) ?? []) inspected = replaceOnce(inspected, line, "", file);
  if (file === "web/table/practice.mjs") {
    inspected = replaceOnce(inspected, "const entry = new URLSearchParams(location.search);", "", file);
  }
  if (/\b(?:import|export|require|importScripts|Worker|SharedWorker|fetch|XMLHttpRequest|WebSocket|EventSource|navigator|eval|Function)\b/.test(inspected)
      || /\b(?:location|window\s*\.\s*open|document\s*\.\s*write|URL)\b|\bcreateElement\s*\(\s*["'](?:script|iframe|link)["']/i.test(inspected)
      || /(?:<\/?script\b|<!--)/i.test(source)) {
    throw new Error("离线练习出现未核对的脚本引用 " + file);
  }
  return "((module) => {\n" + source + "\n" + result + "\n})();\n";
}

// 等脚本真正启动后再回收 URL，避免慢设备还未读完 Blob 就失效。
// 主线程和练习线程仍然只交换同样的指令与脱敏视图。
function offlineThread(code) {
  return [
    "function startOfflineThread() {",
    '  const url = URL.createObjectURL(new Blob([' + JSON.stringify(code) + '], { type:"text/javascript" }));',
    "  let released = false;",
    "  const release = () => {",
    "    if (released) return;",
    "    released = true;",
    "    URL.revokeObjectURL(url);",
    '    window.removeEventListener("pagehide", release);',
    "  };",
    "  try {",
    '    const worker = new Worker(url, { name: "TokenGold 离线练习" });',
    '    for (const event of ["message", "error", "messageerror"]) worker.addEventListener(event, release, { once: true });',
    '    window.addEventListener("pagehide", release, { once: true });',
    "    return worker;",
    "  } catch (error) { release(); throw error; }",
    "}\n",
  ].join("\n");
}

function buildOfflinePractice(entries) {
  const read = name => {
    const bytes = entries.get(name);
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error("缺少离线练习原件 " + name);
    let source;
    try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new Error("离线练习原件必须为 UTF-8 " + name); }
    if (!source.trim() || source.includes("\0")) throw new Error("离线练习原件为空或包含空字符 " + name);
    // 浏览器解析 HTML 时会先归一化换行。摘要必须按相同文本计算。
    return source.replace(/\r\n?/g, "\n");
  };
  const imports = list => list.map(([url]) => 'import "' + url + '";').join("\n");
  const modules = list => list.map(([, file]) => block(file, read(file))).join("");

  const engine = "web/table/practice-core.mjs";
  let core = read(engine);
  for (const name of ["practiceChoice", "createPractice"]) {
    core = replaceOnce(core, "export function " + name + "(", "function " + name + "(", engine);
  }
  const thread = "web/table/practice-worker.mjs";
  const worker = replaceOnce(read(thread), imports(workerImports) +
    '\nimport { createPractice } from "/practice-core.mjs";', "", thread);
  const workerCode = '"use strict";\n' + modules(workerImports)
    + "const createPractice = " + block(engine, core, "return createPractice;") + block(thread, worker);

  const page = "web/table/practice.mjs";
  let main = replaceOnce(read(page), imports(pageImports), "", page);
  main = replaceOnce(main, 'new Worker("/practice-worker.mjs", { type: "module", name: "TokenGold 单人练习" })',
    "startOfflineThread()", page);
  const js = '"use strict";\n(() => {\n' + modules(pageImports) + offlineThread(workerCode) + block(page, main) + "})();";
  const css = read("web/table/practice.css") + "\n" + read("web/table/showdown.css");
  if (/@import|url\s*\(|image-set\s*\(|<\/?style\b|<!--|\\/i.test(css)) throw new Error("离线练习样式引用了未核对的资源");

  const file = "web/table/practice.html";
  let html = read(file);
  const change = (before, after = "") => { html = replaceOnce(html, before, after, file); };
  change('<link rel="stylesheet" href="/practice.css">');
  change('<link rel="stylesheet" href="/showdown.css">');
  change('<script type="module" src="/practice.mjs"></script>');
  change('<link rel="icon" href="data:,">');
  change('<title>单人练习桌 · TokenGold</title>', '<title>离线练习桌 · TokenGold</title>');
  change('<h1>单人练习桌</h1>', '<h1>离线练习桌</h1>');
  change('<a class="brand" href="/" aria-label="TokenGold 私人牌桌">', '<div class="brand">');
  change("<span>TokenGold</span></a>", "<span>TokenGold</span></div>");
  change('<a href="/" class="rooms">回到私人牌桌 <span aria-hidden="true">↗</span></a>');
  if (/<(?:a|base|iframe|object|embed|link|script|style)\b|\s(?:href|src|srcset|action|formaction|poster|style|http-equiv|on\w+)\s*=/i.test(html)) {
    throw new Error("离线练习页面出现未核对的链接或脚本");
  }
  const hash = text => "'sha256-" + createHash("sha256").update(text).digest("base64") + "'";
  const policy = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'",
    "worker-src blob:", "img-src data:", "script-src " + hash(js), "style-src " + hash(css),
  ].join("; ");
  change('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' +
    policy + '">\n<link rel="icon" href="data:,">');
  change("</head>", "<style>" + css + "</style>\n</head>");
  change("</body>", "<script>" + js + "</script>\n</body>");
  return Buffer.from(html, "utf8");
}

module.exports = { buildOfflinePractice };
