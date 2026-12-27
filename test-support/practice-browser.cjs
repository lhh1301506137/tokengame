"use strict";

// A real Chromium tab, separate practice worker and a fresh loopback server.
// The server request trace includes worker requests, not just the page's fetches.
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { createHash } = require("node:crypto");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function main() {
  const portable = process.argv[2] === "--portable";
  const parent = path.resolve(__dirname, "../artifacts/practice");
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
      const violations = [];
      const viewport = document.documentElement.clientWidth;
      for (const node of document.querySelectorAll(".seat,.cards,.potline,.table-title,button,.tools,#move-panel,.lesson,.stats,aside,.felt,.middle,dd,#outcome,#trial,.trial-sides div,#decision-dialog,#decision-list,#rank-dialog,#rank-page,.rank-best,.rank-rows li,.rank-hands,.rank-scene,.rank-footer")) {
        if (!node.getClientRects().length) continue;
        const r = node.getBoundingClientRect();
        if (r.left < -1 || r.right > viewport + 1 || node.scrollWidth > node.clientWidth + 2) {
          violations.push([node.id || node.className || node.tagName, node.clientWidth, node.scrollWidth]);
        }
      }
      return { viewport, body: document.documentElement.scrollWidth, violations };
    });
    if (sizes.violations.length) out.issues = sizes;
    check(name + " 内容不溢出", !sizes.violations.length && sizes.body <= sizes.viewport);
  };
  const press = async act => p.click('[data-action="' + act + '"]');
  const see = async text => p.locator("#turn").filter({ hasText: text }).waitFor();
  const ready = async () => { await see("轮到你"); await p.locator('#actions [data-action="fold"]').waitFor(); };
  const end = async () => { await p.locator("#outcome strong").waitFor({ timeout: 30_000 }); await see("本手结束"); };
  const configure = async (game, count, level = "gentle") => {
    await p.click("#change");
    await p.selectOption("#choose-game", game);
    await p.selectOption("#choose-count", String(count));
    await p.selectOption("#choose-level", level);
    await p.click("#config [type=submit]");
    await p.waitForFunction(({ game, count }) => {
      const g = document.getElementById("game-name").textContent;
      return g === game && document.querySelectorAll(".seat").length === count &&
        document.querySelector(".felt").getAttribute("aria-busy") === "false" &&
        document.querySelector("#completed").textContent === "0";
    }, { game: game === "holdem" ? "德州扑克" : "炸金花", count });
    await ready();
  };
  const cards = () => p.locator("#hero .playing-card").evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label")));
  async function ranks(game) {
    const hold = game === "holdem";
    const previous = p.viewportSize();
    const choices = hold ? ["you","split","you","other","other","you","split","you"]
      : ["other","you","you","other","you","split","other","you"];
    const before = await Promise.all(["record-number","completed","net","last-move"].map(txt));
    const seen = out.network.length;
    await p.click("#rank-open");
    await p.locator("#rank-dialog[open]").waitFor();
    check(game + " 速查只有固定牌例，无个人手牌标记", await p.locator(".rank-rows li").count() === (hold ? 9 : 6)
      && !await p.locator("#rank-page [data-best]").count());
    const rankLayout = async () => {
      const valid = await p.locator(".rank-rows").evaluate(list => {
        const cards = [...list.querySelectorAll(".playing-card")];
        const widths = cards.map(card => card.getBoundingClientRect().width);
        return list.scrollHeight <= list.clientHeight + 1 && Math.max(...widths) - Math.min(...widths) < 1 &&
          list.lastElementChild.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1 &&
          cards.every(card => card.classList.contains("red") === /红桃|方块/.test(card.getAttribute("aria-label")) &&
            getComputedStyle(card).color === getComputedStyle(cards.find(c => c.className === card.className)).color);
      });
      check(game + " 速查宽度 " + p.viewportSize().width + " 只有一个滚动区，牌面同宽同色", valid);
    };
    await screen(game + "-rank-list");
    await rankLayout();
    await layout(game + " 速查");
    await p.setViewportSize({ width:320, height:680 });
    await layout(game + " 速查 320");
    await rankLayout();
    await screen(game + "-rank-320");
    await p.click("#rank-play");
    const choice = c => p.locator('[data-choice="' + c + '"]');
    for (const [index, correct] of choices.entries()) {
      check(game + " 第" + (index+1) + "题未答不展示解析", !await p.locator(".rank-reason").count()
        && await p.locator(".rank-options button:enabled").count() === 3
        && (await txt("rank-page")).includes((index+1) + " / 8"));
      if (index === 0) {
        await p.click("#rank-list");
        await p.click("#rank-play");
        await layout(game + " 第一题小屏");
        await screen(game + "-rank-question");
      }
      const wrong = index === 0 || index === 7;
      await choice(wrong ? "split" : correct).click();
      check(game + " 第" + (index+1) + "题核对判定与答后锁定", await choice(correct).getAttribute("data-verdict") === "right"
        && await p.locator(".rank-options button:disabled").count() === 3 && await p.locator(".rank-reason h3:focus").count() === 1
        && await p.locator(".rank-best .playing-card").count() === (hold ? 10 : 0)
        && (await txt("rank-page")).includes(wrong ? "再看一眼" : "答对了"));
      if (index === 0) {
        await layout(game + " 小屏解析");
        await screen(game + "-rank-answer-320");
        await p.setViewportSize({ width:1280, height:850 });
      }
      if (index === 1) await screen(game + "-rank-answer");
      if (index === 6) {
        await p.setViewportSize({ width:320, height:680 });
        await p.click("#rank-list");
        await p.click("#rank-play");
        check(game + " 切换速查保留原题和累计成绩", (await txt("rank-page")).includes("7 / 8")
          && (await txt("rank-page")).includes("答对 6 题"));
        await screen(game + "-rank-tie");
      }
      if (index < 7) await choice("next").click();
    }
    await layout(game + " 结尾小屏");
    await screen(game + "-rank-retry");
    check(game + " 本轮错题两道", await choice("missed").innerText() === "只练错题 · 2" &&
      (await txt("rank-page")).includes("这轮答对 6 / 8"));
    await choice("missed").click();
    await choice(choices[0]).click();
    await choice("next").click();
    await choice(choices[7]).click();
    check(game + " 错题都掌握后不再提供空错题集", await choice("missed").count() === 0 && (await txt("rank-page")).includes("这轮全对"));
    await choice("all").click();
    check(game + " 可从头再练", (await txt("rank-page")).includes("1 / 8") && !await p.locator(".rank-reason").count());
    await p.keyboard.press("Escape");
    await p.locator("#rank-dialog").waitFor({ state:"hidden" });
    await p.setViewportSize(previous);
    check(game + " 练习进度未变、返回焦点且无请求", await p.locator("#rank-open:focus").count() === 1 && seen === out.network.length &&
      JSON.stringify(await Promise.all(["record-number","completed","net","last-move"].map(txt))) === JSON.stringify(before));
  }
  try {
    let entry;
    if (portable) {
      const bytes = require("../scripts/package-friends.cjs").collect().get("06-Practice.html");
      // 独立目录中只给浏览器一个文件。即使其他位置有源码也不能依靠旁边的文件。
      const local = path.join(output,"独立试玩");
      fs.mkdirSync(local);
      const target = path.join(local,"TokenGold Practice.html");
      fs.writeFileSync(target,bytes,{flag:"wx"});
      entry = pathToFileURL(target).href;
      out.portable = {sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length};
      out.wallets = "none";
    } else {
      beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
      beta.host.server.on("request", req => out.network.push(req.method + " " + req.url.split("?")[0]));
      entry = beta.publicOrigin + "/practice?game=holdem";
    }
    browser = await loadPlaywright().chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    if (portable) {
      await context.setOffline(true);
      context.on("request", req => {
        if (req.url() !== entry && !req.url().startsWith("blob:")) out.network.push(req.resourceType());
      });
    }
    context.on("page", tab => {
      tab.on("pageerror", e => out.errors.push(e.message));
      tab.on("console", m => { if (m.type() === "error") out.errors.push(m.text().slice(0, 200)); });
      tab.on("download", () => out.errors.push("unexpected_download"));
    });
    await context.route("**/*", route => {
      const url = route.request().url();
      if (portable ? url === entry || url.startsWith("blob:") : new URL(url).origin === beta.publicOrigin) return route.continue();
      out.errors.push("unexpected_origin");
      return route.abort();
    });
    p = await context.newPage();
    p.setDefaultTimeout(9000);
    await p.addInitScript(() => {
      const original = AudioBufferSourceNode.prototype.start;
      window.practiceClipsHeard = [];
      AudioBufferSourceNode.prototype.start = function (at) {
        const result = original.apply(this, arguments);
        const data = this.buffer.getChannelData(0);
        window.practiceClipsHeard.push({ at, rate: this.buffer.sampleRate, length: data.length,
          nonzero: data.some(n => Math.abs(n) > .01) });
        return result;
      };
    });
    phase = "holdem";
    await p.goto(entry);
    await ready();
    if (portable) check("离线文件在无网络时启动专属 Worker，无指向服务器的链接",
      p.workers().length === 1 && p.workers()[0].url().startsWith("blob:") &&
      await p.locator('a[href^="/"],a[href^="http"]').count() === 0);
    await screen("holdem-deal"); await layout(phase);
    const sound = p.locator("#practice-sound");
    check("练习音效默认关闭", await sound.getAttribute("aria-pressed") === "false");
    await sound.click();
    await p.locator('#practice-sound[aria-pressed="true"]').waitFor();
    check("两张底牌，对手只有背面", (await cards()).length === 2 && await p.locator("#opponents .back").count() === 2);
    const deal = await cards();
    await p.click("#pause");
    await press("raise");
    await p.fill("#wager", "201");
    check("无效加注被拦截", await p.isDisabled("[data-action=confirm-amount]"));
    await press("size-6");
    check("半池与最低价重合时去重，点一池只预填金额", await p.locator('#sizes button').count() === 3 &&
      await p.inputValue("#wager") === "6" && (await txt("wager-cost")).includes("再投入 5，剩 194") &&
      await txt("record-number") === "0 步");
    await p.fill("#wager", "8");
    check("总价和新增投入分开", (await txt("wager-cost")).includes("再投入 7"));
    await screen("holdem-raise");
    await ranks("holdem");
    check("退出牌型课不取消原加注草稿或暂停状态", await p.inputValue("#wager") === "8" &&
      await p.isVisible("[data-action=confirm-amount]") && await p.getAttribute("#pause", "aria-pressed") === "true");
    await press("confirm-amount");
    await see("已暂停");
    check("暂停时电脑等待指令", (await txt("record-number")) === "1 步");
    check("加注出现反馈与最近行动", await p.locator(".felt").getAttribute("data-cue") === "wager" &&
      (await txt("last-move")).includes("加注"));
    await press("step");
    await p.waitForFunction(() => document.getElementById("street").textContent === "翻牌");
    await see("已暂停");
    check("单步跟注后翻牌", (await txt("street")) === "翻牌" && await p.locator("#community .playing-card:not(.slot)").count() === 3);
    check("翻牌只标记新到的公共牌", await p.locator(".felt").getAttribute("data-cue") === "board" &&
      await p.locator('#community .playing-card[data-motion="flip"]').count() === 3);
    const flipPlan = await p.locator("#community .playing-card[data-motion=flip]").evaluateAll(nodes =>
      nodes.map(tile => [getComputedStyle(tile).animationDelay, getComputedStyle(tile).animationDuration,
        getComputedStyle(tile, "::before").animationDelay]));
    assert.deepEqual(flipPlan, ["0.1s", "0.14s", "0.18s"].map(t => [t, "0.235s", t]));
    const heard = await p.evaluate(() => window.practiceClipsHeard);
    check("练习实际开声，先加注再跟注，第三段翻牌按序播放", heard.length === 3 &&
      heard.every(s => s.nonzero && s.rate === 32000) && heard[2].length === 10080 &&
      heard[2].at - heard[1].at > .09);
    await sound.click();
    check("本机可静音", await sound.getAttribute("aria-pressed") === "false");
    check("练习翻牌标出五张手牌", (await txt("guide")).includes("我的牌型") && await p.locator('[data-best="personal"]').count() === 5);
    await screen("holdem-flop");
    await p.click("#undo"); await ready();
    await p.locator("#street").filter({ hasText: "翻牌前" }).waitFor();
    check("撤回不会重播下注", await p.locator(".felt").getAttribute("data-cue") === "undo");
    check("撤回到玩家决定之前", (await txt("record-number")) === "0 步" && JSON.stringify(await cards()) === JSON.stringify(deal));
    await p.click("#pause");
    await press("fold"); await end();
    check("未跟注退回并区分净额", (await txt("outcome")).includes("退回 1") && (await txt("outcome")).includes("净变化 -1"));
    await p.click("#retry"); await ready();
    check("重打相同手牌不重复记账", (await txt("completed")) === "0" && (await txt("comparison")).includes("-1") &&
      JSON.stringify(await cards()) === JSON.stringify(deal));
    // Count and advance one decision at a time, waiting for actual state changes.
    await press("call");
    for (const street of ["翻牌", "转牌", "河牌"]) {
      await p.waitForFunction(name => document.getElementById("street").textContent === name, street);
      await p.locator("#actions button[data-action=check]").waitFor();
      await press("check");
    }
    await end(); await screen("holdem-showdown"); await layout("德扑摊牌");
    check("德扑结算后对手摊牌", await p.locator("#opponents .back").count() === 0 && (await txt("completed")) === "1");
    check("结算解析随获奖牌型更新", (await p.locator("#guide .decider").count()) === 1 &&
      await p.locator('[data-best="personal"]').count() === 0 &&
      ((await txt("guide")).includes("牌力相同") || await p.locator('[data-best="winner"]').count() === 5));
    const comparison = p.locator("#guide .rank-match");
    await comparison.locator("summary").click();
    check("复用逐席点数比较，练习玩家称呼可见", await comparison.locator(".match-row").count() === 2 &&
      await comparison.locator(".match-faces b").count() === 10 && /你/.test(await comparison.innerText()) &&
      /松鼠/.test(await comparison.innerText()) && !/[♣♥♦♠]/.test(await comparison.innerText()));
    await comparison.screenshot({path:path.join(output,"practice-ranks.png")});
    out.pages.push("practice-ranks");
    phase = "decision";
    const original = await Promise.all(["actions-log","outcome","comparison","net","community"].map(txt));
    const reopen = async step => {
      await press("choose-decision");
      await press("revisit-" + step);
      await ready();
      check("回到决策点时清除上次摊牌点数", !(await comparison.count()));
    };
    await press("choose-decision");
    const options = p.locator("#decision-list button");
    check("只列本人四次决策，标注原街道和动作", await options.count() === 4 &&
      (await options.nth(1).innerText()).includes("翻牌") && (await options.nth(1).innerText()).includes("过牌"));
    await screen("decision-holdem"); await layout("德扑重选");
    await p.keyboard.press("Escape");
    await p.locator("#decision-dialog").waitFor({ state:"hidden" });
    check("取消重选回到原按钮，仍是本手结算", await p.locator('[data-action="choose-decision"]:focus').count() === 1 &&
      await txt("outcome") === original[1]);
    await reopen(4);
    check("回到翻牌过牌前，无后两街、对手底牌及重放提示", await txt("street") === "翻牌" &&
      await p.locator("#community .playing-card:not(.slot)").count() === 3 &&
      await p.locator("#opponents .back").count() === 2 && await txt("record-number") === "3 步" &&
      (await txt("trial")).includes("过牌") && await p.isDisabled("#retry") && await p.isDisabled("#undo") &&
      await p.locator("#turn:focus").count() === 1 && await p.locator(".felt").getAttribute("data-motion") === "off");
    await screen("trial-flop"); await layout("翻牌试打");
    await press("fold"); await end();
    const diff = Number(await txt("net")) - Number(original[3]);
    check("试打弃牌只记一手，比较净差含平局", await txt("completed") === "1" && (await txt("trial")).includes("弃牌") &&
      await p.locator("#trial p").innerText() === (diff === 0 ? "与原局净变化相同" :
        "比原局" + (diff > 0 ? "多 " : "少 ") + Math.abs(diff) + " 筹码") &&
      !await p.isVisible('[data-action="choose-decision"]'));
    await screen("trial-result-holdem"); await layout("试打结算");
    await p.click("#retry"); await ready();
    check("再试这步仍从翻牌开始，保留原牌", await txt("street") === "翻牌" &&
      JSON.stringify(await cards()) === JSON.stringify(deal) && await txt("completed") === "0");
    await p.click("#pause");
    await press("check"); await see("已暂停");
    await press("restore"); await end();
    check("电脑待行动时直接还原原局和旧对照，未重复结算",
      JSON.stringify(await Promise.all(["actions-log","outcome","comparison","net","community"].map(txt))) === JSON.stringify(original) &&
      await txt("completed") === "1" && await p.isHidden("#trial") && (await txt("last-move")).includes("已还原原局") &&
      await p.locator(".felt").getAttribute("data-motion") === "off");
    await press("next");
    await p.locator("#table-setup").filter({ hasText: "第 2 手" }).waitFor();
    await ready();
    check("自动轮庄后继续行动", (await txt("hero")).includes("大盲"));
    await press("all_in");
    await press("cancel");
    check("取消全下未扣款", await p.isVisible('[data-action="all_in"]'));
    await press("all_in"); await press("confirm-all-in");
    await end();
    check("全下结算", (await txt("completed")) === "2");
    phase = "three";
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.setViewportSize({ width: 390, height: 844 });
    await configure("zhajinhua", 4);
    await screen("three-deal-phone"); await layout("四人炸金花");
    await ranks("zhajinhua");
    check("未看牌时不试算", (await txt("insight")).includes("闷牌") && (await cards()).every(v => v === "暗牌"));
    await press("look");
    await p.locator("#insight dd").first().waitFor();
    check("看牌后才计算", (await cards()).every(v => v !== "暗牌") && (await txt("guide")).includes("跟注 2"));
    check("减少动态时保留看牌反馈并禁用动画", await p.locator(".felt").getAttribute("data-cue") === "reveal"
      && await p.locator("#hero .playing-card").evaluateAll(cards => cards.length === 3 &&
        cards.every(c => getComputedStyle(c).animationName === "none")));
    await press("compare");
    check("三位合法比牌对象", await p.locator("#compare-targets button").count() === 3);
    await screen("three-compare-phone"); await layout("比牌对象");
    await press("compare-p2");
    await p.locator("#actions-log li.mine").filter({ hasText: "与白鹭比牌" }).waitFor();
    check("指定目标的比牌记录", (await txt("actions-log")).includes("出局"));
    await p.click("#undo");
    await p.locator("#record-number").filter({ hasText: "1 步" }).waitFor();
    check("比牌撤销仍保留看牌", (await cards()).every(v => v !== "暗牌"));
    await p.click("#undo");
    await p.locator("#record-number").filter({ hasText: "0 步" }).waitFor();
    check("撤销看牌后重新隐藏", (await cards()).every(v => v === "暗牌") && (await txt("insight")).includes("闷牌"));
    await press("fold"); await end(); await screen("three-settle-phone");
    check("本人弃牌后多名电脑能自行结算", (await txt("completed")) === "1");
    check("炸金花未公开的比牌不能展示点数", !(await comparison.count()));
    phase = "decision-three";
    await p.setViewportSize({ width: 320, height: 780 });
    await press("choose-decision");
    await layout("小屏选步");
    await screen("decision-three-320");
    await p.click("#close-decisions");
    await reopen(1);
    await press("look");
    await p.locator("#insight dd").first().waitFor();
    await press("compare");
    await layout("小屏试打比牌"); await screen("trial-three-320");
    await p.click("#retry");
    await p.locator("#record-number").filter({ hasText: "0 步" }).waitFor();
    check("再试后恢复闷牌，清除前次比牌选择、试算和后续记录",
      (await cards()).every(v => v === "暗牌") && (await txt("insight")).includes("闷牌") &&
      await p.isHidden("#compare-targets") && await p.isDisabled("#undo") && await p.isDisabled("#retry"));
    await press("restore"); await end();
    check("还原四人原局不改变统计", await txt("completed") === "1" && await p.isHidden("#trial") && await txt("net") === "-1");
    for (const width of [320, 375, 768, 1024, 1280]) {
      await p.setViewportSize({ width, height: 800 }); await layout("三张牌 " + width);
    }
    await configure("holdem", 4, "balanced");
    for (const width of [1024, 800, 390, 320]) {
      await p.setViewportSize({ width, height: 800 }); await layout("四人德扑 " + width);
    }
    await screen("holdem-four-compact");
    phase = "reload";
    await p.reload(); await ready();
    await press("call");
    await p.locator("#rank-open:enabled").click();
    await p.locator("#rank-dialog[open]").waitFor();
    const steps = await txt("record-number");
    await p.waitForTimeout(1100);
    check("速查打开时电脑不抢步", steps === "1 步" && await txt("record-number") === steps);
    await p.click("#rank-close");
    await p.waitForFunction(() => Number.parseInt(document.querySelector("#record-number").textContent) >= 2);
    check("关掉速查恢复先前的自动行动", await p.getAttribute("#pause","aria-pressed") !== "true");
    await p.reload(); await ready();
    check("刷新后清空本页练习", (await txt("completed")) === "0" && (await txt("record-number")) === "0 步");
    const registered = await p.evaluate(() => ({
      local: Object.keys(localStorage), tab: Object.keys(sessionStorage), cookie: document.cookie,
    }));
    check("练习页无本地资料或登录痕迹", !registered.local.length && !registered.tab.length && !registered.cookie);
    const assets = new Set([
      "/practice", "/practice.css", "/showdown.css", "/practice.mjs", "/practice-core.mjs", "/practice-worker.mjs",
      "/game-catalog.js", "/card-insight.js", "/hand-guide.js", "/rank-guide.js", "/wager-sizing.js",
      "/table-motion.js", "/table-foley.js",
      "/practice/cards.mjs", "/practice/holdem.mjs", "/practice/zhajinhua.mjs",
    ].map(pathname => "GET " + pathname));
    if (portable) check("单文件重新打开仍脱机，无网络、辅助文件或模型请求",
      (await p.evaluate(()=>!navigator.onLine)) && p.url() === entry && !out.network.length && !beta);
    else check("无模型、建房、入座或钱包请求", beta.host.sessions.size === 0 &&
      new Set(out.network).size === assets.size && out.network.every(x => assets.has(x)));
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
