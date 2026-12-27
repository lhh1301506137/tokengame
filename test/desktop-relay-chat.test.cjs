"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const {
  desktopTableData,
  desktopGamePrompt,
  desktopRelayState,
} = require("../src/host/desktop-table-prompt.cjs");
const { createSeatBudget } = require("../src/agent/seat-budget.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");
const { ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");

const CALLER = "01a2417a-0000-7000-a000-000000000001";
const TARGET = "01a241aa-0000-7000-a000-000000000002";
const DECK = standardDeck();
const RUNTIME = Object.freeze({
  thread_id: TARGET,
  model: "test-model",
  model_provider: "test-provider",
  reasoning_effort: "medium",
});

function speech(id, text, {
  handIndex = 1,
  seatId = "seat-peer",
  playerId = "player-peer",
  scope = "TABLE_PUBLIC",
  speakerType = "PLAYER",
  type = "PLAYER_PUBLIC_SPEECH",
} = {}) {
  return {
    type,
    event_id: id,
    payload: {
      text,
      hand_index: handIndex,
      scope,
      speaker_type: speakerType,
      seat_id: seatId,
      player_id: playerId,
    },
  };
}

function holdemContext({
  roomBindingId = "room-binding-1",
  roomId = "room-1",
  handIndex = 1,
  handId = "hand-1",
  revision = 3,
  seatId = "seat-owner",
  playerId = "player-owner",
  peerSeatId = "seat-peer",
  peerPlayerId = "player-peer",
  street = "preflop",
  board = [],
  potTotal = 30,
  currentBet = 20,
  ownerBet = 10,
  peerBet = 20,
  actorPlayerId = playerId,
  sourceType = "SEAT_ACTION_WINDOW_OPENED",
  sourceEventId = "ev-action-1",
  questionEventId = undefined,
  configRevision = 1,
  recentEvents = [{ type: "player_action", street: "preflop", seat: 2, action: "bet", paid: 20, to: 20 }],
  timeline = [],
  status = "active",
} = {}) {
  const sourceEvent = {
    hand_index: handIndex,
    source_event_type: sourceType,
    source_event_id: sourceEventId,
    ...(questionEventId !== undefined && { question_event_id: questionEventId }),
    ...(configRevision !== undefined && { ai_configuration: { revision: configRevision } }),
  };
  return {
    schema: "tokengame.seat-ai-context.v1",
    seat_id: seatId,
    player_id: playerId,
    source_event: sourceEvent,
    room: {
      hand_index: handIndex,
      hand_active: status === "active",
      room: {
        game_id: "holdem",
        ...(roomId !== undefined && { room_id: roomId }),
        ...(roomBindingId !== undefined && { room_binding_id: roomBindingId }),
      },
      seats: [
        { seat_id: seatId, seat_index: 0, player_id: playerId, connected: true, state: "ACTIVE" },
        { seat_id: peerSeatId, seat_index: 1, player_id: peerPlayerId, connected: true, state: "ACTIVE" },
      ],
    },
    hand: {
      contract: "tokengame.holdem-hand.v1",
      game_id: "holdem",
      hand_id: handId,
      revision,
      status,
      street,
      pot_total: potTotal,
      current_bet: currentBet,
      board: [...board],
      dealer_player_id: playerId,
      actor_player_id: actorPlayerId,
      seats: [
        {
          id: playerId,
          seat_id: seatId,
          seat_index: 0,
          table_seat: 1,
          stack: 190,
          round_commitment: ownerBet,
          status: "active",
          hole_cards: [DECK[0], DECK[1]],
        },
        {
          id: peerPlayerId,
          seat_id: peerSeatId,
          seat_index: 1,
          table_seat: 2,
          stack: 180,
          round_commitment: peerBet,
          status: "active",
          hole_cards: null,
        },
      ],
    },
    recent_table_events: recentEvents,
    timeline,
  };
}

function makeHarness(t, { relay = true, onTurn } = {}) {
  let turns = 0;
  let desktopCalls = 0;
  let structuredCalls = 0;
  const driver = createCodexGameDriver(
    {
      clientOptions: {
        codexExecutable: EXECUTABLE,
        cwd: ROOT,
        ...(relay && { adoptedThreadId: TARGET, desktopRelay: { callerId: CALLER } }),
      },
    },
    {
      clientFactory: () => ({
        async start() {},
        async readSessionModel() { return RUNTIME; },
        async resumeThread() {
          if (relay) throw Object.assign(new Error("busy"), { code: "app_server_thread_writer_busy" });
          return RUNTIME;
        },
        async connectDesktopRelay() { return RUNTIME; },
        async startDedicatedThread() { return RUNTIME; },
        async runDesktopGameTurn(args) {
          desktopCalls += 1;
          turns += 1;
          if (onTurn) return onTurn(args, turns);
          return { turn_id: `desktop-turn-${turns}`, output: { kind: "silent" } };
        },
        async runStructuredTurn(args) {
          structuredCalls += 1;
          turns += 1;
          if (onTurn) return onTurn(args, turns);
          return { turn_id: `structured-turn-${turns}`, output: { kind: "public_speech", text: "收到。" } };
        },
        async close() { return { cleanup_ok: true }; },
      }),
    },
  );
  t.after(() => driver.close());
  return {
    driver,
    get desktopCalls() { return desktopCalls; },
    get structuredCalls() { return structuredCalls; },
  };
}

test("桌面转发：首评纯闲聊放行，合法 silent 建立记录后重复纯闲聊被预检跳过且不扣预算", async t => {
  const harness = makeHarness(t, {
    onTurn: (_args, n) => ({
      turn_id: `turn-${n}`,
      output: n === 1 ? { kind: "silent" } : { kind: "public_speech", text: "稳住。" },
    }),
  });
  await harness.driver.connect();
  assert.equal(harness.driver.gameSession().state, "desktop_game");

  const budget = createSeatBudget({
    origin: "http://127.0.0.1:7802",
    requireBinding: true,
  });

  const firstChat = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-chat-1",
    timeline: [speech("ev-chat-1", "今晚手气怎么样？")],
  });
  // 首次纯闲聊前没有任何记录，必须放行，且多次预检无副作用。
  assert.equal(harness.driver.canEvaluate(firstChat), true);
  assert.equal(harness.driver.canEvaluate(firstChat), true);
  assert.equal(budget.reserve(firstChat, true), true);

  const firstResult = await harness.driver.evaluate({ modelContext: firstChat });
  assert.deepEqual(firstResult.output, { kind: "silent" });
  budget.confirm("silent");
  assert.equal(harness.desktopCalls, 1);
  assert.equal(budget.snapshot().calls, 1);

  // 同席同手同牌况再发另一条纯自由聊天，应被预检拦截，不调模型、不消耗每手 3 次预算。
  const secondChat = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-chat-2",
    timeline: [
      speech("ev-chat-1", "今晚手气怎么样？"),
      speech("ev-chat-2", "哈哈我随便聊聊"),
    ],
  });
  assert.equal(harness.driver.canEvaluate(secondChat), false);
  assert.equal(budget.reserve(secondChat, false), false);
  assert.equal(harness.desktopCalls, 1);
  assert.equal(budget.snapshot().calls, 1);
  assert.equal(budget.snapshot().skipped_mode, 1);

  // 公开发言同样建立记录，之后的纯闲聊继续跳过。
  const betCtx = holdemContext({
    revision: 4,
    potTotal: 50,
    currentBet: 40,
    peerBet: 40,
    sourceType: "RAISE",
    sourceEventId: "ev-raise-1",
    recentEvents: [{ type: "player_action", street: "preflop", seat: 2, action: "raise", paid: 20, to: 40 }],
    timeline: secondChat.timeline,
  });
  assert.equal(harness.driver.canEvaluate(betCtx), true);
  assert.equal(budget.reserve(betCtx, true), true);
  const secondResult = await harness.driver.evaluate({ modelContext: betCtx });
  assert.deepEqual(secondResult.output, { kind: "public_speech", text: "稳住。" });
  budget.confirm("published");
  assert.equal(harness.desktopCalls, 2);

  const thirdChat = holdemContext({
    revision: 4,
    potTotal: 50,
    currentBet: 40,
    peerBet: 40,
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-chat-3",
    recentEvents: [{ type: "player_action", street: "preflop", seat: 2, action: "raise", paid: 20, to: 40 }],
    timeline: [...secondChat.timeline, speech("ev-chat-3", "你别吓唬我")],
  });
  assert.equal(harness.driver.canEvaluate(thirdChat), false);
  assert.equal(budget.reserve(thirdChat, false), false);
  assert.equal(budget.snapshot().calls, 2);
  assert.equal(budget.snapshot().skipped_mode, 2);
});

