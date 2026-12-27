"use strict";

// 确定性脚本集成：真实 CommandSurface -> TableOrchestrator/SeatAiStore ->
// view.timeline -> table-view.v1。只注入时钟、ID、测试凭据和牌堆，不调用宿主或真实模型。
// 街道/手数由合法扑克动作推进，迟到字段必须来自真实 ai.resolve，不能手造 payload。
const assert = require("node:assert/strict");
const test = require("node:test");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { SeatAiStore } = require("../src/authority/seat-ai-store.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");
const viewModel = require("../src/host/table-view-model.cjs");
const { actionBindingFromProjection } = require("../test-support/action-binding.cjs");
const { confirmAllSeatsViaSurface } = require("../test-support/public-scope.cjs");

function table(gameId = "holdem") {
  let now = 1_000_000;
  let id = 0;
  const surface = new CommandSurface({
    gameId,
    now: () => now,
    idFactory: () => `late-test-${++id}`,
    tokenFactory: () => `late-test-token-${++id}`,
    deckFactory: () => stackedDeck(["As", "Kd", "Qh", "Jc", "2c", "3d", "4h", "5s", "6c"]),
  });
  assert.ok(surface.orchestrator.ai instanceof SeatAiStore, "必须经过真实公开发言 producer");
  const created = surface.dispatch("room.create", {
    player_id: "player-a", table_rules_version: "table-rules-v1",
  });
  const joined = surface.dispatch("room.join", {
    player_id: "player-b", invite_code: created.invite_code,
  });
  const bindings = [created, joined].map((result) => ({
    seat_id: result.seat.seat_id,
    player_id: result.seat.player_id,
    recovery_credential: result.recovery_credential,
  }));
  const forSeat = (index, command, params = {}) => surface.dispatch(command, {
    ...params,
    seat_id: bindings[index].seat_id,
    recovery_credential: bindings[index].recovery_credential,
  });
  confirmAllSeatsViaSurface(surface, bindings);
  for (let index = 0; index < bindings.length; index += 1) {
    forSeat(index, "seat.connect", { connection_id: `connection-${index}` });
    forSeat(index, "seat.ready", { ready: true });
  }
  surface.dispatch("hand.evaluate_start");
  now += TABLE_LIFECYCLE_V1.readyCountdownMs;
  assert.equal(surface.dispatch("hand.start_if_due").started, true);

  const projection = () => surface.dispatch("view.projection");
  const timeline = (viewerIndex = 0) => forSeat(viewerIndex, "view.timeline", {
    viewer_seat_id: bindings[viewerIndex].seat_id,
  }).timeline;
  return {
    surface,
    bindings,
    forSeat,
    projection,
    timeline,
    advance: (ms) => { now += ms; },
    view(viewerIndex, overrides = {}) {
      const current = projection();
      const aiStates = Object.fromEntries(bindings.map((binding) => [
        binding.seat_id,
        surface.dispatch("view.seat", { seat_id: binding.seat_id }).ai,
      ]));
      return viewModel.build({
        roomState: current.room,
        publicHand: current.public_hand,
        publicStep: current.public_step,
        privateHand: forSeat(viewerIndex, "view.hand").hand,
        timeline: timeline(viewerIndex),
        aiStates,
        viewerSeatId: bindings[viewerIndex].seat_id,
        currentPolicyEpoch: current.policy_epoch,
        now,
        ...overrides,
      });
    },
    actNext(action = null, amount) {
      const hand = projection().public_hand;
      const index = bindings.findIndex((binding) => binding.player_id === hand.actor_player_id);
      assert.notEqual(index, -1, "必须有一个真实当前行动席位");
      const legal = forSeat(index, "view.hand").hand.legal_actions;
      const chosen = action ?? (legal.some((entry) => entry.type === "check") ? "check" : "call");
      const result = forSeat(index, "hand.act", {
        action: chosen,
        ...(amount !== undefined && { amount }),
        ...actionBindingFromProjection(hand),
      });
      assert.equal(result.result.accepted, true);
      return result;
    },
  };
}

