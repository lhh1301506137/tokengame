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
const DEFAULT_AI_STUDIO = Object.freeze({
  name: "我的 AI",
  avatar: "AI",
  persona: "",
  mode: "default",
  maxSpeeches: 6,
  maxWaitSeconds: 25,
});
const APPEARANCE_STORAGE_KEY = "tokengold.appearance.v1";
const AI_STUDIO_STORAGE_KEY = "tokengold.ai-studio.v1";

const state = {
  sessionToken: null,
  connectionId: null,
  seatId: null,
  view: null,
  polling: null,
  // 未启动自动轮询不等于主动停止；后者须阻止迟到操作重新发心跳。
  pollingStopped: false,
  // 最新视图请求拥有接收资格；显式操作可超越尚未返回的自动轮询。
  pollAbort: null,
  // 停止时也要取消已被超越但仍在飞的请求，它们同样携带心跳。
  pollRequests: new Set(),
  // 通知/授权控制前后的屏障：旧轮询不能覆盖较新的控制回执或恢复旧绑定。
  viewGeneration: 0,
  disconnected: false,
  // 上一次渲染时时间线的长度，用来决定要不要把滚动条推到底。
  lastMessageCount: 0,
  // 待落座的入口。填了表但还没确认公开范围时停在这里：房间和座位都还没建。
  // 规则 1 要求确认在绑定之前，所以这份意图必须能在「什么都还没创建」的状态下存在。
  //
  // 刻意只放在内存里，不进 sessionStorage：没确认就什么都没建，刷新之后没有任何东西
  // 需要恢复，重新填一次表才是对的。存下来反而会让「刷新后弹出一个说不清来源的对话框」。
  pendingEntry: null,
  // 纯本地工作面；切换不改变席位、绑定、授权或轮询。
  workspace: "game",
  // 只有外观偏好持久化；AI 档案仅在本页内存，稳定版本由本机 Agent 保存。
  appearance: { ...DEFAULT_APPEARANCE },
  aiStudio: { ...DEFAULT_AI_STUDIO, identity: { name: null, avatar: null, persona: null } },
  savedProfile: null,
  profileLoaded: false,
  studioBusy: false,
  studioEditRevision: 0,
};

const el = (id) => document.getElementById(id);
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

function renderAiStudio() {
  const profile = state.aiStudio;
  el("ai-profile-name").value = profile.name;
  el("ai-profile-avatar").value = profile.avatar;
  el("ai-profile-persona").value = profile.persona;
  for (const key of ["name", "avatar", "persona"]) {
    el(`ai-holdem-${key}`).value = profile.identity[key] ?? "";
    el(`ai-inherit-${key}`).checked = profile.identity[key] === null;
    el(`ai-holdem-${key}`).disabled = profile.identity[key] === null;
  }
  el("ai-behavior-default").checked = profile.mode === "default";
  el("ai-behavior-custom").checked = profile.mode === "custom";
  el("ai-max-speeches").value = String(profile.maxSpeeches);
  el("ai-max-wait").value = String(profile.maxWaitSeconds);
  const custom = profile.mode === "custom";
  el("ai-max-speeches").disabled = !custom;
  el("ai-max-wait").disabled = !custom;
  el("ai-custom-fields").dataset.enabled = String(custom);
}

function setStudioEditor(content) {
  const game = content.games.holdem;
  state.aiStudio = { ...content.global, identity: { ...game.identity }, mode: game.behavior.mode,
    maxSpeeches: game.behavior.max_public_speeches_per_hand, maxWaitSeconds: game.behavior.max_wait_ms / 1000 };
  renderAiStudio();
}
function studioEditorContent() {
  return { global: Object.fromEntries(["name", "avatar", "persona"].map((key) => [key, el(`ai-profile-${key}`).value])),
    games: { holdem: {
      identity: Object.fromEntries(["name", "avatar", "persona"].map((key) =>
        [key, el(`ai-inherit-${key}`).checked ? null : el(`ai-holdem-${key}`).value])),
      behavior: { mode: el("ai-behavior-custom").checked ? "custom" : "default",
        max_public_speeches_per_hand: Number(el("ai-max-speeches").value),
        max_wait_ms: Number(el("ai-max-wait").value) * 1000 },
    } } };
}
function renderStudioVersions(agent = agentUiView()) {
  agent = agentUiView(agent);
  el("ai-saved-version").textContent = state.profileLoaded
    ? state.savedProfile ? `本机已保存：第 ${state.savedProfile.revision} 版（本页上次读取/保存）` : "本机尚无档案"
    : "尚未读取本机档案";
  const adopted = agent.approved && !agent.busy && agent.driverReady ? agent.seatProfileRevision : null;
  el("ai-adopted-version").textContent = adopted ? `本席采用：第 ${adopted} 版` : "本席采用版本：尚未确认";
  el("model-profile-version").textContent = state.savedProfile
    ? `本页上次读取第 ${state.savedProfile.revision} 版；接入时重新读取本机最新保存版本，不采用未保存编辑。${adopted ? `本席当前第 ${adopted} 版。` : "本席采用尚未确认。"}`
    : "接入时读取本机已保存档案；没有档案则使用默认配置，不采用未保存编辑。高级文件下载不附人格。";
  const busy = state.studioBusy || agent.busy || modelBindingBusy;
  for (const id of ["ai-profile-read", "ai-profile-save", "ai-profile-restore", "ai-profile-import"]) el(id).disabled = busy;
  el("ai-profile-save").disabled ||= !state.profileLoaded;
  el("ai-profile-restore").disabled ||= !state.savedProfile;
  el("ai-profile-form").setAttribute("aria-busy", String(busy));
}

async function runStudioAction(action) {
  if (seatDeparture || state.studioBusy || modelBindingBusy || agentUiView().busy) return;
  const epoch = agentUiEpoch;
  const editRevision = state.studioEditRevision;
  const contentAtClick = action === "save" ? studioEditorContent() : null;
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
      setStudioEditor(imported);
      el("ai-studio-status").textContent = "旧草稿已原样导入编辑区；未保存到 Agent，也未删除旧草稿。请检查范围后显式保存。";
      return;
    }
    const local = agentConnection ?? await loadAgentConnection();
    if (epoch !== agentUiEpoch) return;
    if (!local.snapshot().approved) throw new Error("studio_approval_required");
    const expectedRevision = state.savedProfile?.revision ?? 0;
    if (action !== "read" && !state.profileLoaded) throw new Error("studio_read_required");
    const profile = action === "read" ? await local.readProfile()
      : action === "save" ? await local.saveProfile(studio.validateProfileContent(contentAtClick), { expectedRevision })
        : await local.restoreProfile(Number(el("ai-restore-revision").value), { expectedRevision });
    if (epoch !== agentUiEpoch || local !== agentConnection) return;
    state.savedProfile = profile;
    state.profileLoaded = true;
    const editedWhileWaiting = editRevision !== state.studioEditRevision;
    if (profile && !editedWhileWaiting) setStudioEditor(profile.content);
    el("ai-studio-status").textContent = profile
      ? `本机第 ${profile.revision} 版已${action === "read" ? "读取" : "保存"}。当前本席快照不变；下次本人重新连接才采用。`
      : "本机没有档案。编辑区已保留，可显式保存第一版。";
    if (editedWhileWaiting) el("ai-studio-status").textContent += " 等待期间的新编辑已保留，尚未保存。";
  } catch (error) {
    if (epoch !== agentUiEpoch) return;
    const code = error?.code ?? error?.message;
    el("ai-studio-status").textContent = {
      studio_legacy_missing: "没有旧浏览器草稿。编辑内容未改变。",
      studio_approval_required: "请先在设置中检查并批准本机 Agent；读取档案不会自动连接或测试模型。",
      studio_read_required: "请先显式读取本机档案，确认当前保存版本。",
      studio_edits_changed: "等待期间编辑已变化，未导入旧草稿；新编辑已保留。需要时再次明确导入。",
      agent_profile_invalid: "内容无效，未改动或截断编辑区。昵称 1–40 字素、头像 1–4、人格 0–500；自定义每手 1–12 条、等待 1–25 秒。",
      agent_profile_conflict: "版本冲突：编辑内容已保留。请先自行留存编辑内容，再点击读取本机档案更新版本；不会自动覆盖。",
      agent_profile_capacity: "本机版本/容量已满，未保存、未删除历史；编辑内容已保留。",
      agent_cancelled: "操作已停止，迟到响应不会替换编辑内容；保存结果请显式重新读取确认。",
    }[code] ?? "本机档案操作未完成，编辑内容已保留。请检查授权/存储或输入，必要时重新读取确认；不会自动重试保存。";
  } finally {
    state.studioBusy = false;
    renderStudioVersions();
  }
}

