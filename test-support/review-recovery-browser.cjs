"use strict";

// node test-support/review-recovery-browser.cjs [--output] <新目录>
// 两款游戏顺序运行，每桌三份临时浏览器资料。所有操作经网页，只读权威公开复盘核对输赢。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

function outputDirectory(target) {
  if (target) {
    const dir = path.resolve(target);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.mkdirSync(dir);
    return dir;
  }
  const root = path.resolve(__dirname, "../artifacts/review-recovery");
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, "browser-"));
}

const together = (pages, f) => Promise.all(pages.map(f));
const names = ["春山", "晚风", "松月"];
const netLabel = n => n > 0 ? "你净赢 +" + n : n < 0 ? "你净输 " + n : "你本手持平";
const hand = (p, index, status) => p.waitForFunction(([n, status]) => {
  const v = JSON.parse(window.render_game_to_text());
  return v.room?.hand_index === n && v.hand?.status === status && !document.getElementById("actions").inert;
}, [index, status]);

// 只取本例用到的字段，不把底牌、房间、座位或浏览器凭据写进报告。
const snapshot = p => p.evaluate(() => {
  const v = JSON.parse(window.render_game_to_text());
  const me = v.seats.find(s => s.is_viewer);
  const text = id => document.getElementById(id).textContent;
  return {
    index: v.room?.hand_index, game: v.room?.game_id, id: v.hand?.hand_id, status: v.hand?.status,
    me: me?.seat_id, actor: v.hand?.actor_seat_id, ai: me?.ai.mode, ledger: me?.ledger_stack, inHand: me?.in_hand,
    canAct: v.action_panel?.is_actor, deadline: v.action_panel?.action_deadline_at,
    turn: text("action-turn-status"), buttons: document.querySelectorAll("#action-buttons button").length,
    clock: Number(text("action-deadline").match(/(\d+)\s*秒/)?.[1]),
    stale: document.getElementById("table-main").dataset.stale === "true",
    locked: document.getElementById("action-buttons").inert, online: navigator.onLine,
    seats: v.seats.map(s => ({ id: s.seat_id, chips: s.stack, inHand: s.in_hand })),
  };
});

async function fold(page, index) {
  await page.waitForFunction(n => {
    const v = JSON.parse(window.render_game_to_text());
    return v.room?.hand_index === n && v.hand?.status === "active" && v.action_panel.is_actor &&
      !document.getElementById("actions").inert && !document.getElementById("action-buttons").inert;
  }, index);
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === "/api/action" && r.request().postDataJSON().command === "hand.act"),
    page.click('#action-buttons button[data-action="fold"]')
  ]);
  assert.ok(response.ok() && (await response.json()).ok && response.request().postDataJSON().params.action === "fold");
  await page.waitForFunction(() => {
    const v = JSON.parse(window.render_game_to_text());
    return !v.action_panel.is_actor && !document.getElementById("actions").inert;
  });
}

