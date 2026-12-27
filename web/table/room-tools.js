"use strict";

(function () {
  const preference = "tokengold.table.shield.v1";
  const codePattern = /^[A-Za-z0-9_-]{43}$/;
  const sitePattern = /^[0-9a-f]{12}$/;
  const validSite = value => typeof value === "string" && sitePattern.test(value);
  const localAddress = host => ["localhost", "[::1]"].includes(host) || host.startsWith("127.") && /^127\.\d+\.\d+\.\d+$/.test(host);

  // Only a canonical HTTPS origin in the creator's receipt can override this page.
  function invitationTarget(origin, configured, site) {
    if (!validSite(site)) return null;
    try {
      const target = new URL(configured === undefined ? origin : configured);
      if (target.origin !== (configured === undefined ? origin : configured)
          || !(target.protocol === "https:" || configured === undefined && target.protocol === "http:")) return null;
      return { origin: target.origin, site, local: localAddress(target.hostname), confirm: target.origin !== origin };
    } catch { return null; }
  }

  // The web address is public. Never attach the room code or a pairing ticket to a URL.
  function invitation(origin, code, id) {
    if (typeof code !== "string" || !codePattern.test(code) || (id !== undefined && !validSite(id))) throw new Error("invite_rejected");
    const site = new URL(origin);
    if (!["https:", "http:"].includes(site.protocol) || site.username || site.password) throw new Error("invite_rejected");
    const line = site.origin + "/?room=join";
    const label = "TokenGold 私人桌" + (localAddress(site.hostname) ? "（仅限本机）" : "");
    return [id ? label + " · 服务编号 " + id : label, line, "邀请码：" + code].join("\n");
  }

  function parseInvitation(value, origin, currentSite) {
    const raw = String(value ?? "").trim();
    if (codePattern.test(raw)) return { code: raw };
    const isolated = /^邀请码[：:]\s*([A-Za-z0-9_-]{43})$/u.exec(raw);
    if (isolated) return { code: isolated[1] };
    if (/^https?:\/\/[^\s/?#@]+\/\?room=join$/u.test(raw)) {
      return { issue: "link", error: "这是加入网址，还缺邀请码。请向房主要整段邀请。" };
    }
    // Pasting into a single-line input can discard the newlines. Require a complete
    // generated message and the current origin even after that transformation.
    const header = /^TokenGold 私人桌(?:（仅限本机）)?(?: · 服务编号 ([0-9a-f]{12}))?\s*/u.exec(raw);
    const match = header && /^(https?:\/\/[^\s/?#@]+\/\?room=join)\s*邀请码[：:]\s*([A-Za-z0-9_-]{43})$/u.exec(raw.slice(header[0].length));
    if (!match) return { issue: "format", error: "请粘贴完整邀请码，或房主复制的整段 TokenGold 邀请。" };
    if (match[1] !== origin + "/?room=join") return { issue: "address", error: "邀请来自另一个地址。请和房主核对网址，在对应的页面粘贴整段邀请。" };
    const site = header[1];
    if (!site) return { code: match[2] }; // Earlier clients only supplied an address.
    if (!validSite(currentSite)) return { issue: "catalog", error: "尚未取得本站服务编号。请稍后重试或刷新页面。" };
    if (site !== currentSite) return { issue: "site", error: localAddress(new URL(origin).hostname)
      ? "服务编号不同。异地请打开房主的 HTTPS 网址。同机请刷新后粘贴最新邀请。"
      : "服务编号不同。请刷新后粘贴最新邀请。仍不一致时，请房主核对 HTTPS 转发目标。" };
    return { code: match[2], site };
  }

  function roomRules(game, maxSeats) {
    if (!game || ![2, 3, 4].includes(maxSeats)) return "";
    const size = maxSeats === 2 ? "双人桌" : "本桌 2–" + maxSeats + " 人";
    return size + "，" + game.rules.replace(/^2–4 人，/u, "");
  }

  // Replies from an older coordinator, including its game list, must not authorize a join.
  function previewInfo(value, catalog) {
    const { game_id, rules_version, max_seats, occupied, hand_active, buy_in } = value ?? {};
    const game = catalog?.find(g => g.id === game_id && g.rules_version === rules_version);
    if (!game || !Number.isSafeInteger(max_seats) || max_seats < 2 || max_seats > 4
        || !Number.isSafeInteger(occupied) || occupied < 1 || occupied > max_seats
        || typeof hand_active !== "boolean" || !Number.isSafeInteger(buy_in) || buy_in < 1) return null;
    return { game, max: max_seats, occupied, active: hand_active, amount: buy_in, full: occupied === max_seats };
  }

  // Only hide the displayed copy. Nothing here changes permissions, contracts, or a look action.
  function createShield({ storage, changed, schedule = setTimeout, cancel = clearTimeout, now = () => performance.now() }) {
    let enabled = false, owner = null, hand = null, peeking = false;
    let ticket = null, deadline = 0, generation = 0;
    try { enabled = storage().getItem(preference) === "1"; } catch { /* transient */ }
    function end(notify = true) {
      if (ticket !== null) cancel(ticket);
      const shown = peeking;
      ticket = null;
      peeking = false;
      generation++;
      if (shown && notify) changed();
    }
    function set(on, persist = true) {
      end(false);
      enabled = on === true;
      let saved = true;
      if (persist) {
        try { storage().setItem(preference, enabled ? "1" : "0"); }
        catch { saved = false; }
      }
      changed();
      return saved;
    }
    function sync(view) {
      const seat = view?.seats?.find(row => row.is_viewer);
      const known = Array.isArray(seat?.hole_cards) && seat.hole_cards.length > 0 && seat.hole_cards.every(card => typeof card === "string");
      const key = known ? view?.hand?.hand_id ?? null : null;
      const id = known ? seat.seat_id ?? null : null;
      if (key !== hand || id !== owner || now() >= deadline) end(false);
      owner = id;
      hand = key;
    }
    function peek() {
      if (!enabled || !owner || !hand) return;
      if (peeking) return end();
      peeking = true;
      deadline = now() + 3000;
      const current = ++generation;
      ticket = schedule(() => { if (generation === current) end(); }, 3000);
      changed();
    }
    const showing = () => peeking && now() < deadline;
    return {
      get enabled() { return enabled; },
      get showing() { return showing(); },
      get canPeek() { return enabled && !!owner && !!hand; },
      set, sync, peek, hide: () => end(),
      fromStorage(event) {
        // A separate tab may opt into hiding. Never expose a live hand because another tab changed preferences.
        if (event.key === preference && event.newValue === "1" && !enabled) set(true, false);
      },
      maskSeat(seat, machine = false) {
        if (!enabled || !seat.is_viewer || !Array.isArray(seat.hole_cards)) return seat;
        if (!machine && showing() && seat.seat_id === owner) return seat;
        return { ...seat, hole_cards: seat.hole_cards.map(() => null) };
      },
    };
  }
  function usageEvent(before, view) {
    const id = view?.viewer_seat_id, binding = view?.model_connection;
    if (!id || before?.viewer_seat_id !== id || !binding?.binding_id || binding.seat_id !== id ||
        before.model_connection?.binding_id !== binding.binding_id || before.model_connection.seat_id !== id ||
        view.model_adapter?.attached || !["host_seen","awaiting_host"].includes(binding.state)) return false;
    const own = v => v.seats?.find(s => s.is_viewer && s.seat_id === id)?.ai;
    const a = own(before), b = own(view);
    if (!a || !b || b.mode !== "ON") return false;
    if (typeof a.active === "boolean" && typeof b.active === "boolean" && a.active !== b.active) return true;
    // A fast answer can start and finish between two table frames.
    return before.room?.hand_index === view.room?.hand_index && Number.isSafeInteger(a.hand_quota_remaining) &&
      Number.isSafeInteger(b.hand_quota_remaining) && b.hand_quota_remaining < a.hand_quota_remaining;
  }
  // IDLE describes the table's work queue, not the availability of a player's local model.
  // The other seat's private binding is never inferred from its configuration or badge.
  function companionState(seat, view, local = {}) {
    const ai = seat.ai ?? {};
    const hidden = seat.locally_hidden?.ai || seat.locally_hidden?.seat;
    if (hidden) return { state: "hidden", label: "已在本页隐藏" };
    if (ai.mode === "OFF" || ai.status === "OFF") return { state: "off", label: "已关闭" };
    const mine = seat.is_viewer && view?.viewer_seat_id === seat.seat_id;
    // 权威任务尚未结束也可能已经失去本机连接，不能据此推断驱动仍在思考。
    if (mine && !view.model_adapter?.attached && local.needsCheck && !local.ready) {
      return { state: "pending", label: "连接待核对" };
    }
    // 本席耗尽预算后仍可能收到瞬时领取事件。最后一次真实评估在途时仍显示思考中。
    if (mine && local.ready && local.allowance?.capped && local.settled && !view.model_adapter?.attached &&
        view.model_connection?.seat_id === seat.seat_id && ["awaiting_host", "host_seen"].includes(view.model_connection.state) &&
        (ai.active || ai.status === "THINKING")) return { state: "capped", label: local.allowance.label };
    if (ai.active || ai.status === "THINKING") return { state: "thinking", label: "思考中…" };
    const status = ai.status === "DEGRADED" ? "降级" : ai.status === "OFFLINE" ? "离线" : null;
    if (!mine) {
      const hand = view.room?.hand_index;
      const spoke = Number.isSafeInteger(hand) && hand > 0 && !!seat.seat_id && view.messages?.some(m =>
        m.channel === "TABLE_PUBLIC" && m.hidden === false && m.speaker_type === "SEAT_AI" &&
        m.seat_id === seat.seat_id && m.hand_index === hand);
      return { state: "public", label: status ?? (spoke ? "本手已发言" : "暂无动作") };
    }
    if (view.model_adapter?.attached) {
      return { state: "adapter", label: status ?? (view.model_adapter.simulated ? "模拟助手" : "已接入") };
    }
    const binding = view.model_connection;
    if (!binding || binding.seat_id !== seat.seat_id || binding.state === "disabled") {
      return { state: "unavailable", label: binding?.state === "disabled" ? "此桌未开放" : "等待核对" };
    }
    if (binding.state === "unbound") return local.connecting
      ? { state: "connecting", label: "接入中…" } : { state: "unbound", label: "未接入" };
    if (status) return { state: "attention", label: status };
    if (binding.state !== "awaiting_host" && binding.state !== "host_seen") {
      return { state: "unavailable", label: "等待核对" };
    }
    if (!local.ready) return { state: "pending", label: binding.state === "host_seen" ? "连接待核对" : "等待助手" };
    if (local.allowance?.capped) return { state: "capped", label: local.allowance.label };
    if (local.allowance?.refreshing) return { state: "ready", label: "核对用量中" };
    const maxReplies = local.allowance?.maxReplies;
    const show = view.hand?.status === "active" && seat.in_hand === true
      && Number.isSafeInteger(maxReplies) && maxReplies > 0;
    return { state: "ready", label: "已接入", ...(show && { maxReplies }) };
  }

  // The tab can look up the previous submitted intent after a refresh. Never
  // retain a draft, entry key, player key, invitation or room data here.
  function entryReceipt({ storage, now = Date.now, crypto = globalThis.crypto }) {
    const slot = "tokengold.table.receipt.v1";
    let current = null;
    const clear = () => {
      current = null;
      try { storage().removeItem(slot); } catch { /* Memory-only tab. */ }
    };
    const read = () => {
      if (current === null) return null;
      const age = now() - current.at;
      if (typeof current.ref !== "string" || !/^[a-f0-9]{64}$/u.test(current.ref)
          || !Number.isSafeInteger(current.at) || age < 0 || age >= 120_000) {
        clear();
        return null;
      }
      return current.ref;
    };
    try {
      const value = JSON.parse(storage().getItem(slot) ?? "null");
      if (value !== null && (!value || typeof value !== "object" || Object.keys(value).length !== 2)) clear();
      else current = value;
      read();
    } catch { clear(); }
    async function mark(entryKey) {
      if (!crypto?.subtle || typeof entryKey !== "string" || entryKey.length < 16) return null;
      try {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(entryKey));
        current = { at: now(), ref: Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("") };
        try { storage().setItem(slot, JSON.stringify(current)); } catch { /* Still valid until reload. */ }
        return current.ref;
      } catch { return null; }
    }
    return { mark, read, clear };
  }

  // Each value is scoped to this document. Never put the invitation in
  // history.state, storage, a service request beyond preview/join, or a link.
  function entryChoices() {
    let soloGame = null, soloInvite = null;
    return {
      remember({ kind, body }, checked) {
        if (kind === "join") soloInvite = checked ? body.invite_code : null;
        if (kind === "create") soloGame = checked ? body.game_id : null;
      },
      restore({ kind, body }) {
        if (kind === "join") {
          if (soloInvite !== body.invite_code) soloInvite = null;
          return !!soloInvite;
        }
        if (soloGame !== body.game_id) soloGame = null;
        return !!soloGame;
      },
      clear() { soloGame = soloInvite = null; },
    };
  }

  function partnerPlan({ solo, agent, host, compatible, budget }) {
    if (solo) return "这桌只由你出牌，不自动接入助手。入桌后可在桌边开启。";
    if (agent.busy) return "正在核对助手。若授权生效，入桌后可能自动接入并产生用量。";
    if (!agent.approved || !agent.deviceDriverReady || ["error", "stale"].includes(agent.state))
      return "尚未确认助手就绪，可直接入桌。已授权的助手恢复后可能自动接入并消耗额度。";
    if (!compatible) return "当前会话不支持这款游戏，可先手动玩或切换会话。";
    if (agent.seatSlotOccupied) return "助手正在其他席位使用，本桌暂时无法自动接入。";
    if (!agent.autoSeatBinding) return "设备已连接，入桌后需手动接入本席 AI。";
    return (host || "本机助手") + " 将在入桌后尝试接入。" + (agent.usageSupported && budget ? budget : "")
      + (agent.companion?.host === "api" ? "每次评估都可能由 API 服务商计费。" : "评估会消耗宿主额度。");
  }
  // The only reusable history is the one in the currently accepted view.
  // A lost full response must never advance the cursor. No persistence.
  const chatCursors = new WeakMap();
  function chatRequest(previous) {
    return { chat_cursor: chatCursors.get(previous) ?? "v1" };
  }
  function acceptChat(result, previous) {
    const { view, chat_cursor: cursor, chat_unchanged: reuse } = result;
    const valid = typeof cursor === "string" && /^v1\.[a-f0-9]{64}$/.test(cursor);
    if (reuse === true) {
      if (!valid || chatCursors.get(previous) !== cursor || !Array.isArray(previous?.messages) ||
          !view?.viewer_seat_id || view.viewer_seat_id !== previous.viewer_seat_id ||
          !view.room?.room_id || view.room.room_id !== previous.room?.room_id || "messages" in view) {
        chatCursors.delete(previous);
        throw new Error("chat_snapshot_changed");
      }
      view.messages = previous.messages;
    } else if (!Array.isArray(view?.messages)) {
      chatCursors.delete(previous);
      throw new Error("chat_snapshot_missing");
    }
    if (valid) chatCursors.set(view, cursor);
  }
  function seatReadiness(seat, view) {
    if (!seat.connected || seat.leave_requested || seat.sit_out_after_hand) return "";
    if (seat.state === "SIT_OUT") return seat.stack === 0 ? "待补筹" : "已暂离";
    if (view.hand?.status === "active" && seat.in_hand) {
      return seat.state === "SEATED" ? "下手待准备" : seat.state === "READY" ? "下手已准备" : "";
    }
    if (seat.state === "READY") return "已准备";
    if (seat.state === "SEATED") return "待准备";
    return "";
  }

  // 只解释权威给出的门禁。已入座的人数含掉线保留席，不能用它推断发牌资格。
  function readiness(view, canInvite = false) {
    const decision = view.room?.start_decision;
    if (!decision || view.room.hand_active || view.hand?.status === "active") return null;
    const seats = view.seats;
    const me = seats.find(s => s.is_viewer);
    if (!me) return null;
    const first = !view.hand && !view.room.hand_index;
    const min = decision.min_participants ?? 2;
    const total = Math.max(min, seats.length);
    const count = first ? decision.ready_count ?? decision.roster_count : decision.roster_count;
    const pending = me.state === "SEATED";
    const away = me.state === "SIT_OUT";
    const countdown = ["ready_countdown", "ready_countdown_elapsed"].includes(decision.reason);
    const imminent = countdown || ["inter_hand_display", "auto_next_hand"].includes(decision.reason);
    const peers = seats.filter(s => !s.is_viewer && !s.leave_requested);
    const need = Math.max(0, min - (count ?? 0));
    const peer = peers.length === 1 ? peers[0] : null;
    const verb = !peer?.connected ? "重连" : peer.state === "SIT_OUT" ? peer.stack === 0 ? "补筹" : "回桌" : "准备";
    const wait = seats.length < min ? "等待好友入座"
      : peer && Number.isInteger(peer.seat_index) ? "等第 " + (peer.seat_index + 1) + " 席" + verb
      : peers.some(s => s.connected && s.state === "SEATED") ? "还差 " + need + " 人准备"
      : "等待其他玩家回桌";
    const next = me.leave_requested ? "本席正在离桌"
      : away && me.stack === 0 ? "测试筹码用完了 · 座位已保留"
      : away ? "你已暂离 · 回到牌桌即准备"
      : pending ? imminent ? "尚未准备 · 将旁观" : "点「我准备好了」参加" + (first ? "首手" : "下一手")
      : imminent ? first ? "你已准备 · 即将发牌" : "下一手自动开始"
      : wait;
    const seconds = Number.isFinite(decision.remaining_ms) && decision.remaining_ms > 0
      ? Math.ceil(decision.remaining_ms / 1000) : null;
    const hint = countdown ? (seconds ? seconds + " 秒后发牌" : "即将发牌") +
      (pending || away ? " · 未准备将旁观" : count === total ? " · 全员就绪" : " · 已准备者入局")
      : seats.length < min ? canInvite ? "复制邀请，发给好友" : "等待好友入座"
      : pending ? "点「我准备好了」 · " + min + " 人即可开局"
      : away ? next : wait;
    return { first, count, total, next, hint, imminent, seconds };
  }

  const api = Object.freeze({ createShield, invitation, invitationTarget, validSite, localAddress, parseInvitation, previewInfo, roomRules, companionState, usageEvent, entryReceipt, entryChoices, partnerPlan, chatRequest, acceptChat, seatReadiness, readiness });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldRoomTools = api;
})();
