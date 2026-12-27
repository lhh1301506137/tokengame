"use strict";

// Standalone acceptance of the built-in workbench. Both accounts, the wallet,
// the agent and both model decisions are isolated. No host CLI is started.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { desktopGamePrompt } = require("../src/host/desktop-table-prompt.cjs");
const { gameSnapshot } = require("../src/host/game-ai-contract.cjs");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function main() {
  const onRequest = process.argv.includes("--on-request");
  const growth = process.argv.includes("--growth");
  const continuity = process.argv.includes("--continuity");
  if (continuity && !growth) throw Error("--continuity requires --growth");
  const firstSave = process.argv.includes("--first-save");
  const impact = process.argv.includes("--seat-impact");
  const draftImpact = process.argv.includes("--draft-impact");
  if (draftImpact && (firstSave || growth)) throw Error("--draft-impact needs the standard editing flow");
  if (impact && !(firstSave || growth)) throw Error("--seat-impact needs --first-save or --growth");
  if (firstSave && (growth || onRequest)) throw Error("--first-save is a separate scenario");
  if (growth && !onRequest) throw Error("--growth requires --on-request");
  const nextAnswer = "先看代价。";
  const expectedCalls = onRequest ? 1 : 2;
  const parent = path.resolve(__dirname, "../artifacts/companion");
  fs.mkdirSync(parent, { recursive: true });
  const output = fs.mkdtempSync(path.join(parent, "run-"));
  const tmp = fs.mkdtempSync(path.join(output, "fixture-"));
  console.log(output);
  const start = performance.now();
  const report = { result: "fail", mode: firstSave ? "first_save" : onRequest ? "on_request" : "standard",
    growth, impact, checks: [], evaluations: [], failures: [], screenshots: [], private_tests: 0, evaluation_attempts: 0,
    real_model_calls: 0, actual_host_start: 0, cost: 0, wallet: "memory", boundary: "real_local_http_ui_and_runner_mock_decisions" };
  let phase = "start", a, b, browser, beta, agent, active = false;
  let bindRequests = 0, unbindRequests = 0, activations = 0, privateRequests = 0;
  let historyRequests = 0, profileWrites = 0, configurations = 0;
  const question = "搭档，这手怎么看？", answer = "合成搭档收到提问，闷牌没有透视。";
  const check = (label, ok) => { assert.equal(ok, true, label); report.checks.push(label); };
  const step = next => { phase = next; };
  const seen = new Set();
  const swap = continuity && require("./companion-switch.cjs").createSwitch({ report, check, step, shot,
    forbidden: [answer, nextAnswer, "小金花", "LOCAL_DRAFT", "想要简短", "shorter"] });
  const driverFactory = () => {
    let ready = false;
    return { hostKind: "codex",
      async connect() { ready = true; },
      status() { return { state: ready ? "ready" : "idle", runtime: { model: "synthetic", reasoning_effort: "low" } }; },
      async testAiResponse() { report.private_tests++; throw Error("unexpected_private_test"); },
      async evaluate({ modelContext, aiProfile }) {
        report.evaluation_attempts++;
        if (firstSave) throw Error("unexpected_first_save_evaluation");
        assert.equal(aiProfile.schema, "tokengold.ai.profile.resolved.v3");
        if (continuity && aiProfile.game_id === "holdem") return swap.respond(modelContext, aiProfile);
        assert.equal(aiProfile.game_id, "zhajinhua");
        const next = growth && aiProfile.revision === 4;
        assert.equal(aiProfile.companion.style, next ? "quiet" : "coach");
        assert.equal(aiProfile.companion.insight, next ? "price" : "equity");
        const message = desktopGamePrompt(modelContext, aiProfile.companion);
        if (!message) return { output: { kind: "silent" } };
        const desktop = JSON.parse(message.split("本手牌局状态：")[1]);
        const independent = JSON.parse(gameSnapshot({ model_context: modelContext, ai_profile: aiProfile }));
        assert.deepEqual(desktop.companion, independent.local_hints);
        assert.equal(desktop.companion.voice, require("../src/shared/companion-presets.js").styles
          .find(entry => entry.id === aiProfile.companion.style).description);
        assert.ok(!/shorter|想要简短/.test(message + JSON.stringify(independent)));
        assert.equal(desktop.hand, next ? 2 : 1);
        assert.ok(!message.includes("LOCAL_DRAFT") && !message.includes("小金花") && !message.includes(question));
        const asked = desktop.table_cues?.some(c => c.seat === desktop.your_seat && !!c.question) === true;
        const respond = asked && !seen.has(desktop.hand);
        if (respond) seen.add(desktop.hand);
        report.evaluations.push({ revision: aiProfile.revision, hand: desktop.hand, asked,
          style: aiProfile.companion.style, insight: aiProfile.companion.insight,
          blind: desktop.own_cards === null && desktop.companion.analysis?.blind === true, published_attempt: respond });
        return { output: respond ? { kind: "public_speech", text: next ? nextAnswer : answer } : { kind: "silent" } };
      },
      async close() { ready = false; return { cleanup_ok: true }; },
    };
  };
  async function shot(page, name, selector) {
    const file = name + ".png";
    const target = selector ? page.locator(selector) : page;
    await target.screenshot({ path: path.join(output, file), animations: "disabled" });
    report.screenshots.push(file);
  }
  async function page(width) {
    const ctx = await browser.newContext({ colorScheme: "dark", viewport: { width, height: 920 } });
    await ctx.route("**/*", route => {
      const url = new URL(route.request().url());
      if (![beta.publicOrigin, agent.origin].includes(url.origin)) {
        report.failures.push("unexpected_origin");
        return route.abort();
      }
      if (/\bshorter\b|想要简短/.test(route.request().postData() ?? "") ||
        [...url.searchParams].flat().some(value => /\bshorter\b|想要简短/.test(value))) {
        report.failures.push("private_rating_sent");
        return route.abort();
      }
      if (url.origin === beta.publicOrigin && /LOCAL_DRAFT|profile_id|companion":|insight":/.test(route.request().postData() ?? "")) {
        report.failures.push("private_preferences_sent");
        return route.abort();
      }
      return route.continue();
    });
    ctx.on("page", tab => {
      tab.on("pageerror", error => report.failures.push(error.message));
      tab.on("download", () => report.failures.push("unexpected_download"));
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    await p.goto(beta.publicOrigin, { waitUntil: "domcontentloaded" });
    return p;
  }
  const machine = p => p.evaluate(() => JSON.parse(window.render_game_to_text()));
  const fit = p => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll("#ai-builtins, #ai-zhajinhua-panel, .question-grid, .library-rating, .rating-summary")].every(node =>
      !node.getClientRects().length || node.scrollWidth <= node.clientWidth + 1));
  const revision = n => a.waitForFunction(n => JSON.parse(window.render_game_to_text()).ai_studio.saved_revision === n, n);
  async function bothSee(text) {
    const ids = await Promise.all([a, b].map(async p => {
      // 快速回答可能在同一帧内引用原问题，引用文字不能算作第二次发言。
      await p.waitForFunction(t => [...document.querySelectorAll("#timeline .bubble-text")].some(n=>n.textContent===t), text);
      const bubbles = await p.locator("#timeline .bubble").evaluateAll((nodes,t) => nodes
        .filter(n=>n.querySelector(".bubble-text")?.textContent===t)
        .map(n=>({ sequence:n._seq, speaker:n.dataset.speaker })),text);
      check("两页各收到一条 " + (text === question ? "公开问题" : "模拟回复") + (p === a ? " A" : " B"),
        bubbles.length === 1 && bubbles[0].speaker === (text === question ? "PLAYER" : "SEAT_AI"));
      return bubbles[0].sequence;
    }));
    assert.ok(Number.isSafeInteger(ids[0]) && ids[0] > 0 && ids[0] === ids[1]);
  }
  async function approveDevice() {
    step("approve");
    if (firstSave) await a.click("#entry-ai-connect");
    else {
      await a.click("#nav-settings");
      await a.click("#agent-connect");
    }
    const opened = a.context().waitForEvent("page");
    await a.click("#agent-approval-link");
    const approval = await opened;
    await approval.getByRole("button", { name: "允许连接", exact: true }).click();
    if (impact) await a.click("#agent-game-session-create");
    await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
    if (!firstSave) {
      if (onRequest) await a.selectOption("#ai-usage select", "on_request");
      await a.locator("#ai-usage input").first().fill(String(expectedCalls));
      await a.getByRole("button", { name: "保存下次接入预算", exact: true }).click();
    }
    await approval.close();
  }
  async function rebindSeat(nextRevision) {
    step("manual-rebind");
    const previous = agent.active;
    await a.click("#studio-seat-link");
    if (impact) check("从工作室查看本席连接，预选所见版本且没有代替本人勾选授权",await a.isChecked("#model-reviewed") &&
      (await a.innerText("#model-reviewed-label")).includes("第 " + nextRevision + " 版") && !await a.isChecked("#model-consent"));
    check("查看本席连接展开手动接入，不代替撤销", await a.isVisible("#model-unbind") &&
      await a.locator("#model-manual-controls").evaluate(el => el.open) && await a.isVisible("#model-consent") &&
      !!previous && agent.active === previous && bindRequests === 1 && activations === 1 && unbindRequests === 0 &&
      (await machine(a)).agent_connection.driver_ready);
    const expectedId = (await machine(a)).model_connection.binding_id;
    const sent = a.waitForRequest(req => new URL(req.url()).pathname === "/api/model/unbind");
    await a.click("#model-unbind");
    check("只撤销点击时的本席绑定", !!expectedId && (await sent).postDataJSON().expected_binding_id === expectedId);
    await a.locator("#model-connection-feedback").filter({ hasText: "已肯定撤销" }).waitFor();
    const consent = a.locator("#model-consent");
    await a.waitForFunction(() => document.activeElement === document.querySelector("#model-consent"));
    check("撤销后聚焦未勾选的同意框，本人确认之前不重新绑定", await consent.isVisible() && await consent.isEnabled() &&
      !await consent.isChecked() && await a.isDisabled("#model-connect-seat") && agent.active === null &&
      unbindRequests === 1 && bindRequests === 1 && activations === 1);
    if (firstSave) await shot(a, "waiting-consent", "#model-seat-connection");
    await consent.check();
    await a.click("#model-connect-seat");
    await a.waitForFunction(n => {
      const state = JSON.parse(window.render_game_to_text());
      return state.agent_connection.driver_ready && state.ai_studio.seat_profile_revision === n;
    }, nextRevision);
    await a.click("#nav-studio");
    check("本人手动接入后显示新版并收起换版提示", await a.isHidden("#studio-reconnect") &&
      (await a.innerText("#ai-adopted-version")).includes("第 " + nextRevision + " 版") &&
      agent.active?.profileSnapshot?.revision === nextRevision && agent.active !== previous &&
      bindRequests === 2 && activations === 2 && unbindRequests === 1);
  }
  async function firstProfile() {
    step("empty-device");
    await a.click("#route-create");
    await approveDevice();
    check("新玩家批准设备后仍无档案或席位", agent.device.readAiProfile() === null &&
      agent.active === null && bindRequests === 0 && activations === 0);
    step("default-seat");
    await a.click("#agent-to-game");
    await a.selectOption("#create-game", "zhajinhua");
    await a.fill("#create-player", "azure");
    await a.click("#entry-ai-customize");
    check("创建炸金花时自定义搭档直达炸金花设置", await a.getAttribute("#ai-zhajinhua-tab","aria-selected") === "true" &&
      agent.device.readAiProfile() === null && bindRequests === 0);
    await a.click("#studio-to-game");
    check("回到原建房表单并聚焦创建，不代为提交", await a.inputValue("#create-game") === "zhajinhua" &&
      await a.inputValue("#create-player") === "azure" && await a.locator("#create-form [type=submit]").evaluate(el => el === document.activeElement)
      && await a.isHidden("#scope-gate"));
    await a.click("#route-join");
    await a.click("#entry-ai-customize");
    check("待加入游戏未知时编辑全局搭档", await a.getAttribute("#ai-global-tab","aria-selected") === "true");
    await a.click("#studio-to-game");
    check("加入页还没邀请码时焦点回到邀请码", await a.locator("#join-code").evaluate(el => el === document.activeElement));
    await a.click("#route-create");
    await a.selectOption("#create-game", "holdem");
    await a.fill("#create-player", "azure");
    await a.click("#create-form [type=submit]");
    await a.locator("#scope-without-ai").waitFor();
    check("已批准设备可选择带默认搭档落座", !await a.isChecked("#scope-without-ai"));
    check("确认前能看到已保存的预算和宿主", /Codex.*标准.*每手最多 3 次.*整场最多 30 次/.test(await a.innerText("#scope-ai-help")));
    await a.click("#scope-setup");
    check("核对预算不绑定、不落座或私测", await a.isVisible("#ai-usage") && await a.isHidden("#scope-gate") &&
      await a.locator("#ai-usage select").evaluate(el => el === document.activeElement) &&
      !agent.active && !privateRequests && !bindRequests);
    await a.selectOption("#ai-usage select","on_request");
    await a.locator("#ai-usage input").first().fill("2");
    await a.getByRole("button", { name: "保存下次接入预算", exact: true }).click();
    await a.click("#agent-to-game");
    await a.click("#create-form [type=submit]");
    check("返回确认仍需主动落座且展示新预算", /仅我提问.*每手最多 2 次/.test(await a.innerText("#scope-ai-help")) &&
      !agent.active && !privateRequests && !bindRequests);
    await shot(a, "entry-budget", "#scope-gate .scope-box");
    await a.click("#scope-accept");
    await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
    const original = agent.active;
    check("本席已接入默认搭档且无保存版本", !!original && original.profileSnapshot === undefined &&
      (await machine(a)).ai_studio.seat_profile_revision === null && agent.device.readAiProfile() === null &&
      bindRequests === 1 && activations === 1);
    step("first-save");
    await a.click("#nav-studio");
    await a.click("#ai-profile-read");
    await a.waitForFunction(() => !document.querySelector("#ai-profile-save").disabled);
    await a.click("#ai-global-tab");
    await a.fill("#ai-profile-name", "初代搭档");
    if (impact) await a.selectOption("#ai-global-style", "witty");
    check("首份草稿未保存前不显示换版提示", await a.isHidden("#studio-reconnect"));
    await a.click("#ai-profile-save");
    await revision(1);
    await a.locator("#studio-seat-link").waitFor();
    const hint = await a.innerText("#studio-reconnect-hint");
    check("保存第 1 版不打断默认搭档，明确标出两个版本", hint.includes("默认搭档") && hint.includes("第 1 版") &&
      agent.device.readAiProfile()?.revision === 1 && agent.active === original && original.profileSnapshot === undefined &&
      (await machine(a)).ai_studio.seat_profile_revision === null);
    if (impact) {
      const text = await a.innerText("#studio-impact");
      check("默认搭档换成首版，分开列出未附加风格和新设置", /德州扑克.*桌面转发/.test(text) &&
        text.includes("未附加风格 → 毒舌牌友") && text.includes("昵称") && text.includes("文字头像") &&
        !text.includes("初代搭档") && !historyRequests && profileWrites === 1);
    }
    await shot(a, "first-versions", "#ai-archive");
    await rebindSeat(1);
    check("新接入的本席使用保存的昵称，未自动建第二版", agent.active.profileSnapshot.identity.name === "初代搭档" &&
      agent.device.readAiProfile().revision === 1 && agent.active.profileSnapshot.game_id === "holdem");
    if (impact) await checkSeatImpact();
  }
  async function checkSeatImpact() {
    step("compare-active");
    const seat = agent.active;
    await a.click("#ai-zhajinhua-tab");
    await a.selectOption("#ai-zhajinhua-style","quiet");
    await a.click("#ai-profile-save");
    await revision(2);
    check("只改炸金花，不提示德扑必须换版", (await a.innerText("#studio-impact")).includes("无需为此换版") &&
      !await a.textContent("#studio-impact-ignored") && !historyRequests && seat === agent.active);
    await a.click("#ai-global-tab");
    await a.fill("#ai-profile-persona","LOCAL_DRAFT");
    await a.click("#ai-profile-save");
    await revision(3);
    await a.locator("#studio-impact-read").waitFor();
    check("旧版本缺席时不自行读取，也不沿用前一次提示", !historyRequests &&
      !await a.textContent("#studio-impact-title") && await a.isHidden("#studio-impact"));
    await a.fill("#ai-profile-name","保留我的编辑");
    await a.setViewportSize({width:320,height:660});
    await a.click("#studio-impact-read");
    await a.locator("#studio-impact").waitFor();
    const text = await a.innerText("#studio-impact");
    check("手动核对只读当前席所用的旧版，忽略未保存修改、其他游戏和桌面收不到的人格", historyRequests === 1 &&
      text.includes("无需为此换版") && text.includes("人格提示词") && !/LOCAL_DRAFT|保留我的编辑|昵称|惜字如金/.test(text) &&
      profileWrites === 3 && agent.active === seat && await a.inputValue("#ai-profile-name") === "保留我的编辑");
    check("小屏提示未溢出", await fit(a) && await a.locator("#studio-impact").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot(a,"ignored-320","#studio-reconnect");
    await a.selectOption("#ai-global-insight","price");
    await a.click("#nav-game");
    await a.click("#nav-studio");
    check("有在桌搭档时能回到计算设置，未换版或自动读写", await a.isVisible("#studio-resume") &&
      (await a.innerText("#studio-resume-label"))==="全局档案 · 计算辅助" && historyRequests===1 &&
      profileWrites===3 && seat===agent.active);
    await a.click("#ai-zhajinhua-tab");
    await a.click("#studio-resume");
    check("从另一款游戏继续编辑只定位之前的全局下拉框", await a.isHidden("#studio-resume-panel") &&
      await a.locator("#ai-global-insight").evaluate(n=>n===document.activeElement && n.value==="price") &&
      await a.getAttribute("#ai-global-tab","aria-selected")==="true" && await fit(a));
    await a.click("#ai-profile-save");
    await revision(4);
    await a.click("#nav-game");
    await a.click("#nav-studio");
    check("档案保存后不再提示旧的编辑位置", await a.isHidden("#studio-resume-panel") &&
      !await a.textContent("#studio-resume-label") && profileWrites===4 && seat===agent.active);
    // An explicit save from another window races the request to compare.
    const newer = agent.device.readAiProfile().content;
    newer.companion.insight = "equity";
    agent.device.saveAiProfile(newer,{expectedRevision:4});
    await a.fill("#ai-profile-persona","等我处理冲突");
    await a.click("#nav-game");
    await a.click("#nav-studio");
    check("已编辑的全局人格可继续，入口不泄露内容", await a.isVisible("#studio-resume") &&
      (await a.innerText("#studio-resume-label"))==="全局档案 · 人格提示词" &&
      !(await a.innerText("#studio-resume-panel")).includes("等我处理冲突"));
    check("冲突发现前只对照本页读过的第四版，不回显人格", await a.isVisible("#studio-draft-impact") &&
      /第 4 版/.test(await a.innerText("#studio-draft-impact")) &&
      !/等我处理冲突/.test(await a.innerText("#studio-draft-impact")));
    await a.click('#studio-draft-impact button[data-draft-game="holdem"][data-draft-field="persona"]');
    check("从冲突前的对照跳到全局人格，仅改变位置", await a.isVisible("#studio-draft-return") &&
      await a.locator("#ai-profile-persona").evaluate(item=>document.activeElement === item) &&
      historyRequests === 1 && profileWrites === 4);
    await a.click("#studio-impact-read");
    await a.locator("#studio-draft-stale").filter({hasText:"档案版本已变化"}).waitFor();
    check("另一页抢先保存后不展示旧差异、不重试，保留编辑", historyRequests === 2 && profileWrites === 4 &&
      await a.isHidden("#studio-resume-panel") && !await a.textContent("#studio-resume-label") &&
      await a.isHidden("#studio-impact") && await a.isHidden("#studio-impact-read") &&
      !await a.locator("#studio-draft-return, [data-draft-target]").count() &&
      (await a.innerText("#studio-reconnect-hint")).includes("本席仍用第 1 版") &&
      (await a.innerText("#ai-archive")).match(/重新读取/g)?.length === 1 &&
      await a.locator("#ai-archive-title").evaluate(title => {
        const range = document.createRange();
        range.selectNodeContents(title);
        return range.getClientRects().length === 1;
      }) && await fit(a) &&
      await a.inputValue("#ai-profile-persona") === "等我处理冲突" && seat === agent.active);
    check("冲突时撤下草稿摘要，保存与恢复均停止，保留读取入口",
      await a.isHidden("#studio-draft-impact") && !(await a.textContent("#studio-draft-impact")) &&
      await a.isVisible("#studio-draft-stale") && await a.isDisabled("#ai-profile-save") &&
      await a.isDisabled("#ai-profile-restore") && await a.isEnabled("#ai-profile-read"));
    await shot(a,"draft-conflict","#ai-archive");
    await a.click("#ai-profile-read");
    await revision(5);
    const updatedDraft = await a.innerText("#studio-draft-impact");
    check("重读第五版后恢复草稿对照，计算从新保存值比向保留的草稿", await a.isHidden("#studio-draft-stale") &&
      /第 5 版/.test(updatedDraft) && updatedDraft.includes("跟注成本和随机对手胜率估算 → 跟注成本") &&
      await a.isEnabled("#ai-profile-save") && profileWrites === 4);
    await a.click("#studio-impact-read");
    await a.locator("#studio-impact").waitFor();
    const fresh = await a.innerText("#studio-impact");
    check("重新读取后核对这席与最新保存版，草稿与用量不变", historyRequests === 3 && profileWrites === 4 &&
      fresh.includes("关闭 → 跟注成本和随机对手胜率估算") && fresh.includes("人格提示词") &&
      !fresh.includes("等我处理冲突") && await a.inputValue("#ai-profile-persona") === "等我处理冲突" &&
      agent.active === seat && !seat.runner.usage().calls && await fit(a));
    await shot(a,"latest-320","#studio-reconnect");
    step("review-bind");
    const guard=a.locator("#model-reviewed"), consent=a.locator("#model-consent");
    await a.click("#studio-seat-link");
    check("从换版核对页只选择对应版本，不代替本人同意或撤销", await guard.isVisible() && await guard.isChecked() &&
      !await consent.isChecked() && (await a.innerText("#model-reviewed-label")).includes("第 5 版") &&
      agent.active === seat && unbindRequests===1);
    await a.click("#model-unbind");
    await a.waitForFunction(() => document.activeElement === document.querySelector("#model-consent"));
    await consent.check();
    await guard.uncheck();
    check("更改档案限制需要重新确认", !await consent.isChecked() && await a.isDisabled("#model-connect-seat"));
    await guard.check();
    await consent.check();
    const latest=agent.device.readAiProfile().content;
    latest.global.name = "新版搭档";
    agent.device.saveAiProfile(latest,{expectedRevision:5});
    await a.click("#model-connect-seat");
    await a.locator("#model-connection-error").filter({hasText:"已停止接入"}).waitFor();
    check("第六版抢先保存，未向桌面发送配置、签发令牌或恢复勾选", !await consent.isChecked() &&
      await guard.isChecked() && await a.isDisabled("#model-connect-seat") && bindRequests===2 && activations===2 &&
      configurations===2 && !agent.active && await fit(a));
    await shot(a,"changed-320","#model-seat-connection");
    await a.click("#model-review-back");
    check("冲突可直接定位到读取档案，未自动读写", await a.locator("#ai-profile-read").evaluate(el=>document.activeElement===el)
      && (await machine(a)).ai_studio.saved_revision===5 && !agent.active && profileWrites===4);
    await a.click("#ai-profile-read");
    await revision(6);
    check("回工作室读取最新版本仍保留编辑", await a.inputValue("#ai-profile-persona")==="等我处理冲突");
    await a.click("#studio-seat-link");
    check("重新核对后收起旧冲突信息", await a.isHidden("#model-connection-error") &&
      !await a.textContent("#model-connection-error") && await a.isHidden("#model-review-back"));
    check("已核对第六版，但仍须本人发起",await guard.isChecked() && !await consent.isChecked() &&
      (await a.innerText("#model-reviewed-label")).includes("第 6 版") && bindRequests===2 && configurations===2);
    await consent.check();
    await a.click("#model-connect-seat");
    await a.waitForFunction(()=>JSON.parse(window.render_game_to_text()).ai_studio.seat_profile_revision===6);
    check("主动接入第六版，未采用未保存的编辑，版本核对只用一次", !await guard.isChecked() && !await consent.isChecked() &&
      agent.active.profileSnapshot.identity.name==="新版搭档" && agent.active.profileSnapshot.identity.persona==="LOCAL_DRAFT" &&
      agent.active.profileSnapshot.revision===6 && activations===3 && configurations===3 &&
      profileWrites===4 && !report.evaluation_attempts);
  }
  async function playScenario() {
    const draft = "#ai-archive #studio-draft-impact";
    const change = (game, field) => draft + ` button[data-draft-game="${game}"][data-draft-field="${field}"]`;
    const back = "#studio-draft-return";
    const selected = async scope => await a.getAttribute("#ai-" + scope + "-tab", "aria-selected") === "true";
    const focused = selector => a.locator(selector).evaluate(el => el === document.activeElement);
    const pokerStyle = change("holdem", "style"), pokerInsight = change("holdem", "insight");
    const readRows = async () => {
      const region = a.locator(draft);
      const rows = ["holdem", "zhajinhua"].map(game => region.locator("#studio-draft-" + game));
      assert.ok(await region.isVisible() && await rows[0].isVisible() && await rows[1].isVisible());
      assert.doesNotMatch(await region.textContent(), /LOCAL_DRAFT|全能搭档|小金花/);
      return Promise.all(rows.map(row => row.innerText()));
    };
    step("offline-trial");
    await a.click("#nav-studio");
    await a.click("#ai-holdem-tab");
    await a.click("#ai-trial summary");
    await a.selectOption("#ai-trial-sample", "3");
    check("同花顺公共牌单挑均分", (await a.locator("#ai-trial-output dd").allTextContents()).join("/") === "0%/100%/50%");
    await a.selectOption("#ai-trial-players", "3");
    check("四席共同平分", (await a.locator("#ai-trial-output dd").last().textContent()).includes("25%"));
    await a.click("#ai-zhajinhua-tab");
    await a.selectOption("#ai-trial-sample", "1");
    check("闷牌不估算", (await a.innerText("#ai-trial-output")).includes("闷牌不能估算"));
    check("离线练习未创建档案和席位", agent.device.readAiProfile() === null && agent.active === null);
    await approveDevice();
    step("editing");
    await a.click("#nav-studio"); await a.click("#ai-profile-read");
    await a.waitForFunction(() => !document.querySelector("#ai-profile-save").disabled);
    await a.click("#ai-global-tab");
    if (draftImpact) {
      const hint = a.locator("#ai-builtins #ai-tool-scope-hint");
      const notice = await hint.innerText();
      check("首次编辑前提示两款游戏的默认风格", await hint.isVisible() &&
        ["自然", "德州扑克", "炸金花"].every(word => notice.includes(word)));
      await a.click("#ai-holdem-tab");
      await a.selectOption("#ai-holdem-insight", "price");
      const [poker, three] = await readRows();
      check("只开德扑计算，两款游戏均启用自然风格，炸金花不附加报价",
        poker.includes("自然") && poker.includes("跟注成本") && three.includes("自然") && !three.includes("跟注成本"));
      await shot(a, "draft-first-price", draft);
      await a.selectOption("#ai-holdem-insight", "");
      await a.click("#ai-global-tab");
    }
    await a.fill("#ai-profile-name", "全能搭档");
    await a.fill("#ai-profile-persona", "LOCAL_DRAFT");
    await a.selectOption("#ai-global-style", "witty");
    await a.selectOption("#ai-global-insight", "equity");
    if (draftImpact) check("全局风格和计算均传到两个游戏的草稿摘要",
      (await readRows()).every(row => row.includes("毒舌牌友") && row.includes("胜率估算")));
    await a.click("#ai-holdem-tab");
    await a.selectOption("#ai-holdem-style", "analyst");
    await a.selectOption("#ai-trial-sample", "0");
    await a.selectOption("#ai-trial-players", "1");
    check("德扑覆盖风格并继承计算", (await a.innerText("#ai-tool-hint")).includes("数字") && await a.inputValue("#ai-holdem-insight") === "");
    await shot(a, "holdem-analysis", "#ai-builtins");
    await a.click("#ai-zhajinhua-tab");
    check("第二游戏继承全局身份", await a.innerText("#ai-preview-name") === "全能搭档");
    await a.uncheck("#ai-zhajinhua-inherit-name");
    await a.fill("#ai-zhajinhua-name", "这是一段肯定超过十个字的名字");
    check("第二游戏长昵称被拒绝", await a.isDisabled("#ai-profile-save"));
    if (draftImpact) check("无效草稿不沿用之前的影响摘要", await a.isHidden(draft));
    await a.fill("#ai-zhajinhua-name", "小金花");
    await a.selectOption("#ai-zhajinhua-style", "coach");
    await a.check("#ai-zhajinhua-behavior-custom");
    await a.fill("#ai-zhajinhua-max-speeches", "4");
    await a.fill("#ai-zhajinhua-max-wait", "20");
    check("第二游戏身份和行为预览", await a.innerText("#ai-preview-name") === "小金花" && (await a.innerText("#ai-tool-hint")).includes("新手"));
    await a.setViewportSize({ width: 390, height: 844 });
    check("窄屏没有横向溢出", await fit(a));
    await shot(a, "zhajinhua-mobile", "#ai-builtins");
    if (draftImpact) {
      await a.setViewportSize({ width: 320, height: 780 });
      const [poker, three] = await readRows();
      check("分别显示两款游戏的专属风格和继承的计算，隐藏人格和昵称正文",
        poker.includes("数据派") && three.includes("陪练教练") &&
        [poker, three].every(row => row.includes("胜率估算") && !row.includes("毒舌牌友")));
      check("320 像素宽度下保存区和游戏摘要没有横向溢出", await fit(a) &&
        await a.locator(draft).evaluate(el => [el.closest("#ai-archive"), el, ...el.querySelectorAll("[id^=studio-draft-]")]
          .every(node => !node.getClientRects().length || node.scrollWidth <= node.clientWidth + 1)));
      await shot(a, "draft-before-save-320", "#ai-archive");
      step("draft-locate");
      await a.locator(pokerStyle).press("Enter");
      check("键盘从炸金花的保存区定位到德扑专属风格", await selected("holdem") &&
        await focused("#ai-holdem-style") && await a.inputValue("#ai-holdem-style") === "analyst" &&
        await a.isVisible(back) && (await a.innerText(back)).includes("返回保存前对照") && await fit(a));
      await a.click(back);
      check("返回后恢复炸金花页签和原风格变动的焦点", await selected("zhajinhua") &&
        await focused(pokerStyle) && await a.isHidden(back));
      await a.click(pokerInsight);
      check("德扑继承计算时定位到全局实际选项", await selected("global") &&
        await focused("#ai-global-insight") && await a.inputValue("#ai-global-insight") === "equity" &&
        await a.inputValue("#ai-holdem-insight") === "" && await fit(a));
      await shot(a, "draft-source-320");
      await a.selectOption("#ai-global-insight", "price");
      await a.click(back);
      check("修改后返回重绘的计算变动，两款游戏都保留新值和原有身份", await selected("zhajinhua") &&
        await focused(pokerInsight) && (await readRows()).every(row => row.includes("跟注成本") && !row.includes("胜率估算")) &&
        await a.inputValue("#ai-zhajinhua-name") === "小金花" && await a.inputValue("#ai-profile-persona") === "LOCAL_DRAFT");
      await a.click(pokerInsight);
      await a.selectOption("#ai-global-insight", "equity");
      await a.click(back);
      const nickname = change("zhajinhua","name");
      await a.click(nickname);
      check("昵称定位专属输入，保留当前继承选择", await focused("#ai-zhajinhua-name") &&
        !await a.isChecked("#ai-zhajinhua-inherit-name") && await fit(a));
      await a.fill("#ai-zhajinhua-name", "");
      await a.click(back);
      check("无效草稿返回时聚焦原因，不显示旧对照也不保存", await focused("#ai-draft-error") &&
        await a.isHidden(draft) && await a.isDisabled("#ai-profile-save") && !profileWrites);
      await a.fill("#ai-zhajinhua-name", "小金花");
      await a.click(change("zhajinhua","max_wait_ms"));
      check("等待时间定位到本游戏数字框，不切换行为模式", await focused("#ai-zhajinhua-max-wait") &&
        await a.inputValue("#ai-zhajinhua-max-wait") === "20" && await a.isChecked("#ai-zhajinhua-behavior-custom"));
      await a.click("#ai-modules-tab");
      check("手动切换标签清除定位", !await a.locator("#studio-draft-return, [data-draft-target]").count());
      await a.click("#ai-module-add");
      const moduleName = '#ai-module-list [data-field="name"]';
      await a.fill(moduleName, "本地测试模块");
      await a.fill('#ai-module-list [data-field="text"]', "只保留在草稿");
      await a.selectOption('#ai-module-list [data-field="scope"]', "holdem");
      await a.click("#ai-zhajinhua-tab");
      await a.click(change("holdem","modules"));
      check("跳转到生效的模块，不回显模块名称或内容", await focused(moduleName) && await selected("modules") &&
        !/本地测试模块|只保留在草稿/.test(await a.textContent(draft)) && await fit(a));
      await a.click("#ai-module-list [data-remove]");
      await a.click(back);
      check("移除刚定位的模块后仍可回到原标签和剩余变动", await focused(draft) &&
        await selected("zhajinhua") && !await a.locator(change("holdem","modules")).count() && await fit(a));
      check("编辑和切换游戏没有触发保存、历史读取、私测或接入", !profileWrites && !historyRequests &&
        !privateRequests && !report.evaluation_attempts && !activations && !bindRequests && !agent.device.readAiProfile());
    }
    await a.setViewportSize({ width: 1360, height: 920 });
    step("save");
    await a.click("#ai-profile-save");
    await revision(1);
    const saved = agent.device.readAiProfile();
    check("保存 v3 档案及三个作用域", saved.schema === "tokengold.ai.profile.v3" &&
      saved.content.games.zhajinhua.identity.name === "小金花" && saved.content.games.zhajinhua.behavior.max_public_speeches_per_hand === 4 &&
      saved.content.games.holdem.companion.style === "analyst" && saved.content.companion.insight === "equity");
    if (draftImpact) check("首版保存后收起影响摘要", await a.isHidden(draft) && profileWrites === 1);
    await a.selectOption("#ai-zhajinhua-style", "quiet");
    if (draftImpact) {
      const [poker, three] = await readRows();
      check("仅改炸金花时德扑保持不变，摘要对照首版和新风格",
        poker.includes("不变") && !poker.includes("惜字如金") && /陪练教练.*→.*惜字如金/s.test(three));
      await shot(a, "draft-one-game", draft);
      step("draft-return");
      await a.setViewportSize({ width: 320, height: 780 });
      await a.click("#ai-holdem-tab");
      await a.selectOption("#ai-holdem-style", "coach");
      await a.click("#ai-zhajinhua-tab");
      await a.click(pokerStyle);
      await a.selectOption("#ai-holdem-style", "analyst");
      await a.click(back);
      const threeStyle = change("zhajinhua", "style");
      check("德扑改回原值后返回剩余对照，不聚焦已消失的按钮", await selected("zhajinhua") &&
        await focused(draft) && !await a.locator(pokerStyle).count() && await a.isVisible(threeStyle));
      await a.click(threeStyle);
      await a.selectOption("#ai-zhajinhua-style", "coach");
      await a.click(back);
      check("最后一项差异消失时回到档案标题，不自行保存或接入", await focused("#ai-archive-title") &&
        await a.isHidden(draft) && await a.isHidden(back) && await selected("zhajinhua") && await fit(a) &&
        profileWrites === 1 && !historyRequests && !privateRequests && !activations && !bindRequests && !report.evaluation_attempts);
      await a.selectOption("#ai-zhajinhua-style", "quiet");
      await a.setViewportSize({ width: 1360, height: 920 });
      step("save");
    }
    await a.click("#profile-lab summary");
    await a.selectOption("#lab-game", "zhajinhua");
    check("版本对比能看到风格差异", (await a.innerText("#profile-lab")).includes("说话风格"));
    await a.click("#ai-profile-save");
    await revision(2);
    if (draftImpact) check("第二版保存后收起影响摘要", await a.isHidden(draft) && profileWrites === 2);
    await a.locator(".studio-history:has(#ai-profile-restore) summary").click();
    await a.fill("#ai-restore-revision", "1");
    await a.click("#ai-profile-restore");
    await a.click("#local-accept");
    await revision(3);
    if (draftImpact) check("恢复后无残留草稿摘要，累计只有两次保存和一次恢复",
      await a.isHidden(draft) && profileWrites === 3 && !privateRequests && !report.evaluation_attempts);
    check("恢复不会改变原版", await a.inputValue("#ai-zhajinhua-style") === "coach"
      && agent.device.readAiProfileRevision(saved.profile_id, 3, 1).content.games.holdem.companion.style === "analyst");
    step("seat");
    await a.click("#nav-profile");
    await a.check("#hand-library-save");
    await a.locator(".library-status").filter({ hasText: "已开启" }).waitFor();
    await a.click("#nav-game");
    await a.click("#route-create");
    await a.selectOption("#create-game", "zhajinhua");
    await a.fill("#create-player", "azure");
    await a.click("#create-form [type=submit]");
    check("新桌默认遵照设备授权", !await a.isChecked("#scope-without-ai"));
    if (onRequest) {
      await a.check("#scope-without-ai");
      await a.keyboard.press("Escape");
      await a.fill("#create-player","azure2");
      await a.click("#create-form [type=submit]");
      check("创建者改昵称重开，保留手动且不发起接入", await a.isChecked("#scope-without-ai") &&
        await a.isHidden("#scope-setup") && !bindRequests);
      await a.click("#scope-decline");
      await a.fill("#create-player", "azure");
      await a.click("#create-form [type=submit]");
      await shot(a, "no-ai", "#scope-gate .scope-box");
    }
    await a.click("#scope-accept");
    const waitOff = page => page.waitForFunction(() => document.getElementById("ai-toggle").getAttribute("aria-pressed") === "true" &&
      !document.getElementById("table-main").hidden && document.getElementById("scope-gate").hidden);
    if (onRequest) {
      await waitOff(a);
      await a.evaluate(() => window.advanceTime(1));
      const conn = (await machine(a)).agent_connection;
      check("已授权设备在不带助手的桌不绑定、不评估", conn.approved && conn.auto_seat_binding &&
        conn.device_driver_ready && !conn.driver_ready && bindRequests === 0 && agent.active === null
        && report.evaluations.length === 0 && await a.isHidden("#seat-connection-link"));
      await a.click("#ai-toggle");
    }
    await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).ai_studio.seat_profile_revision === 3);
    check("允许接入后仅绑定一次", bindRequests === 1);
    const code = await a.textContent("#invite-code");
    b = await page(390);
    await b.click("#route-join");
    await b.fill("#join-player", "jade"); await b.fill("#join-code", code);
    await b.click("#join-form [type=submit]");
    await b.check("#scope-without-ai");
    if (onRequest) {
      const payloads = [];
      await b.route("**/api/room/join", async route => {
        const body = route.request().postDataJSON();
        payloads.push([body.entry_key, body.without_ai]);
        const response = await route.fetch();
        if (payloads.length === 1 && response.ok()) return route.abort("connectionreset");
        return route.fulfill({ response });
      });
      await b.click("#scope-accept");
      await b.waitForSelector("#scope-error:not([hidden])");
      check("丢失回执后锁定本次选择", await b.isDisabled("#scope-without-ai") && await b.isChecked("#scope-without-ai"));
      await b.click("#scope-accept");
      await waitOff(b);
      check("手动重试使用原键与原选择", payloads.length === 2 && payloads[0][0] && payloads[0][0] === payloads[1][0]
        && payloads.every(item => item[1] === true) && beta.host.sessions.size === 2);
      await b.reload();
    } else await b.click("#scope-accept");
    await waitOff(b);
    check("邀请码加入尊重纯手动选择", (await b.innerText("#model-connection-state")).includes("已关闭") &&
      await b.isHidden("#seat-connection-link"));
    await a.waitForFunction(() => document.querySelector("#room-occupancy").textContent === "2 / 4");
    check("第二玩家只看见已采用的公开身份", (await machine(b)).seats.some(s => s.ai?.configuration?.name === "小金花")
      && !JSON.stringify(await machine(b)).includes("LOCAL_DRAFT"));
    step("ask");
    await Promise.all([a.click("#ready-toggle"), b.click("#ready-toggle")]);
    await a.waitForFunction(() => document.querySelector(".reaction-toggle").textContent.includes("问 AI"));
    await a.click("#sitout-toggle");
    await a.locator("#companion-remaining").filter({ hasText: "本手余 1 次" }).waitFor();
    if (onRequest) {
      check("开局不调用且有仅我提问标识", !report.evaluations.length && (await a.innerText("#companion-remaining")).includes("仅我提问"));
      const before = agent.active.runner.usage().skipped_mode;
      for (const [p, text] of [[b, "搭档，来句吐槽？"], [a, "这手先看看"]]) {
        await p.fill("#say-text", text); await p.click("#say-submit");
        await b.waitForFunction(t => document.getElementById("timeline").textContent.includes(t), text);
      }
      await a.waitForFunction(n => {
        const stat = document.getElementById("companion-stats").textContent;
        return Number(/模式或会话跳过 (\d+)/.exec(stat)?.[1]) > n;
      }, before);
      check("对方提问和本人闲聊未占用额度", !report.evaluations.length && agent.active.runner.usage().calls === 0);
    }
    await a.click("#companion-meter summary");
    check("用量只在本机本人席位更新", await b.isHidden("#companion-meter") &&
      (await a.innerText("#companion-stats")).includes(onRequest ? "沉默 0" : "沉默 1") && await b.innerText("#companion-stats") === "");
    await shot(a, "table-meter", ".timeline-area");
    if (growth) {
      for (const [width, height] of [[320,568],[844,390],[1180,488]]) {
        await a.setViewportSize({width,height});
        if (width <= 1080) await a.click("#open-table-chat");
        else await a.locator("#say-text").scrollIntoViewIfNeeded();
        check(width + " 展开助手用量仍可发言、提问和返回行动区",await a.evaluate(()=>{
          const panel = document.querySelector(".timeline-area");
          const inside = selector => {
            const node = document.querySelector(selector);
            const rect = node.getBoundingClientRect();
            return rect.top >= -1 && rect.bottom <= innerHeight+1 && rect.left >= -1 && rect.right <= innerWidth+1 &&
              node.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
          };
          return panel.scrollWidth <= panel.clientWidth+1 && ["#say-text","#say-submit",".reaction-toggle"].every(inside)
            && (innerWidth>1080 || inside("#return-to-action"));
        }));
        if (width === 320) {
          check("320 像素竖屏能读完本手用量和额度说明，同时保留桌聊区",await a.evaluate(()=>{
            const details=document.querySelector("#companion-meter > div");
            const list=document.getElementById("timeline");
            return details.scrollHeight<=details.clientHeight+1 && details.scrollWidth<=details.clientWidth+1 &&
              list.clientHeight>=72 && list.getBoundingClientRect().top>=details.getBoundingClientRect().bottom-1;
          }));
          await a.waitForFunction(()=>{
            const list=document.getElementById("timeline");
            return list.scrollHeight-list.scrollTop-list.clientHeight < 2;
          });
          await shot(a, "meter-mobile", ".timeline-area");
          check("缩小聊天区后本人和对方的最后一条仍贴底",await a.evaluate(()=>{
            const list=document.getElementById("timeline");
            return list.lastElementChild.getBoundingClientRect().bottom<=list.getBoundingClientRect().bottom+1;
          }));
        }
      }
      await a.setViewportSize({width:1360,height:920});
    }
    await a.click("#companion-meter summary");
    await a.fill("#say-text", "还没决定的草稿");
    await a.click(".reaction-toggle");
    await a.click(".question-option");
    check("点击仅预览", !((await b.innerText("#timeline")).includes(question)) && (await a.innerText(".reaction-hint")).includes(question));
    await shot(a, "question-menu", ".reaction-picker");
    await a.click(".reaction-send");
    await bothSee(question);
    await bothSee(answer);
    const targets = await Promise.all([a, b].map(async (p, i) => {
      const bubble = p.locator('.seat-bubble[data-speaker="SEAT_AI"]').filter({ hasText: answer });
      const button = bubble.locator(".seat-speech-link");
      await button.waitFor({ timeout: 4000 });
      assert.equal(await bubble.locator(".ai-badge").count(), 1);
      const sequence = Number(await button.getAttribute("data-sequence"));
      assert.ok(sequence > 0);
      if (i) await button.press("Enter");
      else await button.click();
      const original = p.locator('#timeline .bubble[data-speaker="SEAT_AI"]:focus');
      await original.waitFor({ timeout: 3000 });
      assert.equal(await original.evaluate(node => node._seq), sequence);
      assert.ok((await original.innerText()).includes(answer));
      return sequence;
    }));
    check("玩家提问后两页都能从搭档气泡定位同一条回复，区分同席玩家原话", targets[0] === targets[1]);
    check("双方聊天记录保留 AI 发言对应的手号", (await Promise.all([a,b].map(p =>
      p.locator('.bubble[data-speaker="SEAT_AI"] .bubble-hand').allTextContents()))).every(rows=>rows.includes("第 1 手")));
    await a.locator("#companion-remaining").filter({ hasText: "本手预算已用完" }).waitFor();
    await a.waitForFunction(() => document.getElementById("companion-hand").textContent.includes("可见发言 1 条"));
    check("本手评估和本人可见发言分别列示，对席不见评估数据",
      (await a.textContent("#companion-hand")).includes(onRequest ? "评估 1 次" : "评估 2 次") &&
      await b.textContent("#companion-hand") === "");
    check("用量到顶后隐藏提问并保留表情", await a.innerText(".reaction-toggle") === "☺ 表情"
      && (await a.textContent("#companion-stats")).includes("公开 1"));
    check("保留聊天草稿", await a.inputValue("#say-text") === "还没决定的草稿");
    check("模拟决策来自本手问题和闷牌局势", report.evaluations.some(e => e.blind && e.asked && e.published_attempt && e.revision === 3));
    step("settle");
    for (const action of ["look", "call", "compare"]) {
      const selector = '[data-action="' + action + '"]';
      const p = (await a.locator('#action-buttons ' + selector).count()) ? a : b;
      const { hand_id, revision } = (await machine(p)).hand;
      await p.click("#action-buttons " + selector);
      await Promise.all([a, b].map(q => q.waitForFunction(old => {
        const hand = JSON.parse(window.render_game_to_text()).hand;
        return hand?.hand_id === old.hand_id && hand.revision > old.revision;
      }, { hand_id, revision })));
    }
    await Promise.all([a,b].map(p => p.locator("#hand-result").waitFor()));
    check("比牌结果两页相同", await a.innerText("#result-winners") === await b.innerText("#result-winners"));
    await a.click("#open-review");
    check("回放显示比牌目标和出局者", /与.+比牌.*出局/.test(await a.innerText("#review-actions")));
    await shot(a, "comparison", "#review-actions");
    check("达到指定预算后不再请求", report.evaluations.length === expectedCalls && report.evaluations.filter(v => v.published_attempt).length === 1);
    step("rate-companion");
    const library = p => p.evaluate(() => Object.keys(localStorage)
      .filter(k => k.startsWith("tokengold.hand-library.v1.")).map(k => localStorage.getItem(k)));
    const stacks = () => Promise.all([a, b].map(p => p.locator("#seats .seat-chips > span:first-child .n").allTextContents()));
    const before = await stacks();
    const receipt = await a.inputValue("#review-receipt");
    const rating = "#hand-review #review-rating [data-rating='shorter']";
    await a.locator(rating).waitFor();
    check("未评价时不预选简短偏好", await a.getAttribute(rating, "aria-pressed") !== "true" &&
      !(await library(a)).join("").includes("shorter"));
    await a.click(rating);
    await a.locator(rating + '[aria-pressed="true"]').waitFor();
    const records = await library(a);
    check("本机牌谱只保存标签，排除对话、档案与玩家身份", records.length === 1 && records[0].includes('"shorter"') &&
      ![question, answer, "LOCAL_DRAFT", "小金花", "azure", "jade", "hole_cards", "profile_key"].some(t => records[0].includes(t)));
    check("本手评价不修改桌上筹码、复盘摘要或成长笔记", before.every(v => v.length === 2) &&
      JSON.stringify(before) === JSON.stringify(await stacks()) && await a.inputValue("#review-receipt") === receipt &&
      await a.inputValue("#review-note") === "");
    await b.click("#open-review");
    check("另一席看不到评价，未开启的牌谱不写入", await b.locator(rating + '[aria-pressed="true"]').count() === 0 &&
      !(await library(b)).length && !/shorter|想要简短/.test(JSON.stringify(await machine(b))) &&
      !(await b.innerText("#timeline")).includes("想要简短"));
    await b.click("#review-close");
    await a.click("#review-close"); await a.click("#nav-profile");
    await a.locator("#hand-library select").selectOption("zhajinhua");
    step("rating-preview");
    const selectedRating = "#hand-library .library-rating [data-rating='shorter'][aria-pressed='true']";
    await a.locator(selectedRating).waitFor();
    check("按游戏保留本人反馈及汇总", (await a.textContent("#hand-library .rating-summary")).includes("想要简短"));
    await a.setViewportSize({ width: 390, height: 844 });
    check("窄屏搭档评价与汇总无横向溢出", await fit(a));
    await shot(a, "rating-mobile", "#hand-library");
    await a.setViewportSize({ width: 1360, height: 920 });
    await a.click("#hand-library .library-rating [data-feedback-preview]");
    await a.locator("#pattern-proposal").waitFor();
    check("预览简短风格只对炸金花提出建议", (await a.innerText("#pattern-diff")).includes("惜字如金") &&
      await a.getAttribute("#ai-zhajinhua-tab", "aria-selected") === "true" && await a.inputValue("#ai-zhajinhua-style") === "coach");
    check("提供静态语气对照，原语气与当前草稿一致", await a.isVisible("#pattern-examples") &&
      (await a.innerText("#pattern-example-note")).includes("不调用模型") &&
      await a.textContent("#pattern-before") === await a.textContent("#ai-voice-example") &&
      (await a.textContent("#pattern-after")).length < (await a.textContent("#pattern-before")).length);
    await a.setViewportSize({ width: 390, height: 844 });
    check("窄屏对照可读", await fit(a) && await a.locator(".pattern-compare").evaluate(e =>
      e.scrollWidth <= e.clientWidth && e.children[0].getBoundingClientRect().bottom <= e.children[1].getBoundingClientRect().top));
    await shot(a, "voice-compare", "#pattern-proposal");
    await a.setViewportSize({ width: 1360, height: 920 });
    await a.click("#pattern-cancel");
    check("取消不覆盖原风格、全局或其他游戏", await a.inputValue("#ai-zhajinhua-style") === "coach" &&
      await a.inputValue("#ai-global-style") === "witty" && await a.inputValue("#ai-holdem-style") === "analyst");
    await a.click("#nav-profile");
    await a.locator(selectedRating).waitFor();
    step("insights");
    await a.click(".hand-insights summary");
    check("按游戏预览一手", await a.locator(".insight-bar").count() === 1);
    await a.locator(".insight-actions button").first().click();
    check("按玩家行动定位步骤", (await a.innerText(".library-current")).includes("我 · "));
    await shot(a, "insights", ".hand-insights");
    const proposal = a.getByRole("button", { name: "预览「跟注成本」", exact: true });
    await proposal.click();
    await a.locator("#pattern-proposal").waitFor();
    check("预览不修改工作室", await a.inputValue("#ai-zhajinhua-insight") === "" &&
      (await a.innerText("#pattern-diff")).includes("继承全局"));
    await a.click("#pattern-cancel");
    check("取消保留继承", await a.inputValue("#ai-zhajinhua-insight") === "");
    await a.click("#nav-profile"); await proposal.click();
    await shot(a, "pattern-draft", "#pattern-proposal");
    check("计算预览区分跟注成本和随机对手估算", (await a.innerText("#pattern-before")).includes("随机") &&
      !(await a.innerText("#pattern-after")).includes("随机") && (await a.innerText("#pattern-after")).includes("跟注"));
    await a.click("#pattern-apply");
    await a.click("#pattern-undo");
    check("撤销计算调整后恢复继承，保留全局计算", await a.inputValue("#ai-zhajinhua-insight") === "" &&
      await a.inputValue("#ai-global-insight") === "equity" && await a.isHidden("#pattern-applied"));
    await a.click("#nav-profile"); await proposal.click();
    await a.click("#pattern-apply");
    check("只有炸金花计算辅助改变", await a.inputValue("#ai-zhajinhua-insight") === "price" &&
      await a.inputValue("#ai-global-insight") === "equity" && await a.inputValue("#ai-holdem-insight") === "" &&
      await a.inputValue("#ai-zhajinhua-style") === "coach" && await a.inputValue("#ai-profile-persona") === "LOCAL_DRAFT");
    check("复盘没有额外模型、写档或更新本席", report.evaluations.length === expectedCalls && agent.device.readAiProfile().revision === 3 &&
      (await machine(a)).ai_studio.seat_profile_revision === 3);
    if (!growth) {
      await a.selectOption("#ai-zhajinhua-insight", "off");
      check("手动编辑使旧撤销失效", await a.isHidden("#pattern-applied") &&
        await a.inputValue("#ai-zhajinhua-insight") === "off" && agent.device.readAiProfile().revision === 3);
    } else {
      step("combine-and-save");
      await a.click("#nav-profile");
      await a.click("#hand-library .library-rating [data-feedback-preview]");
      await a.click("#pattern-apply");
      await a.click("#pattern-undo");
      check("撤销语气调整不覆盖先前的计算草稿", await a.inputValue("#ai-zhajinhua-style") === "coach" &&
        await a.inputValue("#ai-zhajinhua-insight") === "price");
      await a.click("#nav-profile");
      await a.click("#hand-library .library-rating [data-feedback-preview]");
      await a.click("#pattern-apply");
      check("偏好应用保留另一项草稿和其他游戏", await a.inputValue("#ai-zhajinhua-style") === "quiet" &&
        await a.inputValue("#ai-zhajinhua-insight") === "price" && await a.inputValue("#ai-global-style") === "witty" &&
        await a.inputValue("#ai-holdem-style") === "analyst" && await a.isHidden("#studio-reconnect"));
      await a.click("#pattern-archive");
      check("前往保存区只定位，不自动保存或调用", await a.locator("#ai-archive-title").evaluate(el => document.activeElement === el)
        && agent.device.readAiProfile().revision === 3 && report.evaluations.length === 1);
      await a.click("#ai-profile-save");
      await revision(4);
      await a.locator("#studio-seat-link").waitFor();
      check("保存后不再提供草稿撤销", await a.isHidden("#pattern-applied"));
      check("保存第 4 版不打断本席第 3 版", (await machine(a)).ai_studio.seat_profile_revision === 3 &&
        /第 3 版.*第 4 版/.test(await a.innerText("#studio-reconnect-hint")) && bindRequests === 1 &&
        report.evaluations.length === 1);
      if (impact) {
        const label = await a.innerText("#studio-impact");
        check("独立会话同时列出改动的语气和计算，未额外读取其他版本", /炸金花.*独立游戏会话/.test(label) &&
          label.includes("陪练教练 → 惜字如金") && label.includes("跟注成本和随机对手胜率估算 → 跟注成本") &&
          !label.includes("LOCAL_DRAFT") && !historyRequests && await fit(a));
        check("对手页没有本席换版信息", !await b.textContent("#studio-impact-changes") && await b.isHidden("#studio-reconnect"));
      }
      await shot(a, "versions", "#ai-archive");
      await rebindSeat(4);
      check("重新接入没有额外评估", report.evaluation_attempts === 1 && report.evaluations.length === 1);
      step("next-hand");
      await a.click("#nav-game");
      check("B 已自动续局，仅 A 需要重新准备", await b.getAttribute("#ready-toggle", "aria-pressed") === "true" &&
        await b.isDisabled("#ready-toggle") && await a.isEnabled("#ready-toggle"));
      await a.click("#ready-toggle");
      await a.waitForFunction(() => document.querySelector(".reaction-toggle").textContent.includes("问 AI"));
      await a.click("#sitout-toggle");
      await a.click(".reaction-toggle");
      await a.click(".question-option");
      await a.click(".reaction-send");
      await bothSee(nextAnswer);
      await a.locator("#seat-usage-link").filter({ hasText: "整场已调用 2/" }).waitFor();
      check("重接后沿用第一手已用额度", agent.active.runner.usage().calls === 2);
      const second = report.evaluations[1];
      check("第二手两种宿主提示均采用新偏好，没有评价标签", report.evaluations.length === 2 &&
        second.hand === 2 && second.asked && second.published_attempt && second.revision === 4 &&
        second.style === "quiet" && second.insight === "price");
      const fold = "#action-buttons [data-action=fold]";
      await (await a.isVisible(fold) ? a : b).click(fold);
      await Promise.all([a,b].map(p => p.locator("#hand-result").waitFor()));
      check("第二手两页结算一致且未自动追加评估", (await a.innerText("#result-winners")) === await b.innerText("#result-winners")
        && report.evaluations.length === 2 && !/想要简短|shorter/.test(JSON.stringify(await machine(b))));
    }
  }
  try {
    const activeFactory = impact ? require("./chat-guide-browser.cjs").syntheticGameSession(firstSave ? 0 : 1, driverFactory) : driverFactory;
    agent = new LocalAgent({ stateDirectory: path.join(tmp, "device"), port: 0 }, { driverFactory:activeFactory });
    await agent.start(); active = true;
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
    report.fixture = prepareAgentWebRoot(beta, agent, tmp);
    browser = await loadPlaywright().chromium.launch({ headless: true });
    a = await page(1360);
    a.on("request", req => {
      if (req.method() !== "POST") return;
      const { pathname } = new URL(req.url());
      if (req.postData()?.includes('"ai.configure"')) configurations++;
      if (pathname === "/api/model/bind") bindRequests++;
      if (pathname === "/api/model/unbind") unbindRequests++;
      if (pathname === "/v1/seats/activate") activations++;
      if (pathname === "/v1/profile/read" && req.postDataJSON()?.revision) historyRequests++;
      if (["/v1/profile/save", "/v1/profile/restore"].includes(pathname)) profileWrites++;
      if (["/v1/ai/test", "/v1/game-sessions/test"].includes(pathname)) privateRequests++;
    });
    if (firstSave) await firstProfile();
    else await playScenario();
    if (continuity) await swap.play({ a, b, agent, bothSee, machine });
    step("complete");
  } catch (error) {
    report.failures.push({ phase, error: error.message, stack: error.stack });
    if (a) await shot(a, "failure").catch(() => {});
  } finally {
    if (continuity) swap.release();
    const close = async fn => { try { await fn(); } catch (e) { report.failures.push(e.message); } };
    await close(async () => browser?.close());
    if (active) await close(async () => assert.ok((await agent.stop()).cleanup_ok));
    await close(async () => beta?.close());
    if (path.dirname(tmp) === output && path.basename(tmp).startsWith("fixture-")) {
      fs.rmSync(tmp, { force: true, recursive: true });
    }
  }
  report.requests = { bindRequests, unbindRequests, activations, privateRequests };
  if (impact || draftImpact) report.archive = { historyRequests, profileWrites, configurations };
  if (draftImpact) report.draft_impact = true;
  if (privateRequests || report.private_tests || report.evaluation_attempts !== (firstSave ? 0 : report.evaluations.length)) {
    report.failures.push("unexpected_model_attempt");
  }
  if (firstSave || growth) {
    const changed = firstSave && impact;
    const expected = continuity || changed ? 3 : 2;
    if (bindRequests !== expected || activations !== expected || unbindRequests !== (changed ? 2 : 1)) report.failures.push("unexpected_binding_count");
  }
  report.wall_ms = performance.now() - start;
  report.result = phase === "complete" && !report.failures.length ? "pass" : "fail";
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(report, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ result: report.result, checks: report.checks.length, phase, failures: report.failures.slice(0, 2) }));
  if (report.result !== "pass") process.exitCode = 1;
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