async function scenario(game, browser, dir, report) {
  const holdem = game === "holdem";
  const row = report.games[game] = { phase: "start", checks: [], hands: [], pages: 0, folds: 0 };
  const contexts = [], pages = [];
  let firstStacks;
  const check = (name, ok) => {
    if (!ok) row.failed_check = name;
    assert.ok(ok, name);
    row.checks.push(name);
  };
  let beta;
  async function shot(page, label) {
    const file = game + "-" + label + ".png";
    await page.screenshot({ path: path.join(dir, file), animations: "disabled",
      mask: [page.locator("#room-id:visible,#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole:visible")] });
    report.pictures.push(file);
  }
  try {
    beta = await startBeta({ walletFile: ":memory:", env: {
      TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: ""
    } });
    check("独立回环牌桌，无推理适配器", beta.adapter === null && /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin));
    row.phase = "enter";
    let invite;
    for (const [i, name] of names.entries()) {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, acceptDownloads: false });
      contexts.push(ctx);
      await denyWorkers(ctx, () => report.errors.push("service_worker"));
      ctx.on("page", () => { row.pages++; });
      await ctx.route("**/*", route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== beta.origin || url.pathname.startsWith("/api/model/")) {
          report.blocked_requests++;
          return route.abort();
        }
        if (url.pathname === "/api/action" && req.postDataJSON().command === "hand.act") row.folds++;
        return route.continue();
      });
      const page = await ctx.newPage();
      pages.push(page);
      page.setDefaultTimeout(12_000);
      page.on("pageerror", () => report.errors.push("pageerror"));
      page.on("download", () => report.errors.push("download"));
      page.on("response", r => {
        if (r.status() >= 400 && new URL(r.url()).pathname.startsWith("/api/")) report.errors.push("api_" + r.status());
      });
      const mode = i ? "join" : "create";
      await page.goto(beta.origin + "/?room=" + mode);
      if (await page.isVisible(".first-play-skip")) await page.click(".first-play-skip");
      if (i) await page.fill("#join-code", invite);
      else {
        await page.selectOption("#create-game", game);
        await page.selectOption("#create-max-seats", "3");
      }
      await page.fill("#" + mode + "-player", name);
      await page.click("#" + mode + "-form [type=submit]");
      await page.check("#scope-without-ai");
      await page.click("#scope-accept");
      await page.waitForSelector("#scope-gate", { state: "hidden" });
      await page.waitForFunction(n => document.getElementById("room-occupancy").textContent === n + " / 3", i + 1);
      if (!i) {
        invite = await page.textContent("#invite-code");
        assert.ok(/^[A-Za-z0-9_-]{43}$/.test(invite));
      }
    }
    row.phase = "first-hand";
    await together(pages, p => p.click("#ready-toggle"));
    await together(pages, p => hand(p, 1, "active"));
    const opened = await together(pages, snapshot);
    const ids = opened.map(v => v.me);
    const missing = holdem ? 0 : 1, seat = ids[missing];
    const off = pages[missing], online = pages.filter(p => p !== off);
    check("三人原座入局，AI 全关", new Set(ids).size === 3 && ids.every(Boolean) &&
      opened.every(v => v.game === game && v.id === opened[0].id && v.ai === "OFF" && v.ledger === 200 &&
        v.seats.every(s => s.inHand)) && opened[missing].canAct);
    if (!holdem) {
      await off.click("#sitout-toggle");
      await off.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.some(s => s.is_viewer && s.sit_out_after_hand));
    }
    await fold(off, 1);
    const last = await snapshot(off);
    check("断线前第 1 手仍在进行，掉线席已主动弃牌", last.index === 1 && last.status === "active" && !last.canAct);
    row.phase = "offline";
    let offline = false, leaked = 0;
    off.on("response", r => { if (offline && r.ok() && r.url() === beta.origin + "/api/view") leaked++; });
    const began = performance.now();
    await off.context().setOffline(true);
    try {
      await off.waitForSelector("#sync-notice:visible");
      await off.waitForFunction(() => !navigator.onLine && document.getElementById("action-buttons").inert &&
        document.getElementById("table-main").dataset.stale === "true");
      offline = true;
      // 首手只剩一人弃牌即可结算。德扑第 2 手 A 轮到大盲，另外两人依次弃牌。
      // 炸金花 B 已主动暂离，第 2 手由 A、C 玩完。全程不代断线玩家行动。
      for (const n of [1, 2]) {
        row.phase = "finish-" + n;
        await together(online, p => hand(p, n, "active"));
        await online[0].waitForFunction(old => {
          const v = JSON.parse(window.render_game_to_text());
          return v.hand.actor_seat_id !== old;
        }, seat);
        const first = await snapshot(online[0]);
        const count = n === 1 ? 1 : first.seats.filter(s => s.inHand).length - 1;
        let acting = first.actor;
        for (let i = 0; i < count; i++) {
          const actor = pages[ids.indexOf(acting)];
          assert.ok(online.includes(actor));
          await fold(actor, n);
          if (i + 1 < count) acting = (await snapshot(actor)).actor;
        }
        await together(online, p => hand(p, n, "complete"));
        const done = await together(online, snapshot);
        const review = beta.surface.orchestrator.projection().last_review;
        if (n === 1) firstStacks = review.seats.map(s => s.end);
        const mine = review.seats.find(s => s.seat_id === seat);
        const end = done[0].seats.find(s => s.id === seat).chips;
        const start = row.hands.at(-1)?.end ?? 200;
        row.hands.push({ index: n, played: !!mine, start, end, net: mine?.net ?? null });
        check("第 " + n + " 手两在线页面与权威账目相符", review.hand_index === n &&
          review.actions.every(a => !a.automatic) && done.every(v => v.seats.reduce((sum, s) => sum + s.chips, 0) === 600 &&
            review.seats.every(s => s.end === v.seats.find(visible => visible.id === s.seat_id)?.chips)) &&
          (mine ? mine.start === start && mine.net === end - start : end === start));
      }
      row.phase = "third-hand";
      await together(online, p => hand(p, 3, "active"));
      const frozen = await snapshot(off);
      check("第三手开局前断网页一直停在第一手，没有成功读取新投影",
        frozen.id === last.id && frozen.index === 1 && frozen.status === "active" &&
        frozen.stale && frozen.locked && !frozen.online && leaked === 0);
    } finally {
      offline = false;
      row.offline_ms = Math.round(performance.now() - began);
      await off.context().setOffline(false);
    }
    row.phase = "recover";
    await off.waitForFunction(() => document.getElementById("conn-state").dataset.state === "connected" &&
      document.getElementById("hand-index").textContent === "3");
    const [current, reference] = await Promise.all([snapshot(off), snapshot(online[0])]);
    row.third_hand_participant = current.inHand;
    check("回到原座，第三手行动者、截止时刻与在线席相同", current.me === seat && current.ledger === row.hands[1].end &&
      current.id === reference.id && current.actor && current.actor === reference.actor &&
      Number.isFinite(current.deadline) && current.deadline === reference.deadline && current.ai === "OFF" &&
      current.index === 3 && current.status === "active" && current.online && !current.stale && !current.locked &&
      !current.canAct && current.turn === (holdem ? "等待其他玩家行动" : "本手旁观 · 点「回到牌桌」参加下一手") &&
      current.buttons === 0 && current.clock > 0);
    await off.waitForSelector("#recovery-notice:visible");
    const notice = await off.innerText("#recovery-notice");
    const expected = row.hands.filter(h => h.played).reverse();
    check("复盘样本覆盖预期参局手数", expected.length === (holdem ? 2 : 1) && row.hands[0].played);
    row.total_net = expected.reduce((sum, h) => sum + h.net, 0);
    const correctNet = holdem
      ? row.total_net === 1 && /2\s*手\s*合计\s*净赢\s*\+?1(?!\d)/.test(notice) && !/未参局/.test(notice)
      : row.total_net === -1 && /净输\s*-?1(?!\d)/.test(notice) && /1\s*手未参局/.test(notice);
    check("恢复提示含起止手号及本人实际净额", /第\s*1\s*手/.test(notice) && /第\s*3\s*手/.test(notice)
      && correctNet && !/自动弃牌|超时|轮到你/.test(notice));
    row.phase = "timer";
    await off.waitForFunction(start => {
      const text = document.getElementById("action-deadline").textContent;
      const seconds = Number(text.match(/(\d+)\s*秒/)?.[1]);
      return seconds > 0 && seconds < start;
    }, current.clock, { timeout: 4000 });
    const later = await snapshot(off);
    row.seconds = [current.clock, later.clock];
    check("等待时真实倒计时递减，不恢复旧手操作", later.id === current.id && later.actor === current.actor &&
      later.deadline === current.deadline && later.clock > 0 && later.clock < current.clock &&
      !later.canAct && later.buttons === 0 && await off.isVisible("#action-deadline"));
    await shot(off, "recovered");
    row.phase = "review";
    if (!await off.isVisible("#open-review")) await off.click("#toggle-room-details");
    await off.click("#open-review");
    await off.waitForSelector("#hand-review:modal");
    const options = await off.locator("#review-choice option").allTextContents();
    const labels = expected.map(h => "第 " + h.index + " 手");
    check("复盘按新到旧逐一补齐本人参局手，旁观手不入账", JSON.stringify(options) === JSON.stringify(labels));
    row.reviewed = [];
    for (const h of expected) {
      await off.selectOption("#review-choice", { label: "第 " + h.index + " 手" });
      const [net, actions] = await Promise.all([off.textContent("#review-net"), off.textContent("#review-actions")]);
      check("第 " + h.index + " 手本人净额和实际弃牌记录可查", net === netLabel(h.net) && /弃牌/.test(actions));
      row.reviewed.push(h.index);
    }
    await shot(off, "review");
    row.phase = "replay";
    check("复盘标明核对范围和参局手数，补回旧手没有错误昵称",
      (await off.innerText("#review-gap")).includes("第 1 至 2 手，你参与了 " + expected.length + " 手") &&
      !/undefined|春山|晚风|松月/.test(await off.innerText("#review-balances")));
    await off.click("#review-watch");
    const replay = off.frameLocator("#public-replay iframe");
    await replay.locator("#play").waitFor({state:"visible"});
    const steps = Number(await replay.locator("#progress").getAttribute("max"));
    check("补回的第一手有两次弃牌和结算步", steps === 3);
    for (let i = 0; i < steps; i++) await replay.locator("#next").click();
    const stacks = (await replay.locator(".stack").allTextContents()).map(Number);
    check("补回的第一手可播放到结算，每席余额与当时权威相同",
      JSON.stringify(stacks) === JSON.stringify(firstStacks) && await replay.locator("#play").innerText() === "重播");
    await shot(off, "replay");
    row.phase = "turn";
    const actor = pages[ids.indexOf(current.actor)];
    assert.ok(online.includes(actor));
    await fold(actor, 3);
    if (holdem) {
      // C 弃牌后轮到刚回来的 A。让两个叠放的复盘窗口自行关闭，验证能真正行动。
      await off.waitForFunction(() => {
        const v = JSON.parse(window.render_game_to_text());
        return v.action_panel.is_actor && !document.querySelector("#public-replay:modal,#hand-review:modal");
      });
      const mine = await snapshot(off);
      check("轮到本人时自动退出回放和复盘，能直接操作当前手",
        mine.id === current.id && mine.actor === seat && mine.buttons > 0 && !mine.locked &&
        !await off.isVisible("#recovery-notice") && await off.isVisible('#action-buttons button[data-action="fold"]'));
      await shot(off, "acting");
      await fold(off, 3);
    } else {
      await hand(off, 3, "complete");
      check("暂离期间别人结算不抢走旧手回放",
        await off.isVisible("#public-replay") && await replay.locator("#play").innerText() === "重播");
      await off.click("#replay-close");
      await off.waitForSelector("#public-replay", {state:"hidden"});
      await off.click("#review-close");
    }
    row.phase = "settlement";
    await together(pages, p => hand(p, 3, "complete"));
    const final = beta.surface.orchestrator.projection().last_review;
    const settled = await together(pages, snapshot);
    row.final_stacks = settled.map(v => v.ledger);
    check("第三手三页看到同一结算，筹码合计 600，无代打或自动操作",
      final.hand_index === 3 && final.actions.every(a => !a.automatic) &&
      row.final_stacks.reduce((s,x) => s+x,0) === 600 &&
      settled.every(v => v.id === current.id && final.seats.every(s =>
        s.end === v.seats.find(other => other.id === s.seat_id)?.chips)));
    check("没有重复提交、额外页面或越界请求", row.folds === (holdem ? 6 : 4) && row.pages === 3 &&
      !report.errors.length && !report.blocked_requests);
    row.phase = "complete";
  } finally {
    const closed = await Promise.allSettled(contexts.map(ctx => ctx.close()));
    if (closed.some(r => r.status === "rejected")) report.errors.push("context_close");
    if (beta) await beta.close();
  }
}

