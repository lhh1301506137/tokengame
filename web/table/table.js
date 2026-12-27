"use strict";
/*
  牌桌客户端。

  这个文件刻意保持"哑"：它不知道德州扑克的规则，不判断谁该行动，不算合法动作，也不算
  底池。所有这些都从 /api/view 的 tokengame.table-view.v1 契约里读，权威怎么说就怎么画。
  理由不是省事——一旦页面自己算一份，它就会和权威分叉，而分叉的那一刻玩家看到的牌桌
  就不再是真的那一桌。

  它拿不到核心席位凭据。浏览器持续保存的权限只有真人会话令牌；逐席 AI 受限令牌
  只经用户确认后的临时下载交付，不进入页面状态。核心凭据留在协调器进程里（F6）。

  会话令牌存在 sessionStorage，不存 localStorage，也不进 URL。三者的差别正是这里要的：
  - localStorage 跨标签页、跨会话长期留存，等于把一份能代表席位行动的东西留在磁盘上，
    关掉浏览器再打开还在——而席位早就被释放了，留着只剩泄漏面。
  - URL 会进浏览历史、进 Referer、进用户随手贴出去的截图，是最差的一种。
  - sessionStorage 的生命周期恰好是「这一个标签页」：刷新保留，关标签页即清。而这正是
    要区分的两件事——刷新是普通中断，要回到原座位；关标签页是离开，该走连接租约到期。

  为什么必须留：会话令牌只存在内存时，刷新页面浏览器就再也说不出自己是谁，只能回到入口
  等 120 秒保留窗走完，而协调器那边席位、凭据、托管绑定一样没丢。那违反已确认用户结果
  「在宿主任务、页面或网络发生普通中断后，让玩家恢复原游戏会话、原房间和原座位」
  （PROJECT-DECISION-LOG.md 的 TG-L2 SESSION-LAUNCH included 第五条）。存储形式本身
  不是产品语义——同一条记录的 excluded 明确不冻结席位凭据的存储目录与 URL 形式。
*/

// ---- 状态 ----

const DEFAULT_APPEARANCE = Object.freeze({ theme: "system", fontSize: "medium" });
const profileRules = globalThis.TokenGoldProfileRules;
const play = globalThis.TokenGoldPlay;
const roomTools = globalThis.TokenGoldRoomTools;
const soloChoices = roomTools?.entryChoices?.();
const tableShield = roomTools?.createShield({ storage: () => localStorage, changed: refreshShield });
const entryReceipt = roomTools?.entryReceipt?.({ storage: () => sessionStorage });
let lookupInFlight = false;
let hostedInvite = null;
let usagePanel = null, moduleExchange = null, replay = null;
let profileLab = null, handLibrary = null, reactions = null, gameLibrary = null, replayPlayer = null;
let draftJump = null;
let studioResume = null;
let patternProposal = null, patternUndo = null;
let inspectedVersion = null, pendingSpeech = null;
let speechEditRevision = 0, uncertainSpeech = null, playerReadFailure = "";
let followingLatest = true;
let actionPrompt = null, handSubmission = null, departurePrompt = null;
const actionClocks = new WeakMap();
const initialProfile = profileRules.defaultProfileContent();
const BUBBLE_ALIGN_KEY = "tokengold.studio.bubble-align.v1";
const APPEARANCE_STORAGE_KEY = "tokengold.appearance.v1";
const AI_STUDIO_STORAGE_KEY = "tokengold.ai-studio.v1";

const VIEW_TIMEOUT_MIN_MS = 6_000;
const VIEW_TIMEOUT_MAX_MS = 30_000;
const state = {
  sessionToken: null,
  connectionId: null,
  seatId: null,
  view: null,
  polling: null,
  // 未启动自动轮询不等于主动停止；后者须阻止迟到操作重新发心跳。
  pollingStopped: false,
  checkingTurn: false,
  seatChange: null,
  seatChangeError: null,
  // 最新视图请求拥有接收资格；显式操作可超越尚未返回的自动轮询。
  pollAbort: null,
  // 每个在途视图请求有独立截止，停止时一并取消。
  pollRequests: new Map(),
  viewTimeoutMs: VIEW_TIMEOUT_MIN_MS,
  lastSyncAt: null,
  syncTrips: [],
  recoveries: 0,
  // 通知/授权控制前后的屏障：旧轮询不能覆盖较新的控制回执或恢复旧绑定。
  viewGeneration: 0,
  disconnected: false,
  // 本桌、本席已见过的最大序号和仍可见的未读序号。
  timeline: null,
  // 待落座的入口。填了表但还没确认公开范围时停在这里：房间和座位都还没建。
  // 规则 1 要求确认在绑定之前，所以这份意图必须能在「什么都还没创建」的状态下存在。
  //
  // 刻意只放在内存里，不进 sessionStorage：没确认就什么都没建，刷新之后没有任何东西
  // 需要恢复，重新填一次表才是对的。存下来反而会让「刷新后弹出一个说不清来源的对话框」。
  pendingEntry: null,
  // 纯本地工作面；切换不改变席位、绑定、授权或轮询。
  workspace: "game",
  settingsTab: "connection",
  studioScope: "holdem",
  // 只有外观偏好持久化；AI 档案仅在本页内存，稳定版本由本机 Agent 保存。
  appearance: { ...DEFAULT_APPEARANCE },
  aiStudio: initialProfile,
  studioModules: [],
  studioInvalid: false,
  savedProfile: null,
  studioConflict: false,
  studioUnconfirmed: false,
  profileLoaded: false,
  studioBusy: false,
  studioEditRevision: 0,
  studioCleanRevision: 0,
};

const el = (id) => document.getElementById(id);
const studioDraftsByDevice = new Map();
let wakeControls = null;
// 可选模块未到达时授权请求也能进行。票据只记录本标签页的在途传输，
// 不代表服务器模式或绑定事实；交叠请求必须全部完成后才能解除通知表单屏障。
const wakeAuthorizationOperations = new Set();
let wakePauseTicket = null;

// ---- 会话令牌的标签页级留存 ----

const SESSION_STORAGE_KEY = "tokengame.table.session_token";

// sessionStorage 在少数环境里会抛（隐私模式、被策略禁用）。抛了就退回纯内存：刷新恢复
// 不成立，但牌桌照常能玩。用 try 包住而不是先查 typeof，因为存在与可写是两件事。
function rememberSession(token) {
  try {
    if (typeof token === "string" && token !== "") {
      sessionStorage.setItem(SESSION_STORAGE_KEY, token);
    } else {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // 无处可存。下一次刷新会回到入口，这是降级而不是错误。
  }
}

function recallSession() {
  try {
    const token = sessionStorage.getItem(SESSION_STORAGE_KEY);
    return typeof token === "string" && token !== "" ? token : null;
  } catch {
    return null;
  }
}

// 字素计数。String.length 会把家庭 emoji 算成 11，于是 140 上限在输入框这一侧
// 可以被轻易绕过——权威会拒，但玩家看到的是一个没解释的失败。
const segmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("und", { granularity: "grapheme" })
  : null;

function graphemeLength(text) {
  if (segmenter === null) return [...text].length;
  let count = 0;
  for (const _ of segmenter.segment(text)) count += 1;
  return count;
}

// ---- 本机非敏感偏好 ----

function readLocalPreference(key) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return typeof raw === "string" && raw !== "" ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocalPreference(key, value) {
  try {
    if (globalThis.localStorage === undefined) return false;
    globalThis.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function normalizeAppearance(value) {
  const theme = ["system", "light", "dark"].includes(value?.theme)
    ? value.theme : DEFAULT_APPEARANCE.theme;
  const fontSize = ["small", "medium", "large"].includes(value?.fontSize)
    ? value.fontSize : DEFAULT_APPEARANCE.fontSize;
  return { theme, fontSize };
}

function applyAppearance({ announce = false, persisted = true } = {}) {
  const root = document.documentElement;
  if (root?.dataset !== undefined) {
    root.dataset.theme = state.appearance.theme;
    root.dataset.fontSize = state.appearance.fontSize;
    const prefersDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)")?.matches === true;
    root.dataset.resolvedTheme = state.appearance.theme === "system"
      ? (prefersDark ? "dark" : "light") : state.appearance.theme;
  }
  el("appearance-theme").value = state.appearance.theme;
  el("appearance-font-size").value = state.appearance.fontSize;
  const themeLabel = { system: "跟随系统", light: "浅色", dark: "深色" }[state.appearance.theme];
  const fontLabel = { small: "较小字体", medium: "标准字体", large: "较大字体" }[state.appearance.fontSize];
  el("appearance-status").textContent = announce
    ? `${themeLabel} · ${fontLabel}，已即时应用${persisted ? "并保存在本机" : "；此浏览器未允许持久保存"}。不包含任何牌桌凭据。`
    : `${themeLabel} · ${fontLabel}。本机保存，不包含任何牌桌凭据。`;
}

state.companionEditor = globalThis.TokenGoldStudioCompanion?.mount({ el, rules: profileRules,
  graphemes: graphemeLength, setBehavior: setBehaviorFields, readBehavior: readBehaviorFields });
state.companionEditor?.load(initialProfile);

function setBehaviorFields(prefix, data, countKey) {
  const custom = data.mode === "custom";
  el(prefix + "behavior-default").checked = !custom;
  el(prefix + "behavior-custom").checked = custom;
  for (const [field, value] of [["max-speeches", data[countKey]], ["max-wait", data.max_wait_ms / 1000]]) {
    const input = el(prefix + field);
    input.value = String(value);
    input.dataset.custom = custom ? input.value : "";
    input.disabled = !custom;
  }
}
function syncBehaviorFields() {
  for (const [prefix, parent] of [["ai-global-", null], ["ai-", "ai-global-"], ["ai-zhajinhua-", "ai-global-"]]) {
    const custom = el(prefix + "behavior-custom").checked;
    for (const [field, fallback] of [["max-speeches", "6"], ["max-wait", "25"]]) {
      const input = el(prefix + field);
      if (!custom) {
        if (!input.disabled) input.dataset.custom = input.value;
        input.value = parent ? el(parent + field).value : fallback;
      } else if (input.disabled && input.dataset.custom) input.value = input.dataset.custom;
      input.disabled = !custom;
    }
    el(prefix + "custom-fields").dataset.enabled = String(custom);
  }
}
function renderStudioBudget() {
  if (!usagePanel?.studioBudget) return;
  for (const prefix of ["ai-global-", "ai-", "ai-zhajinhua-"]) {
    const hint = el(prefix + "budget-preview");
    if (hint) hint.textContent = usagePanel.studioBudget(Number(el(prefix + "max-speeches").value));
  }
}
function renderAiStudio() {
  const profile = state.aiStudio, game = profile.games.holdem;
  for (const key of ["name", "avatar", "persona"]) {
    el("ai-profile-" + key).value = profile.global[key];
    const inherited = game.identity[key] === null;
    el("ai-holdem-" + key).value = inherited ? "" : game.identity[key];
    el("ai-inherit-" + key).checked = inherited;
    el("ai-holdem-" + key).disabled = inherited;
  }
  setBehaviorFields("ai-global-", profile.global_behavior ?? initialProfile.global_behavior, "max_public_speeches_per_round");
  setBehaviorFields("ai-", game.behavior, "max_public_speeches_per_hand");
  state.companionEditor?.load(profile);
  state.studioModules = (profile.modules ?? []).map(item => ({ ...item, config: { ...item.config } }));
  renderStudioModules();
  refreshStudioDraft();
}
function renderStudioPreview() {
  const holdemName = el("ai-inherit-name").checked ? el("ai-profile-name").value : el("ai-holdem-name").value;
  const effective = {};
  for (const key of ["name", "avatar", "persona"]) {
    const inherited = el("ai-inherit-" + key).checked;
    const globalValue = el("ai-profile-" + key).value;
    const input = el("ai-holdem-" + key);
    input.placeholder = { name: "1–10 个字或表情", avatar: "跟随德扑昵称", persona: "留空使用中性语气" }[key];
    input.hidden = inherited;
    const inheritedValue = el("ai-effective-" + key);
    inheritedValue.hidden = !inherited;
    inheritedValue.textContent = globalValue || (key === "avatar" ? holdemName : key === "persona" ? "中性语气" : "尚未填写昵称");
    effective[key] = state.studioScope === "global" || inherited ? globalValue : input.value;
    el("ai-" + key + "-source").textContent = inherited ? "继承全局档案" :
      key === "avatar" ? "留空显示德扑昵称，也可填写最多 4 个字或表情。" : "仅德州扑克使用";
  }
  el("ai-preview-name").textContent = effective.name || "未填写昵称";
  const avatar = el("ai-preview-avatar");
  avatar.textContent = effective.avatar || effective.name || "…";
  avatar.dataset.wide = String(graphemeLength(avatar.textContent) > 2);
  for (const [scope, name, persona] of [
    ["global", el("ai-profile-name").value, el("ai-profile-persona").value],
    ["holdem", holdemName, el("ai-inherit-persona").checked ? el("ai-profile-persona").value : el("ai-holdem-persona").value],
  ]) {
    const length = graphemeLength(name);
    const nameOutput = el("ai-" + scope + "-name-count");
    nameOutput.textContent = length + "/10" + (length > 10 ? " · 请缩短昵称" : "");
    nameOutput.dataset.invalid = String(length > 10);
    el("ai-" + scope + "-persona-count").textContent = graphemeLength(persona) + "/500";
  }
  state.companionEditor?.render(state.studioScope);
}
function renderStudioModules() {
  if (draftJump && state.studioScope === "modules") {
    // 移除模块会重建列表，返回入口留在列表外，不能带到下一张模块卡。
    draftJump.control.removeAttribute("data-draft-target");
    draftJump.control = el("ai-modules-title");
    draftJump.control.closest(".section-heading-row").after(draftJump.bar);
  }
  moduleExchange?.render();
  const list = el("ai-module-list");
  list.textContent = "";
  el("ai-modules-empty").hidden = state.studioModules.length > 0;
  el("ai-module-add").disabled = state.studioModules.length >= profileRules.maxModules;
  for (const item of state.studioModules) {
    const card = el("ai-module-template").content.firstElementChild.cloneNode(true);
    const count = card.querySelector("[data-count]");
    count.textContent = graphemeLength(item.config.text) + "/500";
    for (const input of card.querySelectorAll("[data-field]")) {
      const key = input.dataset.field;
      if (key === "scope") {
        for (const game of profileRules.games) input.add(new Option("仅" + game.name, game.id));
      }
      if (key === "enabled") input.checked = item.enabled;
      else input.value = key === "text" ? item.config.text : item[key];
      function update() {
        if (key === "text") {
          item.config.text = input.value;
          count.textContent = graphemeLength(input.value) + "/500";
        } else item[key] = key === "enabled" ? input.checked : input.value;
      }
      input.addEventListener("input", update);
      input.addEventListener("change", update);
    }
    card.querySelector("[data-remove]").addEventListener("click", () => {
      state.studioModules = state.studioModules.filter(other => other.id !== item.id);
      state.studioEditRevision++;
      renderStudioModules(); refreshStudioDraft(); renderStudioVersions();
      el("ai-module-add").focus();
    });
    list.append(card);
  }
}
function refreshStudioDraft() {
  syncBehaviorFields();
  renderStudioPreview();
  const content = studioEditorContent();
  let problem = "";
  try { profileRules.validateProfileContent(content); }
  catch {
    problem = "请检查昵称（1–10 字素）、头像（最多 4 字素）、人格（最多 500 字素）、发言次数或等待时间。";
    if ([content.global.name, ...Object.values(content.games).map(game => game.identity.name)]
      .some(name => name !== null && (graphemeLength(name) > 10 || !name.trim()))) {
      problem = "昵称需要 1–10 个字素，一个组合表情算一个。请在对应身份配置里修改。";
    } else if (content.modules.some(item => !item.name.trim() || graphemeLength(item.name) > 24
      || graphemeLength(item.config.text) > 500 || (item.enabled && !item.config.text.trim()))) {
      problem = "模块名称需要 1–24 个字素，配置最多 500 字素。启用的模块需要填写配置内容。";
    }
  }
  state.studioInvalid = !!problem;
  renderStudioBudget();
  el("ai-draft-error").hidden = !problem;
  el("ai-draft-error").textContent = problem;
  for (const [id, name] of [["ai-profile-name", content.global.name], ["ai-holdem-name", content.games.holdem.identity.name]]) {
    el(id).setAttribute("aria-invalid", String(name !== null && (!name.trim() || graphemeLength(name) > 10)));
  }
}

// 二级标签只改变可见性，保留同一份表单和在途状态。
function wirePageTabs(items, selected, onSelect) {
  const select = (key, focus = false) => {
    for (const [value, tabId, panelId] of items) {
      const active = value === key;
      el(tabId).setAttribute("aria-selected", String(active));
      el(tabId).tabIndex = active ? 0 : -1;
      el(panelId).hidden = !active;
      if (active && focus) el(tabId).focus();
    }
    onSelect(key);
  };
  for (const [index, [key, tabId]] of items.entries()) {
    el(tabId).addEventListener("click", () => select(key));
    el(tabId).addEventListener("keydown", (event) => {
      const direction = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: items.length - 1 - index }[event.key];
      if (direction === undefined) return;
      event.preventDefault();
      select(items[(index + direction + items.length) % items.length][0], true);
    });
  }
  select(selected);
  return select;
}

// 跳转只保留表单位置。返回时按游戏和字段在最新对照中找回焦点。
function clearDraftJump() {
  if (!draftJump) return;
  draftJump.control.removeAttribute("data-draft-target");
  draftJump.bar.remove();
  draftJump = null;
}
function focusStudioItem(item) {
  item.focus({preventScroll:true});
  item.scrollIntoView({block:"center"});
}
function locateDraft(game, field, target, label) {
  const agent = agentUiView();
  if (state.workspace !== "studio" || !agent.approved || agent.busy || state.studioBusy || modelBindingBusy
      || !state.profileLoaded || studioBaselineStale(agent) || state.studioInvalid) return;
  const tab = el("ai-" + target.scope + "-tab");
  let control = el(target.control);
  if (target.index != null) {
    const card = control?.children[target.index];
    control = card?.querySelector('[data-field="' + target.part + '"]');
  }
  if (!control || !tab || tab.hidden || tab.disabled) return;
  const origin = state.studioScope;
  selectStudioTab(target.scope);
  if (control.disabled || control.closest("[hidden]")) {
    selectStudioTab(origin);
    return;
  }
  const bar = document.createElement("div");
  bar.className = "draft-location";
  const text = document.createElement("span");
  const name = profileRules.games.find(item => item.id === game).name;
  text.textContent = label === name ? name + " · 本游戏设置" : name + " · " + label + "设置";
  const back = document.createElement("button");
  back.type = "button";
  back.id = "studio-draft-return";
  back.className = "ghost";
  back.textContent = "返回保存前对照";
  back.setAttribute("aria-controls", "ai-archive");
  bar.append(text, back);
  const group = control.closest(".settings-fields, .inherit-field, .section-heading-row") ?? control;
  group.after(bar);
  control.setAttribute("data-draft-target", "");
  draftJump = {bar,control};
  back.addEventListener("click", () => {
    if (draftJump?.bar !== bar || state.workspace !== "studio") return;
    selectStudioTab(origin);
    const panel = el("studio-draft-impact");
    const link = panel.querySelector(`button[data-draft-game="${game}"][data-draft-field="${field}"]`);
    focusStudioItem(state.studioInvalid ? el("ai-draft-error")
      : panel.hidden ? el("ai-archive-title") : link ?? panel);
  });
  focusStudioItem(control);
}

function setStudioEditor(content) {
  studioResume?.clear();
  clearDraftJump();
  profileLab?.endTrial();
  state.aiStudio = content;
  renderAiStudio();
}
function readBehaviorFields(prefix, countKey) {
  const custom = el(prefix + "behavior-custom").checked;
  return { mode: custom ? "custom" : "default",
    [countKey]: custom ? Number(el(prefix + "max-speeches").value) : 6,
    max_wait_ms: custom ? Number(el(prefix + "max-wait").value) * 1000 : 25000 };
}
function studioEditorContent() {
  const keys = ["name", "avatar", "persona"];
  const base = { global: Object.fromEntries(keys.map(key => [key, el("ai-profile-" + key).value])),
    games: { holdem: { identity: Object.fromEntries(keys.map(key =>
      [key, el("ai-inherit-" + key).checked ? null : el("ai-holdem-" + key).value])),
      behavior: readBehaviorFields("ai-", "max_public_speeches_per_hand") } },
    global_behavior: readBehaviorFields("ai-global-", "max_public_speeches_per_round"),
    modules: state.studioModules.map(item => ({ ...item, config: { ...item.config } })) };
  return state.companionEditor?.content(base, !!(state.savedProfile?.content.companion || state.aiStudio?.companion)) ?? base;
}
function renderSeatImpact(agent, currentProfile, newer, basis) {
  const head = state.savedProfile;
  const stale = studioBaselineStale(agent);
  const impact = newer && !stale && !seatDeparture && agent.canRevokeSeat && profileLab?.compareSeat?.({
    binding: agentSeatBinding, revision: agent.seatProfileRevision, profile: head, basis,
    gameId: state.view?.room?.game_id, route: agent.companion?.host === "api" ? "api" : agent.gameSession?.state, cards: agent.companionCards === true,
  });
  const ready = !!impact && !impact.read;
  const changed = ready && impact.applied.length > 0;
  const ignored = ready && impact.ignored.length > 0;
  el("studio-impact").hidden = !ready;
  el("studio-impact-title").textContent = ready ? impact.title + (changed ? " · 换版影响" : " · 无需为此换版") : "";
  el("studio-impact-changes").textContent = ready ? changed ? impact.applied.join("\n")
    : "这桌可用的搭档设置相同。" : "";
  el("studio-impact-ignored").hidden = !ignored;
  el("studio-impact-ignored").textContent = ignored ? (agent.companion?.host === "api" ? "API 搭档不会收到改动的" : "桌面会话不会收到改动的") + impact.ignored.join("、") + "。" : "";
  const read = el("studio-impact-read");
  read.hidden = !impact?.read;
  read.disabled = read.hidden || state.studioBusy || agent.busy || modelBindingBusy;
  const returning = !currentProfile && el("model-reviewed").checked && state.sessionToken !== null
    && state.profileLoaded && head && agent.approved && !agent.seatSlotOccupied;
  el("studio-reconnect").hidden = !newer && !returning;
  el("studio-seat-link").textContent = returning ? "返回本席连接" : "查看本席连接";
  el("studio-seat-link").disabled = !!(state.studioBusy || agent.busy || modelBindingBusy);
  el("studio-reconnect-hint").textContent = stale
    ? currentProfile ? `本席仍用${currentProfile}。` : ""
    : returning ? `可返回设置，确认是否接入第 ${head.revision} 版。`
    : newer
    ? `本席仍用${currentProfile}。本页保存版为第 ${head.revision} 版。`
      + (ready && !changed ? "当前连接可以保留。"
        : impact?.read ? "可读取本席使用的旧版来对比，不影响草稿。"
        : "想换版时，可在两手之间撤销本席连接，再手动接入。")
    : "";
}

function renderReviewedOption(agent, currentProfile) {
  const option = el("model-reviewed");
  const head = state.profileLoaded && state.savedProfile;
  const visible = !!head && state.sessionToken !== null;
  if (!visible && option.checked) {
    option.checked = false;
    el("model-consent").checked = false;
  }
  el("model-reviewed-option").hidden = !visible;
  option.disabled = !visible || modelBindingBusy || state.studioBusy || agent.busy || !agent.approved;
  el("model-reviewed-label").textContent = visible ? `只接入第 ${head.revision} 版，版本有变化就停止。` : "";
  const stale = head && studioBaselineStale(agent);
  const back = el("model-review-back");
  back.hidden = !(visible && stale && option.checked);
  back.disabled = option.disabled;
  const error = el("model-connection-error");
  if (back.hidden && error.textContent === MESSAGES.model_review_changed) clearError(error);
  const choice = option.checked ? "接入前将核对版本。" : "接入时使用最新保存版。";
  el("model-profile-version").textContent = head
    ? (currentProfile ? "本席正在使用" + currentProfile + "。" : "")
      + (stale ? "本机档案有变动。" : `本页已查看第 ${head.revision} 版。`)
      + choice + "不会采用未保存的编辑。"
    : "接入时使用本机最新档案。没有档案时使用默认配置。高级文件下载不附人格。";
}

// 只拿本页读取的版本做预览。入桌等操作可能已经从同一助手读到更新的磁盘版本。
function studioBaselineStale(agent) {
  return state.profileLoaded && (!!state.studioConflict || !!state.studioUnconfirmed ||
    (agent.profileRevision != null && agent.profileRevision !== (state.savedProfile?.revision ?? 0)));
}

function renderStudioVersions(agent = agentUiView(), basis = null) {
  renderProposal(agent);
  agent = agentUiView(agent);
  if (!agent.approved && agent.canDisconnect === false && (state.profileLoaded || inspectedVersion)) {
    state.savedProfile = null;
    state.profileLoaded = false;
    studioResume?.clear();
    inspectedVersion = null;
    profileLab?.clear();
    el("ai-studio-status").textContent = "设备授权已结束。已保留本页编辑区，重新连接后请先读取档案。";
  }
  const capabilities = play?.capabilities(agent) ?? "";
  el("studio-capabilities").textContent = capabilities;
  el("agent-capabilities").textContent = capabilities;
  const versions = state.savedProfile?.revision ?? 0;
  const capacity = el("studio-capacity");
  capacity.hidden = !state.profileLoaded;
  capacity.textContent = "当前 " + state.studioModules.length + " / " + profileRules.maxModules
    + " 个模块，已用 " + versions + " / 64 个档案版本。恢复也会新增版本，档案总容量上限 1 MiB。"
    + (versions >= 64 ? " 版本已满，仍可单独导出模块。" : "");
  el("ai-saved-version").textContent = state.profileLoaded
    ? state.savedProfile ? `本机已保存：第 ${state.savedProfile.revision} 版（本页上次读取/保存）` : "本机尚无档案"
    : "尚未读取本机档案";
  const ownDriver = agent.approved && !agent.busy && agent.driverReady;
  const adopted = ownDriver ? agent.seatProfileRevision : null;
  const defaultSeat = ownDriver && agent.canRevokeSeat && agentSeatBinding?.profileRevision === null && adopted === null;
  const currentProfile = defaultSeat ? "默认搭档" : adopted ? `第 ${adopted} 版` : "";
  const newer = currentProfile && state.profileLoaded && state.savedProfile?.revision > (adopted ?? 0);
  renderSeatImpact(agent, currentProfile, newer, basis ?? inspectedVersion);
  el("studio-versions").hidden = !state.profileLoaded && !currentProfile;
  el("ai-saved-version").hidden = !state.profileLoaded;
  el("ai-adopted-version").hidden = !currentProfile;
  el("ai-adopted-version").textContent = currentProfile ? "本席采用：" + currentProfile : "本席采用版本：尚未确认";
  renderReviewedOption(agent, currentProfile);
  const busy = state.studioBusy || agent.busy || modelBindingBusy;
  for (const id of ["ai-profile-read", "ai-profile-save", "ai-profile-restore", "ai-profile-import"]) el(id).disabled = busy;
  const draft = studioEditorContent();
  const stale = studioBaselineStale(agent);
  const hint = el("ai-tool-scope-hint");
  const message = state.companionEditor && globalThis.TokenGoldStudioCompanion?.scopeHint?.(draft, profileRules) || "";
  hint.hidden = !message;
  if (hint.textContent !== message) hint.textContent = message;
  const alert = el("studio-draft-stale");
  alert.hidden = !stale || busy || !agent.approved;
  const warning = alert.hidden ? "" : state.studioUnconfirmed
    ? "上次写入结果未确认。请重新读取本机档案核对，未保存的编辑会保留。"
    : "档案版本已变化。请重新读取本机档案，未保存的编辑会保留。";
  if (alert.textContent !== warning) alert.textContent = warning;
  el("ai-profile-save").disabled ||= !agent.approved || !state.profileLoaded || stale || state.studioInvalid || versions >= 64;
  const needUpdate = !!(state.savedProfile?.content.companion || draft.companion)
    && (!state.companionEditor || (agent.approved && !agent.companionCards));
  if (!state.profileLoaded || (!agent.approved && !agent.busy) || state.studioBusy || stale || needUpdate) clearDraftJump();
  if (state.studioBusy || stale || needUpdate) studioResume?.clear();
  if (needUpdate) {
    el("ai-profile-save").disabled = true;
    el("studio-capabilities").textContent = "这些设置需要新版工作室和本机助手。请更新后再保存，原档案保持不变。";
  }
  el("ai-profile-restore").disabled ||= !agent.approved || stale || !state.savedProfile || versions >= 64;
  el("ai-profile-form").setAttribute("aria-busy", String(busy));
  if (profileLab) {
    const authorized = agent.approved || (agent.canDisconnect && agent.busy);
    if (!authorized && inspectedVersion) {
      inspectedVersion = null;
      profileLab.clear();
    }
    const head = authorized && state.profileLoaded ? state.savedProfile : null;
    profileLab.render({
      profile: head, versions: head ? (inspectedVersion ? [head, inspectedVersion] : [head]) : [],
      draft: state.studioInvalid ? null : draft, busy,
      compareDraft: agent.approved === true && state.profileLoaded && !stale && !needUpdate,
      desktop: agent.companion?.host === "api" ? "api" : (agent.gameSession?.state === "desktop_game" && agent.companionCards ? "cards-v1" : agent.gameSession?.state),
    });
  }
}

function useVersionDraft(profile) {
  const agent = agentUiView();
  if (state.studioBusy || modelBindingBusy || agent.busy || !agent.approved || !state.profileLoaded
      || profile.profile_id !== state.savedProfile?.profile_id
      || ![state.savedProfile.revision, inspectedVersion?.revision].includes(profile.revision)) return false;
  state.studioEditRevision++;
  setStudioEditor(profile.content);
  renderStudioVersions();
  el("ai-studio-status").textContent = "第 " + profile.revision + " 版已载入编辑区，尚未保存。当前席位保持原样。";
  return true;
}

async function askLocalChoice(info, valid) {
  if (!play?.localPrompt) return Promise.resolve(false);
  const session = state.sessionToken, seat = state.seatId, connection = state.connectionId, space = state.workspace;
  state.localChoice ??= play.localPrompt(el, () => {
    selectWorkspace("game");
    focusTableActions();
  });
  const read = () => {
    const same = session === state.sessionToken && seat === state.seatId && connection === state.connectionId;
    const okay = same && space === state.workspace && !seatDeparture && valid();
    const view = state.view;
    if (!same || !session || !view) return {valid:okay};
    if (state.disconnected || state.pollingStopped || el("conn-state").dataset.state !== "connected") {
      return {valid:okay, turn:"牌桌正在重新同步"};
    }
    if (!view.action_panel?.is_actor || view.hand?.status !== "active" || handSubmission?.sent) return {valid:okay};
    const ms = remainingActionMs(view);
    if (ms === 0) return {valid:okay, turn:"等待牌桌确认"};
    return {valid:okay, canReturn:true, turn:ms === null ? "轮到你" : "轮到你 · 还剩 " + Math.ceil(ms / 1000) + " 秒"};
  };
  return await state.localChoice.ask(info, read) && read().valid;
}

async function runStudioAction(action, revision) {
  if (seatDeparture || state.studioBusy || modelBindingBusy || agentUiView().busy) return;
  const epoch = agentUiEpoch;
  const binding = agentSeatBinding;
  const writing = action === "save" || action === "restore";
  if (writing && studioBaselineStale(agentUiView())) return;
  let writePending = false;
  let basis = null;
  const editRevision = state.studioEditRevision;
  const dirty = editRevision !== state.studioCleanRevision;
  const keepDraft = action === "read" && dirty;
  const restoreRevision = action === "restore" ? Number(el("ai-restore-revision").value) : null;
  const atClick = state.savedProfile;
  const currentProfile = () => !seatDeparture && epoch === agentUiEpoch && binding === agentSeatBinding &&
    state.savedProfile === atClick && editRevision === state.studioEditRevision;
  if (action === "restore") {
    const unchanged = () => currentProfile() && !state.studioBusy && !modelBindingBusy && !agentUiView().busy &&
      !studioBaselineStale(agentUiView()) && restoreRevision === Number(el("ai-restore-revision").value);
    if (!await askLocalChoice({ heading:"恢复第 " + restoreRevision + " 版？", action:"另存为最新版",
      detail:"会将这个版本另存为最新版并替换编辑区" + (dirty ? "，未保存的改动会丢失" : "") +
        "。已连接的本席配置保持不变。" }, unchanged) || !unchanged()) return;
  }
  const contentAtClick = action === "save" ? studioEditorContent() : null;
  if (action === "save" && (contentAtClick.companion || state.savedProfile?.content.companion)
    && (!state.companionEditor || !agentUiView().companionCards)) {
    el("ai-studio-status").textContent = "请更新本机助手并重新连接后，再保存这些设置。";
    return;
  }
  state.studioBusy = true;
  renderStudioVersions();
  try {
    const studio = await import("/ai-studio.mjs");
    if (epoch !== agentUiEpoch) return;
    if (action === "import") {
      const raw = localStorage.getItem(AI_STUDIO_STORAGE_KEY);
      if (raw === null) throw new Error("studio_legacy_missing");
      const imported = studio.importLegacyDraft(JSON.parse(raw));
      if (editRevision !== state.studioEditRevision) throw new Error("studio_edits_changed");
      if (dirty) {
        const unchanged = () => currentProfile() && localStorage.getItem(AI_STUDIO_STORAGE_KEY) === raw;
        if (!await askLocalChoice({ heading:"导入旧草稿？", action:"替换草稿", danger:true,
          detail:"将替换未保存的编辑内容。原草稿仍在本机，导入后需另行保存档案。" }, unchanged) || !unchanged()) return;
      }
      state.studioEditRevision++;
      setStudioEditor(imported);
      el("ai-studio-status").textContent = "旧草稿已原样导入编辑区；未保存到 Agent，也未删除旧草稿。请检查范围后显式保存。";
      return;
    }
    const local = agentConnection ?? await loadAgentConnection();
    if (epoch !== agentUiEpoch) return;
    if (!local.snapshot().approved) throw new Error("studio_approval_required");
    const expectedRevision = state.savedProfile?.revision ?? 0;
    if (action !== "read" && !state.profileLoaded) throw new Error("studio_read_required");
    if (action === "inspect" || action === "impact") {
      const head = state.savedProfile;
      if (!head) throw new Error("studio_read_required");
      if (action === "impact" && (binding !== agentSeatBinding || !agentUiView().driverReady
        || binding?.profileId !== head.profile_id || binding.profileRevision !== revision)) return;
      const previous = await local.readProfileRevision(revision, { profileId: head.profile_id, expectedRevision });
      if (epoch !== agentUiEpoch || local !== agentConnection || state.savedProfile !== head || !local.snapshot().approved) return;
      if (action === "impact") {
        if (binding !== agentSeatBinding || !agentUiView().driverReady) return;
        basis = previous;
      } else inspectedVersion = previous;
      el("ai-studio-status").textContent = "已读取第 " + revision + " 版用于对比。编辑区和当前席位未改变。";
      return;
    }
    if (writing && studioBaselineStale(local.snapshot())) return;
    const validated = action === "save" ? studio.validateProfileContent(contentAtClick) : null;
    writePending = writing;
    const profile = action === "read" ? await local.readProfile()
      : action === "save" ? await local.saveProfile(validated, { expectedRevision })
        : await local.restoreProfile(restoreRevision, { expectedRevision });
    if (epoch !== agentUiEpoch || local !== agentConnection) return;
    basis = state.savedProfile?.revision === binding?.profileRevision ? state.savedProfile : inspectedVersion;
    inspectedVersion = null;
    profileLab?.endTrial();
    patternUndo = null;
    if (el("model-reviewed").checked) el("model-consent").checked = false;
    writePending = false;
    state.studioUnconfirmed = false;
    state.savedProfile = profile;
    state.studioConflict = false;
    playerPanel?.savedModules(profile?.content?.modules ?? []);
    state.profileLoaded = true;
    const editedWhileWaiting = editRevision !== state.studioEditRevision;
    if (profile && !editedWhileWaiting && !keepDraft) {
      setStudioEditor(profile.content);
      state.studioCleanRevision = editRevision;
    }
    el("ai-studio-status").textContent = profile
      ? `本机第 ${profile.revision} 版已${action === "read" ? "读取" : "保存"}。当前连接不变。`
      : "本机没有档案。编辑区已保留，可显式保存第一版。";
    if (profile && keepDraft) el("ai-studio-status").textContent = "已读取第 " + profile.revision + " 版，保留当前草稿。可在版本对比中载入已保存的内容。";
    if (profile?.schema === "tokengold.ai.profile.v1" && [profile.content.global.name, profile.content.games.holdem.identity.name]
      .some(name => name && graphemeLength(name) > 10)) el("ai-studio-status").textContent += " 旧版昵称完整保留；上桌显示前 10 个字素，编辑保存时请缩短。";
    if (editedWhileWaiting) el("ai-studio-status").textContent += " 等待期间的新编辑已保留，尚未保存。";
  } catch (error) {
    if (epoch !== agentUiEpoch) return;
    const code = error?.code ?? error?.message;
    if (["agent_profile_conflict", "agent_profile_invalid", "agent_profile_capacity"].includes(code)) writePending = false;
    if (code === "agent_profile_conflict") state.studioConflict = true;
    el("ai-studio-status").textContent = {
      studio_legacy_missing: "没有旧浏览器草稿。编辑内容未改变。",
      studio_approval_required: "要读取或保存搭档，请先到设置点「连接我的 AI」。",
      studio_read_required: "请先显式读取本机档案，确认当前保存版本。",
      studio_edits_changed: "等待期间编辑已变化，未导入旧草稿；新编辑已保留。需要时再次明确导入。",
      agent_profile_invalid: "内容无效，未改动或截断编辑区。请检查昵称、头像、人格、模块内容和发言上限。",
      agent_profile_conflict: state.profileLoaded ? "" : "版本冲突。请重新读取本机档案。",
      agent_profile_capacity: "本机版本/容量已满，未保存、未删除历史；编辑内容已保留。",
      agent_cancelled: "操作已停止，迟到响应不会替换编辑内容；保存结果请显式重新读取确认。",
    }[code] ?? "本机档案操作未完成，编辑内容已保留。请检查授权/存储或输入，必要时重新读取确认；不会自动重试保存。";
  } finally {
    // 取消等待也可能发生在本机已经写入之后。没有可靠回执时只允许主动重读，绝不重发。
    if (writePending && state.profileLoaded && state.savedProfile === atClick) state.studioUnconfirmed = true;
    state.studioBusy = false;
    renderStudioVersions(agentUiView(), binding === agentSeatBinding ? basis : null);
  }
}

function initializeLocalPreferences() {
  state.appearance = normalizeAppearance(readLocalPreference(APPEARANCE_STORAGE_KEY));
  applyAppearance();
  const align = readLocalPreference(BUBBLE_ALIGN_KEY) === "right" ? "right" : "left";
  document.documentElement.dataset.bubbleAlign = align;
  el("ai-bubble-align").value = align;
  renderAiStudio();
  renderStudioVersions();
}

for (const id of ["appearance-theme", "appearance-font-size"]) {
  el(id).addEventListener("change", () => {
    state.appearance = normalizeAppearance({
      theme: el("appearance-theme").value,
      fontSize: el("appearance-font-size").value,
    });
    const persisted = writeLocalPreference(APPEARANCE_STORAGE_KEY, state.appearance);
    applyAppearance({ announce: true, persisted });
  });
}

el("ai-module-add").addEventListener("click", () => {
  if (state.studioModules.length >= profileRules.maxModules) return;
  state.studioModules.push({ id: crypto.randomUUID(), kind: "skill_prompt", name: "", scope: "global", enabled: true, config: { text: "" } });
  state.studioEditRevision++;
  renderStudioModules(); refreshStudioDraft(); renderStudioVersions();
  el("ai-module-list").lastElementChild.querySelector('[data-field="name"]').focus();
});
el("ai-bubble-align").addEventListener("change", () => {
  const value = el("ai-bubble-align").value === "right" ? "right" : "left";
  document.documentElement.dataset.bubbleAlign = value;
  writeLocalPreference(BUBBLE_ALIGN_KEY, value);
});

const systemThemeQuery = globalThis.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
systemThemeQuery?.addEventListener?.("change", () => {
  if (state.appearance.theme === "system") applyAppearance();
});

el("ai-profile-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void runStudioAction("save");
});
for (const eventName of ["input", "change"]) el("ai-profile-form").addEventListener(eventName, event => {
  if (event?.target?.tagName === "SELECT") profileLab?.trialEdit(event.target.id, event.target.value);
  state.studioEditRevision += 1;
  refreshStudioDraft();
  renderStudioVersions();
});
for (const action of ["read", "restore", "import"]) {
  el(`ai-profile-${action}`).addEventListener("click", () => { void runStudioAction(action); });
}
for (const key of ["name", "avatar", "persona"]) el(`ai-inherit-${key}`).addEventListener("change", () => {
  el(`ai-holdem-${key}`).disabled = el(`ai-inherit-${key}`).checked;
});

// ---- 与协调器通信 ----

async function post(route, body, { signal, inviteSite } = {}) {
  const response = await fetch(route, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json", ...(inviteSite ? { "x-tokengold-invitation-site": inviteSite } : {}) },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`协调器返回了非 JSON 响应（HTTP ${response.status}）`);
  }
  if (payload === null) throw new Error("empty_response");
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.code ?? `http_${response.status}`);
    error.code = payload.code ?? `http_${response.status}`;
    error.status = response.status;
    error.details = payload.details ?? null;
    throw error;
  }
  return payload;
}

// 动作一律经 /api/action。协调器按白名单把关，并注入席位句柄——页面既不知道
// 自己的凭据，也无法替别席行动。
function act(command, params = {}, options) {
  if (seatDeparture && command !== "seat.leave") return Promise.reject(new Error("seat_departure_pending"));
  if (command === "seat.leave" || (command === "ai.set_mode" && params.mode === "OFF")) cancelAutomaticSeat();
  const guarded = command === "ai.set_mode" || command === "seat.leave";
  const ticket = guarded ? pauseWakeControls(command === "seat.leave" ? "正在离桌" : "正在更改本席 AI 状态") : null;
  const result = post("/api/action", { session_token: state.sessionToken, command, params }, options);
  return guarded ? result.finally(() => resumeWakeControls(ticket)) : result;
}

// 错误码到人话。看不懂的码原样显示：编一句更顺的话会把真实原因藏起来。
const MESSAGES = {
  empty_response: "没有收到有效回复，请先核对当前状态。",
  invalid_table_view: "这次牌桌信息不完整，正在重新同步。",
  chat_snapshot_missing: "这次对话记录不完整，正在重新同步。",
  chat_snapshot_changed: "对话记录已变化，正在重新同步。",
  wallet_insufficient: "测试筹码不足以买入。离桌后可到个人面板补足。",
  entry_key_expired: "这次入桌请求已结束。请返回入口重新确认买入。",
  wallet_relief_unavailable: "补足资格已变化，请刷新个人面板。",
  settlement_invalid: "本手账目不一致，已暂停结算。",
  wallet_store_busy: "已有一个牌桌服务正在使用这份钱包，请打开那个服务的牌桌地址。",
  player_identity_invalid: "昵称需要 1–10 个字素，文字头像最多 4 个字素。请去掉换行或控制字符。",
  player_key_required: "无法识别这个浏览器的玩家身份。请在原来的浏览器资料中打开个人面板。",
  player_storage_unavailable: "无法保存玩家身份。请在允许本站使用浏览器存储的窗口打开。",
  player_library_requires_connection: "请先在设置中授权本机助手，再读取技能库。",
  room_wallet_mismatch: "这张桌使用旧版独立筹码。请使用同一版本另建私人房。",
  room_already_exists: "当前权威实例只提供一张桌。请用这张桌的邀请码加入。",
  unknown_game: "当前服务没有注册这款游戏，请重新选择游戏。",
  room_scope_required: "请从对应的私人牌桌重新进入。",
  room_scope_mismatch: "此席位属于另一张牌桌，请回到原房间。",
  player_binding_not_released: "你还有一个席位。请回到原牌桌，离桌结算后再入座。",
  invite_rejected: "邀请码无效，请向房主确认当前房间的邀请码。",
  seat_departure_pending: "正在收尾并离桌，请等待本次操作完成。",
  invite_code_unknown: "邀请码不对，或这一桌已经关了。",
  room_full: "座位满了。",
  public_scope_not_confirmed: "要先确认公开范围才能继续。",
  seat_not_connected: "这一席当前不在线。",
  test_chip_refill_during_hand: "只能在一手结束后补充测试筹码。",
  test_chip_refill_stale: "牌桌已换手，请核对当前手和钱包余额后再买入。",
  test_chip_refill_not_available: "当前座位不需要补充测试筹码。",
  test_chip_refill_required: "筹码已用完，请先补充测试筹码再准备。",
  seat_participation_changed: "牌局或座位已变化，本次操作未生效。请核对后再决定。",
  not_your_turn: "还没轮到你。",
  stale_revision: "牌桌刚刚变了，已经刷新，请再看一眼。",
  hand_not_found: "这一手已经结束了。",
  message_too_long: "超过 140 个字了。",
  rate_limited: "说得太快了，等一下再说。",
  player_hand_quota_exhausted: "这一手你的发言次数用完了。",
  seat_ai_off: "你的座位 AI 现在是关闭状态。",
  web_session_unknown: "此页面无法恢复原牌桌会话。请先核对钱包和在桌筹码，避免重复买入。",
  seat_released: "原座位已释放。请先核对钱包余额和在桌筹码。",
  seat_leaving: "正在离桌，已停止本席操作和 AI 发言。请等结算后到个人面板核对筹码。",
  seat_credential_revoked: "这个座位已经不在你名下了（已离桌，或掉线超过保留时间被释放）。",
  seat_not_found: "这个座位已经不存在了。",
  connection_unconfirmed: "暂时没收到入座确认。请在本页恢复原座，避免重复买入。",
  connection_superseded: "座位已有更新的连接。请在最新页面确认座位。",
  room_not_found: "这张私人牌桌已关闭。请回到入口，向房主确认新的邀请。",
  reveal_not_allowed: "当前席位不能亮出这手牌。",
  not_players_turn: "当前没有轮到你的席位行动。",
  core_unreachable: "连不上权威内核。它可能没在跑。",
  credential_leak: "协调器检测到凭据可能外泄，已经拦下这次响应。这是本机缺陷，请报告。",
  local_bridge_auth_unresolved: "本机桥接认证尚未设计完成，拒绝对外监听。",
  action_not_permitted: "这个操作不允许从浏览器发起。",
  model_command_route_disabled: "这个入口未开启 AI 绑定。好友包请从 00-START-HERE.txt 查看开桌步骤，源码版请使用 npm run beta 启动。",
  model_binding_changed: "本席 AI 权限已变化，这次旧请求已失效。请刷新后重试。",
  model_review_changed: "本机档案有变化，已停止接入。请重新核对或取消版本限制。",
  model_binding_request_conflict: "这次下载请求已过期。请刷新页面，重新确认并下载。",
  model_binding_history_full: "本会话的连接换发次数已用完；可继续手动打牌，结束本次参与后重新入座再连接 AI。",
  model_connection_invalid: "连接响应无效，未交付或下载。请先撤销可能已签发的本席连接。",
  model_configuration_invalid: "牌桌配置回执不匹配，未绑定本机档案。请刷新后明确重试。",
  model_local_revoke_required: "本机已有本席任务。请先点击撤销 AI 连接，等待本机清理确认后再重新连接。",
  model_local_cleanup_unconfirmed: "远端授权已撤销，但本机清理仍未确认。请在上方断开本网页授权，取得清理确认后再重新接入或手动下载。",
  model_binding_revoke_required: "本席已有绑定或绑定结果待确认。请先撤销 AI 连接，再本人重新连接。",
  model_seat_unavailable: "请先加入本席、确认公开范围并勾选本人同意。",
  model_device_not_ready: "请先在上方批准本机来源并连接我的 AI；无需先测试 AI 响应。",
  model_agent_activation_failed: "本席接入失败或尚未确认；没有下载文件或自动重试。表端绑定可能仍有效，请先撤销 AI 连接。",
  model_recovery_failed: "原本席 AI 的恢复未确认，没有重建任务或重试。请检查本机状态；清理未知时需显式断开来源。",
  agent_recovery_unsupported: "本机助手尚不支持恢复本席，请更新 TokenGold；原任务未重建。",
  agent_cleanup_failed: "本机任务清理未确认，不能重新连接。请检查本机状态并再次撤销。",
  agent_activation_rejected: "本席本机任务已变化，请先重新检查连接状态。",
  seat_ai_configuration_busy: "本席 AI 回合仍在处理，暂不能改配置。请完成后明确重试。",
  seat_ai_configuration_conflict: "席位配置版本已变化。请刷新牌桌后再连接。",
  secure_random_unavailable: "浏览器不支持安全随机数，无法建立 AI 连接。请使用本机回环地址打开。",
};

function explain(error) {
  const code = error?.code ?? error?.message ?? "unknown_error";
  return MESSAGES[code] ?? `操作失败：${code}`;
}

function showError(node, error) {
  node.textContent = explain(error);
  node.hidden = false;
}

function clearError(node) {
  node.textContent = "";
  node.hidden = true;
}

// DOMException.code 是数字。入座时要按请求阶段说明下一步，不能把超时当成确定拒绝。
function entryConnectionIssue(error) {
  if (error?.name === "TimeoutError" || error?.status === 408) return "请求超时";
  if (error?.status === 429) return "请求过于频繁，请稍后再试";
  if (error?.name === "AbortError" || error?.name === "NetworkError" ||
      (error?.name === "TypeError" && /fetch|network|load failed/i.test(error.message))) {
    return "连接中断，请检查网络";
  }
  if (error?.status >= 500 || error?.message?.startsWith("协调器返回了非 JSON 响应")) return "牌桌服务暂时没有正常响应";
  return "";
}

// ---- 入口 ----

// 入口键。一次入口意图一个键，重试沿用同一个。
//
// 它换得回一个会话令牌，所以按凭据对待：不进 URL、不进 sessionStorage、不显示在页面上。
// randomUUID 在非安全上下文里可能没有，退回一个够长的随机串——协调器只要求长度下界。
function newBrowserKey(prefix) {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return prefix + globalThis.crypto.randomUUID();
  }
  // 退路刻意也够长（32 字符 + 前缀）。Math.random 不是密码学随机源，但这条分支只在
  // 非安全上下文里成立，而那种环境下 loopback 页面本身就已经不是可信通道了。
  let out = prefix;
  for (let i = 0; i < 32; i += 1) out += Math.floor(Math.random() * 36).toString(36);
  return out;
}

// 填完表先弹确认，什么都不建。
//
// 改这个顺序之前：提交表单 -> POST create/join -> 座位建好、凭据发出、公开时间线里
// 落下 SEAT_BOUND -> 然后才弹对话框；点「先不加入」走一次 seat.leave 把刚占的座还掉。
// 玩家在读到那段说明之前，绑定已经完成了。合同要的是反过来：确认在绑定之前。
function presentPreview(pending, status, title, seats, progress, rules = "", issue = "") {
  if (pending !== state.pendingEntry) return;
  pending.status = status;
  pending.previewIssue = issue;
  el("scope-preview").hidden = false;
  el("scope-preview").dataset.state = status;
  el("scope-game").textContent = title;
  el("scope-occupancy").textContent = seats;
  el("scope-progress").textContent = progress;
  el("scope-rules").open = false;
  el("scope-rules").hidden = !rules;
  el("scope-rules-text").textContent = rules;
  el("scope-retry").hidden = status !== "error";
  renderBuyInNotice();
}

async function verifyDestination(pending, signal) {
  if (!pending.inviteSite) return true;
  return globalThis.TokenGoldInvitations?.matches(pending.inviteSite, signal) ?? false;
}

function changedDestination(pending) {
  presentPreview(pending, "error", "开桌服务已变化", "",
    "服务编号与邀请不同。请刷新后核对房主网址和最新邀请，尚未入座或扣款。", "", "site");
}

async function inspectEntry(pending) {
  if (pending !== state.pendingEntry || entryInFlight) return;
  clearError(el("scope-error"));
  pending.controller?.abort();
  const controller = new AbortController();
  pending.controller = controller;
  const current = () => pending === state.pendingEntry && pending.controller === controller;
  const timer = setTimeout(() => controller.abort(), 10_000);
  presentPreview(pending, "waiting", "正在核对牌桌…", "", "尚未占座，也没有扣除筹码。");
  try {
    if (pending.kind === "create") {
      const game = gameCatalog.find(g => g.id === pending.body.game_id);
      presentPreview(pending, "ready", game.name, pending.body.max_seats + " 人桌",
        "建桌后分享邀请。至少 2 人准备即可开局。", roomTools.roomRules(game, pending.body.max_seats));
      return;
    }
    if (pending.inviteSite) {
      const matched = await verifyDestination(pending, controller.signal);
      if (!current() || controller.signal.aborted) throw new Error("room_preview_unavailable");
      if (!matched) return changedDestination(pending);
    }
    const reply = await post("/api/room/preview", { invite_code: pending.body.invite_code },
      { signal: controller.signal, inviteSite: pending.inviteSite });
    if (!current()) return;
    const info = roomTools.previewInfo(reply.preview, globalThis.TokenGoldGames);
    if (!info && typeof reply.preview?.game_id === "string" && typeof reply.preview.rules_version === "string" &&
        !globalThis.TokenGoldGames?.some(g => g.id === reply.preview.game_id && g.rules_version === reply.preview.rules_version)) {
      presentPreview(pending, "error", "游戏或桌规版本不匹配", "",
        "请刷新页面后重新核对。若仍不匹配，请向房主确认使用同一版本。尚未占座或扣除筹码。", "", "version");
      return;
    }
    if (!info || controller.signal.aborted) throw new Error("room_preview_unavailable");
    pending.amount = info.amount;
    pending.previewGame = info.game.id;
    presentPreview(pending, info.full ? "error" : "ready", info.game.name,
      "已入座 " + info.occupied + " / " + info.max + " · 买入 " + info.amount + " 测试筹码",
      info.full ? "本桌已满，等有空位后再核对。"
        : info.active ? "正在对局。入座后可旁观，最早从下一手开始。"
          : "正在等玩家准备。确认入座时以实际空位为准。", roomTools.roomRules(info.game, info.max), info.full ? "full" : "");
  } catch (error) {
    if (!current()) return;
    if (error?.code === "invite_site_changed") return changedDestination(pending);
    const issue = controller.signal.aborted ? "核对牌桌超时" : entryConnectionIssue(error);
    presentPreview(pending, "error", "未能核对牌桌", "", error?.code === "invite_rejected"
      ? "邀请已失效或填写有误。请返回检查邀请码。"
      : (issue || "暂时无法取得本桌资料") + "。可重新核对牌桌，尚未占座或扣除筹码。", "", error?.code === "invite_rejected" ? "invalid" : "");
  } finally {
    clearTimeout(timer);
    if (current()) pending.controller = null;
  }
}

function setEntryDecision(seated) {
  const note = el("scope-note");
  const message = seated ? "你已在这张桌上，确认不会再次买入。如不继续，请离桌。"
    : "确认之后才落座。不确认可以直接离开，不会占用座位。";
  if (seated && note.textContent === message) return;
  note.textContent = message;
  el("scope-decline").textContent = seated ? "离开牌桌" : "先不加入";
  el("scope-accept").textContent = seated ? "确认公开范围" : "我已了解，确认落座";
}

function resetEntryPreview() {
  state.pendingEntry?.controller?.abort();
  state.pendingEntry = null;
  el("scope-without-ai").checked = false;
  el("scope-ai-option").hidden = true;
  el("scope-setup").hidden = true;
  setEntryDecision(false);
  el("scope-preview").hidden = true;
  el("scope-accept").disabled = entryInFlight;
  el("scope-buyin").hidden = true;
}

el("scope-retry").addEventListener("click", () => {
  if (state.pendingEntry?.status === "error") void inspectEntry(state.pendingEntry);
});

function renderReceipt() {
  const pending = !state.sessionToken && !state.pendingEntry && !!entryReceipt?.read();
  el("entry-view").dataset.recovery = String(pending);
  el("entry-receipt").hidden = !pending;
  el("receipt-find").disabled = lookupInFlight;
  el("receipt-dismiss").disabled = lookupInFlight;
  return pending;
}

el("receipt-find").addEventListener("click", async () => {
  if (lookupInFlight || state.pendingEntry || state.sessionToken) return;
  if (!renderReceipt()) {
    el("entry-error").textContent = "查找已过期。请检查钱包余额，等待座位释放后再入桌。";
    el("entry-error").hidden = false;
    return;
  }
  const ref = entryReceipt.read();
  lookupInFlight = true;
  renderReceipt();
  const status = el("receipt-status");
  status.textContent = "正在查询原座位…";
  try {
    const panel = await loadPlayerPanel();
    const token = await panel.lookupEntry(ref);
    if (state.sessionToken || state.pendingEntry) return;
    if (entryReceipt.read() !== ref) {
      el("entry-error").textContent = "原座位查找已过期，请检查钱包余额。";
      el("entry-error").hidden = false;
      return;
    }
    if (!token) {
      status.textContent = "还没查到入座记录。可稍后再查，或放弃查找，等待保留座位释放后再加入。";
      return;
    }
    rememberSession(token);
    entryReceipt.clear();
    clearError(el("entry-error"));
    void resumeIfPossible(token);
  } catch {
    status.textContent = "暂时无法查询。网络恢复后可再试，不会自动提交入座。";
  } finally {
    lookupInFlight = false;
    renderReceipt();
  }
});
el("receipt-dismiss").addEventListener("click", () => {
  if (lookupInFlight) return;
  entryReceipt?.clear();
  renderReceipt();
  const notice = el("entry-error");
  notice.textContent = "已停止查找。如果上次已入座，保留时间结束并结算后，桌上筹码会退回钱包。";
  notice.hidden = false;
});

function stageEntry(kind, body, inviteSite) {
  if (entryInFlight || state.pendingEntry || state.sessionToken) return;
  if (lookupInFlight || renderReceipt()) {
    el("receipt-find").focus();
    el("entry-receipt").scrollIntoView?.({ block: "nearest" });
    return;
  }
  if (playerReadFailure || walletReadFailures || playerPanel?.player?.table_chips != null || cashOutNotice?.state === "pending") {
    reloadPlayer(true);
  }
  if (cashOutNotice?.state !== "pending") displayCashOut(null);
  clearError(el("entry-error"));
  clearError(el("scope-error"));
  state.pendingEntry = { kind, body, inviteSite, key: newBrowserKey("entry-") };
  el("receipt-status").textContent = "两分钟内可查找原座位。不会重新建房或扣除买入。";
  el("scope-without-ai").checked = !!soloChoices?.restore(state.pendingEntry);
  el("scope-gate").hidden = false;
  void inspectEntry(state.pendingEntry);
  el("scope-title").focus();
}

el("create-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!gameCatalog.some(g => g.id === el("create-game").value)) {
    const message = el("entry-error");
    message.textContent = "请先从可用的游戏中选择一款。目录无法连接时，可到游戏库重试或单人练习。";
    message.hidden = false;
    return;
  }
  const playerId = el("create-player").value.trim();
  if (playerId === "") return;
  if (graphemeLength(playerId) > 10) return showError(el("entry-error"), new Error("player_identity_invalid"));
  const maxSeats = Number(el("create-max-seats").value);
  if (![2, 3, 4].includes(maxSeats)) return;
  stageEntry("create", { nickname: playerId, game_id: el("create-game").value, max_seats: maxSeats });
});

el("join-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const playerId = el("join-player").value.trim();
  const rawInvite = el("join-code").value.trim();
  if (playerId === "" || rawInvite === "") return;
  const parsed = globalThis.TokenGoldInvitations?.parse() ?? { error: "邀请组件未加载，请刷新后重新核对。" };
  if (parsed.error) {
    const message = el("entry-error");
    message.textContent = parsed.error;
    message.hidden = false;
    globalThis.TokenGoldInvitations?.rejected(parsed.error);
    el("join-code").focus();
    return;
  }
  const inviteCode = parsed.code;
  if (graphemeLength(playerId) > 10) return showError(el("entry-error"), new Error("player_identity_invalid"));
  stageEntry("join", { nickname: playerId, invite_code: inviteCode }, parsed.site);
});

// 邀请码来自本人建房/恢复回执，不进入牌桌投影或浏览器持久存储。
function renderInvite(code) {
  const available = typeof code === "string" && code.trim() !== "";
  hostedInvite = available ? code : null;
  el("invite-code").textContent = available ? (tableShield?.enabled ? "已隐藏" : code) : "";
  el("invite-wrap").hidden = !available;
  el("copy-invite").disabled = !available;
  el("copy-invite").textContent = "复制";
  el("copy-invitation").disabled = !available;
  el("copy-invitation").textContent = "复制邀请";
  globalThis.TokenGoldInvitations?.redraw(available);
}

function updateShieldButton() {
  const peek = el("peek-hole");
  peek.hidden = !tableShield?.canPeek || state.disconnected;
  peek.setAttribute("aria-pressed", String(!!tableShield?.showing));
  const label = tableShield?.showing ? "立即遮住" : "看底牌 3 秒";
  if (peek.textContent !== label) peek.textContent = label;
}

function refreshShield() {
  const enabled = !!tableShield?.enabled;
  el("appearance-shield").checked = enabled;
  el("table-shield").setAttribute("aria-pressed", String(enabled));
  el("table-shield").textContent = enabled ? "防窥开" : "防窥关";
  el("join-code").type = enabled ? "password" : "text";
  renderInvite(hostedInvite);
  updateShieldButton();
  if (state.view) {
    showChatTurn(el("conn-state").dataset.state, state.view, handSubmission?.sent);
    const viewer = state.view.seats.find(seat => seat.is_viewer);
    const hole = el("seats").querySelector('.seat[data-viewer="true"] .seat-hole');
    if (viewer && hole) {
      seatRenderKeys.delete(hole.closest(".seat"));
      paintHole(hole, viewer, state.view);
    }
    renderHandGuide(state.view);
  }
}

if (tableShield) {
  const change = on => {
    const saved = tableShield.set(on);
    el("shield-feedback").textContent = (saved ? "" : "当前浏览器无法保存，只在本页生效。") +
      "遮住底牌和邀请码，可短暂查看。公开聊天、亮牌、摊牌与桌外助手窗口不受影响。";
  };
  el("appearance-shield").addEventListener("change", e => change(e.target.checked));
  el("table-shield").addEventListener("click", () => change(!tableShield.enabled));
  el("peek-hole").addEventListener("click", () => {
    if (state.workspace === "game" && !document.hidden && !state.disconnected) tableShield.peek();
  });
  window.addEventListener("blur", tableShield.hide);
  window.addEventListener("pagehide", tableShield.hide);
  window.addEventListener("visibilitychange", () => { if (document.hidden) tableShield.hide(); }, true);
  window.addEventListener("storage", tableShield.fromStorage);
  window.addEventListener("keydown", event => { if (event.key === "Escape") tableShield.hide(); });
  refreshShield();
}

function enterTable(result) {
  studioResume?.clear();
  seatLinkChange = null;
  el("model-reviewed").checked = false;
  displayCashOut(null);
  soloChoices?.clear();
  el("join-code").value = "";
  globalThis.TokenGoldInvitations?.clearInput();
  agentSeatBinding = null;
  automaticSeatAttempt = null;
  state.sessionToken = result.session_token;
  wakeControls?.setSession(state.sessionToken);
  state.connectionId = result.connection_id ?? null;
  state.seatId = result.seat_id ?? null;
  rememberSession(state.sessionToken);
  entryReceipt?.clear();
  el("entry-view").hidden = true;
  el("table-main").hidden = false;
  state.workspace = "game";
  writeWorkspaceUrl("game", true);
  renderWorkspace();
  reloadPlayer(true);
  renderAgentConnection(agentRawView());
  globalThis.TokenGoldInvitations?.receipt(result);
  renderInvite(result.invite_code);
  setConnState("syncing", "正在同步牌桌");
  startPolling();
}

// 一条提示对应一次已确认的局面变化，下一次行动就撤下。断线时不保留旧行动提示。
function showRecovery(before, after) {
  const notice = el("recovery-notice");
  const recovering = el("table-main").dataset.stale === "true";
  if (!recovering && before && after &&
      before.room?.room_id === after.room?.room_id && before.viewer_seat_id === after.viewer_seat_id &&
      before.room?.hand_index === after.room?.hand_index && before.room?.hand_active === after.room?.hand_active &&
      before.hand?.hand_id === after.hand?.hand_id &&
      before.hand?.revision === after.hand?.revision && before.hand?.status === after.hand?.status &&
      before.action_panel?.is_actor === after.action_panel?.is_actor) return;
  const jumped = after?.room?.hand_index > before?.room?.hand_index + 1 ||
    after?.review_window?.through > after?.review_window?.after + 1;
  const label = after && (recovering || jumped) ? play?.recoverySummary?.(before, after) : "";
  notice.hidden = !label;
  notice.textContent = label ? (recovering ? "已恢复 · " : "已同步 · ") + label : "";
}

// 使用聊天与行动区已经核对过的同一份报价，不增加倒计时或后台网络请求。
function showWorkspaceTurn(mode, seconds) {
  const surface = el("workspace-shell").dataset.workspace;
  const active = (mode === "mine" || mode === "urgent") && !!state.sessionToken &&
    !!state.seatId && state.seatId === state.view?.viewer_seat_id &&
    !state.disconnected && !state.pollingStopped && !seatDeparture;
  const away = active && ["library", "profile", "studio", "settings"].includes(surface);
  const strip = el("workspace-turn"), label = el("workspace-turn-label"), time = el("workspace-turn-time");
  strip.hidden = !away;
  const phase = away ? mode : "";
  if (strip.dataset.turn !== phase) {
    strip.dataset.turn = phase;
    label.textContent = !away ? "" : mode === "urgent" ? "即将超时" : "轮到你了";
  }
  const countdown = away && seconds !== null ? seconds + " 秒" : "";
  if (time.textContent !== countdown) time.textContent = countdown;
  // 标签栏不放牌局、号码、文字或倒数。防窥时保留原来的页面标题。
  const base = surface === "setup" ? (roomPage === "join" ? "邀请码加入" : "创建私人牌桌")
    : el("workspace-title").textContent;
  const title = (active && !tableShield?.enabled ? (mode === "urgent" ? "即将超时" : "轮到你了") : base) + " · TokenGold";
  if (document.title !== title) document.title = title;
}

function showChatTurn(kind, view, sending = false) {
  const button = el("return-to-action");
  const cue = el("turn-return");
  const context = el("turn-context");
  let mode = "waiting", text = "", detail = "", seconds = null;
  if (view && (kind !== "connected" || state.checkingTurn)) {
    mode = "syncing";
    text = "同步中 · 计时继续";
  } else if (sending) {
    mode = "sending";
    text = "正在确认出牌";
  } else if (view?.hand?.status === "active") {
    if (view.action_panel?.is_actor && view.action_panel.legal_actions?.length) {
      const ms = remainingActionMs(view);
      const turn = play?.turnContext?.(view, ms);
      if (turn && Number.isFinite(ms)) seconds = Math.ceil(ms / 1000);
      mode = !turn ? "syncing" : ms !== null && ms <= 5000 ? "urgent" : "mine";
      text = !play?.turnContext ? "行动组件未就绪，请刷新" : !turn ? "等待牌桌确认"
        : seconds === null ? "轮到你" : "轮到你 · " + seconds + " 秒";
      detail = turn?.label ?? "";
    } else text = "第 " + view.room.hand_index + " 手 · 等待行动";
  } else if (view) text = view.hand?.status === "complete" ? (view.room?.hand_active ? "本手结算中" : "本手已结算") : "等待开局";
  if (button.dataset.turn !== mode) button.dataset.turn = mode;
  if (cue.textContent !== text) cue.textContent = text;
  if (context.textContent !== detail) context.textContent = detail;
  context.hidden = !detail;
  showWorkspaceTurn(mode, seconds);
}

// 心跳之间也及时撤下过期报价。此时钟只负责展示，不推进牌局，也不发送动作。
let turnClock = null;
function scheduleTurnClock(kind, view) {
  clearTimeout(turnClock);
  turnClock = null;
  if (kind !== "connected" || !view?.action_panel?.is_actor || view.hand?.status !== "active") return;
  const ms = remainingActionMs(view);
  if (!Number.isFinite(ms) || ms <= 0) return;
  const session = state.sessionToken;
  turnClock = setTimeout(() => {
    if (state.view !== view || state.sessionToken !== session || state.pollingStopped || state.disconnected ||
        seatDeparture || el("conn-state").dataset.state !== "connected") return;
    const remaining = remainingActionMs(view);
    showChatTurn("connected", view, handSubmission?.sent);
    renderActions(view, handSubmission?.sent);
    actionPrompt?.update(view.action_panel, remaining, view.seats);
    departurePrompt?.update();
    state.localChoice?.update();
    scheduleTurnClock("connected", view);
  }, Math.max(1, (ms - 1) % 1000 + 1));
}

function showTableSync(kind, ms) {
  const table = el("table-main"), notice = el("sync-notice"), stats = el("table-sync-stats");
  const wasStale = table.dataset.stale === "true";
  const stale = kind !== "connected" && kind !== "idle" && !!state.sessionToken && !!state.view;
  if (kind === "idle") {
    state.lastSyncAt = null;
    state.syncTrips.length = 0;
    state.recoveries = 0;
  } else if (kind === "connected" && Number.isFinite(ms)) {
    if (wasStale) state.recoveries++;
    state.lastSyncAt = Date.now();
    state.syncTrips.push(Math.max(0, Math.round(ms)));
    if (state.syncTrips.length > 5) state.syncTrips.shift();
  }
  if (stale !== wasStale) {
    // 恢复后的第一帧只重建基线，避免把断网期间旧动作当作新消息、飞筹码或提示音。
    if (stale) globalThis.TokenGoldTableEffects?.reset?.();
    table.dataset.stale = String(stale);
    if (state.timeline?.questions?.size) {
      if (stale) showMyQuestions(false);
      el("my-questions").disabled = stale;
    }
    if (state.timeline?.missed.size) showMissedAi();
    if (state.timeline?.review) syncSpeechReview();
    if (state.timeline?.replies.length) showChatUnread(state.timeline.unread.size);
    // 不改变动作区自身的提交锁，恢复一条心跳不能解开尚未收尾的操作。
    for (const id of ["action-buttons","raise-row","ready-toggle","sitout-toggle","refill-test-chips","reveal-btn","peek-hole"]) {
      el(id).inert = stale || (!!handSubmission?.sent && (id === "action-buttons" || id === "raise-row"));
    }
  }
  notice.hidden = !stale;
  if (stale || kind === "idle") showRecovery(null, null);
  showChatTurn(kind, state.view, handSubmission?.sent);
  scheduleTurnClock(kind, state.view);
  stats.hidden = state.lastSyncAt === null;
  const time = state.lastSyncAt === null ? "尚无回执" : new Date(state.lastSyncAt).toTimeString().slice(0,8);
  if (stale) {
    const next = kind === "offline" ? "请恢复连接。" : "正在同步，恢复后请核对局面。";
    const caption = "上次同步 " + time + " · 画面已暂停，牌桌计时仍在继续。" + next;
    if (notice.textContent !== caption) notice.textContent = caption;
  } else if (notice.textContent) notice.textContent = "";
  if (stats.hidden) { stats.textContent = ""; return; }
  const sorted = state.syncTrips.slice().sort((a,b)=>a-b);
  const median = Math.round((sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)]) / 2);
  const caption = "牌桌更新 " + time + " · 近 " + sorted.length + " 次请求中位耗时 " + median + " 毫秒" +
    (state.recoveries ? " · 已恢复 " + state.recoveries + " 次" : "");
  if (stats.textContent !== caption) stats.textContent = caption;
}

function setConnState(kind, text, ms) {
  showTableSync(kind, ms);
  if (kind !== "connected") {
    replayPlayer?.close("table");
    tableShield?.hide();
    actionPrompt?.close();
  }
  const node = el("conn-state");
  if (node.dataset.state === kind && node.textContent === text) {
    state.localChoice?.update();
    return;
  }
  const changed = node.dataset.state !== kind;
  if (changed && node.dataset.state === "connected") modelSyncEpoch++;
  node.dataset.state = kind;
  node.textContent = text;
  departurePrompt?.update();
  state.localChoice?.update();
  if (changed && state.view) {
    // 真实断网只会切到 syncing。旧画面仍可关 AI、停止通知、撤销连接，
    // 不能用于开通。保留独立的 disabled 提交锁，等原请求自己收尾。
    const me = state.view.seats.find(seat => seat.is_viewer);
    el("ai-toggle").inert = kind !== "connected" && me?.ai?.mode !== "ON";
    renderAgentConnection(agentRawView());
    renderModelWake();
  }
  updateCounter();
}

// ---- 轮询 ----
//
// 轮询而不是推送。这一层是 MVP：一个 700ms 的视图循环足够让一桌四个人看到彼此的
// 动作，而 SSE 或 WebSocket 会在协调器上多出一套连接生命周期，那套东西的失败模式
// （半开连接、重连风暴）现在没有测试能覆盖。等有了推送的验收标准再换。

function startPolling() {
  if (state.polling !== null) return;
  state.pollingStopped = false;
  state.viewTimeoutMs = VIEW_TIMEOUT_MIN_MS;
  state.polling = setInterval(pollIfIdle, 700);
  void pollIfIdle();
}

function expireView(controller) {
  state.pollRequests.delete(controller);
  controller.abort();
  if (controller !== state.pollAbort) return;
  state.pollAbort = null;
  state.viewTimeoutMs = Math.min(VIEW_TIMEOUT_MAX_MS, state.viewTimeoutMs * 2);
  setConnState("syncing", "正在重新同步");
}

function pollIfIdle() {
  // 在同一拍检查截止。标签页从休眠恢复时，旧请求也不能一直占着轮询槽。
  const now = Date.now();
  if (state.lastSyncAt !== null && state.view && !document.hidden && now - state.lastSyncAt > VIEW_TIMEOUT_MIN_MS
    && !state.pollingStopped && !state.disconnected && !seatDeparture) {
    setConnState("syncing", "正在重新同步");
  }
  for (const [controller, deadline] of state.pollRequests) {
    if (now < deadline) continue;
    expireView(controller);
  }
  if (state.pollAbort === null) return refresh();
}

function syncVisibleTable(event) {
  if (document.hidden) {
    actionPrompt?.close();
    return;
  }
  // 多窗口并排时，浏览器可能仅派发焦点事件。牌况已超过一个轮询周期才额外核对。
  const focusBehind = event?.type === "focus" && !state.checkingTurn &&
    state.lastSyncAt !== null && Date.now() - state.lastSyncAt >= 700;
  const returning = event?.type === "visibilitychange" || event?.persisted === true || focusBehind;
  // 恢复前台后才送达的发言也要补记。连续切换时只让最后一次回来的请求结束补记。
  if (state.timeline && (returning || event?.type === "focus")) state.timeline.catchUp = Symbol();
  if (returning && state.polling !== null && !state.disconnected && !seatDeparture &&
      state.sessionToken && state.view?.hand?.status === "active") {
    // 切回只核对这一手。保留未发送的草稿，不把切换标签算成掉线或重置本席 AI。
    actionPrompt?.close();
    state.checkingTurn = true;
    if (state.timeline?.feedback) el("question-feedback").hidden = true;
    if (state.timeline?.missed.size) showMissedAi();
    if (state.timeline?.review) syncSpeechReview();
    renderActions(state.view, handSubmission?.sent);
    showChatTurn(el("conn-state").dataset.state, state.view, handSubmission?.sent);
    // 隐藏期间发出的请求可能还在路上，必须用切回后发出的新请求取代其接收资格。
    void refresh();
    return;
  }
  if (state.view) showChatTurn(el("conn-state").dataset.state, state.view, handSubmission?.sent);
  if (state.polling !== null) void pollIfIdle();
}

function stopPolling() {
  state.pollingStopped = true;
  state.checkingTurn = false;
  state.seatChange = null;
  state.seatChangeError = null;
  if (state.polling !== null) clearInterval(state.polling);
  state.polling = null;
  // 原座恢复可能复用同一组节点。旧代次的回执不再拥有这些按钮。
  for (const pending of pendingVisibility.values()) pending.release();
  // 已经在飞的那一次也要掐掉。只 clearInterval 拦得住「下一次」，拦不住「这一次」，
  // 而出问题的恰恰是这一次：
  //
  // 离桌是 await act("seat.leave") 然后 returnToEntry()。那个 await 期间 700 毫秒的
  // interval 会照常触发一次 refresh，它带的凭据正是这次离桌要作废的那一份。等它到达
  // 服务端时凭据已经没了，于是 403，而浏览器为每个 4xx 自己打一条控制台错误。
  //
  // 这就是那个「偶发 403」：撞不撞上取决于点击落在 700 毫秒周期的哪个位置，
  // 所以它时有时无。用 2.5 秒的慢响应把窗口撑开之后每次必现。
  //
  // 修的是根因而不是证据：页面自己请求作废凭据之后就不该再拿它去问。
  for (const controller of state.pollRequests.keys()) controller.abort();
  state.pollRequests.clear();
  state.pollAbort = null;
}

async function refresh() {
  if (state.sessionToken === null || state.pollingStopped || state.disconnected || seatDeparture) return;
  const session = state.sessionToken;
  const generation = state.viewGeneration;
  const wakeTicket = wakeControls?.viewTicket();
  const questionSync = state.questionSync;
  const catchUp = state.timeline?.catchUp;
  // 每次轮询自带一个可中止句柄，但**这里不掐上一次**。
  //
  // 显式操作仍可能与旧请求重叠，返回顺序不定；旧响应不能覆盖操作后的新画面。
  // 自动拍已在 pollIfIdle 合并，接收围栏仍保持只接受最新请求，不放宽旧快照顺序。
  //
  // 为什么不中止：一条已经发出去的轮询同时是心跳，让它自然完成对服务端有用；
  // 而中止它只换来一条 net::ERR_ABORTED——那是噪声，而噪声会淹掉真的网络失败。
  // 围栏丢掉它的响应就够了，代价是零。
  //
  // 只有请求超时或玩家离桌、掉线时才需要中止。
  const controller = new AbortController();
  state.pollAbort = controller;
  const startedAt = Date.now();
  state.pollRequests.set(controller, startedAt + state.viewTimeoutMs);
  try {
    // 每次轮询都带 connection_id：这一条请求同时是心跳。不另发一种心跳，理由写在
    // table-web-host.cjs 的 touchConnection 上——两条不同节流特性的请求会让一个正常
    // 使用中的后台标签页被判掉线。
    const result = await post("/api/view", {
      session_token: state.sessionToken,
      connection_id: state.connectionId,
      ...globalThis.TokenGoldPlay?.reviewCursor?.(state.view),
      ...globalThis.TokenGoldRoomTools?.chatRequest?.(state.view),
    }, { signal: controller.signal });
    // 回来之后再确认一次会话还在。中止只保证 fetch 会拒，不保证「已经解析出结果的那次」
    // 不往下走；而这一跳之后要动的是全局画面。
    if (state.sessionToken === null || state.pollAbort !== controller) return;
    if (session !== state.sessionToken || generation !== state.viewGeneration) return;
    // 后台暂停结束时，fetch 的续体可能先于下次定时器执行。
    if (Date.now() >= state.pollRequests.get(controller)) return expireView(controller);
    // 给慢网留出真实往返的余量，避免一张能送达的牌桌总在收到名单前被取消。
    const roundTrip = Date.now() - startedAt;
    state.viewTimeoutMs = Math.max(VIEW_TIMEOUT_MIN_MS, Math.min(VIEW_TIMEOUT_MAX_MS, roundTrip * 2));
    // 错误处理和离桌也要读取上一帧的席位。坏帧不能先交给助手、时钟或画面。
    const frame = result.view;
    const panel = frame?.action_panel;
    if (!Array.isArray(frame?.seats) || !frame.seats.length ||
        frame.seats.some(seat => !seat || typeof seat !== "object" || Array.isArray(seat)) ||
        (frame.hand !== null && (!frame.hand || typeof frame.hand !== "object" || Array.isArray(frame.hand))) ||
        (frame.hand === null && frame.room?.hand_active === true) ||
        typeof panel?.is_actor !== "boolean" || !Array.isArray(panel.legal_actions) ||
        panel.legal_actions.some(action => !action || typeof action.type !== "string") ||
        (panel.is_actor && (!frame.hand || panel.hand_id !== frame.hand.hand_id ||
          !Number.isSafeInteger(panel.expected_revision) || panel.expected_revision !== frame.hand.revision))) {
      throw Object.assign(new Error("invalid_table_view"), { code: "invalid_table_view" });
    }
    globalThis.TokenGoldRoomTools?.acceptChat?.(result, state.view);
    wakeControls?.acceptView(wakeTicket, result.view);
    if (Number.isFinite(result.view.action_panel?.remaining_ms)) {
      rememberActionClock(result.view, state.view, startedAt);
    }
    const previousView = state.view;
    state.view = result.view;
    // Only a binding already present on first sync can be a reload. A later
    // replacement may be controlled by another page. Don't offer to take it.
    if (!previousView) initialSeatBindingId = result.view.model_connection?.binding_id ?? null;
    if (initialSeatBindingId && !modelBindingMatches(initialSeatBindingId)) initialSeatBindingId = null;
    // 只有发送成功之后发起且真正采用的牌桌视图，才能重新开放快捷提问。
    if (questionSync && questionSync === state.questionSync) state.questionSync = null;
    const resumeReading = state.checkingTurn || el("table-main").dataset?.stale === "true";
    state.checkingTurn = false;
    clearError(el("global-error"));
    render(result.view, previousView);
    if (catchUp && state.timeline?.catchUp === catchUp) state.timeline.catchUp = null;
    setConnState("connected", "已连接", roundTrip);
    if (resumeReading && state.timeline) {
      showMissedAi();
      syncChatRead();
    }
    void maybeAutoConnectSeat();
  } catch (error) {
    // 自己掐的不算错误。AbortError 是「这条结果已经没人要了」，不是故障——
    // 把它当故障显示会在离桌与掉线时闪一条无意义的红字。
    if (error?.name === "AbortError") return;
    if (session !== state.sessionToken || generation !== state.viewGeneration || state.pollAbort !== controller) return;
    // 会话终结要停下来，否则会一秒一次地刷同一个错误——每一次还是一条控制台 403。
    // seat_credential_revoked 不只在自愿离桌时出现：掉线满 120 秒后座位被释放，
    // 那个还开着的标签页会一直撞在这个码上。两种情况的正确收尾都是回到入口。
    if (TERMINAL_SESSION_CODES.includes(error.code)) {
      returnToEntry(explain(error), error.code);
      return;
    }
    setConnState("syncing", "正在重新同步");
    // 断网已在行动区说明。恢复靠只读心跳，避免把它报成未知结果的下注。
    if (globalThis.navigator?.onLine !== false && error.code !== "table_projection_changed") showError(el("global-error"), error);
  } finally {
    state.pollRequests.delete(controller);
    // 迟到请求的 finally 不能释放新请求占用的自动轮询槽。
    if (state.pollAbort === controller) state.pollAbort = null;
  }
}

const TERMINAL_SESSION_CODES = [
  "web_session_unknown",
  "seat_released",
  "seat_credential_revoked",
  "seat_not_found",
  "room_not_found",
];

// ---- 渲染 ----

let roomPage = "create";
let gameCatalog = [];
let catalogState = "loading";
let requestedGame = null;
function syncLibrary() {
  if (state.workspace !== "library") return;
  gameLibrary?.render({ games: gameCatalog, status: catalogState, player: playerReadFailure ? null : playerPanel?.player,
    seated: !!state.sessionToken, activeGame: state.view?.room?.game_id });
}
function chooseGame(id) {
  const select = el("create-game");
  if (!gameCatalog.some(g => g.id === id)) return;
  select.value = id;
  select.dispatchEvent(new CustomEvent("change", { detail: "restore" }));
}
function displayGameRules() {
  const game = gameCatalog.find(item => item.id === el("create-game").value);
  el("create-game-rules").textContent = roomTools?.roomRules(game, Number(el("create-max-seats").value)) ?? game?.rules ?? "";
  el("route-practice").href = game ? "/practice?game=" + encodeURIComponent(game.id) : "/practice";
}
el("create-max-seats").addEventListener("change", displayGameRules);
async function loadGameCatalog() {
  const select = el("create-game");
  catalogState = "loading";
  select.disabled = true;
  syncLibrary();
  try {
    const response = await fetch("/api/games", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error("games_unavailable");
    const data = await response.json();
    const { games } = data;
    const supported = globalThis.TokenGoldGames ?? [];
    if (!Array.isArray(games) || !games.length || new Set(games.map(g => g.id)).size !== games.length) {
      throw new Error("games_invalid");
    }
    const available = games.filter(g => supported.some(local => local.id === g.id && local.rules_version === g.rules_version)
      && typeof g.name === "string" && g.name.trim() && typeof g.rules === "string");
    if (!available.length) throw new Error("games_incompatible");
    const selected = requestedGame ?? select.value;
    select.replaceChildren(...available.map(game => new Option(game.name, game.id)));
    if (requestedGame && !available.some(g => g.id === requestedGame)) {
      select.prepend(new Option("此游戏暂不可用，请重新选择", ""));
      select.value = "";
    } else if (available.some(game => game.id === selected)) select.value = selected;
    gameCatalog = available;
    globalThis.TokenGoldInvitations?.catalog(data);
    catalogState = "ready";
    select.disabled = false;
    select.dispatchEvent(new CustomEvent("change", { detail: "restore" }));
  } catch {
    catalogState = "unavailable";
    globalThis.TokenGoldInvitations?.catalog(null);
    el("create-game-rules").textContent = "游戏目录暂时不可用，可到游戏库重试。";
  }
  syncLibrary();
}
let playerPanel = null;
let playerPanelLoading = null;
let lastPlayerSettlement = "";
let refillRequest = null, refillNotice = null, cashOutNotice = null;

function renderEntryAiChoice() {
  const pending = state.pendingEntry;
  const choice = el("scope-without-ai");
  el("scope-ai-option").hidden = pending?.status !== "ready";
  if (pending?.submitted) choice.checked = pending.withoutAi === true;
  choice.disabled = entryInFlight || !!pending?.submitted;
  el("scope-setup").hidden = pending?.status !== "ready" || choice.disabled || choice.checked;
  if (pending?.status !== "ready") return;
  const agent = agentUiView();
  const game = pending.kind === "create" ? pending.body.game_id : pending.previewGame;
  const problem = !choice.checked && agent.deviceDriverReady && !agent.seatSlotOccupied && agentConnection?.budgetIssue?.();
  let limit = null;
  if (!choice.checked && state.profileLoaded && state.savedProfile && !studioBaselineStale(agent)
      && profileRules.games.some(g => g.id === game)) {
    limit = profileRules.resolveAiProfile(state.savedProfile, game).behavior.max_public_speeches_per_hand;
  }
  const isApiEntry = agent.companion?.host === "api";
  const plan = problem ? "本次不会自动接入搭档。" + problem : roomTools?.partnerPlan?.({ solo: choice.checked, agent, host: deviceHostName(agent),
    compatible: gameSessionFitsTable(agent, { room: { game_id: game } }), budget: usagePanel?.entryBudget?.(limit) })
    ?? (choice.checked ? "这桌先不带 AI。" : isApiEntry ? "已授权的 API 搭档可自动入桌，按你的 API 服务计费。" : "已授权的助手可自动入桌，回复会消耗宿主额度。");
  const text = !choice.checked && agent.gameSession?.state === "desktop_game"
    ? plan + " 桌面转发只传牌况、快捷提问和表情提示，不传自由聊天、人格或模块。"
    : !choice.checked && agent.deviceDriverReady && isApiEntry
      ? plan + " 上桌后，API 服务商会收到本席已知的牌、公开牌况、预设互动和风格偏好。房主可记录搭档型号，收不到密钥。"
      : plan;
  el("scope-setup").textContent = agent.deviceDriverReady && agent.usageSupported ? "核对调用预算" : "先去设置 AI";
  if (el("scope-ai-help").textContent !== text) el("scope-ai-help").textContent = text;
}
el("scope-without-ai").addEventListener("change", () => {
  const pending = state.pendingEntry;
  if (pending?.status === "ready" && !pending.submitted && !entryInFlight)
    soloChoices?.remember(pending, el("scope-without-ai").checked);
  renderEntryAiChoice();
});
el("scope-setup").addEventListener("click", () => {
  const pending = state.pendingEntry;
  if (pending?.status !== "ready" || pending.submitted || entryInFlight || seatDeparture || el("scope-setup").hidden) return;
  el("scope-decline").click();
  if (state.pendingEntry || state.sessionToken) return;
  const agent = agentUiView();
  selectWorkspace("settings");
  selectSettingsTab("connection");
  if (agent.deviceDriverReady && agent.usageSupported && usagePanel) {
    el("ai-usage").scrollIntoView({ block: "center" });
    el("ai-usage").querySelector("select")?.focus({ preventScroll: true });
  } else el("connection-title").focus();
});

function renderBuyInNotice() {
  renderEntryAiChoice();
  const notice = el("scope-buyin");
  const pending = state.pendingEntry;
  // 旧会话已丢失时就在入口交代等待原因。仍可走独立的原请求查找路径。
  const locked = cashOutNotice?.source === "wallet" && cashOutNotice.state === "pending";
  for (const [id, label] of [["create-seat", "创建牌桌"], ["join-seat", "核对牌桌"]]) {
    const button = el(id);
    const text = locked ? (walletReadFailures >= 3 ? "请先核对钱包" : "等待原座位释放") : label;
    button.disabled = locked;
    if (button.textContent !== text) button.textContent = text;
  }
  notice.hidden = !pending || state.sessionToken !== null || pending.status !== "ready";
  if (!pending) return;
  const player = playerPanel?.player;
  const amount = pending.amount ?? player?.buy_in;
  const insufficient = player && player.balance < amount;
  const occupied = player?.table_chips != null || cashOutNotice?.state === "pending";
  const waiting = walletReadPending || walletReadFailures > 0;
  // 丢回执后，读到的余额可能已经扣过这次买入。不能再用它推算一次扣款。
  notice.textContent = pending.submitted
    ? "重试沿用原入座请求。已入座不会重复扣款，若此前未成功则按原买入额入座。"
    : walletReadPending ? "正在核对钱包余额和原座位。"
    : walletReadFailures ? "余额暂未核实，请返回个人面板重新查询钱包。"
    : occupied ? "原座位仍在使用或等待结算。请等钱包显示未入座后再买入。"
    : player ? (insufficient
    ? "余额不足，请先返回个人面板补足测试筹码。"
    : `买入 ${amount} 测试筹码 · 钱包余额 ${player.balance} → ${player.balance - amount}，离桌退还剩余筹码。`)
    : playerReadFailure || "正在读取本桌买入金额。";
  const accept = el("scope-accept");
  accept.disabled = entryInFlight || pending.status !== "ready" || !player ||
    (!pending.submitted && (waiting || occupied || insufficient));
  accept.textContent = entryInFlight ? "正在入座…" : pending.status === "waiting"
    ? "正在核对…" : pending.submitted ? "重试本次入座" : "我已了解，确认落座";
}

function playerAvatar(identity) {
  if (identity?.avatar) return identity.avatar;
  const name = identity?.nickname ?? "";
  return (segmenter && name ? segmenter.segment(name)[Symbol.iterator]().next().value?.segment : [...name][0]) || "TG";
}
function playerName(seat) { return seat?.player_identity?.nickname || seat?.player_id || "—"; }
async function loadPlayerPanel() {
  if (playerPanel) return playerPanel;
  if (!globalThis.indexedDB) throw new Error("player_storage_unavailable");
  playerPanelLoading ??= import("/player-panel.mjs").then(({ createPlayerPanel }) => {
    playerPanel = createPlayerPanel({ post, errorText: explain, changed() {
      playerReadFailure = "";
      renderWorkspace();
      if (state.view) handLibrary?.observe(state.view);
    },
      manageLibrary() { selectWorkspace("studio"); el("ai-modules-tab").click(); },
      librarySource() {
        const host = deviceHostName(agentUiView());
        const device = selectedAgentInstance === "secondary" ? "第二助手" : selectedAgentInstance === "api" ? "API 助手" : "主助手";
        return { slot: selectedAgentInstance, label: host ? device + " · " + host : device };
      },
      async loadLibrary() {
        const local = agentConnection ?? await loadAgentConnection();
        const epoch = agentUiEpoch;
        if (!local.snapshot().approved) throw new Error("player_library_requires_connection");
        const profile = await local.readProfile();
        if (epoch !== agentUiEpoch || local !== agentConnection || !local.snapshot().approved) throw new Error("player_library_requires_connection");
        return profile?.content?.modules ?? [];
      },
    });
    return playerPanel;
  }).catch(error => { playerPanelLoading = null; throw error; });
  return playerPanelLoading;
}
let walletReadPending = false, walletReadVersion = 0, walletReadFailures = 0, walletReadError = "";
function reloadPlayer(fresh = false) {
  if (walletReadPending && !fresh) return;
  if (!globalThis.indexedDB) {
    const text = explain(new Error("player_storage_unavailable"));
    playerReadFailure = text;
    handLibrary?.setPlayer(null, text);
    for (const id of ["player-feedback", "create-wallet", "join-wallet"]) el(id).textContent = text;
    return;
  }
  const version = ++walletReadVersion;
  const receipt = cashOutNotice;
  walletReadPending = true;
  const retry = el("retry-wallet");
  if (retry) retry.disabled = true;
  observeWallet();
  renderBuyInNotice();
  return loadPlayerPanel().then(panel => {
    if (version === walletReadVersion) return panel.read({ fresh: fresh === true });
  }).then(player => {
    if (version !== walletReadVersion) return;
    walletReadFailures = 0;
    const feedback = el("player-feedback");
    if (walletReadError && feedback.textContent === walletReadError) feedback.textContent = "钱包余额已更新。";
    walletReadError = "";
    if (receipt === cashOutNotice && !state.sessionToken && player?.id) {
      // 原页会话丢失或在新标签页看到占座时，只有钱包快照。不能据此推断离桌或退款。
      const notice = receipt ?? (player.table_chips != null && !state.pendingEntry
        ? { state: "pending", source: "wallet", owner: player.id } : null);
      if (notice?.source === "wallet" || notice?.owner === player.id) {
        displayCashOut(notice, player);
        if (player.table_chips === null && Number.isSafeInteger(player.balance) && player.balance >= 0) cashOutNotice = null;
      }
    }
    if (state.view) renderSeatControls(state.view);
  }).catch(error => {
    if (version !== walletReadVersion) return;
    walletReadFailures++;
    if (receipt?.source === "wallet" && receipt === cashOutNotice && !state.sessionToken) {
      el("cash-out-status").textContent = walletReadFailures < 3
        ? "钱包暂时无法核实，请勿重复买入。"
        : "钱包尚未核实。请到个人面板重新查询钱包，再决定是否买入。";
    }
    const issue = entryConnectionIssue(error);
    const message = issue ? issue + "。请到个人面板重新查询钱包。" : undefined;
    if (!playerPanel?.player) {
      playerReadFailure = message ?? "玩家资料读取失败，请重新加载后再试。";
      handLibrary?.setPlayer(null, playerReadFailure);
    }
    if (playerPanel) playerPanel.report(error, message);
    else el("player-feedback").textContent = message ?? explain(error);
    walletReadError = el("player-feedback").textContent;
  }).finally(() => {
    if (version !== walletReadVersion) return;
    walletReadPending = false;
    let button = el("retry-wallet");
    if (walletReadFailures && !button) {
      button = document.createElement("button");
      button.type = "button";
      button.id = "retry-wallet";
      button.textContent = "重新查询钱包";
      button.addEventListener("click", () => reloadPlayer(true));
      el("player-wallet-note").append(" ", button);
    }
    if (button) {
      button.hidden = walletReadFailures === 0;
      button.disabled = false;
    }
    renderBuyInNotice();
    observeWallet();
  });
}
let waitingForCashOut = null;
function observeWallet() {
  if (waitingForCashOut) clearTimeout(waitingForCashOut);
  waitingForCashOut = null;
  if (!document.hidden && !walletReadPending && walletReadFailures < 3 && state.sessionToken === null
      && ["game", "profile", "library"].includes(state.workspace)
      && (cashOutNotice?.state === "pending" || playerPanel?.player?.table_chips != null)) {
    // 只核对原座位，不重放入桌或退筹。连续三次失败后等本人主动查看。
    waitingForCashOut = setTimeout(() => reloadPlayer(true), 3000 * (2 ** walletReadFailures));
  }
}
function writeWorkspaceUrl(surface, replace = false) {
  if (!globalThis.location?.href || !globalThis.history?.pushState) return;
  const url = new URL(location.href);
  url.searchParams.delete("page");
  url.searchParams.delete("room");
  url.searchParams.delete("game");
  if (surface === "game" && !state.sessionToken) {
    url.searchParams.set("room", roomPage);
    const id = el("create-game").value;
    if (roomPage === "create" && id !== "holdem" && gameCatalog.some(game => game.id === id)) url.searchParams.set("game", id);
  }
  else if (surface !== "game") url.searchParams.set("page", surface);
  if (url.href !== location.href) {
    // Store navigation only. The room invitation, nickname, consent and
    // connection material must stay out of the URL and history.
    const next = { ...history.state };
    delete next.tgReturn;
    if (surface !== "game" && !state.sessionToken) {
      const id = el("create-game").value;
      next.tgReturn = roomPage === "join" ? { room: "join" } : { room: "create",
        game: gameCatalog.some(game => game.id === id) ? id : requestedGame };
    }
    history[replace ? "replaceState" : "pushState"](next, "", url);
  }
}
function restoreWorkspaceUrl(event) {
  if (!globalThis.location?.href) return;
  // 前进、后退只换页面。旧记录可能在选择本机助手之前创建，不能让下一次
  // 刷新恢复成其他助手。只带实例别名，不把连接票据或座位信息放入历史。
  if (event?.type === "popstate") rememberManualAgentInstance(selectedAgentInstance, sessionEntry);
  const query = new URL(location.href).searchParams;
  const page = query.get("page") ?? (query.get("from") === "codex" && !query.has("room") ? "settings" : null);
  const back = page ? globalThis.history?.state?.tgReturn : null;
  if (!page || back) roomPage = (page ? back.room : query.get("room")) === "join" ? "join" : "create";
  if ((!page || back) && roomPage === "create" && !state.sessionToken) {
    const id = page ? back.game : query.get("game");
    requestedGame = globalThis.TokenGoldGames?.some(g => g.id === id) ? id : null;
    chooseGame(requestedGame ?? "holdem");
  }
  selectWorkspace(["profile", "settings", "studio", "library"].includes(page) ? page : "game", false);
}

function renderEntrySeatName() {
  const name = el(roomPage + "-player").value?.trim();
  el("entry-seat-name").textContent = name || "你";
}

function renderWorkspace() {
  renderBuyInNotice();
  const surface = state.workspace === "game" && state.sessionToken === null ? "setup" : state.workspace;
  if (surface !== "game") tableShield?.hide();
  el("table-loading").hidden = surface !== "game" || state.view !== null;
  el("entry-view").hidden = surface !== "setup";
  el("table-main").hidden = surface !== "game";
  el("table-main").inert = state.sessionToken !== null && state.seatId === null;
  studioResume?.workspace(surface === "studio");
  el("ai-studio-main").hidden = surface !== "studio";
  if (surface !== "studio") clearDraftJump();
  el("config-main").hidden = surface !== "settings";
  el("player-main").hidden = surface !== "profile";
  el("library-main").hidden = surface !== "library";
  el("library-join").textContent = state.sessionToken ? "回到牌桌" : "邀请码加入";
  syncLibrary();
  el("create-page").hidden = roomPage !== "create";
  el("join-page").hidden = roomPage !== "join";
  if (surface === "setup") renderEntrySeatName();
  for (const route of ["create", "join"]) el("route-" + route).setAttribute("aria-current", roomPage === route ? "page" : "false");
  el("conn-state").hidden = state.sessionToken === null;
  el("model-seat-connection").hidden = state.sessionToken === null;
  const returnLabel = state.sessionToken ? "回到牌桌" : roomPage === "join" ? "返回邀请码加入" : "返回创建牌桌";
  for (const id of ["agent-to-game", "studio-to-game"]) {
    if (el(id).textContent !== returnLabel) el(id).textContent = returnLabel;
  }
  el("workspace-shell").dataset.workspace = surface;
  el("workspace-title").textContent = surface === "studio" ? "AI 工作室"
    : surface === "library" ? "游戏库"
    : surface === "profile" ? "个人面板" : surface === "settings" ? "设置" : surface === "game" ? (state.view?.room?.game_name ?? "游戏") + " · 私人牌桌" : "私人牌桌";
  showChatTurn(el("conn-state").dataset.state, state.view, handSubmission?.sent);
  el("nav-game").setAttribute("aria-current", ["setup", "game"].includes(surface) ? "page" : "false");
  el("nav-studio").setAttribute("aria-current", surface === "studio" ? "page" : "false");
  el("nav-settings").setAttribute("aria-current", surface === "settings" ? "page" : "false");
  el("nav-profile").setAttribute("aria-current", surface === "profile" ? "page" : "false");
  el("nav-library").setAttribute("aria-current", surface === "library" ? "page" : "false");
  const viewer = state.view?.seats?.find((seat) => seat.is_viewer);
  const player = playerPanel?.player;
  handLibrary?.setPlayer(player?.id ?? null, playerReadFailure);
  el("nav-player-name").textContent = player?.nickname ?? (viewer ? playerName(viewer) : "我的玩家资料");
  el("nav-player-avatar").textContent = playerAvatar(player ?? viewer?.player_identity);
  el("nav-player-stack").textContent = viewer ? `桌上 ${viewer.stack} 筹码` : player ? `钱包 · ${player.balance} 筹码` : "个人面板";
  observeWallet();
}

function selectWorkspace(surface, updateUrl = true) {
  if (!["game", "studio", "settings", "profile", "library"].includes(surface)) return;
  if (surface !== "studio") profileLab?.finishTrial();
  if (surface === "game" && state.workspace !== "game" && state.timeline) state.timeline.catchUp = Symbol();
  state.workspace = surface;
  if (updateUrl) writeWorkspaceUrl(surface);
  renderWorkspace();
  if (surface === "profile") {
    reloadPlayer();
    handLibrary?.refresh();
    void playerPanel?.refreshLibrary();
  }
  if (surface === "library" && playerReadFailure) reloadPlayer();
  window.scrollTo?.(0, 0);
}

for (const route of ["create", "join"]) el(route + "-player").addEventListener("input", renderEntrySeatName);
for (const route of ["create", "join"]) el("route-" + route).addEventListener("click", event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  roomPage = route;
  selectWorkspace("game");
  clearError(el("entry-error"));
  el(route === "join" ? "join-code" : "create-player").focus();
});
el("nav-profile").addEventListener("click", () => selectWorkspace("profile"));
el("profile-shortcut").addEventListener("click", () => selectWorkspace("profile"));
window.addEventListener("popstate", restoreWorkspaceUrl);
window.addEventListener("visibilitychange", syncVisibleTable, true);
window.addEventListener("visibilitychange", observeWallet, true);
window.addEventListener("pageshow", syncVisibleTable);
window.addEventListener("online", () => {
  syncVisibleTable();
  void agentConnection?.networkRestored?.();
});
window.addEventListener("offline", () => {
  if (state.polling === null || !state.sessionToken || state.disconnected || seatDeparture) return;
  // 离线前发出的旧查询即使迟到成功也不能解锁旧局面。只中止读请求。
  const latest = state.pollAbort;
  state.pollAbort = null;
  latest?.abort();
  setConnState("syncing", "正在重新同步");
});
window.addEventListener("blur", () => actionPrompt?.close());
window.addEventListener("focus", event => {
  syncVisibleTable(event);
  if (["game", "profile"].includes(state.workspace) && !document.hidden) reloadPlayer();
});
el("nav-game").addEventListener("click", () => selectWorkspace("game"));
el("nav-library").addEventListener("click", () => selectWorkspace("library"));
el("library-join").addEventListener("click", () => {
  if (state.sessionToken) selectWorkspace("game");
  else el("route-join").click();
});
el("nav-studio").addEventListener("click", () => selectWorkspace("studio"));
el("nav-settings").addEventListener("click", () => selectWorkspace("settings"));

// 本机来源授权不等于游戏席位；只在本人点击时加载，已批准自动连接复用本实例。
let agentConnection = null;
let agentLoading = null;
let agentUiEpoch = 0;
let agentLoadError = "";
const CODEX_LINK_FRAGMENT = /^#tg-session=(primary|secondary)\.([A-Za-z0-9_-]{43})$/;
const CODEX_LINK_MISSING = "会话链接缺少有效授权。请复制原 Codex 聊天中的完整链接，在「手动连接」中粘贴。";

// Keep only the selected instance in history. The fragment is read once and
// never sent to the table as part of a navigation request.
function rememberSessionEntry(instance) {
  const url = new URL(location.href);
  url.hash = "";
  url.searchParams.delete("from");
  url.searchParams.delete("room");
  url.searchParams.set("page", "settings");
  const state = { ...history.state };
  if (instance) {
    state.tgSessionInstance = instance;
    delete state.tgAgentInstance;
  } else delete state.tgSessionInstance;
  history.replaceState(state, "", url);
}
function rememberManualAgentInstance(instance, entry = null) {
  if (!globalThis.history?.replaceState || !globalThis.location?.href) return;
  const next = { ...history.state };
  delete next.tgSessionInstance;
  delete next.tgAgentInstance;
  const url = new URL(location.href);
  if (entry?.missingFragment) {
    // 预览遗失的链接不能在前进、后退后被当成已配对会话。
    url.searchParams.set("from", "codex");
  } else {
    if (url.searchParams.get("from") === "codex") url.searchParams.delete("from");
    if (entry) next.tgSessionInstance = entry.instance;
    else if (instance === "api" || instance === "secondary") next.tgAgentInstance = instance;
  }
  history.replaceState(next, "", url);
}
function manualAgentInstanceFromHistory() {
  const remembered = globalThis.history?.state?.tgAgentInstance;
  return remembered === "api" || remembered === "secondary" ? remembered : null;
}
function sessionEntryFromLocation() {
  const fragment = globalThis.location?.hash ?? "";
  const remembered = globalThis.history?.state?.tgSessionInstance;
  if (fragment.startsWith("#tg-session=")) {
    const match = CODEX_LINK_FRAGMENT.exec(fragment);
    const instance = match?.[1] ?? "primary";
    rememberSessionEntry(instance);
    return { instance, ticket: match?.[2] ?? "" };
  }
  if (["primary", "secondary"].includes(remembered)) return { instance: remembered, ticket: "", fromHistory: true };
  // Link previews can preserve the public marker while dropping the fragment.
  if (globalThis.location?.href && new URL(location.href).searchParams.get("from") === "codex") {
    return { instance: "primary", ticket: "", missingFragment: true };
  }
  return null;
}
function readPastedSessionLink(value) {
  try {
    const url = new URL(value.trim());
    const match = CODEX_LINK_FRAGMENT.exec(url.hash);
    if (url.origin === location.origin && url.pathname === "/" && !url.username && !url.password
      && url.searchParams.get("from") === "codex" && match) return { instance: match[1], ticket: match[2] };
  } catch { /* Leave an incomplete link in the form for the player to retry. */ }
  return null;
}
let sessionEntry = sessionEntryFromLocation();
let selectedAgentInstance = sessionEntry?.instance ?? manualAgentInstanceFromHistory() ?? "primary";
let agentSelectionMode = sessionEntry || selectedAgentInstance !== "primary" ? "manual" : "system";
const gameSessionPreferenceKey = () => "tokengold.game-session.last." + selectedAgentInstance;
const SECOND_AGENT_ORIGIN = "http://127.0.0.1:7811";
const API_AGENT_ORIGIN = "http://127.0.0.1:7812";
// 本机单槽不带桌面身份；只有本页肯定激活可建立关联。控制身份仅留在内存。
let agentSeatBinding = null;
let initialSeatBindingId = null;
// Failure notices can outlive the local slot. Keep no credentials or right to act.
let failedSeatNotice = null;
// A departure owns only this page's seat. It never revokes an Origin or another grant.
let seatDeparture = null;
let seatLinkChange = null;
// Only one automatic attempt per page/seat; this is not another authority state.
let automaticSeatAttempt = null;
function cancelAutomaticSeat() {
  if (state.sessionToken !== null) automaticSeatAttempt = {
    session: state.sessionToken, seat: state.seatId, phase: "cancelled",
  };
}
function automaticSeatPhase() {
  return automaticSeatAttempt?.session === state.sessionToken && automaticSeatAttempt?.seat === state.seatId
    ? automaticSeatAttempt.phase : "waiting";
}
function autoSeatEligible() {
  const agent = agentUiView(), me = state.view?.seats.find((seat) => seat.is_viewer);
  return modelViewCurrent() && modelSeatAvailable(state.view) && me.seat_id === state.seatId
    && me.public_scope_reconfirm_reason == null && me.ai?.mode === "ON"
    && gameSessionFitsTable(agent, state.view)
    && state.pendingEntry === null && agent.autoSeatBinding === true && agent.approved === true
    && agent.deviceDriverReady === true && !agent.busy && !agent.seatSlotOccupied
    && state.view.model_connection.state === "unbound" && !currentModelBindingResidual();
}
async function maybeAutoConnectSeat() {
  if (automaticSeatPhase() !== "waiting" || modelBindingBusy || state.studioBusy || !autoSeatEligible()) return;
  const attempt = { session: state.sessionToken, seat: state.seatId, phase: "running" };
  automaticSeatAttempt = attempt; // Fence synchronously before the first await.
  try { await bindModelSeat({ automatic: attempt }); }
  finally {
    if (automaticSeatAttempt === attempt) {
      attempt.phase = agentUiView().driverReady ? "connected" : "stopped";
      if (state.view) renderModelConnection(state.view);
    }
  }
}
function agentRawView() {
  return agentConnection?.snapshot() ?? {
    state: agentLoading ? "loading" : agentLoadError ? "error" : "not_loaded",
    ...(agentLoading || agentLoadError ? { setup: { step: 1, passed: 0 } } : {}),
    busy: agentLoading !== null, reachable: false, approved: false, seat: "unknown",
    checkedAt: null, error: agentLoadError, approvalUrl: null,
    canDisconnect: false, driverReady: false, aiReady: false,
    deviceConnection: false, deviceDriverReady: false, deviceAiReady: false, hostState: "unknown", privateTest: null,
  };
}
function agentUiView(raw = agentRawView()) {
  const binding = agentSeatBinding;
  const ownState = ["validating", "material_accepted_waiting_driver", "active"].includes(raw.seat);
  const associated = binding !== null && binding.agent === agentConnection
    && binding.session === state.sessionToken && binding.seat === state.seatId
    && state.sessionToken !== null && state.seatId !== null && binding.epoch === agentUiEpoch
    && raw.canDisconnect !== false && !["inactive", "in_use"].includes(raw.seat)
    // stale/检查中会隐藏版本，但保留grant与撤销能力；未知不是肯定换版。
    && (raw.approved !== true || raw.busy || !ownState || (raw.seatProfileRevision ?? null) === binding.profileRevision);
  // 本机仍持有旧任务的清理权，不代表当前牌桌仍使用这份授权。即使同席、
  // 同档案版本，其他窗口也可能在断网期间撤销并换发另一份绑定。
  const current = associated && modelViewCurrent() && modelBindingMatches(binding.bindingId);
  const ready = !seatDeparture && current && raw.approved === true && !raw.busy && raw.seat === "active" && raw.driverReady === true;
  const occupied = raw.seatSlotOccupied === true || raw.canRevokeSeat === true || ownState || raw.seat === "in_use";
  return { ...raw,
    seatFailure: raw.approved && !raw.busy && raw.seat === "inactive" && raw.seatFailure
      && failedSeatNotice?.epoch === agentUiEpoch && failedSeatNotice.agent === agentConnection
      && modelViewCurrent() && modelBindingMatches(failedSeatNotice.bindingId) ? raw.seatFailure : "",
    seat: current ? raw.seat : occupied ? "in_use" : raw.seat,
    seatSlotOccupied: occupied,
    canRevokeSeat: associated && raw.canRevokeSeat === true,
    driverReady: ready,
    aiReady: ready && raw.aiReady === true,
    seatProfileRevision: ready ? raw.seatProfileRevision ?? null : null,
    seatUsage: ready ? raw.seatUsage ?? null : null,
    privateTest: raw.privateTest?.scope === "seat" && !ready ? null : raw.privateTest,
  };
}
function canStartEntryConnection(view) {
  return sessionEntry?.ticket !== "" && !view.busy && !modelBindingBusy && !view.approvalUrl && !view.canDisconnect
    && !view.seatSlotOccupied && ["not_loaded", "idle", "available", "disconnected"].includes(view.state);
}
function needsSessionLink(view) {
  return sessionEntry?.ticket === "" && !view.canDisconnect && !view.approvalUrl && !view.busy;
}

// 已有席位的状态核对不得变成选会话、重新接入或重发模型请求。
function agentPrimaryAction(view) {
  if (view.seatSlotOccupied && !view.canDisconnect) return "authorize";
  if (view.writerRetryId && !view.seatSlotOccupied) return "retryGameSession";
  if (view.seatSlotOccupied || (view.canDisconnect && !view.approved && !view.reachable)) return "check";
  return "connect";
}

function seatNeedsCheck(agent, view) {
  return !!agent && !agent.driverReady && !!(agent.seatSlotOccupied || agent.seatFailure) && !view?.model_adapter?.attached
    && modelBindingMatches(view?.model_connection?.binding_id) && !modelBindingBusy && !seatDeparture
    && (agent.state === "checking" || (!agent.busy && (!agent.approved || !agent.canRevokeSeat)));
}

// The room knows the binding, but a reloaded page does not own the local
// controls. Never infer an active driver from an existing table binding.
function seatRecoveryOffered(agent, view) {
  return !seatDeparture && !modelBindingBusy && !agent.busy && !agent.canRevokeSeat
    && !agent.seatFailure && !agentRawView().seatSlotOccupied && !view?.model_adapter?.attached
    && modelViewCurrent() && modelBindingMatches(initialSeatBindingId)
    && view?.model_connection?.binding_id === initialSeatBindingId
    && (!sessionEntry || sessionEntry.fromHistory === true || agent.approved === true);
}

function deviceHostName(view) {
  const names = { codex: "Codex", codex_app_server: "Codex", claude_code: "Claude Code", api: "自定义模型 API" };
  for (const host of [view.gameSession?.host, view.companion?.host, view.gameCatalog?.host, view.privateTest?.scope === "device" && view.privateTest.runtime?.host]) {
    if (Object.hasOwn(names, host)) return names[host];
  }
  return "";
}

function sessionRoute(current, source, host = null) {
  if (!current) {
    return host === "api"
      ? "私测只发固定问候，不含任何牌局信息。入桌后，房主可记录搭档型号。"
      : "";
  }
  if (current.state === "desktop_test_only") return "桌面转发 · 仅可测试，暂不能上桌。";
  if (current.state === "desktop_game") return "桌面转发（实验） · 私测消息发到这段聊天，网页按本次回复更新。牌局只转发牌况、快捷提问和表情提示，不转发自由聊天、人格或模块。";
  if (current.host === "claude_code") return "独立 Claude Code 游戏会话 · 在网页查看回复。";
  if (current.host !== "codex") return "";
  if (source === "game_session") return "指定的 Codex 游戏会话 · 网页会接收回复，桌面聊天可能不会实时刷新。";
  if (source === "bound_session") return "独立游戏会话 · 只跟随原聊天的模型和强度，测试和牌局消息不会发回原聊天。";
  return source === "host_default" ? "独立游戏会话 · 在网页查看回复，不会同步到工作聊天。" : "";
}

function renderDeviceDetails(view, deviceReady, deviceTest, hostName) {
  const settings = deviceReady ? view.companion?.settings : null;
  const waiting = view.busy ? "正在确认" : "等待连接";
  const current = deviceReady ? view.gameSession : null;
  const apiCompanion = deviceReady && view.companion?.host === "api";
  const adopted = settings?.source === "game_session";
  const type = view.gameAssignment ?? (deviceReady && current ? "resumed" : agentSelectionMode);
  el("agent-detail-type").textContent = { system: "系统分配", manual: "手动连接", resumed: "恢复的连接" }[type];
  el("agent-detail-host").textContent = view.writerRetryId ? "Codex · 未连接" : hostName || (deviceReady ? "载体未报告名称" : waiting);
  el("agent-detail-game-session").textContent = current
    ? adopted ? view.companion.sourceSessionLabel || "自建游戏会话"
      : current.state === "awaiting_first_turn" ? "游戏会话（首次发言时建立）"
        : current.state === "resume_on_play" ? "游戏会话（首次发言时恢复）" : "游戏会话已连接"
    : apiCompanion ? "无游戏会话（每次独立 API 请求）"
      : view.writerRetryId ? "原会话被占用" : view.gameCatalog ? "等待选择" : deviceReady ? "助手未报告会话 ID" : waiting;
  el("agent-game-session-id").hidden = !current;
  el("agent-game-session-id").textContent = current?.session_id ?? "";
  const route = el("agent-detail-route");
  route.textContent = sessionRoute(current, settings?.source, apiCompanion ? "api" : null);
  route.hidden = !route.textContent;
  const bound = settings?.source === "bound_session";
  el("agent-detail-source-label").textContent = bound ? "跟随的 Codex 会话" : "模型来源";
  el("agent-detail-source").textContent = !deviceReady ? waiting : bound
    ? view.companion.sourceSessionLabel || "发起链接的会话（未报告名称）"
    : adopted ? "跟随游戏会话" : apiCompanion ? "本机 API 终端配置" : settings?.source === "host_default" ? "本机默认配置" : "载体未报告";

  const model = deviceTest?.runtime ?? settings;
  const value = item => item && item !== "unknown" ? item : deviceReady ? "载体未报告" : waiting;
  el("agent-detail-model-label").textContent = deviceTest ? "本次响应模型" : "连接时的模型";
  el("agent-detail-model").textContent = value(model?.model);
  el("agent-detail-effort").textContent = apiCompanion && (!model?.reasoning_effort || model.reasoning_effort === "unknown")
    ? "不适用（API 独立请求）" : value(model?.reasoning_effort);
  el("agent-detail-provider-row").hidden = !deviceTest;
  el("agent-detail-provider").textContent = deviceTest ? value(model.model_provider) : "";
  el("agent-detail-latency").textContent = deviceTest ? deviceTest.response_elapsed_ms + " 毫秒"
    : view.sessionTestWaiting ? "等待本次回复"
    : view.state === "testing" && view.setup?.step === 4 ? "正在核对测试状态"
    : (view.state === "error" || view.error) && view.setup?.step === 4 ? "未收到有效回复" : "尚无本次回复";
}

function renderGameSessions(view) {
  const panel = el("agent-game-session-panel");
  const catalog = view.gameCatalog, current = view.gameSession, choice = el("agent-game-session-choice");
  const adoptable = catalog?.adoptableId;
  const canChange = !view.seatSlotOccupied;
  const items = !adoptable ? catalog?.sessions ?? [] : [];
  const disabled = !catalog || view.busy || modelBindingBusy || !canChange;
  if (adoptable && !current) el("agent-manual-connection").open = true;
  panel.hidden = !catalog || !!adoptable || !canChange;
  if (catalog && (choice.options.length !== items.length || items.some((item, index) => item.key !== choice.options[index].value))) {
    const previous = choice.value;
    choice.replaceChildren(...items.map(item => new Option(item.session_id
      + (item.state === "resume_pending" ? " · 待确认" : item.state === "awaiting_first_turn" ? " · 待首次发言" : ""), item.key)));
    choice.value = items.find(item => item.key === previous)?.key
      ?? items.find(item => item.session_id === current?.session_id)?.key ?? items[0]?.key ?? "";
  }
  const hasChoices = items.length > 0, needsGame = !!catalog && !current && canChange && !adoptable;
  const testNeedsReconnect = needsGame && hasChoices && view.setup?.step === 4 && !!view.error;
  const guidedCreate = needsGame && agentSelectionMode === "system" && !testNeedsReconnect && !hasChoices;
  if (needsGame && hasChoices) el("agent-manual-connection").open = true;
  const stateMessage = el("agent-game-session-state");
  stateMessage.hidden = !view.writerRetryId && (!needsGame || testNeedsReconnect);
  stateMessage.textContent = stateMessage.hidden ? "" : view.writerRetryId
    ? "待重试的 Codex 会话 · " + view.writerRetryId
    : hasChoices && !guidedCreate
    ? "请选择要恢复的对战会话，或创建新会话。不会自动接入其他聊天。"
    : "没有可自动恢复的游戏会话。你可以确认创建，或从「手动连接」选择。";
  el("agent-game-session-picker").hidden = !hasChoices;
  el("agent-game-session-resume").hidden = !hasChoices;
  el("agent-manual-game-session-create").hidden = !catalog;
  el("agent-game-session-create").hidden = !guidedCreate;
  el("agent-adopt-game-session").hidden = !adoptable || !!current || !canChange;
  el("agent-adopt-session-id").textContent = adoptable && !current ? adoptable : "";
  for (const control of [choice, el("agent-game-session-resume"), el("agent-manual-game-session-create"),
    el("agent-game-session-create"), el("agent-game-session-adopt")]) control.disabled = disabled;
  const saved = catalog?.sessions.find(item => item.session_id === current?.session_id);
  if (saved && (!sessionEntry || adoptable)) {
    const key = gameSessionPreferenceKey();
    if (readLocalPreference(key) !== saved.key) writeLocalPreference(key, saved.key);
  }
}

function companionSummary(view) {
  const name = deviceHostName(view) || "AI";
  const profile = view.companion?.profile ?? (view.profileRevision === 0 ? "default" : view.profileRevision > 0 ? "saved" : "unknown");
  if (view.seatSlotOccupied && !view.driverReady) return `${name} 已连接 · 本机已有席位在使用`;
  return `${name} 已连接 · ${profile === "default" ? "使用默认搭档" : profile === "saved" ? "已保存自定义搭档" : "可直接入桌"}`;
}

// The input is a draft for one destination. The rendered exchange is a
// completed, verified operation and must not follow edits to that draft.
let testDraftTarget = null, privateCopyEpoch = 0;
function renderPrivateTest(view, result) {
  const session = view.gameSession;
  const target = session ? [selectedAgentInstance, session.host, session.session_id].join("/") : null;
  if (target || !view.busy) {
    if (testDraftTarget && target !== testDraftTarget) {
      const input = el("agent-test-message");
      input.value = input.defaultValue;
      input.setCustomValidity?.("");
    }
    testDraftTarget = target;
  }
  const panel = el("agent-private-result"), button = el("agent-copy-reply");
  const sent = result?.inGameSession ? result.requestText : null;
  const runtime = result?.runtime;
  const display = (id, value) => {
    const node = el(id);
    if (node.textContent !== value) node.textContent = value;
  };
  if (!result || panel.hidden || el("agent-test-reply").textContent !== result.text) {
    privateCopyEpoch++;
    display("agent-copy-status", "");
    button.disabled = !result;
  }
  panel.hidden = !result;
  el("agent-test-outgoing").hidden = !sent;
  display("agent-test-sent-label", sent ? "本次发送" : "");
  display("agent-test-sent", sent || "");
  const isApiRuntime = runtime?.host === "api";
  display("agent-test-reply-label", !result ? "" : result.inGameSession ? "游戏会话回复"
    : isApiRuntime ? "API 私测回复"
    : result.scope === "device" ? "设备私有 AI" : "本席私有 AI");
  display("agent-test-reply", result?.text ?? "");
  display("agent-test-meta", !result ? ""
    : isApiRuntime
      ? ["自定义模型 API", runtime.model_provider, runtime.model].filter(item => item && item !== "unknown").join(" / ")
        + " · " + result.response_elapsed_ms + " 毫秒 · 仅本人可见 · 仅发固定问候（不含底牌或牌况）· 按你的 API 服务计费，不等于实战验收"
      : [runtime.host, runtime.model_provider, runtime.model, runtime.reasoning_effort].join(" / ")
        + " · " + result.response_elapsed_ms + " 毫秒 · 仅本人可见 · 已消耗宿主额度，不等于实战验收");
  display("agent-copy-reply", result ? "复制回复原文" : "");
}
el("agent-copy-reply").addEventListener("click", async () => {
  const button = el("agent-copy-reply"), view = agentUiView();
  const result = view.privateTest;
  if (button.disabled || el("agent-private-result").hidden || !result?.text ||
      !(result.scope === "device" ? view.deviceAiReady : view.aiReady) ||
      result.text !== el("agent-test-reply").textContent) return;
  const epoch = ++privateCopyEpoch;
  button.disabled = true;
  let message;
  try {
    await navigator.clipboard.writeText(result.text);
    message = "已复制回复";
  } catch { message = "请选中回复文字手动复制"; }
  if (epoch === privateCopyEpoch) {
    el("agent-copy-status").textContent = message;
    button.disabled = false;
  }
});
function renderAgentConnection(view) {
  if (!view.busy && view.approved && view.seat === "inactive" && view.seatFailure && agentSeatBinding) {
    const { agent, epoch, bindingId } = agentSeatBinding;
    failedSeatNotice = { agent, epoch, bindingId };
  } else if (view.canDisconnect === false || (!view.busy && view.approved && !view.seatFailure)) {
    failedSeatNotice = null;
  }
  // 槽位已消失/换主或本机授权结束时丢弃旧证明；单独status永不创建关联。
  if (agentSeatBinding && (!view.busy && (["inactive", "in_use"].includes(view.seat)
    || view.canDisconnect === false || (view.approved === true && ["active", "material_accepted_waiting_driver"].includes(view.seat)
      && (view.seatProfileRevision ?? null) !== agentSeatBinding.profileRevision)))) agentSeatBinding = null;
  view = agentUiView(view);
  usagePanel?.render(view, modelBindingBusy);
  if (state.pendingEntry) renderEntryAiChoice();
  if (state.view) updateCounter();
  if (view.driverReady) {
    const binding = agentSeatBinding;
    void playerPanel?.recordPartner(state.seatId, view.companion?.host,
      view.companion?.settings?.model || (view.privateTest?.scope === "seat" && view.privateTest.runtime?.model),
      () => binding === agentSeatBinding && !seatDeparture && modelViewCurrent() && modelBindingMatches(binding.bindingId));
  }
  renderStudioVersions(view);
  if (state.view !== null) {
    renderModelConnection(state.view);
    if (el("seats").childElementCount) renderSeats(state.view);
  }
  const states = {
    not_loaded: "未检查", loading: "加载连接组件", idle: "未连接", checking: "正在检查", connecting: "正在连接",
    available: "本机可达", authorizing: "确认网页授权", approval_required: "需要本机批准", waiting: "等待本机批准",
    authorized: "网页已授权", stale: "需要重新检查", disconnecting: "正在断开",
    activating: "正在接入本席", resuming: "正在恢复本席控制", testing: "正在测试 AI 响应",
    profile_read: "读取本机档案", profile_save: "保存本机档案", profile_restore: "恢复档案旧版", revoking: "撤销本席",
    disconnected: "已断开", error: "连接未完成",
  };
  // 检查/断开进行中不沿用上一次绿色结果；否则用户会看到“已授权”而请求仍未完成。
  const fresh = !view.busy && view.state !== "stale" && view.state !== "error";
  const reachable = view.reachable && fresh, approved = view.approved && fresh;
  const seatReady = approved && ["material_accepted_waiting_driver", "active"].includes(view.seat);
  const driverReady = seatReady && view.driverReady === true;
  const aiReady = driverReady && view.aiReady === true;
  const deviceDriverReady = approved && view.deviceDriverReady === true;
  const deviceAiReady = deviceDriverReady && view.deviceAiReady === true && view.privateTest?.scope === "device";
  const testFailed = view.setup?.step === 4 && (view.state === "error" || !!view.error);
  const reconnectHost = testFailed && view.setup.passed === 2;
  const testingSession = view.state === "testing" && view.approved && !!view.gameSession;
  const hostName = deviceHostName(view);
  renderDeviceDetails(view, deviceDriverReady || testingSession, deviceAiReady ? view.privateTest : null, hostName);
  renderGameSessions(view);
  const startsConnection = canStartEntryConnection(view);
  const isApiSelected = view.companion?.host === "api" || selectedAgentInstance === "api";
  el("entry-ai-status").textContent = deviceDriverReady ? companionSummary(view)
    : startsConnection ? (sessionEntry ? "从指定的 Codex 会话进入，连接设置会显示可用选项。"
      : selectedAgentInstance === "api" ? "已选自定义模型 API（127.0.0.1:7812）。请先在终端启动 API 助手再到设置连接，也可以先手动打牌。"
      : "可带上已登录的 Codex、Claude Code，或在设置中手动连接自定义模型 API，也可以先手动打牌。")
      : states[view.state] ?? "请查看连接状态";
  el("entry-ai-status").dataset.state = deviceDriverReady ? "ready" : "pending";
  el("entry-ai-connect").hidden = deviceDriverReady;
  el("entry-ai-connect").textContent = startsConnection ? "连接我的 AI" : "查看连接状态";
  el("entry-ai-customize").hidden = !deviceDriverReady;
  el("agent-optional-test").hidden = !deviceDriverReady && !driverReady && view.state !== "testing";
  el("agent-test-message-label").hidden = !view.gameSession;
  el("agent-to-game").className = deviceDriverReady ? "primary" : "ghost";
  el("agent-test-ai").textContent = deviceAiReady ? "再次测试 AI 响应" : "测试 AI 响应";
  const missingSessionLink = needsSessionLink(view);
  const primary = agentPrimaryAction(view);
  el("agent-connect").hidden = missingSessionLink || deviceDriverReady || (!!view.gameCatalog && !reconnectHost && primary === "connect") || !!view.approvalUrl || view.state === "testing";
  el("agent-connect").textContent = primary === "retryGameSession" ? "重试此会话"
    : primary === "authorize" ? "重新授权网页" : primary === "check" ? "检查助手"
    : reconnectHost ? "重新连接载体" : view.gameSessions && view.canDisconnect ? "连接游戏会话" : "连接我的 AI";
  el("agent-test-cost").textContent = view.gameSession
    ? "向当前游戏会话发送一条测试消息，消耗一次宿主额度。回复仅你可见。"
    : isApiSelected
      ? "仅发送一条固定连接问候（不含底牌或牌况），按你的 API 服务计费。回复仅你可见。"
      : "调用一次模型，消耗宿主额度。回复仅你可见。";
  el("agent-disconnect").hidden = !view.canDisconnect;
  el("agent-status-chip").dataset.state = deviceAiReady ? "ready" : "pending";
  el("agent-status-chip").textContent = view.writerRetryId ? "会话被占用"
    : missingSessionLink ? "等待完整链接" : deviceAiReady ? "AI 已响应"
    : testFailed ? "AI 测试未完成" : deviceDriverReady ? "载体已连接 · AI 待验证"
      : view.sessionTestWaiting ? "等待会话回复" : view.gameCatalog ? "等待选择游戏会话" : states[view.state] ?? "未连接";
  el("agent-wizard").setAttribute("aria-busy", String(view.busy));
  const driverPending = reconnectHost ? "上次已接通 · 需要重新连接" : approved && !view.deviceConnection
    ? "本机助手尚未配置设备载体" : "授权后自动识别载体";
  const steps = [
    ["agent-step-local", reachable, "检查本机助手和浏览器配对能力", "正在检查本机组件", "助手已运行 · 配对组件可用"],
    ["agent-step-origin", approved, "允许当前网页使用助手", "等待本机授权", "此网页已获授权"],
    ["agent-step-driver", deviceDriverReady, view.gameCatalog ? "已识别 " + hostName + " · 等待选择会话" : driverPending, "正在准备载体或游戏会话", hostName ? "已连接 " + hostName : "已连接 · 载体名称未上报"],
    ["agent-step-ai", deviceAiReady, "等待你发起响应测试", view.sessionTestWaiting ? "正在等待模型回复" : "正在核对测试状态", "已收到本次模型回复"],
  ];
  let count = 0;
  for (const [index, [id, confirmed, pending, working, complete]] of steps.entries()) {
    const number = index + 1;
    const passed = confirmed || (view.setup?.passed ?? 0) >= number;
    const current = view.setup?.step === number;
    const failed = current && (view.state === "error" || (number === 4 && testFailed));
    const active = current && (view.busy || view.state === "approval_required");
    if (passed) count++;
    const row = el(id);
    row.dataset.state = passed ? "pass" : failed ? "error" : active ? "active" : "pending";
    row.querySelector("span").textContent = passed ? "✓" : failed ? "!" : String(number);
    row.querySelector("small").textContent = passed ? complete : failed ? "未通过，请查看下方提示" : active ? working : pending;
    if (active && !passed) row.setAttribute("aria-current", "step");
    else row.removeAttribute("aria-current");
  }
  el("agent-progress").value = count;
  el("agent-progress-label").textContent = `${count} / ${steps.length}`;
  el("agent-progress").textContent = `${count} / ${steps.length}`;
  const controlBusy = view.busy || modelBindingBusy;
  el("agent-device-link").href = view.deviceUrl ?? (selectedAgentInstance === "secondary"
    ? SECOND_AGENT_ORIGIN + "/" : selectedAgentInstance === "api" ? API_AGENT_ORIGIN + "/" : "http://127.0.0.1:7810/");
  el("agent-instance").value = selectedAgentInstance;
  el("agent-instance").disabled = !!sessionEntry || controlBusy || state.studioBusy || (agentConnection !== null && view.canSelectAgent !== true);
  const offerRecovery = seatRecoveryOffered(view, state.view);
  el("agent-model-source").textContent = offerRecovery ? "本席已绑定 AI。可在下方恢复本席控制，不用重新连接游戏会话。"
    : missingSessionLink ? (view.sessionLinkSpent
    ? "已尝试配对。请粘贴新链接，或在「手动连接」选择不用会话链接。" : CODEX_LINK_MISSING)
    : isApiSelected ? "本机 API 搭档 · 密钥只发给你指定的模型服务商，用于请求鉴权。网页和房主都收不到密钥。"
    : "连接后，牌桌 AI 回复会使用宿主额度。";
  const canChooseLink = canImportSessionLink(view);
  const apiInUse = isApiSelected && !sessionEntry && (view.canDisconnect || view.seatSlotOccupied);
  el("agent-session-link-form").hidden = !!apiInUse;
  el("agent-session-help").hidden = !!apiInUse || (!!sessionEntry?.ticket && !view.error);
  el("agent-instance-help").textContent = apiInUse
    ? "此页使用本机 API 助手。切换前请先断开本网页授权。"
    : view.canDisconnect || view.seatSlotOccupied ? "如需切换助手，请先断开当前网页授权。"
    : isApiSelected ? "在个人终端启动 API 助手（好友包 05-AI.cmd 选 6，或源码运行 node src/run-api-agent.cjs）。密钥仅在终端输入。"
    : "已有 Codex 游戏会话可粘贴链接。使用自己的模型服务，请选「自定义模型 API」。";
  el("agent-import-session-link").disabled = !canChooseLink;
  el("agent-session-link").disabled = !canChooseLink;
  el("agent-clear-session-link").hidden = !sessionEntry;
  el("agent-clear-session-link").disabled = !canChooseLink;
  const linkFeedback = el("agent-session-link-feedback");
  if (view.canDisconnect || view.seatSlotOccupied) {
    linkFeedback.textContent = view.seatSlotOccupied ? "需要更换会话时，先在手间处理原来的本席连接。"
      : "更换会话链接前，请先断开本网页授权。";
    linkFeedback.dataset.locked = "true";
  } else if (linkFeedback.dataset.locked === "true") {
    linkFeedback.dataset.locked = "false";
    linkFeedback.textContent = sessionEntry ? "原链接只能使用一次，请粘贴新链接，或选择不用会话链接。"
      : "从对应的 Codex 聊天复制完整连接链接。";
  }
  el("agent-manual-connect").textContent = selectedAgentInstance === "api" ? "连接 API 助手" : "查找游戏会话";
  el("agent-manual-connect").hidden = missingSessionLink || !!view.gameCatalog || deviceDriverReady || !!view.writerRetryId;
  el("agent-manual-connect").disabled = controlBusy || !!view.approvalUrl || primary !== "connect" || state.studioBusy;
  el("agent-connect").disabled = controlBusy;
  el("agent-check").disabled = controlBusy;
  el("agent-disconnect").disabled = controlBusy || !view.canDisconnect;
  el("agent-test-ai").disabled = controlBusy || (!deviceDriverReady && !driverReady);
  el("agent-test-message").disabled = controlBusy || !deviceDriverReady;
  const rawSeat = agentRawView();
  el("agent-seat-status").textContent = `本席状态（不计入设备进度）：${aiReady ? "本席私测通过"
    : driverReady ? "本席 AI 已接入" : seatReady ? "本席材料已通过，等待驱动"
      : rawSeat.seatSlotOccupied && !rawSeat.canRevokeSeat ? "旧任务待清理，先核对原席授权和本机清理提示"
      : view.seat === "in_use" ? "原任务与本席的关联待核对，请先查看本席连接状态" : "尚未接入本席"}。`;
  el("agent-cancel").hidden = !controlBusy && view.approvalUrl === null;
  el("agent-approval").hidden = view.approvalUrl === null;
  if (view.approvalUrl) el("agent-approval-link").href = view.approvalUrl;
  else el("agent-approval-link").removeAttribute("href");
  el("agent-wait").disabled = view.busy;
  el("agent-error").textContent = view.error;
  el("agent-error").hidden = view.error === "";
  el("agent-checked-at").textContent = view.checkedAt === null ? ""
    : `上次核对本机状态：${new Date(view.checkedAt).toLocaleTimeString()}。已授权页面约每20秒检查，前台已接入的席位约每3秒核对用量。超过30秒未确认不沿用绿色。`;
  el("agent-feedback").textContent = {
    not_loaded: isApiSelected
      ? "请先在个人终端启动 API 助手（好友包 05-AI.cmd 选 6，或源码运行 node src/run-api-agent.cjs），再点「连接我的 AI」完成本机授权。"
      : "首次连接时，在本机确认页允许这个网页使用你的助手。",
    loading: "正在加载连接组件……可以停止等待，不影响牌桌操作。",
    idle: isApiSelected
      ? "请先在个人终端启动 API 助手（好友包 05-AI.cmd 选 6，或源码运行 node src/run-api-agent.cjs），再点「连接我的 AI」完成本机授权。"
      : "首次连接时，在本机确认页允许这个网页使用你的助手。",
    checking: "正在检查本机助手和已有网页授权……",
    connecting: view.setup?.step === 3 ? "正在连接本机助手报告的载体。" : "正在检查本机组件和网页授权。",
    authorizing: "正在恢复网页授权，只配对和检查状态，不准备或替换模型任务……",
    resuming: "正在核验并转交原本席控制，不重启或重新测试模型……",
    available: isApiSelected
      ? "本机 API 助手已运行。点击「连接我的 AI」，在本机确认页批准此网页。"
      : "本机助手可达。点击连接我的 AI，批准此网页并准备设备连接。",
    approval_required: "还差一步，请打开本机确认页。",
    waiting: "等待本机确认，允许连接后回到这个页面。",
    authorized: deviceDriverReady
      ? view.gameSession?.state === "desktop_test_only" ? "Codex 桌面会话已连接，可在设置页测试响应。牌桌 AI 需要独立游戏会话。"
        : view.gameSession?.state === "desktop_game" ? (view.companionCards
          ? "Codex 桌面会话已连接，可带入本机德扑和炸金花。快捷提问和表情会转为互动提示。"
          : "Codex 桌面会话已连接，可带入本机德扑。更新本机助手后可支持炸金花。")
        : view.companion?.host === "api"
          ? companionSummary(view) + (deviceAiReady ? "。" : "。可直接入桌，或按需测试连通（仅发固定问候）。")
          : companionSummary(view) + (deviceAiReady ? "。" : "。现在可以测试 AI 响应，也可以直接入桌。")
      : view.hostState === "in_use" ? "网页已批准，设备 AI 正由其他连接使用。"
        : reconnectHost ? "本机与网页授权仍有效。重新连接游戏会话后可再次测试。"
          : view.gameCatalog ? "网页已授权。请选择游戏会话。"
          : view.deviceConnection ? "网页已批准，请点击连接我的 AI 准备设备宿主。"
          : "网页已批准。当前本机助手未提供设备连接能力；本席接入可使用下方高级连接。",
    testing: view.sessionTestWaiting ? "正在查看当前游戏会话的本次回复。" : testingSession
      ? "正在向当前游戏会话提交测试消息……"
      : isApiSelected ? "正在向你的 API 服务发送固定问候测试……本次按你的 API 服务计费。"
      : "正在进行私有 AI 测试……这次响应会消耗宿主额度。",
    stale: "连接状态需要更新。请在「高级连接与诊断」中点「检查连接」。",
    disconnecting: "正在撤销这个网页的本机授权……",
    disconnected: "本机助手已撤销这个网页的授权。手动牌桌连接和历史公开消息保持原状。",
    error: view.writerRetryId ? "重试只连接原会话，不发测试消息，也不自动接入当前牌桌。"
      : reconnectHost ? "本机连接和网页授权仍有效。重新连接载体后，可以入桌或再次测试 AI 响应。"
      : isApiSelected ? "未连上本机 API 助手（127.0.0.1:7812）。请先在个人终端运行 05-AI.cmd（选 6）或 node src/run-api-agent.cjs，再重试或展开「高级连接与诊断」。"
      : "连接未完成。你可以查看提示，或展开「高级连接与诊断」。",
  }[view.state] ?? "请检查连接。";
  if (offerRecovery && ["idle", "not_loaded", "available"].includes(view.state)) {
    el("agent-feedback").textContent = "恢复前原助手仍可能发言并消耗额度。恢复控制不会重复测试。";
  }
  if (isApiSelected && !view.busy && rawSeat.seatSlotOccupied) {
    if (driverReady && testFailed) {
      el("agent-feedback").textContent = "这次私测没有成功。本席 API 搭档仍在运行，后续牌桌请求可能计费。可在牌桌关闭本席 AI 或撤销连接。";
    } else if (!driverReady && !offerRecovery) {
      el("agent-feedback").textContent = "尚未确认本席 API 已停止，仍可能产生费用。请检查连接或在牌桌关闭本席 AI。";
    }
  }
  renderPrivateTest(view, (view.privateTest?.scope === "device" ? deviceAiReady : aiReady) ? view.privateTest : null);
}
async function loadAgentConnection() {
  if (agentConnection) return agentConnection;
  if (!agentLoading) {
    const epoch = agentUiEpoch;
    let cancelled = false, timer, rejectLoading;
    const timeout = new Promise((_, reject) => {
      rejectLoading = reject;
      timer = setTimeout(() => {
        cancelled = true;
        reject(new Error("agent_module_timeout"));
      }, 5_000);
    });
    const loading = {
      promise: null,
      cancel() { cancelled = true; rejectLoading(new Error("agent_module_cancelled")); },
    };
    loading.promise = Promise.race([
      import("/agent-connection.mjs").then(({ AgentConnection }) => {
        if (cancelled || epoch !== agentUiEpoch) throw new Error("agent_module_cancelled");
        let local;
        const agentOrigin = selectedAgentInstance === "secondary" ? SECOND_AGENT_ORIGIN
          : selectedAgentInstance === "api" ? API_AGENT_ORIGIN : undefined;
        local = new AgentConnection({ autoRefresh: true, sessionTicket: sessionEntry?.ticket ?? null,
          ...(agentOrigin ? { agentOrigin } : {}), onChange: (view) => {
          if (agentConnection === local) {
            if (sessionEntry && view.sessionLinkSpent) sessionEntry.ticket = "";
            renderAgentConnection(view);
          }
        } });
        agentSeatBinding = null;
        agentConnection = local;
        return agentConnection;
      }),
      timeout,
    ]).finally(() => {
      clearTimeout(timer);
      if (agentLoading === loading) agentLoading = null;
    });
    agentLoading = loading;
    renderAgentConnection(agentUiView());
  }
  return agentLoading.promise;
}
async function runAgentAction(action, ...args) {
  if (agentLoading || seatDeparture || modelBindingBusy) return;
  const epoch = agentUiEpoch;
  agentLoadError = "";
  el("agent-connect").disabled = true;
  el("agent-check").disabled = true;
  try {
    const connection = await loadAgentConnection();
    if (epoch === agentUiEpoch) {
      const view = agentUiView();
      if (action === "testAiResponse" && !view.deviceDriverReady && !view.driverReady) return;
      if ((action === "connect" || action === "retryGameSession") && agentPrimaryAction(view) !== action) return;
      const inspectOnly = action === "authorize" || action === "retryGameSession" || (action === "check" && (view.seatSlotOccupied
        || view.statusRetryPending || modelBindingMatches(state.view?.model_connection?.binding_id)));
      if (inspectOnly) cancelAutomaticSeat();
      if (action === "disconnect") { cancelAutomaticSeat(); agentSeatBinding = null; }
      await connection[action](...args);
      if (!inspectOnly && action !== "disconnect" && epoch === agentUiEpoch) void maybeAutoConnectSeat();
    }
  } catch {
    if (epoch !== agentUiEpoch) return;
    agentLoadError = "连接组件未能完成加载或初始化。请重试，或使用高级手动连接。";
    renderAgentConnection({ ...agentUiView(), state: "error", busy: false, error: agentLoadError });
  } finally {
    if (epoch === agentUiEpoch && !agentConnection?.snapshot().busy) {
      // A completed device action can already have started automatic seat
      // entry. Its own completion must not clear that operation's UI fence.
      el("agent-connect").disabled = modelBindingBusy;
      el("agent-check").disabled = modelBindingBusy;
    }
  }
}
el("agent-instance").addEventListener("change", () => {
  if (sessionEntry) { el("agent-instance").value = selectedAgentInstance; return; }
  const next = el("agent-instance").value;
  if (!["primary", "secondary", "api"].includes(next) || modelBindingBusy || state.studioBusy || agentLoading
    || (agentConnection && agentConnection.snapshot().canSelectAgent !== true)) {
    el("agent-instance").value = selectedAgentInstance;
    return;
  }
  if (next !== selectedAgentInstance) {
    agentSelectionMode = next !== "primary" ? "manual" : "system";
    selectAgentInstance(next, null);
  }
});
function selectAgentInstance(next, entry) {
  patternProposal = null;
  el("pattern-proposal").hidden = true;
  const previous = agentConnection;
  studioDraftsByDevice.set(selectedAgentInstance, { content: studioEditorContent(), revision: state.studioEditRevision,
    cleanRevision: state.studioCleanRevision });
  agentConnection = null; agentSeatBinding = null; selectedAgentInstance = next;
  sessionEntry = entry;
  if (!entry) rememberManualAgentInstance(next);
  const ownDraft = studioDraftsByDevice.get(next);
  state.studioEditRevision = ownDraft?.revision ?? 0;
  state.studioCleanRevision = ownDraft?.cleanRevision ?? 0;
  state.profileLoaded = false; state.savedProfile = null;
  setStudioEditor(ownDraft?.content ?? profileRules.defaultProfileContent());
  // Old callbacks must not replace the connection for the new selection.
  agentUiEpoch++; agentLoadError = ""; previous?.close();
  inspectedVersion = null; profileLab?.clear();
  el("ai-studio-status").textContent = "已切换助手。连接后可读取该助手保存的档案。";
  el("model-connection-feedback").textContent = "已切换本机助手，请检查并连接后再接入本席。";
  el("model-connection-error").textContent = ""; el("model-connection-error").hidden = true;
  renderAgentConnection(agentRawView());
}
function canImportSessionLink(view) {
  return !agentLoading && !seatDeparture && !modelBindingBusy && !state.studioBusy
    && !view.busy && !view.seatSlotOccupied && !view.approvalUrl && !view.canDisconnect
    && (!agentConnection || view.canSelectAgent === true);
}
el("agent-clear-session-link").addEventListener("click", () => {
  if (!sessionEntry || !canImportSessionLink(agentUiView())) return;
  rememberSessionEntry(null);
  el("agent-session-link").value = "";
  agentSelectionMode = selectedAgentInstance !== "primary" ? "manual" : "system";
  selectAgentInstance(selectedAgentInstance, null);
  el("agent-session-link-feedback").textContent = "已清除本页链接。可以选本机助手，也可以重新粘贴。";
  el("agent-instance").focus();
});
el("agent-session-link-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!canImportSessionLink(agentUiView())) return;
  const input = el("agent-session-link");
  const feedback = el("agent-session-link-feedback");
  const entry = readPastedSessionLink(input.value);
  if (!entry) {
    feedback.textContent = "请粘贴发给这张牌桌的完整链接。链接末尾应保留 #tg-session= 开头的授权部分。";
    return;
  }
  input.value = "";
  rememberSessionEntry(entry.instance);
  agentSelectionMode = "manual";
  selectAgentInstance(entry.instance, entry);
  feedback.textContent = "已读取链接。请继续完成授权和会话确认。";
  void connectDevice(true);
});
function connectDevice(manual = false) {
  if (needsSessionLink(agentUiView())) return;
  agentSelectionMode = manual || sessionEntry || selectedAgentInstance !== "primary" ? "manual" : "system";
  if (agentSelectionMode === "manual") el("agent-manual-connection").open = true;
  return runAgentAction("connect", {
    automatic: agentSelectionMode === "system", preferredKey: readLocalPreference(gameSessionPreferenceKey()),
  });
}
el("agent-connect").addEventListener("click", () => {
  const action = agentPrimaryAction(agentUiView());
  if (action === "connect") return connectDevice();
  return runAgentAction(action);
});
el("agent-manual-connect").addEventListener("click", () => { void connectDevice(true); });
el("entry-ai-connect").addEventListener("click", () => {
  selectWorkspace("settings");
  selectSettingsTab("connection");
  el("connection-title").focus();
  if (canStartEntryConnection(agentUiView())) void connectDevice();
});
function returnToRoom() {
  selectWorkspace("game");
  if (state.sessionToken !== null) return el("nav-game").focus();
  if (state.pendingEntry) return el("scope-title").focus();
  if (renderReceipt()) return el("receipt-find").focus();
  if (roomPage === "join" && !el("join-code").value.trim()) return el("join-code").focus();
  const nickname = el(roomPage + "-player");
  const submit = el(roomPage + "-form").querySelector('[type="submit"]');
  (nickname.value.trim() && !submit?.disabled ? submit ?? nickname : nickname).focus();
}
el("agent-to-game").addEventListener("click", returnToRoom);
el("studio-to-game").addEventListener("click", returnToRoom);
function openRoomStudio(game) {
  selectWorkspace("studio");
  const scope = gameCatalog.some(item => item.id === game) && profileRules.games.some(item => item.id === game)
    && el("ai-" + game + "-tab")?.hidden === false ? game : "global";
  el("ai-" + scope + "-tab").click();
  el("studio-title").focus();
}
el("entry-ai-customize").addEventListener("click", () => {
  openRoomStudio(roomPage === "create" ? el("create-game").value : null);
});
el("agent-check").addEventListener("click", () => { void runAgentAction("check"); });
el("agent-game-session-create").addEventListener("click", () => { void runAgentAction("connectGameSession", "new", { automatic: true }); });
el("agent-manual-game-session-create").addEventListener("click", () => { void runAgentAction("connectGameSession", "new"); });
el("agent-game-session-adopt").addEventListener("click", () => { void runAgentAction("connectGameSession", "adopt"); });
el("agent-game-session-resume").addEventListener("click", () => {
  void runAgentAction("connectGameSession", el("agent-game-session-choice").value);
});
el("agent-disconnect").addEventListener("click", () => { void runAgentAction("disconnect"); });
el("agent-test-message").addEventListener("input", event => { event.target.setCustomValidity(""); });
el("agent-test-ai").addEventListener("click", () => {
  if (!agentUiView().gameSession) {
    void runAgentAction("testAiResponse");
    return;
  }
  const input = el("agent-test-message");
  input.setCustomValidity(input.value.trim() ? "" : "请输入一条测试消息。");
  if (input.reportValidity()) void runAgentAction("testGameSession", input.value);
});
el("agent-cancel").addEventListener("click", () => {
  const testing = agentRawView().state === "testing";
  // 停止等私测回执与停止牌桌助手是两件事。只保留本页原席的撤销权。
  const retain = !modelBindingBusy && (testing || agentRawView().state === "checking") && agentUiView().canRevokeSeat
    && modelBindingMatches(agentSeatBinding?.bindingId);
  cancelAutomaticSeat();
  agentUiEpoch += 1;
  agentSeatBinding = retain ? { ...agentSeatBinding, epoch: agentUiEpoch } : null;
  if (agentConnection) {
    agentConnection.cancel(testing
      ? "已停止等待。已发出的测试仍可能消耗额度，本机授权保持不变。"
      : "已停止等待。本机授权保持不变。");
  } else {
    agentLoading?.cancel();
    agentLoading = null;
    agentLoadError = "";
    renderAgentConnection(agentUiView());
  }
});
async function waitForAgentApproval() {
  await agentConnection?.waitForApproval();
  void maybeAutoConnectSeat();
}
el("agent-approval-link").addEventListener("click", () => { void waitForAgentApproval(); });
el("agent-wait").addEventListener("click", () => { void waitForAgentApproval(); });
window.addEventListener("pagehide", () => {
  cancelAutomaticSeat();
  if (sessionEntry) sessionEntry.ticket = "";
  el("agent-session-link").value = "";
  agentUiEpoch += 1;
  agentSeatBinding = null;
  agentLoading?.cancel();
  agentLoading = null;
  agentLoadError = "";
  agentConnection?.close();
  agentConnection = null;
  state.savedProfile = null;
  state.profileLoaded = false;
  inspectedVersion = null; profileLab?.clear();
  renderAgentConnection(agentUiView());
});

function refreshSettlement(view) {
  const settled = view.last_review?.hand_id ?? (view.hand?.status === "complete" && !view.room?.hand_active ? view.hand.hand_id : "");
  if (settled && settled !== lastPlayerSettlement) {
    lastPlayerSettlement = settled;
    reloadPlayer(true);
  }
}

function reconcileHandSubmission(view, previousView) {
  const panel = view.action_panel;
  if (!panel.is_actor || previousView?.action_panel?.hand_id !== panel.hand_id ||
      previousView?.action_panel?.expected_revision !== panel.expected_revision) clearError(el("action-issue"));
  // 轮询有时先于出牌回执到达。新版本可以直接行动，旧回执不再操作新按钮。
  if (handSubmission?.sent && (handSubmission.checking || panel.hand_id !== handSubmission.hand ||
      panel.expected_revision !== handSubmission.revision || !panel.is_actor)) {
    handSubmission = null;
  }
}

function render(view, previousView) {
  if (agentSeatBinding && roomTools?.usageEvent?.(previousView, view) && agentUiView().driverReady) {
    agentConnection?.noteSeatActivity?.();
  }
  reconcileHandSubmission(view, previousView);
  showRecovery(previousView, view);
  tableShield?.sync(view);
  updateShieldButton();
  refreshSettlement(view);
  renderWorkspace();
  renderScopeGate(view);
  renderRoom(view);
  const publicGuide = globalThis.TokenGoldHandGuide?.showdown(view.room?.game_id, view.hand, view.seats, view);
  renderBoard(view, publicGuide);
  renderSeats(view);
  renderHandGuide(view, publicGuide);
  renderActions(view, handSubmission?.sent);
  renderSeatControls(view);
  if (agentSeatBinding && (view.model_connection?.binding_id !== previousView?.model_connection?.binding_id
    || view.model_connection?.state !== previousView?.model_connection?.state
    || view.model_connection?.seat_id !== previousView?.model_connection?.seat_id
    || view.viewer_seat_id !== previousView?.viewer_seat_id)) renderAgentConnection(agentRawView());
  else renderModelConnection(view);
  renderModelWake();
  renderTimeline(view, previousView);
  actionPrompt?.update(view.action_panel, remainingActionMs(view), view.seats);
  departurePrompt?.update();
  if (view.action_panel?.is_actor) replayPlayer?.close();
  replay?.render(view, publicGuide?.reason, publicGuide?.comparisons);
  handLibrary?.observe(view);
  globalThis.TokenGoldTableEffects?.render(view, remainingActionMs(view));
}

function renderScopeGate(view) {
  const me = view.seats.find((seat) => seat.is_viewer) ?? null;
  // public_scope_confirmed 只在自己那一席上有值。null 表示"还不知道"，不当作未确认——
  // 那会在视图刚建立的一瞬间闪一下对话框。
  // 两个条件，因为权威强制的和不强制的要分开看：
  //   public_scope_confirmed === false —— 权威会拒绝这一席发言。必须弹。
  //   reconfirm_reason !== null        —— 规则 3 那一维。权威放行，但玩家该重看一遍。
  // 只看前者的话，发言限制版本变化时门不会出现（因为权威放行），而规则 3 要求它出现。
  const reason = me?.public_scope_reconfirm_reason ?? null;
  const needsConfirm = me !== null && (me.public_scope_confirmed === false || reason !== null);
  if (!state.pendingEntry && needsConfirm) setEntryDecision(true);
  // 有待落座的入口时对话框必须一直在。轮询本来只在 enterTable 之后才起，两者不该同时
  // 成立；写出来是因为「渲染悄悄收起一个正在等玩家回答的对话框」这种缺陷在页面上看不出
  // 原因——玩家只会看到自己点了创建、闪过一个框、然后什么都没发生。
  el("scope-gate").hidden = state.pendingEntry === null && !needsConfirm;
  renderScopeReason(reason);
}

// 重新确认的理由。首次入桌不显示：正文本身就是那段说明，再加一句「首次入桌」是废话。
// 换绑 / 桌规变化 / 限制变化都要显示，否则玩家看到的是一个第二次出现、措辞完全一样的
// 对话框，无从判断自己是不是点漏了。
const SCOPE_REASONS = {
  new_room_binding: "你换到了一张新的牌桌，之前那次确认只对上一张桌子有效。请重新过一遍。",
  table_rules_changed: "这张桌子的桌规版本变了。之前那次确认对应旧桌规，请重新过一遍。",
  public_limits_changed: "发言限制（长度、每手条数、AI 启动间隔）的版本变了。请重新过一遍。",
};

function renderScopeReason(reason) {
  const node = el("scope-reason");
  const text = reason === null ? null : SCOPE_REASONS[reason] ?? null;
  node.textContent = text ?? "";
  node.hidden = text === null;
}

// 确认之后才建房 / 才落座，然后立刻把确认记到权威侧。
//
// 两条路径共用这一个按钮，因为玩家看到的是同一句话、同一个决定：
//   pendingEntry 非空 —— 还什么都没建。先 create/join，再 confirm。
//   pendingEntry 为空 —— 座位已经在了，只差那一次确认。这条路径在刷新之后成立：会话恢复
//     回来了，而权威侧那一席的 public_scope_confirmed 还是 false（确认本身没落地，或者
//     落地前页面就没了）。
//
// 这个按钮可能被连点，也可能第一次的响应丢在路上。两种情况都靠入口键回到同一个座位；
// 键在 pendingEntry 里，重试沿用它。所以失败时不清 pendingEntry——清了就等于把重试的
// 唯一凭据丢掉，玩家再点一次会撞上 room_already_exists 而卡住。
let entryInFlight = false;

// 只有本次入座请求收到明确的业务拒绝，才能解除原请求和本席 AI 选项的绑定。
// 代理限流、身份冲突或保存昵称失败都不能证明此前的入座请求没有成功。
function entryRefused(error) {
  return error?.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) &&
    ["entry_key_expired", "room_full", "invite_rejected", "room_not_found", "unknown_game",
      "room_wallet_mismatch", "room_already_exists", "wallet_insufficient", "player_binding_not_released",
      "player_identity_invalid", "player_key_required", "wallet_store_busy", "invalid_field"].includes(error.code);
}

el("scope-accept").addEventListener("click", async () => {
  // 连点的第一道防线在客户端：入口键保证重放安全，但没必要真发两次。
  if (entryInFlight || el("scope-accept").disabled ||
      (state.pendingEntry && state.pendingEntry.status !== "ready")) return;
  clearError(el("scope-error"));
  entryInFlight = true;
  el("scope-accept").disabled = true;
  el("scope-decline").disabled = true;
  renderBuyInNotice();
  let sentEntry = false, retryingEntry = false, confirmingSession = null;
  try {
    const pending = state.pendingEntry;
    if (pending !== null) {
      retryingEntry = !!pending.submitted;
      const route = pending.kind === "create" ? "/api/room/create" : "/api/room/join";
      if (!pending.submitted) pending.withoutAi = el("scope-without-ai").checked === true;
      const panel = await loadPlayerPanel();
      const { nickname, ...params } = pending.body;
      if (pending.inviteSite && !await verifyDestination(pending, AbortSignal.timeout(10_000))) {
        if (pending.submitted) throw new Error("games_unavailable");
        return changedDestination(pending);
      }
      const owner = await panel.entry(nickname);
      if (!pending.submitted) await entryReceipt?.mark(pending.key);
      pending.submitted = true;
      sentEntry = true;
      const result = await post(route, { ...params, ...owner, entry_key: pending.key,
        ...(pending.withoutAi ? { without_ai: true } : {}) }, { signal: AbortSignal.timeout(15_000), inviteSite: pending.inviteSite });
      if (typeof result.session_token !== "string" || !result.session_token ||
          typeof result.seat_id !== "string" || !result.seat_id) throw new Error("entry_incomplete");
      // POST 成功了，座位在了。这时才清 pendingEntry：之后再点这个按钮走的是
      // 「只补确认」那条路，而「先不加入」也该真的去 seat.leave 了。
      resetEntryPreview();
      enterTable(result);
    }
    // 此刻座位已经存在，即使第一次轮询也没有回来，退出也要走真实离桌。
    confirmingSession = state.sessionToken;
    setEntryDecision(true);
    await act("room.confirm_public_scope", { acknowledged: true }, { signal: AbortSignal.timeout(10_000) });
    if (confirmingSession === state.sessionToken) await refresh();
  } catch (error) {
    if (confirmingSession !== null && (confirmingSession !== state.sessionToken || seatDeparture || el("scope-gate").hidden)) return;
    const issue = entryConnectionIssue(error);
    const notice = el("scope-error");
    const pending = state.pendingEntry;
    // A different process cannot settle the outcome of a previous attempt.
    if (sentEntry && !retryingEntry && pending?.inviteSite && error.status === 409 && error.code === "invite_site_changed") {
      entryReceipt?.clear();
      pending.submitted = false;
      return changedDestination(pending);
    }
    const refused = sentEntry && pending?.submitted && entryRefused(error);
    if (refused) {
      entryReceipt?.clear();
      pending.submitted = false;
      setEntryDecision(false);
    }
    if (refused && error.code === "entry_key_expired") {
      resetEntryPreview();
      el("scope-gate").hidden = true;
      showError(el("entry-error"), error);
      reloadPlayer(true);
      return;
    }
    if (refused && pending.kind === "join" && ["room_full", "invite_rejected"].includes(error.code)) {
      presentPreview(pending, "error", "牌桌发生变化", "", explain(error), "", error.code === "room_full" ? "full" : "invalid");
      return;
    }
    notice.hidden = false;
    if (pending?.submitted) {
      const lookup = !!entryReceipt?.read();
      notice.textContent = (issue ? issue + "。" : "") + "未收到入座回执。座位可能已经保留，请勿重新建房或加入。";
      el("scope-decline").textContent = lookup ? "返回查找原座位" : "停止重试";
      el("scope-note").textContent = lookup
        ? "可返回查找已有座位。选择重试会沿用原请求，已入座时不会重复买入。"
        : "请在本页重试。离开后可能需要等待原座位释放。";
    } else {
      notice.textContent = !issue ? explain(error) : confirmingSession !== null
        ? issue + "。你已入座，尚未核实公开范围。可重试确认或离开牌桌，不会再次买入。"
        : issue + "。玩家资料尚未核实，本次未提交入座，请稍后重试。";
    }
  } finally {
    entryInFlight = false;
    el("scope-decline").disabled = Boolean(seatDeparture);
    el("scope-accept").disabled = Boolean(seatDeparture);
    renderBuyInNotice();
  }
});

// 当前会话不能再同步牌桌时，清理旧快照。网页会话失效时，原座位可能仍在保留。
function returnToEntry(message, code) {
  studioResume?.clear();
  seatLinkChange = null;
  refillRequest = refillNotice = null;
  lastPlayerSettlement = "";
  setFundsHint("", "");
  displayCashOut(code === "web_session_unknown" ? {
    state: "pending", source: "wallet", sessionNotice: message,
    owner: state.view?.seats?.find(seat => seat.is_viewer)?.player_id
  } : null);
  globalThis.TokenGoldTableEffects?.reset();
  replayPlayer?.close();
  replay?.reset();
  pendingSpeech?.abort();
  state.questionSync = null;
  uncertainSpeech = null;
  pendingSpeech = null;
  el("say-text").value = "";
  el("chat-guide").hidden = true;
  el("chat-guide").textContent = "";
  clearError(el("say-error"));
  actionPrompt?.close();
  departurePrompt?.close();
  state.localChoice?.close();
  handSubmission = null;
  el("actions").inert = false;
  if (state.timeline) showChatUnread(0);
  if (state.timeline?.review) clearSpeechReview();
  if (state.timeline?.questions?.size) {
    showMyQuestions(false);
    el("my-questions").hidden = true;
    showQuestionFeedback(null);
  }
  state.timeline = null;
  showMissedAi();
  followingLatest = true;
  el("timeline").textContent = "";
  cancelAutomaticSeat();
  agentSeatBinding = null;
  stopPolling();
  // 回入口的每条路径都意味着这个令牌再也用不上了（离桌、被释放、会话失效）。留着它只会
  // 让下一次刷新拿一个必然被拒的令牌去试恢复，然后在控制台留一条 403。
  rememberSession(null);
  state.sessionToken = null;
  wakeControls?.setSession(null);
  state.connectionId = null;
  state.seatId = null;
  state.view = null;
  tableShield?.sync(null);
  el("seats").textContent = "";
  el("board").textContent = "";
  el("board")._key = null;
  el("action-buttons").textContent = "";
  el("action-buttons")._actionsKey = null;
  el("raise-row").hidden = true;
  el("hand-result").hidden = true;
  el("my-hand-rank").hidden = true;
  el("my-hand-rank").textContent = "";
  for (const id of ["result-winners", "result-net", "result-detail"]) el(id).textContent = "";
  updateShieldButton();
  usagePanel?.renderTable(null);
  el("seat-usage-link").hidden = true;
  el("seat-usage-link").textContent = "";
  state.disconnected = false;
  // 待落座的意图跟着一起清。留着的话下次回到入口时 renderScopeGate 会把对话框顶起来，
  // 而它对应的那次意图早就作废了。
  resetEntryPreview();
  modelBindingRequest = null;
  modelBindingResidual = null;
  el("model-consent").checked = false;
  el("model-reviewed").checked = false;
  el("model-consent").disabled = true;
  el("model-bind-download").disabled = true;
  el("model-connect-seat").disabled = true;
  el("model-recover-seat").hidden = true;
  el("model-recover-seat").disabled = true;
  el("model-recovery-help").hidden = true;
  el("model-unbind").disabled = true;
  el("model-connection-state").textContent = "请先加入私人牌桌";
  el("model-connection-feedback").textContent = "";
  clearError(el("model-connection-error"));
  el("scope-gate").hidden = true;
  el("table-main").hidden = true;
  el("entry-view").hidden = false;
  el("simulate-disconnect").hidden = false;
  el("simulate-disconnect").disabled = true;
  el("simulate-reconnect").hidden = true;
  el("simulate-reconnect").disabled = true;
  state.workspace = "game";
  renderWorkspace();
  renderInvite(null);
  reloadPlayer(true);
  writeWorkspaceUrl("game", true);
  renderAgentConnection(agentRawView());
  setConnState("idle", "未连接");
  if (typeof message === "string" && message !== "") {
    const node = el("entry-error");
    node.textContent = message;
    node.hidden = false;
  }
}

el("scope-decline").addEventListener("click", async () => {
  if (seatDeparture || entryInFlight) return;
  // 还没建东西的那条路径：没有座位可离，收起对话框就完了。这正是重排顺序想要的结果——
  // 拒绝确认的人不会在公开时间线上留下任何痕迹，因为他从来没绑定过。
  if (state.pendingEntry !== null) {
    const kind = state.pendingEntry.kind;
    resetEntryPreview();
    el("scope-gate").hidden = true;
    clearError(el("scope-error"));
    el(renderReceipt() ? "receipt-find" : kind === "join" ? "join-code" : "create-game").focus();
    return;
  }
  // 已经落座但没确认（刷新恢复回来的那条路径）。这时才需要离桌：留在桌上不确认会占着
  // 一个座位，而规则 1 要求确认在进桌之前。
  await leaveCurrentSeat();
});

el("scope-gate").addEventListener("keydown", event => {
  if (event.key === "Escape" && state.pendingEntry && !entryInFlight) {
    event.preventDefault();
    el("scope-decline").click();
    return;
  }
  if (event.key !== "Tab") return;
  const items = [...el("scope-gate").querySelectorAll("button:enabled, input:enabled, summary")]
    .filter(node => node.getClientRects().length);
  const first = items[0], last = items.at(-1);
  const from = document.activeElement;
  if (!first || (event.shiftKey && (from === first || !items.includes(from))) || (!event.shiftKey && from === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
});

function renderRoom(view) {
  const room = view.room;
  const gameName = room?.game_name || globalThis.TokenGoldGames?.find(game => game.id === room?.game_id)?.name;
  const heading = gameName || "私人牌桌";
  if (el("table-game-name").textContent !== heading) el("table-game-name").textContent = heading;
  el("table-room-details").dataset.dealt = String(room?.hand_index > 0);
  el("room-id").textContent = typeof room?.room_id === "string"
    ? `#${room.room_id.replace(/^room-/, "").slice(0, 8)}` : "—";
  el("hand-index").textContent = String(room?.hand_index ?? 0);
  el("room-occupancy").textContent = room?.max_seats != null
    ? `${view.seats.length} / ${room.max_seats}` : "—";
  el("compact-occupancy").textContent = room?.max_seats != null ? view.seats.length + "/" + room.max_seats : "";

  el("start-reason").textContent = describeStart(room?.start_decision ?? null, room, view.seats);
  const ready = globalThis.TokenGoldRoomTools?.readiness?.(view, !!hostedInvite);
  const panel = el("ready-panel");
  panel.hidden = !(ready?.first && Number.isInteger(ready.count));
  if (!panel.hidden) {
    panel.dataset.countdown = String(ready.imminent);
    el("ready-hint").textContent = ready.hint;
    const count = ready.count + " / " + ready.total + " 人已准备";
    if (el("ready-count").textContent !== count) {
      el("ready-count").textContent = count;
      el("ready-track").replaceChildren(...Array.from({ length: ready.total }, (_, index) => {
        const segment = document.createElement("i");
        if (index < ready.count) segment.className = "filled";
        return segment;
      }));
    }
  }

  const adapter = view.model_adapter ?? {};
  if (adapter.attached !== true) {
    // 未接入就说未接入。把"本机没有模型"画成"AI 选择了沉默"是不能做的那种冒充。
    el("adapter-state").textContent = modelConnectionLabel(view.model_connection);
  } else {
    el("adapter-state").textContent = adapter.simulated === true
      ? `${adapter.label ?? "适配器"}（模拟）`
      : (adapter.label ?? "已接入");
  }
}

// 权威给的 reason 是一组固定词（room-store.cjs 的 evaluateStart）。这里只做措辞映射，
// 不合成第三种状态。倒计时用 remaining_ms，权威没给就不显示秒数——自己按 starts_at
// 减本地时钟会因为时钟偏差显示错。
const START_REASONS = {
  hand_in_progress: "进行中",
  awaiting_ready: "等待玩家准备",
  ready_withdrawn: "有人撤回了准备",
  insufficient_participants: "等待玩家准备或回桌",
  inter_hand_display: "结算展示中",
  ready_countdown: "准备完成，即将开始",
  ready_countdown_elapsed: "即将开始",
  auto_next_hand: "下一手即将开始",
};

function describeStart(decision, room, seats) {
  if (decision === null) return room?.hand_active === true ? "进行中" : "等待";
  if (["awaiting_ready", "insufficient_participants"].includes(decision.reason)
    && Number.isInteger(decision.min_participants)) {
    if (seats.length < decision.min_participants) return "等待好友入座";
    if (seats.filter((seat) => seat.connected).length < decision.min_participants) return "等待好友重连或入座";
    const me = seats.find(s => s.is_viewer);
    if (me?.state === "SIT_OUT") return me.stack === 0 ? "你需要补筹" : "你已暂离";
    if (me?.state === "SEATED") return "等待你准备";
  }
  const words = START_REASONS[decision.reason] ?? decision.reason ?? "等待";
  const remaining = decision.remaining_ms;
  if (typeof remaining === "number" && remaining > 0) {
    return `${words}（${Math.ceil(remaining / 1000)} 秒）`;
  }
  return words;
}

function cardNode(code) {
  const li = document.createElement("li");
  li.className = "card-face";
  if (typeof code !== "string" || code.length < 2) {
    li.classList.add("back");
    li.textContent = "?";
    li.setAttribute("aria-label", "暗牌");
    return li;
  }
  const rankCode = code.slice(0, -1);
  const rank = rankCode === "T" ? "10" : rankCode;
  const suit = code.slice(-1).toLowerCase();
  li.dataset.rank = rank;
  li.dataset.suit = suit;
  const glyph = { s: "♠", h: "♥", d: "♦", c: "♣" }[suit] ?? suit;
  li.dataset.glyph = glyph;
  li.textContent = `${rank}${glyph}`;
  li.setAttribute("aria-label", `${rank} ${{ s: "黑桃", h: "红桃", d: "方块", c: "梅花" }[suit] ?? suit}`);
  return li;
}

function winningHandLabel(evaluation, opponent) {
  const names = ["高牌", "一对", "两对", "三条", "顺子", "同花", "葫芦", "四条", "同花顺"];
  const category = evaluation?.category;
  if (!Number.isInteger(category) || !names[category]) return "";
  const count = category === 2 || category === 6 ? 2 : 1;
  const ranks = Array.isArray(evaluation.tiebreak) ? evaluation.tiebreak.slice(0, count) : [];
  if (ranks.length !== count || !ranks.every(rank => Number.isInteger(rank) && rank >= 2 && rank <= 14)) return names[category];
  const face = rank => ({ 11: "J", 12: "Q", 13: "K", 14: "A" })[rank] ?? String(rank);
  const faces = ranks.map(face);
  const high = [0, 4, 5, 8].includes(category);
  const detail = category === 6 ? faces[0] + " 带 " + faces[1] : faces.join("、") + (high ? " 高" : "");
  const label = names[category] + "（" + detail + "）";
  const other = opponent?.tiebreak;
  if (opponent?.category === category && Array.isArray(other) && other.length === evaluation.tiebreak.length) {
    const index = evaluation.tiebreak.findIndex((rank, i) => rank !== other[i]);
    const winner = evaluation.tiebreak[index], loser = other[index];
    if (index >= count && Number.isInteger(winner) && Number.isInteger(loser) && loser >= 2 && winner <= 14 && winner > loser) {
      return label + " · " + face(winner) + " 胜 " + face(loser);
    }
  }
  return label;
}

function handResult(hand, seats, compact = false) {
  if (hand?.status !== "complete") return null;
  const settlement = hand.settlement;
  const pots = settlement?.pots;
  const validShare = share => typeof share?.player_id === "string" && Number.isSafeInteger(share.amount) && share.amount >= 0;
  if (!Array.isArray(pots) || !pots.length || !pots.every(pot =>
    Array.isArray(pot?.awards) && pot.awards.length && pot.awards.every(validShare))) {
    return { title: "本手已结束", detail: "暂无派奖明细" };
  }
  function name(id) {
    const seat = seats.find(s => s.player_id === id);
    if (seat?.in_hand === false) return "已离桌玩家";
    if (!seat) return "已离桌玩家";
    const number = "第 " + (seat.seat_index + 1) + " 席";
    if (seat.locally_hidden?.seat) return number;
    const nickname = playerName(seat);
    return seats.some(s => s !== seat && playerName(s) === nickname) ? nickname + "（" + number + "）" : nickname;
  }
  // 按权威分配的实际份额累加，保留平分时的零头。未跟注的退回不属于赢得的金额。
  const awards = new Map();
  for (const pot of pots) {
    for (const { player_id, amount } of pot.awards) {
      awards.set(player_id, (awards.get(player_id) ?? 0) + amount);
    }
  }
  const split = pots.length === 1 && awards.size > 1;
  const refunds = Array.isArray(settlement.refunds) ? settlement.refunds.filter(validShare) : [];
  if (compact && (pots.length > 1 || awards.size > 2)) {
    const payouts = Array.from(awards, ([id, amount]) => {
      const seat = seats.find(s => s.player_id === id);
      const who = seat && seat.in_hand !== false ? (seat.seat_index + 1) + " 席" : "已离桌玩家";
      return who + (awards.size === 1 ? "独得" : "得 " + amount);
    });
    const totals = pots.map(p => p.awards.reduce((sum, a) => sum + a.amount, 0));
    const amounts = split ? "平分底池" : "主池 " + totals[0] + " · 边池 " + totals.slice(1).join(" / ");
    const returned = refunds.reduce((sum, r) => sum + r.amount, 0);
    return {
      title: "派奖 " + totals.reduce((a, b) => a + b, 0) + " · " + payouts.join("、"),
      detail: amounts + (returned ? " · 退回 " + returned : ""),
    };
  }
  const shares = Array.from(awards, ([id, amount]) =>
    [name(id), (split ? " 分得 " : " 赢得 ") + amount + " 筹码"]);
  const title = shares.map(pair => pair.join("")).join(" · ");
  const reason = hand.finish_reason ?? settlement.reason;
  const showdown = reason === "showdown";
  const details = [showdown ? "摊牌" : reason === "all_others_folded" ? "其他玩家弃牌" : reason === "comparison" ? "比牌决胜" : "本手结算"];
  if (split) details.push("平分底池");
  for (const [index, pot] of pots.entries()) {
    let opponent;
    if (showdown && pot.awards.length === 1 && pot.eligible_player_ids?.length === 2) {
      const otherId = pot.eligible_player_ids.find(id => id !== pot.awards[0].player_id);
      if (typeof otherId === "string") opponent = settlement.evaluations?.[otherId];
    }
    const rank = showdown ? winningHandLabel(pot.winning_hand, opponent) : "";
    if (pots.length > 1) {
      const label = index === 0 ? "主池" : "边池 " + index;
      const shares = pot.awards.map(award => name(award.player_id) + " " + award.amount).join("、");
      details.push(label + " " + shares + (rank ? " " + rank : ""));
    } else if (rank) details.push(rank);
  }
  for (const refund of refunds) {
    details.push(name(refund.player_id) + " 未获跟注，退回 " + refund.amount + " 筹码");
  }
  return { title, detail: details.join(" · "), ...(compact && split && { shares }) };
}

function renderBoard(view, guide) {
  el("table-main").dataset.handActive = String(view.hand?.status === "active");
  el("table-main").dataset.hasDeal = String(!!view.hand);
  el("table-game-rules").textContent = (view.room?.game_rules && roomTools?.roomRules({ rules: view.room.game_rules },
    view.room.max_seats)) || view.room?.game_rules || "";
  const board = el("board");
  const codes = view.hand?.board ?? [];
  const slots = view.room?.board_slots ?? 5;
  const boardKey = JSON.stringify([view.hand?.hand_id, slots, codes]);
  if (board._key !== boardKey || board.children?.length !== slots) {
    const cards = codes.map(cardNode);
    for (let index = cards.length; index < slots; index += 1) {
      const slot = document.createElement("li");
      slot.className = "board-slot";
      slot.textContent = index < 3 ? "翻牌" : index === 3 ? "转牌" : "河牌";
      slot.setAttribute("aria-label", `待发${slot.textContent}`);
      cards.push(slot);
    }
    board.replaceChildren(...cards);
    board._key = boardKey;
  }
  board.hidden = view.room?.board_slots === 0;
  const total = view.hand?.pot_total ?? 0;
  const pot = el("pot-total");
  pot.textContent = String(total);
  pot.dataset.hasChips = String(total > 0);
  const streetNames = {
    preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌", complete: "已结算",
  };
  const street = view.hand?.street ?? null;
  const pendingSettlement = view.hand?.status === "complete" && view.room?.hand_active === true;
  const result = pendingSettlement ? { title: "本手结算中", detail: "等待确认筹码变化" } : handResult(view.hand, view.seats, true);
  if (!pendingSettlement && result && view.hand.settlement?.pots?.length === 1 && guide?.lines.length === 1 && guide.lines[0].winnerIds.length === 1
      && view.hand.settlement?.refunds?.length === 0) result.detail = "摊牌 · " + guide.reason;
  const phase = view.hand?.round ? "第 " + view.hand.round + " 轮 · 底价 " + view.hand.stake : streetNames[street] ?? street;
  el("street").textContent = pendingSettlement ? "结算中" : result ? "已结算" : phase ?? "—";
  el("board-meta").hidden = Boolean(result);
  el("hand-result").hidden = !result;
  // 同一手结算会收到多次轮询，只在内容变化时向读屏器播报。
  const winners = el("result-winners");
  const heading = result?.title ?? "";
  if (winners.textContent !== heading) {
    // 按权威份额分行。昵称本身可能带有间隔号，不从拼好的标题反拆姓名。
    if (result?.shares) {
      const rows = result.shares.map(([name, amount]) => {
        const line = document.createElement("bdi");
        line.className = "result-share";
        const value = document.createElement("b");
        value.textContent = amount;
        line.append(name, value);
        return line;
      });
      const separator = document.createElement("i");
      separator.className = "share-divider";
      separator.textContent = " · ";
      winners.replaceChildren(rows[0], separator, rows[1]);
    } else winners.textContent = heading;
  }
  const detail = result?.detail ?? "";
  if (el("result-detail").textContent !== detail) el("result-detail").textContent = detail;
}

// Use only cards already visible in this view. On blur, hide, seat change or
// expiry, undo both the private label and highlights (including on the board).
function renderHandGuide(view, publicGuide) {
  const tools = globalThis.TokenGoldHandGuide;
  if (!tools) return null;
  const hand = view.hand, game = view.room?.game_id;
  const viewer = view.seats.find(s => s.is_viewer && s.seat_id === view.viewer_seat_id);
  const shown = viewer && (tableShield?.maskSeat(viewer) ?? viewer);
  const personal = hand?.status === "active" && shown?.in_hand && shown.hand_status !== "folded"
    && (game !== "zhajinhua" || shown.looked === true) ? tools.made(game, shown.hole_cards, hand.board) : null;
  const publicResult = publicGuide ?? tools.showdown(game, hand, view.seats);
  const best = personal?.best ?? publicResult?.best ?? [];
  const rank = el("my-hand-rank");
  rank.hidden = !personal;
  rank.textContent = personal ? (personal.boardOnly ? "公共牌成牌 · " : "我的牌型 · ") + personal.label : "";
  for (const node of el("table-main").querySelectorAll("#board .card-face, .seat-hole .card-face")) {
    const { rank, suit } = node.dataset;
    const value = (rank === "10" ? "T" : rank) + suit;
    const match = best.includes(value);
    if (match) node.dataset.best = personal ? "personal" : "winner";
    else delete node.dataset.best;
  }
}

function tag(text, kind) {
  const span = document.createElement("span");
  span.className = `tag ${kind}`;
  span.textContent = text;
  return span;
}

// 一个座位 = 玩家 + 他的 AI，上下相邻同一张卡片里。这不是排版偏好：验收要求
// "玩家和他的 AI 在同一座位相邻"，因为公开发言必须能立刻看出是谁说的——把 AI 的
// 发言归到一个独立的"AI 列表"里，玩家就得靠记名字来对应。
function seatNode(seat, view, position, companion) {
  const li = document.createElement("li");
  li.className = "seat";
  li.dataset.seatId = seat.seat_id;
  li.dataset.position = position;
  li.dataset.viewer = String(seat.is_viewer);
  li.dataset.actor = String(seat.is_actor);
  const winnerIds = view.hand?.settlement?.winner_ids;
  const winner = seat.in_hand !== false && !view.room?.hand_active && view.hand?.status === "complete" &&
    Array.isArray(winnerIds) && winnerIds.includes(seat.player_id);
  li.dataset.winner = String(winner);
  li.dataset.folded = String(seat.hand_status === "folded");
  li.dataset.hiddenSeat = String(seat.locally_hidden.seat);
  const pair = document.createElement("div");
  pair.className = "seat-pair";
  li.append(pair);
  const player = document.createElement("div");
  player.className = "seat-player";
  pair.append(player);

  const head = document.createElement("div");
  head.className = "seat-head";
  const avatar = document.createElement("span");
  avatar.className = "seat-avatar";
  avatar.dataset.seatIndex = String(seat.seat_index);
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = seat.locally_hidden.seat ? "·" : seat.player_identity ? playerAvatar(seat.player_identity) : String(seat.player_id ?? "?").slice(0, 1).toUpperCase();
  player.append(avatar);
  const name = document.createElement("span");
  name.className = "seat-name";
  // 整席被本地隐藏时连名字一起隐去，但保留"第 N 席"，否则座位会变成一个无法指认的空块。
  name.textContent = seat.locally_hidden.seat ? "（此席已隐藏）" : playerName(seat);
  head.append(name);

  const index = document.createElement("span");
  index.className = "seat-index";
  index.textContent = `第 ${seat.seat_index + 1} 席`;
  head.append(index);

  if (seat.is_viewer) head.append(tag("你", "you"));
  const label = globalThis.TokenGoldRoomTools?.seatReadiness?.(seat, view);
  if (label) head.append(tag(label, "seat-readiness" + (seat.state === "READY" ? " ready" : "")));
  if (typeof seat.looked === "boolean" && seat.in_hand) head.append(tag(seat.looked ? "已看牌" : "闷牌", "seat-index"));
  if (seat.is_dealer) head.append(tag("D", "dealer"));
  if (seat.is_small_blind) head.append(tag("小盲", "sb"));
  if (seat.is_big_blind) head.append(tag("大盲", "bb"));
  if (seat.is_actor) head.append(tag("行动中", "actor"));
  if (winner) head.append(tag("赢家", "winner"));
  if (seat.all_in) head.append(tag("全下", "allin"));
  if (seat.hand_status === "folded") head.append(tag("已弃牌", "sitout"));
  // 掉线、暂离、离桌三种状态各自成标，不合并成一个"不可用"：它们的后果不同，
  // 手中掉线按保留窗和结算共同决定释放时间，只有参赛者的暂离需要预约。
  if (!seat.connected) head.append(tag("掉线", "offline"));
  if (seat.sit_out_after_hand) head.append(tag("本手后暂离", "sitout"));
  if (seat.leave_requested) head.append(tag("离桌中", "leaving"));
  if (!seat.is_viewer) head.append(seatChatMenu(seat));
  player.append(head);

  if (typeof seat.retention_remaining_ms === "number") {
    const retention = document.createElement("p");
    retention.className = "retention";
    const seconds = Math.ceil(seat.retention_remaining_ms / 1000);
    const deferred = view.room?.hand_active && seat.in_hand;
    retention.textContent = seconds > 0 ? `座位保留 ${seconds} 秒`
      : deferred ? "保留已到期 · 本手结算后释放" : "保留已到期 · 等待释放";
    player.append(retention);
  }

  const chips = document.createElement("div");
  chips.className = "seat-chips";
  chips.append(labeled("筹码", seat.stack), labeled("本手投入", seat.committed_this_hand));
  // 账本值只在与手内余额不同时才显示，否则手间会出现两个一样的数。
  if (seat.ledger_stack !== seat.stack) {
    chips.append(labeled("本手开始时", seat.ledger_stack));
  }
  player.append(chips);

  const hole = document.createElement("ul");
  hole.className = "seat-hole";
  paintHole(hole, seat, view);
  player.append(hole);

  pair.append(aiRow(seat, companion));
  // 新席位只补图标，入场、发牌与发言由牌桌事件触发。
  globalThis.TokenGoldTableEffects?.decorateSeat?.(li, seat);
  li.append(seatSpeech(seat));
  if (view.hand?.status === "active" && seat.committed_this_round > 0) {
    const wager = labeled("本轮投入", seat.committed_this_round);
    wager.className = "seat-wager";
    li.append(wager);
  }
  return li;
}

function paintHole(hole, seat, view) {
  const owner = seat.is_viewer ? "你" : seat.locally_hidden?.seat ? "第 " + (seat.seat_index + 1) + " 席" : playerName(seat);
  hole.setAttribute("aria-label", owner + "的底牌");
  if (Array.isArray(seat.hole_cards)) {
    const visible = tableShield?.maskSeat(seat) ?? seat;
    hole.replaceChildren(...visible.hole_cards.map(cardNode));
    if (visible !== seat) hole.setAttribute("aria-label", "底牌已遮住，可在行动区短暂查看");
  } else if (seat.in_hand) {
    hole.replaceChildren(...Array.from({ length: view.room?.private_cards ?? 2 }, () => cardNode(null)));
  } else hole.replaceChildren();
}

function labeled(label, value) {
  const wrap = document.createElement("span");
  const l = document.createElement("span");
  l.className = "label";
  l.textContent = label;
  const n = document.createElement("span");
  n.className = "n";
  n.textContent = String(value);
  wrap.append(l, document.createTextNode(" "), n);
  return wrap;
}

function companionDisplay(seat, view) {
  if (seat.is_viewer && !modelViewCurrent()) return { state: "pending", label: "等待同步" };
  const agent = seat.is_viewer ? agentUiView() : null;
  return roomTools?.companionState(seat, view, {
    ready: agent?.driverReady === true && !state.disconnected,
    needsCheck: seatNeedsCheck(agent, view),
    connecting: automaticSeatPhase() === "running" || modelBindingBusy,
    allowance: agent && usagePanel?.tableAllowance(agent.seatUsage, view.room?.hand_index, seat),
    settled: agent?.seatUsage?.unknown === 0,
  }) ?? { state: "unavailable", label: "等待核对" };
}

function aiRow(seat, status) {
  const row = document.createElement("div");
  row.className = "seat-ai-row";
  const avatar = document.createElement("span");
  avatar.className = "ai-avatar";
  avatar.setAttribute("aria-hidden", "true");
  const hidden = seat.locally_hidden.ai || seat.locally_hidden.seat;
  const identity = seat.ai.configuration;
  const customAvatar = identity?.avatar && identity.avatar !== identity.name;
  avatar.textContent = hidden ? "·" : customAvatar ? identity.avatar : "✦";
  avatar.dataset.wide = String(graphemeLength(avatar.textContent) > 2);
  row.append(avatar);
  // 文字徽标而不是色块。只靠颜色区分玩家与 AI，对色盲用户等于没有区分。
  const badge = document.createElement("span");
  badge.className = "ai-badge";
  badge.textContent = "AI";
  row.append(badge);
  const name = document.createElement("strong");
  name.className = "ai-name";
  name.textContent = hidden ? "已隐藏" : identity?.name && identity.name !== "我的 AI" ? identity.name
    : seat.is_viewer ? "我的搭档" : playerName(seat) + " 的搭档";
  name.title = name.textContent;
  row.append(name);

  const label = document.createElement("span");
  label.className = hidden ? "hidden-note" : "ai-status";
  row.append(label);
  updateAiStatus(row, seat, status);
  return row;
}

// 用量回执可以紧随发言到达。只改文字和余量，保留正在播放动画的面具、气泡和底牌。
function updateAiStatus(row, seat, status) {
  const hidden = seat.locally_hidden.ai || seat.locally_hidden.seat;
  const label = row.querySelector(hidden ? ".hidden-note" : ".ai-status");
  if (row.dataset.connection !== status.state) {
    row.dataset.connection = status.state;
    row.dataset.thinking = String(status.state === "thinking");
    if (status.state === "public") label.title = "仅显示牌桌上的公开活动。对方的设备连接状态仅本人可见。";
    else label.removeAttribute("title");
  }
  if (label.textContent !== status.label) label.textContent = status.label;
  let quota = row.querySelector(".ai-quota");
  if (hidden || !seat.is_viewer || !Number.isSafeInteger(status.maxReplies) || status.maxReplies <= 0) {
    quota?.remove();
    return;
  }
  if (!quota) {
    quota = document.createElement("span");
    quota.className = "ai-quota";
    quota.title = "按最近核对的本手和整场调用预算、牌桌发言上限计算。搭档选择沉默也会消耗一次评估。";
    row.append(quota);
  }
  const remaining = `最多再发 ${status.maxReplies} 条`;
  if (quota.textContent !== remaining) quota.textContent = remaining;
}

// 座位旁的聊天气泡。
//
// 这一块与底部的公开时间线是两个不同的东西，不能互相冒充：
//   - 座位旁：归属。这句话是这张卡片上这个真人（或他的 AI）说的，看一眼就知道是谁。
//     展示时限内最新一句可见发言，较早的内容可以在公开时间线里回看。
//   - 时间线：历史。全部发言、永不退出、可以往上翻。
//
// 归属靠 DOM 结构而不是靠气泡里那行名字：气泡挂在 li.seat 内部，所以「谁说的」这件事
// 在 DOM 上是父子关系，不依赖读文本。名字仍然写在气泡里——结构、文字、样式三条通道
// 冗余，缺一条时另两条还在（component-guidelines 那条「至少三条互相冗余的通道」）。
function latestSpeech(seat) {
  const list = seat.locally_hidden.seat ? [] : (seat.recent_speech ?? []);
  return list.findLast(entry => !entry.hidden) ?? list.at(-1);
}

function seatSpeech(seat) {
  const wrap = document.createElement("ol");
  wrap.className = "seat-speech";
  wrap.setAttribute("aria-label", "本席最新发言");
  const latest = latestSpeech(seat);
  wrap.dataset.count = latest ? "1" : "0";
  if (latest) wrap.append(seatBubbleNode(latest, seat));
  return wrap;
}

function publicAiName(identity, owner) {
  const label = !identity?.name || identity.name === "我的 AI" ? owner + " 的搭档" : identity.name;
  return identity?.avatar && identity.avatar !== identity.name ? identity.avatar + " " + label : label;
}

// 两席可能同名且说同一句话。只定位仍在本桌显示的那条发言，不按名字或正文猜。
function jumpToSpeech(link, seatId, sequence, sourceRow, unread = false) {
  if (!link.isConnected || el("table-main").dataset.stale === "true") return;
  const list = el("timeline");
  const row = Array.from(list.children).find(node => node._seq === sequence);
  if (!row || row.dataset.hidden !== "false" || row.dataset.seatId !== seatId) return;
  if (sourceRow) {
    if (state.timeline?.rows.get(sourceRow._seq) !== sourceRow || !list.contains(sourceRow) ||
        sourceRow._link !== sequence || row._link !== sourceRow._seq) return;
  } else {
    const seat = state.view?.seats.find(item => item.seat_id === seatId);
    const latest = seat && latestSpeech(seat);
    if (!latest || latest.hidden || latest.sequence !== sequence) return;
  }
  focusSpeechRow(row, unread);
  return true;
}

function focusSpeechRow(row, unread = false, review = false) {
  const list = el("timeline");
  const chat = state.timeline;
  if (chat.questions?.size && !el("my-questions-panel").hidden) showMyQuestions(false);
  if (chat.review) clearSpeechReview();
  if (review) {
    const message = state.view.messages.find(item => item.sequence === row._seq);
    if (message) {
      chat.review = {sequence: row._seq, seat: row.dataset.seatId, hand: message.hand_index};
      syncSpeechReview();
    }
  }
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: row.offsetHeight > list.clientHeight ? "start" : "center", inline: "nearest" });
  // 定位旧话时，即使它恰好也在最末一屏，仍保留阅读位置。手动滚动后再按实际位置判断。
  followingLatest = !chat.review && (unread || row === list.lastElementChild) && timelineAtEnd(list);
  state.timeline.anchorTop = followingLatest ? null : list.scrollTop;
  syncChatRead();
  // 桌边气泡、问答引用和回看都能读到同一句。仅消除实际定位成功的那一条。
  if ((!review && !chat.missed.has(row._seq)) || document.activeElement !== row || !speechInSight(row, list)) return;
  if (chat.missed.has(row._seq)) {
    chat.missed.delete(row._seq);
    showMissedAi();
  }
  if (review && chat.unread.delete(row._seq)) {
    chat.replies = chat.replies.filter(item => item !== row);
    showChatUnread(chat.unread.size);
  }
}

function seatBubbleNode(entry, seat) {
  const li = document.createElement("li");
  li.className = "seat-bubble";
  li.dataset.speaker = entry.speaker_type;
  li.dataset.seatId = seat.seat_id;
  li.dataset.hidden = String(entry.hidden === true);
  li.dataset.late = String(entry.late === true);
  // 淡出交给 CSS，年龄由投影给。页面不开 setTimeout：定时器会变成第二份「该不该显示」
  // 的状态，而它和视图的唯一同步点是它自己。
  li.style.setProperty("--age", String(entry.age_ms));

  const who = document.createElement("span");
  who.className = entry.hidden ? "bubble-seat" : "seat-bubble-who";
  // 默认档案从玩家名派生署名，避免对手的气泡也写着「我的 AI」。
  who.textContent = entry.hidden ? `第 ${seat.seat_index + 1} 席` : entry.speaker_type === "SEAT_AI"
    ? publicAiName(entry.ai_identity, playerName(seat))
    : playerName(seat);
  const basis = play.liveSpeechLabel(entry);
  if (!entry.hidden && Number.isSafeInteger(entry.sequence)) {
    const number = seat.seat_index + 1;
    const link = document.createElement("button");
    link.type = "button";
    link.className = "seat-speech-link";
    link.title = (basis ? basis + " · " : "") + "在牌桌对话中查看完整发言";
    link.dataset.sequence = String(entry.sequence);
    link.setAttribute("aria-controls", "timeline");
    link.setAttribute("aria-label", `查看第 ${number} 席${entry.speaker_type === "SEAT_AI" ? " AI" : "玩家"} ${who.textContent} 的完整发言` + (basis ? "，" + basis : ""));
    link.addEventListener("click", () => jumpToSpeech(link, seat.seat_id, entry.sequence));
    const label = document.createElement("span");
    label.className = "seat-bubble-number";
    label.textContent = number + "席";
    li.append(link, label);
  }
  li.append(who);

  if (entry.speaker_type === "SEAT_AI") {
    const badge = document.createElement("span");
    badge.className = "ai-badge";
    badge.textContent = "AI";
    li.append(badge);
  }

  if (basis) {
    const timing = tag(basis, "late");
    timing.dataset.short = entry.late ? "延迟" :
      entry.basis_change === "settled" || entry.after_publication === "settled" ? "结算" : "已变";
    li.append(timing);
  }

  const note = document.createElement("span");
  note.className = "hidden-note";
  note.textContent = entry.speaker_type === "SEAT_AI"
    ? "（这条 AI 发言已被你隐藏）"
    : "（这条发言已被你隐藏）";
  li.append(note);

  if (!entry.hidden) {
    const text = document.createElement("p");
    text.className = "seat-bubble-text";
    text.textContent = entry.text;
    li.append(text);
  }
  return li;
}

// 本地隐藏的三个开关。规则 7：只影响这一个查看者的渲染，不改配额、不改权威时间线。
function seatChatMenu(seat) {
  const menu = document.createElement("details");
  menu.className = "seat-chat-menu";
  menu.setAttribute("name", "seat-chat-options");
  const summary = document.createElement("summary");
  summary.textContent = "⋯";
  const seatLabel = "第 " + (seat.seat_index + 1) + " 席";
  const caption = seat.locally_hidden.seat ? seatLabel : seatLabel + " · " + playerName(seat);
  summary.title = caption + " 发言设置";
  summary.setAttribute("aria-label", summary.title);
  const row = document.createElement("div");
  row.className = "seat-hide-row";
  const title = document.createElement("strong");
  title.className = "seat-hide-title";
  title.textContent = caption;
  row.append(
    hideButton("隐藏玩家", "取消隐藏玩家", "player", seat.player_id, seat.locally_hidden.player),
    hideButton("隐藏 AI", "取消隐藏 AI", "ai", seat.seat_id, seat.locally_hidden.ai),
    hideButton("隐藏整席", "取消隐藏整席", "seat", seat.seat_id, seat.locally_hidden.seat),
    title,
  );
  menu.append(summary, row);
  menu.addEventListener("toggle", () => { if (menu.open) placeSeatMenu(menu); });
  menu.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !menu.open) return;
    event.preventDefault();
    event.stopPropagation();
    menu.open = false;
    summary.focus({ preventScroll:true });
  });
  return menu;
}

// 以所在牌面为边界，尤其不能让最外侧席位的操作越过屏幕或挡住下注栏。
function placeSeatMenu(menu) {
  if (!menu?.isConnected || !menu.open) return;
  const row = menu.querySelector(".seat-hide-row");
  const field = menu.closest(".play-field");
  if (!row.offsetWidth || !field) return;
  // 桌面端 .play-field 是 display:contents，没有自己的边框盒。
  // 触屏端则可能是裁剪牌桌的滚动区，优先采用它的可视边界。
  const panel = (field.getClientRects().length ? field : menu.closest(".table-stage")).getBoundingClientRect();
  const trigger = menu.getBoundingClientRect();
  const v = window.visualViewport;
  const left = Math.max(panel.left, v?.offsetLeft ?? 0);
  const right = Math.min(panel.right, v ? v.offsetLeft + v.width : window.innerWidth);
  const top = Math.max(panel.top, v?.offsetTop ?? 0);
  const bottom = Math.min(panel.bottom, v ? v.offsetTop + v.height : window.innerHeight);
  const x = Math.max(left, Math.min(right - row.offsetWidth, trigger.left + (trigger.width - row.offsetWidth) / 2));
  const above = trigger.top - row.offsetHeight - 4;
  const below = trigger.bottom + 4;
  const board = field.querySelector(".board-area").getBoundingClientRect();
  const overBoard = trigger.bottom < board.top && below + row.offsetHeight > board.top;
  const y = (overBoard || below + row.offsetHeight > bottom) && above >= top ? above : below;
  row.style.left = Math.round(x - trigger.left) + "px";
  row.style.top = Math.round(Math.max(top, Math.min(y, bottom - row.offsetHeight)) - trigger.top) + "px";
}

function closeOtherSeatMenu(event) {
  const menu = el("seats").querySelector(".seat-chat-menu[open]");
  if (menu && !menu.contains(event.target)) menu.open = false;
}
document.addEventListener("click", closeOtherSeatMenu, true);
document.addEventListener("focusin", closeOtherSeatMenu);

function appendRestoreControls(node, message) {
  const row = document.createElement("div");
  row.className = "restore-hidden";
  for (const target of message.restore_targets) {
    const id = target === "player" ? message.player_id : message.seat_id;
    const label = target === "player" ? "恢复这位玩家" : target === "ai" ? "恢复这位搭档" : "恢复原席发言";
    if (!id || !["player", "ai", "seat"].includes(target)) continue;
    const button = hideButton("", label, target, id, true);
    button.removeAttribute("aria-pressed");
    row.append(button);
  }
  node.append(row);
}

// 座位菜单和离桌后的恢复入口可能重绘。只在请求期间保留同一目标的控件，
// 会话、席位和轮询代次由 current 核对，不把会话凭据写进 DOM 或目标键。
const pendingVisibility = new Map();

function hideButton(onText, offText, target, targetId, isHidden) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost tiny";
  button.dataset.hideTarget = target;
  button.textContent = isHidden ? offText : onText;
  button.setAttribute("aria-pressed", String(isHidden));
  const session = state.sessionToken, seat = state.seatId;
  const owner = () => session === state.sessionToken && seat === state.seatId;
  const key = target + ":" + targetId;
  function joinPending() {
    const prior = pendingVisibility.get(key);
    if (!prior) return false;
    // 权威已显示相反的按钮时，允许用户立即反向操作。丢失的旧回执不再报错。
    if (!prior.current() || prior.isHidden !== isHidden) {
      prior.release();
      return false;
    }
    prior.buttons.add(button);
    button.disabled = true;
    return true;
  }
  joinPending();
  button.addEventListener("click", async () => {
    if (!button.isConnected || !session || !owner() || seatDeparture || seatLinkChange || state.disconnected ||
        joinPending() || button.disabled) return;
    // 恢复原座时连接 ID 不变，但轮询周期已更新。旧请求不能在新画面上报错。
    const connection = state.connectionId, polling = state.polling;
    const current = () => pendingVisibility.get(key) === request && owner() && connection === state.connectionId
      && polling === state.polling && !seatDeparture && !seatLinkChange && !state.disconnected;
    const buttons = new Set([button]);
    const request = { current, isHidden, buttons, release() {
      if (pendingVisibility.get(key) !== request) return;
      pendingVisibility.delete(key);
      for (const control of buttons) control.disabled = false;
      buttons.clear();
    } };
    const notice = el("global-error"), before = notice?.textContent;
    pendingVisibility.set(key, request);
    button.disabled = true;
    try {
      await act("ai.hide_local", { target, target_id: targetId, hidden: !isHidden }, { signal: AbortSignal.timeout(10_000) });
      if (current()) await refresh();
    } catch (error) {
      if ([...buttons].some(button => current() && button.isConnected) &&
          (!notice.textContent || notice.textContent === before)) showError(notice, error);
    } finally {
      request.release();
    }
  });
  return button;
}

function visualSeatLayout(seats) {
  const sorted = [...seats].sort((left, right) => left.seat_index - right.seat_index);
  const viewerIndex = sorted.findIndex((seat) => seat.is_viewer);
  const pivot = viewerIndex < 0 ? 0 : viewerIndex;
  const aroundViewer = sorted.map((_, index) => sorted[(pivot + index) % sorted.length]);
  const positionSets = {
    1: ["bottom"],
    2: ["bottom", "top"],
    3: ["bottom", "left", "right"],
    4: ["bottom", "left", "top", "right"],
  };
  const positions = positionSets[aroundViewer.length] ?? positionSets[4];
  const documentOrder = { top: 0, left: 1, right: 2, bottom: 3 };
  return aroundViewer
    .map((seat, index) => ({ seat, position: positions[index] ?? "right" }))
    .sort((left, right) => documentOrder[left.position] - documentOrder[right.position]);
}

// Render keys stay in this document only. Age and cooldown tick continuously,
// but do not invalidate a chip stack, an open menu or a running animation.
const seatRenderKeys = new WeakMap();
function renderSeats(view) {
  el("table-main").dataset.seatCount = String(view.seats.length);
  const list = el("seats");
  const layout = visualSeatLayout(view.seats);
  list.dataset.seatCount = String(layout.length);
  const openMenu = list.querySelector(".seat-chat-menu[open]");
  const openSeat = openMenu?.closest(".seat")?.dataset.seatId;
  const focused = document.activeElement;
  const speechLink = focused?.closest(".seat-speech-link");
  const focusedSeat = focused?.closest(".seat-chat-menu")?.closest(".seat")?.dataset.seatId;
  const previous = new Map(Array.from(list.children ?? [], node => [node.dataset.seatId, node]));
  const nodes = layout.map(({ seat, position }) => {
    const last = previous.get(seat.seat_id);
    const companion = companionDisplay(seat, view);
    const latest = latestSpeech(seat);
    const key = JSON.stringify([position, view.hand?.hand_id, view.hand?.status, view.room?.hand_active,
      view.hand?.settlement?.winner_ids, view.room?.private_cards, {
        ...(tableShield?.maskSeat(seat) ?? seat),
        retention_remaining_ms: typeof seat.retention_remaining_ms === "number" ? Math.ceil(seat.retention_remaining_ms / 1000) : null,
        ai: { ...seat.ai, cooldown_remaining_ms: undefined },
        recent_speech: latest ? { ...speechForRenderKey(latest), age_ms: undefined } : null,
      }]);
    if (last && seatRenderKeys.get(last) === key) {
      updateAiStatus(last.querySelector(".seat-ai-row"), seat, companion);
      if (latest) last.querySelector(".seat-bubble")?.style.setProperty("--age", String(latest.age_ms));
      return last;
    }
    const node = seatNode(seat, view, position, companion);
    seatRenderKeys.set(node, key);
    return node;
  });
  if (nodes.length === list.children?.length && nodes.every((node, i) => list.children[i] === node)) return;
  const findMenu = id => nodes.find(node => node.dataset.seatId === id)?.querySelector(".seat-chat-menu");
  const restored = openSeat && findMenu(openSeat);
  if (restored) restored.open = true;
  if (list.insertBefore) {
    const keep = new Set(nodes);
    for (const old of previous.values()) if (!keep.has(old)) old.remove();
    nodes.forEach((node, i) => { if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null); });
  } else list.replaceChildren(...nodes);
  if (restored) placeSeatMenu(restored);
  if (focusedSeat) {
    const menu = findMenu(focusedSeat);
    const control = focused.dataset.hideTarget;
    menu?.querySelector(control ? '[data-hide-target="' + control + '"]' : "summary")?.focus({ preventScroll: true });
  }
  if (speechLink && !speechLink.isConnected) {
    const link = nodes.find(node => node.dataset.seatId === speechLink.closest(".seat")?.dataset.seatId)
      ?.querySelector(".seat-speech-link");
    if (link?.dataset.sequence === speechLink.dataset.sequence) link.focus({ preventScroll: true });
  }
}

// ---- 行动 ----
//
// 按钮完全由 legal_actions 生成。页面不判断"我能不能过牌"——那要复制一遍下注轮的
// 状态机，而复制出来的那一份会和权威分叉。权威没给的动作就没有按钮。

const ACTION_LABELS = {
  look: "看牌",
  raise_stake: "加一档",
  compare: "比牌",
  fold: "弃牌",
  check: "过牌",
  call: "跟注",
  bet: "下注",
  raise: "加注",
  all_in: "全下",
};

function rememberActionClock(view, previousView, startedAt) {
  const now = Date.now();
  const panel = view.action_panel, previous = previousView?.action_panel;
  const estimate = now + panel.remaining_ms - Math.max(0, now - startedAt) / 2;
  const prior = actionClocks.get(previousView);
  // 只约束同一报价。慢下行不能使已经消失的按钮复活，新的行动权按牌桌重新计时。
  const same = Number.isFinite(prior) && panel.is_actor && previous?.is_actor &&
    panel.hand_id === previous.hand_id && panel.expected_revision === previous.expected_revision &&
    panel.action_deadline_at === previous.action_deadline_at;
  actionClocks.set(view, same ? Math.min(prior, estimate) : estimate);
}

function remainingActionMs(view) {
  const deadline = actionClocks.get(view) ?? view.action_panel.action_deadline_at;
  return view.hand?.status === "active" && Number.isFinite(deadline) ? Math.max(0, deadline - Date.now()) : null;
}

function renderActions(view, sending = false) {
  const panel = view.action_panel;
  const row = el("action-buttons");
  const raiseRow = el("raise-row");
  const turnStatus = el("action-turn-status");
  const remaining = remainingActionMs(view);
  const turn = play?.turnContext?.(view, remaining);
  const canAct = !!turn;
  el("actions").dataset.canAct = String(canAct);
  el("actions").dataset.submitting = String(sending);
  row.inert = raiseRow.inert = !!state.checkingTurn || sending || el("table-main").dataset.stale === "true";
  el("actions").dataset.checking = String(!!state.checkingTurn);
  if (state.checkingTurn) {
    el("actions").dataset.canAct = "false";
    const message = "正在核对当前行动，牌桌计时继续";
    if (turnStatus.textContent !== message) turnStatus.textContent = message;
    el("action-deadline").textContent = message;
    return;
  }
  const me = view.seats?.find(seat => seat.is_viewer);
  const decision = view.room?.start_decision ?? null;
  const readiness = globalThis.TokenGoldRoomTools?.readiness?.(view);
  const waiting = readiness ? readiness.next
    : me?.state === "SIT_OUT" && me.stack === 0 ? "测试筹码用完了 · 座位已保留"
    : me?.state === "SIT_OUT" ? "你已暂离，回到牌桌后参与下一手"
    : me?.state === "SEATED" ? "准备后参与下一手"
    : decision?.reason === "inter_hand_display" ? "下一手自动开始"
    : !decision ? "准备好后开始下一手" : describeStart(decision, view.room, view.seats).replace(/（\d+ 秒）$/, "");
  const watching = view.hand?.status === "active" && me?.in_hand === false && me.connected && !me.leave_requested;
  const turnText = sending ? "正在确认出牌"
    : canAct ? turn.label ? ["轮到你", turn.offer, turn.stage].filter(Boolean).join(" · ") : "轮到你行动"
    : view.hand?.status === "active" && panel.is_actor && panel.legal_actions.length
      ? play?.turnContext ? "等待牌桌确认" : "行动组件未就绪，请刷新"
    : watching && me.state === "SIT_OUT" && me.stack > 0 ? "本手旁观 · 点「回到牌桌」参加下一手"
    : watching && me.state === "SEATED" ? "本手旁观 · 点「我准备好了」参加下一手"
    : watching && me.state === "READY" ? "本手旁观 · 已准备下一手"
    : view.hand?.status === "active" ? "等待其他玩家行动" : waiting;
  if (turnStatus.textContent !== turnText) turnStatus.textContent = turnText;

  if (!canAct) {
    row._actionsKey = null;
    row.replaceChildren();
    raiseRow.hidden = true;
    raiseRow._syncAmount = null;
    const seconds = view.hand?.status === "active" ? panel.is_actor ? null : remaining
      : readiness?.imminent ? decision?.remaining_ms : null;
    const clockLabel = watching ? " · 对方剩余 " : " · ";
    el("action-deadline").textContent = turnText + (Number.isFinite(seconds) ? clockLabel + Math.ceil(seconds / 1000) + " 秒" : "");
    return;
  }

  const timeout = panel.legal_actions.some(a => a.type === "check") ? "超时过牌" : "超时弃牌";
  el("action-deadline").textContent = sending || remaining === null ? turnText
    : `${turnText} · 约剩 ${Math.ceil(remaining / 1000)} 秒 · ${timeout}`;
  // 轮询时不移走指针或键盘正按住的按钮。新的行动权、金额或目标一定重绘。
  const targets = panel.legal_actions.some(a => a.type === "compare") ? play?.compareChoices?.(panel, view.seats) ?? [] : [];
  const key = JSON.stringify([panel.hand_id, panel.expected_revision, panel.legal_actions, view.viewer_seat_id, targets,
    view.hand?.pot_total, panel.current_bet, me?.committed_this_round, me?.stack]);
  if (row._actionsKey === key) {
    if (!raiseRow.hidden) raiseRow._syncAmount?.();
    return;
  }
  const nodes = [];
  let hasSizing = false;
  let offeredCompare = false;
  let lookButton = null;
  const allInCall = panel.legal_actions.some(a => a.type === "call" && a.all_in === true);
  for (const action of panel.legal_actions) {
    if (allInCall && action.type === "all_in") continue;
    if (action.type === "look" && view.room?.game_id === "zhajinhua") {
      lookButton = simpleActionButton(action, panel);
      continue;
    }
    if (action.type === "compare" && targets.length !== 1) {
      if (!offeredCompare && targets.length > 1) {
        const open = document.createElement("button");
        open.type = "button";
        open.className = "primary";
        open.dataset.action = "compare";
        open.setAttribute("aria-haspopup", "dialog");
        open.textContent = targets.every(t => t.amount === targets[0].amount) ? "比牌 " + targets[0].amount : "选择比牌";
        open.addEventListener("click", () => submitAction("compare", null, panel));
        nodes.push(open);
      }
      offeredCompare = true;
      continue;
    }
    if (action.type === "bet" || action.type === "raise") {
      // 需要金额的动作不做成一键按钮：一键会替玩家选一个数，而选错数在无限注里
      // 就是选错了整手牌。点开尺寸输入框，由玩家自己填。
      const open = document.createElement("button");
      open.type = "button";
      open.className = "ghost";
      open.textContent = ACTION_LABELS[action.type] ?? action.type;
      // 和其余动作按钮一样标出动作名。少了这个，"下注"和"加注"在 DOM 里就只能靠
      // 中文标签指认，而标签是给人看的、会改。
      open.dataset.action = action.type;
      configureSizing(action, panel, view, me);
      open.setAttribute("aria-controls", "raise-row");
      open.setAttribute("aria-expanded", String(!raiseRow.hidden));
      open.addEventListener("click", openSizing);
      hasSizing = true;
      nodes.push(open);
      continue;
    }
    nodes.push(simpleActionButton(action, panel));
  }
  // 桌面操作行靠右。看牌后仍轮到本席，短筹码还可能同时失去多个动作。
  // 将看牌固定在行尾，原位只留禁用状态，避免第二击落到新报价或弃牌。
  if (lookButton) nodes.push(lookButton);
  else if (view.room?.game_id === "zhajinhua" && me?.looked === true) {
    const seen = document.createElement("button");
    seen.type = "button";
    seen.className = "ghost";
    seen.textContent = "已看牌";
    seen.disabled = true;
    nodes.push(seen);
  }
  if (!hasSizing) {
    raiseRow.hidden = true;
    raiseRow._syncAmount = null;
  }
  const focusedAction = document.activeElement?.dataset?.action;
  row.replaceChildren(...nodes);
  row._actionsKey = key;
  if (focusedAction) nodes.find(node => node.dataset.action === focusedAction)?.focus({ preventScroll: true });
}

function simpleActionButton(action, panel) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = action.type === "fold" ? "ghost" : "primary";
  const target = state.view?.seats?.find(seat => seat.player_id === action.target_player_id);
  const label = target ? "与第 " + (target.seat_index + 1) + " 席比牌" : ACTION_LABELS[action.type] ?? action.type;
  // 跟注与全下把金额写在按钮上。玩家点之前必须知道这一下要付多少。
  const amount = typeof action.amount === "number" ? action.amount : null;
  const to = typeof action.to === "number" ? action.to : null;
  button.textContent = amount !== null ? `${label} ${amount}`
    : to !== null ? `${label} 到 ${to}` : label;
  if (action.type === "call" && action.all_in === true) button.textContent += "（全下）";
  button.dataset.action = action.type;
  button.addEventListener("click", () => submitAction(action.type, to, panel, action.target_player_id));
  return button;
}

function openSizing(event) {
  const row = el("raise-row");
  row.hidden = !row.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!row.hidden));
  if (!row.hidden && (event.detail === 0 || window.matchMedia("(pointer: fine)").matches)) {
    el("raise-amount").focus({ preventScroll: true });
  }
}

function configureSizing(action, panel, view, me) {
  const raiseRow = el("raise-row");
  const input = el("raise-amount");
  const slider = el("raise-slider");
  const presets = el("raise-presets");
  const cost = el("raise-cost");
  const label = ACTION_LABELS[action.type];
  el("raise-label").textContent = label + "到";
  el("raise-submit").textContent = "确认" + label;
  slider.setAttribute("aria-label", label + "到金额");
  const minTo = typeof action.min_to === "number" ? action.min_to : null;
  const maxTo = typeof action.max_to === "number" ? action.max_to : null;
  raiseRow.hidden = true;
  raiseRow.dataset.action = action.type;
  raiseRow.dataset.hand = panel.hand_id;
  raiseRow.dataset.revision = String(panel.expected_revision);
  if (minTo !== null) input.min = String(minTo);
  if (maxTo !== null) input.max = String(maxTo);
  input.value = minTo === null ? "" : String(minTo);
  slider.disabled = minTo === null || maxTo === null;
  slider.min = minTo === null ? "0" : String(minTo);
  slider.max = maxTo === null ? "0" : String(maxTo);
  el("raise-bounds").textContent = minTo !== null && maxTo !== null
    ? `${minTo} — ${maxTo}`
    : "";

  const quote = globalThis.TokenGoldWagerSizing?.quote({
    min: minTo, max: maxTo, pot: view.hand?.pot_total, current: panel.current_bet,
    committed: me?.committed_this_round, stack: me?.stack,
    call: panel.legal_actions.find(a => a.type === "call")?.amount ?? 0,
  });
  const buttons = (quote?.sizes ?? []).map(({ size, label, to }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.size = size;
    button.dataset.to = String(to);
    button.textContent = label + " " + to;
    button.setAttribute("aria-label", "填入" + label + "，" + ACTION_LABELS[action.type] + "到 " + to);
    button.addEventListener("click", () => {
      if (raiseRow.hidden || raiseRow._syncAmount !== sync) return;
      input.value = String(to);
      sync();
    });
    return button;
  });
  presets.replaceChildren(...buttons);
  presets.hidden = !quote;
  cost.hidden = !quote;
  function sync() {
    if (input.validity.valid) slider.value = input.value;
    if (!quote) return;
    const draft = input.validity.valid ? quote.preview(input.valueAsNumber) : null;
    const summary = draft ? "再投入 " + draft.extra + "，剩 " + draft.remaining : "请输入范围内的整数";
    if (cost.textContent !== summary) cost.textContent = summary;
    const confirm = draft?.remaining === 0 ? "确认全下" : "确认" + label;
    if (el("raise-submit").textContent !== confirm) el("raise-submit").textContent = confirm;
    for (const button of buttons) {
      const selected = String(!!draft && input.valueAsNumber === Number(button.dataset.to));
      if (button.getAttribute("aria-pressed") !== selected) button.setAttribute("aria-pressed", selected);
    }
  }
  raiseRow._syncAmount = sync;
  sync();
}

el("raise-slider").addEventListener("input", () => {
  el("raise-amount").value = el("raise-slider").value;
  el("raise-row")._syncAmount?.();
});
el("raise-amount").addEventListener("input", () => el("raise-row")._syncAmount?.());
el("raise-row").addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  const toggle = el("action-buttons").querySelector('[aria-controls="raise-row"]');
  if (toggle) { toggle.click(); toggle.focus({ preventScroll: true }); }
});

function submitSizedAction() {
  const panel = state.view?.action_panel ?? null;
  const row = el("raise-row");
  if (!panel?.is_actor || row.hidden || row.dataset.hand !== panel.hand_id
    || row.dataset.revision !== String(panel.expected_revision)) return;
  const type = row.dataset.action;
  const input = el("raise-amount");
  const to = input.valueAsNumber;
  if (!input.reportValidity() || !Number.isSafeInteger(to)) return;
  submitAction(type, to, panel);
}
el("raise-submit").addEventListener("click", submitSizedAction);

// F2：提交必须带 hand_id 与 expected_revision，并且带一个幂等键。三者都来自权威投影。
// 幂等键把"网络重发"和"玩家真的又点了一次"区分开——没有它，一次重发就是一次重复下注。
async function submitAction(type, to, panel, targetPlayerId) {
  const session = state.sessionToken;
  const current = () => session && state.sessionToken === session && !seatDeparture && !state.disconnected
    && !state.pollingStopped && !document.hidden && !state.checkingTurn
    && el("conn-state").dataset.state === "connected"
    && state.view?.action_panel?.is_actor && play?.turnContext?.(state.view, remainingActionMs(state.view))
    && state.view.action_panel.hand_id === panel.hand_id
    && state.view.action_panel.expected_revision === panel.expected_revision;
  if (handSubmission || !current()) return;
  const request = handSubmission = { hand: panel.hand_id, revision: panel.expected_revision, sent: false };
  try {
    if (!play || !actionPrompt) throw new Error("行动确认组件未就绪，请刷新页面。");
    const warning = play.risk(panel, type, to);
    if (warning && !(await actionPrompt.ask(warning, panel, remainingActionMs(state.view)))) return;
    if (type === "compare" && targetPlayerId === undefined) {
      targetPlayerId = await actionPrompt.choose(panel, remainingActionMs(state.view), state.view.seats);
      if (typeof targetPlayerId !== "string" || !panel.legal_actions.some(action =>
        action.type === "compare" && action.target_player_id === targetPlayerId)) return;
    }
    if (!current() || handSubmission !== request) return;
    // 只锁当前行动行。确认加注按钮跨轮复用，不能由上一轮回执单独解锁。
    clearError(el("action-issue"));
    request.sent = true;
    renderActions(state.view, true);
    showChatTurn("connected", state.view, true);
    const params = {
      hand_id: panel.hand_id,
      expected_revision: panel.expected_revision,
      action: type,
      idempotency_key: `${panel.hand_id}:${panel.expected_revision}:${type}:${to ?? ""}`,
    };
    // 命令面收的是 amount，而它的语义是"下注/加注后的目标总额"，不是增量——
    // holdem.cjs 的 requireLegalAction 拿它直接对 min_to / max_to 比。所以
    // legal_actions 里的 min_to/max_to 与这里的 amount 是同一个尺度。
    if (targetPlayerId !== undefined) {
      params.target_player_id = targetPlayerId;
      params.idempotency_key += ":" + targetPlayerId;
    }
    if (typeof to === "number") params.amount = to;
    const payload = await act("hand.act", params, { signal: AbortSignal.timeout(10_000) });
    if (state.sessionToken !== session || handSubmission !== request) return;
    const receipt = payload?.result?.result;
    if (payload?.ok !== true || receipt?.accepted !== true ||
        receipt.hand_id !== request.hand || receipt.revision !== request.revision + 1) {
      throw new Error("unconfirmed_action");
    }
    request.accepted = true;
    el("raise-row").hidden = true;
    clearError(el("global-error"));
    await refresh();
  } catch (error) {
    if (state.sessionToken === session && handSubmission === request) {
      const issue = el("action-issue");
      request.checking = request.sent && (!error?.status || error.status >= 500 || error.status === 408);
      issue.textContent = request.checking
        ? "未收到出牌确认，请先核对牌桌。系统不会自动重发。" : explain(error);
      issue.hidden = false;
      if (request.sent) await refresh();
    }
  } finally {
    // 成功后等权威视图推进。若本次 refresh 被新轮询取代，不能暂时放开旧按钮。
    // 未知回执的只读核对也可能被另一条查询取代。只有采用了视图才能开放重选。
    if (handSubmission === request && !request.accepted && !request.checking) {
      handSubmission = null;
      if (request.sent && state.sessionToken === session && state.view && !seatDeparture) {
        renderActions(state.view);
        showChatTurn(el("conn-state").dataset.state, state.view);
      }
    }
  }
}

// ---- 座位控制 ----

// 本人授权后的 token 只存活在提交函数局部，不进入状态对象、DOM、URL 或 storage。
let modelBindingBusy = false;
// 过期前开始的授权读取，即使在重连后才返回，也不能继续交付。已交付的本机任务仍可收尾。
let modelSyncEpoch = 0;
let modelBindingCompletion = null;
let modelActivationPending = false;
let localSeatCleanup = null;
let modelBindingRequest = null;
// 仅标记当前页请求过的绑定；未知回执也不能被旧投影误当作不存在。不保存令牌。
let modelBindingResidual = null;

function setModelBindingBusy(busy) {
  // All three seat operations share device, studio and binding controls.
  // Pair every transition with a render from the current owner, including
  // failure/cancel/seat changes; never wait for a later status poll.
  modelBindingBusy = busy;
  renderAgentConnection(agentRawView());
}

function pauseWakeControls(reason) {
  const ticket = { sessionToken: state.sessionToken, reason };
  wakeAuthorizationOperations.add(ticket);
  if (wakeControls !== null) wakePauseTicket = wakeControls.pause(reason);
  else state.viewGeneration += 1;
  return ticket;
}

function resumeWakeControls(ticket) {
  if (!wakeAuthorizationOperations.delete(ticket) || ticket.sessionToken !== state.sessionToken) return;
  const pending = [...wakeAuthorizationOperations].find((item) => item.sessionToken === state.sessionToken);
  if (wakeControls === null) { state.viewGeneration += 1; return; }
  if (pending !== undefined) {
    wakePauseTicket = wakeControls.pause(pending.reason);
    return;
  }
  if (wakePauseTicket !== null) wakeControls.resume(wakePauseTicket);
  wakePauseTicket = null;
}

function renderModelWake() {
  if (wakeControls === null) return;
  const view = wakeControls.snapshot();
  const current = modelViewCurrent();
  el("modelWakeControls").disabled = false;
  el("modelWakeControls").dataset.state = view.ui_state;
  el("modelWakeForm").setAttribute("aria-busy", String(["starting", "stopping"].includes(view.ui_state)));
  const remoteConnector = view.transport === "remote_connector";
  const fixedTarget = view.target_configured === true || remoteConnector;
  const taskInput = el("modelWakeTaskId");
  if (taskInput.value !== view.fields.threadId) taskInput.value = view.fields.threadId;
  taskInput.disabled = fixedTarget || !view.editable;
  el("modelWakeTaskField").hidden = fixedTarget;
  el("modelWakeFixedTarget").hidden = !fixedTarget;
  el("modelWakeFixedTarget").textContent = remoteConnector && view.target_configured !== true
    ? "等待本机连接器接入。目标游戏任务只在你自己的设备上绑定，UUID不向页面公开。连接器接入后才能确认并开启通知窗口。"
    : remoteConnector
      ? "本机连接器已绑定当前游戏任务，UUID不向页面公开。开启前请让目标任务结束当前回复并保持空闲；任务正在运行时，通知可能已接收却不能并发结清。"
      : "发送器已固定当前游戏任务，UUID不向页面公开。开启前请让目标任务结束当前回复并保持空闲；任务正在运行时，通知可能已接收却不能并发结清。";
  for (const [id, name] of [["modelWakeMaxNotifications", "maxNotifications"],
    ["modelWakeDurationSeconds", "durationSeconds"]]) {
    const input = el(id);
    if (input.value !== view.fields[name]) input.value = view.fields[name];
    input.disabled = !view.editable;
  }
  if (view.limits !== null) {
    el("modelWakeMaxNotifications").max = String(view.limits.max_notifications);
    el("modelWakeDurationSeconds").max = String(view.limits.max_duration_ms / 1000);
  } else {
    el("modelWakeMaxNotifications").removeAttribute("max");
    el("modelWakeDurationSeconds").removeAttribute("max");
  }
  el("modelWakeConsent").checked = view.consent;
  el("modelWakeConsent").disabled = !current || !view.editable;
  el("modelWakeStart").disabled = !current || !view.can_start;
  el("modelWakeStop").disabled = !view.can_stop;
  el("modelWakeRetry").disabled = !view.can_retry || (!current && view.ui_state !== "stop_unknown");
  el("modelWakeRetry").hidden = !["start_unknown", "stop_unknown"].includes(view.ui_state);
  el("modelWakeRetry").textContent = view.retry_text;
  el("modelWakeLimits").textContent = view.limits === null ? "通知能力或限制未知，已禁用开启。"
    : `本服务实际上限：${view.limits.max_notifications} 次、${view.limits.max_duration_ms / 1000} 秒。次数是上限，不保证 AI 回复。`;
  for (const [id, value] of [["modelWakeStatus", view.status_text], ["modelWakeCounts", view.counts_text],
    ["modelWakeTiming", view.timing_text], ["modelWakeCleanup", view.cleanup_text], ["modelWakeValidation", view.validation],
    ["modelWakeError", view.error]]) el(id).textContent = value;
  el("modelWakeError").hidden = view.error === "";
  if (!current && state.view) el("modelWakeStatus").textContent = "牌桌正在同步，暂不能开启通知。下方是上次核对的状态，仍可请求停止。";
}

for (const [id, name] of [["modelWakeTaskId", "threadId"], ["modelWakeMaxNotifications", "maxNotifications"],
  ["modelWakeDurationSeconds", "durationSeconds"]]) {
  el(id).addEventListener("input", () => wakeControls?.setField(name, el(id).value));
}
el("modelWakeConsent").addEventListener("change", () => wakeControls?.setConsent(modelViewCurrent() && el("modelWakeConsent").checked));
el("modelWakeForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if (modelViewCurrent()) void wakeControls?.start();
});
el("modelWakeRetry").addEventListener("click", () => {
  if (modelViewCurrent() || wakeControls?.snapshot().ui_state === "stop_unknown") void wakeControls?.retry();
});
el("modelWakeStop").addEventListener("click", () => { void wakeControls?.stop(); });

function postWake(route, body, options) {
  // 「核对并重试」先查状态再决定是否发起开启，两次请求之间也可能断网。
  if (route === "/api/model/wake/start" && !modelViewCurrent()) throw new Error("table_view_stale");
  return post(route, body, options);
}

function modelConnectionLabel(connection) {
  return {
    disabled: "本入口未开启 AI 连接",
    unbound: "尚未绑定本席 AI",
    awaiting_host: "已授权，等待宿主连接",
    host_seen: "已收到本席宿主请求",
  }[connection?.state] ?? "未接入";
}

function modelSeatAvailable(view) {
  const me = view?.seats.find((seat) => seat.is_viewer) ?? null;
  return state.sessionToken !== null && state.seatId !== null && view?.model_connection !== undefined
    && view.model_connection.state !== "disabled" && me !== null && me.seat_id === state.seatId
    && me.leave_requested !== true && me.public_scope_confirmed === true;
}

function modelViewCurrent() {
  return !!state.view && !state.disconnected && !state.pollingStopped && el("conn-state").dataset.state === "connected";
}

function modelBindingMatches(bindingId) {
  const view = state.view, connection = view?.model_connection;
  return modelSeatAvailable(view) && view.viewer_seat_id === state.seatId && connection.seat_id === state.seatId
    && ["awaiting_host", "host_seen"].includes(connection.state)
    && typeof bindingId === "string" && !!bindingId.trim() && bindingId === connection.binding_id;
}

function gameSessionFitsTable(agent, view) {
  const session = agent.gameSession?.state;
  const game = view?.room?.game_id ?? "holdem";
  return session !== "desktop_test_only" && (session !== "desktop_game" || game === "holdem"
    || (game === "zhajinhua" && agent.companionCards === true));
}

function currentModelBindingResidual() {
  return modelBindingResidual?.session === state.sessionToken && modelBindingResidual?.seat === state.seatId;
}

function renderModelConnection(view) {
  const connection = view?.model_connection;
  const residual = currentModelBindingResidual();
  const agent = agentUiView();
  el("model-connection-state").textContent = residual && connection?.state === "unbound"
    ? "本席绑定已请求，请确认接入或撤销" : modelConnectionLabel(connection);
  const available = modelSeatAvailable(view);
  const current = modelViewCurrent();
  const bound = ["awaiting_host", "host_seen"].includes(connection?.state);
  const connected = available && bound && agent.driverReady === true;
  const connectLink = el("seat-connection-link");
  connectLink.hidden = !available || connected || view.model_adapter?.attached === true || state.disconnected;
  connectLink.textContent = bound || residual ? "检查 AI 连接" : "配置本席 AI";
  const recovery = seatRecoveryOffered(agent, view);
  const needsCheck = recovery || (current && available && seatNeedsCheck(agent, view));
  const cleanup = agentRawView().seatSlotOccupied && !agentRawView().canRevokeSeat;
  const notice = el("companion-recheck");
  notice.hidden = !needsCheck;
  const note = !needsCheck ? "" : recovery ? recoveryNotice(agent)
    : agent.seatFailure ? agent.seatFailure : cleanup || !agent.canRevokeSeat
    ? "旧连接待核对。可继续手动打牌。"
    : agent.busy ? "正在检查助手，可继续打牌。"
    : agent.statusRetryPending ? "暂时联系不上助手，正在自动核对。打牌不受影响，AI 仍可能发言。"
    : "助手连接待核对。可继续打牌，AI 仍可能发言。";
  if (el("companion-recheck-note").textContent !== note) el("companion-recheck-note").textContent = note;
  const recheck = el("companion-recheck-button");
  recheck.disabled = !needsCheck || agent.busy || state.studioBusy;
  recheck.textContent = agent.canRevokeSeat ? "检查助手" : recovery && !recoveryNeedsSettings(agent) ? "恢复本席 AI" : "管理连接";
  if (needsCheck) el("model-connection-state").textContent = agent.seatFailure ? "本席助手已停用" : "本席助手连接待核对";
  const usage = connected ? agent.seatUsage : null;
  const me = view?.seats?.find(s => s.is_viewer);
  if (view?.model_adapter?.attached !== true) {
    // 桌边只报当前席位能确认的状态。设备私测和历史请求都不能证明助手在线。
    const host = agent.companion?.host === "api" ? "API" : deviceHostName(agent);
    const compact = !current ? "等待同步" : me?.ai?.mode === "OFF" ? "已关闭"
      : agent.seatFailure ? "已停用" : needsCheck ? "待核对"
      : connected ? (host ? host + " 已接入" : "已接入")
      : connection?.state === "host_seen" ? "已收到请求" : bound || residual ? "等待接入"
      : connection?.state === "disabled" ? "不可用" : "未接入";
    el("adapter-state").textContent = compact;
  }
  // A successful transfer belongs to this binding and this hand only.
  // It says nothing about the outcome of an outstanding model request.
  const recovered = connected && agent.canRevokeSeat && me?.ai?.mode === "ON" && me.connected !== false
    && !["OFFLINE", "DEGRADED"].includes(me.ai.status) && Number.isSafeInteger(view.room?.hand_index)
    && agentSeatBinding?.recoveredHand === view.room.hand_index;
  const title = recovered ? "搭档已接回" : "我的搭档";
  if (el("companion-title").textContent !== title) el("companion-title").textContent = title;
  if (me?.ai?.mode === "OFF" && connection?.state === "unbound" && !residual) {
    connectLink.hidden = true;
    el("model-connection-state").textContent = "本席 AI 已关闭";
  }
  usagePanel?.renderTable(usagePanel.tableAllowance(usage, view?.room?.hand_index, me, view));
  const detail = el("seat-usage-link");
  detail.hidden = !usage;
  detail.textContent = usage?.refreshing ? "正在核对调用次数" : usage?.hand_index === null ? "整场用量待核对" : usage ? "最近核对 · 整场已调用 " + usage.calls + "/" + usage.policy.per_session
    + (usage.calls >= usage.policy.per_session ? " · 预算已满" : "") : "";
  const localOccupied = agent.canRevokeSeat === true;
  const cannotBind = !!seatDeparture || !current || !available || modelBindingBusy || state.studioBusy || agent.busy
    || agent.seatSlotOccupied || bound || residual || !el("model-consent").checked;
  el("model-consent").disabled = !current || !available || modelBindingBusy;
  const compatible = gameSessionFitsTable(agent, view);
  const budgetProblem = !bound && !localOccupied && agent.deviceDriverReady && agentConnection?.budgetIssue?.();
  el("model-connect-seat").disabled = cannotBind || !compatible || !!budgetProblem || agent.approved !== true || agent.deviceDriverReady !== true
    || (el("model-reviewed").checked && studioBaselineStale(agent));
  el("model-bind-download").disabled = cannotBind;
  el("model-unbind").disabled = !available || (!bound && !localOccupied && !residual) || modelBindingBusy || state.studioBusy;
  const canOfferRecovery = available && bound && !localOccupied;
  el("model-recover-seat").hidden = !canOfferRecovery;
  el("model-recovery-help").hidden = !canOfferRecovery || cleanup;
  el("model-recover-seat").disabled = !current || !canOfferRecovery || !modelBindingMatches(connection.binding_id)
    || !!seatDeparture || modelBindingBusy
    || state.studioBusy || agent.busy || agentRawView().seatSlotOccupied === true;
  const isApiSeat = agent.companion?.host === "api" || selectedAgentInstance === "api";
  el("model-connection-help").textContent = connected
    ? (isApiSeat ? "本席 API 搭档已接入。牌局回复按你的 API 服务计费。" : "本席 AI 已接入。游戏回复消耗宿主额度。")
    : connection?.state === "host_seen"
      ? "协调器收到过本席宿主请求，不代表持续在线或无点击主动唤醒。宿主停止后可能需要你发消息或点击继续。"
      : agent.approved !== true || agent.deviceDriverReady !== true
        ? "普通接入需要本机来源已批准、设备 AI 已准备；不要求先私测。手动文件接入请展开高级选项。"
        : (isApiSeat ? "本机 API 搭档已就绪。本人同意后可接入本席，网页不收密钥，也不会自动私测。" : "设备已就绪。本人同意后可接入本席，不需要另填模型 API，也不会自动私测。");
  if (!current) {
    el("model-connection-state").textContent = "等待牌桌同步";
    el("model-connection-help").textContent = "牌桌同步后才能接入或恢复 AI。仍可撤销原连接。";
  } else if (cleanup && !modelBindingBusy) {
    el("model-connection-help").textContent = "旧任务的本机清理尚未确认。"
      + (bound ? "先撤销 AI 连接以停止旧席授权。" : "")
      + (agent.canDisconnect ? "" : "助手恢复后点「重新授权网页」，只核对授权，不启动模型。")
      + "确认其他页面不再使用后，点「断开本网页授权」完成清理，再连接并手动接入本席。";
  } else if (needsCheck && localOccupied) {
    const stopped = ["cancelled", "stopped"].includes(automaticSeatPhase());
    el("model-connection-help").textContent = note + " 检查只读取状态，不重发问题。"
      + (stopped ? "本次自动接入已停止，不会自动重试接入。" : "");
  } else if (localOccupied && !modelBindingBusy && !modelBindingMatches(agentSeatBinding?.bindingId)) {
    el("model-connection-help").textContent = "本机任务与当前牌桌绑定不一致，请先核对。撤销会清理原任务并撤销牌桌当前绑定。不会自动重试。";
  } else if (available && !compatible && !connected) {
    el("model-connection-help").textContent = "请在设置中选择支持这张桌的游戏会话，再接入本席 AI。";
  } else if (available && budgetProblem && !residual) {
    el("model-connection-help").textContent = budgetProblem;
  } else if (agent.autoSeatBinding === true && !connected) {
    const phase = automaticSeatPhase();
    el("model-connection-help").textContent = phase === "running"
      ? "正在按设备批准自动接入本席；无需再次勾选，也不会下载文件或私测。"
      : ["cancelled", "stopped"].includes(phase)
        ? "本次自动接入已停止，不会自动重试。" + (bound || residual || localOccupied
          ? "请先核对本席连接，确认撤销后再手动接入。" : "需要时可手动接入。")
        : (isApiSeat ? "已允许自动接入：确认房间公开范围且本席 AI 开启后，会按已保存的风格偏好接入本机 API 搭档；牌局回复按你的 API 服务计费。" : "已允许自动接入：确认房间公开范围且本席 AI 开启后，会读取已保存档案并接入；游戏回复消耗宿主额度。");
  }
}

el("model-review-back").addEventListener("click", () => {
  if (el("model-review-back").hidden || el("model-review-back").disabled || !state.sessionToken) return;
  selectWorkspace("studio");
  el("ai-profile-read").focus();
});
el("model-reviewed").addEventListener("change", () => {
  el("model-consent").checked = false;
  renderStudioVersions();
  if (state.view !== null) renderModelConnection(state.view);
});
el("model-consent").addEventListener("change", () => {
  if (state.view !== null) renderModelConnection(state.view);
});

el("model-bind-form").addEventListener("submit", (event) => {
  event.preventDefault();
  cancelAutomaticSeat();
  return bindModelSeat({ manualDownload: event.submitter?.id === "model-bind-download" });
});

function recoveryNeedsSettings(agent) {
  return !!agent.approvalUrl || agent.state === "error" || !!el("model-connection-error").textContent;
}

function recoveryNotice(agent) {
  if (agent.approvalUrl) return "请到设置完成本机批准，再确认恢复。";
  if (recoveryNeedsSettings(agent)) return "本席 AI 控制未恢复。请到设置核对原连接。";
  return "本窗口还不能控制搭档。原 AI 仍可能发言并消耗额度。";
}

el("model-recover-seat").addEventListener("click", () => { void recoverModelSeat(); });

async function recoverModelSeat() {
  if (!modelViewCurrent() || seatDeparture || modelBindingBusy || state.studioBusy || agentUiView().busy
    || agentUiView().canRevokeSeat || agentRawView().seatSlotOccupied === true || !modelSeatAvailable(state.view)) return;
  const bindingId = state.view.model_connection.binding_id;
  if (!modelBindingMatches(bindingId)) return;
  const session = state.sessionToken, seat = state.seatId, agentEpoch = agentUiEpoch;
  const reviewGeneration = state.viewGeneration, syncEpoch = modelSyncEpoch;
  const source = agentConnection;
  const available = () => !seatDeparture && session === state.sessionToken && seat === state.seatId &&
    agentEpoch === agentUiEpoch && source === agentConnection && reviewGeneration === state.viewGeneration &&
    syncEpoch === modelSyncEpoch && modelViewCurrent() && modelBindingMatches(bindingId) && !modelBindingBusy &&
    !state.studioBusy && !agentUiView().busy && !agentUiView().canRevokeSeat &&
    agentRawView().seatSlotOccupied !== true && modelSeatAvailable(state.view);
  const isApiSeat = agentUiView().companion?.host === "api" || selectedAgentInstance === "api";
  if (!await askLocalChoice({ heading:"将本席 AI 转交给这个窗口？", action:"确认转交",
    detail: isApiSeat ? "旧窗口会失去本席控制。原任务保留，不会重启或重新测试。API 搭档仍按牌局事件请求你的模型服务并计费。" : "旧窗口会失去本席控制。原任务和人格保留，不会重启或重新测试。AI 仍按牌局事件使用宿主额度。" },
    available) || !available()) return;
  cancelAutomaticSeat();
  const wakeTicket = pauseWakeControls("正在恢复原本席 AI 控制");
  // Pausing wake intentionally advances the generation. Late replies must
  // match this new one, while consent only applied to reviewGeneration.
  const generation = state.viewGeneration;
  let local = agentConnection, completeBinding;
  const sameOwner = () => session === state.sessionToken && seat === state.seatId
    && agentEpoch === agentUiEpoch && local === agentConnection;
  const isCurrent = () => !seatDeparture && sameOwner() && generation === state.viewGeneration
    && syncEpoch === modelSyncEpoch && modelViewCurrent() && modelBindingMatches(bindingId);
  setModelBindingBusy(true);
  modelBindingCompletion = new Promise((resolve) => { completeBinding = resolve; });
  clearError(el("model-connection-error"));
  el("model-connection-feedback").textContent = "正在确认网页授权并核验原本席连接；不重建模型任务。";
  try {
    local = local ?? await loadAgentConnection();
    if (!isCurrent()) throw new Error("model_recovery_failed");
    await local.authorize({ recoverSeat: sessionEntry?.fromHistory === true }); // Pair/status only. Never prepare or replace a host.
    if (!isCurrent()) throw new Error("model_recovery_failed");
    const approved = local.snapshot();
    if (approved.state === "approval_required") {
      el("model-connection-feedback").textContent = "请先完成上方本机允许；批准后再点击恢复本席 AI，不会自动转交。";
      return;
    }
    if (!approved.approved) throw new Error("model_recovery_failed");
    if (!approved.seatRecovery) throw new Error("agent_recovery_unsupported");
    const result = await post("/api/model/recover", {
      session_token: session, expected_binding_id: bindingId, acknowledged: true,
    }, { signal: AbortSignal.timeout(5_000) });
    if (!isCurrent() || result.binding?.binding_id !== bindingId || result.binding.seat_id !== seat
      || result.connection?.table_origin !== window.location.origin) {
      throw new Error("model_recovery_failed");
    }
    modelActivationPending = true;
    await local.resumeSeat(result.connection);
    const leavingOwner = sameOwner() && seatDeparture?.session === session && seatDeparture?.seat === seat
      && seatDeparture?.agent === local && seatDeparture?.epoch === agentEpoch && seatDeparture?.generation === generation;
    if (!sameOwner() || (generation !== state.viewGeneration && !leavingOwner)) return;
    const resumed = local.snapshot();
    if (!resumed.approved || resumed.busy || !resumed.canRevokeSeat
      || !["active", "material_accepted_waiting_driver"].includes(resumed.seat)) throw new Error("model_recovery_failed");
    agentSeatBinding = { agent: local, session, seat, epoch: agentEpoch, bindingId,
      profileRevision: resumed.seatProfileRevision ?? null, recoveredHand: state.view.room?.hand_index };
    if (leavingOwner) return;
    if (!isCurrent()) throw new Error("model_recovery_failed");
    renderAgentConnection(resumed);
    el("model-connection-feedback").textContent = resumed.driverReady
      ? "上次操作中，本席 AI 控制已恢复，保留原任务和人格，未重新创建任务。没有重新测试模型。"
      : "原本席材料控制已恢复，但本机未配置驱动；不能视为 AI 已就绪。";
  } catch (failure) {
    if (sameOwner() && !seatDeparture) {
      showError(el("model-connection-error"), new Error(MESSAGES[failure?.code ?? failure?.message] ?? MESSAGES.model_recovery_failed));
      el("model-connection-feedback").textContent = "恢复没有确认成功，未重建、下载或自动重试。请检查状态；清理未确认时可显式断开本网页授权。";
    }
  } finally {
    modelActivationPending = false; modelBindingCompletion = null; completeBinding();
    resumeWakeControls(wakeTicket); setModelBindingBusy(false);
  }
}

async function bindModelSeat({ manualDownload = false, automatic = null } = {}) {
  if (!modelViewCurrent() || seatDeparture || modelBindingBusy || state.studioBusy || agentUiView().busy || state.sessionToken === null
    || (automatic ? !autoSeatEligible() : !el("model-consent").checked)) return;
  const local = agentConnection;
  // A saved budget must never downgrade silently. A blocked automatic
  // attempt is consumed: editing a preference later cannot start the seat.
  if (!manualDownload && local?.budgetIssue?.()) {
    renderModelConnection(state.view);
    return;
  }
  const session = state.sessionToken;
  const seat = state.seatId;
  const wakeTicket = pauseWakeControls("正在换发本席 AI 连接");
  const generation = state.viewGeneration, agentEpoch = agentUiEpoch, syncEpoch = modelSyncEpoch;
  const pageProfile = state.savedProfile;
  const reviewedOnly = !automatic && !manualDownload && el("model-reviewed").checked;
  let savedProfile = manualDownload ? null : pageProfile;
  const sameOwner = () => session === state.sessionToken && seat === state.seatId
    && agentEpoch === agentUiEpoch && local === agentConnection;
  const isCurrent = () => syncEpoch === modelSyncEpoch && modelViewCurrent() && modelSeatAvailable(state.view)
    && !seatDeparture && session === state.sessionToken && seat === state.seatId
    && generation === state.viewGeneration && agentEpoch === agentUiEpoch
    && (manualDownload || (pageProfile === state.savedProfile && local === agentConnection))
    && (!automatic || (automaticSeatAttempt === automatic && automatic.phase === "running"
      && state.view.seats.some((me) => me.is_viewer && me.seat_id === seat
        && me.ai?.mode === "ON" && me.public_scope_reconfirm_reason == null)));
  setModelBindingBusy(true);
  let completeBinding;
  modelBindingCompletion = new Promise((resolve) => { completeBinding = resolve; });
  clearError(el("model-connection-error"));
  try {
    if (!modelSeatAvailable(state.view)) throw new Error("model_seat_unavailable");
    if (agentUiView().seatSlotOccupied) {
      throw new Error("model_local_revoke_required");
    }
    if (currentModelBindingResidual() || ["awaiting_host", "host_seen"].includes(state.view.model_connection.state)) {
      throw new Error("model_binding_revoke_required");
    }
    const deviceReady = () => {
      const view = local?.snapshot();
      return view?.approved === true && view.deviceDriverReady === true && gameSessionFitsTable(view, state.view);
    };
    if (!manualDownload && !deviceReady()) throw new Error("model_device_not_ready");
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      throw new Error("secure_random_unavailable");
    }
    if (!manualDownload) {
      // Manual and automatic seat entry share the current saved profile.
      // A page cache is neither proof of an empty store nor the latest revision.
      savedProfile = await local.readProfile();
      if (!isCurrent()) return;
      // A deliberate switch from the Studio must not adopt an intervening
      // save. Never send an out-of-date name or limits to the table first.
      if (reviewedOnly && (!pageProfile || !savedProfile
        || savedProfile.profile_id !== pageProfile.profile_id || savedProfile.revision !== pageProfile.revision
        || JSON.stringify(savedProfile.content) !== JSON.stringify(pageProfile.content))) {
        state.studioConflict = true;
        el("model-consent").checked = false;
        el("model-connection-feedback").textContent = "";
        throw new Error("model_review_changed");
      }
      // The seat uses this fresh snapshot only. A different tab may have saved
      // a new revision since the Studio draft was loaded.
    }
    let profileBinding;
    if (!manualDownload) {
      const { configureProfileForSeat } = await import("/ai-studio.mjs");
      if (!isCurrent()) return;
      const me = state.view?.seats.find((item) => item.is_viewer);
      profileBinding = await configureProfileForSeat(savedProfile, {
        expectedRevision: me?.ai?.configuration?.revision ?? 0, seatId: seat, gameId: state.view?.room?.game_id ?? "holdem",
        configure: (params) => act("ai.configure", params), isCurrent,
      });
      // The configuration is a new accepted revision: do not replay an older bind receipt.
      modelBindingRequest = `model-bind-${crypto.randomUUID()}`;
    } else modelBindingRequest ??= `model-bind-${crypto.randomUUID()}`;
    if (!isCurrent()) return;
    if (state.view.model_connection.state !== "unbound") throw new Error("model_binding_changed");
    if (!manualDownload && !deviceReady()) throw new Error("model_device_not_ready");
    modelBindingResidual = { session, seat };
    const result = await post("/api/model/bind", {
      session_token: session,
      acknowledged: true,
      binding_request_id: modelBindingRequest,
    });
    if (!isCurrent()) {
      if (sameOwner() && !seatDeparture) throw new Error("model_binding_changed");
      return;
    }
    const connection = result.connection;
    const bindingId = result.binding?.binding_id;
    if (typeof bindingId !== "string" || !bindingId.trim() || result.binding.seat_id !== seat
      || (state.view.model_connection?.state !== "unbound" && !modelBindingMatches(bindingId))
      || connection?.schema !== "tokengame.model-connection.v1"
      || typeof connection.model_token !== "string" || typeof connection.table_origin !== "string") {
      throw new Error("model_connection_invalid");
    }
    if (!manualDownload) {
      if (!deviceReady()) throw new Error("model_device_not_ready");
      modelActivationPending = true;
      await local.activateSeat(connection, profileBinding ? { profileBinding } : {});
      // An activation already sent before Leave must settle. A positive receipt
      // may establish cleanup ownership, never readiness or a new-seat binding.
      const leavingOwner = sameOwner() && seatDeparture?.session === session && seatDeparture?.seat === seat
        && seatDeparture?.agent === local && seatDeparture?.epoch === agentEpoch && seatDeparture?.generation === generation;
      if (!sameOwner() || (generation !== state.viewGeneration && !leavingOwner)) return;
      const activated = local.snapshot();
      const acceptedForSeat = activated.approved === true && !activated.busy
        && ["active", "material_accepted_waiting_driver"].includes(activated.seat) && activated.canRevokeSeat === true
        && (activated.seatProfileRevision ?? null) === (profileBinding?.revision ?? null);
      if (acceptedForSeat) {
        agentSeatBinding = { agent: local, session, seat, epoch: agentEpoch, bindingId,
          profileRevision: profileBinding?.revision ?? null, profileId: profileBinding?.profile_id ?? null };
        if (!leavingOwner) renderAgentConnection(activated);
      }
      if (leavingOwner) return;
      if (!isCurrent() || (state.view.model_connection?.state !== "unbound" && !modelBindingMatches(bindingId))) {
        throw new Error("model_binding_changed");
      }
      if (!acceptedForSeat || activated.driverReady !== true) throw new Error("model_agent_activation_failed");
    }
    if (!isCurrent()) return;
    if (manualDownload) {
      const blob = new Blob([JSON.stringify(connection, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `tokengame-ai-${seat}.json`;
      try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }
    modelBindingRequest = null;
    el("model-consent").checked = false;
    el("model-reviewed").checked = false;
    el("model-connection-feedback").textContent = !manualDownload
      ? `上次接入独立游戏助手时，${profileBinding ? `采用已保存第 ${profileBinding.revision} 版，后续保存须撤销再连接才采用。` : "使用默认身份和6条/25秒上限，未创建档案。"}没有自动发起私测。`
      : "下载请求已发出。工作室档案未确认被本席采用，JSON/CLI 回退不附人格。仅限源码版，由本人运行 npm run connection:activate -- \"<下载文件绝对路径>\"。成功后无需重启 MCP。好友包请用 05-AI.cmd。原下载文件不会自动删除，也不要粘贴其内容。";
    resumeWakeControls(wakeTicket);
    await refresh();
  } catch (error) {
    if (session === state.sessionToken && seat === state.seatId) {
      showError(el("model-connection-error"), error);
      if (currentModelBindingResidual()) {
        el("model-connection-feedback").textContent = "接入未完成或结果待确认。没有自动下载或重试；表端绑定可能仍有效，请先撤销 AI 连接。";
        resumeWakeControls(wakeTicket);
        await refresh();
      }
    }
  } finally {
    modelActivationPending = false;
    modelBindingCompletion = null;
    completeBinding();
    resumeWakeControls(wakeTicket);
    setModelBindingBusy(false);
  }
}

function revokeOwnedLocalSeat() {
  const local = agentConnection, binding = agentSeatBinding;
  // Reuse an explicit revoke already in flight; releasing the remote credential
  // ahead of that cleanup would again break the runner's final silent resolve.
  if (localSeatCleanup?.agent === local && localSeatCleanup.session === state.sessionToken
    && localSeatCleanup.seat === state.seatId && localSeatCleanup.epoch === agentUiEpoch) return localSeatCleanup.promise;
  if (!local || !agentUiView().canRevokeSeat) return Promise.resolve(false);
  const cleanup = { agent: local, session: state.sessionToken, seat: state.seatId, epoch: agentUiEpoch };
  cleanup.promise = (async () => {
    try {
      const revoked = await local.revokeSeat();
      if (revoked && agentSeatBinding === binding) agentSeatBinding = null;
      return revoked;
    } finally { if (localSeatCleanup === cleanup) localSeatCleanup = null; }
  })();
  localSeatCleanup = cleanup;
  return cleanup.promise;
}

el("model-unbind").addEventListener("click", async () => {
  cancelAutomaticSeat();
  if (seatDeparture || modelBindingBusy || state.studioBusy || agentUiView().busy || state.sessionToken === null) return;
  const session = state.sessionToken;
  // Freeze the target before local cleanup. A later poll may belong to a new grant.
  const expectedBinding = state.view?.model_connection?.binding_id ?? null;
  const owner = agentUiEpoch;
  const manualOpen = el("model-manual-controls").open;
  let offerConsent = false;
  const wakeTicket = pauseWakeControls("正在撤销本席 AI 连接");
  setModelBindingBusy(true);
  clearError(el("model-connection-error"));
  try {
    const local = agentConnection;
    let localRevoked = false, localFailure;
    if (local && agentUiView().canRevokeSeat) {
      try { localRevoked = await revokeOwnedLocalSeat(); }
      catch (error) { localFailure = error; }
    }
    // Runner 的 silent 收尾仍需有效令牌；本机失败也不能阻止本人撤销服务器权限。
    await post("/api/model/unbind", { session_token: session, expected_binding_id: expectedBinding });
    if (session !== state.sessionToken) return;
    modelBindingResidual = null;
    modelBindingRequest = null; // 远端世代已结束，清理失败不应保留旧请求。
    if (localFailure) throw localFailure;
    if (local?.snapshot().seatSlotOccupied === true) {
      el("model-connection-feedback").textContent = "远端已撤权，本机仍待确认；尚未开放重新接入或下载。";
      throw new Error("model_local_cleanup_unconfirmed");
    }
    el("model-consent").checked = false;
    el("model-connection-feedback").textContent = localRevoked
      ? "本席通道与本机任务已肯定撤销。可重新勾选同意并连接；不会自动采用新档案或调用模型。"
      : "本席 AI 连接已撤销，旧文件不能发起后续请求。仅使用源码版 CLI 回退时，才需由本人运行 npm run connection:clear 清本地活动槽位。已提交处理的请求可能仍完成。";
    resumeWakeControls(wakeTicket);
    await refresh();
    offerConsent = manualOpen && localRevoked;
  } catch (error) {
    if (session === state.sessionToken) {
      if ((error.code ?? error.message) === "model_binding_changed") {
        el("model-consent").checked = false;
        el("model-connection-feedback").textContent = "绑定已变化。请核对当前席位，再决定是否撤销。";
        resumeWakeControls(wakeTicket);
        await refresh();
      }
      if (session === state.sessionToken) showError(el("model-connection-error"), error);
    }
  } finally {
    resumeWakeControls(wakeTicket);
    setModelBindingBusy(false);
    if (offerConsent && session === state.sessionToken && owner === agentUiEpoch && !seatDeparture &&
        state.workspace === "settings" && state.settingsTab === "connection" && el("model-manual-controls").open &&
        !state.disconnected && state.view?.model_connection?.state === "unbound" && !agentUiView().seatSlotOccupied &&
        !el("model-consent").disabled && !el("model-consent").checked) el("model-consent").focus();
  }
});

// 消息只留在当前页面。钱包属于浏览器的玩家，不能用来解释其他席位的余额。
function displayCashOut(receipt, player) {
  cashOutNotice = receipt;
  const line = el("cash-out-status");
  if (receipt?.source === "wallet" && player?.id) receipt.owner ??= player.id;
  const synced = player && player.id === receipt?.owner && player.table_chips === null &&
    Number.isSafeInteger(player.balance) && player.balance >= 0;
  const pending = receipt?.state === "pending" && !synced;
  let message = "";
  if (receipt?.source === "wallet") {
    if (player && receipt.owner && receipt.owner !== player.id) {
      cashOutNotice = null;
      message = "当前玩家与原座位不符。请用原来的浏览器资料核对钱包。";
    } else if (!player || !Number.isSafeInteger(player.balance) || player.balance < 0) {
      message = "原座位和钱包余额尚未核实，请勿重复买入。";
    } else if (player.table_chips === null) {
      const before = receipt.lastBalance;
      const warning = el("entry-error");
      if (receipt.sessionNotice && warning.textContent === receipt.sessionNotice) clearError(warning);
      message = "当前无在桌筹码 · 钱包余额 " +
        (before !== undefined && before !== player.balance ? before + " → " : "") + player.balance;
    } else if (Number.isSafeInteger(player.table_chips) && player.table_chips >= 0) {
      receipt.lastBalance = player.balance;
      message = `钱包余额 ${player.balance} · 在桌 ${player.table_chips} 测试筹码。` +
        "所有页面掉线后，座位保留 120 秒。本手结束并释放座位后，余额会自动更新。";
    } else message = "在桌筹码尚未核实，请勿重复买入。";
  } else if (pending) message = "已离桌 · 本手还在结算，剩余筹码将在结束后退回钱包。";
  else if (receipt?.state === "returned" && Number.isSafeInteger(receipt.amount) && receipt.amount >= 0) {
    message = "已离桌 · 已退回 " + receipt.amount + " 测试筹码";
  } else if (receipt?.state === "pending" && synced) message = "已离桌 · 本手已结算";
  if (message && synced && receipt.source !== "wallet") message += " · 钱包余额 " + player.balance;
  line.hidden = !message;
  line.dataset.pending = String(pending);
  if (line.textContent !== message) line.textContent = message;
}

function setFundsHint(text, tone) {
  const hint = el("seat-funds-hint");
  if (hint.textContent !== text) hint.textContent = text;
  hint.dataset.tone = tone;
  hint.hidden = !text;
}

function refillStatus(view, me, player, pending, notice) {
  const wallet = !!me.player_identity;
  const amount = me.test_chip_refill_amount;
  const same = item => item && item.seat === me.seat_id && item.hand === view.room?.hand_index;
  if (pending?.seat === me.seat_id) return { text: "正在核对本次买入，请稍候。" };
  if (me.state !== "SIT_OUT" || me.leave_requested) return {};
  if (me.stack > 0) {
    if (!same(notice)) return {};
    const success = notice.amount === me.stack;
    const label = success ? (wallet ? "已买入 " : "已补充至 ") : "桌上已有 ";
    return { text: label + me.stack + " 测试筹码 · 点击「回到牌桌」参加下一手。", tone: "success" };
  }
  if (!me.test_chip_refill_available) return { text: "桌上筹码为 0 · 本手结束后可补充筹码。" };
  if (same(notice) && notice.error) return { text: notice.error, tone: "warning" };
  if (!wallet) return { text: "补充后仍会暂离，由你决定何时回桌。" };
  if (!player || player.id !== me.player_id || player.table_chips !== 0 ||
      !Number.isSafeInteger(player.balance) || !Number.isSafeInteger(amount)) {
    return { text: "桌上筹码为 0 · 买入会扣除钱包里的测试筹码，不会自动准备。" };
  }
  if (player.balance < amount) return {
    text: "钱包余额 " + player.balance + "，不足 " + amount + "。离桌后可在个人面板补足。", tone: "warning", insufficient: true,
  };
  return { text: "本次买入后钱包 " + player.balance + " → " + (player.balance - amount) + " · 不会自动准备。" };
}

function renderSeatControls(view) {
  const me = view.seats.find((seat) => seat.is_viewer) ?? null;
  const readyBtn = el("ready-toggle");
  const refillBtn = el("refill-test-chips");
  const sitoutBtn = el("sitout-toggle");
  const aiBtn = el("ai-toggle");

  if (me === null) {
    for (const button of [readyBtn, refillBtn, sitoutBtn, aiBtn]) button.disabled = true;
    setFundsHint("", "");
    refillBtn.hidden = true;
    el("simulate-disconnect").disabled = true;
    el("simulate-reconnect").disabled = true;
    return;
  }

  const isReady = me.state === "READY";
  const isSatOut = me.state === "SIT_OUT";
  const canRefill = me.test_chip_refill_available === true;
  const empty = isSatOut && me.stack === 0;
  const funds = refillStatus(view, me, playerPanel?.player, refillRequest, refillNotice);
  setFundsHint(funds.text ?? "", funds.tone ?? "");
  // 暂离之后回到牌桌走的就是这个按钮（setReady 会把 sit_out_after_hand 清掉），
  // 所以手内也不能禁用它——禁用等于把暂离变成不可逆。
  readyBtn.textContent = canRefill ? "请先补充测试筹码"
    : me.sit_out_after_hand ? "取消暂离" : me.state === "ACTIVE" ? "已自动续局"
    : isSatOut ? "回到牌桌" : isReady ? "撤回准备"
    : me.in_hand && view.hand?.status === "active" ? "准备下一手" : "我准备好了";
  readyBtn.setAttribute("aria-pressed", String((isReady || me.state === "ACTIVE") && !me.sit_out_after_hand));
  readyBtn.disabled = me.leave_requested === true || canRefill || (me.state === "ACTIVE" && !me.sit_out_after_hand);
  readyBtn.hidden = empty;
  if (empty || refillRequest) readyBtn.disabled = true;

  refillBtn.hidden = !canRefill;
  refillBtn.textContent = canRefill
    ? `${me.player_identity ? "从钱包买入" : "补充至"} ${me.test_chip_refill_amount ?? view.room?.starting_stack ?? "起始"}`
    : "补充测试筹码";
  refillBtn.disabled = !canRefill || !!refillRequest || !!funds.insufficient || me.leave_requested === true;

  // 暂离是单向命令：权威没有"取消暂离"这条路，回来只能靠 Ready。所以这里不做成
  // 开关——一个点了没反应的"取消"按钮比没有按钮更糟。
  sitoutBtn.textContent = me.sit_out_after_hand ? "已排定：本手后暂离"
    : isSatOut ? "已暂离" : view.room?.hand_active && me.in_hand ? "本手后暂离" : "暂离";
  sitoutBtn.hidden = empty;
  sitoutBtn.disabled = me.sit_out_after_hand === true || isSatOut || me.leave_requested === true || !!refillRequest;
  if (state.seatChange) {
    readyBtn.disabled = sitoutBtn.disabled = refillBtn.disabled = true;
    (state.seatChange.ready ? readyBtn : sitoutBtn).textContent = "正在同步…";
  }
  const notice = el("seat-change-error");
  // 离桌失败时轮询刚恢复。把提示留到下一份权威桌况上，避免首个心跳立刻抹掉它。
  if (state.seatChangeError?.afterLeave) {
    state.seatChangeError = { text: state.seatChangeError.text, version: me.participation_version };
  }
  if (state.seatChangeError && state.seatChangeError.version !== me.participation_version) state.seatChangeError = null;
  notice.hidden = !state.seatChangeError;
  notice.textContent = state.seatChangeError?.text ?? "";

  const unbound = view.model_connection?.state === "unbound" && !view.model_adapter?.attached;
  aiBtn.textContent = me.ai.mode === "OFF" ? (unbound ? "允许 AI 接入" : "打开我的座位 AI")
    : unbound ? "暂不使用 AI" : "关闭我的座位 AI";
  aiBtn.setAttribute("aria-pressed", String(me.ai.mode === "OFF"));

  el("reveal-btn").hidden = view.action_panel.can_reveal !== true;
  renderLinkControls();
}

function wireControl(id, handler) {
  el(id).addEventListener("click", async () => {
    const button = el(id);
    if (button.disabled || button.inert || button.hidden) return;
    button.disabled = true;
    try {
      await handler();
      clearError(el("global-error"));
      await refresh();
    } catch (error) {
      showError(el("global-error"), error);
    } finally {
      button.disabled = false;
    }
  });
}

async function changeParticipation(ready) {
  const me = state.view?.seats.find(seat => seat.is_viewer);
  const button = el(ready ? "ready-toggle" : "sitout-toggle");
  if (state.seatChange || refillRequest || seatDeparture || !state.sessionToken || state.disconnected ||
      state.pollingStopped || button.inert || button.disabled || button.hidden || !me?.connected ||
      me.seat_id !== state.seatId || me.leave_requested) return;
  const ticket = { ready, session: state.sessionToken, seat: me.seat_id, connection: state.connectionId };
  const current = () => ticket === state.seatChange && ticket.session === state.sessionToken &&
    ticket.seat === state.seatId && ticket.connection === state.connectionId &&
    !seatDeparture && !state.disconnected && !state.pollingStopped;
  state.seatChange = ticket;
  state.seatChangeError = null;
  renderSeatControls(state.view);
  let failure;
  let changed = false;
  try {
    const params = { expected_participation: me.participation_version };
    if (ready) params.ready = !!me.sit_out_after_hand || me.state !== "READY";
    await act(ready ? "seat.ready" : "seat.sit_out_after_hand", params, { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    changed = error?.code === "seat_participation_changed";
    failure = Object.hasOwn(MESSAGES, error?.code)
      ? MESSAGES[error.code] : "未确认操作结果，请先核对座位状态。";
  } finally {
    // 重读权威结果，超时也不重复发送。旧连接的回执不能解锁新席位。
    if (current()) await refresh();
    if (current()) {
      state.seatChange = null;
      const version = state.view?.seats.find(s => s.is_viewer)?.participation_version;
      // 明确的拒绝附在回读后的状态上，未知结果只跟随原版本。
      if (failure && (changed || me.participation_version === version)) {
        state.seatChangeError = { version, text: failure };
      }
      renderSeatControls(state.view);
    }
  }
}

el("ready-toggle").addEventListener("click", () => changeParticipation(true));
el("sitout-toggle").addEventListener("click", () => changeParticipation(false));

async function refillSeat() {
  const view = state.view;
  const me = view?.seats.find(seat => seat.is_viewer);
  const button = el("refill-test-chips");
  if (refillRequest || state.seatChange || seatDeparture || !state.sessionToken || state.disconnected || button.disabled || button.inert ||
      !me?.test_chip_refill_available || me.seat_id !== state.seatId || me.leave_requested ||
      me.state !== "SIT_OUT" || me.stack !== 0 || !Number.isSafeInteger(view.room?.hand_index)) return;
  const request = { seat: me.seat_id, hand: view.room.hand_index };
  const session = state.sessionToken;
  const current = () => refillRequest === request && state.sessionToken === session && state.seatId === request.seat;
  refillRequest = request;
  refillNotice = null;
  renderSeatControls(view);
  try {
    const payload = await act("seat.refill_test_chips", { expected_hand_index: request.hand },
      { signal: AbortSignal.timeout(12_000) });
    if (!current()) return;
    const receipt = payload?.result?.refilled;
    if (!receipt || receipt.seat_id !== request.seat || receipt.stack !== me.test_chip_refill_amount ||
        receipt.state !== "SIT_OUT") throw new Error("unconfirmed_refill");
    refillNotice = { ...request, amount: receipt.stack };
  } catch (error) {
    if (!current()) return;
    const code = error?.code;
    refillNotice = { ...request, error: typeof code === "string" && Object.hasOwn(MESSAGES, code)
      ? MESSAGES[code] : "没收到有效买入回执，请先核对桌上筹码和钱包余额。" };
  } finally {
    if (current()) {
      // 丢失响应只刷新，不重发买入。旧席位的响应不能解开新席位的按钮。
      if (!seatDeparture) {
        reloadPlayer(true);
        await refresh();
      }
      if (current()) {
        refillRequest = null;
        if (state.view) renderSeatControls(state.view);
      }
    }
  }
}

el("refill-test-chips").addEventListener("click", refillSeat);

wireControl("ai-toggle", () => {
  const me = state.view?.seats.find((seat) => seat.is_viewer) ?? null;
  if (!me || me.seat_id !== state.seatId || (me.ai.mode !== "ON" && !modelViewCurrent())) return;
  return act("ai.set_mode", { mode: me?.ai.mode === "OFF" ? "ON" : "OFF" });
});

// 自愿亮牌与下注走同一套绑定：hand_id + expected_revision + idempotency_key。
//
// 在此之前这里只发 hand_id，于是核心以 invalid_field 拒绝每一次点击——这个按钮从来没有
// 成功过一次。它不显眼是因为亮牌只在「其余人全弃牌、你是赢家」时才出现，而自动化里没有
// 任何一步点过它。
//
// 幂等键取 hand_id + expected_revision，不掺时间戳或随机数：那两样会让每一次重发都变成
// 一个新请求，于是丢响应后的重试撞上引擎那道「你已经亮过了」，玩家看到一条自己无法理解
// 的失败，而牌其实已经亮了。同一个逻辑请求必须始终产生同一个键。
//
// 不带 action/amount 那类字段，因为亮牌没有参数。指纹里仍有 expected_revision，所以
// 「同键换版本号」照样会被确定性拒绝。
wireControl("reveal-btn", () => {
  const panel = state.view?.action_panel ?? null;
  return act("hand.reveal", {
    hand_id: panel?.hand_id,
    expected_revision: panel?.expected_revision,
    idempotency_key: `reveal:${panel?.hand_id}:${panel?.expected_revision}`,
  });
});

async function leaveCurrentSeat() {
  if (seatDeparture || state.sessionToken === null) return;
  // 在第一个 await 前固定刚确认的版本。清理本机 AI 后不能改用那时的新手次。
  const me = state.view?.seats?.find(s => s.is_viewer && s.seat_id === state.seatId);
  const version = me?.participation_version;
  if (typeof version !== "string" || !version) {
    const message = "尚未取得最新座位信息，请等牌桌同步后再确认离桌。";
    for (const node of [el("global-error"), el("scope-error")]) {
      node.textContent = message;
      node.hidden = false;
    }
    return;
  }
  const departure = { session: state.sessionToken, seat: state.seatId, agent: agentConnection,
    epoch: agentUiEpoch, generation: state.viewGeneration };
  seatDeparture = departure;
  seatLinkChange = null;
  renderLinkControls();
  const current = () => departure.session === state.sessionToken && departure.seat === state.seatId;
  cancelAutomaticSeat();
  const wakeTicket = pauseWakeControls("正在收尾并离桌");
  el("leave-btn").disabled = true;
  const leaveLabel = el("leave-btn").textContent;
  el("leave-btn").textContent = "正在收尾并离桌…";
  el("scope-decline").disabled = true;
  stopPolling();
  let localFailure = false, localRevoked = false;
  try {
    // Only an already-sent local activation must settle (Agent HTTP is bounded).
    // A pending profile/table request must not hold the human hostage; its late
    // response is fenced before it can activate a local task.
    if (modelActivationPending) await modelBindingCompletion;
    if (!current()) return;
    try { localRevoked = await revokeOwnedLocalSeat(); } catch { localFailure = true; }
    localFailure ||= agentUiView().seatSlotOccupied === true;
    if (!current()) return;
    // Even failed local cleanup must not prevent the human releasing the seat.
    const receipt = await act("seat.leave", { expected_participation: version },
      { signal: AbortSignal.timeout(15_000) });
    if (!current()) return;
    const cashOut = receipt?.result?.cash_out;
    const owner = state.view?.seats?.find(seat => seat.is_viewer)?.player_id;
    returnToEntry(localFailure
      ? "你已离桌。本机 AI 清理未确认，请在设置中断开设备后重新检查。"
      : cashOut ? "" : "你已离桌，设备连接设置保留。");
    if (cashOut && owner) {
      displayCashOut({ state: cashOut.state, amount: cashOut.amount, owner });
      reloadPlayer(true);
    }
  } catch (error) {
    if (current()) {
      showError(el("global-error"), error);
      const changed = error?.code === "seat_participation_changed";
      const notice = (changed
        ? "牌局或座位已变化，这次离桌未生效。请先看当前行动，再决定是否离桌。"
        : "离桌尚未确认。请先检查连接和钱包余额，不会自动重发离桌。")
        + (localFailure ? "本机 AI 清理未确认，请到设置检查。" :
          localRevoked ? "本席 AI 已断开，不会自动重启。" : "");
      state.seatChangeError = { afterLeave: true, text: notice };
      el("global-error").textContent = changed ? notice : notice + " " + explain(error);
      el("scope-error").textContent = notice;
      el("scope-error").hidden = false;
      reloadPlayer(true);
    }
  } finally {
    if (seatDeparture === departure) seatDeparture = null;
    resumeWakeControls(wakeTicket);
    el("leave-btn").disabled = false;
    el("leave-btn").textContent = leaveLabel;
    el("scope-decline").disabled = false;
    if (current()) renderLinkControls();
    if (current()) startPolling();
  }
}

let departureReview = false;
el("leave-btn").addEventListener("click", async () => {
  if (departureReview || seatDeparture || state.sessionToken === null) return;
  // 等待确认时，沿用原来的牌桌轮询。本窗口、座位或房间一旦更换，旧确认失效。
  const session = state.sessionToken, seat = state.seatId, connection = state.connectionId;
  const room = state.view?.room?.room_id;
  function read() {
    const view = state.view;
    if (seatDeparture || state.sessionToken !== session || state.seatId !== seat ||
        state.connectionId !== connection || view?.room?.room_id !== room ||
        view?.seats?.find(s => s.is_viewer)?.seat_id !== seat) return null;
    const live = !state.disconnected && !state.pollingStopped && el("conn-state").dataset.state === "connected";
    return play.exitPlan(view, live, live && view?.action_panel ? remainingActionMs(view) : null);
  }
  if (!play?.exitPrompt || !read()) {
    el("global-error").textContent = "尚未取得本席信息，请等牌桌同步后再试。";
    el("global-error").hidden = false;
    return;
  }
  departurePrompt ??= play.exitPrompt(el);
  // 关闭对话框和继续处理确认之间也可能同步收到第二次点击。
  departureReview = true;
  let answer;
  try { answer = await departurePrompt.ask(read); }
  finally { departureReview = false; }
  if (!answer) return;
  const latest = read();
  if (!latest) return;
  if (answer.choice === "back" && latest.actor) focusTableActions();
  if (answer.choice === "sit" && latest.offer) {
    const button = el("sitout-toggle");
    if (!button.hidden && !button.disabled) {
      button.scrollIntoView({ block: "center" });
      button.focus({ preventScroll: true });
    }
  }
  if (answer.choice !== "exit" || latest.version !== answer.version) return;
  // 先停轮询，再发离桌。顺序要紧。
  //
  // 反过来写的话，await 期间 interval 还会触发一次 refresh，它带的凭据正是这次离桌要
  // 作废的那一份，到达服务端时已经无效——403，外加浏览器自己打的一条控制台错误。
  // 撞不撞上取决于点击落在 700 毫秒周期的哪个位置，所以它表现为偶发。
  //
  // 停在这里是安全的：离桌成功就 returnToEntry（本来也要停），失败则在下面恢复。
  await leaveCurrentSeat();
});

function renderLinkControls() {
  const locked = !!(seatDeparture || seatLinkChange);
  el("simulate-disconnect").hidden = state.disconnected;
  el("simulate-reconnect").hidden = !state.disconnected;
  el("simulate-disconnect").disabled = locked || state.disconnected;
  el("simulate-reconnect").disabled = locked || !state.disconnected;
}

function beginLinkChange(reconnecting) {
  if (seatLinkChange || seatDeparture || !state.sessionToken || !state.connectionId ||
      !state.seatId || state.disconnected !== reconnecting) return null;
  const ticket = { session: state.sessionToken, seat: state.seatId, connection: state.connectionId };
  seatLinkChange = ticket;
  renderLinkControls();
  // 会话可能已被清理甚至以相同 ID 恢复。只有最初那次操作仍拥有按钮时才更新页面。
  ticket.current = () => seatLinkChange === ticket && !seatDeparture && ticket.session === state.sessionToken &&
    ticket.seat === state.seatId && ticket.connection === state.connectionId;
  ticket.finish = () => {
    if (!ticket.current()) return;
    seatLinkChange = null;
    renderLinkControls();
  };
  return ticket;
}

// 掉线与恢复。真实掉线是关掉标签页，但那样就没法在同一个页面里演示 120 秒保留窗，
// 所以给一个显式按钮：它调的是协调器真正的 disconnect/resume，不是画一个假状态。
el("simulate-disconnect").addEventListener("click", async () => {
  const ticket = beginLinkChange(false);
  if (!ticket) return;
  // 同样先停轮询再发请求，而这里的后果比离桌那条更坏。
  //
  // 轮询带着 connection_id，而那条请求同时是心跳：table-web-host.cjs 的 touchConnection
  // 对一个已被摘掉的连接 id 会**重新建连**（那是拔网线场景要的行为，见那里的注释）。
  // 所以 await 期间飞出去的一次 refresh 不是打一条 403 就完了——它会把刚刚的掉线撤销，
  // 同桌看到的掉线标记闪一下就没了，而保留窗根本没开始走。
  //
  // 这条竞态用 refresh 里的中止围栏挡不住：请求已经到了服务端，连接已经重建，
  // 丢掉响应改变不了这个事实。只有顺序能修。
  stopPolling();
  setConnState("syncing", "正在断开牌桌");
  try {
    await post("/api/session/disconnect", {
      session_token: ticket.session,
      connection_id: ticket.connection,
    }, { signal: AbortSignal.timeout(12_000) });
    if (!ticket.current()) return;
    state.disconnected = true;
    setConnState("offline", "已掉线（保留窗内可恢复）");
    if (state.view !== null) renderModelConnection(state.view);
  } catch (error) {
    if (!ticket.current()) return;
    // 没断成就把轮询接回去，理由同离桌那条：一张不再更新的牌桌看起来是正常的。
    showError(el("global-error"), error);
    startPolling();
  } finally {
    ticket.finish();
  }
});

el("simulate-reconnect").addEventListener("click", async () => {
  const ticket = beginLinkChange(true);
  if (!ticket) return;
  try {
    const result = await post("/api/session/resume", {
      session_token: ticket.session, connection_id: ticket.connection,
    }, { signal: AbortSignal.timeout(12_000) });
    if (!ticket.current()) return;
    if (result.connection_id !== ticket.connection || result.seat_id !== ticket.seat ||
        (result.session_token !== undefined && result.session_token !== ticket.session)) {
      throw new Error("未能核实原座位，请重新连接。");
    }
    state.disconnected = false;
    setConnState("syncing", "正在同步牌桌");
    if (state.view !== null) renderModelConnection(state.view);
    startPolling();
  } catch (error) {
    if (!ticket.current()) return;
    if (TERMINAL_SESSION_CODES.includes(error.code)) returnToEntry(explain(error), error.code);
    else showError(el("global-error"), error);
  } finally {
    ticket.finish();
  }
});

// 关标签页 / 切走时尽力发一次断线通知。
//
// 这是 best effort，不是断线判定的依据。三件事都可能让它到不了：进程被杀、断网、
// 浏览器直接丢弃 keepalive 请求。真正的判定是服务端的连接租约——不发 beacon 也会在
// 租约到期后掉线（test/connection-lease.test.cjs 里那条「不发 beacon 也会到期断线」
// 钉的就是这一点）。beacon 的唯一作用是把「关页面到判定掉线」从一个租约周期缩短到即时。
//
window.addEventListener("pagehide", () => {
  departurePrompt?.close();
  state.localChoice?.close();
});

// 用 pagehide 而不是 unload/beforeunload：后两者在移动端和 back/forward cache 场景下
// 经常不触发，而 pagehide 是这类清理的现行事件。visibilitychange 也不行——切个标签页就
// 触发，那会把「看了一眼别的窗口」当成掉线。
window.addEventListener("pagehide", () => {
  if (state.sessionToken === null || state.disconnected) return;
  const payload = JSON.stringify({
    session_token: state.sessionToken,
    connection_id: state.connectionId,
  });
  // sendBeacon 不保证送达也不回报结果，所以这里没有错误处理可写——没有能对失败做的事。
  // 它不可用时退回 keepalive fetch，同样不等结果。
  if (typeof navigator.sendBeacon === "function") {
    navigator.sendBeacon("/api/session/disconnect", new Blob([payload], {
      type: "application/json",
    }));
    return;
  }
  fetch("/api/session/disconnect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
    keepalive: true,
  }).catch(() => {});
});

// ---- 时间线 ----

function bubbleNode(message, view, pair) {
  const li = document.createElement("li");
  li.className = "bubble";
  li.tabIndex = -1;
  li.dataset.seatId = message.seat_id;
  li.dataset.speaker = message.speaker_type;
  li.dataset.viewer = String(typeof message.seat_id === "string" && message.seat_id === view.viewer_seat_id);
  li.dataset.hidden = String(message.hidden === true);
  li.dataset.late = String(message.late === true);

  const head = document.createElement("div");
  head.className = "bubble-head";

  const who = document.createElement("span");
  who.className = "bubble-who";
  const owner = message.player_nickname ?? view.seats.find(seat => seat.seat_id === message.seat_id)?.player_identity?.nickname
    ?? (message.seat_departed ? "玩家" : message.player_id ?? "—");
  who.textContent = message.hidden ? "已隐藏" : message.speaker_type !== "SEAT_AI" ? owner
    : !message.ai_identity || message.ai_identity.name === "我的 AI" ? publicAiName(message.ai_identity, owner)
    : publicAiName(message.ai_identity, owner) + " · " + owner;
  head.append(who);

  const seatLabel = document.createElement("span");
  seatLabel.className = "bubble-seat";
  const number = Number.isSafeInteger(message.seat_index) ? `第 ${message.seat_index + 1} 席` : "";
  seatLabel.textContent = message.seat_departed ? (number ? number + " · 已离桌" : "已离桌") : number;
  head.append(seatLabel);
  if (Number.isSafeInteger(message.hand_index) && message.hand_index >= 0) {
    const hand = document.createElement("span");
    hand.className = "bubble-hand";
    hand.textContent = message.hand_index === 0 ? "开局前" : "第 " + message.hand_index + " 手";
    head.append(hand);
  }

  // AI 发言必须带一个文字标记。规则 4 要求 AI 的公开发言可与玩家区分，而"可区分"
  // 不能只靠气泡颜色——截图、高对比度模式、色盲用户那里颜色都可能丢。
  if (message.speaker_type === "SEAT_AI") {
    const badge = document.createElement("span");
    badge.className = "ai-badge";
    badge.textContent = "AI";
    head.append(badge);
    const review = play.speechReview(message, view);
    if (review && Number.isSafeInteger(message.sequence) && message.seat_id) {
      const source = document.createElement("button");
      source.type = "button";
      source.className = "speech-source";
      source.textContent = review.stage === "开局前" ? "回看" : review.stage;
      source.title = "回看 AI 当时依据的牌局阶段";
      source.setAttribute("aria-label", "回看 AI 发言 · " + review.origin);
      source.setAttribute("aria-controls", "speech-review");
      source.addEventListener("click", () => openSpeechReview(li));
      head.append(source);
    }
  }

  const basis = play.liveSpeechLabel(message);
  if (basis) head.append(tag(basis, "late"));
  if (pair?.mine && pair.waitMs !== undefined) {
    const wait = document.createElement("span");
    wait.className = "reply-time";
    wait.textContent = "提问后 " + play.replyTime(pair.waitMs);
    wait.title = pair.waitDetail ? pair.waitDetail + "。助手处理从开始评估算到牌桌公开，包含通信时间。"
      : "牌桌收到你的提问到发布回答的时间，包含排队。";
    head.append(wait);
  }

  li.append(head);

  const note = document.createElement("span");
  note.className = "hidden-note";
  note.textContent = message.speaker_type === "SEAT_AI"
    ? "（这条 AI 发言已被你隐藏）"
    : "（这条发言已被你隐藏）";
  li.append(note);

  if (!message.hidden) {
    if (pair) {
      const link = document.createElement("button");
      link.type = "button";
      link.className = "bubble-reference";
      link.textContent = pair.label;
      link.setAttribute("aria-label", pair.title);
      link.setAttribute("aria-controls", "timeline");
      li._link = pair.sequence;
      link.addEventListener("click", () => jumpToSpeech(link, message.seat_id, pair.sequence, li));
      if (message.speaker_type === "PLAYER") head.append(link);
      else li.append(link);
    }
    const text = document.createElement("p");
    text.className = "bubble-text";
    text.textContent = message.text;
    li.append(text);
  }
  if (message.hidden && message.seat_departed && message.restore_targets?.length) appendRestoreControls(li, message);
  return li;
}

// 原文与署名仅留在投影里，恢复显示时再取出，不复制到隐藏气泡的缓存键。
function speechForRenderKey(message) {
  return message.hidden ? { ...message, text: undefined, player_nickname: undefined, ai_identity: undefined } : message;
}

// 只存公开序号和席位，和聊天滚动产生的普通未读分开。回桌先出牌也能稍后查看原话。
function showMissedAi() {
  const count = state.timeline?.missed.size ?? 0;
  const badge = el("missed-ai-count");
  const value = count ? String(count) : "";
  if (badge.textContent !== value) badge.textContent = value;
  el("missed-ai").hidden = !count;
  el("missed-ai-open").disabled = !!state.checkingTurn || el("table-main").dataset.stale === "true";
}

function speechInSight(row, list) {
  const body = row.querySelector(".bubble-text");
  if (!body || document.hidden || document.hasFocus?.() === false) return false;
  const bounds = list.getBoundingClientRect(), rect = body.getBoundingClientRect();
  const top = Math.max(0, rect.top, bounds.top);
  const bottom = Math.min(window.innerHeight, rect.bottom, bounds.bottom);
  return bottom > top && body.contains(document.elementFromPoint((rect.left + rect.right) / 2, (top + bottom) / 2));
}

function clearSpeechReview() {
  const chat = state.timeline;
  if (!chat?.review) return;
  const row = chat.rows.get(chat.review.sequence);
  if (row) delete row.dataset.review;
  chat.review = null;
  el("speech-review").hidden = true;
  el("speech-review-origin").textContent = "";
  el("speech-review-state").textContent = "";
}

function validReviewRow(chat, row, sequence, seat, question = false) {
  if (!row || chat.rows.get(sequence) !== row || row._seq !== sequence || row.dataset.seatId !== seat || row.dataset.hidden !== "false" ||
      row.dataset.speaker !== (question ? "PLAYER" : "SEAT_AI") || !el("timeline").contains(row)) return false;
  return true;
}

// 历史发言可能早于当前手，也可能与另一席同文。只引用本页仍可见的原始行。
function syncSpeechReview() {
  const chat = state.timeline, view = state.view;
  if (!chat?.review) return;
  const {sequence, seat, hand} = chat.review;
  const row = chat.rows.get(sequence);
  const message = view?.messages.find(item => item.sequence === sequence);
  const question = message?.speaker_type === "PLAYER" && chat.questions?.has(sequence);
  const info = question ? {
    origin: "第 " + hand + " 手 · 我的提问",
    state: chat.questions.get(sequence).label || (view.room.hand_index === hand && view.hand?.status === "active"
      ? "搭档已公开回复" : "该手已结束 · 仅供回顾")
  } : play.speechReview(message, view);
  if (!info || chat.roomId !== view.room?.room_id || chat.seatId !== view.viewer_seat_id ||
      message.seat_id !== seat || message.hand_index !== hand || !validReviewRow(chat, row, sequence, seat, question)) return clearSpeechReview();
  const stale = state.checkingTurn || state.disconnected || el("table-main").dataset.stale === "true";
  const origin = el("speech-review-origin"), status = el("speech-review-state");
  const label = stale ? "正在同步 · 牌况待确认" : info.state;
  if (origin.textContent !== info.origin) origin.textContent = info.origin;
  if (status.textContent !== label) status.textContent = label;
  if (row.dataset.review !== "true") row.dataset.review = "true";
  if (el("speech-review").hidden) el("speech-review").hidden = false;
}

function openMissedAi() {
  const chat = state.timeline;
  if (!chat?.missed.size) return;
  const [sequence, seat] = chat.missed.entries().next().value;
  openSpeechReview(chat.rows.get(sequence), sequence, seat);
}

function openSpeechReview(row, sequence = row?._seq, seat = row?.dataset.seatId, question = false) {
  const chat = state.timeline;
  if (!chat || !state.sessionToken || state.pollingStopped || state.disconnected || seatDeparture ||
      state.checkingTurn || el("table-main").dataset.stale === "true" || document.hidden ||
      chat.roomId !== state.view?.room?.room_id || chat.seatId !== state.view?.viewer_seat_id) return;
  if (question && !chat.questions?.has(sequence)) return;
  if (!validReviewRow(chat, row, sequence, seat, question)) return;
  if (state.workspace !== "game") selectWorkspace("game");
  focusSpeechRow(row, false, true);
}

function showChatUnread(count) {
  const badge = el("chat-unread"), button = el("new-messages");
  const direct = count > 0 && !!state.timeline?.replies.length && el("table-main").dataset.stale !== "true";
  el("chat-reply").hidden = el("chat-direct").hidden = !direct;
  el("chat-general").hidden = direct;
  badge.hidden = button.hidden = count === 0;
  badge.textContent = count ? String(count) : "";
  button.textContent = count ? count + " 条新消息 ↓" : "新消息 ↓";
  const label = direct ? "牌桌对话，查看本手搭档回复" : "牌桌对话";
  el("open-table-chat").setAttribute("aria-label", count ? label + "，" + count + " 条未读消息" : label);
}

// 只突出这手牌里自己确实提过的问题。最新的一条仍在远处时，点「看回复」
// 只读这一句；另一席、上一手和后续聊天仍可用「新消息」回到末尾。
function openUnreadReply(link) {
  const chat = state.timeline, view = state.view, reply = chat?.replies.at(-1);
  if (!reply || !chat.unread.has(reply._seq) || !view?.room || chat.roomId !== view.room.room_id ||
      chat.seatId !== view.viewer_seat_id || chat.hand !== view.room.hand_index ||
      chat.rows.get(reply._seq) !== reply || link.hidden) return false;
  const source = chat.rows.get(reply._link);
  if (!source || source.dataset.hidden !== "false" ||
      !jumpToSpeech(link, chat.seatId, reply._seq, source, true)) return false;
  if (chat.unread.delete(reply._seq)) {
    chat.replies.pop();
    showChatUnread(chat.unread.size);
  }
  return true;
}

function timelineAtEnd(list) {
  // scrollTop 可能含小数，内容和可视高度是整像素。
  return list.clientHeight > 0 && list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
}

function syncChatRead() {
  const chat = state.timeline, list = el("timeline");
  if (!chat || list.inert || !followingLatest || document.hidden || document.hasFocus?.() === false ||
      state.checkingTurn || el("table-main").dataset.stale === "true" || el("table-main").hidden || !list.clientHeight) return;
  if (!chat.unread.size && timelineAtEnd(list)) {
    chat.followTop = list.scrollTop;
    return;
  }
  // 窄屏对话在牌桌下方，桌面也可能被弹窗或侧栏自身的滚动容器挡住。
  const box = list.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0, bottom = top + (viewport?.height ?? window.innerHeight);
  if (box.bottom > bottom + 1 || box.bottom <= top || !list.contains(document.elementFromPoint(
    (box.left + box.right) / 2, box.bottom - 1))) return;
  if (!timelineAtEnd(list)) list.scrollTop = list.scrollHeight;
  chat.followTop = list.scrollTop;
  if (!chat.unread.size || !timelineAtEnd(list)) return;
  const tail = list.lastElementChild.getBoundingClientRect();
  if (tail.bottom <= top || tail.top >= bottom || !list.lastElementChild.contains(document.elementFromPoint(
    (tail.left + tail.right) / 2, tail.bottom - 1))) return;
  chat.unread.clear();
  chat.replies.length = 0;
  showChatUnread(0);
}

// 问答列表与对话共用右栏的同一块空间。收起时销毁预览，不改草稿和聊天滚动位置。
function showMyQuestions(open) {
  const button = el("my-questions"), panel = el("my-questions-panel");
  const count = state.timeline?.questions?.size ?? 0;
  panel.hidden = !open;
  el("timeline").inert = open;
  button.setAttribute("aria-expanded", String(open));
  const label = open ? "收起问答" : "我的问答 " + count;
  if (button.textContent !== label) button.textContent = label;
  if (!open) {
    if (panel.children.length) panel.replaceChildren();
    return;
  }
  const {entries, questions} = state.timeline;
  const previous = new Map(Array.from(panel.children, item => [Number(item.dataset.sequence), item]));
  const order = [...questions.keys()].sort((a,b) => b-a);
  for (const [id,row] of previous) if (!questions.has(id)) row.remove();
  // 新问题插在前面，等候变成回复时只改文字。已有的键盘焦点留在原问题。
  for (const [i, sequence] of order.entries()) {
    const question = entries.get(sequence);
    const item = questions.get(sequence);
    const reply = entries.get(item.reply);
    let row = previous.get(sequence);
    if (!row) {
      row = document.createElement("li");
      row.className = "my-question-item";
      row.dataset.sequence = String(sequence);
      row.append(document.createElement("small"));
      const caution = document.createElement("small");
      caution.className = "my-question-caution";
      row.append(caution);
      for (const kind of ["ask","reply"]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "my-question-" + kind;
        button.setAttribute("aria-controls", "timeline speech-review");
        button.addEventListener("click", () => openMyQuestion(row, sequence, kind));
        row.append(button);
      }
    }
    const [meta, caution, ask, answer] = row.children;
    const wait = play.replyTime(item.waitMs);
    const info = play.speechReview(reply, state.view);
    const ended = question.hand_index < state.view.room.hand_index || state.view.hand?.status === "complete";
    const stage = info && info.stage !== "阶段未记录" ? " · " + info.stage : "";
    meta.textContent = "第 " + question.hand_index + " 手" + stage + " · #" + sequence +
      (wait ? " · 等待 " + wait : "");
    caution.textContent = ended ? "该手已结束 · 仅供回顾" : (reply && play.liveSpeechLabel(reply)) || "";
    caution.hidden = !caution.textContent;
    ask.textContent = question.text;
    ask.title = "定位公开提问";
    answer.disabled = !reply;
    answer.textContent = reply ? "AI  ·  " + reply.text : item.label;
    answer.title = reply ? "查看搭档回复原文" : "";
    if (panel.children[i] !== row) panel.insertBefore(row, panel.children[i] ?? null);
  }
}

function showQuestionFeedback(feedback) {
  const button = el("question-feedback"), title = el("question-summary"), hint = el("question-hint");
  button.hidden = !feedback || !!state.checkingTurn;
  if (!feedback) {
    delete button.dataset.phase;
    delete button.dataset.sequence;
    if (title.textContent) title.textContent = "";
    if (hint.textContent) hint.textContent = "";
    return;
  }
  button.dataset.sequence = String(feedback.sequence);
  button.dataset.phase = feedback.phase;
  if (title.textContent !== feedback.title) title.textContent = feedback.title;
  if (hint.textContent !== feedback.detail) hint.textContent = feedback.detail;
}

function syncMyQuestions(chat, view, labels) {
  const me = view.seats.find(s => s.seat_id === chat.seatId);
  const key = JSON.stringify([view.room?.hand_index, view.hand?.status, me?.player_id, me?.locally_hidden, view.question_progress]);
  if (chat.questionKey === key) {
    if (chat.feedback && el("question-feedback").hidden && !state.checkingTurn) showQuestionFeedback(chat.feedback);
    return;
  }
  chat.questionKey = key;
  chat.questions = play.myQuestions(view, chat.entries);
  chat.feedback = play.questionFeedback(view, chat.entries, chat.questions);
  showQuestionFeedback(chat.feedback);
  for (const item of chat.questions.values()) if (item.phase) item.label = labels[item.phase];
  const button = el("my-questions"), panel = el("my-questions-panel");
  button.hidden = !chat.questions.size;
  button.disabled = el("table-main").dataset.stale === "true";
  showMyQuestions(!button.hidden && !panel.hidden);
}

function openMyQuestion(row, sequence, kind) {
  const chat = state.timeline, view = state.view, panel = el("my-questions-panel");
  if (!chat || !view || panel.hidden || !panel.contains(row)) return;
  // 点击可能晚于隐藏、换桌、重连或回复。只按当前两端的序号定位，不能按相同文案猜测。
  const entries = new Map(view.messages.map(m => [m.sequence, m]));
  const current = play.myQuestions(view, entries).get(sequence);
  const target = kind === "reply" ? current?.reply : sequence;
  if (!current || current.reply !== chat.questions.get(sequence)?.reply || !Number.isSafeInteger(target)) return;
  openSpeechReview(chat.rows.get(target), target, chat.seatId, kind === "ask");
}

// 状态变化不等于又到了一条发言。原行、选区和未读数不动，只更新自己的小提示。
function syncQuestionProgress(chat, view) {
  // 查询即使复用上一批消息，结算、换手和恢复联网都要更新当前回看。
  const labels = { active: "评估中", waiting: "等待评估", replaced: "已换为新问题", closed: "未公开回复" };
  syncMyQuestions(chat, view, labels);
  if (chat.review) syncSpeechReview();
  const current = new Set();
  if (chat.hand !== view.room?.hand_index) {
    chat.hand = view.room?.hand_index;
    if (chat.replies.length) {
      chat.replies.length = 0;
      showChatUnread(chat.unread.size);
    }
  }
  for (const { sequence, state: phase } of view.question_progress ?? []) {
    const row = chat.rows.get(sequence);
    if (!row || row._link || row.dataset.hidden !== "false" || row.dataset.viewer !== "true" ||
        row.dataset.speaker !== "PLAYER" || !Object.hasOwn(labels, phase)) continue;
    if (!row._progress) {
      const status = document.createElement("span");
      status.className = "question-progress";
      status.setAttribute("role", "status");
      row._progress = status;
      row.append(status);
    }
    current.add(row);
    if (row._progress.dataset.phase !== phase) {
      row._progress.dataset.phase = phase;
      row._progress.textContent = labels[phase];
    }
  }
  for (const row of chat.tracked ?? []) {
    if (!current.has(row)) {
      row._progress.remove();
      row._progress = null;
    }
  }
  chat.tracked = current;
}

function renderTimeline(view, previousView) {
  // 即使收到相同聊天，手号、发言机会和问 AI 的额度仍可能变化。
  const max = view.action_panel.max_text_graphemes;
  const input = el("say-text");
  input.dataset.max = max === null ? "" : String(max);
  updateCounter();
  const roomId = view.room?.room_id;
  const seatId = view.viewer_seat_id;
  const prior = state.timeline;
  const reset = !prior || prior.roomId !== roomId || prior.seatId !== seatId;
  if (reset && prior?.review) clearSpeechReview();
  if (reset && prior?.questions?.size) showMyQuestions(false);
  if (!reset && view.messages === previousView?.messages) return syncQuestionProgress(prior, view);
  const list = el("timeline");
  const entries = new Map(view.messages.map(message => [message.sequence, message]));
  const viewer = view.seats.find(s => s.seat_id === seatId);
  const previous = new Map(Array.from(list.children ?? [], node => [node._seq, node]));
  // 同手加注可能只替换这句的时效标签。仅在被替换行原本有焦点时延续键盘阅读。
  const reading = !reset && prior.review && prior.rows.get(prior.review.sequence);
  const refocus = reading && document.activeElement === reading;
  const unread = new Set();
  const replies = [];
  const missed = new Map();
  const away = document.hidden || el("table-main").hidden || document.hasFocus?.() === false || !!prior?.catchUp;
  let highest = reset ? -1 : prior.highest;
  const next = view.messages.map(message => {
    // 隐藏的发言也推进序号，恢复旧话不算新到。只保留本次仍在列表里的可见未读。
    if (Number.isSafeInteger(message.sequence)) {
      highest = Math.max(highest, message.sequence);
      const mine = message.speaker_type === "PLAYER" && message.seat_id === seatId;
      if (!reset && !mine && !message.hidden && (message.sequence > prior.highest || prior.unread.has(message.sequence))) {
        unread.add(message.sequence);
      }
      if (!reset && !message.hidden && message.speaker_type === "SEAT_AI" && typeof message.seat_id === "string" &&
          (prior.missed.get(message.sequence) === message.seat_id || (away && message.sequence > prior.highest))) {
        missed.set(message.sequence, message.seat_id);
      }
    }
    const last = reset ? null : previous.get(message.sequence);
    const pair = play.pairedSpeech(message, entries, viewer);
    const key = JSON.stringify([speechForRenderKey(message), pair]);
    const node = last?._key === key ? last : bubbleNode(message, view, pair);
    node._seq = message.sequence;
    node._key = key;
    if (pair && message.speaker_type === "SEAT_AI" && message.seat_id === seatId &&
        message.hand_index === view.room?.hand_index && unread.has(message.sequence)) replies.push(node);
    return node;
  });
  // 复用未变的气泡，刷新心跳时保留选区和滚动位置。隐藏操作只替换对应的一条。
  if (list.insertBefore) {
    const keep = new Set(next);
    for (const old of previous.values()) if (!keep.has(old)) old.remove();
    next.forEach((node, i) => { if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null); });
  } else list.replaceChildren(...next);
  if (reset) followingLatest = true;
  state.timeline = { roomId, seatId, highest, unread, missed, hand: view.room?.hand_index, replies, anchorTop: reset ? null : prior.anchorTop,
    followTop: reset ? null : prior.followTop,
    entries,
    review: reset ? null : prior.review,
    catchUp: reset ? null : prior.catchUp,
    rows: new Map(next.map(row => [row._seq, row])), tracked: reset ? null : prior.tracked };
  syncQuestionProgress(state.timeline, view);
  if (refocus && state.timeline.review && state.timeline.rows.get(state.timeline.review.sequence) !== reading && !document.hidden && !el("table-main").hidden) {
    state.timeline.rows.get(state.timeline.review.sequence).focus({preventScroll:true});
  }
  if (reset || missed.size !== prior.missed.size) showMissedAi();
  syncChatRead();
  if (reset || unread.size !== prior.unread.size || replies.length !== prior.replies.length) showChatUnread(unread.size);
}

function updateCounter() {
  const input = el("say-text");
  const max = Number.parseInt(input.dataset.max ?? "140", 10);
  const limit = Number.isFinite(max) ? max : 140;
  const used = graphemeLength(input.value);
  const counter = el("say-counter");
  counter.textContent = `${used}/${limit}`;
  counter.dataset.over = String(used > limit);
  input.setAttribute("aria-invalid", String(used > limit));
  const unavailable = !canSpeak() || limit < 1;
  el("say-submit").disabled = unavailable || !input.value.trim() || used > limit;
  const agent = agentUiView();
  const me = state.view?.seats?.find(s => s.is_viewer);
  const cap = usagePanel?.tableAllowance(agent.seatUsage, state.view?.room?.hand_index, me);
  const guide = modelViewCurrent() && play?.chatGuide
    ? play.chatGuide(agent, state.view, me, cap, input.value) : { hand: null, label: "", tone: "paused" };
  const hint = el("chat-guide");
  if (hint.textContent !== guide.label) hint.textContent = guide.label;
  hint.hidden = !guide.label;
  hint.dataset.tone = guide.tone;
  reactions?.setDisabled(unavailable, guide.hand, state.view, cap?.reserved,
    !!guide.hand && state.questionSync?.hand === guide.hand);
}

function canSpeak() {
  return !!state.sessionToken && !pendingSpeech && !seatDeparture && el("conn-state").dataset.state === "connected"
    && state.view?.seats?.some(s => s.is_viewer && s.public_scope_confirmed !== false && !s.leave_requested);
}

el("say-text").addEventListener("input", () => { speechEditRevision++; updateCounter(); });
el("new-messages").addEventListener("click", () => {
  const list = el("timeline");
  if (!state.timeline) return;
  if (list.inert) showMyQuestions(false);
  clearSpeechReview();
  state.timeline.anchorTop = null;
  followingLatest = true;
  list.lastElementChild?.focus({ preventScroll: true });
  list.scrollIntoView({ block: "nearest" });
  syncChatRead();
});
el("timeline").addEventListener("scroll", () => {
  const list = el("timeline");
  const chat = state.timeline;
  if (!chat || !list.clientHeight || document.hidden || el("table-main").hidden || chat.anchorTop === list.scrollTop) return;
  chat.anchorTop = null;
  if (chat.review) return;
  // 本页跟底的 scroll 可能晚于提示栏变高。已有未读且位置改变时，
  // 不能把往下读了一段当成布局漂移，只有真正到底才能恢复跟随。
  const readingNew = chat.unread.size > 0 && list.scrollTop !== chat.followTop;
  if (followingLatest && !readingNew && chat.followTop != null && list.scrollTop >= chat.followTop) {
    syncChatRead();
    return;
  }
  followingLatest = timelineAtEnd(list);
  syncChatRead();
});
// 页面、侧栏、软键盘或工作面切换都可能让对话重新可见，无需等待下一条消息。
window.addEventListener("scroll", event => {
  if (event.target !== el("timeline")) syncChatRead();
}, { capture: true, passive: true });
window.addEventListener("visibilitychange", syncChatRead, true);
window.addEventListener("focus", syncChatRead);
window.addEventListener("resize", syncChatRead);
window.visualViewport?.addEventListener("resize", syncChatRead);
window.visualViewport?.addEventListener("scroll", syncChatRead);
if (typeof ResizeObserver === "function") {
  new ResizeObserver(syncChatRead).observe(el("timeline"));
}
el("question-feedback").addEventListener("click", () => {
  const chat = state.timeline, view = state.view, button = el("question-feedback");
  if (!chat?.feedback || !view || button.hidden || !el("my-questions-panel").hidden) return;
  const entries = new Map(view.messages.map(m => [m.sequence, m]));
  const current = play.questionFeedback(view, entries, play.myQuestions(view, entries));
  if (!current || current.sequence !== chat.feedback.sequence || current.phase !== chat.feedback.phase) return;
  openSpeechReview(chat.rows.get(current.sequence), current.sequence, chat.seatId, true);
});
el("my-questions").addEventListener("click", () => {
  if (!state.timeline?.questions?.size || state.disconnected || state.checkingTurn || el("table-main").dataset.stale === "true") return;
  const open = el("my-questions-panel").hidden;
  showMyQuestions(open);
  if (open) el("my-questions-panel").scrollTop = 0;
  else syncChatRead();
});
for (const id of ["my-questions", "my-questions-panel"]) el(id).addEventListener("keydown", event => {
  if (event.key !== "Escape" || el("my-questions-panel").hidden) return;
  event.preventDefault();
  showMyQuestions(false);
  el("my-questions").focus({preventScroll:true});
  syncChatRead();
});
window.matchMedia?.("(min-width: 761px) and (min-height: 541px), (min-width: 1081px)").addEventListener("change", e => {
  if (!e.matches && el("timeline").inert) showMyQuestions(false);
});
el("chat-reply").addEventListener("click", () => openUnreadReply(el("chat-reply")));
el("missed-ai-open").addEventListener("click", openMissedAi);
el("speech-review-return").addEventListener("click", () => {
  if (state.timeline?.review) focusTableActions();
});
el("missed-ai-dismiss").addEventListener("click", () => {
  if (!state.timeline?.missed.size) return;
  state.timeline.missed.clear();
  showMissedAi();
  el("nav-game").focus({preventScroll:true});
});
el("open-table-chat").addEventListener("click", () => {
  if (openUnreadReply(el("open-table-chat"))) return;
  el("timeline-title").focus({ preventScroll: true });
  el("say-form").scrollIntoView({ block: "end" });
  syncChatRead();
});
el("toggle-room-details").addEventListener("click", event => {
  const button = event.currentTarget;
  button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
});
function focusTableActions() {
  if (state.timeline?.questions?.size && el("timeline").inert) showMyQuestions(false);
  if (state.timeline?.review) {
    clearSpeechReview();
    state.timeline.anchorTop = null;
    followingLatest = true;
    const list = el("timeline");
    list.scrollTop = list.scrollHeight;
    syncChatRead();
  }
  el("board").scrollIntoView({ block: "center" });
  el("actions").scrollIntoView({ block: "nearest" });
  el("actions").focus({ preventScroll: true });
}
el("return-to-action").addEventListener("click", focusTableActions);

// 键盘可只缩小 visualViewport。按输入区整体校准滚动，保留原输入焦点和中文选区。
// 仅响应聚焦和尺寸变化；用户手动滚动翻看聊天时不把他拉回来。
function tableViewportShift(target, input, top, height) {
  if (!(height > 0)) return 0;
  const box = target.height <= height ? target : input;
  if (box.top < top) return box.top - top;
  return Math.max(0, box.bottom - top - height);
}

function revealTableInput() {
  const input = document.activeElement;
  if (!input?.isConnected || !input.getClientRects().length || input.closest("[inert]")) return;
  const viewport = window.visualViewport;
  if ((viewport?.width ?? window.innerWidth) > 1080 || viewport?.scale > 1) return;
  const chat = input.id === "say-text";
  const amount = input.id === "raise-amount";
  if (!chat && !amount && input.id !== "actions") return;
  const area = chat ? el("say-form") : el("actions");
  const top = viewport?.offsetTop ?? 0, height = viewport?.height ?? window.innerHeight;
  const bounds = area.getBoundingClientRect();
  let target = bounds;
  if (!chat) {
    const field = area.closest(".play-window").querySelector(".play-field");
    if (getComputedStyle(field).flexDirection === "column-reverse") field.scrollTop = 0;
    const board = el("board").closest(".board-area");
    const hand = field.querySelector('.seat[data-viewer="true"] .seat-hole');
    // 优先保留整桌。空间不足时保证公牌、自己的手牌和下注在同一视窗。
    for (const range of [ [area.closest(".play-window")], [field], [board, hand] ]) {
      const rects = [bounds, ...range.filter(n=>n?.getClientRects().length).map(n=>n.getBoundingClientRect())];
      const start = Math.min(...rects.map(r=>r.top)), end = Math.max(...rects.map(r=>r.bottom));
      if (end-start <= height) {
        target = {top:start, bottom:end, height:end-start};
        break;
      }
    }
    if (amount && bounds.height > height) target = el("raise-row").getBoundingClientRect();
  }
  const delta = tableViewportShift(target, input.getBoundingClientRect(), top, height);
  if (delta) window.scrollBy({top:delta,behavior:"instant"});
}

let tableViewportFrame = null;
function scheduleTableViewport() {
  if (tableViewportFrame !== null) return;
  tableViewportFrame = requestAnimationFrame(() => {
    tableViewportFrame = null;
    revealTableInput();
    placeSeatMenu(el("seats").querySelector(".seat-chat-menu[open]"));
  });
}
window.addEventListener("resize", scheduleTableViewport);
window.visualViewport?.addEventListener("resize", scheduleTableViewport);
el("table-main").addEventListener("focusin", scheduleTableViewport);

function returnForTurn() {
  // 再核对一次时钟。过期、已代为结算或旧页面上的点击都不能打断编辑。
  const bar = el("workspace-turn");
  if (bar.hidden) return;
  showChatTurn(el("conn-state").dataset.state, state.view, handSubmission?.sent);
  if (bar.hidden) return;
  selectWorkspace("game");
  focusTableActions();
}
el("workspace-return").addEventListener("click", returnForTurn);

async function sendSpeech(reaction) {
  const input = el("say-text");
  const text = reaction ?? input.value, used = graphemeLength(text);
  if (!canSpeak() || !text.trim() || used > (state.view.action_panel.max_text_graphemes ?? 140)) return false;
  // 快捷提问和手输的同一条提问都可能触发助手。新一手明确再问时要有独立的发送记录。
  const hand = state.view.hand;
  const questionHand = hand?.status === "active" && globalThis.TokenGoldCompanion?.questions?.some(q => q.text === text)
    ? hand.hand_id : undefined;
  if (questionHand && reaction !== undefined && state.questionSync?.hand === questionHand) return false;
  clearError(el("say-error"));
  const ticket = pendingSpeech = new AbortController();
  const editRevision = speechEditRevision;
  const previous = uncertainSpeech;
  const idempotencyKey = previous?.text === text && previous.session === state.sessionToken &&
    previous.questionHand === questionHand &&
    (reaction !== undefined || previous.editRevision === editRevision) ? previous.key :
    `say-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  uncertainSpeech = null;
  const timeout = setTimeout(() => ticket.abort(), 10000);
  updateCounter();
  try {
    await act("chat.say", {
      text,
      idempotency_key: idempotencyKey,
      ...(questionHand && { question_hand_id: questionHand }),
    }, { signal: ticket.signal });
    if (pendingSpeech !== ticket) return false;
    if (questionHand) state.questionSync = { hand: questionHand };
    if (reaction === undefined && input.value === text && editRevision === speechEditRevision) input.value = "";
    // 确认快捷提问后先取一次新状态，再允许面板发下一句。不会重发原请求。
    if (questionHand && reaction !== undefined) await refresh();
    else void refresh();
    return pendingSpeech === ticket;
  } catch (error) {
    if (pendingSpeech === ticket) {
      const unknown = ticket.signal.aborted || !error?.code || error.status >= 500;
      if (unknown) uncertainSpeech = { session: state.sessionToken, text, editRevision, questionHand, key: idempotencyKey };
      showError(el("say-error"), unknown
        ? new Error("未确认是否发送成功。请先查看牌桌对话，系统不会自动重发。")
        : questionHand && error.code === "hand_mismatch"
          ? new Error("那手牌已经结束，提问未发送。请按当前牌局重新提问。") : error);
    }
    return false;
  } finally {
    clearTimeout(timeout);
    if (pendingSpeech === ticket) {
      pendingSpeech = null;
      updateCounter();
    }
  }
}

el("say-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void sendSpeech();
});



el("create-game").addEventListener("change", event => {
  displayGameRules();
  if (event?.detail !== "restore" && roomPage === "create" && state.workspace === "game") writeWorkspaceUrl("game", true);
});
void loadGameCatalog();
function addModuleDraft(item) {
  if (state.studioBusy || seatDeparture || modelBindingBusy) throw new Error("请在当前操作完成后重试。");
  if (state.studioModules.length >= profileRules.maxModules) throw new Error("模块已满，请先在工作室整理已有模块。");
  profileRules.validateProfileContent({ ...profileRules.defaultProfileContent(), modules: [item] });
  state.studioModules.push(item);
  state.studioEditRevision++;
  renderStudioModules(); refreshStudioDraft(); renderStudioVersions();
  el("ai-studio-status").textContent = "已加入编辑区。检查内容、范围和启用状态后，请保存档案。重新接入本席才会更新。";
}

// Preview carries a fixed preset, never hand history or free text. The form remains
// the sole draft owner. Saving, changing an active seat and model calls are separate.
function previewPattern(scope, key, value) {
  if (!state.companionEditor || !profileRules.games.some(g => g.id === scope)
    || !["style", "insight"].includes(key)
    || !profileRules.presets[key + "s"].some(option => option.id === value)) return;
  patternProposal = { scope, key, value, instance: selectedAgentInstance };
  selectWorkspace("studio");
  el("ai-" + scope + "-tab").click();
  renderProposal(agentUiView());
  const box = el("pattern-proposal");
  box.scrollIntoView({ block: "center" });
  box.focus({ preventScroll: true });
}

function renderProposal(agent) {
  const panel = el("pattern-proposal"), item = patternProposal;
  panel.hidden = !item || item.instance !== selectedAgentInstance || state.studioScope !== item.scope;
  const busy = !!(state.studioBusy || modelBindingBusy || agent.busy || seatDeparture);
  // Only the immediately preceding, still unmodified draft can be undone.
  const undo = patternUndo;
  if (undo && (undo.epoch !== agentUiEpoch || undo.instance !== selectedAgentInstance ||
      undo.revision !== state.studioEditRevision || !state.profileLoaded || agent.canDisconnect === false ||
      el("ai-" + undo.scope + "-" + undo.key).value !== undo.value)) patternUndo = null;
  el("pattern-applied").hidden = !panel.hidden || !patternUndo || state.studioScope !== undo.scope;
  el("pattern-undo").disabled = busy || !agent.approved || !agent.companionCards;
  el("pattern-archive").disabled = busy;
  if (panel.hidden) return;
  const input = el("ai-" + item.scope + "-" + item.key);
  const global = el("ai-global-" + item.key);
  const options = profileRules.presets[item.key + "s"];
  const label = id => options.find(option => option.id === id)?.label;
  const game = profileRules.games.find(g => g.id === item.scope).name;
  const current = input.value ? label(input.value) : "继承全局（" + label(global.value) + "）";
  const match = (input.value || global.value) === item.value;
  const ready = state.profileLoaded && agent.approved && agent.companionCards;
  el("pattern-examples").hidden = !ready || match;
  if (ready && !match) {
    el("pattern-example-note").textContent = item.key === "style" ? "语气示例 · 不调用模型" : "搭档可参考的本地计算";
    el("pattern-before").textContent = state.companionEditor.samplePreset(item.key, input.value || global.value);
    el("pattern-after").textContent = state.companionEditor.samplePreset(item.key, item.value);
  }
  el("pattern-diff").textContent = game + " · " + (item.key === "style" ? "说话风格" : "计算辅助") +
    "　" + current + " → " + label(item.value);
  el("pattern-disclosure").textContent = (!agent.approved ? "请先到设置连接本机助手。"
    : !agent.companionCards ? "需要支持分游戏设置的新版助手。"
    : !state.profileLoaded ? "先读取档案核对现有配置，未保存的编辑会保留。"
    : match ? (input.value ? "草稿已经使用此设置。" : "已从全局继承此设置，无需单独覆盖。")
    : "仅替换上面一项，其他游戏和全局设置不变。") +
    "牌谱和反馈不会传给模型。保存并重新接入后才会生效。";
  el("pattern-load").hidden = !!state.profileLoaded || !agent.approved || !agent.companionCards;
  el("pattern-load").disabled = busy;
  el("pattern-apply").disabled = busy || !ready || match;
}

el("pattern-load").addEventListener("click", () => { void runStudioAction("read"); });
el("pattern-cancel").addEventListener("click", () => {
  patternProposal = null;
  renderProposal(agentUiView());
  el("ai-" + state.studioScope + "-tab").focus();
});
el("pattern-apply").addEventListener("click", () => {
  renderProposal(agentUiView());
  const item = patternProposal;
  if (!item || state.workspace !== "studio" || el("pattern-proposal").hidden || el("pattern-apply").disabled) return;
  const input = el("ai-" + item.scope + "-" + item.key);
  const prior = input.value, wasClean = state.studioEditRevision === state.studioCleanRevision;
  profileLab?.finishTrial();
  patternProposal = null;
  input.value = item.value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  patternUndo = { ...item, prior, wasClean, revision: state.studioEditRevision, epoch: agentUiEpoch };
  el("pattern-change").textContent = el("pattern-diff").textContent + "。已应用到草稿，尚未保存。";
  renderProposal(agentUiView());
  el("pattern-archive").focus();
  el("ai-studio-status").textContent = "已更新本游戏草稿的一项设置。尚未保存，当前牌局不变。";
});
el("pattern-archive").addEventListener("click", () => {
  if (state.workspace !== "studio" || el("pattern-applied").hidden) return;
  el("ai-archive").scrollIntoView({ block: "center" });
  el("ai-archive-title").focus({ preventScroll: true });
});
el("pattern-undo").addEventListener("click", () => {
  renderProposal(agentUiView());
  const change = patternUndo;
  if (!change || state.workspace !== "studio" || el("pattern-applied").hidden || el("pattern-undo").disabled) return;
  patternUndo = null;
  const input = el("ai-" + change.scope + "-" + change.key);
  profileLab?.finishTrial();
  input.value = change.prior;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  if (change.wasClean) state.studioCleanRevision = state.studioEditRevision;
  input.focus();
  el("ai-studio-status").textContent = "已撤销这次调整，其他设置保持原样。";
});

async function addReviewNote(scope, hand, text, valid) {
  const epoch = agentUiEpoch;
  if (!state.profileLoaded) {
    if (!agentUiView().approved) throw new Error("先到设置连接本机助手，再回来添加。");
    if (state.studioEditRevision > 0) throw new Error("工作室中有未保存编辑，请先读取并核对档案。");
    await runStudioAction("read");
  }
  if (!valid() || epoch !== agentUiEpoch) return false;
  if (!state.profileLoaded) throw new Error("读取本机档案失败，请到工作室检查。");
  const game = profileRules.games.find(g => g.id === scope)?.name;
  if (!game || !text) return false;
  addModuleDraft({ id: crypto.randomUUID(), kind: "growth_note", scope, name: game + " · 第 " + hand + " 手", enabled: true, config: { text } });
  selectWorkspace("studio");
  el("ai-modules-tab").click();
  el("ai-module-list").lastElementChild.scrollIntoView({ block: "nearest" });
  return true;
}

// 预演只交回两个枚举字段的改动。先校验整批，再更新这两个控件，不重载草稿。
function undoStudioTrial(game, changes, guard) {
  if (!profileRules.games.some(g => g.id === game) || state.workspace !== "studio" ||
      state.studioBusy || modelBindingBusy || agentUiView().busy || seatDeparture ||
      state.studioInvalid || guard.epoch !== agentUiEpoch || !changes.length || changes.length > 2) return false;
  const edits = new Map();
  for (const {key,before,after} of changes) {
    if (key !== "style" && key !== "insight") return false;
    const allowed = value => value === "" || profileRules.presets[key + "s"].some(p => p.id === value);
    const input = el("ai-" + game + "-" + key);
    if (!allowed(before) || !allowed(after) || before === after || !input ||
        edits.has(input) || input.value !== after) return false;
    edits.set(input, before);
  }
  const clean = guard.clean && guard.edit === state.studioEditRevision;
  for (const [input, value] of edits) input.value = value;
  state.studioEditRevision++;
  if (clean) state.studioCleanRevision = state.studioEditRevision;
  refreshStudioDraft();
  renderStudioVersions();
  return true;
}

function prepareRehearsal(sample, timing) {
  if (!profileLab) return "工作室预演暂不可用，仍可看回放。";
  if (agentUiView().gameSession?.state === "desktop_test_only") return "当前会话仅支持私测，不能预演牌局。";
  if (!profileLab.rehearse(sample, timing)) return "请先在工作室检查草稿或等待档案操作完成。";
  return "";
}

function showRehearsalWorkspace(scope) {
  selectWorkspace(scope);
  if (scope === "studio") profileLab.focusDecision();
}

initializeLocalPreferences();
if (el("ai-usage")?.tagName === "SECTION") {
  import("/game-library.mjs").then(({ mountLibrary }) => {
    gameLibrary = mountLibrary({
      el, games: globalThis.TokenGoldGames, retry: () => { if (catalogState !== "loading") void loadGameCatalog(); },
      openRoom(id) {
        if (state.sessionToken) { selectWorkspace("game"); return; }
        if (!gameCatalog.some(game => game.id === id)) return;
        chooseGame(id);
        el("route-create").click();
      },
      openPartner(id) {
        openRoomStudio(id);
      },
    });
    syncLibrary();
  }).catch(() => { el("library-message").textContent = "游戏库未能加载。请从私人牌桌继续或刷新重试。"; });
  actionPrompt = play?.riskPrompt(el);
  reactions = globalThis.TokenGoldTableEffects?.mountReactions?.({ root: el("table-reactions"), send: sendSpeech });
  const playerReady = import("/replay-theater.mjs").then(({ createTheater }) => {
    replayPlayer = createTheater(document);
    el("review-watch").hidden = false;
    return replayPlayer;
  }).catch(() => null);
  import("/hand-library.mjs").then(async ({ createHandLibrary }) => {
    handLibrary = createHandLibrary({ root: el("hand-library"), labels: ACTION_LABELS, preview: previewPattern, theater: await playerReady,
      ask: askLocalChoice,
      rehearse: sample => {
        const error = prepareRehearsal(sample);
        if (!error) showRehearsalWorkspace("studio");
        return error;
      },
      forgetHand: () => profileLab?.forgetHand("library"),
      reviewRating: el("review-rating"),
      previewFromTable: (game, key, value) => {
        const dialog = el("hand-review");
        if (!dialog.open || !state.companionEditor || state.view?.room?.game_id !== game
          || state.view.hand?.status === "active" || state.view.action_panel?.is_actor) return;
        dialog.close();
        previewPattern(game, key, value);
      } });
    el("hand-library").hidden = false;
    window.addEventListener("storage", () => state.localChoice?.update());
    handLibrary.setPlayer(playerPanel?.player?.id ?? null, playerReadFailure);
    if (state.view) handLibrary.observe(state.view);
  }).catch(() => {
    el("hand-library").hidden = false;
    el("hand-library").textContent = "本机牌谱暂不可用，不影响打牌。";
  });
  import("/profile-lab.mjs").then(({ createProfileLab }) => {
    profileLab = createProfileLab({ root: el("profile-lab"), onDraft: useVersionDraft,
      ask: (info, current) => {
        const edit = state.studioEditRevision, epoch = agentUiEpoch;
        return askLocalChoice(info, () => edit === state.studioEditRevision && epoch === agentUiEpoch && current());
      },
      draftPanel: el("studio-draft-impact"), locateDraft,
      returnButton: el("lab-return"), trialNote: el("lab-trial-note"), undoTrial: undoStudioTrial,
      trialStamp: () => ({ epoch:agentUiEpoch, edit:state.studioEditRevision,
        clean:state.studioEditRevision === state.studioCleanRevision }),
      backToReview: () => !seatDeparture && !state.disconnected && replay?.returnToSpeech(),
      adjust: state.companionEditor && (id => {
        el("ai-" + id + "-tab").click();
        const control = el("ai-" + id + "-insight");
        control.focus({preventScroll:true});
        control.scrollIntoView({block:"center"});
      }),
      onLoad: revision => runStudioAction("inspect", revision) });
    renderStudioVersions();
  }).catch(() => {
    el("profile-lab").hidden = false;
    el("profile-lab").textContent = "版本对比暂不可用，仍可编辑档案。";
  });
  import("/ai-usage.mjs").then(({ mountAiUsage }) => {
    usagePanel = mountAiUsage(el("ai-usage"), el("companion-meter"), () => {
      renderStudioBudget();
      usagePanel.render(agentUiView(), modelBindingBusy);
      if (state.pendingEntry) renderEntryAiChoice();
      if (state.view) renderModelConnection(state.view);
    });
    renderStudioBudget();
    usagePanel.render(agentUiView(), modelBindingBusy);
    if (state.pendingEntry) renderEntryAiChoice();
    if (state.view) renderModelConnection(state.view);
  }).catch(() => {
    el("ai-usage").hidden = false;
    el("ai-usage").textContent = "调用预算未能加载，请检查本机助手并刷新页面。";
  });
  import("/module-exchange.mjs").then(({ mountModuleExchange }) => {
    moduleExchange = mountModuleExchange(el("module-exchange"), { rules: profileRules,
      getModules: () => state.studioModules, addDraft: addModuleDraft });
    moduleExchange.render();
  }).catch(() => { el("module-exchange").textContent = "模块交换暂不可用。"; });
  replay = play?.mount({ el, labels: ACTION_LABELS, addNote: addReviewNote,
    getSpeechFrames: (hand, game) => replayPlayer?.speechFrames(hand, game),
    getDecisions: hand => replayPlayer?.decisionScenes(hand),
    rehearseDecision: (sample, timing) => seatDeparture || state.disconnected ? "请恢复牌桌连接后再试。" : prepareRehearsal(sample, timing),
    showWorkspace: showRehearsalWorkspace,
    reviewing: () => profileLab?.reviewing() === true,
    forgetDecision: () => profileLab?.forgetHand("table"),
    showDistribution: (target, hand, game) => handLibrary?.reviewDistribution(target, hand, game),
    showFeedback: (view, hand) => handLibrary?.reviewFeedback(view, hand),
    watch: (hand, game) => replayPlayer?.open(hand, game, "table"), describeProfile: () =>
    agentUiView().gameSession?.state === "desktop_game"
      ? "当前桌面会话不读取文字笔记。可用搭档反馈预览内置风格和计算设置。"
      : "仅添加你写的内容。支持笔记的会话在保存档案并重新接入后使用。不会自动训练或发到牌桌。" });
}
const selectStudioTab = wirePageTabs([["global", "ai-global-tab", "ai-global-panel"], ["holdem", "ai-holdem-tab", "ai-holdem-panel"],
  ...(state.companionEditor ? [["zhajinhua", "ai-zhajinhua-tab", "ai-zhajinhua-panel"]] : []),
  ["modules", "ai-modules-tab", "ai-modules-panel"]], state.studioScope, (scope) => {
  clearDraftJump();
  profileLab?.finishTrial(scope);
  state.studioScope = scope;
  renderProposal(agentUiView());
  el("ai-preview-panel").hidden = scope === "modules";
  el("ai-global-behavior-panel").hidden = scope !== "global";
  el("ai-behavior-panel").hidden = scope !== "holdem";
  renderStudioPreview();
});
// 放在表单的编辑处理器之后，同一次输入取已经更新的草稿版本。
studioResume = globalThis.TokenGoldStudioCompanion?.mountResume?.({
  el, selectTab: selectStudioTab, focus: focusStudioItem,
  snapshot: () => ({
    scope: state.studioScope, epoch: agentUiEpoch,
    seat: state.sessionToken && !seatDeparture && !state.studioBusy && !studioBaselineStale(agentUiView())
      ? state.seatId : null,
    edit: state.studioEditRevision, dirty: state.studioEditRevision !== state.studioCleanRevision,
  }),
});
const selectSettingsTab = wirePageTabs([["connection", "settings-connection-tab", "connection-panel"], ["appearance", "settings-appearance-tab", "appearance-panel"]], state.settingsTab, (tab) => {
  state.settingsTab = tab;
  el("config-title").textContent = tab === "connection" ? "连接与设备" : "外观";
  el("settings-subtitle").textContent = tab === "connection" ? "在这里连接和管理这台设备的 AI。" : "调整工作台的字体和颜色。";
});
el("companion-recheck-button").addEventListener("click", () => {
  const agent = agentUiView();
  const recovery = seatRecoveryOffered(agent, state.view);
  if (!modelViewCurrent() || (!recovery && !seatNeedsCheck(agent, state.view)) || agent.busy || state.studioBusy) return;
  if (recovery && !recoveryNeedsSettings(agent)) return recoverModelSeat();
  if (agent.canRevokeSeat) return runAgentAction("check");
  selectWorkspace("settings");
  selectSettingsTab("connection");
  el("model-seat-title").focus();
});
function showConnectionSettings() {
  selectWorkspace("settings");
  selectSettingsTab("connection");
  el("connection-title").focus();
}
el("seat-connection-link").addEventListener("click", showConnectionSettings);
globalThis.TokenGoldConnectionGuide?.attach({
  el, settings: showConnectionSettings,
  read() {
    const raw = agentRawView(), agent = agentUiView(raw);
    const me = state.view?.seats?.find(s => s.is_viewer);
    const cap = usagePanel?.tableAllowance(agent.seatUsage, state.view?.room?.hand_index, me, state.view);
    const seated = !!state.sessionToken;
    const lookup = !seated && !!entryReceipt?.read();
    const player = playerPanel?.player;
    return {
      agent, seated, synced: modelViewCurrent(), catalog: catalogState,
      confirm: seated && !state.pendingEntry && !el("scope-gate").hidden,
      scopeOpen: !el("scope-gate").hidden, previewIssue: state.pendingEntry?.previewIssue ??
        (!seated && roomPage === "join" ? globalThis.TokenGoldInvitations?.issue() : undefined),
      entering: entryInFlight && !seated, previewError: state.pendingEntry?.status === "error",
      receipt: !!state.pendingEntry?.submitted || lookup, retryOnly: !lookup && !!state.pendingEntry?.submitted,
      player: !!player, walletError: !!playerReadFailure || walletReadFailures > 0,
      previewWaiting: state.pendingEntry?.status === "waiting",
      occupied: player?.table_chips != null, settling: cashOutNotice?.state === "pending",
      walletPending: walletReadPending,
      insufficient: !!player && !!state.pendingEntry && player.balance < (state.pendingEntry.amount ?? player.buy_in),
      missingLink: needsSessionLink(agent) && !seatRecoveryOffered(agent, state.view),
      cleanup: !!raw.seatSlotOccupied && !raw.canRevokeSeat,
      incompatible: seated && !gameSessionFitsTable(agent, state.view),
      binding: modelBindingBusy, bound: modelBindingMatches(state.view?.model_connection?.binding_id),
      mismatch: !!raw.canRevokeSeat && !modelBindingMatches(agentSeatBinding?.bindingId),
      off: me?.ai?.mode === "OFF", capped: me?.ai?.hand_quota_remaining === 0 || !!cap?.capped,
      exhausted: !!cap && agent.seatUsage.calls >= agent.seatUsage.policy.per_session,
      reserved: cap?.reserved,
      byRequest: agent.seatUsage?.policy?.mode === "on_request",
      playing: !!me?.in_hand && me.connected === true && me.state !== "SIT_OUT" && state.view?.hand?.status === "active",
    };
  },
});
el("studio-impact-read").addEventListener("click", () => {
  const agent = agentUiView();
  if (!agent.driverReady || !agent.canRevokeSeat || !agent.seatProfileRevision
    || el("studio-impact-read").hidden || el("studio-impact-read").disabled) return;
  void runStudioAction("impact", agent.seatProfileRevision);
});
el("studio-seat-link").addEventListener("click", () => {
  if (state.sessionToken === null || el("studio-reconnect").hidden || modelBindingBusy || state.studioBusy) return;
  if (!el("studio-impact").hidden) el("model-reviewed").checked = true;
  renderStudioVersions();
  selectWorkspace("settings");
  selectSettingsTab("connection");
  el("model-manual-controls").open = true;
  el("model-consent").checked = false;
  if (state.view) renderModelConnection(state.view);
  el("model-seat-title").focus();
});
el("seat-usage-link").addEventListener("click", () => {
  selectWorkspace("settings");
  selectSettingsTab("connection");
  el("ai-usage").scrollIntoView({ block: "center" });
  el("ai-usage").querySelector("select")?.focus({ preventScroll: true });
});
renderWorkspace();
restoreWorkspaceUrl();
reloadPlayer();
if (sessionEntry || selectedAgentInstance !== "primary") {
  if (!sessionEntry?.ticket) el("agent-manual-connection").open = true;
  renderAgentConnection(agentRawView());
}
updateCounter();

// 只读机器视图与测试采样钩子，不暴露会话/连接文件，也不能快进权威牌局时钟。
window.render_game_to_text = () => JSON.stringify({
  coordinate_system: "DOM 布局，左上为原点；所有扑克动作由权威决定",
  screen: state.workspace === "game" ? (state.view === null ? "entry" : "table") : state.workspace,
  ui: {
    surface: state.workspace === "game" && state.sessionToken === null ? "setup" : state.workspace,
    seat_count: state.view?.seats?.length ?? 0,
    // “设置工作面已打开”和其中“高级连接详情已展开”是两个事实。旧版进入设置会
    // 自动展开唯一的 details，因此曾共用一个字段；现在设置还承载外观，继续混用会
    // 产生 surface=settings 但 settings_open=false 的矛盾机器视图。
    settings_open: state.workspace === "settings",
    advanced_connection_open: state.workspace === "settings"
      && el("model-connection-panel").open === true,
    studio_open: state.workspace === "studio",
    studio_scope: state.studioScope,
    settings_tab: state.settingsTab,
    scope_confirmation_open: el("scope-gate").hidden === false,
  },
  appearance: { ...state.appearance },
  ai_studio: {
    mode: el("ai-behavior-custom").checked ? "custom" : "default",
    max_public_speeches_per_hand: Number(el("ai-max-speeches").value),
    max_wait_seconds: Number(el("ai-max-wait").value),
    saved_revision: state.savedProfile?.revision ?? null,
    seat_profile_revision: agentUiView().seatProfileRevision ?? null,
    wired_to_table_ai: agentUiView().approved === true && agentUiView().driverReady === true
      && Number.isSafeInteger(agentUiView().seatProfileRevision),
  },
  agent_connection: (() => {
    const agent = agentUiView();
    return {
      state: agent.state,
      busy: agent.busy,
      reachable: agent.reachable,
      approved: agent.approved,
      seat: agent.seat,
      driver_ready: agent.driverReady,
      ai_ready: agent.aiReady,
      device_connection: agent.deviceConnection,
      auto_seat_binding: agent.autoSeatBinding === true,
      auto_seat_state: automaticSeatPhase(),
      host_state: agent.hostState,
      device_driver_ready: agent.deviceDriverReady,
      device_ai_ready: agent.deviceAiReady,
      checked_at: agent.checkedAt,
      error: agent.error,
    };
  })(),
  room: state.view?.room ?? null,
  hand: state.view?.hand ?? null,
  seats: state.view?.seats?.map(seat => tableShield?.maskSeat(seat, true) ?? seat) ?? [],
  // 机器视图保留公开发言的时间线，剔除只供本人复盘的提问位置和分段耗时。
  messages: state.view?.messages?.map(message => {
    const { question_queue_ms, ...visible } = message;
    const steps = visible.review_steps;
    if (!steps || steps.asked === undefined) return visible;
    const { hand_id, start, published } = steps;
    return { ...visible, review_steps:{ hand_id, start, published } };
  }) ?? [],
  action_panel: state.view?.action_panel ?? null,
  model_connection: state.view?.model_connection ?? null,
  model_wake: wakeControls?.visibleState() ?? null,
});
window.advanceTime = async () => {
  if (state.sessionToken !== null && !state.disconnected) await refresh();
};

// ---- 启动：刷新之后先试着回到原座位 ----
//
// 顶层 await 在经典脚本里不可用（这个文件是 <script> 不是 module），所以用一个立即
// 调用的 async 函数，而不是把整份逻辑塞进 DOMContentLoaded：脚本在 body 末尾，DOM
// 已经在了。
//
// 恢复失败时静默回入口，不弹错误：一个刚打开的新标签页里 sessionStorage 是空的，
// 那不是异常；一个过了保留窗的旧令牌被拒也不是玩家做错了什么。只有恢复成功才改画面。
(async function initializeWakeControls() {
  // 独立启动可选控件，不让其网络请求悬挂拖住下面的原会话恢复。
  try {
    const { WakeControls } = await import("/wake-controls.mjs");
    wakeControls = new WakeControls({ request: postWake, onChange: renderModelWake,
      onFence: () => { state.viewGeneration += 1; } });
    wakeControls.setSession(state.sessionToken);
    const pending = [...wakeAuthorizationOperations].find((item) => item.sessionToken === state.sessionToken);
    if (pending !== undefined) wakePauseTicket = wakeControls.pause(pending.reason);
    renderModelWake();
  } catch {
    el("modelWakeControls").dataset.state = "unavailable";
    el("modelWakeStatus").textContent = "通知控件加载失败，未启用自动通知；手动打牌、聊天和撤销连接仍可使用。";
  }
})();

async function resumeIfPossible(token = recallSession()) {
  if (state.sessionToken !== null) return;
  if (token === null) { renderReceipt(); return; }
  soloChoices?.clear();
  entryReceipt?.clear();
  // 本页重试共用连接 ID，复制或重新打开的标签页各自领取一个。
  const connectionId = newBrowserKey("conn-");
  state.sessionToken = token;
  state.connectionId = connectionId;
  wakeControls?.setSession(token);
  setConnState("syncing", "正在恢复原座位");
  renderWorkspace();
  const current = () => state.sessionToken === token && state.connectionId === connectionId && !state.disconnected;
  let delayMs = 1_000;
  while (current()) {
    let result;
    try {
      result = await post("/api/session/resume", { session_token: token, connection_id: connectionId },
        { signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      if (!current()) return;
      if (TERMINAL_SESSION_CODES.includes(error.code) || (error.status >= 400 && error.status < 500
        && error.status !== 408 && error.status !== 429)) {
        returnToEntry(explain(error), error.code);
        return;
      }
      setConnState("syncing", "正在重连原座位");
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs = Math.min(delayMs * 2, 8_000);
      continue;
    }
    if (!current()) return;
    state.connectionId = result.connection_id;
    state.seatId = result.seat_id;
    globalThis.TokenGoldInvitations?.clearInput();
    // 查回丢失的入座回执时，启动读取可能仍是买入前的余额。
    reloadPlayer(true);
    renderWorkspace();
    globalThis.TokenGoldInvitations?.receipt(result);
    renderInvite(result.invite_code);
    setConnState("syncing", "正在同步牌桌");
    startPolling();
    return;
  }
}
void resumeIfPossible();
