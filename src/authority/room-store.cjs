"use strict";

// 临时私人房与座位归属的权威内核。
// 实现 SC-TG-L2-PLAYABLE-TABLE-20260827-D 的规则 1～3，并为
// SC-TG-L2-SESSION-LAUNCH-20260827-B 提供房间创建、加入与座位恢复。
//
// 宿主中立：不引用 Codex / Claude / Hook / MCP，任何宿主适配器都只调用本模块。
//
// 与 table-store.cjs 的关系：后者是被反转的「固定公开测试桌」语义（四席预入座、
// 无 Ready 门、创建者即权威），见该文件顶部 SUPERSEDED_BY 注释。本模块不复用它。
//
// 边界：本模块只裁决房间与座位的生命周期，不发牌、不推进街道、不结算。
// 牌局裁决仍归 src/game/holdem.cjs；本模块只回答「现在能不能开下一手」。

const crypto = require("node:crypto");
const { ProbeError } = require("./event-store.cjs");

// 只用于分进程 Web 连接。正常网页约 8 秒由协调器摘除连接，另留一次扫描和传输余量。
// 这与席位保留期分开。没有声明 Web 连接的直连客户端仍自行断开。
const WEB_CONNECTION_TTL_MS = 12_000;

// 规则 1～2 的时间参数。合同锁定了 3 秒倒计时、3 秒手间展示与 120 秒恢复窗，
// 也锁定了「至少两名可参与玩家即可开始」与「最多四席」。
const TABLE_LIFECYCLE_V1 = Object.freeze({
  version: "TABLE_LIFECYCLE_V1",
  maxSeats: 4,
  minParticipants: 2,
  readyCountdownMs: 3_000,
  interHandDisplayMs: 3_000,
  recoveryRetentionMs: 120_000,
});

// 等待、准备、参与、暂离、掉线、已释放。合同要求这些状态对玩家可理解。
const SEAT_STATES = Object.freeze([
  "SEATED",
  "READY",
  "ACTIVE",
  "SIT_OUT",
  "DISCONNECTED",
  "RELEASED",
]);

// 规则 3：旧绑定必须走到 UNBOUND 才允许加入新房或新席。
const BINDING_STATES = Object.freeze(["BOUND", "LEAVING", "UNBOUND"]);

// 规则 1：只有 ACTIVE 与 READY 计入「可参与席」。SEATED 是旁观，不阻塞开局也不
// 促成开局；SIT_OUT 与 DISCONNECTED 同样不计入。
const PARTICIPABLE_STATES = Object.freeze(["ACTIVE", "READY"]);

// 不可兑现测试筹码的起始值。合同把具体数值留给实现，200 个大盲的常见基线。
const DEFAULT_STARTING_STACK = 200;

function requiredString(value, field, maxLength = 256) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ProbeError("invalid_field", 400, { field });
  }
  if (value.length > maxLength) {
    throw new ProbeError("field_too_long", 400, { field, maxLength });
  }
  return value;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// 筹码只接受非负安全整数。故意不接受字符串数字：账本要能守恒相加，
// 一个悄悄进来的 "200" 会让后续求和变成字符串拼接，而那一刻已经离出错点很远了。
function nonNegativeStack(value, field) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ProbeError("invalid_field", 400, { field });
  }
  return value;
}

function positiveStack(value, field) {
  const stack = nonNegativeStack(value, field);
  if (stack < 1) {
    throw new ProbeError("invalid_field", 400, { field });
  }
  return stack;
}

// 凭据比较必须定长，避免按前缀早退泄露信息。
function sameSecret(left, right) {
  if (typeof left !== "string" || typeof right !== "string") {
    return false;
  }
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  if (leftBytes.length !== rightBytes.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBytes, rightBytes);
}

// 短期保留离席结果，便于失联页面确认已经释放。旧席只对应旧凭据。
// 公开发言和结算已有各自的历史，不能通过保留全量座位对象来支撑回放。
const RELEASED_SEAT_LIMIT = 32;

class RoomStore {
  #released = [];
  #onForgetSeat;

  constructor({
    now = () => Date.now(),
    idFactory = () => crypto.randomUUID(),
    tokenFactory = () => crypto.randomBytes(32).toString("base64url"),
    limits = TABLE_LIFECYCLE_V1,
    startingStack = DEFAULT_STARTING_STACK,
    playerWallet,
    onForgetSeat,
    gameId = "holdem",
  } = {}) {
    this.now = now;
    this.idFactory = idFactory;
    this.tokenFactory = tokenFactory;
    this.limits = Object.freeze({ ...TABLE_LIFECYCLE_V1, ...limits });
    // 起始筹码不进 limits：TABLE_LIFECYCLE_V1 是合同锁定的四个时间参数与席位上下限，
    // 往里加键会让「已确认的规则常量」和「可调的桌面参数」混成一个对象。合同也明确
    // 把具体起始筹码留给实现（excluded 第五条），所以它是构造选项，不是受保护规则。
    this.startingStack = positiveStack(startingStack, "startingStack");
    this.playerWallet = playerWallet;
    this.#onForgetSeat = onForgetSeat;
    this.gameId = gameId;
    this.listeners = new Set();
    this.resetRoom();
  }

  resetRoom() {
    this.#released.length = 0;
    this.room = null;
    this.walletRoom = false;
    this.seats = new Map();
    this.invites = new Map();
    // 玩家 -> 绑定状态。规则 3 用它拦截「未 UNBOUND 就换房换席」。
    this.bindings = new Map();
    this.events = [];
    this.sequence = 0;
    this.handIndex = 0;
    this.handActive = false;
    this.openingStacks = null;
    // 规则 1：首手与后续手的开局条件不同，需要区分是否已开过第一手。
    this.firstHandStarted = false;
    this.countdown = null;
    this.interHandEndsAt = null;
    // 已回写过筹码的最大 hand_index。用它做幂等，见 settleStacks。
    this.stacksSettledForHandIndex = 0;
  }

