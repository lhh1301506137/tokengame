// 设置页的本机控制面。构造和读取快照没有网络、存储或宿主副作用。
import { validateProfile, validateProfileContent, validateProfileBinding } from "./ai-studio.mjs";
import { readUsagePreference, validateSeatUsage, unsupportedPolicy, budgetIssue } from "./ai-usage.mjs";
const DEFAULT_ORIGIN = "http://127.0.0.1:7810";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET = /^[A-Za-z0-9_-]{43,128}$/;
const HTTP_MS = 5_000, BODY_BYTES = 8 * 1024, PAIR_MS = 120_000, FRESH_MS = 30_000;
const STATUS_REFRESH_MS = 20_000, SEAT_USAGE_REFRESH_MS = 3_000, SESSION_TEST_POLL_MS = 1_000;
const SEAT_EVENT_SETTLE_MS = 160, SEAT_EVENT_MIN_MS = 800;
// Private results may carry 4096 UTF-16 units plus bounded runtime metadata.
// Other control-plane responses retain the smaller 8 KiB envelope.
const AI_TEXT_CODE_UNITS = 4096, AI_TEST_BODY_BYTES = 32 * 1024;
// Transport envelopes include setup/cleanup, independently of the 25s model deadline.
const ACTIVATE_MS = 60_000 + 3_000 + 2_000 + HTTP_MS;
const AI_RESPONSE_MS = 25_000, CODEX_SESSION_TEST_RESPONSE_MS = 60_000;
const AI_TEST_MS = 60_000 + AI_RESPONSE_MS + 2_000 + HTTP_MS;
const CODEX_SESSION_TEST_MS = 60_000 + CODEX_SESSION_TEST_RESPONSE_MS + 2_000 + HTTP_MS;
const RUNTIME_KEYS = ["host", "model", "model_provider", "reasoning_effort", "source"];
const error = (code) => Object.assign(new Error(code), { code });
class WriterBusy extends Error {
  constructor() { super("agent_game_session_writer_busy"); this.code = this.message; }
}
// Only a local version check or an explicit rejection from a versioned
// profile endpoint can be recovered without dropping the connection.
class ProfileConflict extends Error {
  constructor() { super("agent_profile_conflict"); this.code = this.message; }
}
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && UUID.test(id);
const gameHost = (host) => host === "codex" || host === "claude_code";
const gameId = (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/.test(id);
const gameKey = (key) => typeof key === "string" && /^(?:device-default|[a-f0-9]{64})$/.test(key);
function exact(value, keys) {
  if (!object(value) || Object.keys(value).length !== keys.length
    || keys.some((key) => !Object.hasOwn(value, key))) throw error("agent_response_invalid");
}
function expiresAt(value, now, maxMs) {
  const expires = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(expires) || expires <= now || expires > now + maxMs + 5_000) {
    throw error("agent_response_invalid");
  }
  return expires;
}
const SEAT_MESSAGES = Object.freeze({
  app_server_source_policy_unsupported: "当前 Codex 的插件、技能或工具来源不符合游戏隔离要求。请使用兼容的独立游戏环境，或先手动打牌。",
  app_server_source_policy_required: "Codex 缺少游戏所需的来源核验。请检查本机助手版本和游戏环境。",
  app_server_source_snapshot_invalid: "无法核实 Codex 的技能和工具来源。请确认本机助手与 Codex 版本兼容。",
  app_server_sources_incomplete: "Codex 的技能和工具来源信息不完整。请检查游戏环境，确认来源后再连接。",
  app_server_sources_changed: "Codex 的技能或工具来源核验未通过。本席 AI 已停止，可以继续手动打牌。请核对后重新连接。",
  app_server_output_limit: "宿主输出超过安全上限。Codex 的配置、技能列表和回复都会计入累计输出。本席 AI 已停止，可以继续手动打牌。",
  app_server_line_limit: "宿主的单条输出过长。请检查会话里是否有大段内容，必要时改用精简的游戏会话。",
  app_server_tool_activity_detected: "检测到游戏不允许的工具活动，AI 已停止。请检查游戏会话与插件，保留隔离设置。",
  app_server_output_invalid: "AI 的回复格式无效。请检查游戏会话的输出要求，移除冲突的角色指令后再连接。",
  app_server_request_rejected: "宿主拒绝了请求。请核对游戏会话是否可用、是否允许连接。",
  app_server_protocol_invalid: "无法解析宿主返回的数据。请核对助手和宿主版本，并先查看原会话，避免重复发送。",
  app_server_turn_response_invalid: "宿主没有返回有效的回合信息。请先查看原会话，不要重复发送。",
  app_server_turn_failed: "宿主未能完成这次回复。请先到原游戏会话查看原因，避免重复发送。",
  app_server_turn_interrupted: "这次回复已中断。请先查看原游戏会话中的进度，避免重复发送。",
  app_server_turn_identity_mismatch: "回复与当前会话或回合不匹配，已忽略。请核对游戏会话，不要重复发送。",
  app_server_request_timeout: "宿主请求超时，结果尚未确认。请先检查宿主和游戏会话，避免重复发送。",
  app_server_turn_timeout: "AI 回复超时。请先查看游戏会话中的实际进度，避免重复发送。",
  app_server_turn_start_outcome_unknown: "无法确认宿主是否收到请求。请先查看游戏会话，避免重复发送。",
  app_server_turn_interrupt_unconfirmed: "无法确认宿主是否已中止本次回复。请先核对游戏会话，不要重复发送。",
  api_access_denied: "模型服务拒绝访问。请在本机终端核对密钥和模型权限，不要将密钥发到聊天中。",
  api_request_invalid: "模型服务未接受请求。请核对完整的 HTTPS Chat Completions 地址和模型名。",
  api_rate_limited: "模型服务限制了请求。请先检查调用频率和账户额度，稍后再手动测试。",
  api_unreachable: "未能确认模型服务的响应。请检查服务地址、网络和调用记录，避免重复计费。",
  api_timeout: "模型 API 响应超时。请求可能已计费，请先核对服务商的调用记录。",
  api_response_invalid: "模型 API 回复格式不符、过长或不完整。请使用非流式 Chat Completions，核对输出格式和调用记录。",
  driver_setup_timeout: "准备 AI 会话超时。请确认宿主已正常运行，并检查原会话状态。",
  driver_response_timeout: "AI 未能在时限内回复。请先查看游戏会话，避免重复发送。",
  driver_response_invalid: "AI 未返回符合要求的有效回复。请核对当前会话、回复格式和宿主版本。",
  driver_task_outcome_unknown: "上次创建游戏会话的结果未确认。请先在宿主中核对，不要删除任务记录或反复新建。",
  driver_state_unavailable: "无法读写本机游戏会话记录。请核对存储状态和权限，保留原有记录。",
  agent_driver_failed: "AI 游戏任务连接失败，请检查本机配置后重试。",
  agent_managed_capacity: "本机退出回执已满。请正常停止对应的本机助手，再打开好友包的 07-Maintenance.cmd 归档已确认回执。不要删除未知记录。手动打牌不受影响。",
  agent_cleanup_failed: "本机 AI 任务清理结果未确认，暂不允许重新连接。达到输出上限等故障可能需要人工核查。归档回执不会解除此状态，请勿删除锁或任务记录。手动打牌仍可继续。",
  agent_table_command_failed: "牌桌连接暂时不可用，AI 回合已停止。请检查牌桌和本机助手。",
  agent_session_model_unavailable: "未能核实所绑定会话的模型和推理强度。请在原 Codex 会话中确认设置后重新连接。",
  agent_runtime_settings_unconfirmed: "Codex 未能确认游戏会话的模型和推理强度。本次在发送模型请求前已停止，请重新连接载体。",
  agent_game_session_writer_busy: "这段会话正由另一个 Codex 客户端使用。聊天空闲时也可能被占用，请先等原客户端释放连接。",
  agent_managed_package_unavailable: "本机受管程序包缺失、已变化或与当前版本不符。请重新构建并配置程序包。反复点击连接无法修复。",
  agent_task_binding_mismatch: "原游戏任务与当前本机配置不匹配。已保留历史，请核对启动配置。不要删除任务文件或反复重连。",
  agent_profile_binding_mismatch: "本席配置与档案不一致。请撤销本席连接，再重新读取档案并连接。",
});
const MESSAGES = Object.freeze({
  ...SEAT_MESSAGES,
  agent_session_link_invalid: "会话链接已失效。请在原 Codex 会话中重新生成绑定链接，再打开。",
  agent_session_binding_unavailable: "这个本机助手不支持会话绑定。请连接已更新的 Codex 助手。",
  agent_unreachable: "未能连接本机助手。请确认已安装并启动 TokenGold 本机助手，并检查浏览器的本地网络权限。",
  agent_response_invalid: "本机助手返回了无法识别的结果，请检查版本后重试。",
  agent_budget_changed: "本席返回的预算与接入时不一致。请先检查连接，若仍不一致，请撤销本席 AI 或断开本网页授权。",
  agent_protocol_incompatible: "本机助手版本与页面不兼容，请更新后重试。",
  agent_secure_context_required: "当前页面不能安全配对，请使用 HTTPS 或本机回环地址。",
  agent_pairing_pending: "请在本机确认页允许这个网页连接。",
  agent_pairing_rejected: "本机授权被拒绝或已过期。需要时可重新连接。",
  agent_pairing_expired: "本次授权等待已结束，请重新连接。",
  agent_grant_rejected: "网页授权已失效或被撤销，请重新连接。",
  agent_origin_rejected: "当前网页来源未获允许，请重新进行本机授权。",
  agent_capacity: "本机助手的待处理请求已满，请稍后再试。",
  agent_state_unavailable: "本机助手无法保存授权，请检查设备存储后重试。",
  agent_table_check_failed: "本机助手可达，但已有席位材料未通过验证。请检查牌桌连接。",
  agent_driver_not_ready: "本机 AI 尚未就绪，请先点击连接我的 AI。",
  agent_driver_in_use: "本机 AI 正被其他连接使用，请先结束该连接后重试。",
  agent_driver_busy: "本机 AI 正在处理另一项工作，请完成后再试。",
  agent_game_session_required: "请在设置中选择或创建游戏会话。",
  agent_game_session_game_unsupported: "此桌面会话未支持当前游戏，请更新本机助手或改用独立游戏会话。",
  agent_game_session_not_found: "本机已找不到所选会话，请重新检查会话列表。",
  agent_game_session_already_managed: "这个会话已是本机游戏会话，可从普通连接的历史会话里恢复。",
  agent_game_sessions_unavailable: "此版本的本机助手未提供游戏会话管理。",
  agent_driver_invalid: "本机 AI 驱动版本不兼容，请更新 TokenGame。",
  agent_ai_test_failed: "未收到有效的 AI 私测回执。请重新连接载体，再按需测试。",
  agent_game_session_test_timeout: "在等待时限内没有确认这次会话回复。请查看会话中的测试消息。",
  agent_invalid_configuration: "本机助手配置无效，请检查 TokenGame 版本。",
  agent_unavailable: "本机助手正在关闭，请重新启动后检查。",
  agent_disconnect_uncertain: "断开结果尚未确认。请再次断开，或打开本机设备管理页关闭连接。",
  agent_request_failed: "本机助手拒绝了本次操作，请检查连接后重试。",
  agent_profile_invalid: "档案格式或内容超出限制；编辑内容已保留，请检查字数、继承选项与行为范围。",
  agent_profile_conflict: "本机档案版本已变化。编辑内容已保留，请显式重新读取后再保存。",
  agent_profile_capacity: "本机档案历史已达容量上限，未删除旧版本，也未保存此次修改。",
  agent_activation_rejected: "本席连接已变化，请重新检查，确认撤销后再连接。",
  agent_recovery_unsupported: "本机助手尚不支持恢复本席，请更新 TokenGold；没有重建或替换原任务。",
});

