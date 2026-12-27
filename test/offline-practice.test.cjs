"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash, webcrypto } = require("node:crypto");
const vm = require("node:vm");
const { buildOfflinePractice } = require("../scripts/offline-practice.cjs");

const files = [
  "web/table/practice.html", "web/table/practice.css", "web/table/showdown.css", "web/table/practice.mjs",
  "web/table/practice-core.mjs", "web/table/practice-worker.mjs", "web/table/hand-guide.js",
  "web/table/rank-guide.js",
  "web/table/table-motion.js", "web/table/table-foley.js",
  "web/table/wager-sizing.js", "src/shared/card-insight.js", "src/shared/game-catalog.js",
  "src/game/playing-cards.cjs", "src/game/holdem.cjs", "src/game/zhajinhua.cjs",
];
const sources = new Map(files.map(name => [name, readFileSync(join(__dirname, "..", name))]));
const bytes = buildOfflinePractice(sources);
const html = bytes.toString("utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test("离线练习只取显式原件，换行和额外条目不改变文件，内联字节与 CSP 哈希相符", () => {
  assert.ok(Buffer.isBuffer(bytes));
  const win = new Map([...sources].map(([name, b]) => [name, Buffer.from(b.toString().replace(/\r?\n/g, "\r\n"))]));
  win.set("web/table/table.js", Buffer.from("do_not_embed_table_or_credentials"));
  assert.deepEqual(buildOfflinePractice(win), bytes);
  assert.doesNotMatch(html, /\r|do_not_embed|unsafe-|(?:https?|file):\/\/|<a\b|回到私人牌桌/i);
  assert.match(html, /<h1>离线练习桌<\/h1>/);
  assert.equal(html.match(/<script\b/g).length, 1);
  assert.equal(html.match(/<style\b/g).length, 1);
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const digest = s => createHash("sha256").update(s).digest("base64");
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.deepEqual(csp.split("; "), [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'",
    "worker-src blob:", "img-src data:", "script-src 'sha256-" + digest(script) + "'",
    "style-src 'sha256-" + digest(css) + "'",
  ]);
  assert.ok(html.indexOf(csp) < html.indexOf("<style>"));
  assert.ok(!/\b(?:eval|Function|fetch|XMLHttpRequest|importScripts)\s*\(/.test(script));
  assert.doesNotMatch(html.replace(script, "").replace('href="data:,"', ""), /\s(?:src|href|onclick|style)=/);
});

test("缺少任一模块、未知载入、外链、重复入口与异常字节都中止构建", () => {
  for (const file of files) {
    const missing = new Map(sources);
    missing.delete(file);
    assert.throws(() => buildOfflinePractice(missing), /缺少离线练习原件/);
  }
  for (const [file, injected] of [
    ["web/table/practice.html", '<img src="bad.png">'],
    ["web/table/practice.html", '<script type="module" src="/practice.mjs"></script>'],
    ["web/table/practice.css", '@import "other.css";'],
    ["web/table/showdown.css", '@import "other.css";'],
    ["web/table/practice.css", 'div { background:url(x); }'],
    ["web/table/practice.mjs", 'import "/another.js";'],
    ["web/table/practice.mjs", 'window.open("/");'],
    ["web/table/practice.mjs", 'location.href = "/";'],
    ["web/table/practice.mjs", 'document.createElement("script");'],
    ["web/table/practice-worker.mjs", 'import("unexpected");'],
    ["web/table/practice-core.mjs", 'export { hidden };'],
    ["web/table/hand-guide.js", '</script><script>'],
    ["web/table/rank-guide.js", 'fetch("/other");'],
    ["web/table/wager-sizing.js", 'eval("bad")'],
    ["web/table/table-motion.js", 'fetch("not-allowed")'],
    ["web/table/table-foley.js", 'fetch("not-allowed")'],
    ["src/game/holdem.cjs", 'require("./playing-cards.cjs")'],
    ["src/game/zhajinhua.cjs", 'new Worker("other.js")'],
    ["src/game/playing-cards.cjs", 'importScripts("remote.js")'],
    ["src/shared/card-insight.js", 'fetch("unknown")'],
    ["src/shared/game-catalog.js", "\0"],
  ]) {
    const entries = new Map(sources);
    entries.set(file, Buffer.from(sources.get(file) + "\n" + injected));
    assert.throws(() => buildOfflinePractice(entries), /离线练习/, file);
  }
  assert.throws(() => buildOfflinePractice(new Map(sources).set(files[0], Buffer.from([255]))), /UTF-8/);
});