function reachStreet(ctx, street) {
  for (let step = 0; step < 8 && ctx.projection().public_hand.street !== street; step += 1) {
    ctx.actNext();
  }
  assert.equal(ctx.projection().public_hand.street, street, "合法扑克动作没有推进到预期街道");
}

function startAi(ctx, beforeStart) {
  ctx.forSeat(1, "chat.say", { text: "这手你怎么看？", idempotency_key: "late-test-source" });
  const source = ctx.timeline();
  assert.equal(source.length, 1);
  assert.equal(source[0].type, "PLAYER_PUBLIC_SPEECH");
  const { intents } = ctx.forSeat(0, "ai.take_intents");
  assert.equal(intents.length, 1, "只领取本席唯一真实待办");
  beforeStart?.();
  const { started, model_context } = ctx.forSeat(0, "ai.start", {
    intent_id: intents[0].intent_id,
    claim_token: intents[0].claim_token,
  });
  if (beforeStart) assert.equal(model_context.hand.current_bet,8);
  else assert.equal(started.source_event_id, source[0].event_id);
  return started;
}

function publishAi(ctx, started) {
  const before = ctx.projection().public_hand;
  const { resolved } = ctx.forSeat(0, "ai.resolve", {
    turn_id: started.turn_id,
    decision: "public_speech",
    text: "all-in 200，只是公开话术",
  });
  assert.deepEqual(ctx.projection().public_hand, before, "公开话术不得改牌局或行动截止时间");
  const published = ctx.timeline().filter((event) => event.type === "AI_PUBLIC_SPEECH");
  assert.equal(published.length, 1, "真实 producer 必须恰好发布一次");
  assert.deepEqual(published[0].payload, resolved, "投影入口不能用自造 payload 替换 resolve 输出");
  assert.equal(Object.hasOwn(resolved, "late"), false, "真实权威不输出展示层 late 布尔");
  assert.equal(resolved.poker_action_effect, null);
  return published[0];
}

function assertProjected(ctx, viewerIndex, event, { late, hidden = false, bubble = true }) {
  const view = ctx.view(viewerIndex);
  assert.equal(view.contract, "tokengame.table-view.v1");
  assert.equal(view.seats.length, 2);
  assert.equal(view.messages.length, 2, "来源玩家发言与 AI 发言都应保留");
  const messages = view.messages.filter((message) => message.sequence === event.sequence);
  assert.equal(messages.length, 1, "公开时间线必须包含这一条真实 AI 发言");
  const owner = view.seats.find((seat) => seat.seat_id === event.payload.seat_id);
  assert.ok(owner, "AI 发言必须属于真实席位");
  const beside = owner.recent_speech.filter((entry) => entry.sequence === event.sequence);
  assert.equal(beside.length, bubble ? 1 : 0, "座位气泡必须符合手号和发布时限");
  for (const entry of [...messages, ...beside]) {
    assert.equal(entry.late, late, "权威迟到标注在 table-view.v1 映射中丢失或被重判");
    assert.equal(entry.based_on_street, event.payload.based_on_street);
    assert.equal(entry.basis_change, event.payload.basis_change);
    assert.equal(entry.text, event.payload.text);
    assert.equal(entry.speaker_type, "SEAT_AI");
    assert.equal(entry.hidden, hidden);
  }
  const other = view.seats.find((seat) => seat.seat_id !== owner.seat_id);
  assert.ok(other);
  assert.equal(other.recent_speech.filter((entry) => entry.sequence === event.sequence).length, 0);
  return view;
}

