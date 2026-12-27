"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { main: runPlayers } = require("./manual-profile-browser-acceptance.cjs");

async function playTwoHands({ a, b, output, machine, check, requests }) {
  const pages = [a, b];
  const evidence = { layouts: [], results: [], screenshots: [] };
  async function shot(page, name) {
    await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
    evidence.screenshots.push(name + ".png");
  }
  async function viewport(page, width, height) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      window.scrollTo({ top: 0, behavior: "instant" });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  }
  async function act(page, type, amount) {
    const button = page.locator('#action-buttons [data-action="' + type + '"]');
    await button.waitFor();
    const before = (await machine(page)).hand;
    await button.click();
    if (amount !== undefined) {
      await page.locator("#raise-amount").fill(String(amount));
      await page.locator("#raise-submit").click();
    }
    await page.waitForFunction(([id, rev]) => {
      const h = JSON.parse(window.render_game_to_text()).hand;
      return h?.hand_id === id && h.revision > rev;
    }, [before.hand_id, before.revision]);
  }
  async function bothAt(street) {
    await Promise.all(pages.map(page => page.waitForFunction(value => {
      const h = JSON.parse(window.render_game_to_text()).hand;
      return h?.street === value && h.status === "active";
    }, street)));
  }
  async function result(reason, handId) {
    const views = await Promise.all(pages.map(async (page, index) => {
      await page.waitForFunction(id => {
        const h = JSON.parse(window.render_game_to_text()).hand;
        return h?.hand_id === id && h.status === "complete" && !document.querySelector("#hand-result").hidden;
      }, handId);
      const view = await machine(page), settlement = view.hand.settlement;
      const title = await page.locator("#result-winners").innerText();
      const net = await page.locator("#result-net").innerText();
      check("结算同时呈现本席净输赢", reason === "showdown" ? /^你(净赢 \+20|净输 -20|本手持平)$/.test(net) : /^你(净赢 \+2|净输 -2)$/.test(net));
      const detail = await page.locator("#result-detail").innerText();
      const wins = new Map();
      for (const pot of settlement.pots) {
        for (const award of pot.awards) wins.set(award.player_id, (wins.get(award.player_id) ?? 0) + award.amount);
      }
      check("双方结算文字与逐人实际派奖一致", settlement.reason === reason && [...wins].every(([id, amount]) => {
        const seat = view.seats.find(s => s.player_id === id);
        const verb = settlement.pots.length === 1 && wins.size > 1 ? " 分得 " : " 赢得 ";
        return title.includes(seat.player_identity.nickname + verb + amount + " 筹码");
      }));
      const highlighted = await page.locator('.seat[data-winner="true"]').evaluateAll(nodes => nodes.map(node => node.dataset.seatId));
      check("每个赢钱席位都有金边和赢家文字", highlighted.length === wins.size && view.seats.every(s =>
        highlighted.includes(s.seat_id) === wins.has(s.player_id)) && await page.locator(".seat .tag.winner").count() === wins.size);
      check("结束时中央显示结算且收回进行中的底池栏", await page.locator("#board-meta").isHidden()
        && await page.locator("#hand-result").isVisible()
        && view.seats.reduce((sum,s) => sum + s.stack, 0) === 400);
      if (reason === "showdown") {
        check("非平分摊牌只突出赢家五张", (wins.size !== 1 || await page.locator('[data-best="winner"]').count() === 5)
          && await page.isHidden("#my-hand-rank"));
        check("摊牌时亮出牌型和底牌", settlement.total_pot === 40 && /高牌|一对|两对|三条|顺子|同花|葫芦|四条/.test(detail)
          && await page.locator(".seat-hole .card-face:not(.back)").count() === 4);
      } else {
        check("弃牌底池 4 与未获跟注的 12 分列，对手底牌仍然保密", [...wins.values()][0] === 4
          && /其他玩家弃牌/.test(detail) && /退回 12 筹码/.test(detail) && !/两对|一对|同花|高牌/.test(detail)
          && await page.locator('.seat[data-viewer="false"] .seat-hole .card-face:not(.back)').count() === 0);
      }
      await viewport(page, 1440, 900);
      await shot(page, (reason === "showdown" ? "showdown-" : "fold-") + (index ? "B" : "A"));
      return { title, detail, net, stacks: view.seats.map(s => s.stack) };
    }));
    check("两个浏览器看到同一份结算", views[0].title === views[1].title && views[0].detail === views[1].detail);
    evidence.results.push({ reason, views });
  }
  async function layout(page, width, height, sizing = false) {
    await viewport(page, width, height);
    const measured = await page.evaluate(() => {
      const rect = node => node.getBoundingClientRect();
      const visible = r => r.top >= -1 && r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1;
      const tray = rect(document.querySelector("#actions"));
      const board = rect(document.querySelector("#board"));
      const hole = rect(document.querySelector('.seat[data-viewer="true"] .seat-hole'));
      const buttons = [...document.querySelectorAll("#action-buttons button")];
      const hit = node => {
        const r = rect(node);
        return visible(r) && node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      };
      const speech = [...document.querySelectorAll('.seat-bubble[data-hidden="false"] .seat-bubble-text')];
      const speechVisible = speech.length > 0 && speech.every(node => {
        const range = document.createRange(); range.selectNodeContents(node);
        const list = rect(node.closest(".seat-speech"));
        return [...range.getClientRects()].every(r => visible(r) && r.top >= list.top - 1
          && r.bottom <= Math.min(list.bottom, tray.top) + 1);
      });
      return { width: innerWidth, height: innerHeight, trayTop: tray.top, boardBottom: board.bottom, holeBottom: hole.bottom,
        cardsVisible: visible(board) && visible(hole) && Math.max(hole.bottom, board.bottom) <= tray.top + 1,
        actionsVisible: buttons.length > 1 && buttons.every(hit), speechVisible, noOverflow: document.documentElement.scrollWidth <= innerWidth,
        sizing: !document.querySelector("#raise-row").hidden, confirmVisible: hit(document.querySelector("#raise-submit")) };
    });
    evidence.layouts.push(measured);
    const name = "flop-" + width + (sizing ? "-sizing" : "");
    await shot(page, name);
    check(name + "底牌、公共牌和全部行动按钮同屏且可点击", measured.cardsVisible && measured.actionsVisible && measured.noOverflow);
    check(name + "桌边发言每行完整可见", measured.speechVisible);
    check(name + "金额编辑器仅在玩家展开后可见", measured.sizing === sizing && (!sizing || measured.confirmVisible));
  }
  await bothAt("preflop");
  const firstId = (await machine(a)).hand.hand_id;
  const first = (await machine(a)).action_panel.is_actor ? a : b, big = first === a ? b : a;
  await act(first, "raise", 8);
  await act(big, "call");
  await bothAt("flop");
  for (const page of pages) check("实战翻牌展示本人牌型和五张牌", (await page.innerText("#my-hand-rank")).includes("我的牌型")
    && await page.locator('[data-best="personal"]').count() === 5);
  const latest = "你的下注倒是爽快。我想看看你是真有牌，还是打算靠气势把底池端走。先把筹码推过来再说。";
  await b.locator("#say-text").fill(latest); await b.locator("#say-submit").click();
  for (const page of pages) {
    const text = page.locator(".seat-bubble-text").filter({ hasText: latest });
    await text.waitFor();
    const bubble = text.locator("..");
    check("新发言完整显示，旧对话在公共记录里", await bubble.locator("..").locator(".seat-bubble").count() === 1
      && await text.evaluate(node => {
        const range = document.createRange(); range.selectNodeContents(node);
        const list = node.closest(".seat-speech").getBoundingClientRect();
        return [...range.getClientRects()].every(r => r.top >= list.top - 1 && r.bottom <= list.bottom + 1);
      }) && await page.locator("#timeline .bubble-text").count() > 2);
  }
  await big.emulateMedia({ colorScheme: "dark" });
  check("同步同一画面时公共牌和最新发言保持原节点", await b.evaluate(async () => {
    const card = document.querySelector("#board .card-face");
    const message = document.querySelector('.seat[data-viewer="true"] .seat-bubble');
    await window.advanceTime();
    return card?.isConnected && message?.isConnected &&
      card === document.querySelector("#board .card-face") &&
      message === document.querySelector('.seat[data-viewer="true"] .seat-bubble');
  }));
  await layout(big, 1280, 720);
  await layout(big, 390, 844);
  const roomButton = big.locator("#toggle-room-details");
  await roomButton.click();
  check("手机对局中可展开房间状态与离桌入口", await big.locator("#table-room-details").isVisible()
    && await big.locator("#leave-btn").isVisible() && await big.locator("#room-occupancy").innerText() === "2 / 4");
  await roomButton.click();
  const bets = () => requests.filter(r => r.path === "/api/action").length;
  const before = bets();
  await big.locator('#action-buttons [data-action="bet"]').click();
  await layout(big, 390, 844, true);
  await big.locator("#raise-amount").fill("12"); await big.evaluate(() => window.advanceTime());
  check("同次行动刷新保留金额，展开并未提交", await big.locator("#raise-amount").inputValue() === "12" && before === bets());
  await big.locator("#raise-submit").click();
  await act(first, "call");
  await viewport(big, 1440, 900);
  await bothAt("turn"); await act(big, "check"); await act(first, "check");
  await bothAt("river");
  await act(big, "check"); await act(first, "check");
  await result("showdown", firstId);
  await Promise.all(pages.map(page => page.waitForFunction(old => {
    const h = JSON.parse(window.render_game_to_text()).hand;
    return h?.hand_id !== old && h?.street === "preflop" && h.status === "active";
  }, firstId)));
  for (const page of pages) check("自动开始下一手时清除上一手的获奖提示", await page.locator("#hand-result").isHidden()
    && await page.locator("#board-meta").isVisible() && await page.locator(".tag.winner").count() === 0);
  const secondId = (await machine(a)).hand.hand_id;
  const next = (await machine(a)).action_panel.is_actor ? a : b, other = next === a ? b : a;
  await act(next, "call"); await act(other, "check"); await bothAt("flop");
  await a.locator("#sitout-toggle").click();
  await act(other, "bet", 12); await act(next, "fold");
  await result("all_others_folded", secondId);
  const menu = a.locator('.seat[data-viewer="false"] .seat-chat-menu');
  await menu.locator("summary").click(); await a.evaluate(() => window.advanceTime());
  check("刷新后发言菜单仍展开", await menu.evaluate(node => node.open));
  const row = await a.locator("#timeline .bubble").filter({ hasText: latest }).evaluate(node => ({
    seat:node.dataset.seatId, index:[...node.parentElement.children].indexOf(node),
  }));
  await menu.locator('[data-hide-target="player"]').click();
  // Hidden speech is removed from this viewer's DOM. Identify its placeholder
  // by the same timeline position, seat and speaker, never by the redacted text.
  const hidden = a.locator("#timeline .bubble").nth(row.index);
  await hidden.locator('.bubble-who').filter({hasText:"已隐藏"}).waitFor();
  check("本人只剩同席占位，原文不在节点中，对手仍可见", await hidden.getAttribute("data-hidden")==="true"
    && await hidden.getAttribute("data-seat-id")===row.seat && await hidden.getAttribute("data-speaker")==="PLAYER"
    && await hidden.locator(".bubble-text").count()===0 && !(await a.textContent("#timeline")).includes(latest)
    && await b.locator("#timeline .bubble-text").filter({ hasText: latest }).isVisible());
  await menu.locator('[data-hide-target="player"]').click();
  await a.locator("#timeline .bubble-text").filter({ hasText: latest }).waitFor();
  await menu.locator("summary").click();
  await a.locator("#open-review").click();
  check("复盘保留两手并独立分组", await a.locator("#review-choice option").count() === 2
    && !(await a.locator("#review-chat").innerText()).includes(latest));
  const matchup = a.locator("#review-decider .rank-match");
  check("弃牌结束不显示任何对比点数", await a.isHidden("#review-decider") && !await matchup.count());
  await a.locator("#review-choice").selectOption(firstId);
  check("只在已摊牌的复盘解释公开结果", (await a.innerText("#review-decider")).includes("摊牌看点"));
  await matchup.locator("summary").click();
  const firstVerdict = await matchup.innerText();
  check("摊牌逐席比较五张成牌，不出现账号、昵称、花色和聊天", await matchup.locator(".match-row").count() === 2 &&
    await matchup.locator(".match-faces b").count() === 10 && !/profile_|[♠♣♥♦]/.test(firstVerdict) &&
    firstVerdict.includes("你") && !firstVerdict.includes(latest));
  await a.evaluate(() => window.advanceTime());
  check("重复刷新不会折叠摊牌解释", await matchup.evaluate(node=>node.open));
  await matchup.screenshot({path:path.join(output,"review-ranks.png")});
  evidence.screenshots.push("review-ranks.png");
  const saved = a.viewportSize();
  await viewport(a,320,568);
  check("窄屏成牌点数左右均完整", await matchup.evaluate(root =>
    [root,...root.querySelectorAll(".match-row,.match-faces,.match-faces b")].every(node=>{
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.left >= -1 && box.right <= innerWidth+1 && node.scrollWidth <= node.clientWidth+1;
    })));
  await matchup.screenshot({path:path.join(output,"review-ranks-320.png")});
  evidence.screenshots.push("review-ranks-320.png");
  await viewport(a,saved.width,saved.height);
  await a.click("#review-close");
  await a.waitForFunction(()=>!document.getElementById("review-decider").textContent);
  check("关闭即清除点数节点", !await matchup.count());
  await a.click("#open-review");
  await a.locator("#review-choice").selectOption(firstId);
  await matchup.locator("summary").click();
  check("重开只还原本桌原手，摘要不夹带牌力对比", (await matchup.innerText())===firstVerdict &&
    !(await a.locator("#review-receipt").inputValue()).includes("摊牌看点"));
  check("首手可复查公开对话与加注", (await a.locator("#review-chat").innerText()).includes(latest)
    && (await a.locator("#review-actions").innerText()).includes("加注"));
  const steps = await a.locator("#review-actions li").count();
  await a.locator("#review-back").click();
  check("回看前一步隐藏摊牌结论", await a.isHidden("#review-decider") && !(await a.textContent("#review-decider")));
  check("回退一步后对比已从页面清除", !await matchup.count());
  check("逐步复看上一动作", await a.locator("#review-actions li").count() === steps - 1);
  await a.locator("#review-next").click();
  await a.getByRole("button", {name:"有点重复"}).click();
  check("只把选中的反馈写成待编辑文字", (await a.locator("#review-note").inputValue()).includes("别重复")
    && !(await a.locator("#review-note").inputValue()).includes(latest));
  await shot(a, "review");
  await a.locator("#review-note").fill("本地复盘草稿，只记经验。");
  await a.locator("#review-draft").click();
  await a.locator("#ai-modules-panel").waitFor({ timeout: 5000 });
  const note = a.locator("#ai-module-list fieldset").last();
  check("主动添加为德扑成长草稿，未覆盖原编辑", await note.locator('[data-field="kind"]').inputValue() === "growth_note"
    && await note.locator('[data-field="scope"]').inputValue() === "holdem"
    && await note.locator('[data-field="text"]').inputValue() === "本地复盘草稿，只记经验。"
    && await a.locator("#ai-profile-persona").inputValue() === "SYNTHETIC_UNSAVED_THREE");
  const exchange = a.locator("#module-exchange");
  await exchange.locator("summary").click();
  await exchange.getByRole("button", { name:"预览模板" }).click();
  const add = exchange.getByRole("button", { name:"加入停用草稿" });
  check("导入前必须选择作用域", await add.isDisabled());
  await exchange.getByLabel("确认导入范围").selectOption("zhajinhua");
  await add.click();
  const imported = a.locator("#ai-module-list fieldset").last();
  check("第二游戏模板加入停用草稿，没有自动保存", await imported.locator('[data-field="scope"]').inputValue() === "zhajinhua"
    && !await imported.locator('[data-field="enabled"]').isChecked()
    && (await a.locator("#ai-saved-version").innerText()).includes("第 2 版"));
  await a.locator("#nav-settings").click();
  if (!await a.locator("#agent-check").isVisible()) await a.locator("#agent-advanced > summary").click();
  await a.locator("#agent-check").click();
  await a.waitForFunction(() => !document.getElementById("agent-check").disabled
    && document.querySelector("#ai-usage").textContent.includes("已公开"));
  const usage = a.locator("#ai-usage");
  check("已授权助手显示本场调用统计，包含发言和跳过", /整场 \d+\/30 次.*已公开 [1-9].*跳过/.test(await usage.innerText()));
  await usage.locator("select").selectOption("eco");
  await usage.locator("input").first().fill("1");
  await usage.getByRole("button", {name:"保存下次接入预算"}).click();
  check("更改偏好不改写当前席位限额", (await usage.innerText()).includes("/3 次"));
  await a.locator("#nav-game").click();
  await a.locator(".play-options summary").click();
  await a.locator("#table-focus").click();
  check("专注模式收起平台导航", await a.locator(".workspace-nav").isHidden());
  await a.keyboard.press("Escape");
  check("退出专注模式不影响牌桌", await a.locator(".workspace-nav").isVisible() && await a.locator("#open-review").isVisible());
  await a.click("#nav-studio");
  await a.click("#ai-global-tab");
  const lab = a.locator("#profile-lab");
  const reads = () => requests.filter(r => r.agent && r.path === "/v1/profile/read").length;
  const beforeRead = reads();
  const beforeCompare = requests.length;
  await lab.locator("summary").click();
  await a.selectOption("#lab-version", "1");
  check("切换历史版本不预取档案", reads() === beforeRead && await a.isVisible("#lab-load"));
  await a.click("#lab-load");
  await a.waitForFunction(() => !document.querySelector("#lab-apply").disabled);
  check("读取一版只增加一次按需请求，不替换草稿", reads() === beforeRead + 1 &&
    await a.inputValue("#ai-profile-persona") === "SYNTHETIC_UNSAVED_THREE");
  await a.selectOption("#lab-target", "saved");
  await a.selectOption("#lab-game", "holdem");
  const holdem = await lab.innerText();
  check("历史版和当前版的实际人格可对比", holdem.includes("SYNTHETIC_PERSONA_ONE") && holdem.includes("SYNTHETIC_PERSONA_TWO"));
  await a.selectOption("#lab-game", "zhajinhua");
  check("第二游戏预演切换到对应规则", (await lab.innerText()).includes("炸金花") && holdem !== await lab.innerText());
  await a.selectOption("#lab-game", "holdem");
  await a.locator("#lab-version").scrollIntoViewIfNeeded();
  await shot(a, "studio-compare");
  await viewport(a, 390, 844);
  await a.locator("#lab-version").scrollIntoViewIfNeeded();
  await shot(a, "studio-compare-narrow");
  check("窄屏对比无横向溢出", await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  let prompted = 0;
  await a.click("#lab-apply");
  if (await a.isVisible("#local-choice")) prompted++;
  await a.click("#local-cancel");
  check("取消载入保留修改", prompted === 1 && await a.inputValue("#ai-profile-persona") === "SYNTHETIC_UNSAVED_THREE");
  await a.click("#lab-apply");
  if (await a.isVisible("#local-choice")) prompted++;
  await a.click("#local-accept");
  check("载入仅更新草稿，未新增档案，当前席位仍为第2版", prompted === 2 &&
    await a.inputValue("#ai-profile-persona") === "SYNTHETIC_PERSONA_ONE" &&
    (await machine(a)).ai_studio.saved_revision === 2 && (await machine(a)).ai_studio.seat_profile_revision === 2 &&
    requests.slice(beforeCompare).every(r => !r.agent || !/\/profile\/(save|restore)$/.test(r.path)));
  await a.click("#ai-profile-read");
  await a.waitForFunction(() => document.querySelector("#ai-studio-status").textContent.includes("保留当前草稿"));
  check("重读当前档案不会覆盖回填的旧版", await a.inputValue("#ai-profile-persona") === "SYNTHETIC_PERSONA_ONE");
  await a.locator("#ai-archive .studio-history summary").click();
  await a.click("#ai-profile-restore");
  if (await a.isVisible("#local-choice")) prompted++;
  await a.click("#local-cancel");
  check("取消恢复不会写入新版", prompted === 3 && requests.slice(beforeCompare).every(r => !r.agent || !r.path.endsWith("/restore")));
  await viewport(a, 1440, 900);
  return evidence;
}

if (require.main === module) {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-play-feedback-"));
  console.log(output);
  runPlayers(output, undefined, { onReady: playTwoHands }).catch(error => { console.error(error); process.exitCode = 1; });
}
