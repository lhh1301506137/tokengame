"use strict";

// node test-support/desktop-continuity-browser.cjs <本版解压目录> <新记录目录> <holdem|zhajinhua>
// 两个隔离浏览器上下文、一台回环助手、内存钱包。模型接口只能使用下面的替身。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { collect } = require("../scripts/package-friends.cjs");
const { verifyPackage } = require("../scripts/friend-start.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { hand, snapshot, fold, outputDirectory } = require("./review-recovery-browser.cjs");
const { ask } = require("./companion-rejoin-browser.cjs");

const [source, target, game] = process.argv.slice(2);
assert.ok(source && target && ["holdem", "zhajinhua"].includes(game));
const root = path.resolve(source);
const entries = collect();
assert.equal(verifyPackage(root), entries.size - 1);
for (const [name, bytes] of entries) {
  assert.ok(fs.readFileSync(path.join(root, name)).equals(bytes), "解压文件不属于当前候选包 " + name);
}
const { startTable, packageVersion } = require(path.join(root, "scripts/friend-start.cjs"));
const { LocalAgent } = require(path.join(root, "src/agent/server.cjs"));
const { createApiDriverFactory } = require(path.join(root, "src/run-api-agent.cjs"));

const dir = outputDirectory(target);
const viewport = game === "holdem" ? { width: 1440, height: 960 } : { width: 1366, height: 768 };
const report = {
  game, viewport, version: packageVersion, matched: entries.size, phase: "init", ok: false,
  privateCalls: 0, evaluations: 0, realCalls: 0, errors: [],
};
const config = {
  endpoint: "https://api.example.invalid/private/v1/chat/completions", model: "trial-model-1",
  apiKey: "fake-" + randomUUID(),
};
const greeting = "已经在本机准备就绪。";
const speech = "桌上只剩气势，筹码倒还挺安静。";
const blocked = Promise.withResolvers(), entered = Promise.withResolvers();
const delayLeave = Promise.withResolvers(), sentLeave = Promise.withResolvers();
const pages = [], both = fn => Promise.all(pages.map(fn));
let browser, table, started = false, partnerRecords = 0, leaves = 0;

function noSecret(body) {
  assert.ok(!String(body).includes(config.apiKey) && !String(body).includes(config.endpoint), "模拟密钥或接口进入界面");
}
async function until(promise, label) {
  const deadline = new Promise((_, reject) => setTimeout(() => reject(new Error(label)), 6500).unref());
  await Promise.race([promise, deadline]);
}
async function picture(page, name) {
  await page.screenshot({
    path: path.join(dir, name + ".png"), animations: "disabled", maskColor: "#263b34",
    mask: [page.locator("#invite-code,#room-id,#join-code:visible,#share-text:visible,.seat-hole .card-face")],
  });
}
async function fakeProvider(url, options) {
  assert.ok(String(url) === config.endpoint && options.method === "POST" && options.redirect === "error");
  assert.ok(new Headers(options.headers).get("authorization") === "Bearer " + config.apiKey);
  noSecret(options.body);
  const data = JSON.parse(options.body);
  assert.ok(data.model === config.model && !data.tools && !data.stream);
  const testing = ["greeting", "cancel", "limited"].includes(report.phase);
  if (testing) report.privateCalls++;
  else report.evaluations++;
  if (report.privateCalls > 3 || report.evaluations > 1 || (!testing && report.phase !== "question")) {
    report.errors.push("unexpected-call");
    throw new Error("unexpected-call");
  }
  if (report.phase === "limited") return new Response("private " + config.apiKey + config.endpoint, { status: 429 });
  if (report.phase === "cancel") { entered.resolve(); await blocked.promise; }
  const content = testing ? greeting : JSON.stringify({ kind: "public_speech", text: speech });
  return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] });
}
const agent = new LocalAgent({ port: 7812, stateDirectory: path.join(dir, "device") },
  { driverFactory: createApiDriverFactory(config, { fetchImpl: fakeProvider }) });