test("桌面转发：预算跳过、返回 null 与异常失败后绝不建记录，重连后清空旧记忆", async t => {
  let mode = "null";
  const harness = makeHarness(t, {
    onTurn: (_args, n) => {
      if (mode === "null") return null;
      if (mode === "throw") throw new Error("transport_boom");
      return { turn_id: `turn-${n}`, output: { kind: "silent" } };
    },
  });
  await harness.driver.connect();

  const budget = createSeatBudget({
    policy: { mode: "on_request", per_hand: 3, per_session: 30 },
    origin: "http://127.0.0.1:7802",
    requireBinding: true,
  });

  const actionCtx = holdemContext();
  // 预算因 on_request 模式跳过（未调 evaluate），不得建立记录。
  assert.equal(harness.driver.canEvaluate(actionCtx), true);
  assert.equal(budget.reserve(actionCtx, true), false);

  const freeChat = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-chat-after-skip",
    timeline: [speech("ev-chat-after-skip", "还没开始说呢")],
  });
  assert.equal(harness.driver.canEvaluate(freeChat), true);

  // 桌面发送点返回 null（未完成真实桌面回合），不得建立记录。
  const nullResult = await harness.driver.evaluate({ modelContext: actionCtx });
  assert.deepEqual(nullResult.output, { kind: "silent" });
  assert.equal(harness.driver.canEvaluate(freeChat), true);

  // 先建立一次有效评估记录，再制造一次失败，重连后旧记忆必须清空。
  mode = "ok";
  await harness.driver.evaluate({ modelContext: actionCtx });
  assert.equal(harness.driver.canEvaluate(freeChat), false);

  mode = "throw";
  await assert.rejects(() => harness.driver.evaluate({ modelContext: actionCtx }), { code: "driver_host_failed" });
  mode = "ok";
  await harness.driver.connect();
  assert.equal(harness.driver.canEvaluate(freeChat), true);
});

