"use strict";

// node test-support/crowded-companions-browser.cjs --history <新输出目录>
// 沿用工作室演练的入桌、脚本发言、请求白名单和防窥截图。只在第一手驱动一次两席助手。
async function runHistory({pages, views, ids, first, move, state, beta, scripted, game, row, events, published,
  draft, raise, requests, both, check, capture, reminder, allow, pending}) {
  const hands = row.hands = [], readings = row.readings = [];
  const stacks = v => ids.map(id => v.seats.find(s => s.seat_id === id).stack);
  const hand = (n, status) => both(pages, p => p.waitForFunction(({n, status}) => {
    const v = JSON.parse(window.render_game_to_text());
    return v.room?.hand_index === n && v.hand?.status === status && !document.getElementById("actions").inert;
  }, {n, status}));
  const originals = v => events.every((e, k) => {
    const m = v.messages[k];
    return m?.sequence === e.sequence && m.hand_index === 1 && m.speaker_type === "SEAT_AI" &&
      m.seat_id === e.payload.seat_id && !m.hidden && m.text === e.payload.text;
  });

  async function raiseAndPass(n, i, before) {
    row.phase = "raise-" + n;
    const actor = pages[i];
    if (raise === "raise") {
      await actor.click('#action-buttons [data-action="raise"]');
      await actor.fill("#raise-amount", "8");
    }
    allow({index:i, hand:before, move:raise});
    await move(i, raise);
    await both(pages, (p, j) => p.waitForFunction(({turn, revision}) => {
      const v = JSON.parse(window.render_game_to_text());
      return v.hand.revision > revision && v.action_panel.is_actor === turn;
    }, {turn:j !== i, revision:before.revision}));
    const offer = (await state(pages[1 - i])).hand;
    check("第 " + n + " 手加注后轮到对方", !pending() && requests.actions.length === 2 * n - 1 &&
      offer.hand_id === before.hand_id && offer.pot_total > before.pot_total);
    return offer;
  }

  async function settle(n, i, opening, offer, balances, unread) {
    row.phase = "sit-out";
    await both(pages, async p => {
      await p.click("#sitout-toggle");
      await p.waitForFunction(() => JSON.parse(window.render_game_to_text()).seats.some(s => s.is_viewer && s.sit_out_after_hand));
    });
    row.phase = "fold-" + n;
    allow({index:1 - i, hand:offer, move:"fold"});
    await move(1 - i, "fold");
    await hand(n, "complete");
    row.phase = "settlement-" + n;
    const winner = opening[i].seats.find(s => s.is_viewer).player_id;
    const paid = opening[i].seats.find(s => s.seat_id === ids[1 - i]).committed_this_hand;
    const nets = ids.map((_, j) => i === j ? paid : -paid);
    await both(pages, async (p, j) => {
      await reminder(p, unread);
      await p.waitForFunction(net => document.getElementById("result-net").textContent ===
        (net > 0 ? "你净赢 +" : "你净输 ") + net && document.getElementById("result-winners").textContent.trim(), nets[j]);
    });
    const final = await both(pages, state);
    const result = {number:n, winners:final.map(v => v.hand.settlement?.winner_ids.map(id =>
      opening.findIndex(view => view.seats.some(s => s.is_viewer && s.player_id === id)) + 1)),
      nets, stacks:final.map(stacks), pot:offer.pot_total, unread};
    hands.push(result);
    check("第 " + n + " 手双页赢家和净额一致，400 筹码全部归栈", !pending() && requests.actions.length === 2 * n &&
      paid === (game === "holdem" ? 2 : 1) && final.every(v => !v.room.hand_active && v.hand.hand_id === offer.hand_id &&
        v.hand.finish_reason === "all_others_folded" && v.hand.settlement.winner_ids.length === 1 &&
        v.hand.settlement.winner_ids[0] === winner && v.hand.settlement.total_pot === offer.pot_total &&
        stacks(v).every((x,j) => x === balances[j] + nets[j]) && stacks(v).reduce((a,b) => a+b, 0) === 400 &&
        originals(v) && v.messages.length === 2 + requests.chat.length));
    return result.stacks[0];
  }

  row.hand_number = 1;
  await pages[1 - first].click("#nav-game");
  await both(pages, p => reminder(p, 2));
  const offer = await raiseAndPass(1, first, views[first].hand);
  const balances = await settle(1, first, views, offer, [200, 200], 2);
  row.hand_number = 2;
  row.phase = "ready";
  await both(pages, async p => {
    await p.setViewportSize({width:1440, height:760});
    await p.click("#ready-toggle");
  });
  await hand(2, "active");
  await both(pages, p => reminder(p, 2));
  const next = await both(pages, state);
  const start = next.findIndex(v => v.action_panel.is_actor), other = 1 - start;
  const before = next[0].hand;
  check("再次准备后两页沿用上手余额，旧话和两条提醒仍在", start >= 0 && before.hand_id !== offer.hand_id &&
    next.every(v => v.hand.hand_id === before.hand_id && originals(v) && v.messages.length === 2 &&
      stacks(v).every((x,j) => x + v.seats.find(s => s.seat_id === ids[j]).committed_this_hand === balances[j])) &&
    (await both(pages, p => p.inputValue("#say-text"))).every(t => t === draft));

  async function snapshot(i) {
    return pages[i].evaluate(() => {
      const el = id => document.getElementById(id), list = el("timeline"), active = document.activeElement;
      const v = JSON.parse(window.render_game_to_text()), last = list.lastElementChild;
      const viewer = document.querySelector('.seat[data-viewer="true"] .seat-pair').getBoundingClientRect();
      const actions = el("actions").getBoundingClientRect();
      const preview = document.querySelector('.seat-bubble[data-speaker="PLAYER"] .seat-bubble-text');
      const link = preview?.parentElement.querySelector(".seat-speech-link");
      const rect = link?.getBoundingClientRect();
      const hit = bubble => {
        const rect = bubble?.querySelector(".bubble-text")?.getBoundingClientRect();
        return !!rect && bubble.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      };
      return {
        hand:v.room.hand_index, revision:v.hand.revision, pot:v.hand.pot_total, actor:v.action_panel.is_actor,
        seat_gap:Math.floor(actions.top - viewer.bottom), seat_bottom:Math.ceil(viewer.bottom),
        height:innerHeight, preview_hit:!!rect && document.elementFromPoint(rect.x + rect.width/2,rect.y + rect.height/2)===link,
        preview_clipped:!!preview && preview.scrollWidth > preview.clientWidth && preview.clientWidth > 0,
        panel:!!el("speech-review").getClientRects().length, origin:el("speech-review-origin").textContent.trim(),
        status:el("speech-review-state").textContent.trim(), sequence:active._seq, latest:last?._seq,
        focus:active.matches("#timeline > .bubble") ? "bubble" : active.id === "actions" ? "actions" : "other",
        focused_visible:hit(active), latest_visible:hit(last), unread:Number(el("missed-ai-count").textContent),
        overflow:list.scrollHeight - list.clientHeight, to_end:list.scrollHeight - list.clientHeight - list.scrollTop,
      };
    });
  }

  async function verify(i, s, current, actor, closed) {
    const p = pages[i], v = await state(p);
    const stable = originals(v) && s.hand === 2 && v.hand.hand_id === before.hand_id && s.revision === current.revision &&
      s.pot === current.pot_total && s.actor === actor && s.unread === 1 && await p.inputValue("#say-text") === draft &&
      requests.actions.length === (current === before ? 2 : 3) && !pending() && !requests.blocked;
    if (closed) {
      check("回到最新，操作区获焦，未出牌、未清草稿和第二句提醒", stable && !s.panel && s.focus === "actions" &&
        s.latest === row.new_sequences.at(-1) && s.latest_visible && s.overflow > 0 && Math.abs(s.to_end) <= 1);
    } else {
      check("仍定位第一手原话，旧局已结束、当前行动权与草稿不变", stable && s.panel &&
        /第\s*1\s*手/.test(s.origin) && (game === "holdem" ? /翻牌前/ : /第\s*1\s*轮/).test(s.origin) &&
        s.status.includes("已结束") && s.focus === "bubble" && s.sequence === events[0].sequence && s.focused_visible);
    }
  }

  async function open(i) {
    row.phase = "history-open-" + (i + 1);
    const p = pages[i], event = events[0];
    await p.bringToFront();
    await p.click("#missed-ai-open");
    await reminder(p, 1);
    const reading = {page:i + 1, opened:await snapshot(i)};
    readings.push(reading);
    await verify(i, reading.opened, before, i === start, false);
    const exact = await p.evaluate(({seat, text}) => {
      const r = document.activeElement;
      return r.dataset.hidden === "false" && r.dataset.speaker === "SEAT_AI" && r.dataset.seatId === seat &&
        r.querySelector(".bubble-text")?.textContent === text;
    }, {seat:event.payload.seat_id, text:event.payload.text});
    check("同文发言按序号、座位和原文定位", exact);
    row.jumps.push(reading.opened.sequence);
    return reading;
  }

  async function back(i, reading, current) {
    row.phase = "history-back-" + (i + 1);
    const p = pages[i];
    await p.bringToFront();
    // 切回桌面时可能先核对行动权，核对期间应显示“牌况待确认”。
    await p.locator("#missed-ai-open:enabled").waitFor();
    reading.updated = await snapshot(i);
    await verify(i, reading.updated, current, true, false);
    check("收到新消息后仍停在旧话，尚未滚到末尾", reading.updated.latest === row.new_sequences.at(-1) &&
      reading.updated.to_end > 1 && !reading.updated.latest_visible);
    await capture(p, "history-" + (i + 1));
    check("长话有可点击的桌边摘要，下注栏不遮住自己或助手",
      reading.updated.seat_gap >= 0 && reading.updated.seat_bottom <= reading.updated.height &&
      reading.updated.preview_hit && reading.updated.preview_clipped);
    await p.click("#speech-review-return");
    await p.waitForFunction(() => document.activeElement.id === "actions" && !document.getElementById("speech-review").getClientRects().length);
    reading.returned = await snapshot(i);
    await verify(i, reading.returned, current, true, true);
    await capture(p, "history-return-" + (i + 1));
    const stage = p.locator('#timeline [data-speaker="SEAT_AI"] .speech-source').first();
    await stage.press("Enter");
    reading.reopened = await snapshot(i);
    await verify(i, reading.reopened, current, true, false);
    await p.click("#return-to-action");
    reading.from_action = await snapshot(i);
    await verify(i, reading.from_action, current, true, true);
    await p.click('.seat-bubble[data-speaker="PLAYER"] .seat-speech-link');
    check("桌边长话能定位到聊天栏中未截断的完整发言", await p.evaluate(seq => {
      const active = document.activeElement, full = active.querySelector(".bubble-text")?.textContent;
      return active._seq===seq && full?.length>100 && full===document.querySelector('.seat-bubble[data-speaker="PLAYER"] .seat-bubble-text')?.textContent;
    }, row.new_sequences.at(-1)));
  }

  const opening = await open(start);
  await reminder(pages[other], 2);
  // 三次各自发出的普通玩家发言撑满桌面聊天框，避免列表放得下时“跳到最新”永远通过。
  row.phase = "incoming-chat";
  const peer = pages[other];
  row.new_sequences = [];
  for (let n = 1; n <= 3; n++) {
    const text = "第二手现场消息" + n + "。" + "桌上又有了新动静，第一手的老话还记得吗？".repeat(6);
    await peer.fill("#say-text", text);
    allow({index:other, chat:text});
    await peer.click("#say-submit");
    await peer.waitForFunction(() => !document.getElementById("say-text").value);
    await both(pages, p => p.waitForFunction(({text, seat}) => {
      const m = JSON.parse(window.render_game_to_text()).messages.at(-1);
      return m?.hand_index === 2 && m.seat_id === seat && m.speaker_type === "PLAYER" && !m.hidden &&
        m.text === text && document.querySelector("#timeline > .bubble:last-child")?._seq === m.sequence;
    }, {text, seat:ids[other]}));
    row.new_sequences.push((await state(peer)).messages.at(-1).sequence);
  }
  await peer.fill("#say-text", draft);
  await back(start, opening, before);
  await reminder(peer, 2);
  const waiting = await open(other);
  const updated = await raiseAndPass(2, start, before);
  await back(other, waiting, updated);
  await settle(2, start, next, updated, balances, 1);
  check("两手各加注和弃牌，三次计划聊天，仅首手两次脚本响应", !pending() && !requests.blocked &&
    [requests.entries, requests.confirmations].every(list => list.length === 2) &&
    [requests.ready, requests.sitOut, requests.actions].every(list => list.length === 4) &&
    requests.chat.length === 3 && scripted.calls.length === 2 && published().length === 2 &&
    !beta.host.driveErrors.length && beta.host.modelBindings.size === 0);
}

module.exports = {runHistory};