async function newContext(side) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: false });
  ctx.setDefaultTimeout(11000);
  await denyWorkers(ctx, () => report.errors.push("worker"));
  ctx.on("page", page => {
    page.on("pageerror", () => report.errors.push("page"));
    page.on("download", () => report.errors.push("download"));
    page.on("console", msg => {
      if (msg.type() === "error" && /content security policy/i.test(msg.text())) report.errors.push("csp");
    });
  });
  await ctx.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (![table.origin, agent.origin].includes(url.origin)) {
      report.errors.push("unexpected-origin");
      return route.abort();
    }
    if (url.origin === table.origin && req.method() === "POST") {
      if (url.pathname === "/api/player/partner") {
        const body = req.postDataJSON();
        if (body.host === "api" && body.model === config.model) partnerRecords++;
        else report.errors.push("wrong-partner");
      }
      if (side === 0 && url.pathname === "/api/action" && req.postDataJSON().command === "seat.leave") {
        leaves++;
        const version = req.postDataJSON().params.expected_participation;
        if (!version || typeof version !== "string") report.errors.push("missing-participation");
        if (report.phase === "late-leave") { sentLeave.resolve(); await delayLeave.promise; }
      }
    }
    noSecret(req.url() + req.postData() + JSON.stringify(req.headers()));
    return route.continue();
  });
  return ctx;
}

async function openPage(ctx) {
  const p = await ctx.newPage();
  await p.goto(table.origin);
  if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
  return p;
}
async function manual(p) {
  await p.click("#nav-settings");
  if (!await p.isVisible("#agent-instance")) await p.click("#agent-manual-connection > summary");
}
async function reload(p, expected) {
  await p.reload();
  await p.waitForFunction(() => !!window.render_game_to_text);
  assert.equal(await p.inputValue("#agent-instance"), expected);
}
async function exerciseHistory(ctx) {
  report.phase = "history";
  const p = await openPage(ctx);
  await manual(p);
  await p.selectOption("#agent-instance", "api");
  await p.goBack();
  await reload(p, "api");
  await p.goForward();
  await reload(p, "api");
  await p.click("#nav-studio");
  await reload(p, "api");
  await p.click("#nav-game");
  for (const kind of ["secondary", "primary"]) {
    await manual(p);
    await p.selectOption("#agent-instance", kind);
    await p.goBack();
    await reload(p, kind);
  }
  const token = "a".repeat(43);
  // 只验证选择优先级。示例票据绝不送给电脑上可能运行的原生助手。
  await p.route("http://127.0.0.1:7810/**", route => route.abort());
  await manual(p);
  await p.selectOption("#agent-instance", "api");
  await p.fill("#agent-session-link", table.origin + "/?from=codex#tg-session=primary." + token);
  await p.locator("#agent-session-link").press("Enter");
  await p.waitForFunction(() => history.state?.tgSessionInstance === "primary");
  assert.ok(!await p.evaluate(s => JSON.stringify(history.state).includes(s) || !!location.hash || !!history.state.tgAgentInstance, token));
  await p.goBack();
  await reload(p, "primary");
  assert.equal(await p.inputValue("#agent-session-link"), "");
  assert.ok(!JSON.stringify(await p.evaluate(() => [history.state, localStorage, sessionStorage])).includes(token));
  assert.equal(report.privateCalls + report.evaluations, 0);
  await p.close();
  report.history = true;
}

