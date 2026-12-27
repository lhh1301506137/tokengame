// Only the three budget settings are stored in this tab. Usage is always a
// fresh, grant-scoped Agent receipt, never recovered from browser storage.
const storageKey = "tokengold.seat-budget.v1";
const defaults = Object.freeze({ mode: "standard", per_hand: 3, per_session: 30 });
const modes = Object.freeze({
  eco: ["节能", "玩家桌聊、加注和全下时评估。"],
  standard: ["标准", "在节能基础上，也关注开局、下注和换街。"],
  reserve: ["标准 · 给提问留一次", "按标准模式跟进。每手或整场只剩最后 1 次时，只接受本人的「问 AI」原句。"],
  active: ["活跃", "也关注其他行动机会。独立游戏会话还可评估结算事件，桌面转发和自定义 API 仅处理进行中的牌局。"],
  on_request: ["仅我提问", "只在进行中的牌局里收到你公开发出的四种「问 AI」原句时调用。旁人提问、普通聊天和牌局动作都不消耗模型次数。连续问题可能合并，搭档仍可沉默。"],
});
let preference;

export function unsupportedPolicy(pref, supported, reserve) {
  return pref.saved && (!supported || (pref.policy.mode === "reserve" && reserve !== true));
}

// Only an approved local service can advertise this optional policy. Avoid
// updating the table profile or minting a seat token for an incompatible one.
export function budgetIssue(view) {
  const pref = readUsagePreference();
  if (pref.invalid) return "本页预算无效。请在设置中重新保存预算后再接入。";
  if (!view?.approved || view.busy) return "";
  if (!unsupportedPolicy(pref, view.usageSupported, view.questionReserve)) return "";
  return pref.policy.mode === "reserve"
    ? "当前助手不支持给提问留次数。请更新本机助手，或选择其他触发模式并保存。"
    : "当前助手不支持已保存的预算。请更新本机助手，或在设置中恢复默认预算。";
}

// This is a preview of a fresh ledger, not a balance remaining on a live seat.
export function budgetPlan(mode, hand, session) {
  const limit = Math.min(hand, session);
  if (typeof mode !== "string" || !Object.hasOwn(modes,mode) || !Number.isInteger(hand) ||
      !Number.isInteger(session) || limit < 1 || hand > 12 || session > 300) return null;
  const reserved = mode === "on_request" ? limit : mode === "reserve" ? 1 : 0;
  const shared = limit - reserved;
  const hint = mode !== "reserve" ? modes[mode][1] : shared
    ? "按标准模式跟进。每手或整场只剩 1 次时，仅你公开发出的「问 AI」原句可触发。"
    : "当前上限只有 1 次，只在你公开发出「问 AI」原句时评估。";
  return { shared, reserved, hint };
}
// Standard private-room preview only. Once seated, trust the authority's live quota.
export function speechPreview(policy, profileLimit = null) {
  if (!policy || !budgetPlan(policy.mode, policy.per_hand, policy.per_session)) return "";
  const known = Number.isInteger(profileLimit) && profileLimit >= 1 && profileLimit <= 12;
  const cap = Math.min(policy.per_hand, policy.per_session, known ? profileLimit : 6, 8);
  return (known ? "按档案 " + profileLimit : "以默认档案 6") + " 条、标准房 8 条计算，新开一手最多发言 " + cap
    + " 条。沉默也占评估次数，整场余量不足时会更少。";
}
const invalid = () => { throw Object.assign(new Error("agent_response_invalid"), { code: "agent_response_invalid" }); };
function exact(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== keys.length
    || keys.some(key => !Object.hasOwn(value, key))) invalid();
}
function validatePolicy(value) {
  exact(value, ["mode", "per_hand", "per_session"]);
  if (typeof value.mode !== "string" || !Object.hasOwn(modes, value.mode)
    || !Number.isSafeInteger(value.per_hand) || value.per_hand < 1 || value.per_hand > 12
    || !Number.isSafeInteger(value.per_session) || value.per_session < 1 || value.per_session > 300) invalid();
  return Object.freeze({ ...value });
}
export function validateSeatUsage(value, hand = undefined, timing = false) {
  const counts = ["calls", "hand_calls", "published", "silent", "discarded", "unknown", "skipped_mode", "skipped_budget"];
  if (timing) counts.push("skipped_expired");
  exact(value, ["policy", "hand_index", ...counts]);
  if (counts.some(key => !Number.isSafeInteger(value[key]) || value[key] < 0)
    || (value.hand_index !== null && (!Number.isSafeInteger(value.hand_index) || value.hand_index < 0))
    || value.calls > 300 || value.hand_calls > 12 || value.hand_calls > value.calls
    || value.calls !== value.published + value.silent + value.discarded + value.unknown) invalid();
  const usage = { ...value, policy: validatePolicy(value.policy) };
  if (hand !== undefined) {
    if (hand === null) {
      if (value.hand_index !== null || value.hand_calls !== 0 || value.skipped_expired) invalid();
    } else {
      const keys = counts.filter(key => key !== "hand_calls");
      exact(hand, ["hand_index", ...keys]);
      if (value.hand_index === null || hand.hand_index !== value.hand_index || hand.calls !== value.hand_calls
        || keys.some(key => !Number.isSafeInteger(hand[key]) || hand[key] < 0 || hand[key] > value[key])
        || hand.calls !== hand.published + hand.silent + hand.discarded + hand.unknown) invalid();
      usage.outcomes = Object.freeze({ ...hand });
    }
  }
  return Object.freeze(usage);
}
export function readUsagePreference() {
  if (preference) return preference;
  let raw;
  try { raw = globalThis.sessionStorage?.getItem(storageKey); }
  catch { /* This tab can still use an in-memory choice. */ }
  if (raw != null) {
    try { return preference = Object.freeze({ saved: true, policy: validatePolicy(JSON.parse(raw)) }); }
    catch { return preference = Object.freeze({ invalid: true, policy: defaults }); }
  }
  return preference = Object.freeze({ saved: false, policy: defaults });
}

