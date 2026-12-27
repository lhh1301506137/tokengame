"use strict";

// Reuse the actual two-player HTTP/profile/runner flow. No real host, model,
// test quota, old listening port, or external service is used by this entry.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { main: runProfileFlow, speech } = require("./manual-profile-browser-acceptance.cjs");
const { bubbleGeometry, clippedBubbleRect } = require("./browser-visible-geometry.cjs");

async function inspectThreeSurfaces({ a, b, agent, beta, output, counts, machine, check, requests }) {
  const evidence = { scope: "Stitch三页真实HTTP与假driver交互；不证明真实宿主或双设备验收",
    screenshots: [], layouts: [], viewports: [] };
  const activity = () => ({ connect: counts.connect, evaluate: counts.evaluate, privateTest: counts.private_test,
    profileWrites: requests.filter(r => /\/v1\/profile\/(save|restore)$/.test(r.path)).length });
  const initialActivity = activity();
  const initial = await machine(a);
  check("两个真实隔离浏览器上下文", a.context() !== b.context());
  check("两席已真实开手且没有要求可选私测", initial.ui.seat_count === 2 && initial.hand !== null
    && counts.private_test === 0 && counts.public >= 2);
  for (const page of [a, b]) {
    await page.locator("#nav-game").click();
    const snapshot = await machine(page);
    check("双方都有同手牌局投影", snapshot.hand?.hand_id === initial.hand.hand_id && snapshot.seats.length === 2);
    check("本人两张手牌可读", await page.locator('#seats .seat[data-viewer="true"] .seat-hole .card-face').count() === 2);
    const blindWagers = await page.locator("#seats .seat").evaluateAll(nodes => Object.fromEntries(
      nodes.map(node => [node.dataset.seatId, node.querySelector(".seat-wager .n")?.textContent])));
    check("盲注显示在对应席位前", snapshot.seats.length === 2 && snapshot.seats.every(seat =>
      seat.committed_this_round > 0 && blindWagers[seat.seat_id] === String(seat.committed_this_round)));
    check("玩家与AI公开气泡都实际渲染", await page.locator('#timeline .bubble[data-speaker="PLAYER"]').count() >= 1
      && await page.locator('#timeline .bubble[data-speaker="SEAT_AI"]').count() >= 2
      && (await page.locator("#timeline").textContent()).includes(speech(2)));
    const playerMessage = page.locator('#timeline .bubble[data-speaker="PLAYER"]')
      .filter({ hasText: "合成玩家消息：看看新助手的气势。" });
    check("玩家聊天本人标记随查看者切换", await playerMessage.count() === 1
      && await playerMessage.getAttribute("data-viewer") === String(page === b));
    check("座位旁有公开AI气泡", await page.locator('#seats .seat-bubble[data-speaker="SEAT_AI"]').count() >= 1);
    check("目标页面身份、正文和框架错误覆盖层", new URL(page.url()).origin === beta.publicOrigin
      && /TokenGold/.test(await page.title()) && (await page.locator("#table-main").innerText()).length > 100
      && await page.locator("vite-error-overlay, nextjs-portal, #webpack-dev-server-client-overlay").count() === 0);
  }

  // B has never opened either configuration surface: verify initial tab state.
  await b.locator("#nav-studio").click();
  check("工作室首次打开默认德扑档案", await b.locator("#ai-holdem-tab").getAttribute("aria-selected") === "true"
    && await b.locator("#ai-holdem-panel").isVisible() && await b.locator("#ai-global-panel").isHidden());
  await b.locator("#nav-settings").click();
  check("设置首次打开默认连接页", await b.locator("#settings-connection-tab").getAttribute("aria-selected") === "true"
    && await b.locator("#connection-panel").isVisible() && await b.locator("#appearance-panel").isHidden());
  await b.locator("#nav-game").click();

  const actor = (await machine(a)).action_panel.is_actor ? a : b;
  const panel = (await machine(actor)).action_panel;
  const sizing = panel.legal_actions.find(action => ["raise", "bet"].includes(action.type));
  check("当前行动席有权威金额范围", !!sizing && Number.isFinite(sizing.min_to) && Number.isFinite(sizing.max_to));
  const slider = actor.locator("#raise-slider"), amount = actor.locator("#raise-amount");
  check("滑杆读取权威金额范围", Number(await slider.getAttribute("min")) === sizing.min_to
    && Number(await slider.getAttribute("max")) === sizing.max_to);
  const actionPosts = () => requests.filter(request => request.path === "/api/action").length;
  const beforeSizing = actionPosts();
  check("首次轮到玩家时金额编辑器收起", await actor.locator("#raise-row").isHidden());
  await actor.locator('#action-buttons [aria-controls="raise-row"]').click();
  await slider.focus(); await slider.press("End");
  check("滑杆实际输入联动金额", Number(await amount.inputValue()) === sizing.max_to);
  const customAmount = Math.min(sizing.min_to + 1, sizing.max_to);
  await amount.fill(String(customAmount));
  check("金额实际输入联动滑杆", Number(await slider.inputValue()) === customAmount);
  await actor.locator("#nav-studio").click(); await actor.locator("#nav-game").click();
  await actor.evaluate(() => window.advanceTime());
  check("同revision轮询及切页保留金额而不下注", (await machine(actor)).action_panel.expected_revision === panel.expected_revision
    && Number(await amount.inputValue()) === customAmount && actionPosts() === beforeSizing);

  await a.locator("#nav-settings").click();
  await a.locator("#settings-connection-tab").click();
  check("载体连接就绪时停在第三步，第四步等待验证", await a.locator(".agent-steps > li").count() === 4
    && await a.locator("#agent-progress").evaluate(node => node.max === 4 && node.value === 3)
    && await a.locator(".agent-steps #agent-step-ai").count() === 1
    && await a.locator("#agent-step-ai").getAttribute("data-state") === "pending"
    && await a.locator("#agent-test-ai").isEnabled());
  if (await a.locator("#model-manual-controls").evaluate(node => node.open)) {
    await a.locator("#model-manual-controls > summary").click();
  }
  check("手动接入可折叠而本席撤销仍可达", await a.locator("#model-connect-seat").isHidden()
    && await a.locator("#model-unbind").isVisible() && await a.locator("#model-unbind").isEnabled());

  await a.locator("#nav-studio").click();
  await a.locator("#ai-global-tab").click();
  const draft = await a.locator("#ai-profile-persona").inputValue();
  await a.locator("#ai-global-tab").press("ArrowRight");
  check("键盘右移切换并聚焦德扑标签", await a.locator("#ai-holdem-tab").getAttribute("aria-selected") === "true"
    && await a.locator("#ai-holdem-tab").evaluate(node => node === document.activeElement));
  await a.locator("#ai-holdem-tab").press("ArrowLeft");
  check("键盘左移返回全局且草稿保留", await a.locator("#ai-global-panel").isVisible()
    && await a.locator("#ai-profile-persona").inputValue() === draft);
  await a.locator("#ai-holdem-tab").click();
  for (const [key, value] of [["name", "独立德扑昵称"], ["avatar", "异"], ["persona", ""]]) {
    const inherit = a.locator(`#ai-inherit-${key}`), field = a.locator(`#ai-holdem-${key}`);
    check(`${key}初始逐字段继承且禁止误改`, await inherit.isChecked() && await field.isDisabled());
    await inherit.uncheck(); await field.fill(value);
    check(`${key}取消继承后可单独编辑`, await field.isEnabled() && await field.inputValue() === value);
    for (const other of ["name", "avatar", "persona"].filter(other => other !== key)) {
      check(`${key}开关不改变${other}继承`, await a.locator(`#ai-inherit-${other}`).isChecked());
    }
    if (key !== "persona") {
      await inherit.check();
      check(`${key}继承时展示全局实效值并隐藏独立草稿`, await a.locator(`#ai-effective-${key}`).isVisible()
        && await a.locator(`#ai-effective-${key}`).textContent() === await a.locator(`#ai-profile-${key}`).inputValue()
        && await field.isHidden() && await field.inputValue() === value);
      await inherit.uncheck();
      check(`${key}再次取消继承恢复原独立草稿`, await field.isVisible() && await field.inputValue() === value
        && await a.locator(`#ai-effective-${key}`).isHidden());
      await inherit.check();
    }
  }
  await a.locator("#ai-global-tab").click();
  check("切标签保留全局未保存草稿", await a.locator("#ai-profile-persona").inputValue() === draft);
  await a.locator("#ai-holdem-tab").click();
  check("空人格覆盖和昵称头像继承分别保留", await a.locator("#ai-holdem-persona").isEnabled()
    && await a.locator("#ai-holdem-persona").inputValue() === ""
    && await a.locator("#ai-inherit-name").isChecked() && await a.locator("#ai-inherit-avatar").isChecked());
  check("切页和编辑没有连接、模型或隐式保存副作用", JSON.stringify(activity()) === JSON.stringify(initialActivity));
  const beforeSave = (await machine(a)).ai_studio;
  await a.locator("#ai-profile-save").click();
  await a.waitForFunction(revision => JSON.parse(window.render_game_to_text()).ai_studio.saved_revision === revision,
    beforeSave.saved_revision + 1);
  const saved = agent.device.readAiProfile();
  check("真实保存保留逐字段null继承和空人格", saved.content.games.holdem.identity.name === null
    && saved.content.games.holdem.identity.avatar === null && saved.content.games.holdem.identity.persona === "");
  check("新保存版不热替换本席采用版", (await machine(a)).ai_studio.seat_profile_revision === beforeSave.seat_profile_revision
    && (await a.locator("#ai-adopted-version").textContent()).includes(`第 ${beforeSave.seat_profile_revision} 版`)
    && counts.private_test === 0);

  async function capture(name, surface, { table = false } = {}) {
    await a.evaluate(() => new Promise(resolve => { window.scrollTo(0, 0); requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    check(`${name}工作面正确且有正文`, (await machine(a)).ui.surface === surface
      && (await a.locator(surface === "game" ? "#table-main" : surface === "studio" ? "#ai-studio-main" : "#config-main").innerText()).length > 100);
    const layout = await a.evaluate(() => ({ width: innerWidth, height: innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      hiddenRendered: [...document.querySelectorAll("[hidden]")].filter(node => node.getClientRects().length > 0).map(node => node.id) }));
    check(`${name}没有横向溢出或隐藏遮罩`, layout.scrollWidth <= layout.width && layout.hiddenRendered.length === 0);
    if (table) {
      const geometry = await a.evaluate(() => {
        const rect = node => { if (!node) return null; const r = node.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
        const refs = { boardArea: rect(document.querySelector(".board-area")),
          actions: rect(document.querySelector("#actions")), pot: rect(document.querySelector(".pot")),
          heroHole: rect(document.querySelector('#seats .seat[data-viewer="true"] .seat-hole')) };
        const pairs = [...document.querySelectorAll("#seats .seat")].map(seat => ({
          position: seat.dataset.position,
          player: rect(seat.querySelector(".seat-pair .seat-player")),
          companion: rect(seat.querySelector(".seat-pair .seat-ai-row")),
        }));
        const bubbles = [...document.querySelectorAll("#seats .seat-bubble")].map(node => {
          const clips = []; let rendered = true;
          for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) rendered = false;
            if (ancestor === node) continue;
            const x = /^(auto|scroll|hidden|clip)$/.test(style.overflowX), y = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
            if (x || y) { const r = rect(ancestor), left = r.x + ancestor.clientLeft, top = r.y + ancestor.clientTop;
              clips.push({ x, y, rect: { x: left, y: top, right: left + ancestor.clientWidth, bottom: top + ancestor.clientHeight } }); }
          }
          return { seatId: node.closest(".seat").dataset.seatId, rect: rect(node), clips, rendered };
        });
        const identities = [...document.querySelectorAll("#seats .seat-name")].map(node => ({ text: node.textContent, rect: rect(node) }));
        return { bubbles, refs, identities, pairs };
      });
      check(`${name}公共牌和行动区几何不是空值`, Object.values(geometry.refs).every(r => r && r.w >= 20 && r.h >= 10));
      const measured = bubbleGeometry(geometry.bubbles, geometry.refs);
      fs.writeFileSync(path.join(output, `${name}-geometry.json`), JSON.stringify({ geometry, measured }, null, 2));
      check(`${name}座位气泡可读且不遮公共牌底池行动区`, measured.bubbleCount > 0 && measured.readable
        && measured.overlapBoard === 0 && measured.overlapPot === 0 && measured.overlapActions === 0);
      const overlaps = (left, right) => left && right && Math.min(left.right, right.right) - Math.max(left.x, right.x) > 1
        && Math.min(left.bottom, right.bottom) - Math.max(left.y, right.y) > 1;
      const visibleBubbles = geometry.bubbles.map(clippedBubbleRect);
      check(`${name}本人底牌与玩家身份不被气泡遮挡`, visibleBubbles.every(rect => !overlaps(rect, geometry.refs.heroHole)
        && geometry.identities.every(identity => !overlaps(rect, identity.rect))));
      check(`${name}实际席位身份可读且互不遮挡`, geometry.identities.length === (await machine(a)).ui.seat_count
        && geometry.identities.every((identity, index, identities) => identity.text.trim().length > 0
          && identity.rect.w >= 20 && identity.rect.h >= 10 && identity.rect.x >= 0 && identity.rect.right <= layout.width
          && identities.slice(index + 1).every(other => !overlaps(identity.rect, other.rect))));
      check(`${name}搭档紧邻对应玩家且各自可见`, geometry.pairs.every(({ player, companion }) => {
        if (!player || !companion || companion.w < 24 || companion.h < 16 || overlaps(player, companion)) return false;
        const dx = Math.max(0, player.x - companion.right, companion.x - player.right);
        const dy = Math.max(0, player.y - companion.bottom, companion.y - player.bottom);
        return dx <= 12 && dy <= 12;
      }));
      if (geometry.pairs.length === 2) {
        const top = geometry.pairs.find(pair => pair.position === "top").player;
        const bottom = geometry.pairs.find(pair => pair.position === "bottom").player;
        check(`${name}单挑双方隔桌相对，公共牌在中间`, top.bottom <= geometry.refs.boardArea.y
          && geometry.refs.boardArea.bottom <= bottom.y && bottom.bottom <= geometry.refs.actions.y);
      }
      layout.bubbles = measured;
    }
    evidence.layouts.push({ name, ...layout });
    const filename = `${name}.png`;
    await a.screenshot({ path: path.join(output, filename), fullPage: true });
    evidence.screenshots.push(filename);
    if (name === "stitch-table-1440") {
      await a.screenshot({ path: path.join(output, "stitch-table-1440-viewport.png") });
      evidence.screenshots.push("stitch-table-1440-viewport.png");
    }
  }
  // 座位气泡十秒后收起，设置、截长图与切换尺寸的耗时不应决定有没有测到气泡。
  // 先按正常入口关掉席位 AI，再在每个尺寸实发一条玩家消息。
  await a.locator("#nav-game").click();
  await a.locator("#ai-toggle").click();
  await a.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.find(seat => seat.is_viewer)?.ai.mode === "OFF");
  for (const preset of [
    { width: 1440, height: 1000, theme: "light", font: "medium" },
    { width: 390, height: 844, theme: "light", font: "medium" },
    { width: 320, height: 720, theme: "dark", font: "large" },
  ]) {
    evidence.viewports.push(preset);
    await a.setViewportSize({ width: preset.width, height: preset.height });
    await a.locator("#nav-settings").click(); await a.locator("#settings-appearance-tab").click();
    await a.selectOption("#appearance-theme", preset.theme); await a.selectOption("#appearance-font-size", preset.font);
    check(`${preset.width}px外观偏好真实生效`, await a.evaluate(p => document.documentElement.dataset.resolvedTheme === p.theme
      && document.documentElement.dataset.fontSize === p.font, preset));
    await a.locator("#settings-connection-tab").click();
    await capture(`stitch-settings-${preset.width}`, "settings");
    await a.locator("#nav-studio").click(); await a.locator("#ai-holdem-tab").click();
    await capture(`stitch-studio-${preset.width}`, "studio");
    if (preset.width === 1440) {
      await a.locator("#ai-global-tab").click(); await capture("stitch-studio-global-1440", "studio");
    }
    await a.locator("#nav-game").click();
    const message = `双人桌 ${preset.width}，看得见我的气泡吗？`;
    await b.locator("#say-text").fill(message); await b.locator("#say-submit").click();
    await a.locator("#seats .seat-bubble-text").filter({ hasText: message }).waitFor();
    await capture(`stitch-table-${preset.width}`, "game", { table: true });
    if (preset.width <= 1080) {
      for (const [button, destination] of [["open-table-chat", "timeline-title"], ["return-to-action", "actions"]]) {
        await a.locator("#" + button).click();
        check(`${preset.width}px ${button}带焦点到可见的目标区`, await a.evaluate(id => {
          const target = document.getElementById(id), r = target.getBoundingClientRect();
          return document.activeElement === target && r.top < innerHeight && r.bottom > 0;
        }, destination));
      }
    }
  }
  check("视觉验收未增加模型评估或可选私测", counts.evaluate === initialActivity.evaluate
    && counts.private_test === initialActivity.privateTest);
  check("三个工作面仍连接原席位", (await machine(a)).hand.hand_id === initial.hand.hand_id
    && (await machine(a)).ui.seat_count === 2);

  // Add two ordinary players to the same room with the AI already off.
  const guestContexts = [], guestPages = [], guestErrors = [], guestAgentRequests = [];
  const beforeGuests = { connect: counts.connect, evaluate: counts.evaluate, test: counts.private_test };
  try {
    await a.locator("#nav-game").click();
    // 两个测试席位按服务端给出的动作走到翻牌，检查码堆归池和实际发出的牌面。
    const first = (await machine(a)).action_panel.is_actor ? a : b;
    const second = first === a ? b : a;
    await first.locator('#action-buttons [data-action="call"]').click();
    await second.locator('#action-buttons [data-action="check"]').click();
    for (const page of [a, b]) {
      await page.waitForFunction(() => JSON.parse(window.render_game_to_text()).hand?.street === "flop");
      const snapshot = await machine(page);
      const cardNames = await page.locator("#board .card-face").allTextContents();
      check("翻牌后的三张公共牌与投影一致", cardNames.length === 3 && snapshot.hand.board.every((code, index) =>
        cardNames[index] === code.slice(0, -1).replace(/^T$/, "10") + ({ c: "♣", d: "♦", h: "♥", s: "♠" })[code.slice(-1).toLowerCase()]));
      check("换轮后席前盲注收回，底池仍保留", await page.locator(".seat-wager").count() === 0
        && snapshot.hand.pot_total > 0 && (await page.locator("#pot-total").innerText()) === String(snapshot.hand.pot_total));
    }
    const flopActor = (await machine(a)).action_panel.is_actor ? a : b;
    check("到达翻牌后旧编辑器已经收起", await flopActor.locator("#raise-row").isHidden());
    await flopActor.locator('#action-buttons [data-action="bet"]').click();
    check("翻牌首注的输入标签和确认按钮使用下注", await flopActor.locator("#raise-label").innerText() === "下注到"
      && await flopActor.locator("#raise-submit").innerText() === "确认下注");
    await flopActor.locator('#action-buttons [data-action="bet"]').click();
    await flopActor.setViewportSize({ width: 1440, height: 900 });
    await flopActor.evaluate(() => window.scrollTo(0, 0));
    await flopActor.screenshot({ path: path.join(output, "table-flop-1440.png") });
    evidence.screenshots.push("table-flop-1440.png");
    const invite = await a.locator("#invite-code").textContent();
    for (const [player, expected] of [["stitch_c", 3], ["stitch_d", 4]]) {
      const context = await a.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
      guestContexts.push(context);
      const guest = await context.newPage();
      guestPages.push(guest);
      guest.on("pageerror", error => guestErrors.push(error.message));
      guest.on("request", request => { if (new URL(request.url()).origin === agent.origin) guestAgentRequests.push(request.method()); });
      await guest.goto(beta.publicOrigin, { waitUntil: "networkidle" });
      await guest.click("#route-join");
      await guest.locator("#join-player").fill(player); await guest.locator("#join-code").fill(invite);
      await guest.locator("#join-form button").click(); await guest.locator("#scope-accept").click();
      await guest.locator("#table-main").waitFor({ state: "visible" });
      await a.waitForFunction(count => JSON.parse(window.render_game_to_text()).ui.seat_count === count, expected);
      check(`${player}经普通加入进入同一房间`, (await machine(guest)).room.room_id === initial.room.room_id);
      if (expected === 3) {
        await a.setViewportSize({ width: 1024, height: 768 });
        const text = "我入座了，先看你们打完这手。";
        await guest.locator("#say-text").fill(text); await guest.locator("#say-submit").click();
        await a.locator("#seats .seat-bubble-text").filter({ hasText: text }).waitFor();
        await capture("table-three-1024", "game", { table: true });
      }
    }
    for (const preset of [{ width: 1440, height: 1000, theme: "light", font: "medium" },
      { width: 320, height: 720, theme: "dark", font: "large" }]) {
      await a.setViewportSize({ width: preset.width, height: preset.height });
      await a.locator("#nav-settings").click(); await a.locator("#settings-appearance-tab").click();
      await a.selectOption("#appearance-theme", preset.theme); await a.selectOption("#appearance-font-size", preset.font);
      await a.locator("#nav-game").click();
      const names = await a.locator("#seats .seat-name").allTextContents();
      check(`${preset.width}px四席来自真实身份投影`, names.length === 4
        && ["profile_a", "profile_b", "stitch_c", "stitch_d"].every(player => names.includes(player)));
      for (const [index, guest] of guestPages.entries()) {
        const text = `四席布局 ${preset.width}：玩家 ${index + 3} 的公开气泡。`;
        await guest.locator("#say-text").fill(text); await guest.locator("#say-submit").click();
        await a.waitForFunction(value => JSON.parse(window.render_game_to_text()).messages.some(message => message.text === value), text);
      }
      await capture(`stitch-table-four-${preset.width}`, "game", { table: true });
    }
    check("新增两席未访问Agent、调用模型或产生脚本错误", guestAgentRequests.length === 0 && guestErrors.length === 0
      && beforeGuests.connect === counts.connect && beforeGuests.evaluate === counts.evaluate && beforeGuests.test === counts.private_test);
  } finally {
    const cleanup = await Promise.allSettled(guestContexts.map(context => context.close()));
    assert.ok(cleanup.every(result => result.status === "fulfilled"), "四席补充上下文全部关闭");
  }
  return evidence;
}

async function main(outputDirectory = process.argv[2]) {
  const output = outputDirectory ?? fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-stitch-ui-"));
  console.log(JSON.stringify({ evidence_directory: path.resolve(output) }));
  return runProfileFlow(output, undefined, { onReady: inspectThreeSurfaces });
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { main, inspectThreeSurfaces };
