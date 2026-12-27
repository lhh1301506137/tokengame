"use strict";

const nodeThree = typeof module === "object" && !!module.exports;
const { RANKS, shuffledDeck, validateDeck } = nodeThree ? require("./playing-cards.cjs") : globalThis.TokenGoldPracticeCards;
const { ProbeError } = nodeThree ? require("../authority/event-store.cjs") : { ProbeError: globalThis.TokenGoldPracticeCards.CardRuleError };

const STAKES = [1, 2, 4, 8];
const MAX_ROUNDS = 10;

// Lexicographic score. An ace is low only in A23. Suits never break a tie.
function rankThree(cards) {
  if (!Array.isArray(cards) || cards.length !== 3 || new Set(cards).size !== 3
      || cards.some(card => typeof card !== "string" || !/^[2-9TJQKA][cdhs]$/.test(card))) {
    throw new ProbeError("invalid_three_cards", 400);
  }
  const ranks = cards.map(card => RANKS.indexOf(card[0]) + 2).sort((a, b) => b - a);
  const [hi, mid, lo] = ranks;
  const flush = cards.every(card => card[1] === cards[0][1]);
  const straight = hi === 14 && mid === 3 && lo === 2 ? 3
    : hi === mid + 1 && mid === lo + 1 ? hi : 0;
  if (hi === lo) return [5, hi];
  if (straight && flush) return [4, straight];
  if (flush) return [3, ...ranks];
  if (straight) return [2, straight];
  if (hi === mid) return [1, hi, lo];
  if (mid === lo) return [1, lo, hi];
  return [0, ...ranks];
}