// 仅模拟页面的线程入口。运行的是生成文件真正内联的代码，
// 不打开用户页面、不发请求、不读取真实钱包或调用模型。
function open(game, broken = false) {
  const page = new EventTarget();
  const input = { addEventListener() {}, setAttribute() {} };
  let payload, worker, start;
  const released = [];
  const context = {
    window: page, document: { addEventListener() {}, getElementById: () => input, querySelector: () => input },
    clearTimeout() {}, URLSearchParams, location: { search: "?game=" + game },
    URL: {
      createObjectURL(blob) { payload = blob; return "blob:test"; },
      revokeObjectURL(url) { released.push(url); },
    },
    Blob,
    Worker: class extends EventTarget {
      constructor(url) {
        super();
        assert.equal(url, "blob:test");
        if (broken) throw new Error("模拟线程构造失败");
        worker = this;
      }
      postMessage(data) { start = structuredClone(data); }
      terminate() { this.terminated = true; }
    },
  };
  vm.runInNewContext(script, context, { contextCodeGeneration: { strings:false, wasm:false } });
  assert.equal(context.TokenGoldGames.length, 2);
  assert.equal(typeof context.TokenGoldWagerSizing.quote, "function");
  assert.equal(typeof context.TokenGoldHandGuide.made, "function");
  assert.equal(typeof context.TokenGoldRankGuide.createLesson, "function");
  return { page, worker, released, payload, start };
}

test("Blob 在成功、异常、离页和构造失败时仅回收一次", () => {
  for (const type of ["message", "error", "messageerror", "pagehide"]) {
    const { page, worker, released } = open("holdem");
    assert.deepEqual(released, []);
    (type === "pagehide" ? page : worker).dispatchEvent(new Event(type));
    assert.deepEqual(released, ["blob:test"]);
    worker.dispatchEvent(new Event("error"));
    page.dispatchEvent(new Event("pagehide"));
    assert.equal(worker.terminated, true);
    assert.deepEqual(released, ["blob:test"]);
  }
  assert.deepEqual(open("holdem", true).released, ["blob:test"]);
});

for (const game of ["holdem", "zhajinhua"]) {
  test("离线脚本实际产生的线程可发牌、决策、撤回、结算与同牌重打 " + game, async () => {
    const { start, payload } = open(game);
    assert.equal(start.config.game, game);
    assert.equal(payload.type, "text/javascript");
    let result;
    const context = { crypto: webcrypto, structuredClone, postMessage(data) { result = structuredClone(data); } };
    const code = await payload.text();
    vm.runInNewContext(code, context, { contextCodeGeneration: { strings:false, wasm:false } });
    function send(op, extra = {}) {
      context.onmessage({ data:{ version:result?.view.version ?? 0, op, ...extra } });
      assert.equal(result.ok, true, result.code);
      return result.view;
    }
    const first = send("start", start);
    assert.equal(first.hand.actor_player_id, "p0");
    assert.equal(first.hand.seats[1].hole_cards, null);
    const cards = send("move", { action:{ type:game === "holdem" ? "call" : "look" } }).hand.seats[0].hole_cards;
    assert.equal(cards.length, game === "holdem" ? 2 : 3);
    if (game === "zhajinhua") send("move", { action:{ type:"call" } });
    assert.ok(send("bot").history.length >= 2);
    assert.equal(send("undo").hand.actor_player_id, "p0");
    const finished = send("move", { action:{ type:"fold" } });
    assert.equal(finished.hand.status, "complete");
    assert.equal(finished.tally.hands, 1);
    const again = send("retry");
    assert.equal(again.tally.hands, 0);
    assert.deepEqual(again.hand.seats, first.hand.seats);
    if (game === "zhajinhua") assert.deepEqual(send("move", { action:{type:"look"} }).hand.seats[0].hole_cards, cards);
  });
}
