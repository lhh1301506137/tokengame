"use strict";

// 双人桌，真实轮询和行动时钟。只通过页面出牌，不改牌堆、视图或计时。
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const sizes = [[390, 640], [320, 568], [844, 390]];
const lines = [
  "今天来得挺早，我刚泡好一杯茶，准备好了就开一手吧。",
  "好呀，我也刚坐下。你那边看得到我发的消息吗？",
  "看到了，今晚先玩两人桌，等大家都到了再换大桌。",
  "行，我还在看桌规，先慢慢打，别催我出牌呀。",
  "没问题，第一手开始了。",
];
const draft = "让我再想一想，这句先不发";
const raiseTo = 8;
const gold = process.argv.includes("--zhajinhua");
const workspace = process.argv.includes("--workspace");
const view = page => page.evaluate(() => JSON.parse(window.render_game_to_text()));
const self = v => v.seats.find(s => s.is_viewer);
const action = (page, type) => page.locator('#action-buttons [data-action="' + type + '"]');

async function run() {
  const root = path.resolve(__dirname, workspace ? "../artifacts/turn-return-20261214" : "../artifacts/turn-handoff-20261213");
  const dir = path.join(root, "browser-" + Date.now());
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(dir);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const out = {
    result: "fail", phase: "start", clock: "real", wallet: ":memory:", model_calls: 0, game: gold ? "zhajinhua" : "holdem",
    pages: 0, entries: 0, ready: 0, chat: 0, actions: [], blocked: 0, unread: "not_checked",
    checks: [], errors: [], geometry: [], pictures: [], cleanup: {},
  };
  const check = (label, ok) => {
    if (!ok) { out.failed_check = label; throw new Error("check"); }
    out.checks.push({ label, ms: elapsed() });
  };
  const fail = kind => out.errors.push({ phase: out.phase, kind, ms: elapsed() });
  const pages = [];
  const both = fn => Promise.all(pages.map(fn));
  let browser, beta, invite, expected;
  const send = Promise.withResolvers(), deliver = Promise.withResolvers();

  async function enter(index) {
    const context = await browser.newContext({ viewport: { width: 390, height: 640 },
      acceptDownloads: false, colorScheme: index ? "light" : "dark" });
    await denyWorkers(context, () => fail("worker"));
    await context.routeWebSocket("**/*", ws => { fail("websocket"); return ws.close(); });
    context.on("page", () => { if (++out.pages > 2) fail("extra_page"); });
    await context.route("**/*", async route => {
      const req = route.request(), { origin, pathname } = new URL(req.url());
      const deny = () => { out.blocked++; fail("request_blocked"); return route.abort(); };
      if (origin !== beta.origin || pathname.startsWith("/api/model/")
        || (invite && [req.url(), req.headers().referer ?? ""].some(v => v.includes(invite)))) return deny();
      if (req.method() === "GET") return route.continue();
      if (req.method() !== "POST") return deny();
      if (out.phase === "studio-resume" && !["/api/view", "/api/player/read"].includes(pathname)) return deny();
      if (["/api/player/read", "/api/player/save", "/api/view", "/api/room/preview",
        "/api/session/disconnect"].includes(pathname)) return route.continue();
      if (pathname === (index ? "/api/room/join" : "/api/room/create")) {
        if (req.postDataJSON().without_ai !== true || ++out.entries > 2) return deny();
        return route.continue();
      }
      if (pathname !== "/api/action") return deny();
      const { command, params } = req.postDataJSON();
      if (command === "room.confirm_public_scope") return route.continue();
      if (command === "seat.ready" && params.ready === true && ++out.ready <= 2) return route.continue();
      // 导航、改窗口、写草稿期间没有待提交的操作。意外发言或下注一律阻断并记失败。
      if (!expected || pages[index] !== expected.page || command !== expected.command) return deny();
      if (command === "chat.say" && params.text === expected.text && !params.question_hand_id) {
        out.chat++;
      } else if (command === "hand.act" && params.action === expected.action
        && (!["raise", "bet"].includes(params.action) || params.amount === raiseTo)) {
        out.actions.push(expected.action);
      } else return deny();
      expected = null;
      if (gold && command === "hand.act" && params.action === "look") {
        // 请求、回执各延迟一段，快照轮询照常返回；不会多发一次看牌。
        await send.promise;
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        await deliver.promise;
        return route.fulfill({ response });
      }
      return route.continue();
    });
    const page = await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(10_000);
    page.on("pageerror", () => fail("page_error"));
    page.on("download", () => fail("download"));
    page.on("dialog", d => { fail("unexpected_dialog"); void d.dismiss().catch(() => {}); });
    await page.goto(beta.origin + "/?page=settings");
    await page.click("#settings-appearance-tab");
    await page.check("#appearance-shield");
    await page.click("#nav-game");
    if (await page.isVisible(".first-play-skip")) await page.click(".first-play-skip");
    const kind = index ? "join" : "create";
    await page.click("#route-" + kind);
    if (index) await page.fill("#join-code", invite);
    else {
      await page.selectOption("#create-game", out.game);
      await page.selectOption("#create-max-seats", "2");
    }
    await page.fill("#" + kind + "-player", index ? "晚风" : "青松");
    await page.click("#" + kind + "-seat");
    await page.check("#scope-without-ai");
    await page.click("#scope-accept");
    await page.locator("#scope-gate").waitFor({ state: "hidden" });
    await page.waitForFunction(n => JSON.parse(window.render_game_to_text()).seats.length === n, index + 1);
    check(kind + " 手动入座，未接入 AI", self(await view(page))?.ai.mode === "OFF");
    if (!index) {
      invite = [...beta.host.sessions.values()][0]?.invite_code;
      check("临时回环桌生成邀请码", /^[A-Za-z0-9_-]{43}$/.test(invite));
    }
  }

  async function shot(page, name) {
    check(name + " 截图前检查防窥和身份遮挡", await page.evaluate(secret => {
      const v = JSON.parse(window.render_game_to_text()), text = document.body.innerText;
      return document.querySelector("#table-shield").getAttribute("aria-pressed") === "true"
        && !document.querySelector(".seat-hole [data-rank]") && !v.seats.some(s => s.hole_cards?.some(Boolean))
        && !v.seats.some(s => [s.seat_id, s.player_id].some(id => id && text.includes(id)))
        && ![text, location.href, document.title, JSON.stringify(history.state), JSON.stringify(sessionStorage),
          JSON.stringify(localStorage)].some(value => value?.includes(secret));
    }, invite));
    const mask = page.locator("#invite-code:visible,#join-code:visible,#share-text:visible,#room-id:visible,"
      + "#player-id:visible,.seat-hole:visible,#my-hand-rank:visible,#board .card-face:visible");
    await page.screenshot({ path: path.join(dir, name + ".png"), animations: "disabled", mask: [mask], maskColor: "#294139" });
    out.pictures.push(name + ".png");
  }

  async function measure(page, label, ids) {
    const sample = await page.evaluate(ids => {
      const boxes = {};
      for (const id of ids) {
        const node = document.getElementById(id), rect = node.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const target = node.closest("button") ?? node;
        boxes[id] = {
          top: Math.round(rect.top), bottom: Math.round(rect.bottom),
          inside: rect.width > 0 && rect.height > 0 && rect.top >= -1 && rect.bottom <= innerHeight + 1
            && rect.left >= -1 && rect.right <= innerWidth + 1 && target.contains(hit)
            && node.scrollWidth <= node.clientWidth + 1,
        };
      }
      return { width: innerWidth, height: innerHeight, fits: document.documentElement.scrollWidth <= innerWidth + 1, boxes };
    }, ids);
    out.geometry.push({ label, ...sample });
    check(label + " 关键控件可见且不横向溢出", sample.fits && Object.values(sample.boxes).every(box => box.inside));
  }

  const persona = "等我回桌再说，这段草稿还没保存。";
  const selected = value => {
    const n = document.querySelector("#ai-profile-persona");
    return n === document.activeElement && n.value === value && n.selectionStart === value.length - 5
      && n.selectionEnd === value.length - 2 && n.selectionDirection === "backward";
  };
  async function editAway(page, acting) {
    out.phase = "studio-edit";
    await page.setViewportSize({ width: 320, height: 568 });
    await page.click("#nav-studio");
    await page.click("#ai-global-tab");
    await page.fill("#ai-profile-persona", persona);
    check("工作室防窥标题与当前行动状态", await page.title() === "AI 工作室 · TokenGold"
      && await page.isVisible("#workspace-turn") === acting);
  }

  async function returnFromEditor(page) {
    out.phase = "workspace-return";
    await page.locator("#workspace-turn").waitFor();
    const before = await view(page), sent = out.actions.length;
    const editor = page.locator("#ai-profile-persona");
    check("行动提醒出现后保留正在输入的草稿与光标", before.action_panel.is_actor
      && await editor.evaluate((n, value) => n === document.activeElement && n.value === value
        && n.selectionStart === value.length && n.selectionEnd === value.length, persona)
      && await page.title() === "AI 工作室 · TokenGold");
    await measure(page, "editing-320", ["workspace-return","workspace-turn-time","ai-profile-persona"]);
    await shot(page, "editing-320");
    for (const key of ["ArrowLeft","ArrowLeft","Shift+ArrowLeft","Shift+ArrowLeft","Shift+ArrowLeft"]) {
      await page.keyboard.press(key);
    }
    check("编辑者从句中向左选中三个字", await page.evaluate(selected, persona));
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await measure(page, "at-end-320", ["workspace-return","workspace-turn-time"]);
    for (const id of ["library","profile","settings"]) {
      await page.click("#nav-" + id);
      check(id + " 页面可回桌且防窥不改标题", await page.isVisible("#workspace-return")
        && await page.title() === await page.textContent("#workspace-title") + " · TokenGold");
    }
    await page.click("#settings-appearance-tab");
    await page.uncheck("#appearance-shield");
    check("关闭防窥后标题仅显示轮次提醒", await page.title() === "轮到你了 · TokenGold");
    await page.check("#appearance-shield");
    check("重新防窥立即恢复设置标题", await page.title() === "设置 · TokenGold");
    await page.click("#nav-studio");
    await page.locator("#workspace-return").press("Enter");
    const current = await view(page);
    check("键盘回桌定位行动区，未发起动作，未丢弃草稿", !out.blocked && out.actions.length === sent
      && before.hand.revision === current.hand.revision && before.hand.pot_total === current.hand.pot_total
      && current.action_panel.is_actor && await page.isHidden("#workspace-turn")
      && await page.evaluate(() => document.activeElement.id === "actions")
      && await editor.inputValue() === persona);
    await measure(page, "return-320", ["action-deadline", "action-buttons"]);
    await page.setViewportSize({ width: 390, height: 640 });
    out.workspace = "verified";
  }

  async function resumeAfterAction(page, other, prior) {
    out.phase = "studio-resume";
    await Promise.all([page,other].map((p,index) => p.waitForFunction(({actor,revision}) => {
      const v = JSON.parse(window.render_game_to_text());
      return v.hand?.revision > revision && v.action_panel.is_actor === actor;
    }, { actor:index === 1, revision:prior.hand.revision })));
    const [before,peer] = await Promise.all([view(page), view(other)]);
    const sent = out.actions.length;
    check("行动交给对手，两页同手同步且本人仍在牌桌", before.screen === "table" && before.hand.hand_id
      && before.hand.hand_id === prior.hand.hand_id && before.hand.hand_id === peer.hand.hand_id
      && before.hand.pot_total > prior.hand.pot_total
      && before.hand.revision === peer.hand.revision && before.hand.pot_total === peer.hand.pot_total
      && out.actions.join() === (gold ? "look,call" : "raise,call,check,bet"));
    await page.setViewportSize({width:320,height:568});
    await page.click("#nav-studio");
    const resume = page.locator("#studio-resume-panel #studio-resume");
    await resume.waitFor();
    check("重返工作室仅显示继续编辑入口，不抢焦点或展示人格原文",
      (await resume.innerText()).includes("继续编辑") && !await page.evaluate(value =>
        document.querySelector("#studio-resume-panel").innerText.includes(value)
        || ["ai-profile-persona","studio-resume"].includes(document.activeElement.id), persona));
    await measure(page,"resume-320",["studio-resume"]);
    await shot(page,"resume-320");
    await resume.press("Enter");
    check("主动继续编辑后恢复全局人格和原反向选区，入口已收起",
      await page.isHidden("#studio-resume-panel") && await page.isHidden("#studio-resume")
      && await page.getAttribute("#ai-global-tab","aria-selected") === "true"
      && await page.evaluate(selected, persona));
    await measure(page,"restored-320",["ai-profile-persona"]);
    await shot(page,"restored-320");
    // 再等一轮正常轮询，避免把只停留一帧的选择当作恢复成功。
    const poll = await page.waitForResponse(r => r.url().endsWith("/api/view"));
    await poll.finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    const current = await view(page);
    check("继续编辑后正常轮询仍保留选区，不写档、不出牌、不消耗模型",
      !out.blocked && !expected && sent === out.actions.length && await page.evaluate(selected, persona)
      && before.hand.revision === current.hand.revision && before.hand.pot_total === current.hand.pot_total
      && !current.action_panel.is_actor && current.ai_studio.saved_revision === null
      && beta.host.modelBindings.size === 0 && await (gold ? page : other).inputValue("#say-text") === draft);
    await page.click("#nav-game");
    await page.click("#nav-studio");
    await page.click("#studio-resume-dismiss");
    check("忽略位置只收起入口，不删除草稿", await page.isHidden("#studio-resume-panel")
      && await page.evaluate(() => document.activeElement.id === "studio-title")
      && await page.inputValue("#ai-profile-persona") === persona);
    await page.click("#nav-game");
    await page.click("#nav-studio");
    check("再次手动进入时已忽略的位置不重现", await page.isHidden("#studio-resume-panel")
      && !await page.textContent("#studio-resume-label") && !out.blocked && sent === out.actions.length);
    out.studio_resume = "verified";
  }

  async function say(page, text) {
    await page.fill("#say-text", text);
    expected = { page, command: "chat.say", text };
    await page.click("#say-submit");
    await both(p => p.locator("#timeline .bubble-text").filter({ hasText: text }).waitFor());
    await page.waitForFunction(() => !document.getElementById("say-text").value);
  }

  async function chatCue(page, label, callText, flop = false) {
    const button = page.locator("#return-to-action");
    await button.locator("#turn-context").waitFor();
    const cue = await button.locator("#turn-return").innerText();
    const context = await button.locator("#turn-context").innerText();
    const deadline = await page.innerText("#action-deadline");
    check(label + " 返回键保留倒计时，行动区有余秒", /^轮到你 · [1-9]\d* 秒$/.test(cue)
      && /[1-9]\d* 秒/.test(deadline) && ["mine", "urgent"].includes(await button.getAttribute("data-turn")));
    check(label + " 提示对应本轮合法动作", flop
      ? context.includes("翻牌") && context.includes("可过牌") && !context.includes(callText) && !deadline.includes(callText)
      : context.includes(callText) && deadline.includes(callText));
    check(label + " 草稿原样保留且焦点在输入框", await page.evaluate(value =>
      document.activeElement.id === "say-text" && document.activeElement.value === value, draft));
    await measure(page, label, ["turn-return", "turn-context", "return-to-action", "say-text", "say-submit"]);
    await shot(page, label);
  }

  async function lookAndWait() {
    out.phase = "unread-offscreen";
    const [a,b] = pages;
    await a.evaluate(() => window.scrollTo(0,0));
    await b.click("#open-table-chat");
    await say(b, lines[0]);
    await a.locator("#chat-unread").waitFor();
    check("聊天在视窗下方，牌桌入口显示未读数量", await a.innerText("#chat-unread") === "1" &&
      await a.getAttribute("#open-table-chat","aria-label") === "牌桌对话，1 条未读消息");
    await a.click("#open-table-chat");
    await a.locator("#chat-unread").waitFor({ state: "hidden" });
    check("回到对话末尾已读，发送者没有自己的未读", await b.isHidden("#chat-unread") && await a.isHidden("#new-messages"));
    out.unread = "verified";
    out.phase = "deal";
    await both(p => p.click("#ready-toggle"));
    await both(p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).hand?.status === "active"));
    const opening = await both(view);
    const index = opening.findIndex(v => v.action_panel.is_actor);
    const actor = pages[index], before = opening[index];
    check("闷牌按一份底注跟注", await actor.textContent("#turn-context") === "第 1 轮 · 跟注 1");
    await actor.click("#open-table-chat");
    await actor.fill("#say-text", draft);
    await actor.click("#return-to-action");
    out.phase = "look-pending";
    expected = { page: actor, command: "hand.act", action: "look" };
    await action(actor,"look").click();
    await actor.click("#open-table-chat");
    await actor.locator('#return-to-action[data-turn="sending"]').waitFor();
    check("看牌提交中不显示旧价，行动行锁定，仍可回聊天",await actor.isHidden("#turn-context")
      && await actor.evaluate(() => document.getElementById("action-buttons").inert)
      && await actor.inputValue("#say-text") === draft);
    out.phase = "look-polled";
    send.resolve();
    await actor.waitForFunction(() => document.getElementById("turn-context").textContent === "第 1 轮 · 跟注 2");
    const after = await view(actor);
    check("看牌回执未到，轮询已让同席按新价行动", after.action_panel.is_actor
      && after.hand.revision > before.hand.revision && after.action_panel.action_deadline_at === before.action_panel.action_deadline_at
      && await actor.evaluate(() => !document.getElementById("action-buttons").inert));
    out.phase = "look-delivery";
    await actor.click("#return-to-action");
    const raise = action(actor,"raise_stake");
    await raise.focus();
    const amount = await raise.innerText();
    const response = actor.waitForResponse(r => r.url().endsWith("/api/action") && r.request().postDataJSON().params?.action === "look");
    deliver.resolve();
    await (await response).finished();
    await actor.waitForResponse(r => r.url().endsWith("/api/view"));
    check("旧回执不影响看牌后的加注档位和焦点，不自动提交", await raise.isVisible()
      && await raise.isEnabled() && await raise.innerText() === amount && await raise.evaluate(n => n === document.activeElement)
      && await actor.inputValue("#say-text") === draft && out.actions.join() === "look" && !out.blocked
      && out.chat === 1 && out.ready === 2 && beta.host.modelBindings.size === 0);
    await actor.click("#open-table-chat");
    await shot(actor, "look-390");
    if (workspace) {
      await editAway(actor, true);
      await returnFromEditor(actor);
      out.phase = "look-call";
      expected = { page: actor, command: "hand.act", action: "call" };
      await action(actor, "call").click();
      await resumeAfterAction(actor, pages[1 - index], after);
    }
  }

  async function holdem() {
    out.phase = "chat";
    await both(p => p.click("#open-table-chat"));
    for (let i = 0; i < 4; i++) await say(pages[i % 2], lines[i]);
    out.phase = "deal";
    await both(p => p.click("#ready-toggle"));
    await both(p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).hand?.status === "active"));
    const opening = await both(view);
    const index = opening.findIndex(v => self(v)?.is_big_blind);
    check("首手小盲先行动，大盲已投入盲注", index >= 0 && self(opening[1 - index]).is_small_blind
      && opening[1 - index].action_panel.is_actor && self(opening[index]).committed_this_round === opening[index].hand.blinds.big);
    const first = pages[1 - index], next = pages[index];
    out.call_amount = raiseTo - self(opening[index]).committed_this_round;
    const callText = "跟注 " + out.call_amount;

    out.phase = "unread";
    await next.click("#open-table-chat");
    const list = next.locator("#timeline");
    const canScroll = await list.evaluate(node => node.scrollHeight - node.clientHeight > 50);
    if (canScroll) {
      await list.hover();
      await next.mouse.wheel(0, -800);
      await next.waitForFunction(() => document.getElementById("timeline").scrollTop < 3);
    }
    await say(first, lines[4]);
    if (canScroll) {
      await next.locator("#new-messages").waitFor();
      check("查看旧消息时新发言不抢滚动位置", await list.evaluate(node => node.scrollTop < 3));
      await next.click("#new-messages");
      await next.locator("#new-messages").waitFor({ state: "hidden" });
      check("点新消息回到最新一条", await list.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop < 3));
      out.unread = "verified";
    } else out.unread = "no_overflow";
    await next.fill("#say-text", draft);
    out.phase = "raise";
    await action(first, "raise").click();
    await first.fill("#raise-amount", String(raiseTo));
    expected = { page: first, command: "hand.act", action: "raise" };
    await first.click("#raise-submit");
    await action(next, "call").waitFor();
    const raised = await view(next);
    check("加注到 8，实际跟注额扣除已投入的大盲", raised.hand.street === "preflop"
      && raised.hand.current_bet === raiseTo && raised.action_panel.legal_actions.some(a => a.type === "call" && a.amount === out.call_amount)
      && (await action(next, "call").innerText()) === callText);

    for (const [width, height] of sizes) {
      out.phase = "preflop-" + width;
      if (next.viewportSize().width !== width) {
        await next.setViewportSize({ width, height });
        await next.click("#open-table-chat");
        await next.click("#say-text");
      }
      // 第一轮保留对手加注前的真实输入焦点，不在校验前重新滚动或聚焦。
      await chatCue(next, "chat-" + width, callText);
      await next.click("#return-to-action");
      const back = await view(next);
      check(width + " 返回只定位行动区，不下注或发送草稿", await next.evaluate(() => document.activeElement.id === "actions")
        && back.hand.revision === raised.hand.revision && back.hand.pot_total === raised.hand.pot_total
        && out.actions.join() === "raise" && !out.blocked && out.chat === lines.length
        && await next.inputValue("#say-text") === draft && await action(next, "call").isEnabled());
      await measure(next, "play-" + width, ["action-deadline", "action-buttons"]);
      await shot(next, "play-" + width);
    }

    out.phase = "flop";
    expected = { page: next, command: "hand.act", action: "call" };
    await action(next, "call").click();
    await both(p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).hand?.street === "flop"));
    const flop = await view(next);
    check("跟注后底池为双方各投入 8，大盲先行动且可过牌", flop.hand.pot_total === 2 * raiseTo
      && self(flop).is_big_blind && flop.action_panel.is_actor && flop.action_panel.legal_actions.some(a => a.type === "check"));
    await next.setViewportSize({ width: 390, height: 640 });
    await next.click("#open-table-chat");
    await next.click("#say-text");
    await chatCue(next, "flop-390", callText, true);
    const history = await both(p => p.locator('#timeline .bubble[data-speaker="PLAYER"] .bubble-text').allTextContents());
    check("两页玩家消息顺序和条数一致，草稿未发出", history.every(items =>
      items.length === lines.length && items.every((msg, i) => msg === lines[i])));
    if (workspace) await editAway(first, false);
    out.phase = "second-sizing";
    expected = { page: next, command: "hand.act", action: "check" };
    await next.click("#return-to-action");
    await action(next,"check").click();
    if (workspace) {
      await returnFromEditor(first);
      out.phase = "second-sizing";
    }
    await action(first,"bet").click();
    await first.fill("#raise-amount", String(raiseTo));
    check("上一轮加注者仍可再次确认下注",await first.isEnabled("#raise-submit"));
    expected = { page: first, command: "hand.act", action: "bet" };
    await first.click("#raise-submit");
    await action(next,"call").waitFor();
    check("翻牌重新计价，双方底池同步且保留草稿", (await both(view)).every(v => v.hand.pot_total === 24)
      && await next.textContent("#turn-context") === "翻牌 · 跟注 8" && await next.inputValue("#say-text") === draft);
    check("仅两席、五条手动消息、四次出牌，无模型绑定", out.pages === 2 && out.entries === 2
      && out.ready === 2 && out.chat === lines.length && out.actions.join() === "raise,call,check,bet" && !out.blocked
      && beta.host.sessions.size === 2 && beta.host.modelBindings.size === 0);
    if (workspace) await resumeAfterAction(first, next, flop);
  }

  try {
    beta = await startBeta({ walletFile: ":memory:", env: {
      TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0", TOKENGAME_REMOTE_WAKE: "0",
      TOKENGAME_COMMAND_ORIGIN: "", TOKENGAME_MODEL_ADAPTER: "",
    } });
    check("临时回环端口与内存权威，无适配器或唤醒", /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin)
      && beta.publicOrigin === beta.origin && beta.adapter === null && beta.banner.core_origin === "in_process"
      && beta.banner.managed_wake === "disabled" && beta.banner.remote_wake_connector === "disabled");
    browser = await loadPlaywright().chromium.launch({ headless: true, args: [
      "--disable-background-networking", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ] });
    out.phase = "create";
    await enter(0);
    out.phase = "join";
    await enter(1);
    await both(p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.length === 2));
    if (gold) await lookAndWait();
    else await holdem();
    out.phase = "complete";
  } catch (error) {
    // 原始异常可能带有邀请、表单或会话信息，只记录固定阶段和错误分类。
    fail(error?.name === "TimeoutError" ? "timeout" : out.failed_check ? "assertion" : "runtime");
  } finally {
    send.resolve();
    deliver.resolve();
    for (const [name, instance] of [["browser", browser], ["table", beta]]) {
      if (!instance) continue;
      try { await instance.close(); out.cleanup[name] = true; }
      catch { fail(name + "_cleanup"); out.cleanup[name] = false; }
    }
    out.duration_ms = elapsed();
    if (out.phase === "complete" && !out.errors.length && !out.blocked) out.result = "pass";
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(out, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ dir, result: out.result, phase: out.phase, failed_check: out.failed_check,
      checks: out.checks.length, errors: out.errors, duration_ms: out.duration_ms }));
    if (out.result !== "pass") process.exitCode = 1;
  }
}

if (require.main === module) run().catch(() => { console.error("未能生成聊天与行动验证报告。"); process.exitCode = 1; });
