"use strict";

// Real product pages, HTTP, persistence and background runner. Default driver
// is fake; a guest-only caller may provide the formal managed driver.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { pathToFileURL } = require("node:url");
const { execFile } = require("node:child_process");
const { LocalAgent } = require("../src/agent/server.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright, resolvePlaywright } = require("./playwright-resolve.cjs");
const PROFILE_NAMES = ["合成冷静助手", "合成犀利助手"];
const PROFILE_PERSONAS = ["SYNTHETIC_PERSONA_ONE", "SYNTHETIC_PERSONA_TWO"];
const speech = number => `${PROFILE_NAMES[number - 1]}：合成连线完成，筹码还没动，气势先到位。`;

async function observedStep(name, action, report = () => {}) {
  report(`${name}:start`);
  const value = await action();
  report(`${name}:done`);
  return value;
}
function progressReporter(observer = () => {}) {
  const state = { failed: false };
  return { state, record(phase) {
    try { observer(phase); } catch { state.failed = true; }
  } };
}

function observeProfileDriver(driver, { counts, inputs, onEvaluate = () => {}, onClose = () => {} }) {
  return {
    async connect(...args) { const value = await driver.connect(...args); counts.connect++; return value; },
    status() { return driver.status(); },
    async testAiResponse(...args) { counts.private_test++; return driver.testAiResponse(...args); },
    async evaluate(input) {
      counts.evaluate++;
      const number = PROFILE_NAMES.indexOf(input.aiProfile?.identity?.name) + 1;
      assert.ok(number > 0, "known synthetic profile");
      assert.equal(input.aiProfile.identity.persona, PROFILE_PERSONAS[number - 1]);
      assert.equal(input.aiProfile.behavior.max_public_speeches_per_hand, 3);
      assert.ok(input.timeoutMs > 0 && input.timeoutMs <= 9000);
      inputs.push({ profile: number, persona_checked: true, timeout_ms: input.timeoutMs,
        hand_id: input.modelContext.hand?.hand_id });
      onEvaluate(structuredClone({ model_context: input.modelContext, ai_profile: input.aiProfile }), number);
      const value = await driver.evaluate(input);
      if (value?.output?.kind === "public_speech") counts.public++;
      return value; // Never substitute the caller's output with a passing fake.
    },
    async close(...args) {
      const started = performance.now();
      try { const value = await driver.close(...args); counts.close++; onClose(value, performance.now() - started); return value; }
      catch (error) { onClose(null, performance.now() - started); throw error; }
    },
  };
}

async function portClosed(origin) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: Number(new URL(origin).port) });
    socket.once("connect", () => { socket.destroy(); resolve(false); });
    socket.once("error", error => resolve(error.code === "ECONNREFUSED"));
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
  });
}

async function runClient(origin, output, script) {
  const args = ["--loader", pathToFileURL(path.join(__dirname, "playwright-loader.mjs")).href, script,
    "--url", origin, "--click-selector", "#nav-settings", "--actions-json",
    JSON.stringify({ steps: [{ buttons: [], frames: 4 }] }), "--iterations", "1",
    "--pause-ms", "250", "--screenshot-dir", path.join(output, "client")];
  const started = performance.now();
  const result = await new Promise(resolve => execFile(process.execPath, args, {
    cwd: path.resolve(__dirname, ".."), windowsHide: true, timeout: 30000,
    env: { ...process.env, CODEX_BUNDLED_NODE_MODULES: resolvePlaywright().root },
  }, (error, stdout, stderr) => resolve({ exit: error?.code ?? 0, stdout, stderr })));
  fs.writeFileSync(path.join(output, "client-run.json"), JSON.stringify({ ...result,
    args, wall_ms: performance.now() - started }, null, 2), { flag: "wx" });
  assert.equal(result.exit, 0, "bundled web-game client");
  assert.equal(fs.existsSync(path.join(output, "client/errors-0.json")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(output, "client/state-0.json"))).ui.surface, "settings");
}

