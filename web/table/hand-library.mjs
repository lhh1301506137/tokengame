// Only public settlement data is projected here. The table view also contains
// private cards and chat. Never serialize a view, a seat or an event directly.
import { createInsights } from "./hand-insights.mjs";
import { feedbackControls, preference, renderFeedbackSummary } from "./companion-feedback.mjs";
const LIMIT = 50;
const MAX_SIZE = 512 * 1024;
const NS = "tokengold.hand-library.v1.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GAMES = { holdem: "德州扑克", zhajinhua: "炸金花" };
const STREETS = { flop: "翻牌", turn: "转牌", river: "河牌" };
const CARDS = { c: "♣", s: "♠", d: "♦", h: "♥" };
const ACTIONS = {
  holdem: ["check", "call", "fold", "bet", "raise", "all_in"],
  zhajinhua: ["call", "fold", "raise", "raise_stake", "look", "compare"],
};

const positive = n => Number.isSafeInteger(n) && n > 0;
const chips = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e9;
const validId = id => typeof id === "string" && UUID.test(id);
const signed = n => (n > 0 ? "+" : "") + n.toLocaleString("zh-CN");
const seatLabel = (hand, seat) => seat === hand.mine ? "我 · " + seat + " 席" : seat + " 席";

// Opening posts are optional on older records. Never infer the blinds from
// who acts first, initial stacks or final payouts.
function openingPosts(opening, seats, holdem) {
  if (!opening || !seats.some(s => s.seat === opening.dealer) || !Array.isArray(opening.posted)
    || opening.posted.length !== (holdem ? 2 : seats.length)) return null;
  const posted = [], seen = new Set();
  for (const p of opening.posted) {
    const row = seats.find(s => s.seat === p?.seat);
    if (!row || seen.has(row.seat) || !positive(p.paid) || p.paid > row.start
      || (holdem ? !["big_blind", "small_blind"].includes(p.kind) : p.kind !== "ante")) return null;
    seen.add(row.seat);
    posted.push({ seat: row.seat, paid: p.paid, kind: p.kind });
  }
  if (holdem && posted[0].kind === posted[1].kind) return null;
  return { dealer: opening.dealer, posted };
}

// Distribution is optional. Keep an older hand playable if the transfer list
// is missing or cannot be reconciled with its complete public contribution log.
function publicDistribution(value, seats, opening, actions, holdem) {
  if (!opening || !Array.isArray(value?.pots) || !value.pots.length
    || value.pots.length > (holdem ? seats.length - 1 : 1)
    || !Array.isArray(value.refunds) || value.refunds.length > (holdem ? 1 : 0)) return;
  const paid = new Map(seats.map(s => [s.seat, 0]));
  const received = new Map(paid), live = new Set(paid.keys());
  for (const e of [...opening.posted, ...actions]) {
    if (e.street) continue;
    if (!live.has(e.seat)) return;
    paid.set(e.seat, paid.get(e.seat) + e.paid);
    if (e.action === "fold") live.delete(e.seat);
    if (e.action === "compare") live.delete(e.eliminated);
  }
  if (seats.some(s => paid.get(s.seat) > s.start)) return;
  const pots = [], refunds = [];
  let allowed = live;
  for (const pot of value.pots) {
    if (!positive(pot?.amount) || !Array.isArray(pot.eligible) || !pot.eligible.length
      || pot.eligible.length > allowed.size || new Set(pot.eligible).size !== pot.eligible.length
      || pot.eligible.some(n => !allowed.has(n)) || !Array.isArray(pot.awards)
      || !pot.awards.length || pot.awards.length > pot.eligible.length) return;
    if (pots.length === 0 && pot.eligible.length !== live.size) return;
    if (pots.length > 0 && pot.eligible.length >= allowed.size) return;
    allowed = new Set(pot.eligible);
    const awards = [], share = Math.floor(pot.amount / pot.awards.length);
    for (const row of pot.awards) {
      if (!allowed.has(row?.seat) || !positive(row.amount) || awards.some(a => a.seat === row.seat)) return;
      const odd = awards.length < pot.amount % pot.awards.length;
      if (row.amount !== share + Number(odd) || row.odd !== (odd ? true : undefined)) return;
      awards.push({ seat: row.seat, amount: row.amount, ...(odd && { odd: true }) });
      received.set(row.seat, received.get(row.seat) + row.amount);
    }
    pots.push({ amount: pot.amount, eligible: [...allowed], awards });
  }
  if (holdem) {
    const [[seat, high], [, next]] = [...paid].sort((a, b) => b[1] - a[1]);
    if (high > next) {
      const refund = value.refunds[0];
      if (refund?.seat !== seat || refund.amount !== high - next) return;
      refunds.push({ seat, amount: refund.amount });
      received.set(seat, received.get(seat) + refund.amount);
    } else if (value.refunds.length) return;
  }
  if (seats.some(s => received.get(s.seat) - paid.get(s.seat) !== s.net)) return;
  return { pots, refunds };
}

