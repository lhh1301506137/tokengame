"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function main() {
  const parent = path.resolve(__dirname, "../artifacts/room-tools");
  fs.mkdirSync(parent, { recursive: true });
  const output = fs.mkdtempSync(path.join(parent, "browser-"));
  console.log(output);
  const start = performance.now();
  const out = { result: "fail", checks: [], screens: [], errors: [], wallets: "memory", clipboard: "stub", real_models: 0 };
  let beta, browser, phase = "start", leaked = false;
  const pages = [], codes = [], requests = [];
  const both = fn => Promise.all(pages.map(fn));
  const check = (name, condition) => { assert.ok(condition, name); out.checks.push(name); };
  const text = (p, id) => p.locator("#" + id).innerText();
  const visible = (p, id) => p.locator("#" + id).waitFor({ state: "visible" });
  const own = '.seat[data-viewer="true"] .seat-hole';
  const cards = p => p.locator(own + " [data-rank]").count();
  const hidden = p => p.locator(own + " .back").count();
  const screen = async (page, name) => {
    await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled",
      mask: [page.locator("#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole [data-rank]")]
        .filter(() => !name.includes("seat-preview")),
      ...(name.includes("seat-preview") ? { style: "#join-code { color: transparent !important; }" } : {}) });
    out.screens.push(name);
  };
  const waitDeal = p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).hand?.status === "active");
  async function recoverLostReceipt(page, kind, reload = true) {
    // Server handles the request exactly once. Only its response to the tab is lost.
    const url = "**/api/room/" + kind, reference = "tokengold.table.receipt.v1";
    let posted = null, originalSeat, count = 0;
    const attempts = requests.filter(([path]) => path === "/api/room/" + kind).length;
    await page.route(url, async route => {
      count++;
      posted = route.request().postDataJSON();
      const response = await route.fetch();
      const data = await response.json();
      if (!response.ok() || !data.seat_id) return route.fulfill({ response });
      originalSeat = data.seat_id;
      return route.abort("connectionreset");
    });
    await page.click("#scope-accept"); await visible(page, "scope-error");
    await page.unroute(url);
    check(kind + " 仅提交一次且提示可能已占座", count === 1 && !!originalSeat &&
      /可能已经保留/.test(await text(page,"scope-error")));
    const summary = await page.evaluate(key => ({
      ref: JSON.parse(sessionStorage.getItem(key)),
      local: JSON.stringify(localStorage),
      tab: JSON.stringify(sessionStorage),
    }), reference);
    check(kind + " 只保留查找摘要，无入口键、身份密钥或邀请码", summary.ref?.ref?.length === 64 &&
      !summary.local.includes(summary.ref.ref) && ![posted.entry_key, posted.profile_key, posted.invite_code].filter(Boolean)
        .some(value => summary.local.includes(value) || summary.tab.includes(value)));
    if (kind === "join") {
      await page.click("#scope-decline"); await visible(page, "entry-receipt");
      await page.route("**/api/room/receipt", route => route.abort(), { times: 1 });
      await page.click("#receipt-find");
      await page.locator("#receipt-status").filter({ hasText: "暂时无法查询" }).waitFor();
    }
    if (reload) await page.reload();
    await visible(page, "entry-receipt");
    check(kind + " 短页面不会拉高手机导航或越出屏幕", await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth &&
      (innerWidth > 760 || document.querySelector(".workspace-nav").getBoundingClientRect().height < 90)));
    if (reload) {
      check(kind + " 刷新不自动建房、加入或确认", await page.isHidden("#table-main") && await page.isHidden("#scope-gate")
        && await page.isHidden(".entry-layout") && await page.isHidden("#first-play"));
      await screen(page, "receipt-" + kind);
    } else {
      check("查找未决仍保留整段邀请供本人核对", (await page.inputValue("#join-code")).includes(posted.invite_code));
    }
    await page.click("#receipt-find"); await visible(page, "scope-gate");
    await page.locator("#scope-note").filter({ hasText: "不会再次买入" }).waitFor();
    const seat = await page.evaluate(() => JSON.parse(window.render_game_to_text()).seats.find(s => s.is_viewer)?.seat_id);
    check(kind + " 找回的是原座位，等待确认且清除标记", seat === originalSeat && await page.isHidden("#scope-preview")
      && await page.evaluate(key => sessionStorage.getItem(key) === null, reference));
    if (!reload) check("同页找回原席立即清除邀请原文和提示", !await page.inputValue("#join-code") && !await text(page, "join-hint"));
    await page.click("#scope-accept"); await page.locator("#scope-gate").waitFor({ state: "hidden" });
    check(kind + " 恢复没有多次提交", requests.filter(([path]) => path === "/api/room/" + kind).length === attempts + 1);
  }
  const open = async game => {
    const [a,b] = pages;
    const seats = game === "holdem" ? 2 : 3;
    await a.click("#route-create"); await a.selectOption("#create-game", game);
    await a.selectOption("#create-max-seats", String(seats));
    await a.fill("#create-player", "青竹"); await a.click("#create-form [type=submit]");
    check(game + " 房主确认座位数和买入", (await text(a,"scope-occupancy")).includes(seats + " 人桌")
      && (await text(a,"scope-buyin")).includes("买入 200"));
    if (game === "holdem") await recoverLostReceipt(a, "create");
    else await a.click("#scope-accept");
    await visible(a, "invite-code");
    check(game + " 建房默认遮码", (await text(a, "invite-code")) === "已隐藏");
    await a.click("#copy-invite");
    const code = await a.evaluate(() => window.testClip);
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(code));
    codes.push(code);
    await a.click("#copy-invitation");
    const note = await a.evaluate(() => window.testClip);
    check(game + " 复制只包含公开网址与独立的邀请码", note.includes("仅限本机") &&
      note.split("\n")[1] === beta.publicOrigin + "/?room=join" && note.endsWith("：" + code));
    await b.click("#route-join");
    await b.fill("#join-player", "珊瑚");
    await b.fill("#join-code", note.replace(beta.publicOrigin, "https://other.invalid"));
    await b.click("#join-form [type=submit]");
    await visible(b, "entry-error");
    check(game + " 另一地址不提交", await b.isHidden("#scope-gate") && (await text(b, "entry-error")).includes("另一个地址"));
    const rounds = [];
    const record = req => {
      if (req.url().endsWith("/api/room/preview")) rounds.push(Object.keys(req.postDataJSON()).join(","));
    };
    b.on("request", record);
    if (game === "holdem") {
      await b.fill("#join-code", "x".repeat(43));
      await b.click("#join-form [type=submit]");
      await visible(b, "scope-retry");
      check("失效邀请不能确认入座", await b.isDisabled("#scope-accept") && (await text(b,"scope-progress")).includes("失效"));
      await b.keyboard.press("Escape"); await b.waitForSelector("#scope-gate", {state: "hidden"});
      let release;
      const barrier = new Promise(resolve => { release = resolve; });
      let intercepted;
      const active = new Promise(resolve => { intercepted = resolve; });
      await b.route("**/api/room/preview", async route => {
        intercepted(); await barrier;
        await route.abort().catch(() => {});
      }, { times: 1 });
      await b.fill("#join-code", note);
      await b.click("#join-form [type=submit]");
      await active;
      check("核对未完成时不可落座", await b.isDisabled("#scope-accept") && (await text(b,"scope-game")).includes("核对"));
      await b.click("#scope-decline");
      release();
    }
    await b.fill("#join-code", note);
    await b.click("#join-form [type=submit]");
    await visible(b, "scope-gate");
    await b.waitForSelector("#scope-accept:enabled");
    if (game === "holdem") {
      const commits = () => requests.filter(([url]) => url === "/api/room/join").length;
      const count = commits();
      await b.click("#scope-setup");
      await visible(b, "connection-title");
      const containsSecret = () => b.evaluate(code => JSON.stringify([location.href, history.state]).includes(code), code);
      check("设置保留加入来源，不把邀请码带进历史或地址", !await containsSecret() &&
        await b.evaluate(() => history.state?.tgReturn?.room === "join"));
      await b.click("#nav-studio");
      check("经过工作室仍保留加入来源，不暴露邀请码", !await containsSecret() &&
        await b.evaluate(() => history.state?.tgReturn?.room === "join"));
      await b.goBack();
      await visible(b, "agent-to-game");
      await b.click("#agent-to-game");
      check("浏览器回退后回到加入页，保留表单并聚焦下一步", await b.isVisible("#join-page") &&
        await b.inputValue("#join-player") === "珊瑚" && (await b.inputValue("#join-code")).includes(code) &&
        await b.locator("#join-form [type=submit]").evaluate(el => el === document.activeElement) &&
        await b.isHidden("#scope-gate") && !await containsSecret() && commits() === count);
      await b.click("#join-form [type=submit]");
      await b.check("#scope-without-ai");
      await b.keyboard.press("Escape");
      await b.fill("#join-code", code);
      await b.click("#join-form [type=submit]");
      await b.waitForSelector("#scope-accept:enabled");
      check("整段邀请换成同一短码，保留这桌先不带 AI", await b.isChecked("#scope-without-ai") &&
        await b.isHidden("#scope-setup") && commits() === count);
      await b.uncheck("#scope-without-ai");
      await b.click("#scope-decline");
      await b.click("#join-form [type=submit]");
      await b.waitForSelector("#scope-accept:enabled");
      check("主动取消手动选择后再次打开不恢复过期选择", !await b.isChecked("#scope-without-ai") && commits() === count);
    }
    b.off("request", record);
    check(game + " 只按邀请码查询", rounds.length > 0 && rounds.every(x => x === "invite_code"));
    check(game + " 正确显示玩法和人数，无占座", await b.isHidden("#table-main") && await text(a, "room-occupancy") === "1 / " + seats
      && (await text(b,"scope-occupancy")).includes("1 / " + seats)
      && (await text(b,"scope-game")) === (game === "holdem" ? "德州扑克" : "炸金花"));
    await b.click("#scope-rules summary");
    check(game + " 桌规采用房主设置的上限", (await text(b,"scope-rules-text")).startsWith(seats === 2 ? "双人桌" : "本桌 2–3 人"));
    check(game + " 小屏查看玩法不溢出", await b.evaluate(() => {
      const box = document.querySelector(".scope-box");
      return box.scrollWidth <= box.clientWidth && document.getElementById("scope-rules-text").textContent.length > 30;
    }));
    await screen(b, game + "-seat-preview");
    await b.click("#scope-rules summary");
    if (game === "holdem") await recoverLostReceipt(b, "join");
    else {
      const sent = b.waitForRequest(req => req.url().endsWith("/api/room/join"));
      await recoverLostReceipt(b, "join", false);
      check("带编号加入由服务端再次校验", (await sent).headers()["x-tokengold-invitation-site"] === beta.host.invitationSite);
    }
    await both(p => p.waitForFunction(n => document.getElementById("room-occupancy").textContent === "2 / " + n, seats));
    if (game === "holdem") {
      const guest = await browser.newPage({ viewport: { width: 370, height: 730 } });
      try {
        await guest.route("**/*", route => new URL(route.request().url()).origin === beta.publicOrigin ? route.continue() : route.abort());
        await guest.goto(beta.publicOrigin + "/?room=join");
        await guest.fill("#join-player", "三人行"); await guest.fill("#join-code", code);
        await guest.click("#join-form [type=submit]");
        await visible(guest, "scope-retry");
        check("双人桌已满，第三人只能返回或重查", await guest.isDisabled("#scope-accept") &&
          (await text(guest,"scope-progress")).includes("已满"));
        await guest.click("#scope-retry");
        await visible(guest, "scope-retry");
        check("重复查询不增加会话", beta.host.sessions.size === 2);
      } finally { await guest.close(); }
    }
    check(game + " 未绑定的本人搭档不显示空闲或次数，对手只报告公开活动", (await both(p => p.evaluate(() => {
      const my = document.querySelector('.seat[data-viewer="true"] .seat-ai-row');
      const peer = document.querySelector('.seat[data-viewer="false"] .seat-ai-row');
      return my?.querySelector(".ai-status")?.textContent === "未接入" && !my.querySelector(".ai-quota")
        && peer?.querySelector(".ai-status")?.textContent === "暂无动作";
    }))).every(Boolean));
    await b.click("#seat-connection-link"); await visible(b, "connection-title"); await b.click("#nav-game");
    check(game + " 查看配置不会启动助手", await b.evaluate(() => !JSON.parse(window.render_game_to_text()).agent_connection.approved));
    check(game + " 加入后清空输入，不展示房主邀请码", !await b.inputValue("#join-code") && await b.isHidden("#invite-wrap"));
    check(game + " 页面内容与存储无邀请码", (await both(p => p.evaluate(secret => ![
      document.body.innerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage), location.href,
      JSON.stringify(history.state), window.render_game_to_text(),
    ].some(text => text.includes(secret)), code))).every(Boolean));
    await both(p => p.click("#ready-toggle"));
    await both(waitDeal);
  };
  const finish = async (p, game) => {
    await p.click('#action-buttons [data-action="fold"]');
    await both(p => visible(p, "hand-result"));
    check(game + " 两页结算相同", await text(pages[0],"result-winners") === await text(pages[1], "result-winners"));
    await both(async p => {
      if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
      await p.click("#leave-btn");
      await p.click("#exit-confirm"); await visible(p, "entry-view");
    });
    check(game + " 离桌后旧牌面、行动、公开消息与邀请均清空", (await both(p => p.evaluate(() =>
      ["board", "seats", "timeline", "result-winners", "invite-code", "action-buttons"].every(id =>
        document.getElementById(id).textContent === "")))).every(Boolean));
  };
  try {
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
    beta.host.server.on("request", req => requests.push([req.url, req.headers.referer ?? ""]));
    browser = await loadPlaywright().chromium.launch({ headless: true });
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: width === 390 ? "light" : "dark" });
      await context.route("**/*", route => new URL(route.request().url()).origin === beta.publicOrigin ? route.continue() : route.abort());
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { value: {
          async writeText(value) { window.testClip = value; }
        } });
      });
      const p = await context.newPage();
      pages.push(p);
      p.setDefaultTimeout(10_000);
      p.on("pageerror", e => out.errors.push(e.message));
      p.on("dialog", d => d.dismiss());
      await p.goto(beta.publicOrigin + "/?page=settings");
      await p.click("#settings-appearance-tab");
      await p.check("#appearance-shield");
      await p.reload(); await p.click("#settings-appearance-tab");
      check(width + " 防窥偏好可恢复", await p.isChecked("#appearance-shield"));
      await p.click("#nav-game");
    }
    phase = "holdem";
    const [a,b] = pages;
    await open(phase);
    check("两页各只显示两张牌背", (await both(hidden)).every(n => n === 2) && (await both(cards)).every(n => n === 0));
    await screen(a, "shield-table"); await screen(b, "shield-narrow");
    await a.click("#peek-hole");
    check("只短暂显示本人牌，机器视图持续遮牌", await cards(a) === 2 && await cards(b) === 0 &&
      await a.evaluate(() => JSON.parse(window.render_game_to_text()).seats.every(s => !s.hole_cards?.some(Boolean))));
    await a.waitForFunction(() => document.querySelectorAll('.seat[data-viewer="true"] .seat-hole .back').length === 2);
    check("自动恢复遮罩", await cards(a) === 0);
    await b.click("#peek-hole"); await b.keyboard.press("Escape");
    check("窄屏手动收起", await hidden(b) === 2);
    await a.click("#peek-hole"); await a.evaluate(() => window.dispatchEvent(new Event("blur")));
    check("窗口失焦收起", await hidden(a) === 2);
    await a.click("#peek-hole"); await a.click("#nav-library"); await a.click("#nav-game");
    check("切工作区也收起", await hidden(a) === 2);
    await a.click(".play-options summary"); await a.click("#table-shield");
    check("桌上关闭防窥可见自己的牌和码", await cards(a) === 2 && await text(a,"invite-code") === codes[0]);
    await a.click("#table-shield"); await a.click(".play-options summary");
    check("重新启用即时生效", await hidden(a) === 2 && await text(a,"invite-code") === "已隐藏");
    const current = await a.isVisible('[data-action="fold"]') ? a : b;
    const sentDuringDrop = [];
    current.on("request", recordAction);
    function recordAction(request) {
      if (new URL(request.url()).pathname === "/api/action") sentDuringDrop.push(request.postDataJSON().command);
    }
    const allIn = current.locator('#action-buttons [data-action="all_in"]');
    const colors = () => allIn.evaluate(btn => [getComputedStyle(btn).backgroundColor,getComputedStyle(btn).color].join("|"));
    await current.mouse.move(1,1);
    const base = await colors();
    await allIn.hover();
    check("全下按钮悬停保留危险配色", base === await colors() && base.startsWith("rgb(71, 44, 38)"));
    await allIn.click();
    await visible(current, "action-risk");
    await current.context().setOffline(true);
    try {
      await visible(current,"sync-notice");
      check("行动中断网收起全下确认并锁住旧画面", await current.isHidden("#action-risk") &&
        await current.isHidden("#action-deadline") && (await text(current,"sync-notice")).includes("牌桌计时仍在继续") &&
        await current.evaluate(()=>["action-buttons","raise-row","ready-toggle","sitout-toggle","refill-test-chips","reveal-btn","peek-hole"].every(id=>document.getElementById(id).inert)));
      await screen(current,"lost-mid-hand");
    } finally { await current.context().setOffline(false); }
    await current.waitForFunction(()=>document.getElementById("conn-state").dataset.state==="connected");
    current.off("request", recordAction);
    check("原座自动恢复且不再显示旧确认", await current.isHidden("#sync-notice") && await current.isHidden("#action-risk"));
    check("记录连接恢复，旧视图操作锁已释放", (await current.textContent("#table-sync-stats")).includes("已恢复") &&
      await current.evaluate(()=>!document.getElementById("action-buttons").inert));
    check("重连不自动提交或重复上次全下", !sentDuringDrop.includes("hand.act"));
    await finish(current, phase);
    check("退桌清空本桌连接统计", await current.textContent("#table-sync-stats") === "");
    phase = "zhajinhua";
    await open(phase);
    check("三张暗牌未看不能偷看", (await both(p => p.isHidden("#peek-hole"))).every(Boolean));
    const actor = await a.isVisible('#action-buttons [data-action="look"]') ? a : b;
    await actor.click('#action-buttons [data-action="look"]'); await visible(actor,"peek-hole");
    check("正式看牌仍受防窥保护", await hidden(actor) === 3 && await cards(actor) === 0);
    check("遮牌时不渲染私人牌型", await actor.isHidden("#my-hand-rank") && (await text(actor, "my-hand-rank")) === ""
      && (await actor.locator('[data-best]').count()) === 0);
    await actor.click("#peek-hole");
    check("本人确认看牌后才能短暂查看三张", await cards(actor) === 3);
    check("短暂显示已看牌的三张牌型", (await text(actor,"my-hand-rank")).startsWith("我的牌型")
      && await actor.locator('[data-best="personal"]').count() === 3);
    await actor.keyboard.press("Escape");
    check("重新遮住底牌同时清除私人提示", await actor.isHidden("#my-hand-rank")
      && (await text(actor, "my-hand-rank")) === "" && await actor.locator("[data-best]").count() === 0);
    await finish(actor, phase);
    leaked = codes.some(c => requests.some(pair => pair.some(value => value.includes(c))));
    check("无任何访问网址和来源包含邀请码", requests.length > 10 && codes.length === 2 && !leaked);
    phase = "complete";
  } catch (err) {
    out.errors.push({ phase, message: err.message.slice(0, 450) });
    for (const [i,p] of pages.entries()) await screen(p, "failure-" + i).catch(() => {});
  } finally {
    try { await browser?.close(); } catch (e) { out.errors.push(e.message); }
    try { await beta?.close(); } catch (e) { out.errors.push(e.message); }
  }
  out.wall_ms = performance.now() - start;
  out.result = phase === "complete" && !out.errors.length ? "pass" : "fail";
  const safe = JSON.stringify(out, null, 2).replace(/[\w-]{43,}/g, "[redacted]");
  fs.writeFileSync(path.join(output, "result.json"), safe, { flag: "wx" });
  console.log(JSON.stringify({ result: out.result, checks: out.checks.length, phase, errors: JSON.parse(safe).errors.slice(0, 2) }));
  if (out.result !== "pass") process.exitCode = 1;
}
if (require.main === module) main().catch(err => { console.error(err); process.exitCode = 1; });