const SPENT_LINK = Symbol("使用过的会话链接");
export class AgentConnection {
  #fetch; #crypto; #origin; #now; #elapsedNow; #setTimeout; #clearTimeout; #onChange;
  #controller = null; #epoch = 0; #pair = null; #grant = null; #boot = null; #capabilities = null;
  #expiryTimer = null; #freshTimer = null; #closed = false; #disconnectBody = null;
  #autoRefresh; #statusTimer = null; #statusRead = null;
  #activationId = null; #hostConnectionId = null; #deviceProof = null; #privateTest = null;
  #companion = null;
  #usageSupported = false; #seatUsage = null; #seatPolicy = null;
  #usagePending = false;
  #gameCatalog = null; #gameSession = null;
  #writerRetry = null;
  #gameAssignment = null;
  #sessionTestError = "";
  #seatFailure = "";
  #sessionTestWaiting = false;
  #sessionTicket;
  #setupStep = null;
  // A sent activation may start a driver even if its response is lost. Only a
  // positive local cleanup receipt releases this fence; status is not cleanup.
  #seatCleanupRequired = false;
  #profileId = null; #profileRevision = null;
  #view = { state: "idle", busy: false, reachable: false, approved: false,
    seat: "unknown", hostState: "unknown", checkedAt: null, error: "", approvalUrl: null };

  constructor({ fetchImpl = globalThis.fetch?.bind(globalThis), cryptoImpl = globalThis.crypto,
    agentOrigin = DEFAULT_ORIGIN, sessionTicket = null, now = Date.now, setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
    clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis), onChange = () => {}, autoRefresh = false } = {}) {
    const url = new URL(agentOrigin);
    if (url.origin !== agentOrigin || url.protocol !== "http:" || url.hostname !== "127.0.0.1"
      || !url.port || url.username || url.password || typeof fetchImpl !== "function" || typeof autoRefresh !== "boolean") {
      throw error("agent_response_invalid");
    }
    this.#origin = agentOrigin; this.#fetch = fetchImpl; this.#crypto = cryptoImpl;
    this.#sessionTicket = sessionTicket;
    this.#autoRefresh = autoRefresh;
    this.#now = now;
    this.#elapsedNow = now === Date.now ? globalThis.performance.now.bind(globalThis.performance) : now;
    this.#setTimeout = setTimeoutImpl; this.#clearTimeout = clearTimeoutImpl; this.#onChange = onChange;
  }
  snapshot() {
    const now = this.#now();
    const fresh = this.#view.checkedAt !== null && now - this.#view.checkedAt < FRESH_MS;
    const validGrant = this.#grant !== null && this.#grant.expires > now;
    const approved = this.#view.approved && validGrant && fresh;
    // Earlier receipts can describe an in-flight step without enabling any
    // operation. A fresh discovery, current grant and owned host bound them.
    const prior = !fresh || !this.#view.reachable ? 0 : !validGrant ? 1
      : this.#hostConnectionId && this.#view.deviceDriverReady ? 3 : 2;
    return Object.freeze({ ...this.#view,
      ...(approved && !this.#view.busy && this.#seatFailure && { seatFailure: this.#seatFailure }),
      ...(this.#sessionTicket === SPENT_LINK && { sessionLinkSpent:true }),
      ...(this.#sessionTestWaiting && { sessionTestWaiting: true }),
      ...(validGrant && !this.#view.busy && this.#view.state === "error" && this.#writerRetry
        && { writerRetryId: this.#writerRetry.id }),
      ...(this.#setupStep !== null && { setup: { step: this.#setupStep, passed: Math.min(this.#setupStep - 1, prior) } }),
      reachable: this.#view.reachable && fresh,
      approved,
      statusRetryPending: validGrant && this.#view.state === "error" && this.#view.statusRetryPending === true,
      profileRevision: this.#profileRevision,
      canRevokeSeat: this.#grant !== null && this.#activationId !== null,
      seatSlotOccupied: this.#seatCleanupRequired || this.#activationId !== null,
      seatProfileRevision: approved && !this.#view.busy ? this.#view.seatProfileRevision ?? null : null,
      ...(approved && this.#usageSupported && { usageSupported: true,
        ...(this.#capabilities?.reserve && { questionReserve: true }),
        seatUsage: !this.#view.busy && this.#view.seat === "active" && this.#seatUsage
          ? this.#usagePending ? { ...this.#seatUsage, refreshing: true } : this.#seatUsage : null }),
      driverReady: approved && !this.#view.busy && this.#view.driverReady === true,
      aiReady: approved && !this.#view.busy && this.#view.aiReady === true,
      deviceConnection: this.#capabilities?.device_connection === true,
      ...(this.#capabilities?.cards && { companionCards: true }),
      seatRecovery: this.#capabilities?.seat_recovery === true,
      ...(this.#capabilities?.game_sessions === true ? {
        gameSessions: true,
        gameCatalog: approved && this.#gameCatalog
          ? { ...this.#gameCatalog, sessions: this.#gameCatalog.sessions.map(session => ({ ...session })) } : null,
        gameSession: approved && this.#view.deviceDriverReady && this.#gameSession ? { ...this.#gameSession } : null,
        ...(approved && this.#view.deviceDriverReady && this.#gameAssignment && this.#gameAssignment.id === this.#hostConnectionId
          && { gameAssignment: this.#gameAssignment.type }),
      } : {}),
      autoSeatBinding: approved && !this.#view.busy && this.#capabilities?.auto_seat_binding === true
        && this.#gameSession?.state !== "desktop_test_only",
      hostState: approved && !this.#view.busy ? this.#view.hostState : "unknown",
      deviceDriverReady: approved && !this.#view.busy && this.#view.deviceDriverReady === true,
      companion: approved && (!this.#view.busy || this.#view.state === "testing") && this.#view.deviceDriverReady && this.#companion
        && this.#companion.connectionId === this.#hostConnectionId
        ? { host: this.#companion.host, profile: this.#companion.profile,
          ...(this.#companion.sourceSessionLabel && { sourceSessionLabel: this.#companion.sourceSessionLabel }),
          ...(this.#companion.settings && { settings: { ...this.#companion.settings } }) } : null,
      deviceAiReady: approved && !this.#view.busy && this.#view.deviceAiReady === true,
      privateTest: approved && !this.#view.busy && this.#privateTest
        ? { ...this.#privateTest, runtime: { ...this.#privateTest.runtime } } : null,
      canDisconnect: this.#grant !== null || this.#view.approved,
      canSelectAgent: !this.#closed && !this.#view.busy && this.#grant === null && this.#pair === null
        && !this.#seatCleanupRequired && this.#activationId === null && this.#hostConnectionId === null,
      deviceUrl: this.#origin + "/" });
  }
  #emit(patch) {
    this.#view = { ...this.#view, ...patch };
    this.#onChange(this.snapshot());
  }
  #current(epoch) { return !this.#closed && epoch === this.#epoch; }
  #assertCurrent(epoch) { if (!this.#current(epoch)) throw error("agent_cancelled"); }
  #uuid() {
    if (typeof this.#crypto?.randomUUID !== "function") throw error("agent_secure_context_required");
    return this.#crypto.randomUUID();
  }
  #start(state, preservePair = false, setupStep = null, keepApproval = false) {
    if (this.#closed || this.#view.busy) return null;
    this.#writerRetry = null;
    // Read-only monitoring never owns the UI operation slot. Human operations
    // preempt it, including cleanup, and the epoch rejects any late response.
    this.#usagePending = false;
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
    if (this.#statusRead) { this.#controller?.abort(); this.#statusRead = null; }
    if (!preservePair) {
      this.#pair = null;
      if (!this.#grant) { this.#clearTimeout(this.#expiryTimer); this.#expiryTimer = null; }
    }
    this.#clearTimeout(this.#freshTimer); this.#freshTimer = null;
    if (!["checking", "activating", "profile_read", "profile_save", "profile_restore"].includes(state)) {
      this.#deviceProof = null; this.#privateTest = null;
    }
    this.#controller = new AbortController();
    const epoch = ++this.#epoch;
    this.#sessionTestError = "";
    this.#sessionTestWaiting = false;
    this.#setupStep = setupStep;
    this.#emit({ state, busy: true, approved: keepApproval && this.#view.approved, error: "", approvalUrl: null });
    return epoch;
  }
  #forgetGrant() {
    this.#grant = null;
    this.#writerRetry = null;
    this.#capabilities = null;
    this.#view.driverReady = false;
    this.#view.aiReady = false;
    this.#activationId = null;
    this.#profileId = null; this.#profileRevision = null;
    this.#view.seatProfileRevision = null;
    this.#usageSupported = false; this.#seatUsage = null; this.#seatPolicy = null;
    this.#hostConnectionId = null; this.#deviceProof = null; this.#privateTest = null;
    this.#companion = null;
    this.#gameCatalog = null; this.#gameSession = null; this.#gameAssignment = null;
    this.#seatFailure = "";
    this.#sessionTestError = ""; this.#sessionTestWaiting = false;
    this.#view.hostState = "unknown";
    this.#view.deviceDriverReady = false; this.#view.deviceAiReady = false;
    this.#disconnectBody = null;
    this.#clearTimeout(this.#expiryTimer); this.#expiryTimer = null;
    this.#clearTimeout(this.#freshTimer); this.#freshTimer = null;
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
  }
  #armFreshTimer(epoch) {
    this.#clearTimeout(this.#freshTimer);
    this.#freshTimer = this.#setTimeout(() => {
      if (this.#current(epoch) && !this.#view.busy
        && ["authorized", "available"].includes(this.#view.state)) {
        this.#emit({ state: "stale", reachable: false, approved: false, driverReady: false, aiReady: false,
          deviceDriverReady: false, deviceAiReady: false, hostState: "unknown" });
      }
    }, FRESH_MS);
  }
  // Public activity can make the last private count stale. It never supplies a
  // count, credential, endpoint or command. Only bring one existing read forward.
  noteSeatActivity() {
    if (!this.#autoRefresh || this.#closed || globalThis.document?.hidden ||
        this.#view.state !== "authorized" || !this.#activationId) return;
    const view = this.snapshot();
    if (!view.approved || !view.driverReady || !view.seatUsage) return;
    if (this.#statusRead) {
      this.#usagePending = true;
      this.#statusRead.activity = true;
      return;
    }
    if (this.#usagePending || this.#statusTimer === null) return;
    this.#usagePending = true;
    this.#armStatusTimer(this.#epoch, true);
  }
  #armStatusTimer(epoch, afterActivity = false) {
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
    if (!this.#autoRefresh || !this.#current(epoch) || !this.#grant || this.#grant.expires <= this.#now()) return;
    // Schedule from the last verified state. A foreground seat keeps its
    // cadence for one missed poll. A further failure sees "error" and backs off.
    const active = this.#view.state === "authorized" && this.#view.seat === "active" &&
      this.#view.driverReady && this.#seatUsage && !globalThis.document?.hidden;
    if (active && afterActivity) {
      const age = Math.max(0, this.#now() - this.#view.checkedAt);
      const delay = Math.max(0, Math.min(SEAT_USAGE_REFRESH_MS - age,
        Math.max(SEAT_EVENT_SETTLE_MS, SEAT_EVENT_MIN_MS - age)));
      this.#statusTimer = this.#setTimeout(() => {
        if (!this.#current(epoch)) return;
        this.#statusTimer = null;
        if (globalThis.document?.hidden) {
          this.#usagePending = false;
          this.#armStatusTimer(epoch);
          return;
        }
        void this.#refreshStatus(epoch);
      }, delay);
      return;
    }
    this.#statusTimer = this.#setTimeout(() => {
      this.#statusTimer = null;
      if (active && this.#view.state === "error" && globalThis.document?.hidden) {
        if (this.#current(epoch)) this.#armStatusTimer(epoch);
        return;
      }
      void this.#refreshStatus(epoch);
    }, active ? SEAT_USAGE_REFRESH_MS : STATUS_REFRESH_MS);
  }
  // A failed read-only check can leave a status retry scheduled. An online
  // event may bring that read forward, never a pairing, test or activation.
  networkRestored() {
    // The browser can report online before the failed check settles.
    // Coalesce these signals. A recovery read must not schedule another one.
    if (this.#statusRead?.scheduled) {
      this.#statusRead.restored = true;
      return;
    }
    if (!this.#autoRefresh || this.#statusTimer === null || this.#view.state !== "error"
      || this.#view.busy || this.#statusRead || this.#closed || !this.#grant || this.#grant.expires <= this.#now()) return;
    this.#clearTimeout(this.#statusTimer);
    this.#statusTimer = null;
    return this.#refreshStatus(this.#epoch, false);
  }
  async #refreshStatus(epoch, scheduled = true) {
    if (!this.#current(epoch) || !this.#grant || this.#grant.expires <= this.#now()
      || this.#view.busy || this.#statusRead) return;
    return this.#readStatus(epoch, { scheduled });
  }
  async #readStatus(epoch, { scheduled = true, discover = false }) {
    const read = { epoch, scheduled, restored: false };
    this.#statusRead = read;
    try {
      // 仅主动检查先探测实例。重启后丢弃旧授权，等待本人重新授权。
      if (discover) {
        await this.#discover(epoch);
        this.#assertCurrent(epoch);
        if (this.#grant) await this.#status(epoch);
        else {
          this.#setupStep = null;
          this.#emit({ state: "available", busy: false, approved: false, seat: "unknown", checkedAt: this.#now() });
          this.#assertCurrent(epoch);
          this.#armFreshTimer(epoch);
        }
        return;
      }
      // No discover/pair/connect/activate/test, and no grant renewal. Retain the
      // original freshness deadline until a validated current reply arrives.
      await this.#status(epoch);
    } catch (failure) {
      this.#fail(failure, epoch, { statusCheck: true });
    } finally {
      if (this.#statusRead === read) this.#statusRead = null;
    }
    if (read.restored && this.#current(epoch)) return this.networkRestored();
  }
  #fail(failure, epoch, { disconnect = false, statusCheck = false } = {}) {
    if (!this.#current(epoch)) return;
    this.#usagePending = false;
    const code = failure?.code;
    this.#sessionTestWaiting = false;
    if (this.#setupStep !== null && ["agent_session_link_invalid", "agent_grant_rejected", "agent_origin_rejected"].includes(code)) {
      this.#setupStep = 2;
    }
    if (["agent_grant_rejected", "agent_origin_rejected"].includes(code)) this.#forgetGrant();
    this.#pair = null;
    this.#deviceProof = null; this.#privateTest = null; this.#hostConnectionId = null;
    this.#clearTimeout(this.#freshTimer); this.#freshTimer = null;
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
    if (!this.#grant) { this.#clearTimeout(this.#expiryTimer); this.#expiryTimer = null; }
    // 仅上一轮仍有前台活跃席位的自动读请求可按原频率补查。
    // 手动检查为 checking，连续失败为 error，均按普通间隔。立即撤下旧用量。
    if (statusCheck) {
      if (failure?.code === "agent_unreachable") this.#armStatusTimer(epoch);
    }
    this.#emit({ state: "error", busy: false, approved: false, seat: "unknown", approvalUrl: null, statusRetryPending: this.#statusTimer !== null,
      driverReady: false, aiReady: false,
      deviceDriverReady: false, deviceAiReady: false, hostState: "unknown",
      reachable: code === "agent_unreachable" ? false : this.#view.reachable,
      error: disconnect ? MESSAGES.agent_disconnect_uncertain
        : code === "agent_session_model_unavailable" && this.#gameCatalog?.adoptableId
          ? "无法确认这段会话。请确认它位于当前项目、已空闲，并已保存模型设置。"
          : MESSAGES[code] ?? MESSAGES.agent_request_failed });
  }
  async #request(route, body, epoch, authorized = false, timeoutMs = HTTP_MS, bodyBytes = BODY_BYTES) {
    if (!this.#current(epoch)) throw error("agent_cancelled");
    const controller = new AbortController();
    const parent = this.#controller.signal;
    const grant = authorized ? this.#grant : null;
    const deadline = this.#elapsedNow() + timeoutMs;
    const abort = () => controller.abort();
    parent.addEventListener("abort", abort, { once: true });
    if (parent.aborted) abort();
    const timer = this.#setTimeout(abort, timeoutMs);
    const check = () => {
      this.#assertCurrent(epoch);
      if (authorized && (!grant || this.#grant !== grant || grant.expires <= this.#now())) {
        abort();
        throw error("agent_grant_rejected");
      }
      if (controller.signal.aborted || this.#elapsedNow() >= deadline) {
        abort();
        throw error("agent_unreachable");
      }
    };
    let rejectAborted;
    const aborted = new Promise((_, reject) => { rejectAborted = () => reject(error("agent_unreachable")); });
    controller.signal.addEventListener("abort", rejectAborted, { once: true });
    // The race also settles if an adapter ignores AbortSignal. Check elapsed time
    // at every await boundary, including when a background tab delays its timers.
    const wait = async (promise) => {
      const result = await Promise.race([promise, aborted]);
      check();
      return result;
    };
    let reader, response;
    try {
      const headers = body === undefined ? {} : {
        "content-type": "application/json", "x-tokengold-agent-protocol": "1",
      };
      check();
      if (authorized) headers.authorization = `TokenGold ${grant.id}.${grant.verifier}`;
      // Keep Accept within the CORS safelisted 128 bytes, including both legacy offers.
      if (route === "/v1/discovery") headers.accept = "application/vnd.tokengold.game-sessions+json";
      if (route === "/v1/status" || route === "/v1/diagnostics/check") {
        headers.accept = this.#capabilities?.timing ? "application/vnd.tokengold.seat-budget.v3+json"
          : this.#capabilities?.handUsage ? "application/vnd.tokengold.seat-budget.v2+json"
          : "application/vnd.tokengold.seat-budget+json";
      }
      if (route === "/v1/game-sessions/list") headers.accept = "application/vnd.tokengold.game-session-test+json";
      if (["/v1/host/connect", "/v1/game-sessions/connect"].includes(route)) headers.accept = "application/json;v=4, application/vnd.tokengold.host-connection.v3+json, application/vnd.tokengold.host-connection.v2+json";
      response = await wait(Promise.resolve(this.#fetch(this.#origin + route, {
        method: body === undefined ? "GET" : "POST", headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        mode: "cors", credentials: "omit", cache: "no-store", redirect: "error",
        referrerPolicy: "no-referrer", signal: controller.signal,
      })).then((result) => {
        try { check(); }
        catch (failure) { void result?.body?.cancel().catch(() => {}); throw failure; }
        return result;
      }));
      if (!response.body || response.redirected) throw error("agent_response_invalid");
      reader = response.body.getReader();
      let bytes = 0, text = "";
      const decoder = new TextDecoder("utf-8", { fatal: true });
      for (;;) {
        const part = await wait(reader.read());
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > bodyBytes) throw error("agent_response_invalid");
        try { text += decoder.decode(part.value, { stream: true }); }
        catch { throw error("agent_response_invalid"); }
      }
      try { text += decoder.decode(); } catch { throw error("agent_response_invalid"); }
      check();
      let result;
      try { result = JSON.parse(text); } catch { throw error("agent_response_invalid"); }
      if (!object(result)) throw error("agent_response_invalid");
      if (!response.ok || result.ok !== true) {
        if (result.code === "agent_game_session_writer_busy" && route === "/v1/game-sessions/connect") {
          exact(result, ["ok", "code"]);
          if (response.status !== 409 || result.ok !== false) throw error("agent_response_invalid");
          throw new WriterBusy();
        }
        if (route.startsWith("/v1/profile/") && result.code === "agent_profile_conflict") {
          exact(result, ["ok", "code"]);
          if (response.status !== 409 || result.ok !== false || body.expected_revision === undefined) {
            throw error("agent_response_invalid");
          }
          throw new ProfileConflict();
        }
        throw error(typeof result.code === "string" && Object.hasOwn(MESSAGES, result.code) ? result.code : "agent_request_failed");
      }
      // Optional metadata keeps the strict v1 discovery body readable by
      // earlier clients. An old agent retains its original Hold'em boundary.
      if (route === "/v1/discovery") return { result,
        handUsage: response.headers?.get?.("X-TokenGold-Hand-Usage") === "v1",
        timing: response.headers?.get?.("X-TokenGold-Start-Timing") === "v1",
        reserve: response.headers?.get?.("X-TokenGold-Question-Reserve") === "v1",
        cards: response.headers?.get?.("X-TokenGold-Companion") === "cards-v1" };
      if (route === "/v1/status" || route === "/v1/diagnostics/check") {
        const reason = response.headers?.get?.("X-TokenGold-Seat-Failure");
        return { result, seatCode: typeof reason === "string" && Object.hasOwn(SEAT_MESSAGES, reason) ? reason : null };
      }
      return result;
    } catch (failure) {
      if (Object.hasOwn(MESSAGES, failure?.code)) throw failure;
      throw error("agent_unreachable");
    } finally {
      this.#clearTimeout(timer); parent.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", rejectAborted);
      if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      else if (response?.body) void response.body.cancel().catch(() => {});
    }
  }
  async #discover(epoch) {
    if (typeof this.#crypto?.subtle?.digest !== "function" || typeof this.#crypto?.getRandomValues !== "function"
      || typeof this.#crypto?.randomUUID !== "function") throw error("agent_secure_context_required");
    const { result, cards, handUsage, timing, reserve } = await this.#request("/v1/discovery", undefined, epoch);
    this.#assertCurrent(epoch);
    exact(result, ["ok", "schema", "protocol", "agent_version", "boot_id", "origin_state", "capabilities"]);
    if (result.schema !== "tokengold.agent.discovery.v1" || !validId(result.boot_id)
      || typeof result.agent_version !== "string" || result.agent_version.length > 64
      || !["approved", "approval_required"].includes(result.origin_state)) throw error("agent_response_invalid");
    exact(result.protocol, ["min", "max"]);
    const deviceConnection = Object.hasOwn(result.capabilities ?? {}, "device_connection");
    const autoSeatBinding = Object.hasOwn(result.capabilities ?? {}, "auto_seat_binding");
    const seatRecovery = Object.hasOwn(result.capabilities ?? {}, "seat_recovery");
    const gameSessions = Object.hasOwn(result.capabilities ?? {}, "game_sessions");
    exact(result.capabilities, ["seat_activation", "driver", "ai_test", ...(deviceConnection ? ["device_connection"] : []),
      ...(autoSeatBinding ? ["auto_seat_binding"] : []), ...(seatRecovery ? ["seat_recovery"] : []),
      ...(gameSessions ? ["game_sessions"] : [])]);
    if (result.protocol.min !== 1 || result.protocol.max !== 1
      || result.capabilities.seat_activation !== true
      || typeof result.capabilities.driver !== "boolean" || typeof result.capabilities.ai_test !== "boolean"
      || (result.capabilities.ai_test && !result.capabilities.driver)
      || (seatRecovery && typeof result.capabilities.seat_recovery !== "boolean")
      || (gameSessions && (result.capabilities.game_sessions !== true || result.capabilities.device_connection !== true))
      || (autoSeatBinding && (typeof result.capabilities.auto_seat_binding !== "boolean"
        || (result.capabilities.auto_seat_binding && result.capabilities.device_connection !== true)))
      || (deviceConnection && (typeof result.capabilities.device_connection !== "boolean"
        || result.capabilities.device_connection !== result.capabilities.driver))) {
      throw error("agent_protocol_incompatible");
    }
    if (this.#boot !== result.boot_id) this.#forgetGrant();
    this.#capabilities = { ...result.capabilities, cards, reserve, handUsage, timing: handUsage && timing };
    this.#boot = result.boot_id;
    this.#emit({ reachable: true, checkedAt: this.#now() });
    return result;
  }
  async #status(epoch, { activationId = null, aiTest = false, connectionId = null, expectedSessionId = null, testId = null, receipt = null,
    profileRevision = undefined, clearTestProof = false, expectedUsage = undefined } = {}) {
    const gameSessions = this.#capabilities?.game_sessions === true;
    const { result, seatCode } = await this.#request(activationId !== null ? "/v1/diagnostics/check" : "/v1/status", {
      schema: gameSessions ? "tokengold.agent.status.request.v2" : "tokengold.agent.status.request.v1", request_id: this.#uuid(),
    }, epoch, true);
    this.#assertCurrent(epoch);
    const v2 = result.schema === "tokengold.agent.status.v2";
    const usageSupported = result.seat_budget === true && v2 && this.#capabilities?.driver === true;
    exact(result, ["ok", "schema", "boot_id", "agent", "device", "seat", "gates", "manual_fallback",
      ...(v2 ? ["host_connection"] : []), ...(gameSessions ? ["game_session"] : []),
      ...(usageSupported ? ["seat_budget"] : [])]);
    exact(result.device, ["enabled", "trust"]);
    exact(result.gates, ["loopback", "origin_grant", "seat_credential", "driver", "ai_test"]);
    if (result.boot_id !== this.#boot) { this.#forgetGrant(); throw error("agent_grant_rejected"); }
    if (!object(result.seat) || (!v2 && result.schema !== "tokengold.agent.status.v1")
      || result.agent !== "ready" || result.device.enabled !== true
      || result.device.trust !== "approved_driver_not_verified"
      || result.manual_fallback !== true || result.gates.loopback !== true || result.gates.origin_grant !== true
      || typeof result.gates.driver !== "boolean" || typeof result.gates.ai_test !== "boolean"
      || (result.gates.ai_test && !result.gates.driver)) throw error("agent_response_invalid");
    const seat = result.seat.state;
    let usage = null;
    if (["validating", "material_accepted_waiting_driver", "active"].includes(seat)) {
      const hasProfile = Object.hasOwn(result.seat, "profile_revision");
      const hasUsage = usageSupported && seat === "active";
      const hasHandUsage = hasUsage && this.#capabilities.handUsage;
      exact(result.seat, ["state", "activation_id", ...(hasProfile ? ["profile_revision"] : []),
        ...(hasUsage ? ["usage"] : []), ...(hasHandUsage ? ["hand_usage"] : [])]);
      if (hasUsage) usage = validateSeatUsage(result.seat.usage, hasHandUsage ? result.seat.hand_usage : undefined, this.#capabilities.timing);
      if (usage?.policy.mode === "reserve" && !this.#capabilities.reserve) throw error("agent_response_invalid");
      if (!validId(result.seat.activation_id)) throw error("agent_response_invalid");
      if (hasProfile && (!Number.isSafeInteger(result.seat.profile_revision)
        || result.seat.profile_revision < 1 || result.seat.profile_revision > 64)) throw error("agent_response_invalid");
    } else {
      exact(result.seat, ["state"]);
      if (!["inactive", "in_use"].includes(seat)) throw error("agent_response_invalid");
      if (seat === "inactive" && seatCode && activationId !== null) throw error(seatCode);
    }
    // Pin the active seat to the requested budget, including status checks
    // after a lost receipt. Settings edits are for a *future* activation.
    const policy = expectedUsage ?? (seat === "active" ? this.#seatPolicy : null);
    if (policy && ["mode", "per_hand", "per_session"].some(key => usage?.policy[key] !== policy[key])) {
      throw error("agent_budget_changed");
    }
    if (result.gates.seat_credential !== ["material_accepted_waiting_driver", "active"].includes(seat)
      || (result.gates.driver && seat !== "active")
      || (activationId !== null && result.seat.activation_id !== activationId)
      // 普通状态可找回丢失的激活回执，或报告失去席位。已有的激活不可被另一席静默替换。
      || (this.#activationId !== null && result.seat.activation_id !== undefined && result.seat.activation_id !== this.#activationId)
      || (profileRevision !== undefined && (result.seat.profile_revision ?? null) !== profileRevision)
      || (aiTest && result.gates.ai_test !== true)) {
      throw error("agent_response_invalid");
    }
    let host = { state: "inactive", driver_ready: false, ai_test: false };
    let apiModel = null;
    if (v2) {
      host = result.host_connection;
      if (!object(host)) throw error("agent_response_invalid");
      if (["connecting", "connected"].includes(host.state)) {
        const hasApiModel = Object.hasOwn(host, "api_model");
        exact(host, ["state", "connection_id", "driver_ready", "ai_test", "test_id", ...(hasApiModel ? ["api_model"] : [])]);
        if (!validId(host.connection_id) || typeof host.driver_ready !== "boolean"
          || typeof host.ai_test !== "boolean" || (host.state === "connecting" && host.driver_ready)
          || (host.ai_test && (!host.driver_ready || !validId(host.test_id)))
          || (!host.ai_test && host.test_id !== null)
          || (hasApiModel && (host.state !== "connected" || host.driver_ready !== true
            || gameSessions || this.#sessionTicket !== null
            || typeof host.api_model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/.test(host.api_model)))
          || this.#capabilities?.device_connection !== true) throw error("agent_response_invalid");
        if (hasApiModel) apiModel = host.api_model;
      } else {
        exact(host, ["state", "driver_ready", "ai_test"]);
        if (!["inactive", "in_use"].includes(host.state) || host.driver_ready !== false || host.ai_test !== false) {
          throw error("agent_response_invalid");
        }
      }
    }
    if (connectionId !== null && (host.connection_id !== connectionId || host.state !== "connected"
      || host.driver_ready !== true || (testId !== null && (host.test_id !== testId || host.ai_test !== true)))) {
      throw error("agent_response_invalid");
    }
    const session = result.game_session ?? null;
    if (session !== null) {
      exact(session, ["host", "session_id", "state"]);
      if (!gameHost(session.host) || !gameId(session.session_id)
        || !["connected", "awaiting_first_turn", "resume_on_play", "desktop_test_only", "desktop_game"].includes(session.state)
        || (["desktop_test_only", "desktop_game"].includes(session.state) && session.host !== "codex")
        || host.driver_ready !== true || (this.#gameCatalog && session.host !== this.#gameCatalog.host)) {
        throw error("agent_response_invalid");
      }
    }
    if ((apiModel !== null && (session !== null || (this.#companion?.connectionId === host.connection_id && this.#companion.host !== "api")))
      || (gameSessions && host.driver_ready && session === null)
      || (expectedSessionId !== null && session?.session_id !== expectedSessionId)) throw error("agent_response_invalid");
    if (clearTestProof && (result.gates.ai_test || host.ai_test)) throw error("agent_response_invalid");
    if (!this.#grant || this.#grant.expires <= this.#now()) throw error("agent_grant_rejected");
    const previousActivationId = this.#activationId;
    this.#activationId = result.seat.activation_id ?? null;
    this.#usageSupported = usageSupported; this.#seatUsage = usage;
    this.#seatPolicy = this.#activationId === null ? null : usage?.policy ?? this.#seatPolicy;
    this.#hostConnectionId = host.connection_id ?? null;
    if (apiModel !== null) {
      const sameCompanion = this.#companion?.connectionId === host.connection_id ? this.#companion : null;
      const profile = sameCompanion?.profile && sameCompanion.profile !== "unknown" ? sameCompanion.profile
        : this.#profileRevision === 0 ? "default"
        : typeof this.#profileRevision === "number" && this.#profileRevision > 0 ? "saved"
        : "unknown";
      this.#companion = {
        connectionId: host.connection_id,
        host: "api",
        profile,
        settings: { source: "host_default", model: apiModel, reasoning_effort: null },
        sourceSessionLabel: null,
      };
    }
    if (testId !== null) this.#deviceProof = { connectionId, testId,
      sessionId: session?.session_id ?? null, host: session?.host ?? null };
    const deviceAiReady = host.ai_test && this.#deviceProof?.connectionId === host.connection_id
      && this.#deviceProof?.testId === host.test_id
      && this.#deviceProof.sessionId === (session?.session_id ?? null)
      && this.#deviceProof.host === (session?.host ?? null);
    if (!deviceAiReady) this.#deviceProof = null;
    const retainPrivateTest = this.#privateTest?.scope === "device" ? deviceAiReady
      : result.gates.ai_test && previousActivationId === this.#activationId;
    this.#privateTest = receipt ?? (retainPrivateTest ? this.#privateTest : null);
    this.#gameSession = session;
    this.#usagePending = this.#statusRead?.activity === true && !!usage;
    this.#sessionTestWaiting = false;
    this.#setupStep = this.#sessionTestError ? 4 : null;
    this.#seatFailure = seat === "inactive" && seatCode ? SEAT_MESSAGES[seatCode] : "";
    this.#emit({ state: "authorized", busy: false, reachable: true, approved: true, seat,
      seatProfileRevision: result.seat.profile_revision ?? null,
      driverReady: result.gates.driver, aiReady: result.gates.ai_test,
      hostState: v2 ? host.state : "unsupported", deviceDriverReady: host.driver_ready, deviceAiReady,
      checkedAt: this.#now(), error: this.#sessionTestError || this.#seatFailure, approvalUrl: null });
    this.#assertCurrent(epoch);
    this.#armFreshTimer(epoch);
    this.#armStatusTimer(epoch, this.#usagePending);
  }
  async check() {
    const epoch = this.#start("checking", false, 1);
    if (epoch === null) return;
    return this.#readStatus(epoch, { discover: true });
  }
  connect({ automatic = false, preferredKey = null } = {}) { return this.#connect(true, { automatic, preferredKey }); }
  authorize({ recoverSeat = false } = {}) { return this.#connect(false, { recoverSeat }); }
  async #connect(prepareHost, choices) {
    const epoch = this.#start(prepareHost ? "connecting" : "authorizing", false, 1);
    if (epoch === null) return;
    try {
      // A reload retains only the instance marker. Explicit seat transfer can
      // pair the page without a ticket. Never use this to start/adopt a host,
      // retry a spent ticket, or change the entry mode of a later connect().
      const ticket = !prepareHost && choices?.recoverSeat === true && this.#sessionTicket === ""
        ? null : this.#sessionTicket;
      if (ticket !== null && ticket !== SPENT_LINK &&
          (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket))) {
        throw error("agent_session_link_invalid");
      }
      await this.#discover(epoch);
      this.#assertCurrent(epoch);
      this.#setupStep = 2;
      this.#emit({});
      if (this.#grant) { await (prepareHost ? this.#connectHost(epoch, choices) : this.#status(epoch)); return; }
      if (ticket === SPENT_LINK) throw error("agent_session_link_invalid");
      const encode = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const verifier = encode(this.#crypto.getRandomValues(new Uint8Array(32)));
      const challenge = encode(new Uint8Array(await this.#crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      this.#assertCurrent(epoch);
      // begin 的回执也可能丢失。一旦发出就不能再把旧票据发给助手，已有授权仍可继续使用。
      if (ticket !== null) this.#sessionTicket = SPENT_LINK;
      const result = await this.#request("/v1/pairings/begin", {
        schema: ticket === null ? "tokengold.agent.pair.begin.v1" : "tokengold.agent.pair.begin.v2", request_id: this.#uuid(),
        ...(ticket !== null && { session_ticket:ticket }),
        code_challenge: challenge, challenge_method: "S256",
      }, epoch);
      this.#assertCurrent(epoch);
      exact(result, ["ok", "schema", "pairing_id", "state", "expires_at", "approval_url"]);
      if (result.schema !== "tokengold.agent.pair.pending.v1" || !validId(result.pairing_id)
        || !["pending_local_approval", "approved_origin"].includes(result.state)
        || result.approval_url !== `${this.#origin}/pair/${result.pairing_id}`) throw error("agent_response_invalid");
      this.#pair = { id: result.pairing_id, verifier, requestId: this.#uuid(), prepareHost, choices,
        expires: Math.min(this.#now() + PAIR_MS, expiresAt(result.expires_at, this.#now(), PAIR_MS)) };
      if (result.state === "approved_origin") { await this.#complete(epoch); return; }
      this.#emit({ state: "approval_required", busy: false, approved: false,
        approvalUrl: result.approval_url, checkedAt: this.#now() });
      this.#clearTimeout(this.#expiryTimer);
      this.#expiryTimer = this.#setTimeout(() => this.cancel("授权等待已过期，可重新连接。"),
        Math.max(0, this.#pair.expires - this.#now()));
    } catch (failure) { this.#fail(failure, epoch); }
  }
  async #complete(epoch) {
    const pair = this.#pair;
    if (!pair || pair.expires <= this.#now()) throw error("agent_pairing_expired");
    const result = await this.#request(`/v1/pairings/${pair.id}/complete`, {
      schema: "tokengold.agent.pair.complete.v1", request_id: pair.requestId, code_verifier: pair.verifier,
    }, epoch);
    this.#assertCurrent(epoch);
    exact(result, ["ok", "schema", "grant_id", "expires_at"]);
    if (result.schema !== "tokengold.agent.grant.v1" || !validId(result.grant_id)) throw error("agent_response_invalid");
    this.#grant = { id: result.grant_id, verifier: pair.verifier,
      expires: expiresAt(result.expires_at, this.#now(), 8 * 60 * 60_000) };
    this.#pair = null;
    this.#clearTimeout(this.#expiryTimer);
    this.#expiryTimer = this.#setTimeout(() => {
      this.#forgetGrant(); this.cancel("网页授权已到期，请重新连接。");
    }, Math.max(0, this.#grant.expires - this.#now()));
    await (pair.prepareHost ? this.#connectHost(epoch, pair.choices) : this.#status(epoch));
  }
  async #challenge(operation, epoch) {
    const result = await this.#request("/v1/challenges", {
      schema: "tokengold.agent.challenge.request.v1", request_id: this.#uuid(), operation,
    }, epoch, true);
    exact(result, ["ok", "schema", "challenge_id", "nonce", "operation", "expires_at"]);
    if (result.schema !== "tokengold.agent.challenge.v1" || result.operation !== operation
      || !validId(result.challenge_id) || typeof result.nonce !== "string" || !SECRET.test(result.nonce)) {
      throw error("agent_response_invalid");
    }
    expiresAt(result.expires_at, this.#now(), 30_000);
    return { operation_id: this.#uuid(), challenge_id: result.challenge_id, nonce: result.nonce };
  }
  async #connectHost(epoch, { automatic, preferredKey } = {}) {
    this.#setupStep = 3;
    this.#emit({ approvalUrl: null });
    if (this.#capabilities?.device_connection !== true) {
      if (this.#sessionTicket !== null) throw error("agent_session_binding_unavailable");
      await this.#status(epoch); return;
    }
    if (this.#capabilities.game_sessions) {
      await this.#readGameSessions(epoch);
      const catalog = this.#gameCatalog;
      if (automatic && !catalog.adoptableId && !this.#hostConnectionId) {
        const resumable = catalog.sessions.filter(session => ["saved", "awaiting_first_turn"].includes(session.state));
        // A fresh browser (or a changed helper) must not inherit some other chat
        // just because that chat was the last one registered on this computer.
        const preferred = resumable.find(session => session.key === preferredKey);
        if (preferred) { await this.#openHost(epoch, preferred.key, "system"); return; }
      }
      await this.#status(epoch);
      return;
    }
    await this.#openHost(epoch);
  }
  async #readGameSessions(epoch) {
    const result = await this.#request("/v1/game-sessions/list", {
      schema: "tokengold.agent.game-sessions.list.v1", request_id: this.#uuid(),
    }, epoch, true, HTTP_MS, 32 * 1024);
    const offersAdoption = Object.hasOwn(result, "adoptable_id");
    const offersTest = Object.hasOwn(result, "session_test");
    exact(result, ["ok", "schema", "host", "sessions", ...(offersAdoption ? ["adoptable_id"] : []),
      ...(offersTest ? ["session_test"] : [])]);
    if (result.schema !== "tokengold.agent.game-sessions.v1" || !gameHost(result.host)
      || !Array.isArray(result.sessions) || result.sessions.length > 65
      || (offersTest && result.session_test !== true)
      || (offersAdoption && (this.#sessionTicket === null || result.host !== "codex" || !validId(result.adoptable_id)))) {
      throw error("agent_response_invalid");
    }
    for (const session of result.sessions) {
      exact(session, ["key", "session_id", "state"]);
      if (!gameKey(session.key) || !gameId(session.session_id)
        || !["saved", "awaiting_first_turn", "resume_pending"].includes(session.state)) throw error("agent_response_invalid");
    }
    this.#assertCurrent(epoch);
    this.#gameCatalog = { host: result.host, sessions: result.sessions,
      ...(offersAdoption && { adoptableId: result.adoptable_id }), ...(offersTest && { canTest: true }) };
  }
  async connectGameSession(selection, { automatic = false } = {}) {
    if (!this.#grant || !this.#gameCatalog || this.#capabilities?.game_sessions !== true) return;
    const allowed = this.#gameCatalog.adoptableId ? selection === "adopt"
      : selection === "new" || this.#gameCatalog.sessions.some(session => session.key === selection);
    if (!allowed) return;
    const epoch = this.#start("connecting", false, 3);
    if (epoch === null) return;
    try { await this.#openHost(epoch, selection, automatic ? "system" : "manual"); }
    catch (failure) { this.#fail(failure, epoch); }
  }
  async retryGameSession() {
    const retry = this.#writerRetry;
    if (!retry || !this.snapshot().writerRetryId) return;
    const epoch = this.#start("connecting", false, 3);
    if (epoch === null) return;
    try {
      await this.#discover(epoch);
      this.#assertCurrent(epoch);
      if (!this.#grant || !this.#capabilities?.game_sessions) throw error("agent_grant_rejected");
      await this.#readGameSessions(epoch);
      await this.#openHost(epoch, retry.selection, "manual", retry.id);
    } catch (failure) { this.#fail(failure, epoch); }
  }
  async #openHost(epoch, selection = undefined, type = "manual", retryId = undefined) {
    const legacy = selection === undefined;
    const fromGameLink = selection === "adopt";
    const expectedSessionId = fromGameLink ? this.#gameCatalog.adoptableId
      : this.#gameCatalog?.sessions.find(session => session.key === selection)?.session_id ?? null;
    if (retryId !== undefined && (this.#gameCatalog.host !== "codex" || retryId !== expectedSessionId
      || fromGameLink !== !!this.#gameCatalog.adoptableId)) throw error("agent_game_session_not_found");
    const operation = legacy ? "host.connect" : "game_session.connect";
    const challenge = await this.#challenge(operation, epoch);
    let result;
    try {
      result = await this.#request(legacy ? "/v1/host/connect" : "/v1/game-sessions/connect", {
        schema: "tokengold.agent." + operation + ".v1", ...challenge,
        ...(legacy ? {} : { selection }), ...(retryId !== undefined && { retry_session_id: retryId }),
      }, epoch, true, ACTIVATE_MS);
    } catch (failure) {
      if (failure instanceof WriterBusy && this.#current(epoch) && this.#gameCatalog?.host === "codex"
        && validId(expectedSessionId) && !this.#activationId && !this.#seatCleanupRequired) {
        this.#writerRetry = { id: expectedSessionId, selection };
      }
      throw failure;
    }
    const hasDetails = result.schema === "tokengold.agent.host.connection.v4";
    const hasSettings = hasDetails || result.schema === "tokengold.agent.host.connection.v3";
    const hasSummary = hasSettings || result.schema === "tokengold.agent.host.connection.v2";
    exact(result, ["ok", "schema", "connection_id", "state", ...(hasSummary ? ["companion"] : []),
      ...(hasSettings ? ["model_settings"] : []), ...(hasDetails ? ["source_session_label"] : [])]);
    if (this.#sessionTicket !== null && !hasSettings) throw error("agent_session_binding_unavailable");
    if (hasSettings) {
      const settings = result.model_settings;
      exact(settings, ["source", "model", "reasoning_effort"]);
      const defaultSource = this.#sessionTicket === null ? "host_default" : "bound_session";
      const followsGame = !legacy && expectedSessionId !== null && settings.source === "game_session";
      if ((fromGameLink ? !followsGame : !followsGame && settings.source !== defaultSource)
        || [settings.model, settings.reasoning_effort].some(value =>
          value !== null && (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,127}$/.test(value)))) throw error("agent_response_invalid");
    }
    if ((!hasSummary && result.schema !== "tokengold.agent.host.connection.v1") || !validId(result.connection_id)
      || result.state !== "connected") throw error("agent_response_invalid");
    if (hasSummary) {
      exact(result.companion, ["host", "profile"]);
      const allowedHosts = legacy ? ["codex", "claude_code", "api", "unknown"] : ["codex", "claude_code", "unknown"];
      if (!allowedHosts.includes(result.companion.host)
        || !["default", "saved", "unknown"].includes(result.companion.profile)) throw error("agent_response_invalid");
    }
    if (hasDetails) {
      const label = result.source_session_label;
      const followsSession = result.model_settings.source !== "host_default";
      if (!followsSession ? label !== null : result.companion.host !== "codex" || typeof label !== "string"
        || !label.trim() || label.length > 160 || /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(label)) {
        throw error("agent_response_invalid");
      }
    }
    this.#companion = hasSummary ? { connectionId: result.connection_id, ...result.companion, settings: result.model_settings,
      sourceSessionLabel: result.source_session_label } : null;
    if (!legacy) {
      await this.#readGameSessions(epoch);
      this.#gameAssignment = { id: result.connection_id, type };
    }
    await this.#status(epoch, { connectionId: result.connection_id, expectedSessionId });
  }
  async #pause(epoch, ms) {
    const signal = this.#controller.signal;
    await new Promise(resolve => {
      const finish = () => { this.#clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
      const timer = this.#setTimeout(finish, ms);
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });
    this.#assertCurrent(epoch);
  }
  async waitForApproval() {
    if (!this.#pair || this.#view.busy || this.#closed) return;
    const approvalUrl = this.#view.approvalUrl;
    const epoch = this.#start("waiting", true, 2);
    if (epoch === null) return;
    this.#emit({ approvalUrl });
    try {
      for (;;) {
        try { await this.#complete(epoch); return; }
        catch (failure) { if (failure.code !== "agent_pairing_pending") throw failure; }
        await this.#pause(epoch, 1_000);
      }
    } catch (failure) { this.#fail(failure, epoch); }
  }
  async disconnect() {
    const epoch = this.#start("disconnecting");
    if (epoch === null) return;
    try {
      if (!this.#grant) {
        this.cancel("本页已停止连接；持久授权请在本机设备管理页关闭。");
        return;
      }
      if (!this.#disconnectBody) {
        const challenge = await this.#request("/v1/challenges", {
          schema: "tokengold.agent.challenge.request.v1", request_id: this.#uuid(), operation: "origin.disconnect",
        }, epoch, true);
        this.#assertCurrent(epoch);
        exact(challenge, ["ok", "schema", "challenge_id", "nonce", "operation", "expires_at"]);
        if (challenge.schema !== "tokengold.agent.challenge.v1" || challenge.operation !== "origin.disconnect"
          || !validId(challenge.challenge_id) || typeof challenge.nonce !== "string" || !SECRET.test(challenge.nonce)) {
          throw error("agent_response_invalid");
        }
        expiresAt(challenge.expires_at, this.#now(), 30_000);
        this.#disconnectBody = { schema: "tokengold.agent.origin.disconnect.v1", operation_id: this.#uuid(),
          challenge_id: challenge.challenge_id, nonce: challenge.nonce };
      }
      const result = await this.#request("/v1/origin/disconnect", this.#disconnectBody, epoch, true);
      this.#assertCurrent(epoch);
      exact(result, ["ok", "state", "cleanup_ok"]);
      if (result.state !== "inactive" || result.cleanup_ok !== true) throw error("agent_response_invalid");
      this.#seatCleanupRequired = false;
      this.#forgetGrant(); this.#pair = null;
      this.#emit({ state: "disconnected", busy: false, reachable: false, approved: false, seat: "unknown",
        checkedAt: this.#now(), error: "", approvalUrl: null });
    } catch (failure) {
      // 断开响应丢失后再次请求可能被拒绝，说明旧grant已不能使用，但不推断持久来源已删除。
      this.#fail(failure, epoch, { disconnect: true });
    }
  }
  async #profileOperation(operation, fields) {
    const approved = this.snapshot().approved;
    const epoch = this.#start(`profile_${operation}`, true);
    if (epoch === null) throw error("agent_driver_busy");
    try {
      if (!approved || !this.#grant) throw error("agent_grant_rejected");
      const historical = operation === "read" && Object.hasOwn(fields, "revision");
      if (historical && (!this.#profileId || this.#profileId !== fields.profileId
        || this.#profileRevision !== fields.expectedRevision)) throw new ProfileConflict();
      if (historical && (!Number.isSafeInteger(fields.revision) || fields.revision < 1
        || fields.revision > this.#profileRevision)) throw error("agent_profile_invalid");
      let content;
      if (operation !== "read") {
        if (!Number.isSafeInteger(fields.expectedRevision) || fields.expectedRevision < 0
          || fields.expectedRevision > 64) throw error("agent_profile_invalid");
        if (this.#profileRevision !== null && fields.expectedRevision !== this.#profileRevision) {
          throw new ProfileConflict();
        }
        if (operation === "save") content = validateProfileContent(fields.content);
        else if (!Number.isSafeInteger(fields.revision) || fields.revision < 1
          || fields.revision > fields.expectedRevision) throw error("agent_profile_invalid");
      }
      const body = historical
        ? { schema: "tokengold.agent.profile.read.v2", request_id: this.#uuid(), profile_id: fields.profileId,
          expected_revision: fields.expectedRevision, revision: fields.revision }
        : operation === "read"
        ? { schema: "tokengold.agent.profile.read.v1", request_id: this.#uuid() }
        : { schema: `tokengold.agent.profile.${operation}.v1`,
          ...await this.#challenge(`profile.${operation}`, epoch), expected_revision: fields.expectedRevision,
          ...(operation === "save" ? { content } : { revision: fields.revision }) };
      if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 32 * 1024) throw error("agent_profile_invalid");
      const result = await this.#request(`/v1/profile/${operation}`, body, epoch, true, HTTP_MS, 32 * 1024);
      exact(result, ["ok", "schema", "profile"]);
      if (result.schema !== "tokengold.agent.profile.result.v1"
        || (operation !== "read" && result.profile === null)) throw error("agent_response_invalid");
      let profile;
      try { profile = result.profile === null ? null : validateProfile(result.profile); }
      catch { throw error("agent_response_invalid"); }
      if (historical && (profile?.profile_id !== fields.profileId || profile.revision !== fields.revision)) {
        throw error("agent_response_invalid");
      }
      if (operation !== "read" && (profile.revision !== fields.expectedRevision + 1
        || (this.#profileId !== null && profile.profile_id !== this.#profileId)
        || (content && JSON.stringify(profile.content) !== JSON.stringify(content)))) throw error("agent_response_invalid");
      await this.#status(epoch);
      this.#assertCurrent(epoch);
      if (historical) return profile;
      this.#profileId = profile?.profile_id ?? null;
      this.#profileRevision = profile?.revision ?? 0;
      if (this.#companion && this.#companion.connectionId === this.#hostConnectionId) {
        this.#companion.profile = profile ? "saved" : "default";
      }
      this.#emit({});
      this.#assertCurrent(epoch);
      return profile;
    } catch (failure) {
      if (failure instanceof ProfileConflict && this.#current(epoch)) {
        // Revalidate this grant only. Do not replay a write, read the new
        // profile, or advance the editor's baseline on the user's behalf.
        try { await this.#status(epoch); this.#assertCurrent(epoch); }
        catch (statusFailure) { this.#fail(statusFailure, epoch); throw statusFailure; }
      } else this.#fail(failure, epoch);
      throw failure;
    }
  }
  readProfile() { return this.#profileOperation("read", {}); }
  readProfileRevision(revision, { profileId, expectedRevision } = {}) {
    return this.#profileOperation("read", { revision, profileId, expectedRevision });
  }
  saveProfile(content, { expectedRevision } = {}) {
    return this.#profileOperation("save", { content, expectedRevision });
  }
  restoreProfile(revision, { expectedRevision } = {}) {
    return this.#profileOperation("restore", { revision, expectedRevision });
  }
  async revokeSeat() {
    const activationId = this.#activationId;
    const epoch = this.#start("revoking", true);
    if (epoch === null) throw error("agent_driver_busy");
    try {
      if (!this.#grant || !activationId) throw error("agent_activation_rejected");
      const challenge = await this.#challenge("seat.revoke", epoch);
      const result = await this.#request("/v1/seats/revoke", {
        schema: "tokengold.agent.seat.revoke.v1", ...challenge, activation_id: activationId,
      }, epoch, true, ACTIVATE_MS);
      exact(result, ["ok", "state", "cleanup_ok"]);
      if (result.state !== "inactive" || result.cleanup_ok !== true) throw error("agent_response_invalid");
      this.#assertCurrent(epoch);
      this.#seatCleanupRequired = false;
      this.#activationId = null;
      this.#seatPolicy = null;
      await this.#status(epoch);
      this.#assertCurrent(epoch);
      if (this.#activationId !== null || this.#view.seat !== "inactive") throw error("agent_response_invalid");
      return true;
    } catch (failure) { this.#fail(failure, epoch); throw failure; }
  }
  // Keep preference reads out of snapshot(). The page checks this before
  // any table side effects, even when the Settings panel has not mounted.
  budgetIssue() { return budgetIssue(this.snapshot()); }
  async activateSeat(connection, { profileBinding } = {}) {
    const occupied = this.#seatCleanupRequired || this.#activationId !== null;
    const epoch = this.#start("activating", true);
    if (epoch === null) return;
    try {
      if (occupied) throw error("agent_driver_in_use");
      const binding = profileBinding === undefined ? undefined : validateProfileBinding(profileBinding);
      const preference = readUsagePreference();
      if (preference.invalid) throw error("agent_invalid_configuration");
      if (unsupportedPolicy(preference, this.#usageSupported, this.#capabilities?.reserve)) throw error("agent_protocol_incompatible");
      const policy = this.#usageSupported ? preference.policy : undefined;
      if (!this.#grant || !object(connection) || Object.keys(connection).length !== 3
        || connection.schema !== "tokengame.model-connection.v1"
        || typeof connection.table_origin !== "string" || typeof connection.model_token !== "string"
        || connection.model_token.length < 32 || connection.model_token.length > 256) {
        throw error("agent_invalid_configuration");
      }
      const challenge = await this.#challenge("seat.activate", epoch);
      this.#assertCurrent(epoch);
      if (!this.#grant || this.#grant.expires <= this.#now()) throw error("agent_grant_rejected");
      this.#seatCleanupRequired = true;
      this.#seatPolicy = policy ?? null;
      const result = await this.#request("/v1/seats/activate", {
        schema: "tokengold.agent.seat.activate.v1", ...challenge, connection,
        ...(policy && { usage_policy: policy }),
        ...(binding ? { profile_binding: binding } : {}),
      }, epoch, true, ACTIVATE_MS);
      exact(result, ["ok", "schema", "activation_id", "state", ...(binding ? ["profile_revision"] : [])]);
      if (result.schema !== "tokengold.agent.seat.activation.v1" || !validId(result.activation_id)
        || (binding && result.profile_revision !== binding.revision)
        || !["material_accepted_waiting_driver", "active"].includes(result.state)) {
        throw error("agent_response_invalid");
      }
      await this.#status(epoch, { activationId: result.activation_id, profileRevision: binding?.revision ?? null, expectedUsage: policy });
    } catch (failure) { this.#fail(failure, epoch); }
  }
  async resumeSeat(connection) {
    const before = this.snapshot();
    const epoch = this.#start("resuming", true);
    if (epoch === null) throw error("agent_driver_busy");
    try {
      if (!before.approved) throw error("agent_grant_rejected");
      if (!before.seatRecovery) throw error("agent_recovery_unsupported");
      if (before.seatSlotOccupied) throw error("agent_driver_in_use");
      exact(connection, ["schema", "table_origin", "model_token"]);
      if (connection.schema !== "tokengame.model-connection.v1" || typeof connection.table_origin !== "string"
        || typeof connection.model_token !== "string" || connection.model_token.length < 32
        || connection.model_token.length > 256) throw error("agent_invalid_configuration");
      const payload = { schema: connection.schema, table_origin: connection.table_origin, model_token: connection.model_token };
      const challenge = await this.#challenge("seat.resume", epoch);
      this.#assertCurrent(epoch);
      this.#seatCleanupRequired = true;
      const result = await this.#request("/v1/seats/resume", {
        schema: "tokengold.agent.seat.resume.v1", ...challenge, connection: payload,
      }, epoch, true);
      const hasProfile = Object.hasOwn(result, "profile_revision");
      exact(result, ["ok", "schema", "activation_id", "state", ...(hasProfile ? ["profile_revision"] : [])]);
      if (result.schema !== "tokengold.agent.seat.activation.v1" || !validId(result.activation_id)
        || !["material_accepted_waiting_driver", "active"].includes(result.state)
        || (hasProfile && (!Number.isSafeInteger(result.profile_revision) || result.profile_revision < 1
          || result.profile_revision > 64))) throw error("agent_response_invalid");
      await this.#status(epoch, { activationId: result.activation_id, profileRevision: result.profile_revision ?? null, clearTestProof: true });
      this.#assertCurrent(epoch);
      return true;
    } catch (failure) { this.#fail(failure, epoch); throw failure; }
  }
  async #confirmAiTest(epoch, result, { connectionId, activationId, sessionId = null, expectedTestId = null, requestText }) {
    const device = connectionId !== null;
    const responseLimit = sessionId !== null && this.#companion?.host === "codex"
      ? CODEX_SESSION_TEST_RESPONSE_MS : AI_RESPONSE_MS;
    exact(result, ["ok", "schema", "status", "visibility", "text", "test_id", "response_elapsed_ms", "runtime",
      ...(device ? ["scope", "connection_id"] : [])]);
    if (result.ok !== true || result.schema !== `tokengold.agent.ai.test.result.v${device ? 2 : 1}` || result.status !== "completed"
      || (device && (result.scope !== "device" || result.connection_id !== connectionId))
      || (expectedTestId !== null && result.test_id !== expectedTestId)
      || result.visibility !== "private" || !validId(result.test_id)
      || typeof result.text !== "string" || !result.text.trim() || result.text.length > AI_TEXT_CODE_UNITS
      || !Number.isSafeInteger(result.response_elapsed_ms) || result.response_elapsed_ms < 0
      || result.response_elapsed_ms > responseLimit) throw error("agent_response_invalid");
    exact(result.runtime, RUNTIME_KEYS);
    if (RUNTIME_KEYS.some(key => typeof result.runtime[key] !== "string"
      || result.runtime[key].trim().length === 0 || result.runtime[key].length > 256
      || /[\0\r\n]/.test(result.runtime[key]))) throw error("agent_response_invalid");
    const knownIds = [result.test_id, connectionId, activationId, this.#grant?.id].filter(validId);
    if (knownIds.some(id => result.text.toLowerCase().includes(id.toLowerCase()))) throw error("agent_response_invalid");
    const receipt = { scope: device ? "device" : "seat", text: result.text,
      response_elapsed_ms: result.response_elapsed_ms, runtime: { ...result.runtime },
      ...(sessionId !== null && { inGameSession: true,
        ...(typeof requestText === "string" && { requestText }) }) };
    await this.#status(epoch, device ? { connectionId, expectedSessionId: sessionId, testId: result.test_id, receipt }
      : { activationId, aiTest: true, receipt });
    this.#assertCurrent(epoch);
    if (!this.#grant || this.#grant.expires <= this.#now()) throw error("agent_grant_rejected");
    return receipt;
  }
  async testGameSession(message = undefined) {
    const view = this.snapshot();
    const connectionId = this.#hostConnectionId, sessionId = view.gameSession?.session_id;
    if (!view.deviceDriverReady || !connectionId || !sessionId) return null;
    const epoch = this.#start("testing", true, 4, true);
    if (epoch === null) return null;
    try {
      if (!this.#gameCatalog) await this.#readGameSessions(epoch);
      if (this.#gameCatalog?.canTest !== true) throw error("agent_game_sessions_unavailable");
      const challenge = await this.#challenge("game_session.test", epoch);
      const totalBudget = view.companion?.host === "codex" ? CODEX_SESSION_TEST_MS : AI_TEST_MS;
      const deadline = this.#elapsedNow() + totalBudget;
      const started = await this.#request("/v1/game-sessions/test", {
        schema: "tokengold.agent.game_session.test.v1", ...challenge, connection_id: connectionId,
        ...(message !== undefined && { message }),
      }, epoch, true);
      const testId = challenge.operation_id;
      let result = started;
      for (;;) {
        const done = result.status === "completed";
        exact(result, ["ok", "schema", "test_id", "connection_id", "session_id", "status", ...(done ? ["receipt"] : [])]);
        if (result.ok !== true || result.schema !== "tokengold.agent.game-session-test.v1"
          || result.test_id !== testId || result.connection_id !== connectionId || result.session_id !== sessionId
          || (!done && result.status !== "waiting")) throw error("agent_response_invalid");
        if (done) return await this.#confirmAiTest(epoch, result.receipt, {
          connectionId, activationId: this.#activationId, sessionId, expectedTestId: testId, requestText: message,
        });
        if (!this.#sessionTestWaiting) {
          this.#sessionTestWaiting = true;
          this.#emit({});
        }
        await this.#pause(epoch, SESSION_TEST_POLL_MS);
        const remaining = Math.floor(deadline - this.#elapsedNow());
        if (remaining < 1) throw error("agent_game_session_test_timeout");
        try {
          result = await this.#request("/v1/game-sessions/test-status", {
            schema: "tokengold.agent.game-session-test.status.v1", test_id: testId,
          }, epoch, true, Math.min(HTTP_MS, remaining), AI_TEST_BODY_BYTES);
        } catch (failure) {
          // Retry reads only. Uncertain delivery never starts a second turn.
          if (failure.code !== "agent_unreachable") throw failure;
        }
      }
    } catch (failure) {
      if (!this.#current(epoch)) return null;
      this.#sessionTestError = ({
        agent_ai_test_failed: "当前游戏会话的测试未确认有效回复。可先打开会话查看这次测试。",
        agent_game_sessions_unavailable: "本机助手版本暂不支持测试游戏会话。请更新助手后重试。",
        agent_unreachable: "没能确认测试是否送达。请先查看游戏会话中的测试消息。",
      })[failure.code] ?? MESSAGES[failure.code] ?? MESSAGES.agent_request_failed;
      try { await this.#status(epoch); }
      catch { this.#fail(failure, epoch); }
      return null;
    }
  }
  async testAiResponse() {
    const readiness = this.snapshot();
    const device = readiness.deviceDriverReady;
    const connectionId = this.#hostConnectionId;
    const activationId = this.#activationId;
    const epoch = this.#start("testing", true, device ? 4 : null);
    if (epoch === null) return null;
    try {
      if (!this.#grant || (device ? !connectionId : !readiness.driverReady || !activationId)) {
        throw error("agent_driver_not_ready");
      }
      const challenge = await this.#challenge("ai.test", epoch);
      const result = await this.#request("/v1/ai/test", {
        schema: "tokengold.agent.ai.test.v1", ...challenge,
      }, epoch, true, AI_TEST_MS, AI_TEST_BODY_BYTES);
      return await this.#confirmAiTest(epoch, result, { connectionId: device ? connectionId : null, activationId });
    } catch (failure) {
      if (!this.#current(epoch)) return null;
      const apiSeat = device && readiness.companion?.host === "api" && activationId
        && readiness.seat === "active" && this.#grant;
      if (!apiSeat || ["agent_grant_rejected", "agent_origin_rejected"].includes(failure.code)) {
        this.#fail(failure, epoch);
        return null;
      }
      // Only re-read our own local status. Never replay a paid test or reuse a
      // previous successful receipt, even when the reply was lost in transit.
      this.#deviceProof = null;
      this.#privateTest = null;
      this.#sessionTestError = failure.code === "agent_unreachable"
        ? "未确认这次私测的回复，可能已计费。请先核对调用记录。"
        : failure.code === "agent_driver_in_use" ? "正在处理牌桌请求，这次没有发出私测。"
        : MESSAGES[failure.code] ?? MESSAGES.agent_request_failed;
      try { await this.#status(epoch, { connectionId }); }
      catch (statusFailure) { this.#fail(statusFailure, epoch, { statusCheck: true }); }
      return null;
    }
  }
  cancel(message = "") {
    this.#writerRetry = null;
    ++this.#epoch;
    this.#usagePending = false;
    this.#setupStep = null;
    this.#sessionTestError = ""; this.#sessionTestWaiting = false;
    this.#controller?.abort();
    this.#statusRead = null;
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
    this.#pair = null;
    this.#deviceProof = null; this.#privateTest = null; this.#hostConnectionId = null;
    this.#clearTimeout(this.#freshTimer); this.#freshTimer = null;
    if (!this.#grant) { this.#clearTimeout(this.#expiryTimer); this.#expiryTimer = null; }
    this.#emit({ state: "idle", busy: false, reachable: false, approved: false, seat: "unknown",
      driverReady: false, aiReady: false,
      deviceDriverReady: false, deviceAiReady: false, hostState: "unknown",
      checkedAt: null, approvalUrl: null, error: message });
  }
  close() {
    this.cancel(); this.#closed = true; this.#forgetGrant();
    this.#onChange = () => {};
  }
}