// Self contained for the standalone replay. Render with text nodes only.
export function renderDistribution(root, distribution) {
  const key = JSON.stringify(distribution ?? null);
  if (key === root._distributionKey) return;
  root._distributionKey = key;
  root.replaceChildren();
  root.hidden = !distribution;
  if (!distribution) return;
  const { pots, refunds } = distribution;
  const node = (tag, text) => {
    const item = root.ownerDocument.createElement(tag);
    item.textContent = text;
    return item;
  };
  const awarded = pots.reduce((sum, p) => sum + p.amount, 0);
  const returned = refunds.reduce((sum, r) => sum + r.amount, 0);
  root.append(node("strong", "投入 " + (awarded + returned) + " · 派奖 " + awarded + (returned ? " · 退回 " + returned : "")));
  for (const [i, pot] of pots.entries()) {
    const line = node("div", "");
    const label = pots.length === 1 ? "底池" : i === 0 ? "主池" : "边池 " + i;
    line.append(node("b", label + " · " + pot.amount),
      node("span", pot.awards.map(a => a.seat + " 席分得 " + a.amount + (a.odd ? "（含零头 1）" : "")).join("、")));
    if (pots.length > 1) line.append(node("small", "可争夺　" + pot.eligible.join("、") + " 席"));
    root.append(line);
  }
  for (const r of refunds) root.append(node("div", "未获跟注 · " + r.seat + " 席收回 " + r.amount + " 筹码"));
}

// Both entrypoints (live review and saved library) must go through this
// projection. No identifiers, timestamps, free text or viewer-relative data.
export function publicHand(hand, game) {
  if (!hand || typeof game !== "string" || !Object.hasOwn(GAMES, game)
    || !Array.isArray(hand.seats) || hand.seats.length < 2 || hand.seats.length > 4
    || !Array.isArray(hand.actions) || hand.actions.length > 128
    || !Number.isSafeInteger(hand.omitted) || hand.omitted < 0 || !Array.isArray(hand.board)) return null;
  const occupied = new Set(), seats = [];
  let net = 0;
  for (const row of hand.seats) {
    if (!row || !positive(row.seat) || row.seat > 4 || occupied.has(row.seat)
      || !chips(row.start) || !chips(row.end) || row.end - row.start !== row.net) return null;
    occupied.add(row.seat);
    net += row.net;
    seats.push({ seat: row.seat, start: row.start, end: row.end, net: row.net });
  }
  if (net !== 0) return null;

  // Store the final public board once. A replay can reveal it only as far
  // as the selected street. There are no public board cards in 炸金花.
  const holdem = game === "holdem";
  if (!(holdem ? [0, 3, 4, 5] : [0]).includes(hand.board.length)
    || Array.from(hand.board).some(code => typeof code !== "string" || !/^[2-9TJQKA][cdhs]$/.test(code))
    || new Set(hand.board).size !== hand.board.length) return null;
  const actions = [];
  for (const event of hand.actions) {
    if (!event) return null;
    if (typeof event.street === "string") {
      if (holdem ? !Object.hasOwn(STREETS, event.street) : !/^round_([2-9]|10)$/.test(event.street)) return null;
      actions.push({ street: event.street });
    } else {
      if (!occupied.has(event.seat) || !ACTIONS[game].includes(event.action)
        || (event.paid !== undefined && !chips(event.paid))) return null;
      const compared = event.action === "compare" && (event.target !== undefined || event.eliminated !== undefined);
      if (compared && (!occupied.has(event.target) || event.target === event.seat
        || ![event.seat, event.target].includes(event.eliminated))) return null;
      actions.push({ seat: event.seat, action: event.action, paid: event.paid ?? 0,
        ...(compared && { target: event.target, eliminated: event.eliminated }),
        ...(event.automatic === true && { automatic: true }) });
    }
  }
  const opening = openingPosts(hand.opening, seats, holdem);
  const distribution = !hand.omitted && publicDistribution(hand.distribution, seats, opening, actions, holdem);
  return { game, seats, board: [...hand.board], actions, omitted: hand.omitted, ...(opening && { opening }),
    ...(distribution && { distribution }) };
}