async function setupApi(p) {
  report.phase = "authorize";
  await manual(p);
  await p.selectOption("#agent-instance", "api");
  await reload(p, "api");
  await p.click("#agent-connect");
  const [approval] = await Promise.all([p.context().waitForEvent("page"), p.click("#agent-approval-link")]);
  assert.equal(new URL(approval.url()).origin, agent.origin);
  const intro = await approval.innerText("body");
  noSecret(intro);
  assert.match(intro, /API/);
  assert.match(intro, /本席已知牌|底牌/);
  assert.match(intro, /计费|费用/);
  await approval.getByRole("button", { name: "允许连接", exact: true }).click();
  await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
  await approval.close();
  assert.equal(report.privateCalls, 0);
  assert.match(await p.innerText("#agent-detail-host"), /API/i);
  assert.equal(await p.innerText("#agent-detail-model"), config.model);
  for (const id of ["agent-test-message","agent-game-session-adopt","agent-session-link-form","agent-session-help"]) {
    assert.ok(!await p.isVisible("#" + id), id);
  }
  report.phase = "greeting";
  await p.click("#agent-test-ai");
  await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.device_ai_ready);
  const body = await p.innerText("body");
  noSecret(body);
  assert.ok(body.includes(greeting) && report.privateCalls === 1);
  assert.doesNotMatch(await p.textContent("#agent-test-meta"), /unknown|宿主额度/);
  await picture(p, "connection");
  await p.selectOption("#ai-usage select", "on_request");
  await p.locator("#ai-usage input").first().fill("1");
  await p.getByRole("button", { name: "保存下次接入预算", exact: true }).click();
  await p.click("#nav-game");
}

async function openTable() {
  let invite;
  for (const side of [0, 1]) {
    const ctx = await newContext(side);
    if (!side) await exerciseHistory(ctx);
    const p = await openPage(ctx);
    pages.push(p);
    if (!side) await setupApi(p);
    report.phase = side ? "join" : "create";
    const mode = report.phase;
    await p.click("#route-" + mode);
    if (side) await p.fill("#join-code", invite);
    else {
      await p.selectOption("#create-game", game);
      await p.selectOption("#create-max-seats", "2");
    }
    await p.fill("#" + mode + "-player", side ? "晚风" : "春山");
    await p.click("#" + mode + "-form [type=submit]");
    if (side) await p.check("#scope-without-ai");
    await p.click("#scope-accept");
    await p.waitForSelector("#scope-gate", { state: "hidden" });
    if (!side) {
      invite = await p.textContent("#invite-code");
      await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
      const policy = agent.active.runner.usage().policy;
      assert.equal(policy.mode, "on_request");
      assert.equal(policy.per_hand, 1);
    }
  }
}

async function exercisePrivateFailure(p) {
  const seat = agent.active, runner = seat.runner, device = agent.hostConnection;
  report.phase = "cancel";
  await p.click("#nav-settings");
  await p.click("#agent-test-ai");
  await until(entered.promise, "no simulated greeting");
  await p.click("#agent-cancel");
  blocked.resolve();
  await p.waitForFunction(() => document.getElementById("agent-error").textContent.includes("可能消耗"));
  if (!await p.isVisible("#agent-check")) {
    await p.locator("details").filter({ has: p.locator("#agent-check") }).locator(":scope > summary").first().click();
  }
  await p.click("#agent-check");
  await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
  assert.equal(report.privateCalls, 2);
  assert.ok(!(await p.innerText("body")).includes(greeting));
  assert.ok(agent.active === seat && seat.runner === runner);
  report.phase = "limited";
  await p.click("#agent-test-ai");
  await p.waitForFunction(() => document.getElementById("agent-error").textContent.includes("频率"));
  const seen = await p.innerText("body");
  noSecret(seen);
  assert.ok(seen.includes("可能计费") && seen.includes("仍在运行") && !seen.includes(greeting));
  assert.equal(await p.textContent("#agent-progress-label"), "3 / 4");
  assert.ok(agent.active === seat && seat.runner === runner && agent.hostConnection === device);
  assert.equal(runner.usage().calls, 0);
  assert.equal(report.privateCalls, 3);
  await picture(p, "private-rate");
  report.keptAfterFailure = true;
  await p.click("#nav-game");
}

