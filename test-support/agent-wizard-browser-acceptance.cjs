"use strict";

// 设置页本机 Agent 向导的真实浏览器验收。只验证来源配对、状态呈现和降级边界，
// 不激活席位、不启动宿主、不调用模型。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LocalAgent } = require("../src/agent/server.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright, describeMissing } = require("./playwright-resolve.cjs");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");

async function main(outputDirectory = process.argv[2] ?? path.join(os.tmpdir(), `tokengold-agent-wizard-evidence-${Date.now()}`)) {
  const playwright = loadPlaywright();
  if (!playwright) throw new Error(describeMissing());
  const output = path.resolve(outputDirectory);
  fs.mkdirSync(output, { recursive: true });
  const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-wizard-"));
  const agent = new LocalAgent({ stateDirectory, port: 0 });
  let beta;
  let browser;
  let page;
  const started = Date.now();
  const pageErrors = [];
  const requestPaths = [];
  const responseErrors = [];
  let failure = null;
  const cleanupErrors = [];
  const checks = [];
  const check = (name, value) => {
    assert.equal(value, true, name);
    checks.push(name);
  };
  try {
    await agent.start();
    beta = await startBeta({
      env: {
        TOKENGAME_WEB_PORT: "0",
        TOKENGAME_WEB_HOST: "127.0.0.1",
        TOKENGAME_PUBLIC_ORIGIN: "",
        TOKENGAME_MODEL_ADAPTER: "",
        TOKENGAME_COMMAND_ORIGIN: "",
        TOKENGAME_REMOTE_WAKE: "0",
      },
    });
    prepareAgentWebRoot(beta, agent, stateDirectory);
    browser = await playwright.chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    context.on("page", (popup) => {
      popup.on("pageerror", (error) => pageErrors.push(error.message));
      popup.on("request", (request) => {
        const url = new URL(request.url());
        // 不记录 pairing id、grant、verifier、cookie 或请求体。
        requestPaths.push({ origin: url.origin, path: url.pathname.replace(/[0-9a-f-]{36}/g, ":id"),
          method: request.method() });
      });
      popup.on("console", (message) => {
        if (message.type() === "error") responseErrors.push(message.text().slice(0, 300));
      });
    });
    page = await context.newPage();
    await page.goto(beta.publicOrigin, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "设置", exact: true }).click();
    check("打开设置不访问 Agent 或加载向导模块",
      !requestPaths.some((item) => item.origin === agent.origin || item.path === "/agent-connection.mjs"));
    await page.locator("#agent-advanced > summary").click();
    await page.getByRole("button", { name: "检查连接", exact: true }).click();
    await page.waitForFunction(() => {
      const state = JSON.parse(window.render_game_to_text()).agent_connection;
      return state.state !== "not_loaded" && !state.busy;
    }, null, { timeout: 8_000 });
    check("Agent 检查结果为本机可达", (await page.locator("#agent-status-chip").textContent()) === "本机可达");
    check("设置页显式检查发现本机 Agent", await page.locator("#agent-progress").evaluate((node) => node.value === 1));
    check("检查连接未开启真实 AI 测试", await page.locator("#agent-test-ai").isDisabled());
    check("设置页没有横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await page.getByRole("button", { name: "连接我的 AI", exact: true }).click();
    await page.locator("#agent-approval").waitFor({ state: "visible" });
    const approvalUrl = await page.locator("#agent-approval-link").getAttribute("href");
    assert.equal(new URL(approvalUrl).origin, agent.origin);
    assert.match(new URL(approvalUrl).pathname, /^\/pair\/[0-9a-f-]{36}$/);
    const popupPromise = context.waitForEvent("page");
    await page.locator("#agent-approval-link").click();
    const approval = await popupPromise;
    await approval.waitForLoadState("domcontentloaded");
    check("本机确认页显示当前网页来源", (await approval.locator("strong").textContent()) === beta.publicOrigin);
    check("只打开确认页不会批准", !agent.device.approved(beta.publicOrigin) && agent.grants.size === 0);
    await approval.getByRole("button", { name: "允许连接", exact: true }).click();
    await page.locator("#agent-status-chip").filter({ hasText: "网页已授权" }).waitFor({ timeout: 10_000 });
    check("批准后向导只完成本机与网页两步", await page.locator("#agent-progress").evaluate((node) => node.value === 2));
    const pendingSteps = await page.locator(".agent-steps li[data-state='pending'] small").allTextContents();
    check("未配置载体时第三步说明原因，第四步等待响应测试", pendingSteps.length === 2
      && pendingSteps[0] === "本机助手尚未配置设备载体" && pendingSteps[1] === "等待你发起响应测试"
      && await page.locator("#agent-step-ai").getAttribute("data-state") === "pending"
      && (await page.locator("#agent-seat-status").textContent()).includes("不计入设备进度"));
    check("未发生模型调用入口开放", await page.locator("#agent-test-ai").isDisabled());
    const machine = await page.evaluate(() => JSON.parse(window.render_game_to_text()).agent_connection);
    check("机器视图只暴露净化后的 Agent 状态", machine.approved === true && machine.ai_ready === false
      && machine.device_driver_ready === false && machine.device_ai_ready === false
      && !/grant|verifier|activation_id|connection_id|test_id|approvalUrl|thread|token/.test(JSON.stringify(machine)));
    check("授权信息不进入网页持久存储", await page.evaluate(() =>
      !/grant|verifier|TokenGold |approval_url|pairing_id/.test(JSON.stringify({ ...localStorage, ...sessionStorage }))));
    const beforeNavigation = requestPaths.filter((item) => item.origin === agent.origin).length;
    await page.locator("#nav-studio").click();
    await page.locator("#nav-game").click();
    await page.locator("#nav-settings").click();
    check("切页复用同一授权且不增加 Agent 请求",
      beforeNavigation === requestPaths.filter((item) => item.origin === agent.origin).length);
    await page.screenshot({ path: path.join(output, "settings-agent-desktop.png"), fullPage: true });

    await page.locator("#settings-appearance-tab").click();
    await page.selectOption("#appearance-theme", "dark");
    await page.locator("#settings-connection-tab").click();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.screenshot({ path: path.join(output, "settings-agent-mobile-dark.png"), fullPage: true });
    check("深色窄屏向导无横向溢出", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await approval.close();
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#nav-settings").click();
    check("刷新不自动恢复内存 grant", (await page.evaluate(() =>
      JSON.parse(window.render_game_to_text()).agent_connection.state)) === "not_loaded");
    await page.locator("#agent-connect").click();
    await page.waitForFunction(() => !document.querySelector("#agent-connect").disabled);
    check("已批准来源可点击重连而不重复弹本机确认",
      (await page.locator("#agent-status-chip").textContent()) === "网页已授权"
      && await page.locator("#agent-approval").isHidden());

    await page.getByRole("button", { name: "断开本网页授权", exact: true }).click();
    await page.locator("#agent-status-chip").filter({ hasText: "已断开" }).waitFor();
    check("断开后向导回到未授权", await page.locator("#agent-progress").evaluate((node) => node.value === 0));
    check("来源撤销清除该来源所有 grant", !agent.device.approved(beta.publicOrigin) && agent.grants.size === 0);
    check("没有席位激活或牌桌写入请求", agent.active === null
      && !requestPaths.some((item) => item.method === "POST" && item.origin === beta.publicOrigin)
      && !requestPaths.some((item) => item.path === "/v1/seats/activate"));
    for (const mode of ["cancel", "timeout", "pagehide"]) {
      const slowContext = await browser.newContext();
      let releaseModule, sawModule;
      const moduleRequested = new Promise((resolve) => { sawModule = resolve; });
      const moduleGate = new Promise((resolve) => { releaseModule = resolve; });
      let localCalls = 0;
      await slowContext.route("**/agent-connection.mjs", async (route) => {
        sawModule();
        await moduleGate;
        await route.fulfill({ status: 200, contentType: "text/javascript",
          body: fs.readFileSync(path.join(beta.host.webRoot, "agent-connection.mjs"), "utf8") });
      });
      const slowPage = await slowContext.newPage();
      slowPage.on("pageerror", (error) => pageErrors.push(error.message));
      slowPage.on("request", (request) => { if (request.url().startsWith(agent.origin + "/")) localCalls++; });
      try {
        await slowPage.goto(beta.publicOrigin);
        await slowPage.locator("#nav-settings").click();
        await slowPage.locator("#agent-advanced > summary").click();
        await slowPage.locator("#agent-check").click();
        await moduleRequested;
        check(`${mode}：组件加载期间可见等待与取消入口`,
          (await slowPage.locator("#agent-status-chip").textContent()) === "加载连接组件"
          && await slowPage.locator("#agent-cancel").isVisible());
        if (mode === "cancel") await slowPage.locator("#agent-cancel").click();
        else if (mode === "pagehide") {
          // 确定性触发页面生命周期，不把本例当成浏览器真实BFCache资格验证。
          await slowPage.evaluate(() => window.dispatchEvent(new Event("pagehide")));
        } else await slowPage.waitForFunction(() => !document.querySelector("#agent-check").disabled,
          null, { timeout: 8_000 });
        releaseModule();
        await slowPage.evaluate(() => import("/agent-connection.mjs"));
        const state = await slowPage.evaluate(() => JSON.parse(window.render_game_to_text()).agent_connection);
        check(`${mode}：迟到模块不自动联网或创建连接`,
          localCalls === 0 && state.state === (mode === "timeout" ? "error" : "not_loaded")
          && !state.busy);
        await slowPage.locator("#agent-check").click();
        await slowPage.waitForFunction(() => !document.querySelector("#agent-check").disabled);
        check(`${mode}：用户再次检查可恢复`,
          (await slowPage.locator("#agent-status-chip").textContent()) === "本机可达" && localCalls === 1);
      } finally {
        releaseModule();
        await slowContext.close();
      }
    }
    const normalConsoleErrors = [...responseErrors];
    await page.locator("#agent-connect").click();
    await page.locator("#agent-approval").waitFor({ state: "visible" });
    const deniedPopupPromise = context.waitForEvent("page");
    await page.locator("#agent-approval-link").click();
    const deniedPopup = await deniedPopupPromise;
    await deniedPopup.getByRole("button", { name: "拒绝", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector("#agent-connect").disabled);
    check("拒绝授权呈现可重试错误且没有 grant",
      await page.locator("#agent-step-origin").getAttribute("data-state") === "error" &&
      (await page.locator("#agent-status-chip").textContent()) === "连接未完成" && agent.grants.size === 0
      && await page.locator("#agent-error").isVisible());
    await deniedPopup.close();
    await agent.stop();
    await page.locator("#agent-advanced > summary").click();
    await page.locator("#agent-check").click();
    await page.waitForFunction(() => !document.querySelector("#agent-check").disabled);
    check("Agent 未运行时显示失败与高级回退",
      (await page.locator("#agent-error").textContent()).includes("未能连接本机助手")
      && await page.locator("#agent-step-local").getAttribute("data-state") === "error"
      && await page.locator("#model-connection-panel").isVisible());
    await page.screenshot({ path: path.join(output, "settings-agent-unavailable.png"), fullPage: true });
    // 等待本机批准时 /complete 按协议返回409；浏览器会将该HTTP状态写入console。
    // 保留原始错误计数，不把这个明确的等待态归为脚本异常。
    check("除待批准409外正常流程无控制台错误，全部页面无脚本异常",
      normalConsoleErrors.filter((text) => !text.includes("status of 409 (Conflict)")).length === 0
      && pageErrors.length === 0);
  } catch (error) {
    failure = { message: error.message, stack: error.stack };
    if (page && !page.isClosed()) {
      try {
        await page.screenshot({ path: path.join(output, "failure.png"), fullPage: true });
        failure.ui = await page.evaluate(() => JSON.parse(window.render_game_to_text()).agent_connection);
      } catch { /* 保留原始失败；截图失败不覆盖它。 */ }
    }
  } finally {
    for (const [name, operation] of [
      ["browser", () => browser?.close()],
      ["beta", () => beta?.close({ reason: "normal_close" })],
      ["agent", () => agent.stop()],
      ["temporary_state", () => {
        const resolved = path.resolve(stateDirectory);
        if (path.dirname(resolved) !== path.resolve(os.tmpdir())
          || !path.basename(resolved).startsWith("tokengold-agent-wizard-")) throw new Error("cleanup_scope");
        fs.rmSync(resolved, { recursive: true, force: true });
      }],
    ]) {
      try { await operation(); } catch { cleanupErrors.push(name); }
    }
    const result = { ok: failure === null && cleanupErrors.length === 0, checks, failure,
      page_errors: pageErrors, console_errors: responseErrors, cleanup_errors: cleanupErrors,
      duration_ms: Date.now() - started, node: process.version, real_models: 0,
      scope: "实际设置页+临时Agent；本地HTTP。拒绝与不可达场景预期出现网络错误；公网HTTPS/LNA、宿主driver及席位自动激活不在验证范围" };
    fs.writeFileSync(path.join(output, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  }
}

if (require.main === module) main().catch((error) => {
  console.error(error.stack ?? error);
  process.exitCode = 1;
});

module.exports = { main };
