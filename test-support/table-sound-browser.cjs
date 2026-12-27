"use strict";

// node test-support/table-sound-browser.cjs <新目录>
// 双页真实牌桌和权威时钟。只观察 AudioBufferSource / Oscillator 实际开始的声音，
// 不触发产品播放接口，不替换声卡，不记录麦克风、系统音频、牌面或席位凭据。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { hand, outputDirectory } = require("./review-recovery-browser.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

function observeAudio() {
  const labels = new WeakMap();
  const events = window.heard = [];
  // 只记浏览器实际启动的装饰、拍点和可交互性。牌面、身份、消息与凭据均不采集。
  const animate = Element.prototype.animate;
  const motions = window.motionLog = [];
  Element.prototype.animate = function(frames, opts) {
    const a = animate.call(this, frames, opts);
    const prop = this.matches(".table-stage > [class^='table-fx-'], .table-stage > .table-flying-chip");
    const board = this.matches("#board .card-face");
    if (prop || board || this.id === "action-deadline") {
      const entry = { role: board ? (frames[0].rotate === "y 90deg" ? "board" : "best") : this.id || this.className,
        cue: this.dataset.effect || this.dataset.move || this.dataset.trip,
        delay: a.effect.getTiming().delay, duration: a.effect.getTiming().duration };
      if (prop) entry.inert = this.getAttribute("aria-hidden") === "true" &&
        getComputedStyle(this).pointerEvents === "none" && this.childElementCount === 0 &&
        (!this.matches(".table-fx-card") || !this.textContent);
      motions.push(entry);
    }
    return a;
  };
  let create;
  Object.defineProperty(window, "TokenGoldTableFoley", {
    configurable: true, get: () => create,
    set(factory) {
      create = ctx => {
        const make = factory(ctx);
        return (name, flips, collect, shares) => {
          const buffer = make(name, flips, collect, shares);
          labels.set(buffer, { name, flips, collect });
          return buffer;
        };
      };
    },
  });
  for (const prototype of [AudioBufferSourceNode.prototype, OscillatorNode.prototype]) {
    const original = prototype.start;
    prototype.start = function(time) {
      const tag = this.buffer ? labels.get(this.buffer) : { name: String(this.frequency.value) };
      const peak = this.buffer?.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      const event = { ...tag, peak, at: Math.round(time * 1000), ended: false, state: this.context.state,
        late: Math.max(0, Math.round((this.context.currentTime - time) * 1000)) };
      this.addEventListener("ended", () => { event.ended = true; });
      const result = original.apply(this, arguments);
      events.push(event);
      return result;
    };
  }
}