async function recover(p) {
  report.phase = "deal";
  await both(page => page.click("#ready-toggle"));
  await both(page => hand(page, 1, "active"));
  const seat = agent.active, host = agent.hostConnection, runner = seat.runner, grant = seat.grant;
  const before = await snapshot(p), trace = [];
  const track = req => {
    const url = new URL(req.url());
    if (url.origin === agent.origin && req.method() === "POST") trace.push(url.pathname);
  };
  report.phase = "reload";
  p.on("request", track);
  await reload(p, "api");
  await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats?.length === 2
    && document.getElementById("conn-state").dataset.state === "connected");
  const now = await snapshot(p);
  assert.ok(before.id === now.id && before.me === now.me && before.ledger === now.ledger && now.status === "active");
  assert.equal(trace.length, 0);
  await p.click("#companion-recheck-button");
  await p.click("#local-accept");
  await p.waitForFunction(() => {
    const v = JSON.parse(window.render_game_to_text()).agent_connection;
    return v.approved && v.driver_ready && v.device_driver_ready && !v.busy;
  });
  p.off("request", track);
  assert.equal(trace.filter(s => s === "/v1/seats/resume").length, 1);
  assert.ok(!trace.some(s => /test|connect|activate|game-sessions/.test(s)));
  assert.ok(seat === agent.active && grant !== seat.grant && runner === seat.runner && agent.hostConnection === host);
  assert.equal(report.privateCalls + report.evaluations, 3);
  assert.equal(await p.evaluate(() => JSON.parse(window.render_game_to_text()).agent_connection.device_ai_ready), false);
  assert.ok(!(await p.innerText("body")).includes(greeting));
  assert.match(await p.textContent("#agent-detail-host"), /API/i);
  assert.equal(await p.textContent("#agent-detail-model"), config.model);
  assert.equal(await p.textContent("#ready-toggle"), "准备下一手");
  assert.equal(await p.textContent("#adapter-state"), "API 已接入");
  assert.equal(await pages[1].textContent("#adapter-state"), "已关闭");
  report.restoredOnce = true;
  return before.me;
}

async function checkLayout(page) {
  const metrics = await page.evaluate(() => {
    const box = id => document.getElementById(id).getBoundingClientRect();
    const action = box("action-buttons"), chat = box("say-form");
    return {
      title: document.getElementById("table-game-name").textContent,
      scrollX: document.documentElement.scrollWidth - innerWidth,
      roomHeight: Math.round(box("table-room-details").height),
      actionsBottom: Math.round(action.bottom), chatBottom: Math.round(chat.bottom),
      rawCodeVisible: box("invite-code").width > 0,
    };
  });
  assert.equal(metrics.title, game === "holdem" ? "德州扑克" : "炸金花");
  assert.ok(metrics.scrollX <= 1 && !metrics.rawCodeVisible);
  assert.ok(metrics.actionsBottom <= viewport.height + 1 && metrics.chatBottom <= viewport.height + 1);
  return metrics;
}

async function question(p) {
  report.phase = "question";
  assert.ok(await p.isVisible("#copy-invitation") || await p.isVisible("#toggle-room-details"));
  await ask(p, report);
  await both(page => page.waitForFunction(s => document.getElementById("timeline").textContent.includes(s), speech));
  const chats = await both(page => page.textContent("#timeline"));
  assert.ok(chats.every(t => !t.includes(greeting) && t.split(speech).length === 2));
  const log = table.surface.orchestrator.ai.publicTimeline();
  assert.equal(log.filter(e => e.type === "AI_PUBLIC_SPEECH").length, 1);
  noSecret(JSON.stringify(log));
  assert.ok(!JSON.stringify(log).includes(greeting));
  assert.equal(agent.active.runner.usage().published, 1);
  assert.equal(report.evaluations, 1);
  const quota = '.seat[data-viewer="true"] .ai-quota';
  assert.equal(await p.locator(quota).count(), 0);
  await p.locator("#companion-remaining").filter({hasText:"本手预算已用完"}).waitFor();
  assert.equal(await p.locator(quota).count(), 0);
  assert.equal(await pages[1].locator('.seat[data-viewer="false"] .ai-quota').count(), 0);
  report.bothSawOneReply = true;
  report.layout = await both(checkLayout);
  await both((page, i) => picture(page, "active-" + i));
}