test("桌面转发：合并加注、换街、待答提问、新快捷提问与重复同文新表情均不得误跳", async t => {
  const harness = makeHarness(t);
  await harness.driver.connect();

  const initialTimeline = [
    speech("ev-react-1", "👏"),
    speech("ev-react-2", "👏"),
    speech("ev-react-3", "👏"),
  ];
  const baseline = holdemContext({
    timeline: initialTimeline,
  });
  await harness.driver.evaluate({ modelContext: baseline });

  // 对照：同状态纯闲聊跳过。
  assert.equal(harness.driver.canEvaluate(holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-same",
    timeline: [...initialTimeline, speech("ev-free-same", "纯闲聊")],
  })), false);

  // 1) 合并加注后又接纯自由聊天：牌况变化，绝不吞并加注。
  assert.equal(harness.driver.canEvaluate(holdemContext({
    revision: 4,
    potTotal: 70,
    currentBet: 60,
    peerBet: 60,
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-after-raise",
    recentEvents: [
      { type: "player_action", street: "preflop", seat: 2, action: "bet", paid: 20, to: 20 },
      { type: "player_action", street: "preflop", seat: 2, action: "raise", paid: 40, to: 60 },
    ],
    timeline: [...initialTimeline, speech("ev-free-after-raise", "我加注了哦")],
  })), true);

  // 2) 换街后又接纯自由聊天：公共牌与街别变化，绝不误跳。
  assert.equal(harness.driver.canEvaluate(holdemContext({
    revision: 5,
    street: "flop",
    board: [DECK[2], DECK[3], DECK[4]],
    potTotal: 40,
    currentBet: 0,
    ownerBet: 0,
    peerBet: 0,
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-after-flop",
    recentEvents: [{ type: "street_advanced", street: "flop" }],
    timeline: [...initialTimeline, speech("ev-free-after-flop", "翻牌还不错")],
  })), true);

  // 3) 存在本席待答提问（即使被三条表情和后续自由聊天刷屏/覆盖触发类型）：绝不误跳且保留提问优先级。
  const pendingQuestionCtx = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-after-q",
    questionEventId: "ev-own-q-1",
    timeline: [
      speech("ev-own-q-1", "搭档，这手怎么看？", { seatId: "seat-owner", playerId: "player-owner" }),
      ...initialTimeline,
      speech("ev-free-after-q", "别听他瞎说"),
    ],
  });
  assert.equal(harness.driver.canEvaluate(pendingQuestionCtx), true);
  assert.deepEqual(desktopTableData(pendingQuestionCtx).table_cues.at(-1), {
    seat: 1,
    current: true,
    question: "简析局势",
  });

  // 4) 新的快捷提问（对手或本席直接触发）：绝不误跳。
  assert.equal(harness.driver.canEvaluate(holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-peer-q-1",
    timeline: [...initialTimeline, speech("ev-peer-q-1", "搭档，来句吐槽？")],
  })), true);

  // 5) 重复同文新表情（第 4 个 👏，即使 table_cues 仍是 3 个「漂亮」）：直接触发与合并纯闲聊均不误跳。
  const fourthReaction = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-react-4",
    timeline: [...initialTimeline, speech("ev-react-4", "👏")],
  });
  assert.equal(harness.driver.canEvaluate(fourthReaction), true);

  const mergedAfterFourthReaction = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-after-react-4",
    timeline: [...initialTimeline, speech("ev-react-4", "👏"), speech("ev-free-after-react-4", "再来一次")],
  });
  assert.equal(harness.driver.canEvaluate(mergedAfterFourthReaction), true);
});

