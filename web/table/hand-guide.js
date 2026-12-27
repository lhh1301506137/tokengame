"use strict";

// Read-only explanation of cards already available to this viewer. No game
// actions or state changes. Only the engine can decide winners and amounts.
(function publish() {
  const ranks = typeof module === "object" && module.exports
    ? require("../../src/shared/card-insight.js") : globalThis.TokenGoldCardInsight;
  const names = {
    holdem: ["高牌", "一对", "两对", "三条", "顺子", "同花", "葫芦", "四条", "同花顺"],
    zhajinhua: ["单张", "对子", "顺子", "同花", "同花顺", "豹子"],
  };
  const widths = { holdem: [5, 4, 3, 3, 1, 5, 2, 2, 1], zhajinhua: [3, 2, 1, 3, 1, 1] };
  const face = n => n === 10 ? "10" : "??23456789TJQKA"[n];

  function describe(game, category, tie) {
    const [a, b] = tie.map(face);
    const name = names[game][category];
    if (game === "holdem" && category === 2) return name + " · " + a + "、" + b;
    if (game === "holdem" && category === 6) return name + " · " + a + " 带 " + b;
    if (game === "holdem" ? [1, 3, 7].includes(category) : [1, 5].includes(category)) return name + " · " + a;
    if (category === 0) return name + " · " + a;
    return name + " · " + a + " 高";
  }

  // Prefer playing the board when several choices are equal. Highlighting is
  // just one valid combination, never an assertion that a suit decides a tie.
  function bestFive(cards, target) {
    if (cards.length === 5) return [...cards];
    for (let i = cards.length - 1; i >= 0; i--) {
      const short = cards.filter((_, k) => k !== i);
      if (ranks.score(short) === target) return bestFive(short, target);
    }
    return null;
  }

  function made(game, hole, board) {
    const three = game === "zhajinhua";
    if ((!three && game !== "holdem") || !Array.isArray(hole) || !Array.isArray(board)
        || hole.length !== (three ? 3 : 2) || (three ? board.length !== 0 : ![3, 4, 5].includes(board.length))) return null;
    const cards = [...board, ...hole];
    const score = ranks.score(cards);
    if (score === null) return null;
    const category = score >>> 20;
    const width = widths[game][category];
    const tie = Array.from({ length: width }, (_, i) => (score >>> (4 * (width - 1 - i))) & 15);
    const best = three ? cards : bestFive(cards, score);
    if (!best) return null;
    return { category, score, tie, label: describe(game, category, tie), best,
      boardOnly: !three && best.every(c => board.includes(c)) };
  }

  function decision(game, winner, runner) {
    if (!runner) return { reason: winner.label, explanation: "这一池只有一席具备收池资格。" };
    const name = names[game][winner.category];
    if (winner.category !== runner.category) {
      const other = names[game][runner.category];
      return { reason: winner.label + " 胜 " + other, explanation: "先比牌型，" + name + "高于" + other + "。" };
    }
    const i = winner.tie.findIndex((n, ix) => n !== runner.tie[ix]);
    const kind = game === "holdem"
      ? ["高牌", "对子", "对子", "三条", "顶张", "同花", "三条", "四条", "顶张"][winner.category]
      : ["单张", "对子", "顶张", "同花", "顶张", "豹子"][winner.category];
    const kicker = i > 0 && (game === "holdem"
      ? [1, 3, 7].includes(winner.category) || (winner.category === 2 && i === 2) : winner.category === 1);
    const badge = kicker ? "踢脚牌" : i === 1 && game === "holdem" && winner.category === 6 ? "对子"
      : i === 1 && game === "holdem" && winner.category === 2 ? "小对" : kind;
    const points = face(winner.tie[i]) + " 胜 " + face(runner.tie[i]);
    const reason = name + " · " + (badge === name ? "" : badge + " ") + points;
    const step = kicker && game === "holdem" && [1,3].includes(winner.category) ? "第 " + i + " 张踢脚牌"
      : [0, game === "holdem" ? 5 : 3].includes(winner.category) ? "第 " + (i + 1) + " 张"
      : badge;
    return { reason, index: i, explanation: "同为" + name + "，比" + step + "，" + points + "。" };
  }

  // Every seat must still belong to this completed hand. The practice
  // worker has its own stable array of seats and no online identifiers.
  function seatNumbers(game, hand, seats, source, seen) {
    const practice = source === "practice" && seats === hand.seats;
    const review = source?.last_review;
    if (seats.some(seat => !seat)) return null;
    if (!practice && (!review || source.hand !== hand || source.seats !== seats ||
        source.room?.game_id !== game || source.room.hand_active !== false ||
        !hand.hand_id || review.hand_id !== hand.hand_id || !Number.isSafeInteger(review.hand_index) ||
        review.hand_index !== source.room.hand_index || !Array.isArray(review.seats) ||
        !Array.isArray(review.board) || review.board.length !== hand.board.length ||
        review.board.some((card,i) => card !== hand.board[i]))) return null;
    const numbers = new Map();
    for (const id of seen.keys()) {
      const index = seats.findIndex(s => (s.player_id ?? s.id) === id);
      const s = seats[index];
      const number = practice ? index + 1 : s.seat_index + 1;
      if (!Number.isInteger(number) || number < 1 || number > 4) return null;
      if (!practice) {
        const belongs = r => r?.seat_id === s.seat_id || r?.seat === number;
        const matches = review.seats.filter(belongs);
        if (s.player_id !== id || s.in_hand !== true || !s.seat_id ||
            seats.filter(r => r.seat_id === s.seat_id || r.seat_index === s.seat_index).length !== 1 ||
            matches.length !== 1 || matches[0].seat !== number || matches[0].seat_id !== s.seat_id) return null;
      }
      numbers.set(id, number);
    }
    if (!practice) {
      const saved = review.distribution?.pots, pots = hand.settlement.pots;
      const same = (values, ids) => Array.isArray(values) && values.length === ids.length &&
        ids.every(id => values.includes(numbers.get(id)));
      if (!Array.isArray(saved) || saved.length !== pots.length || pots.some((pot,i) => {
        const row = saved[i];
        return !row || !Number.isSafeInteger(pot.amount) || pot.amount < 1 || row.amount !== pot.amount ||
          !same(row.eligible, pot.eligible_player_ids) || !Array.isArray(row.awards) ||
          !same(row.awards.map(a => a?.seat), pot.winner_ids);
      })) return null;
    }
    return numbers;
  }

  // Derive only the ranks of the best five (or three). Never cache hole
  // cards, suits, raw results or identifiers in the review.
  function orderedFaces(value) {
    const order = value.tie.map(face);
    if (order.length === 1 && value.best.length > 1 && value.best.some(c => c[0] !== value.best[0][0])) {
      // The ace ranks below 2 in A2345 and A23. Display its actual face.
      return value.best.map((_, i) => {
        const rank = value.tie[0] - i;
        return rank === 1 ? "A" : face(rank);
      });
    }
    return value.best.map(card => card[0] === "T" ? "10" : card[0])
      .sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }

  function comparison(game, pot, seen, numbers) {
    const winners = pot.winner_ids;
    const ids = [...pot.eligible_player_ids].sort((a,b) =>
      seen.get(b).score - seen.get(a).score || numbers.get(a) - numbers.get(b));
    const win = seen.get(winners[0]), second = seen.get(ids[1]);
    const split = winners.length > 1;
    const verdict = split ? { explanation: win.boardOnly && game === "holdem"
      ? "并列赢家都用公共牌凑成最佳五张，平分此池。"
      : "最佳" + (game === "holdem" ? "五" : "三") + "张牌力相同，花色不分高低，平分这一池。" }
      : decision(game, win, second);
    const rows = ids.map(id => {
      const value = seen.get(id);
      const focus = verdict.index !== undefined && value.score >= second.score ? face(value.tie[verdict.index]) : null;
      return { seat: numbers.get(id), won: winners.includes(id), category: names[game][value.category],
        faces: orderedFaces(value), focus };
    });
    return { rows, explanation: verdict.explanation };
  }

  function showdown(game, hand, seats, source) {
    const pots = hand?.settlement?.pots;
    if (!Array.isArray(hand?.board) || hand.status !== "complete" || hand.finish_reason !== "showdown"
        || hand.board.length !== (game === "holdem" ? 5 : 0)
        || !Array.isArray(seats) || !Array.isArray(pots) || pots.length === 0 || pots.length > 4) return null;
    const seen = new Map();
    const visible = new Set(hand.board);
    const lines = [];
    for (const pot of pots) {
      const winners = pot?.winner_ids;
      const eligible = pot?.eligible_player_ids;
      if (!Array.isArray(winners) || !winners.length || !Array.isArray(eligible)
          || eligible.some(id => typeof id !== "string" || !id)
          || eligible.length > 4 || new Set(eligible).size !== eligible.length
          || new Set(winners).size !== winners.length || !winners.every(id => eligible.includes(id))) return null;
      for (const id of eligible) {
        if (seen.has(id)) continue;
        const candidates = seats.filter(s => (s?.player_id ?? s?.id) === id);
        const seat = candidates[0];
        if (candidates.length !== 1 || seat.in_hand === false || seat.folded === true ||
            seat.hand_status === "folded" || seat.status === "folded") return null;
        const value = made(game, seat.hole_cards, hand.board);
        if (!value || seat.hole_cards.some(card => visible.has(card))) return null;
        for (const card of seat.hole_cards) visible.add(card);
        seen.set(id, value);
      }
      const winner = seen.get(winners[0]);
      if (winners.some(id => seen.get(id).score !== winner.score)) return null;
      const others = eligible.filter(id => !winners.includes(id)).map(id => seen.get(id)).sort((a, b) => b.score - a.score);
      if (others.length && others[0].score >= winner.score) return null;
      const split = winners.length > 1;
      const common = split && winners.every(id => seen.get(id).boardOnly);
      const reason = split ? winner.label + (common ? " · 公共牌平分" : " · 牌力相同")
        : decision(game, winner, others[0]).reason;
      lines.push({ reason, winnerIds: [...winners], best: split && !common ? [] : winner.best,
        label: winner.label });
    }
    const [first] = lines;
    const single = lines.every(pot => pot.winnerIds.length === 1 && pot.winnerIds[0] === first.winnerIds[0]);
    const sameWin = single && lines.length > 1 && lines.every(pot => pot.reason === first.reason);
    const numbers = source && seatNumbers(game, hand, seats, source, seen);
    return { lines, best: lines.length === 1 || single ? first.best : [],
      ...(numbers && { comparisons: pots.map(pot => comparison(game, pot, seen, numbers)) }),
      reason: sameWin ? "主池和边池 · " + first.reason :
        lines.map((line, i) => (lines.length > 1 ? (i === 0 ? "主池" : "边池 " + i) + " · " : "") + line.reason).join(" / ") };
  }

  function categoryName(game, category) {
    if (!Object.hasOwn(names, game) || !Number.isInteger(category)) return null;
    return names[game][category] ?? null;
  }
  function showComparison(root, comparisons, seatName, heading) {
    if (!comparisons?.length) return;
    function add(parent, tag, cls, text) {
      const node = root.ownerDocument.createElement(tag);
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    }
    const box = add(root, "details", "rank-match");
    const head = add(box, "summary");
    add(head, "span", "match-heading", heading);
    add(head, "span", "match-toggle", "逐席对比");
    for (const [i,pot] of comparisons.entries()) {
      const panel = add(box, "section", "match-pot");
      if (comparisons.length > 1) add(panel, "b", "match-title", i ? "边池 " + i : "主池");
      const split = pot.rows.filter(row => row.won).length > 1;
      for (const row of pot.rows) {
        const line = add(panel, "div", "match-row" + (row.won ? " match-lead" : ""));
        const label = add(line, "span", "match-seat", seatName(row.seat));
        if (row.won) add(label, "b", "match-badge", split ? "平分" : "赢");
        add(line, "span", "match-type", row.category);
        const faces = add(line, "span", "match-faces");
        faces.setAttribute("aria-label", "成牌点数 " + row.faces.join("、") + (row.focus ? "，比 " + row.focus : ""));
        faces.setAttribute("role", "img");
        for (const rank of row.faces) add(faces, "b", rank === row.focus ? "match-key" : "", rank);
      }
      add(panel, "div", "match-reason", pot.explanation);
    }
  }

  const api = Object.freeze({ made, showdown, categoryName, showComparison });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldHandGuide = api;
})();

