"use strict";

const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const vm = require("node:vm");
const test = require("node:test");
const { LocalAgent } = require("../src/agent/server.cjs");

const SUCCESS = "已处理，可以关闭此页。";
const FAILURE = "操作失败，请重新打开本机确认页。";
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

// 执行产品生成的实际内联脚本；不启动 Agent、不创建状态文件或网络请求。
function pageFixture(fetchImpl, pairing = false) {
  const agent = new LocalAgent({ stateDirectory: path.join(os.tmpdir(), `tokengold-local-page-unused-${randomUUID()}`) });
  const id = pairing ? randomUUID() : undefined;
  if (id) agent.pairs.set(id, { origin: "https://synthetic.example" });
  let html, headers;
  agent.localPage({ headers: {} }, {
    writeHead(status, value) { assert.equal(status, 200); headers = value; },
    end(value) { html = value; },
  }, id);
  const scripts = [...html.matchAll(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.ok(headers["content-security-policy"].includes(`script-src 'nonce-${scripts[0][1]}'`));
  const elements = { approve: { disabled: false }, result: { textContent: "" } };
  if (pairing) elements.deny = { disabled: false };
  const buttons = [elements.approve, ...(pairing ? [elements.deny] : [])];
  const calls = [];
  vm.runInNewContext(scripts[0][2], {
    document: { querySelectorAll(selector) { assert.equal(selector, "button"); return buttons; },
      getElementById: key => elements[key] },
    fetch: async (route, options) => { calls.push({ route, options }); return fetchImpl(); },
  }, { timeout: 1000 });
  return { elements, buttons, calls, id, html, headers, decide: button => elements[button].onclick() };
}

test("授权和设备管理页均由本机提供样式，CSP 仅接受该样式的确切内容", () => {
  for (const pairing of [true, false]) {
    const { html, headers } = pageFixture(() => assert.fail("展示授权页无需发起操作"), pairing);
    const styles = [...html.matchAll(/<style>([\s\S]+?)<\/style>/g)];
    assert.equal(styles.length, 1);
    const digest = createHash("sha256").update(styles[0][1]).digest("base64");
    const directive = headers["content-security-policy"].split(";").map(value => value.trim()).filter(value => value.startsWith("style-src"));
    assert.deepEqual(directive, [`style-src 'sha256-${digest}'`]);
  }
});

test("本机确认页等待消费正文后才显示成功", async () => {
  const body = deferred();
  let reads = 0;
  const page = pageFixture(() => ({ ok: true, json() { reads += 1; return body.promise; } }));
  const pending = page.decide("approve");
  await new Promise(setImmediate);
  const whileWaiting = { reads, text: page.elements.result.textContent };
  body.resolve({ ok: true });
  await pending;
  assert.deepEqual(whileWaiting, { reads: 1, text: "" });
  assert.equal(reads, 1);
  assert.equal(page.elements.result.textContent, SUCCESS);
});

test("本机确认页必须同时取得 HTTP 成功和 ok:true 正文", async t => {
  const cases = [
    ["正常回执", true, { ok: true }, SUCCESS],
    ["HTTP 错误不能由正文冒充成功", false, { ok: true }, FAILURE],
    ["业务失败", true, { ok: false }, FAILURE],
    ["缺少确认", true, {}, FAILURE],
    ["null 回执", true, null, FAILURE],
    ["数组回执", true, [], FAILURE],
    ["字符串 true 不代表确认", true, { ok: "true" }, FAILURE],
  ];
  for (const [name, httpOk, receipt, expected] of cases) await t.test(name, async () => {
    let reads = 0;
    const page = pageFixture(() => ({ ok: httpOk, async json() { reads += 1; return receipt; } }));
    await page.decide("approve");
    assert.equal(reads, 1);
    assert.equal(page.elements.result.textContent, expected);
  });
});

test("正文读取失败不显示已处理，也不反射异常细节", async () => {
  const page = pageFixture(() => ({ ok: true, async json() { throw new SyntaxError("synthetic-private-receipt"); } }));
  await page.decide("approve");
  assert.equal(page.elements.result.textContent, FAILURE);
});

test("网络不可达保留固定提示", async () => {
  const page = pageFixture(() => { throw new Error("synthetic-private-network"); });
  await page.decide("approve");
  assert.equal(page.elements.result.textContent, "本机服务不可达。");
});

test("正常允许、拒绝及设备关闭保持单次原有 POST 协议", async t => {
  for (const decision of ["approve", "deny", "disable"]) await t.test(decision, async () => {
    const page = pageFixture(() => ({ ok: true, async json() { return { ok: true }; } }), decision !== "disable");
    await page.decide(decision === "deny" ? "deny" : "approve");
    assert.equal(page.calls.length, 1);
    const [{ route, options }] = page.calls;
    assert.equal(route, decision === "disable" ? "/v1/local/device/disable" : `/v1/local/pairings/${page.id}/decision`);
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(JSON.stringify(options.headers)), { "content-type": "application/json", "x-tokengold-agent-protocol": "1" });
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body).sort(), ["csrf_token", "decision"]);
    assert.equal(body.decision, decision);
    assert.match(body.csrf_token, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(page.buttons.every(button => button.disabled));
    assert.equal(page.elements.result.textContent, SUCCESS);
  });
});
