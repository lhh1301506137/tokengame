"use strict";

const { createHash } = require("node:crypto");
const { standardDeck } = require("../game/playing-cards.cjs");
const catalog = require("../shared/game-catalog.js");
const { questions, reactions, styles, pendingQuestion } = require("../shared/companion-presets.js");
const { analyze } = require("../shared/card-insight.js");

const CARDS = new Set(standardDeck());
const STREETS = new Map([["preflop", 0], ["flop", 3], ["turn", 4], ["river", 5]]);
const SEAT_STATES = new Set(["active", "folded", "all_in"]);
const HOLDEM_ACTIONS = new Set(["check", "call", "fold", "bet", "raise", "all_in"]);
const THREE_ACTIONS = new Set(["look", "call", "fold", "raise", "compare"]);
const SOURCE_EVENTS = new Set(["PLAYER_PUBLIC_SPEECH", "SEAT_ACTION_WINDOW_OPENED", "BET", "RAISE", "ALL_IN", "STREET_ADVANCED"]);
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isSeat = (value, n) => isCount(value) && value >= 1 && value <= n;
const validId = (value, max = 256) => typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0") ? value : null;
const validCards = (cards, size) => Array.isArray(cards) && cards.length === size
  && new Set(cards).size === size && [...cards].every(card => CARDS.has(card));

function desktopTableEvents(events, three, seatNumber) {
  if (!Array.isArray(events)) return [];
  const visible = [];
  for (const entry of events.slice(-8)) {
    const street = entry?.street;
    if (three ? typeof street !== "string" || !/^round_(?:[1-9]|10)$/.test(street) : !STREETS.has(street)) continue;
    const { type } = entry;
    if (type === "street_advanced") visible.push({ type, street });
    else if (type === "player_action" && (three ? THREE_ACTIONS : HOLDEM_ACTIONS).has(entry.action)
      && seatNumber(entry.seat)) {
      const { action, paid, to } = entry;
      const seat = seatNumber(entry.seat);
      visible.push({ type, street, seat, action, ...(isCount(paid) && { paid }), ...(isCount(to) && { to }),
        ...(three && action === "compare" && seatNumber(entry.target) && seatNumber(entry.eliminated)
          && { target: seatNumber(entry.target), eliminated: seatNumber(entry.eliminated) }) });
    }
  }
  return visible;
}

function handSpeechSeatIndex(context, entry, handNumber) {
  const p = entry?.payload;
  if (entry?.type !== "PLAYER_PUBLIC_SPEECH" || p?.scope !== "TABLE_PUBLIC" || p.speaker_type !== "PLAYER"
    || p.hand_index !== handNumber || typeof p.seat_id !== "string" || !p.seat_id
    || typeof p.player_id !== "string" || !p.player_id) return -1;
  return context.hand.seats.findIndex(s => s.id === p.player_id && s.seat_id === p.seat_id);
}

function selectChatCues(visible, direct) {
  return direct ? [...visible.slice(-2), direct] : visible.slice(-3);
}

// A merged trigger can be newer than the question. The authority's current-hand
// public log is the source of truth. Never forward user-defined labels or text.
function inspectChatCues(context, handNumber, numbers) {
  if (!Array.isArray(context.timeline)) return { cues: [], cueKeys: [], hasCurrentCue: false, cuesReliable: false, pending: null };
  const pending = pendingQuestion(context);
  let direct = null;
  let hasCurrentCue = false;
  const visible = [];
  for (const entry of context.timeline.slice(-50)) {
    const index = handSpeechSeatIndex(context, entry, handNumber);
    if (index < 0) continue;
    const text = entry.payload.text;
    const question = questions.find(q => q.text === text);
    const reaction = reactions.find(([icon]) => icon === text);
    if (!question && !reaction) continue;
    const current = context.source_event.source_event_type === "PLAYER_PUBLIC_SPEECH"
      && typeof entry.event_id === "string" && entry.event_id === context.source_event.source_event_id;
    if (current) hasCurrentCue = true;
    const cue = { seat: numbers[index], current, ...(question ? { question: question.meaning } : { reaction: reaction[1] }) };
    const key = { id: validId(entry.event_id, 128), seat: numbers[index],
      ...(question ? { question: question.id } : { reaction: reaction[1] }) };
    if (pending && pending.id === entry.event_id) direct = { cue: { ...cue, current: true }, key };
    else visible.push({ cue, key });
  }
  const chosen = selectChatCues(visible, direct);
  const cueKeys = chosen.map(item => item.key);
  const cuesReliable = cueKeys.every(item => item.id !== null)
    && new Set(cueKeys.map(item => item.id)).size === cueKeys.length;
  return { cues: chosen.map(item => item.cue), cueKeys, hasCurrentCue, cuesReliable, pending };
}

