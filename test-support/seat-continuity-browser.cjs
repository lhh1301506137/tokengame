"use strict";

// 固定牌堆并在第二桌丢弃一次已成功的补筹回执。其余入座、行动、离桌及计时走正常路径。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const names = ["青山", "长风", "晓月", "新雨"];
const widths = [1440, 390, 768, 360];
const seatOf = view => view.seats.find(s => s.is_viewer);
const view = p => p.evaluate(() => JSON.parse(window.render_game_to_text()));
const together = (set, fn) => Promise.all(set.map(fn));
const waitHand = (set, hand, status) => together(set, p => p.waitForFunction(([index, state]) => {
  const v = JSON.parse(window.render_game_to_text());
  return v.room?.hand_index === index && v.hand?.status === state;
}, [hand, status]));
const occupancy = (set, count) => together(set, p => p.waitForFunction(n =>
  document.getElementById("room-occupancy").textContent === n + " / 3", count));

function deckFactory() {
  // 三人首手庄家 A，依次发 B、C、A，公共牌为 2、6、7、9、3。A 的 AA 赢 600。
  return stackedDeck(["Kc", "Qd", "Ah", "Kd", "Qh", "As", "4c", "2s", "6d", "7c", "Jd", "9h", "Jh", "3s"]);
}

async function main() {
  const root = path.resolve(__dirname, "../artifacts/seat-continuity-20261212");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "browser-"));
  console.log(dir);
  const start = performance.now(), pages = [];
  const out = { result: "fail", phase: "start", wallet: ":memory:", deck: "stacked", real_models: 0,
    blocked_requests: 0, checks: [], errors: [], pictures: [], actions: [], accounts: [], reviews: [], final: [] };
  const check = (label, value) => { assert.ok(value, label); out.checks.push(label); };
  const letter = p => "ABCD"[pages.indexOf(p)];
  let invite, browser, beta, directory;
  const invitations = new Set();
  async function shot(p, name) {
    const file = (out.phase === "pending" ? "second-room-" : "") + name + "-" + letter(p) + ".png";
    await p.screenshot({ path: path.join(dir, file), animations: "disabled",
      maskColor: "#224338",
      mask: [p.locator("#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole [data-rank]")] });
    out.pictures.push(file);
  }
  async function enter(p, count) {
    const i = pages.indexOf(p), kind = i ? "join" : "create";
    await p.goto(beta.publicOrigin + "/?room=" + kind);
    if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
    if (i) await p.fill("#join-code", invite);
    else {
      await p.selectOption("#create-game", "holdem");
      await p.selectOption("#create-max-seats", "3");
    }
    await p.fill("#" + kind + "-player", names[i]);
    await p.click("#" + kind + "-form [type=submit]");
    await p.check("#scope-without-ai");
    await p.click("#scope-accept");
    await p.waitForSelector("#scope-gate", { state: "hidden" });
    await occupancy([p], count);
    if (!i) {
      invite = await p.textContent("#invite-code");
      assert.ok(/^[a-zA-Z0-9_-]{43}$/.test(invite), "未取得有效邀请码");
      invitations.add(invite);
    }
    const me = seatOf(await view(p));
    assert.equal(me.stack, 200);
    assert.equal(me.ai.mode, "OFF");
    return me.seat_id;
  }
  async function wallet(p, balance, chips, hands) {
    if (!await p.isVisible("#player-main")) await p.click("#nav-profile");
    await p.waitForSelector("#player-main");
    await p.waitForFunction(expected => {
      const read = id => document.getElementById("player-" + id).textContent.replaceAll(",", "");
      return ["balance", "chips", "hands", "total"].every((id, i) => read(id) === expected[i]);
    }, [String(balance), chips === null ? "未入座" : String(chips), String(hands), String(balance + (chips ?? 0))]);
    out.accounts.push({ player: letter(p), phase: out.phase, balance, chips, hands });
    if (chips !== null) {
      await p.click("#nav-game");
      await p.waitForSelector("#table-main");
    }
  }
  async function leave(p, balance, hands) {
    const expected = seatOf(await view(p)).stack;
    if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
    await p.click("#leave-btn");
    await p.click("#exit-confirm");
    await p.waitForSelector("#entry-view");
    await p.waitForFunction(([amount, total]) => {
      const node = document.getElementById("cash-out-status");
      return !node.hidden && node.textContent === "已离桌 · 已退回 " + amount + " 测试筹码 · 钱包余额 " + total;
    }, [expected, balance]);
    if (p === pages[0] || p === pages[2]) await shot(p, "returned");
    await wallet(p, balance, null, hands);
    out.final[pages.indexOf(p)] = balance;
    await shot(p, "cash-out");
  }
  async function command(p, type, submit) {
    const [response] = await Promise.all([p.waitForResponse(r => r.url().endsWith("/api/action") &&
      r.request().postDataJSON().command === type), submit()]);
    assert.ok(response.ok() && (await response.json()).ok, "请求未获确认 " + type);
    return response.request().postDataJSON().params;
  }
  async function act(p, hand, type) {
    await p.waitForFunction(n => {
      const v = JSON.parse(window.render_game_to_text());
      return v.room?.hand_index === n && v.action_panel?.is_actor && !document.getElementById("actions").inert;
    }, hand);
    const params = await command(p, "hand.act", async () => {
      await p.click('#action-buttons [data-action="' + type + '"]');
      if (type === "fold") return;
      await p.waitForSelector("#action-risk:modal");
      assert.equal(await p.innerText("#risk-confirm"), type === "call" ? "确认跟注全下" : "确认全下");
      await p.click("#risk-confirm");
    });
    assert.equal(params.action, type);
    out.actions.push({ hand, player: letter(p), type });
  }
  async function review(p, indices, inspect) {
    if (!await p.isVisible("#open-review")) await p.click("#toggle-room-details");
    await p.click("#open-review");
    await p.waitForSelector("#hand-review:modal");
    assert.deepEqual(await p.locator("#review-choice option").allTextContents(), indices.map(n => "第 " + n + " 手"));
    await p.selectOption("#review-choice", { label: "第 " + inspect + " 手" });
    const balances = await p.innerText("#review-balances");
    // 离桌后按开手时的席号显示，不能把旧余额或行动归给补位者，也不恢复旧昵称。
    assert.ok(balances.includes(inspect === 3 ? "1 席 · " + names[3] : "1 席（已离桌）"));
    assert.ok(!balances.includes(names[0]));
    if (inspect !== 3) assert.ok(!balances.includes(names[3]));
    out.reviews.push({ player: letter(p), indices, inspect });
    await shot(p, out.phase + "-review-" + inspect);
    await p.click("#review-close");
  }
  async function headsUp(n, pair, seated) {
    await waitHand(seated, n, "active");
    const current = await together(seated, view);
    check("第 " + n + " 手仅两位已准备者获发底牌", current.every((v, i) =>
      seatOf(v).in_hand === pair.includes(seated[i]) && v.seats.filter(s => s.in_hand).length === 2 &&
      v.seats.every(s => s.is_viewer && s.in_hand ? s.hole_cards?.length === 2 : !s.hole_cards?.length)));
    const actors = seated.filter((_, i) => current[i].action_panel.is_actor);
    assert.equal(actors.length, 1);
    const smallBlind = actors[0], bigBlind = pair.find(p => p !== smallBlind);
    const stacks = new Map(current.map((v, i) => [seated[i], seatOf(v).ledger_stack]));
    await together(pair, p => p.click("#sitout-toggle"));
    await together(pair, p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats
      .some(s => s.is_viewer && s.sit_out_after_hand)));
    await act(smallBlind, n, "fold");
    await waitHand(seated, n, "complete");
    stacks.set(smallBlind, stacks.get(smallBlind) - 1);
    stacks.set(bigBlind, stacks.get(bigBlind) + 1);
    const finished = await together(seated, view);
    check("第 " + n + " 手小盲弃牌，旁观者筹码不变", finished.every((v, i) =>
      seatOf(v).stack === stacks.get(seated[i]) && seatOf(v).state === "SIT_OUT"));
    return stacks;
  }
  try {
    directory = new RoomDirectory({ walletFile: ":memory:", deckFactory });
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, surface: directory });
    assert.equal(beta.adapter, null);
    assert.equal(new URL(beta.publicOrigin).hostname, "127.0.0.1");
    browser = await loadPlaywright().chromium.launch({ headless: true });
    for (const width of widths) {
      const ctx = await browser.newContext({ viewport: { width, height: width > 500 ? 930 : 780 } });
      await denyWorkers(ctx, message => out.errors.push({ phase: out.phase, message }));
      await ctx.route("**/*", route => {
        const u = new URL(route.request().url());
        if (u.origin === beta.publicOrigin && !u.pathname.startsWith("/api/model/")) return route.continue();
        out.blocked_requests++;
        return route.abort();
      });
      const p = await ctx.newPage();
      pages.push(p);
      p.setDefaultTimeout(12_000);
      p.on("pageerror", e => out.errors.push({ phase: out.phase, message: e.message.slice(0, 240) }));
      p.on("download", () => out.errors.push({ phase: out.phase, message: "unexpected download" }));
      p.on("dialog", d => d.dismiss());
    }
    const [a, b, c, d] = pages, first = [a, b, c], second = [b, c, d];
    out.phase = "entry";
    const ids = [];
    for (const [i, p] of first.entries()) ids.push(await enter(p, i + 1));
    await occupancy(first, 3);
    await together(first, p => wallet(p, 800, 200, 0));
    check("三席不同，入桌买入共 600", new Set(ids).size === 3);
    out.phase = "showdown";
    await together(first, p => p.click("#ready-toggle"));
    await waitHand(first, 1, "active");
    await act(a, 1, "all_in");
    await act(b, 1, "call");
    await act(c, 1, "call");
    await waitHand(first, 1, "complete");
    const showdown = await together(first, view);
    check("A 赢 600，B / C 输光暂离", showdown.every(v => v.hand.finish_reason === "showdown" &&
      v.seats.every(s => s.seat_index === 0 ? s.stack === 600 : s.stack === 0 && s.state === "SIT_OUT")));
    await together([b, c], async p => {
      assert.ok(await p.isDisabled("#ready-toggle"));
      assert.match(await p.innerText("#refill-test-chips"), /从钱包买入.*200/);
      await shot(p, "empty");
    });
    out.phase = "rebuy";
    await wallet(b, 800, 0, 1);
    const params = await command(b, "seat.refill_test_chips", () => b.click("#refill-test-chips"));
    check("仅对第 1 手的输光状态申请补筹", params.expected_hand_index === 1);
    await b.waitForFunction(() => {
      const hint = document.getElementById("seat-funds-hint")?.innerText;
      return hint?.includes("已买入 200") && hint.includes("回到牌桌");
    });
    const bought = await view(b);
    check("B 原席重新买入但不自动准备", bought.room.hand_index === 1 && seatOf(bought).seat_id === ids[1] &&
      seatOf(bought).stack === 200 && seatOf(bought).state === "SIT_OUT" &&
      await b.isHidden("#refill-test-chips") && await b.isEnabled("#ready-toggle"));
    await shot(b, "rebought");
    await wallet(b, 600, 200, 1);
    out.phase = "manual-resume";
    await b.click("#nav-settings");
    for (const id of ["agent-advanced", "model-connection-panel"]) {
      if (!(await b.locator("#" + id).evaluate(el => el.open))) await b.click("#" + id + " > summary");
    }
    await b.click("#simulate-disconnect");
    await b.waitForSelector("#simulate-reconnect:enabled");
    const peer = connected => a.waitForFunction(([seat, online]) => JSON.parse(window.render_game_to_text()).seats
      .some(s => s.seat_id === seat && s.connected === online && s.stack === 200), [ids[1], connected]);
    await peer(false);
    await b.click("#simulate-reconnect");
    await peer(true);
    await b.click("#nav-game");
    await b.waitForFunction(() => document.getElementById("conn-state").textContent === "已连接");
    const back = seatOf(await view(b));
    check("B 手动掉线再连，A 看到同席上下线，原买入仍暂离未自动准备",
      back.seat_id === ids[1] && back.state === "SIT_OUT" && back.stack === 200);
    await wallet(b, 600, 200, 1);
    out.phase = "return";
    await b.click("#ready-toggle");
    const stacks = await headsUp(2, [a, b], first);
    out.phase = "replace";
    await leave(a, 800 + stacks.get(a), 2);
    await occupancy([b, c], 2);
    const dId = await enter(d, 3);
    await occupancy(second, 3);
    const replacement = await view(d);
    check("D 坐回 1 席，新席位不继承 A 的筹码或当手身份", !ids.includes(dId) &&
      seatOf(replacement).seat_index === 0 && replacement.room.hand_index === 2 && !seatOf(replacement).in_hand);
    const response = await d.waitForResponse(r => r.url().endsWith("/api/view") && r.ok());
    const next = (await response.json()).view;
    check("新人收到的投影和页面均无第 2 手复盘", next.viewer_seat_id === dId && next.room.hand_index === 2 &&
      !next.last_review && await d.locator("#open-review").evaluate(el => el.hidden) &&
      await d.locator("#review-choice option").count() === 0);
    await shot(d, "newcomer");
    await Promise.all([review(b, [2, 1], 2), review(c, [1], 1), wallet(d, 800, 200, 0)]);
    out.phase = "new-hand";
    await together([b, d], p => p.click("#ready-toggle"));
    const end = await headsUp(3, [b, d], second);
    await Promise.all([review(b, [3, 2, 1], 1), review(c, [1], 1), review(d, [3], 3)]);
    check("B 保留三手，C 仅原手，D 仅新人参局手", out.reviews.length === 5);
    out.phase = "cash-out";
    await Promise.all([leave(b, 600 + end.get(b), 3), leave(c, 800, 1), leave(d, 800 + end.get(d), 1)]);
    await wallet(a, out.final[0], null, 2);
    check("四页退回金额与余额回执可核实，离桌后均无在桌筹码，钱包合计 4000", out.final.reduce((x, y) => x + y, 0) === 4000);
    out.firstRoom = out.final.slice();
    out.phase = "pending";
    for (const [i, p] of first.entries()) assert.ok(!ids.includes(await enter(p, i + 1)));
    await occupancy(first, 3);
    assert.equal(invitations.size, 2);
    await together(first, p => p.click("#ready-toggle"));
    await waitHand(first, 1, "active");
    await act(a, 1, "all_in");
    await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.some(s => s.is_viewer && s.all_in));
    if (!await a.isVisible("#leave-btn")) await a.click("#toggle-room-details");
    await a.click("#leave-btn");
    await a.click("#exit-confirm");
    await a.waitForSelector('#cash-out-status[data-pending="true"]');
    const pending = await a.innerText("#cash-out-status");
    check("另一房间全下后立即离桌，不提前显示到账金额", /还在结算/.test(pending) && !/已退回|余额|\d/.test(pending));
    await shot(a, "waiting");
    await act(b, 1, "call");
    await act(c, 1, "call");
    await waitHand([b, c], 1, "complete");
    const expected = out.firstRoom[0] + 400;
    await a.waitForFunction(n => document.getElementById("cash-out-status").textContent ===
      "已离桌 · 本手已结算 · 钱包余额 " + n, expected);
    await shot(a, "settled");
    // 让服务端实际扣款，只在浏览器边界截断回执。不得重发或凭无效回执报成功。
    let refills = 0;
    await c.route("**/api/action", async route => {
      if (route.request().postDataJSON().command !== "seat.refill_test_chips") return route.fallback();
      refills++;
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      if (!response.ok() || (await response.json()).result?.refilled?.stack !== 200) {
        out.errors.push({ phase: "lost-receipt", message: "服务端未确认买入" });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    await c.click("#refill-test-chips");
    await c.waitForFunction(() => document.getElementById("seat-funds-hint").textContent.includes("桌上已有 200"));
    await wallet(c, out.firstRoom[2] - 400, 200, 2);
    await shot(c, "lost-receipt");
    await Promise.all([wallet(a, expected, null, 3), leave(b, out.firstRoom[1] - 200, 4), leave(c, out.firstRoom[2] - 200, 2)]);
    check("C 补筹丢回执后只刷新余额，核清 200 枚且没有再提交", refills === 1);
    out.final[0] = expected;
    check("全下离桌仍获赢得的筹码，三个档案更新，跨房四人合计 4000", out.final.reduce((x, y) => x + y, 0) === 4000);
    check("无外站、模型请求或页面错误", !out.blocked_requests && !out.errors.length);
    out.phase = "complete";
  } catch (e) {
    out.errors.push({ phase: out.phase, message: String(e.stack || e).slice(0, 620) });
    await Promise.allSettled(pages.filter(p => p.url() !== "about:blank").map(p => shot(p, "stopped")));
  } finally {
    // 传入 surface 时，内存钱包的关闭由调用方负责。
    for (const item of [browser, beta, directory?.wallet]) {
      try { await item?.close(); } catch (e) { out.errors.push({ phase: "cleanup", message: e.name }); }
    }
    out.wall_ms = Math.round(performance.now() - start);
    if (out.phase === "complete" && !out.errors.length) out.result = "pass";
    let raw = JSON.stringify(out, null, 2);
    for (const value of invitations) raw = raw.replaceAll(value, "[invite]");
    raw = raw.replace(/web-session-[0-9a-f-]+/ig, "[session]").replace(/[a-f0-9]{64}/ig, "[key]");
    fs.writeFileSync(path.join(dir, "result.json"), raw + "\n", { flag: "wx" });
    console.log({ result: out.result, checks: out.checks.length, wall_ms: out.wall_ms, errors: JSON.parse(raw).errors });
    if (out.result !== "pass") process.exitCode = 1;
  }
}

if (require.main === module) main().catch(e => { console.error(e.name); process.exitCode = 1; });
