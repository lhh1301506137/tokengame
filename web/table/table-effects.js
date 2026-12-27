"use strict";

// 表情和手动输入同一个字符完全等价。只有下列单个表情适用桌边反馈。
const TG_QUICK_REACTIONS = new Map(globalThis.TokenGoldCompanion?.reactions ?? [
  ["👏", "漂亮"], ["😎", "淡定"], ["😂", "笑了"],
  ["🤔", "琢磨"], ["😮", "惊讶"], ["🤝", "握手"],
]);

function reactionPicker(doc, root, send, companion) {
  const questions = companion?.questions ?? [];
  let disabled = true, pending = null, selected;
  let hand = null;
  let activeQuestion = null, waitingQuestion = null;
  let waitingSequence = null, syncing = false;
  let reserved = null;
  function button(label, style) {
    const item = doc.createElement("button");
    item.type = "button";
    item.textContent = label;
    item.className = style;
    return item;
  }
  const toggle = button("☺ 表情", "ghost reaction-toggle");
  const picker = doc.createElement("div");
  picker.className = "reaction-picker";
  picker.id = "public-reaction-picker";
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "选择表情，全桌可见");
  toggle.setAttribute("aria-controls", picker.id);
  const help = doc.createElement("span");
  help.className = "reaction-hint";
  help.setAttribute("role", "status");
  help.textContent = "全桌可见 · 占用一次发言";
  const grid = doc.createElement("div");
  grid.className = "reaction-grid";
  const cancel = button("取消", "ghost reaction-cancel");
  const confirm = button("发送表情", "primary reaction-send");
  const options = [];
  const prompts = [];
  const group = doc.createElement("div");
  group.className = "question-grid";
  group.hidden = true;
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "公开问搭档");
  const hint = "全桌可见 · 占用一次发言";
  for (const question of questions) {
    const item = button(question.label, "ghost question-option");
    item.value = question.text;
    item.title = question.text;
    item.addEventListener("click", () => {
      if (hand && !syncing && !picker.hidden && !toggle.disabled) choose(question.text);
    });
    prompts.push(item);
    group.append(item);
  }
  function busy(text) {
    return text && (activeQuestion?.text === text || waitingQuestion?.text === text);
  }
  function choose(value) {
    selected = value;
    confirm.disabled = !selected || busy(selected);
    const question = prompts.some(item => item.value === selected);
    const replace = question && !busy(selected) && !!waitingQuestion;
    confirm.textContent = busy(selected) ? "已提问" : replace ? "替换并提问" : question ? "公开提问"
      : selected ? "发送 " + selected : hand ? "公开发送" : "发送表情";
    if (question) {
      const note = busy(selected) ? "这句正在处理，暂不重复发送。"
        : waitingQuestion ? "将替换等待中的「" + waitingQuestion.label + "」，旧消息仍公开。"
        : activeQuestion ? "当前评估结束后，这句才有机会被处理。" : "";
      const cost = reserved ? "可能用掉" + (reserved === "session" ? "整场" : "本手") + "最后 1 次。" : "可能消耗额度，搭档可沉默。";
      help.textContent = "全桌可见 · " + selected + note + (busy(selected) ? "" : cost);
    } else {
      help.textContent = syncing && !selected ? "已发送，正在同步提问。仍可公开发表情。"
        : hand && reserved ? "全桌可见 · 最后 1 次留给提问，表情不占用。"
        : hand ? "表情或问搭档 · 全桌可见，可能消耗宿主额度。搭档可沉默。" : hint;
    }
    for (const option of [...options, ...prompts]) option.setAttribute("aria-pressed", String(option.value === selected));
  }
  for (const [emoji, label] of TG_QUICK_REACTIONS) {
    const item = button(emoji, "reaction-option");
    item.value = emoji;
    item.title = label;
    item.setAttribute("aria-label", label + " " + emoji);
    item.addEventListener("click", () => {
      if (!picker.hidden && !toggle.disabled) choose(emoji);
    });
    options.push(item);
    grid.append(item);
  }
  function dismiss(restore = false) {
    picker.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    choose(null);
    if (restore) toggle.focus({ preventScroll: true });
  }
  // 仅防止在快捷面板重复提问，不改变玩家手输聊天的发布规则。没有本席证据不推断。
  function syncQuestions(view) {
    const slots = hand && hand === view?.hand?.hand_id
      ? companion.visibleQuestions(view, true) : {};
    const active = slots.active?.prompt ?? null, waiting = slots.waiting?.prompt ?? null;
    const nextSequence = slots.waiting?.sequence ?? null;
    if (active === activeQuestion && waiting === waitingQuestion && waitingSequence === nextSequence) return;
    const targetChanged = waitingSequence !== nextSequence;
    waitingSequence = nextSequence;
    const wasBusy = busy(selected);
    activeQuestion = active;
    waitingQuestion = waiting;
    prompts.forEach((button, i) => {
      const prompt = questions[i];
      const status = prompt === active ? "评估中" : prompt === waiting ? "等待中" : "";
      button.textContent = prompt.label + (status ? " · " + status : "");
    });
    // 不能在用户等待时把「已提问」自行切回一个会发出新请求的按钮。
    // 选好后才到达的新排队问题，哪怕同文也不能沿用旧的替换确认。
    if (targetChanged && !wasBusy && !busy(selected) && prompts.some(item => item.value === selected)) {
      choose(null);
      help.textContent = "等待中的问题已变化，请重新选择要公开的提问。";
    } else choose(wasBusy && !busy(selected) ? null : selected);
  }
  function setDisabled(value, availableHand = hand, view, reservation = null, awaitingView = syncing) {
    const lock = Boolean(availableHand && awaitingView);
    if (syncing !== lock) {
      syncing = lock;
      for (const item of prompts) item.disabled = lock;
      choose(options.some(item => item.value === selected) ? selected : null);
    }
    const next = availableHand && (reservation === "session" || reservation === "hand") ? reservation : null;
    if (reserved !== next) {
      reserved = next;
      // Reconfirm the question if an in-flight receipt just changed its cost.
      // Emoji remain ordinary public messages.
      choose(prompts.some(item => item.value === selected) ? null : selected);
    }
    if (questions.length && hand !== availableHand) {
      hand = availableHand;
      dismiss();
      group.hidden = !hand;
      toggle.textContent = hand ? "☺ 问 AI" : "☺ 表情";
      toggle.setAttribute("aria-label", hand ? "发送表情或公开问搭档" : "发送表情");
      picker.setAttribute("aria-label", hand ? "选择表情或提问，全桌可见" : "选择表情，全桌可见");
    }
    if (view || !hand) syncQuestions(view);
    disabled = Boolean(value);
    toggle.disabled = disabled || pending !== null;
    if (toggle.disabled && !picker.hidden) dismiss();
  }
  toggle.addEventListener("click", () => {
    if (toggle.disabled) return;
    if (!picker.hidden) return dismiss(true);
    picker.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    const first = hand && !syncing ? prompts[0] : options[0];
    first.focus({ preventScroll: true });
  });
  cancel.addEventListener("click", () => dismiss(true));
  confirm.addEventListener("click", async () => {
    if (toggle.disabled || picker.hidden || !selected || busy(selected)) return;
    const emoji = selected;
    const ticket = pending = { restoreFocus: doc.activeElement === confirm };
    setDisabled(disabled, hand, undefined, reserved);
    try {
      // 成功与否交给聊天区提示。本地不插入气泡，失败或结果不明时也不重发。
      await send(emoji);
    } catch { /* 同一发送入口负责显示错误。 */ }
    finally {
      // 旧桌的迟到回执不能解锁新桌的发送或把焦点拉回旧操作。
      if (pending === ticket) {
        pending = null;
        setDisabled(disabled, hand, undefined, reserved);
        if (ticket.restoreFocus && !toggle.disabled && doc.activeElement === doc.body
          && !doc.hidden && doc.hasFocus?.() !== false && !root.closest("[hidden], [inert]")) {
          toggle.focus({ preventScroll: true });
        }
      }
    }
  });
  root.addEventListener("keydown", event => {
    if (picker.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
      return;
    }
    // 跟随实际行列。提问每行两个，表情每行三个，跨组移动也不跳过一整行。
    const rows = [];
    if (hand && !syncing) for (let i=0; i<prompts.length; i+=2) rows.push(prompts.slice(i,i+2));
    for (let i=0; i<options.length; i+=3) rows.push(options.slice(i,i+3));
    const items = rows.flat();
    const index = items.indexOf(event.target);
    if (index < 0 || !["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const step = event.key === "ArrowLeft" ? -1 : 1;
      items[(index + step + items.length) % items.length].focus({ preventScroll: true });
    } else {
      const i = rows.findIndex(row => row.includes(event.target));
      const step = event.key === "ArrowUp" ? -1 : 1;
      const next = rows[(i + step + rows.length) % rows.length];
      next[Math.min(rows[i].indexOf(event.target), next.length - 1)].focus({ preventScroll:true });
    }
  });
  function outside(event) {
    if (root.contains(event.target)) return;
    if (pending) pending.restoreFocus = false;
    if (!picker.hidden) dismiss();
  }
  doc.addEventListener("pointerdown", outside, { capture: true, passive: true });
  doc.addEventListener("focusin", outside);
  picker.append(help, ...(questions.length ? [group] : []), grid, cancel, confirm);
  root.replaceChildren(toggle, picker);
  dismiss();
  setDisabled(true);
  function reset() {
    pending = null;
    dismiss();
    syncQuestions(null);
    // 切页时，聊天入口仍然可以因发送中或掉线而禁止发言。
    setDisabled(disabled);
  }
  return { setDisabled, reset };
}