// The local receipt and the visible table log are separate sources. Older
// agents only report session outcomes. Never infer them from visible speech.
function visibleSpeech(view, me, hand) {
  if (!Array.isArray(view.messages)) return null;
  if (me.locally_hidden?.seat || me.locally_hidden?.ai) return 0;
  const seen = new Set();
  for (const entry of view.messages) {
    if (entry?.speaker_type !== "SEAT_AI" || entry.channel !== "TABLE_PUBLIC" || entry.hidden !== false
      || entry.seat_id !== me.seat_id || entry.hand_index !== hand || !Number.isSafeInteger(entry.sequence)) continue;
    seen.add(entry.sequence);
  }
  return seen.size;
}

// 只概括本手已确认的结果。汇总计数没有先后顺序，不能推断最近一条事件的原因。
function privateHandResult(receipt, visible, me) {
  if (!receipt || visible !== 0 || me.ai.mode !== "ON" || me.ai.active ||
      me.connected === false || me.in_hand === false || me.public_scope_confirmed === false ||
      me.state === "DISCONNECTED" || me.state === "SIT_OUT" || me.locally_hidden?.seat ||
      me.locally_hidden?.ai || ["DEGRADED", "OFFLINE"].includes(me.ai.status)) return "";
  if (receipt.unknown) return "待核实";
  if (receipt.published) return "";
  if (receipt.calls) {
    if (receipt.silent === receipt.calls) return "本手沉默";
    if (receipt.discarded === receipt.calls) return "未采用";
    return "沉默 " + receipt.silent + " · 未采用 " + receipt.discarded;
  }
  const { skipped_mode: mode, skipped_budget: budget, skipped_expired: expired } = receipt;
  if (budget && !mode && !expired) return "预算跳过";
  if (expired && !mode && !budget) return "超时未调用";
  return mode || budget || expired ? "本手未调用" : "";
}

