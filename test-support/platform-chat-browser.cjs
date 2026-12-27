"use strict";

// 使用刚生成并完整解压的包。两页各有独立浏览器资料，只有旧聊天经合成事件预置。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { unpack } = require("./friend-session-browser.cjs");
const { outputDirectory } = require("./review-recovery-browser.cjs");

async function run(out) {
  const dir = outputDirectory(out);
  const { root, start, zip } = unpack(dir);
  const { startBeta } = require(path.join(root, "src/run-beta.cjs"));
  const data = { result: "fail", sha256: zip.sha256, version: start.packageVersion, wallet: ":memory:",
    history: 96, real_calls: 0, external_blocked: 0, errors: [], pages: [], changes: [] };
  const pages = [], pending = new Set();
  let beta, browser;
  async function prepare(i) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, serviceWorkers: "block" });
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === beta.origin) return route.continue();
      data.external_blocked++;
      return route.abort();
    });
    const page = await context.newPage();
    pages[i] = page;
    const stats = data.pages[i] = { full: 0, reused: 0 };
    page.setDefaultTimeout(12000);
    page.on("pageerror", e => data.errors.push(e.name));
    page.on("response", r => {
      const uri = new URL(r.url());
      if (r.status() >= 400) data.errors.push(uri.pathname + " " + r.status());
      if (uri.pathname !== "/api/view") return;
      const done = r.json().then(body => {
        assert.equal(body.ok, true);
        assert.doesNotMatch(JSON.stringify(body), /timeline_(digest|recent|check)/);
        if (body.chat_unchanged) {
          assert.equal(Object.hasOwn(body.view, "messages"), false);
          stats.reused++;
        } else {
          assert.ok(Array.isArray(body.view.messages));
          if (body.view.messages.length >= data.history) stats.full++;
        }
      }).catch(e => data.errors.push("view " + e.name)).finally(() => pending.delete(done));
      pending.add(done);
    });
    await page.goto(beta.origin + "/?room=" + (i ? "join" : "create"));
    await page.waitForSelector(".first-play-panel");
  }
  const visible = (p, text, isVisible = true) => p.waitForFunction(
    ({ text, isVisible }) => document.querySelector("#timeline").textContent.includes(text) === isVisible,
    { text, isVisible });
  async function toggle(p) {
    const menu = p.locator(".seat-chat-menu").filter({ has: p.locator('summary[title*="青竹"]') });
    if (await menu.getAttribute("open") === null) await menu.locator("summary").click();
    await menu.locator('[data-hide-target="player"]').click();
  }
  try {
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
    assert.equal(beta.adapter, null);
    const { ai, rooms } = beta.surface.orchestrator;
    browser = await loadPlaywright().chromium.launch({ headless: true, args: ["--disable-background-networking"] });
    await Promise.all([prepare(0), prepare(1)]);
    const [a, b] = pages;
    await a.click("#route-create");
    await b.click("#route-join");
    await a.fill("#create-player", "春山");
    await a.click("#create-seat");
    await a.click("#scope-accept");
    await a.waitForSelector("#invite-code");
    await b.fill("#join-player", "青竹");
    await b.fill("#join-code", (await a.innerText("#invite-code")).trim());
    await b.click("#join-form [type=submit]");
    await b.click("#scope-accept");
    await Promise.all(pages.map(p => p.waitForFunction(() => document.querySelector("#room-occupancy").textContent === "2 / 4")));
    const seat = rooms.occupiedSeats()[1];
    assert.equal(seat.player_identity.nickname, "青竹");
    for (let i = 1; i <= data.history; i++) ai.record("PLAYER_PUBLIC_SPEECH", {
      hand_index: 0, seat_id: seat.seat_id, player_id: seat.player_id, player_nickname: seat.player_identity.nickname,
      speaker_type: "PLAYER", scope: "TABLE_PUBLIC", text: "合成长桌记录第" + i + "句",
    });
    const last = "合成长桌记录第96句";
    await Promise.all(pages.map(p => visible(p, last)));
    data.changes.push("both-history");
    for (const p of pages) {
      await p.waitForResponse(async r => new URL(r.url()).pathname === "/api/view" && (await r.json()).chat_unchanged === true);
      await visible(p, last);
    }
    data.changes.push("both-reuse");
    await toggle(a);
    await visible(a, last, false);
    await visible(b, last);
    data.changes.push("hide-only-a");
    const line = "这句是桌上刚发的";
    // 必须先在 A 页收到该行并核对隐藏标志，避免消息尚未抵达就误判为隐藏。
    const receivedHidden = a.waitForResponse(async r => {
      if (new URL(r.url()).pathname !== "/api/view") return false;
      return (await r.json()).view?.messages?.some(m => m.text === line && m.hidden === true) === true;
    });
    await b.fill("#say-text", line);
    await b.click("#say-submit");
    await Promise.all([visible(b, line), receivedHidden]);
    await a.waitForResponse(async r => new URL(r.url()).pathname === "/api/view" && (await r.json()).chat_unchanged === true);
    await visible(a, line, false);
    data.changes.push("new-hidden-on-arrival");
    await toggle(a);
    await Promise.all(pages.map(p => visible(p, line)));
    await visible(a, last);
    data.changes.push("restore-history-and-new");
    assert.equal(ai.publicTimeline().length, data.history + 1);
    assert.ok(data.pages[0].full >= 4 && data.pages[1].full >= 2);
    assert.ok(data.pages.every(x => x.reused >= 1));
    await Promise.all([...pending]);
    assert.deepEqual(data.errors, []);
    assert.equal(start.verifyPackage(root), zip.count - 1);
    data.result = "pass";
  } finally {
    try {
      for (const p of pages) p?.removeAllListeners("response");
      await Promise.allSettled([...pending]);
      await browser?.close();
    } finally {
      try { await beta?.close(); } finally {
        fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
      }
    }
  }
  console.log(data.result, data.pages, data.changes);
}

if (require.main === module) run(process.argv[2]).catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { run };