function initializeLocalPreferences() {
  state.appearance = normalizeAppearance(readLocalPreference(APPEARANCE_STORAGE_KEY));
  applyAppearance();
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

for (const id of ["ai-behavior-default", "ai-behavior-custom"]) {
  el(id).addEventListener("change", () => {
    const custom = el("ai-behavior-custom").checked;
    if (!custom) {
      el("ai-max-speeches").value = String(DEFAULT_AI_STUDIO.maxSpeeches);
      el("ai-max-wait").value = String(DEFAULT_AI_STUDIO.maxWaitSeconds);
    }
    el("ai-max-speeches").disabled = !custom;
    el("ai-max-wait").disabled = !custom;
    el("ai-custom-fields").dataset.enabled = String(custom);
    el("ai-studio-status").textContent = "模式已在本页切换；保存后才会保留。当前仍不会改变牌桌 AI。";
  });
}

const systemThemeQuery = globalThis.matchMedia?.("(prefers-color-scheme: dark)") ?? null;
systemThemeQuery?.addEventListener?.("change", () => {
  if (state.appearance.theme === "system") applyAppearance();
});

el("ai-profile-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void runStudioAction("save");
});
for (const eventName of ["input", "change"]) el("ai-profile-form").addEventListener(eventName, () => {
  state.studioEditRevision += 1;
});
for (const action of ["read", "restore", "import"]) {
  el(`ai-profile-${action}`).addEventListener("click", () => { void runStudioAction(action); });
}
for (const key of ["name", "avatar", "persona"]) el(`ai-inherit-${key}`).addEventListener("change", () => {
  el(`ai-holdem-${key}`).disabled = el(`ai-inherit-${key}`).checked;
});

// ---- 与协调器通信 ----

async function post(route, body, { signal } = {}) {
  const response = await fetch(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`协调器返回了非 JSON 响应（HTTP ${response.status}）`);
  }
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
function act(command, params = {}) {
  if (seatDeparture && command !== "seat.leave") return Promise.reject(new Error("seat_departure_pending"));
  if (command === "seat.leave" || (command === "ai.set_mode" && params.mode === "OFF")) cancelAutomaticSeat();
  const guarded = command === "ai.set_mode" || command === "seat.leave";
  const ticket = guarded ? pauseWakeControls(command === "seat.leave" ? "正在离桌" : "正在更改本席 AI 状态") : null;
  const result = post("/api/action", { session_token: state.sessionToken, command, params });
  return guarded ? result.finally(() => resumeWakeControls(ticket)) : result;
}

// 错误码到人话。看不懂的码原样显示：编一句更顺的话会把真实原因藏起来。
const MESSAGES = {
  seat_departure_pending: "正在收尾并离桌，请等待本次操作完成。",
  invite_code_unknown: "邀请码不对，或这一桌已经关了。",
  room_full: "座位满了。",
  public_scope_not_confirmed: "要先确认公开范围才能继续。",
  seat_not_connected: "这一席当前不在线。",
  test_chip_refill_during_hand: "只能在一手结束后补充测试筹码。",
  test_chip_refill_not_available: "当前座位不需要补充测试筹码。",
  test_chip_refill_required: "筹码已用完，请先补充测试筹码再准备。",
  not_your_turn: "还没轮到你。",
  stale_revision: "牌桌刚刚变了，已经刷新，请再看一眼。",
  hand_not_found: "这一手已经结束了。",
  message_too_long: "超过 140 个字了。",
  rate_limited: "说得太快了，等一下再说。",
  player_hand_quota_exhausted: "这一手你的发言次数用完了。",
  seat_ai_off: "你的座位 AI 现在是关闭状态。",
  web_session_unknown: "会话已失效，请重新加入。",
  seat_credential_revoked: "这个座位已经不在你名下了（已离桌，或掉线超过保留时间被释放）。",
  seat_not_found: "这个座位已经不存在了。",
  core_unreachable: "连不上权威内核。它可能没在跑。",
  credential_leak: "协调器检测到凭据可能外泄，已经拦下这次响应。这是本机缺陷，请报告。",
  local_bridge_auth_unresolved: "本机桥接认证尚未设计完成，拒绝对外监听。",
  action_not_permitted: "这个操作不允许从浏览器发起。",
  model_command_route_disabled: "这个入口未开启 AI 绑定，请使用 npm run beta 启动。",
  model_binding_changed: "本席 AI 权限已变化，这次旧请求已失效。请刷新后重试。",
  model_binding_request_conflict: "这次下载请求已过期。请刷新页面，重新确认并下载。",
  model_binding_history_full: "本会话的连接换发次数已用完；可继续手动打牌，结束本次参与后重新入座再连接 AI。",
  model_connection_invalid: "连接响应无效，未交付或下载。请先撤销可能已签发的本席连接。",
  model_configuration_invalid: "牌桌配置回执不匹配，未绑定本机档案。请刷新后明确重试。",
  model_local_revoke_required: "本机已有本席任务。请先点击撤销 AI 连接，等待本机清理确认后再重新连接。",
  model_local_cleanup_unconfirmed: "远端授权已撤销，但本机清理仍未确认。请在上方断开本网页授权，取得清理确认后再重新接入或手动下载。",
  model_binding_revoke_required: "本席已有绑定或绑定结果待确认。请先撤销 AI 连接，再本人重新连接。",
  model_seat_unavailable: "请先加入本席、确认公开范围并勾选本人同意。",
  model_device_not_ready: "请先在上方批准本机来源并连接我的 Codex；无需先测试 AI 响应。",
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

// ---- 入口 ----

// 入口键。一次入口意图一个键，重试沿用同一个。
//
// 它换得回一个会话令牌，所以按凭据对待：不进 URL、不进 sessionStorage、不显示在页面上。
// randomUUID 在非安全上下文里可能没有，退回一个够长的随机串——协调器只要求长度下界。
function newEntryKey() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `entry-${globalThis.crypto.randomUUID()}`;
  }
  // 退路刻意也够长（32 字符 + 前缀）。Math.random 不是密码学随机源，但这条分支只在
  // 非安全上下文里成立，而那种环境下 loopback 页面本身就已经不是可信通道了。
  let out = "entry-";
  for (let i = 0; i < 32; i += 1) out += Math.floor(Math.random() * 36).toString(36);
  return out;
}

// 填完表先弹确认，什么都不建。
//
// 改这个顺序之前：提交表单 -> POST create/join -> 座位建好、凭据发出、公开时间线里
// 落下 SEAT_BOUND -> 然后才弹对话框；点「先不加入」走一次 seat.leave 把刚占的座还掉。
// 玩家在读到那段说明之前，绑定已经完成了。合同要的是反过来：确认在绑定之前。
function stageEntry(kind, body) {
  clearError(el("entry-error"));
  clearError(el("scope-error"));
  state.pendingEntry = { kind, body, key: newEntryKey() };
  el("scope-gate").hidden = false;
  el("scope-accept").focus();
}

el("create-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const playerId = el("create-player").value.trim();
  if (playerId === "") return;
  stageEntry("create", { player_id: playerId, table_rules_version: "table-rules-v1" });
});

el("join-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const playerId = el("join-player").value.trim();
  const inviteCode = el("join-code").value.trim();
  if (playerId === "" || inviteCode === "") return;
  stageEntry("join", { player_id: playerId, invite_code: inviteCode });
});

// 邀请码来自本人建房/恢复回执，不进入牌桌投影或浏览器持久存储。
function renderInvite(code) {
  const available = typeof code === "string" && code.trim() !== "";
  el("invite-code").textContent = available ? code : "";
  el("invite-wrap").hidden = !available;
  el("copy-invite").disabled = !available;
  el("copy-invite").textContent = "复制";
}

function enterTable(result) {
  agentSeatBinding = null;
  automaticSeatAttempt = null;
  state.sessionToken = result.session_token;
  wakeControls?.setSession(state.sessionToken);
  state.connectionId = result.connection_id ?? null;
  state.seatId = result.seat_id ?? null;
  rememberSession(state.sessionToken);
  el("entry-view").hidden = true;
  el("table-main").hidden = false;
  state.workspace = "game";
  renderWorkspace();
  renderAgentConnection(agentRawView());
  renderInvite(result.invite_code);
  setConnState("connected", "已连接");
  startPolling();
}

function setConnState(kind, text) {
  const node = el("conn-state");
  node.dataset.state = kind;
  node.textContent = text;
}

// ---- 轮询 ----
//
// 轮询而不是推送。这一层是 MVP：一个 700ms 的视图循环足够让一桌四个人看到彼此的
// 动作，而 SSE 或 WebSocket 会在协调器上多出一套连接生命周期，那套东西的失败模式
// （半开连接、重连风暴）现在没有测试能覆盖。等有了推送的验收标准再换。

function startPolling() {
  if (state.polling !== null) return;
  state.pollingStopped = false;
  state.polling = setInterval(pollIfIdle, 700);
  void pollIfIdle();
}

function pollIfIdle() {
  // 只合并自动拍：慢于 700ms 的请求不能每拍都失去接收资格。
  // 操作后的 await refresh() 仍另发新请求，不复用操作前的旧投影。
  if (state.pollAbort === null) return refresh();
}

function stopPolling() {
  state.pollingStopped = true;
  if (state.polling !== null) clearInterval(state.polling);
  state.polling = null;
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
  for (const controller of state.pollRequests) controller.abort();
  state.pollRequests.clear();
  state.pollAbort = null;
}

