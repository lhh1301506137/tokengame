"use strict";

const { DEFAULT_GAME_ID, gameCatalog } = require("../game/registry.cjs");

// 浏览器牌桌的本机协调器。宿主中立：不引用 Codex / Claude / MCP。
//
// 存在的理由，一句话：核心刻意不能被浏览器直接访问，所以必须有人站在中间。
// 具体是三件事，每一件都不能靠「前端记得别那么做」来解决：
//
//   1. 命令服务没有 CORS、要传输令牌、只听回环（command-server.cjs 里都是刻意的）。
//      浏览器既拿不到令牌也过不了同源检查。把令牌发给浏览器就等于把权威开放给任何
//      本机网页。
//   2. 席位凭据是长期有效的秘密。F6 已经为「模型可见」建了托管层；浏览器是同一个问题的
//      另一面——localStorage、URL、扩展、devtools、截图，每一处都是泄漏面。所以浏览器
//      拿到的是会话令牌，凭据只在本进程内存里。
//   3. 「每个客户端只能收到公共状态和自己的底牌」要成立，筛选就必须发生在浏览器拿到
//      数据之前。所以这里只回视图模型，不回原始投影，也不回原始权威事件。
//
// 三条自我约束：
//   1. 不新增产品语义。所有判定都由核心做；本层只有「翻译 + 组装 + 拒绝」。
//   2. 不调模型。模型只在适配器里，适配器由调用方注入。没有适配器就是没有 AI，
//      如实显示，不用脚本冒充。
//   3. 不放宽发布门禁。非回环地址直接拒绝，与 command-server 同一条理由。

const fs = require("node:fs");
const { createHash, randomBytes } = require("node:crypto");
const http = require("node:http");
const path = require("node:path");

const { closeServer, listen, readJson, sendJson } = require("../shared/http.cjs");
const { CoreError } = require("./core-client.cjs");
const { SeatCustody } = require("./seat-custody.cjs");
const { ModelCommandSurface, ModelSurfaceError } = require("./model-command-surface.cjs");
const { ModelWakeSessionManager } = require("./model-wake-session.cjs");
const { RemoteWakeBroker } = require("./remote-wake-broker.cjs");
const { sameToken, usableToken } = require("../shared/tokens.cjs");
const { connectionOrigin } = require("../shared/model-connection-file.cjs");
// 只取版本常量。模型命令路由是跨进程边界，那条闸门要与核心 /command 用同一个来源——
// 抄一个字面量的话，改版本时两条边界会分道扬镳。
const { CONTRACT_VERSION, classifyError } = require("../contract/adapter-contract.cjs");
const viewModel = require("./table-view-model.cjs");
const { LIVELY_V1 } = require("../authority/seat-ai-store.cjs");

const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "::1", "localhost"]);
const MAX_BODY_BYTES = 64 * 1024;

// 约定端口取自共享常量。协调器不定义它自己的默认端口——MCP 插件在没配
// TOKENGAME_TABLE_ORIGIN 时打的是同一个地址，两处各写一遍的话改动一侧会表现为
// 「模型说连不上牌桌，而牌桌明明开着」。
const { DEFAULT_TABLE_ORIGIN, DEFAULT_TABLE_PORT, MODEL_CONNECTION_SCHEMA } = require("../shared/endpoints.cjs");
const { DEFAULT_AGENT_PORT } = require("../shared/agent-protocol.cjs");

// 主桌只连接同源协调器和选定的本机助手。练习页及其 Worker 不连接任何服务。
const PAGE_POLICY = "default-src 'none'; img-src 'self' data:; "
  + "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const PRACTICE_POLICY = PAGE_POLICY + "; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'none'";
// srcdoc 同时遵守主桌和离线回放策略。这里只许可固定播放器，不含每手数据。
// 修改播放器后由 test/table-web-headers.test.cjs 对成品脚本和样式逐字节重算。
const REPLAY_SCRIPT = "'sha256-LHba9pq39pkzE9wPIqezkQ7mRemGpvllAwFDtc28pBQ='";
const REPLAY_STYLE = "'sha256-WXb6KgkoJKFKkkA1c5M96NeNfkkhM1v39OxK2oKLW7o='";
function tablePolicy(ports) {
  const agents = ports.map(port => `http://127.0.0.1:${port}`).join(" ");
  return PAGE_POLICY + "; script-src 'self' " + REPLAY_SCRIPT + "; style-src 'self' " + REPLAY_STYLE
    + "; worker-src 'none'; connect-src 'self' " + agents;
}

// 模型命令路由的令牌头。沿用权威那条 x-tokengame-* 的命名约定，但**不是**同一个令牌：
// 权威令牌能发任何命令，这一个只能发模型面那五条。共用一个会让「给宿主配置模型接入」
// 顺带把权威访问也交出去。
const MODEL_COMMAND_TOKEN_HEADER = "x-tokengame-model-token";

// 连接租约。每次读视图续一次；超过这个时长没续就按掉线处理。
//
// 8 秒的取法：轮询间隔 700ms，所以正常情况下每 8 秒有十来次续租的机会，丢几次不会误判；
// 而它又明显短于 120 秒保留窗，掉线判定不会把「120 秒后释放」拖成「租约 + 120 秒」。
//
// 为什么必须有它：在此之前 seat.disconnect 只由「模拟掉线」那个按钮触发，页面上既没有
// pagehide 也没有 sendBeacon。真实的关标签页、刷新、拔网线，权威侧那一席都还是 connected，
// 于是保留窗永远不起算、位子永远不还、桌子凑不齐下一手，而别人只看到一个「在线但永远
// 不行动」的席位。beacon 之类的告别信号在崩溃、断电、拔网线时根本发不出，所以它只能是
// 加速手段，不能是判定依据——要求里那句「不能作为唯一断线依据」说的就是这件事。
const CONNECTION_LEASE_MS = 8_000;
// 只有独立 HTTP 核心会在 Web 进程消失后存活。用已有的视图轮询续约，
// 无人看桌时，后台驱动和诊断读取都不应该让玩家永久在线。
const WEB_RENEW_INTERVAL_MS = 3_000;

// 入口键的长度下界。
//
// 入口键能换回一个会话令牌，所以它的熵就是这道门的强度：短键等于让人可以枚举「有没有
// 别人刚建过房」，命中就拿到那一席的会话。浏览器用 crypto.randomUUID() 生成（36 字符、
// 122 位），这个下界只是把明显不合格的挡在外面，顺带让「忘了生成、传了个空串」报出来
// 而不是被当成「没带键」放过。
//
// 它跟会话令牌同一性质，因此同样不进 URL、不进日志、不进任何视图模型。
const MIN_ENTRY_KEY_LENGTH = 16;
const RECEIPT_WINDOW_MS = 120_000;

// A receipt is a short-lived way to recover only the result of an already
// accepted entry. It grants no new seat, is never valid for anonymous IDs,
// and is invalid as soon as public scope has been confirmed or leave begins.
function receiptProof(profileKey, digest) {
  return require("node:crypto").createHmac("sha256", profileKey)
    .update("tokengold:entry-receipt:v1:").update(digest).digest("hex");
}

function rememberReceipt(session, body) {
  if (!usableEntryKey(body.entry_key) || !body.profile_key) return;
  const digest = require("node:crypto").createHash("sha256").update(body.entry_key).digest("hex");
  session.receipt_proof = receiptProof(body.profile_key, digest);
}

// 与短期回执分开。权威只需识别已完成的买入，不需要也不接收原始入口键。
function walletEntry(body) {
  if (body.profile_key === undefined) return {};
  const entry = { profile_key: body.profile_key };
  if (usableEntryKey(body.entry_key)) {
    entry.entry_digest = require("node:crypto").createHash("sha256")
      .update("tokengold:buy-in:v1:").update(body.entry_key).digest("hex");
  }
  return entry;
}
const MAX_MODEL_BINDING_REQUESTS = 128;
const MAX_MODEL_BINDING_KEY_LENGTH = 256;

// 「这是一个能用的入口键吗」只有这一个定义。拒绝路径和记账路径都问它。
function usableEntryKey(value) {
  return typeof value === "string" && value.length >= MIN_ENTRY_KEY_LENGTH;
}

function leaseId(value) {
  if (typeof value !== "string" || !value.trim()) throw new CoreError("missing_connectionId", 400);
  if (value.length > 128) throw new CoreError("connectionId_too_long", 400, { max_length: 128 });
  return value;
}

// 「这一席已经不在了」的错误码。三者对本层是同一件事：会话指向的席位没了，该清理。
// 与 driveOnce 里那一组保持同一份定义——分成两份的话，加了新码只改一处会让另一处
// 把「席位没了」当成故障抛出去。
const SEAT_GONE_CODES = Object.freeze([
  "seat_credential_revoked",
  "seat_not_found",
  "seat_released",
  // 多房目录可能先于租约扫描撤掉最后一席所在的整张桌。
  "room_not_found",
  "recovery_credential_rejected",
]);

// 权威拒绝旧凭据不代表旧连接已经断开。只有明确失效的房间或原席可以免去确认。
function connectionGone(error) {
  return error?.code !== "recovery_credential_rejected" && SEAT_GONE_CODES.includes(error?.code);
}

function checkLeaseReply(ack, session, connectionId, minCount) {
  if (!ack || ack.seat_id !== session.seat_id || ack.connection_id !== connectionId ||
      !Number.isSafeInteger(ack.connection_count) || ack.connection_count < minCount) {
    throw new CoreError("connection_unconfirmed", 503);
  }
}

// 浏览器可以发的动作。这是白名单而不是黑名单：新增一条核心命令时，默认对浏览器不可见。
//
// 刻意不在其中的两类，理由不同：
//   ai.start / ai.resolve —— 那是「以该席 AI 的名义发言」。让浏览器能发就等于玩家可以
//     手打一句话冒充自己的 AI，于是「AI 说了什么」不再有任何可信度。这两条只由本进程的
//     适配器驱动器调用。
//   view.room_events / view.ai_events —— 原始权威事件。host-surface 已把它们划为诊断口，
//     且它们绕过规则 7 的本地隐藏。
const BROWSER_ACTIONS = Object.freeze([
  "room.confirm_public_scope",
  "seat.ready",
  "seat.refill_test_chips",
  "seat.sit_out_after_hand",
  "seat.leave",
  "seat.connect",
  "seat.disconnect",
  "hand.act",
  "hand.reveal",
  "chat.say",
  "ai.configure",
  "ai.set_mode",
  "ai.hide_local",
]);

// 两次读之间可能有人换座、准备或行动。房间事件和牌局分别计数，必须同时匹配。
function sameTableFrame(projection, frame, session) {
  const seats = projection.room?.seats;
  // 旧单房调用 openSession 时可以只传座位。仍须由私有快照证明房间、席位和本席身份。
  return Number.isSafeInteger(projection.table_revision) && frame?.table_revision === projection.table_revision &&
    typeof frame.room_id === "string" && frame.room_id === projection.room?.room?.room_id &&
    (session.room_id === undefined || session.room_id === frame.room_id) &&
    frame.hand_id === (projection.public_hand?.hand_id ?? null) &&
    frame.hand_revision === (projection.public_hand?.revision ?? null) &&
    Array.isArray(seats) && seats.some(seat => seat.seat_id === session.seat_id) &&
    Array.isArray(frame.seats) && frame.seats.length === seats.length &&
    frame.seats.every((state, i) => state?.seat_id === seats[i].seat_id && typeof state.active === "boolean" &&
      typeof state.mode === "string" && typeof state.status === "string" &&
      Number.isSafeInteger(state.ai_hand_quota_remaining) && Number.isFinite(state.cooldown_remaining_ms) &&
      Object.hasOwn(state, "public_scope_confirmation") === (state.seat_id === session.seat_id));
}

// 只记上次完整投影的摘要，不保存聊天正文。权威单独复核发言、隐藏和问答依据。
function chatFrameKey(projection, seatId) {
  const room = projection.room;
  const hand = projection.public_hand;
  return createHash("sha256").update(JSON.stringify([
    seatId, room?.room?.room_id, room?.room?.max_seats, room?.hand_index, projection.table_revision,
    hand?.hand_id, hand?.revision, hand?.status, projection.public_step,
    Array.isArray(room?.seats) && room.seats.map(s => [s?.seat_id, s?.player_id, s?.seat_index, s?.player_identity?.nickname]),
  ])).digest("hex");
}

class TableWebHost {
  #tablePolicy = tablePolicy([DEFAULT_AGENT_PORT, 7811, 7812]);

  // 浏览器验收副本把助手迁到随机回环端口。只接受本进程注入的端口，不读取网页参数。
  setAgentPortsForTesting(ports) {
    if (!Array.isArray(ports) || ports.length < 1 || ports.length > 2
      || Array.from(ports).some(port => !Number.isInteger(port) || port < 1024 || port > 65535)) {
      throw new TypeError("需要一至两个有效的本机助手端口");
    }
    this.#tablePolicy = tablePolicy(ports);
  }

