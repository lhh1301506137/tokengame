// 设置页的本机控制面。构造和读取快照没有网络、存储或宿主副作用。
import { validateProfile, validateProfileContent, validateProfileBinding } from "./ai-studio.mjs";
const DEFAULT_ORIGIN = "http://127.0.0.1:7810";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET = /^[A-Za-z0-9_-]{43,128}$/;
const HTTP_MS = 5_000, BODY_BYTES = 8 * 1024, PAIR_MS = 120_000, FRESH_MS = 30_000;
const STATUS_REFRESH_MS = 20_000;
// Private results may carry 4096 UTF-16 units plus bounded runtime metadata.
// Other control-plane responses retain the smaller 8 KiB envelope.
const AI_TEXT_CODE_UNITS = 4096, AI_TEST_BODY_BYTES = 32 * 1024;
// Transport envelopes include setup/cleanup, independently of the 25s model deadline.
const ACTIVATE_MS = 60_000 + 3_000 + 2_000 + HTTP_MS;
const AI_TEST_MS = 60_000 + 25_000 + 2_000 + HTTP_MS;
const RUNTIME_KEYS = ["host", "model", "model_provider", "reasoning_effort", "source"];
const error = (code) => Object.assign(new Error(code), { code });
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" && UUID.test(id);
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
const MESSAGES = Object.freeze({
  agent_unreachable: "未能连接本机助手。请确认它已运行，并允许浏览器访问本地网络；也可展开高级手动连接。",
  agent_response_invalid: "本机助手返回了无法识别的结果，请检查版本后重试。",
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
  agent_driver_not_ready: "Codex 尚未就绪，请先点击连接我的 Codex。",
  agent_driver_in_use: "本机 Codex 正被其他连接使用，请先结束该连接后重试。",
  agent_driver_busy: "本机 AI 正在处理另一项工作，请完成后再试。",
  agent_driver_failed: "Codex 游戏任务连接失败，请检查本机配置后重试。",
  agent_driver_invalid: "本机 Codex 驱动版本不兼容，请更新 TokenGame。",
  agent_managed_package_unavailable: "本机受管程序包缺失、已变化或与当前版本不符。请重新构建并配置程序包；反复点击连接无法修复。",
  agent_managed_capacity: "本机退出回执已满，AI 尚未启动。请先正常停止 Agent，再运行 npm run agent:maintain -- archive-confirmed；坏记录和未知状态不会被删除。手动打牌不受影响。",
  agent_task_binding_mismatch: "原游戏任务与当前本机配置不匹配。已保留历史，请核对启动配置；不要删除任务文件或反复重连。",
  agent_cleanup_failed: "本机 AI 任务清理结果未确认，暂不允许重新连接。达到输出上限等故障可能需要人工核查；归档回执不会解除此状态，请勿删除锁或任务记录。手动打牌仍可继续。",
  agent_table_command_failed: "牌桌连接暂时不可用，AI 回合已安全停止。",
  agent_ai_test_failed: "AI 私有测试未完成；牌桌不会显示这次测试内容。",
  agent_invalid_configuration: "本机助手配置无效，请检查 TokenGame 版本。",
  agent_unavailable: "本机助手正在关闭，请重新启动后检查。",
  agent_disconnect_uncertain: "断开结果尚未确认。请再次断开，或打开本机设备管理页关闭连接。",
  agent_request_failed: "本机助手拒绝了本次操作，请检查连接后重试。",
  agent_profile_invalid: "档案格式或内容超出限制；编辑内容已保留，请检查字数、继承选项与行为范围。",
  agent_profile_conflict: "本机档案版本已变化。编辑内容已保留，请显式重新读取后再保存。",
  agent_profile_capacity: "本机档案历史已达容量上限，未删除旧版本，也未保存此次修改。",
  agent_profile_binding_mismatch: "本席配置与档案不一致。请撤销本席连接，再重新读取档案并连接。",
  agent_activation_rejected: "本席连接已变化，请重新检查，确认撤销后再连接。",
  agent_recovery_unsupported: "本机助手尚不支持恢复本席，请更新 TokenGold；没有重建或替换原任务。",
});

