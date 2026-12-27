"use strict";

// Real product pages, HTTP, persistence and background runner. Default driver
// is fake; a guest-only caller may provide the formal managed driver.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { pathToFileURL } = require("node:url");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { LocalAgent } = require("../src/agent/server.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright, resolvePlaywright } = require("./playwright-resolve.cjs");
const PROFILE_NAMES = ["合成冷静助手", "合成犀利助手"];
const PROFILE_PERSONAS = ["SYNTHETIC_PERSONA_ONE", "SYNTHETIC_PERSONA_TWO"];
const moduleNotes = ["SYNTHETIC_GLOBAL_METHOD", "SYNTHETIC_HOLDEM_NOTE"];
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
    get hostKind() { return driver.hostKind; },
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

// Test-only copy: the product's default endpoint stays untouched. Requests still
// cross the real HTTP/CORS/approval boundary at this run's random Agent port.
function prepareAgentWebRoot(beta, agent, directory) {
  const webRoot = path.join(directory, "web", "table");
  fs.cpSync(path.resolve(__dirname, "../web/table"), webRoot, { recursive: true });
  const shared = ["game-catalog.js", "companion-presets.js", "card-insight.js"].map(file => "../../src/shared/" + file);
  shared.push(...["playing-cards.cjs", "holdem.cjs", "zhajinhua.cjs"].map(file => "../../src/game/" + file));
  for (const file of shared) {
    const target = path.join(webRoot, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "../web/table", file), target);
  }
  const sources = Object.fromEntries([...fs.readdirSync(webRoot, { withFileTypes: true }).filter(file => file.isFile()).map(file => file.name), ...shared]
    .map(file => [file, createHash("sha256").update(fs.readFileSync(path.join(webRoot, file))).digest("hex")]));
  const modulePath = path.join(webRoot, "agent-connection.mjs");
  const source = fs.readFileSync(modulePath, "utf8");
  const original = 'const DEFAULT_ORIGIN = "http://127.0.0.1:7810";';
  assert.equal(source.split(original).length, 2, "only the default Agent origin is adapted");
  assert.match(agent.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(new URL(agent.origin).port, "7810");
  assert.notEqual(new URL(beta.publicOrigin).port, "7802");
  fs.writeFileSync(modulePath, source.replace(original, `const DEFAULT_ORIGIN = ${JSON.stringify(agent.origin)};`));
  beta.host.webRoot = webRoot;
  beta.host.setAgentPortsForTesting([Number(new URL(agent.origin).port)]);
  return { sha256: sources, only_adaptation: "agent-connection.mjs DEFAULT_ORIGIN uses this fixture's random Agent port" };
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
  assert.ok(Object.keys(options).every(key => ["driverFactory", "stateDirectory", "onEvaluate", "onClose", "onAgent", "onProgress", "onReady"].includes(key)));
  for (const key of ["driverFactory", "onEvaluate", "onClose", "onAgent", "onProgress", "onReady"]) assert.ok(options[key] === undefined || typeof options[key] === "function");
  const reporting = progressReporter(options.onProgress);
  const progress = reporting.record;
  const step = (name, action) => observedStep(name, action, progress);
  assert.ok(outputDirectory, "explicit external evidence directory required");
  const output = path.resolve(outputDirectory), repository = path.resolve(__dirname, "..");
  const relative = path.relative(repository, output);
  assert.ok(relative && (relative.startsWith(".." + path.sep) || path.isAbsolute(relative)));
  fs.mkdirSync(output, { recursive: true });
  const fixtureRoot = fs.mkdtempSync(path.join(output, "ui-fixture-"));
  const stateDirectory = options.stateDirectory ?? path.join(fixtureRoot, "state");
  assert.ok(path.isAbsolute(stateDirectory));
  const checks = [], requests = [], pageErrors = [], consoleErrors = [], responses = [], inputs = [];
  const counts = { connect: 0, evaluate: 0, public: 0, private_test: 0, close: 0, downloads: 0 };
  const check = (name, value) => { assert.equal(value, true, name); checks.push(name); };
  const [privateOne, privateTwo] = PROFILE_PERSONAS;
  const privateDraft = "SYNTHETIC_UNSAVED_THREE";
  const names = PROFILE_NAMES;
  let beta, browser, a, b, finalResult, fixtureSource = null, extensionEvidence = null, failure = null, agentStarted = false;
  const contexts = [], cleanupErrors = [];
  const started = performance.now();
  const factory = options.driverFactory ?? (() => {
    let ready = false, published = false;
    return {
      hostKind: "codex",
      async connect() { ready = true; },
      status() { return { state: ready ? "ready" : "idle", runtime: { model: "profile-fixture", reasoning_effort: "low" } }; },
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
  const agent = new LocalAgent({ stateDirectory, port: 0 }, { driverFactory: input => observeProfileDriver(factory(input), {
    counts, inputs, onClose: options.onClose,
    onEvaluate(request, revision) {
      const applied = request.ai_profile.modules;
      assert.equal(applied.length, 1);
      assert.equal(applied[0].scope, revision === 1 ? "global" : "holdem");
      assert.equal(applied[0].kind, revision === 1 ? "skill_prompt" : "growth_note");
      assert.deepEqual(applied[0].config, { text: moduleNotes[revision - 1] });
      options.onEvaluate?.(request, revision);
    },
  }) });
  const machine = page => page.evaluate(() => JSON.parse(window.render_game_to_text()));
  const idle = page => page.waitForFunction(() => !document.querySelector("#agent-check").disabled,
    null, { timeout: 10000 });
  async function contextPage() {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    contexts.push(context); await context.tracing.start({ screenshots: true, snapshots: true });
    if (!options.driverFactory) await context.route("**/*", route => {
      const origin = new URL(route.request().url()).origin;
      if (origin === beta.publicOrigin || origin === agent.origin) return route.continue();
      pageErrors.push("request_outside_synthetic_origins");
      return route.abort();
    });
    context.on("page", page => {
      page.on("pageerror", error => pageErrors.push(error.message));
      page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
      page.on("download", () => counts.downloads++);
      page.on("request", request => {
        const url = new URL(request.url()), body = request.postData() ?? "";
        requests.push({ agent: url.origin === agent.origin, path: url.pathname.replace(/[0-9a-f-]{36}/gi, ":id"),
          method: request.method(), private_content: [privateOne, privateTwo, privateDraft, ...moduleNotes, "profile_id"].some(v => body.includes(v)) });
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
    await page.locator("#ai-profile-read").click();
    await page.waitForFunction(() => !document.querySelector("#ai-profile-save").disabled && !document.querySelector("#ai-profile-read").disabled);
    await page.locator("#ai-global-tab").click();
    if (revision === 1) {
      const family = "👨‍👩‍👧‍👦";
      check("初始人格有完整可编辑正文", (await page.locator("#ai-profile-persona").inputValue()).includes("门票"));
      await page.locator("#ai-profile-name").fill(family.repeat(11));
      check("11个组合表情阻止保存", await page.locator("#ai-profile-save").isDisabled()
        && (await page.locator("#ai-global-name-count").textContent()).includes("11/10"));
      await page.locator("#ai-profile-name").fill(family.repeat(10));
      check("10个组合表情可保存且默认头像采用完整昵称", await page.locator("#ai-profile-save").isEnabled()
        && await page.locator("#ai-preview-avatar").textContent() === family.repeat(10));
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 820 });
        const layout = await page.evaluate(() => {
          const selectors = ["#ai-global-panel", "#ai-preview-panel", "#ai-global-behavior-panel", "#ai-archive"];
          const boxes = selectors.map(id => document.querySelector(id).getBoundingClientRect());
          return boxes.every((box, i) => box.width > 0 && (!i || box.top >= boxes[i - 1].bottom))
            && document.documentElement.scrollWidth <= innerWidth;
        });
        check("身份、预览、行为、档案自上而下且无横向溢出 " + width, layout);
      }
      await page.locator("#ai-bubble-align").selectOption("right");
      check("气泡切换到右边", await page.locator(".preview-bubble").evaluate(n => getComputedStyle(n).justifySelf === "end"));
    }
    await page.locator("#ai-profile-name").fill(names[revision - 1]);
    await page.locator("#ai-profile-avatar").fill(revision === 1 ? "" : "犀");
    await page.locator("#ai-profile-persona").fill(revision === 1 ? privateOne : privateTwo);
    await page.locator("#ai-global-behavior-custom").check();
    await page.locator("#ai-global-max-speeches").fill(revision === 1 ? "3" : "2");
    await page.locator("#ai-global-max-wait").fill(revision === 1 ? "9" : "4");
    await page.locator("#ai-holdem-tab").click();
    check("德扑默认显示全局发言和等待设置", await page.locator("#ai-max-speeches").isDisabled()
      && await page.locator("#ai-max-wait").inputValue() === (revision === 1 ? "9" : "4"));
    if (revision === 2) {
      await page.locator("#ai-behavior-custom").check();
      await page.locator("#ai-max-speeches").fill("3"); await page.locator("#ai-max-wait").fill("9");
    }
    await page.locator("#ai-modules-tab").click();
    const cards = page.locator("#ai-module-list fieldset");
    if (revision === 1) {
      for (const [index, text] of moduleNotes.entries()) {
        await page.locator("#ai-module-add").click();
        const card = cards.nth(index);
        await card.locator('[data-field="name"]').fill(index === 0 ? "局势判断" : "复盘笔记");
        await card.locator('[data-field="kind"]').selectOption(index === 0 ? "skill_prompt" : "growth_note");
        await card.locator('[data-field="scope"]').selectOption(index === 0 ? "global" : "holdem");
        await card.locator('[data-field="text"]').fill(text);
        if (index === 1) await card.locator('[data-field="enabled"]').uncheck();
      }
      await page.locator("#ai-module-add").click();
      check("未填完整的新增模块阻止保存", await page.locator("#ai-profile-save").isDisabled());
      await cards.last().getByRole("button", { name: "移除模块" }).click();
      await page.locator("#ai-modules-panel").screenshot({ path: path.join(output, "studio-modules.png") });
    } else {
      check("重新读取恢复了两个模块", await cards.count() === 2
        && await cards.last().locator('[data-field="text"]').inputValue() === moduleNotes[1]);
      await cards.nth(0).locator('[data-field="enabled"]').uncheck();
      await cards.nth(1).locator('[data-field="enabled"]').check();
    }
    await page.locator("#ai-profile-save").click();
    await page.waitForFunction(n => JSON.parse(window.render_game_to_text()).ai_studio.saved_revision === n, revision);
  }
  async function bind(revision) {
    progress("seat_bind:start");
    await a.locator("#nav-settings").click();
    await a.locator("#settings-connection-tab").click();
    if (!await a.locator("#model-manual-controls").evaluate(node => node.open)) {
      await a.locator("#model-manual-controls > summary").click();
    }
    await a.locator("#model-consent").check();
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
      check(`第${number}版座位公开昵称正常`, snapshot.seats.some(seat => seat.ai?.configuration?.name === names[number - 1]
        && seat.ai.configuration.avatar === (number === 1 ? names[0] : "犀")));
    }
    progress("speech_wait:done");
  }
  try {
    options.onAgent?.(agent);
    await step("agent_start", () => agent.start()); agentStarted = true;
    beta = await step("beta_start", () => startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_WEB_HOST: "127.0.0.1",
      TOKENGAME_PUBLIC_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_REMOTE_WAKE: "0" }, walletFile:":memory:" }));
    fixtureSource = prepareAgentWebRoot(beta, agent, fixtureRoot);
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
    b = await contextPage(); await b.click("#route-join");
    await b.locator("#join-player").fill("profile_b"); await b.locator("#join-code").fill(invite);
    await b.locator("#join-form button").click(); await b.locator("#scope-accept").click(); await b.locator("#ai-toggle").click();
    await bind(1);
    await step("profile_save", () => save(a, 2));
    await a.locator("#ai-global-tab").click(); await a.locator("#ai-profile-persona").fill(privateDraft);
    check("保存新版不热替换正在采用的第1版", (await machine(a)).ai_studio.seat_profile_revision === 1);
    await a.locator("#nav-game").click(); await a.locator("#ai-toggle").click();
    await a.locator("#ready-toggle").click(); await b.locator("#ready-toggle").click();
    await visibleSpeech(1);
    check("本机气泡位置跨刷新并应用到己方牌桌发言", await a.evaluate(() => {
      const bubble = document.querySelector('.seat[data-viewer="true"] .seat-bubble');
      return document.documentElement.dataset.bubbleAlign === "right" && !!bubble?.isConnected
        && getComputedStyle(bubble).justifySelf === "end";
    }));
    await a.screenshot({ path: path.join(output, "table-version-one.png"), fullPage: true });
    await a.locator("#ai-toggle").click(); await a.locator("#nav-settings").click();
    await a.locator("#model-unbind").click(); await idle(a);
    await bind(2);
    check("接入不会覆盖未保存的工作室编辑", await a.locator("#ai-profile-persona").inputValue() === privateDraft);
    await a.screenshot({ path: path.join(output, "settings-version-two.png"), fullPage: true });
    await a.locator("#nav-game").click(); await a.locator("#ai-toggle").click();
    await b.locator("#say-text").fill("合成玩家消息：看看新助手的气势。"); await b.locator("#say-submit").click();
    await visibleSpeech(2);
    await a.locator("#nav-profile").click();
    if (!options.driverFactory) {
      await a.waitForFunction(() => document.querySelector("#player-partners").textContent.includes("profile-fixture"));
      check("同席重新连接搭档后型号仍只计一次", (await a.locator("#player-partners").innerText()).includes("1 席"));
    }
    await a.locator("#read-player-skills").click();
    await a.waitForFunction(() => document.querySelectorAll("#player-skills li").length === 2);
    const inventory = await a.locator("#player-skills").innerText();
    check("玩家技能库同步已保存模块的名称、适用范围与状态", inventory.includes("局势判断")
      && inventory.includes("复盘笔记") && inventory.includes("德州扑克") && inventory.includes("全平台"));
    check("个人面板只展示模块清单", ![privateOne, privateTwo, ...moduleNotes].some(value => inventory.includes(value)));
    await b.locator("#nav-profile").click();
    check("另一个浏览器玩家拥有独立技能库", await b.locator("#player-skills li").count() === 0);
    await b.locator("#nav-game").click();
    await a.locator("#nav-game").click();
    extensionEvidence = await options.onReady?.({ a, b, agent, beta, output, counts, machine, check, requests }) ?? null;
    check("后台席位按两个版本分别收到启用的全局能力与德扑成长笔记", inputs.some(row => row.profile === 1) && inputs.some(row => row.profile === 2));
    check("runner实际收到两个正确的冻结人格", inputs.some(row => row.profile === 1) && inputs.some(row => row.profile === 2));
    for (const page of [a, b]) {
      const snapshot = await machine(page);
      check("机器快照不含人格或私有连接字段", ![privateOne, privateTwo, privateDraft, ...moduleNotes, "profile_id", "model_token", "grant_"].some(v => JSON.stringify(snapshot).includes(v)));
      const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
      check("浏览器存储不含人格或模型令牌", ![privateOne, privateTwo, privateDraft, ...moduleNotes, "profile_id", "model_token"].some(v => storage.includes(v)));
    }
    check("发往牌桌的请求不含人格和档案ID", requests.filter(r => !r.agent).every(r => !r.private_content));
    await b.screenshot({ path: path.join(output, "opponent-version-two.png"), fullPage: true });
    await a.locator("#nav-settings").click(); await a.locator("#settings-connection-tab").click();
    await a.setViewportSize({ width: 390, height: 844 });
    check("390px设置页无横向溢出", await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await a.screenshot({ path: path.join(output, "settings-mobile.png"), fullPage: true });
    await a.locator("#model-unbind").click(); await idle(a);
    check("明确撤销后本机席位已停止", agent.active === null);
    await a.locator("#agent-disconnect").click(); await idle(a);
    check("断开授权后不能继续使用旧档案版本", (await machine(a)).ai_studio.saved_revision === null
      && await a.locator("#ai-profile-save").isDisabled()
      && !await a.locator("#lab-version option[value='1']").count());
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
    try {
      assert.equal(path.dirname(path.resolve(fixtureRoot)), output);
      assert.ok(path.basename(fixtureRoot).startsWith("ui-fixture-"));
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch (error) { cleanupErrors.push(error.message); }
    progress("browser_cleanup:done");
    if (reporting.state.failed) cleanupErrors.push("progress_observer_failed");
    const result = finalResult = { result: failure === null && cleanupErrors.length === 0 ? "pass" : "fail",
      wall_ms: performance.now() - started, checks, failure, cleanupErrors, counts, inputs,
      requests, pageErrors, consoleErrors, responses, extensionEvidence, fixtureSource,
      origins: { table: beta?.publicOrigin, agent: agent.origin },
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
module.exports = { main, prepareAgentWebRoot, observeProfileDriver, observedStep, progressReporter, PROFILE_NAMES, PROFILE_PERSONAS, speech };