function normalize(hand) {
  if (!hand || !validId(hand.id) || !positive(hand.number) || !positive(hand.savedAt)
    || hand.savedAt > 8.64e15) return null;
  const clean = publicHand(hand, hand.game);
  if (!clean?.seats.some(s => s.seat === hand.mine)) return null;
  // This is only read from local records. extractPublicHand never forwards
  // feedback from a server projection, and publicHand never exports it.
  const feedback = preference(hand.feedback)?.id;
  return { id: hand.id, number: hand.number, savedAt: hand.savedAt, mine: hand.mine, ...clean,
    ...(feedback && { feedback }) };
}

export function extractPublicHand(view, playerId, savedAt = Date.now()) {
  const review = view?.last_review, viewer = view?.viewer_seat_id;
  if (typeof viewer !== "string" || !viewer || !Array.isArray(review?.seats) || !Array.isArray(view.seats)
    || typeof review.hand_id !== "string" || !positive(review.hand_index)) return null;
  const me = view.seats.find(s => s?.seat_id === viewer && s.player_id === playerId && s.is_viewer === true);
  const mine = review.seats.find(s => s?.seat_id === viewer);
  if (!me || !mine || me.seat_index + 1 !== mine.seat) return null;
  const prefix = "hand-" + review.hand_index + "-";
  if (!review.hand_id.startsWith(prefix)) return null;
  return normalize({
    id: review.hand_id.slice(prefix.length), game: view.room?.game_id, number: review.hand_index,
    savedAt, mine: mine.seat, seats: review.seats, board: review.board,
    actions: review.actions, omitted: review.omitted, opening: review.opening,
    distribution: review.distribution,
  });
}

// 仅用校验后的手牌 UUID 拦截迟到的结算。不同房间和不同游戏可以重用同一个手号。
function exclusions(...ids) {
  return [...new Set(ids)].slice(0, LIMIT);
}
function empty() { return { enabled: false, cursor: null, excluded: [], hands: [] }; }
function decode(raw) {
  if (raw === null) return empty();
  if (raw.length > MAX_SIZE) throw new Error("invalid hand library");
  const data = JSON.parse(raw);
  if (!data || typeof data.enabled !== "boolean" || !(data.cursor === null || validId(data.cursor))
    || !Array.isArray(data.hands) || data.hands.length > LIMIT) throw new Error("invalid hand library");
  const hands = data.hands.map(normalize);
  if (hands.includes(null) || new Set(hands.map(h => h.id)).size !== hands.length) throw new Error("invalid hand");
  const { capture, cursor, excluded = [] } = data;
  if ((capture !== undefined && (typeof capture !== "string" || !/^[0-9a-f]{32}$/.test(capture)))
    || !Array.isArray(excluded) || excluded.length > LIMIT || !excluded.every(validId)) throw new Error("invalid capture");
  // 旧版只有一个游标。若记录不存在，它可能是开启时跳过的手，也可能已被删除。
  const skipped = cursor && !hands.some(h => h.id === cursor) ? exclusions(cursor, ...excluded) : excluded;
  return { enabled: data.enabled, capture, cursor, excluded: skipped, hands };
}

