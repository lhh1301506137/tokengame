"use strict";

// node test-support/lost-session-browser.cjs [--output] <尚不存在的目录>
// 独立的回环权威和网页，只有一个临时玩家。仅丢弃 Web 会话，权威不重启。
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

function newDirectory(target) {
  if (target) {
    const dir = path.resolve(target);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.mkdirSync(dir);
    return dir;
  }
  const root = path.resolve(__dirname, "../artifacts/lost-session");
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, "browser-"));
}

async function run(target) {
  const dir = newDirectory(target);
  console.log(dir);
  const started = performance.now();
  const report = {
    result: "fail", phase: "start", injection: "clear_web_sessions_only", wallet: ":memory:",
    clock_advance_ms: 0, pages: 0, creates: 0, model_calls: 0, blocked_requests: 0,
    pictures: [], checks: [], errors: [], cleanup: {}
  };
  const check = (label, ok) => {
    if (!ok) report.failed_check = label;
    assert.ok(ok, label);
    report.checks.push(label);
  };
  const internalToken = randomBytes(32).toString("hex");
  let clock = Date.now(), beta, browser, page, core;
  const controls = { creating: false, leaving: false };
  async function shot(name) {
    await page.screenshot({ path: path.join(dir, name), animations: "disabled", fullPage: true,
      mask: [page.locator("#invite-code:visible,#join-code:visible,#player-id:visible")] });
    report.pictures.push(name);
  }
  async function wallet(balance, chips) {
    await page.waitForFunction(([balance, chips]) => {
      const value = id => document.getElementById("player-" + id).textContent.replaceAll(",", "");
      return value("balance") === String(balance) && value("chips") === String(chips)
        && value("total") === "1000";
    }, [balance, chips ?? "未入座"]);
  }
  async function create() {
    check("两种入座入口均已恢复", await page.isEnabled("#create-seat") && await page.isEnabled("#join-seat"));
    await page.click("#create-form [type=submit]");
    await page.locator("#scope-buyin").filter({ hasText: /1000 → 800/ }).waitFor();
    await page.check("#scope-without-ai");
    controls.creating = true;
    const [confirmation] = await Promise.all([
      page.waitForResponse(r => r.url() === beta.origin + "/api/action" &&
        r.request().postDataJSON().command === "room.confirm_public_scope"),
      page.click("#scope-accept")
    ]);
    assert.ok(confirmation.ok() && (await confirmation.json()).ok);
    await page.waitForSelector("#scope-gate", { state: "hidden" });
    await page.waitForSelector('.seat[data-viewer="true"]');
    controls.creating = false;
    await wallet(800, 200);
    const seat = await page.evaluate(() => {
      const view = JSON.parse(window.render_game_to_text());
      const me = view.seats.find(s => s.is_viewer);
      return { id: me.seat_id, player: me.player_id, chips: me.stack, ai: me.ai.mode };
    });
    check("第 " + report.creates + " 桌只买入 200，余额 800，AI 关闭",
      !!seat.id && !!seat.player && seat.chips === 200 && seat.ai === "OFF" && beta.host.sessions.size === 1);
    return seat;
  }
  try {
    const playwright = loadPlaywright();
    assert.ok(playwright, "playwright_missing");
    core = createCommandServer({ internalToken, walletFile: ":memory:", dueWork: false, now: () => clock });
    const command = await core.start({ host: "127.0.0.1", port: 0 });
    beta = await startBeta({ env: {
      TOKENGAME_COMMAND_ORIGIN: command, TOKENGAME_AUTHORITY_TOKEN: internalToken,
      TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: ""
    } });
    check("仅使用两个独立回环端口和 HTTP 权威", command !== beta.origin &&
      [command, beta.origin].every(origin => /^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
      && beta.banner.core_transport === "http" && beta.adapter === null && !core.dueWork.running);
    browser = await playwright.chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, acceptDownloads: false });
    await denyWorkers(context, message => report.errors.push(message));
    context.on("page", () => { report.pages++; });
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === beta.origin && !url.pathname.startsWith("/api/model/")) {
        if (req.method() === "GET") return route.continue();
        if (req.method() === "POST") {
          if (["/api/view", "/api/player/read"].includes(url.pathname)) return route.continue();
          if (controls.creating && url.pathname === "/api/player/save") return route.continue();
          if (controls.creating && url.pathname === "/api/room/create" && req.postDataJSON().without_ai === true) {
            report.creates++;
            return route.continue();
          }
          if (url.pathname === "/api/action") {
            const command = req.postDataJSON().command;
            if ((controls.creating && command === "room.confirm_public_scope") ||
                (controls.leaving && command === "seat.leave")) return route.continue();
          }
        }
      }
      report.blocked_requests++;
      return route.abort();
    });
    page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on("pageerror", () => report.errors.push("pageerror"));
    page.on("download", () => report.errors.push("download"));
    page.on("dialog", d => d.dismiss());
    report.phase = "first-seat";
    await page.goto(beta.origin + "/?room=create", { waitUntil: "domcontentloaded" });
    if (await page.isVisible(".first-play-skip")) await page.click(".first-play-skip");
    await wallet(1000, null);
    await page.selectOption("#create-game", "holdem");
    await page.fill("#create-player", "河畔");
    const old = await create();
    const rooms = core.surface.orchestrator.rooms;
    report.phase = "lost-session";
    const invalidView = page.waitForResponse(r => r.url() === beta.origin + "/api/view" && r.status() === 403);
    beta.host.sessions.clear();
    check("真实轮询收到原会话失效", (await (await invalidView).json()).code === "web_session_unknown");
    const status = page.locator("#cash-out-status");
    await page.waitForSelector("#entry-view");
    await status.filter({ hasText: /钱包余额 800.*在桌 200/ }).waitFor();
    const warning = await page.innerText("#entry-error");
    const falseClaim = /已离桌|已结算|已退回|已到账|重新加入|邀请码/;
    check("自动回到入口，明确仍占座，没有误报退筹或指引重买",
      await page.isHidden("#table-main") && /会话.*钱包/.test(warning)
      && !falseClaim.test(warning + await status.innerText()) && await status.getAttribute("data-pending") === "true"
      && rooms.occupiedSeats().length === 1 && report.creates === 1);
    await shot("01-wallet-pending.png");
    report.phase = "buy-in-lock";
    check("两个入口提前标明等待原因，未确认释放时不可创建或加入",
      await page.isDisabled("#create-seat") && await page.isDisabled("#join-seat") &&
      /120 秒/.test(await status.innerText()) && /等待/.test(await page.innerText("#create-seat")));
    // 额外模拟表单直接提交。即便跳过入口的按钮，确认页也不能买入。
    await page.locator("#create-form").evaluate(form => form.requestSubmit());
    await page.locator("#scope-buyin").filter({ hasText: /原座位.*等待结算/ }).waitFor();
    check("原席未释放时禁止确认第二笔买入", await page.isDisabled("#scope-accept") && report.creates === 1);
    await page.click("#scope-decline");

    report.phase = "authority-expiry";
    // 12 秒 Web 租约加 120 秒保留窗口。只前移本次测试的权威时钟，网页仍按真实时间查询。
    report.clock_advance_ms = 132_001;
    clock += report.clock_advance_ms;
    const tick = core.dueWork.tick();
    const released = rooms.events.filter(e => e.type === "SEAT_RELEASED");
    check("权威释放旧席一次，返还原桌 200 枚测试筹码",
      tick.released?.length === 1 && tick.released[0] === old.id && released.length === 1 &&
      released[0].payload.reason === "recovery_window_expired" && released[0].payload.returned_stack === 200);
    await status.filter({ hasText: /无在桌筹码.*800 → 1000/ }).waitFor();
    await page.waitForFunction(() => !document.getElementById("create-seat").disabled);
    await wallet(1000, null);
    check("未刷新页面，钱包自动更新至 1000，没有把余额变化当作离桌回执",
      !falseClaim.test(await status.innerText()) && await status.getAttribute("data-pending") === "false"
      && report.creates === 1 && core.surface.rooms.size === 0);
    await shot("02-wallet-available.png");

    report.phase = "new-seat";
    // 仅有一名玩家的旧房间已回收。新桌需本人再次明确确认买入。
    const next = await create();
    check("同一玩家获得新席，只在本人再次确认后扣第二笔买入",
      next.player === old.player && next.id !== old.id && report.creates === 2 && await status.isHidden());
    report.phase = "manual-leave";
    controls.leaving = true;
    if (!await page.isVisible("#leave-btn")) await page.click("#toggle-room-details");
    await page.click("#leave-btn");
    await page.click("#exit-confirm");
    await status.filter({ hasText: /已退回 200.*钱包余额 1000/ }).waitFor();
    await wallet(1000, null);
    check("主动离桌有真实回执，余额回到 1000", await status.getAttribute("data-pending") === "false");
    check("单页、无越界请求、无页面错误", report.pages === 1 && report.blocked_requests === 0 && !report.errors.length);
    report.phase = "complete";
  } catch (error) {
    report.errors.push(error.name === "TimeoutError" ? "timeout" : error.name === "AssertionError" ? "assertion" : "runtime");
  } finally {
    for (const [name, resource, method] of [["browser", browser, "close"], ["web", beta, "close"], ["authority", core, "stop"]]) {
      if (!resource) continue;
      try { await resource[method](); report.cleanup[name] = true; }
      catch { report.cleanup[name] = false; report.errors.push(name + "_cleanup"); }
    }
    if (!report.errors.length && report.phase === "complete" && report.blocked_requests === 0) report.result = "pass";
    report.duration_ms = Math.round(performance.now() - started);
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  }
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === "--output") {
    if (args.length !== 2) throw Error("--output 后请指定一个尚不存在的输出目录");
    args.shift();
  }
  if (args.length > 1) throw Error("请指定一个尚不存在的输出目录");
  run(args[0]).then(report => {
    console.log(JSON.stringify(report));
    if (report.result !== "pass") process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { run };
