"use strict";

// node test-support/companion-pair-browser.cjs <新输出目录> --question-flow
// 沿用正式 LocalAgent、授权、提问预算和后台 runner。只替换模型实现，不注入页面状态或时钟。
const path = require("node:path");
const { createHash } = require("node:crypto");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { hand, snapshot, fold } = require("./review-recovery-browser.cjs");
const { until } = require("./companion-rejoin-browser.cjs");

function createFlow({check, row, game, ids, pages, dir, report}) {
  const first = Promise.withResolvers(), last = Promise.withResolvers();
  const both = fn => Promise.all(pages.map(fn));
  const prompts = new Map(questions.map(q => [q.id, q]));
  const seen = new Map(), allowed = new Map();
  const draft = "先放在草稿里，等会儿再说。";
  const reply = "先稳住，这手还得你自己决定。";
  const button = "#question-feedback";
  let actor, initial, ai, usage;
  const commands = row.commands = [];
  row.shots = [];
  row.transitions = [];
  row.jumps = [];

  async function evaluate(i, context) {
    const question = pendingQuestion(context), peer = context.hand.seats.find(s => s.seat_id === ids[1-i]);
    const expected = row.calls[i].length === 0 ? "read" : i === actor && row.calls[i].length === 1 ? "banter" : null;
    check("第 " + (i+1) + " 席只评估自己的有效问题，未带对席底牌和状态", !!expected && !!question &&
      context.room.room.game_id === game && context.room.hand_index === 1 && context.seat_id === ids[i] &&
      question.prompt.id === expected && !seen.has(question.id) && peer && !peer.hole_cards?.length &&
      !("question_progress" in context) && !("local_hidden" in context));
    seen.set(question.id, {page:i, turn:context.turn_id});
    row.calls[i].push(question.prompt.id);
    if (expected === "read") {
      await first.promise;
      return {output:{kind:"public_speech", text:reply}};
    }
    await last.promise;
    return {output:{kind:"silent"}};
  }

  // 两页准备完毕后，只放行每次按钮操作对应的单条命令。报告不保存请求正文或身份标识。
  async function guard(p, i) {
    await p.route("**/api/action", route => {
      const request = route.request(), {command, params} = request.postDataJSON();
      const next = allowed.get(i);
      const ok = next && request.method() === "POST" && command === next.command &&
        (command === "chat.say" ? params.text === prompts.get(next.prompt).text &&
          params.question_hand_id === initial.id : command === "hand.act" ? params.action === "fold" &&
          params.hand_id === initial.id && params.expected_revision === initial.revision :
          command === "seat.sit_out_after_hand");
      if (!ok) {
        report.errors.push("unexpected_action");
        return route.abort();
      }
      commands.push({page:i + 1, command, prompt:next.prompt});
      allowed.delete(i);
      return route.fallback();
    });
  }

  function authorize(i, command, prompt) {
    if (allowed.has(i)) throw Error("unconsumed_command");
    allowed.set(i, {command, prompt});
  }
  const question = (i, id) => ai.publicTimeline().find(e => e.type === "PLAYER_PUBLIC_SPEECH" &&
    e.payload.seat_id === ids[i] && e.payload.hand_index === 1 && e.payload.text === prompts.get(id).text);
  const answers = () => ai.publicTimeline().filter(e => e.type === "AI_PUBLIC_SPEECH");
  const progress = list => (list ?? []).map(q => [q.sequence, q.state]);
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const wait = async ready => {
    await until(() => row.failed_check || ready(), 12000);
    if (row.failed_check) throw Error("driver_check");
  };

  async function shot(name) {
    const p = pages[actor];
    check("截图 " + name + " 防窥生效", await p.evaluate(() => {
      const v = JSON.parse(window.render_game_to_text());
      return document.getElementById("table-shield").getAttribute("aria-pressed") === "true" &&
        !v.seats.some(s => s.hole_cards?.some(Boolean)) && !document.querySelector(".seat-hole [data-rank]");
    }));
    const file = game + "-flow-" + name + ".png";
    await p.screenshot({path:path.join(dir,file), animations:"disabled", maskColor:"#294139",
      mask:[p.locator("#invite-code:visible,#join-code:visible,#share-text:visible,#room-id:visible," +
        "#player-id:visible,.seat-hole:visible,#my-hand-rank:visible,#board .card-face:visible,#agent-detail-session:visible")]});
    row.shots.push(file);
  }

  async function ask(i, id, replace = false) {
    const p = pages[i], prompt = prompts.get(id);
    await p.locator(".reaction-toggle").filter({hasText:"问 AI"}).click();
    if (i === actor && id === "read") {
      const focused = () => p.evaluate(() => {
        const active = document.activeElement;
        return active.matches(".question-option") ? active.textContent : active.matches(".reaction-option") ? "表情" : "";
      });
      const path = [await focused()];
      for (const key of ["ArrowDown","ArrowDown","ArrowUp","ArrowUp"]) {
        await p.keyboard.press(key);
        path.push(await focused());
      }
      check("提问优先获得键盘焦点，跨组往返不误发", path.join(",")==="看局势,读对手,表情,读对手,看局势" && !question(i,id));
      await p.keyboard.press("Enter");
    } else await p.locator(".question-option").filter({hasText:prompt.label}).click();
    const send = p.locator(".reaction-send");
    if (replace) {
      const hint = await p.innerText(".reaction-hint");
      check("追问先告知将替换等待项，确认前尚未发出", hint.includes("将替换等待中的") &&
        hint.includes("算代价") && (await send.innerText()).trim() === "替换并提问" &&
        !question(i,id) && commands.length === 3);
      await shot("before-replace");
    }
    authorize(i, "chat.say", id);
    await send.click();
    await p.waitForFunction(() => !document.querySelector(".reaction-toggle").disabled);
    await wait(() => !!question(i,id));
    check("确认后只发送一次「" + prompt.label + "」，保留本人草稿",
      !allowed.has(i) && await p.inputValue("#say-text") === draft);
  }

  async function feedback(i, id, phase, labels) {
    const p = pages[i], sequence = question(i,id).sequence;
    await p.locator(button + '[data-phase="' + phase + '"][data-sequence="' + sequence + '"]').waitFor();
    const actual = await p.locator(button).evaluate(el => {
      const box = el.getBoundingClientRect();
      return {label:el.innerText, enabled:!el.disabled, hit:el.contains(document.elementFromPoint(
        box.left + box.width/2, box.top + box.height/2)), fits:el.scrollWidth <= el.clientWidth+1 && el.scrollHeight <= el.clientHeight+1};
    });
    row.transitions.push({page:i+1, sequence, phase, ...actual});
    check("第 " + (i+1) + " 席 " + phase + " 提示命中原问题且可见", actual.enabled && actual.hit && actual.fits &&
      labels.every(word => actual.label.includes(word)) && (phase !== "closed" ||
        !/超时|沉默|失败|拒绝|没听见|未收到|未调用|主动放弃/.test(actual.label)));
    return sequence;
  }

  // 核对同一份权威聊天在两席的实际 HTTP 进度和 DOM。即使消息正文复用也必须更新私有进度。
  async function verifyPrivate(stage, expected) {
    const seenPages = await both(async (p, i) => {
      const own = expected[i], authority = progress(ai.viewerTimeline(ids[i]).question_progress);
      const response = await p.waitForResponse(r => new URL(r.url()).pathname === "/api/view" &&
        r.request().method() === "POST" && r.ok(), {timeout:4500});
      const {view} = await response.json();
      const http = progress(view.question_progress);
      const dom = await p.locator("#timeline .question-progress").evaluateAll(nodes => nodes.map(node =>
        [node.closest(".bubble")._seq, node.dataset.phase]));
      check(stage + " 第 " + (i+1) + " 页仅含本人的进度", view.viewer_seat_id === ids[i] &&
        same(authority, own) && same(http, own) && same(dom, own) && await p.inputValue("#say-text") === draft);
      return {page:i + 1, stage, http, dom};
    });
    row.pages_seen.push(...seenPages);
  }

  async function jump(sequence, phase, id) {
    const p = pages[actor], prior = commands.length;
    await p.click(button);
    await p.locator("#speech-review").waitFor();
    const exact = await p.evaluate(({sequence, seat, phase, text}) => {
      const node = document.activeElement, body = node.querySelector(".bubble-text");
      const rect = body?.getBoundingClientRect();
      return node.matches("#timeline > .bubble") && node._seq === sequence && node.dataset.speaker === "PLAYER" &&
        node.dataset.seatId === seat && node.dataset.hidden === "false" && body?.textContent === text &&
        node.querySelector(".question-progress")?.dataset.phase === phase &&
        body.contains(document.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2));
    }, {sequence, seat:ids[actor], phase, text:prompts.get(id).text});
    check(phase + " 提示聚焦本人原问题", exact);
    await p.click("#speech-review-return");
    await p.waitForFunction(() => document.activeElement.id === "actions" && !document.getElementById("speech-review").getClientRects().length);
    const usable = await p.evaluate(() => {
      const buttons = [...document.querySelectorAll("#action-buttons [data-action]:enabled")];
      return buttons.length > 0 && !document.getElementById("actions").inert && buttons.every(b => {
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2));
      });
    });
    const v = await snapshot(p);
    row.jumps.push({sequence, phase, exact, focus:"actions", usable});
    check(phase + " 回到行动区不出牌、不清草稿、不延长倒计时", usable && v.canAct &&
      v.id === initial.id && v.actor === initial.actor && v.deadline === initial.deadline &&
      same(v.seats, initial.seats) && commands.length === prior && !report.errors.length && await p.inputValue("#say-text") === draft);
  }

  // 旧的聊天游标可能复用正文。首次收到两条回复的完整帧和结算后的页面都必须各自守住本席字段。
  function inspectSteps(messages, i, source) {
    const own = answers().find(e => e.payload.seat_id === ids[i]);
    const withStep = messages.filter(m => Object.hasOwn(m.review_steps ?? {}, "asked"));
    const original = question(i,"read").sequence;
    check(source + " 第 " + (i+1) + " 页只有本人已配对的回答带提问步骤", messages.length === 6 &&
      messages.filter(m => m.speaker_type === "SEAT_AI").length === 2 && own && withStep.length === 1 &&
      withStep[0].sequence === own.sequence && withStep[0].speaker_type === "SEAT_AI" &&
      withStep[0].seat_id === ids[i] && withStep[0].question_sequence === original && withStep[0].review_steps.asked === 0 &&
      messages.every(m => !Object.hasOwn(m,"asked")));
    const queue = withStep[0].question_queue_ms;
    const started = ai.viewerTimeline(ids[i]).timeline.find(e => e.sequence === own.sequence).payload.question_started_at;
    check(source + " 仅本人回复带排队毫秒，界面不返回内部起评时刻",
      messages.filter(m => Object.hasOwn(m, "question_queue_ms")).length === 1 &&
      messages.every(m => !Object.hasOwn(m, "question_started_at")) &&
      Number.isSafeInteger(queue) && queue >= 0 && question(i,"read").at + queue === started && started <= own.at);
    return {page:i+1, original, answer:own.sequence, asked:withStep[0].review_steps.asked, queue};
  }

  async function inspectFrame(p, i) {
    const r = await p.waitForResponse(async response => {
      if (!response.ok() || new URL(response.url()).pathname !== "/api/view") return false;
      const body = await response.json();
      return body.view?.messages?.length === 6 && body.view.viewer_seat_id === ids[i];
    });
    return inspectSteps((await r.json()).view.messages,i,"HTTP");
  }

  async function publicReview(p, i, final) {
    const net = final.seats.find(s => s.id === ids[i]).chips - 200;
    const signed = (net > 0 ? "+" : "") + net;
    await p.locator("#review-session > summary").click();
    const receipt = await p.inputValue("#review-receipt");
    check("第 " + (i+1) + " 页分享摘要只含本席收支与可见席数", receipt === [
      "TokenGold 本页试玩摘要（按手号统计，未验证模型来源）",
      "最近记录 1 手 · 本席合计 " + signed,
      "第 1 手 · 本席 " + signed + " · 可见 AI 发言席数 2/2",
    ].join("\n"));
    await p.locator("#review-session > summary").click();
    // 只核对页面实际生成的匿名回放，播放器和下载按钮共用这份 HTML。不要触碰剪贴板或触发下载。
    await p.click("#review-watch");
    const replay = p.frameLocator("#public-replay iframe");
    await replay.locator("#play").waitFor();
    const html = await p.locator("#public-replay iframe").getAttribute("srcdoc");
    const forbidden = [...ids, initial.id, draft, reply, "春山", "松月", "question_progress", "question_sequence",
      "review_steps", "asked", "question_queue_ms", "question_started_at", "助手处理", "未公开回复", "已被替换", "session_token", "hole_cards", "invite_code",
      "viewer_seat_id", "player_id", ...questions.map(q => q.text)];
    check("第 " + (i+1) + " 页匿名回放不含聊天、私有状态和身份", !!html &&
      forbidden.every(t => !html.includes(t)) && await replay.locator("#progress").getAttribute("max") === "2");
    await replay.locator("#next").click();
    await replay.locator("#next").click();
    const stacks = (await replay.locator(".stack").allTextContents()).map(Number);
    check("匿名回放包含这手弃牌及结算", same(stacks,final.seats.map(s => s.chips)) &&
      await replay.locator("#play").innerText() === "重播");
    await p.click("#replay-close");
    await p.locator("#public-replay").waitFor({state:"hidden"});
    return {net, stacks, sha256:createHash("sha256").update(html).digest("hex")};
  }

  async function reviewPage(p, i, final) {
    const name = "第 " + (i+1) + " 页";
    const evidence = row.review[i] = {page:i+1};
    const messages = await p.evaluate(() => JSON.parse(window.render_game_to_text()).messages);
    evidence.publicOnly = messages.length === 6 && messages.every(m => !Object.hasOwn(m.review_steps ?? {}, "asked") &&
      !Object.hasOwn(m,"question_queue_ms") && !Object.hasOwn(m,"question_started_at")) &&
      messages.filter(m => m.review_steps?.published === 0).length === 2;
    check(name + " 结算后的机器视图保留公开步骤，不带本人提问位置",evidence.publicOnly);
    const own = answers().find(e => e.payload.seat_id === ids[i]);
    const expected = i === actor ? [["read","answered","已公开回复"],["price","replaced","已被替换"],
      ["banter","closed","未公开回复"]] : [["read","answered","已公开回复"]];
    const box = p.locator("#review-prompts"), list = p.locator("#prompt-list > li");
    const expand = async () => {
      if (!await box.evaluate(n => n.open)) await p.click("#prompt-summary");
      await list.first().waitFor();
    };
    const clear = () => p.waitForFunction(() => {
      const box = document.getElementById("review-prompts"), list = document.getElementById("prompt-list");
      return box.hidden && !box.open && !list.childElementCount && !list.textContent.trim() &&
        !document.getElementById("prompt-summary").textContent.trim() && document.getElementById("context-return").hidden;
    });
    const read = async () => list.evaluateAll(nodes => nodes.map(n => ({phase:n.dataset.phase, text:n.innerText,
      jumps:n.querySelectorAll("button.prompt-jump:enabled:not([hidden])").length})));
    if (!await p.isVisible("#open-review")) await p.click("#toggle-room-details");
    await p.click("#open-review");
    await p.locator("#hand-review[open]").waitFor();
    await p.selectOption("#review-choice",{label:"第 1 手"});
    const visible = ai.publicTimeline();
    const lines = await p.locator("#review-chat li").allTextContents();
    check(name + " 全桌对话逐行对应六条原话和同文引用，不夹私有进度", lines.length === visible.length &&
      visible.every((event,j) => {
        const seq = event.payload.question_sequence;
        const line = visible.findIndex(e => e.sequence === seq);
        return lines[j].includes(event.payload.text) && !/已被替换|未公开回复|等待评估|评估中/.test(lines[j]) &&
          (!seq || line >= 0 && line < j && lines[j].includes("回应第 " + (line+1) + " 条「看局势」"));
      }));
    await expand();
    const items = await read();
    evidence.phases = items.map(item => item.phase);
    const summary = await p.innerText("#prompt-summary");
    check(name + " 摘要按本人有效条数分组", summary === (i === actor
      ? "我的提问 3 条 · 已回复 1 · 已替换 1 · 未公开回复 1" : "我的提问 1 条 · 已回复 1"));
    check(name + " 个人复盘只列自己的问题，未回答不虚构引用或原因", items.length === expected.length &&
      expected.every(([id,phase,label]) => items.some(item => item.phase === phase && item.text.includes(prompts.get(id).text) &&
        item.text.includes(label) && item.text.includes(reply) === (phase === "answered") &&
        item.jumps === Number(phase === "answered") && !/超时|失败|主动沉默|拒绝/.test(item.text))));
    const answered = items.find(item => item.phase === "answered").text;
    const at = ai.viewerTimeline(ids[i]).timeline.find(e => e.sequence === own.sequence).payload.question_started_at;
    const duration = ms => ms >= 1000 ? (ms/1000) + " 秒" : ms + " 毫秒";
    check(name + " 复盘分开显示排队与处理时间，只出现在本人已回复的问题里",
      answered.includes("排队 " + duration(at-question(i,"read").at) + " · 助手处理 " + duration(own.at-at)) &&
      items.filter(item => item.text.includes("助手处理")).length === 1 && lines.every(line => !line.includes("助手处理")));
    evidence.opening = game === "holdem" ? "翻牌前" : "第 1 轮";
    evidence.follow = answered.includes("回复后 · 第 1 步");
    check(name + " 提问与回复同在开局，仅实际弃牌人看到自己的下一步",
      answered.includes("提问到回复 · " + evidence.opening + "，牌局未变") &&
      evidence.follow === (i === actor) && answered.includes("弃牌") === (i === actor));
    if (i === actor) {
      await box.evaluate(node => node.scrollIntoView({block:"center"}));
      await shot("review");
    }
    check(name + " 个人问题没有横向溢出", await box.evaluate(el =>
      [el,el.closest("dialog"),...el.querySelectorAll("li,button")].every(n => n.scrollWidth <= n.clientWidth+1)));

    const jump = box.locator('li[data-phase="answered"] button.prompt-jump');
    await jump.press("Enter");
    await p.locator("#review-context[open] #context-return").waitFor();
    const position = await p.innerText("#context-position");
    evidence.position = position;
    check(name + " 同文同答定位本席公开回复", position === (answers().findIndex(e => e.sequence === own.sequence)+1) + " / 2" &&
      await p.innerText("#context-speaker") === (i+1) + " 席 · 我的搭档" && await p.innerText("#context-quote") === reply);
    await p.click("#context-return");
    await p.waitForFunction(() => document.activeElement?.matches('#prompt-list > li[data-phase="answered"] button.prompt-jump'));
    evidence.returned = true;
    await p.click("#review-back");
    await clear();
    check(name + " 回到开局不提前展示个人结果", (await p.innerText("#review-board")).includes("第 0 / 1 步"));
    await p.click("#review-next");
    await expand();
    check(name + " 结算步恢复同一组问答", same(await read(), items));
    await p.click("#review-questions");
    const pair = await p.locator("#review-chat li").allTextContents();
    check(name + " 旧问答筛选仍只返回已公开的一组", pair.length === 2 &&
      pair[0] === "你\n" + prompts.get("read").text && pair[1].endsWith("\n" + reply));
    await p.click("#review-questions");
    check(name + " 退出筛选恢复全桌原顺序", same(lines, await p.locator("#review-chat li").allTextContents()));
    evidence.shared = await publicReview(p, i, final);
    await p.click("#review-close");
    await clear();
    check(name + " 关闭后清空个人区和复盘正文，桌边草稿仍在", !await p.textContent("#review-chat") &&
      await p.inputValue("#say-text") === draft && !await p.isVisible(button));
  }

  async function play(authority, readUsage) {
    ai = authority;
    usage = readUsage;
    row.phase = "flow-ready";
    await both(p => hand(p,1,"active"));
    const views = await both(snapshot);
    actor = views.findIndex(v => v.canAct);
    initial = views[actor];
    const other = 1 - actor, p = pages[actor], peer = pages[other];
    row.actor = actor + 1;
    check("两页同手且仅接受本人提问", actor >= 0 && views.every((v,i) => v.id === initial.id &&
      v.game === game && v.me === ids[i] && usage(i).policy.mode === "on_request" && usage(i).calls === 0));
    initial.revision = await p.evaluate(() => JSON.parse(window.render_game_to_text()).hand.revision);
    await both(guard);
    await p.bringToFront();
    if (await p.getAttribute("#table-shield", "aria-pressed") !== "true") {
      await p.click(".play-options summary");
      await p.click("#table-shield");
      if (await p.isVisible("#table-shield")) await p.click(".play-options summary");
    }
    await both(page => page.fill("#say-text",draft));
    row.phase = "flow-active";
    await both((page,i) => ask(i,"read"));
    await wait(() => seen.size === 2);
    await p.bringToFront();
    const original = await feedback(actor,"read","active",["看局势","评估中"]);
    const foreign = await feedback(other,"read","active",["看局势","评估中"]);
    row.phase = "flow-waiting";
    await ask(actor,"price");
    const replaced = await feedback(actor,"price","waiting",["看局势","算代价","等待评估"]);
    row.phase = "flow-replaced";
    await ask(actor,"banter",true);
    const latest = await feedback(actor,"banter","waiting",["看局势","来点吐槽","等待评估","算代价","已被替换"]);
    const expected = [[],[]];
    expected[actor] = [[original,"active"],[replaced,"replaced"],[latest,"waiting"]];
    expected[other] = [[foreign,"active"]];
    await verifyPrivate("排队替换",expected);
    check("对方也看到四条公开提问，提示中不出现本席等待或替换", await peer.locator("#timeline > .bubble").count() === 4 &&
      !/算代价|来点吐槽|替换|等待评估/.test(await peer.innerText(button)) && seen.size === 2 && !answers().length);
    await shot("waiting");
    await jump(latest,"waiting","banter");

    row.phase = "flow-paired";
    const frames = both(inspectFrame);
    first.resolve();
    row.asked = await frames;
    await wait(() => seen.size === 3 && answers().length === 2 && usage(other).published === 1);
    await feedback(actor,"banter","active",["来点吐槽","评估中"]);
    await peer.locator(button).waitFor({state:"hidden"});
    row.pairs = answers().map(e => [e.payload.question_sequence,e.sequence]);
    check("两席只回应各自首问，被换问题从未送给驱动", ids.every((id,i) => {
      const q = question(i,"read"), t = seen.get(q.event_id);
      return t?.page === i && answers().some(e => e.payload.seat_id === id && e.payload.turn_id === t.turn &&
        e.payload.question_sequence === q.sequence && e.payload.text === reply);
    }) && !seen.has(question(actor,"price").event_id) && seen.has(question(actor,"banter").event_id));

    row.phase = "flow-closed";
    last.resolve();
    await wait(() => usage(actor).silent === 1 && usage(actor).unknown === 0);
    await feedback(actor,"banter","closed",["来点吐槽","未公开回复"]);
    expected[actor] = [[replaced,"replaced"],[latest,"closed"]];
    expected[other] = [];
    await verifyPrivate("未公开回复",expected);
    check("对方配对后不残留提示，没有他席沉默状态", !await peer.isVisible(button) &&
      !await peer.locator("#timeline .question-progress").count() && await peer.locator("#timeline > .bubble").count() === 6);
    await shot("closed");
    await jump(latest,"closed","banter");
    row.phase = "flow-settle";
    await both(async (page,i) => {
      authorize(i,"seat.sit_out_after_hand");
      await page.click("#sitout-toggle");
      await page.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.some(s => s.is_viewer && s.sit_out_after_hand));
    });
    authorize(actor,"hand.act");
    await fold(p,1);
    await both(page => hand(page,1,"complete"));
    await both(page => page.locator(button).waitFor({state:"hidden"}));
    const final = await both(snapshot);
    row.outcomes = ids.map((_,i) => {
      const {calls,published,silent,unknown,discarded} = usage(i);
      return {calls,published,silent,unknown,discarded};
    });
    check("结算后收起提示，双页各有六条消息，保留草稿和 400 筹码", final.every(v => v.id === initial.id &&
      v.seats.reduce((sum,s) => sum + s.chips,0) === 400 && same(v.seats,final[0].seats)) &&
      (await both(async page => await page.inputValue("#say-text") === draft &&
        await page.locator("#timeline > .bubble").count() === 6)).every(Boolean));
    check("四次提问、两次暂离、一次主动弃牌；三次脚本评估，两条公开、一条沉默，无补发", !allowed.size &&
      commands.length === 7 && commands.filter(c => c.command === "chat.say").length === 4 &&
      commands.filter(c => c.command === "hand.act").length === 1 && ai.publicTimeline().length === 6 && seen.size === 3 &&
      row.outcomes.every((v,i) => v.calls === (i === actor ? 2 : 1) && v.published === 1 &&
        v.silent === (i === actor ? 1 : 0) && !v.unknown && !v.discarded) && !report.errors.length);
    row.phase = "flow-review";
    row.review = [];
    await both((page,i) => reviewPage(page,i,final[i]));
    check("两页匿名回放字节一致，复盘不发命令、不再调用助手", row.review[0].shared.sha256 === row.review[1].shared.sha256 &&
      commands.length === 7 && !report.errors.length && seen.size === 3 && ai.publicTimeline().length === 6 &&
      row.outcomes.every((counts,i) => counts.calls === usage(i).calls));
    row.hands.push(1);
    row.phase = "complete";
  }
  return {play, evaluate, release() { first.resolve(); last.resolve(); }};
}

module.exports = {createFlow};
