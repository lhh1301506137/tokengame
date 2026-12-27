"use strict";

// 四个隔离浏览器上下文，两张顺序开的私人桌。只通过玩家可见的按钮推进，
// 不注入牌序、时钟或牌桌投影。随机赢家按每一池的实际分配核对。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const names = ["晴川", "山岚", "青石", "晚风"];
const widths = [1440, 768, 390, 360];
const sample = p => p.evaluate(() => JSON.parse(window.render_game_to_text()));
const waitText = (p, id, text) => p.waitForFunction(([key, value]) =>
  document.getElementById(key).textContent === value, [id, text]);
const seatOf = v => v.seats.find(s => s.is_viewer);
const sum = values => values.reduce((a, b) => a + b, 0);

async function main() {
  const root = path.resolve(__dirname, "../artifacts/multi-pot-20261212");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "browser-"));
  console.log(dir);
  const started = performance.now(), secrets = new Set(), pages = [];
  const out = { result: "fail", phase: "start", wallet: ":memory:", real_models: 0, blocked_requests: 0,
    checks: [], errors: [], moves: [], pictures: [], settlements: [], reviews: [] };
  const check = (label, ok) => { assert.ok(ok, label); out.checks.push(label); };
  const all = f => Promise.all(pages.map(f));
  let beta, browser;
  async function shot(p, name) {
    await p.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled",
      maskColor: "#28493c",
      mask: [p.locator("#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole [data-rank]")] });
    out.pictures.push(name + ".png");
  }
  async function openRoom(label) {
    out.phase = label + "-entry";
    await all((p, i) => p.goto(beta.publicOrigin + "/?room=" + (i ? "join" : "create")));
    let code;
    for (const [i, p] of pages.entries()) {
      if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
      const kind = i ? "join" : "create";
      if (!i) {
        await p.selectOption("#create-game", "holdem");
        await p.selectOption("#create-max-seats", "4");
      } else await p.fill("#join-code", code);
      await p.fill("#" + kind + "-player", names[i]);
      await p.click("#" + kind + "-form [type=submit]");
      await p.check("#scope-without-ai");
      await p.click("#scope-accept");
      await p.waitForSelector("#scope-gate", { state: "hidden" });
      await waitText(p, "room-occupancy", (i + 1) + " / 4");
      if (!i) {
        code = await p.textContent("#invite-code");
        assert.ok(/^[a-zA-Z0-9_-]{43}$/.test(code) && !secrets.has(code), "新房邀请码无效");
        secrets.add(code);
      }
    }
    await all(p => waitText(p, "room-occupancy", "4 / 4"));
    const views = await all(sample), ids = views.map(v => seatOf(v).seat_id);
    check(label + " 四页各持一席，每人 200，无搭档", new Set(ids).size === 4 &&
      views.every((v, i) => v.room.game_id === "holdem" && v.room.room_id === views[0].room.room_id &&
        seatOf(v).seat_index === i && v.seats.length === 4 && v.seats.every(s =>
          s.seat_id === ids[s.seat_index] && s.stack === 200 && s.ai.mode === "OFF")));
    out.phase = label + "-ready";
    await all(p => p.click("#ready-toggle"));
    await all(p => waitHand(p, 1, "active"));
    return ids;
  }
  async function leaveRoom() {
    out.phase = "leave";
    await all(async p => {
      if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
      await p.click("#leave-btn");
      await p.click("#exit-confirm");
      await p.waitForSelector("#entry-view");
    });
  }
  const waitHand = (p, hand, status) => p.waitForFunction(([n, state]) => {
    const v = JSON.parse(window.render_game_to_text());
    return v.room?.hand_index === n && v.hand?.status === state;
  }, [hand, status]);
  async function move(hand, index, type, amount) {
    const p = pages[index], seat = index + 1;
    await p.waitForFunction(n => {
      const v = JSON.parse(window.render_game_to_text());
      return v.room?.hand_index === n && v.hand?.status === "active" && v.action_panel?.is_actor &&
        !document.getElementById("actions").inert;
    }, hand);
    const before = await sample(p), legal = before.action_panel.legal_actions;
    const option = legal.find(a => a.type === type);
    assert.ok(option && seatOf(before).seat_index === index, "行动必须属于本席且合法");
    const button = p.locator('#action-buttons button[data-action="' + type + '"]');
    if (type === "all_in") assert.equal(option.to, amount);
    if (type === "call") {
      assert.equal(option.all_in, true);
      assert.equal(option.amount, amount);
      assert.ok((await button.innerText()).includes("全下"));
    }
    const submit = async () => {
      await button.click();
      if (type === "raise") {
        await p.fill("#raise-amount", String(amount));
        await p.click("#raise-submit");
      } else if (type === "call" || type === "all_in") {
        await p.waitForSelector("#action-risk:modal");
        assert.equal(await p.innerText("#risk-confirm"), type === "call" ? "确认跟注全下" : "确认全下");
        assert.ok((await p.innerText("#risk-title")).includes(String(amount)));
        assert.equal((await sample(p)).hand.revision, before.hand.revision);
        await p.click("#risk-confirm");
      }
    };
    const [res] = await Promise.all([p.waitForResponse(r => r.url().endsWith("/api/action") &&
      r.request().postDataJSON().command === "hand.act"), submit()]);
    assert.ok(res.ok() && (await res.json()).ok, "行动被拒绝");
    const params = res.request().postDataJSON().params;
    assert.equal(params.action, type);
    if (type === "raise") assert.equal(params.amount, amount);
    out.moves.push({ phase: out.phase, hand, seat, type, amount });
  }
  async function review(p, i) {
    if (!await p.isVisible("#open-review")) await p.click("#toggle-room-details");
    await p.click("#open-review");
    await p.waitForSelector("#hand-review:modal");
    await p.selectOption("#review-choice", { label: "第 2 手" });
    const distribution = p.locator("#review-distribution");
    await distribution.waitFor({ state: "attached" });
    const back = p.locator("#review-back"), next = p.locator("#review-next");
    for (let step = 0; step < 12 && await back.isEnabled(); step++) await back.click();
    assert.ok(await back.isDisabled() && await next.isEnabled());
    assert.match(await p.innerText("#review-board"), /第 0 \/ \d+ 步/);
    const firstHidden = !await distribution.isVisible();
    assert.ok(firstHidden && !(await distribution.textContent()).trim(), "开局泄露派奖");
    assert.equal(await p.textContent("#review-net"), "");
    assert.equal(await p.textContent("#review-decider"), "");
    assert.doesNotMatch(await p.textContent("#review-balances"), /→/);
    let steps = 0;
    while (steps < 12 && await next.isEnabled()) {
      assert.ok(!await distribution.isVisible(), "末步之前提前显示派奖");
      await next.click();
      steps++;
    }
    assert.ok(steps >= 4 && await next.isDisabled());
    await distribution.waitFor();
    const text = await distribution.innerText();
    assert.ok(["主池", "792", "边池 1", "边池 2", "退回"].every(t => text.includes(t)), "复盘缺少分池信息");
    const details = p.locator("#review-decider .rank-match");
    await details.locator("summary").click();
    const comparison = await details.evaluate(el => [...el.querySelectorAll(".match-pot")].map(pot => {
      const rows = [...pot.querySelectorAll(".match-row")];
      const seats = rows => rows.map(row=>Number(row.querySelector(".match-seat").textContent.split(" ")[0])).sort();
      return { name:pot.querySelector(".match-title").textContent, seats:seats(rows),
        awards:seats(rows.filter(r=>r.classList.contains("match-lead"))),
        fits:[pot,...pot.querySelectorAll(".match-row,.match-faces,.match-faces b")].every(r=>{
          const box=r.getBoundingClientRect();
          return box.width>0 && box.left>=-1 && box.right<=innerWidth+1 && r.scrollWidth<=r.clientWidth+1;
        }),
        ranks:rows.every(row=>row.querySelectorAll(".match-faces b").length===5) };
    }));
    assert.equal(comparison.length,3);
    await details.screenshot({path:path.join(dir,"rank-pots-"+widths[i]+".png")});
    out.pictures.push("rank-pots-"+widths[i]+".png");
    await details.locator("summary").click();
    await distribution.scrollIntoViewIfNeeded();
    await shot(p, "review-" + widths[i]);
    const parts = await distribution.locator("div").allTextContents();
    await p.click("#review-watch");
    const frame = p.frameLocator("#public-replay iframe");
    await frame.locator("#end").waitFor();
    const offline = frame.locator("#distribution");
    assert.doesNotMatch(await p.locator("#public-replay iframe").getAttribute("srcdoc"), /rank-match|match-faces|match-key|逐席对比/);
    assert.equal(await offline.textContent(), "");
    await frame.locator("#end").click();
    await offline.waitFor();
    assert.deepEqual(await offline.locator("div").allTextContents(), parts);
    assert.equal(await offline.locator("strong").textContent(), "投入 800 · 派奖 797 · 退回 3");
    assert.equal(await offline.evaluate(e => e.ownerDocument.body.scrollWidth > e.ownerDocument.documentElement.clientWidth + 1), false);
    if (!i) await shot(p, "anonymous-replay");
    await frame.locator("#prev").click();
    assert.equal(await offline.textContent(), "");
    await p.click("#replay-close");
    return { firstHidden, steps, text, parts, comparison };
  }
  async function pots() {
    await openRoom("pots");
    out.phase = "build-stacks";
    await move(1, 3, "fold");
    await move(1, 0, "raise", 20);
    await move(1, 1, "fold");
    await move(1, 2, "fold");
    await all(p => waitHand(p, 1, "complete"));
    const first = await all(sample);
    out.first_stacks = first.map(v => seatOf(v).stack);
    assert.deepEqual(out.first_stacks, [203, 199, 198, 200]);
    check("第 1 手形成四档筹码，四页一致", first.every(v =>
      v.seats.every(s => s.stack === out.first_stacks[s.seat_index])));
    out.phase = "all-in";
    await all(p => waitHand(p, 2, "active"));
    // 即使四人平分仍有下一手资格，也不能让第 3 手盖住本次验收。
    await all(p => p.click("#sitout-toggle"));
    await all(p => waitText(p, "sitout-toggle", "已排定：本手后暂离"));
    await move(2, 0, "all_in", 203);
    await move(2, 1, "call", 199);
    await move(2, 2, "call", 197);
    await move(2, 3, "call", 198);
    out.phase = "settlement";
    await all(p => waitHand(p, 2, "complete"));
    await all(p => p.waitForSelector("#hand-result"));
    const views = await all(sample);
    out.settlements = await all(async (p, i) => {
      const v = views[i], s = v.hand.settlement, ids = v.seats.map(t => t.player_id);
      assert.equal(s.total_pot, 800);
      assert.deepEqual(s.pots.map(pot => pot.amount), [792, 3, 2]);
      assert.deepEqual(s.refunds.map(r => [r.player_id === ids[0], r.amount]), [[true, 3]]);
      const received = [3, 0, 0, 0];
      for (const [k, pot] of s.pots.entries()) {
        assert.equal(sum(pot.awards.map(a => a.amount)), pot.amount);
        const eligible = [[0, 1, 2, 3], [0, 1, 3], [0, 3]][k];
        for (const a of pot.awards) {
          const index = ids.indexOf(a.player_id);
          assert.ok(eligible.includes(index) && Number.isSafeInteger(a.amount) && a.amount > 0);
          received[index] += a.amount;
        }
      }
      assert.deepEqual(v.seats.map(t => t.stack), received);
      const title = await p.innerText("#result-winners"), detail = await p.innerText("#result-detail");
      await shot(p, "settlement-" + widths[i]);
      return { title, detail, received };
    });
    check("四页同一结算，派奖 797 与退回 3 分开，逐池复算到账", out.settlements.every(s =>
      s.title.includes("派奖 797") && s.detail.includes("主池 792") && s.detail.includes("退回 3") &&
      sum(s.received) === 800 && JSON.stringify(s) === JSON.stringify(out.settlements[0])));
    const log = beta.surface.rooms.get(views[0].room.room_id).orchestrator.projection().last_review;
    const acted = log.actions.filter(a => a.action);
    check("权威行动为四次主动确认，含盲注的短码只付剩余", log.hand_index === 2 && acted.length === 4 &&
      acted.every((a, i) => !a.automatic && a.seat === i + 1 && a.action === (i ? "call" : "all_in") &&
        a.paid === [203, 199, 197, 198][i]));
    out.phase = "review";
    out.reviews = await all(review);
    check("四页复盘开局不泄露、末步均展示主池、两层边池和退回", out.reviews.every(r =>
      r.steps === log.actions.length && r.text === out.reviews[0].text));
    check("三池对比只列各池有资格的席位，获胜席位逐池核对且点数无溢出", out.reviews.every(r =>
      r.comparison.every((pot,i)=>pot.fits && pot.ranks && pot.name===(i ? "边池 "+i : "主池") &&
        pot.seats.join() === [...log.distribution.pots[i].eligible].sort().join() &&
        pot.awards.join() === log.distribution.pots[i].awards.map(a=>a.seat).sort().join())));
    const expected = log.distribution.pots.map((pot, i) => (i ? "边池 " + i : "主池") + " · " + pot.amount +
      pot.awards.map(a => a.seat + " 席分得 " + a.amount + (a.odd ? "（含零头 1）" : "")).join("、") +
      "可争夺　" + pot.eligible.join("、") + " 席");
    expected.push("未获跟注 · 1 席收回 3 筹码");
    check("四页面板和匿名回放与权威逐池逐席一致，倒退一步即撤下结果", out.reviews.every(r =>
      JSON.stringify(r.parts) === JSON.stringify(expected)));
    await all(p => p.click("#review-close"));
    await leaveRoom();
  }
  async function recovery() {
    const ids = await openRoom("recovery"), [a, , , d] = pages;
    out.phase = "recovery-first";
    await move(1, 3, "fold");
    await d.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats
      .some(s => s.is_viewer && s.hand_status === "folded"));
    await d.context().setOffline(true);
    try {
      await d.locator("#sync-notice").waitFor();
      // 等本机真实租约届满，结算让离线者暂离。第二手只剩 A、B、C。
      await a.locator(".seat .retention:visible").first().waitFor();
      await move(1, 0, "fold");
      await move(1, 1, "fold");
      out.phase = "recovery-second";
      await waitHand(a, 2, "active");
      const second = await sample(a);
      check("掉线者暂离，三人仍能开局", second.seats.filter(s => s.in_hand).length === 3 &&
        second.seats.some(s => s.seat_id === ids[3] && !s.in_hand));
      await move(2, 1, "fold");
      await move(2, 2, "fold");
      await waitHand(a, 3, "active");
    } finally { await d.context().setOffline(false); }
    out.phase = "recovery-third";
    await waitHand(d, 3, "active");
    await d.locator("#recovery-notice").waitFor();
    out.recovery = await d.innerText("#recovery-notice");
    await shot(d, "restored-360");
    const view = await sample(d), restored = seatOf(view);
    const game = beta.surface.rooms.get(view.room.room_id).orchestrator;
    const recent = game.seatReviewWindow(ids[3], 0);
    const own = recent?.reviews[0];
    const summary = own?.seats.find(s=>s.seat_id===ids[3]);
    check("原席账本核对首手持平、第二手未参局", recent?.first===1 && recent.through===2 &&
      recent.reviews.length===1 && own.hand_index===1 && summary?.net===0 &&
      summary.start===200 && summary.end===200 && own.actions.some(a=>
        a.seat===summary.seat && a.action==="fold" && !a.automatic));
    check("跨手恢复本人原席，通知与两手已核对事实一致", restored.seat_id === ids[3] &&
      !restored.in_hand && restored.stack === summary.end &&
      out.recovery === "已恢复 · 第 1 手 → 第 3 手已开始 · 第 1 手已结算，持平 · 1 手未参局");
  }
  try {
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
    assert.equal(beta.adapter, null);
    assert.equal(new URL(beta.publicOrigin).hostname, "127.0.0.1");
    browser = await loadPlaywright().chromium.launch({ headless: true });
    for (const width of widths) {
      const ctx = await browser.newContext({ viewport: { width, height: width > 500 ? 930 : 780 } });
      await denyWorkers(ctx, message => out.errors.push({ phase: out.phase, message }));
      await ctx.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin === beta.publicOrigin && !url.pathname.startsWith("/api/model/")) return route.continue();
        out.blocked_requests++;
        return route.abort();
      });
      const p = await ctx.newPage();
      pages.push(p);
      p.setDefaultTimeout(14_000);
      p.on("pageerror", e => out.errors.push({ phase: out.phase, message: e.message.slice(0, 240) }));
      p.on("download", () => out.errors.push({ phase: out.phase, message: "unexpected download" }));
      p.on("dialog", d => d.dismiss());
    }
    await pots();
    await recovery();
    check("无外站或模型请求，页面无异常", !out.blocked_requests && !out.errors.length);
    out.phase = "complete";
  } catch (e) {
    out.errors.push({ phase: out.phase, message: String(e.stack || e).slice(0, 640) });
    await Promise.allSettled(pages.map((p, i) => shot(p, "stopped-" + widths[i])));
  } finally {
    for (const item of [browser, beta]) {
      if (item) await item.close().catch(e => out.errors.push({ phase: "cleanup", message: e.name }));
    }
    out.wall_ms = Math.round(performance.now() - started);
    if (out.phase === "complete" && !out.errors.length) out.result = "pass";
    let raw = JSON.stringify(out, null, 2);
    for (const code of secrets) raw = raw.replaceAll(code, "[invite]");
    raw = raw.replace(/web-session-[0-9a-f-]+/ig, "[session]").replace(/[a-f0-9]{64}/ig, "[key]");
    fs.writeFileSync(path.join(dir, "result.json"), raw + "\n", { flag: "wx" });
    console.log({ result: out.result, checks: out.checks.length, wall_ms: out.wall_ms, errors: JSON.parse(raw).errors });
    if (out.result !== "pass") process.exitCode = 1;
  }
}

if (require.main === module) main().catch(e => { console.error(e.name); process.exitCode = 1; });
