// Preferences are the player's own labels for a saved hand. Neither the
// result nor the active profile at settlement can identify who advised a move.
const choices = [
  ["helpful", "刚刚好", "保留现在的搭档设置。"],
  ["shorter", "想要简短", "遇到关键变化时，用一句话讲重点。", "style", "quiet", "惜字如金"],
  ["reason", "多讲原因", "提醒一个容易忽略的风险，讲清原因。", "style", "coach", "陪练教练"],
  ["price", "先算代价", "让搭档先看继续投入需要多少筹码。", "insight", "price", "跟注成本"],
  ["humor", "多点幽默", "调侃打法，少重复梗。", "style", "witty", "毒舌牌友"],
].map(([id,label,hint,key,value,preset]) => Object.freeze({id,label,hint,key,value,preset}));

export function preference(id) {
  return choices.find(choice => choice.id === id);
}

export function preferenceGroups(hands) {
  const groups = new Map();
  for (const hand of hands) {
    if (!preference(hand.feedback)) continue;
    if (!groups.has(hand.feedback)) groups.set(hand.feedback, []);
    groups.get(hand.feedback).push(hand);
  }
  // The stable tie-break is the most recently *played* hand, not edit time.
  return Array.from(groups, ([id, rows]) => ({ label: preference(id).label, rows }))
    .sort((a,b) => b.rows.length - a.rows.length);
}

export function feedbackControls({ node, button, root, update, preview }) {
  const title = node("b", "这手的搭档表现");
  const choicesRow = node("div", undefined, "rating-options");
  choicesRow.setAttribute("role", "group");
  choicesRow.setAttribute("aria-label", "这手的搭档表现");
  const explanation = node("span", undefined, "rating-explanation");
  const status = node("small", undefined, "rating-status");
  status.setAttribute("role", "status");
  const actions = node("div", undefined, "rating-actions");
  let current = null;
  const buttons = choices.map(({id,label}) => {
    const control = button(label, () => {
      if (current && !control.disabled && id !== current.feedback) update(current, id);
    });
    control.setAttribute("data-rating",id);
    choicesRow.append(control);
    return control;
  });
  const clear = button("撤销反馈", () => {
    if (current?.feedback && !clear.disabled) update(current, undefined);
  });
  const inspect = button("", () => {
    const choice = preference(current?.feedback);
    if (choice?.key && !inspect.disabled) preview?.(current.game, choice.key, choice.value);
  }, "primary");
  inspect.setAttribute("data-feedback-preview","");
  actions.append(inspect, clear);
  root.replaceChildren(title, choicesRow, status, explanation, actions);
  function render(item, message = "", active = false) {
    current = item;
    root.hidden = !item;
    const choice = preference(item?.feedback);
    for (const [i,control] of buttons.entries()) {
      const pressed = choice === choices[i];
      control.setAttribute("aria-pressed", String(pressed));
      control.disabled = !item;
    }
    clear.hidden = !choice;
    actions.hidden = !choice;
    inspect.hidden = !choice?.key || !preview;
    inspect.disabled = active || inspect.hidden;
    const label = inspect.hidden ? "" : active ? "结算后可预览" : "预览调整 · " + choice.preset;
    if (inspect.textContent !== label) inspect.textContent = label;
    explanation.hidden = !choice;
    if (explanation.textContent !== (choice?.hint ?? "")) explanation.textContent = choice?.hint ?? "";
    if (status.textContent !== message) status.textContent = message;
  }
  render(null);
  return render;
}

export function renderFeedbackSummary({ node, button, root, hands, select }) {
  const groups = preferenceGroups(hands);
  const count = groups.reduce((sum, g) => sum + g.rows.length, 0);
  root.hidden = !count;
  root.replaceChildren();
  if (!count) return;
  const heading = node("b", "我的搭档反馈 · " + count + " 手");
  const stats = node("div", undefined, "rating-options");
  for (const group of groups) {
    let index = 0;
    stats.append(button(group.label + " · " + group.rows.length, () => {
      select(group.rows[index], Infinity);
      index = (index + 1) % group.rows.length;
    }));
  }
  root.append(heading, stats, node("small", "仅统计自己标记的牌谱。点标签回看，再点查看更早的一手。", "rating-status"));
}
