"use strict";

// 实际产品页面 + loopback Agent + 显式注入的假 driver。没有真实模型或宿主进程。
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LocalAgent } = require("../src/agent/server.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright, describeMissing } = require("./playwright-resolve.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function main(outputDirectory = process.argv[2]
  ?? path.join(os.tmpdir(), `tokengold-agent-device-evidence-${Date.now()}`)) {
  const playwright = loadPlaywright();
  if (!playwright) throw new Error(describeMissing());
  const output = path.resolve(outputDirectory);
  const repository = path.resolve(__dirname, "..");
  const relative = path.relative(repository, output);
  if (!relative || (!relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) {
    throw new Error("浏览器证据目录必须位于仓库外");
  }
  fs.mkdirSync(output, { recursive: true });
  const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-device-browser-"));
  const counts = { connect: 0, test: 0, evaluate: 0, runner: 0, table_fetch: 0, close: 0 };
  const welcome = "我准备好了！让我们开始战斗吧";
  const started = Date.now();
  const entered = deferred(), release = deferred();
  let slow = false, beta, browser, context, page, failure = null;
  const checks = [], pageErrors = [], consoleErrors = [], consoleWarnings = [], requests = [], cleanupErrors = [];
  let pageIdentity = null;
  const check = (name, ok) => { assert.equal(ok, true, name); checks.push(name); };
  const agent = new LocalAgent({ stateDirectory, port: 7810 }, {
    fetchImpl: async () => { counts.table_fetch++; throw new Error("unexpected table fetch"); },
    runnerFactory: () => { counts.runner++; throw new Error("unexpected seat runner"); },
    driverFactory: () => {
      let ready = false;
      return {
        async connect() { counts.connect++; ready = true; },
        status() { return { state: ready ? "ready" : "idle" }; },
        async evaluate() { counts.evaluate++; throw new Error("unexpected table evaluation"); },
        async testAiResponse() {
          counts.test++;
          if (slow) { entered.resolve(); await release.promise; }
          return { schema: "tokengold.driver.private-test.v1", test_id: crypto.randomUUID(),
            status: "completed", visibility: "private", text: welcome, response_elapsed_ms: 12,
            runtime: { host: "fake_driver", model: "fake_model", model_provider: "fixture",
              reasoning_effort: "unknown", source: "deterministic_browser_fixture" } };
        },
        async close() { counts.close++; ready = false; return { cleanup_ok: true }; },
      };
    },
  });
  const idle = () => page.waitForFunction(() => !document.querySelector("#agent-check").disabled,
    null, { timeout: 10_000 });
  const machine = () => page.evaluate(() => JSON.parse(window.render_game_to_text()));
  try {
    await agent.start();
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_WEB_HOST: "127.0.0.1",
      TOKENGAME_PUBLIC_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_COMMAND_ORIGIN: "",
      TOKENGAME_REMOTE_WAKE: "0" } });
    browser = await playwright.chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    await context.tracing.start({ screenshots: true, snapshots: true });
    context.on("page", (opened) => {
      opened.on("pageerror", (err) => pageErrors.push(err.message));
      opened.on("console", (event) => {
        if (event.type() === "error") consoleErrors.push(event.text().slice(0, 300));
        if (event.type() === "warning") consoleWarnings.push(event.text().slice(0, 300));
      });
      opened.on("request", (request) => {
        const url = new URL(request.url());
        requests.push({ agent: url.origin === agent.origin, method: request.method(),
          path: url.pathname.replace(/[0-9a-f-]{36}/gi, ":id") });
      });
    });
    page = await context.newPage();
    await page.goto(beta.publicOrigin, { waitUntil: "networkidle" });
    await page.locator("#nav-settings").click();
    const actualUrl = new URL(page.url());
    pageIdentity = { path: actualUrl.pathname, title: await page.title(),
      surface: (await machine()).ui.surface };
    check("实际页面身份确认为本次beta的设置页", actualUrl.origin === beta.publicOrigin
      && actualUrl.pathname === "/" && /TokenGold/.test(pageIdentity.title) && pageIdentity.surface === "settings");
    check("设置首屏非空且没有框架错误覆盖层", await page.locator("#connection-title").isVisible()
      && (await page.locator("#config-main").innerText()).trim().length > 100
      && await page.locator("vite-error-overlay, nextjs-portal, #webpack-dev-server-client-overlay").count() === 0);
    check("未建房打开设置不联网到 Agent", requests.every((item) => !item.agent) && counts.connect === 0);
    await page.locator("#agent-check").click(); await idle();
    check("检查只发现本机，不启动宿主", counts.connect === 0 && counts.test === 0
      && (await machine()).agent_connection.reachable === true);
    check("设备向导恰好4步，本席状态单列", await page.locator(".agent-steps li").count() === 4
      && await page.locator("#agent-progress").evaluate((node) => node.max === 4 && node.value === 1)
      && (await page.locator("#agent-seat-status").textContent()).includes("尚未接入本席"));
    await page.locator("#agent-connect").click();
    await page.locator("#agent-approval").waitFor({ state: "visible" });
    const popupPromise = context.waitForEvent("page");
    await page.locator("#agent-approval-link").click();
    const approval = await popupPromise;
    await approval.waitForLoadState("domcontentloaded");
    check("本机批准页明确显示新增档案权限且不宣称牌桌已生效", await approval.getByText(
      "允许后，这个网页也可以读取、保存和恢复本机 AI 基础档案（昵称、头像文字、人格与游戏偏好）。保存档案不会自动发送到牌桌，也不会调用模型。", { exact: true }).isVisible());
    await approval.screenshot({ path: path.join(output, "profile-permission.png"), fullPage: true });
    check("来源批准前不启动宿主", counts.connect === 0 && counts.test === 0);
    await approval.getByRole("button", { name: "允许连接", exact: true }).click();
    await idle();
    check("首次来源批准后显式准备设备连接", counts.connect === 1 && counts.test === 0
      && (await machine()).agent_connection.device_driver_ready === true);
    check("未入席即可达3/4并开放私测", await page.locator("#agent-progress").evaluate((node) => node.value === 3)
      && await page.locator("#agent-test-ai").isEnabled() && agent.active === null);
    await page.locator("#agent-connect").click(); await idle();
    check("同grant连接幂等，不创建第二驱动", counts.connect === 1 && counts.test === 0);
    await page.locator("#agent-test-ai").click(); await idle();
    check("设备私测完成4/4，本席仍未接入", await page.locator("#agent-progress").evaluate((node) => node.value === 4)
      && (await machine()).agent_connection.ai_ready === false && agent.active === null);
    const text = await page.locator("#agent-feedback").textContent();
    check("本人设置显示回执、模型来源与耗时及额度边界", text.includes(welcome) && text.includes("fake_model")
      && text.includes("12 毫秒") && text.includes("宿主额度") && text.includes("不等于实战验收"));
    check("私测只执行一次且无牌桌上下文", counts.test === 1 && counts.evaluate === 0
      && counts.runner === 0 && counts.table_fetch === 0);
    const view = (await machine()).agent_connection;
    check("机器视图不泄漏设备控制ID与秘密", !/connection_id|test_id|grant|verifier|activation_id|thread|token/.test(JSON.stringify(view)));
    check("欢迎语未进入牌桌时间线", !(await page.locator("#timeline").textContent()).includes(welcome));
    const observer = await browser.newContext();
    try {
      const other = await observer.newPage(); await other.goto(beta.publicOrigin, { waitUntil: "networkidle" });
      await other.locator("#nav-settings").click();
      check("另一个浏览器上下文看不到本人私测", !(await other.locator("body").textContent()).includes(welcome));
    } finally { await observer.close(); }
    const count = requests.filter((item) => item.agent).length;
    await page.locator("#nav-game").click(); await page.locator("#nav-studio").click();
    await page.locator("#nav-settings").click();
    check("切设置与工作面不发起连接或模型", requests.filter((item) => item.agent).length === count && counts.test === 1);
    await page.screenshot({ path: path.join(output, "device-private-desktop.png"), fullPage: true });
    await page.screenshot({ path: path.join(output, "device-private-viewport.png") });
    await page.setViewportSize({ width: 320, height: 640 });
    check("320像素窄屏无横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(output, "device-private-mobile.png"), fullPage: true });
    await page.locator("#agent-check").click(); await idle();
    check("只读检查核对同一回执，无需重复模型调用", counts.test === 1
      && (await machine()).agent_connection.device_ai_ready === true
      && (await page.locator("#agent-feedback").textContent()).includes(welcome));
    slow = true;
    await page.locator("#agent-test-ai").click(); await entered.promise;
    check("第二次私测进行中旧绿色立即消失", (await machine()).agent_connection.device_ai_ready === false);
    await page.locator("#agent-cancel").click();
    release.resolve();
    await page.locator("#agent-check").click(); await idle();
    check("取消后迟到回执不能恢复绿色或正文", (await machine()).agent_connection.device_ai_ready === false
      && !(await page.locator("#agent-feedback").textContent()).includes(welcome) && counts.test === 2);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    check("pagehide清除内存状态，未触发额外模型", (await machine()).agent_connection.state === "not_loaded"
      && counts.test === 2);
    const beforeReload = requests.filter((item) => item.agent).length;
    await page.reload({ waitUntil: "networkidle" }); await page.locator("#nav-settings").click();
    check("刷新不自动恢复grant或宿主连接", requests.filter((item) => item.agent).length === beforeReload
      && (await machine()).agent_connection.state === "not_loaded");
    check("全流程没有建房、席位、诊断或公开写入", agent.active === null && counts.table_fetch === 0
      && counts.runner === 0 && counts.evaluate === 0
      && !requests.some((item) => !item.agent && item.method === "POST")
      && !requests.some((item) => ["/v1/seats/activate", "/v1/diagnostics/check"].includes(item.path)));
    check("无脚本异常，控制台仅包含预期授权等待", pageErrors.length === 0
      && consoleErrors.every((value) => value.includes("409 (Conflict)")));
    check("无未解释的浏览器warning", consoleWarnings.length === 0);
  } catch (err) {
    failure = { message: err.message, stack: err.stack };
    if (page && !page.isClosed()) {
      try { await page.screenshot({ path: path.join(output, "failure.png"), fullPage: true }); }
      catch { /* 保留首个失败。 */ }
    }
  } finally {
    release.resolve();
    for (const [name, operation] of [
      ["trace", () => context?.tracing.stop({ path: path.join(output, "trace.zip") })],
      ["browser", () => browser?.close()], ["beta", () => beta?.close({ reason: "normal_close" })],
      ["agent", () => agent.stop()],
      ["temporary_state", () => {
        const resolved = path.resolve(stateDirectory);
        if (path.dirname(resolved) !== path.resolve(os.tmpdir())
          || !path.basename(resolved).startsWith("tokengold-device-browser-")) throw new Error("cleanup_scope");
        fs.rmSync(resolved, { recursive: true, force: true });
      }],
    ]) { try { await operation(); } catch { cleanupErrors.push(name); } }
    const result = { ok: failure === null && cleanupErrors.length === 0, checks, failure,
      page_errors: pageErrors, console_errors: consoleErrors, cleanup_errors: cleanupErrors,
      console_warnings: consoleWarnings, page_identity: pageIdentity,
      counts, duration_ms: Date.now() - started, node: process.version, real_models: 0,
      scope: "实际设置页+真实本机Agent+假driver；未建房设备连接/私測；不证明真实Codex、实战或公网LNA" };
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n");
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  }
}

if (require.main === module) main().catch((error) => { console.error(error.stack ?? error); process.exitCode = 1; });
module.exports = { main };