async function run(target) {
  const dir = outputDirectory(target);
  console.log(dir);
  const started = performance.now();
  const report = { result: "fail", games: {}, wallet: ":memory:", models: 0, blocked_requests: 0, pictures: [], errors: [] };
  let browser;
  try {
    const pw = loadPlaywright();
    assert.ok(pw);
    browser = await pw.chromium.launch({ headless: true, args: ["--disable-background-networking"] });
    for (const game of ["holdem", "zhajinhua"]) await scenario(game, browser, dir, report);
  } catch (error) {
    report.errors.push(error.name === "TimeoutError" ? "timeout" : error.name === "AssertionError" ? "assertion" : "runtime");
    report.script_line = Number(error.stack?.match(/review-recovery-browser\.cjs:(\d+)/)?.[1]) || null;
  } finally {
    try { await browser?.close(); } catch { report.errors.push("browser_close"); }
    report.duration_ms = Math.round(performance.now() - started);
    if (!report.errors.length && !report.blocked_requests && report.games.zhajinhua?.phase === "complete") report.result = "pass";
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  }
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === "--output" && args.length === 2) args.shift();
  if (args.length > 1 || args[0] === "--output") throw Error("请指定一个新输出目录");
  run(args[0]).then(report => {
    console.log(JSON.stringify(report));
    if (report.result !== "pass") process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { run, outputDirectory, hand, snapshot, fold };