async function settle(index) {
  const live = await both(snapshot);
  assert.equal(live.filter(v => v.canAct).length, 1);
  await fold(pages[live.findIndex(s => s.canAct)], index);
  await both(p => hand(p, index, "complete"));
  const closed = await both(snapshot);
  assert.deepEqual(closed[0].seats, closed[1].seats);
  const chips = closed.map(s => s.ledger);
  assert.equal(chips[0] + chips[1], 400);
  const net = await both(p => p.textContent("#result-net"));
  const winner = await both(p => p.textContent("#result-winners"));
  assert.ok(winner[0] && winner[0] === winner[1]);
  assert.deepEqual(net, chips.map((value, i) => {
    const delta = value - live[i].ledger;
    return delta > 0 ? "你净赢 +" + delta : "你净输 " + delta;
  }));
  (report.hands ??= []).push({ index, chips, net, winner: winner[0] });
  return chips;
}

function actionResponse(page, command) {
  const result = page.waitForResponse(r => r.url() === table.origin + "/api/action"
    && r.request().postDataJSON().command === command);
  // 提前安装拒绝处理器。界面点击和网络回执的等待上限彼此独立。
  result.catch(() => {});
  return result;
}
async function reveal() {
  report.phase = "reveal";
  const first = await settle(1), index = first.findIndex(n => n > 200);
  const winner = pages[index], loser = pages[1 - index], cards = game === "holdem" ? 2 : 3;
  const faces = self => '.seat[data-viewer="' + self + '"] .seat-hole .card-face[data-rank]';
  await winner.waitForSelector("#reveal-btn:visible");
  assert.ok(!await loser.isVisible("#reveal-btn"));
  assert.equal(await loser.locator(faces(false)).count(), 0);
  const reply = actionResponse(winner, "hand.reveal");
  await winner.click("#reveal-btn");
  assert.equal((await reply).status(), 200);
  await winner.waitForSelector("#reveal-btn", { state: "hidden" });
  await loser.waitForFunction(([s, n]) => document.querySelectorAll(s).length === n, [faces(false), cards]);
  const shown = await winner.locator(faces(true)).allTextContents();
  assert.ok(shown.length === cards && JSON.stringify(shown) === JSON.stringify(await loser.locator(faces(false)).allTextContents()));
  assert.ok(!await loser.isVisible("#reveal-btn"));
  report.revealedOnce = true;
  await both((p, i) => picture(p, "settled-" + i));
}

async function replay() {
  report.phase = "replay";
  const files = await both(async (p, i) => {
    await p.click("#open-review");
    await p.click("#review-watch");
    const box = p.locator("#public-replay iframe"), player = p.frameLocator("#public-replay iframe");
    assert.equal(await box.getAttribute("sandbox"), "allow-scripts");
    const html = await box.getAttribute("srcdoc");
    noSecret(html);
    assert.ok(!html.includes(speech) && !html.includes(greeting));
    assert.doesNotMatch(html, /春山|晚风|hole_cards|seat_id|profile_key|session_token|invite_code/);
    await player.locator("#chairs .chair").first().waitFor();
    assert.equal(await player.locator("#chairs .chair").count(), 2);
    assert.equal(await player.locator(".felt").evaluate(e => getComputedStyle(e).position), "absolute");
    assert.equal(await player.locator("#progress").inputValue(), "0");
    await player.locator("#end").click();
    assert.equal(await player.locator("#play").innerText(), "重播");
    assert.deepEqual((await player.locator(".stack").allTextContents()).map(Number), report.hands[0].chips);
    if (!i) await picture(p, "replay");
    await player.locator("#prev").click();
    assert.equal(await player.locator("#distribution").textContent(), "");
    await p.click("#replay-close");
    await p.click("#review-close");
    return html;
  });
  assert.equal(files[0], files[1]);
  report.identicalReplay = true;
}