function handActivity(u, view, me, hand, same, cause, reserved) {
  if (!view) return null;
  const dealt = Number.isSafeInteger(hand) && hand > 0 && view.hand != null;
  const visible = dealt ? visibleSpeech(view, me, hand) : null;
  const receipt = dealt && same && u.outcomes?.hand_index === hand ? u.outcomes : null;
  const attempts = same ? "评估 " + u.hand_calls + " 次" : "评估次数待核对";
  const summary = dealt ? "第 " + hand + " 手 · " + attempts
    + (visible === null ? " · 发言待核对" : " · 可见发言 " + visible + " 条") : "";
  const result = privateHandResult(receipt, visible, me);
  const explanation = result && !receipt.unknown && receipt.silent && receipt.discarded
    ? "沉默和未采用都计入评估次数，未采用的结果不会自动重发。" : "";

  // "active" is an authority turn. It can precede a policy skip and cannot
  // prove dispatch to the model. Only report what is currently observable.
  const advice = () => {
    if (me.ai.mode !== "ON") return "本席 AI 已关闭，需要时再开启。";
    if (me.connected === false || me.state === "DISCONNECTED") return "本席已掉线，先恢复连接。";
    if (me.state === "SIT_OUT") return me.stack === 0 ? "本席已暂离，请在手间补筹后再准备。"
      : "本席已暂离。点「回到牌桌」参加下一手。";
    if (me.in_hand === false && view.hand?.status === "active") {
      if (me.state === "SEATED") return "本手没有入局。点「我准备好了」参加下一手。";
      if (me.state === "READY") return "已准备下一手，入局后可以提问。";
    }
    if (me.public_scope_confirmed === false) return "请先确认牌桌的公开范围。";
    if (me.ai.status === "OFFLINE" || me.ai.status === "DEGRADED") return "助手状态异常，请检查 AI 连接。";
    if (me.locally_hidden?.seat || me.locally_hidden?.ai) return "本页已隐藏搭档发言，取消隐藏即可查看。";
    if (me.ai.active) return "正在处理牌桌事件，请稍等，不必重复提问。";
    if (receipt?.unknown) return "本手有评估还在处理或未收到回执，请先等候。";
    if (cause) return cause[1];
    if (!dealt) return "开局后可在这里核对本手评估和公开发言。";
    if (view.hand.status === "complete") return "本手已结算，可在复盘中回看公开发言。";
    if (me.in_hand === false) return "本手没有入局，等下一手再提问。";
    if (!same) return "本机与牌桌还在同步，请稍后再看。";
    if (receipt?.skipped_expired && !receipt.calls) {
      return "本机收到回执时已来不及回答，本手尚未调用模型。" +
        (me.ai.cooldown_remaining_ms > 0 ? "请等评估间隔结束。" : "请检查连接。");
    }
    if (me.ai.cooldown_remaining_ms > 0) return "评估有间隔，连续提问可能合并。请稍等。";
    if (reserved) return "最后 1 次留给你。点「问 AI」公开提问，搭档仍可沉默。";
    if (explanation) return "";
    if (receipt) {
      if (receipt.calls && receipt.silent === receipt.calls) return "本手搭档选择了沉默，评估仍计入预算。";
      if (receipt.discarded && !receipt.published) return "本手有评估结果未被牌桌采用，不会自动重发。";
      if (receipt.published && visible === 0) return "牌桌已确认发言，请在公开聊天记录中核对。";
      if (u.policy.mode === "on_request") return "点「问 AI」，确认后全桌可见。";
      return modes[u.policy.mode][1];
    }
    if (u.unknown > 0) return "整场有评估仍在处理或结果未知，先别重复发送。";
    if (u.hand_calls > 0 && visible === 0) return "暂未看到搭档发言，单次评估的结果无法从整场统计判断。";
    if (u.policy.mode === "on_request") return "点「问 AI」，确认后全桌可见。";
    return modes[u.policy.mode][1];
  };
  const outcomes = receipt && [
    ["公开", receipt.published], ["沉默", receipt.silent], ["未采用", receipt.discarded],
    ["待核实", receipt.unknown], ["超时未调用", receipt.skipped_expired],
    ["按模式或范围跳过", receipt.skipped_mode], ["超预算跳过", receipt.skipped_budget],
  ].filter(([, count]) => count > 0).map(([label, count]) => label + " " + count);
  return { summary, advice: explanation + advice(), outcomes, result };
}