  // SESSION-LAUNCH：创建一个临时私人房，并把创建者绑定到第一个座位。
  // 创建者不因创建而获得任何牌局权威——规则 plausible_but_wrong 明确禁止。
  createRoom(input = {}) {
    const replacing = this.room !== null && input.playerIdentity
      && !this.handActive && this.occupiedSeats().length === 0;
    if (this.room !== null && !replacing) {
      throw new ProbeError("room_already_exists", 409, { room_id: this.room.room_id });
    }
    const hostPlayerId = requiredString(input.hostPlayerId, "hostPlayerId", 64);
    const tableRulesVersion = requiredString(input.tableRulesVersion, "tableRulesVersion", 64);
    const maxSeats = input.maxSeats === undefined
      ? this.limits.maxSeats
      : Number(input.maxSeats);
    if (
      !Number.isSafeInteger(maxSeats)
      || maxSeats < this.limits.minParticipants
      || maxSeats > this.limits.maxSeats
    ) {
      throw new ProbeError("invalid_field", 400, {
        field: "maxSeats",
        min: this.limits.minParticipants,
        max: this.limits.maxSeats,
      });
    }

    const room = {
      game_id: this.gameId,
      room_id: `room-${this.idFactory()}`,
      // 绑房标识给 seat-ai-store 的默认公开确认使用；桌规版本变化必须重新确认。
      room_binding_id: `bind-${this.idFactory()}`,
      table_rules_version: tableRulesVersion,
      visibility: "TEMPORARY_PRIVATE",
      max_seats: maxSeats,
      created_at: this.now(),
      created_by: hostPlayerId,
    };
    const reserved = this.reserveSeat(hostPlayerId, room, input.playerIdentity, input.entryDigest);
    if (replacing) this.resetRoom();
    this.walletRoom = Boolean(input.playerIdentity);
    this.room = room;
    this.record("ROOM_CREATED", {
      room_id: this.room.room_id,
      room_binding_id: this.room.room_binding_id,
      table_rules_version: tableRulesVersion,
      visibility: "TEMPORARY_PRIVATE",
      max_seats: maxSeats,
      created_by: hostPlayerId,
    });

    const invite = this.issueInvite();
    const seat = this.seatPlayer(hostPlayerId, input.playerIdentity, reserved, input);
    return { room: clone(this.room), invite, seat: seat.projection, credential: seat.credential };
  }

  issueInvite() {
    const invite = {
      invite_code: this.tokenFactory(),
      room_id: this.room.room_id,
      issued_at: this.now(),
    };
    this.invites.set(invite.invite_code, invite);
    return { invite_code: invite.invite_code, room_id: invite.room_id };
  }

  requireRoom() {
    if (this.room === null) {
      throw new ProbeError("room_not_found", 404);
    }
    return this.room;
  }

  // 规则 3：旧绑定未 UNBOUND 前不得加入新房或新席。
  requireUnbound(playerId) {
    const binding = this.bindings.get(playerId);
    if (binding !== undefined && binding.state !== "UNBOUND") {
      throw new ProbeError("player_binding_not_released", 409, {
        player_id: playerId,
        binding_state: binding.state,
        seat_id: binding.seat_id,
      });
    }
  }

