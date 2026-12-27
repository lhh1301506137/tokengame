"use strict";

// node test-support/my-questions-browser.cjs <新输出目录>
// 纯脚本桌不开放宿主「问 AI」菜单。通过输入框两次发送相同预设原文，逐次核对手号和权威引用。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { startBeta } = require("../src/run-beta.cjs");
const { questions } = require("../src/shared/companion-presets.js");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { outputDirectory, hand, snapshot, fold } = require("./review-recovery-browser.cjs");
const { createScriptedModelAdapter } = require("./scripted-model-adapter.cjs");

const names = ["春山", "晚风", "松月", "山茶"];
const preset = questions.find(q => q.id === "read").text;
const draft = "这句只留在输入框。";
const answer = "别急，先看清这一手的代价，再决定是否继续。";
const trigger = "#my-questions", panel = "#my-questions-panel";
const all = (pages, fn) => Promise.all(pages.map(fn));

async function scenario(browser, game, dir, report) {
  const start = Date.now(), contexts = [], pages = [];
  const row = report.games[game] = {phase:"entry", checks:[], drives:[], panels:[], jumps:[]};
  const requests = row.requests = {entries:[], confirmations:[], ready:[], questions:[], chat:[], acts:[], blocked:0};
  const check = (label, ok) => {
    if (!ok) row.failed_check = label;
    assert.ok(ok, label);
    row.checks.push({label, ms:Date.now() - start});
  };
  const script = createScriptedModelAdapter({lines:[answer]});
  let beta, code, initial;
  const permits = new Map();
  async function guard(ctx, i) {
    const page = i + 1;
    const block = () => { requests.blocked++; report.errors.push("unexpected_request"); };
    const once = list => !list.includes(page) && list.push(page);
    await denyWorkers(ctx, () => report.errors.push("worker"));
    await ctx.routeWebSocket("**/*", ws => { block(); return ws.close(); });
    await ctx.route("**/*", route => {
      const r = route.request(), {origin, pathname} = new URL(r.url());
      const deny = () => { block(); return route.abort(); };
      if (origin !== beta.origin || pathname.startsWith("/api/model/") ||
          code && [r.url(), r.headers().referer ?? ""].some(url => url.includes(code))) return deny();
      if (r.method() === "GET") return route.continue();
      if (r.method() !== "POST") return deny();
      if (["/api/view", "/api/player/read", "/api/room/preview", "/api/session/disconnect"].includes(pathname) ||
          pathname === "/api/player/save" && row.phase === "entry") return route.continue();
      const {command, params, without_ai} = r.postDataJSON();
      if (pathname === (i ? "/api/room/join" : "/api/room/create") && row.phase === "entry" &&
          !without_ai && once(requests.entries)) return route.continue();
      if (pathname !== "/api/action") return deny();
      if (command === "room.confirm_public_scope" && row.phase === "entry" && params.acknowledged &&
          once(requests.confirmations)) return route.continue();
      if (command === "seat.ready" && row.phase === "ready" && params.ready && once(requests.ready)) return route.continue();
      const permit = permits.get(i);
      if (!permit) return deny();
      if (command === "chat.say" && permit.text && params.text === permit.text &&
          params.question_hand_id === (permit.text === preset ? initial.hand_id : undefined)) {
        (permit.text === preset ? requests.questions : requests.chat).push(page);
      } else if (command === "hand.act" && permit.fold && params.action === "fold" &&
          params.hand_id === initial.hand_id && params.expected_revision === initial.revision) {
        requests.acts.push(page);
      } else return deny();
      permits.delete(i);
      return route.continue();
    });
  }

  async function send(i, text) {
    const p = pages[i];
    await p.fill("#say-text", text);
    assert.ok(!permits.has(i));
    permits.set(i, {text});
    await p.click("#say-submit");
    await p.waitForFunction(() => !document.getElementById("say-text").value);
    assert.ok(!permits.has(i));
  }

  async function capture(p, label) {
    check("截图 " + label + " 已防窥", await p.evaluate(() => {
      const v = JSON.parse(window.render_game_to_text());
      return document.getElementById("table-shield").getAttribute("aria-pressed") === "true" &&
        !v.seats.some(s => s.hole_cards?.some(Boolean)) && !document.querySelector(".seat-hole [data-rank]");
    }));
    const file = game + "-" + label + ".png";
    await p.screenshot({path:path.join(dir, file), animations:"disabled", maskColor:"#294139",
      mask:[p.locator("#invite-code:visible,#join-code:visible,#share-text:visible,#room-id:visible," +
        "#player-id:visible,.seat-hole:visible,#my-hand-rank:visible,#board .card-face:visible,#agent-detail-session:visible")]});
    report.pictures.push(file);
  }

  try {
    beta = await startBeta({walletFile:":memory:", env:{TOKENGAME_WEB_HOST:"127.0.0.1", TOKENGAME_WEB_PORT:"0",
      TOKENGAME_MODEL_ADAPTER:"test-support/scripted-model-adapter.cjs"}});
    check("独立回环桌、内置脚本驱动，无远程唤醒", beta.publicOrigin === beta.origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin) &&
      beta.banner.core_origin === "in_process" && beta.banner.model_adapter.simulated === true &&
      beta.banner.managed_wake === "disabled" && beta.banner.remote_wake_connector === "disabled");
    beta.adapter.evaluate = script.evaluate;
    for (const [i, name] of names.entries()) {
      const ctx = await browser.newContext({viewport:{width:1440, height:900}, acceptDownloads:false,
        colorScheme:game === "holdem" ? "dark" : "light"});
      contexts.push(ctx);
      await guard(ctx, i);
      const p = await ctx.newPage();
      pages.push(p);
      p.setDefaultTimeout(7000);
      p.on("pageerror", () => report.errors.push("pageerror"));
      p.on("download", () => report.errors.push("download"));
      p.on("popup", () => report.errors.push("popup"));
      const mode = i ? "join" : "create";
      await p.goto(beta.origin + "/?room=" + mode);
      if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
      if (i) await p.fill("#join-code", code);
      else {
        await p.selectOption("#create-game", game);
        await p.selectOption("#create-max-seats", "4");
      }
      await p.fill("#" + mode + "-player", name);
      await p.click("#" + mode + "-form [type=submit]");
      await p.click("#scope-accept");
      await p.waitForSelector("#scope-gate", {state:"hidden"});
      await p.waitForFunction(n => document.getElementById("room-occupancy").textContent === n + " / 4", i + 1);
      if (!i) code = await p.textContent("#invite-code");
    }
    row.phase = "ready";
    beta.host.stopDriver();
    await all(pages, p => p.click("#ready-toggle"));
    await all(pages, p => hand(p, 1, "active"));
    const seats = await all(pages, snapshot), ids = seats.map(v => v.me);
    const first = seats.findIndex(v => v.canAct), peer = (first + 1) % 4, actor = pages[first];
    row.actor = first + 1;
    check("四页同手，脚本驱动尚未领取", first >= 0 && new Set(ids).size === 4 && script.calls.length === 0 &&
      seats.every(v => v.id === seats[0].id && v.game === game && v.ai === "ON"));
    const opening = await actor.evaluate(() => JSON.parse(window.render_game_to_text()));
    initial = opening.hand;
    const ai = beta.surface.rooms.get(opening.room.room_id).orchestrator.ai;
    await actor.bringToFront();
    if (await actor.getAttribute("#table-shield", "aria-pressed") !== "true") {
      await actor.click(".play-options summary");
      await actor.click("#table-shield");
      if (await actor.isVisible("#table-shield")) await actor.click(".play-options summary");
    }
    const history = () => ai.publicTimeline();
    const asks = i => history().filter(e => e.type === "PLAYER_PUBLIC_SPEECH" &&
      e.payload.seat_id === ids[i] && e.payload.text === preset).map(e => e.sequence);
    const pairs = i => history().filter(e => e.type === "AI_PUBLIC_SPEECH" &&
      e.payload.seat_id === ids[i] && e.payload.question_sequence).map(e => [e.payload.question_sequence, e.sequence]);
    const synced = () => all(pages, p => p.waitForFunction(last => {
      const messages = JSON.parse(window.render_game_to_text()).messages;
      return messages.at(-1)?.sequence === last && document.querySelector("#timeline > .bubble:last-child")?._seq === last;
    }, history().at(-1).sequence));
    async function drive() {
      const wait = Math.max(...ids.map(id => ai.seatState(id).cooldown_remaining_ms));
      assert.ok(wait >= 0 && wait <= 5000);
      if (wait) await sleep(wait + 1);
      assert.ok(ids.every(id => ai.seatState(id).cooldown_remaining_ms === 0));
      const result = await beta.host.driveOnce();
      row.drives.push({wait, ...result});
      check("四席各评估一次并实际公开", result.started === 4 && result.resolved === 4 &&
        history().filter(e => e.type === "AI_PUBLIC_SPEECH").length === row.drives.length * 4 &&
        !beta.host.driveErrors.length && script.calls.length === row.drives.length * 4);
      await synced();
    }
    row.phase = "same-questions";
    await send(first, preset);
    await send(peer, preset);
    await drive();
    const original = pairs(first)[0], foreign = pairs(peer)[0];
    check("相同预设与同文回复各自绑定本席", original && foreign && original[0] === asks(first)[0] &&
      foreign[0] === asks(peer)[0] && original[1] !== foreign[1] &&
      history().filter(e => e.type === "AI_PUBLIC_SPEECH").every(e => e.payload.text === answer + "（第 1 次）"));
    row.phase = "repeat";
    await send(first, preset);
    await actor.fill("#say-text", draft);
    const latest = asks(first)[1];
    const others = [0,1,2,3].filter(i => i !== first && i !== peer);
    for (const n of [1,2]) await all(others, i => send(i, "第" + n + "条消息。" + "局势瞬息万变，看牌也别忘了看对手。".repeat(6)));
    await synced();
    await actor.bringToFront();
    const counts = () => all(pages, p => p.locator(trigger).evaluate(el =>
      el.getClientRects().length ? Number(el.textContent.match(/\d+/)?.[0] ?? -1) : 0));
    row.counts = await counts();
    check("只计本席提问，其他两页的普通发言和未配对 AI 不计", row.counts.every((n,i) => n === (i === first ? 2 : i === peer ? 1 : 0)) &&
      ai.viewerTimeline(ids[first]).question_progress?.some(q => q.sequence === latest && q.state === "waiting") &&
      pairs(first).length === 1 && history().length === 11);

    const item = seq => actor.locator(panel + ' .my-question-item[data-sequence="' + seq + '"]');
    async function controls() {
      return actor.evaluate(() => {
        const v = JSON.parse(window.render_game_to_text());
        const hit = el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2));
        };
        const buttons = [...document.querySelectorAll("#action-buttons [data-action]:enabled")];
        return !document.getElementById("actions").inert && buttons.length > 0 && buttons.every(hit) &&
          v.hand.status === "active" && v.action_panel.is_actor && v.hand.revision;
      });
    }
    async function inspect(waiting) {
      const entries = await actor.locator(panel + " .my-question-item").evaluateAll(nodes => nodes.map(el => {
        const usable = selector => [...el.querySelectorAll(selector)].some(b => !b.disabled && !!b.getClientRects().length);
        return {sequence:Number(el.dataset.sequence), ask:usable("button.my-question-ask"), reply:usable("button.my-question-reply")};
      }));
      const active = await controls();
      row.panels.push({waiting, entries, revision:active});
      check(waiting ? "新问待答，旧问答可用" : "第二条回执到达后按提问倒序显示两对", entries.length === 2 &&
        entries[0].sequence === latest && entries[0].reply === !waiting && entries[1].sequence === original[0] &&
        entries[1].reply && entries.every(e => e.ask) && active === initial.revision && await actor.inputValue("#say-text") === draft);
    }
    row.phase = "unanswered";
    await actor.locator("#action-buttons").scrollIntoViewIfNeeded();
    await actor.click(trigger);
    await actor.locator(panel).waitFor();
    await inspect(true);
    await capture(actor, "waiting");
    await actor.click(trigger);
    await actor.locator(panel).waitFor({state:"hidden"});
    check("直接关闭列表仍能操作且不提交", await controls() === initial.revision && !requests.acts.length && !requests.blocked);
    await actor.click(trigger);
    row.phase = "answered";
    await drive();
    row.pairs = pairs(first);
    row.other_pairs = pairs(peer);
    check("第二轮只配新增问题，旧引用和他席引用未变", row.pairs.length === 2 && row.pairs[1][0] === latest &&
      row.pairs[1][1] > latest && row.pairs[0].join() === original.join() &&
      row.other_pairs.length === 1 && row.other_pairs[0].join() === foreign.join() &&
      !ai.viewerTimeline(ids[first]).question_progress?.length);
    await item(latest).locator("button.my-question-reply:enabled").waitFor();
    await inspect(false);
    await capture(actor, "paired");

    for (const [index, kind] of ["ask", "reply"].entries()) {
      row.phase = "locate-" + kind;
      if (index) await actor.click(trigger);
      const button = item(original[0]).locator("button.my-question-" + kind);
      if (index) await button.press("Enter");
      else await button.click();
      await actor.locator(panel).waitFor({state:"hidden"});
      await actor.locator("#speech-review").waitFor();
      const result = await actor.evaluate(({seat, text}) => {
        const n = document.activeElement, body = n.querySelector(".bubble-text"), rect = body?.getBoundingClientRect();
        return {sequence:n._seq, reference:n._link, speaker:n.dataset.speaker,
          exact:n.matches("#timeline > .bubble") && n.dataset.hidden === "false" && n.dataset.seatId === seat &&
            body?.textContent === text && body.contains(document.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2))};
      }, {seat:ids[first], text:index ? answer + "（第 1 次）" : preset});
      row.jumps.push(result);
      check("同文精确定位旧" + (index ? "回复" : "提问"), result.exact && result.sequence === original[index] &&
        result.reference === original[1 - index] && result.speaker === (index ? "SEAT_AI" : "PLAYER"));
      if (index) await capture(actor, "old-reply");
      await actor.click("#speech-review-return");
      await actor.waitForFunction(() => document.activeElement.id === "actions" &&
        !document.getElementById("speech-review").getClientRects().length);
      result.focus = "actions";
      check("回桌后仍可出牌且草稿未丢，无额外请求", await controls() === initial.revision &&
        await actor.inputValue("#say-text") === draft && !requests.acts.length && !requests.blocked && !permits.size);
    }
    row.phase = "deliberate-fold";
    permits.set(first, {fold:true});
    await fold(actor, 1);
    const after = await snapshot(actor);
    check("唯一一次主动弃牌生效，所有发言和脚本调用可核对", after.id === initial.hand_id && after.status === "active" &&
      !after.canAct && requests.acts.length === 1 && requests.acts[0] === first + 1 &&
      [requests.entries, requests.confirmations, requests.ready, requests.chat].every(list => list.length === 4) &&
      requests.questions.length === 3 && !requests.blocked && !permits.size && history().length === 15 &&
      !beta.host.modelBindings.size && !beta.host.driveErrors.length && script.calls.length === 8);
    row.phase = "passed";
  } finally {
    row.scripted_calls = script.calls.length;
    if ((await Promise.allSettled(contexts.map(ctx => ctx.close()))).some(r => r.status === "rejected")) report.errors.push("context_close");
    await beta?.close();
    row.ms = Date.now() - start;
  }
}

async function main() {
  const dir = outputDirectory(process.argv[2]), start = Date.now();
  const report = {result:"fail", driver:"scripted", wallet:":memory:", real_models:0, games:{}, errors:[], pictures:[]};
  let browser;
  console.log(dir);
  try {
    browser = await loadPlaywright().chromium.launch({headless:true, args:["--disable-background-networking"]});
    for (const game of ["holdem", "zhajinhua"]) {
      await scenario(browser, game, dir, report);
      assert.equal(report.errors.length, 0);
    }
    report.result = "pass";
  } catch (error) {
    report.failure = {name:error.name, phase:Object.values(report.games).at(-1)?.phase,
      line:error.stack?.match(/my-questions-browser.cjs:(\d+)/)?.[1]};
    process.exitCode = 1;
  } finally {
    await browser?.close();
    report.ms = Date.now() - start;
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(report, null, 2) + "\n", {flag:"wx"});
    console.log(JSON.stringify({result:report.result, ms:report.ms, errors:report.errors, failure:report.failure}));
  }
}
if (require.main === module) main().catch(error => {console.error(error.name); process.exitCode = 1;});