// These are the current grant's last acknowledged counters. A changed hand
// can still be waiting for its first event. Never reuse the old hand's cap,
// or promise a fresh session budget before the runner has matched the seat.
export function tableAllowance(u, hand, me, view = null) {
  if (!u || !me?.is_viewer || !me.ai) return null;
  if (view && (!me.seat_id || view.viewer_seat_id !== me.seat_id || view.room?.hand_index !== hand)) return null;
  const same = u.hand_index !== null && u.hand_index === hand;
  const session = Math.max(0, u.policy.per_session - u.calls);
  const left = Math.max(0, Math.min(session, u.policy.per_hand - (same ? u.hand_calls : 0)));
  const quota = me.ai.hand_quota_remaining;
  const cause = me.ai.mode !== "ON" ? ["座位 AI 已关", "开启后才能继续评估。"]
    : !session ? ["整场预算已用完", "本场停止评估，重新接入不会清零。"]
    : same && !left ? ["本手预算已用完", "下一手会恢复单手额度。"]
    : quota === 0 ? ["本手发言已满", "下一手会恢复公开发言次数。"] : null;
  if (u.refreshing && !cause) {
    return { capped: false, refreshing: true, label: "正在核对调用次数", hand: "",
      detail: modes[u.policy.mode][0] + " · 已收到新的牌桌动态。", stats: "等本机助手确认后更新余量。" };
  }
  const reserved = !cause && same && hand > 0 && u.policy.mode === "reserve" && left === 1
    && me.connected !== false && me.in_hand !== false && me.state !== "SIT_OUT" &&
    (!view || view.hand?.status === "active") ? (session === 1 ? "session" : "hand") : null;
  const current = handActivity(u, view, me, hand, same, cause, reserved);
  // 每次评估最多发一条，沉默也花掉一次。跨手或仍有未确认的调用时没有可靠余量。
  const maxReplies = same && hand > 0 && Number.isSafeInteger(quota) && quota >= 0
    && Number.isSafeInteger(left) && u.unknown === 0 && !u.refreshing
    ? (cause ? 0 : Math.min(left, quota)) : null;
  const detail = current?.advice ?? cause?.[1] ?? (same ? modes[u.policy.mode][1] : "等待本机助手核对次数。");
  const stats = u.hand_index === null ? "单手最多 " + u.policy.per_hand + " 次，整场最多 " + u.policy.per_session + " 次。"
    : "整场已评估 " + u.calls + " 次 · 公开 " + u.published + " · 沉默 " + u.silent + " · 丢弃 " + u.discarded +
      (u.unknown ? " · 处理中或结果未知 " + u.unknown : "") +
      (u.skipped_expired ? " · 超时未调用 " + u.skipped_expired : "") +
      "。模式或会话跳过 " + u.skipped_mode + " 次，超预算跳过 " + u.skipped_budget + " 次。";
  return {
    capped: Boolean(cause),
    ...(maxReplies !== null && { maxReplies }),
    ...(reserved && { reserved }),
    label: cause?.[0] ?? (u.hand_index === null ? "等待核对用量" :
      reserved === "session" ? "整场余 1 次 · 留给提问" :
      reserved === "hand" ? "本手余 1 次给提问 · 整场余 " + session + " 次" :
      (u.policy.mode === "on_request" ? "仅我提问 · " : "")
      + (same && hand > 0 ? "本手余 " + left + " 次 · " : "") + "整场余 " + session + " 次"),
    hand: current?.summary ?? "", detail: modes[u.policy.mode][0] + " · " + detail, stats:
      stats + (maxReplies !== null
        ? " 按最近核对，剩余评估和发言名额最多还能发 " + maxReplies + " 条。" : ""),
    ...(current?.outcomes?.length && { outcomes: current.outcomes }),
    ...(current?.result && { result: current.result }),
  };
}