// 这一层只看相邻两帧的公开变化。既不猜牌型、行动和台词，也不持有底牌、发言或整份视图。
function createTableEffects(env) {
  const choreography = typeof module === "object" && module.exports
    ? require("./table-motion.js") : env.TokenGoldTableMotion;
  const { beats } = choreography;
  const doc = env.document;
  const byId = id => doc.getElementById(id);
  const table = byId("table-main");
  const soundButton = byId("table-sound");
  const soundControls = byId("table-audio-controls");
  const timbrePicker = byId("table-timbre");
  const chatPicker = byId("table-chat-sound");
  const volumeControl = byId("table-volume");
  const volumeReadout = byId("table-volume-value");
  const motionButton = byId("table-motion");
  const reduce = env.matchMedia?.("(prefers-reduced-motion: reduce)");
  const Audio = env.AudioContext ?? env.webkitAudioContext;
  const animations = new Map(), captions = new Map(), voices = new Set();
  let batch;
  const delayed = new Map(), socialVoices = new Set();
  let previous, audio, master, sample, reactions;
  let flightReadyAt = 0, sequenceVoice, nextSocialAt = 0;
  const nowMs = () => env.performance?.now() ?? Date.now();
  function mountReactions({ root, send }) {
    return reactions ??= reactionPicker(doc, root, send, env.TokenGoldCompanion);
  }

  function preference(key, value) {
    try {
      const name = "tokengold.table." + key + ".v1";
      if (value === undefined) return env.localStorage.getItem(name);
      env.localStorage.setItem(name, value);
    } catch { /* 本地存储不可用时，仅在当前页面生效。 */ }
  }
  let sound = Boolean(Audio && soundButton && preference("sound") === "on");
  let canSample = typeof env.TokenGoldTableFoley === "function";
  const savedStyle = preference("timbre");
  const savedChat = preference("chat-sound");
  let chatSound = ["off", "ai"].includes(savedChat) ? savedChat : "all";
  // 旧版已开启声音的玩家保持原音色，新玩家仍需主动开声。
  let timbre = canSample && (savedStyle === "foley" || (!savedStyle && !sound)) ? "foley" : "simple";
  const savedVolume = Number(preference("volume"));
  let volume = savedVolume >= 5 && savedVolume <= 100 && savedVolume % 5 === 0 ? savedVolume : 65;
  let motion = preference("motion") !== "off";
  const visible = () => table && !table.hidden && !table.inert && !doc.hidden;
  const moving = () => motion && !reduce?.matches;

  function syncVolume() {
    if (volumeReadout) volumeReadout.textContent = volume + "%";
    if (volumeControl) {
      volumeControl.value = String(volume);
      volumeControl.setAttribute("aria-valuetext", volume + "%");
    }
    // 65% 沿用旧提示的音量，拖动时只调整本页音轨。
    if (master) master.gain.setTargetAtTime(volume / 65, audio.currentTime, .008);
  }

  function syncButtons() {
    if (soundButton) {
      soundButton.disabled = !Audio;
      soundButton.textContent = !Audio ? "音效不可用" : sound ? "音效开" : "音效关";
      soundButton.setAttribute("aria-pressed", String(sound));
    }
    if (soundControls) soundControls.hidden = !Audio;
    if (chatPicker) chatPicker.value = chatSound;
    if (timbrePicker) {
      timbrePicker.value = timbre;
      timbrePicker.disabled = !canSample;
    }
    if (motionButton) {
      motionButton.disabled = Boolean(reduce?.matches);
      motionButton.textContent = moving() ? "动效开" : "动效关";
      motionButton.title = reduce?.matches ? "已跟随系统减少动态效果" : "点击牌桌或按 Esc 可跳过当前动效";
      motionButton.setAttribute("aria-pressed", String(moving()));
    }
  }

  // 用户手势内才启动声卡。恢复延迟时直接略过该声响，不排队重播。
  function unlock() {
    if (!visible() || !sound) return;
    try {
      audio ??= new Audio();
      if (!master) {
        const gain = audio.createGain();
        gain.gain.setValueAtTime(volume / 65, audio.currentTime);
        gain.connect(audio.destination);
        master = gain;
      }
      if (audio.state === "suspended") void audio.resume().catch(() => {});
    } catch {
      sound = false;
      syncButtons();
    }
  }
  const tones = {
    join: [392, 494], deal: [184, 220], turn: [659, 988], urgent: [784, 784],
    board: [330, 440], wager: [1080, 1440], payout: [523, 659, 784], speech: [494, 622],
    split: [523, 659, 523, 659],
    ready: [585, 785], leave: [494, 392], offline: [380, 242], back: [242, 380],
    dealThree: [184, 220, 252], round: [372, 500], last: [1046, 1046, 1046],
    check: [330, 330], fold: [350, 214], call: [1090], bet: [950, 1170],
    raise: [940, 1190, 1480], all_in: [770, 970, 1280, 1560],
    look: [458, 530], compare: [708, 428, 708], show: [475, 780, 612],
    chat: [512], reaction: [612, 865], rival: [622, 494],
  };
  const attention = new Set(["turn", "urgent", "last", "speech", "rival"]);
  const social = new Set(["chat", "reaction", "speech", "rival"]);
  function track(node, cue, start) {
    voices.add(node);
    if (social.has(cue)) socialVoices.add(node);
    if (start > audio.currentTime) delayed.set(node, start);
  }
  function detach(node) {
    if (!node) return;
    voices.delete(node);
    delayed.delete(node);
    socialVoices.delete(node);
    if (node === sequenceVoice) sequenceVoice = null;
    node.disconnect();
  }
  function play(cue, flips = [], shared = false, travelDelay = 0, offset = 0, shares = 2) {
    if (!Object.hasOwn(tones, cue) || !sound || !master || audio?.state !== "running" || !visible()) return;
    const pattern = cue === "payout" && shared ? "split" : cue;
    const fallback = () => {
      timbre = "simple";
      canSample = false;
      syncButtons();
    };
    // 同一批里的筹码、翻牌等采样必须都准备完，才读取用于起播的声卡时间。
    // 否则一段新拟音在首次合成时，前一段声音和动画已经开始。
    let buffer;
    if (timbre === "foley" && !attention.has(cue)) {
      try {
        sample ??= env.TokenGoldTableFoley(audio);
        buffer = sample(pattern, flips, Math.round(travelDelay), shares);
      } catch { fallback(); }
    }
    const start = base => {
      const now = base + offset / 1000;
      if (buffer) {
        let node;
        try {
          node = audio.createBufferSource();
          node.buffer = buffer;
          node.connect(master);
          node.onended = () => detach(node);
          // 同帧的翻牌和收池已合为一段。记账晚一帧时，等上一张牌落桌再响。
          const delay = cue === "payout" && !flips.length ? travelDelay : 0;
          if (cue === "payout" && (flips.length || delay)) sequenceVoice = node;
          track(node, cue, now + delay / 1000);
          node.start(now + delay / 1000);
          return;
        } catch { detach(node); fallback(); }
      }
      playNotes(cue, pattern, shares, cue === "payout" ? Math.max(now, base + travelDelay / 1000) : now);
    };
    if (batch) batch.sounds.push(start);
    else start(audio.currentTime);
  }
  function playNotes(cue, pattern, shares, now) {
    const short = !["turn", "urgent", "board", "payout", "join", "speech", "rival"].includes(cue);
    const length = short ? .055 : .145;
    const gain = cue === "speech" ? .032 : social.has(cue) ? .021 : short && cue !== "last" ? .032 : .045;
    const split = pattern === "split";
    const notes = split && shares > 2 ? Array(Math.min(4, shares)).fill(tones.split.slice(0, 2)).flat() : tones[pattern];
    notes.forEach((frequency, i) => {
      const note = audio.createOscillator(), envelope = audio.createGain();
      const start = now + (split
        ? (Math.floor(i / 2) * (shares > 2 ? beats.multi : beats.split) + i % 2 * 37) / 1000
        : i * (short ? .037 : .095));
      note.type = short ? "triangle" : "sine";
      note.frequency.value = frequency;
      envelope.gain.setValueAtTime(.0001, start);
      envelope.gain.exponentialRampToValueAtTime(gain, start + .008);
      envelope.gain.exponentialRampToValueAtTime(.0001, start + length);
      note.connect(envelope);
      envelope.connect(master);
      track(note, cue, start);
      note.onended = () => { detach(note); envelope.disconnect(); };
      note.start(start);
      note.stop(start + length);
    });
  }
  function silence() {
    for (const node of voices) detach(node);
  }

  function animate(node, frames, duration, delay = 0, temporaryParent, captionSeat) {
    if (!node?.animate || !moving()) return;
    if (captionSeat && captions.has(captionSeat)) {
      const old = captions.get(captionSeat);
      old.cancel();
      animations.get(old)?.();
    }
    temporaryParent?.append(node);
    let a;
    try {
      const flip = frames[0]?.rotate === "y 90deg" || node.dataset?.effect === "flip";
      const flight = node.dataset?.trip || node.dataset?.effect === "deal" || node.dataset?.effect === "fold";
      const particle = node.className === "table-fx-spark" || node.className === "table-fx-ring";
      const easing = flip || particle ? "linear" :
        flight || captionSeat ? "cubic-bezier(.22,.24,.45,1)" : "cubic-bezier(.2,.7,.28,1)";
      a = node.animate(frames, { duration, delay, fill: "backwards", easing });
      if (batch && "startTime" in a) batch.motions.push(a);
    } catch {
      if (temporaryParent) node.remove();
      return;
    }
    if (captionSeat) captions.set(captionSeat, a);
    const cleanup = () => {
      if (captionSeat && captions.get(captionSeat) === a) captions.delete(captionSeat);
      if (animations.delete(a) && temporaryParent) node.remove();
    };
    animations.set(a, cleanup);
    a.oncancel = a.onfinish = cleanup;
  }
  function skip() {
    flightReadyAt = 0;
    detach(sequenceVoice);
    for (const [node, start] of delayed) if (start > audio.currentTime) detach(node);
    for (const [a, cleanup] of animations) {
      a.cancel();
      // cancel 事件异步派发。换手、切页时同步移除旧筹码。
      cleanup();
    }
  }
  function reset() {
    skip();
    silence();
    reactions?.reset();
    previous = undefined;
    nextSocialAt = 0;
    if (table) {
      delete table.dataset.timeWarning;
      delete table.dataset.timeFinal;
    }
  }
  soundButton?.addEventListener("click", () => {
    sound = !sound;
    if (sound) {
      unlock();
      if (sound && canSample) preference("timbre", timbre);
      play("turn");
    }
    else silence();
    preference("sound", sound ? "on" : "off");
    syncButtons();
  });
  function preview() {
    if (!sound) return;
    unlock();
    play("wager");
  }
  timbrePicker?.addEventListener("change", () => {
    if (!canSample) return;
    timbre = timbrePicker.value === "foley" ? "foley" : "simple";
    preference("timbre", timbre);
    silence();
    preview();
  });
  chatPicker?.addEventListener("change", () => {
    if (!["off", "ai", "all"].includes(chatPicker.value)) return;
    chatSound = chatPicker.value;
    preference("chat-sound", chatSound);
    for (const node of socialVoices) detach(node);
  });
  volumeControl?.addEventListener("input", () => {
    const value = Number(volumeControl.value);
    if (!(value >= 5 && value <= 100 && value % 5 === 0)) return;
    volume = value;
    preference("volume", String(volume));
    syncVolume();
  });
  volumeControl?.addEventListener("change", () => { if (!voices.size) preview(); });
  motionButton?.addEventListener("click", () => {
    motion = !motion;
    skip();
    preference("motion", motion ? "on" : "off");
    syncButtons();
  });
  reduce?.addEventListener?.("change", () => { skip(); syncButtons(); });
  doc.addEventListener("visibilitychange", reset);
  env.addEventListener("pagehide", reset);
  env.addEventListener("resize", skip);
  table?.addEventListener("pointerdown", () => { skip(); unlock(); }, { passive: true });
  table?.addEventListener("keydown", event => {
    if (event.key === "Escape") skip();
    else unlock();
  });
  syncVolume();
  syncButtons();

  // 四个席位各有一个小面具。自定义头像、中文状态和 AI 文字徽标仍由牌桌拥有。
  const masks = [
    "M3 6 11 9 16 5 21 9 29 6 27 21 16 29 5 21Z",
    "M4 4 12 10 20 10 28 4 30 20 22 27 10 27 2 20Z",
    "M3 13 7 7 12 7 16 2 20 7 25 7 29 13 26 24 16 29 6 24Z",
    "M2 10 8 11 5 4 16 8 27 4 24 11 30 10 27 21 16 29 5 21Z",
  ];
  function companion(node, index) {
    const row = node.querySelector(".seat-ai-row");
    if (!row) return;
    const portrait = row.querySelector(".table-companion");
    if (portrait) return portrait;
    const svg = tag => doc.createElementNS("http://www.w3.org/2000/svg", tag);
    const icon = svg("svg");
    icon.setAttribute("viewBox", "0 0 32 32");
    icon.setAttribute("class", "table-companion");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("focusable", "false");
    const shape = masks[index] ? index : 0;
    row.dataset.mask = String(shape);
    for (const [part, path] of [
      ["helm", masks[shape]],
      ["visor", "M5 13 Q10 10 16 14 Q22 10 27 13 L24 21 16 24 8 21Z"],
      ["eyes", "M8 15 13 16 12 20 9 19Z M24 15 19 16 20 20 23 19Z"],
      ["gem", "M16 17 19 20 16 25 13 20Z"],
    ]) {
      const detail = svg("path");
      detail.setAttribute("class", part);
      detail.setAttribute("d", path);
      icon.append(detail);
    }
    const avatar = row.querySelector(".ai-avatar");
    if (avatar && (!avatar.textContent || avatar.textContent === "✦")) avatar.hidden = true;
    row.prepend(icon);
    return icon;
  }

  function fly(from, to, delay, collecting = false, cue) {
    if (!moving() || !from || !to) return;
    const stage = table.querySelector(".table-stage");
    if (!stage) return;
    const frame = stage.getBoundingClientRect();
    const src = from.getBoundingClientRect(), dest = to.getBoundingClientRect();
    if (!src.width || !dest.width) return;
    const chip = doc.createElement("span");
    chip.className = "table-flying-chip";
    chip.setAttribute("aria-hidden", "true");
    const center = b => [b.left + b.width / 2 - frame.left, b.top + b.height / 2 - frame.top];
    const start = center(src), finish = center(dest);
    // 收池和最后一笔投入都从靠近玩家的外缘进出，路径不穿过赢家和金额。
    const result = byId("hand-result");
    const edge = (p, rect, other) => {
      const dx = other[0] - p[0], dy = other[1] - p[1];
      if (!dx && !dy) return;
      const ratio = Math.min((rect.width / 2 + 12) / Math.abs(dx), (rect.height / 2 + 10) / Math.abs(dy), 1);
      p[0] += dx * ratio;
      p[1] += dy * ratio;
    };
    if (from === result) edge(start, src, finish);
    if (to === result) edge(finish, dest, start);
    const dx = finish[0] - start[0], dy = finish[1] - start[1];
    chip.style.left = start[0] + "px";
    chip.style.top = start[1] + "px";
    const spin = dx < 0 ? -1 : 1;
    const lift = Math.min(31, Math.hypot(dx, dy) * .15);
    const pose = (distance, height, angle, scale) =>
      "translate(" + dx * distance + "px," + (dy * distance - height) + "px) rotate(" +
      spin * angle + "deg) scale(" + scale + ")";
    chip.dataset.trip = collecting ? "collect" : "stake";
    if (cue) chip.dataset.move = cue;
    animate(chip, [
      { transform: pose(0, 0, 0, .64), opacity: 0 },
      { transform: pose(.13, lift * .4, -8, 1), opacity: 1, offset: .18 },
      { transform: pose(.55, lift, 5, 1.13), opacity: 1, offset: .53 },
      { transform: pose(.96, 0, 0, .97), opacity: 1, offset: .88 },
      { transform: pose(1, 0, 0, .78), opacity: 0 },
    ], beats.stake, delay, stage);
  }

  function snapshot(view, remainingMs) {
    const hand = view.hand, panel = view.action_panel;
    const remaining = remainingMs ?? (typeof panel?.action_deadline_at === "number"
      ? panel.action_deadline_at - Date.now() : null);
    const turn = Boolean(hand?.status === "active" && panel?.is_actor && panel.legal_actions?.length &&
      (remaining == null || remaining > 0));
    return {
      room: view.room?.room_id, index: view.room?.hand_index, viewer: view.viewer_seat_id,
      hand: hand?.hand_id, revision: hand?.revision, complete: hand?.status === "complete",
      step: hand?.public_step, round: hand?.round,
      ready: view.room?.start_decision?.reason === "ready_countdown",
      settled: hand?.status === "complete" && view.room?.hand_active !== true,
      cards: hand?.board?.length ?? 0, turn, urgent: turn && remaining > 0 && remaining <= 5000,
      last: turn && remaining > 0 && remaining <= beats.warning,
      deadline: panel?.action_deadline_at,
      sequence: Math.max(view.messages?.at(-1)?.sequence ?? -1,
        ...view.seats.map(seat => seat.recent_speech?.at(-1)?.sequence ?? -1)),
      seats: new Map(view.seats.map(seat => [seat.seat_id, {
        paid: seat.committed_this_hand, thinking: Boolean(seat.ai?.active),
        dealer: seat.is_dealer === true, connected: seat.connected, shown: seat.voluntarily_revealed === true,
      }])),
    };
  }
  // 八步是同步窗口，不是待播放队列。只取同一次更新最靠后的三个动作。
  // 首屏、恢复及缺失一整段时仅建立基线，不从上手记录或点击的按钮推断操作。
  function newMoves(prev, next, hand, changed) {
    if (!prev || !Number.isSafeInteger(next.step) || !Array.isArray(hand?.recent_actions)) return [];
    const from = changed ? 0 : prev.step;
    if (!Number.isSafeInteger(from) || next.step <= from || next.step - from > 8) return [];
    const moves = [];
    let last = from;
    for (const move of hand.recent_actions) {
      if (!Number.isSafeInteger(move?.step) || move.step <= last || move.step > next.step ||
          !["check", "fold", "call", "bet", "raise", "all_in", "look", "compare"].includes(move.action)) continue;
      if (!Number.isSafeInteger(move.seat) || move.seat < 1 || move.seat > 4) continue;
      moves.push({ seat: move.seat, step: move.step, cue: move.all_in === true ? "all_in" : move.action });
      last = move.step;
    }
    return moves.slice(-3);
  }
  const paidCues = new Set(["bet", "call", "raise", "all_in", "compare"]);
  const flash = [{ filter: "brightness(1)" }, { filter: "brightness(1.55)" }, { filter: "brightness(1)" }];
  function renderFrame(view, remainingMs) {
    if (!visible()) { reset(); return; }
    const next = snapshot(view, remainingMs);
    if (previous && (previous.room !== next.room || previous.viewer !== next.viewer)) reset();
    const prev = previous;
    if (prev && (prev.index > next.index || (prev.hand === next.hand &&
        (prev.revision > next.revision || prev.step > next.step)))) return;
    const changed = prev && next.hand !== prev.hand;
    if (changed) { skip(); silence(); }
    if (prev) next.sequence = Math.max(prev.sequence, next.sequence);
    previous = next;
    table.dataset.timeWarning = String(next.urgent);
    table.dataset.timeFinal = String(next.last);
    // 连续观察到的下一手可能已秒弃。跨过整手、缺失手号或窗口断开则仅同步现状。
    if (changed && (next.index !== prev.index + 1 || !next.hand || next.step > 8)) return;
    const deal = changed && next.hand && !next.complete;
    const payout = prev && (changed ? next.settled : next.settled && !prev.settled);
    const boardStart = changed ? 0 : prev?.cards ?? next.cards;
    const boardAdded = next.cards > boardStart;
    const turn = prev && next.turn && (changed || !prev.turn || next.deadline !== prev.deadline);
    const urgent = prev && next.urgent && (turn || !prev.warned);
    next.warned = next.urgent || (!turn && next.turn && prev?.warned);
    const last = prev && next.last && (turn || !prev.finalWarning);
    next.finalWarning = next.last || (!turn && next.turn && prev?.finalWarning);
    const dealing = deal && view.seats.some(s => s.seat_id === next.viewer && s.in_hand);
    const roundUp = prev && !changed && next.round > prev.round;
    const moves = newMoves(prev, next, view.hand, changed);
    const three = view.room?.private_cards === 3;
    const timing = choreography.plan(moves, next.step, boardAdded || roundUp, dealing, three);
    const speechDelay = turn || boardAdded || dealing || roundUp ? 420 : timing.end;
    const order = deal ? choreography.dealOrder(view.seats) : [];
    let scene;
    const fx = () => moving() ? (scene ??= choreography.scene(table.querySelector(".table-stage"), doc, animate)) : null;
    const nodes = new Map(Array.from(byId("seats").children, node => [node.dataset.seatId, node]));
    const pot = next.complete ? byId("hand-result") : byId("pot-total");
    // 同手可能先翻牌、下一帧才收到记账结果。仅给装饰排时序，绝不延迟按钮和结果文字。
    const now = nowMs();
    const revealTime = i => beats.board[i];
    const flips = [];
    for (let i = boardStart; i < Math.min(next.cards, 5); i++) {
      flips.push(timing.streetAt + revealTime(i) - revealTime(boardStart));
    }
    const winners = payout && Array.isArray(view.hand.settlement?.winner_ids) ? view.hand.settlement.winner_ids : [];
    const split = winners.length > 1;
    const shown = prev && next.complete && view.seats.some(seat =>
      seat.voluntarily_revealed === true && (changed || prev.seats.get(seat.seat_id)?.shown === false));
    // 旧版服务只有总投入，新版按公开动作里的物理席号逐笔投放。错过同步窗口时不补演。
    const legacy = !changed && prev && next.step === undefined && prev.step === undefined;
    const cover = ms => { if (moving()) batch.travel = Math.max(batch.travel, ms); };
    if (flips.length) cover(flips.at(-1) + beats.flip);
    if (deal) {
      const prior = [...prev.seats].find(([, state]) => state.dealer)?.[0];
      const dealer = order.find(s => s.is_dealer)?.seat_id;
      if (prior && dealer && prior !== dealer) fx()?.passDealer(
        nodes.get(prior)?.querySelector(".seat-avatar"), nodes.get(dealer)?.querySelector(".dealer"));
    }
    for (const [i, move] of moves.entries()) {
      const seat = view.seats.find(item => item.seat_index + 1 === move.seat);
      const node = nodes.get(seat?.seat_id);
      if (!node || seat.in_hand === false) continue;
      const delay = timing.offsets[i];
      const latest = !moves.slice(i + 1).some(other => other.seat === move.seat);
      fx()?.move(node, move.cue, delay, three, latest);
      if (paidCues.has(move.cue)) {
        const chip = node.querySelector(".seat-wager");
        fly(chip?.getBoundingClientRect().width ? chip : node.querySelector(".seat-player"), pot, delay, false, move.cue);
        cover(delay + beats.stake);
      } else if (move.cue === "fold") cover(delay + beats.discard + (three ? 36 : 18));
    }
    for (const seat of view.seats) {
      const node = nodes.get(seat.seat_id);
      if (!node || !prev) continue;
      const before = prev.seats.get(seat.seat_id);
      if (legacy && before && seat.committed_this_hand > before.paid) cover(beats.stake);
      if (!moving() || !seat.in_hand) continue;
      // 仅翻转已经画出来的正面。遮牌、看不见的对手牌和原始牌码不参与动效。
      const revealed = shown && seat.voluntarily_revealed && (changed || before?.shown === false);
      const showdown = next.complete && (changed || !prev.complete) && seat.seat_id !== next.viewer;
      const look = three && seat.seat_id === next.viewer
        ? moves.findIndex(m => m.cue === "look" && m.seat === seat.seat_index + 1) : -1;
      if (!revealed && !showdown && look < 0) continue;
      if (revealed) fx()?.move(node, "show", timing.end, three);
      if (revealed && seat.seat_id === next.viewer && !three) continue;
      const start = revealed ? timing.end : look >= 0 ? timing.offsets[look] : flips[0] ?? timing.streetAt;
      node.querySelector(".seat-hole")?.querySelectorAll(".card-face:not(.back)").forEach((card, index) => {
        const delay = start + index * beats.show;
        fx()?.turn(card, delay);
        cover(delay + beats.flip);
      });
    }
    const actionEnd = timing.end + (shown ? 175 : 0);
    const collectAt = payout && moving() ? Math.max(140, flightReadyAt - now, batch.travel, actionEnd) : 0;
    let recipients = 0;
    let joined = false, wager = false, connection, chat;
    let priority = 0;

    for (const seat of view.seats) {
      const node = nodes.get(seat.seat_id);
      if (!node) continue;
      const before = prev?.seats.get(seat.seat_id);
      if (before && seat.seat_id !== next.viewer && typeof before.connected === "boolean" &&
          typeof seat.connected === "boolean" && before.connected !== seat.connected) {
        connection = seat.connected ? "back" : "offline";
        fx()?.notify(node.querySelector(".seat-avatar"), connection);
      }
      const player = node.querySelector(".seat-player");
      if (!before && (prev || !next.hand)) {
        joined = true;
        animate(player, [{ translate: "0 8px", opacity: .55 }, { translate: "0 0", opacity: 1 }], 260);
      }
      if (deal && seat.in_hand) {
        node.querySelectorAll(".seat-hole .card-face").forEach((card, i) => {
          fx()?.deal(card, order.indexOf(seat), i, order.length);
        });
      }
      if (legacy && before && seat.committed_this_hand > before.paid) {
        wager = true;
        fly(node.querySelector(".seat-wager") ?? player, pot, 0);
      }
      if (seat.in_hand !== false && winners.includes(seat.player_id)) {
        const delay = collectAt + recipients++ * (winners.length === 2 ? beats.split : beats.multi);
        fly(pot, node.querySelector(".seat-avatar") ?? player, delay, true);
        fx()?.celebrate(node, delay + beats.stake - 40);
        animate(player, [
          { filter: "brightness(1) drop-shadow(0 0 0 transparent)" },
          { filter: "brightness(1.23) drop-shadow(0 0 8px #e8b959a6)" },
          { filter: "brightness(1) drop-shadow(0 0 0 transparent)" },
        ], 390, delay + 175);
      }
      if (seat.locally_hidden?.seat) continue;
      if (before && chatSound !== "off") {
        for (const message of seat.recent_speech ?? []) {
          if (message.hidden || !(message.sequence > prev.sequence) || !(message.age_ms < 3000)) continue;
          const self = seat.seat_id === next.viewer;
          const ai = message.speaker_type === "SEAT_AI" && !seat.locally_hidden?.ai;
          const player = message.speaker_type === "PLAYER" && !seat.locally_hidden?.player &&
            !self && chatSound === "all";
          if (!ai && !player) continue;
          const rank = ai ? self ? 3 : 2 : 1;
          if (rank < priority) continue;
          priority = rank;
          chat = ai ? (self ? "speech" : "rival") : TG_QUICK_REACTIONS.has(message.text) ? "reaction" : "chat";
        }
      }
      const last = seat.recent_speech?.findLast(entry => !entry.hidden);
      const fresh = before && last && last.sequence > prev.sequence && last.age_ms < 3000;
      if (!seat.locally_hidden?.player && last?.speaker_type === "PLAYER" && TG_QUICK_REACTIONS.has(last.text)) {
        const bubble = node.querySelector(".seat-bubble");
        if (bubble && bubble.dataset.hidden === "false" && bubble.dataset.speaker === "PLAYER") {
          bubble.dataset.reaction = "true";
          if (fresh) {
            animate(bubble.querySelector(".seat-bubble-text"), [
              { transform: "scale(.75) rotate(-8deg)" },
              { transform: "scale(1.18) rotate(7deg)", offset: .45 },
              { transform: "scale(1) rotate(0)" },
            ], 340, speechDelay);
            animate(node.querySelector(".seat-avatar"), flash, 340, speechDelay);
            fx()?.notify(node.querySelector(".seat-avatar"), "reaction", speechDelay);
          }
        }
      }
      if (fresh && last.speaker_type === "PLAYER" && !seat.locally_hidden?.player &&
          !TG_QUICK_REACTIONS.has(last.text) && seat.seat_id !== next.viewer) {
        animate(node.querySelector(".seat-bubble"), flash, 245, speechDelay);
      }
      if (seat.locally_hidden?.ai) continue;
      const icon = companion(node, seat.seat_index);
      if (fresh && last.speaker_type === "SEAT_AI") {
        animate(icon, [{ rotate: "0deg" }, { rotate: "-12deg", scale: "1.14" }, { rotate: "0deg" }], 390, speechDelay);
        fx()?.notify(icon, seat.seat_id === next.viewer ? "speech" : "rival", speechDelay);
        // 多人桌气泡与下一行只隔几像素，入场动画保持在自己的框内。
        animate(node.querySelector(".seat-bubble"), [{ scale: ".965", opacity: .89 }, { scale: "1" }], 245, speechDelay);
      } else if (before && !before.thinking && seat.ai?.active) {
        animate(icon, [{ translate: "0 0" }, { translate: "0 -3px" }, { translate: "0 0" }], 420);
      }
    }
    if (boardAdded) {
      const cards = byId("board").children;
      flips.forEach((delay, offset) => {
        fx()?.turn(cards[boardStart + offset], delay);
      });
    }
    if (roundUp || boardAdded) animate(byId("street"), flash, 350, timing.streetAt);
    if (prev && next.ready && !prev.ready) animate(byId("ready-count"), flash, 490);
    if (turn) {
      animate(byId("actions"), flash, 420, timing.turn);
      fx()?.notify(nodes.get(next.viewer)?.querySelector(".seat-avatar"), "turn", timing.turn);
    }
    if (last || urgent) animate(byId("action-deadline"), flash, last ? 260 : 430);
    if (payout) {
      animate(pot, flash, 430, collectAt);
      fx()?.shine(pot, collectAt);
      for (const card of byId("board").children) {
        if (card.dataset?.best === "winner") animate(card, flash, 460, collectAt);
      }
    }
    if (!prev) return;
    const at = (cue, ms) => play(cue, [], false, 0, ms);
    if (dealing) play(view.room.private_cards === 3 ? "dealThree" : "deal");
    moves.forEach((move, i) => at(move.cue, timing.offsets[i]));
    if (shown) at("show", timing.end);
    if (payout) {
      // 关闭位移动效不应关掉翻牌声。拟音在一个缓冲内按先后播放，简洁模式分两次提示。
      if (boardAdded && timbre === "simple") at("board", timing.streetAt);
      const offset = timbre === "simple" ? Math.max(collectAt, actionEnd, boardAdded ? timing.streetAt + 240 : 0)
        : !moving() && !boardAdded ? actionEnd : 0;
      play("payout", flips, split, collectAt, offset, winners.length);
    } else if (boardAdded) {
      play("board", flips, false, 0, timbre === "simple" ? timing.streetAt : 0);
    } else if (roundUp) at("round", timing.streetAt);
    else if (!changed && wager && next.step === undefined && prev.step === undefined) play("wager");
    if (last || urgent) play(last ? "last" : "urgent");
    else if (turn) at("turn", timing.turn);
    // 临期和结算不与聊天争抢注意力。自己的搭档遇到发牌或新轮次可稍后提示。
    if (next.urgent || payout || shown) return;
    if (turn || boardAdded || dealing || roundUp) {
      if (chat === "speech" && now >= nextSocialAt) {
        at(chat, speechDelay);
        nextSocialAt = now + 750;
      }
      return;
    }
    const left = [...prev.seats.keys()].some(id => !next.seats.has(id));
    const notice = next.ready && !prev.ready ? "ready" : joined ? "join" : connection ?? (left ? "leave" : null);
    if (notice && !moves.length) {
      if (notice === "leave" || notice === "join") animate(byId("room-occupancy"), flash, 360);
      play(notice);
    }
    else if (chat && now >= nextSocialAt) {
      at(chat, speechDelay);
      nextSocialAt = now + 750;
    }
  }
  function render(view, remainingMs) {
    // 装饰能力不可用时，始终保留主页面已画好的状态和操作。
    try {
      batch = { motions: [], sounds: [], travel: 0 };
      renderFrame(view, remainingMs);
      // 同步提交，不增加帧等待或计时器。浏览器时钟和声卡时钟分别取一次。
      const time = nowMs(), at = audio?.currentTime;
      if (batch.travel) flightReadyAt = Math.max(flightReadyAt, time + batch.travel);
      for (const start of batch.sounds) start(at);
      if (env.performance) {
        for (const a of batch.motions) if (animations.has(a)) a.startTime = time;
      }
    } catch { reset(); }
    finally { batch = undefined; }
  }
  function decorateSeat(node, seat) {
    if (seat.locally_hidden?.ai || seat.locally_hidden?.seat) return;
    try { companion(node, seat.seat_index); }
    catch { /* 图形不可用时继续显示文字署名。 */ }
  }
  return { render, reset, skip, mountReactions, decorateSeat };
}

if (typeof module === "object" && module.exports) module.exports = createTableEffects;
else globalThis.TokenGoldTableEffects = createTableEffects(globalThis);