async function main(outputDirectory = process.argv[2], clientScript = process.argv[3], options = {}) {
  assert.ok(options && Object.getPrototypeOf(options) === Object.prototype);
  assert.ok(Object.keys(options).every(key => ["driverFactory", "stateDirectory", "onEvaluate", "onClose", "onAgent", "onProgress"].includes(key)));
  for (const key of ["driverFactory", "onEvaluate", "onClose", "onAgent", "onProgress"]) assert.ok(options[key] === undefined || typeof options[key] === "function");
  const reporting = progressReporter(options.onProgress);
  const progress = reporting.record;
  const step = (name, action) => observedStep(name, action, progress);
  assert.ok(outputDirectory, "explicit external evidence directory required");
  const output = path.resolve(outputDirectory), repository = path.resolve(__dirname, "..");
  const relative = path.relative(repository, output);
  assert.ok(relative && (relative.startsWith(".." + path.sep) || path.isAbsolute(relative)));
  fs.mkdirSync(output, { recursive: true });
  const stateDirectory = options.stateDirectory ?? fs.mkdtempSync(path.join(output, "synthetic-state-"));
  assert.ok(path.isAbsolute(stateDirectory));
  const checks = [], requests = [], pageErrors = [], consoleErrors = [], responses = [], inputs = [];
  const counts = { connect: 0, evaluate: 0, public: 0, private_test: 0, close: 0, downloads: 0 };
  const check = (name, value) => { assert.equal(value, true, name); checks.push(name); };
  const [privateOne, privateTwo] = PROFILE_PERSONAS;
  const privateDraft = "SYNTHETIC_UNSAVED_THREE";
  const names = PROFILE_NAMES;
  let beta, browser, a, b, finalResult, failure = null, agentStarted = false;
  const contexts = [], cleanupErrors = [];
  const started = performance.now();
  const factory = options.driverFactory ?? (() => {
    let ready = false, published = false;
    return {
      async connect() { ready = true; },
      status() { return { state: ready ? "ready" : "idle" }; },
      async testAiResponse() { throw Error("unexpected_private_test"); },
      async evaluate({ aiProfile }) {
        const number = PROFILE_NAMES.indexOf(aiProfile.identity.name) + 1;
        if (published) return { output: { kind: "silent" } };
        published = true;
        return { output: { kind: "public_speech", text: speech(number) } };
      },
      async close() { ready = false; return { cleanup_ok: true }; },
    };
  });
  const agent = new LocalAgent({ stateDirectory, port: 7810 }, { driverFactory: input => observeProfileDriver(factory(input), {
    counts, inputs, onEvaluate: options.onEvaluate, onClose: options.onClose,
  }) });
  const machine = page => page.evaluate(() => JSON.parse(window.render_game_to_text()));
  const idle = page => page.waitForFunction(() => !document.querySelector("#agent-check").disabled,
    null, { timeout: 10000 });
  async function contextPage() {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    contexts.push(context); await context.tracing.start({ screenshots: true, snapshots: true });
    context.on("page", page => {
      page.on("pageerror", error => pageErrors.push(error.message));
      page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
      page.on("download", () => counts.downloads++);
      page.on("request", request => {
        const url = new URL(request.url()), body = request.postData() ?? "";
        requests.push({ agent: url.origin === agent.origin, path: url.pathname.replace(/[0-9a-f-]{36}/gi, ":id"),
          method: request.method(), private_content: [privateOne, privateTwo, privateDraft, "profile_id"].some(v => body.includes(v)) });
      });
      page.on("response", response => { if (response.status() >= 400) {
        const url = new URL(response.url());
        responses.push({ path: url.pathname.replace(/[0-9a-f-]{36}/gi, ":id"), status: response.status() });
      } });
    });
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    await page.goto(beta.publicOrigin, { waitUntil: "networkidle" });
    return page;
  }
  async function connect(page, first = false) {
    progress("device_connect:start");
    await page.locator("#nav-settings").click(); await page.locator("#agent-connect").click();
    if (first) {
      await page.locator("#agent-approval").waitFor({ state: "visible" });
      const pending = page.context().waitForEvent("page");
      await page.locator("#agent-approval-link").click();
      const popup = await pending; await popup.waitForLoadState("domcontentloaded");
      await popup.getByRole("button", { name: "允许连接", exact: true }).click();
      await page.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
      await popup.close();
    }
    await idle(page);
    check("本人连接设备成功，未要求付费私测", (await machine(page)).agent_connection.device_driver_ready && counts.private_test === 0);
    progress("device_connect:done");
  }
  async function save(page, revision) {
    await page.locator("#nav-studio").click();
    if (revision === 1) {
      await page.locator("#ai-profile-read").click();
      await page.locator("#ai-profile-save").waitFor({ state: "visible" });
      await page.waitForFunction(() => !document.querySelector("#ai-profile-save").disabled);
    }
    await page.locator("#ai-profile-name").fill(names[revision - 1]);
    await page.locator("#ai-profile-avatar").fill(revision === 1 ? "冷" : "犀");
    await page.locator("#ai-profile-persona").fill(revision === 1 ? privateOne : privateTwo);
    await page.locator("#ai-behavior-custom").check();
    await page.locator("#ai-max-speeches").fill("3"); await page.locator("#ai-max-wait").fill("9");
    await page.locator("#ai-profile-save").click();
    await page.waitForFunction(n => JSON.parse(window.render_game_to_text()).ai_studio.saved_revision === n, revision);
  }
  async function bind(revision) {
    progress("seat_bind:start");
    await a.locator("#nav-settings").click(); await a.locator("#model-consent").check();
    await a.locator("#model-connect-seat").click();
    await a.waitForFunction(n => JSON.parse(window.render_game_to_text()).ai_studio.seat_profile_revision === n, revision);
    await idle(a);
    check(`普通接入采用第${revision}版且不下载、不私测`, counts.downloads === 0 && counts.private_test === 0
      && (await a.locator("#model-connection-feedback").textContent()).includes(`采用已保存第 ${revision} 版`));
    progress("seat_bind:done");
  }
  async function visibleSpeech(number) {
    progress("speech_wait:start");
    const text = speech(number);
    for (const page of [a, b]) {
      await page.waitForFunction(value => document.querySelector("#timeline").textContent.includes(value), text);
      const snapshot = await machine(page);
      check(`第${number}版在${page === a ? "本席" : "对手"}的公开时间线仅一次`,
        snapshot.messages.filter(message => JSON.stringify(message).includes(text)).length === 1);
      check(`第${number}版座位公开昵称正常`, snapshot.seats.some(seat => seat.ai?.configuration?.name === names[number - 1]));
    }
    progress("speech_wait:done");
  }
  try {
    options.onAgent?.(agent);
    await step("agent_start", () => agent.start()); agentStarted = true;
    beta = await step("beta_start", () => startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_WEB_HOST: "127.0.0.1",
      TOKENGAME_PUBLIC_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_REMOTE_WAKE: "0" } }));
    if (clientScript) { await step("skill_client", () => runClient(beta.publicOrigin, output, clientScript)); checks.push("技能原装客户端设置页采样通过"); }
    browser = await step("browser_launch", () => loadPlaywright().chromium.launch({ headless: true }));
    a = await step("player_page", () => contextPage()); await connect(a, true); await step("profile_save", () => save(a, 1));
    await a.locator("#nav-settings").click(); await a.locator("#agent-disconnect").click(); await idle(a);
    check("保存后正常断开设备，没有活动席位", agent.active === null);
    await a.reload({ waitUntil: "networkidle" });
    await a.locator("#nav-game").click(); await a.locator("#create-player").fill("profile_a");
    await a.locator("#create-form button").click(); await a.locator("#scope-accept").click();
    await a.locator("#ai-toggle").click();
    await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.some(s => s.is_viewer && s.ai.mode === "OFF"));
    const invite = await a.locator("#invite-code").textContent();
    check("新页面未打开工作室，未读取档案", (await machine(a)).ai_studio.saved_revision === null);
    await connect(a, true);
    b = await contextPage(); await b.locator("#join-player").fill("profile_b"); await b.locator("#join-code").fill(invite);
    await b.locator("#join-form button").click(); await b.locator("#scope-accept").click(); await b.locator("#ai-toggle").click();
    await bind(1);
    await step("profile_save", () => save(a, 2)); await a.locator("#ai-profile-persona").fill(privateDraft);
    check("保存新版不热替换正在采用的第1版", (await machine(a)).ai_studio.seat_profile_revision === 1);
    await a.locator("#nav-game").click(); await a.locator("#ai-toggle").click();
    await a.locator("#ready-toggle").click(); await b.locator("#ready-toggle").click();
    await visibleSpeech(1);
    await a.screenshot({ path: path.join(output, "table-version-one.png"), fullPage: true });
    await a.locator("#ai-toggle").click(); await a.locator("#nav-settings").click();
    await a.locator("#model-unbind").click(); await idle(a);
    await bind(2);
    check("接入不会覆盖未保存的工作室编辑", await a.locator("#ai-profile-persona").inputValue() === privateDraft);
    await a.screenshot({ path: path.join(output, "settings-version-two.png"), fullPage: true });
    await a.locator("#nav-game").click(); await a.locator("#ai-toggle").click();
    await b.locator("#say-text").fill("合成玩家消息：看看新助手的气势。"); await b.locator("#say-submit").click();
    await visibleSpeech(2);
    check("runner实际收到两个正确的冻结人格", inputs.some(row => row.profile === 1) && inputs.some(row => row.profile === 2));
    for (const page of [a, b]) {
      const snapshot = await machine(page);
      check("机器快照不含人格或私有连接字段", ![privateOne, privateTwo, privateDraft, "profile_id", "model_token", "grant_"].some(v => JSON.stringify(snapshot).includes(v)));
      const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
      check("浏览器存储不含人格或模型令牌", ![privateOne, privateTwo, privateDraft, "profile_id", "model_token"].some(v => storage.includes(v)));
    }
    check("发往牌桌的请求不含人格和档案ID", requests.filter(r => !r.agent).every(r => !r.private_content));
    await b.screenshot({ path: path.join(output, "opponent-version-two.png"), fullPage: true });
    await a.locator("#nav-settings").click(); await a.setViewportSize({ width: 390, height: 844 });
    check("390px设置页无横向溢出", await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await a.screenshot({ path: path.join(output, "settings-mobile.png"), fullPage: true });
    await a.locator("#model-unbind").click(); await idle(a);
    check("明确撤销后本机席位已停止", agent.active === null);
    await a.locator("#agent-disconnect").click(); await idle(a);
    check("全流程没有文件下载和模型私测", counts.downloads === 0 && counts.private_test === 0);
    check("页面无未捕获错误", pageErrors.length === 0);
    check("HTTP错误只含授权等待409", responses.every(r => r.status === 409 && r.path === "/v1/pairings/:id/complete"));
    check("控制台无新的非等待错误", consoleErrors.every(e => /409 \(Conflict\)/.test(e)));
  } catch (error) {
    failure = { name: error.name, message: error.message, stack: error.stack };
    progress("browser_failed");
    if (a) await a.screenshot({ path: path.join(output, "failure.png"), fullPage: true }).catch(() => {});
  } finally {
    progress("browser_cleanup:start");
    for (let i = 0; i < contexts.length; i++) {
      await contexts[i].tracing.stop({ path: path.join(output, `trace-${i}.zip`) }).catch(error => cleanupErrors.push(error.message));
    }
    if (browser) await browser.close().catch(error => cleanupErrors.push(error.message));
    if (agentStarted) {
      try { assert.equal((await agent.stop()).cleanup_ok, true); assert.equal(await portClosed(agent.origin), true); }
      catch (error) { cleanupErrors.push(error.message); }
    }
    if (beta) {
      try { await beta.close(); assert.equal(await portClosed(beta.publicOrigin), true); }
      catch (error) { cleanupErrors.push(error.message); }
    }
    progress("browser_cleanup:done");
    if (reporting.state.failed) cleanupErrors.push("progress_observer_failed");
    const result = finalResult = { result: failure === null && cleanupErrors.length === 0 ? "pass" : "fail",
      wall_ms: performance.now() - started, checks, failure, cleanupErrors, counts, inputs,
      requests, pageErrors, consoleErrors, responses,
      actual_codex: options.driverFactory ? null : 0, real_model_calls: options.driverFactory ? null : 0, cost_usd: options.driverFactory ? null : 0,
      boundary: options.driverFactory ? "real_browser_with_caller_driver_identity_unverified"
        : "real_browser_http_storage_background_runner_with_fake_driver" };
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result, null, 2), { flag: "wx" });
    console.log(JSON.stringify({ result: result.result, checks: checks.length, wall_ms: result.wall_ms, failure, cleanupErrors }));
    if (result.result !== "pass") process.exitCode = 1;
  }
  return finalResult;
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main, observeProfileDriver, observedStep, progressReporter, PROFILE_NAMES, PROFILE_PERSONAS, speech };