export function usageSummary(view) {
  if (view.busy) return "正在核对本机助手状态。";
  if (!view.approved) return "连接本机助手后可查看本席用量。";
  if (!view.usageSupported) return "此助手未提供调用预算。保存过预算时会暂停接入，请先更新本机助手。";
  const u = view.seatUsage;
  if (u?.refreshing) return "正在核对本席调用次数。";
  if (!u || view.seat !== "active" || !view.driverReady) return "本席接入 AI 后，按最近一次状态检查显示用量。";
  if (u.hand_index === null) return modes[u.policy.mode][0] + " · 每手最多 " + u.policy.per_hand +
    " 次，整场最多 " + u.policy.per_session + " 次。等待首个事件核对本席已用次数。";
  const hand = u.hand_index === 0 ? "开局前" : "第 " + u.hand_index + " 手";
  const stop = u.calls >= u.policy.per_session ? "整场额度已用完，停止自动调用。"
    : u.hand_calls >= u.policy.per_hand ? "本手额度已用完，下一手恢复。" : "";
  return [
    modes[u.policy.mode][0] + " · " + hand + " " + u.hand_calls + "/" + u.policy.per_hand + " 次",
    "整场 " + u.calls + "/" + u.policy.per_session + " 次",
    "已公开 " + u.published + " · 沉默 " + u.silent + " · 丢弃 " + u.discarded + " · 处理中或结果未知 " + u.unknown,
    (u.skipped_expired ? "超时未调用 " + u.skipped_expired + " · " : "") +
      "按模式或会话范围跳过 " + u.skipped_mode + " · 因额度跳过 " + u.skipped_budget,
  ].join("。") + "。" + stop;
}

