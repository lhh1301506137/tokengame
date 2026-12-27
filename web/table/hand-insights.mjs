// Derived only from validated, already opted-in public hands. Never return row identifiers,
// cards or text. Indices refer to the visible list (newest first).
const captions = {
  check: "过牌", call: "跟注", bet: "下注", raise: "加注", all_in: "全下", fold: "弃牌",
  look: "看牌", raise_stake: "加一档", compare: "主动比牌", automatic: "自动操作",
};
const signed = n => (n > 0 ? "+" : "") + n.toLocaleString("zh-CN");

export function analyzeHands(hands) {
  const actions = new Map();
  const nets = [];
  let up = 0, flat = 0, skipped = 0, moves = 0, automatic = 0;
  for (const [index, hand] of hands.entries()) {
    const net = hand.seats.find(s => s.seat === hand.mine).net;
    nets.push(net);
    if (net > 0) up++; else if (net === 0) flat++;
    if (hand.omitted) { skipped++; continue; }
    for (const [n, event] of hand.actions.entries()) {
      if (event.seat !== hand.mine) continue;
      const type = event.automatic ? "automatic" :
        hand.game === "zhajinhua" && event.action === "raise" ? "raise_stake" : event.action;
      if (!Object.hasOwn(captions, type)) continue;
      if (event.automatic) automatic++; else moves++;
      if (!actions.has(type)) actions.set(type, []);
      actions.get(type).push({ index, step: n + 1 });
    }
  }
  return {
    nets, up, flat, down: nets.length - up - flat, skipped, moves, automatic,
    scale: Math.max(1, ...nets.map(Math.abs)),
    patterns: Object.keys(captions).filter(key => actions.has(key)).map(key => ({
      key, label: captions[key], entries: actions.get(key),
    })),
  };
}

// These are fixed, reviewable profile settings. No data from a replay can become prompt text.
export function suggestions(result) {
  const has = type => result.patterns.some(item => item.key === type);
  const list = [];
  if (has("call") || has("compare")) list.push({
    key: "insight", value: "price", label: "跟注成本",
    why: has("compare") ? "比牌也要付筹码，可先关注跟注与比牌的代价。" : "记录里有跟注，想先看清继续投入的代价时可以选它。",
  });
  if (has("all_in") || has("raise_stake") || has("bet") || has("raise")) list.push({
    key: "style", value: "coach", label: "陪练教练",
    why: "记录里有增加投入的动作，可让搭档优先讲一个容易忽略的风险。",
  });
  if (has("automatic")) list.push({
    key: "style", value: "quiet", label: "惜字如金",
    why: "有自动操作。若想少读消息，可试试更短的回复。它不会延长你的行动时间。",
  });
  return list;
}

export function createInsights({ node, button, gameNames, dateLabel, select, preview }) {
  const panel = node("details", undefined, "hand-insights");
  const summary = node("summary", "打法回顾");
  const body = node("div", undefined, "insight-body");
  panel.append(summary, body);
  let chart = [], selectedIndex = -1, updateSelection = null;
  function mark(index) {
    selectedIndex = index;
    updateSelection?.(index);
    for (const [i, bar] of chart.entries()) bar.setAttribute("aria-pressed", String(i === index));
  }
  function render(hands, game, index) {
    chart = [];
    selectedIndex = -1;
    updateSelection = null;
    body.replaceChildren();
    panel.hidden = !hands.length;
    if (!hands.length) { panel.open = false; summary.textContent = "打法回顾"; return; }
    const result = analyzeHands(hands);
    const { nets, up, down, flat, skipped, moves, automatic, scale, patterns } = result;
    summary.textContent = "打法回顾 · " + (gameNames[game] ?? "全部游戏") + " · " + hands.length + " 手";
    const heading = node("h3", "每手净变化");
    const stats = node("div", undefined, "insight-metrics");
    for (const [label, count] of [["净赚", up], ["持平", flat], ["净亏", down]]) {
      const group = node("span", label + " ");
      group.append(node("b", count + " 手"));
      stats.append(group);
    }
    const axis = node("div", undefined, "insight-axis");
    axis.append(node("span", "早"), node("span", "点任一手回看 · 上赚下亏"), node("span", "近"));
    const scroll = node("div", undefined, "insight-scroll");
    const bars = node("div", undefined, "insight-bars");
    for (let i = hands.length - 1; i >= 0; i--) {
      const hand = hands[i], net = nets[i];
      const amount = Math.max(4, Math.round(Math.abs(net) / scale * 45));
      const label = gameNames[hand.game] + " · 第 " + hand.number + " 手 · 净变化 " + signed(net) + " · " + dateLabel(hand);
      const bar = button("", () => select(hand, Infinity), "insight-bar " + (net > 0 ? "up" : net < 0 ? "down" : "flat"));
      bar.title = label;
      bar.setAttribute("aria-label", label);
      bar.style?.setProperty("--amount", amount + "%");
      bars.append(bar); chart[i] = bar;
    }
    scroll.append(bars);
    mark(index);
    const netHint = node("p", "只看本机已存的测试筹码变化。净赚手数与赢过底池的手数可能不同。", "hint");
    const detail = node("p", "", "insight-readout");
    const update = i => {
      if (!hands[i]) return;
      const hand = hands[i];
      detail.textContent = gameNames[hand.game] + " · 第 " + hand.number + " 手 · " + dateLabel(hand) + "　净变化 " + signed(nets[i]);
    };
    update(index);
    for (const [i, bar] of chart.entries()) {
      for (const type of ["focus", "pointerenter"]) bar.addEventListener(type, () => update(i));
      for (const type of ["blur", "pointerleave"]) bar.addEventListener(type, () => update(selectedIndex));
    }
    updateSelection = update;
    body.append(heading, stats, scroll, axis, detail, netHint);
    const counts = node("p", "步骤完整的 " + (hands.length - skipped) + " 手中，手动 " + moves + " 次，自动 " + automatic + " 次。" +
      (skipped ? "另有 " + skipped + " 手省略过步骤，只计算净变化。" : "") +
      (patterns.length ? "点动作回看，再点可找上一次。" : ""), "hint");
    body.append(node("h3", "我的操作"), counts);
    const choices = node("div", undefined, "insight-actions");
    for (const pattern of patterns) {
      let next = 0;
      const control = button(pattern.label + " · " + pattern.entries.length + " 次", () => {
        const { index: row, step } = pattern.entries[next];
        next = (next + 1) % pattern.entries.length;
        select(hands[row], step);
      });
      control.setAttribute("data-pattern", pattern.key);
      choices.append(control);
    }
    body.append(choices);
    if (!gameNames[game]) {
      body.append(node("p", "按上方游戏筛选，可根据动作预览该游戏的搭档调整。", "hint"));
    } else if (preview) {
      const options = suggestions(result);
      if (options.length) {
        body.append(node("h3", "可以试试的搭档配置"), node("p", "只用动作种类选出可选设置。不会自动训练或把牌谱发给模型。", "hint"));
        for (const option of options) {
          const item = node("div", undefined, "insight-option");
          const control = button("预览「" + option.label + "」", () => preview(game, option.key, option.value));
          item.append(node("p", option.why), control);
          body.append(item);
        }
      }
    }
  }
  return { panel, render, mark };
}