// The desktop thread has the user's own permissions. Only reconstruct numbers,
// fixed literals, validated cards and enums. Never serialize the source objects.
function inspectDesktopTable(context) {
  const hand = context?.hand;
  const handNumber = context?.source_event?.hand_index;
  const trigger = context?.source_event?.source_event_type;
  const three = hand?.contract === "tokengame.zhajinhua-hand.v1";
  const game = three ? "zhajinhua" : "holdem";
  if (context?.schema !== "tokengame.seat-ai-context.v1" || (!three && hand?.contract !== "tokengame.holdem-hand.v1")
    || (hand.game_id !== undefined && hand.game_id !== game)
    || (context.room?.room && (context.room.room.game_id ?? "holdem") !== game)
    || (context.room?.hand_index !== undefined && context.room.hand_index !== handNumber)
    || hand.status !== "active" || !isCount(handNumber) || handNumber < 1 || !isCount(hand.pot_total)
    || !isCount(hand.current_bet) || !Array.isArray(hand.board)
    || !Array.isArray(hand.seats) || hand.seats.length < 2 || hand.seats.length > 4
    || typeof context.player_id !== "string") return null;
  if (![...hand.seats].every(s => typeof s?.id === "string" && s.id && isCount(s.stack) && SEAT_STATES.has(s.status))
    || new Set(hand.seats.map(s => s.id)).size !== hand.seats.length) return null;
  const own = hand.seats.find(s => s.id === context.player_id);
  const actor = hand.seats.find(s => s.id === hand.actor_player_id);
  if (!own || !actor || actor.status !== "active" || (context.seat_id !== undefined && own.seat_id !== context.seat_id)) return null;
  const numbered = hand.seats.some(s => s.table_seat !== undefined);
  const roomSeats = context.room?.seats;
  const numbers = hand.seats.map((s,i) => {
    const source = Array.isArray(roomSeats) && roomSeats.find(row => row?.seat_id && row.seat_id === s.seat_id);
    if (source && (!isCount(source.seat_index) || source.player_id !== s.id)) return null;
    if (numbered) return source && source.seat_index + 1 !== s.table_seat ? null : s.table_seat;
    // Older authorities used the dense order of participants for events.
    return source ? source.seat_index + 1 : Array.isArray(roomSeats) ? null : i + 1;
  });
  if (!numbers.every(n => isSeat(n,4)) || new Set(numbers).size !== numbers.length) return null;
  const seatNumber = n => numbered ? (numbers.includes(n) ? n : null)
    : isSeat(n, numbers.length) ? numbers[n-1] : null;
  let extra, seats;
  if (three) {
    if (!isCount(hand.round) || hand.round < 1 || hand.round > 10 || hand.street !== "round_" + hand.round
      || ![1, 2, 4, 8].includes(hand.stake) || hand.current_bet !== hand.stake || hand.board.length !== 0
      || !hand.seats.every(s => typeof s.looked === "boolean" && isCount(s.total_commitment))
      || (own.looked ? !validCards(own.hole_cards, 3) : own.hole_cards !== null)) return null;
    extra = { game, round: hand.round, stake: hand.stake, looked: own.looked,
      own_cards: own.looked ? [...own.hole_cards] : null };
    seats = hand.seats.map((s, i) => ({ seat: numbers[i], stack: s.stack, committed: s.total_commitment, looked: s.looked, status: s.status }));
  } else {
    if (!STREETS.has(hand.street) || hand.board.length !== STREETS.get(hand.street)
      || !validCards(own.hole_cards, 2) || !validCards([...hand.board, ...own.hole_cards], hand.board.length + 2)
      || !hand.seats.every((s, i) => s.seat_index === i && isCount(s.round_commitment))) return null;
    extra = { board: [...hand.board], own_cards: [...own.hole_cards] };
    seats = hand.seats.map((s, i) => ({ seat: numbers[i], stack: s.stack, bet_on_street: s.round_commitment, status: s.status }));
  }
  const recentEvents = desktopTableEvents(context.recent_table_events, three, seatNumber);
  const chat = inspectChatCues(context, handNumber, numbers);
  const dealer = hand.seats.findIndex(s => s.id === hand.dealer_player_id);
  return {
    data: {
      hand: handNumber, street: hand.street, pot: hand.pot_total, current_bet: hand.current_bet, ...extra,
      your_seat: numbers[hand.seats.indexOf(own)], acting_seat: numbers[hand.seats.indexOf(actor)], seats,
      ...(dealer >= 0 && { dealer_seat: numbers[dealer] }),
      ...(SOURCE_EVENTS.has(trigger) && { trigger }),
      ...(recentEvents.length > 0 && { recent_table_events: recentEvents }),
      ...(chat.cues.length > 0 && { table_cues: chat.cues }),
    },
    chat,
  };
}