test("桌面转发：换房、换席、换手、换配置及缺少可靠依据时保守放行，同时保留无效输入拦截", async t => {
  const harness = makeHarness(t);
  await harness.driver.connect();

  const base = holdemContext();
  await harness.driver.evaluate({ modelContext: base });

  const freeOf = (overrides = {}) => holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-boundary",
    timeline: [speech("ev-free-boundary", "再聊一句", {
      handIndex: overrides.handIndex ?? 1,
      seatId: overrides.peerSeatId ?? "seat-peer",
      playerId: overrides.peerPlayerId ?? "player-peer",
    })],
    ...overrides,
  });

  // 对照基线：同房同席同手有效纯闲聊会被预检跳过，确保下方放行断言均为有效反例。
  assert.equal(harness.driver.canEvaluate(freeOf()), false);

  // 换房同手号、换席、换手、换真实投影 hand.hand_id、换配置版本，全部保守放行。
  assert.equal(harness.driver.canEvaluate(freeOf({ roomBindingId: "room-binding-2" })), true);
  assert.equal(harness.driver.canEvaluate(freeOf({ seatId: "seat-owner-2" })), true);
  assert.equal(harness.driver.canEvaluate(freeOf({ handIndex: 2 })), true);
  assert.equal(harness.driver.canEvaluate(freeOf({ handId: "hand-2" })), true);
  assert.equal(harness.driver.canEvaluate(freeOf({ configRevision: 2 })), true);

  // 缺乏可靠依据：用 delete 真正删除 room_binding_id / seat_id / timeline，以及 cue 重复 event_id。
  const missingRoomBinding = freeOf();
  delete missingRoomBinding.room.room.room_binding_id;
  assert.equal(desktopRelayState(missingRoomBinding).key, null);
  assert.equal(harness.driver.canEvaluate(missingRoomBinding), true);

  const missingSeat = freeOf();
  delete missingSeat.seat_id;
  assert.equal(desktopRelayState(missingSeat).key, null);
  assert.equal(harness.driver.canEvaluate(missingSeat), true);

  const missingTimeline = freeOf();
  delete missingTimeline.timeline;
  assert.equal(desktopRelayState(missingTimeline).key, null);
  assert.equal(harness.driver.canEvaluate(missingTimeline), true);

  const dupCueId = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-dup",
    timeline: [
      speech("dup-id", "👏"),
      speech("dup-id", "😎"),
      speech("ev-free-dup", "自由聊天"),
    ],
  });
  assert.equal(desktopRelayState(dupCueId).key, null);
  assert.equal(harness.driver.canEvaluate(dupCueId), true);

  // 闲聊证据不足（缺 player_id、玩家与席位不符、未知 seat_id、空文本/空白）：不认定为可跳过闲聊，保守放行。
  const missingSpeakerPlayer = freeOf();
  delete missingSpeakerPlayer.timeline[0].payload.player_id;
  assert.equal(desktopRelayState(missingSpeakerPlayer).pureFreeChat, false);
  assert.equal(harness.driver.canEvaluate(missingSpeakerPlayer), true);

  const mismatchedSpeaker = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-mismatch",
    timeline: [speech("ev-free-mismatch", "玩家与席位不符", { seatId: "seat-peer", playerId: "player-owner" })],
  });
  assert.equal(desktopRelayState(mismatchedSpeaker).pureFreeChat, false);
  assert.equal(harness.driver.canEvaluate(mismatchedSpeaker), true);

  const unknownSeatSpeaker = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-free-unknown-seat",
    timeline: [speech("ev-free-unknown-seat", "未知席位发言", { seatId: "seat-unknown", playerId: "player-peer" })],
  });
  assert.equal(desktopRelayState(unknownSeatSpeaker).pureFreeChat, false);
  assert.equal(harness.driver.canEvaluate(unknownSeatSpeaker), true);

  for (const blankText of ["", "   "]) {
    const emptyChat = holdemContext({
      sourceType: "PLAYER_PUBLIC_SPEECH",
      sourceEventId: "ev-free-empty",
      timeline: [speech("ev-free-empty", blankText)],
    });
    assert.equal(desktopRelayState(emptyChat).pureFreeChat, false);
    assert.equal(harness.driver.canEvaluate(emptyChat), true);
  }

  // 评估一个不可靠上下文后，应清掉旧记忆而非沿用过期 key。
  await harness.driver.evaluate({ modelContext: missingRoomBinding });
  assert.equal(harness.driver.canEvaluate(freeOf()), true);

  // 原有无效输入拦截保持不变。
  assert.equal(harness.driver.canEvaluate(null), false);
  assert.equal(harness.driver.canEvaluate(holdemContext({ status: "complete" })), false);
  assert.equal(harness.driver.canEvaluate({ ...base, hand: null }), false);
});