  constructor(options = {}) {
    if (typeof options.core?.dispatch !== "function") {
      throw new CoreError("invalid_field", 400, { field: "core" });
    }
    this.core = options.core;
    this.webRoot = options.webRoot ?? path.resolve(__dirname, "../../web/table");
    this.custody = options.custody ?? new SeatCustody();
    // 会话令牌 -> 席位句柄。两层而不是一层：句柄是 F6 托管层的对象，会话是浏览器这一侧的
    // 对象，它还要记住本地隐藏之类只属于这个查看者的东西。合成一个会让「换发句柄」和
    // 「浏览器重新连接」互相牵连。
    this.sessions = new Map();
    // 入口键 -> 那次入口的完整响应。只为一件事存在：让「请求到了、座位建了、响应丢了」
    // 之后的重试回到同一个座位，而不是撞上 room_already_exists /
    // player_binding_not_released 卡在入口页。
    //
    // 为什么做在这一层而不是核心：room.create / room.join 属于 identity_creation，核心
    // 刻意没给它们幂等账，「同一个人不能同时占两个座」正是那两条 409 在保护的东西。要
    // 改的是协调器对重复请求的应答，不是内核的绑定语义——所以这里存的是「上次那份响应」，
    // 而不是放宽下面任何一条检查。
    this.entryKeys = new Map();
    this.pendingEntries = new Map();
    this.stopping = false;
    // 扫描器可能已将一个超时的首连从会话表摘下，权威仍有可能稍后才收到它。
    this.activeConnects = new Set();
    // 逐席模型绑定是协调器传输能力，不是权威牌局状态；只由真人会话创建/撤销。
    this.modelBindingEnabled = options.modelBindingEnabled === true;
    this.modelBindings = new Map();
    this.tableOrigin = null;
    this.publicOrigin = null;
    // 公开短码只供两端人工核对是否接入同一个 Web 实例，不参与任何授权。
    this.invitationSite = randomBytes(6).toString("hex");
    this.publicOriginConfigured = options.publicOrigin !== undefined && options.publicOrigin !== "";
    if (this.publicOriginConfigured) {
      try {
        this.configuredPublicOrigin = connectionOrigin(options.publicOrigin);
        if (!this.configuredPublicOrigin.startsWith("https://")) throw new Error("HTTPS required");
      } catch {
        throw new CoreError("invalid_field", 400, { field: "public_origin" });
      }
    } else {
      this.configuredPublicOrigin = null;
    }
    // 模型命令面。与真人命令共用**同一份** this.custody，这是「唯一协调器」的全部内容。
    //
    // 为什么必须共用：席位凭据只在 room.create / room.join 的返回里出现一次，而那两条是
    // 真人命令，落点在这个进程。别的进程另起一份 SeatCustody 时，往里 bind 的入口一个也
    // 没有，于是 ai.take_intents 扇出到 custody.handles() === [] ——模型收到空意图，一个
    // 席位也驱动不了，而这件事在日志里看起来一切正常。test/coordinator-single-custody
    // 里那条「另起一份托管的模型面看不见任何席位」就是这个后果的可执行形式。
    //
    // 这不是新增一层：模型命令的实现原本就在 ModelCommandSurface 里，只是从来没有人在
    // 产品路径上构造它。driveOnce 手搓的那份扇出与 intent_id 记账是它的重复实现，
    // 收敛做的是把重复的那份删掉。
    this.modelSurface = new ModelCommandSurface({
      custody: this.custody,
      request: (command, params, operation, handle) => this.coreRequest(command, params, operation, handle),
      scopeIsCurrent: (scope) => this.modelScopeIsCurrent(scope),
    });
    if (options.remoteWakeEnabled === true && options.wakeQueue != null) {
      throw new CoreError("invalid_field", 400, { field: "wake_transport" });
    }
    this.remoteWakeBroker = options.remoteWakeEnabled === true ? new RemoteWakeBroker({
      ...options.remoteWakeOptions,
      assertScopeCurrent: (scope) => this.modelSurface.assertScopeCurrent(scope),
    }) : null;
    // 无发送器时默认关闭；本层只认识宿主中立的通知函数，不解析任何原生任务配置。
    this.wakeSessions = new ModelWakeSessionManager({
      ...options.wakeOptions,
      modelSurface: this.modelSurface,
      wakeQueue: options.wakeQueue ?? this.remoteWakeBroker?.wakeQueue,
      readState: (scope, operation) => this.readWakeState(scope, operation),
    });
    // 旧进程级令牌只用于返回明确的迁移拒绝，永远不能再兑换全席权限。
    this.modelCommandToken = usableToken(options.modelCommandToken)
      ? options.modelCommandToken
      : null;
    this.modelAdapter = options.modelAdapter ?? null;
    this.now = options.now ?? (() => Date.now());
    this.limits = options.limits ?? LIVELY_V1;
    // 适配器驱动的节流。默认 250 毫秒：AI 启动间隔下限是 5 秒（LIVELY_V1），驱动只要
    // 明显快于它就不会成为瓶颈；再快只是徒增空轮询。
    this.driveIntervalMs = options.driveIntervalMs ?? 250;
    // 等模型的上限。必须明显短于 120 秒的评估租约：等到租约到期才放手意味着权威已经把
    // 回合收回去了，适配器随后那次 resolve 只会被判成迟到输出丢弃——那一席白等了两分钟，
    // 而这两分钟里它一直显示在思考。取 30 秒：给真模型足够时间，又留足余量让 silent
    // 收尾赶在租约之前落地。
    this.adapterTimeoutMs = options.adapterTimeoutMs ?? 30_000;
    // 诊断环形缓冲的上限。做成可注入是为了让「超过上限会丢最旧的」这条能被测到：真实上限
    // 是 50，而一手牌里真人发言有额度（12 条/人/手），测试凑不出 51 条而不去改动产品规则。
    // 不可注入的上限等于一条只能靠读代码相信的不变量。
    this.maxDriveErrors = options.maxDriveErrors ?? 50;
    // 连接租约。可注入是为了让「到期真的会断」这条能在注入时钟下判定；默认值本身
    // 由 test/connection-lease.test.cjs 钉在「明显长于轮询间隔、明显短于保留窗」之间。
    this.connectionLeaseMs = options.connectionLeaseMs ?? CONNECTION_LEASE_MS;
    // 扫描间隔。取租约的四分之一：判定的迟到上限就是这个间隔，而扫描本身只是
    // 遍历几个会话，密一点没有代价。
    this.sweepIntervalMs = options.sweepIntervalMs ?? Math.max(500, Math.floor(this.connectionLeaseMs / 4));
    this.sweepTimer = null;
    this.driveTimer = null;
    this.driving = false;
    this.driveErrors = [];
    this.server = http.createServer((request, response) => {
      this.handle(request, response).catch((error) => this.fail(response, error));
    });
  }

  // ------------------------------------------------------------------ 会话

  sessionToken() {
    // 会话令牌只在本进程内存里有意义，进程结束即失效——与 F6 的句柄同一性质。
    return `web-session-${require("node:crypto").randomUUID()}`;
  }

  // ------------------------------------------------------------------ 入口幂等

  // 取出这次入口键对应的既有响应，或者判定这是一次新请求。
  //
  // 返回 null 表示「继续按新请求处理」；返回对象表示「原样回放」。任何不一致都抛错而不是
  // 静默选一边：同一个键配上另一个 player_id，最省事的做法是回放上次那份响应，但那等于
  // 把第一个人的会话令牌交给第二个请求者。
  entryReplay(kind, keyValue, identity) {
    if (keyValue === undefined || keyValue === null) return null;
    if (!usableEntryKey(keyValue)) {
      // 不回落到「当成没带键」。带了一个不合格的键说明调用方以为自己有重放保护，
      // 而静默降级会让它在真的丢响应时才发现没有——那时已经卡住了。
      throw new CoreError("invalid_field", 400, { field: "entry_key" });
    }
    const existing = this.entryKeys.get(keyValue);
    if (existing === undefined) return null;
    if (existing.kind !== kind || existing.identity !== identity) {
      throw new CoreError("entry_key_conflict", 409, { field: "entry_key" });
    }
    // 刻意不在这里再查一次「这个会话还在不在」。
    //
    // 写过那么一层：!this.sessions.has(...) 就丢掉记录、当成新请求。它读不到任何东西——
    // sessions.delete 全仓只有一处，紧跟着的下一行就是 forgetEntryKeysFor，两者之间没有
    // await，所以键必然先于任何一次重放消失，那个分支恒假。变异测试正是这么暴露出来的：
    // 删掉整个分支，没有一条测试变红。
    //
    // 恒假的条件和恒真的断言是同一类问题——都不读现实，都不会变红。项 4 那处
    // settlement.payouts 是同一个毛病的另一面，所以这里按同样的办法处理：删掉，让唯一
    // 的机制（清理时即时删键）成为唯一的机制。
    return existing.response;
  }

  // 没带键就不记账：幂等是可选的加固，不带键的老客户端照样能建房，只是没有重放保护。
  // 用同一个 usableEntryKey 而不是就地再写一遍条件——两处各写一遍时，改了下界只改一处会
  // 让「拒绝」和「记账」对什么算合格的键产生分歧，而那种分歧的表现是键存进去了却换不回来。
  rememberEntry(kind, keyValue, identity, response) {
    if (!usableEntryKey(keyValue)) return;
    this.entryKeys.set(keyValue, { kind, identity, response });
  }

  forgetEntryKeysFor(token) {
    for (const [key, entry] of [...this.entryKeys]) {
      if (entry.response.session_token === token) this.entryKeys.delete(key);
    }
  }

  requireSession(tokenValue) {
    const token = typeof tokenValue === "string" ? tokenValue : "";
    const session = this.sessions.get(token);
    if (session === undefined) {
      // 不区分「没有这个会话」与「会话已失效」，也不回会话清单：那会把这里变成枚举口。
      throw new CoreError("web_session_unknown", 403);
    }
    return session;
  }

  modelScopeIsCurrent({ seat_handle: handle, binding_id: bindingId }, forRevocation = false) {
    const session = [...this.sessions.values()].find((entry) => entry.seat_handle === handle);
    if (session === undefined || session.model_left) return false;
    const binding = this.modelBindings.get(handle);
    // 撤销结果未知时只允许本人再处理绑定，内部驱动不得接走旧工作。
    if (bindingId === null && !forRevocation && session.model_cancel_revision !== null) return false;
    if (bindingId === null) return binding === undefined && !session.model_pending;
    return binding !== undefined && binding.binding_id === bindingId
      && binding.generation === session.model_generation;
  }

  modelConnection(session) {
    const binding = this.modelBindings.get(session.seat_handle);
    return {
      state: !this.modelBindingEnabled ? "disabled" : binding === undefined ? "unbound"
        : binding.last_seen_at === null ? "awaiting_host" : "host_seen",
      binding_id: binding?.binding_id ?? null,
      seat_id: session.seat_id,
      last_seen_at: binding?.last_seen_at ?? null,
      proactive_wake_verified: false,
    };
  }

  modelWake(session) {
    const binding = this.modelBindings.get(session.seat_handle);
    const scope = { seat_handle: session.seat_handle, binding_id: binding?.binding_id ?? null };
    let window = null;
    if (this.modelBindingEnabled && binding !== undefined && this.modelScopeIsCurrent(scope)) {
      // status 只按本机可信绑定查找，不接受页面指定席位或其他窗口；任务 UUID 不进轮询投影。
      window = this.visibleWake(this.wakeSessions.status(scope));
    }
    return { enabled: this.wakeSessions.enabled,
      target_configured: this.remoteWakeBroker === null ? this.wakeSessions.targetConfigured
        : this.wakeSessions.targetConfiguredFor(scope),
      limits: this.wakeSessions.limits, window,
      ...(this.remoteWakeBroker === null ? {} : { transport: "remote_connector" }) };
  }

  visibleWake(wake) {
    const { thread_id: _threadId, ...visible } = wake;
    return visible;
  }

  revokeModelBinding(session) {
    const previousBinding = this.modelBindings.get(session.seat_handle);
    let previousScope = null;
    if (previousBinding !== undefined) {
      session.model_cancel_revision = previousBinding.work_revision;
      session.model_cancel_id = null;
      try {
        previousScope = this.modelSurface.captureScope({ seat_handle: session.seat_handle,
          binding_id: previousBinding.binding_id });
      } catch { /* 已失效绑定不会获得新的远程交接资格。 */ }
    }
    // abort 同步发生，不能等撤销后的下一轮轮询才挡住在途领取/发送。
    void this.wakeSessions.stopHandle(session.seat_handle);
    if (previousScope !== null) this.remoteWakeBroker?.forgetScope(previousScope);
    session.model_generation += 1;
    session.model_pending = false;
    this.modelBindings.delete(session.seat_handle);
    this.modelSurface.invalidateHandle(session.seat_handle);
    return session.model_generation;
  }

  assertModelSessionCurrent(session, generation, reauthorize = false) {
    if (this.sessions.get(session.token) !== session
      || (session.model_left && (!reauthorize || session.model_leave_pending !== 0))
      || session.model_generation !== generation) {
      throw new CoreError("model_binding_changed", 403);
    }
  }