function cardsFor(hand, step) {
  if (step === hand.actions.length) return hand.board;
  const last = hand.actions.slice(0, step).findLast(event => event.street);
  return hand.board.slice(0, ({ flop: 3, turn: 4, river: 5 })[last?.street] ?? 0);
}

export function createHandLibrary({ root, labels, preview, theater, reviewRating, previewFromTable, rehearse, forgetHand, ask }) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const node = (tag, text, className) => {
    const item = doc.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  };
  const button = (text, onClick, css = "ghost") => {
    const item = node("button", text, css);
    item.type = "button";
    item.addEventListener("click", onClick);
    return item;
  };
  const header = node("div", undefined, "library-bar");
  const title = node("h2", "本机牌谱");
  const toggle = node("input");
  toggle.type = "checkbox";
  toggle.id = "hand-library-save";
  const label = node("label", undefined, "library-save");
  label.append(toggle, "保存本机牌谱");
  header.append(title, label);
  const hint = node("p", "开启后，在此浏览器为当前玩家保留最近 50 手的公开动作、公牌、筹码变化和你点选的搭档反馈。不保存昵称、底牌和对话。为避免重复保存，另记最多 50 个删除或跳过的手牌标识，清空时一并移除。", "hint");
  const status = node("p", "", "hint library-status");
  status.setAttribute("role", "status");
  const controls = node("div", undefined, "library-bar");
  const filter = node("select");
  filter.setAttribute("aria-label", "筛选游戏");
  for (const [id, text] of Object.entries({ all: "全部游戏", ...GAMES })) {
    const item = node("option", text);
    item.value = id;
    filter.append(item);
  }
  filter.value = "all";
  const total = node("strong");
  const clear = button("清空牌谱", clearLibrary, "ghost danger");
  controls.append(filter, total, clear);
  const wrapper = node("div", undefined, "library-content");
  const list = node("div", undefined, "library-list");
  const replay = node("div", undefined, "library-replay");
  const caption = node("h3");
  caption.tabIndex = -1;
  const balances = node("div", undefined, "library-balances");
  const pots = node("section", undefined, "pot-breakdown");
  pots.setAttribute("aria-label", "底池分配");
  const board = node("div", undefined, "library-board");
  const line = node("p", undefined, "library-current");
  line.setAttribute("aria-live", "polite");
  const nav = node("div", undefined, "library-steps");
  const first = button("开局", () => go(0));
  const back = button("上一步", () => go(step - 1));
  const next = button("下一步", () => go(step + 1));
  const last = button("结算", () => go(Infinity));
  nav.append(first, back, next, last);
  const detail = node("div", undefined, "library-bar");
  const omitted = node("span", undefined, "hint");
  const remove = button("删除本手", deleteHand, "ghost danger");
  detail.append(omitted, remove);
  const watch = button("牌桌回放", () => {
    const hand = current();
    if (key && !unreadable && hand) theater?.open(hand, hand.game, "library");
  }, "primary");
  watch.hidden = !theater;
  let rehearsing = null;
  const rehearseButton = button("用这手预演", () => {
    if (!key || unreadable || !rehearse || !theater?.decisionScenes) return;
    const hand = current();
    // 另一页面可能刚删除记录。不能改用自动选中的下一手。
    refresh();
    if (!hand || unreadable || hand !== current()) {
      status.textContent = "本机牌谱已更新，请重新选择。";
      return;
    }
    const points = theater.decisionScenes(hand);
    if (!points.length) {
      status.textContent = "这手缺少完整记录或没有本人主动决定，仍可看回放。";
      return;
    }
    const message = rehearse({gameId: hand.game, number: hand.number, step, points});
    if (message) status.textContent = message;
    else rehearsing = hand;
  });
  rehearseButton.id = "library-rehearse";
  rehearseButton.hidden = !theater?.decisionScenes || !rehearse;
  const heading = node("div", undefined, "library-bar");
  heading.append(caption, watch, rehearseButton);
  const rating = node("section", undefined, "library-rating");
  const summary = node("section", undefined, "rating-summary");
  const showRating = feedbackControls({ node, button, root: rating, update: rate, preview });
  let reviewing = null;
  const tableRating = reviewRating && feedbackControls({ node, button, root: reviewRating,
    update: (target, id) => {
      if (!reviewing || reviewing.id !== target.id) return;
      if (!target.temporary) return rate(target,id);
      reviewing.temporaryChoice = id;
      renderTableRating();
    }, preview: previewFromTable });
  replay.append(heading, board, line, nav, balances, pots, rating, detail);
  wrapper.append(list, replay);
  const insights = createInsights({ node, button, gameNames: GAMES, dateLabel, preview, select: selectHand });
  root.replaceChildren(header, hint, status, controls, summary, insights.panel, wrapper);

  let player = null, key = null, lastObserved = null, previous = null, data = empty();
  let paused = [];
  let selected = null, step = Infinity, unreadable = false, unavailable = "", generation = 0;
  function visibleHands() {
    return data.hands.filter(h => filter.value === "all" || h.game === filter.value);
  }
  function current() { return data.hands.find(h => h.id === selected); }
  function selectHand(hand, at, focus = true) {
    const index = visibleHands().indexOf(hand);
    if (!key || unreadable || index < 0) return;
    selected = hand.id;
    for (const [i, child] of Array.from(list.children).entries()) child.setAttribute("aria-pressed", String(i === index));
    insights.mark(index);
    focusReplay(hand);
    go(at);
    if (focus) {
      caption.focus?.({ preventScroll: true });
      replay.scrollIntoView?.({ block: "nearest" });
    }
  }
  function describe(hand, event) {
    if (event.street) return STREETS[event.street] ?? "第 " + event.street.slice(6) + " 轮";
    const type = hand.game === "zhajinhua" && event.action === "raise" ? "raise_stake" : event.action;
    if (event.action === "compare" && event.target) return seatLabel(hand, event.seat) + " 与 " + seatLabel(hand, event.target)
      + " 比牌，投入 " + event.paid + "，" + seatLabel(hand, event.eliminated) + " 出局";
    return seatLabel(hand, event.seat) + " · " + (labels[type] ?? type)
      + (event.paid ? " " + event.paid : "") + (event.automatic ? "（自动）" : "");
  }
  function go(at) {
    const hand = current();
    if (!hand) return;
    const end = hand.actions.length;
    step = Math.min(end, Math.max(0, at));
    const settled = step === end;
    first.disabled = back.disabled = step === 0;
    next.disabled = last.disabled = settled;
    const cards = cardsFor(hand, step);
    board.hidden = hand.game !== "holdem";
    board.replaceChildren(...cards.map(card => {
      const face = card[0] === "T" ? "10" : card[0];
      return node("span", face + CARDS[card[1]], "library-card" + ("hd".includes(card[1]) ? " red" : ""));
    }));
    if (!cards.length) board.textContent = "尚无公共牌";
    line.textContent = step + " / " + end + "　" + (step ? describe(hand, hand.actions[step - 1]) : hand.omitted ? "记录起点" : "开局");
    first.textContent = hand.omitted ? "起点" : "开局";
    balances.hidden = !settled;
    renderDistribution(pots, settled ? hand.distribution : null);
    if (settled) balances.replaceChildren(...hand.seats.map(s =>
      node("p", seatLabel(hand, s.seat) + "　" + s.start + " → " + s.end + "　" + signed(s.net), s.seat === hand.mine ? "mine" : "")));
    omitted.textContent = hand.omitted ? "已略去前 " + hand.omitted + " 步" : "记录于本机时间";
  }
  function draw(message = "") {
    if (rehearsing && (!key || unreadable || !data.hands.includes(rehearsing))) {
      rehearsing = null;
      forgetHand?.();
    }
    if (!key || unreadable || !data.hands.some(h => h.id === selected)) theater?.close("library");
    toggle.checked = data.enabled;
    toggle.disabled = !key || unreadable;
    controls.hidden = !data.hands.length && !unreadable;
    clear.disabled = !key;
    filter.disabled = !data.hands.length;
    const hands = visibleHands();
    const net = hands.map(h => h.seats.find(s => s.seat === h.mine).net);
    total.textContent = hands.length + " 手 · 合计 " + signed(net.reduce((a, b) => a + b, 0));
    status.textContent = message || (!key ? unavailable || "正在读取玩家资料。" : data.enabled
      ? hands.length ? "只统计已保存的牌局。删除牌谱不影响钱包和战绩。" : "等待这款游戏的下一手结算。"
      : data.hands.length ? "已停止保存，原有牌谱保留在本机。" : "默认关闭，开启后仅保存之后收到的结算。");
    wrapper.hidden = !hands.length;
    if (!hands.some(h => h.id === selected)) { selected = hands[0]?.id ?? null; step = Infinity; }
    insights.render(hands, filter.value, hands.indexOf(current()));
    renderFeedbackSummary({ node, button, root: summary, hands, select: selectHand });
    renderTableRating();
    list.replaceChildren(...hands.map((hand, i) => {
      const row = button("", () => selectHand(hand, Infinity, false), "library-row");
      row.setAttribute("aria-pressed", String(hand.id === selected));
      const label = node("span", GAMES[hand.game] + " · 第 " + hand.number + " 手");
      const feedback = preference(hand.feedback);
      label.append(node("small", dateLabel(hand) + (feedback ? " · " + feedback.label : "")));
      row.append(label, node("strong", signed(net[i]), net[i] > 0 ? "win" : net[i] < 0 ? "loss" : ""));
      return row;
    }));
    if (current()) { focusReplay(current()); go(step); }
    else {
      caption.textContent = line.textContent = omitted.textContent = "";
      board.replaceChildren(); balances.replaceChildren(); renderDistribution(pots, null); showRating(null);
    }
  }
  function dateLabel(hand) {
    return new Date(hand.savedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  }
  function focusReplay(hand) {
    caption.textContent = GAMES[hand.game] + " · 第 " + hand.number + " 手　" + dateLabel(hand);
    showRating(hand, ratingHint(hand));
  }
  function ratingHint(hand) {
    return hand.feedback ? "已随本手保留在本机，不会修改搭档。" : "选择一项随本手保存，仅本机可见。";
  }
  function renderTableRating() {
    if (!tableRating) return;
    if (!reviewing) return tableRating(null);
    const hand = data.hands.find(h => h.id === reviewing.id && h.game === reviewing.game
      && h.number === reviewing.number && h.mine === reviewing.mine);
    if (hand && !unreadable) {
      reviewing.temporaryChoice = undefined;
      tableRating(hand, reviewing.error || ratingHint(hand), reviewing.active);
    } else {
      tableRating({ id:reviewing.id, game:reviewing.game, temporary:true, feedback:reviewing.temporaryChoice },
        "本机没有这手牌谱。可临时预览，关闭或切换复盘后清除。", reviewing.active);
    }
  }
  function reviewFeedback(view, hand) {
    if (!tableRating) return;
    const me = view?.seats?.find(s => s.is_viewer === true && s.player_id === player && s.seat_id === view.viewer_seat_id);
    const seat = hand?.seats.find(s => s.seat_id === me?.seat_id);
    const game = view?.room?.game_id;
    const prefix = "hand-" + hand?.hand_index + "-";
    const id = hand?.hand_id?.startsWith(prefix) && hand.hand_id.slice(prefix.length);
    if (!me || !player || !seat || seat.seat !== me.seat_index + 1 || !validId(id) || !Object.hasOwn(GAMES, game)) {
      reviewing = null;
    } else {
      if (reviewing?.id !== id) reviewing = { id, game, number: hand.hand_index, mine: seat.seat };
      reviewing.active = view.hand?.status === "active";
    }
    renderTableRating();
  }
  function refresh() {
    if (!key) return;
    let raw;
    try {
      raw = win.localStorage.getItem(key);
      if (raw === previous && !unreadable) return;
      if (raw === null) paused = [];
      data = decode(raw);
      previous = raw;
      unreadable = false;
      draw();
    } catch {
      // A corrupt value can be explicitly cleared if it is still identical.
      // A failed read cannot establish which value would be removed.
      previous = raw;
      data = empty();
      unreadable = true;
      draw("无法读取本机牌谱，已暂停记录。请检查浏览器存储设置，或清空本机牌谱后重试。");
    }
  }
  // Re-read inside the same player lock as the write. A storage event can arrive too late.
  function change(operation) {
    if (!key) return;
    const owner = generation;
    const apply = () => {
      if (owner !== generation) return;
      refresh();
      operation();
    };
    const failed = () => {
      if (owner === generation) draw("无法同步本机牌谱，未更改记录。请检查浏览器权限。");
    };
    try {
      const locks = win.navigator?.locks;
      if (locks?.request) locks.request(key, apply).catch(failed);
      else apply();
    } catch { failed(); }
  }
  function commit(updated, message) {
    try {
      const raw = JSON.stringify(updated);
      if (raw.length > MAX_SIZE) throw new Error("capacity");
      win.localStorage.setItem(key, raw);
      previous = raw;
      data = updated;
      draw(message);
      return true;
    } catch {
      draw("保存失败，原记录未更改。请检查浏览器存储空间和权限。");
      return false;
    }
  }
  // Explicitly editing a saved hand is independent of capturing future hands.
  // Keep the displayed record and previous choice across the lock wait.
  function rate(target, feedback) {
    if (!key || unreadable || !data.hands.includes(target) || (feedback !== undefined && !preference(feedback))) return;
    change(() => {
      if (unreadable) return;
      const hand = data.hands.find(h => h.id === target.id && h.savedAt === target.savedAt
        && h.game === target.game && h.mine === target.mine && h.number === target.number);
      if (!hand) return;
      const reject = message => {
        if (reviewing?.id === hand.id) reviewing.error = message;
        draw(message);
      };
      if (hand.feedback !== target.feedback) return reject("另一页面已修改反馈，已保留新选择。请核对后再试。");
      const next = { ...hand };
      if (feedback) next.feedback = feedback;
      else delete next.feedback;
      if (reviewing?.id === hand.id) reviewing.error = "";
      const ok = commit({ ...data, hands: data.hands.map(row => row === hand ? next : row) },
        feedback ? "反馈已保存在本机，未改变搭档设置。" : "已移除这手的反馈。");
      if (!ok) reject("未能保存反馈，原记录保留。");
    });
  }
  // Collect consent without holding a Web Lock. Validate the same snapshot
  // again inside the write lock, even if no storage event has arrived yet.
  async function clearLibrary() {
    if (!key || !ask) return;
    const owner = generation, snapshot = previous;
    if (snapshot === undefined) return draw("无法读取本机牌谱，请检查浏览器存储权限后重试。");
    const unchanged = () => owner === generation && previous === snapshot;
    const count = unreadable ? "无法读取的记录" : "共 " + data.hands.length + " 手";
    if (!await ask({ heading:"清空本机牌谱？", detail:"清空当前玩家在本站所有游戏的牌谱（" + count +
      "），同时关闭保存。此操作无法撤销，钱包和战绩会保留。", action:"清空牌谱", danger:true }, unchanged)) return;
    if (owner !== generation) return;
    change(() => {
      if (!unchanged()) return draw("牌谱已变化，未清空。请核对最新记录。");
      try { win.localStorage.removeItem(key); } catch { draw("清空失败，请检查浏览器存储权限。"); return; }
      previous = undefined;
      filter.value = "all";
      refresh();
    });
  }
  async function deleteHand() {
    const hand = current(), owner = generation, capture = data.capture;
    if (!hand || !ask || unreadable) return;
    const unchanged = () => owner === generation && !unreadable && capture === data.capture &&
      current()?.id === hand.id && JSON.stringify(hand) === JSON.stringify(current());
    if (!await ask({ heading:"删除这手牌谱？", detail:GAMES[hand.game] + " · 第 " + hand.number +
      " 手。会同时移除这手的搭档反馈。此操作无法撤销，钱包和战绩会保留。", action:"删除本手", danger:true }, unchanged)) return;
    if (owner !== generation) return;
    change(() => {
      if (!unchanged()) return draw("本手或保存状态已变化，未删除。请先核对记录。");
      commit({ ...data, excluded: exclusions(hand.id, ...data.excluded),
        hands: data.hands.filter(h => h.id !== hand.id) }, "已删除这手牌谱。");
    });
  }
  toggle.addEventListener("change", () => {
    const enabled = toggle.checked;
    const hadRecord = previous != null;
    change(() => {
      if (unreadable || (hadRecord && previous === null) || data.enabled === enabled) return;
      if (!enabled) return commit({ ...data, enabled }, "已停止记录。");
      // 清空会移除整条本机记录。新代号不能复用原值，即使同一个玩家立即重新开启。
      const capture = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
      const cursor = lastObserved?.id ?? data.cursor;
      const excluded = exclusions(...(cursor ? [cursor] : []), ...paused, ...data.excluded);
      if (commit({ ...data, enabled, capture, cursor, excluded }, "已开启。之后收到的结算将保存在本机。")) paused = [];
    });
  });
  filter.addEventListener("change", () => { selected = null; draw(); });
  win.addEventListener?.("storage", event => { if (key && (event.key === key || event.key === null)) refresh(); });

  function setPlayer(id, message = "") {
    const next = (typeof id === "string" && id.startsWith("TG-") && validId(id.slice(3))) ? id : null;
    const reason = !next && typeof message === "string" ? message : "";
    if (next === player && reason === unavailable) return;
    generation++;
    unavailable = reason;
    player = next;
    key = player ? NS + player : null;
    previous = undefined;
    data = empty();
    paused = [];
    lastObserved = selected = reviewing = null;
    filter.value = "all";
    unreadable = false;
    if (key) refresh(); else draw();
  }
  function observe(view) {
    const review = view?.last_review;
    if (!player || !review || lastObserved?.source === review.hand_id) return;
    const hand = extractPublicHand(view, player);
    if (!hand) return;
    lastObserved = { source: review.hand_id, id: hand.id };
    if (!data.enabled) refresh();
    if (unreadable) return;
    // 未开启时不写存储。即便另一页的停用通知晚到，锁内也要记住这手已跳过。
    const skip = () => { paused = exclusions(hand.id, ...paused); };
    if (!data.enabled) return skip();
    const capture = data.capture;
    change(() => {
      if (unreadable) return;
      if (!data.enabled || capture !== data.capture) return skip();
      if (hand.id === data.cursor || data.excluded.includes(hand.id) || paused.includes(hand.id)
        || data.hands.some(h => h.id === hand.id)) return;
      const hands = [hand, ...data.hands].slice(0, LIMIT);
      commit({ ...data, cursor: hand.id, hands });
    });
  }
  draw();
  return { setPlayer, observe, refresh, reviewFeedback,
    reviewDistribution: (target, hand, game) => renderDistribution(target, hand && publicHand(hand, game)?.distribution) };
}