export function mountAiUsage(root, meter = null, onSave) {
  const document = root.ownerDocument;
  function append(parent, tag, text = "", className = "") {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  }
  const initial = readUsagePreference();
  const heading = append(root, "div", "", "usage-heading");
  append(heading, "h2", "本席 AI 调用预算");
  append(heading, "span", "沉默也计次", "status-chip");
  const status = append(root, "p", "", "local-status");
  status.setAttribute("role", "status");
  const fields = append(root, "div", "", "settings-fields usage-fields");
  const mode = append(append(fields, "label", "触发模式", "full-field"), "select");
  for (const [value, [name]] of Object.entries(modes)) append(mode, "option", name).value = value;
  mode.value = initial.policy.mode;
  const numberInput = (label, max, value) => {
    const container = append(fields, "label", label);
    const field = append(container, "input");
    field.type = "number"; field.min = "1"; field.max = String(max); field.step = "1"; field.value = String(value);
    append(container, "small", "1–" + max + " 次");
    return field;
  };
  const hand = numberInput("每手最多调用", 12, initial.policy.per_hand);
  const session = numberInput("整场最多调用", 300, initial.policy.per_session);
  const preview = append(root, "div", "", "usage-preview");
  preview.setAttribute("role", "status");
  const summary = append(preview, "div", "", "usage-example");
  append(summary, "b", "单手示例");
  const bar = append(summary, "span", "", "usage-slots");
  bar.setAttribute("aria-hidden","true");
  const allocation = append(summary, "span", "", "usage-allocation");
  const hint = append(preview, "p", "", "hint");
  function previewBudget() {
    const plan = budgetPlan(mode.value, Number(hand.value), Number(session.value));
    summary.hidden = !plan;
    bar.replaceChildren();
    allocation.textContent = "";
    if (!plan) {
      hint.textContent = "请输入范围内的整数，每手 1–12 次，整场 1–300 次。";
      return;
    }
    for (let i = 0; i < plan.shared + plan.reserved; i++) {
      append(bar,"i","",i < plan.shared ? "usage-shared" : "usage-question");
    }
    allocation.textContent = [
      plan.shared && "最多自动评估 " + plan.shared + " 次",
      plan.reserved && "仅供提问 " + plan.reserved + " 次",
    ].filter(Boolean).join(" · ");
    hint.textContent = plan.hint + " " + speechPreview({ mode: mode.value, per_hand: Number(hand.value), per_session: Number(session.value) });
  }
  previewBudget();
  const actions = append(root, "div", "", "studio-profile-actions");
  const save = append(actions, "button", "保存下次接入预算", "primary");
  const reset = append(actions, "button", "恢复默认预算", "ghost");
  save.type = reset.type = "button";
  const feedback = append(root, "p", initial.invalid ? "预算设置损坏，重新保存后方可接入。" : "", "hint");
  feedback.setAttribute("role", "status");
  const help = append(root, "details", "", "usage-help");
  append(help, "summary", "次数怎么算？");
  append(help, "p", "单手示例从零开始，整场用量不会随换手清零。同一房间同一席位重连沿用次数，重启本机助手后重新计数。", "hint");
  append(help, "p", "自动评估和提问共用上限。预留只管调用次数，发言名额和等待时间另算。请求发给驱动就计次，沉默也计入，私测另计。实际费用以服务商为准。", "hint");
  for (const field of [mode, hand, session]) field.addEventListener("input", () => {
    previewBudget();
    feedback.textContent = "更改尚未保存。";
  });
  save.addEventListener("click", () => {
    if (save.disabled) return;
    let policy;
    try { policy = validatePolicy({ mode: mode.value, per_hand: Number(hand.value), per_session: Number(session.value) }); }
    catch { feedback.textContent = "请输入范围内的整数，每手 1–12 次，整场 1–300 次。"; return; }
    preference = Object.freeze({ saved: true, policy });
    try {
      globalThis.sessionStorage.setItem(storageKey, JSON.stringify(policy));
      feedback.textContent = "已在本标签页保存。下次接入时生效，不改变当前席位或清空已用次数。";
    } catch {
      feedback.textContent = "浏览器无法保存。仅本页下次接入生效，刷新后请重新核对预算。";
    }
    onSave?.();
  });
  reset.addEventListener("click", () => {
    if (reset.disabled) return;
    mode.value = defaults.mode; hand.value = String(defaults.per_hand); session.value = String(defaults.per_session);
    previewBudget();
    preference = Object.freeze({ saved: false, policy: defaults });
    try {
      globalThis.sessionStorage.removeItem(storageKey);
      feedback.textContent = "已恢复默认设置。下次接入时生效，旧版助手无法限制调用次数。";
    } catch { feedback.textContent = "仅本页下次接入恢复默认设置，刷新后请重新核对预算。"; }
    onSave?.();
  });
  root.hidden = false;
  const result = meter?.querySelector("#companion-result");
  const handSummary = meter && document.createElement("p");
  const outcomes = meter?.querySelector("#companion-outcomes");
  if (handSummary) {
    handSummary.id = "companion-hand";
    handSummary.hidden = true;
    (outcomes ?? meter.querySelector("#companion-activity")).before(handSummary);
  }
  const put = (id, value) => {
    const element = meter.querySelector("#" + id);
    if (element.textContent !== value) element.textContent = value;
  };
  return { tableAllowance, entryBudget(profileLimit) {
    const { policy, invalid } = readUsagePreference();
    return invalid ? "本页预算无效，请先在设置中核对。" :
      modes[policy.mode][0] + " · 评估每手最多 " + policy.per_hand + " 次，整场最多 " + policy.per_session + " 次。"
      + speechPreview(policy, profileLimit);
  }, studioBudget(limit) {
    const { policy, invalid } = readUsagePreference();
    if (invalid) return "调用预算无效，请到设置中核对。";
    if (!Number.isInteger(limit) || limit < 1 || limit > 12) return "请输入 1–12 条发言上限。";
    return "下次接入预算为每手 " + policy.per_hand + " 次评估，整场 " + policy.per_session + " 次。"
      + speechPreview(policy, limit);
  }, renderTable(allowance) {
    if (!meter) return;
    meter.hidden = !allowance;
    if (!allowance) meter.open = false;
    meter.dataset.capped = String(!!allowance?.capped);
    put("companion-remaining", allowance?.label ?? "");
    if (result) {
      result.hidden = !allowance?.result;
      put("companion-result", allowance?.result ?? "");
    }
    handSummary.hidden = !allowance?.hand;
    put("companion-hand", allowance?.hand ?? "");
    if (outcomes) {
      const items = allowance?.outcomes ?? [];
      outcomes.hidden = !items.length;
      if (outcomes.textContent !== items.join("")) {
        outcomes.replaceChildren();
        for (const item of items) append(outcomes, "span", item);
      }
    }
    put("companion-activity", allowance?.detail ?? "");
    put("companion-stats", allowance?.stats ?? "");
  }, render(view, locked = false) {
    for (const field of [mode, hand, session, save, reset]) field.disabled = !!view.busy || locked;
    const issue = budgetIssue(view);
    const text = issue ? "下次接入已暂停。" + issue + (view.seatUsage ? " " + usageSummary(view) : "") : usageSummary(view);
    if (status.textContent !== text) status.textContent = text;
  } };
}