for (const [game, action, expected] of [
  ["holdem", "raise", "wager"], ["holdem", "call", "action"], ["holdem", "fold", "settled"],
  ["zhajinhua", "raise_stake", "wager"], ["zhajinhua", "look", "action"], ["zhajinhua", "fold", "settled"],
]) {
  test(game + " 评估期间发生 " + action + "，同轮发言给双方标明 " + expected, () => {
    const ctx = table(game);
    const started = startAi(ctx);
    ctx.actNext(action,action === "raise" ? 8 : undefined);
    const event = publishAi(ctx,started);
    assert.equal(event.payload.late_annotation,null);
    assert.equal(event.payload.basis_change,expected);
    assert.equal(Object.hasOwn(event.payload,"started_basis"),false);
    assert.equal(Object.hasOwn(event.payload,"handBasis"),false);
    for(const viewer of [0,1]) assertProjected(ctx,viewer,event,{late:false});
    if (action === "raise") {
      reachStreet(ctx,"flop");
      for(const viewer of [0,1]) assertProjected(ctx,viewer,event,{late:false});
    }
  });
}

test("已领取但未开始生成时有人加注，按实际模型上下文起算", () => {
  const ctx=table();
  const started=startAi(ctx,()=>ctx.actNext("raise",8));
  const event=publishAi(ctx,started);
  assert.equal(Object.hasOwn(event.payload,"basis_change"),false);
  assert.ok(event.payload.review_steps.published > 0);
  for(const viewer of [0,1]) {
    assertProjected(ctx,viewer,event,{late:false});
    assert.equal(ctx.view(viewer).messages[1].after_publication,undefined);
  }
  ctx.actNext("call");
  assert.equal(ctx.view(0).messages[1].after_publication,"advanced");
  const timeline = structuredClone(ctx.timeline());
  timeline[1].payload.review_steps.hand_id = "unrelated";
  assert.equal(ctx.view(0,{timeline}).messages[1].after_publication,undefined);
});

test("生成中新增玩家聊天不触发牌局标注，调用端也不能伪造依据", () => {
  const ctx=table();
  const started=startAi(ctx);
  ctx.forSeat(0,"chat.say",{text:"等一等",idempotency_key:"second-source"});
  const {resolved}=ctx.forSeat(0,"ai.resolve",{
    turn_id:started.turn_id,decision:"public_speech",text:"收到。",
    basis_change:"wager",based_on_settlement:true,handBasis:{status:"complete",revision:500}
  });
  assert.equal(Object.hasOwn(resolved,"basis_change"),false);
  assert.equal(Object.hasOwn(resolved,"based_on_settlement"),false);
  assert.equal(ctx.timeline().length,3);
  for(const viewer of [0,1]) assert.ok(ctx.view(viewer).messages.every(m=>!Object.hasOwn(m,"basis_change")));
});

for (const [origin, destination] of [["preflop", "flop"], ["flop", "turn"]]) {
  test(`真实 producer→projection：同手 ${origin}→${destination} 的迟到标注保留到两席时间线与气泡`, () => {
    const ctx = table();
    reachStreet(ctx, origin);
    const started = startAi(ctx);
    const originalHand = ctx.projection().public_hand.hand_id;
    assert.equal(started.street, origin);
    ctx.advance(7_000);
    reachStreet(ctx, destination);
    assert.equal(ctx.projection().public_hand.hand_id, originalHand);
    const event = publishAi(ctx, started);
    assert.equal(event.payload.late_annotation, "延迟 · 基于前一街");
    assert.equal(event.payload.based_on_street, origin);
    assert.equal(Object.hasOwn(event.payload, "basis_change"), false);
    assert.equal(event.payload.street, destination);
    for (let viewer = 0; viewer < 2; viewer += 1) {
      assertProjected(ctx, viewer, event, { late: true });
    }
  });
}

test("真实 producer→projection：同街正常回复不标迟到，之后街道推进也不重判历史", () => {
  const ctx = table();
  const started = startAi(ctx);
  ctx.advance(7_000);
  const event = publishAi(ctx, started);
  assert.equal(event.payload.late_annotation, null);
  assert.equal(Object.hasOwn(event.payload,"basis_change"),false);
  assert.equal(event.payload.based_on_street, "preflop");
  assert.equal(event.payload.street, "preflop");
  for (let viewer = 0; viewer < 2; viewer += 1) {
    assertProjected(ctx, viewer, event, { late: false });
    const playerMessage = ctx.view(viewer).messages.filter((message) => message.speaker_type === "PLAYER");
    assert.equal(playerMessage.length, 1);
    assert.equal(playerMessage[0].late, false);
  }
  reachStreet(ctx, "flop");
  for (let viewer = 0; viewer < 2; viewer += 1) {
    assertProjected(ctx, viewer, event, { late: false });
  }
});

