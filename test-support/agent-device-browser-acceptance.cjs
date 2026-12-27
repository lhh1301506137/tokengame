"use strict";

// 实际产品页面 + loopback Agent + 显式注入的假 driver。没有真实模型或宿主进程。
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LocalAgent } = require("../src/agent/server.cjs");
const { bindSession, requestTicket } = require("../plugins/tokengame/codex/bind-session.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright, describeMissing } = require("./playwright-resolve.cjs");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");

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
  const sourceName = "原型联调 <A>";
  const started = Date.now();
  const entered = deferred(), release = deferred();
  let slow = false, beta, browser, context, page, failure = null;
  const checks = [], pageErrors = [], consoleErrors = [], consoleWarnings = [], requests = [], cleanupErrors = [];
  let pageIdentity = null;
  const check = (name, ok) => { assert.equal(ok, true, name); checks.push(name); };
  const agent = new LocalAgent({ stateDirectory, port: 0 }, {
    fetchImpl: async () => { counts.table_fetch++; throw new Error("unexpected table fetch"); },
    runnerFactory: () => { counts.runner++; throw new Error("unexpected seat runner"); },
    driverFactory: Object.assign(({ sourceThreadId }) => {
      let ready = false;
      return {
        hostKind: "codex",
        sourceSessionTitle: () => sourceThreadId ? sourceName : null,
        async connect() { counts.connect++; ready = true; },
        status() { return { state: ready ? "ready" : "idle",
          runtime: { model: sourceThreadId ? "session-model" : "local-default", reasoning_effort: sourceThreadId ? "max" : "low" } }; },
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
    }, { supportsSessionBinding: true }),
  });
  const idle = () => page.waitForFunction(() => !document.querySelector("#agent-check").disabled,
    null, { timeout: 10_000 });
  const machine = () => page.evaluate(() => JSON.parse(window.render_game_to_text()));
  try {
    await agent.start();
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_WEB_HOST: "127.0.0.1",
      TOKENGAME_PUBLIC_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_COMMAND_ORIGIN: "",
      TOKENGAME_REMOTE_WAKE: "0" } });
    prepareAgentWebRoot(beta, agent, stateDirectory);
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
        requests.push({ agent: url.origin === agent.origin, table: url.origin === beta.publicOrigin, method: request.method(),
          path: url.pathname.replace(/[0-9a-f-]{36}/gi, ":id") });
      });
    });
    page = await context.newPage();
    await page.goto(beta.publicOrigin, { waitUntil: "networkidle" });
    check("新玩家可在首页连接、建房或加入", await page.locator("#entry-ai-connect").isVisible()
      && await page.locator("#create-form button").isEnabled() && await page.locator("#route-join").isVisible() && await page.locator("#join-form").isHidden()
      && await page.locator("#entry-ai-customize").isHidden() && await page.locator("#conn-state").isHidden());
    await page.screenshot({ path: path.join(output, "entry-new.png") });
    await page.click("#route-join");
    await page.locator("#join-player").fill("first_user");
    await page.locator("#nav-studio").click();
    check("首次浏览工作室无版本待办或本机请求", await page.locator("#studio-versions").isHidden()
      && requests.every(item => !item.agent));
    await page.locator("#nav-settings").click();
    const actualUrl = new URL(page.url());
    pageIdentity = { path: actualUrl.pathname, title: await page.title(),
      surface: (await machine()).ui.surface };
    check("实际页面身份确认为本次beta的设置页", actualUrl.origin === beta.publicOrigin
      && actualUrl.pathname === "/" && /TokenGold/.test(pageIdentity.title) && pageIdentity.surface === "settings");
    check("设置首屏提供连接，隐藏联调、诊断、私测及未入座提示", await page.locator("#connection-title").isVisible()
      && await page.locator("#agent-connect").isVisible() && await page.locator("#agent-instance").isHidden()
      && await page.locator("#agent-check").isHidden() && await page.locator("#agent-optional-test").isHidden()
      && await page.locator("#model-seat-connection").isHidden()
      && await page.locator("vite-error-overlay, nextjs-portal, #webpack-dev-server-client-overlay").count() === 0);
    check("未建房打开设置不联网到 Agent", requests.every((item) => !item.agent) && counts.connect === 0);
    check("新玩家能预览完整四步", await page.locator("#agent-progress").evaluate(n => n.max === 4 && n.value === 0)
      && await page.locator("#agent-step-ai").isVisible());
    await page.locator(".agent-support > summary").click();
    check("支持列表标明已支持、联调中与规划中，查看时没有本机请求", (await page.locator(".agent-support dl").innerText()).includes("Codex Desktop")
      && await page.getByText("自定义模型 API", { exact: true }).isVisible()
      && requests.every(item => !item.agent) && counts.test === 0);
    await page.setViewportSize({ width: 320, height: 640 });
    check("窄屏展开支持列表也能读完三种方式", await page.locator(".agent-support dt").count() === 3
      && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.locator(".agent-support > summary").click();
    await page.screenshot({ path: path.join(output, "settings-new.png") });
    await page.locator("#settings-appearance-tab").click();
    await page.locator("#nav-game").click();
    await page.locator("#entry-ai-connect").click();
    await page.locator("#agent-approval-link").waitFor();
    check("首页一次点击回到连接标签并发起一次配对", await page.locator("#settings-connection-tab").getAttribute("aria-selected") === "true"
      && requests.filter(item => item.path === "/v1/pairings/begin").length === 1 && counts.connect === 0);
    await page.locator("#nav-game").click(); await page.locator("#entry-ai-connect").click();
    check("配对待确认时从首页返回同一向导", await page.locator("#agent-approval-link").isVisible()
      && requests.filter(item => item.path === "/v1/pairings/begin").length === 1);
    check("本机检查通过后只完成第一步，等待玩家授权", await page.locator(".agent-steps > li").count() === 4
      && await page.locator("#agent-progress").evaluate((node) => node.max === 4 && node.value === 1)
      && await page.locator("#agent-step-origin").getAttribute("aria-current") === "step"
      && await page.locator("#agent-step-ai").getAttribute("data-state") === "pending"
      && (await page.locator("#agent-seat-status").textContent()).includes("尚未接入本席"));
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
    check("授权后自动识别 Codex，在 3/4 等待本人测试或直接入桌", await page.locator("#agent-progress").evaluate((node) => node.max === 4 && node.value === 3)
      && (await page.locator("#agent-step-driver small").innerText()) === "已连接 Codex"
      && (await page.locator("#agent-status-chip").innerText()).includes("AI 待验证")
      && await page.locator("#agent-step-ai").getAttribute("data-state") === "pending"
      && await page.locator("#agent-test-ai").isEnabled() && agent.active === null);
    check("载体与 AI 详情初次折叠", !(await page.locator("#agent-driver-details").evaluate(node => node.open))
      && !(await page.locator("#agent-ai-details").evaluate(node => node.open)));
    await page.locator("#agent-driver-details > summary").focus(); await page.keyboard.press("Enter");
    await page.locator("#agent-ai-details > summary").click();
    check("展开直连详情可见载体、独立会话及本机默认模型", await page.locator("#agent-detail-host").innerText() === "Codex"
      && await page.locator("#agent-detail-game-session").innerText() === "TokenGold 独立游戏会话"
      && await page.locator("#agent-detail-source").innerText() === "本机默认配置"
      && await page.locator("#agent-detail-model").innerText() === "local-default"
      && await page.locator("#agent-detail-effort").innerText() === "low");
    check("展开详情不产生模型回合，尚无耗时回执", counts.connect === 1 && counts.test === 0
      && await page.locator("#agent-detail-latency").innerText() === "尚无本次回复");
    await page.locator("#agent-to-game").click();
    check("默认搭档可直接入桌，保留已填昵称", (await page.locator("#entry-ai-status").innerText()) === "Codex 已连接 · 使用默认搭档"
      && await page.locator("#entry-ai-customize").isVisible() && await page.locator("#entry-ai-connect").isHidden()
      && await page.locator("#join-player").inputValue() === "first_user");
    await page.setViewportSize({ width: 320, height: 640 });
    check("窄屏首页能看到搭档和加入入口且无横向溢出", await page.locator("#entry-ai-customize").isVisible()
      && await page.locator("#join-form button").isVisible() && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1280, height: 820 });
    const requestsBeforeStudio = requests.filter(item => item.agent).length;
    await page.locator("#entry-ai-customize").click();
    check("自定义搭档仅打开工作室，不重复连接、不读取档案或私测", await page.locator("#studio-title").isVisible()
      && requests.filter(item => item.agent).length === requestsBeforeStudio && counts.connect === 1 && counts.test === 0);
    await page.locator("#nav-settings").click();
    await page.locator("#agent-test-ai").click(); await idle();
    check("设备收到本次 AI 回复后才到 4/4，本席仍未接入", await page.locator("#agent-progress").evaluate((node) => node.max === 4 && node.value === 4)
      && await page.locator("#agent-step-ai").getAttribute("data-state") === "pass"
      && await page.locator("#agent-to-game").evaluate(node => node.classList.contains("primary"))
      && (await page.locator("#agent-test-ai").innerText()).includes("再次测试")
      && (await machine()).agent_connection.ai_ready === false && agent.active === null);
    const text = await page.locator("#agent-private-result").textContent();
    check("私测后详情保持展开并采用本次回执", await page.locator("#agent-ai-details").evaluate(node => node.open)
      && await page.locator("#agent-detail-model-label").innerText() === "本次响应模型"
      && await page.locator("#agent-detail-model").innerText() === "fake_model"
      && await page.locator("#agent-detail-provider").innerText() === "fixture"
      && await page.locator("#agent-detail-latency").innerText() === "12 毫秒");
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
    await page.locator("#agent-advanced > summary").click();
    await page.locator("#agent-check").click(); await idle();
    check("只读检查核对同一回执，无需重复模型调用", counts.test === 1
      && (await machine()).agent_connection.device_ai_ready === true
      && (await page.locator("#agent-private-result").textContent()).includes(welcome));
    slow = true;
    await page.locator("#agent-test-ai").click(); await entered.promise;
    check("第二次私测中第四个勾立即撤下，前面三步仍有凭据", (await machine()).agent_connection.device_ai_ready === false
      && await page.locator("#agent-step-ai").getAttribute("data-state") === "active"
      && await page.locator("#agent-progress").evaluate(node => node.value === 3));
    await page.locator("#agent-cancel").click();
    release.resolve();
    await page.locator("#agent-check").click(); await idle();
    check("取消后迟到回执不能恢复绿色或正文", (await machine()).agent_connection.device_ai_ready === false
      && await page.locator("#agent-private-result").isHidden()
      && !(await page.locator("#agent-private-result").textContent()).includes(welcome) && counts.test === 2);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    check("pagehide清除内存状态，未触发额外模型", (await machine()).agent_connection.state === "not_loaded"
      && counts.test === 2);
    const beforeReload = requests.filter((item) => item.agent).length;
    await page.reload({ waitUntil: "networkidle" }); await page.locator("#nav-settings").click();
    check("刷新不自动恢复grant或宿主连接", requests.filter((item) => item.agent).length === beforeReload
      && (await machine()).agent_connection.state === "not_loaded");
    check("全流程没有建房、席位、诊断或公开写入", agent.active === null && counts.table_fetch === 0
      && counts.runner === 0 && counts.evaluate === 0
      && requests.filter(item => !item.agent && item.method === "POST")
        .every(item => item.table && item.path === "/api/player/read")
      && !requests.some((item) => ["/v1/seats/activate", "/v1/diagnostics/check"].includes(item.path)));
    check("普通网页标明本机默认模型来源", (await page.locator("#agent-model-source").innerText()).includes("默认配置"));
    const sourceId = crypto.randomUUID();
    const link = await bindSession(["--table", beta.publicOrigin], { CODEX_THREAD_ID: sourceId },
      (_, body) => requestTicket(new URL(agent.origin).port, body));
    const priorTests = counts.test, priorConnects = counts.connect;
    agent.device.approve(beta.publicOrigin);
    const fromChat = await context.newPage();
    await fromChat.goto(beta.publicOrigin, { waitUntil: "networkidle" });
    await fromChat.locator("#nav-settings").click();
    await fromChat.goto(link, { waitUntil: "networkidle" });
    check("在已打开的普通设置页粘贴会话链接也会切换入口", await fromChat.locator("#entry-ai-connect").isVisible()
      && (await fromChat.locator("#agent-model-source").textContent()).includes("跟随指定的 Codex 会话"));
    check("会话入口打开即清除票据，不触发连接或私测", !fromChat.url().includes("#")
      && counts.connect === priorConnects && counts.test === priorTests
      && !(await fromChat.locator("body").innerText()).includes(sourceId));
    await fromChat.locator("#entry-ai-connect").click();
    await fromChat.waitForFunction(() => document.querySelector("#agent-model-source").textContent.includes("session-model / max"));
    check("会话入口显示已跟随的模型与强度，单次显式连接", (await fromChat.locator("#agent-model-source").innerText()).includes("跟随指定的 Codex 会话")
      && counts.connect === priorConnects + 1 && counts.test === priorTests && await fromChat.locator("#agent-instance").isDisabled());
    await fromChat.locator("#agent-driver-details > summary").click();
    check("绑定来源显示 Codex 标题，按纯文本呈现且独立于游戏会话", await fromChat.locator("#agent-detail-source").innerText() === sourceName
      && await fromChat.locator("#agent-detail-source > *").count() === 0
      && await fromChat.locator("#agent-detail-game-session").innerText() === "TokenGold 独立游戏会话"
      && !(await fromChat.evaluate(() => window.render_game_to_text())).includes(sourceName)
      && !(await fromChat.locator("#timeline").textContent()).includes(sourceName) && counts.test === priorTests);
    await fromChat.reload({ waitUntil: "networkidle" });
    check("刷新保留设置入口，重连仍需显式操作", await fromChat.locator("#connection-panel").isVisible()
      && await fromChat.locator("#agent-connect").isVisible() && counts.connect === priorConnects + 1);
    await fromChat.locator("#agent-connect").click();
    await fromChat.waitForFunction(() => document.body.innerText.includes("链接已失效"));
    check("已用链接刷新后给出回原会话提示，保留默认入口的独立性", counts.connect === priorConnects + 1 && counts.test === priorTests);
    check("链接过期后清除来源会话标题", !(await fromChat.locator("#agent-detail-source").textContent()).includes(sourceName));
    await fromChat.close();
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
