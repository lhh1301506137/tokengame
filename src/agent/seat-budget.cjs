"use strict";

const { agentError } = require("../shared/agent-protocol.cjs");
const { usageScopeDigest } = require("../shared/model-connection-file.cjs");
const { pendingQuestion } = require("../shared/companion-presets.js");
const { validQuestionSkip } = require("../shared/question-claim.cjs");

const DEFAULT_USAGE_POLICY = Object.freeze({ mode: "standard", per_hand: 3, per_session: 30 });
const modes = ["eco", "standard", "reserve", "active", "on_request"];
// Per ledger object: the same seat keeps its debit fence on a local reconnect.
// Only event IDs are retained in memory, never included in a usage receipt.
const questionDebits = new WeakMap();
// The current hand follows the same session object across runners. Replacing
// its counters on advance keeps an old in-flight debit tied to its own hand.
const handCounts = new WeakMap();
// Only authenticated work (a turn or a skip) can attach a scope. Never serialize
// the hint into a receipt or keep a second copy of the seat's counters.
const ledgerScopes = new WeakMap();
const count = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max;
function validateUsagePolicy(policy) {
  if (!policy || Object.getPrototypeOf(policy) !== Object.prototype || Object.keys(policy).length !== 3
    || !["mode", "per_hand", "per_session"].every(key => Object.hasOwn(policy, key))
    || !modes.includes(policy.mode) || !count(policy.per_hand, 12) || !count(policy.per_session, 300)) {
    throw agentError("agent_invalid_request");
  }
  return Object.freeze({ mode: policy.mode, per_hand: policy.per_hand, per_session: policy.per_session });
}

// The authority can merge a bet/street change into the immediately following
// action window. Inspect the most recent typed event, never chat text.
function selected(mode, context) {
  const type = context.source_event?.source_event_type;
  if (!context.schema && type === undefined) return true; // legacy untyped driver input
  if (type === "PLAYER_PUBLIC_SPEECH" || type === "RAISE" || type === "ALL_IN") return true;
  if (type === "BET" || type === "STREET_ADVANCED") return mode !== "eco";
  if (type === "HAND_SETTLED") return mode === "active";
  if (type !== "SEAT_ACTION_WINDOW_OPENED") return false;
  if (mode === "active") return true;
  const last = Array.isArray(context.recent_table_events) ? context.recent_table_events.at(-1) : undefined;
  if (last?.type === "player_action") {
    return ["raise", "all_in"].includes(last.action) || (mode === "standard" && last.action === "bet");
  }
  return mode === "standard" && (!last || last.type === "street_advanced");
}

// A page can go away while its agent grant and seat lease remain valid.
// Check the authority snapshot for this evaluation, not the browser's last
// status. Do not reject a player who only scheduled a sit-out for next hand.
function seatAvailable(context) {
  const { room, hand, player_id: player, seat_id: seat } = context;
  if (!room || !Object.hasOwn(room, "seats")) return true; // Older adapters omit room occupancy.
  if (!Array.isArray(room.seats) || typeof player !== "string" || !player) return false;
  const me = room.seats.find(s => s?.seat_id === seat && s.player_id === player);
  if (!me || me.connected !== true || !["SEATED", "READY", "ACTIVE"].includes(me.state)
    || me.leave_requested || me.privacy_fence || me.credential_revoked) return false;
  // A reconnected player can be SEATED while still owning the current hand.
  // Match both identifiers. A replacement occupant cannot inherit that hand.
  if (room.hand_active || hand?.status === "active" || context.source_event?.source_event_type === "HAND_SETTLED") {
    return Array.isArray(hand?.seats) && hand.seats.some(s => s?.seat_id === seat && s.id === player);
  }
  return true;
}

function emptyCounts(handIndex) {
  return { hand_index: handIndex, calls: 0, published: 0, silent: 0, discarded: 0, unknown: 0,
    skipped_mode: 0, skipped_budget: 0, skipped_expired: 0 };
}

// Earlier clients expect an exact key set and group all out-of-scope skips.
function reportCounts(counts, timing) {
  if (timing === true) return { ...counts };
  const { skipped_expired, ...legacy } = counts;
  legacy.skipped_mode += skipped_expired;
  return legacy;
}