test("真实 producer→projection：迟到发言本地隐藏可逆，发布后 TTL 到期只退出气泡", () => {
  const ctx = table();
  const started = startAi(ctx);
  ctx.advance(7_000);
  reachStreet(ctx, "flop");
  const event = publishAi(ctx, started);
  assert.equal(event.payload.late_annotation, "延迟 · 基于前一街");
  const authoritativeBefore = ctx.projection().public_timeline;
  const quotaBefore = ctx.surface.dispatch("view.seat", { seat_id: ctx.bindings[0].seat_id }).ai.ai_hand_quota_remaining;
  ctx.forSeat(1, "ai.hide_local", { target: "ai", target_id: ctx.bindings[0].seat_id });
  assertProjected(ctx, 1, event, { late: true, hidden: true });
  assertProjected(ctx, 0, event, { late: true });
  ctx.forSeat(1, "ai.hide_local", { target: "ai", target_id: ctx.bindings[0].seat_id, hidden: false });
  assertProjected(ctx, 1, event, { late: true });
  assert.deepEqual(ctx.projection().public_timeline, authoritativeBefore, "隐藏不可改变权威公开历史");
  assert.equal(ctx.surface.dispatch("view.seat", { seat_id: ctx.bindings[0].seat_id }).ai.ai_hand_quota_remaining, quotaBefore);
  ctx.advance(viewModel.SEAT_SPEECH_TTL_MS);
  for (let viewer = 0; viewer < 2; viewer += 1) {
    assertProjected(ctx, viewer, event, { late: true });
  }
  ctx.advance(1);
  for (let viewer = 0; viewer < 2; viewer += 1) {
    assertProjected(ctx, viewer, event, { late: true, bubble: false });
  }
  assert.deepEqual(ctx.projection().public_timeline, authoritativeBefore, "气泡到期不可删除权威公开历史");
});

test("真实 producer→projection：两席结算时仍见本手气泡，发下一手后玩家和 AI 旧话只留在历史", () => {
  const ctx = table();
  const started = startAi(ctx);
  reachStreet(ctx, "flop");
  const event = publishAi(ctx, started);
  ctx.actNext("fold");
  assert.equal(ctx.projection().public_hand.status, "complete");
  const histories = [0, 1].map(viewer => {
    const view = assertProjected(ctx, viewer, event, { late: true });
    assert.deepEqual(view.messages.map(m => m.hand_index), [1, 1]);
    assert.deepEqual(view.seats.map(s => s.recent_speech.length), [1, 1]);
    return view.messages;
  });
  ctx.surface.dispatch("hand.evaluate_start");
  assert.ok(TABLE_LIFECYCLE_V1.interHandDisplayMs < viewModel.SEAT_SPEECH_TTL_MS);
  ctx.advance(TABLE_LIFECYCLE_V1.interHandDisplayMs);
  assert.equal(ctx.surface.dispatch("hand.start_if_due").started, true);
  for (const viewer of [0, 1]) {
    const view = assertProjected(ctx, viewer, event, { late: true, bubble: false });
    assert.equal(view.room.hand_index, 2);
    assert.deepEqual(view.messages, histories[viewer]);
    assert.deepEqual(view.seats.flatMap(s => s.recent_speech), []);
  }
});

