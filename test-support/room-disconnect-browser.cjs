"use strict";

const assert = require("node:assert/strict");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function run() {
  let clockOffset = 0;
  const surface = new CommandSurface({ now: () => Date.now() + clockOffset, walletFile: ":memory:" });
  let beta, browser;
  const pageErrors = [];
  try {
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "",
      TOKENGAME_REMOTE_WAKE: "0", TOKENGAME_COMMAND_ORIGIN: "" }, surface });
    browser = await loadPlaywright().chromium.launch({ headless: true, args: [
      "--disable-background-networking", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ] });
    const [owner, guest] = await Promise.all([browser.newContext(), browser.newContext()]);
    await owner.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { async writeText(value) { window.testClip = value; } },
    }));
    const [a, b] = await Promise.all([owner.newPage(), guest.newPage()]);
    for (const page of [a, b]) {
      page.setDefaultTimeout(15_000);
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin === beta.origin && !url.pathname.startsWith("/api/model/")) return route.continue();
        pageErrors.push("unexpected_request");
        return route.abort();
      });
    }
    const equals = (page, id, value) => page.waitForFunction(([id, value]) =>
      document.getElementById(id)?.textContent === value, [id, value]);
    const self = page => page.locator('.seat[data-viewer="true"]');
    const aOnB = b.locator('.seat[data-viewer="false"]');
    const checkSeat = async (locator, label, id) => {
      assert.equal(await locator.locator(".seat-index").innerText(), label);
      assert.equal(await locator.getAttribute("data-seat-id"), id);
    };

    await a.goto(beta.origin + "/?room=create");
    if (await a.isVisible(".first-play-skip")) await a.click(".first-play-skip");
    await a.selectOption("#create-max-seats", "4");
    await a.fill("#create-player", "断线甲");
    await a.click("#create-form [type=submit]");
    await a.check("#scope-without-ai");
    await a.click("#scope-accept");
    await equals(a, "start-reason", "等待好友入座");
    await a.click("#copy-invite");
    const invite = await a.evaluate(() => window.testClip);
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(invite));
    await b.goto(beta.origin + "/?room=join");
    if (await b.isVisible(".first-play-skip")) await b.click(".first-play-skip");
    await b.fill("#join-player", "留桌乙");
    await b.fill("#join-code", invite);
    await b.click("#join-form [type=submit]");
    await b.check("#scope-without-ai");
    await b.click("#scope-accept");
    await Promise.all([a, b].map(page => equals(page, "room-occupancy", "2 / 4")));
    const aId = await self(a).getAttribute("data-seat-id");
    const bId = await self(b).getAttribute("data-seat-id");
    assert.ok(aId && bId && aId !== bId);
    await checkSeat(self(b), "第 2 席", bId);
    await b.click("#ready-toggle");
    await equals(b, "ready-hint", "等第 1 席准备");

    // 保持页面打开，通过浏览器断网让真实协调器租约到期。
    const dropOwner = async () => {
      await owner.setOffline(true);
      await equals(a, "conn-state", "正在重新同步");
      await aOnB.locator(".retention").waitFor({ state: "visible" });
      await equals(b, "start-reason", "等待好友重连或入座");
      await equals(b, "ready-hint", "等第 1 席重连");
      assert.equal(await a.isVisible("#ready-panel"), false);
      await checkSeat(aOnB, "第 1 席", aId);
      await checkSeat(self(b), "第 2 席", bId);
      assert.equal(await b.locator("#conn-state").innerText(), "已连接");
    };
    await dropOwner();
    await owner.setOffline(false);
    await equals(a, "conn-state", "已连接");
    await aOnB.locator(".retention").waitFor({ state: "hidden" });
    await equals(b, "ready-hint", "等第 1 席准备");
    await checkSeat(self(a), "第 1 席", aId);
    await a.click("#nav-profile");
    await equals(a, "player-balance", "800");
    await equals(a, "player-chips", "200");
    await a.click("#nav-game");

    // 刷新时模拟首个恢复请求已送达但响应丢失，后续重试必须沿用同一条连接。
    const connectionIds = [];
    const resumeUrl = beta.origin + "/api/session/resume";
    await a.route(resumeUrl, async route => {
      connectionIds.push(route.request().postDataJSON().connection_id);
      if (connectionIds.length > 1) return route.continue();
      const delivered = await route.fetch();
      assert.equal(delivered.status(), 200);
      await delivered.dispose();
      await route.fulfill({ status: 503, json: { ok: false, code: "core_unavailable" } });
    });
    await a.reload();
    await equals(a, "conn-state", "正在重连原座位");
    await equals(a, "conn-state", "已连接");
    assert.equal(connectionIds.length, 2);
    assert.ok(connectionIds[0] && connectionIds[0] === connectionIds[1]);
    await checkSeat(self(a), "第 1 席", aId);
    await a.unroute(resumeUrl);

    await dropOwner();
    // 两边先看到真实断线，再只把测试权威的 120 秒保留窗推进到期。
    clockOffset += TABLE_LIFECYCLE_V1.recoveryRetentionMs + 1;
    await equals(b, "room-occupancy", "1 / 4");
    await equals(b, "start-reason", "等待好友入座");
    await equals(b, "ready-hint", "等待好友入座");
    await checkSeat(self(b), "第 2 席", bId);
    await owner.setOffline(false);
    await a.locator("#entry-view").waitFor({ state: "visible" });
    assert.match(await a.locator("#entry-error").innerText(), /失效|释放|不在你名下/);
    await a.click("#nav-profile");
    await equals(a, "player-balance", "1,000");
    await equals(a, "player-chips", "未入座");
    await b.click("#nav-profile");
    await equals(b, "player-balance", "800");
    await equals(b, "player-chips", "200");
    await b.click("#nav-game");

    await a.click("#nav-game");
    await a.click("#route-join");
    await a.fill("#join-code", invite);
    await a.click("#join-form [type=submit]");
    await a.check("#scope-without-ai");
    await a.click("#scope-accept");
    await Promise.all([a, b].map(page => equals(page, "room-occupancy", "2 / 4")));
    const newId = await self(a).getAttribute("data-seat-id");
    assert.ok(newId && newId !== aId);
    await checkSeat(aOnB, "第 1 席", newId);
    await equals(b, "ready-hint", "等第 1 席准备");
    await equals(b, "ready-count", "1 / 2 人已准备");
    await checkSeat(self(b), "第 2 席", bId);
    await a.click("#nav-profile");
    await equals(a, "player-balance", "800");
    assert.deepEqual(pageErrors, []);
    return { short_disconnect: true, lost_resume_response: true, expired_refund: 200,
      guest_seat_number: 2, manual_rejoin: true, retained_readiness: true, clock_advance_ms: clockOffset, model_calls: 0 };
  } finally {
    try { await browser?.close(); } finally {
      try { await beta?.close(); } finally { surface.orchestrator.rooms.playerWallet.close(); }
    }
  }
}

if (require.main === module) run().then(result => console.log(JSON.stringify(result))).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
module.exports = { run };