// One map belongs to one local agent process. Reconfiguration, a new grant
// or credential rotation for the same seat cannot replenish its counters.
// No card, chat, prompt, player name or credential enters this ledger.
function createSeatBudget({ policy = DEFAULT_USAGE_POLICY, sessions = new Map(), origin, usageScope, requireBinding = false }) {
  const limits = validateUsagePolicy(policy);
  let counts = { ...emptyCounts(null), hand_calls: 0 }, boundKey, pending = null;
  if (usageScope !== undefined) {
    for (const [key, saved] of sessions) {
      const observed = ledgerScopes.get(saved);
      if (!observed || observed.origin !== origin || observed.scope !== usageScope) continue;
      if (boundKey !== undefined) throw agentError("agent_table_command_failed");
      boundKey = key;
      counts = saved;
    }
  }
  function bindLedger(hand, room, seat, roomId, strict) {
    if (strict) {
      if (![room, seat].every(value => typeof value === "string" && value.length > 0 && value.length <= 256)
        || !Number.isSafeInteger(hand) || hand < 0) {
        throw agentError("agent_table_command_failed");
      }
      const key = JSON.stringify([origin, room, seat]);
      if (boundKey !== undefined && boundKey !== key) throw agentError("agent_table_command_failed");
      const scope = usageScopeDigest(roomId, seat);
      if (usageScope !== undefined && usageScope !== scope) throw agentError("agent_table_command_failed");
      if (scope !== undefined && boundKey !== undefined && ledgerScopes.has(counts) && ledgerScopes.get(counts).scope !== scope) {
        throw agentError("agent_table_command_failed");
      }
      if (boundKey === undefined) {
        const saved = sessions.get(key) ?? counts;
        const observed = ledgerScopes.get(saved);
        if (scope !== undefined && observed && observed.scope !== scope) throw agentError("agent_table_command_failed");
        if (scope !== undefined && !observed && (saved.hand_index === null || hand >= saved.hand_index)) {
          ledgerScopes.set(saved, { origin, scope });
        }
        boundKey = key;
        if (!sessions.has(key)) sessions.set(key, saved);
        counts = saved;
      }
    } else if (boundKey !== undefined) throw agentError("agent_table_command_failed");
    if (Number.isSafeInteger(hand) && hand >= 0 && hand !== counts.hand_index) {
      if (counts.hand_index !== null && hand < counts.hand_index) throw agentError("agent_table_command_failed");
      counts.hand_index = hand;
      counts.hand_calls = 0;
      handCounts.set(counts, emptyCounts(hand));
      questionDebits.delete(counts);
    }
  }
  function skip(reason) {
    const current = handCounts.get(counts);
    counts[reason]++;
    if (current) current[reason]++;
    return false;
  }
  function exhausted() {
    return counts.calls >= limits.per_session || counts.hand_calls >= limits.per_hand;
  }
  // This is an optimization, never the debit gate. An older authority may
  // still return a normal intent. Restrict a hand's last call to THAT hand.
  function claimFilter() {
    if (counts.calls >= limits.per_session) return { skip_work: "session" };
    const filter = counts.hand_index !== null && counts.hand_calls >= limits.per_hand
      ? { skip_work: counts.hand_index } : {};
    if (limits.mode === "on_request") return { ...filter, question_only: true };
    if (limits.mode !== "reserve") return filter;
    if (limits.per_hand === 1 || counts.calls + 1 >= limits.per_session) return { ...filter, question_only: true };
    if (filter.skip_work !== undefined) return filter;
    if (counts.hand_index > 0 && counts.hand_calls + 1 >= limits.per_hand) {
      return { question_only_hand: counts.hand_index };
    }
    return {};
  }
  function recordSkip(receipt) {
    if (!validQuestionSkip(claimFilter(), receipt)) throw agentError("agent_table_command_failed");
    bindLedger(receipt.hand_index, receipt.room_binding_id, receipt.seat_id, receipt.room_id, true);
    return skip(exhausted() ? "skipped_budget" : "skipped_mode");
  }
  function reserve(context, eligible = true, { expired = false } = {}) {
    const hand = context.source_event?.hand_index;
    const room = context.room?.room;
    const strict = requireBinding || usageScope !== undefined || context.schema !== undefined;
    if (strict && (context.schema !== "tokengame.seat-ai-context.v1" || context.room?.hand_index !== hand)) {
      throw agentError("agent_table_command_failed");
    }
    bindLedger(hand, room?.room_binding_id, context.seat_id, room?.room_id, strict);
    const current = handCounts.get(counts);
    if (exhausted()) return skip("skipped_budget");
    // Preserve the tighter last debit across both limits. An opening event,
    // a raise, or another seat's identical words cannot claim this request.
    const reserve = limits.mode === "reserve";
    const lastCall = counts.hand_calls + 1 === limits.per_hand || counts.calls + 1 === limits.per_session;
    const requestOnly = limits.mode === "on_request" || (reserve && lastCall);
    const eventMode = reserve ? "standard" : limits.mode;
    // A call/check can replace the triggering speech with a newer action
    // window before claim. A verified pending question still takes priority
    // in every mode and shares the same debit fence across mode changes.
    const request = pendingQuestion(context);
    if (eligible !== true || !seatAvailable(context) || (!request && (requestOnly || !selected(eventMode, context)))) {
      return skip("skipped_mode");
    }
    if (request) {
      const { id } = request;
      if (!questionDebits.has(counts)) questionDebits.set(counts, new Set());
      const seen = questionDebits.get(counts);
      if (seen.has(id)) return skip("skipped_mode");
      if (!expired) seen.add(id);
    }
    // Count timeouts only for work that would otherwise reach the driver.
    if (expired) return skip("skipped_expired");
    // Debit before dispatch. A broken transport cannot establish that a
    // provider did no work. Unknown includes in-flight and lost receipts.
    counts.calls++;
    counts.hand_calls++;
    counts.unknown++;
    if (current) {
      current.calls++;
      current.unknown++;
    }
    // A runner serializes turns. If the previous receipt was missing, leave
    // that debit unknown. A new runner cannot settle it, even on the same seat.
    pending = { current };
    return true;
  }
  function confirm(outcome) {
    if (!pending || !["published", "silent", "discarded"].includes(outcome)) return;
    const { current } = pending;
    pending = null;
    counts.unknown--;
    counts[outcome]++;
    if (current) {
      current.unknown--;
      current[outcome]++;
    }
  }
  function snapshot(timing = false) {
    return Object.freeze({ policy: limits, ...reportCounts(counts, timing) });
  }
  function handUsage(timing = false) {
    const current = handCounts.get(counts);
    return current ? Object.freeze(reportCounts(current, timing)) : null;
  }
  return Object.freeze({ reserve, confirm, snapshot, handUsage, claimFilter, recordSkip });
}

module.exports = { createSeatBudget, validateUsagePolicy, DEFAULT_USAGE_POLICY };