function compareScores(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

class ZhajinhuaHand {
  constructor({ id, tableId, seats, dealerIndex = 0, deck = shuffledDeck(), now = Date.now, actionTimeoutMs = 30_000 }) {
    validateDeck(deck);
    if (!Array.isArray(seats) || seats.length < 2 || seats.length > 4
        || seats.some(s => !Number.isSafeInteger(s.stack) || s.stack < 1)
        || new Set(seats.map(s => s.id)).size !== seats.length
        || !Number.isInteger(dealerIndex) || dealerIndex < 0 || dealerIndex >= seats.length) {
      throw new ProbeError("invalid_roster", 409);
    }
    this.id = id;
    this.tableId = tableId;
    this.now = now;
    this.actionTimeoutMs = actionTimeoutMs;
    this.dealerIndex = dealerIndex;
    this.revision = 1;
    this.round = 1;
    this.stakeIndex = 0;
    this.actorIndex = null;
    this.actionDeadlineAt = null;
    this.status = "active";
    this.finishReason = null;
    this.completedAt = null;
    this.settlement = null;
    this.events = [];
    this.roundPending = new Set(seats.map(s => s.id));
    this.seats = seats.map((s, i) => {
      const dealPosition = (i - dealerIndex - 1 + seats.length) % seats.length;
      return { id: s.id, stack: s.stack - 1, total_commitment: 1, folded: false,
        looked: false, revealed: false, all_in: s.stack === 1,
        cards: [0, 1, 2].map(n => deck[n * seats.length + dealPosition]) };
    });
    if (this.seats.some(s => s.all_in)) this.finish("showdown");
    else this.advanceFrom(dealerIndex);
  }

  drainEvents() { return this.events.splice(0); }
  emit(type, payload) { this.events.push({ type, payload }); }

  advanceFrom(index) {
    for (let offset = 1; offset <= this.seats.length; offset++) {
      const next = (index + offset) % this.seats.length;
      const seat = this.seats[next];
      if (seat.folded) continue;
      this.actorIndex = next;
      this.actionDeadlineAt = this.now() + this.actionTimeoutMs;
      this.emit("ACTION_REQUIRED", { player_id: seat.id, action_deadline_at: this.actionDeadlineAt });
      return;
    }
  }

  legalActions(playerId) {
    const seat = this.seats[this.actorIndex];
    if (this.status !== "active" || seat?.id !== playerId) return [];
    const factor = seat.looked ? 2 : 1;
    const price = STAKES[this.stakeIndex] * factor;
    const actions = [{ type: "fold" }];
    if (!seat.looked) actions.push({ type: "look" });
    if (seat.stack >= price) actions.push({ type: "call", amount: price });
    const raisePrice = STAKES[this.stakeIndex + 1] * factor;
    if (seat.stack >= raisePrice) actions.push({ type: "raise_stake", amount: raisePrice });
    if (seat.stack >= 2 * price) {
      for (const other of this.seats) {
        if (!other.folded && other.id !== seat.id) {
          actions.push({ type: "compare", target_player_id: other.id, amount: 2 * price });
        }
      }
    }
    return actions;
  }

  act({ playerId, type, targetPlayerId, automatic = false, reason = null }) {
    if (this.status !== "active" || this.seats[this.actorIndex]?.id !== playerId) {
      throw new ProbeError("not_players_turn", 409);
    }
    if (!automatic && this.now() >= this.actionDeadlineAt) throw new ProbeError("action_deadline_expired", 409);
    const legal = this.legalActions(playerId).find(action => action.type === type
      && action.target_player_id === targetPlayerId);
    if (!legal) throw new ProbeError("illegal_action", 409);
    const seat = this.seats[this.actorIndex];
    const paid = legal.amount ?? 0;
    seat.stack -= paid;
    seat.total_commitment += paid;
    seat.all_in = seat.stack === 0;
    this.revision++;
    if (type === "look") seat.looked = true;
    if (type === "fold") seat.folded = true;
    if (type === "raise_stake") this.stakeIndex++;
    let eliminated;
    if (type === "compare") {
      const opponent = this.seats.find(s => s.id === targetPlayerId);
      const loser = compareScores(rankThree(seat.cards), rankThree(opponent.cards)) > 0 ? opponent : seat;
      loser.folded = true;
      eliminated = loser.id;
    }
    this.emit("PLAYER_ACTION", { player_id: playerId, action: type === "raise_stake" ? "raise" : type, paid, automatic, reason,
      ...(eliminated ? { target_player_id: targetPlayerId, eliminated_player_id: eliminated } : {}) });
    if (type !== "look") {
      this.roundPending.delete(playerId);
      if (eliminated) this.roundPending.delete(eliminated);
      const alive = this.seats.filter(s => !s.folded);
      if (alive.length === 1) this.finish(type === "compare" ? "comparison" : "all_others_folded");
      else if (alive.some(s => s.all_in) || (this.roundPending.size === 0 && this.round >= MAX_ROUNDS)) this.finish("showdown");
      else {
        if (this.roundPending.size === 0) {
          this.round++;
          this.emit("STREET_DEALT", { street: "round_" + this.round });
          this.roundPending = new Set(alive.map(s => s.id));
        }
        this.advanceFrom(this.actorIndex);
      }
    }
    return { accepted: true, hand_id: this.id, revision: this.revision, status: this.status,
      ...(eliminated ? { eliminated_player_id: eliminated } : {}) };
  }

  settleExpiredAction() {
    if (this.status !== "active" || this.now() < this.actionDeadlineAt) return null;
    return this.act({ playerId: this.seats[this.actorIndex].id, type: "fold", automatic: true, reason: "action_timeout" });
  }

  finish(reason) {
    const total = this.seats.reduce((sum, s) => sum + s.total_commitment, 0);
    const alive = this.seats.filter(s => !s.folded);
    const best = alive.map(s => rankThree(s.cards)).sort((a, b) => compareScores(b, a))[0];
    // Odd chips go clockwise starting left of the dealer.
    const clockwise = [...this.seats.slice(this.dealerIndex + 1), ...this.seats.slice(0, this.dealerIndex + 1)];
    const winners = clockwise.filter(s => !s.folded && compareScores(rankThree(s.cards), best) === 0);
    const awards = winners.map((s, i) => {
      const amount = Math.floor(total / winners.length) + (i < total % winners.length ? 1 : 0);
      s.stack += amount;
      return { player_id: s.id, amount };
    });
    const ids = winners.map(s => s.id);
    this.status = "complete";
    this.finishReason = reason;
    this.completedAt = this.now();
    this.actorIndex = this.actionDeadlineAt = null;
    this.settlement = { total_pot: total, winner_ids: ids, refunds: [],
      pots: [{ amount: total, eligible_player_ids: alive.map(s => s.id), winner_ids: ids, awards }] };
    this.emit("HAND_COMPLETED", { finish_reason: reason, total_pot: total, winner_ids: ids });
  }

  revealCards(playerId) {
    const seat = this.seats.find(s => s.id === playerId);
    if (this.finishReason !== "all_others_folded" || !this.settlement.winner_ids.includes(playerId) || seat.revealed) {
      throw new ProbeError("reveal_not_allowed", 409);
    }
    seat.revealed = true;
    this.revision++;
    return { accepted: true, hand_id: this.id, revision: this.revision };
  }

  publicProjection(viewerId = null) {
    return {
      contract: "tokengame.zhajinhua-hand.v1", game_id: "zhajinhua", table_id: this.tableId,
      hand_id: this.id, status: this.status, revision: this.revision, street: "round_" + this.round,
      round: this.round, stake: STAKES[this.stakeIndex], current_bet: STAKES[this.stakeIndex],
      finish_reason: this.finishReason, completed_at: this.completedAt,
      dealer_player_id: this.seats[this.dealerIndex].id, board: [],
      actor_player_id: this.seats[this.actorIndex]?.id ?? null, action_deadline_at: this.actionDeadlineAt,
      pot_total: this.seats.reduce((sum, s) => sum + s.total_commitment, 0),
      seats: this.seats.map(s => ({
        id: s.id, label: s.id, stack: s.stack, folded: s.folded, looked: s.looked, all_in: s.all_in,
        status: s.folded ? "folded" : s.all_in ? "all_in" : "active",
        total_commitment: s.total_commitment, voluntarily_revealed: s.revealed,
        hole_cards: (viewerId === s.id && s.looked) || s.revealed || (this.finishReason === "showdown" && !s.folded)
          ? [...s.cards] : null,
      })),
      legal_actions: this.legalActions(viewerId), settlement: this.settlement ? structuredClone(this.settlement) : null,
    };
  }
}

if (nodeThree) module.exports = { ZhajinhuaHand, rankThree, compareScores };
else globalThis.TokenGoldPracticeThree = Object.freeze({ ZhajinhuaHand });
