"use strict";

// 两款游戏的双人、三人桌依次运行。只有点击页面能改变牌局，沿用权威时钟、发牌和轮询。
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { TABLE_LIFECYCLE_V1: limits } = require("../src/authority/room-store.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const widths = [1440, 390, 390];
const names = ["青竹", "白露", "山茶"];
const together = (pages, fn) => Promise.all(pages.map(fn));
const view = page => page.evaluate(() => JSON.parse(window.render_game_to_text()));
const self = state => state.seats.find(s => s.is_viewer);
const ownTag = '.seat[data-viewer="true"] .seat-readiness';
const fold = '#action-buttons [data-action="fold"]';
const visibleText = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor();
const waitDeal = (pages, index) => together(pages, page => page.waitForFunction(number => {
  const v = JSON.parse(window.render_game_to_text());
  return v.room?.hand_index === number && v.hand?.status === "active";
}, index));

async function run() {
  const root = path.resolve(__dirname, "../artifacts/readiness-20261213");
  fs.mkdirSync(root, { recursive: true });
  const dir = path.join(root, "browser-" + Date.now());
  fs.mkdirSync(dir);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const out = {
    result: "fail", phase: "launch", clock: "real", wallets: ":memory:", model_calls: 0,
    peak_pages: 0, blocked: 0, checks: [], errors: [], pictures: [], tables: [],
  };
  const check = (label, ok) => {
    if (!ok) { out.failed_check = label; throw new Error("check"); }
    out.checks.push({ label, ms: elapsed() });
  };
  const fail = kind => out.errors.push({ phase: out.phase, kind, ms: elapsed() });
  let browser, invite, game;

  async function shot(page, name, anchor = "#ready-panel") {
    name = game + "-" + name;
    await page.locator(anchor).scrollIntoViewIfNeeded();
    // 只在防窥已生效时截图。额外遮挡房间、身份、邀请、牌面及其解读。
    check(name + " 截图前检查脱敏", await page.evaluate(secret => {
      const v = JSON.parse(window.render_game_to_text());
      const text = document.body.innerText;
      return document.querySelector("#table-shield").getAttribute("aria-pressed") === "true"
        && !document.querySelector(".seat-hole [data-rank]")
        && !v.seats.some(s => s.hole_cards?.some(Boolean))
        && !v.seats.some(s => [s.seat_id, s.player_id].some(id => id && text.includes(id)))
        && ![text, location.href, document.title, JSON.stringify(history.state),
          JSON.stringify(sessionStorage), JSON.stringify(localStorage)].some(value => value?.includes(secret));
    }, invite));
    const mask = page.locator("#invite-code:visible,#join-code:visible,#share-text:visible,#room-id:visible,"
      + "#player-id:visible,.seat-hole:visible,#my-hand-rank:visible,#board .card-face:visible");
    await page.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled", mask: [mask], maskColor: "#294139" });
    out.pictures.push(name + ".png");
  }

  async function enter(page, origin, index, size) {
    const kind = index ? "join" : "create";
    await page.goto(origin + "/?page=settings");
    await page.click("#settings-appearance-tab");
    await page.check("#appearance-shield");
    await page.click("#nav-game");
    if (await page.isVisible(".first-play-skip")) await page.click(".first-play-skip");
    await page.click("#route-" + kind);
    if (index) await page.fill("#join-code", invite);
    else {
      await page.selectOption("#create-game", game);
      await page.selectOption("#create-max-seats", String(size));
    }
    await page.fill("#" + kind + "-player", names[index]);
    await page.click("#" + kind + "-seat");
    await page.check("#scope-without-ai");
    await page.click("#scope-accept");
    await page.locator("#scope-gate").waitFor({ state: "hidden" });
    await page.waitForFunction(n => JSON.parse(window.render_game_to_text()).seats.length === n, index + 1);
    const entered = await view(page);
    const me = self(entered);
    check(game + " 入座后本席收到参与版本，其他席位不带版本", entered.room.game_id === game &&
      typeof me?.participation_version === "string" && entered.seats.every(s => s.is_viewer || !("participation_version" in s)));
    check(size + " 人桌第 " + (index + 1) + " 席手动入座，未自动准备", me?.state === "SEATED" && me.ai.mode === "OFF");
  }

  async function panel(page, ready, total) {
    await visibleText(page, "#ready-count", ready + " / " + total + " 人已准备");
    await visibleText(page, "#ready-hint", /\S/);
    await visibleText(page, "#action-deadline", /\S/);
    return page.locator("#ready-panel").evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= innerWidth + 1
        && node.scrollWidth <= node.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1
        && ["board", "board-meta"].every(id => !document.getElementById(id).getClientRects().length)
        && Array.from(document.querySelectorAll(".seat")).every(seat => {
          const b = seat.getBoundingClientRect();
          return b.bottom <= rect.top || b.top >= rect.bottom || b.left >= rect.right || b.right <= rect.left;
        });
    });
  }

  async function firstHand(pages) {
    await waitDeal(pages, 1);
    const states = await together(pages, view);
    check(pages.length + " 人桌首手仅两名准备者获牌，准备摘要收起", states.every(v =>
      v.seats.filter(s => s.in_hand).length === 2 && v.seats.every(s => s.in_hand === (s.seat_index < 2)))
      && (await together(pages, p => p.isHidden("#ready-panel"))).every(Boolean));
  }

  async function settle(pages) {
    const actors = await together(pages, p => p.isVisible(fold));
    check(pages.length + " 人桌仅轮到的一席可弃牌", actors.filter(Boolean).length === 1);
    await pages[actors.indexOf(true)].click(fold);
    await together(pages, p => p.locator("#hand-result").waitFor());
    check(pages.length + " 人桌结算显示一致，摘要不遮挡结果",
      (await together(pages, p => p.isHidden("#ready-panel"))).every(Boolean)
      && new Set(await together(pages, p => p.innerText("#result-winners"))).size === 1);
  }

  async function pair(pages) {
    const [a, b] = pages;
    out.phase = "pair-sitout";
    await visibleText(a, "#sitout-toggle", /^暂离$/);
    await a.click("#sitout-toggle");
    await visibleText(a, ownTag, "已暂离");
    await visibleText(b, '.seat[data-viewer="false"] .seat-readiness', "已暂离");
    await visibleText(a, "#ready-toggle", "回到牌桌");
    check("手外立即暂离，仍保留原席", self(await view(a)).state === "SIT_OUT" && await panel(a, 0, 2));
    await a.click("#ready-toggle");
    await visibleText(a, ownTag, "已准备");
    check("回桌即准备，双方看到一人准备", (await together(pages, p => panel(p, 1, 2))).every(Boolean));
    await shot(a, "pair-ready-wide");
    await shot(b, "pair-wait-narrow");

    out.phase = "pair-withdraw";
    await b.click("#ready-toggle");
    await visibleText(b, "#ready-toggle", "撤回准备");
    check("双人桌两人准备后进入真实倒计时", await panel(b, 2, 2)
      && (await view(b)).room.start_decision.reason === "ready_countdown");
    await b.click("#ready-toggle");
    await visibleText(b, ownTag, "待准备");
    check("撤回后双方人数回到一人准备", (await together(pages, p => panel(p, 1, 2))).every(Boolean));
    // 等过原倒计时，再核对两页都没有提前发牌。
    await wait(limits.readyCountdownMs + 150);
    check("撤回后原倒计时失效", (await together(pages, view)).every(v =>
      v.room.hand_index === 0 && !v.hand && v.room.start_decision.reason === "awaiting_ready"));
    out.phase = "pair-deal";
    await b.click("#ready-toggle");
    await firstHand(pages);

    out.phase = "pair-schedule";
    await visibleText(b, "#sitout-toggle", /^本手后暂离$/);
    await b.click("#sitout-toggle");
    await visibleText(b, "#ready-toggle", "取消暂离");
    check("手内预约不打断本手", self(await view(b)).sit_out_after_hand && await b.isDisabled("#sitout-toggle"));
    await b.click("#ready-toggle");
    await visibleText(b, "#ready-toggle", "已自动续局");
    const back = self(await view(b));
    check("取消预约后仍在本手且可再次预约", !back.sit_out_after_hand
      && back.state === "ACTIVE" && await b.isEnabled("#sitout-toggle"));
    await b.click("#sitout-toggle");
    await visibleText(b, "#ready-toggle", "取消暂离");
    await shot(b, "pair-scheduled", "#ready-toggle");
    out.phase = "pair-settle";
    await settle(pages);
    await visibleText(b, "#ready-toggle", "回到牌桌");
    await visibleText(b, "#action-deadline", /暂离|回到牌桌/);
    await visibleText(a, "#action-deadline", /等第 2 席回桌/);
    await wait(limits.interHandDisplayMs + 150);
    check("一人暂离，结算展示期过后仍等待", (await together(pages, view)).every(v =>
      v.room.hand_index === 1 && !v.room.hand_active && v.room.start_decision.reason === "insufficient_participants"
      && v.seats.some(s => s.seat_index === 1 && s.state === "SIT_OUT")));
    await shot(b, "pair-paused", "#action-deadline");
    out.phase = "pair-return";
    await b.click("#ready-toggle");
    await waitDeal(pages, 2);
    check("回桌后两名原玩家进入第二手", (await together(pages, view)).every(v =>
      v.seats.length === 2 && v.seats.every(s => s.in_hand && s.connected && !s.sit_out_after_hand)));
  }

  async function trio(pages) {
    const [a, b, c] = pages;
    out.phase = "trio-disconnect";
    await a.click("#ready-toggle");
    await visibleText(a, ownTag, "已准备");
    const seat = self(await view(c)).seat_id;
    await c.click("#nav-settings");
    await c.click("#settings-connection-tab");
    for (const id of ["agent-advanced", "model-connection-panel"]) {
      if (!await c.locator("#" + id).evaluate(node => node.open)) await c.click("#" + id + " > summary");
    }
    await c.click("#simulate-disconnect");
    await c.locator("#simulate-reconnect:enabled").waitFor();
    await visibleText(a, ".seat .retention", /保留.*秒/);
    check("第三席掉线，同桌看到原席保留", (await view(a)).seats.some(s =>
      s.seat_id === seat && !s.connected && s.retention_remaining_ms > 0));
    await shot(a, "trio-retained", ".seat .retention");
    await c.click("#simulate-reconnect");
    await c.locator("#simulate-disconnect:enabled").waitFor();
    await c.click("#nav-game");
    await a.locator(".seat .retention").waitFor({ state: "hidden" });
    await visibleText(c, ownTag, "待准备");
    check("第三席重连未自动准备，仍是三人一席准备", self(await view(c)).seat_id === seat
      && (await together(pages, p => panel(p, 1, 3))).every(Boolean));

    out.phase = "trio-countdown";
    await b.click("#ready-toggle");
    check("三人桌两人准备即倒计时，第三席看到旁观提示", await panel(c, 2, 3)
      && (await view(c)).room.start_decision.reason === "ready_countdown"
      && /旁观/.test(await c.innerText("#ready-hint") + await c.innerText("#action-deadline")));
    await shot(c, "trio-countdown");
    out.phase = "trio-watching";
    await firstHand(pages);
    await visibleText(c, "#action-deadline", /旁观.*下一手/);
    await visibleText(c, "#sitout-toggle", /^暂离$/);
    check("旁观者没有底牌和出牌动作，能准备下一手", !self(await view(c)).in_hand
      && await c.locator('.seat[data-viewer="true"] .seat-hole li,#action-buttons button').count() === 0
      && await c.isEnabled("#ready-toggle"));
    await c.click("#ready-toggle");
    await visibleText(c, "#action-deadline", /旁观.*已准备/);
    check("第三席已准备但未插入当前手", (await view(c)).seats.some(s =>
      s.is_viewer && s.state === "READY" && !s.in_hand));
    await shot(c, "trio-next-hand", "#action-deadline");
    out.phase = "trio-next";
    await settle(pages);
    await waitDeal(pages, 2);
    check("下一手三席全部参与", (await together(pages, view)).every(v =>
      v.seats.length === 3 && v.seats.every(s => s.in_hand && s.connected)));
  }

  async function scenario(size, play) {
    out.phase = "table-" + size;
    const contexts = [], pages = [];
    const table = { game, widths: widths.slice(0, size), entries: 0, folds: 0, guarded: 0, closed: false };
    out.tables.push(table);
    invite = null;
    const beta = await startBeta({ walletFile: ":memory:", env: {
      TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0", TOKENGAME_REMOTE_WAKE: "0",
      TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "",
    } });
    try {
      check(size + " 人桌独立回环，无外部权威或模型", /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin)
        && beta.publicOrigin === beta.origin && beta.adapter === null && beta.banner.core_origin === "in_process"
        && beta.banner.managed_wake === "disabled" && beta.banner.remote_wake_connector === "disabled");
      for (const [i, width] of table.widths.entries()) {
        out.phase = "enter-" + size + "-" + (i + 1);
        const context = await browser.newContext({ viewport: { width, height: 880 }, acceptDownloads: false,
          colorScheme: width === 390 ? "light" : "dark" });
        contexts.push(context);
        await denyWorkers(context, () => fail("worker"));
        await context.routeWebSocket("**/*", ws => { fail("websocket"); return ws.close(); });
        await context.route("**/*", route => {
          const req = route.request(), { origin, pathname } = new URL(req.url());
          const deny = () => { out.blocked++; fail("request_blocked"); return route.abort(); };
          if (origin !== beta.origin || pathname.startsWith("/api/model/")
            || (invite && [req.url(), req.headers().referer ?? ""].some(v => v.includes(invite)))) return deny();
          if (req.method() === "GET") return route.continue();
          if (req.method() !== "POST") return deny();
          if (["/api/player/read", "/api/player/save", "/api/view", "/api/room/preview",
            "/api/session/disconnect", "/api/session/resume"].includes(pathname)) return route.continue();
          if (pathname === (i === 0 ? "/api/room/create" : "/api/room/join")) {
            if (req.postDataJSON()?.without_ai !== true || ++table.entries > size) return deny();
            return route.continue();
          }
          if (pathname === "/api/action") {
            const { command, params } = req.postDataJSON();
            if (command === "room.confirm_public_scope") return route.continue();
            if (["seat.ready", "seat.sit_out_after_hand"].includes(command)) {
              if (typeof params?.expected_participation !== "string") return deny();
              table.guarded++;
              return route.continue();
            }
            if (command === "hand.act" && params?.action === "fold" && ++table.folds === 1) return route.continue();
          }
          return deny();
        });
        context.on("page", () => {
          const count = browser.contexts().reduce((sum, ctx) => sum + ctx.pages().length, 0);
          out.peak_pages = Math.max(out.peak_pages, count);
          if (count > 3 || context.pages().length > 1) fail("extra_page");
        });
        const page = await context.newPage();
        pages.push(page);
        page.setDefaultTimeout(12_000);
        page.on("pageerror", () => fail("page_error"));
        page.on("download", () => fail("download"));
        page.on("dialog", d => { fail("unexpected_dialog"); void d.dismiss().catch(() => {}); });
        await enter(page, beta.origin, i, size);
        if (i === 0) {
          invite = [...beta.host.sessions.values()][0]?.invite_code;
          check(size + " 人桌已生成临时邀请码", /^[A-Za-z0-9_-]{43}$/.test(invite));
        }
      }
      out.phase = "waiting-" + size;
      await together(pages, p => visibleText(p, ownTag, "待准备"));
      check(size + " 人桌宽窄屏均显示准备人数和下一步，无横向溢出",
        (await together(pages, p => panel(p, 0, size))).every(Boolean));
      await play(pages);
      check(size + " 人桌无额外入座、出牌或模型绑定", table.entries === size && table.folds === 1
        && beta.host.sessions.size === size && beta.host.modelBindings.size === 0 && out.blocked === 0);
    } finally {
      const closed = await Promise.allSettled(contexts.map(ctx => ctx.close()));
      await beta.close();
      table.closed = closed.every(r => r.status === "fulfilled");
      if (!table.closed) throw new Error("cleanup");
    }
  }

  try {
    browser = await loadPlaywright().chromium.launch({ headless: true, args: [
      "--disable-background-networking", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ] });
    for (game of ["holdem", "zhajinhua"]) {
      await scenario(2, pair);
      await scenario(3, trio);
    }
    out.phase = "complete";
  } catch (error) {
    // 原始 Playwright 异常可能含表单内容，只记录阶段和固定错误类型。
    fail(error?.name === "TimeoutError" ? "timeout" : out.failed_check ? "assertion" : "runtime");
  } finally {
    if (browser) await browser.close().catch(() => fail("browser_cleanup"));
    out.duration_ms = elapsed();
    if (out.phase === "complete" && !out.errors.length && !out.blocked) out.result = "pass";
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(out, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ dir, result: out.result, phase: out.phase, failed_check: out.failed_check,
      checks: out.checks.length, errors: out.errors, duration_ms: out.duration_ms }));
    if (out.result !== "pass") process.exitCode = 1;
  }
}

if (require.main === module) run().catch(() => { console.error("准备流程验证未能生成报告。"); process.exitCode = 1; });
