"use strict";

// No model, saved browser profile, external service or persistent wallet.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function main() {
  const parent = path.resolve(__dirname, "../artifacts/library");
  fs.mkdirSync(parent, { recursive: true });
  const output = fs.mkdtempSync(path.join(parent, "browser-"));
  console.log(output);
  const start = performance.now();
  const out = { result: "fail", checks: [], pages: [], network: [], errors: [], wallets: "memory", real_models: 0 };
  let beta, browser, p, phase = "start";
  const check = (name, condition) => { assert.ok(condition, name); out.checks.push(name); };
  const txt = id => p.locator("#" + id).innerText();
  const screen = async name => {
    await p.screenshot({ path: path.join(output, name + ".png"), animations: "disabled", fullPage: true });
    out.pages.push(name);
  };
  const layout = async name => {
    const sizes = await p.evaluate(() => {
      const issues = [];
      const width = document.documentElement.clientWidth;
      for (const node of document.querySelectorAll(".workspace-link, .shelf-game, .shelf-label, .shelf-body, .shelf-actions > *, .shelf-partner, .shelf-ranks, .shelf-rules summary, .library-head button, .library-shelf button")) {
        if (!node.getClientRects().length) continue;
        const rect = node.getBoundingClientRect();
        if (rect.x < -1 || rect.right > width + 1 || node.scrollWidth > node.clientWidth + 1) {
          issues.push([node.id || node.className, rect.x, node.scrollWidth, node.clientWidth]);
        }
      }
      for (const shelf of document.querySelectorAll(".shelf-tools")) {
        const nodes = shelf.querySelectorAll(".shelf-partner, .shelf-ranks, summary");
        const bounds = [...nodes].filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect());
        if (bounds.some((a,i) => bounds.slice(i+1).some(b =>
          a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1))) {
          issues.push(["工具互相遮挡", width]);
        }
      }
      return { width, scrollWidth: document.documentElement.scrollWidth, issues };
    });
    if (sizes.issues.length) out.issues = sizes;
    check(name + " 内容不溢出", !sizes.issues.length && sizes.scrollWidth <= sizes.width);
  };
  const shelf = game => '.shelf-game[data-game="' + game + '"] ';
  const zjh = shelf("zhajinhua"), poker = shelf("holdem");
  const visible = target => p.locator(target).waitFor({ state: "visible" });
  const ready = () => visible(zjh + ".primary:enabled");
  try {
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
    beta.host.server.on("request", req => out.network.push(req.method + " " + req.url.split("?")[0]));
    browser = await loadPlaywright().chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    context.on("page", page => {
      page.on("pageerror", e => out.errors.push(e.message));
      page.on("dialog", dialog => dialog.dismiss());
      page.on("download", () => out.errors.push("unexpected_download"));
    });
    await context.route("**/*", route => {
      if (new URL(route.request().url()).origin === beta.publicOrigin) return route.continue();
      out.errors.push("unexpected_origin");
      return route.abort();
    });
    p = await context.newPage();
    p.setDefaultTimeout(9000);
    phase = "library";
    await p.goto(beta.publicOrigin + "/?page=library");
    await ready();
    await p.waitForFunction(() => document.querySelector(".shelf-record").textContent.includes("还没"));
    check("两个游戏均可开房", await p.locator(".shelf-actions .primary:enabled").count() === 2);
    await screen("shelf-night");
    await layout("桌面");
    for (const [row, name, count] of [[poker,"德州扑克",9],[zjh,"炸金花",6]]) {
      const tab = context.waitForEvent("page", { timeout: 12_000 });
      await p.click(row + ".shelf-ranks");
      const guide = await tab;
      await guide.locator("#rank-dialog[open]").waitFor({ timeout: 9000 });
      check(name + "打开对应牌型课，不跳转本页", await guide.locator("#rank-title").innerText() === name + " · 牌型课" &&
        await guide.locator(".rank-rows li").count() === count && await guide.evaluate(() => !opener) &&
        await p.isVisible("#library-main") && beta.host.sessions.size === 0);
      await guide.click("#rank-close");
      check(name + "关闭速查后可直接单人练习", await guide.locator("#game-name").innerText() === name && await guide.isEnabled("#rank-open"));
      await guide.close();
    }
    await p.click(zjh + ".shelf-star");
    await p.click("#library-saved");
    check("只看收藏", await p.locator(poker.trim()).isHidden() && await txt("library-count") === "1 款");
    await p.reload();
    await ready();
    check("刷新后保留收藏", await p.locator(zjh + ".shelf-star").getAttribute("aria-pressed") === "true");
    await p.click("#library-saved");
    await p.click(zjh + ".shelf-star");
    check("取消最后一项有引导", (await txt("library-message")).includes("还没有收藏"));
    await p.click("#library-all");
    await p.click(zjh + "summary");
    check("目录可查完整规则", (await p.locator(zjh + "details p").innerText()).includes("A23"));
    await p.click(zjh + ".shelf-partner");
    await visible("#ai-zhajinhua-panel");
    check("正确工作室且不进房", (await p.locator("#ai-zhajinhua-tab").getAttribute("aria-selected")) === "true" &&
      await p.locator("#table-main").isHidden());
    await p.goBack();
    await visible("#library-main");
    check("返回库保留已展开规则", await p.locator(zjh + "details p").isVisible());
    await p.click(zjh + "summary");
    await p.click("#library-join");
    check("只跳转加入，不自动接受", await p.locator("#join-code").isVisible() && await p.locator("#scope-gate").isHidden());
    await p.goBack();
    await p.click(zjh + ".primary");
    check("开房先选择正确游戏", await p.inputValue("#create-game") === "zhajinhua" &&
      new URL(p.url()).searchParams.get("game") === "zhajinhua");
    await p.reload();
    await visible("#create-game:enabled");
    check("刷新保留创建游戏", await p.inputValue("#create-game") === "zhajinhua" &&
      (await p.locator("#route-practice").getAttribute("href")).endsWith("zhajinhua"));
    await p.selectOption("#create-game", "holdem");
    await p.reload();
    await visible("#create-game:enabled");
    check("直接改成德扑不回弹", await p.inputValue("#create-game") === "holdem");
    phase = "small";
    await p.click("#nav-settings"); await p.click("#settings-appearance-tab");
    await p.selectOption("#appearance-font-size", "large"); await p.selectOption("#appearance-theme", "light");
    await p.click("#nav-library");
    for (const width of [320, 350, 390, 460, 462, 590, 602, 759, 768, 1000, 1366]) {
      await p.setViewportSize({ width, height: 860 });
      await layout("大字号 " + width);
      if ([390, 768, 1366].includes(width)) await screen("library-" + width);
    }
    phase = "outage";
    await p.route("**/api/games", route => route.fulfill({ status: 503, json: { ok: false } }), { times: 1 });
    await p.reload();
    await visible("#library-retry");
    check("故障不放行开房", await p.locator(".shelf-actions button:disabled").count() === 2);
    const newTab = context.waitForEvent("page", { timeout: 12_000 });
    await p.click(zjh + ".shelf-practice");
    const lab = await newTab;
    await lab.locator("#hero .playing-card").first().waitFor({ timeout: 10_000 });
    check("无目录也可独立练习", (await lab.locator("#game-name").innerText()) === "炸金花" && await lab.evaluate(() => !opener));
    await lab.close();
    await p.click("#library-retry");
    await ready();
    check("目录重试成功", (await txt("library-message")) === "");
    phase = "unlisted";
    await p.route("**/api/games", async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.games = data.games.filter(game => game.id === "holdem");
      await route.fulfill({ response, json: data });
    }, { times: 1 });
    await p.goto(beta.publicOrigin + "/?room=create&game=zhajinhua");
    await visible("#create-game:enabled");
    check("目标游戏缺失不能悄悄开扑克桌", await p.inputValue("#create-game") === "");
    await p.fill("#create-player", "合成玩家");
    await p.click("#create-form [type=submit]");
    await visible("#entry-error");
    check("不显示落座确认", await p.isHidden("#scope-gate"));
    await p.click("#nav-library");
    await visible(zjh.trim());
    check("仅允许服务端支持的规则", await p.isEnabled(poker + ".primary") && await p.isDisabled(zjh + ".primary"));
    phase = "seat";
    await p.reload(); await ready();
    await p.click(zjh + ".primary"); await p.fill("#create-player", "合成玩家");
    await p.click("#create-form [type=submit]"); await p.click("#scope-accept");
    await visible("#invite-code");
    await p.click("#nav-library");
    await visible("#library-main");
    check("只能回同座", await p.isDisabled(poker + ".primary") &&
      (await p.locator(zjh + ".primary").innerText()) === "回到牌桌" && await txt("library-join") === "回到牌桌");
    await p.click(zjh + ".primary");
    await visible("#leave-btn");
    check("从游戏库回到正确牌桌", (await txt("workspace-title")).includes("炸金花"));
    await p.click("#leave-btn");
    await p.click("#exit-confirm"); await visible("#entry-view");
    await p.click("#nav-library"); await ready();
    check("离桌后恢复创建能力", await p.locator(".shelf-actions button:enabled").count() === 2);
    phase = "complete";
  } catch (err) {
    out.errors.push({ phase, message: err.message, stack: err.stack });
    await screen("failure").catch(() => {});
  } finally {
    try { await browser?.close(); } catch (e) { out.errors.push(e.message); }
    try { await beta?.close(); } catch (e) { out.errors.push(e.message); }
  }
  out.wall_ms = performance.now() - start;
  out.result = phase === "complete" && !out.errors.length ? "pass" : "fail";
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(out, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ result: out.result, checks: out.checks.length, phase, errors: out.errors.slice(0, 2), issues: out.issues }).slice(0, 900));
  if (out.result !== "pass") process.exitCode = 1;
}
if (require.main === module) main().catch(err => { console.error(err); process.exitCode = 1; });
