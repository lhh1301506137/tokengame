"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { TableWebHost } = require("../src/host/table-web-host.cjs");

async function fixture(t, options) {
  const host = new TableWebHost({ core: { dispatch() { throw new Error("静态页面不应调用核心"); } }, ...options });
  const origin = await host.start({ port: 0 });
  t.after(() => host.stop());
  async function get(route, type = "text/html") {
    const response = await fetch(origin + route, {
      headers: { "x-forwarded-host": "other.invalid:8443" }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    const text = await response.text();
    assert.equal(response.status, 200, route);
    const headers = response.headers;
    assert.equal(headers.get("content-type"), type + "; charset=utf-8", route);
    assert.equal(headers.get("cache-control"), "no-store", route);
    assert.equal(headers.get("x-frame-options"), "DENY", route);
    assert.equal(headers.get("x-content-type-options"), "nosniff", route);
    assert.equal(headers.get("referrer-policy"), "no-referrer", route);
    return { text, policy: headers.get("content-security-policy") };
  }
  return { host, get };
}

// srcdoc 同时受外层响应头和回放自身策略约束。直接从播放器成品取字节，
// 不能把服务器上相同的常量再抄一次来证明浏览器会放行。
async function replayPins(game) {
  const { replayDocument } = await import("../web/table/replay-theater.mjs");
  const hand = { board: [], omitted: 0, actions: [{ seat: 1, action: "fold" }],
    seats: [{ seat: 1, start: 200, end: 199, net: -1 }, { seat: 2, start: 200, end: 201, net: 1 }],
    opening: { dealer: 1, posted: game === "holdem"
      ? [{ seat: 1, paid: 1, kind: "small_blind" }, { seat: 2, paid: 2, kind: "big_blind" }]
      : [1, 2].map(seat => ({ seat, paid: 1, kind: "ante" })) } };
  const html = await replayDocument(hand, game);
  return ["script", "style"].map(tag => {
    const code = html.split("<" + tag + ">")[1].split("</" + tag + ">")[0];
    const pin = "'sha256-" + createHash("sha256").update(code).digest("base64") + "'";
    assert.ok(html.includes(tag + "-src " + pin));
    return " " + pin;
  });
}
let player;
test.before(async () => { player = await replayPins("holdem"); });

function expectPolicy({ policy }, connections, workers = "'none'") {
  assert.ok(policy);
  const [script, style] = workers === "'none'" ? player : ["", ""];
  assert.deepEqual(policy.split(";").map(value => value.trim()).sort(), [
    "default-src 'none'", "script-src 'self'" + script, "style-src 'self'" + style, "img-src 'self' data:",
    "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
    "worker-src " + workers, "connect-src " + connections,
  ].sort());
}

test("两款匿名回放的脚本与样式完全相同，主桌策略同时允许，练习页不增加任何内联许可", async t => {
  const { get } = await fixture(t);
  assert.deepEqual(await replayPins("zhajinhua"), player);
  const table = await get("/");
  for (const pin of player) assert.ok(table.policy.includes(pin));
  for (const path of ["/practice", "/practice.html", "/practice-worker.mjs"]) {
    const page = await get(path, path.endsWith(".mjs") ? "text/javascript" : "text/html");
    assert.doesNotMatch(page.policy, /sha256-|nonce-|unsafe-inline|unsafe-eval/);
  }
});

test("牌桌及其别名只连同源与页面实际使用的三种助手，配对参数不影响策略", async t => {
  const { get } = await fixture(t);
  const [home, index, primary, secondary] = await Promise.all([
    get("/"), get("/index.html?from=codex&agentPort=7800"),
    get("/agent-connection.mjs", "text/javascript"), get("/table.js", "text/javascript"), get("/table.css", "text/css"),
  ]);
  const a = "http://127.0.0.1:7810", b = "http://127.0.0.1:7811";
  assert.ok(primary.text.includes('const DEFAULT_ORIGIN = "' + a + '";'));
  assert.ok(secondary.text.includes('const SECOND_AGENT_ORIGIN = "' + b + '";'));
  const api = "http://127.0.0.1:7812";
  assert.ok(secondary.text.includes(api));
  assert.match(index.text, /<option value="api">/);
  for (const page of [home, index]) expectPolicy(page, "'self' " + a + " " + b + " " + api);
});

test("配置 HTTPS 分享地址仍使用同源策略，练习页和模块 Worker 禁止联网", async t => {
  const { get } = await fixture(t, { publicOrigin: "https://invite.invalid" });
  expectPolicy(await get("/?from=codex"), "'self' http://127.0.0.1:7810 http://127.0.0.1:7811 http://127.0.0.1:7812");
  for (const page of await Promise.all([get("/practice"), get("/practice.html"), get("/practice-worker.mjs", "text/javascript")])) {
    expectPolicy(page, "'none'", "'self'");
  }
});

test("测试副本只替换一至两个回环端口，错误配置不覆盖旧值也不影响练习页", async t => {
  const { host, get } = await fixture(t);
  host.setAgentPortsForTesting([41000]);
  expectPolicy(await get("/"), "'self' http://127.0.0.1:41000");
  host.setAgentPortsForTesting([41001, 41002]);
  for (const invalid of [null, [], [1], [65536], [1234.5], ["41000"], [41000, "*"], [41000, 41001, 41002]]) {
    assert.throws(() => host.setAgentPortsForTesting(invalid), TypeError);
  }
  expectPolicy(await get("/index.html"), "'self' http://127.0.0.1:41001 http://127.0.0.1:41002");
  expectPolicy(await get("/practice"), "'none'", "'self'");
});
