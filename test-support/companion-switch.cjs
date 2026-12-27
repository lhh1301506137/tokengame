"use strict";
// Additional scenario for companion-browser --on-request --growth --continuity.
// Keep both tabs and the original device. Only this temporary test driver waits.
const assert = require("node:assert/strict");
const { desktopGamePrompt } = require("../src/host/desktop-table-prompt.cjs");
const { gameSnapshot } = require("../src/host/game-ai-contract.cjs");

function createSwitch({ report, check, step, shot, forbidden }) {
  const late = "这是上一手的迟到回复。";
  const fresh = "换桌之后，先看新一手的底池。";
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const hands = [];
  async function respond(modelContext, aiProfile) {
    try {
      assert.equal(aiProfile.revision, 4);
      assert.equal(aiProfile.companion.style, "analyst");
      assert.equal(aiProfile.companion.insight, "equity");
      const message = desktopGamePrompt(modelContext, aiProfile.companion);
      const desktop = JSON.parse(message.split("本手牌局状态：")[1]);
      const independent = JSON.parse(gameSnapshot({ model_context: modelContext, ai_profile: aiProfile }));
      assert.deepEqual(desktop.companion, independent.local_hints);
      // The standalone driver intentionally receives the adopted private persona.
      // No private draft may appear in the Desktop turn or the table payload.
      assert.equal(independent.ai_profile.identity.persona, "LOCAL_DRAFT");
      const { ai_profile, ...table } = independent;
      assert.ok(!forbidden.concat(late).some(s => (message + JSON.stringify(table)).includes(s)));
      assert.ok(!forbidden.filter(s => s !== "LOCAL_DRAFT").some(s => JSON.stringify(ai_profile).includes(s)));
      assert.equal(desktop.hand, hands.length + 1);
      assert.equal(desktop.own_cards.length, 2);
      assert.ok(desktop.table_cues?.some(c => c.seat === desktop.your_seat && c.question));
      const n = desktop.hand;
      hands.push(n);
      report.evaluations.push({ game:"holdem", hand:n, revision:4, asked:true,
        style:aiProfile.companion.style, insight:aiProfile.companion.insight, published_attempt:n !== 1 });
      if (n === 1) return { output: { kind: "silent" } };
      if (n === 2) {
        let timer;
        try {
          await Promise.race([hold, new Promise((_, fail) => {
            timer = setTimeout(() => fail(Error("late test reply timed out")), 16000);
          })]);
        } finally { clearTimeout(timer); }
      }
      return { output: { kind:"public_speech", text:n === 2 ? late : fresh } };
    } catch (error) {
      report.failures.push({ phase:"switch-driver", line:error.stack.split("\n").find(s => s.includes("companion-switch.cjs:")) });
      throw error;
    }
  }
  async function play({ a, b, agent, bothSee, machine }) {
    const pages = [a, b];
    const both = fn => Promise.all(pages.map(fn));
    const usage = () => agent.active.runner.usage();
    const outcome = t => a.waitForFunction(t => document.querySelector("#companion-outcomes").textContent.includes(t), t);
    const ready = hand => both(p => p.waitForFunction(n => {
      const v = JSON.parse(window.render_game_to_text());
      return v.room?.hand_index === n && v.hand?.status === "active";
    }, hand));
    async function ask() {
      await a.waitForFunction(() => document.querySelector(".reaction-toggle").textContent.includes("问 AI"));
      await a.click(".reaction-toggle");
      await a.click(".question-option");
      await a.click(".reaction-send");
    }
    async function finish(n) {
      const actor = (await machine(a)).action_panel.is_actor ? a : b;
      await actor.click("#action-buttons [data-action=fold]");
      await both(p => p.locator("#hand-result").waitFor());
      const winners = await both(p => p.innerText("#result-winners"));
      check("德扑第 " + n + " 手结算同步", !!winners[0] && winners[0] === winners[1]);
    }
    step("cash-out");
    const previous = usage();
    await b.unroute("**/api/room/join");
    for (const p of pages) {
      if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
      await p.click("#leave-btn");
      await p.click("#exit-confirm");
      await p.waitForSelector("#entry-view");
      await p.locator("#cash-out-status").filter({hasText:"钱包余额"}).waitFor();
    }
    check("离桌后原接入和上桌明细已清空", !agent.active && await a.isHidden("#companion-meter") &&
      await a.textContent("#companion-outcomes") === "");
    step("switch");
    await b.click("#route-create");
    await b.selectOption("#create-game", "holdem");
    await b.fill("#create-player", "jade");
    await b.click("#create-form [type=submit]");
    await b.check("#scope-without-ai");
    await b.click("#scope-accept");
    await b.waitForSelector("#invite-code");
    await a.click("#route-join");
    await a.fill("#join-player", "azure");
    await a.fill("#join-code", await b.textContent("#invite-code"));
    await a.click("#join-form [type=submit]");
    await a.uncheck("#scope-without-ai");
    await a.click("#scope-accept");
    await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).ai_studio.seat_profile_revision === 4);
    check("同设备换游戏，保留已保存的档案和模式，新桌独立计数", previous.calls === 2 &&
      usage().calls === 0 && usage().policy.mode === "on_request" && usage().policy.per_hand === 1);
    await both(p => p.click("#ready-toggle"));
    step("silent");
    await ready(1);
    await ask();
    await outcome("沉默 1");
    await a.click("#companion-meter summary");
    check("沉默已核实，没有捏造公开消息，本手结果仅本人可见",
      (await a.innerText("#companion-hand")).includes("可见发言 0 条") && await b.textContent("#companion-outcomes") === "");
    await shot(a, "silent", "#companion-meter");
    await a.click("#companion-meter summary");
    await finish(1);
    step("pending");
    await ready(2);
    await ask();
    await outcome("待核实 1");
    check("等待本手回执，清掉上一手沉默", !(await a.textContent("#companion-outcomes")).includes("沉默"));
    await finish(2);
    step("late");
    await ready(3);
    release();
    await a.click("#sitout-toggle");
    await b.fill("#say-text", "下一手了");
    await b.click("#say-submit");
    await a.locator("#companion-remaining").filter({hasText:"本手余 1 次"}).waitFor();
    check("跨手迟到核销到整场，第三手仍可提问", usage().discarded === 1 && usage().unknown === 0 &&
      agent.active.runner.handUsage().calls === 0 && !/待核实|未采用|沉默/.test(await a.textContent("#companion-outcomes")));
    step("fresh");
    await ask();
    await bothSee(fresh);
    await outcome("公开 1");
    await a.click("#companion-meter summary");
    await shot(a, "fresh", "#companion-meter");
    await a.click("#companion-meter summary");
    check("迟到消息没有出现在任何一页，新回复仅确认一次",
      (await both(p => p.textContent("#timeline"))).every(log => !log.includes(late)) &&
      !(await a.textContent("#companion-outcomes")).includes("待核实") && await b.isHidden("#companion-meter"));
    step("hide");
    const menu = b.locator(".seat-chat-menu").first();
    const hide = menu.locator("[data-hide-target=ai]");
    for (const value of [true, false]) {
      if (!await hide.isVisible()) await menu.locator("summary").click();
      await hide.click();
      await b.waitForFunction(value => document.querySelector(".seat-chat-menu [data-hide-target=ai]")?.getAttribute("aria-pressed") === String(value), value);
      if (await menu.locator("summary").isVisible() && await hide.isVisible()) await menu.locator("summary").click();
      await b.click("#open-table-chat");
      const message = b.locator("#timeline .bubble-text").filter({hasText:fresh});
      await message.waitFor({state:value ? "hidden" : "visible"});
      const shown = await message.isVisible();
      const hiddenNote = await b.locator("#timeline .bubble[data-speaker=SEAT_AI] .hidden-note").first().isVisible();
      check(value ? "对手隐藏 AI 不影响原席发言" : "恢复显示后能再看原发言",
        shown === !value && hiddenNote === value && (await a.textContent("#timeline")).includes(fresh));
      await b.click("#return-to-action");
    }
    await finish(3);
    const last = usage();
    check("三手分别沉默、迟到和正常发言，没有重发", hands.join(",") === "1,2,3" &&
      last.calls === 3 && last.silent === 1 && last.discarded === 1 && last.published === 1 && last.unknown === 0);
    report.continuity = { zhajinhua: previous, holdem: last, final_hand: agent.active.runner.handUsage() };
  }
  return { play, respond, release };
}

module.exports = { createSwitch };
