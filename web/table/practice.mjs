import "/game-catalog.js";
import "/card-insight.js";
import "/hand-guide.js";
import "/rank-guide.js";
import "/wager-sizing.js";
import "/table-motion.js";
import "/table-foley.js";

const el = id => document.getElementById(id);
const games = globalThis.TokenGoldGames;
const title = { p0: "你", p1: "松鼠", p2: "白鹭", p3: "黑豹" };
const levels = { gentle: "入门", balanced: "均衡", bold: "进攻" };
const actions = { fold: "弃牌", look: "看牌", check: "过牌", call: "跟注", bet: "下注", raise: "加注",
  raise_stake: "加一档", compare: "比牌", all_in: "全下" };
const streets = { preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌" };
const reasons = { all_others_folded: "其余玩家已弃牌", comparison: "比牌决胜", showdown: "摊牌" };
const suits = { s: ["♠", "黑桃"], h: ["♥", "红桃"], d: ["♦", "方块"], c: ["♣", "梅花"] };
const streetName = s => streets[s] ?? (s.startsWith("round_") ? "第 " + s.slice(6) + " 轮" : "结算");
const signed = n => n > 0 ? "+" + n : String(n);
const byType = t => view.hand.legal_actions.find(a => a.type === t);
const isThree = () => view.config.game === "zhajinhua";
const ended = () => view.hand.status === "complete";
const myTurn = () => view.hand.actor_player_id === "p0";
const settings = el("config");
const decisions = el("decision-dialog");
const ranks = el("rank-dialog");
let showRanks;
let initialGuide = false;
let view = null, assistant, pending = false, paused = false, timer = null, stopped = false;
let privateGuide = null, resultGuide = null;
let intent = "";
let operation = null;

// 只根据本次已完成的练习操作区分反馈。撤回、聚焦和设置变更不重放旧行动。
function practiceCue(op, before, after) {
  if (["undo", "revisit", "repeat_decision", "restore"].includes(op)) return "undo";
  if (["start", "retry", "next"].includes(op)) return "deal";
  if (!before || after.history.length !== before.history.length + 1) return "";
  if (after.hand.status === "complete") return after.net > 0 ? "win" : after.net < 0 ? "lose" : "tie";
  if (after.hand.board.length > before.hand.board.length) return "board";
  const { action, paid } = after.history.at(-1);
  if (action.type === "look") return "reveal";
  if (paid > 0) return "wager";
  return action.type === "fold" ? "fold" : "check";
}

// 练习桌每次回执恰好推进一步，动作与发新牌或训练输赢可以同时发生。
// 复用私人桌的材质，仍保留练习桌自己的胜、负、平短提示。
function practiceClips(cue, before, after) {
  if (!after || !cue || cue === "undo") return [];
  if (cue === "deal") return [{ name: after.config.game === "zhajinhua" ? "dealThree" : "deal" }];
  const { action, paid } = after.history.at(-1);
  const actor = before.hand.seats.find(seat => seat.id === action.playerId);
  const allIn = after.config.game === "holdem" && paid > 0 && paid === actor?.stack;
  const name = allIn ? "all_in" : action.type === "raise_stake" ? "raise" : action.type;
  const clips = [{ name }];
  const newCards = after.hand.board.length - before.hand.board.length;
  if (newCards > 0) {
    const times = globalThis.TokenGoldTableMotion.beats.board.slice(before.hand.board.length, after.hand.board.length);
    clips.push({ name: "board", flips: times.map(ms => ms - times[0]), delay: globalThis.TokenGoldTableMotion.beats.practiceBoard });
  } else if (after.hand.round > before.hand.round) clips.push({ name: "round", delay: globalThis.TokenGoldTableMotion.beats.practiceRound });
  return clips;
}

function practiceResultAt(clips) {
  const { beats } = globalThis.TokenGoldTableMotion;
  let end = 0;
  for (const { name, flips, delay = 0 } of clips) {
    const duration = flips ? flips.at(-1) + beats.flip :
      name === "fold" ? beats.discard : name === "check" ? 170 : beats.stake;
    end = Math.max(end, delay + duration);
  }
  return end;
}

// 音效没有网络、存储或计时器。只有玩家点击之后才创建声源，
// 浏览器不支持或拒绝播放时，不影响练习桌收发操作。
function practiceAudio(button, label, host) {
  const tones = {
    deal: [540, 720], board: [523, 659, 784], reveal: [440, 660],
    wager: [1030, 1330], check: [460], fold: [355, 255],
    win: [523, 659, 784, 1047], lose: [392, 330], tie: [494, 587],
  };
  let audio = null, sample;
  const voices = new Set();
  function silence() {
    for (const stop of [...voices]) stop();
  }
  function close(failed = false) {
    const previous = audio;
    audio = null;
    sample = null;
    silence();
    if (previous) {
      try { previous.close().catch(() => {}); } catch { /* 设备已关闭。 */ }
    }
    button.setAttribute("aria-pressed", "false");
    button.title = failed ? "音效不可用，点击重试" : "开启本页音效";
    label.textContent = failed ? "不可用" : "音效关";
  }
  button.addEventListener("click", async () => {
    if (audio) { close(); return; }
    let context = null;
    try {
      context = audio = new host.AudioContext();
      if (context.state === "suspended") await context.resume();
      if (audio !== context) return;
      if (context.state !== "running") { close(true); return; }
      button.setAttribute("aria-pressed", "true");
      button.title = "关闭本页音效";
      label.textContent = "音效开";
    } catch { if (audio === context) close(true); }
  });
  function play(cue, before, after, clips = practiceClips(cue, before, after)) {
    const notes = tones[cue];
    if (!notes || !audio || audio.state !== "running" || button.getAttribute("aria-pressed") !== "true") return;
    silence();
    try {
      let start = audio.currentTime;
      if (after && host.TokenGoldTableFoley && sample !== false) {
        try {
          sample ??= host.TokenGoldTableFoley(audio);
          const prepared = clips.map(({ name, flips, delay = 0 }) => ({ buffer: sample(name, flips), delay }));
          start = audio.currentTime;
          for (const { buffer, delay } of prepared) {
            const node = audio.createBufferSource();
            node.buffer = buffer;
            node.connect(audio.destination);
            const stop = () => { node.disconnect(); voices.delete(stop); };
            node.onended = stop;
            voices.add(stop);
            node.start(start + delay / 1000);
          }
          if (after.hand.status !== "complete") return;
        } catch {
          start = audio.currentTime;
          silence();
          sample = false;
        }
      }
      if (after?.hand.status === "complete") start += practiceResultAt(clips) / 1000;
      const chip = cue === "wager";
      notes.forEach((frequency, i) => {
        const oscillator = audio.createOscillator(), envelope = audio.createGain();
        const t = start + i * (chip ? .044 : .065);
        const end = t + (chip ? .076 : .135);
        oscillator.type = chip ? "triangle" : "sine";
        oscillator.frequency.setValueAtTime(frequency, t);
        envelope.gain.setValueAtTime(0, t);
        envelope.gain.linearRampToValueAtTime(.038, t + .006);
        envelope.gain.exponentialRampToValueAtTime(.0001, end);
        oscillator.connect(envelope);
        envelope.connect(audio.destination);
        function release() {
          voices.delete(stop);
          oscillator.disconnect();
          envelope.disconnect();
        }
        function stop() {
          oscillator.onended = null;
          try { oscillator.stop(); } catch { /* 已自然结束。 */ }
          release();
        }
        oscillator.onended = release;
        voices.add(stop);
        oscillator.start(t);
        oscillator.stop(end + .005);
      });
    } catch { close(true); }
  }
  return { silence, close, play };
}
const audio = practiceAudio(el("practice-sound"), el("sound-label"), globalThis);
function stopFeedback() {
  audio.silence();
  document.querySelector(".felt").setAttribute("data-motion", "off");
}
function describeMove(record) {
  const { action, paid, eliminated } = record;
  let detail = actions[action.type];
  if (action.targetPlayerId) detail = "与" + title[action.targetPlayerId] + detail;
  if (action.amount) detail += "到 " + action.amount;
  if (paid) detail += " · 付 " + paid;
  if (eliminated) detail += " · " + title[eliminated] + "出局";
  return detail;
}

function put(parent, tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value != null) node.textContent = value;
  parent.append(node);
  return node;
}
function button(parent, text, name, css, handler) {
  const item = put(parent, "button", text, css);
  item.type = "button";
  item.dataset.action = name;
  item.addEventListener("click", handler);
  return item;
}
function info(text) {
  el("mistake").textContent = text;
  el("mistake").hidden = !text;
}
function paintFace(tile, value) {
  const rank = value[0] === "T" ? "10" : value[0], [sign, name] = suits[value[1]];
  tile.setAttribute("role", "img");
  tile.setAttribute("aria-label", name + rank);
  tile.textContent = rank;
  put(tile, "i", sign);
}
function card(parent, value, movement, slot = false, order = 0, delay) {
  const css = value ? (/[hd]$/.test(value) ? " red" : "") : slot ? " slot" : " back";
  const tile = put(parent, "span", "", "playing-card" + css + (movement ? " fresh-card" : ""));
  if (movement) {
    tile.dataset.motion = movement;
    tile.dataset.order = String(order);
    const { beats } = globalThis.TokenGoldTableMotion;
    const wait = delay ?? (movement === "deal" ? beats.deal[order] : order * beats.show);
    tile.style.setProperty("--wait", wait + "ms");
  }
  if (value) {
    paintFace(tile, value);
    if (privateGuide?.best.includes(value)) tile.dataset.best = "personal";
    if (resultGuide?.best.includes(value)) tile.dataset.best = "winner";
  } else {
    tile.setAttribute("role", "img");
    tile.setAttribute("aria-label", slot ? "等待发牌" : "暗牌");
    if (slot) tile.textContent = "♢";
  }
}
function seatTile(parent, seat, old) {
  const h = view.hand;
  const self = seat.id === "p0";
  const won = h.settlement?.winner_ids.includes(seat.id);
  const acting = h.actor_player_id === seat.id;
  const block = put(parent, "article", "", "seat" + (acting ? " acting" : "") +
    (won ? " winner" : "") + (seat.status === "folded" ? " folded" : ""));
  block.dataset.seat = seat.id;
  const cards = put(block, "div", "", "cards");
  const oldSeat = old?.hand.seats.find(s => s.id === seat.id);
  for (let i = 0; i < (isThree() ? 3 : 2); i++) {
    const value = seat.hole_cards?.[i];
    const movement = !oldSeat ? "deal" : value && value !== oldSeat.hole_cards?.[i] ? "flip" : "";
    card(cards, value, movement, false, i);
  }
  const who = put(block, "div", "", "who");
  const name = put(who, "strong", title[seat.id]);
  const dealer = h.dealer_player_id === seat.id;
  const blind = h.big_blind_player_id === seat.id ? "大盲" : h.small_blind_player_id === seat.id ? "小盲" : "";
  if (dealer) put(name, "span", "庄", "mark dealer");
  if (blind) put(name, "span", blind, "mark");
  const chips = put(who, "b");
  put(chips, "i", "", "chip").setAttribute("aria-hidden", "true");
  chips.append(String(seat.stack));
  chips.setAttribute("aria-label", seat.stack + " 筹码");
  const previous = view.history.findLast(r => r.action.playerId === seat.id);
  const prefix = acting ? (self ? "行动中" : paused ? "暂停" : "思考中") : won ? "收池" : seat.status === "folded"
    ? "出局" : seat.status === "all_in" ? "已全下" : isThree() ? seat.looked ? "已看牌" : "闷牌"
    : previous ? actions[previous.action.type] : "";
  const stake = ended() ? "净 " + signed(seat.stack - view.stack) : "投入 " + seat.total_commitment;
  put(who, "small", [prefix, stake].filter(Boolean).join(" · "), won ? "winner-text" : "");
}
function drawSeats(old) {
  const h = view.hand;
  el("hero").replaceChildren();
  el("opponents").replaceChildren();
  el("opponents").dataset.count = String(view.config.count - 1);
  for (const seat of h.seats) seatTile(el(seat.id === "p0" ? "hero" : "opponents"), seat, old);
}
function drawTable(old, clips) {
  const h = view.hand;
  const game = games.find(g => g.id === view.config.game);
  const tools = globalThis.TokenGoldHandGuide;
  const self = h.seats[0];
  privateGuide = !ended() && self.status !== "folded" && (!isThree() || self.looked)
    ? tools.made(game.id, self.hole_cards, h.board) : null;
  resultGuide = tools.showdown(game.id, h, h.seats, "practice");
  el("game-name").textContent = game.name;
  el("table-setup").textContent = view.config.count + " 人 · " + levels[view.config.level] + " · 第 " + view.hand_no + " 手";
  el("rules").textContent = (isThree()
    ? "每人先放 1 枚底注，轮到你时可免费看牌。看牌后跟注翻倍。主动比牌要付自己跟注额的两倍，平手算你输。剩一人、有人用完筹码或满十轮结算。豹子 ＞ 同花顺 ＞ 同花 ＞ 顺子 ＞ 对子 ＞ 单张，A23 最小顺子。"
    : "小盲 1、大盲 2。翻牌前、翻牌、转牌、河牌共四轮。从两张底牌和五张公共牌里选最强的五张，牌力相同平分有资格争取的底池。对手全弃也可收池。")
    + " 练习没有倒计时，可以随时停下来想想。";
  drawSeats(old);
  el("street").textContent = ended() ? "已结算" : streetName(h.street);
  el("pot").textContent = h.pot_total;
  const area = el("community");
  area.replaceChildren();
  area.hidden = isThree();
  const dealBoard = clips.find(clip => clip.name === "board");
  if (!isThree()) for (let i = 0; i < 5; ++i) {
    const revealed = !!h.board[i] && h.board[i] !== old?.hand.board[i];
    const order = i - (old?.hand.board.length ?? 0);
    const delay = dealBoard ? dealBoard.delay + (dealBoard.flips[order] ?? 0) : 0;
    card(area, h.board[i], revealed ? "flip" : "", true, order, delay);
  }
  const facts = el("three-note");
  facts.hidden = !isThree() || ended();
  facts.replaceChildren();
  if (!facts.hidden) {
    for (const [label, value] of [["底价",h.stake], ["闷跟",h.stake], ["看后跟",h.stake * 2]]) {
      put(put(facts, "span", label), "b", value);
    }
  }
  const outcome = el("outcome");
  outcome.hidden = !ended();
  outcome.replaceChildren();
  if (ended()) {
    const { pots, refunds, winner_ids: winners } = h.settlement;
    const won = winners.map(id => {
      const award = pots.flatMap(p => p.awards).filter(a => a.player_id === id).reduce((s, a) => s + a.amount, 0);
      return title[id] + " 收池 " + award;
    });
    put(outcome, "strong", won.join(" · "));
    const returned = refunds.map(r => title[r.player_id] + " 退回 " + r.amount);
    put(outcome, "span", [reasons[h.finish_reason], ...returned, "你的净变化 " + signed(view.net)].filter(Boolean).join(" · "));
  }
}
function coach() {
  const h = view.hand, me = h.seats[0];
  const guide = el("guide"), insight = el("insight");
  guide.replaceChildren();
  insight.replaceChildren();
  const call = byType("call"), bet = byType("bet") ?? byType("raise"), compare = byType("compare");
  if (ended()) {
    put(guide, "strong", view.net > 0 ? "本手净赢 " + view.net : view.net < 0 ? "本手净亏 " + -view.net : "本手持平");
    if (resultGuide) {
      for (const [index, line] of resultGuide.lines.entries()) {
        const pot = resultGuide.lines.length === 1 ? "" : (index === 0 ? "主池 · " : "边池 " + index + " · ");
        put(guide, "p", pot + line.winnerIds.map(id => title[id]).join("、") + " · " + line.reason, "decider");
      }
      globalThis.TokenGoldHandGuide.showComparison(guide, resultGuide.comparisons,
        n => title[h.seats[n - 1].id], "为什么这样判？");
    }
    if (h.finish_reason === "comparison") put(guide, "p", "比牌已经决出胜负。未公开的暗牌不会展示，平手由发起方出局。");
    put(guide, "p", "收池金额包含自己投入的筹码。比较开局和结束的筹码差，才是这手的净变化。");
    if (view.decision) put(guide, "p", "一次试打只能比较这副牌的结果，无法判断哪种打法长期更好。", "price");
    else if (view.can_undo) put(guide, "p", "选一步重打，看看当时换个决定会怎样。也可以从头重打这副牌。", "price");
  } else if (!myTurn()) {
    put(guide, "strong", me.status === "folded" ? "你已出局" : "观察对手");
    put(guide, "p", me.status === "folded" ? "可以看完这手，也可撤回到你的上一个决定。" :
      "对手只按自己能看到的牌和公开局势行动。暂停后可以观察桌上的投入。");
  } else if (isThree()) {
    put(guide, "strong", me.looked ? "已看牌 · 跟注按两倍底价" : "先看牌，还是继续闷？");
    put(guide, "p", me.looked ? "看牌后本轮仍由你行动。跟注留在局中，也可以选择一名对手比牌。" :
      "看牌免费。看过后，跟注和比牌的成本都会翻倍。");
    put(guide, "p", [call ? "跟注 " + call.amount : "筹码不够跟注", compare ? "比牌 " + compare.amount + "，平手发起人出局" : null].filter(Boolean).join(" · "), "price");
  } else if (call) {
    put(guide, "strong", call.all_in ? "跟注将用完你的筹码" : "跟注还要投入 " + call.amount);
    put(guide, "p", "本轮你已投入 " + me.round_commitment + "，桌上最高投入 " + h.current_bet + "。"
      + (bet ? "加注框填的是本轮总额，最低加到 " + bet.min_to + "。" : ""));
    if (!call.all_in && !h.seats.some(s => s.all_in || (s.status === "active" && s.stack + s.round_commitment < h.current_bet))) {
      const threshold = call.amount * 100 / (h.pot_total + call.amount);
      put(guide, "p", "如果跟注后无需再投入且共享一个底池，回本需要约 " + threshold.toFixed(1) + "% 的底池权益。", "price");
    }
  } else {
    put(guide, "strong", "可以免费过牌");
    put(guide, "p", "过牌让下一位先决定。若这轮有人下注，你可能还要再次行动。");
  }
  if (privateGuide) put(guide, "p", (privateGuide.boardOnly ? "公共牌成牌 · " : "我的牌型 · ") + privateGuide.label, "decider");
  const chance = view.estimate;
  if (chance) {
    const stats = put(insight, "dl", "", "stats");
    for (const [name, value] of [["独赢",chance.win_pct], ["平局",chance.tie_pct], ["均分权益",chance.share_pct]]) {
      const item = put(stats, "div");
      put(item, "dt", name);
      put(item, "dd", value.toFixed(1) + "%");
    }
    put(insight, "small", (chance.made_hand ? "当前" + chance.made_hand + " · " : "")
      + (chance.method === "exact" ? "穷举 " : "抽样 ") + chance.samples.toLocaleString("zh-CN")
      + " 种。假设 " + chance.opponents + " 名对手随机持牌并全部摊牌。权益含平分，不考虑打法、弃牌及边池。");
  } else {
    put(insight, "p", ended() ? "已结算。重打或撤回后可以重新试算。" : !myTurn() ? "轮到你行动时再计算。" :
      isThree() && !me.looked ? "闷牌时不知道手牌，无法估算。看牌后再试算。" : "当前无法试算。");
  }
}
function drawHistory() {
  const log = el("actions-log");
  log.replaceChildren();
  el("record-number").textContent = view.history.length + " 步";
  for (const r of [...view.history].reverse()) {
    const mine = r.action.playerId === "p0";
    const entry = put(log, "li", "", mine ? "mine" : "");
    put(entry, "span", streetName(r.street));
    put(entry, "b", title[r.action.playerId]);
    put(entry, "span", describeMove(r));
  }
  put(log, "li", isThree() ? "开局 · 每人底注 1" : "开局 · " + title[view.hand.small_blind_player_id] + " 小盲 1 · " + title[view.hand.big_blind_player_id] + " 大盲 2");
  log.scrollTop = 0;
  el("completed").textContent = view.tally.hands;
  el("wins").textContent = view.tally.wins;
  el("net").textContent = signed(view.tally.net);
  el("net").className = view.tally.net < 0 ? "negative" : view.tally.net > 0 ? "positive" : "";
  el("comparison").textContent = view.previous_net === null ? ""
    : (view.decision ? "原局净变化 " : "上次同牌 ") + signed(view.previous_net);
}
function showDecisions() {
  if (pending || stopped || settings.open || decisions.open || !ended() || view.decision) return;
  const version = view.version;
  const list = el("decision-list");
  list.replaceChildren();
  for (const [i, entry] of view.history.entries()) {
    if (entry.action.playerId !== "p0") continue;
    const step = i + 1;
    const item = button(put(list, "li"), "", "revisit-" + step, "", () => {
      if (!decisions.open || version !== view.version) return;
      decisions.close();
      post("revisit", { step });
    });
    put(item, "small", "第 " + step + " 步 · " + streetName(entry.street));
    put(item, "strong", describeMove(entry));
    put(item, "span", "↶").setAttribute("aria-hidden", "true");
  }
  if (list.childElementCount) {
    stopFeedback();
    decisions.showModal();
    list.scrollTop = 0;
  }
}
function drawTrial() {
  const panel = el("trial"), original = view.decision;
  panel.replaceChildren();
  panel.hidden = !original;
  if (!original) return;
  const attempt = view.history[original.step - 1];
  const header = put(panel, "header");
  put(header, "strong", "试打第 " + original.step + " 步 · " + streetName(original.street));
  button(header, "还原原局", "restore", "", () => post("restore"));
  const sides = put(panel, "div", "", "trial-sides");
  for (const [label, record, net] of [["原局", original, view.previous_net], ["试打", attempt, view.net]]) {
    const side = put(sides, "div");
    put(side, "small", label + (net === null ? "" : " · 净变化 " + signed(net)));
    put(side, "b", record ? describeMove(record) : "等你决定");
  }
  if (ended()) {
    const diff = view.net - view.previous_net;
    const line = diff ? "比原局" + (diff > 0 ? "多 " : "少 ") + Math.abs(diff) + " 筹码" : "与原局净变化相同";
    put(panel, "p", line, diff === 0 ? "" : diff > 0 ? "positive" : "negative").setAttribute("role", "status");
  }
}
function sizing(a) {
  const input = el("wager"), slider = el("slider"), mine = view.hand.seats[0];
  const min = a.min_to, max = a.max_to;
  const quote = globalThis.TokenGoldWagerSizing.quote({ min, max, pot: view.hand.pot_total,
    current: view.hand.current_bet, committed: mine.round_commitment, stack: mine.stack,
    call: byType("call")?.amount ?? 0 });
  el("amount").hidden = false;
  el("wager-label").textContent = a.type === "raise" ? "本轮加到" : "本轮下注到";
  for (const control of [input, slider]) {
    control.min = String(min);
    control.max = String(max);
    control.value = String(min);
  }
  const submit = button(el("actions"), "", "confirm-amount", "primary", () => {
    if (input.checkValidity()) move(a.type, { amount: input.valueAsNumber });
  });
  const sync = value => {
    const cost = quote?.preview(value);
    submit.disabled = !cost;
    if (!submit.disabled) slider.value = String(value);
    el("wager-cost").textContent = submit.disabled ? "输入 " + min + "–" + max + " 的整数"
      : "再投入 " + cost.extra + "，剩 " + cost.remaining;
    submit.textContent = submit.disabled ? "确认" : cost.remaining === 0 ? "确认全下 " + value :
      (a.type === "bet" ? "下注到 " : "加到 ") + value;
  };
  const set = n => { input.value = String(n); sync(n); };
  slider.oninput = () => set(slider.valueAsNumber);
  input.oninput = () => sync(input.valueAsNumber);
  input.onkeydown = event => {
    if (event.key === "Enter" && !submit.disabled) { event.preventDefault(); submit.click(); }
  };
  const sizes = el("sizes");
  sizes.replaceChildren();
  for (const { label, to } of quote?.sizes ?? []) {
    button(sizes, label + " " + to, "size-" + to, "", () => set(to));
  }
  sync(min);
}
function move(type, extra = {}) {
  void post("move", { action: { type, ...extra } });
}
function choose(name) {
  intent = name;
  drawActions();
  const first = name === "raise" || name === "bet" ? el("wager") :
    name === "compare" ? el("compare-targets").firstElementChild : el("actions").firstElementChild;
  first?.focus({ preventScroll: true });
  el("move-panel").scrollIntoView({ block: "nearest" });
}
function drawActions() {
  const row = el("actions"), hint = el("turn-hint"), picks = el("compare-targets");
  row.replaceChildren();
  picks.replaceChildren();
  picks.hidden = el("amount").hidden = true;
  const label = ended() ? "本手结束" : myTurn() ? "轮到你" : title[view.hand.actor_player_id] + (paused ? "已暂停" : "行动中");
  el("turn").textContent = label;
  el("undo").disabled = !view.can_undo;
  drawTrial();
  el("retry").textContent = view.decision ? "⟳ 再试这步" : "⟳ 同牌重打";
  el("retry").title = view.decision ? "重新回到所选决定前" : "保持座次和牌序，从这手开局重来";
  el("retry").disabled = view.decision ? view.history.length < view.decision.step : !view.history.length;
  el("pause").disabled = ended();
  el("pause").textContent = paused ? "继续电脑" : "暂停电脑";
  el("pause").setAttribute("aria-pressed", String(paused));
  if (ended()) {
    button(row, "发下一手 →", "next", "primary", () => { paused = false; post("next"); });
    if (view.can_undo && !view.decision) {
      button(row, "选一步重打", "choose-decision", "safe", showDecisions).setAttribute("aria-haspopup", "dialog");
    }
    hint.textContent = view.decision ? "发下一手会保留这次试打的结果，本手只统计一次。"
      : "下一手轮换庄位，每人重新拿 200 练习筹码。";
    return;
  }
  if (!myTurn()) {
    if (paused) button(row, "电脑只走一步", "step", "safe", () => post("bot"));
    else put(row, "p", "电脑正在选择行动…");
    hint.textContent = "可以暂停电脑，也可以撤回到你的上一个决定。";
    return;
  }
  if (intent) {
    if (intent === "compare") {
      picks.hidden = false;
      for (const a of view.hand.legal_actions.filter(a => a.type === "compare")) {
        button(picks, "与" + title[a.target_player_id] + "比牌 · " + a.amount, "compare-" + a.target_player_id, "primary",
          () => move("compare", { targetPlayerId: a.target_player_id }));
      }
      hint.textContent = "请选择对手。输家出局，牌力相同时你出局。";
    } else if (intent === "all_in") {
      const chips = view.hand.seats[0].stack;
      button(row, "全下 " + chips + " 筹码", "confirm-all-in", "risk", () => move(intent));
      hint.textContent = "将投入你在练习桌上的全部剩余筹码。";
    } else {
      sizing(byType(intent));
      hint.textContent = "总额包含你本轮已投入的筹码。半池与一池按补齐跟注后的底池计算。";
    }
    button(row, "取消", "cancel", "", () => choose(""));
    return;
  }
  const offered = new Set();
  for (const a of view.hand.legal_actions) {
    if (offered.has(a.type) || (a.type === "all_in" && byType("call")?.all_in)) continue;
    offered.add(a.type);
    const label = a.all_in ? "全下跟注" : actions[a.type];
    const detail = a.amount ? " " + a.amount : a.min_to ? "…" : "";
    const css = ["check","call"].includes(a.type) ? "primary" : ["look","raise","bet","raise_stake"].includes(a.type)
      ? "safe" : a.type === "all_in" ? "risk" : "";
    button(row, label + detail, a.type, css, () => {
      if (["compare","all_in","bet","raise"].includes(a.type)) choose(a.type);
      else move(a.type);
    });
  }
  hint.textContent = isThree() ? byType("look") ? "看牌免费，之后跟注翻倍。可以继续闷牌。" : "比牌时，牌力相同由发起人出局。"
    : byType("check") ? "无需投入即可过牌。练习不限时。" :
      "跟注补齐当前差额，加注需选择本轮的总额。练习不限时。";
}
function openRanks() {
  if (pending || stopped || !view || settings.open || decisions.open || ranks.open) return;
  stopFeedback();
  const game = games.find(item => item.id === view.config.game);
  showRanks ??= globalThis.TokenGoldRankGuide.mount(ranks, globalThis.TokenGoldHandGuide, put, paintFace);
  showRanks(game.id, game.name);
  schedule();
}
function schedule() {
  clearTimeout(timer);
  if (pending || stopped || !view || myTurn() || ended() || paused || settings.open || decisions.open || ranks.open || document.hidden) return;
  timer = setTimeout(() => post("bot"), 780);
}
function redraw(next, op) {
  const previous = view;
  const cue = practiceCue(op, previous, next);
  const old = cue === "undo" ? next : cue === "deal" ? null : view;
  view = next;
  intent = "";
  const clips = practiceClips(cue, previous, next);
  drawTable(old, clips);
  const felt = document.querySelector(".felt");
  const feedback = !!cue && cue !== "undo" && !document.hidden && !settings.open;
  felt.setAttribute("data-cue", cue);
  felt.style.setProperty("--flip-ms", globalThis.TokenGoldTableMotion.beats.flip + "ms");
  felt.style.setProperty("--settle-ms", practiceResultAt(clips) + "ms");
  felt.setAttribute("data-motion", feedback ? "on" : "off");
  const latest = view.history.at(-1);
  const move = latest ? title[latest.action.playerId] + " " + describeMove(latest)
    : isThree() ? "每人底注 1" : title[view.hand.small_blind_player_id] + " 小盲 1 · " + title[view.hand.big_blind_player_id] + " 大盲 2";
  el("last-move").replaceChildren();
  const prefix = op === "restore" ? "已还原原局 · " : ["revisit", "repeat_decision"].includes(op)
    ? "回到第 " + view.decision.step + " 步前 · " : op === "undo" ? "已撤回 · " : "";
  put(el("last-move"), "span", prefix + move);
  if (latest && feedback) {
    const actor = [...felt.querySelectorAll(".seat")].find(seat => seat.dataset.seat === latest.action.playerId);
    if (actor) {
      actor.dataset.latest = latest.paid ? "paid" : "action";
      actor.dataset.move = clips[0]?.name ?? "";
    }
  }
  drawHistory();
  drawActions();
  coach();
  if (["revisit", "repeat_decision", "restore"].includes(op)) {
    el("turn").focus({ preventScroll: true });
    el("move-panel").scrollIntoView({ block: "nearest" });
  }
  info("");
  schedule();
  if (feedback) audio.play(cue, previous, next, clips);
}
function lock(busy) {
  pending = busy;
  el("change").disabled = busy;
  el("rank-open").disabled = busy;
  document.querySelector(".felt").setAttribute("aria-busy", String(busy));
  el("move-panel").inert = busy;
  if (busy) el("pause").disabled = true;
}
function crash() {
  stopped = true;
  operation = null;
  stopFeedback();
  audio.close();
  el("practice-sound").disabled = true;
  clearTimeout(timer);
  assistant?.terminate();
  lock(true);
  info("练习桌无法继续。请刷新页面重新开始，私人牌桌和钱包不受影响。");
}
function post(op, params = {}) {
  if (pending || stopped || settings.open || decisions.open || ranks.open) return;
  clearTimeout(timer);
  stopFeedback();
  operation = op;
  lock(true);
  try { assistant.postMessage({ op, version: view?.version ?? 0, ...params }); }
  catch { crash(); }
}
function start(config) {
  paused = false;
  post("start", { config });
}
el("pause").addEventListener("click", () => {
  if (pending || !view || ended()) return;
  stopFeedback();
  paused = !paused;
  drawSeats(view);
  if (!intent) drawActions();
  else {
    el("pause").textContent = paused ? "继续电脑" : "暂停电脑";
    el("pause").setAttribute("aria-pressed", String(paused));
  }
  schedule();
});
el("undo").addEventListener("click", () => post("undo"));
el("retry").addEventListener("click", () => post(view.decision ? "repeat_decision" : "retry"));
el("close-decisions").addEventListener("click", () => decisions.close());
el("rank-open").addEventListener("click", openRanks);
ranks.addEventListener("close", schedule);
decisions.addEventListener("close", () => {
  if (!decisions.open) el("decision-list").replaceChildren();
});
el("change").addEventListener("click", () => {
  stopFeedback();
  const { game, level, count } = view.config;
  el("choose-game").value = game;
  el("choose-level").value = level;
  el("choose-count").value = String(count);
  settings.showModal();
  schedule();
});
el("practice-options").addEventListener("submit", event => {
  event.preventDefault();
  settings.close();
  start({ game: el("choose-game").value, level: el("choose-level").value, count: Number(el("choose-count").value) });
});
el("cancel-config").addEventListener("click", () => settings.close());
settings.addEventListener("close", schedule);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && intent && !settings.open && !ranks.open && !pending) choose("");
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopFeedback();
  schedule();
});
window.addEventListener("pagehide", event => {
  clearTimeout(timer);
  stopFeedback();
  audio.close();
  if (!event.persisted) assistant?.terminate();
});
window.addEventListener("pageshow", schedule);
try {
  assistant = new Worker("/practice-worker.mjs", { type: "module", name: "TokenGold 单人练习" });
  assistant.onerror = assistant.onmessageerror = crash;
  assistant.onmessage = ({ data }) => {
    if (stopped) return;
    if (!data?.ok || data.view.version !== (view?.version ?? 0) + 1) { crash(); return; }
    const op = operation;
    operation = null;
    lock(false);
    redraw(data.view, op);
    if (initialGuide) {
      initialGuide = false;
      openRanks();
    }
  };
  const entry = new URLSearchParams(location.search);
  const game = entry.get("game");
  initialGuide = entry.get("guide") === "ranks" && games.some(item => item.id === game);
  start({ game: game === "zhajinhua" ? game : "holdem", level: "gentle", count: 2 });
} catch { crash(); }
