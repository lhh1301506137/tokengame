"use strict";

(function expose() {
  const historyLimit = 12;
  const companion = typeof module === "object" && module.exports
    ? require("../../src/shared/companion-presets.js") : globalThis.TokenGoldCompanion;
  const lessons = {
    timing: "行动建议请尽早给出。局势已变化时，别再提醒我做上一个动作。",
    repeat: "没有新的局势变化时少说两句，别重复之前的判断。",
    style: "保留简短、有梗的风格。先说一个有用的观察，再顺手调侃一句。",
  };
  function capabilities(agent) {
    if (!agent.approved || agent.busy || !agent.deviceDriverReady) return "连接后显示搭档实际可读的内容。档案需保存并重新接入本席才更新。";
    if (agent.companion?.host === "api") return "模型 API · 上桌后每次牌局评估发送本席已知的牌、公开牌况、快捷提问和表情含义，按设置附带内置风格和计算提示。服务商可能计费。聊天原文、自定义人格和文本模块不会发送。";
    if (agent.gameSession?.state === "desktop_test_only") return "桌面测试会话 · 仅供私测，无法参与牌局。";
    if (agent.gameSession?.state === "desktop_game" && agent.companionCards) return "桌面会话 · 本机德扑和炸金花。能看本人已知的牌、最近 8 个动作和回合变化，识别快捷提问和表情。聊天原文、自定义人格和文本模块不会发送到此会话。";
    if (agent.gameSession?.state === "desktop_game") return "桌面会话 · 仅本机德扑。可看自己的底牌、局势及最近 8 个动作或街次变化。能感知聊天事件，读不到聊天原文。人格和成长模块不会发送到此会话。";
    if (!agent.gameSession && !agent.companion) return "当前载体尚未报告可用的牌局能力。";
    const channel = agent.companion?.settings?.source === "game_session" ? "指定的游戏会话" : "独立游戏会话";
    return channel + " · 接入本席后可看自己的底牌、局势和公开对话。" +
      (agent.driverReady && agent.seatProfileRevision ? "本席使用已接入档案中的人格及适用的已启用模块。" : "人格与模块以本席接入时读取的档案为准。");
  }

  // 这里只解释本页已经核准的那一席。草稿只做精确匹配，输出不带玩家文本、
  // 设备名或会话 ID。能公开提问不代表宿主已经接收，更不承诺一定有答复。
  function chatGuide(agent, view, me, allowance, draft) {
    const stop = (label = "") => ({ hand: null, tone: "paused", label });
    if (!me?.is_viewer || !me.seat_id || me.seat_id !== view?.viewer_seat_id ||
        me.public_scope_confirmed !== true || me.leave_requested || !me.connected || !me.ai) return stop();
    const binding = view.model_connection;
    if (view.model_adapter?.attached || binding?.seat_id !== me.seat_id ||
        !["awaiting_host", "host_seen"].includes(binding.state)) return stop();
    if (me.ai.mode !== "ON") return stop("本席搭档已关闭，仍可公开聊天");
    if (!agent.driverReady || !agent.approved || agent.busy || agent.seat !== "active") {
      return stop("本席连接待核对，仍可公开聊天");
    }
    const session = agent.gameSession?.state;
    const api = agent.companion?.host === "api";
    const desktop = session === "desktop_game";
    const limited = desktop || api;
    const label = api ? "API 搭档" : "桌面搭档";
    if (session === "desktop_test_only") return stop("测试会话无法参与牌局");
    if (desktop && !agent.companionCards) return stop("旧版桌面搭档不读聊天，也不识别提问");
    if (me.state === "SIT_OUT") return stop("暂离中，回桌入局后可提问");
    if (allowance?.capped) {
      return stop(allowance.label + (agent.seatUsage?.unknown ? " · 仍有结果待确认" : " · 仍可聊天"));
    }
    if (me.ai.hand_quota_remaining === 0) return stop("本手搭档发言已满，仍可公开聊天");
    if (view.hand?.status !== "active" || !view.hand.hand_id || me.in_hand !== true) {
      return stop(desktop ? "桌面搭档仅在入局后识别提问" : "入局后可用「问 AI」公开提问");
    }
    const note = (label, tone = "info") => ({ hand: view.hand.hand_id, tone, label });
    if (allowance?.refreshing) return note("正在核对调用次数 · 请勿重复提问");
    const direct = agent.seatUsage?.policy?.mode === "on_request";
    const prompt = companion?.questions.find(q => q.text === draft);
    if (prompt) {
      const { active, waiting } = companion.visibleQuestions(view);
      if (prompt === active || prompt === waiting) return note("这句还在处理，再发会重复公开", "warning");
      if (waiting) return note("公开提问将替换等待中的「" + waiting.label + "」", "warning");
      if (allowance?.reserved) return note("公开提问「" + prompt.label + "」· 可能用掉" +
        (allowance.reserved === "session" ? "整场" : "本手") + "最后 1 次", "question");
      return note("公开提问「" + prompt.label + "」· 可能消耗额度", "question");
    }
    if (draft && companion?.questions.some(q => q.text === draft.trim())) {
      return note("首尾有空格，将按普通聊天发送", "warning");
    }
    if (allowance?.reserved) return note((limited ? label + "不读原文" : "普通聊天不触发评估")
      + " · 最后 1 次留给「问 AI」提问");
    if (limited) {
      const emoji = companion?.reactions.find(([text]) => text === draft);
      if (emoji) return note(label + "可识别「" + emoji[1] + "」" + (direct ? " · 不触发提问" : " · 可能评估"));
      return note(direct || !draft ? label + "不读原文 · 请用「问 AI」"
        : label + "不读原文，仍可能评估牌局");
    }
    const readsChat = ["connected", "resume_on_play", "awaiting_first_turn"].includes(session);
    if (direct) return note(readsChat ? "搭档可读对话 · 仅预设提问触发评估" : "仅预设提问触发评估 · 点「问 AI」");
    return note(readsChat ? "搭档可读公开对话，也可以沉默" : "用「问 AI」公开提问，搭档可沉默");
  }

  function netLabel(hand, seatId) {
    const net = hand?.seats.find(seat => seat.seat_id === seatId)?.net;
    if (!Number.isSafeInteger(net)) return "";
    return net === 0 ? "你本手持平" : net > 0 ? "你净赢 +" + net : "你净输 " + net;
  }

  // 只从本页已确认的房间进度继续。引擎先结束、钱包仍在记账时不要跳过这一手。
  function reviewCursor(view) {
    const room = view?.room;
    if (!room?.room_id || !view.viewer_seat_id || !room.game_id || !Number.isSafeInteger(room.hand_index)
        || typeof room.hand_active !== "boolean" || room.hand_index < Number(room.hand_active)) return {};
    return { review_after: room.hand_index - Number(room.hand_active) };
  }

  function recoveryWindow(before, next) {
    const w = next?.review_window;
    if (!w || !before?.room?.room_id || before.room.room_id !== next.room?.room_id ||
        before.room.game_id !== next.room.game_id || before.viewer_seat_id !== next.viewer_seat_id ||
        !Number.isSafeInteger(w.after) || w.after !== reviewCursor(before).review_after ||
        !Number.isSafeInteger(w.through) || w.through !== reviewCursor(next).review_after || w.through <= w.after ||
        w.first !== Math.max(w.after + 1, w.through - historyLimit + 1) || !Array.isArray(w.reviews) ||
        w.reviews.length > historyLimit) return null;
    let previous = w.first - 1;
    const ids = new Set();
    for (const row of w.reviews) {
      if (!Number.isSafeInteger(row?.hand_index) || row.hand_index <= previous || row.hand_index > w.through ||
          !row.hand_id || ids.has(row.hand_id) || !Array.isArray(row.actions) || !Array.isArray(row.seats) ||
          !Number.isSafeInteger(row.seats.find(s => s?.seat_id === next.viewer_seat_id)?.net) ||
          (row.hand_index === before.room.hand_index && row.hand_id !== before.hand?.hand_id) ||
          (row.hand_index === next.room.hand_index && row.hand_id !== next.hand?.hand_id) ||
          (row.hand_index === next.last_review?.hand_index && row.hand_id !== next.last_review.hand_id)) return null;
      ids.add(row.hand_id);
      previous = row.hand_index;
    }
    if (next.last_review?.hand_index === w.through && !ids.has(next.last_review.hand_id)) return null;
    return w;
  }

  function profit(net) {
    return net === 0 ? "持平" : net > 0 ? "净赢 " + net : "净输 " + Math.abs(net);
  }

  function recoveredResult(before, review) {
    const index = before.room.hand_index;
    const label = "第 " + index + " 手";
    if (review?.hand_id !== before.hand.hand_id || review.hand_index !== index || !Array.isArray(review.seats)) return "";
    const me = review.seats.find(s => s?.seat_id === before.viewer_seat_id);
    if (!Number.isSafeInteger(me?.net)) return "";
    const net = profit(me.net);
    // 两款游戏在手内从 revision 1 开始，每次玩家行动加一，街次标记不计。
    // 复盘没有自动行动的原因，不能推断超时。缺失或截断时只报已核实的盈亏。
    const revision = before.hand.revision;
    let verb = "已结算";
    if (review.omitted === 0 && Array.isArray(review.actions) && Number.isSafeInteger(me.seat) && me.seat > 0
        && Number.isSafeInteger(revision) && revision > 0 && ["holdem", "zhajinhua"].includes(before.room.game_id)) {
      const actions = review.actions.filter(step => typeof step?.action === "string").slice(revision - 1);
      const auto = actions.findLast(step => step.seat === me.seat && step.automatic === true);
      if (auto?.action === "fold") verb = "自动弃牌";
      if (auto?.action === "check") verb = "自动过牌";
    }
    return label + verb + "，" + net;
  }

  // 对比同一席位最后成功的投影和恢复后的首个投影。只输出固定词与公有数值。
  function recoverySummary(before, after) {
    const room = before?.room, next = after?.room;
    if (!room?.room_id || room.room_id !== next?.room_id || !room.game_id || room.game_id !== next.game_id
        || !before.viewer_seat_id || before.viewer_seat_id !== after.viewer_seat_id
        || !Number.isSafeInteger(room.hand_index) || room.hand_index < 0
        || !Number.isSafeInteger(next.hand_index) || next.hand_index < room.hand_index) return "";
    const prev = before.hand, hand = after.hand;
    const advanced = next.hand_index > room.hand_index;
    if (!hand?.hand_id || !["active", "complete"].includes(hand.status) || next.hand_index < 1) return "";
    if (advanced ? prev?.hand_id === hand.hand_id : prev?.hand_id !== hand.hand_id) return "";
    if (!advanced && hand.revision < prev.revision) return "";
    const turn = hand.status === "active" && after.action_panel?.is_actor === true;
    if (advanced || hand.status === "complete") {
      if (!advanced && prev?.status !== "active" && !(room.hand_active && !next.hand_active)) return "";
      const status = hand.status === "complete" ? (next.hand_active ? "结算中" : "已结算") : "已开始";
      const current = "第 " + next.hand_index + " 手" + (turn ? "轮到你" : status);
      const w = recoveryWindow(before, after);
      if (next.hand_index - room.hand_index > 1 || (w && w.through > w.after + 1)) {
        const from = room.hand_index === 0 ? "开局前" : "第 " + room.hand_index + " 手";
        const parts = [from + " → " + current];
        if (!w) return parts[0];
        if (w.first > w.after + 1) parts.push("仅核对最近 " + historyLimit + " 手");
        const count = w.reviews.length;
        if (count) {
          const first = w.reviews[0];
          const result = before.hand && recoveredResult(before, first);
          const net = w.reviews.reduce((sum, row) => sum + row.seats.find(s => s.seat_id === after.viewer_seat_id).net, 0);
          if (result && (count === 1 || result.includes("自动"))) parts.push(result);
          if (count > 1) parts.push("本席 " + count + " 手合计" + profit(net));
          else if (!result) parts.push("第 " + first.hand_index + " 手" + profit(net));
        }
        const missed = w.through - w.first + 1 - count;
        if (missed) parts.push(missed + " 手未参局");
        return parts.join(" · ");
      }
      const result = (prev?.status === "active" || room.hand_active) && prev?.hand_id ? recoveredResult(before, after.last_review) : "";
      if (!advanced) return result || current;
      return result ? result + " · " + current : current;
    }
    if (prev.status !== "active") return "";
    const changes = [];
    if (next.game_id === "zhajinhua") {
      if (Number.isSafeInteger(hand.round) && Number.isSafeInteger(prev.round) && hand.round > prev.round)
        changes.push("已到第 " + hand.round + " 轮");
    } else if (next.game_id === "holdem") {
      const streets = ["preflop", "flop", "turn", "river"];
      const from = streets.indexOf(prev.street), to = streets.indexOf(hand.street);
      if (from >= 0 && to > from) changes.push("已到" + ["", "翻牌", "转牌", "河牌"][to]);
    }
    const self = view => view.seats?.find(s => s.seat_id === view.viewer_seat_id)?.hand_status;
    if (self(before) === "active" && self(after) === "folded") changes.push(next.game_id === "holdem" ? "本手已弃牌" : "本手已出局");
    else if (Number.isSafeInteger(prev.pot_total) && prev.pot_total >= 0
        && Number.isSafeInteger(hand.pot_total) && hand.pot_total > prev.pot_total)
      changes.push("底池 " + prev.pot_total + " → " + hand.pot_total);
    if (turn && (changes.length || before.action_panel?.is_actor === false)) changes.push("轮到你");
    else if (before.action_panel?.is_actor === true && after.action_panel?.is_actor === false && !changes.length)
      changes.push("等待其他玩家行动");
    return changes.join(" · ");
  }

  function publicCards(cards) {
    const symbols = { c: "♣", h: "♥", d: "♦", s: "♠" };
    return cards.map(code => code.slice(0, -1).replace(/^T$/, "10") + (symbols[code.at(-1).toLowerCase()] ?? "")).join("  ");
  }

  function describeStep(entry, names, labels, game) {
    if (entry.street) {
      const street = {flop: "翻牌", turn: "转牌", river: "河牌"}[entry.street] ?? entry.street.replace(/^round_(\d+)$/, "第 $1 轮");
      return street + (entry.board?.length ? "  " + publicCards(entry.board) : "");
    }
    const verb = entry.action === "raise" && game === "zhajinhua" ? "加一档" : labels[entry.action] ?? entry.action;
    const paid = entry.paid > 0 ? " " + entry.paid : "";
    if (entry.action === "compare" && names.has(entry.target) && names.has(entry.eliminated)) {
      return names.get(entry.seat) + " 与 " + names.get(entry.target) + " 比牌" + paid + "，" + names.get(entry.eliminated) + " 出局";
    }
    // 德扑的加注目标含本轮已投入的盲注或跟注，paid 只是这一步补入的部分。
    const chips = entry.action === "raise" && game === "holdem"
      ? (Number.isSafeInteger(entry.to) && entry.to >= entry.paid && entry.paid > 0
        ? "到 " + entry.to + "（补 " + entry.paid + "）" : paid ? "（补" + paid + "）" : "")
      : paid;
    return names.get(entry.seat) + " · " + verb + chips + (entry.automatic ? "（自动）" : "");
  }

  function speechStage(street, game) {
    if (typeof street !== "string") return "";
    const names = { preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌" };
    if ((!game || game === "holdem") && Object.hasOwn(names, street)) return names[street];
    const round = /^round_([1-9]|10)$/.exec(street);
    return (!game || game === "zhajinhua") && round ? "第 " + round[1] + " 轮" : "";
  }

  // 气泡和复盘只解释发言时的权威标记，后续牌局变化不改写历史提示。
  function speechBasisLabel(message) {
    if (message.hidden || message.speaker_type !== "SEAT_AI") return "";
    if (message.late === true) {
      const stage = speechStage(message.based_on_street);
      return stage ? "延迟 · 基于" + stage : "延迟";
    }
    switch (message.basis_change) {
      case "wager": return "下注已变";
      case "action": return "已有新动作";
      case "settled": return "基于结算前";
      default: return "";
    }
  }

  function liveSpeechLabel(message) {
    const basis = speechBasisLabel(message);
    if (basis || message.hidden || message.speaker_type !== "SEAT_AI") return basis;
    return message.after_publication === "advanced" ? "发言后局势已变" :
      message.after_publication === "settled" ? "发言后已结算" : "";
  }

  // 起评阶段固定。回看时另算与当前牌局的关系，不用当前阶段补历史，也不承诺建议仍有效。
  function speechReview(message, view) {
    if (!message || message.hidden || message.speaker_type !== "SEAT_AI" ||
        (message.channel != null && message.channel !== "TABLE_PUBLIC")) return null;
    const index = message.hand_index, now = view.room?.hand_index;
    if (!Number.isSafeInteger(index) || index < 0) return null;
    if (!index) return {stage: "开局前", origin: "开局前", state: "未发牌时的发言"};
    const stage = message.based_on_settlement === true ? "结算后"
      : speechStage(message.based_on_street, view.room?.game_id) || "阶段未记录";
    const origin = "第 " + index + " 手 · " + stage;
    const status = view.hand?.status;
    let state = "牌况未确认";
    if (Number.isSafeInteger(now) && (now > index || (now === index && status === "complete"))) {
      state = "该手已结束 · 仅供回顾";
    } else if (now === index && status === "active") {
      const change = liveSpeechLabel(message);
      if (change) state = (message.late ? "发言时已换阶段" : change) + " · 仅供回顾";
      else if (stage !== "结算后" && stage !== "阶段未记录") state = "本手发言 · 以当前牌面为准";
    }
    return {stage, origin, state};
  }

  // 只接受同时可见、互相引用的两行。旧版、局部历史或单边隐藏都仍可独立读原话。
  function pairedSpeech(message, entries, viewer = null) {
    if (message.hidden || !message.seat_id || !message.player_id || !Number.isSafeInteger(message.hand_index) ||
        message.hand_index < 1) return null;
    const question = message.speaker_type === "PLAYER" ? message : entries.get(message.question_sequence);
    const reply = message.speaker_type === "SEAT_AI" ? message : entries.get(message.reply_sequence);
    if (question?.speaker_type !== "PLAYER" || reply?.speaker_type !== "SEAT_AI" || question.hidden || reply.hidden ||
        !Number.isSafeInteger(question.sequence) || !Number.isSafeInteger(reply.sequence) ||
        question.sequence >= reply.sequence || question.reply_sequence !== reply.sequence ||
        reply.question_sequence !== question.sequence || question.hand_index !== reply.hand_index ||
        question.player_id !== reply.player_id || question.seat_id !== reply.seat_id) return null;
    const preset = companion?.questions?.find(item => item.text === question.text);
    if (!preset) return null;
    if (message === question) {
      return { sequence: reply.sequence, label: "查看回复 ↓", title: "查看搭档对「" + preset.label + "」的回复" };
    }
    const link = { sequence: question.sequence, prompt: preset.label, label: "↳ " + preset.text, title: "回到提问「" + preset.text + "」" };
    if (viewer?.seat_id !== reply.seat_id || viewer.player_id !== reply.player_id ||
        viewer.locally_hidden?.player || viewer.locally_hidden?.ai || viewer.locally_hidden?.seat ||
        question.hidden !== false || reply.hidden !== false || question.channel !== "TABLE_PUBLIC" || reply.channel !== "TABLE_PUBLIC") {
      return link;
    }
    // 两条消息都在同一台牌桌服务上记时。不能拿本机的接收时刻相减，也不能推断模型耗时。
    link.mine = true;
    if (Number.isSafeInteger(question.at) && question.at >= 0 && Number.isSafeInteger(reply.at) && reply.at >= question.at) {
      link.waitMs = reply.at - question.at;
      const queue = reply.question_queue_ms, steps = reply.review_steps;
      if (Number.isSafeInteger(steps?.asked) && steps.asked >= 0 && Number.isSafeInteger(steps.start) &&
          steps.asked <= steps.start && Number.isSafeInteger(queue) && queue >= 0 && queue <= link.waitMs) {
        const format = ms => ms < 1000 ? ms + " 毫秒" : ms / 1000 + " 秒";
        link.waitDetail = "排队 " + format(queue) + " · 助手处理 " + format(link.waitMs - queue);
      }
    }
    return link;
  }

  // 提问进度只在本手存在。已回答的旧问题则由两条仍可见的公开发言互相证明。
  // 索引只保留定位和显示状态，原话始终从当前对话取。
  function myQuestions(view, entries) {
    const viewer = view.seats.find(seat => seat.seat_id === view.viewer_seat_id);
    const result = new Map();
    if (!viewer?.player_id || !viewer.seat_id || viewer.locally_hidden?.seat ||
        viewer.locally_hidden?.player || viewer.locally_hidden?.ai) return result;
    const hand = view.room?.hand_index;
    if (!Number.isSafeInteger(hand) || hand < 1) return result;
    for (const answer of entries.values()) {
      if (answer.speaker_type !== "SEAT_AI" || answer.seat_id !== viewer.seat_id ||
          answer.hand_index > hand || !Number.isSafeInteger(answer.question_sequence)) continue;
      const pair = pairedSpeech(answer, entries, viewer);
      if (pair?.mine) result.set(pair.sequence, {reply: answer.sequence, waitMs: pair.waitMs,
        ...(pair.waitDetail && { waitDetail: pair.waitDetail })});
    }
    for (const {sequence, state} of view.question_progress ?? []) {
      const q = entries.get(sequence);
      if (!Number.isSafeInteger(sequence) || q?.speaker_type !== "PLAYER" || q.hand_index !== hand ||
          q.player_id !== viewer.player_id || q.seat_id !== viewer.seat_id || q.channel !== "TABLE_PUBLIC" ||
          q.hidden !== false || q.reply_sequence != null || !companion?.questions?.some(item => item.text === q.text) ||
          !["active","waiting","replaced","closed"].includes(state)) continue;
      result.set(sequence, {phase: state});
    }
    return result;
  }

  // 只提示本手进度。已经公开的回答由「看回复」和「我的问答」展示，
  // 不能在最新回复到达后又把更早一次的未答当成当前状态。
  function questionFeedback(view, entries, questions) {
    if (view.hand?.status !== "active") return null;
    const rows = [];
    for (const [sequence, item] of questions) {
      const message = entries.get(sequence);
      if (message?.hand_index !== view.room.hand_index) continue;
      const prompt = companion.questions.find(q => q.text === message.text);
      if (prompt) rows.push({sequence, phase: item.phase, name: "「" + prompt.label + "」"});
    }
    rows.sort((a,b) => b.sequence-a.sequence);
    const active = rows.find(item => item.phase === "active");
    const current = rows.find(item => item.phase === "waiting") ?? active ?? rows[0];
    if (!current?.phase) return null;
    const { sequence, phase, name } = current;
    const prior = rows[rows.indexOf(current)+1];
    const detail = [];
    if (phase === "waiting" && active) detail.push(active.name + "评估中");
    if (phase === "closed") detail.push("本次已结束，无需等回复再出牌");
    else if (phase === "replaced") detail.push("原话仍公开，搭档不再处理这句");
    else if (prior?.phase === "replaced") detail.push(prior.name + "已被替换");
    if (!detail.length) detail.push("可以继续出牌，计时照常");
    const status = {active:"评估中", waiting:"等待评估", replaced:"已被替换", closed:"未公开回复"};
    return {sequence, phase, title:name + status[phase], detail:detail.join(" · ")};
  }

  function replyTime(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "";
    if (ms < 100) return "不足 0.1 秒";
    return (ms / 1000).toFixed(1) + " 秒";
  }

  function waitSummary(matched) {
    const times = matched.map(row => row.pair.waitMs).filter(Number.isSafeInteger).sort((a,b) => a-b);
    const changed = matched.filter(row => speechBasisLabel(row.reply)).length;
    const labels = ["我的问答 " + matched.length + " 组"];
    if (times.length) {
      const middle = Math.floor(times.length / 2);
      const median = times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
      labels.push((times.length === 1 ? "提问到公开 " : "等待中位数 ") + replyTime(median));
    }
    if (times.length !== matched.length) labels.push((matched.length - times.length) + " 组无计时");
    if (changed) labels.push("评估期间局势有变 " + changed + " 组");
    return labels.join(" · ");
  }

  // 旧手的席号只认开手名单。牌局中途加入、结算后补位的人也可以发言，
  // 即便坐在同一位置、昵称相同，也不能把话记到原参局者名下。
  function reviewChat(messages, handIndex, roster, viewer, onlyMine) {
    const visible = messages.filter(m => m.hand_index === handIndex && !m.hidden);
    const entries = new Map(visible.map(m => [m.sequence, m]));
    const self = roster?.some(s => s.seat_id === viewer?.seat_id) ? viewer : null;
    const links = new Map(), matched = [];
    for (const m of visible) {
      const pair = pairedSpeech(m, entries, self);
      if (!pair) continue;
      links.set(m, pair);
      if (pair.mine) matched.push({ question: entries.get(pair.sequence), reply: m, pair });
    }
    // 全桌沿用原顺序。筛选时按提问顺序把每组问答放在一起，引用号随当前可见列表重排。
    const filtered = !!onlyMine && matched.length > 0;
    const shown = filtered ? matched.sort((a,b) => a.question.sequence - b.question.sequence)
      .flatMap(row => [row.question, row.reply]) : visible;
    const line = new Map(shown.map((m, i) => [m.sequence, i + 1]));
    const lines = shown.map(m => {
      const participant = m.seat_id && roster?.find(s => s.seat_id === m.seat_id);
      const number = participant?.seat ?? (Number.isSafeInteger(m.seat_index) ? m.seat_index + 1 : null);
      const role = roster && !participant ? "旁观" : "";
      const name = [role, number ? "第 " + number + " 席" : "", m.player_nickname]
        .filter(Boolean).join(" · ") || "玩家";
      const who = m.speaker_type === "SEAT_AI" ? name + " 的搭档" + (m.ai_identity?.name && m.ai_identity.name !== "我的 AI" ? "「" + m.ai_identity.name + "」" : "") : name;
      // 引用号指本手可见列表。即使隐藏了前面的发言，也不会跳号或暴露隐藏条数。
      const pair = links.get(m);
      const reply = pair?.prompt ? "回应第 " + line.get(pair.sequence) + " 条「" + pair.prompt + "」" : "";
      const wait = pair?.waitMs === undefined ? "" : "提问后 " + replyTime(pair.waitMs);
      if (filtered) {
        const role = m.speaker_type === "PLAYER" ? "你" : "搭档";
        const heading = [role, wait, speechBasisLabel(m)].filter(Boolean).join(" · ");
        return heading + "\n" + m.text;
      }
      const context = [reply, speechBasisLabel(m), wait].filter(Boolean).join(" · ");
      return who + (m.seat_departed ? "（已离桌）" : "") + (context ? "（" + context + "）" : "") + " · " + m.text;
    });
    const speeches = shown.filter(m => m.speaker_type === "SEAT_AI" && m.review_steps).map(m => m.sequence);
    return { lines, filtered, speeches, count: matched.length, summary: matched.length ? waitSummary(matched) : "" };
  }

  // 只用这次复盘可见的发言，消息定位与牌局步骤同手核对。整手聊天仍可单独翻阅。
  function speechScenes(hand, frames, messages, sequences, me, index) {
    if (!frames?.length || frames.length !== hand.actions.length + 1 || !hand.hand_id ||
        !Number.isSafeInteger(index) || index < 0 || index >= frames.length) return [];
    const entries = new Map(), scenes = [];
    for (const m of messages) {
      if (m.hand_index === hand.hand_index) entries.set(m.sequence, entries.has(m.sequence) ? null : m);
    }
    const chair = new Map(hand.seats.map(s => [s.seat, "第 " + s.seat + " 席"]));
    const game = frames[0].street === "preflop" ? "holdem" : "zhajinhua";
    function caption(i) {
      const action = hand.actions[i - 1];
      return action?.action === "raise" ? describeStep(action, chair, {raise:"加注"}, game) : frames[i].label;
    }
    function describe(i) {
      const f = frames[i];
      const head = [i ? "第 " + i + " 步" : "开局", f.stage, "累计投入 " + f.invested];
      if (i === hand.actions.length) head.push("已结算");
      return head.join(" · ") + (f.cards.length ? "\n" + publicCards(f.cards) : "");
    }
    for (const sequence of sequences) {
      const m = entries.get(sequence);
      const steps = m?.review_steps;
      if (!Number.isSafeInteger(sequence) || sequence < 1 || m?.speaker_type !== "SEAT_AI" ||
          m.hidden !== false || m.channel !== "TABLE_PUBLIC" || !m.text || !m.seat_id ||
          steps?.hand_id !== hand.hand_id) continue;
      const seats = hand.seats.filter(s => s.seat_id === m.seat_id);
      if (seats.length !== 1 || !Number.isInteger(m.seat_index) || seats[0].seat !== m.seat_index + 1) continue;
      const mine = me?.seat_id === m.seat_id;
      if (mine && (me.locally_hidden?.ai || me.locally_hidden?.seat)) continue;
      const { start, published } = steps;
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(published) ||
          published < start || published > index || m.based_on_street !== frames[start].street ||
          m.late !== (frames[start].street !== frames[published].street)) continue;
      const seat = seats[0].seat;
      const speaker = seat + " 席" + (mine ? " · 我的搭档" : " · 搭档") + (m.seat_departed ? "（已离桌）" : "");
      const changed = frames.slice(start + 1, published + 1);
      // 不评价是否采纳建议。只取这席发言后到当前可见步骤内的首个动作，自动行动保留标记。
      const next = frames.findIndex((f, i) => i > published && i <= index && f.actor === seat);
      const owner = mine && !m.seat_departed && me.is_viewer === true && me.player_id &&
        me.player_id === m.player_id && me.seat_index === m.seat_index;
      const decision = owner ? frames.findIndex((frame, step) => step > published && step <= index &&
        frame.actor === seat && !hand.actions[step - 1].automatic) : -1;
      scenes.push({ sequence, speaker, quote:m.text, ...(decision > 0 && { decision }),
        start: describe(start) + "\n" + caption(start),
        post: changed.length ? describe(published) : "牌局未变",
        between: changed.map((_, n) => caption(start + n + 1)).join("\n"),
        follow: next < 0 ? "" : "第 " + next + " 步 · " + caption(next) });
    }
    return scenes;
  }

  // 只对照已验证的公开帧。聊天序号、等待时长都不能换算成行动位置。
  function promptTiming(hand, frames, answer, labels, game, chair) {
    const { asked, start, published } = answer.review_steps;
    const known = Number.isSafeInteger(asked) && asked >= 0 && asked <= start;
    const details = [], waitingSteps = [];
    const names = new Map(hand.seats.map(s => [s.seat, s.seat === chair ? "你" : s.seat + " 席"]));
    function step(i) {
      return "第 " + i + " 步 · " + describeStep(hand.actions[i - 1], names, labels, game);
    }
    function span(title, from, to) {
      if (to <= from) return;
      // 短间隔逐步列出。较长时突出本人的出牌和街次变化，完整记录仍可逐步回看。
      const changes = [];
      for (let i = from + 1; i <= to; i++) {
        if (to - from <= 4 || frames[i].actor === chair || frames[i].street !== frames[i - 1].street) changes.push(step(i));
      }
      if (to === from + 1) details.push(title + " · " + step(to));
      else {
        const partial = changes.length < to - from ? "（节选）" : "";
        details.push(title + " · 共 " + (to - from) + " 步" + partial + "\n" + (changes.length ? changes.join("\n") : step(to)));
      }
    }
    if (known) {
      if (asked === published) details.push("提问到回复 · " + frames[asked].stage + "，牌局未变");
      else {
        details.push("提问时 · " + frames[asked].stage + (asked ? " · 第 " + asked + " 步后" : " · 开局"));
        span("排队期间", asked, start);
      }
    } else details.push("提问时的牌局步骤未记录");
    span("评估期间", start, published);
    if (start !== published || !known || asked !== start) {
      details.push("公开时 · " + frames[published].stage + (published === hand.actions.length ? " · 已结算" : ""));
    }
    const next = frames.findIndex((f, i) => i > published && f.actor === chair);
    if (next > 0) details.push("回复后 · " + step(next));
    // 提问发生在 asked 步之后。回复公开时，published 步已经结束。
    // 不把之前的行动、自动行动或发言后的下一次选择算成等待期间的决定。
    if (known) for (let i = asked + 1; i <= published; i++) {
      if (frames[i].actor === chair && !hand.actions[i - 1].automatic) waitingSteps.push(i);
    }
    return { details, ...(waitingSteps.length && { waitingSteps }) };
  }

  // 只在选中手的最后一步展示。已答依赖可见双向引用，未答依赖本人当手进度。
  // 不把聊天、进度或时间差存入历史手牌、成长笔记和可分享的回放。
  function reviewPrompts(view, hand, frames, scenes, labels) {
    const me = view.seats.find(s => s.seat_id === view.viewer_seat_id);
    if (!hand?.hand_id || !Number.isSafeInteger(hand.hand_index) || hand.hand_index < 1 ||
        me?.is_viewer !== true || !me.player_id || !Number.isSafeInteger(me.seat_index) ||
        hand.seats.filter(s => s.seat_id === me.seat_id || s.seat === me.seat_index + 1).length !== 1 ||
        !hand.seats.some(s => s.seat_id === me.seat_id && s.seat === me.seat_index + 1)) return [];
    const entries = new Map(), duplicate = new Set();
    for (const msg of view.messages) {
      if (!Number.isSafeInteger(msg.sequence) || msg.sequence < 1) continue;
      if (entries.has(msg.sequence)) duplicate.add(msg.sequence);
      entries.set(msg.sequence, msg);
    }
    for (const key of duplicate) entries.delete(key);
    const progress = view.room.hand_index === hand.hand_index && view.hand?.hand_id === hand.hand_id &&
      view.hand.status === "complete" && !view.room.hand_active ? view.question_progress : undefined;
    const questions = myQuestions({...view, question_progress:progress}, entries);
    const own = m => m?.hand_index === hand.hand_index && !m.seat_departed && m.seat_index === me.seat_index;
    const rows = [];
    for (const [key, item] of questions) {
      const q = entries.get(key);
      if (!own(q)) continue;
      if (item.phase) {
        rows.push({ key, question:q.text, phase:item.phase });
        continue;
      }
      const answer = entries.get(item.reply);
      if (!own(answer) || !answer.text || (answer.review_steps && answer.review_steps.hand_id !== hand.hand_id)) continue;
      const scene = !hand.omitted && scenes.find(s => s.sequence === item.reply);
      const timing = scene ? promptTiming(hand, frames, answer, labels, view.room.game_id, me.seat_index + 1)
        : { details:[speechBasisLabel(answer), "缺少完整的行动对照"].filter(Boolean) };
      if (item.waitDetail) timing.details.unshift(item.waitDetail);
      rows.push({ key, question:q.text, phase:"answered", answer:answer.text, wait:replyTime(item.waitMs),
        ...timing, ...(scene && { jump:item.reply }) });
    }
    return rows.sort((a,b) => a.key - b.key);
  }

  function reviewLines(messages, handIndex, roster) {
    return reviewChat(messages, handIndex, roster, null, false).lines;
  }

  function reviewNames(roster, seats) {
    const names = new Map();
    for (const seat of roster) {
      const active = seats.find(s => s.seat_id === seat.seat_id);
      // 离席后无法从当前座位读回本人的隐藏偏好。只显示原桌号，避免恢复已隐藏的旧昵称。
      const suffix = !active ? "（已离桌）" : active.locally_hidden?.seat || !seat.nickname ? "" : " · " + seat.nickname;
      names.set(seat.seat, seat.seat + " 席" + suffix);
    }
    return names;
  }

  // 只复制数字和固定标签。不能依据公开消息推断模型身份或对端是否看到。
  function receipt(history, viewer, messages) {
    const seen = new Map();
    for (const m of messages) {
      if (m.speaker_type !== "SEAT_AI" || m.hidden || !m.seat_id) continue;
      if (!seen.has(m.hand_index)) seen.set(m.hand_index, new Set());
      seen.get(m.hand_index).add(m.seat_id);
    }
    const hands = [];
    let total = 0;
    for (const hand of history) {
      const self = hand.seats.find(s => s.seat_id === viewer);
      if (!self || !Number.isSafeInteger(self.net) || !Number.isSafeInteger(hand.hand_index)) continue;
      const speakers = hand.seats.filter(s => seen.get(hand.hand_index)?.has(s.seat_id));
      hands.push("第 " + hand.hand_index + " 手 · 本席 " + (self.net > 0 ? "+" : "") + self.net +
        " · 可见 AI 发言席数 " + speakers.length + "/" + hand.seats.length);
      total += self.net;
    }
    const summary = "最近记录 " + hands.length + " 手 · 本席合计 " + (total > 0 ? "+" : "") + total;
    return { summary, text: ["TokenGold 本页试玩摘要（按手号统计，未验证模型来源）", summary, ...hands].join("\n") };
  }

  // 只解释本帧合法动作。跟注额是本次实付，不能拿目标总额、底价或底池推算。
  function turnContext(view, ms) {
    const { hand, action_panel: panel } = view;
    if (!panel?.is_actor || !panel.legal_actions?.length || hand?.status !== "active" || (ms != null && !(ms > 0)) ||
        !hand.hand_id || !Number.isSafeInteger(hand.revision) ||
        hand.hand_id !== panel.hand_id || hand.revision !== panel.expected_revision) return null;
    const stage = Number.isSafeInteger(hand.round) && hand.round > 0 ? "第 " + hand.round + " 轮"
      : ({ preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌" })[hand.street] ?? "";
    const call = panel.legal_actions.find(action => action.type === "call");
    const check = panel.legal_actions.some(action => action.type === "check");
    const offer = check ? "可过牌" : Number.isSafeInteger(call?.amount) && call.amount > 0
      ? "跟注 " + call.amount + (call.all_in === true ? "（全下）" : "") : "";
    return { stage, offer, label: [stage, offer].filter(Boolean).join(" · ") };
  }

  function risk(panel, type, to) {
    const allIn = panel.legal_actions.find(action => action.type === "all_in");
    const short = type === "call" && panel.legal_actions.some(a => a.type === "call" && a.all_in === true);
    if (short || type === "all_in" || (["bet", "raise"].includes(type) && Number.isSafeInteger(to) && allIn?.to === to)) {
      const callAmount = panel.legal_actions.find(a => a.type === "call")?.amount;
      return { title: short ? "跟注 " + callAmount + "，投入全部筹码？" : "确认全下到 " + to + "？",
        why: "你将投入桌上的全部剩余筹码。本手结束前不能撤回。", confirm: short ? "确认跟注全下" : "确认全下" };
    }
    if (type === "fold" && panel.legal_actions.some(a => a.type === "check")) {
      return { title: "现在可以免费过牌", why: "弃牌会放弃本手争夺底池的机会。返回行动区可以选择过牌。", confirm: "仍然弃牌" };
    }
    return null;
  }

  function compareChoices(panel, seats) {
    if (!panel?.is_actor || !Array.isArray(panel.legal_actions) || !Array.isArray(seats)) return [];
    const targets = [];
    for (const action of panel.legal_actions) {
      if (action.type !== "compare") continue;
      const id = action.target_player_id;
      const seat = seats.find(s => s.player_id === id);
      if (typeof id !== "string" || !id || !seat || seat.is_viewer || !seat.in_hand || seat.hand_status === "folded"
        || !Number.isSafeInteger(seat.seat_index) || seat.seat_index < 0 || !Number.isSafeInteger(action.amount)
        || action.amount < 1 || targets.some(t => t.index === seat.seat_index || t.id === id)) return [];
      const nickname = seat.locally_hidden?.seat ? "已隐藏" : seat.player_identity?.nickname || "玩家";
      targets.push({ id, index: seat.seat_index, label: "第 " + (seat.seat_index + 1) + " 席 · " + nickname,
        amount: action.amount });
    }
    return targets.sort((a,b) => a.index-b.index);
  }

  // Project only what changes the decision to leave. Chat, private cards and
  // routine heartbeat revisions must neither appear here nor invalidate consent.
  function exitPlan(view, live, remaining) {
    const seat = view?.seats?.find(s => s.is_viewer);
    if (!seat || (view.viewer_seat_id && view.viewer_seat_id !== seat.seat_id)) return null;
    const room = view.room, hand = view.hand;
    const settled = hand?.status === "complete" && !room?.hand_active;
    const playing = hand?.status === "active" && seat.in_hand === true;
    const folded = playing && seat.hand_status === "folded";
    const allIn = playing && !folded && seat.all_in === true;
    const actor = playing && !folded && !allIn && view.action_panel?.is_actor === true;
    const expired = actor && Number.isFinite(remaining) && remaining <= 0;
    const current = live && !expired && !(hand?.status === "complete" && room?.hand_active);
    const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
    const stack = current ? count(seat.stack) : null;
    const stake = current && playing ? count(seat.committed_this_hand) : null;
    const handNo = count(room?.hand_index);
    const round = handNo ? "第 " + handNo + " 手" : "开局前";
    const phase = !live ? "连接中断" : expired ? "等待行动结果" : !current ? "正在结算"
      : seat.leave_requested ? "已请求离桌" : folded ? "已弃牌" : allIn ? "已全下"
      : actor ? "轮到你" : playing ? "本手进行中" : settled ? "已结算"
      : seat.state === "SIT_OUT" ? "已暂离" : hand?.status === "active" ? "本手未参与" : "等待开局";
    const situation = current ? round + " · " + phase : phase;
    const time = current && actor && Number.isFinite(remaining)
      ? "还剩 " + Math.ceil(remaining / 1000) + " 秒" : "";
    const numbers = [stack !== null ? "桌上剩余 " + stack : "", stake !== null ? "本手已投 " + stake : ""]
      .filter(Boolean).join("  ·  ");
    const outcome = !current ? "桌况尚未确认。建议先返回牌桌，等同步后再决定。"
      : seat.leave_requested ? "上次离桌仍在处理中，重复确认不会提前结算。"
      : folded ? "你已弃牌，已投入的筹码留在底池。"
      : allIn ? "你已全下，离桌后仍参与本手结算。"
      : playing ? "离桌后，若本手仍需你行动，将自动弃牌。"
      : "离桌将释放座位，无法用原席位恢复。";
    const refund = !seat.player_identity ? "" : !current ? "筹码以牌桌实际结算为准。"
      : playing ? "本手结束后，剩余测试筹码退回钱包。" : "按离桌时的实际余额退回测试钱包。";
    const offer = current && !seat.leave_requested && !seat.sit_out_after_hand && seat.state !== "SIT_OUT" && stack !== 0;
    const version = JSON.stringify([live, expired, handNo, hand?.hand_id, hand?.street, phase, stack, stake,
      !!seat.player_identity, !!seat.leave_requested, offer, actor, playing, folded, allIn,
      seat.participation_version]);
    return { situation, time, numbers, outcome, refund, offer, actor: current && actor, version };
  }

  // Local data decisions share a nonblocking dialog. Its text never needs the
  // draft, hand history, seat token or details of a model connection.
  function localPrompt(el, returnToTable) {
    const modal = el("local-choice"), yes = el("local-accept"), cancel = el("local-cancel");
    const status = el("local-change"), message = el("local-message"), title = el("local-title");
    const turn = el("local-turn"), resume = el("local-return"), clock = el("local-clock");
    let waiting = null;
    function finish(approved = false) {
      if (!waiting) return;
      const { resolve } = waiting;
      waiting = null;
      if (modal.open) modal.close();
      title.textContent = message.textContent = yes.textContent = clock.textContent = "";
      yes.disabled = true;
      status.hidden = turn.hidden = resume.hidden = true;
      resolve(approved);
    }
    function update() {
      if (!waiting) return null;
      let active;
      try { active = waiting.read(); } catch { active = null; }
      if (!active || !active.valid) waiting.stale = true;
      status.hidden = !waiting.stale;
      yes.disabled = waiting.stale;
      const cue = active?.turn ?? "";
      if (clock.textContent !== cue) clock.textContent = cue;
      turn.hidden = !cue;
      resume.hidden = !active?.canReturn;
      return active;
    }
    cancel.addEventListener("click", () => finish());
    yes.addEventListener("click", () => {
      if (update()?.valid && !waiting.stale) finish(true);
    });
    resume.addEventListener("click", () => {
      if (!update()?.canReturn) return;
      finish();
      returnToTable();
    });
    modal.addEventListener("cancel", e => { e.preventDefault(); finish(); });
    modal.addEventListener("close", () => { if (!modal.open) finish(); });
    return {
      update, close: () => finish(),
      ask({ heading, detail, action, danger }, read) {
        if (waiting) return Promise.resolve(false);
        title.textContent = heading;
        message.textContent = detail;
        yes.textContent = action;
        yes.dataset.danger = String(!!danger);
        return new Promise(resolve => {
          waiting = { read, resolve, stale:false };
          if (!update()?.valid) return finish();
          try { modal.showModal(); } catch { finish(); }
        });
      },
    };
  }

  function exitPrompt(el) {
    const modal = el("seat-exit");
    const fields = ["situation", "time", "numbers", "outcome", "refund"];
    const submit = el("exit-confirm"), recheck = el("exit-recheck");
    let pending = null;
    function end(choice = null) {
      if (!pending) return;
      const { resolve, version } = pending;
      pending = null;
      if (modal.open) modal.close();
      for (const field of fields) el("exit-" + field).textContent = "";
      submit.disabled = true;
      recheck.checked = false;
      recheck.hidden = el("exit-change").hidden = true;
      resolve(choice ? { choice, version } : null);
    }
    function update(acknowledge = null) {
      if (!pending) return;
      const next = pending.read();
      if (!next) return end();
      if (pending.version !== next.version) {
        pending.version = next.version;
        pending.review = true;
        pending.changed = true;
      } else if (acknowledge !== null && pending.review) pending.changed = !acknowledge;
      for (const field of fields) {
        const node = el("exit-" + field);
        if (node.textContent !== next[field]) node.textContent = next[field];
        node.hidden = !next[field];
      }
      const back = next.actor ? "回去行动" : "留在牌桌";
      if (el("exit-back").textContent !== back) el("exit-back").textContent = back;
      el("exit-sit").hidden = !next.offer;
      // Keep the acknowledgement in place. A second tap must not land on Leave.
      recheck.hidden = el("exit-change").hidden = !pending.review;
      recheck.checked = pending.review && !pending.changed;
      submit.disabled = pending.changed;
      return next;
    }
    el("exit-back").addEventListener("click", () => end("back"));
    el("exit-sit").addEventListener("click", () => { if (update()?.offer) end("sit"); });
    recheck.addEventListener("change", () => update(recheck.checked));
    submit.addEventListener("click", () => {
      // Re-read even if the last render still had an enabled button.
      if (update() && !pending.changed) end("exit");
    });
    modal.addEventListener("cancel", event => { event.preventDefault(); end(); });
    modal.addEventListener("close", () => { if (!modal.open) end(); });
    return {
      update: () => { update(); }, close: () => end(),
      ask(read) {
        if (pending) return Promise.resolve(null);
        const initial = read();
        if (!initial) return Promise.resolve(null);
        return new Promise(resolve => {
          pending = { resolve, read, version: initial.version, review: false, changed: false };
          if (!update()) return;
          try { modal.showModal(); } catch { end(); }
        });
      },
    };
  }

  function riskPrompt(el) {
    const modal = el("action-risk");
    const choices = el("compare-targets");
    let current = null;
    function end(ok = false) {
      if (!current) return;
      const { resolve } = current;
      current = null;
      if (modal.open) modal.close();
      choices.hidden = true;
      choices.textContent = "";
      el("risk-confirm").hidden = false;
      resolve(ok);
    }
    el("risk-confirm").addEventListener("click", () => { if (!current?.targets) end(true); });
    el("risk-cancel").addEventListener("click", () => end());
    modal.addEventListener("cancel", () => end());
    function update(panel, ms, seats) {
      if (!current) return;
      if (!panel?.is_actor || current.hand !== panel.hand_id || current.rev !== panel.expected_revision || ms === 0) return end();
      if (current.targets && JSON.stringify(current.targets) !== JSON.stringify(compareChoices(panel, seats))) return end();
      el("risk-time").textContent = Number.isFinite(ms) ? "约剩 " + Math.ceil(ms / 1000) + " 秒，倒计时仍在继续" : "倒计时仍在继续";
    }
    return {
      update, close: () => end(),
      choose(panel, ms, seats) {
        const targets = compareChoices(panel, seats);
        if (current || !targets.length || ms === 0) return Promise.resolve(false);
        el("risk-title").textContent = "与谁比牌？";
        el("risk-explain").textContent = "点选对手后立即扣除所示筹码。输家本手出局，平手由发起方出局。";
        el("risk-confirm").hidden = true;
        choices.hidden = false;
        choices.textContent = "";
        for (const target of targets) {
          const button = choices.ownerDocument.createElement("button");
          button.type = "button";
          button.dataset.targetSeat = String(target.index + 1);
          const name = choices.ownerDocument.createElement("span");
          name.textContent = target.label;
          const cost = choices.ownerDocument.createElement("strong");
          cost.textContent = "比牌 " + target.amount;
          button.append(name, cost);
          button.addEventListener("click", () => { if (current?.targets === targets) end(target.id); });
          choices.append(button);
        }
        modal.showModal();
        return new Promise(resolve => {
          current = { resolve, targets, hand: panel.hand_id, rev: panel.expected_revision };
          update(panel, ms, seats);
        });
      },
      ask(details, panel, ms) {
        if (current || ms === 0) return Promise.resolve(false);
        el("risk-title").textContent = details.title;
        el("risk-explain").textContent = details.why;
        el("risk-confirm").textContent = details.confirm;
        modal.showModal();
        return new Promise(resolve => {
          current = { resolve, hand: panel.hand_id, rev: panel.expected_revision };
          update(panel, ms);
        });
      },
    };
  }

  function mount({ el, labels, addNote, describeProfile, watch, showFeedback, showDistribution, getSpeechFrames,
    getDecisions, rehearseDecision, showWorkspace, forgetDecision, reviewing }) {
    const dlg = el("hand-review"), picker = el("review-choice"), note = el("review-note");
    const open = el("open-review"), launch = el("review-draft"), help = el("review-help");
    const focus = el("table-focus"), shell = el("workspace-shell");
    const history = new Map(), notes = new Map(), deciders = new Map();
    const crosscheck = globalThis.TokenGoldReviewCheck?.mount(el);
    const filter = el("review-questions"), timing = el("review-timing");
    let onlyMine = false;
    function setFilter(chat) {
      onlyMine = !!chat?.filtered;
      filter.hidden = !chat?.count;
      filter.setAttribute("aria-pressed", String(onlyMine));
      filter.textContent = onlyMine ? "查看全部对话" : "只看我的问答";
      timing.textContent = chat?.summary ?? "";
      timing.hidden = !timing.textContent;
      el("review-clock-note").hidden = !onlyMine;
      el("review-chat").classList.toggle("my-questions", onlyMine);
    }
    filter.addEventListener("click", () => {
      if (!dlg.open || filter.hidden || !history.has(selected)) return;
      onlyMine = !onlyMine;
      draw();
      el("review-chat").scrollTop = 0;
    });
    let view, index = 0, selected = "", pendingNote = null;
    function focusMode(on) {
      shell.classList.toggle("playing-focus", on);
      focus.setAttribute("aria-pressed", String(on));
      focus.textContent = on ? "退出专注" : "专注模式";
    }
    const options = focus.closest("details");
    focus.addEventListener("click", () => {
      focusMode(!shell.classList.contains("playing-focus"));
      options.open = false;
    });
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape" || dlg.open) return;
      if (options.open) options.open = false;
      else focusMode(false);
    });
    document.addEventListener("click", e => { if (!options.contains(e.target)) options.open = false; });

    function lines(root, items) {
      const key = JSON.stringify(items);
      if (root._shown === key) return;
      root._shown = key;
      root.replaceChildren(...items.map(value => {
        const li = document.createElement("li");
        li.textContent = value;
        return li;
      }));
    }
    let currentDecider = null;
    function showDecider(info) {
      // Don't collapse an expanded explanation on each heartbeat. Only the
      // sanitized current-hand comparison lives beside the temporary log.
      if (info && currentDecider === info) return;
      currentDecider = info;
      const root = el("review-decider");
      root.hidden = !info;
      root.textContent = "";
      if (!info) return;
      const heading = "摊牌看点 · " + info.reason;
      if (!info.comparisons?.length) root.textContent = heading;
      else globalThis.TokenGoldHandGuide.showComparison(root, info.comparisons,
        seat => seat + " 席" + (seat === info.me ? " · 你" : ""), heading);
    }
    const context = el("review-context");
    const rehearse = el("context-rehearse"), status = el("context-status");
    let chosenSpeech = null, decisionStep = null, destination = null, error = "";
    const prompts = el("review-prompts"), promptList = el("prompt-list");
    const promptSummary = el("prompt-summary"), backToPrompt = el("context-return");
    let promptKey = "", jumpedFrom = null;
    const jumpButtons = new Map(), waitingControls = new Map();
    function waitingTrial(li, handId, key, jump, steps) {
      const group = document.createElement("div");
      group.className = "prompt-trial";
      const label = document.createElement("span");
      label.textContent = "这次你先出了牌";
      group.append(label);
      let picker;
      if (steps.length > 1) {
        picker = document.createElement("select");
        picker.setAttribute("aria-label", "选择等待第 " + jumpButtons.size + " 条回复期间的决定");
        for (const step of steps) picker.append(new Option("第 " + step + " 步前", String(step)));
        picker.value = String(steps[0]);
        group.append(picker);
      }
      const trial = document.createElement("button");
      trial.type = "button";
      trial.className = "prompt-rehearse";
      trial.textContent = picker ? "在工作室试调" : "回到第 " + steps[0] + " 步前试调";
      group.append(trial);
      const hint = document.createElement("small");
      hint.setAttribute("role", "status");
      group.append(hint);
      li.append(group);
      const blocked = occupied() || !!pendingNote;
      trial.disabled = !!blocked;
      if (picker) picker.disabled = !!blocked;
      hint.textContent = pendingNote ? "正在处理笔记…" : blocked ? "请在本手结束后试调。" : "仅用当时的公开局面，不调用模型。";
      waitingControls.set(jump, { trial, picker });
      trial.addEventListener("click", () => {
        if (!dlg.open || !prompts.open || prompts.hidden || pendingNote || trial.disabled ||
            handId !== selected || waitingControls.get(jump)?.trial !== trial) return;
        const step = picker ? Number(picker.value) : steps[0];
        if (!steps.includes(step)) return;
        startTrial({ sequence:jump, prompt:key, step, previous:chosenSpeech, expanded:context.open }, hint);
      });
    }
    function renderPrompts(rows, handId) {
      const signature = rows.length ? JSON.stringify([handId, rows, occupied(), !!pendingNote]) : "";
      if (promptKey === signature) return;
      promptKey = signature;
      prompts.hidden = !rows.length;
      if (!rows.length) prompts.open = false;
      const counts = new Map();
      jumpButtons.clear();
      waitingControls.clear();
      const focused = document.activeElement;
      const children = rows.map(({ key, question, phase, answer, wait, details, jump, waitingSteps }) => {
        const li = document.createElement("li");
        li.setAttribute("data-phase", phase);
        function add(tag, text) {
          const node = document.createElement(tag);
          node.textContent = text;
          li.append(node);
          return node;
        }
        counts.set(phase, (counts.get(phase) || 0) + 1);
        add("strong", question);
        const badge = {answered:"已公开回复", active:"评估中", waiting:"等待评估", replaced:"已被替换", closed:"未公开回复"};
        add("span", badge[phase] + (wait ? " · " + wait : ""));
        if (answer) add("blockquote", answer);
        for (const text of details ?? []) add("p", text);
        if (jump) {
          const button = add("button", "对照牌局");
          button.type = "button";
          button.className = "prompt-jump";
          button.setAttribute("aria-controls", "review-context");
          button.setAttribute("aria-label", "对照第 " + (jumpButtons.size + 1) + " 条回复时的牌局");
          jumpButtons.set(jump, button);
          button.addEventListener("click", () => {
            if (!dlg.open || !prompts.open || handId !== selected || jumpButtons.get(jump) !== button) return;
            chosenSpeech = jumpedFrom = jump;
            draw();
            if (chosenSpeech !== jump || context.hidden || backToPrompt.hidden) return;
            context.open = true;
            backToPrompt.focus();
            context.scrollIntoView({block:"nearest"});
          });
          if (waitingSteps && getDecisions && rehearseDecision && showWorkspace) {
            waitingTrial(li, handId, key, jump, waitingSteps);
          }
        }
        return li;
      });
      const summary = ["我的提问 " + rows.length + " 条"];
      for (const [key, label] of [["answered","已回复"],["replaced","已替换"],["closed","未公开回复"],["active","评估中"],["waiting","等待中"]]) {
        if (counts.has(key)) summary.push(label + " " + counts.get(key));
      }
      promptSummary.textContent = rows.length ? summary.join(" · ") : "";
      const refocus = promptList.contains?.(focused) && prompts.open;
      promptList.replaceChildren(...children);
      if (refocus) promptSummary.focus();
    }
    function clearPrompts() {
      renderPrompts([]);
      jumpedFrom = null;
      backToPrompt.hidden = true;
    }
    backToPrompt.addEventListener("click", () => {
      if (!dlg.open || !context.open || !jumpedFrom || backToPrompt.hidden) return;
      const button = jumpButtons.get(jumpedFrom);
      if (button && !prompts.hidden) {
        prompts.open = true;
        button.focus();
        button.scrollIntoView({block:"center"});
      }
    });
    function occupied() {
      if (!view || view.action_panel.is_actor) return true;
      const me = view.seats.find(s => s.seat_id === view.viewer_seat_id && s.is_viewer === true);
      if (!me || me.leave_requested) return true;
      // 只排定本手后暂离仍需等结算。已坐出且确实未参局时，其他人开局不影响复盘。
      const watching = me.state === "SIT_OUT" && me.in_hand === false;
      return !watching && (view.hand?.status === "active" || view.room.hand_active);
    }
    // 只记位置，返回时按当前可见的发言重新定位。离桌、换席、隐藏、记录过期即失效。
    function locate(target) {
      const hand = history.get(target.key);
      if (!hand || !view || occupied() || view.room.room_id !== target.room ||
          view.room.game_id !== target.game || view.viewer_seat_id !== target.viewer) return;
      const me = view.seats.find(s => s.seat_id === target.viewer);
      const chat = reviewChat(view.messages, hand.hand_index, hand.seats, me, target.filtered);
      if (!chat.speeches.includes(target.sequence)) return;
      const frames = getSpeechFrames?.(hand, target.game);
      const [scene] = speechScenes(hand, frames, view.messages, [target.sequence], me, target.index);
      if (target.prompt) {
        if (!scene || target.index !== hand.actions.length) return;
        const match = reviewPrompts(view, hand, frames, [scene], labels).find(row =>
          row.key === target.prompt && row.jump === target.sequence);
        if (!match?.waitingSteps?.includes(target.step)) return;
        return { hand, mine:me.seat_index + 1 };
      }
      if (scene?.decision && scene.decision === target.step) return { hand, mine: me.seat_index + 1 };
    }
    function discardDestination() {
      destination = null;
      forgetDecision?.();
    }
    function returnToSpeech() {
      const target = destination;
      if (!target || dlg.open || !locate(target)) return false;
      destination = null;
      showWorkspace("game");
      picker.value = selected = target.key;
      onlyMine = target.filtered;
      index = target.index;
      chosenSpeech = target.prompt ? target.previous : target.sequence;
      note.value = notes.get(selected) ?? "";
      help.textContent = describeProfile();
      error = "";
      draw();
      context.open = target.prompt ? target.expanded && !context.hidden : true;
      dlg.showModal();
      if (target.prompt) {
        prompts.open = true;
        const { trial, picker } = waitingControls.get(target.sequence);
        if (picker) picker.value = String(target.step);
        trial.focus();
        trial.scrollIntoView({block:"nearest"});
      } else rehearse.focus?.();
      return true;
    }
    rehearse.addEventListener("click", () => {
      if (!dlg.open || !context.open || context.hidden || rehearse.hidden || rehearse.disabled ||
          !chosenSpeech || pendingNote || !rehearseDecision) return;
      startTrial({ sequence:chosenSpeech, step:decisionStep }, status);
    });
    function startTrial(source, feedback) {
      const target = { key:selected, ...source, index, filtered:onlyMine,
        room:view.room.room_id, game:view.room.game_id, viewer:view.viewer_seat_id };
      const located = locate(target);
      if (!located) return;
      const { hand, mine } = located;
      const point = getDecisions({ ...hand, game:target.game, mine })?.find(p => p.step === target.step);
      const problem = point ? rehearseDecision({ origin:"table", gameId:target.game, number:hand.hand_index,
        step:target.step, points:[point] }, target.prompt ? "before-reply" : undefined)
        : "无法核对这一步的投入，仍可在此复盘。";
      if (!target.prompt) error = problem;
      if (problem) { feedback.textContent = problem; return; }
      destination = target;
      dlg.close();
      showWorkspace("studio");
    }
    function showContext(scenes, offset = 0) {
      const total = scenes.length;
      const at = Math.max(0, scenes.findIndex(s => s.sequence === chosenSpeech));
      const i = Math.min(total - 1, Math.max(0, at + offset));
      const scene = scenes[i];
      if (chosenSpeech !== scene?.sequence || decisionStep !== scene?.decision) error = "";
      chosenSpeech = scene?.sequence ?? null;
      if (!jumpButtons.has(jumpedFrom)) jumpedFrom = null;
      backToPrompt.hidden = !jumpedFrom;
      decisionStep = scene?.decision ?? null;
      const available = !!(decisionStep && getDecisions && rehearseDecision && showWorkspace);
      el("context-studio").hidden = rehearse.hidden = !available;
      const waitForHand = available && !!occupied();
      rehearse.disabled = !available || !!pendingNote || waitForHand;
      const hint = !available ? "" : waitForHand ? "请在本手结束后预演。" : pendingNote ? "正在处理笔记…" :
        error || "第 " + decisionStep + " 步前 · 只看当时局面，不调用模型";
      if (status.textContent !== hint) status.textContent = hint;
      context.hidden = !scene;
      if (!scene) context.open = false;
      // 不把聊天原文拷进 history、笔记或事件监听器。视图更新只保留当前序号。
      const fields = { count: scene ? total + " 条" : "", position: scene ? (i + 1) + " / " + total : "",
        speaker: scene?.speaker, quote: scene?.quote, start: scene?.start, finish: scene?.post,
        between: scene?.between, follow: scene?.follow };
      for (const [name, value] of Object.entries(fields)) {
        const node = el("context-" + name);
        if (node.textContent !== (value ?? "")) node.textContent = value ?? "";
      }
      el("context-prev").disabled = i <= 0;
      el("context-next").disabled = i >= total - 1;
      el("context-later").hidden = !scene?.follow;
    }
    for (const [button, delta] of [["context-prev",-1],["context-next",1]]) {
      el(button).addEventListener("click", () => {
        if (dlg.open && !context.hidden && history.has(selected)) draw(delta);
      });
    }
    function draw(speechOffset = 0) {
      const hand = history.get(selected);
      if (!hand) return;
      const report = receipt(history.values(), view.viewer_seat_id, view.messages);
      // A same-task reopen can precede the previous queued close event.
      if (!dlg.open) crosscheck?.reset();
      crosscheck?.render(history.values(), view);
      el("review-summary").textContent = report.summary;
      if (el("review-receipt").value !== report.text) {
        el("review-receipt").value = report.text;
        el("copy-review").textContent = "复制试玩摘要";
      }
      const names = reviewNames(hand.seats, view.seats);
      const settled = index === hand.actions.length;
      el("review-net").textContent = settled ? netLabel(hand, view.viewer_seat_id) : "";
      el("review-balances").textContent = hand.seats.map(s => names.get(s.seat) + "   " + s.start +
        (settled ? " → " + s.end + "（" + (s.net > 0 ? "+" : "") + s.net + "）" : " 起始筹码")).join("\n");
      showDistribution?.(el("review-distribution"), settled ? hand : null, view.room.game_id);
      const shown = hand.actions.slice(0, index);
      const cards = index === hand.actions.length ? hand.board : shown.findLast(e => e.board)?.board;
      el("review-board").textContent = (cards?.length ? publicCards(cards) + "    " : "") + "第 " + index + " / " + hand.actions.length + " 步";
      showDecider(settled ? deciders.get(selected) : null);
      el("review-back").disabled = index === 0;
      el("review-next").disabled = index === hand.actions.length;
      const actions = shown.map(e => describeStep(e, names, labels, view.room.game_id));
      if (hand.omitted) actions.unshift("仅保留最后 128 步，已略去 " + hand.omitted + " 步");
      lines(el("review-actions"), actions.length ? actions : ["开局"]);
      const me = view.seats.find(s => s.seat_id === view.viewer_seat_id);
      const chat = reviewChat(view.messages, hand.hand_index, hand.seats, me, onlyMine);
      setFilter(chat);
      lines(el("review-chat"), chat.lines.length ? chat.lines : ["本手没有可见的对话记录"]);
      const frames = chat.speeches.length ? getSpeechFrames?.(hand, view.room.game_id) : null;
      const scenes = speechScenes(hand, frames, view.messages, chat.speeches, me, index);
      renderPrompts(settled ? reviewPrompts(view, hand, frames, scenes, labels) : [], selected);
      showContext(scenes, speechOffset);
      const mine = me?.locally_hidden?.ai || me?.locally_hidden?.seat ? [] : view.messages.filter(m =>
        m.hand_index === hand.hand_index && m.hidden === false && m.channel === "TABLE_PUBLIC"
        && m.seat_id === view.viewer_seat_id && m.speaker_type === "SEAT_AI");
      showFeedback?.(view, mine.length ? hand : null);
      el("review-feedback").hidden = !mine.length;
      const updates = mine.filter(m => speechBasisLabel(m)).length;
      el("review-speech-summary").textContent = "本席搭档可见发言 " + mine.length + " 条，评估期间局势有变 " + updates + " 条";
      const sending = pendingNote !== null;
      for (const button of el("review-feedback").querySelectorAll("button")) {
        const text = lessons[button.dataset.lesson];
        button.disabled = sending || note.value.includes(text) || note.value.length + text.length + 1 > note.maxLength;
      }
      launch.disabled = sending || !note.value.trim() || view.hand?.status === "active";
      el("review-turn").textContent = view.hand?.status === "active" ? "对局仍在进行，轮到你时将自动回桌。本手后暂离即可整理笔记。"
        : "仅保留本页最近 " + historyLimit + " 手。离桌或刷新即清空，复盘不会暂停对局。";
    }
    function choose() {
      // 同一手关掉后立即重开，浏览器的旧 close 事件可能还在队列里。
      // 保留每手的文字，只让新打开的复盘决定是否送入工作室。
      pendingNote = null;
      selected = picker.value;
      onlyMine = false;
      clearPrompts();
      showContext([]);
      el("review-chat").scrollTop = 0;
      const hand = history.get(selected);
      if (!hand) return;
      index = hand.actions.length;
      note.value = notes.get(selected) ?? "";
      help.textContent = describeProfile();
      draw();
    }
    function render(next, publicReason, comparisons) {
      const window = recoveryWindow(view, next);
      const jumped = next.room?.hand_index > view?.room?.hand_index + 1 ||
        (window && window.through > window.after + 1);
      if (jumped) {
        const detail = el("review-gap");
        const range = window && (window.first === window.through ? "第 " + window.first + " 手" :
          "第 " + window.first + " 至 " + window.through + " 手");
        detail.textContent = window
          ? (window.first > window.after + 1 ? "更早的记录已超出保留范围。" : "") +
            range + "，你参与了 " + window.reviews.length + " 手。补回的旧手只在本桌查看，聊天以本页可见内容为准。"
          : "中间几手的记录未能完整核对，战绩只统计已收到的结算。";
        detail.hidden = false;
      }
      view = next;
      if (next.hand?.status === "active" || next.action_panel.is_actor) pendingNote = null;
      const hand = next.last_review;
      // 补回的记录只存在本页。同手优先沿用常规结算，保留原昵称和摊牌说明。
      const incoming = window ? window.reviews.filter(row => row.hand_id !== hand?.hand_id) : [];
      if (hand && !history.has(hand.hand_id) && netLabel(hand, next.viewer_seat_id)) incoming.push(hand);
      if (incoming.length) {
        for (const row of incoming) {
          if (history.has(row.hand_id)) continue;
          history.set(row.hand_id, row);
          if (publicReason && hand === row && !next.room.hand_active && next.hand?.status === "complete" &&
              next.hand.hand_id === row.hand_id && next.hand.finish_reason === "showdown") {
            const me = row.seats.find(s => s.seat_id === next.viewer_seat_id)?.seat;
            deciders.set(row.hand_id, {reason:publicReason, comparisons, me});
          }
        }
        const ordered = [...history.values()].sort((a, b) => a.hand_index - b.hand_index);
        history.clear();
        for (const row of ordered.slice(0, -historyLimit)) {
          notes.delete(row.hand_id); deciders.delete(row.hand_id);
        }
        for (const row of ordered.slice(-historyLimit)) history.set(row.hand_id, row);
        picker.replaceChildren(...[...history.values()].reverse().map(h => new Option("第 " + h.hand_index + " 手", h.hand_id)));
        if (dlg.open && history.has(selected)) picker.value = selected;
        else if (dlg.open) choose();
      }
      if (destination && (reviewing?.() === false || !locate(destination))) discardDestination();
      open.hidden = history.size === 0 || !!next.action_panel.is_actor;
      const label = next.hand?.status === "complete" && next.hand.hand_id === hand?.hand_id ? netLabel(hand, next.viewer_seat_id) : "";
      if (el("result-net").textContent !== label) el("result-net").textContent = label;
      if (dlg.open && next.action_panel.is_actor) dlg.close();
      else if (dlg.open) draw();
    }
    function reset() {
      if (dlg.open) dlg.close();
      showFeedback?.(null, null);
      discardDestination();
      view = null; selected = ""; pendingNote = null;
      history.clear(); notes.clear(); picker.replaceChildren(); note.value = "";
      deciders.clear(); showDecider(null);
      clearPrompts();
      showContext([]);
      showDistribution?.(el("review-distribution"), null);
      el("review-session").open = false;
      crosscheck?.reset();
      el("review-gap").hidden = true;
      el("review-gap").textContent = "";
      el("review-receipt").value = "";
      el("review-summary").textContent = "";
      el("review-speech-summary").textContent = "";
      el("review-feedback").hidden = true;
      setFilter(null);
      lines(el("review-actions"), []); lines(el("review-chat"), []);
      for (const id of ["review-balances", "review-board", "review-net", "result-net", "review-help"]) el(id).textContent = "";
      open.hidden = true;
      focusMode(false);
    }
    open.addEventListener("click", () => {
      if (!view || !history.size || view.action_panel.is_actor) return;
      choose();
      dlg.showModal();
    });
    el("review-close").addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => {
      if (dlg.open) return;
      pendingNote = null;
      crosscheck?.reset();
      showDecider(null);
      clearPrompts();
      showContext([]);
      // 关窗后可能在桌边隐藏玩家，旧引用、正文和姓名不能留在隐藏窗口的 DOM 缓存里。
      setFilter(null);
      el("review-speech-summary").textContent = "";
      el("review-feedback").hidden = true;
      lines(el("review-chat"), []);
      lines(el("review-actions"), []);
      el("review-balances").textContent = "";
      showFeedback?.(null, null);
    });
    el("review-watch")?.addEventListener("click", () => {
      if (dlg.open && history.has(selected) && !view.action_panel.is_actor) watch?.(history.get(selected), view.room.game_id);
    });
    el("copy-review").addEventListener("click", async () => {
      const field = el("review-receipt"), text = field.value;
      if (!text || !dlg.open) return;
      try {
        await navigator.clipboard.writeText(text);
        if (field.value === text) el("copy-review").textContent = "已复制";
      } catch {
        if (field.value === text && dlg.open) {
          field.focus(); field.select();
          el("copy-review").textContent = "请手动复制";
        }
      }
    });
    picker.addEventListener("change", choose);
    note.addEventListener("input", () => { pendingNote = null; notes.set(selected, note.value); draw(); });
    el("review-feedback").addEventListener("click", e => {
      const text = lessons[e.target.dataset.lesson];
      if (!text || e.target.disabled || !selected) return;
      note.value += (note.value.trim() ? "\n" : "") + text;
      notes.set(selected, note.value);
      note.focus();
      draw();
    });
    for (const [id, step] of [["review-back", -1], ["review-next", 1]]) el(id).addEventListener("click", () => {
      index = Math.max(0, Math.min(history.get(selected).actions.length, index + step));
      draw();
      el("review-actions").scrollTop = el("review-actions").scrollHeight;
    });
    launch.addEventListener("click", async () => {
      if (!dlg.open || launch.disabled || !history.has(selected) || pendingNote) return;
      const key = selected, text = note.value.trim(), ticket = {};
      pendingNote = ticket;
      const valid = () => pendingNote === ticket && selected === key && dlg.open
        && view?.hand?.status !== "active" && text === note.value.trim();
      draw();
      try {
        const ok = await addNote(view.room.game_id, history.get(key).hand_index, text, valid);
        if (ok && valid()) { notes.delete(key); note.value = ""; dlg.close(); }
      } catch (error) {
        if (valid()) help.textContent = error.message;
      } finally {
        if (pendingNote === ticket) {
          pendingNote = null;
          if (dlg.open) draw();
        }
      }
    });
    return { render, reset, returnToSpeech };
  }
  const api = { capabilities, chatGuide, netLabel, reviewCursor, recoveryWindow, recoverySummary, describeStep,
    pairedSpeech, myQuestions, questionFeedback, replyTime, speechBasisLabel, liveSpeechLabel, speechReview, reviewChat, speechScenes, reviewPrompts, reviewLines, reviewNames, mount, risk, riskPrompt, exitPlan, exitPrompt, localPrompt, receipt, compareChoices, turnContext };
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldPlay = api;
})();