  // 资格检查用核心现有授权与席位投影；返回值不出本方法。每个 await 后都要围住世代。
  async verifyModelSession(session, generation, reauthorize = false, creating = false) {
    this.assertModelSessionCurrent(session, generation, reauthorize);
    try {
      const { work_revision } = await this.core.dispatch("view.hand",
        this.injected("view.hand", session, creating ? { include_work_revision: true } : {}));
      this.assertModelSessionCurrent(session, generation, reauthorize);
      const { seat } = await this.core.dispatch("view.seat", { seat_id: session.seat_id });
      this.assertModelSessionCurrent(session, generation, reauthorize);
      if (seat.privacy_fence || seat.leave_requested || seat.state === "RELEASED") {
        session.model_left = true;
        this.revokeModelBinding(session);
        throw new CoreError("seat_leaving", 403);
      }
      // 只有真人新授权能解除「本地已退出、权威尚未确认」状态。失败的离桌不自行回滚，
      // 旧key/令牌不能走这里；新leave会换代，不能被这次资格检查的旧响应撤回。
      if (reauthorize) session.model_left = false;
      return work_revision;
    } catch (error) {
      if (SEAT_GONE_CODES.includes(error?.code)) {
        session.model_left = true;
        this.revokeModelBinding(session);
      }
      throw error;
    }
  }

  bindingResponse(session, binding) {
    this.assertModelSessionCurrent(session, binding.generation);
    if (this.modelBindings.get(session.seat_handle) !== binding) throw new CoreError("model_binding_changed", 403);
    const { proactive_wake_verified: _wake, ...visible } = this.modelConnection(session);
    // 这是本人签发/恢复共用的受限能力出口。三个字段均由服务器铸造；不合并请求体。
    return {
      ok: true,
      connection: { schema: MODEL_CONNECTION_SCHEMA, table_origin: this.publicOrigin, model_token: binding.token },
      binding: visible,
    };
  }

  async postModelBind(response, body) {
    if (!this.modelBindingEnabled) throw new CoreError("model_command_route_disabled", 503);
    const session = this.requireSession(body.session_token);
    if (body.acknowledged !== true) throw new CoreError("invalid_field", 400, { field: "acknowledged" });
    const key = body.binding_request_id;
    if (!usableEntryKey(key) || key.length > MAX_MODEL_BINDING_KEY_LENGTH) {
      throw new CoreError("invalid_field", 400, { field: "binding_request_id" });
    }
    let request = session.model_requests.get(key);
    if (request !== undefined && request.generation !== session.model_generation) {
      throw new CoreError("model_binding_request_conflict", 409);
    }
    const reauthorize = request?.reauthorize ?? session.model_left;
    this.assertModelSessionCurrent(session, session.model_generation, reauthorize);
    if (request === undefined) {
      // 不逐出旧键：逐出后把它当新键会复活已撤销的下载。满额要求新会话，不能偷偷降级。
      if (session.model_requests.size >= MAX_MODEL_BINDING_REQUESTS) throw new CoreError("model_binding_history_full", 409);
      const generation = this.revokeModelBinding(session);
      session.model_pending = true;
      request = { generation, promise: null, retryable: false, reauthorize };
      session.model_requests.set(key, request);
      this.beginModelBindingRequest(session, request);
    } else if (request.retryable && !this.modelBindings.has(session.seat_handle)) {
      // 只重试本世代尚未生效的传输失败；上面的世代检查仍会拒绝撤销/换发后的旧键。
      session.model_pending = true;
      this.modelSurface.invalidateHandle(session.seat_handle);
      this.beginModelBindingRequest(session, request);
    }
    const binding = await request.promise;
    await this.verifyModelSession(session, request.generation);
    sendJson(response, 200, this.bindingResponse(session, binding));
  }

  async postModelRecover(response, body) {
    if (!this.modelBindingEnabled) throw new CoreError("model_command_route_disabled", 503);
    if (Object.keys(body).length !== 3 || Object.keys(body).some((key) =>
      !["session_token", "expected_binding_id", "acknowledged"].includes(key)) || body.acknowledged !== true) {
      throw new CoreError("invalid_field", 400, { field: "model_recovery" });
    }
    const session = this.requireSession(body.session_token);
    const binding = this.modelBindings.get(session.seat_handle);
    if (!binding || body.expected_binding_id !== binding.binding_id) throw new CoreError("model_binding_changed", 403);
    // Only the existing capability: issuing a new binding here would revoke the
    // running seat's token before its local owner could be recovered/cleaned up.
    await this.verifyModelSession(session, binding.generation);
    sendJson(response, 200, this.bindingResponse(session, binding));
  }

  beginModelBindingRequest(session, request) {
    request.retryable = false;
    request.promise = this.createModelBinding(session, request.generation, request.reauthorize).catch((error) => {
      request.retryable = classifyError(error?.code) === "transport"
        && session.model_generation === request.generation && (!session.model_left || request.reauthorize)
        && session.model_leave_pending === 0
        && !this.modelBindings.has(session.seat_handle);
      throw error;
    });
  }

  async cancelModelWork(session, generation, revision, operationId = null) {
    // 保存本次操作的身份，只有明确再点撤销才能找回丢失的清理回执。
    session.model_cancel_id = operationId ?? require("node:crypto").randomUUID();
    session.model_cancel_revision = revision;
    const result = await this.core.dispatch("ai.cancel_work", this.injected("ai.cancel_work", session, {
      expected_revision: revision, operation_id: session.model_cancel_id,
    }));
    this.assertModelSessionCurrent(session, generation);
    if (result?.work_revision !== revision + 1) throw new CoreError("model_binding_changed", 409);
    session.model_work_revision = result.work_revision;
    session.model_cancel_id = null;
    session.model_cancel_revision = null;
    return result.work_revision;
  }

  async createModelBinding(session, generation, reauthorize = false) {
    let revision;
    try {
      revision = await this.verifyModelSession(session, generation, reauthorize, true);
      this.assertModelSessionCurrent(session, generation);
      // 首次绑定保留正常领取与租约。替换时还要清掉撤销后、重新同意前积累的工作。
      // 权威修订随席位保存，避免旧会话的迟到清理碰到新会话。
      if (session.model_cancel_revision !== null || revision > 0) {
        revision = await this.cancelModelWork(session, generation, revision);
      }
    } catch (error) {
      if (session.model_generation === generation) session.model_pending = false;
      throw error;
    }
    this.assertModelSessionCurrent(session, generation);
    const crypto = require("node:crypto");
    const binding = {
      binding_id: `model-binding-${crypto.randomUUID()}`,
      work_revision: revision ?? 0,
      token: this.custody.remember(`model-token-${crypto.randomBytes(32).toString("base64url")}`),
      generation,
      session_token: session.token,
      seat_handle: session.seat_handle,
      last_seen_at: null,
    };
    this.modelBindings.set(session.seat_handle, binding);
    session.model_pending = false;
    return binding;
  }

  async postModelUnbind(response, body) {
    if (!this.modelBindingEnabled) throw new CoreError("model_command_route_disabled", 503);
    const session = this.requireSession(body.session_token);
    // Compare and revoke synchronously. Explicit null means the client saw no
    // binding, not that it may cancel another page's pending activation.
    // Legacy clients omit the field and can still cancel an in-flight bind.
    if (Object.hasOwn(body, "expected_binding_id") && !this.modelScopeIsCurrent({
      seat_handle: session.seat_handle, binding_id: body.expected_binding_id,
    }, true)) throw new CoreError("model_binding_changed", 403);
    const generation = this.revokeModelBinding(session);
    if (session.model_cancel_revision !== null) {
      session.model_pending = true;
      try {
        await this.cancelModelWork(session, generation, session.model_cancel_revision, session.model_cancel_id);
      } finally {
        if (session.model_generation === generation) session.model_pending = false;
      }
    }
    sendJson(response, 200, { ok: true });
  }