async function lateDeparture(owner, originalSeat) {
  report.phase = "resume-ready";
  // 刷新恢复后由玩家本人重新准备，等两席都进入自动续局再延迟一次请求。
  assert.equal(await owner.textContent("#ready-toggle"), "我准备好了");
  await owner.click("#ready-toggle");
  await both(p => hand(p, 2, "active"));
  await settle(2);
  report.phase = "late-leave";
  const reply = actionResponse(owner, "seat.leave");
  await owner.click("#leave-btn");
  await owner.click("#exit-confirm");
  await until(sentLeave.promise, "no leave request");
  await hand(pages[1], 3, "active");
  delayLeave.resolve();
  const refusal = await reply;
  report.refusal = refusal.status();
  assert.equal(report.refusal, 409);
  await hand(owner, 3, "active");
  await owner.waitForFunction(() => {
    const e = document.getElementById("seat-change-error");
    return !e.hidden && e.textContent.includes("未生效");
  });
  // 再等一次新的权威投影，避免只断言一闪而过的错误提示。
  await owner.waitForResponse(r => r.url() === table.origin + "/api/view" && r.ok());
  assert.ok(await owner.isVisible("#seat-change-error"));
  assert.match(await owner.innerText("#seat-change-error"), /AI 已断开/);
  assert.equal(leaves, 1);
  const latest = await both(snapshot);
  assert.ok(latest.every(s => s.index === 3 && s.status === "active" && s.inHand && s.seats.length === 2));
  assert.ok(latest[0].me === originalSeat && !agent.active);
  report.keptSeat = true;
  await picture(owner, "declined");
  const end = await settle(3);
  report.phase = "cashout";
  await both(async (page, i) => {
    await page.click("#leave-btn");
    await page.click("#exit-confirm");
    await page.waitForFunction(([chips, balance]) => {
      const text = document.getElementById("cash-out-status").innerText;
      return text.includes("已退回 " + chips + " 测试筹码") && text.includes("钱包余额 " + balance);
    }, [end[i], 800 + end[i]]);
  });
  report.returns = await both(p => p.innerText("#cash-out-status"));
  assert.equal(leaves, 2);
  assert.equal(report.privateCalls, 3);
  assert.equal(report.evaluations, 1);
  assert.ok(partnerRecords > 0);
  await owner.waitForFunction(s => document.getElementById("player-partners").textContent.includes(s), config.model);
  const partners = await owner.textContent("#player-partners");
  assert.match(partners, /自定义 API.+1 席/);
  assert.ok(!partners.includes("2 席"));
  report.partnerSeats = 1;
}

async function run() {
  table = await startTable({ port: 0, walletFile: ":memory:" });
  assert.ok(!table.adapter && /^http:\/\/127\.0\.0\.1:\d+$/.test(table.origin));
  await agent.start();
  started = true;
  assert.equal(agent.origin, "http://127.0.0.1:7812");
  browser = await loadPlaywright().chromium.launch({ headless: true, args: ["--disable-background-networking"] });
  await openTable();
  const owner = pages[0];
  await exercisePrivateFailure(owner);
  const originalSeat = await recover(owner);
  await question(owner);
  await reveal();
  await replay();
  await lateDeparture(owner, originalSeat);
  await both(async p => {
    noSecret(await p.content());
    noSecret(await p.evaluate(() => JSON.stringify([localStorage, sessionStorage])));
  });
  assert.deepEqual(report.errors, []);
  report.phase = "complete";
}

run().catch(async error => {
  report.error = error.name;
  report.reason = String(error.message).split("\n")[0].replaceAll(config.apiKey, "[redacted]")
    .replaceAll(config.endpoint, "[redacted]").slice(0, 130);
  report.line = error.stack?.match(/desktop-continuity-browser\.cjs:(\d+)/)?.[1];
  await both((p, i) => picture(p, "failure-" + i).catch(() => {}));
}).finally(async () => {
  blocked.resolve();
  delayLeave.resolve();
  const closed = await Promise.allSettled([browser?.close(), started && agent.stop(), table?.close()]);
  report.cleanup = closed.every(item => item.status === "fulfilled") && closed[1].value?.cleanup_ok === true;
  report.ok = report.phase === "complete" && report.cleanup && !report.errors.length;
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(report, null, 2), { flag: "wx" });
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 1;
});