async function run(output) {
  const start = performance.now(), dir = outputDirectory(output);
  console.log(dir);
  const data = { result: "fail", phase: "start", wallet: ":memory:", realModels: 0, blocked: 0,
    errors: [], checks: [], hands: [] };
  const check = (name, ok) => { assert.ok(ok, name); data.checks.push(name); };
  const common = "Ac As 8h 9h Qc 6h 5d 4s 9c 3d 5h 2d";
  const scenarios = [
    { id: "river", deck: common, actions: ["raise", "call", "check", "bet", "fold"], show: true,
      expected: ["raise", "call", "board", "check", "bet", "fold", "payout", "show"] },
    { id: "shove", deck: common, actions: ["all_in", "call"], expected: ["all_in", "all_in", "split"] },
    { id: "compare", deck: "Kc Kh Ks Kd Qh Ah", actions: ["look", "raise_stake", "call", "compare"],
      expected: ["look", "raise", "call", "round", "compare", "payout"] },
    { id: "timeout", deck: common, actions: [], expected: ["fold", "payout"] },
  ];
  let beta, rooms, browser, deck, pages, row;
  const both = fn => Promise.all(pages.map(fn));
  const heard = p => p.evaluate(() => window.heard);
  const waitSound = (p, name) => p.waitForFunction(cue => window.heard.some(e => e.name === cue && e.ended), name);
  try {
    rooms = new RoomDirectory({walletFile: ":memory:", deckFactory: () => stackedDeck(deck)});
    beta = await startBeta({env: {TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: ""}, surface: rooms});
    assert.equal(beta.adapter, null);
    assert.equal(new URL(beta.publicOrigin).hostname, "127.0.0.1");
    browser = await loadPlaywright().chromium.launch({headless: true, args: ["--disable-background-networking"]});
    for (const scenario of scenarios) {
      const { id, actions, expected } = scenario;
      const game = id === "compare" ? "zhajinhua" : "holdem";
      deck = scenario.deck.split(" ");
      data.phase = id + "-room";
      pages = [];
      row = { id, game, steps: [] };
      data.hands.push(row);
      let invite;
      for (const mode of ["create", "join"]) {
        const owner = mode === "create";
        const ctx = await browser.newContext({viewport: {width: owner ? 1440 : 1280, height: 900}, acceptDownloads: false});
        await denyWorkers(ctx, () => data.errors.push("worker"));
        await ctx.route("**/*", route => {
          const url = new URL(route.request().url());
          if (url.origin === beta.publicOrigin && !url.pathname.startsWith("/api/model/")) return route.continue();
          data.blocked++;
          return route.abort();
        });
        await ctx.addInitScript(observeAudio);
        const p = await ctx.newPage();
        pages.push(p);
        p.setDefaultTimeout(7200);
        p.on("pageerror", e => data.errors.push(e.name));
        p.on("download", () => data.errors.push("download"));
        p.on("console", m => { if (m.type() === "error") data.errors.push("console_error"); });
        await p.goto(beta.publicOrigin + "/?room=" + mode);
        if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
        if (owner) {
          await p.selectOption("#create-game", game);
          await p.selectOption("#create-max-seats", "2");
        } else await p.fill("#join-code", invite);
        await p.fill("#" + mode + "-player", owner ? "春山" : "松月");
        await p.click("#" + mode + "-form [type=submit]");
        await p.check("#scope-without-ai");
        await p.click("#scope-accept");
        await p.waitForSelector("#scope-gate", {state: "hidden"});
        await p.waitForFunction(n => document.getElementById("room-occupancy").textContent === n + " / 2", pages.length);
        if (owner) invite = await p.textContent("#invite-code");
        await p.click("details.play-options summary");
        assert.equal(await p.inputValue("#table-timbre"), "foley");
        await p.click("#table-sound");
        await p.click("details.play-options summary");
      }
      data.phase = id + "-deal";
      await waitSound(pages[0], "join");
      await both(p => p.click("#ready-toggle"));
      await both(p => hand(p, 1, "active"));
      await both(p => waitSound(p, game === "holdem" ? "deal" : "dealThree"));
      await pages[0].click("#sitout-toggle");
      if (id === "river") {
        for (const [i, msg, cue] of [[0, "这手慢慢打", "chat"], [1, "😂", "reaction"]]) {
          data.phase = id + "-" + cue;
          const p = pages[i];
          await p.fill("#say-text", msg);
          await p.click("#say-submit");
          await waitSound(pages[1-i], cue);
        }
      }
      for (const act of actions) {
        data.phase = id + "-" + act;
        const active = await both(p => p.evaluate(() => JSON.parse(window.render_game_to_text()).action_panel?.is_actor));
        assert.equal(active.filter(Boolean).length, 1);
        const p = pages[active.indexOf(true)];
        const button = p.locator('#action-buttons [data-action="' + act + '"]');
        await button.waitFor();
        const before = await p.evaluate(() => JSON.parse(window.render_game_to_text()).hand.public_step);
        const response = p.waitForResponse(r => r.url().endsWith("/api/action") &&
          r.request().postDataJSON()?.command === "hand.act");
        await button.click();
        if (act === "raise" || act === "bet") {
          await p.fill("#raise-amount", act === "raise" ? "6" : "4");
          await p.click("#raise-submit");
        }
        if (id === "shove") await p.click("#risk-confirm");
        assert.ok((await response).ok());
        await both(p => p.waitForFunction(prev => JSON.parse(window.render_game_to_text()).hand.public_step > prev, before));
        const frames = await both(p => p.evaluate(() => {
          const { public_step, recent_actions } = JSON.parse(window.render_game_to_text()).hand;
          return { through: public_step, actions: recent_actions.map(m => [m.step, m.seat, m.action, !!m.all_in]) };
        }));
        assert.deepEqual(frames[0], frames[1]);
        row.steps.push(frames[0].actions.at(-1));
      }
      data.phase = id + "-settlement";
      if (id === "timeout") await pages[0].waitForFunction(() => window.heard.some(e => e.name === "1046"),
        null, { timeout: 38000 });
      await both(p => hand(p, 1, "complete"));
      if (scenario.show) {
        await pages[0].click("#reveal-btn");
        await both(p => waitSound(p, "show"));
      }
      await both(p => waitSound(p, id === "shove" ? "split" : "payout"));
      row.audio = await both(heard);
      row.motion = await both(p => p.evaluate(() => window.motionLog));
      data.phase = id + "-motion";
      for (const [i, effects] of row.motion.entries()) {
        const who = id + " 页面" + (i + 1);
        const cues = (role, cue) => effects.filter(e => e.role === role && (!cue || e.cue === cue));
        const starts = list => list.map(e => e.delay);
        const dealt = cues("table-fx-card", "deal");
        const rounds = game === "holdem" ? [0,102] : [0,102,202];
        assert.deepEqual(starts(dealt).sort((a,b)=>a-b), rounds.flatMap(ms => [ms, ms + 36]));
        check(who + " 发牌逐圈且装饰无内容泄漏、不拦操作", effects.every(e => e.inert !== false));
        const steps = expected.filter(name => !["board","payout","round","split"].includes(name));
        assert.deepEqual(cues("table-fx-caption").map(e => e.cue), steps);
        assert.deepEqual(cues("table-flying-chip").filter(e => e.cue !== "collect").map(e => e.cue),
          steps.filter(s => ["raise","call","bet","all_in","compare"].includes(s)));
        const turns = cues("board");
        const cardSounds = row.audio[i].flatMap(e => e.flips ?? []);
        assert.deepEqual(starts(turns), cardSounds);
        check(who + " 公开动作、投入、翻面与声音一致", turns.every(e => e.duration === 235));
        const collections = starts(cues("table-flying-chip","collect"));
        const winners = id === "shove" ? 2 : 1;
        const payout = row.audio[i].find(e => ["payout","split"].includes(e.name));
        assert.deepEqual(collections, winners === 2 ? [payout.collect,payout.collect + 235] : [payout.collect]);
        check(who + " 份额按赢家分开且同拍收池", cues("table-fx-spark","winner").length === winners * 9 &&
          (!cardSounds.length || id !== "shove" || collections[0] >= cardSounds.at(-1) + 235));
        if (id === "shove") {
          assert.deepEqual(starts(cues("best")), Array(5).fill(collections[0]));
          const shares = await pages[i].locator("#result-winners .result-share").evaluateAll(lines => lines.map(line => {
            const text = line.querySelector("b"), box = line.getBoundingClientRect();
            return { top: box.top, bottom: box.bottom, value: text.textContent.trim(),
              fits: text.getClientRects().length === 1 && line.scrollWidth <= line.clientWidth };
          }));
          check(who + " 平分两人各占一行，数额与单位不拆开", shares.length === 2 &&
            shares[0].bottom <= shares[1].top && shares.every(s => s.value === "分得 200 筹码" && s.fits));
        }
        if (id === "timeout") assert.deepEqual(cues("action-deadline").map(e => e.duration), i ? [] : [430,260]);
        if (id === "river") {
          assert.deepEqual(starts(cues("table-fx-ring","check")), [0,80]);
          assert.equal(cues("table-fx-card","fold").length, 2);
          assert.equal(cues("table-fx-spark","reaction").length, 5);
        }
      }
      await both(p => p.waitForFunction(() =>
        !document.querySelector(".table-stage > [class^='table-fx-'], .table-stage > .table-flying-chip")));
      check(id + " 两页播放完全部清理", true);
      const clips = row.audio.map(events => events.filter(e => e.peak !== undefined).map(e => e.name));
      for (const [i, events] of row.audio.entries()) {
        // 音频线程会按渲染块更新，用一次桌面刷新周期（17ms）容纳跨块读取。
        check(id + " 页面" + (i+1) + " 整批准备后起播", events.every(e => e.late <= 17));
        const important = clips[i].filter(n => !["join","ready","deal","dealThree","reaction","chat"].includes(n));
        assert.deepEqual(important, expected);
        check(id + " 页面" + (i+1) + " 每步仅一次且采样非空",
          events.every(e => e.state === "running" && (e.peak === undefined || (e.peak > .01 && e.peak <= .11))));
        check(id + " 页面" + (i+1) + " 倒数和发牌各一次", ["ready",game === "holdem" ? "deal" : "dealThree"]
          .every(n => clips[i].filter(x => x === n).length === 1));
      }
      if (id === "river") {
        check("聊天仅对方听到，表情单独提示", clips[0].includes("reaction") && clips[1].includes("chat") &&
          !clips[0].includes("chat") && !clips[1].includes("reaction"));
        const e = row.audio[1], raise = e.findIndex(item => item.name === "raise");
        check("加注和轮到本人都触发", raise > 0 && e.slice(raise + 1).some(v =>
          v.name === "659" && v.at >= e[raise].at && v.at - e[raise].at <= 240));
      } else if (id === "shove") {
        check("两页均先投入全部、再翻五张、最后平分", row.audio.every(events =>
          events.find(e => e.name === "split")?.flips.length === 5 && events.filter(e => e.name === "all_in").length === 2));
      } else if (id === "timeout") {
        check("本人两次临期信号，旁人无催促", row.audio.every((events, i) =>
          events.filter(e => e.name === "784").length === (i ? 0 : 2) &&
          events.filter(e => e.name === "1046").length === (i ? 0 : 3)));
      }
      await pages[0].locator("#hand-result").screenshot({path: path.join(dir, id + ".png"), animations: "disabled"});
      if (id === "river") {
        // B 暂时离开网页，等真实租约过期后在同一标签恢复。A 必须能听出保留座位与正式离桌的差别。
        const [a, b] = pages;
        data.phase = "presence-offline";
        await b.goto("about:blank");
        await a.waitForFunction(() => window.heard.some(e => e.name === "offline" && e.ended),
          null, {timeout: 16000});
        check("短暂掉线时座位仍保留", (await a.textContent("#room-occupancy")) === "2 / 2");
        data.phase = "presence-back";
        await b.goto(beta.publicOrigin);
        await hand(b, 1, "complete");
        await waitSound(a, "back");
        check("恢复的页面不补播历史动作或结算", (await heard(b)).length === 0);
        data.phase = "presence-leave";
        if (!await b.isVisible("#leave-btn")) await b.click("#toggle-room-details");
        await b.click("#leave-btn");
        await b.click("#exit-confirm");
        await b.waitForSelector("#entry-view");
        await waitSound(a, "leave");
        row.presence = (await heard(a)).slice(row.audio[0].length);
        assert.deepEqual(row.presence.map(e => e.name), ["offline", "back", "leave"]);
        check("原席听到掉线、重连、离桌各一次，只有离桌才空出座位",
          row.presence.every(e => e.ended && e.peak > .01 && e.state === "running") &&
          (await a.textContent("#room-occupancy")) === "1 / 2");
      }
      await both(p => p.context().close());
      row = null;
    }
    check("没有越界请求、下载或页面报错", !data.blocked && !data.errors.length);
    data.result = "pass";
  } catch (error) {
    data.errors.push(error.name);
    if (row && !row.audio && pages) row.audio = await both(p => heard(p).catch(() => []));
    throw error;
  } finally {
    for (const resource of [browser, beta, rooms?.wallet]) {
      try { await resource?.close(); } catch { data.result = "fail"; data.errors.push("close"); }
    }
    data.wallMs = Math.round(performance.now() - start);
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(data, null, 2), {flag:"wx"});
    console.log(data.result, data.phase, data.checks.length, data.wallMs);
    if (data.result !== "pass") process.exitCode = 1;
  }
}
if (require.main === module) run(process.argv[2]).catch(e => { console.error(e.message); process.exitCode = 1; });
