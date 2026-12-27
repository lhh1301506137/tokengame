"use strict";

// Optional local study aid. The API deliberately has no room, seat, deck,
// player history or opponent-card parameter. It never affects the rules.
(function publish() {
  const ranks = "23456789TJQKA", suits = "cdhs";
  const unit = 1 << 20;
  const deck = Array.from({ length: 52 }, (_, i) => ranks[i >> 2] + suits[i & 3]);
  const ids = new Map(deck.map((name, id) => [name, id]));
  const holdemNames = ["高牌", "一对", "两对", "三条", "顺子", "同花", "葫芦", "四条", "同花顺"];
  const threeNames = ["单张", "对子", "顺子", "同花", "同花顺", "豹子"];
  const SAMPLES = 4096;

  // A comparable score uses the category followed by up to five four-bit
  // kickers. These ranks are checked against the authoritative engines in
  // tests; no import of the game authority is needed in a browser.
  const highest = mask => 31 - Math.clz32(mask);
  function highestRanks(mask, n) {
    let result = 0;
    for (let i = 0; i < n; i++) {
      const rank = highest(mask);
      mask ^= 1 << rank;
      result = result * 16 + rank;
    }
    return result;
  }
  function straight(mask) {
    if (mask & (1 << 14)) mask |= 1 << 1;
    return highest(mask & (mask << 1) & (mask << 2) & (mask << 3) & (mask << 4));
  }

  function rankSeven(cards) {
    let singles = 0, pairs = 0, trips = 0, quads = 0, clubs = 0, diamonds = 0, hearts = 0, spades = 0;
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i], bit = 1 << (2 + (card >> 2));
      quads |= trips & bit;
      trips |= pairs & bit;
      pairs |= singles & bit;
      singles |= bit;
      switch (card & 3) {
        case 0: clubs |= bit; break;
        case 1: diamonds |= bit; break;
        case 2: hearts |= bit; break;
        case 3: spades |= bit; break;
      }
    }
    let flush = 0;
    for (const mask of [clubs, diamonds, hearts, spades]) {
      let left = mask;
      for (let i = 0; i < 4 && left; i++) left &= left - 1;
      if (left) { flush = mask; break; }
    }
    if (flush) {
      const high = straight(flush);
      if (high >= 5) return 8 * unit + high;
    }
    if (quads) return 7 * unit + highest(quads) * 16 + highest(singles ^ quads);
    if (trips) {
      const triple = highest(trips);
      const rest = pairs ^ (1 << triple);
      if (rest) return 6 * unit + triple * 16 + highest(rest);
    }
    if (flush) return 5 * unit + highestRanks(flush, 5);
    const high = straight(singles);
    if (high >= 5) return 4 * unit + high;
    if (trips) return 3 * unit + highest(trips) * 256 + highestRanks(singles ^ trips, 2);
    if (pairs) {
      const first = highest(pairs), rest = pairs ^ (1 << first);
      if (rest) {
        const second = highest(rest);
        return 2 * unit + first * 256 + second * 16 + highest(singles ^ (1 << first) ^ (1 << second));
      }
      return unit + first * 4096 + highestRanks(singles ^ pairs, 3);
    }
    return highestRanks(singles, 5);
  }

  function rankThree(a, b, c) {
    const x = 2 + (a >> 2), y = 2 + (b >> 2), z = 2 + (c >> 2);
    const hi = Math.max(x, y, z), lo = Math.min(x, y, z), mid = x + y + z - hi - lo;
    if (hi === lo) return 5 * unit + hi;
    if (hi === mid || mid === lo) return unit + mid * 16 + (hi === mid ? lo : hi);
    const flush = (a & 3) === (b & 3) && (b & 3) === (c & 3);
    const run = hi - lo === 2 ? hi : hi === 14 && mid === 3 && lo === 2 ? 3 : 0;
    if (run) return (flush ? 4 : 2) * unit + run;
    return (flush ? 3 : 0) * unit + hi * 256 + mid * 16 + lo;
  }

  function encode(cards) {
    if (!Array.isArray(cards) || cards.length > 7 || ![...cards].every(card => ids.has(card))
      || new Set(cards).size !== cards.length) return null;
    return cards.map(card => ids.get(card));
  }
  function score(cards) {
    const values = encode(cards);
    if (!values) return null;
    return values.length === 3 ? rankThree(...values) : values.length >= 5 ? rankSeven(values) : null;
  }

  // Stable across UI refreshes and card order. This PRNG only samples a
  // hypothetical population. It is never used to deal real game cards.
  function randomFor(known, opponents) {
    let state = 2166136261 ^ opponents;
    for (const card of known) state = Math.imul(state ^ (card + 1), 16777619);
    if (!state) state = 12345;
    return () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
  }
  function equity({ game, own, board, opponents, looked } = {}) {
    const three = game === "zhajinhua";
    if ((!three && game !== "holdem") || !Number.isInteger(opponents) || opponents < 1 || opponents > 3
      || (three && looked !== true) || !Array.isArray(own) || own.length !== (three ? 3 : 2)
      || !Array.isArray(board) || !(three ? [0] : [0, 3, 4, 5]).includes(board.length)) return null;
    const visible = encode([...own, ...board]);
    if (!visible) return null;
    const known = new Set([...visible].sort((a, b) => a - b));
    const rest = deck.map((_, i) => i).filter(i => !known.has(i));
    const ready = three || board.length === 5;
    const exact = ready && opponents === 1;
    const fixed = three ? rankThree(...visible) : ready ? rankSeven(visible) : null;
    const evaluated = ready ? fixed : board.length ? rankSeven(visible) : null;
    const player = visible.slice(), rival = visible.slice();
    const missing = three ? 0 : 5 - board.length;
    const count = missing + opponents * own.length;
    let samples = 0, wins = 0, ties = 0, split = 0;
    function record(tied) {
      samples++;
      if (tied < 0) return;
      if (tied) ties++;
      else wins++;
      split += 1 / (tied + 1);
    }
    if (exact) {
      for (let a = 0; a < rest.length - 1; a++) for (let b = a + 1; b < rest.length; b++) {
        if (three) {
          for (let c = b + 1; c < rest.length; c++) {
            const other = rankThree(rest[a], rest[b], rest[c]);
            record(fixed < other ? -1 : fixed === other ? 1 : 0);
          }
        } else {
          rival[0] = rest[a]; rival[1] = rest[b];
          const other = rankSeven(rival);
          record(fixed < other ? -1 : fixed === other ? 1 : 0);
        }
      }
    } else {
      const random = randomFor(known, opponents);
      for (let i = 0; i < SAMPLES; i++) {
        for (let j = 0; j < count; j++) {
          const next = j + Math.floor(random() * (rest.length - j));
          const tmp = rest[j]; rest[j] = rest[next]; rest[next] = tmp;
        }
        for (let c = 0; c < missing; c++) player[visible.length + c] = rival[visible.length + c] = rest[c];
        const mine = fixed ?? rankSeven(player);
        let tied = 0;
        for (let n = 0; n < opponents; n++) {
          const start = missing + n * own.length;
          rival[0] = rest[start]; rival[1] = rest[start + 1];
          const other = three ? rankThree(rival[0], rival[1], rest[start + 2]) : rankSeven(rival);
          if (mine < other) { tied = -1; break; }
          if (mine === other) tied++;
        }
        record(tied);
      }
    }
    const pct = value => Math.round(value * 10000 / samples) / 100;
    return { method: exact ? "exact" : "sample", opponents, samples, win_pct: pct(wins), tie_pct: pct(ties),
      share_pct: pct(split), made_hand: evaluated === null ? null : (three ? threeNames : holdemNames)[evaluated >> 20] };
  }
  // A price is only a quote for the current actor. Side pots, future
  // betting and fold equity make a generic recommendation misleading.
  function analyze(data, level) {
    if (!data || !["price", "equity"].includes(level)) return null;
    const mine = data.seats.find(s => s.seat === data.your_seat);
    if (!mine || mine.status === "folded") return null;
    const live = data.seats.filter(s => s !== mine && s.status !== "folded");
    const opponents = live.length;
    if (!opponents) return null;
    const three = data.game === "zhajinhua";
    const info = {};
    if (data.acting_seat === data.your_seat && mine.status === "active") {
      // 与 HoldemHand.amountToCall 一致。短盲建立完整下注额，直到没有对手能再响应。
      // 只有已全下的对手时，超出其实际投入的部分无人能争夺。
      let target = data.current_bet;
      if (!three && live.every(s => s.status === "all_in")) {
        target = Math.min(target, Math.max(...live.map(s => s.bet_on_street)));
      }
      const call = three ? data.stake * (mine.looked ? 2 : 1) : Math.max(0, target - mine.bet_on_street);
      if (Number.isSafeInteger(call) && call >= 0) {
        if (three && call > mine.stack) info.cannot_call = true;
        else {
          info.call_cost = Math.min(call, mine.stack);
          if (call >= mine.stack) info.call_all_in = true;
        }
        if (three && call * 2 <= mine.stack) info.compare_cost = call * 2;
      }
    }
    if (level === "equity") {
      const chance = equity({ game: three ? "zhajinhua" : "holdem", own: data.own_cards, board: data.board ?? [],
        opponents, looked: mine.looked });
      if (chance) info.random_showdown = chance;
      if (three && !mine.looked) info.blind = true;
    }
    return Object.keys(info).length ? info : null;
  }
  const api = Object.freeze({ equity, score, analyze, samples: SAMPLES });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldCardInsight = api;
})();
