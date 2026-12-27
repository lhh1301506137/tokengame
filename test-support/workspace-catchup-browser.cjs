"use strict";

// node test-support/crowded-companions-browser.cjs --workspace <新输出目录>
// 使用现成的回环双人桌、隔离上下文和真实时钟。两席的模拟发言故意一字不差。
const assert = require("node:assert/strict");
const path = require("node:path");

function workspaceCatchup({beta, scripted, speech, game, row, report, dir}) {
  const both = (pages, fn) => Promise.all(pages.map(fn));
  const draft = "这句牌桌草稿先不发。";
  const persona = "先看看桌上动静，再决定是否开口。";
  const overlay = "我先说一句，大家慢慢来。";
  const raise = game === "holdem" ? "raise" : "raise_stake";
  const requests = row.requests = { entries: [], confirmations: [], ready: [], sitOut: [], actions: [], chat: [], blocked: 0 };
  const checks = row.checks = [];
  const start = Date.now();
  let expected = null;
  let heldView = null;
  function check(label, ok) {
    if (!ok) row.failed_check = label;
    assert.ok(ok, label);
    checks.push({label, ms: Date.now() - start});
  }

  // 只放行明确安排的牌局写入，导航、回看和输入草稿时不允许出牌或公开发言。
  // 报告仅记页号、动作和版本，绝不落盘请求正文、凭据、底牌或房间标识。
  async function guard(ctx, index, code) {
    const page = index + 1;
    const once = list => {
      const nextHand = report.history && row.hand_number === 2 && (list === requests.ready || list === requests.sitOut);
      return list.filter(n => n === page).length === (nextHand ? 1 : 0) && list.push(page);
    };
    const block = () => { requests.blocked++; report.errors.push("unexpected_request"); };
    await ctx.routeWebSocket("**/*", ws => { block(); return ws.close(); });
    await ctx.route("**/*", route => {
      const request = route.request(), {origin, pathname} = new URL(request.url());
      const deny = () => { block(); return route.abort(); };
      if (origin !== beta.origin || pathname.startsWith("/api/model/") ||
          (code && [request.url(), request.headers().referer ?? ""].some(url => url.includes(code)))) return deny();
      if (request.method() === "GET") return route.continue();
      if (request.method() !== "POST") return deny();
      if (pathname === "/api/view" && heldView?.index === index) {
        const gate = heldView;
        if (gate.claimed) return gate.next.promise.then(() => route.continue());
        gate.claimed = true;
        gate.arrived.resolve(route);
        return gate.deliver.promise.then(response => response ? route.fulfill({response}) : route.abort());
      }
      if (["/api/view", "/api/player/read", "/api/room/preview", "/api/session/disconnect"].includes(pathname)
          || (pathname === "/api/player/save" && row.phase === "entry")) return route.continue();
      const {command, params, without_ai} = request.postDataJSON();
      if (pathname === (index ? "/api/room/join" : "/api/room/create") &&
          row.phase === "entry" && !without_ai && once(requests.entries)) return route.continue();
      if (pathname !== "/api/action") return deny();
      if (command === "room.confirm_public_scope" && row.phase === "entry" && params.acknowledged &&
          once(requests.confirmations)) return route.continue();
      if (command === "seat.ready" && row.phase === "ready" && params.ready && once(requests.ready)) return route.continue();
      if (command === "seat.sit_out_after_hand" && row.phase === "sit-out" && once(requests.sitOut)) return route.continue();
      if (!expected || index !== expected.index) return deny();
      if (command === "chat.say" && expected.chat && params.text === (expected.chat === true ? overlay : expected.chat) &&
          !params.question_hand_id) {
        requests.chat.push(page);
      } else if (command === "hand.act" && expected.move && params.action === expected.move &&
          params.hand_id === expected.hand.hand_id && params.expected_revision === expected.hand.revision &&
          (params.action !== "raise" || params.amount === 8)) {
        requests.actions.push({page, action: params.action, revision: params.expected_revision, amount: params.amount});
      } else return deny();
      expected = null;
      return route.continue();
    });
  }

  async function capture(page, label) {
    const safe = await page.evaluate(() => {
      const v = JSON.parse(window.render_game_to_text());
      return document.getElementById("table-shield").getAttribute("aria-pressed") === "true" &&
        !document.querySelector(".seat-hole [data-rank]") && !v.seats.some(s => s.hole_cards?.some(Boolean));
    });
    check(label + " 防窥生效", safe);
    const name = game + "-" + label + ".png";
    const mask = page.locator("#invite-code:visible,#join-code:visible,#share-text:visible,#room-id:visible," +
      "#player-id:visible,.seat-hole:visible,#my-hand-rank:visible,#board .card-face:visible,#agent-detail-session:visible");
    await page.screenshot({path:path.join(dir, name), animations:"disabled", mask:[mask], maskColor:"#294139"});
    report.pictures.push(name);
  }

  async function reminder(page, count) {
    await page.waitForFunction(n => {
      const card = document.getElementById("missed-ai");
      return card && (n === 0 ? !card.getClientRects().length : card.getClientRects().length > 0 &&
        document.getElementById("missed-ai-count").textContent.trim() === String(n));
    }, count);
  }

  // 只扣住一席的一条轮询。设置页取到真实响应，回桌后原样交付，核对完首帧才放开后续轮询。
  // 超时只用于失败退出，不靠猜测延时选择牌桌帧。任何失败都不重发已取过的请求。
  async function returnWithFirstFrame(peer, index, original) {
    row.phase = "hold-view";
    await peer.bringToFront();
    const evidence = row.return_frame = {page:index + 1};
    const gate = heldView = {index, arrived:Promise.withResolvers(), deliver:Promise.withResolvers(), next:Promise.withResolvers()};
    const snapshot = () => peer.evaluate(() => {
      const v = JSON.parse(window.render_game_to_text());
      return {screen:v.screen, revision:v.hand.revision, focus:document.hasFocus(), visible:!document.hidden,
        sequences:v.messages.map(m => m.sequence), count:document.getElementById("missed-ai").hidden
          ? 0 : Number(document.getElementById("missed-ai-count").textContent)};
    });
    const timer = setTimeout(() => gate.arrived.reject(new Error("view_not_requested")), 3000);
    try {
      const route = await gate.arrived.promise;
      clearTimeout(timer);
      evidence.request_ms = Date.now() - start;
      row.phase = "fetch-in-settings";
      row.driver = await beta.host.driveOnce();
      row.scripted_calls = scripted.calls.length;
      const response = await route.fetch({maxRedirects:0, maxRetries:0, timeout:2000});
      const envelope = await response.json(), view = envelope.view;
      evidence.status = response.status();
      evidence.http_sequences = view?.messages?.map(m => m.sequence);
      evidence.before = await snapshot();
      check("设置中截获同手两条真实公开事件，网页尚未收到", response.ok() && envelope.ok &&
        view?.hand?.hand_id === original.hand_id && view.hand.revision === original.revision &&
        view.messages?.length === 2 && view.messages.every(m => m.speaker_type === "SEAT_AI" && !m.question_sequence) &&
        evidence.before.screen === "settings" && !evidence.before.sequences.length && !evidence.before.count);
      row.phase = "return-before-delivery";
      await peer.click("#nav-game");
      const returned = evidence.returned = await snapshot();
      check("回桌已在前台，原响应仍在途", returned.screen === "table" && returned.focus && returned.visible &&
        !returned.count && !returned.sequences.length && returned.revision === original.revision);
      row.phase = "first-visible-frame";
      evidence.release_ms = Date.now() - start;
      gate.deliver.resolve(response);
      await peer.waitForFunction(() => JSON.parse(window.render_game_to_text()).messages.length > 0, null, {timeout:2500});
      const received = evidence.received = await snapshot();
      evidence.observed_ms = Date.now() - start;
      await capture(peer, "first-frame");
      check("回桌首帧一次收齐两条提醒，不借后续轮询补齐", received.screen === "table" &&
        received.focus && received.visible && received.revision === original.revision && received.count === 2 &&
        received.sequences.length === 2 && received.sequences.every((seq, i) => seq === evidence.http_sequences[i]) &&
        !requests.actions.length && !requests.chat.length && await peer.inputValue("#say-text") === draft);
    } finally {
      clearTimeout(timer);
      heldView = null;
      gate.deliver.resolve(null);
      gate.next.resolve();
    }
    await peer.click("#nav-settings");
  }

  async function run({pages, first, views, ids, move, state, handReady}) {
    const second = 1 - first, actor = pages[first], peer = pages[second];
    const original = views[first].hand;
    const core = beta.surface.rooms.get(views[0].room.room_id).orchestrator;
    row.studio_page = first + 1;
    row.phase = "drafts";
    check("双席临时回环桌", pages.length === 2 && beta.origin === beta.publicOrigin &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin) && beta.banner.core_origin === "in_process" &&
      beta.banner.managed_wake === "disabled" && beta.banner.remote_wake_connector === "disabled" &&
      views.every(v => v.room.game_id === game && v.hand.hand_id === original.hand_id && !v.messages.length));
    await both(pages, async (p, i) => {
      if (await p.getAttribute("#table-shield", "aria-pressed") !== "true") {
        await p.click(".play-options summary");
        await p.click("#table-shield");
        if (await p.isVisible("#table-shield")) await p.click(".play-options summary");
      }
      await p.fill("#say-text", draft);
      if (i === first) {
        await p.click("#nav-studio");
        await p.click("#ai-global-tab");
        await p.fill("#ai-profile-persona", persona);
        await p.keyboard.press("ArrowLeft");
        await p.keyboard.press("Shift+ArrowLeft");
        await p.locator("#workspace-return").waitFor();
      } else {
        await p.click("#nav-settings");
        await p.click("#settings-appearance-tab");
      }
      await reminder(p, 0);
    });
    row.phase = "ordinary-speech";
    if (game === "zhajinhua" && !report.history) await returnWithFirstFrame(peer, second, original);
    else row.driver = await beta.host.driveOnce();
    row.scripted_calls = scripted.calls.length;
    const published = () => core.ai.publicTimeline().filter(e => e.type === "AI_PUBLIC_SPEECH");
    const events = published();
    check("每席一次普通同文发言，无快捷提问", row.driver.started === 2 && row.driver.resolved === 2 &&
      scripted.calls.length === 2 && events.length === 2 && events[0].sequence < events[1].sequence &&
      ids.every(id => events.some(e => e.payload.seat_id === id)) && events.every(e =>
        e.payload.hand_index === 1 && !e.payload.question_sequence && e.payload.text === speech + "（第 1 次）"));
    row.sequences = events.map(e => e.sequence);
    if (row.return_frame) check("首帧序号与权威发言顺序一致",
      row.sequences.every((seq, i) => seq === row.return_frame.http_sequences[i]));
    await both(pages, p => reminder(p, 2));
    const visible = await both(pages, state);
    check("工作室与设置的公开消息序号、座位和正文与权威一致", visible.every(v =>
      v.messages.length === 2 && v.messages.every((m, i) => m.sequence === events[i].sequence &&
        m.seat_id === events[i].payload.seat_id && m.speaker_type === "SEAT_AI" &&
        !m.hidden && !m.question_sequence && m.text === events[i].payload.text)));
    check("提醒未打断工作室编辑或操作设置", visible[first].screen === "studio" && visible[second].screen === "settings" &&
      await actor.locator("#ai-profile-persona").evaluate((n, text) => n === document.activeElement && n.value === text &&
        n.selectionStart === text.length - 2 && n.selectionEnd === text.length - 1 && n.selectionDirection === "backward", persona));
    row.phase = "sidebar";
    row.cards = await both(pages, p => p.evaluate(() => {
      const targets = ["missed-ai-open", "missed-ai-dismiss"].map(id => {
        const node = document.getElementById(id), r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 &&
          r.right <= innerWidth && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      return {width: innerWidth, height: innerHeight, targets, count: document.getElementById("missed-ai-count").textContent.trim()};
    }));
    check("两页侧栏均可见并命中两个按钮", row.cards.every(c => c.width >= 1280 && c.targets.every(Boolean) && c.count === "2"));
    await actor.bringToFront();
    await capture(actor, "studio");
    row.phase = "return-for-action";
    await actor.locator("#workspace-return").press("Enter");
    await actor.waitForFunction(() => document.activeElement.id === "actions");
    await both(pages, p => reminder(p, 2));
    check("先回桌行动保留两条回看、聊天和工作室草稿", !requests.actions.length && !requests.chat.length &&
      await actor.inputValue("#say-text") === draft && await actor.inputValue("#ai-profile-persona") === persona &&
      (await state(actor)).hand.revision === original.revision);

    if (report.history) return require("./hand-context-browser.cjs").runHistory({
      pages, views, ids, first, move, state, beta, scripted, game, row, events, published, draft, raise,
      requests, both, check, capture, reminder,
      allow(ticket) { assert.equal(expected, null); expected = ticket; },
      pending: () => expected !== null,
    });

    row.phase = "newer-speech";
    await actor.fill("#say-text", overlay);
    expected = {index:first, chat:true};
    await actor.click("#say-submit");
    await actor.waitForFunction(() => !document.getElementById("say-text").value);
    await actor.fill("#say-text", draft);
    await both(pages, p => p.waitForFunction(text => {
      const m = JSON.parse(window.render_game_to_text()).messages.at(-1);
      return m?.speaker_type === "PLAYER" && m.text === text &&
        document.querySelector('.seat-speech-link[data-sequence="' + m.sequence + '"]');
    }, overlay));
    check("先手新聊天覆盖本人桌边气泡", !expected && requests.chat.length === 1 &&
      !await actor.locator('.seat-speech-link[data-sequence="' + events.find(e => e.payload.seat_id === ids[first]).sequence + '"]').count());
    row.phase = "raise";
    if (raise === "raise") {
      await actor.click('#action-buttons [data-action="raise"]');
      await actor.fill("#raise-amount", "8");
    }
    expected = {index:first, hand:original, move:raise};
    await move(first, raise);
    await peer.locator("#workspace-return").waitFor();
    await both(pages, p => reminder(p, 2));
    const offer = await state(peer);
    check("轮到设置页玩家，两条回看与行动入口同时保留", offer.screen === "settings" &&
      offer.action_panel.is_actor && offer.hand.revision > original.revision && !expected && requests.actions.length === 1);
    await peer.bringToFront();
    await capture(peer, "settings");

    for (const [i, event] of events.entries()) {
      row.phase = "open-" + (i + 1);
      if (i) await peer.locator("#missed-ai-open").press("Enter");
      else await peer.click("#missed-ai-open");
      await peer.waitForFunction(({sequence, seat, text}) => {
        const r = document.activeElement;
        if (!r.matches("#timeline > .bubble") || r._seq !== sequence || r.dataset.hidden !== "false" ||
            r.dataset.speaker !== "SEAT_AI" || r.dataset.seatId !== seat || r.querySelector(".bubble-text")?.textContent !== text) return false;
        const rect = r.querySelector(".bubble-text").getBoundingClientRect();
        return r.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }, {sequence:event.sequence, seat:event.payload.seat_id, text:event.payload.text});
      row.jumps.push(event.sequence);
      await reminder(peer, 1 - i);
      await reminder(actor, 2);
      const v = await state(peer);
      check("第 " + (i + 1) + " 句定位不出牌、不改聊天草稿或另一页提醒", v.screen === "table" &&
        v.action_panel.is_actor && v.hand.revision === offer.hand.revision && v.hand.pot_total === offer.hand.pot_total &&
        requests.actions.length === 1 && requests.chat.length === 1 && await peer.inputValue("#say-text") === draft);
      await capture(peer, "speech-" + (i + 1));
    }
    row.phase = "dismiss";
    await actor.bringToFront();
    await actor.click("#missed-ai-dismiss");
    await both(pages, p => reminder(p, 0));
    check("另一页略过全部后，双页仍有两句原话与草稿", (await both(pages, async p => {
      const history = await p.locator('#timeline > .bubble[data-speaker="SEAT_AI"][data-hidden="false"] .bubble-text').allTextContents();
      return history.length === 2 && history.every(t => t === events[0].payload.text) && await p.inputValue("#say-text") === draft;
    })).every(Boolean));

    row.phase = "sit-out";
    await both(pages, async p => {
      await p.click("#sitout-toggle");
      await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.some(s => s.is_viewer && s.sit_out_after_hand));
    });
    row.phase = "fold";
    expected = {index:second, hand:offer.hand, move:"fold"};
    await move(second, "fold");
    await both(pages, p => handReady(p, "complete"));
    row.phase = "settlement";
    const paid = views[first].seats.find(s => s.seat_id === ids[second]).committed_this_hand;
    const nets = pages.map((_, i) => i === first ? paid : -paid);
    await both(pages, (p,i) => p.waitForFunction(net => document.getElementById("result-net").textContent ===
      (net > 0 ? "你净赢 +" : "你净输 ") + net, nets[i]));
    const final = await both(pages, state);
    const stacks = v => ids.map(id => v.seats.find(s => s.seat_id === id).stack);
    const winner = views[first].seats.find(s => s.is_viewer).player_id;
    row.settlement = {stacks:final.map(stacks), nets, pot:final[0].hand.settlement?.total_pot};
    check("同手同赢家，双页净额正确，总筹码 400", paid === (game === "holdem" ? 2 : 1) &&
      final.every(v => !v.room.hand_active && v.hand.hand_id === original.hand_id &&
        v.hand.finish_reason === "all_others_folded" && v.hand.settlement.winner_ids.length === 1 &&
        v.hand.settlement.winner_ids[0] === winner && v.hand.settlement.total_pot === offer.hand.pot_total &&
        stacks(v).every((amount,i) => amount === 200 + nets[i]) && v.messages.length === 3));
    check("仅两次手动行动和一次玩家聊天，无额外请求或模型", !expected && !requests.blocked &&
      [requests.entries, requests.confirmations, requests.ready, requests.sitOut].every(list => list.length === 2) &&
      requests.actions.length === 2 && requests.chat.length === 1 && scripted.calls.length === 2 &&
      !beta.host.driveErrors.length && beta.host.modelBindings.size === 0 && published().length === 2);
  }
  return {guard, run};
}

module.exports = {workspaceCatchup};