  // 核心凭据净化继续复用 custody；模型 token 是此协调器新增的受限能力，也必须摘字段、扫值。
  sanitizeModelTokens(value) {
    if (Array.isArray(value)) return value.map((entry) => this.sanitizeModelTokens(entry));
    if (value === null || typeof value !== "object") return value;
    const clean = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key === "model_token") { this.custody.remember(entry); continue; }
      clean[key] = this.sanitizeModelTokens(entry);
    }
    return clean;
  }

  assertNoModelLeak(value, where) {
    const text = this.custody.assertNoLeak(JSON.stringify(value), where);
    if (/"model_token"\s*:/.test(text)) {
      throw Object.assign(new Error("credential_leak"), { name: "CredentialLeak", code: "credential_leak" });
    }
  }

  // 席位授权命令统一由托管层注入 seat_id + recovery_credential。浏览器给的任何
  // seat_id / recovery_credential 都会让 inject 抛错，这正是要的行为。
  injected(command, session, params) {
    return this.custody.inject(command, { ...params, ...(session.room_id === undefined ? {} : { room_id: session.room_id }), seat_handle: session.seat_handle });
  }

  // ------------------------------------------------------------------ 模型命令面

  // 打到核心的那一跳，包成 { ok, status, body } 交给模型命令面。
  //
  // 为什么要这层形状转换：核心客户端的约定是「成功回 result、失败抛 CoreError」，而模型
  // 命令面要的是逐跳不抛——一席失败不能带走别席。两种约定各有理由，转换点必须只有一个，
  // 否则「哪一层会抛」这件事会在调用链上变得靠记忆。
  //
  // body 是命令服务响应体的形状（{ ok, result } / { ok, code }），与 MCP 进程那条 HTTP
  // 路径同形。不同形的话，同一个模型命令在两种传输下会读到不同的字段。
  async coreRequest(command, params, operation = {}, handle = undefined) {
    try {
      // 已发出的旧领取即使晚于换发抵达独立权威，也不能占住新问题的领取租约。
      const binding = this.modelBindings.get(handle);
      if (command === "ai.take_intents" && binding) {
        params = { ...params, expected_work_revision: binding.work_revision };
      } else if (command === "ai.take_intents" && handle !== undefined) {
        // 临时由内置助手接手期间发出的领取也可能晚于下一次外部换绑到达。
        const session = [...this.sessions.values()].find(entry => entry.seat_handle === handle);
        if (session?.model_work_revision != null) params = { ...params, expected_work_revision: session.model_work_revision };
      }
      const result = await this.core.dispatch(command, params, operation);
      return { ok: true, status: 200, body: { ok: true, result } };
    } catch (error) {
      return {
        ok: false,
        status: error?.status ?? 400,
        body: {
          ok: false,
          code: error?.code ?? "core_request_failed",
          ...(error?.details === undefined ? {} : { details: error.details }),
        },
      };
    }
  }

  // 模型命令的唯一入口。进程内驱动与远端模型客户端都走它。
  //
  // 回 { ok, status, body } 而不是抛：调用方之一是 driveOnce 的循环，而那里任何一次抛出
  // 都会带走同一轮里后面所有席位。另一个调用方是 HTTP 路由，它要的也是可直接落盘的形状。
  //
  // 拒绝理由不吞。ModelSurfaceError 是本地拒绝（真人命令、模型自带席位身份、伪造的权威
  // id），它必须原样回给调用方——吞掉会让模型以为自己发对了而结果为空。
  async modelCommand(command, params = {}, trustedScope = undefined, operation = {}) {
    try {
      return await this.modelSurface.call(command, params ?? {}, trustedScope, operation);
    } catch (error) {
      if (!(error instanceof ModelSurfaceError)) throw error;
      return {
        ok: false,
        status: error.status,
        body: {
          ok: false,
          code: error.code,
          command: typeof command === "string" ? command : null,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      };
    }
  }

  // 句柄 -> seat_id。推理运行时要知道自己在替哪一席说话，而模型面刻意把 seat_id 从意图里
  // 摘掉了（摘它的理由是「留着只会诱使模型回传」）。
  //
  // 从 this.sessions 里 join 而不是问托管层：托管层的 resolve 会连凭据一起回来，
  // 而这里只需要一个公开字段。少一处取凭据的调用就少一处泄漏面。
  seatIdForHandle(handle) {
    for (const session of this.sessions.values()) {
      if (session.seat_handle === handle) return session.seat_id;
    }
    return null;
  }

  // ------------------------------------------------------------------ 视图组装

  // 只重读视图，不重复续租或提交指令。补发复盘时保留原有冲突边界与浏览器游标。
  async readHandFrame(session, viewer, options) {
    const after = options.reviewAfter;
    for (let attempt = 0; attempt < 2; attempt++) {
      const projection = await this.core.dispatch("view.projection", {
        room_id: session.room_id, omit_public_timeline: true, include_table_revision: true,
      });
      const through = projection.room?.hand_index - Number(projection.room?.hand_active);
      const catchUp = !!options.connectionId && Number.isSafeInteger(after) && after >= 0 &&
        through > after && projection.room.hand_index > after + 1;
      const { hand: privateHand, review_window: window } = await this.core.dispatch(
        "view.hand", { ...viewer, ...(catchUp ? { review_after: after } : {}) },
      );
      const changed = privateHand?.hand_id !== projection.public_hand?.hand_id ||
        privateHand?.revision !== projection.public_hand?.revision ||
        (catchUp && (projection.room.room?.room_id !== session.room_id || (window && window.through !== through)));
      if (!changed) {
        const grouped = Object.hasOwn(projection, "table_revision");
        const legacyStates = grouped ? null : await this.readLegacyAiStates(projection);
        const hiddenRevision = session.hidden_revision;
        const chat = grouped ? options.chat : null;
        const frame = chat && chatFrameKey(projection, session.seat_id);
        const previous = chat && chat.previous?.frame === frame ? chat.previous : null;
        const asOf = chat && this.now();
        const snapshot = await this.core.dispatch("view.timeline", {
          ...viewer, viewer_seat_id: session.seat_id, ...(grouped && { include_table_ai: true }),
          ...(chat && { timeline_check: { since: asOf - viewModel.SEAT_SPEECH_TTL_MS,
            limit: viewModel.MAX_SEAT_SPEECH, digest: previous?.digest } }),
        });
        if (snapshot.timeline_recent !== undefined || snapshot.timeline_digest !== undefined) {
          if (!chat || !Array.isArray(snapshot.timeline) || typeof snapshot.timeline_recent !== "boolean" ||
              typeof snapshot.timeline_digest !== "string" || !/^[a-f0-9]{64}$/.test(snapshot.timeline_digest) ||
              (snapshot.timeline_recent && snapshot.timeline_digest !== previous?.digest)) {
            throw new CoreError("table_projection_changed", 409);
          }
        }
        if (!grouped || sameTableFrame(projection, snapshot.table_ai, session)) {
          if (chat && snapshot.timeline_digest) {
            chat.next = { frame, digest: snapshot.timeline_digest };
            chat.asOf = asOf;
            chat.reused = snapshot.timeline_recent;
          }
          const aiStates = legacyStates ?? Object.fromEntries(snapshot.table_ai.seats.map(s => [s.seat_id, s]));
          return { projection, privateHand, window, catchUp, after, through, snapshot, hiddenRevision, aiStates };
        }
      }
      if (catchUp) break;
    }
    throw new CoreError("table_projection_changed", 409);
  }

  // 旧版独立核心不声明房间版本，保持原来逐席读取、最后核验本席时间线的顺序。
  async readLegacyAiStates(projection) {
    const aiStates = {};
    for (const seat of projection.room?.seats ?? []) {
      try {
        const seatView = await this.core.dispatch("view.seat", { seat_id: seat.seat_id });
        aiStates[seat.seat_id] = seatView.ai;
      } catch (error) {
        // 单席读取失败不该让整个视图 500。席位可能刚好在这一刻被释放。
        if (error?.code !== "seat_not_found") throw error;
      }
    }

    return aiStates;
  }

  async buildView(session, options = {}) {
    // 即便重读也只续租一次，按钮与消息来自同一份本席时间线。
    await this.touchConnection(session, options.connectionId);
    const seatId = session.seat_id;
    const viewer = this.injected("view.hand", session, {});
    const { projection, privateHand, window, catchUp, after, through, snapshot, hiddenRevision, aiStates } =
      await this.readHandFrame(session, viewer, options);
    const { timeline, local_hidden: hidden } = snapshot;
    const legacy = !Object.hasOwn(projection, "table_revision") &&
      hidden === undefined && snapshot.viewer_seat_id === undefined;
    if (hiddenRevision !== session.hidden_revision || (!legacy && (
      snapshot.viewer_seat_id !== seatId ||
      !Array.isArray(hidden?.players) || !Array.isArray(hidden?.ais) || !Array.isArray(hidden?.seats)
    ))) {
      throw new CoreError("table_projection_changed", 409);
    }
    const localHidden = legacy ? this.localHiddenFor(session) : hidden;

    const view = viewModel.build({
      roomState: projection.room ?? null,
      publicHand: projection.public_hand ?? null,
      publicStep: projection.public_step,
      publicActions: projection.public_actions,
      privateHand,
      timeline,
      timelineViewerSeatId: snapshot.viewer_seat_id,
      questionProgress: legacy ? undefined : snapshot.question_progress,
      aiStates,
      viewerSeatId: seatId,
      localHidden,
      pendingIntentCount: projection.pending_intent_count ?? 0,
      modelAdapter: this.modelAdapter === null ? null : {
        attached: true,
        label: this.modelAdapter.label ?? "unnamed-adapter",
        // 适配器自己声明是不是模拟的。默认按模拟处理：一个没表态的适配器更可能是
        // 测试替身，而把测试替身显示成真实模型正是不能发生的那件事。
        simulated: this.modelAdapter.simulated !== false,
      },
      limits: { max_text_graphemes: this.limits.maxGraphemesPerMessage ?? null },
      // 发言限制的版本串。this.limits 就是 LIVELY_V1（或注入的替代品），也就是权威侧
      // seat-ai-store 记进确认里的那一份——两处必须取自同一个对象，否则「限制变了吗」
      // 永远答错。刻意不用 roomState.limits_version：那是 TABLE_LIFECYCLE_V1，管席位数
      // 和保留窗，与规则 3 要重新确认的东西无关。
      speechLimitsVersion: this.limits.version ?? null,
      // 权威当下的同意 epoch，原样转交。
      //
      // 关键是「原样转交」而不是在这一层重算：this.limits 是宿主自己那份 LIVELY_V1，
      // 权威用的是它自己那份。两份通常相同，但真正给同意门把关的是权威那一份，
      // 所以界面必须拿权威报的那个值去比。在这里重算等于让界面按宿主的看法判断
      // 权威会不会放行——两者一旦不同，界面就会给出一个权威并不同意的结论。
      currentPolicyEpoch: projection?.policy_epoch ?? null,
      // 座位旁气泡的退出时刻按协调器的时钟算。不传的话 recent_speech 恒为空，
      // 座位旁一条都不显示——测试里注入的假时钟也走这条路，所以退出时刻可判定。
      now: options.chat?.asOf ?? this.now(),
    });

    // 双保险：视图模型已做结构自检（禁止的键名），这里再按秘密原文扫一遍。两者方向不同，
    // 缺任何一个都留着一条路：结构检查抓不住「凭据被塞进 text 字段」，原文扫描抓不住
    // 「键在但值恰好为空」。
    view.model_connection = this.modelConnection(session);
    if (Number.isFinite(projection.action_remaining_ms) && view.hand?.hand_id === projection.public_hand?.hand_id
      && view.action_panel.action_deadline_at === projection.public_hand?.action_deadline_at) {
      view.action_panel.remaining_ms = projection.action_remaining_ms;
    }
    if (projection.last_review?.seats.some(seat => seat.seat_id === seatId)) view.last_review = projection.last_review;
    if (catchUp && window?.after === after && window.through === projection.last_review?.hand_index &&
        window.first === Math.max(after + 1, through - 11) && Array.isArray(window.reviews) &&
        window.reviews.length <= 12 && window.reviews.every((row, i, rows) =>
          Number.isSafeInteger(row?.hand_index) && row.hand_index >= window.first && row.hand_index <= through &&
          (!i || row.hand_index > rows[i - 1].hand_index) && row.seats?.some(s => s.seat_id === seatId))) {
      view.review_window = window;
    }
    view.model_wake = this.modelWake(session);
    this.assertNoModelLeak(view, "web_view");
    return view;
  }

  // 仅兼容旧核心只返回逐条布尔的时间线。新核心给出的完整名单优先于会话镜像。
  localHiddenFor(session) {
    return {
      players: [...session.hidden.players],
      ais: [...session.hidden.ais],
      seats: [...session.hidden.seats],
    };
  }

  // ------------------------------------------------------------------ 模型适配器驱动

  // 取意图 -> 起回合 -> 调推理运行时 -> 回填。
  //
  // 命令那三跳全部经 this.modelSurface 走，与远端模型客户端**同一条实现**。此前这里手搓
  // 了一份：在 this.sessions 上扇出、自己拼 claim_token、自己记 intent_id 到席位的对应。
  // 那份与 ModelCommandSurface 做的是同一件事，而两份同义实现只会朝一个方向漂——某一侧
  // 忘了带 claim_token 或漏了一席，表现是「AI 偶尔不说话」，没有任何东西会红。
  //
  // 收敛顺带修掉一个活性缺陷：起回合原本是裸 await，一次抛出会带走同一轮里后面所有席位，
  // 而那些席位的回合压根没起来，权威侧的租约救不了它们。模型面逐跳回 { ok, body }，
  // 所以一席的失败在结构上到不了别席。
  //
  // 没有推理运行时时整个循环不跑：没有模型就是没有 AI 发言，视图里 attached: false 如实
  // 说明。用脚本假装模型能力正是不能做的那件事。
  async driveOnce() {
    if (this.modelAdapter === null) return { started: 0, resolved: 0 };
    if (this.driving) return { started: 0, resolved: 0, skipped: true };
    this.driving = true;
    let started = 0;
    let resolved = 0;
    try {
      // 同一模型面只给内部驱动分派未外绑席位，外部绑定不能被模拟适配器抢领。
      const claim = await this.modelCommand("ai.take_intents", {});
      // 逐席失败已经被模型面收进 failures，不会中断别席。席位没了是正常结果，其余记账。
      for (const failure of claim.body?.result?.failures ?? []) {
        if (SEAT_GONE_CODES.includes(failure?.code)) continue;
        this.driveErrors.push({ at: this.now(), code: failure?.code ?? "take_intents_failed" });
        if (this.driveErrors.length > this.maxDriveErrors) this.driveErrors.shift();
      }
      // 取件期间也可能发生换绑：它已经使这轮已领取 id 全部失效，不再派发旧快照。
      for (const intent of claim.body?.result?.intents ?? []) {
        // claim_token 由模型面按 intent_id 补回（F5 世代围栏）。这里刻意不碰它：它是
        // 本宿主的领取凭证，经过这一层只会多一条搬运路径，而搬运途中可能改、可能忘。
        const startResult = await this.modelCommand("ai.start", { intent_id: intent.intent_id });
        if (!startResult.ok) {
          // 起回合失败是这一席的确定性结果，不是驱动故障：记一笔，继续下一席。
          this.driveErrors.push({
            at: this.now(),
            code: startResult.body?.code ?? "start_failed",
          });
          if (this.driveErrors.length > this.maxDriveErrors) this.driveErrors.shift();
          continue;
        }
        const turn = startResult.body.result.started;
        started += 1;

        // 推理运行时要知道自己在替哪一席说话，而意图里没有 seat_id（模型面摘掉了它）。
        // 从协调器自己的会话表里 join——句柄由模型面按 intent_id 记着。
        const seatId = this.seatIdForHandle(this.modelSurface.handleForId(turn.turn_id));

        // 适配器只看到权威给的上下文。它拿不到对手底牌，因为上下文是权威组装的。
        //
        // 三种失败在这里收敛成同一种结果：抛错、超时、返回畸形结构，全都落成一次 silent。
        // 理由是活性而不是整洁——回合悬着会一直占着 active_turn，该席在整个租约期内
        // 不可能再有第二次发言机会；而 driveOnce 是一个 for 循环，一席抛出会带走同一轮
        // 里后面所有席位，那些席位的回合压根没起来，权威侧的租约救不了它们。
        let decision;
        try {
          this.assertNoModelLeak(startResult.body.result.model_context, "model_adapter_context");
          decision = await withTimeout(
            this.modelAdapter.evaluate({
              seat_id: seatId,
              turn_id: turn.turn_id,
              context: startResult.body.result.model_context,
            }),
            this.adapterTimeoutMs,
          );
        } catch (error) {
          decision = {
            decision: "silent",
            failure: error?.code === "adapter_timeout"
              ? "adapter_timeout"
              : error?.message ?? "adapter_failed",
          };
        }

        // 归一化。模型返回的是自由结构，所以「不是我认识的形状」必须当成 silent 而不是
        // 原样转发：转发过去权威会拒，回合按 F5 的判断留在原地，于是这一席要等满租约
        // 才回到 IDLE——有界，但那两分钟里它一直显示在思考，而它其实早就没救了。
        const normalized = normalizeDecision(decision);
        if (normalized.failure !== undefined) {
          this.driveErrors.push({ at: this.now(), code: normalized.failure });
          if (this.driveErrors.length > this.maxDriveErrors) this.driveErrors.shift();
        }

        const params = { turn_id: turn.turn_id, decision: normalized.decision };
        if (normalized.decision === "public_speech") params.text = normalized.text;
        const resolveResult = await this.modelCommand("ai.resolve", params);
        if (resolveResult.ok) {
          resolved += 1;
        } else {
          // 回填被权威拒绝（额度耗尽、迟到跨手、文本超长）是正常的确定性结果，
          // 不是驱动故障。记录下来供诊断，不重试——重试会再消耗一次配额判定。
          this.driveErrors.push({
            at: this.now(),
            code: resolveResult.body?.code ?? "resolve_failed",
          });
          if (this.driveErrors.length > this.maxDriveErrors) this.driveErrors.shift();
        }
      }
    } finally {
      this.driving = false;
    }
    return { started, resolved };
  }

  // 连接租约的扫描表。与适配器驱动分开起，因为它必须在没有模型适配器时也运行：
  // 一桌没有 AI 的真人牌局同样需要掉线判定，而 startDriver 在 modelAdapter 为 null 时
  // 直接返回。合成一个表会让「没接模型的桌子永远判不了掉线」，且那件事在有模型的
  // 测试环境里看不出来。
  startSweeper() {
    if (this.stopping) return;
    if (this.sweepTimer !== null) return;
    this.sweepTimer = setInterval(() => {
      this.sweepConnections().catch((error) => {
        this.driveErrors.push({ at: this.now(), code: error?.code ?? "sweep_failed" });
        if (this.driveErrors.length > this.maxDriveErrors) this.driveErrors.shift();
      });
    }, this.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  startDriver() {
    if (this.stopping) return;
    if (this.driveTimer !== null || this.modelAdapter === null) return;
    this.driveTimer = setInterval(() => {
      this.driveOnce().catch((error) => {
        this.driveErrors.push({ at: this.now(), code: error?.code ?? "drive_failed" });
        if (this.driveErrors.length > this.maxDriveErrors) this.driveErrors.shift();
      });
    }, this.driveIntervalMs);
    this.driveTimer.unref?.();
  }

  stopDriver() {
    if (this.driveTimer === null) return;
    clearInterval(this.driveTimer);
    this.driveTimer = null;
  }

  stopSweeper() {
    if (this.sweepTimer === null) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  // ------------------------------------------------------------------ HTTP

  async handle(request, response) {
    const url = new URL(request.url, "http://127.0.0.1");

    if (request.method === "GET" && url.pathname === "/api/games") {
      sendJson(response, 200, {
        ok: true, games: await this.core.games(),
        invitation_site: this.invitationSite,
        invite_https_configured: this.publicOriginConfigured,
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/health") {
      sendJson(response, 200, {
        ok: true,
        service: "tokengame-table-web-host",
        core_transport: this.core.transport ?? "unknown",
        model_adapter_attached: this.modelAdapter !== null,
        // 报状态，不报令牌。远端宿主要能分辨「我令牌配错了」与「这台机器压根没开模型
        // 路由」——两者的处置完全不同，混同会让人去改令牌而不是去配上它。
        model_command_route: this.modelBindingEnabled ? "enabled" : "disabled",
        sessions: this.sessions.size,
      });
      return;
    }

    if (request.method === "GET") {
      await this.serveStatic(url, response);
      return;
    }

    if (request.method !== "POST") {
      sendJson(response, 405, { ok: false, code: "method_not_allowed" });
      return;
    }

    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      sendJson(response, 413, { ok: false, code: "request_body_too_large" });
      return;
    }
    // A proxy may switch targets between the public check and this request.
    // Never treat this optional comparison as an invitation or authentication.
    const expectedSite = request.headers["x-tokengold-invitation-site"];
    if ((url.pathname === "/api/room/preview" || url.pathname === "/api/room/join")
        && expectedSite !== undefined && expectedSite !== this.invitationSite) {
      request.resume();
      sendJson(response, 409, { ok: false, code: "invite_site_changed" });
      return;
    }
    const body = await readJson(request, MAX_BODY_BYTES);
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      sendJson(response, 400, { ok: false, code: "invalid_field", details: { field: "body" } });
      return;
    }

    switch (url.pathname) {
      case "/api/player/read":
      case "/api/player/relief":
      case "/api/player/save":
      case "/api/player/partner": {
        const player = await this.core.playerProfile(url.pathname.slice("/api/player/".length), body);
        sendJson(response, 200, { ok: true, player });
        return;
      }
      case "/api/room/preview": return this.postInvitePreview(response, body);
      case "/api/room/receipt": return this.postEntryReceipt(response, body);
      case "/api/room/create": return this.postRoomEntry("create", response, body);
      case "/api/room/join": return this.postRoomEntry("join", response, body);
      case "/api/session/resume": return this.postResume(response, body);
      case "/api/session/disconnect": return this.postDisconnect(response, body);
      case "/api/view": return this.postView(response, body);
      case "/api/action": return this.postAction(response, body);
      case "/api/model/command": return this.postModelCommand(request, response, body);
      case "/api/model/check": return this.postModelCheck(request, response, body);
      case "/api/model/bind": return this.postModelBind(response, body);
      case "/api/model/recover": return this.postModelRecover(response, body);
      case "/api/model/unbind": return this.postModelUnbind(response, body);
      case "/api/model/wake/start": return this.postModelWake(response, body, "start");
      case "/api/model/wake/status": return this.postModelWake(response, body, "status");
      case "/api/model/wake/stop": return this.postModelWake(response, body, "stop");
      case "/api/model/wake/connector/poll": return this.postRemoteWakeConnector(request, response, body, "poll");
      case "/api/model/wake/connector/ack": return this.postRemoteWakeConnector(request, response, body, "ack");
      default:
        sendJson(response, 404, { ok: false, code: "unknown_route" });
    }
  }

  async postRoomEntry(kind, response, body) {
    const submit = () => kind === "create" ? this.postCreate(response, body) : this.postJoin(response, body);
    if (!usableEntryKey(body.entry_key)) return submit();
    const owner = this.entryOwner(kind, body);
    const pending = this.pendingEntries.get(body.entry_key);
    if (pending) {
      if (pending.kind !== kind || pending.owner !== owner) throw new CoreError("entry_key_conflict", 409);
      await pending.result;
      return submit();
    }
    const result = submit();
    this.pendingEntries.set(body.entry_key, { kind, owner, result });
    try { await result; } finally { this.pendingEntries.delete(body.entry_key); }
  }

  // 回执只证明曾经入座。权威可能先于本机租约扫描释放了旧席，不能只看会话缓存。
  // 复用受凭据保护的读取，不续租、不保存或返回牌面。暂时不可达与已失效必须区分。
  async entrySeatLive(session) {
    try {
      const probe = await this.leaseCommand("view.hand", this.injected("view.hand", session, {}));
      if (probe?.hand !== null && (typeof probe?.hand?.hand_id !== "string" || !probe.hand.hand_id)) {
        throw new CoreError("connection_unconfirmed", 503);
      }
    } catch (error) {
      if (SEAT_GONE_CODES.includes(error?.code)) return false;
      throw error;
    }
    return true;
  }

  async postEntryReceipt(response, body) {
    const valid = v => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
    if (Object.keys(body).length !== 2 || !valid(body.profile_key) || !valid(body.receipt_ref)) {
      throw new CoreError("invalid_field", 400);
    }
    const proof = receiptProof(body.profile_key, body.receipt_ref);
    const available = session => {
      const now = this.now();
      return !(session.receipt_proof !== proof || session.model_left || now < session.opened_at ||
        now - session.opened_at >= RECEIPT_WINDOW_MS);
    };
    for (const session of this.sessions.values()) {
      if (!available(session)) continue;
      if (!await this.entrySeatLive(session) || !available(session) || this.sessions.get(session.token) !== session) break;
      // The normal resume route must still check and reconnect this seat.
      // No lease refresh, model calls, room creation or exposure of invites here.
      return sendJson(response, 200, { ok: true, session_token: session.token });
    }
    return sendJson(response, 200, { ok: true, session_token: null });
  }

  async postInvitePreview(response, body) {
    if (Object.keys(body).length !== 1 || typeof body.invite_code !== "string"
        || !/^[a-zA-Z0-9_-]{43}$/.test(body.invite_code)) throw new CoreError("invite_rejected", 403);
    let snapshot;
    try {
      snapshot = await this.core.previewInvite(body.invite_code);
    } catch (error) {
      // Never forward a remote error body (it may echo the invitation).
      if (["invite_rejected", "room_not_found"].includes(error?.code)) throw new CoreError("invite_rejected", 403);
      throw new CoreError("room_preview_unavailable", 503);
    }
    const { game_id, rules_version, occupied, max_seats, hand_active, buy_in } = snapshot ?? {};
    if (!gameCatalog().some(g => g.id === game_id && g.rules_version === rules_version)
        || !Number.isSafeInteger(max_seats) || max_seats < 2 || max_seats > 4
        || !Number.isSafeInteger(occupied) || occupied < 1 || occupied > max_seats
        || !Number.isSafeInteger(buy_in) || buy_in <= 0 || typeof hand_active !== "boolean") {
      throw new CoreError("room_preview_unavailable", 503);
    }
    sendJson(response, 200, { ok: true, preview: { game_id, rules_version, occupied, max_seats, hand_active, buy_in } });
  }

  invitationRoute(session) {
    if (typeof session.invite_code !== "string" || !session.invite_code) return {};
    return {
      invitation_site: this.invitationSite,
      ...(this.configuredPublicOrigin ? { invite_origin: this.configuredPublicOrigin } : {}),
    };
  }

  async postCreate(response, body) {
    const identity = this.entryOwner("create", body);
    const replay = this.entryReplay("create", body.entry_key, identity);
    if (replay !== null) return this.replyEntry(response, replay);
    if (this.core.transport === "http" && body.game_id !== undefined && body.game_id !== DEFAULT_GAME_ID
        && !(await this.core.games()).some(game => game.id === body.game_id)) throw new CoreError("unknown_game", 400);
    const created = await this.core.dispatch("room.create", {
      player_id: body.player_id,
      // 由协调器声明，不能被浏览器或旧 MCP 真人入口传来的同名字段关闭。
      initial_connection_required: true,
      ...(body.without_ai === true ? { without_ai: true } : {}),
      ...walletEntry(body),
      game_id: body.game_id === undefined ? DEFAULT_GAME_ID : body.game_id,
      table_rules_version: body.table_rules_version ?? "table-rules-v1",
      ...(body.max_seats === undefined ? {} : { max_seats: body.max_seats }),
    });
    // 凭据在这里出现一次，立刻换成句柄，之后任何面上都不再出现。
    const bound = this.custody.bindFromResult(created);
    const session = this.registerSession(bound, created.room);
    // 邀请码要给浏览器：建房的人必须看得见才能转给朋友（同 F6 对邀请码的判断）。
    // 只随建房者会话保留，供该会话刷新恢复；不进入公共视图或模型面。
    this.custody.remember(created.invite_code);
    session.invite_code = created.invite_code;
    const payload = {
      ok: true,
      session_token: session.token,
      seat_id: session.seat_id,
      // 连接 id 明确回给浏览器。openSession 用会话令牌当首个连接 id，而
      // postDisconnect 在缺参数时也回落到会话令牌——两处巧合相等，但依赖巧合会在
      // 任一侧改动时断掉，而断掉的表现是「点了掉线却没掉」，很难查。
      connection_id: session.first_connection_id,
      // 入口重放保留原响应；刷新另经有效会话恢复，二者都不重签发邀请码。
      invite_code: created.invite_code,
      ...this.invitationRoute(session),
      room_id: session.room_id,
      game_id: session.game_id,
    };
    rememberReceipt(session, body);
    this.rememberEntry("create", body.entry_key, identity, payload);
    return this.replyEntry(response, payload);
  }

  async postJoin(response, body) {
    const identity = this.entryOwner("join", body);
    const replay = this.entryReplay("join", body.entry_key, identity);
    if (replay !== null) return this.replyEntry(response, replay);
    const joined = await this.core.dispatch("room.join", {
      player_id: body.player_id,
      initial_connection_required: true,
      ...(body.without_ai === true ? { without_ai: true } : {}),
      ...walletEntry(body),
      invite_code: body.invite_code,
    });
    const bound = this.custody.bindFromResult(joined);
    const session = this.registerSession(bound, joined.room);
    const payload = {
      ok: true,
      session_token: session.token,
      seat_id: session.seat_id,
      connection_id: session.first_connection_id,
      room_id: session.room_id,
      game_id: session.game_id,
    };
    rememberReceipt(session, body);
    this.rememberEntry("join", body.entry_key, identity, payload);
    return this.replyEntry(response, payload);
  }

  // 房间和买入已经成立。先登记原回执，再尝试首连。若首连响应丢失，重试只补这条
  // 连接，不重做入座。成功交付过的入口照旧只回放原响应，不借重放延长租约。
  async replyEntry(response, payload) {
    const session = this.requireSession(payload.session_token);
    if (session.model_left) throw new CoreError("entry_key_expired", 409);
    if (!session.first_connected) {
      try { await this.connect(session, session.first_connection_id); }
      catch (error) {
        if (SEAT_GONE_CODES.includes(error?.code)) throw new CoreError("entry_key_expired", 409);
        throw error;
      }
    } else if (!await this.entrySeatLive(session)) {
      throw new CoreError("entry_key_expired", 409);
    }
    if (session.model_left || this.sessions.get(session.token) !== session) {
      throw new CoreError("entry_key_expired", 409);
    }
    sendJson(response, 200, payload);
  }

  entryOwner(kind, body) {
    if (body.without_ai !== undefined && typeof body.without_ai !== "boolean") {
      throw new CoreError("invalid_field", 400, { field: "without_ai" });
    }
    const owner = body.profile_key === undefined ? "guest:" + body.player_id
      : "profile:" + require("../authority/player-wallet.cjs").keyHash(body.profile_key);
    // A lost entry response must not silently replay a seat with a different AI choice.
    const withoutAi = body.without_ai === true;
    if (kind === "join") return JSON.stringify([owner, body.invite_code, withoutAi]);
    const game = body.game_id === undefined ? DEFAULT_GAME_ID : body.game_id;
    return JSON.stringify([owner, game, Object.hasOwn(body, "max_seats"), body.max_seats, withoutAi]);
  }

  async openSession(bound, room) {
    const session = this.registerSession(bound, room);
    await this.connect(session, session.first_connection_id);
    return session;
  }

  registerSession(bound, room) {
    if (bound.seat_handle === null) {
      throw new CoreError("seat_handle_missing", 500);
    }
    const token = this.sessionToken();
    const session = {
      token,
      seat_handle: bound.seat_handle,
      seat_id: bound.seat_id,
      room_id: room?.room_id,
      game_id: room?.game_id ?? DEFAULT_GAME_ID,
      // 一个会话可以有多个连接：同一玩家开两个窗口是合法的，而权威的保留窗要求「最后一个
      // 有效连接消失」才起算。把连接 id 收成集合而不是一个字段，正是为了不把两个窗口
      // 中的一个关掉说成掉线。
      connections: new Set(),
      first_connection_id: token,
      first_connected: false,
      // 发出请求后，即使没有收到应答，权威侧也可能已经记为在线。
      // 这些 ID 只参与到期清理，不能冒充当前已经连通的浏览器。
      connecting: new Map(),
      closing: new Map(),
      webLeases: new Map(),
      nextWebLease: 0,
      // 连接 id -> 最后一次续租时刻。按连接而不是按会话记：同一玩家开两个窗口时，
      // 关掉一个只该让那一个连接过期，另一个还在轮询就不算掉线。按会话记会把
      // 「关掉其中一个窗口」说成掉线，而那正是 connections 做成集合要避免的事。
      last_seen: new Map(),
      hidden: { players: [], ais: [], seats: [] },
      hidden_revision: 0,
      opened_at: this.now(),
      model_generation: 0,
      model_cancel_revision: null,
      model_cancel_id: null,
      model_work_revision: null,
      model_left: false,
      model_leave_pending: 0,
      model_pending: false,
      model_requests: new Map(),
    };
    this.sessions.set(token, session);
    // 首连也可能只有权威收到请求、协调器收不到确认。
    // 租约扫描同理，但它与有没有适配器无关。
    this.startSweeper();
    return session;
  }

  async connect(session, connectionIdValue) {
    const connectionId = typeof connectionIdValue === "string" && connectionIdValue !== ""
      ? connectionIdValue
      : `conn-${require("node:crypto").randomUUID()}`;
    await this.dispatchConnect(session, { connection_id: connectionId });
    return connectionId;
  }

  async dispatchConnect(session, params) {
    // 代次和续约由托管连接的协调器决定，忽略网页提交的同名字段。
    const request = { ...this.injected("seat.connect", session, params) };
    delete request.web_lease;
    delete request.renew_only;
    const connectionId = leaseId(request.connection_id);
    if (session.closing.has(connectionId)) await session.closing.get(connectionId);
    if (this.stopping) throw new CoreError("connection_unconfirmed", 503);
    const pending = session.connecting.get(connectionId);
    if (pending?.running) return pending.running;
    const attempt = { since: this.now(), running: null };
    if (this.core.transport === "http") {
      request.web_lease = ++session.nextWebLease;
      session.webLeases.set(connectionId, { generation: request.web_lease, since: attempt.since, pending: null });
    }
    session.connecting.set(connectionId, attempt);
    // 已有连接重新 resume 时也以最新一次权威确认作准。
    session.connections.delete(connectionId);
    session.last_seen.delete(connectionId);
    attempt.running = this.confirmConnection(session, request, attempt);
    this.activeConnects.add(attempt.running);
    try {
      return await attempt.running;
    } catch (error) {
      // 确切拒绝无需向上游发送无效 ID。传输故障则保留记录，扫表时幂等断开。
      if (error?.code === "invalid_field" || SEAT_GONE_CODES.includes(error?.code)) {
        if (session.connecting.get(connectionId) === attempt) {
          session.connecting.delete(connectionId);
          session.webLeases.delete(connectionId);
        }
      } else if (this.sessions.get(session.token) === session &&
          !session.connections.has(connectionId) && !session.connecting.has(connectionId)) {
        // 若旧请求在断开之后才落入权威，成功迟到和确认丢失都要再清理一次。
        // 新一代同 ID 连接已经存在时，不动它的状态或计时。
        session.connecting.set(connectionId, { since: attempt.since, running: null });
      }
      throw error;
    } finally {
      this.activeConnects.delete(attempt.running);
      attempt.running = null;
    }
  }

  async leaseCommand(command, request) {
    // 远端核心的取消是 409。这里由本机给租约请求设置了时限，超时说明结果
    // 仍不确定，不能让浏览器当作入座被拒而清除收据，或在重连期间丢掉会话。
    try {
      return await this.core.dispatch(command, request, { signal: AbortSignal.timeout(this.connectionLeaseMs) });
    } catch (error) {
      if (error?.code === "core_request_cancelled") throw new CoreError("connection_unconfirmed", 503);
      throw error;
    }
  }

  async confirmConnection(session, request, attempt) {
    const connectionId = request.connection_id;
    const result = await this.leaseCommand("seat.connect", request);
    checkLeaseReply(result?.connected, session, connectionId, 1);
    if (this.sessions.get(session.token) !== session) throw new CoreError("web_session_unknown", 403);
    if (session.connecting.get(connectionId) !== attempt) {
      throw new CoreError("connection_superseded", 503);
    }
    session.connecting.delete(connectionId);
    session.connections.add(connectionId);
    if (connectionId === session.first_connection_id) session.first_connected = true;
    this.startDriver();
    // 建连接即开始计租。不设的话新连接的 last_seen 是 undefined，第一次扫描就把它
    // 当成过期——刚打开的页面立刻被判掉线。
    session.last_seen.set(connectionId, this.now());
    return result;
  }

  async renewWebConnection(session, connectionId, lease, since) {
    const current = () => !this.stopping && this.sessions.get(session.token) === session &&
      session.connections.has(connectionId) && session.webLeases.get(connectionId) === lease;
    const request = this.injected("seat.connect", session, {
      connection_id: connectionId, web_lease: lease.generation, renew_only: true,
    });
    try {
      const result = await this.leaseCommand("seat.connect", request);
      checkLeaseReply(result?.connected, session, connectionId, 1);
    } catch (error) {
      // 权威已判过期、原席仍在，且发出请求的标签仍然有效，才允许重新登记。
      // 迟到的旧续约自身绝不能把已经离开的页面重新登记为在线。
      if (error?.code !== "seat_not_connected" || !current()) throw error;
      return this.connect(session, connectionId);
    }
    if (!current()) throw new CoreError("connection_superseded", 503);
    lease.since = since;
    return connectionId;
  }

  // 续租。只接受带 connection_id 的认证视图轮询。
  //
  // 刻意不新增一条专用心跳路由：浏览器每 700ms 都在读视图，那条请求本身就是最可靠的
  // 存活证据。另发一种心跳意味着页面在后台被浏览器节流时，视图还在轮询而心跳被推迟，
  // 于是一个正在正常使用的页面被判掉线。
  async touchConnection(session, connectionIdValue) {
    const connectionId = typeof connectionIdValue === "string" && connectionIdValue !== ""
      ? connectionIdValue
      : null;
    if (connectionId === null) return null;
    if (session.connections.has(connectionId)) {
      const now = this.now();
      session.last_seen.set(connectionId, now);
      const lease = session.webLeases.get(connectionId);
      if (lease?.pending) return lease.pending;
      if (lease && now - lease.since >= WEB_RENEW_INTERVAL_MS) {
        lease.pending = this.renewWebConnection(session, connectionId, lease, now);
        try { return await lease.pending; }
        finally { lease.pending = null; }
      }
      return connectionId;
    }

    // 不在集合里，说明这个连接先前被租约扫描摘掉了——典型情形是拔网线：页面一直在轮询，
    // 只是有一段时间到不了这里。网络回来后必须重新建连，不能只是「忽略这个 id」。
    //
    // 忽略的后果不显眼但很坏：页面自己看到的是一份正常更新的牌桌（view.projection 与
    // view.hand 都不需要连接），同桌看到的却是一个永远掉线的人，结算时被判 SIT_OUT，
    // 保留窗走完位子被收走——而这个人全程都在正常使用。
    //
    // 授权面没有放宽。重建连的凭据是会话令牌，与 /api/session/resume 要的是同一份证明；
    // 这里只是把「必须点一下才能回来」变成「轮询通了就回来」。
    //
    // 沿用调用方给的 id 而不是铸新的：它就是同一个标签页。铸新会让忽略返回值的客户端
    // 每次轮询多出一个连接，那个集合没有上界；沿用则是幂等的，上界就是客户端实际用过的
    // 不同 id 数量。
    //
    // 只碰 this.sessions 里的这一个会话。刻意不按 id 去全局找连接属于谁——那样一个会话
    // 就能改另一个会话的连接集合，而 id 是调用方随口给的字符串。
    return this.connect(session, connectionId);
  }

  // 显式断开一个连接。postDisconnect 与 beacon 都走这里。
  async disconnect(session, connectionIdValue) {
    const connectionId = typeof connectionIdValue === "string" && connectionIdValue !== ""
      ? connectionIdValue
      : session.token;
    await this.dispatchDisconnect(session, { connection_id: connectionId });
    return session.connections.size;
  }

  async dispatchDisconnect(session, params) {
    const request = this.injected("seat.disconnect", session, params);
    const connectionId = leaseId(request.connection_id);
    if (session.closing.has(connectionId)) return session.closing.get(connectionId);
    const closing = this.closeConnection(session, request);
    session.closing.set(connectionId, closing);
    try { return await closing; }
    finally { session.closing.delete(connectionId); }
  }

  async closeConnection(session, request) {
    const connectionId = request.connection_id;
    const lease = session.webLeases.get(connectionId);
    request = { ...request };
    delete request.web_lease;
    delete request.renew_only;
    if (lease) request.web_lease = lease.generation;
    const since = session.connecting.get(connectionId)?.since ?? session.last_seen.get(connectionId);
    session.connecting.delete(connectionId);
    session.connections.delete(connectionId);
    session.last_seen.delete(connectionId);
    try {
      const result = await this.leaseCommand("seat.disconnect", request);
      checkLeaseReply(result?.disconnected, session, connectionId, 0);
      session.webLeases.delete(connectionId);
      return result;
    } catch (error) {
      if (connectionGone(error)) session.webLeases.delete(connectionId);
      // 丢失断开回执时，后续视图必须重新建连，不能只在本机续租。
      if (since !== undefined && !connectionGone(error)) {
        session.connecting.set(connectionId, { since, running: null });
      }
      throw error;
    }
  }

  // 扫过期连接，并清理已被权威释放的席位。
  //
  // 两件事放在一次扫描里是因为它们的触发条件是同一条时间线：连接过期 -> 保留窗起算 ->
  // 保留窗到期 -> 权威释放席位 -> 本层该把会话与托管绑定一起删掉。分成两个定时器只会
  // 让「席位已经没了但会话还在」多出一个可观察的窗口。
  async sweepConnections() {
    const at = this.now();
    const disconnected = [];
    const cleaned = [];
    let failure;

    for (const session of [...this.sessions.values()]) {
      const ids = [...session.connections, ...session.connecting.keys()];
      for (const connectionId of ids) {
        if (session.closing.has(connectionId) || this.sessions.get(session.token) !== session) continue;
        const pending = session.connecting.get(connectionId);
        if (pending) {
          if (at - pending.since <= this.connectionLeaseMs) continue;
        } else {
          if (!session.connections.has(connectionId)) continue;
          const seen = session.last_seen.get(connectionId) ?? session.opened_at;
          if (at - seen <= this.connectionLeaseMs) continue;
        }
        try {
          await this.disconnect(session, connectionId);
          disconnected.push(connectionId);
        } catch (error) {
          // 席位已经被释放或凭据已吊销时，seat.disconnect 会被拒。那不是故障：
          // 要断的东西已经不存在了。把连接从本层摘掉，剩下的交给下面的清理。
          if (!SEAT_GONE_CODES.includes(error?.code)) failure ??= error;
        }
      }
    }

    // 席位是否还在。探针用 view.hand 而不是 view.seat：view.seat 只收公开的 seat_id，
    // 它回答的是「这个位子还在桌上吗」，而这里要问的是「本会话手里这份凭据还代表这一席
    // 吗」。位子被释放后又被别人坐上时两者会分道扬镳——view.seat 照样成功，于是一份指向
    // 陌生人席位的旧会话被判定为健在。view.hand 走 requireSeatCredential，凭据吊销和
    // 席位消失都会明确报出来。
    //
    // 顺带的代价是它会取一次底牌，扫描因此比 view.seat 重一点。可以接受：扫描周期是租约的
    // 四分之一，而这个探针的返回值被丢掉，不进任何面向模型或浏览器的通道。
    for (const session of [...this.sessions.values()]) {
      let gone = false;
      try {
        await this.core.dispatch("view.hand", this.injected("view.hand", session, {}));
      } catch (error) {
        gone = SEAT_GONE_CODES.includes(error?.code);
        if (!gone) failure ??= error;
      }
      if (!gone || this.sessions.get(session.token) !== session) continue;
      session.model_left = true;
      this.revokeModelBinding(session);
      this.modelSurface.forgetHandle(session.seat_handle);
      void this.wakeSessions.forgetHandle(session.seat_handle);
      // 释放后删 web session、custody binding 与相关凭据。留着任何一样都等于
      // 一个指向不存在席位的令牌仍然可用，而凭据还躺在内存里。
      this.sessions.delete(session.token);
      this.custody.forget(session.seat_handle);
      // 入口键跟着会话一起走。留着的话它既是一份指向不存在会话的长期凭据，也是一张
      // 永不收缩的表。这是唯一的清理点——entryReplay 那边刻意没有兜底的懒清理，理由
      // 记在那里。
      this.forgetEntryKeysFor(session.token);
      cleaned.push(session.seat_id);
    }

    // 有问题的桌仍然要报告，但不能让后面的房间停止掉线回收。
    if (failure) throw failure;
    return { disconnected, cleaned };
  }

  // 真人的本席有限通知授权。没有模型命令入口，不接受 model_token 代替本人会话。
  async postModelWake(response, body, action) {
    const session = this.requireSession(body.session_token);
    const binding = this.modelBindings.get(session.seat_handle);
    if (!this.modelBindingEnabled || binding === undefined) throw new CoreError("model_binding_required", 403);
    this.assertModelSessionCurrent(session, binding.generation);
    const trustedScope = { seat_handle: session.seat_handle, binding_id: binding.binding_id };
    const { session_token: _sessionToken, ...input } = body;
    let wake;
    if (action === "start") {
      wake = this.wakeSessions.start(trustedScope, input);
    } else {
      if (Object.keys(input).some((key) => key !== "request_id")) {
        throw new CoreError("invalid_field", 400, { field: "wake_control" });
      }
      wake = action === "status" ? this.wakeSessions.status(trustedScope, input.request_id)
        : await this.wakeSessions.stop(trustedScope, input.request_id);
      this.assertModelSessionCurrent(session, binding.generation);
    }
    sendJson(response, 200, { ok: true, wake: { ...this.visibleWake(wake),
      target_configured: this.wakeSessions.targetConfiguredFor(trustedScope) } });
  }

  // 出站连接器与 MCP 使用同一席受限模型令牌；网页 session token 不能在这里换成模型身份。
  // 该路由不接受命令/正文/牌局动作，只交付已经由真人有限窗口授权的通知与传输回执。
  async postRemoteWakeConnector(request, response, body, action) {
    const authenticated = await this.authenticateModelRequest(request, response);
    if (authenticated === null) return;
    if (this.remoteWakeBroker === null) throw new CoreError("wake_connector_disabled", 503);
    if (!this.verifyModelContract(body, response)) return;
    const { session, binding, trustedScope } = authenticated;
    const scope = this.modelSurface.captureScope(trustedScope);
    const { contract_version: _version, ...input } = body;
    binding.last_seen_at = this.now();
    if (action === "ack") {
      const result = this.remoteWakeBroker.ack(scope, input);
      this.assertModelSessionCurrent(session, binding.generation);
      sendJson(response, 200, { ok: true, ...result });
      return;
    }
    const controller = new AbortController();
    const onClose = () => { if (!response.writableEnded) controller.abort(); };
    response.once("close", onClose);
    response.once("error", onClose);
    try {
      const result = await this.remoteWakeBroker.poll(scope, input, { signal: controller.signal });
      await this.verifyModelSession(session, binding.generation);
      if (!response.destroyed) sendJson(response, 200, { ok: true, ...result });
    } catch (error) {
      if (!response.destroyed) throw error;
    } finally {
      response.off("close", onClose);
      response.off("error", onClose);
    }
  }

  async readWakeState(trustedScope, operation) {
    const scope = this.modelSurface.captureScope(trustedScope);
    const session = [...this.sessions.values()].find((entry) => entry.seat_handle === scope.handle);
    try {
      const { seat, ai } = await this.core.dispatch("view.seat", { seat_id: session.seat_id }, operation);
      this.modelSurface.assertScopeCurrent(scope);
      if (seat.privacy_fence || seat.leave_requested || seat.state === "RELEASED") {
        session.model_left = true;
        this.revokeModelBinding(session);
        throw new CoreError("seat_leaving", 403);
      }
      // 不把整张 view.seat 或任何上下文放进通知账，只有资格与精确 active-turn 核对。
      return { mode: ai.mode, active_turn_id: ai.active_turn_id };
    } catch (error) {
      if (SEAT_GONE_CODES.includes(error?.code)) {
        session.model_left = true;
        this.revokeModelBinding(session);
      }
      throw error;
    }
  }

  async authenticateModelRequest(request, response) {
    const token = request.headers[MODEL_COMMAND_TOKEN_HEADER];
    if (this.modelCommandToken !== null && sameToken(token, this.modelCommandToken)) {
      sendJson(response, 403, { ok: false, code: "model_binding_required" });
      return null;
    }
    // 门在读命令之前。关着的路由不该有机会解析请求内容，也不该回显它。
    if (!this.modelBindingEnabled) {
      sendJson(response, 503, { ok: false, code: "model_command_route_disabled" });
      return null;
    }
    const binding = [...this.modelBindings.values()].find((entry) => sameToken(token, entry.token));
    if (binding === undefined) {
      // 只回码。回显命令名或席位数会让这条路变成枚举口：不带令牌就能问出
      // 「这个协调器上有几席」「这条命令存不存在」。
      sendJson(response, 403, { ok: false, code: "model_command_token_rejected" });
      return null;
    }
    const session = this.sessions.get(binding.session_token);
    if (session === undefined) {
      sendJson(response, 403, { ok: false, code: "model_command_token_rejected" });
      return null;
    }
    try {
      await this.verifyModelSession(session, binding.generation);
    } catch (error) {
      if (!SEAT_GONE_CODES.includes(error?.code) && !["seat_leaving", "model_binding_changed"].includes(error?.code)) throw error;
      sendJson(response, 403, { ok: false, code: "model_command_token_rejected" });
      return null;
    }
    return { session, binding,
      trustedScope: { seat_handle: session.seat_handle, binding_id: binding.binding_id } };
  }

  verifyModelContract(body, response) {
    // 合同版本闸门。在令牌之后，因为未鉴权的调用者不该问出本机跑的是哪一版。
    //
    // 沿用核心 /command 那两个码，不另发明：跨版本这件事在两条边界上是同一件事，两套码
    // 会让日志里读不出「哪一段跨版本了」。缺失也拒——放行等于让这条检查对任何从不带版本的
    // 客户端永远不会红。
    if (body.contract_version === undefined) {
      sendJson(response, 400, {
        ok: false,
        code: "contract_version_missing",
        details: { expected: CONTRACT_VERSION },
      });
      return false;
    }
    if (body.contract_version !== CONTRACT_VERSION) {
      sendJson(response, 400, {
        ok: false,
        code: "contract_version_mismatch",
        details: { expected: CONTRACT_VERSION, received: typeof body.contract_version === "number" ? body.contract_version : null },
      });
      return false;
    }
    return true;
  }

  // 本地 Agent 的无模型检查；不领取意图，也不返回任何席位投影。
  async postModelCheck(request, response, body) {
    const authenticated = await this.authenticateModelRequest(request, response);
    if (authenticated === null || !this.verifyModelContract(body, response)) return;
    if (Object.keys(body).some((key) => key !== "contract_version")) {
      throw new CoreError("invalid_field", 400, { field: "model_check" });
    }
    const { session, binding } = authenticated;
    await this.verifyModelSession(session, binding.generation);
    this.assertModelSessionCurrent(session, binding.generation);
    const { USAGE_SCOPE_HEADER, usageScopeDigest } = require("../shared/model-connection-file.cjs");
    const scope = request.headers[USAGE_SCOPE_HEADER] === "v1" ? usageScopeDigest(session.room_id, session.seat_id) : undefined;
    sendJson(response, 200, { ok: true, binding: "active" }, scope ? { [USAGE_SCOPE_HEADER]: scope } : {});
  }

  // 远端模型客户端的入口。MCP 与连接器复用同一鉴权边界，但只有本路由可调用模型命令。
  async postModelCommand(request, response, body) {
    const authenticated = await this.authenticateModelRequest(request, response);
    if (authenticated === null || !this.verifyModelContract(body, response)) return;
    const { session, binding, trustedScope } = authenticated;
    binding.last_seen_at = this.now();
    const result = await this.modelCommand(body.command, body.params ?? {}, trustedScope);
    // 核心可能已经完成，但响应仍在路上。此时撤销/离桌/到期必须扣下私有上下文，不能回填 id。
    await this.verifyModelSession(session, binding.generation);
    // 出门前净化并扫描。模型面不该收到秘密，但「不该」要有一道实测的门兜住——与 MCP
    // 进程那一侧同一条理由，而现在这道门在协调器里，所以两种传输共用它。
    const sanitized = this.sanitizeModelTokens(this.custody.sanitizeResult(result.body));
    this.assertNoModelLeak(sanitized, "model_command_response");
    // ok 由路由补。模型面内部的 body 形状是 { result } / { code }，不带 ok——而 HTTP
    // 调用方必须能不看状态码就分辨成败：状态码会被代理改写，body 不会。
    const status = result.status ?? (result.ok ? 200 : 400);
    sendJson(response, status, { ...sanitized, ok: result.ok, status, contract_version: CONTRACT_VERSION });
  }

  // 刷新页面后重新建连接。
  //
  // 这条路径正是「协调器活着、只有浏览器断了」那种掉线，也就是恢复窗要覆盖的主要场合：
  // 凭据一直在本进程内存里，浏览器只需要证明自己还持有会话令牌。凭据不经浏览器往返，
  // 所以刷新不构成一次泄漏机会（F6 的判断在这里同样成立）。
  //
  // 协调器自己重启则句柄和凭据一起丢失。独立权威判定最后一条连接失效后再保留 120 秒。
  // 仍遵守 seat-custody.cjs 的约束，不向浏览器下发恢复凭据。
  async postResume(response, body) {
    const session = this.requireSession(body.session_token);
    // 不带 connection_id 时铸一个新的，不回落到会话令牌本身。
    //
    // 回落看起来更省事——「同一个标签页回来了」在权威侧确实是同一个连接。但会话令牌当连接
    // id 意味着凡是持有该令牌的页面都共用一条连接：Chrome 的「复制标签页」会把
    // sessionStorage 一起复制，于是两个页面都用同一个 id 轮询，其中任一个关掉时发出的
    // beacon 会把另一个也断掉——而那个页面还在正常轮询，touchConnection 却因为 id 已被
    // 移出集合而不再续租，于是它在权威侧永久显示掉线。铸新 id 让每个页面各自一条租约，
    // 关一个只影响一个。
    //
    // 刷新残留的旧连接不需要在这里处理：pagehide 的 beacon 通常已经把它摘掉，没摘掉的
    // 也会在一个租约周期内被扫描判掉。而权威按连接 Set 计数、只在集合空掉时起保留窗，
    // 所以「新连接已建 + 旧 beacon 迟到」这种乱序不会误判掉线。
    const connectionId = await this.connect(session, body.connection_id);
    sendJson(response, 200, {
      ok: true,
      session_token: session.token,
      seat_id: session.seat_id,
      connection_id: connectionId,
      room_id: session.room_id,
      game_id: session.game_id,
      connection_count: session.connections.size,
      ...(typeof session.invite_code === "string" ? { invite_code: session.invite_code } : {}),
      ...this.invitationRoute(session),
    });
  }

  // 显式断开。浏览器关闭标签页时发（sendBeacon / pagehide），也用于手动演示掉线恢复。
  //
  // 不在这里删会话：删了就等于把凭据也丢了，而 120 秒恢复窗的意义正是「这个人还能回来」。
  // 会话留着、连接摘掉，与权威侧「保留窗从最后一个连接消失起算」对齐。
  async postDisconnect(response, body) {
    const session = this.requireSession(body.session_token);
    const remaining = await this.disconnect(session, body.connection_id);
    sendJson(response, 200, {
      ok: true,
      connection_count: remaining,
    });
  }

  async postView(response, body) {
    const session = this.requireSession(body.session_token);
    const chat = typeof body.chat_cursor === "string" && /^v1(?:\.[a-f0-9]{64})?$/.test(body.chat_cursor)
      ? { previous: session.chatReceipt?.cursor === body.chat_cursor ? session.chatReceipt : null } : null;
    const view = await this.buildView(session, {
      connectionId: body.connection_id, reviewAfter: body.review_after, chat,
    });
    // 同一请求锁定原回执，异步返回不能借用其他轮询的游标。局部结果只算气泡和提问进度。
    if (chat?.reused) {
      delete view.messages;
      sendJson(response, 200, { ok: true, view, chat_cursor: chat.previous.cursor, chat_unchanged: true });
      return;
    }
    if (chat && view.messages.length && view.viewer_seat_id && view.room?.room_id) {
      const digest = createHash("sha256").update(JSON.stringify([
        view.room.room_id, view.viewer_seat_id, view.messages,
        view.seats.map(s => [s.seat_id, s.player_identity?.nickname]),
      ])).digest("hex");
      const cursor = "v1." + digest;
      session.chatReceipt = chat.next ? { ...chat.next, cursor } : null;
      const reuse = cursor === body.chat_cursor;
      if (reuse) delete view.messages;
      sendJson(response, 200, { ok: true, view, chat_cursor: cursor, chat_unchanged: reuse });
      return;
    }
    sendJson(response, 200, { ok: true, view });
  }

  async postAction(response, body) {
    const session = this.requireSession(body.session_token);
    const command = typeof body.command === "string" ? body.command : "";
    if (!BROWSER_ACTIONS.includes(command)) {
      // 未知或不允许的命令一律同一个码。区分「不存在」与「不许你调」会把这里变成
      // 命令面的探测口。
      sendJson(response, 403, { ok: false, code: "action_not_permitted", details: { command } });
      return;
    }
    const params = body.params === undefined ? {} : body.params;
    if (params === null || typeof params !== "object" || Array.isArray(params)) {
      sendJson(response, 400, { ok: false, code: "invalid_field", details: { field: "params" } });
      return;
    }

    if (params.room_id !== undefined && params.room_id !== session.room_id) throw new CoreError("room_scope_mismatch", 409);
    const leaving = command === "seat.leave";
    if (command === "ai.set_mode" && params.mode === "OFF") {
      // 停自动通知先于远端 OFF；真正禁止公开仍由原有权威 OFF 完成。
      void this.wakeSessions.stopHandle(session.seat_handle, "seat_ai_off");
    }
    if (leaving) {
      delete session.receipt_proof;
      // 真人离桌的隐私意图先围住模型权限，不等远端核心往返成功才撤销。
      session.model_left = true;
      this.revokeModelBinding(session);
      session.model_leave_pending += 1;
    }
    let result;
    try {
      // 旧客户端也能经动作入口显式连接。必须跟专用路由使用同一套连接租约。
      if (command === "seat.connect") result = await this.dispatchConnect(session, params);
      else if (command === "seat.disconnect") result = await this.dispatchDisconnect(session, params);
      else result = await this.core.dispatch(command, this.injected(command, session, params));
      if (command === "room.confirm_public_scope") delete session.receipt_proof;
    } finally {
      // 只结清本次在途计数，不按迟到成功/失败恢复任何权限。所有leave结束后，
      // 本人仍须用新key显式授权并重问权威，不能从刷新或旧请求重放恢复。
      if (leaving) session.model_leave_pending -= 1;
      // 即使回执丢失，权威也可能已经写入。跨过此处的旧读取交给下一轮重取。
      if (command === "ai.hide_local") session.hidden_revision += 1;
    }

    // 仅为旧核心在成功后保留兼容镜像。
    if (command === "ai.hide_local") {
      this.recordHidden(session, params);
    }

    // 动作返回里可能带凭据形状的东西（不该有，但这一层不假设上游永远正确）。
    const sanitized = this.sanitizeModelTokens(this.custody.sanitizeResult(result));
    this.assertNoModelLeak(sanitized, "web_action_result");
    sendJson(response, 200, { ok: true, result: sanitized });
  }

  recordHidden(session, params) {
    const bucket = { player: "players", ai: "ais", seat: "seats" }[params.target];
    if (bucket === undefined) return;
    const id = params.target_id;
    if (typeof id !== "string") return;
    const list = session.hidden[bucket];
    const hidden = params.hidden !== false;
    const index = list.indexOf(id);
    if (hidden && index === -1) list.push(id);
    if (!hidden && index !== -1) list.splice(index, 1);
  }

  async serveStatic(url, response) {
    const files = {
      "/": ["index.html", "text/html; charset=utf-8"],
      "/index.html": ["index.html", "text/html; charset=utf-8"],
      "/practice": ["practice.html", "text/html; charset=utf-8"],
      "/practice.html": ["practice.html", "text/html; charset=utf-8"],
      "/practice.css": ["practice.css", "text/css; charset=utf-8"],
      "/showdown.css": ["showdown.css", "text/css; charset=utf-8"],
      "/practice.mjs": ["practice.mjs", "text/javascript; charset=utf-8"],
      "/rank-guide.js": ["rank-guide.js", "text/javascript; charset=utf-8"],
      "/practice-worker.mjs": ["practice-worker.mjs", "text/javascript; charset=utf-8"],
      "/practice-core.mjs": ["practice-core.mjs", "text/javascript; charset=utf-8"],
      "/practice/cards.mjs": ["../../src/game/playing-cards.cjs", "text/javascript; charset=utf-8"],
      "/practice/holdem.mjs": ["../../src/game/holdem.cjs", "text/javascript; charset=utf-8"],
      "/practice/zhajinhua.mjs": ["../../src/game/zhajinhua.cjs", "text/javascript; charset=utf-8"],
      "/table.js": ["table.js", "text/javascript; charset=utf-8"],
      "/player-panel.mjs": ["player-panel.mjs", "text/javascript; charset=utf-8"],
      "/wake-controls.mjs": ["wake-controls.mjs", "text/javascript; charset=utf-8"],
      "/agent-connection.mjs": ["agent-connection.mjs", "text/javascript; charset=utf-8"],
      "/ai-usage.mjs": ["ai-usage.mjs", "text/javascript; charset=utf-8"],
      "/first-play.css": ["first-play.css", "text/css; charset=utf-8"],
      "/first-play.mjs": ["first-play.mjs", "text/javascript; charset=utf-8"],
      "/module-exchange.mjs": ["module-exchange.mjs", "text/javascript; charset=utf-8"],
      "/hand-library.mjs": ["hand-library.mjs", "text/javascript; charset=utf-8"],
      "/companion-feedback.mjs": ["companion-feedback.mjs", "text/javascript; charset=utf-8"],
      "/replay-theater.mjs": ["replay-theater.mjs", "text/javascript; charset=utf-8"],
      "/hand-library.css": ["hand-library.css", "text/css; charset=utf-8"],
      "/profile-lab.mjs": ["profile-lab.mjs", "text/javascript; charset=utf-8"],
      "/profile-lab.css": ["profile-lab.css", "text/css; charset=utf-8"],
      "/game-library.mjs": ["game-library.mjs", "text/javascript; charset=utf-8"],
      "/hand-insights.mjs": ["hand-insights.mjs", "text/javascript; charset=utf-8"],
      "/game-library.css": ["game-library.css", "text/css; charset=utf-8"],
      "/room-tools.js": ["room-tools.js", "text/javascript; charset=utf-8"],
      "/invitation-ui.js": ["invitation-ui.js", "text/javascript; charset=utf-8"],
      "/connection-guide.js": ["connection-guide.js", "text/javascript; charset=utf-8"],
      "/hand-guide.js": ["hand-guide.js", "text/javascript; charset=utf-8"],
      "/wager-sizing.js": ["wager-sizing.js", "text/javascript; charset=utf-8"],
      "/table-motion.js": ["table-motion.js", "text/javascript; charset=utf-8"],
      "/table-foley.js": ["table-foley.js", "text/javascript; charset=utf-8"],
      "/table-effects.js": ["table-effects.js", "text/javascript; charset=utf-8"],
      "/table-effects.css": ["table-effects.css", "text/css; charset=utf-8"],
      "/table-experience.js": ["table-experience.js", "text/javascript; charset=utf-8"],
      "/review-check.js": ["review-check.js", "text/javascript; charset=utf-8"],
      "/table-experience.css": ["table-experience.css", "text/css; charset=utf-8"],
      "/game-catalog.js": ["../../src/shared/game-catalog.js", "text/javascript; charset=utf-8"],
      "/companion-presets.js": ["../../src/shared/companion-presets.js", "text/javascript; charset=utf-8"],
      "/card-insight.js": ["../../src/shared/card-insight.js", "text/javascript; charset=utf-8"],
      "/studio-companion.js": ["studio-companion.js", "text/javascript; charset=utf-8"],
      "/studio-companion.css": ["studio-companion.css", "text/css; charset=utf-8"],
      "/ai-profile-rules.js": ["ai-profile-rules.js", "text/javascript; charset=utf-8"],
      "/ai-studio.mjs": ["ai-studio.mjs", "text/javascript; charset=utf-8"],
      "/table.css": ["table.css", "text/css; charset=utf-8"],
    };
    const entry = files[url.pathname];
    if (entry === undefined) {
      sendJson(response, 404, { ok: false, code: "not_found" });
      return;
    }
    // 白名单映射而不是拼路径：任何形式的 ../ 都到不了这里，因为 pathname 必须精确命中。
    const contents = await fs.promises.readFile(path.join(this.webRoot, entry[0]));
    const practice = entry[0] === "practice.html" || entry[0] === "practice-worker.mjs";
    const policy = practice ? PRACTICE_POLICY : entry[0] === "index.html" ? this.#tablePolicy : null;
    response.writeHead(200, { "content-type": entry[1], "cache-control": "no-store",
      "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer",
      ...(policy && { "content-security-policy": policy }) });
    response.end(contents);
  }

  fail(response, error) {
    if (response.writableEnded || response.destroyed) return;
    if (error?.name === "CredentialLeak") {
      // 泄漏必须是 500 且不回细节。它是本进程的缺陷，不是调用方能修的东西。
      sendJson(response, 500, { ok: false, code: "credential_leak" });
      return;
    }
    if (error instanceof CoreError || typeof error?.code === "string") {
      const body = {
        ok: false,
        code: error.code,
        ...(error.details === undefined ? {} : { details: error.details }),
      };
      try {
        this.assertNoModelLeak(body, "web_error_response");
        sendJson(response, typeof error.status === "number" ? error.status : 400, body);
      } catch {
        sendJson(response, 500, { ok: false, code: "credential_leak" });
      }
      return;
    }
    if (typeof error?.status === "number") {
      sendJson(response, error.status, { ok: false, code: error.message });
      return;
    }
    sendJson(response, 500, { ok: false, code: "internal_error" });
  }

  async start({ host = "127.0.0.1", port = 0 } = {}) {
    if (!LOOPBACK_HOSTS.includes(host)) {
      // 与 command-server 同一条门禁的机器化。UI 面同样不许对外监听：它持有所有
      // 已连接玩家的席位凭据，暴露它比暴露核心更糟。
      throw new CoreError("local_bridge_auth_unresolved", 403, {
        requested_host: host,
        blocking_unknown: "U-TG-LOCAL-BRIDGE-AUTH",
        blocking_boundary: "release",
      });
    }
    const address = await listen(this.server, { host, port });
    this.tableOrigin = `http://${address.address.includes(":") ? `[${address.address}]` : address.address}:${address.port}`;
    this.publicOrigin = this.configuredPublicOrigin ?? this.tableOrigin;
    return this.tableOrigin;
  }

  async stop() {
    this.stopping = true;
    this.stopDriver();
    this.stopSweeper();
    const wakeClosing = this.wakeSessions.close();
    this.remoteWakeBroker?.close();
    const [wake, http] = await Promise.allSettled([wakeClosing, closeServer(this.server)]);
    // 正常关停只断开本协调器的连接。权威照常保留席位，不能直接替玩家离桌。
    // 先等已有连接请求结束，再处理成功、确认丢失以及已在断开的连接。
    await Promise.allSettled(this.activeConnects);
    const closing = [];
    for (const session of this.sessions.values()) {
      const ids = new Set([...session.connections, ...session.connecting.keys(), ...session.closing.keys()]);
      for (const id of ids) closing.push(this.dispatchDisconnect(session, { connection_id: id }));
    }
    const results = await Promise.allSettled(closing);
    if (wake.status === "rejected") throw wake.reason;
    if (http.status === "rejected") throw http.reason;
    if (!wake.value.cleanup_ok) throw new CoreError("wake_cleanup_failed", 500);
    for (const result of results) {
      if (result.status === "rejected" && !connectionGone(result.reason)) throw result.reason;
    }
  }
}

// 等一个 promise，但不无限等。
//
// 不用 AbortSignal.timeout：模型适配器是外部实现的，它不一定接受 signal，而这里要保证的是
// 「本进程不会因为它不返回而卡住」，不是「让它停下来」。它之后回来也没关系——那次返回没有
// 接收者，回合已经被 silent 收尾，权威那边按迟到输出处理。
function withTimeout(promise, ms) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(promise);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      // message 与 code 刻意不同。两者相同时「按 code 分类」和「拿 message 顶上」产生一样的
      // 结果，于是分类那一步成了永远看不出差别的死代码——一份自己无法被证伪的实现。
      reject(Object.assign(new Error(`模型适配器在 ${ms}ms 内没有返回`), { code: "adapter_timeout" }));
    }, ms);
  });
  // unref 让这个定时器不阻止进程退出：正常路径上模型早就返回了，定时器还挂着。
  if (typeof timer?.unref === "function") timer.unref();
  return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(timer)), timeout]);
}