test("发言对照由权威在启动和发布时取步数，跨街发牌单独记步，模型不读取复盘定位", () => {
  const ctx=table();
  const started=startAi(ctx,()=>ctx.actNext("raise",8));
  reachStreet(ctx,"flop");
  const event=publishAi(ctx,started);
  ctx.actNext("fold");
  const hand=ctx.projection().last_review;
  const expected={hand_id:hand.hand_id,start:1,published:3};
  assert.equal(hand.actions.length,4);
  assert.equal(hand.actions[2].street,"flop");
  for(const viewer of [0,1]){
    const v=ctx.view(viewer);
    assert.deepEqual(v.messages[1].review_steps,expected);
    assert.ok(!("review_steps" in v.messages[0]));
    assert.ok(!v.seats.flatMap(s=>s.recent_speech).some(m=>m.review_steps));
  }
  assert.deepEqual(event.payload.review_steps,expected);
  ctx.forSeat(1,"ai.hide_local",{target:"ai",target_id:ctx.bindings[0].seat_id});
  assert.ok(!("review_steps" in ctx.view(1).messages[1]));
  assert.deepEqual(ctx.view(0).messages[1].review_steps,expected);
  assert.doesNotMatch(JSON.stringify(hand),/review_steps|all-in 200/);
  ctx.advance(7000);
  const {intents}=ctx.forSeat(1,"ai.take_intents");
  assert.ok(intents.length);
  const next=ctx.forSeat(1,"ai.start",{intent_id:intents[0].intent_id,claim_token:intents[0].claim_token});
  assert.ok(next.model_context.timeline.some(row=>row.payload.text===event.payload.text));
  assert.doesNotMatch(JSON.stringify(next.model_context),/review_steps/);
  assert.deepEqual(ctx.view(0).messages[1].review_steps,expected);
});

test("看牌算一步，跨手旧指令、用户参数与后来的结算不能覆盖发言进度", () => {
  const ctx=table("zhajinhua");
  const first=startAi(ctx);
  ctx.actNext("look");
  ctx.forSeat(0,"ai.resolve",{turn_id:first.turn_id,decision:"public_speech",text:"先等等",
    review_steps:{start:8,published:9},handBasis:{step:8}});
  ctx.actNext("fold");
  const review=ctx.projection().last_review;
  assert.equal(review.actions[0].action,"look");
  assert.deepEqual(ctx.view(0).messages[1].review_steps,{hand_id:review.hand_id,start:0,published:1});
});

