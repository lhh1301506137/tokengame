"use strict";
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict"), { randomUUID } = require("node:crypto");
const { loadPlaywright, describeMissing } = require("./playwright-resolve.cjs");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { launchEnvironment, MULTI_HOST_SCHEMA } = require("../src/agent/launch-config.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const B_TEXT = "合成回复：筹码还没动，气势已经拉满。", A_TEXT = "A助手的合成公开发言";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(predicate) { const begin = performance.now(); while (!await predicate()) { if (performance.now() - begin > 15000) throw Error("condition_timeout"); await sleep(25); } }
async function run(directory) {
  const output = path.resolve(directory), artifactRoot = path.resolve(__dirname, "../artifacts");
  const relative = path.relative(artifactRoot, output);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Error("new_artifact_directory_required");
  const playwright = loadPlaywright(); if (!playwright) throw Error(describeMissing());
  fs.mkdirSync(output);
  const result = { ok: false, checks: [], page_errors: [], console_errors: [], http_errors: [], real_model_calls: 0, cost_usd: 0,
    scope: "实际双Agent与双页面，A为假driver，B为正式Claude工厂加实际本地假CLI；不含真实Claude或Codex模型" };
  const check = (name, passed) => { assert.equal(passed, true, name); result.checks.push(name); };
  const began = performance.now(); let beta, browser, agentA, agentB;
  let aCalls = 0;
  try {
    const base = path.join(path.dirname(output), "native-1"), bCwd = path.join(output, "B-game"); fs.mkdirSync(bCwd);
    const bState = path.join(output, "B-state");
    const bEnv = launchEnvironment({ schema: MULTI_HOST_SCHEMA, host: "claude_code", enable_driver: true,
      executable: path.join(base, "synthetic claude.exe"), cwd: bCwd, managed_package: path.join(base, "host"),
      instance: { port: 7811, state_directory: bState } },
    Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]])));
    bEnv.TG_CLAUDE_FIXTURE = "normal";
    agentA = new LocalAgent({ stateDirectory: path.join(output, "A-state"), port: 0 }, { driverFactory: () => {
      let ready = false;
      return { hostKind: "codex", async connect() { ready = true; }, status() { return { state: ready ? "ready" : "idle" }; },
        async evaluate() { aCalls++; return { output: { kind: "public_speech", text: A_TEXT } }; },
        async testAiResponse() { return { schema: "tokengold.driver.private-test.v1", test_id: randomUUID(), status: "completed",
          visibility: "private", text: "A的合成私测", response_elapsed_ms: 1,
          runtime: { host: "fake_codex_driver", model: "synthetic", model_provider: "fixture", reasoning_effort: "unknown", source: "browser_fixture" } }; },
        async close() { ready = false; return { cleanup_ok: true }; } };
    } });
    agentB = new LocalAgent({ stateDirectory: bState, port: 0 }, { driverFactory: configuredDriverFactory(bEnv, bCwd) });
    await agentA.start(); await agentB.start();
    check("两个Agent端口和状态目录不同", agentA.origin !== agentB.origin && agentA.device !== agentB.device);
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_PUBLIC_ORIGIN: "",
      TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_REMOTE_WAKE: "0" } });
    prepareAgentWebRoot(beta, agentA, output);
    const sourceFile = path.join(beta.host.webRoot, "table.js"), source = fs.readFileSync(sourceFile, "utf8");
    const needle = 'const SECOND_AGENT_ORIGIN = "http://127.0.0.1:7811";';
    assert.equal(source.split(needle).length, 2);
    fs.writeFileSync(sourceFile, source.replace(needle, `const SECOND_AGENT_ORIGIN = ${JSON.stringify(agentB.origin)};`));
    beta.host.setAgentPortsForTesting([agentA, agentB].map(a => Number(new URL(a.origin).port)));
    result.endpoint_adaptation = "仅测试副本将默认和第二助手改到本次随机回环端口；产品仍7810/7811";
    browser = await playwright.chromium.launch({ headless: true });
    const contexts = await Promise.all([browser.newContext({ viewport: { width: 1280, height: 900 } }), browser.newContext({ viewport: { width: 1280, height: 900 } })]);
    const pages = await Promise.all(contexts.map(context => context.newPage())), [a, b] = pages;
    const requests = [];
    for (const [index, page] of pages.entries()) {
      page.on("pageerror", error => result.page_errors.push(error.message));
      page.on("console", event => { if (event.type() === "error") result.console_errors.push(event.text()); });
      page.on("response", response => { if (response.status() >= 400) { const url = new URL(response.url());
        result.http_errors.push({ origin: url.origin, path: url.pathname.replace(/[0-9a-f-]{36}/gi, ":id"), status: response.status() }); } });
      page.on("request", request => { const url = new URL(request.url()); requests.push({ page: index, origin: url.origin, path: url.pathname }); });
      await page.goto(beta.publicOrigin, { waitUntil: "networkidle" }); await page.locator("#nav-settings").click();
      await page.locator("#agent-advanced > summary").click();
    }
    check("多宿主页面不沿用Codex专属就绪文案", !(await b.locator("#settings-subtitle").textContent()).includes("Codex"));
    for (const [index, page] of pages.entries()) {
      const agent = index === 0 ? agentA : agentB, context = contexts[index];
      if (index === 1) {
        // A connected before joining. B takes a seat first, as in the user's
        // manual trial, then selects a second Agent while already in the room.
        await a.locator("#nav-game").click(); await a.locator("#create-player").fill("dual_a");
        await a.locator("#create-form button").click(); await a.locator("#scope-accept").click();
        await a.locator("#invite-code").waitFor({ state: "visible" });
        const invite = await a.locator("#invite-code").textContent();
        await b.locator("#nav-game").click(); await b.click("#route-join");
        await b.locator("#join-player").fill("dual_b");
        await b.locator("#join-code").fill(invite); await b.locator("#join-form button").click();
        await b.locator("#scope-accept").click(); await b.locator("#ready-toggle").waitFor({ state: "visible" });
        await b.locator("#nav-settings").click(); await b.locator("#agent-instance").selectOption("secondary");
        check("入座后选择B不发助手请求", requests.filter(r => r.page === index).every(r => ![agentA.origin, agentB.origin].includes(r.origin)));
        check("未配对时设备管理也指向B", await b.locator("#agent-device-link").getAttribute("href") === agentB.origin + "/");
      }
      await page.locator("#agent-check").click();
      await page.waitForFunction(() => !document.querySelector("#agent-check").disabled);
      check(`页面${index}检查只发往所选Agent`, requests.filter(r => r.page === index && [agentA.origin, agentB.origin].includes(r.origin)).every(r => r.origin === agent.origin));
      check(`页面${index}管理链接属于所选Agent`, await page.locator("#agent-device-link").getAttribute("href") === agent.origin + "/");
      await page.locator("#agent-connect").click(); await page.locator("#agent-approval-link").waitFor({ state: "visible" });
      const popup = context.waitForEvent("page"); await page.locator("#agent-approval-link").click();
      const approval = await popup; await approval.waitForLoadState("domcontentloaded");
      await approval.getByRole("button", { name: "允许连接", exact: true }).click();
      await wait(() => agent.hostConnection?.state === "connected");
      await page.waitForFunction(() => !document.querySelector("#agent-connect").disabled);
      check(`页面${index}设备已准备且选择器锁定`, await page.locator("#agent-instance").isDisabled()
        && await page.locator("#agent-progress").evaluate(node => node.max === 4 && node.value === 3));
      check(`页面${index}第三步自动识别所连载体`, (await page.locator("#agent-step-driver small").innerText())
        === (index === 0 ? "已连接 Codex" : "已连接 Claude Code"));
      await page.locator("#agent-driver-details > summary").click();
      check(`页面${index}展开后看到本载体的游戏会话类型`, await page.locator("#agent-detail-game-session").innerText()
        === (index === 0 ? "TokenGold 独立游戏会话" : "每次调用独立会话"));
      check(`页面${index}私测前已识别自己的宿主`, (await page.locator("#agent-feedback").textContent())
        .includes(index === 0 ? "Codex 已连接" : "Claude Code 已连接"));
      await page.locator("#agent-test-ai").click();
      await page.waitForFunction(() => !document.querySelector("#agent-test-ai").disabled && !document.querySelector("#agent-private-result").hidden);
      const text = await page.locator("#agent-private-result").textContent();
      check(`页面${index}收到私测回执后完成第四步`, await page.locator("#agent-progress").evaluate(node => node.value === 4)
        && await page.locator("#agent-step-ai").getAttribute("data-state") === "pass");
      check(`页面${index}私测显示对应宿主`, text.includes(index === 0 ? "fake_codex_driver" : "claude_code"));
      await approval.close();
    }
    check("设备私测没有公开事件", beta.surface.orchestrator.ai.publicTimeline().filter(e => e.type === "AI_PUBLIC_SPEECH").length === 0);
    await b.locator("#nav-game").click();
    await wait(() => agentA.active?.state === "active" && agentB.active?.state === "active");
    check("两席各由自己的Agent接入", agentA.active.id !== agentB.active.id && agentA.active.connection.token !== agentB.active.connection.token);
    await a.locator("#ready-toggle").click(); await b.locator("#ready-toggle").click();
    await wait(async () => {
      const textA = await a.locator("#timeline").textContent(), textB = await b.locator("#timeline").textContent();
      return [textA, textB].every(text => text.includes(A_TEXT) && text.includes(B_TEXT));
    });
    const speeches = beta.surface.orchestrator.ai.publicTimeline().filter(e => e.type === "AI_PUBLIC_SPEECH");
    check("双方页面看到两席同手公开AI发言", new Set(speeches.map(e => e.payload.seat_id)).size === 2 && speeches.every(e => e.payload.hand_index === 1));
    await a.screenshot({ path: path.join(output, "A-table.png"), fullPage: true });
    await b.screenshot({ path: path.join(output, "B-table.png"), fullPage: true });
    await b.locator("#nav-settings").click(); await b.locator("#agent-disconnect").click();
    await wait(() => agentB.active === null && agentB.hostConnection === null);
    await b.waitForFunction(() => !document.querySelector("#agent-instance").disabled);
    check("断开B未影响A", agentA.active?.state === "active");
    const before = requests.length; await b.locator("#agent-instance").selectOption("primary");
    check("切换不带入旧私测或授权，不自动连接", await b.locator("#agent-private-result").isHidden()
      && await b.locator("#agent-progress").evaluate(node => node.value === 0)
      && (await b.locator("#model-connection-feedback").textContent()).includes("已切换本机助手")
      && requests.slice(before).every(r => ![agentA.origin, agentB.origin].includes(r.origin)));
    await b.setViewportSize({ width: 390, height: 844 });
    check("窄屏选择器可用且无横向溢出", await b.locator("#agent-instance").isVisible()
      && await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await b.screenshot({ path: path.join(output, "B-settings-mobile.png"), fullPage: true });
    check("没有页面脚本异常", result.page_errors.length === 0);
    check("HTTP错误仅为批准前的正常等待，控制台无其他错误", result.http_errors.every(e => [agentA.origin, agentB.origin].includes(e.origin)
      && e.status === 409 && /^\/v1\/pairings\/:id\/complete$/.test(e.path))
      && result.console_errors.every(e => e.includes("409 (Conflict)")));
    result.public_speeches = speeches.length; result.a_evaluations = aCalls;
    result.ok = true;
  } catch (error) { result.error = { message: error.message }; }
  finally {
    result.cleanup = {};
    for (const [name, close] of [["browser", () => browser?.close()], ["beta", () => beta?.close({ reason: "normal_close" })],
      ["agentA", () => agentA?.stop()], ["agentB", () => agentB?.stop()]]) {
      try { const receipt = await close(); result.cleanup[name] = receipt?.cleanup_ok !== false; }
      catch { result.cleanup[name] = false; result.ok = false; }
    }
    result.ok = result.ok && Object.values(result.cleanup).every(Boolean); result.wall_ms = performance.now() - began;
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  }
  console.log(JSON.stringify(result)); if (!result.ok) process.exitCode = 1;
  return result;
}
if (require.main === module) void run(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { run };
