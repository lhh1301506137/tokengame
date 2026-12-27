// 玩法预览与建房选择分开。这里只记录是否收起过，绝不代替玩家确认落座、准备或连接 AI。
const dismissedKey = "tokengold.first-play.v1.dismissed";
const steps = [
  { label: "约好友", text: "选游戏建房，把邀请码发给好友。收到邀请码就选「邀请码加入」。确认公开范围和测试筹码买入额后落座，至少两人点「我准备好了」就能开局。" },
  { label: "选搭档", text: "不接 AI 也能玩，下注由你决定。你和 AI 的桌聊全桌可见。底牌要到摊牌或主动亮牌时才可能公开。" },
  { label: "打一手", text: "每手结算更新桌上筹码，离桌后余额退回钱包。想休息就选「本手后暂离」，保留座位，回来再准备。" },
];

export function mountFirstPlay(root, games = globalThis.TokenGoldGames ?? []) {
  const doc = root.ownerDocument;
  const select = doc.getElementById("create-game");
  let open = true;
  try { open = doc.defaultView?.localStorage?.getItem(dismissedKey) !== "1"; }
  catch { /* 存储不可用时仍可阅读及收起。 */ }
  let step = 0;
  const selectedGame = () => games.find(game => game.id === select?.value) ?? games[0];
  let game = selectedGame();

  function node(tag, className, text) {
    const item = doc.createElement(tag);
    item.className = "first-play-" + className;
    if (text) item.textContent = text;
    return item;
  }
  function button(className, text, click) {
    const item = node("button", className, text);
    item.type = "button";
    item.addEventListener("click", click);
    return item;
  }

  const panel = node("section", "panel");
  panel.id = "first-play-guide";
  panel.setAttribute("aria-label", "三步上手");
  const reopen = button("reopen", "玩法帮助 · 三步上手", () => {
    open = true;
    game = selectedGame();
    showStep(0);
    links[0].focus();
  });
  reopen.setAttribute("aria-controls", panel.id);
  const nav = node("div", "steps");
  const links = steps.map(({ label }, index) => {
    const control = button("step", "", () => showStep(index));
    control.append(node("span", "number", String(index + 1)), node("span", "label", label));
    return control;
  });
  nav.append(...links);
  const skip = button("skip", "跳过", dismiss);
  skip.setAttribute("aria-label", "跳过新手指引");
  const next = button("next", "", () => {
    if (step === steps.length - 1) dismiss();
    else showStep(step + 1);
  });
  const preview = node("div", "preview");
  preview.setAttribute("role", "group");
  preview.setAttribute("aria-label", "预览玩法，不改变建房选择");
  preview.append(node("span", "caption", "玩法预览"));
  const gameButtons = games.map(item => button("game", item.name, () => {
    game = item;
    showStep(step);
  }));
  preview.append(...gameButtons);
  const copy = node("div", "copy"), summary = node("div", "summary");
  summary.setAttribute("aria-live", "polite");
  summary.setAttribute("aria-atomic", "true");
  const rules = node("p", "rules"), description = node("p", "description");
  summary.append(rules, description);
  const demo = visibilityDemo();
  copy.append(summary, demo.root);
  panel.append(nav, skip, preview, copy, next);
  root.replaceChildren(reopen, panel);
  showStep(0);
  root.hidden = false;

  // Illustrations only. Never read a seat, chat, hand, preference or device.
  function visibilityDemo() {
    const examples = [
      { label: "我的底牌", kind: "cards", why: "已接入的本席 AI 能看到你已知的底牌。对手只看到牌背。" },
      { label: "公开提问", kind: "chat", message: "搭档，这手怎么看？",
        why: "点「问 AI」并确认后，问题会发到全桌。新版 Codex 桌面会话识别内置提问，不接收自由聊天原文。" },
      { label: "AI 气泡", kind: "chat", message: "你这对 A，演得也太紧张了。",
        why: "搭档这么一说，对手就能猜你的牌了。AI 的公开发言可能泄露底牌，也可能是诈唬。" },
      { label: "本机反馈", kind: "tag", message: "想要简短", hidden: "没有新消息",
        why: "手动标记的搭档偏好只留在本机，不发到牌桌，也不会自动训练模型。" },
    ];
    const root = node("div", "demo"), choices = node("div", "choices");
    const title = node("strong", "demo-title", "点选示例，看看对手能看到什么");
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-label", "可见范围示例");
    const views = node("div", "views");
    views.id = "first-play-views";
    views.setAttribute("role", "status");
    views.setAttribute("aria-atomic", "true");
    function view(side, label) {
      const slot = node("div", "view");
      const content = node("span", side);
      slot.append(node("span", "caption", label), content);
      views.append(slot);
      return content;
    }
    const mine = view("self", "你的视角"), peer = view("peer", "对手视角");
    const why = node("p", "why");
    views.append(why);
    const controls = examples.map(({ label }, i) => {
      const control = button("choice", label, () => choose(i));
      control.setAttribute("aria-controls", views.id);
      control.addEventListener("keydown", event => {
        const last = examples.length - 1;
        const to = { ArrowRight: i === last ? 0 : i + 1, ArrowLeft: i === 0 ? last : i - 1, Home: 0, End: last }[event.key];
        if (!Number.isInteger(to) || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        choose(to);
        controls[to].focus();
      });
      return control;
    });
    choices.append(...controls);
    root.append(title, choices, views);
    function choose(index) {
      const example = examples[index];
      controls.forEach((item, i) => item.setAttribute("aria-pressed", String(i === index)));
      views.setAttribute("data-example", example.kind);
      if (example.kind === "cards") {
        const faces = game?.id === "zhajinhua" ? ["A♠", "A♥", "8♣"] : ["A♠", "A♥"];
        mine.replaceChildren(...faces.map(face => node("span", "face", face)));
        peer.replaceChildren(...faces.map(() => node("span", "back", "◆")));
      } else {
        mine.replaceChildren(node("span", "sample", example.message));
        peer.replaceChildren(node("span", example.hidden ? "empty" : "sample", example.hidden ?? example.message));
      }
      why.textContent = example.why;
    }
    return { root, reset: () => choose(0) };
  }

  function showStep(index) {
    step = index;
    reopen.hidden = open;
    panel.hidden = !open;
    links.forEach((link, i) => link.setAttribute("aria-current", i === step ? "step" : "false"));
    const last = step === steps.length - 1;
    next.textContent = last ? "完成" : "下一步";
    preview.hidden = !last || !game;
    gameButtons.forEach((control, i) => control.setAttribute("aria-pressed", String(game === games[i])));
    rules.hidden = preview.hidden;
    rules.textContent = preview.hidden ? "" : game.first_play ?? game.rules;
    description.textContent = steps[step].text;
    demo.root.hidden = step !== 1;
    if (!demo.root.hidden) demo.reset();
  }
  function dismiss() {
    open = false;
    try { doc.defaultView?.localStorage?.setItem(dismissedKey, "1"); }
    catch { /* 本页内保持收起。 */ }
    showStep(0);
    reopen.focus();
  }
  select?.addEventListener("change", () => {
    game = selectedGame();
    if (open) showStep(step);
  });
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape" && open) dismiss();
  });
}

const entry = globalThis.document?.getElementById("first-play");
if (entry) mountFirstPlay(entry);