  // 按实际绑定顺序取快照。到期、结算可能在遍历过程中释放席位。
  #boundSeats() {
    return Array.from(this.bindings.values(), binding => this.seats.get(binding.seat_id));
  }

  occupiedSeats() {
    return this.#boundSeats().sort((left, right) => left.seat_index - right.seat_index);
  }

  reserveSeat(playerId, room, identity, entryDigest) {
    this.requireUnbound(playerId);
    const occupied = new Set(this.occupiedSeats().map((seat) => seat.seat_index));
    let seatIndex = 0;
    while (occupied.has(seatIndex)) seatIndex++;
    if (seatIndex >= room.max_seats) {
      throw new ProbeError("room_full", 409, { max_seats: room.max_seats });
    }
    const seatId = `seat-${this.idFactory()}`;
    const credential = this.tokenFactory();
    if (identity) this.playerWallet.buyIn(playerId, room.room_id, seatId, this.startingStack, entryDigest);
    return { seatId, seatIndex, credential };
  }

  seatPlayer(playerId, identity, { seatId, seatIndex, credential }, { withoutAi, initialConnectionRequired } = {}) {
    const seat = {
      // Only used synchronously when registering this new seat. The live mode
      // belongs to SeatAiStore. Never reapply the entry choice on recovery.
      ...(withoutAi === true ? { initially_without_ai: true } : {}),
      seat_id: seatId,
      seat_index: seatIndex,
      player_id: playerId,
      ...(identity ? { player_identity: { nickname: identity.nickname, avatar: identity.avatar } } : {}),
      room_id: this.room.room_id,
      // 规则 1：新入座者是旁观，必须自己明确 Ready 才计入可参与席。
      state: "SEATED",
      recovery_credential: credential,
      credential_revoked: false,
      connections: new Set(),
      webLeases: new Map(),
      requiresConnection: initialConnectionRequired === true,
      participationRevision: 0,
      // 所有钱包席和协调器入口都须在保留窗内完成首次连接，否则未交付的
      // 座位无人能释放。旧直连脚本可先占位再手工连入，仍沿用原行为。
      // 首次连接清除此时钟，之后从最后一个有效连接消失起重新计时。
      last_connection_lost_at: null,
      retention_expires_at: identity || initialConnectionRequired === true
        ? this.now() + this.limits.recoveryRetentionMs : null,
      // 规则 1：中途加入者最早从下一手参与。
      eligible_from_hand_index: this.handIndex + 1,
      // 跨手筹码账本。stack 跟着席位走，不跟着某一手走：HoldemHand 只对一手负责，
      // 它的守恒断言也只守一手之内，所以「上一手赢了多少」必须由席位持有者记住。
      // 恢复、暂离、断线都不重置它——规则 2 承诺回到「原席」，原席包括筹码。
      stack: this.startingStack,
      // 规则 3：两种离桌请求。
      sit_out_after_hand: false,
      leave_requested: false,
      privacy_fence: false,
      pending_fold: false,
      all_in: false,
    };
    this.seats.set(seatId, seat);
    this.bindings.set(playerId, { state: "BOUND", seat_id: seatId });
    this.record("SEAT_BOUND", {
      seat_id: seatId,
      seat_index: seatIndex,
      player_id: playerId,
      room_id: this.room.room_id,
      state: "SEATED",
      eligible_from_hand_index: seat.eligible_from_hand_index,
      stack: seat.stack,
    });
    return { projection: this.seatProjection(seat), credential };
  }

  requireInvitation(value) {
    const room = this.requireRoom();
    const inviteCode = requiredString(value, "inviteCode", 512);
    const invite = [...this.invites.values()].find(
      (candidate) => sameSecret(candidate.invite_code, inviteCode),
    );
    if (invite === undefined || invite.room_id !== room.room_id) {
      throw new ProbeError("invite_rejected", 403);
    }
    return room;
  }

  // 预览不触碰席位、钱包、倒计时和事件。过期席仅在正式操作时回收。
  previewInvite(value) {
    const room = this.requireInvitation(value);
    const now = this.now();
    const presentCount = this.occupiedSeats().filter(seat => {
      let expires = seat.retention_expires_at;
      // 若扫描尚未运行，所有连接都有期限时可推算最后一个页面失联后的释放时间。
      // 存在任一自行断开的直连时，不能仅按网页期限排除这一席。
      if (seat.webLeases.size && seat.webLeases.size === seat.connections.size) {
        let last = -Infinity;
        for (const lease of seat.webLeases.values()) last = Math.max(last, lease.deadline);
        expires = last + this.limits.recoveryRetentionMs;
      }
      return expires === null || expires > now || this.inCurrentHand(seat);
    }).length;
    if (!presentCount) throw new ProbeError("invite_rejected", 403);
    return {
      game_id: room.game_id,
      rules_version: room.table_rules_version,
      max_seats: room.max_seats,
      occupied: presentCount,
      hand_active: this.handActive,
      buy_in: this.startingStack,
    };
  }

  // SESSION-LAUNCH：凭邀请加入同一个房间，而不是新建命名空间或第二身份。
  joinRoom(input = {}) {
    const room = this.requireInvitation(input.inviteCode);
    const playerId = requiredString(input.playerId, "playerId", 64);
    if (this.walletRoom !== Boolean(input.playerIdentity)) throw new ProbeError("room_wallet_mismatch", 409);
    const reserved = this.reserveSeat(playerId, room, input.playerIdentity, input.entryDigest);
    const seat = this.seatPlayer(playerId, input.playerIdentity, reserved, input);
    return { room: clone(room), seat: seat.projection, credential: seat.credential };
  }

  requireSeat(seatIdValue) {
    const seatId = requiredString(seatIdValue, "seatId", 64);
    const seat = this.seats.get(seatId);
    if (seat === undefined) {
      throw new ProbeError("seat_not_found", 404, { seat_id: seatId });
    }
    return seat;
  }

  // 凭据授权。本内核在进程内是可信的：setReady / leaveTable 等只收 seatId，
  // 由调用方保证归属。命令面才是信任边界，它用这个方法证明「调用者拥有该席」。
  // 验证放在铸造方，秘密不出本模块——比把 recovery_credential 交出去比对安全。
  requireSeatCredential(seatIdValue, credentialValue) {
    const seat = this.requireSeat(seatIdValue);
    const credential = requiredString(credentialValue, "recoveryCredential", 512);
    if (seat.state === "RELEASED" || seat.credential_revoked) {
      throw new ProbeError("seat_credential_revoked", 403, { seat_id: seat.seat_id });
    }
    if (!sameSecret(credential, seat.recovery_credential)) {
      // 不区分「席位不存在」与「凭据不对」之外的细节，避免成为探测口。
      throw new ProbeError("recovery_credential_rejected", 403, { seat_id: seat.seat_id });
    }
    return seat;
  }

  // SESSION-LAUNCH + 规则 2：普通中断后回到原房间与原座位，而不是静默建立第二身份。
  recoverSeat(input = {}) {
    const room = this.requireRoom();
    const seat = this.requireSeat(input.seatId);
    const credential = requiredString(input.recoveryCredential, "recoveryCredential", 512);

    // 先按当前时钟结算保留窗，再判能不能恢复。放在凭据比对之前：过期的凭据本就无效，
    // 让它先过一道校验再被拒，只会把「凭据对不对」和「窗口还在不在」两件事混在一起。
    this.releaseSeatIfExpired(seat);

    if (seat.state === "RELEASED" || seat.credential_revoked) {
      throw new ProbeError("seat_released", 409, { seat_id: seat.seat_id });
    }
    if (!sameSecret(credential, seat.recovery_credential)) {
      throw new ProbeError("recovery_credential_rejected", 403, { seat_id: seat.seat_id });
    }

    // 恢复不改变归属。正常筹码席回到旁观等待并要求重新 Ready；破产席必须继续
    // SIT_OUT，否则它既不能 Ready（要求先补筹）又不能补筹（只接受 SIT_OUT），会形成死状态。
    const previousState = seat.state;
    seat.state = seat.stack === 0 ? "SIT_OUT" : "SEATED";
    // 校验恢复凭据并不代表已连上。钱包席和网页访客须等真正的 seat.connect 清除保留窗，
    // 否则在恢复和连接之间再次断网会让买入一直留在空席上。
    if ((!seat.player_identity && !seat.requiresConnection) || seat.connections.size > 0) {
      seat.last_connection_lost_at = null;
      seat.retention_expires_at = null;
    }
    // 规则 1：恢复的玩家最早从下一手参与。
    seat.eligible_from_hand_index = this.handIndex + 1;
    this.#recordParticipationChange("SEAT_RECOVERED", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      room_id: room.room_id,
      previous_state: previousState,
      state: seat.state,
      eligible_from_hand_index: seat.eligible_from_hand_index,
    });
    return this.seatProjection(seat);
  }

  markConnected(input = {}) {
    const seat = this.requireSeat(input.seatId);
    const connectionId = requiredString(input.connectionId, "connectionId", 128);
    const generation = input.webLease;
    if ((input.renewOnly || generation !== undefined) &&
        (!Number.isSafeInteger(generation) || generation < 1)) {
      throw new ProbeError("invalid_field", 400, { field: "web_lease" });
    }
    this.releaseSeatIfExpired(seat);
    if (seat.state === "RELEASED" || seat.credential_revoked) {
      throw new ProbeError("seat_released", 409, { seat_id: seat.seat_id });
    }
    const lease = seat.webLeases.get(connectionId);
    if (input.renewOnly && !lease) throw new ProbeError("seat_not_connected", 409);
    if (lease && (generation === undefined || generation < lease.generation ||
        (input.renewOnly && generation !== lease.generation))) {
      throw new ProbeError("connection_superseded", 409);
    }
    if (generation !== undefined) {
      seat.webLeases.set(connectionId, { generation, deadline: this.now() + WEB_CONNECTION_TTL_MS });
    }
    if (input.renewOnly) {
      // 续约不生成入桌事件，不改变 Ready、行动时钟或本席 AI。
      return { payload: { seat_id: seat.seat_id, connection_id: connectionId,
        connection_count: seat.connections.size, state: seat.state } };
    }
    if (seat.state === "DISCONNECTED") {
      seat.state = seat.stack === 0 ? "SIT_OUT" : "SEATED";
      seat.eligible_from_hand_index = this.handIndex + 1;
    }
    seat.connections.add(connectionId);
    seat.last_connection_lost_at = null;
    seat.retention_expires_at = null;
    return this.record("SEAT_CONNECTION_OPENED", {
      seat_id: seat.seat_id,
      connection_id: connectionId,
      connection_count: seat.connections.size,
      state: seat.state,
    });
  }

  // 规则 2：保留窗从「最后一个有效玩家连接消失」起算，而不是从任一连接断开起算。
  markDisconnected(input = {}) {
    const seat = this.requireSeat(input.seatId);
    const connectionId = requiredString(input.connectionId, "connectionId", 128);
    const now = this.now();
    this.#expireWebConnections(seat, now);
    const lease = seat.webLeases.get(connectionId);
    if (lease && input.webLease !== lease.generation) throw new ProbeError("connection_superseded", 409);
    return this.#disconnect(seat, connectionId, now);
  }

  #expireWebConnections(seat, now) {
    if (seat.webLeases.size === 0) return;
    // 服务短暂停顿可能一次赶上多个截止点。按实际截止顺序断开，避免按插入顺序
    // 误用更早的截止点，或从恢复走表时起重新给满 120 秒。
    const due = [];
    for (const [id, lease] of seat.webLeases) if (lease.deadline <= now) due.push([id, lease.deadline]);
    for (const [id, at] of due.sort((a, b) => a[1] - b[1])) this.#disconnect(seat, id, at);
  }

  #disconnect(seat, connectionId, at) {
    seat.webLeases.delete(connectionId);
    const wasConnected = seat.connections.delete(connectionId);
    if (!wasConnected || seat.connections.size > 0) {
      // 页面关闭通知可能重复或迟到，只有最后一条真实连接消失才开始计时。
      return this.record("SEAT_CONNECTION_CLOSED", {
        seat_id: seat.seat_id,
        connection_id: connectionId,
        connection_count: seat.connections.size,
        state: seat.state,
        retention_started: false,
      });
    }

    seat.last_connection_lost_at = at;
    seat.retention_expires_at = at + this.limits.recoveryRetentionMs;
    const previousState = seat.state;
    // 规则 2：单席断线不暂停也不延长原行动截止时间；当前手内只标记掉线，
    // 真正转 sit out 要等本手结算。
    if (previousState !== "SIT_OUT") {
      seat.state = "DISCONNECTED";
    }
    return this.#recordParticipationChange("SEAT_CONNECTION_CLOSED", {
      seat_id: seat.seat_id,
      connection_id: connectionId,
      connection_count: 0,
      previous_state: previousState,
      state: seat.state,
      retention_started: true,
      retention_expires_at: seat.retention_expires_at,
    });
  }

  // 规则 1：Ready 必须由玩家明确表示；未 Ready 的已入座玩家保持旁观。
  setReady(input = {}) {
    const seat = this.requireSeat(input.seatId);
    // 第三人补位前先处理已过期的其他 Web 连接，避免补位掩盖曾经不足两席的间隙。
    if (this.countdown !== null && seat.state !== "READY" && input.ready !== false) {
      const now = this.now();
      for (const participant of this.participableSeats()) this.#expireWebConnections(participant, now);
    }
    // 扫描器还没走到本席时，也不能让已过期的网页连接替玩家准备。
    this.releaseSeatIfExpired(seat);
    const ready = input.ready !== false;
    if (seat.state === "RELEASED") {
      throw new ProbeError("seat_released", 409, { seat_id: seat.seat_id });
    }
    if (seat.leave_requested) {
      throw new ProbeError("seat_leaving", 409, { seat_id: seat.seat_id });
    }
    if (seat.connections.size === 0) {
      // 掉线席位不能被别处代为 Ready。
      throw new ProbeError("seat_not_connected", 409, { seat_id: seat.seat_id });
    }
    this.#checkParticipation(seat, input.expectedParticipation);
    if (ready && seat.stack === 0) {
      // 破产后继续留在原席，但「补测试筹码」和「准备下一手」是两个独立的真人决定。
      // 直接把 0 筹码席切回 READY 会制造一个看似可参与、实际发不了牌的状态。
      throw new ProbeError("test_chip_refill_required", 409, { seat_id: seat.seat_id });
    }

    const previousState = seat.state;
    // 撤回只针对尚未兑现的 Ready。若已经发牌，迟到的撤回不能改掉 ACTIVE；
    // 结算后也不能把归零的 SIT_OUT 改成无法补筹的 SEATED。
    if (!ready && previousState !== "READY") return this.seatProjection(seat);
    if (ready && (previousState === "READY" || previousState === "ACTIVE") && !seat.sit_out_after_hand) {
      return this.seatProjection(seat);
    }
    if (ready) {
      // 已在牌局中的 ACTIVE 席位无需重复 Ready。
      seat.state = previousState === "ACTIVE" ? "ACTIVE" : "READY";
      // 规则 1：重新 Ready 的玩家最早从下一手参与，不插进正在进行的这一手。
      if (previousState !== "ACTIVE") {
        seat.eligible_from_hand_index = Math.max(
          seat.eligible_from_hand_index,
          this.handIndex + (this.handActive ? 1 : 0),
        );
      }
      seat.sit_out_after_hand = false;
    } else {
      seat.state = "SEATED";
    }
    this.#recordParticipationChange("SEAT_READY_CHANGED", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      ready,
      previous_state: previousState,
      state: seat.state,
      eligible_from_hand_index: seat.eligible_from_hand_index,
    });
    return this.seatProjection(seat);
  }

  // 好友现金桌只使用不可兑现的测试筹码。玩家破产后可以在手间手动补回起始值；命令本身
  // 不替玩家 Ready，避免一次补充同时做出两个用户决定。它也不接受自定义数额，因此不会
  // 悄悄长成充值、转账或跨房筹码账户。
  refillTestChips(input = {}) {
    const seat = this.requireSeat(input.seatId);
    this.releaseSeatIfExpired(seat);
    if (seat.state === "RELEASED") {
      throw new ProbeError("seat_released", 409, { seat_id: seat.seat_id });
    }
    if (seat.leave_requested) {
      throw new ProbeError("seat_leaving", 409, { seat_id: seat.seat_id });
    }
    if (this.handActive) {
      throw new ProbeError("test_chip_refill_during_hand", 409, { seat_id: seat.seat_id });
    }
    // 只检查余额为零，无法区分两次输光。钱包席必须绑定玩家确认时的手号，
    // 即使同一座位再度归零也不能用上一手的请求扣款。
    if ((seat.player_identity || input.expectedHandIndex !== undefined) && input.expectedHandIndex !== this.handIndex) {
      throw new ProbeError("test_chip_refill_stale", 409);
    }
    if (seat.player_identity && seat.connections.size === 0) throw new ProbeError("seat_not_connected", 409);
    if (seat.state !== "SIT_OUT" || seat.stack !== 0) {
      throw new ProbeError("test_chip_refill_not_available", 409, {
        seat_id: seat.seat_id,
        state: seat.state,
        stack: seat.stack,
      });
    }

    const previousStack = seat.stack;
    if (seat.player_identity) this.playerWallet.refill(seat.seat_id, this.startingStack);
    seat.stack = this.startingStack;
    seat.all_in = false;
    this.#recordParticipationChange("SEAT_TEST_CHIPS_REFILLED", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      hand_index: this.handIndex,
      previous_stack: previousStack,
      stack: seat.stack,
      remains_sit_out: true,
    });
    return this.seatProjection(seat);
  }

  // 规则 1：可参与席只算 ACTIVE 与 READY；旁观、暂离、掉线都不计入。
  participableSeats() {
    return this.occupiedSeats().filter(
      (seat) => PARTICIPABLE_STATES.includes(seat.state) && !seat.leave_requested,
    );
  }

  // 规则 1：真正能进入下一手的席位还要满足 eligible_from_hand_index。
  //
  // 还要有筹码。handSettled 会把归零的席位切成 SIT_OUT，setReady 也会要求它先显式补充
  // 测试筹码。这条过滤仍是账本最后一道防线：漏掉它，任何异常的 0 筹码 READY 席位都会
  // 进入 roster，引擎在构造席位时抛
  // invalid_starting_stack（400）；若它同时把门禁计数凑够而 roster 又不足两席，则先抛
  // invalid_seat_count（500）。两种都是把「你没筹码了」变成一次开手失败。
  //
  // evaluateStart 的门禁也数这个集合，所以此处的过滤条件同时决定「谁能开手」。
  seatsEligibleForNextHand() {
    const nextHandIndex = this.handIndex + 1;
    return this.participableSeats().filter(
      (seat) => seat.eligible_from_hand_index <= nextHandIndex && seat.stack > 0,
    );
  }

  // 只绑定手次、手内/手间、本席的参与决定。对手准备、聊天和普通心跳不应令本席点击过期。
  #participationVersion(seat) {
    return [this.handIndex, Number(this.handActive), seat.participationRevision].join(".");
  }

  #checkParticipation(seat, expected) {
    // 兼容旧版直连命令。新版页面对准备、暂离和离桌都带上刚才看到的版本。
    if (expected !== undefined && expected !== this.#participationVersion(seat)) {
      throw new ProbeError("seat_participation_changed", 409);
    }
  }

  // 两次操作之间可能没有走表或读取投影。首手倒计时期间，只要有一次
  // 资格变化使人数不足，就立即取消；还有至少两席时保留原截止时间。
  #recordParticipationChange(type, payload) {
    this.seats.get(payload.seat_id).participationRevision++;
    const event = this.record(type, payload);
    if (this.countdown !== null) {
      const count = this.seatsEligibleForNextHand().filter(seat => seat.state === "READY").length;
      if (count < this.limits.minParticipants) this.#cancelCountdown(count);
    }
    return event;
  }

  #cancelCountdown(gateCount) {
    this.countdown = null;
    this.record("HAND_START_COUNTDOWN_CANCELLED", {
      reason: this.firstHandStarted ? "insufficient_participants" : "ready_withdrawn",
      gate_count: gateCount,
    });
  }

  // 规则 1：开局门禁。首手要求至少两席明确 Ready 后进入 3 秒权威倒计时；
  // 此后只要至少两席仍为 ACTIVE 或 READY，就在 3 秒手间展示后自动开始下一手。
  // 规则 2：可参与席不足两名时只暂停下一手开始，不影响正在进行的这一手。
  evaluateStart() {
    this.releaseExpiredSeats();
    const at = this.now();
    const participable = this.participableSeats();
    const roster = this.seatsEligibleForNextHand();

    if (this.handActive) {
      this.countdown = null;
      return {
        can_start: false,
        reason: "hand_in_progress",
        participable_count: participable.length,
      };
    }

    // 规则 1 的两句话是两条不同的门禁：首手数「明确 Ready」，此后数「ACTIVE 或
    // READY」。首手前 ACTIVE 不存在，两者恰好重合，但理由要各自精确。
    //
    // 两者都数 roster 而不数 participable。放行与发牌必须看同一个集合：门禁若数
    // participable，一个 0 筹码却重新 Ready 的席位会把计数凑到 2，而 roster 里只有 1 席，
    // 引擎在构造时抛 invalid_seat_count——门禁承诺了它交付不了的开手，整桌卡死。
    const readyCount = roster.filter((seat) => seat.state === "READY").length;
    const gateCount = this.firstHandStarted ? roster.length : readyCount;
    if (gateCount < this.limits.minParticipants) {
      if (this.countdown !== null) this.#cancelCountdown(gateCount);
      return {
        // 规则 2：只暂停下一手开始，当前手（若有）不受影响。
        can_start: false,
        reason: this.firstHandStarted ? "insufficient_participants" : "awaiting_ready",
        ready_count: readyCount,
        // participable 与 roster 都报出来：两者不等时，差额就是「在座且 Ready 但这一手
        // 发不了牌」的席位数，否则界面只会看到「等待玩家」而桌上明明坐着人。
        participable_count: participable.length,
        roster_count: roster.length,
        min_participants: this.limits.minParticipants,
      };
    }

    // 首手用 Ready 倒计时，后续手用手间展示；两者都是 3 秒且都由权威计时。
    if (this.interHandEndsAt !== null) {
      if (at < this.interHandEndsAt) {
        return {
          can_start: false,
          reason: "inter_hand_display",
          starts_at: this.interHandEndsAt,
          remaining_ms: this.interHandEndsAt - at,
          participable_count: participable.length,
        };
      }
      this.interHandEndsAt = null;
    }

    if (!this.firstHandStarted) {
      // 规则 1：首手在至少两席明确 Ready 后进入 3 秒权威倒计时。
      if (this.countdown === null) {
        this.countdown = { ends_at: at + this.limits.readyCountdownMs, ready_count: readyCount };
        this.record("HAND_START_COUNTDOWN_STARTED", {
          ends_at: this.countdown.ends_at,
          countdown_ms: this.limits.readyCountdownMs,
          ready_count: readyCount,
        });
      }
      if (at < this.countdown.ends_at) {
        return {
          can_start: false,
          reason: "ready_countdown",
          starts_at: this.countdown.ends_at,
          remaining_ms: this.countdown.ends_at - at,
          ready_count: readyCount,
        };
      }
    }

    return {
      can_start: true,
      reason: this.firstHandStarted ? "auto_next_hand" : "ready_countdown_elapsed",
      next_hand_index: this.handIndex + 1,
      participable_count: participable.length,
      roster_count: roster.length,
      roster: roster.map((seat) => seat.seat_id),
    };
  }

  // 规则 1：只有门禁放行才能开手。名单只含 eligible 的席位，
  // 中途加入、恢复或重新 Ready 的玩家不会被塞进正在进行的这一手。
  startHand() {
    const decision = this.evaluateStart();
    if (!decision.can_start) {
      throw new ProbeError("hand_start_blocked", 409, decision);
    }
    this.handIndex += 1;
    this.handActive = true;
    this.firstHandStarted = true;
    this.countdown = null;

    const roster = decision.roster;
    // 名单带上筹码。牌局引擎需要每席的起始 stack，而它只能来自账本——从别处取一次
    // 就等于又开了一个筹码来源，F1 的缺陷正是这么产生的。
    const stacks = [];
    for (const seatId of roster) {
      const seat = this.seats.get(seatId);
      seat.state = "ACTIVE";
      stacks.push({ seat_id: seat.seat_id, player_id: seat.player_id, stack: seat.stack });
    }
    // 与返回给引擎的事件分离。中途加入、重新连接、掉线及离桌都不改变本手名单。
    this.openingStacks = Object.freeze(stacks.map(Object.freeze));
    return this.record("HAND_STARTED", {
      hand_index: this.handIndex,
      roster,
      stacks,
      room_id: this.requireRoom().room_id,
    });
  }

  inCurrentHand(seat) {
    return this.handActive && this.openingStacks.some(entry => entry.seat_id === seat.seat_id);
  }

  // 游戏裁定输赢。平台只允许原班人马在本手原有筹码总额内重新分配。
  verifySettlement(handIndex, resolved) {
    if (!this.handActive || this.handIndex !== handIndex || resolved.length !== this.openingStacks.length) {
      throw new ProbeError("settlement_invalid", 409);
    }
    const remaining = new Map(this.openingStacks.map(entry => [entry.seat_id, entry]));
    let delta = 0n;
    for (const { seat, stack } of resolved) {
      const original = remaining.get(seat.seat_id);
      if (!original || seat.state === "RELEASED" || original.player_id !== seat.player_id
        || seat.room_id !== this.room.room_id || original.stack !== seat.stack) {
        throw new ProbeError("settlement_invalid", 409);
      }
      remaining.delete(seat.seat_id);
      // 各席都是安全整数，但几个极大值相加仍可能超出 Number 的精度范围。
      delta += BigInt(stack) - BigInt(original.stack);
    }
    if (remaining.size || delta !== 0n) throw new ProbeError("settlement_invalid", 409);
  }

  // 结算回写。牌局引擎算完一手后，把每席的最终 stack 交回账本。
  //
  // 幂等按 hand_index：同一手回写两次的第二次是空操作。这不是防御性代码，是必需的——
  // F2 要求官方动作可重放，而重放一个导致结算的动作会再次走到这里；如果第二次也生效，
  // 筹码会被算两遍。
  settleStacks(input = {}) {
    // 不用 Number() 转：幂等靠 handIndex 比大小，收下 "2" 这种字符串就等于把类型错误
    // 推到「为什么第二手的筹码没回写」那一步才暴露。
    const handIndex = input.handIndex;
    if (typeof handIndex !== "number" || !Number.isSafeInteger(handIndex) || handIndex < 1) {
      throw new ProbeError("invalid_field", 400, { field: "handIndex" });
    }
    if (!Array.isArray(input.stacks)) {
      throw new ProbeError("invalid_field", 400, { field: "stacks" });
    }
    // 先全部校验再落一个字节。半套写入的账本比拒绝更难查。
    const resolved = input.stacks.map((entry) => ({
      seat: this.requireSeat(entry?.seatId),
      stack: nonNegativeStack(entry?.stack, "stack"),
      won: entry?.won === true,
    }));
    if (this.stacksSettledForHandIndex >= handIndex) {
      return {
        applied: false,
        reason: "already_settled",
        hand_index: handIndex,
        settled_hand_index: this.stacksSettledForHandIndex,
      };
    }
    this.verifySettlement(handIndex, resolved);
    if (this.walletRoom) this.playerWallet.settle(handIndex, resolved, this.gameId);
    this.stacksSettledForHandIndex = handIndex;
    const applied = [];
    for (const { seat, stack } of resolved) {
      const previous = seat.stack;
      seat.stack = stack;
      applied.push({
        seat_id: seat.seat_id,
        player_id: seat.player_id,
        stack,
        delta: stack - previous,
      });
    }
    this.record("SEAT_STACKS_SETTLED", { hand_index: handIndex, stacks: applied });
    return { applied: true, hand_index: handIndex, stacks: applied };
  }

  // 规则 2 + 规则 3：结算是所有「本手后生效」的处置统一落地的时点。
  handSettled() {
    if (!this.handActive) {
      throw new ProbeError("no_active_hand", 409);
    }
    if (this.walletRoom && this.stacksSettledForHandIndex !== this.handIndex) {
      throw new ProbeError("settlement_invalid", 409);
    }
    // 退款可能遇到 SQLite 忙。所有退款同一事务完成后才发布结算并开启展示窗，
    // 未成功时保留本手名单与开局门禁，避免处理一半就进入下一手。
    const leaving = this.walletRoom ? this.occupiedSeats().filter(seat => seat.leave_requested) : [];
    const returned = leaving.length ? this.playerWallet.cashOutTogether(leaving) : null;
    this.handActive = false;
    this.openingStacks = null;
    const at = this.now();
    const settled = this.record("HAND_SETTLED", { hand_index: this.handIndex });

    for (const seat of this.#boundSeats()) {
      // all_in 是单手状态；无论这一手赢、输、暂离还是离桌，结算之后都不能粘在下一手投影。
      seat.all_in = false;
      // 规则 3：「离开牌桌」在本手结束后释放席位并吊销凭据。
      if (seat.leave_requested) {
        this.#finishRelease(seat, seat.expiredDuringHand ? "recovery_window_expired" : "left_table",
          returned?.get(seat.seat_id));
        continue;
      }
      // 本手的暂离约定到此为止，归零或仍断线时也不得把预约带到下一手。
      const scheduled = seat.sit_out_after_hand;
      seat.sit_out_after_hand = false;
      // 筹码归零就进 sit out。好友现金桌合同要求它留在原席但不参与下一手，随后只能
      // 在手间由真人固定补回起始测试筹码；补筹与 Ready 是两个独立决定。
      //
      // 不能不处置：0 筹码进下一手会让引擎抛 invalid_starting_stack，牌桌直接卡死。
      if (seat.stack === 0) {
        if (seat.state !== "SIT_OUT") {
          seat.state = "SIT_OUT";
          this.record("SEAT_SAT_OUT", {
            seat_id: seat.seat_id,
            player_id: seat.player_id,
            reason: "stack_exhausted",
            stack: 0,
          });
        }
        continue;
      }
      // 规则 2：结算后仍断线的席位进入 sit out，但保留原席与恢复凭据。
      if (seat.connections.size === 0 && seat.state !== "SIT_OUT") {
        seat.state = "SIT_OUT";
        this.record("SEAT_SAT_OUT", {
          seat_id: seat.seat_id,
          player_id: seat.player_id,
          reason: "disconnected_at_settlement",
          retention_expires_at: seat.retention_expires_at,
        });
        continue;
      }
      // 规则 3：「本手后暂离」保留房间、座位与任务公开绑定。
      if (scheduled) {
        seat.state = "SIT_OUT";
        this.record("SEAT_SAT_OUT", {
          seat_id: seat.seat_id,
          player_id: seat.player_id,
          reason: "requested_after_hand",
          binding_state: this.bindings.get(seat.player_id).state,
        });
      }
    }

    // 规则 1：3 秒手间展示后才自动开始下一手。
    this.interHandEndsAt = at + this.limits.interHandDisplayMs;
    return settled;
  }

  // 规则 3：「本手后暂离」——完成当前手后进入 sit out，保留房间、座位与公开绑定。
  requestSitOutAfterHand(input = {}) {
    const seat = this.requireSeat(input.seatId);
    this.releaseSeatIfExpired(seat);
    if (seat.state === "RELEASED") {
      throw new ProbeError("seat_released", 409, { seat_id: seat.seat_id });
    }
    if (seat.leave_requested) {
      throw new ProbeError("seat_leaving", 409, { seat_id: seat.seat_id });
    }
    this.#checkParticipation(seat, input.expectedParticipation);
    if (seat.sit_out_after_hand || seat.state === "SIT_OUT") return this.seatProjection(seat);
    // 手内重连后可能是 SEATED 或 READY，本手是否发过牌应认开手名单。
    if (!this.inCurrentHand(seat)) {
      // 不在手里就立即生效，没有「本手」可等。
      seat.state = "SIT_OUT";
      seat.sit_out_after_hand = false;
      this.#recordParticipationChange("SEAT_SAT_OUT", {
        seat_id: seat.seat_id,
        player_id: seat.player_id,
        reason: "requested_immediate",
        binding_state: this.bindings.get(seat.player_id).state,
      });
      return this.seatProjection(seat);
    }
    seat.sit_out_after_hand = true;
    this.#recordParticipationChange("SEAT_SIT_OUT_SCHEDULED", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      hand_index: this.handIndex,
    });
    return this.seatProjection(seat);
  }

  // 规则 3：「离开牌桌」——立即建立隐私栅栏，停止该任务新的公开路由、AI 唤醒和
  // 主动操作；在当前手的下一个合法行动点弃牌，已经 all-in 则正常结算；随后释放
  // 席位并吊销凭据。
  leaveTable(input = {}) {
    const seat = this.requireSeat(input.seatId);
    if (seat.state === "RELEASED") {
      throw new ProbeError("seat_released", 409, { seat_id: seat.seat_id });
    }
    if (seat.leave_requested) {
      return this.finishLeave(seat);
    }

    // 本机收尾和网络传输可能跨过开手或结算。首次离桌只能作用于玩家确认时
    // 的本席和手次。已受理的重查在上方返回，不能因设过隐私围栏而被拒绝。
    this.#checkParticipation(seat, input.expectedParticipation);
    seat.leave_requested = true;
    // 隐私栅栏立即生效，不等本手结束。
    seat.privacy_fence = true;
    seat.sit_out_after_hand = false;
    const binding = this.bindings.get(seat.player_id);
    binding.state = "LEAVING";
    const inHand = this.inCurrentHand(seat);
    // 已经 all-in 的席位不能弃牌，必须正常参与结算。
    seat.pending_fold = inHand && !seat.all_in;

    this.#recordParticipationChange("SEAT_PRIVACY_FENCED", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      stops_public_routing: true,
      stops_ai_wakeup: true,
      stops_proactive_ops: true,
      pending_fold: seat.pending_fold,
      settles_all_in: inHand && seat.all_in,
      binding_state: binding.state,
    });

    return this.finishLeave(seat);
  }

  // 只在本人的离桌回执中报告实际退款。手内仍待结算，重复请求不重复触发隐私围栏。
  // 若钱包事务曾回滚，原席可在手外重试释放。
  finishLeave(seat) {
    const released = this.inCurrentHand(seat) ? null : this.releaseSeat(seat, "left_table");
    const result = this.seatProjection(seat);
    if (seat.player_identity) result.cash_out = released
      ? { state: "returned", amount: released.payload.returned_stack } : { state: "pending" };
    return result;
  }

  // 规则 3：宿主在当前手的下一个合法行动点调用本方法，取得应执行的强制动作。
  // 已 all-in 的席位返回 null——它必须正常结算，不能被弃牌。
  consumePendingFold(input = {}) {
    const seat = this.requireSeat(input.seatId);
    if (!seat.pending_fold) {
      return null;
    }
    seat.pending_fold = false;
    this.record("SEAT_FORCED_FOLD", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      hand_index: this.handIndex,
      reason: "left_table",
    });
    return { seat_id: seat.seat_id, action: "fold", reason: "left_table" };
  }

  // all-in 由牌局引擎告知；影响「离开牌桌」时是弃牌还是正常结算。
  markAllIn(input = {}) {
    const seat = this.requireSeat(input.seatId);
    seat.all_in = input.allIn !== false;
    if (seat.all_in && seat.pending_fold) {
      // all-in 之后不能再弃牌，改为正常结算。
      seat.pending_fold = false;
    }
    return this.seatProjection(seat);
  }

  // 规则 2 + 规则 3：释放席位必须同时吊销恢复凭据，并把绑定推进到 UNBOUND，
  // 玩家才能加入新房或新席。
  releaseSeat(seat, reason) {
    const returned = seat.player_identity ? this.playerWallet.cashOut(seat.seat_id, seat) : null;
    return this.#finishRelease(seat, reason, returned);
  }

  #finishRelease(seat, reason, returned) {
    seat.state = "RELEASED";
    seat.credential_revoked = true;
    seat.recovery_credential = null;
    seat.connections = new Set();
    seat.webLeases.clear();
    seat.pending_fold = false;
    seat.retention_expires_at = null;
    // 钱包桌返还余额，历史独立筹码桌保留原有离桌记账。
    const forfeited = seat.stack;
    seat.stack = 0;
    this.bindings.delete(seat.player_id);
    this.#released.push(seat.seat_id);
    if (this.#released.length > RELEASED_SEAT_LIMIT) {
      const forgotten = this.#released.shift();
      this.seats.delete(forgotten);
      this.#onForgetSeat?.(forgotten);
    }
    return this.#recordParticipationChange("SEAT_RELEASED", {
      seat_id: seat.seat_id,
      player_id: seat.player_id,
      reason,
      credential_revoked: true,
      binding_state: "UNBOUND",
      ...(seat.player_identity ? { returned_stack: returned } : { forfeited_stack: forfeited }),
    });
  }

  // 规则 2：自最后一个有效玩家连接消失起保留原席与恢复凭据 120 秒，随后释放。
  releaseExpiredSeats() {
    const released = [];
    for (const seat of this.#boundSeats()) {
      if (this.releaseSeatIfExpired(seat)) released.push(seat.seat_id);
    }
    return released;
  }

  // 单席版本。「保留窗过了吗」必须在每个会用到保留状态的入口问一次，不能只在到期驱动
  // 那一步问：只在驱动里问，判定就取决于 tick 落在请求的哪一边——过期 10 毫秒的
  // recoverSeat 抢在 tick 前到达就恢复成功，凭据活过了它自己的窗口。而 tick 间隔是宿主
  // 选项（dueWorkIntervalMs），那等于让宿主配置决定「120 秒」实际是多少秒。
  releaseSeatIfExpired(seat) {
    if (seat.webLeases.size) this.#expireWebConnections(seat, this.now());
    if (seat.state === "RELEASED" || seat.retention_expires_at === null) return false;
    if (this.now() < seat.retention_expires_at) return false;
    if (this.inCurrentHand(seat)) {
      seat.expiredDuringHand = true;
      seat.credential_revoked = true;
      this.leaveTable({ seatId: seat.seat_id });
      return false;
    }
    this.releaseSeat(seat, "recovery_window_expired");
    return true;
  }

  retentionRemainingMs(seat) {
    if (seat.retention_expires_at === null) {
      return null;
    }
    const remaining = seat.retention_expires_at - this.now();
    return remaining > 0 ? remaining : 0;
  }

  seatProjection(seat) {
    const testChipRefillAvailable = !this.handActive
      && seat.state === "SIT_OUT"
      && seat.stack === 0
      && (!seat.player_identity || seat.connections.size > 0)
      && !seat.leave_requested;
    return {
      seat_id: seat.seat_id,
      seat_index: seat.seat_index,
      player_id: seat.player_id,
      room_id: seat.room_id,
      ...(seat.player_identity ? { player_identity: { ...seat.player_identity } } : {}),
      state: seat.state,
      connected: seat.connections.size > 0,
      binding_state: seat.state === "RELEASED" ? "UNBOUND" : this.bindings.get(seat.player_id).state,
      eligible_from_hand_index: seat.eligible_from_hand_index,
      stack: seat.stack,
      participation_version: this.#participationVersion(seat),
      sit_out_after_hand: seat.sit_out_after_hand,
      leave_requested: seat.leave_requested,
      privacy_fence: seat.privacy_fence,
      pending_fold: seat.pending_fold,
      all_in: seat.all_in,
      test_chip_refill_available: testChipRefillAvailable,
      test_chip_refill_amount: testChipRefillAvailable ? this.startingStack : null,
      credential_revoked: seat.credential_revoked,
      retention_remaining_ms: this.retentionRemainingMs(seat),
      limits_version: this.limits.version,
    };
  }

  // 恢复凭据永不出现在任何投影里；只在创建与加入时返回给该玩家一次。
  roomState() {
    this.releaseExpiredSeats();
    const room = this.requireRoom();
    return {
      contract: "tokengame.temporary-private-room.v1",
      room: clone(room),
      limits_version: this.limits.version,
      starting_stack: this.startingStack,
      hand_index: this.handIndex,
      hand_active: this.handActive,
      first_hand_started: this.firstHandStarted,
      seats: this.occupiedSeats().map((seat) => this.seatProjection(seat)),
      participable_count: this.participableSeats().length,
      start_decision: this.evaluateStart(),
    };
  }

  seatState(seatIdValue) {
    return this.seatProjection(this.requireSeat(seatIdValue));
  }

  bindingState(playerIdValue) {
    const playerId = requiredString(playerIdValue, "playerId", 64);
    const binding = this.bindings.get(playerId);
    return binding === undefined ? { state: "UNBOUND", seat_id: null } : clone(binding);
  }

  record(type, payload) {
    this.sequence += 1;
    const event = {
      event_id: `room-${this.idFactory()}`,
      sequence: this.sequence,
      type,
      at: this.now(),
      payload: clone(payload) ?? {},
    };
    this.events.push(event);
    for (const listener of this.listeners) {
      try {
        listener(clone(event));
      } catch {
        // 监听器故障不得影响权威记账。
      }
    }
    return clone(event);
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

module.exports = {
  RoomStore,
  TABLE_LIFECYCLE_V1,
  SEAT_STATES,
  BINDING_STATES,
  PARTICIPABLE_STATES,
};