export class AgentConnection {
  #fetch; #crypto; #origin; #now; #elapsedNow; #setTimeout; #clearTimeout; #onChange;
  #controller = null; #epoch = 0; #pair = null; #grant = null; #boot = null; #capabilities = null;
  #expiryTimer = null; #freshTimer = null; #closed = false; #disconnectBody = null;
  #autoRefresh; #statusTimer = null; #statusRead = null;
  #activationId = null; #hostConnectionId = null; #deviceProof = null; #privateTest = null;
  // A sent activation may start a driver even if its response is lost. Only a
  // positive local cleanup receipt releases this fence; status is not cleanup.
  #seatCleanupRequired = false;
  #profileId = null; #profileRevision = null;
  #view = { state: "idle", busy: false, reachable: false, approved: false,
    seat: "unknown", hostState: "unknown", checkedAt: null, error: "", approvalUrl: null };

  constructor({ fetchImpl = globalThis.fetch?.bind(globalThis), cryptoImpl = globalThis.crypto,
    agentOrigin = DEFAULT_ORIGIN, now = Date.now, setTimeoutImpl = globalThis.setTimeout?.bind(globalThis),
    clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis), onChange = () => {}, autoRefresh = false } = {}) {
    const url = new URL(agentOrigin);
    if (url.origin !== agentOrigin || url.protocol !== "http:" || url.hostname !== "127.0.0.1"
      || !url.port || url.username || url.password || typeof fetchImpl !== "function" || typeof autoRefresh !== "boolean") {
      throw error("agent_response_invalid");
    }
    this.#origin = agentOrigin; this.#fetch = fetchImpl; this.#crypto = cryptoImpl;
    this.#autoRefresh = autoRefresh;
    this.#now = now;
    this.#elapsedNow = now === Date.now ? globalThis.performance.now.bind(globalThis.performance) : now;
    this.#setTimeout = setTimeoutImpl; this.#clearTimeout = clearTimeoutImpl; this.#onChange = onChange;
  }
  snapshot() {
    const fresh = this.#view.checkedAt !== null && this.#now() - this.#view.checkedAt < FRESH_MS;
    const approved = this.#view.approved && this.#grant !== null && this.#grant.expires > this.#now()
      && fresh;
    return Object.freeze({ ...this.#view,
      reachable: this.#view.reachable && fresh,
      approved,
      profileRevision: this.#profileRevision,
      canRevokeSeat: this.#grant !== null && this.#activationId !== null,
      seatSlotOccupied: this.#seatCleanupRequired || this.#activationId !== null,
      seatProfileRevision: approved && !this.#view.busy ? this.#view.seatProfileRevision ?? null : null,
      driverReady: approved && !this.#view.busy && this.#view.driverReady === true,
      aiReady: approved && !this.#view.busy && this.#view.aiReady === true,
      deviceConnection: this.#capabilities?.device_connection === true,
      seatRecovery: this.#capabilities?.seat_recovery === true,
      autoSeatBinding: approved && !this.#view.busy && this.#capabilities?.auto_seat_binding === true,
      hostState: approved && !this.#view.busy ? this.#view.hostState : "unknown",
      deviceDriverReady: approved && !this.#view.busy && this.#view.deviceDriverReady === true,
      deviceAiReady: approved && !this.#view.busy && this.#view.deviceAiReady === true,
      privateTest: approved && !this.#view.busy && this.#privateTest
        ? { ...this.#privateTest, runtime: { ...this.#privateTest.runtime } } : null,
      canDisconnect: this.#grant !== null || this.#view.approved,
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
  #start(state, preservePair = false) {
    if (this.#closed || this.#view.busy) return null;
    // Read-only monitoring never owns the UI operation slot. Human operations
    // preempt it, including cleanup, and the epoch rejects any late response.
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
    this.#emit({ state, busy: true, approved: false, error: "", approvalUrl: null });
    return epoch;
  }
  #forgetGrant() {
    this.#grant = null;
    this.#capabilities = null;
    this.#view.driverReady = false;
    this.#view.aiReady = false;
    this.#activationId = null;
    this.#profileId = null; this.#profileRevision = null;
    this.#view.seatProfileRevision = null;
    this.#hostConnectionId = null; this.#deviceProof = null; this.#privateTest = null;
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
  #armStatusTimer(epoch) {
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
    if (!this.#autoRefresh || !this.#current(epoch) || !this.#grant || this.#grant.expires <= this.#now()) return;
    this.#statusTimer = this.#setTimeout(() => {
      this.#statusTimer = null;
      void this.#refreshStatus(epoch);
    }, STATUS_REFRESH_MS);
  }
  async #refreshStatus(epoch) {
    if (!this.#current(epoch) || !this.#grant || this.#grant.expires <= this.#now()
      || this.#view.busy || this.#statusRead) return;
    const read = { epoch };
    this.#statusRead = read;
    try {
      // No discover/pair/connect/activate/test, and no grant renewal. Retain the
      // original freshness deadline until a validated current reply arrives.
      await this.#status(epoch);
    } catch (failure) {
      this.#fail(failure, epoch);
      // Only transport failure retries this read. Invalid protocol, revoked
      // grants, and every foreground operation remain stopped for user action.
      if (failure?.code === "agent_unreachable") this.#armStatusTimer(epoch);
    } finally {
      if (this.#statusRead === read) this.#statusRead = null;
    }
  }
  #fail(failure, epoch, { disconnect = false } = {}) {
    if (!this.#current(epoch)) return;
    const code = failure?.code;
    if (["agent_grant_rejected", "agent_origin_rejected"].includes(code)) this.#forgetGrant();
    this.#pair = null;
    this.#deviceProof = null; this.#privateTest = null; this.#hostConnectionId = null;
    this.#clearTimeout(this.#freshTimer); this.#freshTimer = null;
    this.#clearTimeout(this.#statusTimer); this.#statusTimer = null;
    if (!this.#grant) { this.#clearTimeout(this.#expiryTimer); this.#expiryTimer = null; }
    this.#emit({ state: "error", busy: false, approved: false, seat: "unknown", approvalUrl: null,
      driverReady: false, aiReady: false,
      deviceDriverReady: false, deviceAiReady: false, hostState: "unknown",
      reachable: code === "agent_unreachable" ? false : this.#view.reachable,
      error: disconnect ? MESSAGES.agent_disconnect_uncertain : (MESSAGES[code] ?? MESSAGES.agent_request_failed) });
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
        throw error(Object.hasOwn(MESSAGES, result.code) ? result.code : "agent_request_failed");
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
    const result = await this.#request("/v1/discovery", undefined, epoch);
    this.#assertCurrent(epoch);
    exact(result, ["ok", "schema", "protocol", "agent_version", "boot_id", "origin_state", "capabilities"]);
    if (result.schema !== "tokengold.agent.discovery.v1" || !validId(result.boot_id)
      || typeof result.agent_version !== "string" || result.agent_version.length > 64
      || !["approved", "approval_required"].includes(result.origin_state)) throw error("agent_response_invalid");
    exact(result.protocol, ["min", "max"]);
    const deviceConnection = Object.hasOwn(result.capabilities ?? {}, "device_connection");
    const autoSeatBinding = Object.hasOwn(result.capabilities ?? {}, "auto_seat_binding");
    const seatRecovery = Object.hasOwn(result.capabilities ?? {}, "seat_recovery");
    exact(result.capabilities, ["seat_activation", "driver", "ai_test", ...(deviceConnection ? ["device_connection"] : []),
      ...(autoSeatBinding ? ["auto_seat_binding"] : []), ...(seatRecovery ? ["seat_recovery"] : [])]);
    if (result.protocol.min !== 1 || result.protocol.max !== 1
      || result.capabilities.seat_activation !== true
      || typeof result.capabilities.driver !== "boolean" || typeof result.capabilities.ai_test !== "boolean"
      || (result.capabilities.ai_test && !result.capabilities.driver)
      || (seatRecovery && typeof result.capabilities.seat_recovery !== "boolean")
      || (autoSeatBinding && (typeof result.capabilities.auto_seat_binding !== "boolean"
        || (result.capabilities.auto_seat_binding && result.capabilities.device_connection !== true)))
      || (deviceConnection && (typeof result.capabilities.device_connection !== "boolean"
        || result.capabilities.device_connection !== result.capabilities.driver))) {
      throw error("agent_protocol_incompatible");
    }
    if (this.#boot !== result.boot_id) this.#forgetGrant();
    this.#capabilities = result.capabilities;
    this.#boot = result.boot_id;
    this.#emit({ reachable: true });
    return result;
  }
  async #status(epoch, { activationId = null, aiTest = false, connectionId = null, testId = null, receipt = null,
    profileRevision = undefined, clearTestProof = false } = {}) {
    const result = await this.#request(activationId !== null ? "/v1/diagnostics/check" : "/v1/status", {
      schema: "tokengold.agent.status.request.v1", request_id: this.#uuid(),
    }, epoch, true);
    this.#assertCurrent(epoch);
    const v2 = result.schema === "tokengold.agent.status.v2";
    exact(result, ["ok", "schema", "boot_id", "agent", "device", "seat", "gates", "manual_fallback",
      ...(v2 ? ["host_connection"] : [])]);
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
    if (["validating", "material_accepted_waiting_driver", "active"].includes(seat)) {
      const hasProfile = Object.hasOwn(result.seat, "profile_revision");
      exact(result.seat, ["state", "activation_id", ...(hasProfile ? ["profile_revision"] : [])]);
      if (!validId(result.seat.activation_id)) throw error("agent_response_invalid");
      if (hasProfile && (!Number.isSafeInteger(result.seat.profile_revision)
        || result.seat.profile_revision < 1 || result.seat.profile_revision > 64)) throw error("agent_response_invalid");
    } else {
      exact(result.seat, ["state"]);
      if (!["inactive", "in_use"].includes(seat)) throw error("agent_response_invalid");
    }
    if (result.gates.seat_credential !== ["material_accepted_waiting_driver", "active"].includes(seat)
      || (result.gates.driver && seat !== "active")
      || (activationId !== null && result.seat.activation_id !== activationId)
      || (profileRevision !== undefined && (result.seat.profile_revision ?? null) !== profileRevision)
      || (aiTest && result.gates.ai_test !== true)) {
      throw error("agent_response_invalid");
    }
    let host = { state: "inactive", driver_ready: false, ai_test: false };
    if (v2) {
      host = result.host_connection;
      if (!object(host)) throw error("agent_response_invalid");
      if (["connecting", "connected"].includes(host.state)) {
        exact(host, ["state", "connection_id", "driver_ready", "ai_test", "test_id"]);
        if (!validId(host.connection_id) || typeof host.driver_ready !== "boolean"
          || typeof host.ai_test !== "boolean" || (host.state === "connecting" && host.driver_ready)
          || (host.ai_test && (!host.driver_ready || !validId(host.test_id)))
          || (!host.ai_test && host.test_id !== null)
          || this.#capabilities?.device_connection !== true) throw error("agent_response_invalid");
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
    if (clearTestProof && (result.gates.ai_test || host.ai_test)) throw error("agent_response_invalid");
    if (!this.#grant || this.#grant.expires <= this.#now()) throw error("agent_grant_rejected");
    const previousActivationId = this.#activationId;
    this.#activationId = result.seat.activation_id ?? null;
    this.#hostConnectionId = host.connection_id ?? null;
    if (testId !== null) this.#deviceProof = { connectionId, testId };
    const deviceAiReady = host.ai_test && this.#deviceProof?.connectionId === host.connection_id
      && this.#deviceProof?.testId === host.test_id;
    if (!deviceAiReady) this.#deviceProof = null;
    const retainPrivateTest = this.#privateTest?.scope === "device" ? deviceAiReady
      : result.gates.ai_test && previousActivationId === this.#activationId;
    this.#privateTest = receipt ?? (retainPrivateTest ? this.#privateTest : null);
    this.#emit({ state: "authorized", busy: false, reachable: true, approved: true, seat,
      seatProfileRevision: result.seat.profile_revision ?? null,
      driverReady: result.gates.driver, aiReady: result.gates.ai_test,
      hostState: v2 ? host.state : "unsupported", deviceDriverReady: host.driver_ready, deviceAiReady,
      checkedAt: this.#now(), error: "", approvalUrl: null });
    this.#assertCurrent(epoch);
    this.#armFreshTimer(epoch);
    this.#armStatusTimer(epoch);
  }
  async check() {
    const epoch = this.#start("checking");
    if (epoch === null) return;
    try {
      await this.#discover(epoch);
      this.#assertCurrent(epoch);
      if (this.#grant) await this.#status(epoch);
      else {
        this.#emit({ state: "available", busy: false, approved: false, seat: "unknown",
          checkedAt: this.#now() });
        this.#armFreshTimer(epoch);
      }
    } catch (failure) { this.#fail(failure, epoch); }
  }
  connect() { return this.#connect(true); }
  authorize() { return this.#connect(false); }
  async #connect(prepareHost) {
    const epoch = this.#start(prepareHost ? "connecting" : "authorizing");
    if (epoch === null) return;
    try {
      if (!this.#crypto?.subtle || !this.#crypto?.getRandomValues) throw error("agent_secure_context_required");
      await this.#discover(epoch);
      this.#assertCurrent(epoch);
      if (this.#grant) { await (prepareHost ? this.#connectHost(epoch) : this.#status(epoch)); return; }
      const encode = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const verifier = encode(this.#crypto.getRandomValues(new Uint8Array(32)));
      const challenge = encode(new Uint8Array(await this.#crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      this.#assertCurrent(epoch);
      const result = await this.#request("/v1/pairings/begin", {
        schema: "tokengold.agent.pair.begin.v1", request_id: this.#uuid(),
        code_challenge: challenge, challenge_method: "S256",
      }, epoch);
      this.#assertCurrent(epoch);
      exact(result, ["ok", "schema", "pairing_id", "state", "expires_at", "approval_url"]);
      if (result.schema !== "tokengold.agent.pair.pending.v1" || !validId(result.pairing_id)
        || !["pending_local_approval", "approved_origin"].includes(result.state)
        || result.approval_url !== `${this.#origin}/pair/${result.pairing_id}`) throw error("agent_response_invalid");
      this.#pair = { id: result.pairing_id, verifier, requestId: this.#uuid(), prepareHost,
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
    await (pair.prepareHost ? this.#connectHost(epoch) : this.#status(epoch));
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
  async #connectHost(epoch) {
    if (this.#capabilities?.device_connection !== true) { await this.#status(epoch); return; }
    const challenge = await this.#challenge("host.connect", epoch);
    const result = await this.#request("/v1/host/connect", {
      schema: "tokengold.agent.host.connect.v1", ...challenge,
    }, epoch, true, ACTIVATE_MS);
    exact(result, ["ok", "schema", "connection_id", "state"]);
    if (result.schema !== "tokengold.agent.host.connection.v1" || !validId(result.connection_id)
      || result.state !== "connected") throw error("agent_response_invalid");
    await this.#status(epoch, { connectionId: result.connection_id });
  }
  async waitForApproval() {
    if (!this.#pair || this.#view.busy || this.#closed) return;
    const approvalUrl = this.#view.approvalUrl;
    const epoch = this.#start("waiting", true);
    if (epoch === null) return;
    this.#emit({ approvalUrl });
    try {
      for (;;) {
        try { await this.#complete(epoch); return; }
        catch (failure) { if (failure.code !== "agent_pairing_pending") throw failure; }
        await new Promise((resolve) => {
          const signal = this.#controller.signal;
          const finish = () => { this.#clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
          const timer = this.#setTimeout(finish, 1_000);
          signal.addEventListener("abort", finish, { once: true });
          if (signal.aborted) finish();
        });
        if (!this.#current(epoch)) return;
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
      let content;
      if (operation !== "read") {
        if (!Number.isSafeInteger(fields.expectedRevision) || fields.expectedRevision < 0
          || fields.expectedRevision > 64) throw error("agent_profile_invalid");
        if (this.#profileRevision !== null && fields.expectedRevision !== this.#profileRevision) {
          throw error("agent_profile_conflict");
        }
        if (operation === "save") content = validateProfileContent(fields.content);
        else if (!Number.isSafeInteger(fields.revision) || fields.revision < 1
          || fields.revision > fields.expectedRevision) throw error("agent_profile_invalid");
      }
      const body = operation === "read"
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
      if (operation !== "read" && (profile.revision !== fields.expectedRevision + 1
        || (this.#profileId !== null && profile.profile_id !== this.#profileId)
        || (content && JSON.stringify(profile.content) !== JSON.stringify(content)))) throw error("agent_response_invalid");
      await this.#status(epoch);
      this.#assertCurrent(epoch);
      this.#profileId = profile?.profile_id ?? null;
      this.#profileRevision = profile?.revision ?? 0;
      this.#emit({});
      this.#assertCurrent(epoch);
      return profile;
    } catch (failure) { this.#fail(failure, epoch); throw failure; }
  }
  readProfile() { return this.#profileOperation("read", {}); }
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
      await this.#status(epoch);
      this.#assertCurrent(epoch);
      if (this.#activationId !== null || this.#view.seat !== "inactive") throw error("agent_response_invalid");
      return true;
    } catch (failure) { this.#fail(failure, epoch); throw failure; }
  }
  async activateSeat(connection, { profileBinding } = {}) {
    const occupied = this.#seatCleanupRequired || this.#activationId !== null;
    const epoch = this.#start("activating", true);
    if (epoch === null) return;
    try {
      if (occupied) throw error("agent_driver_in_use");
      const binding = profileBinding === undefined ? undefined : validateProfileBinding(profileBinding);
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
      const result = await this.#request("/v1/seats/activate", {
        schema: "tokengold.agent.seat.activate.v1", ...challenge, connection,
        ...(binding ? { profile_binding: binding } : {}),
      }, epoch, true, ACTIVATE_MS);
      exact(result, ["ok", "schema", "activation_id", "state", ...(binding ? ["profile_revision"] : [])]);
      if (result.schema !== "tokengold.agent.seat.activation.v1" || !validId(result.activation_id)
        || (binding && result.profile_revision !== binding.revision)
        || !["material_accepted_waiting_driver", "active"].includes(result.state)) {
        throw error("agent_response_invalid");
      }
      await this.#status(epoch, { activationId: result.activation_id, profileRevision: binding?.revision ?? null });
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
  async testAiResponse() {
    const readiness = this.snapshot();
    const device = readiness.deviceDriverReady;
    const connectionId = this.#hostConnectionId;
    const activationId = this.#activationId;
    const epoch = this.#start("testing", true);
    if (epoch === null) return null;
    try {
      if (!this.#grant || (device ? !connectionId : !readiness.driverReady || !activationId)) {
        throw error("agent_driver_not_ready");
      }
      const challenge = await this.#challenge("ai.test", epoch);
      const result = await this.#request("/v1/ai/test", {
        schema: "tokengold.agent.ai.test.v1", ...challenge,
      }, epoch, true, AI_TEST_MS, AI_TEST_BODY_BYTES);
      exact(result, ["ok", "schema", "status", "visibility", "text", "test_id", "response_elapsed_ms", "runtime",
        ...(device ? ["scope", "connection_id"] : [])]);
      if (result.schema !== `tokengold.agent.ai.test.result.v${device ? 2 : 1}` || result.status !== "completed"
        || (device && (result.scope !== "device" || result.connection_id !== connectionId))
        || result.visibility !== "private" || !validId(result.test_id)
        || typeof result.text !== "string" || result.text.length === 0 || result.text.length > AI_TEXT_CODE_UNITS
        || !Number.isSafeInteger(result.response_elapsed_ms) || result.response_elapsed_ms < 0
        || result.response_elapsed_ms > 25_000) throw error("agent_response_invalid");
      exact(result.runtime, RUNTIME_KEYS);
      if (RUNTIME_KEYS.some((key) => typeof result.runtime[key] !== "string"
        || result.runtime[key].trim().length === 0 || result.runtime[key].length > 256
        || /[\0\r\n]/.test(result.runtime[key]))) throw error("agent_response_invalid");
      const knownIds = [result.test_id, connectionId, activationId, this.#grant?.id].filter(validId);
      if (knownIds.some((id) => result.text.toLowerCase().includes(id.toLowerCase()))) {
        throw error("agent_response_invalid");
      }
      const receipt = { scope: device ? "device" : "seat", text: result.text,
        response_elapsed_ms: result.response_elapsed_ms, runtime: { ...result.runtime } };
      await this.#status(epoch, device ? { connectionId, testId: result.test_id, receipt }
        : { activationId, aiTest: true, receipt });
      this.#assertCurrent(epoch);
      if (!this.#grant || this.#grant.expires <= this.#now()) throw error("agent_grant_rejected");
      return receipt;
    } catch (failure) { this.#fail(failure, epoch); return null; }
  }
  cancel(message = "") {
    ++this.#epoch;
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
