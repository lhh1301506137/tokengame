// A single offline lesson. There are no transports, clocks, money accounts or
// model adapters here. The caller provides exactly the engines used in rooms.
const HERO = "p0";
const STACK = 200;
const isObject = x => !!x && typeof x === "object" && !Array.isArray(x);
const between = (n, low, high) => Number.isSafeInteger(n) && n >= low && n <= high;
const fail = code => { throw new Error(code); };

function randomChoice(input) {
  // Repeatable for a given public position and this bot's own visible cards.
  // Deliberately independent of deck order, further streets and hidden cards.
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  return () => {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
}

// This function receives only the acting player's projection. It cannot see
// another player's hole cards or the deck, even when a turn is simulated again.
export function practiceChoice(view, level, score) {
  const me = view.seats.find(s => s.id === view.actor_player_id);
  if (!me || me.id === HERO || !view.legal_actions?.length) fail("practice_not_bot_turn");
  const own = me.hole_cards ?? [];
  const pick = randomChoice(JSON.stringify([level, view.actor_player_id, view.revision, own,
    view.board, view.street, view.current_bet, view.pot_total]));
  const find = type => view.legal_actions.find(a => a.type === type);
  const press = level === "bold" ? 0.48 : level === "balanced" ? 0.24 : 0;
  const easy = level === "gentle";
  if (view.game_id === "zhajinhua") {
    if (find("look") && (view.round >= 3 || pick() < 0.68)) return { type: "look" };
    const category = own.length === 3 ? score(own) >>> 20 : -1;
    const choices = view.legal_actions.filter(a => a.type === "compare");
    if (choices.length && (view.round >= (easy ? 4 : 3) || (view.round > 1 && category >= 1 && pick() < press))) {
      const target = choices[Math.floor(pick() * choices.length)];
      return { type: "compare", targetPlayerId: target.target_player_id };
    }
    if (find("raise_stake") && view.stake < 4 && pick() < press * (category >= 1 ? 1.45 : 0.53)) {
      return { type: "raise_stake" };
    }
    if (!easy && category === 0 && view.stake >= 4 && pick() < 0.45) return { type: "fold" };
    return { type: find("call") ? "call" : "fold" };
  }
  const ranks = own.map(c => "23456789TJQKA".indexOf(c[0]));
  const category = view.board.length ? (score([...own, ...view.board]) >>> 20) : 0;
  const strong = view.board.length ? category >= 2 :
    ranks[0] === ranks[1] || Math.min(...ranks) >= 8;
  const size = find("bet") ?? find("raise");
  const call = find("call");
  const cost = call?.amount ?? 0;
  if (size && size.min_to <= 52 && cost < 18 && pick() < press * (strong ? 1.6 : 0.58)) {
    const amount = Math.min(size.max_to, Math.max(size.min_to, view.current_bet + Math.ceil(view.pot_total * 0.5)));
    return { type: size.type, amount };
  }
  if (find("check")) return { type: "check" };
  if (!call) return { type: "fold" };
  const fraction = cost / (view.pot_total + cost);
  if (!easy && !strong && cost > 2 && pick() < Math.min(0.82, fraction * (category ? 0.7 : 1.6))) {
    return { type: "fold" };
  }
  return { type: "call" };
}

function choiceFor(view, command) {
  const legal = view.legal_actions.find(a => a.type === command.type && a.target_player_id === command.targetPlayerId);
  if (!legal) fail("practice_illegal_action");
  const action = { playerId: view.actor_player_id, type: legal.type };
  if (legal.target_player_id) action.targetPlayerId = legal.target_player_id;
  if (legal.min_to !== undefined) {
    if (!between(command.amount, legal.min_to, legal.max_to)) fail("practice_amount");
    action.amount = command.amount;
  } else if (command.amount !== undefined) fail("practice_amount");
  return action;
}

function lessonConfig(input) {
  if (!isObject(input) || !["holdem", "zhajinhua"].includes(input.game) || !between(input.count, 2, 4)
    || !["gentle", "balanced", "bold"].includes(input.level)) fail("practice_config");
  return Object.freeze({ game: input.game, count: input.count, level: input.level });
}

export function createPractice({ HoldemHand, ZhajinhuaHand, shuffledDeck, analysis }) {
  let config, hand, deck, history, handNo, previousNet = null, version = 0;
  let original = null;
  let session = { hands: 0, wins: 0, net: 0 };
  function createHand(options, number, cards) {
    const three = options.game === "zhajinhua";
    const firstDealer = three ? options.count - 1 : options.count === 2 ? 0 : options.count - 3;
    const Engine = three ? ZhajinhuaHand : HoldemHand;
    return new Engine({ id: "practice-" + number, tableId: "practice", deck: [...cards],
      dealerIndex: (firstDealer + number - 1) % options.count,
      seats: Array.from({ length: options.count }, (_, i) => ({ id: "p" + i, stack: STACK })),
      // The lesson advances only on explicit commands. A learner can pause for
      // as long as needed, without changing real room deadlines.
      now: () => 0 });
  }
  function deal(options, number, same, tally) {
    const nextDeck = same ? deck : shuffledDeck();
    const nextHand = createHand(options, number, nextDeck);
    if (same && hand.status === "complete") previousNet = net();
    if (!same) previousNet = null;
    config = options;
    session = tally;
    deck = nextDeck;
    original = null;
    handNo = number;
    hand = nextHand;
    history = [];
  }
  function net() {
    return hand.publicProjection(HERO).seats[0].stack - STACK;
  }
  function tally() {
    if (hand.status !== "complete") return { ...session };
    const profit = net();
    return { hands: session.hands + 1, wins: session.wins + Number(profit > 0), net: session.net + profit };
  }
  function perform(view, command) {
    const action = choiceFor(view, command);
    const actor = view.seats.find(s => s.id === action.playerId);
    const result = hand.act(action);
    const after = hand.publicProjection(HERO).seats.find(s => s.id === action.playerId);
    history.push({ action, street: view.street, paid: after.total_commitment - actor.total_commitment,
      ...(result.eliminated_player_id && { eliminated: result.eliminated_player_id }) });
  }
  // 只用工作线程自己记录的动作和牌序重建。页面只能选择编号，不能重写记录。
  function replay(records) {
    const restored = createHand(config, handNo, deck);
    for (const entry of records) restored.act(entry.action);
    return restored;
  }
  function lastDecision() {
    const first = original ? original.step - 1 : 0;
    return history.findLastIndex((r,i) => i >= first && r.action.playerId === HERO);
  }
  function undo() {
    const last = lastDecision();
    if (last < 0) fail("practice_no_undo");
    const keep = history.slice(0, last);
    const restored = replay(keep);
    if (!original && hand.status === "complete") previousNet = net();
    hand = restored;
    history = keep;
  }
  function revisit(step) {
    if (hand.status !== "complete") fail("practice_not_over");
    if (original || !between(step, 1, history.length) || history[step - 1].action.playerId !== HERO) {
      fail("practice_invalid_decision");
    }
    const keep = history.slice(0, step - 1);
    const restored = replay(keep);
    if (restored.publicProjection(HERO).actor_player_id !== HERO) fail("practice_invalid_decision");
    const baseline = net();
    original = { step, history, previousNet };
    previousNet = baseline;
    hand = restored;
    history = keep;
  }
  function repeatDecision() {
    if (!original || history.length < original.step) fail("practice_no_attempt");
    const keep = original.history.slice(0, original.step - 1);
    hand = replay(keep);
    history = keep;
  }
  function restore() {
    if (!original) fail("practice_no_original");
    const restored = replay(original.history);
    if (restored.status !== "complete") fail("practice_not_over");
    hand = restored;
    history = original.history;
    previousNet = original.previousNet;
    original = null;
  }
  function snapshot() {
    const projection = hand.publicProjection(HERO);
    // No fake deadlines. Only the hero's projection ever crosses the worker boundary.
    delete projection.action_deadline_at;
    delete projection.completed_at;
    const me = projection.seats[0];
    const opponents = projection.seats.filter(s => !s.folded && s.id !== HERO && s.status !== "folded").length;
    const estimate = projection.actor_player_id === HERO && opponents ? analysis.equity({
      game: config.game, board: projection.board, own: me.hole_cards, looked: me.looked, opponents,
    }) : null;
    // 只带回原来这一步的选择和付出，不把原局的淘汰结果、后续动作或牌面带回桌上。
    const chosen = original && original.history[original.step - 1];
    const decision = chosen && { step: original.step, street: chosen.street, action: chosen.action, paid: chosen.paid };
    return structuredClone({ version, config, stack: STACK, hand_no: handNo, hand: projection,
      history, can_undo: lastDecision() >= 0, decision, estimate, tally: tally(),
      previous_net: previousNet, net: projection.status === "complete" ? net() : null });
  }
  function dispatch(message) {
    if (!isObject(message) || message.version !== version) fail("practice_stale");
    if (message.op === "start") {
      deal(lessonConfig(message.config), 1, false, { hands: 0, wins: 0, net: 0 });
    } else {
      if (!hand) fail("practice_absent");
      switch (message.op) {
        case "next":
          if (hand.status !== "complete") fail("practice_not_over");
          deal(config, handNo + 1, false, tally());
          break;
        case "retry":
          if (original) fail("practice_decision_active");
          deal(config, handNo, true, session);
          break;
        case "revisit": revisit(message.step); break;
        case "repeat_decision": repeatDecision(); break;
        case "restore": restore(); break;
        case "undo": undo(); break;
        case "bot": {
          const actor = hand.publicProjection(HERO).actor_player_id;
          if (!actor || actor === HERO) fail("practice_not_bot_turn");
          const view = hand.publicProjection(actor);
          perform(view, practiceChoice(view, config.level, analysis.score));
          break;
        }
        case "move": {
          const view = hand.publicProjection(HERO);
          if (view.actor_player_id !== HERO || !isObject(message.action)) fail("practice_not_your_turn");
          perform(view, message.action);
          break;
        }
        default: fail("practice_unknown_command");
      }
    }
    ++version;
    return snapshot();
  }
  return Object.freeze({ dispatch });
}
