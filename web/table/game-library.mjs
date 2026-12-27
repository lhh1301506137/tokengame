// Only local catalogue IDs are routable. The host decides which games may create rooms.
const covers = new Map([
  ["holdem", { label: "TEXAS HOLD’EM", ranks: ["K♥", "A♠"], line: "两张底牌，五张公共牌。用四轮下注争夺底池。" }],
  ["zhajinhua", { label: "THREE CARDS", ranks: ["Q♣", "Q♥", "Q♠"], line: "三张暗牌，闷跟或看牌。想试探对手，就选人比牌。" }],
]);
const prefix = "tokengold.shelf.v1.";

export function gameRecord(player, id) {
  const counts = player?.game_stats?.[id] ?? (id === "holdem" ? player : null);
  if (!player) return "暂无战绩数据";
  if (counts == null || counts.played === 0) return "还没打过私人桌";
  if (![counts.played, counts.won].every(n => Number.isSafeInteger(n) && n >= 0) || counts.won > counts.played) {
    return "暂无战绩数据";
  }
  return "私人桌 " + counts.played.toLocaleString("zh-CN") + " 手 · 赢过 " + counts.won.toLocaleString("zh-CN") + " 手";
}

export function libraryAvailability({ seated, activeGame, games, status }, id) {
  if (seated) return activeGame === id ? "resume" : "occupied";
  return status === "ready" && games.some(item => item.id === id) ? "create" : "unavailable";
}

function make(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function action(cls, text, handler) {
  const button = make("button", cls, text);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

function gameCover(game) {
  const art = covers.get(game.id);
  const box = make("div", "shelf-cover");
  const decor = make("div", "shelf-art");
  decor.setAttribute("aria-hidden", "true");
  const hand = make("div", "shelf-fan");
  for (const rank of art?.ranks ?? []) {
    const face = make("span", "shelf-card");
    face.dataset.suit = rank[1];
    face.append(make("b", "", rank[0]), make("i", "", rank[1]), make("strong", "", rank[1]));
    hand.append(face);
  }
  decor.append(hand, make("i", "shelf-chip chip-low"), make("i", "shelf-chip chip-high"));
  const caption = make("div", "shelf-label");
  const title = make("h2", "", game.name);
  title.id = "shelf-title-" + game.id;
  caption.append(make("small", "", art?.label ?? "CARD GAME"), title, make("span", "", "2–4 人  /  私人桌"));
  box.append(decor, caption);
  return box;
}

export function mountLibrary({ el, games, retry, openRoom, openPartner }) {
  const root = el("library-games"), feedback = el("library-feedback");
  const buttons = [el("library-all"), el("library-saved")];
  const selected = new Set();
  let onlySaved = false;
  let current;
  let storing = true;
  const rows = [];
  function syncStars() {
    try {
      if (storing) for (const game of games) {
        if (localStorage.getItem(prefix + game.id) === "1") selected.add(game.id);
        else selected.delete(game.id);
      }
    } catch { storing = false; }
  }
  syncStars();
  function flip(game) {
    const saved = !selected.has(game.id);
    if (saved) selected.add(game.id); else selected.delete(game.id);
    try {
      if (saved) localStorage.setItem(prefix + game.id, "1");
      else localStorage.removeItem(prefix + game.id);
    } catch { storing = false; }
    feedback.textContent = (saved ? "已收藏" : "已取消收藏") + game.name + (storing ? " · 仅此浏览器" : " · 未能保存，仅本页有效");
    render(current);
    if (onlySaved && !saved) buttons[1].focus();
  }
  buttons.forEach((button, i) => button.addEventListener("click", () => {
    onlySaved = !!i;
    feedback.textContent = "";
    render(current);
  }));
  el("library-retry").addEventListener("click", retry);
  for (const game of games) {
    const row = make("article", "shelf-game");
    row.dataset.game = game.id;
    row.setAttribute("aria-labelledby", "shelf-title-" + game.id);
    const head = gameCover(game);
    const star = action("shelf-star", "☆", () => flip(game));
    star.setAttribute("aria-label", "收藏" + game.name);
    head.append(star);
    const body = make("div", "shelf-body");
    const controls = make("div", "shelf-actions");
    const room = action("primary", "创建房间", () => openRoom(game.id));
    const drill = make("a", "shelf-practice", "单人练习 ↗");
    drill.href = "/practice?game=" + encodeURIComponent(game.id);
    drill.target = "_blank";
    drill.rel = "noopener noreferrer";
    const partner = action("shelf-partner", "配置 AI 搭档", () => openPartner(game.id));
    controls.append(room);
    if (covers.has(game.id)) controls.append(drill);
    const record = make("p", "shelf-record");
    record.title = "一手赢得任一底池就计一次，平分也计入。只统计本服务的私人桌。";
    const rules = make("details", "shelf-rules");
    const bodyText = make("p", "", game.rules);
    rules.append(make("summary", "", "详细桌规"), bodyText);
    const tools = make("div", "shelf-tools");
    tools.append(partner);
    if (covers.has(game.id)) {
      const ranks = make("a", "shelf-ranks", "牌型速查 ↗");
      ranks.href = drill.href + "&guide=ranks";
      ranks.target = "_blank";
      ranks.rel = "noopener noreferrer";
      ranks.setAttribute("aria-label", game.name + "牌型速查与看牌猜输赢");
      tools.append(ranks);
    }
    tools.append(rules);
    body.append(make("p", "shelf-line", covers.get(game.id)?.line ?? game.first_play), record, controls, tools);
    row.append(head, body);
    root.append(row);
    rows.push({ row, game, star, record, room, bodyText });
  }
  const setText = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  function render(view) {
    if (!view) return;
    current = view;
    buttons.forEach((item, i) => item.setAttribute("aria-pressed", String(!!i === onlySaved)));
    const error = view.status === "unavailable";
    const none = onlySaved && !selected.size;
    const loading = view.status === "loading";
    el("library-retry").hidden = !error;
    const messages = [];
    if (loading) messages.push("正在读取可开房的游戏…");
    if (error) messages.push("暂时连不上游戏目录，仍可在本机练习。");
    if (view.seated) messages.push("你已在私人桌，离桌后才能加入其他房间。");
    if (none) messages.push("还没有收藏。在全部游戏里点星标即可收藏。");
    setText(el("library-message"), messages.join(" "));
    setText(el("library-count"), (onlySaved ? selected.size : games.length) + " 款");
    for (const { row, game, star, record, room, bodyText } of rows) {
      const saved = selected.has(game.id);
      row.hidden = onlySaved && !saved;
      setText(star, saved ? "★" : "☆");
      star.title = saved ? "取消收藏" : "收藏到此浏览器";
      star.setAttribute("aria-pressed", String(saved));
      setText(record, gameRecord(view.player, game.id));
      const available = libraryAvailability(view, game.id);
      room.disabled = available === "occupied" || available === "unavailable";
      setText(room, { resume: "回到牌桌", create: "创建房间", occupied: "已在其他桌",
        unavailable: loading ? "读取中…" : "暂不可开房" }[available]);
      setText(bodyText, view.games.find(item => item.id === game.id)?.rules ?? game.rules);
    }
  }
  window.addEventListener("storage", event => {
    if (event.key === null || event.key.startsWith(prefix)) {
      syncStars(); feedback.textContent = ""; render(current);
    }
  });
  return { render };
}
