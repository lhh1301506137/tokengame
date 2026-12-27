"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function run(output) {
  const beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0" }, walletFile: ":memory:" });
  let browser;
  const errors = [], steps = [];
  try {
    browser = await loadPlaywright().chromium.launch();
    const [ca, cb] = await Promise.all([
      browser.newContext({ viewport: { width: 1440, height: 900 } }),
      browser.newContext({ viewport: { width: 390, height: 844 } }),
    ]);
    const [a, b] = await Promise.all([ca.newPage(), cb.newPage()]);
    for (const page of [a,b]) {
      page.setDefaultTimeout(8000);
      page.on("pageerror", error => errors.push(error.message));
      page.on("dialog", d => d.dismiss());
      await page.route("**/*", route => new URL(route.request().url()).origin === beta.origin
        ? route.continue() : route.abort());
    }
    const visible = (page, selector) => page.locator(selector).waitFor({ state: "visible" });
    const equals = (page, id, value) => page.waitForFunction(([id,value]) =>
      document.getElementById(id)?.textContent === value, [id,value]);
    const text = (page, id) => page.locator("#" + id).innerText();
    async function capture(page, name) {
      if (output) await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
    }
    for (const [page, name, avatar] of [[a,"月饼","🥮"], [b,"小鲨","🦈"]]) {
      await page.goto(beta.origin + "/?page=profile");
      await equals(page, "player-balance", "1,000");
      assert.equal(await text(page,"player-total"), "1,000");
      assert.equal(await text(page,"player-winrate"), "—");
      await page.click("#edit-player"); await page.fill("#player-nickname", name);
      await page.fill("#player-avatar", avatar); await page.click("#player-form [type=submit]");
      await equals(page, "player-name", name);
      assert.equal(await text(page,"player-badge"), avatar);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    const uid = await text(a, "player-id");
    assert.notEqual(uid, await text(b, "player-id"));
    const secondTab = await ca.newPage();
    await secondTab.goto(beta.origin + "/?page=profile"); await equals(secondTab,"player-id",uid);
    await secondTab.close();
    await a.reload(); await equals(a, "player-name", "月饼");
    assert.equal(await text(a, "player-id"), uid);
    await capture(a, "profile-before-play");
    await a.click("#manage-player-skills"); await visible(a,"#ai-modules-panel");
    await capture(a, "studio-modules");
    await a.click("#ai-global-tab"); await visible(a, "#ai-global-panel"); await capture(a, "studio-identity");
    await a.goBack(); await visible(a,"#player-main");
    steps.push("个人面板、两个独立 ID、改名文字头像、刷新保持、模块入口和手机宽度");
    await a.click("#nav-game"); await visible(a,"#create-page"); assert.ok(await a.locator("#join-page").isHidden());
    await b.goto(beta.origin + "/?room=join"); await visible(b,"#join-page");
    assert.ok(await b.locator("#create-page").isHidden());
    assert.equal(await a.title(), "创建私人牌桌 · TokenGold");
    assert.equal(await b.title(), "邀请码加入 · TokenGold");
    await equals(a, "entry-seat-name", "月饼"); await equals(b, "entry-seat-name", "小鲨");
    assert.equal(await a.locator("#create-wallet [data-balance]").innerText(), "1,000");
    assert.equal(await b.locator("#join-wallet [data-buy-in]").innerText(), "200");
    await a.fill("#create-player", "房主草稿");
    await equals(a, "entry-seat-name", "房主草稿");
    await a.click("#route-join"); await equals(a, "entry-seat-name", "月饼");
    await a.fill("#join-player", "访客草稿"); await equals(a, "entry-seat-name", "访客草稿");
    await a.goBack(); await equals(a, "entry-seat-name", "房主草稿");
    await a.fill("#create-player", "月饼"); await equals(a, "entry-seat-name", "月饼");
    await capture(a, "room-create"); await capture(b, "room-join-mobile");
    const bounds = page => page.evaluate(() => {
      const form = document.querySelector(".room-entry .card:not([hidden])").getBoundingClientRect();
      const preview = document.querySelector(".room-preview").getBoundingClientRect();
      return { fits: document.documentElement.scrollWidth <= innerWidth,
        beside: preview.left >= form.right, below: preview.top >= form.bottom };
    });
    assert.deepEqual(await bounds(a), { fits: true, beside: true, below: false });
    await b.setViewportSize({ width: 320, height: 720 });
    assert.deepEqual(await bounds(b), { fits: true, beside: false, below: true });
    await b.click("#nav-settings"); await b.click("#settings-appearance-tab");
    await b.selectOption("#appearance-theme", "dark"); await b.selectOption("#appearance-font-size", "large");
    await b.reload(); await b.click("#settings-appearance-tab"); await visible(b, ".appearance-sample");
    assert.equal(await b.locator("html").getAttribute("data-resolved-theme"), "dark");
    assert.equal(await b.locator("#appearance-font-size").inputValue(), "large");
    assert.equal(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await b.locator(".workspace-link").evaluateAll(nodes => nodes.every(node => {
      const r = node.getBoundingClientRect(), nav = node.closest("nav").getBoundingClientRect();
      return r.left >= nav.left && r.right <= nav.right && node.scrollWidth <= node.clientWidth + 1;
    })), true);
    await capture(b, "appearance-mobile-dark");
    await b.selectOption("#appearance-font-size", "medium"); await b.selectOption("#appearance-theme", "system");
    await b.setViewportSize({ width: 390, height: 844 });
    await b.click("#nav-game"); await b.click("#route-join");
    steps.push("桌面并栏、320 像素窄屏改为单栏，两条入口按各自昵称草稿预览，深色与字号刷新保持");
    await a.click("#nav-settings"); await visible(a, "#connection-panel"); await capture(a, "settings-connection");
    await a.click("#settings-appearance-tab");
    await a.selectOption("#appearance-theme", "dark"); await a.click("#nav-game");
    await equals(a, "entry-seat-name", "月饼"); await capture(a, "room-create-dark");
    await a.click("#create-form [type=submit]"); await visible(a, "#scope-gate");
    await capture(a, "room-disclosure"); await a.click("#scope-decline"); await a.click("#nav-profile");
    await equals(a, "player-balance", "1,000"); await a.click("#nav-game");
    await a.click("#create-form [type=submit]"); await a.click("#scope-accept"); await visible(a,"#table-main");
    await visible(a,"#invite-code"); const invite = await text(a, "invite-code");
    await equals(a, "room-occupancy", "1 / 4");
    await b.fill("#join-code", invite); await b.click("#join-form [type=submit]"); await b.click("#scope-accept");
    for (const page of [a,b]) {
      await equals(page, "room-occupancy", "2 / 4");
      assert.deepEqual((await page.locator(".seat-name").allInnerTexts()).sort(), ["小鲨", "月饼"].sort());
    }
    for (const page of [a,b]) {
      await page.click("#nav-profile"); await equals(page, "player-balance", "800");
      await equals(page, "player-chips", "200"); await page.click("#nav-game");
    }
    steps.push("确认前免扣款、两席各买入 200，房主原页面自动从一席变为两席并显示对手昵称");
    await a.click("#ready-toggle"); await b.click("#ready-toggle");
    const action = await Promise.race([a,b].map(async page => { await visible(page,'button[data-action="fold"]'); return page; }));
    await a.click("#sitout-toggle");
    await action.click('button[data-action="fold"]');
    for (const page of [a,b]) {
      await page.click("#nav-profile"); await equals(page, "player-hands", "1");
    }
    const outcomes = await Promise.all([a,b].map(async p => [await text(p,"player-winrate"), Number(await text(p,"player-chips"))]));
    assert.deepEqual(outcomes.map(v=>v[0]).sort(), ["0%", "100%"]);
    assert.equal(outcomes[0][1] + outcomes[1][1], 400);
    if (output) await a.screenshot({ path: path.join(output, "player-panel.png"), fullPage: true });
    await b.click("#nav-game");
    await cb.setOffline(true);
    await equals(b, "conn-state", "正在重新同步");
    for (const [index,page] of [a,b].entries()) {
      if (page === b) {
        await cb.setOffline(false);
        await equals(b, "room-occupancy", "1 / 4");
        await equals(b, "conn-state", "已连接");
        assert.deepEqual(await b.locator(".seat-name").allInnerTexts(), ["小鲨"]);
      }
      await page.click("#nav-game"); await page.click("#leave-btn");
      await page.click("#exit-confirm"); await visible(page,"#entry-view");
      await page.click("#nav-profile"); await equals(page,"player-chips","未入座");
      assert.equal(Number((await text(page,"player-balance")).replaceAll(",","")), 800+outcomes[index][1]);
    }
    steps.push("一手正常结算、胜率和桌上筹码守恒、按输赢分别返款");
    steps.push("对手断网时房主离桌；恢复联网后对手原页面自动更新名单与连接标志");
    await b.click("#nav-game"); await b.click("#route-create"); await b.click("#create-form [type=submit]");
    await b.click("#scope-accept"); await visible(b,"#invite-code");
    assert.notEqual(await text(b,"invite-code"),invite);
    await b.click("#nav-profile"); await equals(b,"player-chips","200"); await equals(b,"player-hands","1");
    assert.equal(Number((await text(b,"player-balance")).replaceAll(",","")), 600+outcomes[1][1]);
    assert.deepEqual(errors, []);
    steps.push("另一玩家开第二张桌、重新支付买入并保留跨桌战绩");
    return { steps, outcomes, page_errors: errors, model_calls: 0 };
  } finally { try { await browser?.close(); } finally { await beta.close(); } }
}

if (require.main === module) {
  const output = process.argv[2];
  run(output).then(result => {
    if (output) fs.writeFileSync(path.join(output, "browser.json"), JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { run };
