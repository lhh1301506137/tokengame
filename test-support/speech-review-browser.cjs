"use strict";

const path = require("node:path");

// 仅接收 --basis-change 的合成两席。依据真实公开顺序与开手席次核对，
// 不假定两个驱动会按座位顺序结束，也不用页面自己的摘要充当预期结果。
async function verifySpeechReview({ pages, game, dir, check, ids, firstReview, secondReview, events }) {
  const first = events.filter(e => e.payload.hand_index === 1).map(e => e.payload);
  const raise = game === "holdem" ? "加注" : "加一档";
  const [move, fold] = firstReview.actions;
  check("首手权威记录仅有加注与弃牌，两席各发言一次",
    firstReview.hand_index === 1 && firstReview.actions.length === 2 &&
    // 炸金花页面提交 raise_stake，权威的 PLAYER_ACTION 统一记录 raise。
    move.action === "raise" && fold.action === "fold" &&
    first.length === 2 && ids.every(id => first.some(m => m.seat_id === id)));

  await Promise.all(pages.map(async (page, i) => {
    const verify = (label, ok) => check("页面 " + (i + 1) + " · " + label, ok);
    if (i) await page.setViewportSize({width:320, height:720});
    if (!await page.isVisible("#open-review")) await page.click("#toggle-room-details");
    await page.click("#open-review");
    const pick = n => page.selectOption("#review-choice", {label:"第 " + n + " 手"});
    const panel = page.locator("#review-context");
    const rehearse = panel.locator("#context-rehearse");
    const expand = async () => {
      if (!await panel.evaluate(node => node.open)) await panel.locator("summary").click();
      await page.locator("#context-quote").waitFor({state:"visible"});
    };
    const frame = () => panel.evaluate(box => {
      const fields = ["speaker", "quote", "start", "post", "between", "position", "follow"];
      return Object.fromEntries(fields.map(key => [key, box.querySelector("#context-" + key).textContent.trim()]));
    });
    const cleared = async () => await panel.evaluate(box => box.hidden && !box.open) &&
      Object.values(await frame()).every(value => value === "");
    async function inspect(message, position) {
      const speaker = firstReview.seats.find(seat => seat.seat_id === message.seat_id);
      const f = await frame();
      verify("定位原席和原话 " + position, f.position === position && f.quote === message.text &&
        f.speaker.startsWith(speaker.seat + " 席"));
      verify("开局评估到公开时只发生加注 " + position,
        f.start.includes("开局") && !f.start.includes(raise) && f.post.includes("第 1 步") &&
        f.post.includes(raise) && f.between.includes(raise) && !/弃牌/.test(f.start + f.post + f.between));
      if (game === "holdem") verify("加注目标与实付一致 " + position,
        move.to === 8 && move.paid === 7 && f.between.includes("加注到 8（补 7）"));
      verify("后续弃牌只归行动席 " + position, f.follow.includes("弃牌") === (speaker.seat === fold.seat));
      verify("仅本人发言后的实际决定可预演 " + position,
        await rehearse.isVisible() === (message.seat_id === ids[i] && speaker.seat === fold.seat));
    }

    await pick(1);
    const prompts = page.locator("#review-prompts");
    const ownAnswer = prompts.locator('[data-phase="answered"]');
    const trial = ownAnswer.locator(".prompt-rehearse");
    const revisit = async (hand, step) => {
      const size = page.viewportSize();
      await page.setViewportSize({width:i ? 1280 : 1440, height:i ? 800 : 900});
      const lab = page.locator("#profile-lab .lab-hand");
      const memo = "本人的第 " + hand.hand_index + " 手临时想法";
      await page.fill("#review-note", memo);
      verify("等回复时的主动决定能独立试调 " + hand.hand_index, await trial.isVisible() &&
        (await trial.innerText()).includes("第 " + step + " 步前"));
      await prompts.screenshot({path:path.join(dir,game + "-waiting-" + hand.hand_index + ".png"),animations:"disabled"});
      await trial.click();
      await lab.waitFor({state:"visible"});
      const caption = await lab.locator(".lab-situation").innerText();
      const seat = hand.seats.find(s => s.seat_id === ids[i]);
      const posted = hand.opening.posted;
      const stack = seat.start - posted.find(p => p.seat === seat.seat).paid;
      const paid = [...posted,...hand.actions.slice(0,step-1)].reduce((total,a)=>total+(a.paid||0),0);
      verify("等待期间预演的投入和余筹止于行动前 " + hand.hand_index,
        (await lab.locator("#lab-hand-title").innerText()).includes("第 " + hand.hand_index + " 手 · 第 " + step + " 步前") &&
        caption.includes("还没回复") && caption.includes("已投入合计 " + paid + " · 我还剩 " + stack) &&
        !caption.includes(raise) && !caption.includes("弃牌") && !caption.includes("第 2 轮") &&
        await lab.locator(".lab-board span").count() === 0 && await lab.locator("#lab-next").isHidden());
      verify("等待期间的预演没有带入公开问答和笔记 " + hand.hand_index,
        ![memo,...events.map(e=>e.payload.text)].some(text => caption.includes(text)));
      await lab.screenshot({path:path.join(dir,game + "-before-" + hand.hand_index + ".png"),animations:"disabled"});
      await page.getByRole("button",{name:"返回这条提问",exact:true}).click();
      await trial.waitFor({state:"visible"});
      verify("试调后原手、原问题、草稿和焦点都恢复 " + hand.hand_index,
        await trial.evaluate(n=>n===document.activeElement) && await page.inputValue("#review-choice") === hand.hand_id &&
        await page.inputValue("#review-note") === memo);
      await page.setViewportSize(size);
    };
    const reveal = async () => {
      if (!await prompts.evaluate(n => n.open)) await prompts.locator("summary").click();
      return ownAnswer.innerText();
    };
    const text = await reveal();
    const seat = firstReview.seats.find(s => s.seat_id === ids[i]).seat;
    verify("旧手仍能核对开局提问、评估中加注与回复后本席弃牌", await ownAnswer.count() === 1 &&
      text.includes(first.find(m => m.seat_id === ids[i]).text) && text.includes("提问时") &&
      text.includes("评估期间 · 第 1 步") && text.includes(raise) && !text.includes("排队期间") &&
      text.includes("你 · " + raise) === (move.seat === seat) &&
      text.includes("回复后 · 第 2 步 · 你 · 弃牌") === (fold.seat === seat));
    if (!i) await prompts.screenshot({path:path.join(dir, game + "-prompt-raise.png"), animations:"disabled"});
    if (move.seat === seat) await revisit(firstReview,1);
    else verify("加注者的行动不给另一席提供试调入口", await trial.count()===0);
    await prompts.locator("summary").click();
    await expand();
    await inspect(first[0], "1 / 2");
    await page.click("#context-next");
    await inspect(first[1], "2 / 2");
    await page.click("#context-prev");
    verify("返回首条时还原原话", (await frame()).quote === first[0].text);
    await panel.evaluate(node => node.scrollIntoView({block:"center"}));
    verify("可见对照无横向溢出", await panel.evaluate(box =>
      [box.closest("dialog"), box, ...box.querySelectorAll("*")].every(node =>
        !node.clientWidth || node.scrollWidth <= node.clientWidth + 1)));
    await panel.screenshot({path:path.join(dir, game + "-context-" + i + ".png"), animations:"disabled"});

    await page.click("#review-questions");
    await expand();
    await inspect(first.find(m => m.seat_id === ids[i]), "1 / 1");
    await page.click("#review-questions");
    await expand();
    verify("退出本席筛选恢复两条", (await frame()).position.endsWith(" / 2"));
    const foldedId = firstReview.seats.find(s => s.seat === fold.seat).seat_id;
    const folded = first.find(m => m.seat_id === foldedId);
    if ((await frame()).quote !== folded.text) {
      await page.click(folded === first[0] ? "#context-prev" : "#context-next");
    }
    verify("回退前能看到本席随后弃牌", (await frame()).follow.includes("弃牌"));
    await page.click("#review-back");
    const afterRaise = await frame();
    verify("回到加注步能看发言，后续弃牌尚未出现", await page.isVisible("#context-quote") &&
      afterRaise.quote === folded.text && afterRaise.post.includes(raise) &&
      !Object.values(afterRaise).some(value => value.includes("弃牌")));
    verify("回退到本席尚未行动时不预告决定", await rehearse.isHidden());
    await page.click("#review-back");
    verify("回到开局无已发言，字段全部清空", await cleared());
    await page.click("#review-next");
    await expand();
    verify("再到加注步恢复两条", (await frame()).position.endsWith(" / 2"));
    await pick(2);
    const panelText = await panel.textContent();
    verify("切换手牌收起旧对照", !await panel.evaluate(node => node.open) &&
      first.every(m => !panelText.includes(m.text)));
    await expand();
    const second = events.find(e => e.payload.hand_index === 2).payload;
    const switched = await frame();
    verify("只展示第二手的权威原话", switched.position === "1 / 1" && switched.quote === second.text);
    const street = game === "holdem" ? "翻牌" : "第 2 轮";
    if (second.seat_id === ids[i]) {
      const details = await reveal();
      verify("跨街只陈述评估中发生的跟注和发牌，不把后续行动算到回答前",
        details.includes("评估期间 · 共 3 步") && details.includes("第 3 步 · " + street) &&
        details.includes("公开时 · " + street) && !details.includes("牌局未变") &&
        !details.split("公开时")[0].includes("弃牌"));
      await prompts.screenshot({path:path.join(dir, game + "-prompt-cross.png"), animations:"disabled"});
      const chair = secondReview.seats.find(s => s.seat_id === ids[i]).seat;
      const step = secondReview.actions.slice(0,2).findIndex(event => event.seat === chair) + 1;
      await revisit(secondReview,step);
      await prompts.locator("summary").click();
    } else {
      verify("他席独自提问时不显示个人提问区", await prompts.isHidden() &&
        await page.locator("#prompt-list li").count() === 0);
    }
    verify("跨街评估只在发言时展示新阶段", switched.start.includes("开局") &&
      switched.post.includes("第 3 步") && switched.post.includes(street) &&
      !/弃牌|[♠♣♥♦]|第 2 轮/.test(switched.start) && switched.between.includes("跟注") &&
      !switched.between.includes("弃牌"));
    if (game === "holdem") {
      const symbols = {s:"♠",c:"♣",d:"♦",h:"♥"};
      const cards = secondReview.actions[2].board.map(c=>(c[0]==="T"?"10":c[0])+symbols[c[1]]);
      verify("公开时恰好显示这手翻出的三张牌",cards.length===3 && cards.every(c=>switched.post.includes(c)) &&
        switched.post.match(/[♠♣♥♦]/g)?.length===3);
    } else verify("轮次变化不显示暗牌",!/[♠♣♥♦]/.test(switched.post));
    await panel.screenshot({path:path.join(dir, game + "-cross-" + i + ".png"), animations:"disabled"});
    await page.click("#review-back");
    await page.click("#review-back");
    verify("回到发街之前不显示此后的回复",await cleared());
    await page.click("#review-close");
    await page.waitForFunction(() => document.getElementById("review-chat").childElementCount === 0);
    verify("关闭复盘清空原话和局势", await cleared());

    // 只让实际执行弃牌的玩家打开预演，不假定首手庄位或两条发言的先后。
    if (ids[i] !== foldedId) return;
    const noLibrary = () => page.evaluate(() =>
      !Object.keys(localStorage).some(key => key.startsWith("tokengold.hand-library.v1.")));
    verify("未启用本机牌谱", await noLibrary());
    if (!await page.isVisible("#open-review")) await page.click("#toggle-room-details");
    await page.click("#open-review");
    await pick(1);
    await page.click("#review-questions");
    await expand();
    const note = "本手草稿只在复盘中可见";
    await page.fill("#review-note", note);
    const before = await frame();
    verify("重开后仍能定位本人发言", before.quote === folded.text && before.position === "1 / 1");
    await panel.screenshot({path:path.join(dir,game + "-to-studio.png"),animations:"disabled"});
    let profileWrites = 0;
    const watchProfile = request => {
      if (request.method() === "POST" &&
          ["/v1/profile/save","/v1/profile/restore"].includes(new URL(request.url()).pathname)) profileWrites++;
    };
    page.on("request", watchProfile);
    await rehearse.click();
    const lab = page.locator("#profile-lab .lab-simulation");
    const hand = lab.locator(".lab-hand");
    await hand.waitFor({state:"visible"});
    const focused = id => page.evaluate(key => document.activeElement.id === key, id);
    verify("从本桌进入正确游戏的第 1 手第 2 步前",
      await page.isHidden("#hand-review") && await focused("lab-hand-title") &&
      await page.inputValue("#lab-game") === game &&
      (await hand.locator("#lab-hand-title").innerText()).includes("第 1 手 · 第 2 步前") &&
      await hand.locator("#lab-previous").isHidden() && await hand.locator("#lab-next").isHidden());
    const posted = firstReview.opening.posted;
    const paid = posted.find(p => p.seat === fold.seat).paid;
    const stack = firstReview.seats.find(s => s.seat === fold.seat).start - paid;
    const invested = posted.reduce((sum, p) => sum + p.paid, move.paid);
    const situation = await hand.locator(".lab-situation").innerText();
    verify("加注后保留当时本人余筹和全桌实付",
      situation.includes(raise) && situation.includes("已投入合计 " + invested + " · 我还剩 " + stack) &&
      situation.includes(game === "holdem" ? "翻牌前" : "第 1 轮 · 闷牌") &&
      await hand.locator(".lab-board span").count() === 0);
    // 默认未开启计算。只在草稿调节跟注成本，验证价格取自该决定前，不保存。
    const insight = "#ai-" + game + "-insight";
    const style = "#ai-" + game + "-style";
    const undo = page.locator("#lab-undo-trial");
    const summary = page.locator("#lab-trial-summary");
    const title = await hand.locator("#lab-hand-title").innerText();
    const originalStyle = await page.inputValue(style), originalInsight = await page.inputValue(insight);
    verify("试调前两项均为继承，没有可撤回的变化", originalStyle === "" && originalInsight === "" && await undo.isHidden());
    await page.click("#lab-adjust");
    const hint = page.locator("#lab-trial-note");
    verify("首次选择跟注成本前就提示可能启用自然风格", await hint.isVisible() &&
      (await hint.innerText()).includes("自然") && await page.inputValue(insight) === originalInsight);
    await page.selectOption(insight, "price");
    await page.click("#lab-return");
    const cost = game === "holdem" ? "跟注需补 " + (move.to - paid)
      : "跟注需补 " + move.paid + " · 主动比牌需付 " + move.paid * 2;
    verify("调整草稿后仍能按加注后价格预演", await focused("lab-hand-title") &&
      await hand.locator(".lab-situation").innerText() === situation &&
      await lab.locator(".lab-price").last().innerText() === cost);
    const preview = await lab.textContent();
    const pair = lab.locator(".lab-cell");
    verify("未保存过档案也能比较调整前后的计算效果", await pair.count() === 2 &&
      (await pair.first().innerText()).includes("进入预演时的草稿") &&
      (await pair.first().innerText()).includes("不附加跟注成本") &&
      (await pair.last().innerText()).includes("编辑区草稿"));
    const gameName = game === "holdem" ? "德州扑克" : "炸金花";
    const trialSummary = await summary.innerText();
    verify("只改计算时明确提示当前游戏和联动的自然风格", await summary.isVisible() &&
      trialSummary.includes(gameName) && trialSummary.includes("自然") &&
      await page.inputValue(style) === originalStyle && await undo.isVisible() && await undo.isEnabled());
    verify("不带入聊天、草稿笔记、结局和身份标识",
      !/弃牌|净额|净赢|春山|松月/.test(preview) && !preview.includes(note) &&
      [...ids, ...first.map(m => m.text)].every(value => !preview.includes(value)));
    verify("预演内容无横向溢出", await lab.evaluate(box =>
      [box, ...box.querySelectorAll(".lab-hand,.lab-situation,.lab-cell,#lab-trial-summary,button")].every(node =>
        !node.clientWidth || node.scrollWidth <= node.clientWidth + 1)));
    await lab.screenshot({path:path.join(dir, game + "-speech-lab-" + i + ".png"), animations:"disabled"});

    // 进入预演后才编辑全局昵称。撤回不能把整份表单替换成先前的快照。
    const nickname = "保留昵称";
    await page.click("#ai-global-tab");
    await page.fill("#ai-profile-name", nickname);
    await page.click("#lab-return");
    const verifyUndo = async label => {
      await undo.click();
      verify(label, await page.inputValue(style) === originalStyle &&
        await page.inputValue(insight) === originalInsight && await page.inputValue("#ai-profile-name") === nickname &&
        await hand.locator("#lab-hand-title").innerText() === title && await page.inputValue("#lab-game") === game &&
        await hand.locator(".lab-situation").innerText() === situation && await pair.count() === 1 &&
        await pair.locator(".lab-price").innerText() === "不附加跟注成本" && await undo.isHidden());
    };
    await verifyUndo("撤回计算后恢复同一步的单栏及原始继承值，保留新写的全局昵称");
    await lab.screenshot({path:path.join(dir, game + "-trial-undone.png"), animations:"disabled"});
    await page.click("#lab-adjust");
    await page.selectOption(style, "quiet");
    await page.selectOption(insight, "price");
    await page.click("#lab-return");
    verify("再调两项时对照包含新风格和报价", await pair.count() === 2 &&
      (await pair.last().innerText()).includes("惜字如金") && await pair.last().locator(".lab-price").innerText() === cost);
    await verifyUndo("再次试调可同时撤回风格和计算，保留其他编辑");
    // 撤回时恢复的是继承关系，随后单独编辑的全局风格不能被旧草稿覆盖。
    await page.click("#lab-adjust");
    await page.selectOption(style, "quiet");
    await page.click("#ai-global-tab");
    await page.selectOption("#ai-global-style", "analyst");
    await page.click("#lab-return");
    verify("撤回前游戏独立风格仍优先于刚改的全局设置",
      (await pair.last().innerText()).includes("惜字如金") && await undo.isVisible());
    await undo.click();
    verify("撤回到继承时实际采用新的全局风格，仍停在原决定",
      await page.inputValue(style) === "" && await page.inputValue("#ai-global-style") === "analyst" &&
      await pair.count() === 2 && (await pair.last().innerText()).includes("数据派") &&
      await hand.locator(".lab-situation").innerText() === situation && await undo.isHidden());
    await lab.screenshot({path:path.join(dir, game + "-trial-inherited.png"), animations:"disabled"});
    await page.click("#lab-adjust");
    await page.selectOption(insight, "price");
    await page.click("#lab-return");
    verify("撤回后可再次调整价格", await pair.count() === 2 &&
      await pair.last().locator(".lab-price").innerText() === cost);
    await page.click("#lab-back-review");
    await rehearse.waitFor({state:"visible"});
    const restored = await frame();
    verify("返回原发言与问答筛选，保留复盘笔记和工作室草稿",
      await focused("context-rehearse") && await page.inputValue("#review-choice") === firstReview.hand_id &&
      await page.getAttribute("#review-questions", "aria-pressed") === "true" &&
      restored.quote === before.quote && restored.follow === before.follow &&
      await page.inputValue("#review-note") === note && await page.inputValue(insight) === "price" &&
      await page.inputValue("#ai-profile-name") === nickname);
    page.off("request", watchProfile);
    verify("试调、撤回及返回复盘期间没有保存或恢复档案", profileWrites === 0);
    verify("往返工作室不创建本机牌谱", await noLibrary());
    await page.click("#review-close");
  }));
}

module.exports = {verifySpeechReview};