async function refresh() {
  if (state.sessionToken === null || state.pollingStopped || state.disconnected || seatDeparture) return;
  const session = state.sessionToken;
  const generation = state.viewGeneration;
  const wakeTicket = wakeControls?.viewTicket();
  // 每次轮询自带一个可中止句柄，但**这里不掐上一次**。
  //
  // 显式操作仍可能与旧请求重叠，返回顺序不定；旧响应不能覆盖操作后的新画面。
  // 自动拍已在 pollIfIdle 合并，接收围栏仍保持只接受最新请求，不放宽旧快照顺序。
  //
  // 为什么不中止：一条已经发出去的轮询同时是心跳，让它自然完成对服务端有用；
  // 而中止它只换来一条 net::ERR_ABORTED——那是噪声，而噪声会淹掉真的网络失败。
  // 围栏丢掉它的响应就够了，代价是零。
  //
  // 需要中止的只有终结转换（离桌、掉线），那时请求本身对服务端有副作用，
  // 不能让它到达。见 stopPolling。
  const controller = new AbortController();
  state.pollAbort = controller;
  state.pollRequests.add(controller);
  try {
    // 每次轮询都带 connection_id：这一条请求同时是心跳。不另发一种心跳，理由写在
    // table-web-host.cjs 的 touchConnection 上——两条不同节流特性的请求会让一个正常
    // 使用中的后台标签页被判掉线。
    const result = await post("/api/view", {
      session_token: state.sessionToken,
      connection_id: state.connectionId,
    }, { signal: controller.signal });
    // 回来之后再确认一次会话还在。中止只保证 fetch 会拒，不保证「已经解析出结果的那次」
    // 不往下走；而这一跳之后要动的是全局画面。
    if (state.sessionToken === null || state.pollAbort !== controller) return;
    if (session !== state.sessionToken || generation !== state.viewGeneration) return;
    wakeControls?.acceptView(wakeTicket, result.view);
    state.view = result.view;
    clearError(el("global-error"));
    render(result.view);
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
      returnToEntry(explain(error));
      return;
    }
    showError(el("global-error"), error);
  } finally {
    state.pollRequests.delete(controller);
    // 迟到请求的 finally 不能释放新请求占用的自动轮询槽。
    if (state.pollAbort === controller) state.pollAbort = null;
  }
}

const TERMINAL_SESSION_CODES = [
  "web_session_unknown",
  "seat_credential_revoked",
  "seat_not_found",
];

// ---- 渲染 ----

function renderWorkspace() {
  const surface = state.workspace === "game" && state.sessionToken === null ? "setup" : state.workspace;
  el("entry-view").hidden = surface !== "setup";
  el("table-main").hidden = surface !== "game";
  el("ai-studio-main").hidden = surface !== "studio";
  el("config-main").hidden = surface !== "settings";
  el("workspace-shell").dataset.workspace = surface;
  el("workspace-title").textContent = surface === "studio" ? "AI 工作室"
    : surface === "settings" ? "设置" : "德州扑克 · 私人牌桌";
  el("nav-game").setAttribute("aria-current", ["setup", "game"].includes(surface) ? "page" : "false");
  el("nav-studio").setAttribute("aria-current", surface === "studio" ? "page" : "false");
  el("nav-settings").setAttribute("aria-current", surface === "settings" ? "page" : "false");
}

function selectWorkspace(surface) {
  if (!["game", "studio", "settings"].includes(surface)) return;
  state.workspace = surface;
  renderWorkspace();
  window.scrollTo?.(0, 0);
}

el("nav-game").addEventListener("click", () => selectWorkspace("game"));
el("nav-studio").addEventListener("click", () => selectWorkspace("studio"));
el("nav-settings").addEventListener("click", () => selectWorkspace("settings"));