test("桌面转发支持炸金花纯闲聊过滤与看牌放行，独立会话不受影响，且发送内容不泄露本机标识或聊天明文", async t => {
  // 1) 炸金花桌面转发：闷牌评估后纯闲聊跳过，看牌后牌况改变则放行。
  const relayHarness = makeHarness(t, { relay: true });
  await relayHarness.driver.connect();

  const engine = new ZhajinhuaHand({
    id: "zjh-hand-1",
    tableId: "zjh-room",
    seats: [{ id: "player-peer", stack: 80 }, { id: "player-owner", stack: 80 }],
  });
  const wrapZjh = (sourceType, sourceEventId, timeline = []) => {
    const hand = engine.publicProjection("player-owner");
    hand.seats[0].seat_id = "seat-peer";
    hand.seats[0].table_seat = 1;
    hand.seats[1].seat_id = "seat-owner";
    hand.seats[1].table_seat = 2;
    return {
      schema: "tokengame.seat-ai-context.v1",
      seat_id: "seat-owner",
      player_id: "player-owner",
      source_event: { hand_index: 1, source_event_type: sourceType, source_event_id: sourceEventId },
      room: {
        hand_index: 1,
        hand_active: true,
        room: { game_id: "zhajinhua", room_id: "room-zjh", room_binding_id: "binding-zjh" },
        seats: [
          { seat_id: "seat-peer", seat_index: 0, player_id: "player-peer", connected: true, state: "ACTIVE" },
          { seat_id: "seat-owner", seat_index: 1, player_id: "player-owner", connected: true, state: "ACTIVE" },
        ],
      },
      hand,
      recent_table_events: [],
      timeline,
    };
  };

  await relayHarness.driver.evaluate({ modelContext: wrapZjh("SEAT_ACTION_WINDOW_OPENED", "zjh-ev-1") });
  assert.equal(
    relayHarness.driver.canEvaluate(
      wrapZjh("PLAYER_PUBLIC_SPEECH", "zjh-chat-1", [speech("zjh-chat-1", "先闷一手")]),
    ),
    false,
  );

  // 轮到 owner 看牌后，牌况变化（looked=true 与 own_cards 出现），即使接纯闲聊也必须放行。
  if (engine.publicProjection("player-owner").actor_player_id !== "player-owner") {
    engine.act({ playerId: "player-peer", type: "call" });
  }
  engine.act({ playerId: "player-owner", type: "look" });
  assert.equal(
    relayHarness.driver.canEvaluate(
      wrapZjh("PLAYER_PUBLIC_SPEECH", "zjh-chat-2", [
        speech("zjh-chat-1", "先闷一手"),
        speech("zjh-chat-2", "你看了吗"),
      ]),
    ),
    true,
  );

  // 2) 独立游戏会话（非 desktop_relay）行为完全不变。
  const dedicated = makeHarness(t, { relay: false });
  await dedicated.driver.connect();
  assert.equal(dedicated.driver.gameSession().state, "connected");
  const base = holdemContext();
  await dedicated.driver.evaluate({ modelContext: base });
  const repeatChat = holdemContext({
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "ev-ded-chat-1",
    timeline: [speech("ev-ded-chat-1", "独立会话可以读自由聊天")],
  });
  assert.equal(dedicated.driver.canEvaluate(repeatChat), true);
  assert.equal(dedicated.structuredCalls, 1);

  // 3) 校验发送负载与本机摘要均不泄露本机标识、事件 ID 或聊天/底牌明文。
  const sample = holdemContext({
    roomBindingId: "secret-room-binding-xyz",
    roomId: "secret-room-id-xyz",
    handId: "secret-hand-id-xyz",
    seatId: "secret-seat-id-xyz",
    playerId: "secret-player-id-xyz",
    sourceType: "PLAYER_PUBLIC_SPEECH",
    sourceEventId: "secret-event-id-xyz",
    timeline: [
      speech("secret-cue-event-id", "👏", { seatId: "seat-peer", playerId: "player-peer" }),
      speech("secret-event-id-xyz", "绝不转发的自由聊天原文XYZ", { seatId: "seat-peer", playerId: "player-peer" }),
    ],
  });
  const wireData = JSON.stringify(desktopTableData(sample));
  const promptText = desktopGamePrompt(sample);
  for (const forbidden of [
    "secret-room-binding-xyz",
    "secret-room-id-xyz",
    "secret-hand-id-xyz",
    "secret-seat-id-xyz",
    "secret-player-id-xyz",
    "secret-event-id-xyz",
    "secret-cue-event-id",
    "绝不转发的自由聊天原文XYZ",
  ]) {
    assert.equal(wireData.includes(forbidden), false);
    assert.equal(promptText.includes(forbidden), false);
  }
  const relayState = desktopRelayState(sample);
  assert.deepEqual(Object.keys(relayState).sort(), ["key", "pureFreeChat", "valid"]);
  assert.equal(relayState.valid, true);
  assert.equal(relayState.pureFreeChat, true);
  assert.match(relayState.key, /^[0-9a-f]{64}$/);
  assert.equal(Object.isFrozen(relayState), true);
  assert.equal(JSON.stringify(relayState).includes("绝不转发的自由聊天原文XYZ"), false);
});