function desktopTableData(context) {
  return inspectDesktopTable(context)?.data ?? null;
}

function isPureFreeChat(context, inspected) {
  const source = context.source_event;
  if (source?.source_event_type !== "PLAYER_PUBLIC_SPEECH" || source.question_event_id != null
    || inspected.chat.pending !== null || inspected.chat.hasCurrentCue) return false;
  const id = validId(source.source_event_id, 128);
  if (!id || !Array.isArray(context.timeline)) return false;
  const matches = context.timeline.slice(-50).filter(entry => entry?.event_id === id);
  if (matches.length !== 1) return false;
  const entry = matches[0];
  if (handSpeechSeatIndex(context, entry, inspected.data.hand) < 0) return false;
  const text = entry.payload.text;
  if (typeof text !== "string" || !text.trim() || text.includes("\0")) return false;
  return !questions.some(q => q.text === text) && !reactions.some(([icon]) => icon === text);
}

// Local-only comparison digest for desktop_relay preflight. Never serialized
// to the model and never retains raw cards, chat text or source objects.
function desktopRelayState(context) {
  const inspected = inspectDesktopTable(context);
  if (!inspected) return Object.freeze({ valid: false, pureFreeChat: false, key: null });
  const roomBindingId = validId(context.room?.room?.room_binding_id);
  const seatId = validId(context.seat_id);
  const playerId = validId(context.player_id);
  if (!roomBindingId || !seatId || !playerId || !inspected.chat.cuesReliable) {
    return Object.freeze({ valid: true, pureFreeChat: false, key: null });
  }
  const { trigger: _trigger, table_cues: _cues, ...table } = inspected.data;
  const key = createHash("sha256").update(JSON.stringify({
    v: 1,
    room_binding_id: roomBindingId,
    room_id: validId(context.room?.room?.room_id),
    seat_id: seatId,
    player_id: playerId,
    hand_id: validId(context.hand.hand_id) ?? validId(context.hand.id),
    hand_revision: isCount(context.hand.revision) ? context.hand.revision : null,
    config_revision: isCount(context.source_event?.ai_configuration?.revision)
      ? context.source_event.ai_configuration.revision : null,
    table,
    cues: inspected.chat.cueKeys,
  })).digest("hex");
  return Object.freeze({ valid: true, pureFreeChat: isPureFreeChat(context, inspected), key });
}

function localHints(data, preferences) {
  if (!data || !preferences) return null;
  const style = styles.find(s => s.id === preferences.style);
  const analysis = analyze(data, preferences.insight);
  if (!style && !analysis) return null;
  return {
    ...(style && { voice: style.description }),
    ...(analysis && { analysis }),
    ...(analysis?.random_showdown && { basis: "假设剩余对手均匀随机并摊牌，独赢、平局与均分权益分开。sample 为抽样。未考虑打法、弃牌和边池。不可当作实战胜率，避免公开暴露本席牌力。" }),
  };
}

function desktopGamePrompt(context, preferences) {
  const data = desktopTableData(context);
  if (!data) return null;
  const game = catalog.find(entry => entry.id === (data.game ?? "holdem"));
  const hints = localHints(data, preferences);
  if (hints) data.companion = hints;
  return "你是 TokenGold 私人" + game.name + "的席位 AI。跟着这手的公开行动和局势变化，只在有新看法或自然的调侃时主动说一句简短中文。内容重复、时机已过或无话可说就选择沉默。"
    + (data.game === "zhajinhua" ? game.rules + "本席未看牌时，牌力未知。" : "")
    + (data.table_cues ? "table_cues 是本手公开互动，current 表示本次触发或合并进来的待答提问。优先回应本席当前的提问，不要重复回答旧问题。" : "")
    + "公开评论不得说出自己的具体底牌或引用聊天中的其他内容。请直接答复，不要使用任何工具、操作牌局或执行命令。"
    + '只输出一行原始 JSON，不要代码块。发言格式为 {"kind":"public_speech","text":"你要说的一句话"}，'
    + '选择沉默则输出 {"kind":"silent"}。本手牌局状态：' + JSON.stringify(data);
}

function desktopHoldemPrompt(context) {
  return context?.hand?.contract === "tokengame.holdem-hand.v1" ? desktopGamePrompt(context) : null;
}
module.exports = { desktopTableData, desktopGamePrompt, desktopHoldemPrompt, desktopRelayState, localHints };