test("结算时才公开仍可对照两帧，同手聊天不算行动",()=>{
  const ctx=table();
  const first=startAi(ctx);
  ctx.actNext("fold");
  const answer=publishAi(ctx,first);
  const closed=ctx.projection().last_review;
  assert.equal(answer.payload.basis_change,"settled");
  assert.ok(!Object.hasOwn(answer.payload, "based_on_settlement"));
  assert.ok(!Object.hasOwn(ctx.view(0).messages.at(-1), "based_on_settlement"));
  assert.deepEqual(ctx.view(0).messages.at(-1).review_steps,{hand_id:closed.hand_id,start:0,published:1});
});

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 结算后才开始评估，两席可回看依据，换手后仍保留且不进入模型", () => {
    const ctx = table(game);
    ctx.actNext("fold");
    const closed = ctx.projection().public_hand;
    assert.equal(closed.status, "complete");
    const { intents } = ctx.forSeat(0, "ai.take_intents");
    assert.equal(intents.length, 1);
    const { intent_id, claim_token } = intents[0];
    const { started, model_context } = ctx.forSeat(0, "ai.start", { intent_id, claim_token });
    assert.equal(model_context.source_event.source_event_type, "HAND_SETTLED");
    const event = publishAi(ctx, started);
    assert.equal(event.payload.based_on_settlement, true);
    assert.equal(event.payload.based_on_street, closed.street);
    assert.equal(event.payload.late_annotation, null);
    assert.ok(!Object.hasOwn(event.payload, "basis_change"));
    assert.doesNotMatch(JSON.stringify(event.payload), /started_basis|handBasis/);
    for (const viewer of [0, 1]) {
      const v = ctx.view(viewer);
      assert.equal(v.messages.length, 1);
      assert.equal(v.messages[0].based_on_settlement, true);
      assert.ok(!Object.hasOwn(v.messages[0], "after_publication"));
      const bubbles = v.seats.flatMap(s => s.recent_speech);
      assert.equal(bubbles.length, 1);
      assert.ok(!Object.hasOwn(bubbles[0], "based_on_settlement"));
    }
    const hide = hidden => ctx.forSeat(1, "ai.hide_local", { target: "ai", target_id: ctx.bindings[0].seat_id, hidden });
    hide(true);
    assert.ok(!Object.hasOwn(ctx.view(1).messages[0], "based_on_settlement"));
    assert.equal(ctx.view(0).messages[0].based_on_settlement, true);
    hide(false);
    assert.equal(ctx.view(1).messages[0].based_on_settlement, true);
    const next = ctx.forSeat(1, "ai.take_intents").intents;
    assert.equal(next.length, 1);
    const other = ctx.forSeat(1, "ai.start", { intent_id: next[0].intent_id, claim_token: next[0].claim_token });
    assert.equal(other.model_context.timeline[0].sequence, event.sequence);
    assert.doesNotMatch(JSON.stringify(other.model_context), /based_on_settlement|review_steps/);
    ctx.forSeat(1, "ai.resolve", { turn_id: other.started.turn_id, decision: "silent" });
    ctx.surface.dispatch("hand.evaluate_start");
    ctx.advance(TABLE_LIFECYCLE_V1.interHandDisplayMs);
    assert.equal(ctx.surface.dispatch("hand.start_if_due").started, true);
    assert.deepEqual(ctx.timeline()[0], event);
    for (const viewer of [0, 1]) {
      const v = ctx.view(viewer);
      assert.equal(v.room.hand_index, 2);
      assert.equal(v.messages[0].hand_index, 1);
      assert.equal(v.messages[0].based_on_settlement, true);
      assert.deepEqual(v.seats.flatMap(s => s.recent_speech), []);
    }
  });
}

test("手间聊天也可基于结算。旧记录、非公开、非 AI 和矛盾的依据不补标", () => {
  const ctx = table();
  ctx.actNext("fold");
  const event = publishAi(ctx, startAi(ctx));
  assert.equal(event.payload.based_on_settlement, true);
  const original = ctx.timeline();
  assert.equal(original.length, 2);
  for (const change of [
    e => { delete e.payload.based_on_settlement; },
    ...[1, "true", false, null].map(value => e => { e.payload.based_on_settlement = value; }),
    e => { e.type = "PLAYER_PUBLIC_SPEECH"; },
    e => { e.payload.speaker_type = "PLAYER"; },
    e => { e.payload.scope = "PRIVATE"; },
    e => { e.payload.channel = "PRIVATE"; },
    e => { e.payload.hand_index = 0; },
    e => { delete e.payload.review_steps; },
    e => { e.payload.review_steps.published++; },
    e => { e.payload.late_annotation = "延迟"; },
    e => { e.payload.basis_change = "settled"; },
  ]) {
    const timeline = structuredClone(original);
    timeline[0].payload.based_on_settlement = true;
    change(timeline[1]);
    const { messages } = ctx.view(0, { timeline });
    assert.equal(messages.length, 2);
    for (const m of messages) assert.ok(!Object.hasOwn(m, "based_on_settlement"), String(change));
  }
});