// 把模型返回的任意东西收敛成权威认得的形状。
//
// 白名单判断，不做「尽量修好」：把 "SILENT" 大写还原、把 text 转成字符串之类的宽容处理，
// 等于替模型猜它想说什么。猜错的代价是以该席的名义公开发一句它没说过的话——而 silent
// 的代价只是这一次不说话。两者不对称，所以一律 silent。
//
// failure 只在真的畸形时出现，正常路径上不留痕：给每一次成功评估都记一条错误会让
// driveErrors 变成噪音，而它是诊断「模型坏了吗」的唯一入口。
function normalizeDecision(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { decision: "silent", failure: "adapter_malformed_output" };
  }
  if (value.decision === "silent") {
    return value.failure === undefined ? { decision: "silent" } : { decision: "silent", failure: value.failure };
  }
  if (value.decision === "public_speech") {
    if (typeof value.text !== "string" || value.text === "") {
      return { decision: "silent", failure: "adapter_missing_text" };
    }
    return { decision: "public_speech", text: value.text };
  }
  return { decision: "silent", failure: "adapter_unknown_decision" };
}

module.exports = {
  DEFAULT_TABLE_ORIGIN,
  DEFAULT_TABLE_PORT,
  MIN_ENTRY_KEY_LENGTH,
  MODEL_COMMAND_TOKEN_HEADER,
  TableWebHost,
  BROWSER_ACTIONS,
  normalizeDecision,
  CONNECTION_LEASE_MS,
};
