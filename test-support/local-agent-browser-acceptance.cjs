"use strict";

// 两个真实网页来源与本机确认页。只验证 Agent 控制面；没有宿主或模型调用。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { LocalAgent } = require("../src/agent/server.cjs");
const { loadPlaywright, describeMissing } = require("./playwright-resolve.cjs");

async function main() {
  const playwright = loadPlaywright();
  if (!playwright) throw new Error(describeMissing());
  const output = path.resolve(process.argv[2] ?? "artifacts/local-agent-browser");
  fs.mkdirSync(output, { recursive: true });
  const resultPath = path.join(output, "result.json");
  fs.rmSync(resultPath, { force: true });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-browser-"));
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 });
  const servers = [], checks = [], errors = [];
  const started = Date.now();
  let browser;
  const check = (name, value) => { assert.equal(value, true, name); checks.push(name); };
  async function site() {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><title>TokenGold Agent 测试网页</title><p>来源隔离测试</p>");
    });
    servers.push(server);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${server.address().port}`;
  }
  async function begin(page) {
    return page.evaluate(async (agentOrigin) => {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const base64url = (v) => btoa(String.fromCharCode(...v)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const verifier = base64url(bytes);
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      window.agentCall = async (route, body, auth) => {
        const response = await fetch(agentOrigin + route, { method: "POST",
          headers: { "content-type": "application/json", "x-tokengold-agent-protocol": "1",
            ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
      };
      const pair = await window.agentCall("/v1/pairings/begin", {
        schema: "tokengold.agent.pair.begin.v1", request_id: crypto.randomUUID(),
        code_challenge: challenge, challenge_method: "S256",
      });
      window.pair = pair.body;
      window.verifier = verifier;
      return { status: pair.status, approval_url: pair.body.approval_url, state: pair.body.state };
    }, agent.origin);
  }
  async function complete(page) {
    return page.evaluate(async () => {
      const result = await window.agentCall(`/v1/pairings/${window.pair.pairing_id}/complete`, {
        schema: "tokengold.agent.pair.complete.v1", request_id: crypto.randomUUID(), code_verifier: window.verifier,
      });
      if (result.status === 200) window.grant = `TokenGold ${result.body.grant_id}.${window.verifier}`;
      return { status: result.status, code: result.body.code };
    });
  }
  async function status(page) {
    return page.evaluate(() => window.agentCall("/v1/status", {
      schema: "tokengold.agent.status.request.v1", request_id: crypto.randomUUID(),
    }, window.grant));
  }
  try {
    await agent.start();
    browser = await playwright.chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 960, height: 720 } });
    context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
    const a = await context.newPage(), b = await context.newPage(), approval = await context.newPage();
    const originA = await site(), originB = await site();
    await a.goto(originA); await b.goto(originB);
    const pairA = await begin(a), pairB = await begin(b);
    check("两个网页经真实浏览器跨来源预检创建待批准配对",
      pairA.status === 200 && pairB.status === 200 && pairA.state === "pending_local_approval" && pairB.state === "pending_local_approval");
    check("未点击前完成配对仍被拒绝", (await complete(a)).code === "agent_pairing_pending");
    await approval.goto(pairA.approval_url);
    check("本机确认页展示准确网页来源", (await approval.locator("strong").textContent()) === originA);
    check("只打开确认页不会批准来源", !agent.device.approved(originA));
    await approval.screenshot({ path: path.join(output, "approval-desktop.png"), fullPage: true });
    await approval.setViewportSize({ width: 320, height: 640 });
    check("320px确认页无横向溢出", await approval.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await approval.screenshot({ path: path.join(output, "approval-mobile.png"), fullPage: true });
    await approval.getByRole("button", { name: "允许连接", exact: true }).click();
    await approval.getByRole("status").filter({ hasText: "已处理" }).waitFor();
    check("真实按钮点击保存来源批准", agent.device.approved(originA));
    check("批准的网页可以完成配对", (await complete(a)).status === 200);
    const state = await status(a);
    check("真实浏览器读取授权状态且不伪装模型就绪",
      state.status === 200 && state.body.gates.driver === false && state.body.gates.ai_test === false);
    check("另一来源不会继承批准", (await complete(b)).code === "agent_pairing_pending" && !agent.device.approved(originB));
    await approval.goto(pairB.approval_url);
    await approval.getByRole("button", { name: "拒绝", exact: true }).click();
    await approval.getByRole("status").filter({ hasText: "已处理" }).waitFor();
    check("拒绝按钮生效", (await complete(b)).code === "agent_pairing_rejected");
    await approval.goto(agent.origin);
    await approval.getByRole("button", { name: "关闭设备连接", exact: true }).click();
    await approval.getByRole("status").filter({ hasText: "已处理" }).waitFor();
    check("总开关撤销来源、grant和席位", !agent.device.value.enabled && agent.grants.size === 0 && agent.active === null);
    check("没有页面脚本错误", errors.length === 0);
    const result = { ok: true, checks, duration_ms: Date.now() - started, page_errors: errors,
      real_models: 0, scope: "两个本地HTTP网页来源；公网HTTPS与浏览器本地网络权限尚未验证" };
    fs.writeFileSync(resultPath, JSON.stringify(result, null, 2) + "\n");
    console.log(JSON.stringify(result));
  } finally {
    await browser?.close();
    await agent.stop();
    for (const server of servers) {
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