test("真实 producer→projection：跨手旧回复仍由权威丢弃，不产生气泡或占用新手额度", () => {
  const ctx = table();
  const started = startAi(ctx);
  const oldHand = ctx.projection().public_hand.hand_id;
  ctx.actNext("fold");
  assert.equal(ctx.projection().public_hand.status, "complete");
  ctx.surface.dispatch("hand.evaluate_start");
  ctx.advance(TABLE_LIFECYCLE_V1.interHandDisplayMs);
  assert.equal(ctx.surface.dispatch("hand.start_if_due").started, true);
  const newHand = ctx.projection().public_hand;
  assert.notEqual(newHand.hand_id, oldHand);
  const quotaBefore = ctx.surface.dispatch("view.seat", { seat_id: ctx.bindings[0].seat_id }).ai.ai_hand_quota_remaining;
  const { resolved } = ctx.forSeat(0, "ai.resolve", {
    turn_id: started.turn_id,
    decision: "public_speech",
    text: "上一手的回复，不应公开",
  });
  assert.equal(resolved.reason, "hand_advanced");
  assert.deepEqual(ctx.projection().public_hand, newHand, "丢弃不得恢复旧动作窗口或改变新手");
  assert.equal(ctx.surface.dispatch("view.seat", { seat_id: ctx.bindings[0].seat_id }).ai.ai_hand_quota_remaining, quotaBefore);
  assert.equal(ctx.timeline().length, 1, "只应留下已发布的玩家来源消息");
  for (let viewer = 0; viewer < 2; viewer += 1) {
    const view = ctx.view(viewer);
    assert.equal(view.messages.length, 1);
    assert.equal(view.messages.filter((message) => message.speaker_type === "SEAT_AI").length, 0);
    assert.equal(view.seats.flatMap((seat) => seat.recent_speech)
      .filter((entry) => entry.speaker_type === "SEAT_AI").length, 0);
  }
});

for (const [game, action] of [["holdem","raise"],["holdem","call"],["holdem","fold"],
  ["zhajinhua","look"],["zhajinhua","raise_stake"],["zhajinhua","fold"]]) {
  test(game+" 公开后 "+action+"，初次读到的两页也区分当前提醒与当时记录", () => {
    const ctx = table(game);
    const event = publishAi(ctx, startAi(ctx));
    const original = structuredClone(event);
    assert.equal(ctx.projection().public_step, event.payload.review_steps.published);
    ctx.advance(200);
    ctx.forSeat(1,"chat.say",{text:"等等",idempotency_key:"later-chat"});
    assert.equal(ctx.view(0).messages[1].after_publication, undefined);
    ctx.actNext(action, action === "raise" ? 8 : undefined);
    const projection = ctx.projection();
    assert.ok(projection.public_step > event.payload.review_steps.published);
    for (const viewer of [1,0]) {
      const v = ctx.view(viewer);
      const bubble = v.seats.flatMap(s=>s.recent_speech).find(m=>m.sequence===event.sequence);
      assert.ok(bubble);
      assert.equal(bubble.review_steps,undefined);
      for (const m of [v.messages[1],bubble]) {
        assert.equal(m.after_publication,action === "fold" ? "settled" : "advanced");
        assert.equal(m.late,false);
        assert.equal(m.basis_change,undefined);
      }
      assert.ok(v.messages.filter(m=>m.speaker_type==="PLAYER").every(m=>!("after_publication" in m)));
    }
    const pub=projection.public_hand;
    for (const override of [{publicStep:undefined},{publicStep:0.5},{publicStep:"4"},
      {publicHand:{...pub,revision:pub.revision-1}},{publicHand:{...pub,status:"pending"}},
      {publicHand:{...pub,hand_id:"another"}},{roomState:{...projection.room,hand_index:2}}]) {
      assert.equal(ctx.view(1,override).messages[1].after_publication,undefined);
    }
    ctx.forSeat(1,"ai.hide_local",{target:"ai",target_id:ctx.bindings[0].seat_id});
    assert.equal(ctx.view(1).messages[1].after_publication,undefined);
    assert.deepEqual(ctx.timeline()[1],original);
  });
}
test("发布前已有依据变化或跨街，发布后不叠加另一套标记", () => {
  for (const cross of [false,true]) {
    const ctx=table();
    const start=startAi(ctx);
    if (cross) reachStreet(ctx,"flop");
    else ctx.actNext("raise",8);
    publishAi(ctx,start);
    ctx.actNext("fold");
    const message=ctx.view(1).messages[1];
    assert.ok(cross ? message.late : message.basis_change==="wager");
    assert.equal(message.after_publication,undefined);
  }
});