// 本机来源授权不等于游戏席位；只在本人点击时加载，已批准自动连接复用本实例。
let agentConnection = null;
let agentLoading = null;
let agentUiEpoch = 0;
let agentLoadError = "";
// 本机单槽不带桌面身份；只有本页肯定激活可建立关联。控制身份仅留在内存。
let agentSeatBinding = null;
// A departure owns only this page's seat. It never revokes an Origin or another grant.
let seatDeparture = null;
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
  return modelSeatAvailable(state.view) && me.seat_id === state.seatId
    && me.public_scope_reconfirm_reason == null && me.ai?.mode === "ON" && !state.disconnected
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
  const ready = !seatDeparture && associated && raw.approved === true && !raw.busy && raw.seat === "active" && raw.driverReady === true;
  const occupied = raw.seatSlotOccupied === true || raw.canRevokeSeat === true || ownState || raw.seat === "in_use";
  return { ...raw,
    seat: associated ? raw.seat : occupied ? "in_use" : raw.seat,
    seatSlotOccupied: occupied,
    canRevokeSeat: associated && raw.canRevokeSeat === true,
    driverReady: ready,
    aiReady: ready && raw.aiReady === true,
    seatProfileRevision: ready ? raw.seatProfileRevision ?? null : null,
    privateTest: raw.privateTest?.scope === "seat" && !ready ? null : raw.privateTest,
  };
}
function renderAgentConnection(view) {
  // 槽位已消失/换主或本机授权结束时丢弃旧证明；单独status永不创建关联。
  if (agentSeatBinding && (!view.busy && (["inactive", "in_use"].includes(view.seat)
    || view.canDisconnect === false || (view.approved === true && ["active", "material_accepted_waiting_driver"].includes(view.seat)
      && (view.seatProfileRevision ?? null) !== agentSeatBinding.profileRevision)))) agentSeatBinding = null;
  view = agentUiView(view);
  renderStudioVersions(view);
  if (state.view !== null) renderModelConnection(state.view);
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
  const deviceAiReady = deviceDriverReady && view.deviceAiReady === true;
  const count = Number(reachable) + Number(approved) + Number(deviceDriverReady) + Number(deviceAiReady);
  el("agent-status-chip").textContent = deviceAiReady ? "设备 AI 私测通过"
    : deviceDriverReady ? "设备 Codex 已连接" : states[view.state] ?? "未连接";
  el("agent-wizard").setAttribute("aria-busy", String(view.busy));
  el("agent-progress").value = count;
  el("agent-progress-label").textContent = `${count} / 4`;
  el("agent-progress").textContent = `${count} / 4`;
  for (const [id, passed, number, pending, complete] of [
    ["agent-step-local", reachable, "1", "等待检查", "检查通过"],
    ["agent-step-origin", approved, "2", "首次需要本机确认", "已批准此网页"],
    ["agent-step-driver", deviceDriverReady, "3", "等待设备连接", "设备 Codex 已连接"],
    ["agent-step-ai", deviceAiReady, "4", "等待测试", "设备 AI 私测通过"],
  ]) {
    const row = el(id);
    row.dataset.state = passed ? "pass" : "pending";
    row.querySelector("span").textContent = passed ? "✓" : number;
    row.querySelector("small").textContent = passed ? complete : pending;
  }
  const controlBusy = view.busy || modelBindingBusy;
  el("agent-connect").disabled = controlBusy;
  el("agent-check").disabled = controlBusy;
  el("agent-disconnect").disabled = controlBusy || !view.canDisconnect;
  el("agent-test-ai").disabled = controlBusy || (!deviceDriverReady && !driverReady);
  el("agent-seat-status").textContent = `本席状态（不计入设备进度）：${aiReady ? "本席私测通过"
    : driverReady ? "本席 Codex 已接入" : seatReady ? "本席材料已通过，等待驱动"
      : approved && view.seat === "in_use" ? "本机槽位未与当前桌面关联；如为刷新前的本席，可使用下方恢复入口" : "尚未接入本席"}。`;
  el("agent-cancel").hidden = !controlBusy && view.approvalUrl === null;
  el("agent-approval").hidden = view.approvalUrl === null;
  if (view.approvalUrl) el("agent-approval-link").href = view.approvalUrl;
  else el("agent-approval-link").removeAttribute("href");
  el("agent-wait").disabled = view.busy;
  el("agent-error").textContent = view.error;
  el("agent-error").hidden = view.error === "";
  el("agent-checked-at").textContent = view.checkedAt === null ? ""
    : `上次检查：${new Date(view.checkedAt).toLocaleTimeString()}。已授权页面约每20秒自动检查；超过30秒未确认不沿用绿色，不代表模型实战通过。`;
  el("agent-feedback").textContent = {
    not_loaded: "点击检查连接，确认本机助手是否可达。此检查不会调用模型。",
    loading: "正在加载连接组件……可以停止等待，不影响牌桌操作。",
    idle: "点击检查连接，确认本机助手是否可达。此检查不会调用模型。",
    checking: "正在检查本机助手和已有网页授权……",
    connecting: "正在批准来源并准备设备 Codex 连接，不调用模型……",
    authorizing: "正在恢复网页授权，只配对和检查状态，不准备或替换模型任务……",
    resuming: "正在核验并转交原本席控制，不重启或重新测试模型……",
    available: "本机助手可达。点击连接我的 Codex，批准此网页并准备设备连接。",
    approval_required: "请打开下方本机确认页。只打开页面不会自动批准。",
    waiting: "正在等待你的本机批准。你可以继续查看牌桌，或停止等待。",
    authorized: deviceDriverReady
      ? "设备 Codex 已连接，未建房也可测试一次 AI 响应；测试会消耗宿主额度。"
      : view.hostState === "in_use" ? "网页已批准，设备 Codex 正由其他连接使用。"
        : view.deviceConnection ? "网页已批准，请点击连接我的 Codex 准备设备宿主。"
          : "网页已批准。当前本机助手未提供设备连接能力；本席接入可使用下方高级连接。",
    testing: "正在进行私有 AI 测试……这次响应会消耗宿主额度。",
    stale: "上次检查已超过30秒，请重新检查。当前不会自动调用模型或轮询本机助手。",
    disconnecting: "正在撤销这个网页的本机授权……",
    disconnected: "本机助手已撤销这个网页的授权。手动牌桌连接和历史公开消息保持原状。",
    error: "连接准备未完成。可重试本机检查，或使用高级手动连接。",
  }[view.state] ?? "请检查连接。";
  if (view.privateTest && (deviceAiReady || aiReady)) {
    const result = view.privateTest;
    const runtime = result.runtime;
    el("agent-feedback").textContent = `${result.scope === "device" ? "设备" : "本席"}私有 AI：${result.text}`
      + `（仅本人设置可见；${runtime.host} / ${runtime.model_provider} / ${runtime.model} / ${runtime.reasoning_effort}；`
      + `${result.response_elapsed_ms} 毫秒；已消耗宿主额度，不等于实战验收）`;
  }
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
        local = new AgentConnection({ autoRefresh: true, onChange: (view) => {
          if (agentConnection === local) renderAgentConnection(view);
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
async function runAgentAction(action) {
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
      if (action === "disconnect") { cancelAutomaticSeat(); agentSeatBinding = null; }
      await connection[action]();
      if (action !== "disconnect") void maybeAutoConnectSeat();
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
el("agent-connect").addEventListener("click", () => { void runAgentAction("connect"); });
el("agent-check").addEventListener("click", () => { void runAgentAction("check"); });
el("agent-disconnect").addEventListener("click", () => { void runAgentAction("disconnect"); });
el("agent-test-ai").addEventListener("click", () => { void runAgentAction("testAiResponse"); });
el("agent-cancel").addEventListener("click", () => {
  cancelAutomaticSeat();
  agentUiEpoch += 1;
  agentSeatBinding = null;
  if (agentConnection) {
    agentConnection.cancel("已停止等待；本机已批准的来源授权不会因此撤销。");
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
  agentUiEpoch += 1;
  agentSeatBinding = null;
  agentLoading?.cancel();
  agentLoading = null;
  agentLoadError = "";
  agentConnection?.close();
  agentConnection = null;
  state.savedProfile = null;
  state.profileLoaded = false;
  renderAgentConnection(agentUiView());
});

function render(view) {
  renderWorkspace();
  renderScopeGate(view);
  renderRoom(view);
  renderBoard(view);
  renderSeats(view);
  renderActions(view);
  renderSeatControls(view);
  renderModelConnection(view);
  renderModelWake();
  renderTimeline(view);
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

el("scope-accept").addEventListener("click", async () => {
  clearError(el("scope-error"));
  // 连点的第一道防线在客户端：入口键保证重放安全，但没必要真发两次。
  if (entryInFlight) return;
  entryInFlight = true;
  try {
    const pending = state.pendingEntry;
    if (pending !== null) {
      const route = pending.kind === "create" ? "/api/room/create" : "/api/room/join";
      const result = await post(route, { ...pending.body, entry_key: pending.key });
      // POST 成功了，座位在了。这时才清 pendingEntry：之后再点这个按钮走的是
      // 「只补确认」那条路，而「先不加入」也该真的去 seat.leave 了。
      state.pendingEntry = null;
      enterTable(result);
    }
    await act("room.confirm_public_scope", { acknowledged: true });
    await refresh();
  } catch (error) {
    showError(el("scope-error"), error);
  } finally {
    entryInFlight = false;
  }
});

// 回到入口。离桌、拒绝确认、以及座位被权威释放都走这一条：这三种情况的共同点是
// 本机会话已经没有对应的座位了，继续留在牌桌画面上只会显示一份不再更新的旧快照。
function returnToEntry(message) {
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
  state.disconnected = false;
  // 待落座的意图跟着一起清。留着的话下次回到入口时 renderScopeGate 会把对话框顶起来，
  // 而它对应的那次意图早就作废了。
  state.pendingEntry = null;
  modelBindingRequest = null;
  modelBindingResidual = null;
  el("model-consent").checked = false;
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
  renderAgentConnection(agentRawView());
  setConnState("idle", "未连接");
  if (typeof message === "string" && message !== "") {
    const node = el("entry-error");
    node.textContent = message;
    node.hidden = false;
  }
}

el("scope-decline").addEventListener("click", async () => {
  if (seatDeparture) return;
  // 还没建东西的那条路径：没有座位可离，收起对话框就完了。这正是重排顺序想要的结果——
  // 拒绝确认的人不会在公开时间线上留下任何痕迹，因为他从来没绑定过。
  if (state.pendingEntry !== null) {
    state.pendingEntry = null;
    el("scope-gate").hidden = true;
    clearError(el("scope-error"));
    return;
  }
  // 已经落座但没确认（刷新恢复回来的那条路径）。这时才需要离桌：留在桌上不确认会占着
  // 一个座位，而规则 1 要求确认在进桌之前。
  await leaveCurrentSeat();
});

function renderRoom(view) {
  const room = view.room;
  el("room-id").textContent = typeof room?.room_id === "string"
    ? `#${room.room_id.replace(/^room-/, "").slice(0, 8)}` : "—";
  el("hand-index").textContent = String(room?.hand_index ?? 0);

  // 开局判定的 reason 整个照抄权威，页面只负责把那个词翻成人话。自己拼一句
  // "还差一个人"会在开局规则变化时说错话，而玩家看到的解释必须和权威的判定一致。
  el("start-reason").textContent = describeStart(room?.start_decision ?? null, room);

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
  awaiting_ready: "等待其他人准备",
  ready_withdrawn: "有人撤回了准备",
  insufficient_participants: "在座人数不足",
  inter_hand_display: "结算展示中",
  ready_countdown: "准备完成，即将开始",
  ready_countdown_elapsed: "即将开始",
  auto_next_hand: "下一手即将开始",
};

function describeStart(decision, room) {
  if (decision === null) return room?.hand_active === true ? "进行中" : "等待";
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
  const rank = code.slice(0, -1);
  const suit = code.slice(-1).toLowerCase();
  li.dataset.suit = suit;
  const glyph = { s: "♠", h: "♥", d: "♦", c: "♣" }[suit] ?? suit;
  li.textContent = `${rank}${glyph}`;
  li.setAttribute("aria-label", `${rank} ${{ s: "黑桃", h: "红桃", d: "方块", c: "梅花" }[suit] ?? suit}`);
  return li;
}

function renderBoard(view) {
  const board = el("board");
  board.replaceChildren(...(view.hand?.board ?? []).map(cardNode));
  el("pot-total").textContent = String(view.hand?.pot_total ?? 0);
  const streetNames = {
    preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌", complete: "已结算",
  };
  const street = view.hand?.street ?? null;
  el("street").textContent = street === null ? "—" : (streetNames[street] ?? street);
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
function seatNode(seat, view, position) {
  const li = document.createElement("li");
  li.className = "seat";
  li.dataset.seatId = seat.seat_id;
  li.dataset.position = position;
  li.dataset.viewer = String(seat.is_viewer);
  li.dataset.actor = String(seat.is_actor);
  li.dataset.folded = String(seat.hand_status === "folded");
  li.dataset.hiddenSeat = String(seat.locally_hidden.seat);

  const head = document.createElement("div");
  head.className = "seat-head";
  const avatar = document.createElement("span");
  avatar.className = "seat-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = seat.locally_hidden.seat ? "·" : String(seat.player_id ?? "?").slice(0, 1).toUpperCase();
  head.append(avatar);
  const name = document.createElement("span");
  name.className = "seat-name";
  // 整席被本地隐藏时连名字一起隐去，但保留"第 N 席"，否则座位会变成一个无法指认的空块。
  name.textContent = seat.locally_hidden.seat ? "（此席已隐藏）" : seat.player_id;
  head.append(name);

  const index = document.createElement("span");
  index.className = "seat-index";
  index.textContent = `第 ${seat.seat_index + 1} 席`;
  head.append(index);

  if (seat.is_viewer) head.append(tag("你", "you"));
  if (seat.is_dealer) head.append(tag("D", "dealer"));
  if (seat.is_small_blind) head.append(tag("小盲", "sb"));
  if (seat.is_big_blind) head.append(tag("大盲", "bb"));
  if (seat.is_actor) head.append(tag("行动中", "actor"));
  if (seat.all_in) head.append(tag("全下", "allin"));
  if (seat.hand_status === "folded") head.append(tag("已弃牌", "sitout"));
  // 掉线、暂离、离桌三种状态各自成标，不合并成一个"不可用"：它们的后果不同，
  // 掉线会在 120 秒后被释放，暂离是本手后自愿离席。
  if (!seat.connected) head.append(tag("掉线", "offline"));
  if (seat.sit_out_after_hand) head.append(tag("本手后暂离", "sitout"));
  if (seat.leave_requested) head.append(tag("离桌中", "leaving"));
  li.append(head);

  if (typeof seat.retention_remaining_ms === "number") {
    const retention = document.createElement("p");
    retention.className = "retention";
    retention.textContent = `保留 ${Math.ceil(seat.retention_remaining_ms / 1000)} 秒，之后释放座位`;
    li.append(retention);
  }

  const chips = document.createElement("div");
  chips.className = "seat-chips";
  chips.append(labeled("筹码", seat.stack), labeled("本手投入", seat.committed_this_hand));
  // 账本值只在与手内余额不同时才显示，否则手间会出现两个一样的数。
  if (seat.ledger_stack !== seat.stack) {
    chips.append(labeled("本手开始时", seat.ledger_stack));
  }
  li.append(chips);

  const hole = document.createElement("ul");
  hole.className = "seat-hole";
  hole.setAttribute("aria-label", seat.is_viewer ? "你的底牌" : `${seat.player_id} 的底牌`);
  if (Array.isArray(seat.hole_cards)) {
    hole.replaceChildren(...seat.hole_cards.map(cardNode));
  } else if (seat.in_hand) {
    // 别人的底牌画成两张暗牌。不画会让"他还在这手牌里"这件事从画面上消失。
    hole.replaceChildren(cardNode(null), cardNode(null));
  }
  li.append(hole);

  li.append(aiRow(seat));
  // 气泡紧跟在 AI 那一行之后、隐藏开关之前：玩家、他的 AI、他们刚说的话，
  // 三者在同一张卡片里自上而下相邻。
  li.append(seatSpeech(seat));
  li.append(hideRow(seat));
  return li;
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

// AI 那一行。状态词直接来自权威（IDLE / THINKING / DEGRADED / OFFLINE / OFF），
// 页面不合成第三个词——"AI 好像卡住了"这种猜测会让玩家以为是自己的网络问题。
const AI_STATUS = {
  IDLE: "空闲",
  THINKING: "思考中",
  DEGRADED: "降级",
  OFFLINE: "离线",
  OFF: "已关闭",
};

function aiRow(seat) {
  const row = document.createElement("div");
  row.className = "seat-ai-row";
  const avatar = document.createElement("span");
  avatar.className = "ai-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = "✦";
  row.append(avatar);
  // 文字徽标而不是色块。只靠颜色区分玩家与 AI，对色盲用户等于没有区分。
  const badge = document.createElement("span");
  badge.className = "ai-badge";
  badge.textContent = "AI";
  row.append(badge);

  const label = document.createElement("span");
  if (seat.locally_hidden.ai || seat.locally_hidden.seat) {
    label.className = "hidden-note";
    label.textContent = "这个 AI 已在你这一侧隐藏";
  } else if (seat.ai.mode === "OFF") {
    label.textContent = "玩家已关闭座位 AI";
  } else {
    const status = AI_STATUS[seat.ai.status] ?? seat.ai.status ?? "—";
    label.textContent = seat.ai.active ? "思考中…" : status;
    if (typeof seat.ai.hand_quota_remaining === "number") {
      label.textContent += `　本手余 ${seat.ai.hand_quota_remaining} 次发言`;
    }
  }
  row.append(label);

  if (seat.ai.active) row.append(tag("THINKING", "thinking"));
  else if (seat.ai.status === "DEGRADED") row.append(tag("DEGRADED", "degraded"));
  else if (seat.ai.status === "OFFLINE") row.append(tag("OFFLINE", "offline"));
  else if (seat.ai.mode === "OFF") row.append(tag("OFF", "off"));
  return row;
}

// 座位旁的聊天气泡。
//
// 这一块与底部的公开时间线是两个不同的东西，不能互相冒充：
//   - 座位旁：归属。这句话是这张卡片上这个真人（或他的 AI）说的，看一眼就知道是谁。
//     只留最近几条、约 10 秒后退出，因为它占的是牌面旁边的位置。
//   - 时间线：历史。全部发言、永不退出、可以往上翻。
//
// 归属靠 DOM 结构而不是靠气泡里那行名字：气泡挂在 li.seat 内部，所以「谁说的」这件事
// 在 DOM 上是父子关系，不依赖读文本。名字仍然写在气泡里——结构、文字、样式三条通道
// 冗余，缺一条时另两条还在（component-guidelines 那条「至少三条互相冗余的通道」）。
function seatSpeech(seat) {
  const wrap = document.createElement("ol");
  wrap.className = "seat-speech";
  wrap.setAttribute("aria-label", `${seat.player_id} 座位旁的最近发言`);
  // 整席被本地隐藏时连气泡一起收起：那一席在这个查看者眼里是收起状态，
  // 留着气泡就等于隐藏只藏了名字。
  const list = seat.locally_hidden.seat ? [] : (seat.recent_speech ?? []);
  wrap.dataset.count = String(list.length);
  wrap.replaceChildren(...list.map((entry) => seatBubbleNode(entry, seat)));
  // 空列表也保留节点。有无气泡都是同一个容器，几何断言不必区分两种 DOM 形状。
  return wrap;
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
  who.className = "seat-bubble-who";
  // AI 说话时写「<玩家> 的 AI」而不只是玩家名：否则同一张卡片上两条气泡的署名一模一样。
  who.textContent = entry.speaker_type === "SEAT_AI"
    ? entry.ai_identity ? `${entry.ai_identity.avatar} ${entry.ai_identity.name}` : `${entry.player_id ?? seat.player_id} 的 AI`
    : (entry.player_id ?? "—");
  li.append(who);

  if (entry.speaker_type === "SEAT_AI") {
    const badge = document.createElement("span");
    badge.className = "ai-badge";
    badge.textContent = "AI";
    li.append(badge);
  }

  if (entry.late === true) {
    const street = { preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌" };
    const basis = street[entry.based_on_street] ?? entry.based_on_street;
    li.append(tag(basis ? `延迟 · 基于${basis}` : "延迟", "late"));
  }

  const note = document.createElement("span");
  note.className = "hidden-note";
  note.textContent = entry.speaker_type === "SEAT_AI"
    ? "（这条 AI 发言已被你隐藏）"
    : "（这条发言已被你隐藏）";
  li.append(note);

  const text = document.createElement("p");
  text.className = "seat-bubble-text";
  // textContent 而不是 innerHTML。这是别人输入的文本。
  text.textContent = entry.text;
  li.append(text);
  return li;
}

// 本地隐藏的三个开关。规则 7：只影响这一个查看者的渲染，不改配额、不改权威时间线。
function hideRow(seat) {
  const row = document.createElement("div");
  row.className = "seat-hide-row";
  if (seat.is_viewer) {
    // 不给自己提供隐藏按钮。隐藏自己没有意义，而"隐藏整席"会把自己的底牌和行动
    // 按钮一起藏掉，那是一个只会误触的功能。
    return row;
  }
  row.append(
    hideButton("隐藏玩家", "取消隐藏玩家", "player", seat.player_id, seat.locally_hidden.player),
    hideButton("隐藏 AI", "取消隐藏 AI", "ai", seat.seat_id, seat.locally_hidden.ai),
    hideButton("隐藏整席", "取消隐藏整席", "seat", seat.seat_id, seat.locally_hidden.seat),
  );
  return row;
}

function hideButton(onText, offText, target, targetId, isHidden) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost tiny";
  button.textContent = isHidden ? offText : onText;
  button.setAttribute("aria-pressed", String(isHidden));
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await act("ai.hide_local", { target, target_id: targetId, hidden: !isHidden });
      await refresh();
    } catch (error) {
      showError(el("global-error"), error);
    } finally {
      button.disabled = false;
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

function renderSeats(view) {
  el("table-main").dataset.seatCount = String(view.seats.length);
  const list = el("seats");
  const layout = visualSeatLayout(view.seats);
  list.dataset.seatCount = String(layout.length);
  list.replaceChildren(...layout.map(({ seat, position }) => seatNode(seat, view, position)));
}

// ---- 行动 ----
//
// 按钮完全由 legal_actions 生成。页面不判断"我能不能过牌"——那要复制一遍下注轮的
// 状态机，而复制出来的那一份会和权威分叉。权威没给的动作就没有按钮。

const ACTION_LABELS = {
  fold: "弃牌",
  check: "过牌",
  call: "跟注",
  bet: "下注",
  raise: "加注",
  all_in: "全下",
};

function renderActions(view) {
  const panel = view.action_panel;
  const row = el("action-buttons");
  const raiseRow = el("raise-row");

  if (!panel.is_actor || panel.legal_actions.length === 0) {
    row.replaceChildren();
    raiseRow.hidden = true;
    el("action-deadline").textContent = panel.is_actor ? "" : "";
    return;
  }

  const nodes = [];
  let sizing = null;
  for (const action of panel.legal_actions) {
    if (action.type === "bet" || action.type === "raise") {
      // 需要金额的动作不做成一键按钮：一键会替玩家选一个数，而选错数在无限注里
      // 就是选错了整手牌。点开尺寸输入框，由玩家自己填。
      sizing = action;
      const open = document.createElement("button");
      open.type = "button";
      open.className = "ghost";
      open.textContent = ACTION_LABELS[action.type] ?? action.type;
      // 和其余动作按钮一样标出动作名。少了这个，"下注"和"加注"在 DOM 里就只能靠
      // 中文标签指认，而标签是给人看的、会改。
      open.dataset.action = action.type;
      open.addEventListener("click", () => openSizing(action, panel));
      nodes.push(open);
      continue;
    }
    nodes.push(simpleActionButton(action, panel));
  }
  row.replaceChildren(...nodes);
  if (sizing === null) raiseRow.hidden = true;

  const deadline = panel.action_deadline_at;
  el("action-deadline").textContent = typeof deadline === "number"
    ? `该你行动。权威给的截止时刻：${new Date(deadline).toLocaleTimeString("zh-CN")}`
    : "该你行动。";
}

function simpleActionButton(action, panel) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = action.type === "fold" ? "ghost" : "primary";
  const label = ACTION_LABELS[action.type] ?? action.type;
  // 跟注与全下把金额写在按钮上。玩家点之前必须知道这一下要付多少。
  const amount = typeof action.amount === "number" ? action.amount : null;
  const to = typeof action.to === "number" ? action.to : null;
  button.textContent = amount !== null ? `${label} ${amount}`
    : to !== null ? `${label} 到 ${to}` : label;
  button.dataset.action = action.type;
  button.addEventListener("click", () => submitAction(action.type, to, panel, button));
  return button;
}

function openSizing(action, panel) {
  const raiseRow = el("raise-row");
  const input = el("raise-amount");
  const minTo = typeof action.min_to === "number" ? action.min_to : null;
  const maxTo = typeof action.max_to === "number" ? action.max_to : null;
  raiseRow.hidden = false;
  raiseRow.dataset.action = action.type;
  if (minTo !== null) input.min = String(minTo);
  if (maxTo !== null) input.max = String(maxTo);
  input.value = minTo === null ? "" : String(minTo);
  el("raise-bounds").textContent = minTo !== null && maxTo !== null
    ? `${minTo} — ${maxTo}`
    : "";
  input.focus();
}

el("raise-submit").addEventListener("click", () => {
  const panel = state.view?.action_panel ?? null;
  if (panel === null) return;
  const type = el("raise-row").dataset.action ?? "raise";
  const to = Number.parseInt(el("raise-amount").value, 10);
  if (!Number.isFinite(to)) return;
  submitAction(type, to, panel, el("raise-submit"));
});

// F2：提交必须带 hand_id 与 expected_revision，并且带一个幂等键。三者都来自权威投影。
// 幂等键把"网络重发"和"玩家真的又点了一次"区分开——没有它，一次重发就是一次重复下注。
async function submitAction(type, to, panel, button) {
  button.disabled = true;
  try {
    const params = {
      hand_id: panel.hand_id,
      expected_revision: panel.expected_revision,
      action: type,
      idempotency_key: `${panel.hand_id}:${panel.expected_revision}:${type}:${to ?? ""}`,
    };
    // 命令面收的是 amount，而它的语义是"下注/加注后的目标总额"，不是增量——
    // holdem.cjs 的 requireLegalAction 拿它直接对 min_to / max_to 比。所以
    // legal_actions 里的 min_to/max_to 与这里的 amount 是同一个尺度。
    if (typeof to === "number") params.amount = to;
    await act("hand.act", params);
    el("raise-row").hidden = true;
    clearError(el("global-error"));
    await refresh();
  } catch (error) {
    showError(el("global-error"), error);
    // 版本过期说明别人先动了。刷新一次就能拿到新的 expected_revision。
    if (error.code === "stale_revision") await refresh();
  } finally {
    button.disabled = false;
  }
}

// ---- 座位控制 ----

// 本人授权后的 token 只存活在提交函数局部，不进入状态对象、DOM、URL 或 storage。
let modelBindingBusy = false;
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
  el("modelWakeConsent").disabled = !view.editable;
  el("modelWakeStart").disabled = !view.can_start;
  el("modelWakeStop").disabled = !view.can_stop;
  el("modelWakeRetry").disabled = !view.can_retry;
  el("modelWakeRetry").hidden = !["start_unknown", "stop_unknown"].includes(view.ui_state);
  el("modelWakeRetry").textContent = view.retry_text;
  el("modelWakeLimits").textContent = view.limits === null ? "通知能力或限制未知，已禁用开启。"
    : `本服务实际上限：${view.limits.max_notifications} 次、${view.limits.max_duration_ms / 1000} 秒。次数是上限，不保证 AI 回复。`;
  for (const [id, value] of [["modelWakeStatus", view.status_text], ["modelWakeCounts", view.counts_text],
    ["modelWakeTiming", view.timing_text], ["modelWakeCleanup", view.cleanup_text], ["modelWakeValidation", view.validation],
    ["modelWakeError", view.error]]) el(id).textContent = value;
  el("modelWakeError").hidden = view.error === "";
}

for (const [id, name] of [["modelWakeTaskId", "threadId"], ["modelWakeMaxNotifications", "maxNotifications"],
  ["modelWakeDurationSeconds", "durationSeconds"]]) {
  el(id).addEventListener("input", () => wakeControls?.setField(name, el(id).value));
}
el("modelWakeConsent").addEventListener("change", () => wakeControls?.setConsent(el("modelWakeConsent").checked));
el("modelWakeForm").addEventListener("submit", (event) => { event.preventDefault(); void wakeControls?.start(); });
el("modelWakeRetry").addEventListener("click", () => { void wakeControls?.retry(); });
el("modelWakeStop").addEventListener("click", () => { void wakeControls?.stop(); });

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
  const bound = ["awaiting_host", "host_seen"].includes(connection?.state);
  const connected = available && bound && !state.disconnected && agent.driverReady === true;
  const localOccupied = agent.canRevokeSeat === true;
  const cannotBind = !!seatDeparture || !available || modelBindingBusy || state.studioBusy || agent.busy
    || agent.seatSlotOccupied || bound || residual || !el("model-consent").checked;
  el("model-consent").disabled = !available || modelBindingBusy;
  el("model-connect-seat").disabled = cannotBind || agent.approved !== true || agent.deviceDriverReady !== true;
  el("model-bind-download").disabled = cannotBind;
  el("model-unbind").disabled = !available || (!bound && !localOccupied && !residual) || modelBindingBusy || state.studioBusy;
  const canOfferRecovery = available && bound && !localOccupied;
  el("model-recover-seat").hidden = !canOfferRecovery;
  el("model-recovery-help").hidden = !canOfferRecovery;
  el("model-recover-seat").disabled = !canOfferRecovery || !!seatDeparture || modelBindingBusy
    || state.studioBusy || agent.busy || agentRawView().seatSlotOccupied === true;
  el("model-connection-help").textContent = connected
    ? "本席 AI 已接入当前 Codex 游戏任务；游戏回复消耗宿主额度。需要断开时，可撤销本席 AI 连接。"
    : connection?.state === "host_seen"
      ? "协调器收到过本席宿主请求，不代表持续在线或无点击主动唤醒。宿主停止后可能需要你发消息或点击继续。"
      : agent.approved !== true || agent.deviceDriverReady !== true
        ? "普通接入需要本机来源已批准、Codex 设备连接已就绪；不要求先私测。手动文件接入请展开高级选项。"
        : "设备已就绪。本人同意后可接入本席，不需要另填模型 API，也不会自动私测。";
  if (agent.autoSeatBinding === true && !connected) {
    const phase = automaticSeatPhase();
    el("model-connection-help").textContent = phase === "running"
      ? "正在按设备批准自动接入本席；无需再次勾选，也不会下载文件或私测。"
      : ["cancelled", "stopped"].includes(phase)
        ? "本次自动接入已停止，不会自动重试。需要时可检查状态、先撤销残留，再明确手动接入。"
        : "已允许自动接入：确认房间公开范围且本席 AI 开启后，会读取已保存档案并接入；游戏回复消耗宿主额度。";
  }
}

el("model-consent").addEventListener("change", () => {
  if (state.view !== null) renderModelConnection(state.view);
});

el("model-bind-form").addEventListener("submit", (event) => {
  event.preventDefault();
  cancelAutomaticSeat();
  return bindModelSeat({ manualDownload: event.submitter?.id === "model-bind-download" });
});

el("model-recover-seat").addEventListener("click", () => { void recoverModelSeat(); });

async function recoverModelSeat() {
  if (seatDeparture || modelBindingBusy || state.studioBusy || agentUiView().busy
    || agentUiView().canRevokeSeat || agentRawView().seatSlotOccupied === true || !modelSeatAvailable(state.view)) return;
  const bindingId = state.view.model_connection.binding_id;
  if (!["awaiting_host", "host_seen"].includes(state.view.model_connection.state) || typeof bindingId !== "string") return;
  if (!window.confirm("将原本席 AI 的控制转交给本窗口？旧窗口将失去本席控制。保留原任务和人格，不重启、不重新测试；原 AI 仍按牌局事件使用宿主额度。")) return;
  cancelAutomaticSeat();
  const session = state.sessionToken, seat = state.seatId, agentEpoch = agentUiEpoch;
  const wakeTicket = pauseWakeControls("正在恢复原本席 AI 控制");
  const generation = state.viewGeneration;
  let local = agentConnection, completeBinding;
  const sameOwner = () => session === state.sessionToken && seat === state.seatId
    && agentEpoch === agentUiEpoch && local === agentConnection;
  const isCurrent = () => !seatDeparture && sameOwner() && generation === state.viewGeneration
    && modelSeatAvailable(state.view) && state.view.model_connection.binding_id === bindingId;
  setModelBindingBusy(true);
  modelBindingCompletion = new Promise((resolve) => { completeBinding = resolve; });
  clearError(el("model-connection-error"));
  el("model-connection-feedback").textContent = "正在确认网页授权并核验原本席连接；不重建模型任务。";
  try {
    local = local ?? await loadAgentConnection();
    if (!isCurrent()) return;
    await local.authorize(); // Pair/status only. Never prepare or replace a host.
    if (!isCurrent()) return;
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
    if (!isCurrent()) return;
    if (result.binding?.binding_id !== bindingId || result.connection?.table_origin !== window.location.origin) {
      throw new Error("model_recovery_failed");
    }
    modelActivationPending = true;
    await local.resumeSeat(result.connection);
    const leavingOwner = sameOwner() && seatDeparture?.session === session && seatDeparture?.seat === seat
      && seatDeparture?.agent === local && seatDeparture?.epoch === agentEpoch && seatDeparture?.generation === generation;
    if (!isCurrent() && !leavingOwner) return;
    const resumed = local.snapshot();
    if (!resumed.approved || resumed.busy || !resumed.canRevokeSeat
      || !["active", "material_accepted_waiting_driver"].includes(resumed.seat)) throw new Error("model_recovery_failed");
    agentSeatBinding = { agent: local, session, seat, epoch: agentEpoch, profileRevision: resumed.seatProfileRevision ?? null };
    if (leavingOwner) return;
    renderAgentConnection(resumed);
    el("model-connection-feedback").textContent = resumed.driverReady
      ? "本席 AI 控制已恢复，保留原任务和人格；旧窗口不再控制本席。没有重新测试模型。"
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
  if (seatDeparture || modelBindingBusy || state.studioBusy || agentUiView().busy || state.sessionToken === null
    || (automatic ? !autoSeatEligible() : !el("model-consent").checked)) return;
  const local = agentConnection;
  const session = state.sessionToken;
  const seat = state.seatId;
  const wakeTicket = pauseWakeControls("正在换发本席 AI 连接");
  const generation = state.viewGeneration, agentEpoch = agentUiEpoch;
  let pageProfile = state.savedProfile;
  let savedProfile = manualDownload ? null : pageProfile;
  const sameOwner = () => session === state.sessionToken && seat === state.seatId
    && agentEpoch === agentUiEpoch && local === agentConnection;
  const isCurrent = () => !seatDeparture && session === state.sessionToken && seat === state.seatId
    && generation === state.viewGeneration && agentEpoch === agentUiEpoch
    && (manualDownload || (pageProfile === state.savedProfile && local === agentConnection))
    && (!automatic || (automaticSeatAttempt === automatic && automatic.phase === "running"
      && modelSeatAvailable(state.view) && !state.disconnected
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
    const deviceReady = () => local !== null && local.snapshot().approved === true && local.snapshot().deviceDriverReady === true;
    if (!manualDownload && !deviceReady()) throw new Error("model_device_not_ready");
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      throw new Error("secure_random_unavailable");
    }
    if (!manualDownload) {
      // Manual and automatic seat entry share the current saved profile.
      // A page cache is neither proof of an empty store nor the latest revision.
      savedProfile = await local.readProfile();
      if (!isCurrent()) return;
      // Reading the saved version must never overwrite unsaved editor content.
      state.savedProfile = pageProfile = savedProfile;
      state.profileLoaded = true;
      renderStudioVersions();
    }
    let profileBinding;
    if (!manualDownload) {
      const { configureProfileForSeat } = await import("/ai-studio.mjs");
      if (!isCurrent()) return;
      const me = state.view?.seats.find((item) => item.is_viewer);
      profileBinding = await configureProfileForSeat(savedProfile, {
        expectedRevision: me?.ai?.configuration?.revision ?? 0, seatId: seat,
        configure: (params) => act("ai.configure", params), isCurrent,
      });
      // The configuration is a new accepted revision: do not replay an older bind receipt.
      modelBindingRequest = `model-bind-${crypto.randomUUID()}`;
    } else modelBindingRequest ??= `model-bind-${crypto.randomUUID()}`;
    if (!isCurrent()) return;
    if (!manualDownload && !deviceReady()) throw new Error("model_device_not_ready");
    modelBindingResidual = { session, seat };
    const result = await post("/api/model/bind", {
      session_token: session,
      acknowledged: true,
      binding_request_id: modelBindingRequest,
    });
    if (!isCurrent()) return;
    const connection = result.connection;
    if (connection?.schema !== "tokengame.model-connection.v1"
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
      if ((!isCurrent() && !leavingOwner) || local !== agentConnection) return;
      const activated = local.snapshot();
      const acceptedForSeat = activated.approved === true && !activated.busy
        && ["active", "material_accepted_waiting_driver"].includes(activated.seat) && activated.canRevokeSeat === true
        && (activated.seatProfileRevision ?? null) === (profileBinding?.revision ?? null);
      if (acceptedForSeat) {
        agentSeatBinding = { agent: local, session, seat, epoch: agentEpoch,
          profileRevision: profileBinding?.revision ?? null };
        if (!leavingOwner) renderAgentConnection(activated);
      }
      if (leavingOwner) return;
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
    el("model-connection-feedback").textContent = !manualDownload
      ? `本席已接入本机 Codex 游戏任务。${profileBinding ? `采用已保存第 ${profileBinding.revision} 版；后续保存须撤销再连接才采用。` : "使用默认身份和6条/25秒上限，未创建档案。"}没有自动发起私测。`
      : "下载请求已发出。工作室档案未确认被本席采用，JSON/CLI 回退不附人格。请由真人运行 npm run connection:activate -- \"<下载文件绝对路径>\"；成功后无需重启 MCP。原下载文件不会自动删除，也不要粘贴其内容。";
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
    await post("/api/model/unbind", { session_token: session });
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
      : "本席 AI 连接已撤销，旧文件不能发起后续请求。若使用 CLI 回退，再由真人运行 npm run connection:clear 清本地活动槽位；已提交处理的请求可能仍完成。";
    resumeWakeControls(wakeTicket);
    await refresh();
  } catch (error) {
    if (session === state.sessionToken) showError(el("model-connection-error"), error);
  } finally {
    resumeWakeControls(wakeTicket);
    setModelBindingBusy(false);
  }
});

function renderSeatControls(view) {
  const me = view.seats.find((seat) => seat.is_viewer) ?? null;
  const readyBtn = el("ready-toggle");
  const refillBtn = el("refill-test-chips");
  const sitoutBtn = el("sitout-toggle");
  const aiBtn = el("ai-toggle");

  if (me === null) {
    for (const button of [readyBtn, refillBtn, sitoutBtn, aiBtn]) button.disabled = true;
    refillBtn.hidden = true;
    el("simulate-disconnect").disabled = true;
    el("simulate-reconnect").disabled = true;
    return;
  }

  const isReady = me.state === "READY";
  const isSatOut = me.state === "SIT_OUT";
  const canRefill = me.test_chip_refill_available === true;
  // 暂离之后回到牌桌走的就是这个按钮（setReady 会把 sit_out_after_hand 清掉），
  // 所以手内也不能禁用它——禁用等于把暂离变成不可逆。
  readyBtn.textContent = canRefill ? "请先补充测试筹码"
    : isSatOut ? "回到牌桌" : isReady ? "撤回准备" : "我准备好了";
  readyBtn.setAttribute("aria-pressed", String(isReady));
  readyBtn.disabled = me.leave_requested === true || canRefill;

  refillBtn.hidden = !canRefill;
  refillBtn.textContent = canRefill
    ? `补充至 ${me.test_chip_refill_amount ?? view.room?.starting_stack ?? "起始"} 测试筹码`
    : "补充测试筹码";
  refillBtn.disabled = !canRefill || me.leave_requested === true;

  // 暂离是单向命令：权威没有"取消暂离"这条路，回来只能靠 Ready。所以这里不做成
  // 开关——一个点了没反应的"取消"按钮比没有按钮更糟。
  sitoutBtn.textContent = me.sit_out_after_hand ? "已排定：本手后暂离"
    : isSatOut ? "已暂离" : "本手后暂离";
  sitoutBtn.disabled = me.sit_out_after_hand === true || isSatOut || me.leave_requested === true;

  aiBtn.textContent = me.ai.mode === "OFF" ? "打开我的座位 AI" : "关闭我的座位 AI";
  aiBtn.setAttribute("aria-pressed", String(me.ai.mode === "OFF"));

  el("reveal-btn").hidden = view.action_panel.can_reveal !== true;
  el("simulate-disconnect").hidden = state.disconnected;
  el("simulate-reconnect").hidden = !state.disconnected;
  el("simulate-disconnect").disabled = state.disconnected;
  el("simulate-reconnect").disabled = !state.disconnected;
}

function wireControl(id, handler) {
  el(id).addEventListener("click", async () => {
    const button = el(id);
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

wireControl("ready-toggle", () => {
  const me = state.view?.seats.find((seat) => seat.is_viewer) ?? null;
  return act("seat.ready", { ready: me?.state !== "READY" });
});

wireControl("refill-test-chips", () => act("seat.refill_test_chips", {}));

wireControl("sitout-toggle", () => act("seat.sit_out_after_hand", {}));

wireControl("ai-toggle", () => {
  const me = state.view?.seats.find((seat) => seat.is_viewer) ?? null;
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
  const departure = { session: state.sessionToken, seat: state.seatId, agent: agentConnection,
    epoch: agentUiEpoch, generation: state.viewGeneration };
  seatDeparture = departure;
  const current = () => departure.session === state.sessionToken && departure.seat === state.seatId;
  cancelAutomaticSeat();
  const wakeTicket = pauseWakeControls("正在收尾并离桌");
  el("leave-btn").disabled = true;
  const leaveLabel = el("leave-btn").textContent;
  el("leave-btn").textContent = "正在收尾并离桌…";
  el("scope-decline").disabled = true;
  stopPolling();
  let localFailure = false;
  try {
    // Only an already-sent local activation must settle (Agent HTTP is bounded).
    // A pending profile/table request must not hold the human hostage; its late
    // response is fenced before it can activate a local task.
    if (modelActivationPending) await modelBindingCompletion;
    if (!current()) return;
    try { await revokeOwnedLocalSeat(); } catch { localFailure = true; }
    localFailure ||= agentUiView().seatSlotOccupied === true;
    if (!current()) return;
    // Even failed local cleanup must not prevent the human releasing the seat.
    await act("seat.leave", {});
    if (!current()) return;
    returnToEntry(localFailure
      ? "你已离桌；本机 AI 清理未确认，暂不能自动接入下一席。请到设置显式断开本机来源，或关闭本机设备后重新检查。"
      : "你已离桌；本页没有待清理的 AI 槽位，设备连接设置保留。");
  } catch (error) {
    if (current()) {
      showError(el("global-error"), error);
      el("scope-error").textContent = "离桌尚未确认，请检查连接后重试；不会自动重启本席 AI。";
      el("scope-error").hidden = false;
    }
  } finally {
    if (seatDeparture === departure) seatDeparture = null;
    resumeWakeControls(wakeTicket);
    el("leave-btn").disabled = false;
    el("leave-btn").textContent = leaveLabel;
    el("scope-decline").disabled = false;
    if (current()) startPolling();
  }
}

el("leave-btn").addEventListener("click", async () => {
  if (seatDeparture || state.sessionToken === null) return;
  // 离桌是不可逆的（座位会被释放，凭据作废），所以要一次确认。
  if (!window.confirm("离桌后这个座位会被释放，筹码结算按当前状态处理。确定离桌？")) return;
  // 先停轮询，再发离桌。顺序要紧。
  //
  // 反过来写的话，await 期间 interval 还会触发一次 refresh，它带的凭据正是这次离桌要
  // 作废的那一份，到达服务端时已经无效——403，外加浏览器自己打的一条控制台错误。
  // 撞不撞上取决于点击落在 700 毫秒周期的哪个位置，所以它表现为偶发。
  //
  // 停在这里是安全的：离桌成功就 returnToEntry（本来也要停），失败则在下面恢复。
  await leaveCurrentSeat();
});

// 掉线与恢复。真实掉线是关掉标签页，但那样就没法在同一个页面里演示 120 秒保留窗，
// 所以给一个显式按钮：它调的是协调器真正的 disconnect/resume，不是画一个假状态。
el("simulate-disconnect").addEventListener("click", async () => {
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
  try {
    await post("/api/session/disconnect", {
      session_token: state.sessionToken,
      connection_id: state.connectionId,
    });
    state.disconnected = true;
    setConnState("offline", "已掉线（保留窗内可恢复）");
    el("simulate-disconnect").hidden = true;
    el("simulate-disconnect").disabled = true;
    el("simulate-reconnect").hidden = false;
    el("simulate-reconnect").disabled = false;
    if (state.view !== null) renderModelConnection(state.view);
  } catch (error) {
    // 没断成就把轮询接回去，理由同离桌那条：一张不再更新的牌桌看起来是正常的。
    showError(el("global-error"), error);
    startPolling();
  }
});

el("simulate-reconnect").addEventListener("click", async () => {
  try {
    const result = await post("/api/session/resume", { session_token: state.sessionToken });
    state.connectionId = result.connection_id ?? state.connectionId;
    state.disconnected = false;
    setConnState("connected", "已连接");
    el("simulate-reconnect").hidden = true;
    el("simulate-reconnect").disabled = true;
    el("simulate-disconnect").hidden = false;
    el("simulate-disconnect").disabled = false;
    if (state.view !== null) renderModelConnection(state.view);
    startPolling();
  } catch (error) {
    showError(el("global-error"), error);
  }
});

// 关标签页 / 切走时尽力发一次断线通知。
//
// 这是 best effort，不是断线判定的依据。三件事都可能让它到不了：进程被杀、断网、
// 浏览器直接丢弃 keepalive 请求。真正的判定是服务端的连接租约——不发 beacon 也会在
// 租约到期后掉线（test/connection-lease.test.cjs 里那条「不发 beacon 也会到期断线」
// 钉的就是这一点）。beacon 的唯一作用是把「关页面到判定掉线」从一个租约周期缩短到即时。
//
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

function bubbleNode(message, view) {
  const li = document.createElement("li");
  li.className = "bubble";
  li.dataset.speaker = message.speaker_type;
  li.dataset.hidden = String(message.hidden === true);
  li.dataset.late = String(message.late === true);

  const head = document.createElement("div");
  head.className = "bubble-head";

  const who = document.createElement("span");
  who.className = "bubble-who";
  who.textContent = message.speaker_type === "SEAT_AI" && message.ai_identity
    ? `${message.ai_identity.avatar} ${message.ai_identity.name}` : message.player_id ?? "—";
  head.append(who);

  const seatLabel = document.createElement("span");
  seatLabel.textContent = message.seat_index === null || message.seat_index === undefined
    ? "" : `第 ${message.seat_index + 1} 席`;
  head.append(seatLabel);

  // AI 发言必须带一个文字标记。规则 4 要求 AI 的公开发言可与玩家区分，而"可区分"
  // 不能只靠气泡颜色——截图、高对比度模式、色盲用户那里颜色都可能丢。
  if (message.speaker_type === "SEAT_AI") {
    const badge = document.createElement("span");
    badge.className = "ai-badge";
    badge.textContent = "AI";
    head.append(badge);
  }

  // 迟到标注也照抄权威给的 based_on_street，不自己拿当前街去比。
  if (message.late === true) {
    const street = { preflop: "翻牌前", flop: "翻牌", turn: "转牌", river: "河牌" };
    const basis = street[message.based_on_street] ?? message.based_on_street;
    head.append(tag(basis ? `延迟 · 基于${basis}` : "延迟", "late"));
  }

  li.append(head);

  const note = document.createElement("span");
  note.className = "hidden-note";
  note.textContent = message.speaker_type === "SEAT_AI"
    ? "（这条 AI 发言已被你隐藏）"
    : "（这条发言已被你隐藏）";
  li.append(note);

  const text = document.createElement("p");
  text.className = "bubble-text";
  // textContent 而不是 innerHTML。发言是别人输入的文本，拼进 HTML 就是一个注入口。
  text.textContent = message.text;
  li.append(text);
  return li;
}

function renderTimeline(view) {
  const list = el("timeline");
  // 只在原本已经贴底时才自动滚到底。玩家往上翻看历史时被拽回来会很烦。
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.replaceChildren(...view.messages.map((message) => bubbleNode(message, view)));
  if (atBottom || view.messages.length !== state.lastMessageCount) {
    list.scrollTop = list.scrollHeight;
  }
  state.lastMessageCount = view.messages.length;

  const max = view.action_panel.max_text_graphemes;
  const input = el("say-text");
  input.dataset.max = max === null ? "" : String(max);
  updateCounter();
}

function updateCounter() {
  const input = el("say-text");
  const max = Number.parseInt(input.dataset.max ?? "140", 10);
  const limit = Number.isFinite(max) ? max : 140;
  const used = graphemeLength(input.value);
  const counter = el("say-counter");
  counter.textContent = `${used}/${limit}`;
  counter.dataset.over = String(used > limit);
  el("say-submit").disabled = used === 0 || used > limit;
}

el("say-text").addEventListener("input", updateCounter);

el("say-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError(el("say-error"));
  const input = el("say-text");
  const text = input.value;
  if (graphemeLength(text) === 0) return;
  el("say-submit").disabled = true;
  try {
    await act("chat.say", {
      text,
      idempotency_key: `say-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    });
    input.value = "";
    updateCounter();
    await refresh();
  } catch (error) {
    showError(el("say-error"), error);
  } finally {
    el("say-submit").disabled = false;
  }
});

el("copy-invite").addEventListener("click", async () => {
  const code = el("invite-code").textContent ?? "";
  if (code === "" || el("invite-wrap").hidden) return;
  try {
    await navigator.clipboard.writeText(code);
    el("copy-invite").textContent = "已复制";
    setTimeout(() => { el("copy-invite").textContent = "复制"; }, 1500);
  } catch {
    // 剪贴板权限被拒是常见情况，不当错误报。邀请码本来就 user-select: all，可以手选。
    el("copy-invite").textContent = "请手动复制";
  }
});

initializeLocalPreferences();
renderWorkspace();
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
    scope_confirmation_open: el("scope-gate").hidden === false,
  },
  appearance: { ...state.appearance },
  ai_studio: {
    mode: state.aiStudio.mode,
    max_public_speeches_per_hand: state.aiStudio.maxSpeeches,
    max_wait_seconds: state.aiStudio.maxWaitSeconds,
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
  seats: state.view?.seats ?? [],
  messages: state.view?.messages ?? [],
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
    wakeControls = new WakeControls({ request: post, onChange: renderModelWake,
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

(async function resumeIfPossible() {
  if (state.sessionToken !== null) return;
  const token = recallSession();
  if (token === null) return;
  state.sessionToken = token;
  wakeControls?.setSession(token);
  try {
    const result = await post("/api/session/resume", { session_token: token });
    // 不传 connection_id，让协调器铸一个新的。理由在 table-web-host.cjs 的 postResume
    // 上：复用会让复制出来的标签页共用一条租约，关一个断两个。
    state.connectionId = result.connection_id ?? null;
    state.seatId = result.seat_id ?? null;
    renderWorkspace();
    renderInvite(result.invite_code);
    setConnState("connected", "已连接");
    startPolling();
  } catch {
    rememberSession(null);
    state.sessionToken = null;
    wakeControls?.setSession(null);
  }
})();
