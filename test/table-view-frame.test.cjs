"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { HttpCoreClient, InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams } = require("../test-support/action-binding.cjs");

const auth = e => ({ seat_id: e.seat.seat_id, recovery_credential: e.recovery_credential });
const reads = ["view.projection", "view.hand", "view.timeline"];

async function table(t, game_id = "holdem", count = 2, http = false) {
  let at = 1000;
  const now = () => at;
  const surface = new RoomDirectory({ now, walletFile: ":memory:", deckFactory: standardDeck });
  let server, core, host;
  t.after(async () => {
    await host?.stop();
    if (server) await server.stop();
    else surface.wallet.close();
  });
  if (http) {
    const token = "synthetic-table-ai";
    server = createCommandServer({ surface, dueWork: false, internalToken: token });
    core = new HttpCoreClient({ origin: await server.start({ port: 0 }), token });
  } else core = new InProcessCoreClient({ surface });
  host = new TableWebHost({ core, now });
  const players = [];
  for (let i = 0; i < count; i++) {
    const e = i === 0 ? surface.dispatch("room.create", { game_id, player_id: "p0" })
      : surface.dispatch("room.join", { invite_code: players[0].invite_code, player_id: "p" + i });
    players.push(e);
    e.session = await host.openSession(host.custody.bindFromResult(e), e.room);
    host.stopSweeper();
    surface.dispatch("room.confirm_public_scope", { ...auth(e), acknowledged: true });
    surface.dispatch("seat.ready", auth(e));
  }
  const start = () => {
    surface.dispatch("hand.evaluate_start");
    at += 3000;
    assert.equal(surface.dispatch("hand.start_if_due").started, true);
  };
  const calls = [];
  const dispatch = core.dispatch.bind(core);
  const intercept = (fn = dispatch) => {
    core.dispatch = async (name, p) => { calls.push(name); return fn(name, p); };
  };
  intercept();
  return { host, core, players, surface, start, calls, dispatch, intercept, advance: ms => { at += ms; } };
}

async function longChat(t, http = false) {
  const f = await table(t, http ? "zhajinhua" : "holdem", 2, http);
  const [a, b] = f.players;
  const ai = f.surface.orchestrator.ai;
  const snapshots = [];
  f.intercept(async (name, data) => {
    const answer = await f.dispatch(name, data);
    if (name === "view.timeline") snapshots.push(answer);
    return answer;
  });
  function say(e, text) {
    ai.record("PLAYER_PUBLIC_SPEECH", { text, seat_id: e.seat.seat_id, player_id: e.seat.player_id,
      speaker_type: "PLAYER", hand_index: ai.handIndex, scope: "TABLE_PUBLIC" });
  }
  for (let i = 0; i < 64; i++) say(i % 2 ? b : a, "合成旧话" + i);
  async function poll(cursor, e = a) {
    let row;
    await f.host.postView({ writeHead(status) { assert.equal(status, 200); }, end(body) { row = JSON.parse(body); } },
      { session_token: e.session.token, chat_cursor: cursor });
    assert.doesNotMatch(JSON.stringify(row), /timeline_(digest|recent|check)/);
    return row;
  }
  return { ...f, snapshots, say, poll, ai, a, b };
}

for (const http of [false, true]) {
  test((http ? "HTTP" : "同进程") + " 长聊天复用仅重建有效气泡，时钟前进、回拨和增量都与全量一致", async t => {
    const { poll, snapshots, a, b, advance, say, calls, dispatch } = await longChat(t, http);
    const first = await poll("v1");
    assert.equal(first.view.messages.length, 64);
    assert.match(snapshots[0].timeline_digest, /^[a-f0-9]{64}$/);
    const check = { digest: snapshots[0].timeline_digest, since: 0, limit: 4 };
    const pub = await dispatch("view.timeline", { timeline_check: check, include_table_ai: true });
    assert.deepEqual(Object.keys(pub), ["timeline"]);
    assert.equal(pub.timeline.length, 64);
    const other = await poll(first.chat_cursor, b);
    assert.equal(other.chat_unchanged, false);
    assert.equal(other.view.messages.length, 64);
    for (const invalid of ["v1", other.chat_cursor, "v1." + "0".repeat(64)]) {
      const reset = await poll(invalid);
      assert.equal(reset.chat_unchanged, false);
      assert.deepEqual(reset.view.messages, first.view.messages);
    }
    for (const [delta, visible] of [[0,8], [10000,8], [1,0], [-10001,8]]) {
      advance(delta);
      calls.length = 0;
      const same = await poll(first.chat_cursor);
      assert.deepEqual(calls, reads);
      assert.equal(same.chat_unchanged, true);
      assert.equal(same.chat_cursor, first.chat_cursor);
      assert.equal(Object.hasOwn(same.view, "messages"), false);
      assert.equal(snapshots.at(-1).timeline_recent, true);
      assert.equal(snapshots.at(-1).timeline.length, visible);
      const full = await poll(undefined, a);
      assert.equal(full.view.messages.length, 64);
      assert.deepEqual({ ...same.view, messages: first.view.messages }, full.view);
    }
    say(b, "刚发的");
    const changed = await poll(first.chat_cursor);
    assert.equal(changed.chat_unchanged, false);
    assert.equal(changed.view.messages.length, 65);
    assert.equal(changed.view.messages.at(-1).text, "刚发的");
  });
}

test("长聊天同序号文本修正、权威侧隐藏切换和名单变化均重新校验完整消息", async t => {
  const { ai, poll, surface, a, b, snapshots } = await longChat(t);
  let last = await poll("v1");
  async function refresh() {
    const row = await poll(last.chat_cursor);
    assert.equal(row.chat_unchanged, false);
    assert.equal(row.view.messages.length, 64);
    assert.equal(snapshots.at(-1).timeline.length, 64);
    last = row;
  }
  ai.events.find(event => event.payload.text === "合成旧话1").payload.text = "同序号更正";
  await refresh();
  assert.equal(last.view.messages[1].text, "同序号更正");
  for (const hidden of [true, false]) {
    surface.dispatch("ai.hide_local", { ...auth(a), target: "player", target_id: b.seat.player_id, hidden });
    await refresh();
    assert.equal(last.view.messages[1].hidden, hidden);
  }
  surface.dispatch("seat.leave", auth(b));
  await refresh();
  assert.equal(last.view.messages[1].seat_departed, true);
});

test("旧问题退出气泡后仍显示等待、起评和回话，复盘定位清理不能复用旧引用", async t => {
  const { ai, poll, surface, a, advance, start, snapshots } = await longChat(t);
  start();
  const hand = surface.orchestrator.hand;
  const send = (name, body) => surface.dispatch(name, { ...auth(a), ...body });
  const { questions } = require("../src/shared/companion-presets.js");
  send("chat.say", { text: questions[0].text, question_hand_id: hand.id, idempotency_key: "ask" });
  const first = await poll("v1");
  assert.equal(first.view.question_progress[0].state, "waiting");
  const [item] = send("ai.take_intents").intents;
  const { started } = send("ai.start", { intent_id: item.intent_id, claim_token: item.claim_token });
  advance(10001);
  const thinking = await poll(first.chat_cursor);
  assert.equal(thinking.chat_unchanged, true);
  assert.equal(snapshots.at(-1).timeline_recent, true);
  assert.equal(thinking.view.question_progress[0].state, "active");
  assert.ok(thinking.view.seats.every(s => s.recent_speech.length === 0));
  send("ai.resolve", { turn_id: started.turn_id, decision: "public_speech", text: "合成回话",
    question_sequence: first.view.question_progress[0].sequence });
  const answered = await poll(first.chat_cursor);
  assert.equal(answered.chat_unchanged, false);
  assert.ok(Number.isSafeInteger(answered.view.messages.at(-1).review_steps.asked));
  ai.forgetQuestionSteps(1);
  const expired = await poll(answered.chat_cursor);
  assert.equal(expired.chat_unchanged, false);
  assert.equal(expired.view.messages.at(-1).review_steps.asked, undefined);
});

test("长聊天没有新增发言，玩家行动仍更新旧回复的位置和气泡", async t => {
  const { poll, surface, a, players, start, snapshots } = await longChat(t);
  start();
  const o = surface.orchestrator;
  surface.dispatch("chat.say", { ...auth(a), text: "合成来源", idempotency_key: "source" });
  const [item] = surface.dispatch("ai.take_intents", auth(a)).intents;
  const { started } = surface.dispatch("ai.start", { ...auth(a), intent_id: item.intent_id, claim_token: item.claim_token });
  surface.dispatch("ai.resolve", { ...auth(a), turn_id: started.turn_id, decision: "public_speech", text: "合成回复" });
  const base = await poll("v1");
  assert.equal(base.view.messages.at(-1).after_publication, undefined);
  assert.equal((await poll(base.chat_cursor)).chat_unchanged, true);
  const actor = players.find(e => e.seat.player_id === o.hand.publicProjection().actor_player_id);
  surface.dispatch("hand.act", { ...auth(actor), ...actionBindingParams(o), action: "call" });
  const moved = await poll(base.chat_cursor);
  assert.equal(snapshots.at(-1).timeline_recent, false);
  assert.equal(moved.chat_unchanged, false);
  assert.equal(moved.view.messages.at(-1).after_publication, "advanced");
  const same = await poll(moved.chat_cursor);
  assert.equal(same.chat_unchanged, true);
  assert.equal(same.view.seats.find(s => s.is_viewer).recent_speech.at(-1).after_publication, "advanced");
});

test("并发轮询各自使用出发时的聊天游标，迟到的旧请求不能借用新回执", async t => {
  const { poll, dispatch, intercept, say, b } = await longChat(t);
  const base = await poll("v1");
  const stop = Promise.withResolvers(), resume = Promise.withResolvers();
  let once = true;
  intercept(async (name, params) => {
    const result = await dispatch(name, params);
    if (name === "view.timeline" && once) {
      once = false;
      stop.resolve();
      await resume.promise;
    }
    return result;
  });
  const earlier = poll(base.chat_cursor);
  await stop.promise;
  say(b, "新一条");
  let latest;
  try { latest = await poll(base.chat_cursor); }
  finally { resume.resolve(); }
  assert.notEqual(latest.chat_cursor, base.chat_cursor);
  assert.equal(latest.view.messages.at(-1).text, "新一条");
  const late = await earlier;
  assert.equal(late.chat_unchanged, true);
  assert.equal(late.chat_cursor, base.chat_cursor);
  assert.equal((await poll(latest.chat_cursor)).chat_unchanged, true);
});

test("长聊天无凭证的局部结果和冲突摘要不得覆盖网页历史", async t => {
  const { poll, intercept, dispatch } = await longChat(t);
  const first = await poll("v1");
  intercept(async (name, input) => {
    const r = await dispatch(name, input);
    if (name === "view.timeline") {
      r.timeline_recent = true;
      r.timeline_digest = "f".repeat(64);
      r.timeline = [];
    }
    return r;
  });
  for (const cursor of [undefined, "v1", first.chat_cursor]) {
    await assert.rejects(poll(cursor), { code: "table_projection_changed" });
  }
});

for (const game of ["holdem", "zhajinhua"]) for (const http of [false, true]) {
  test(game + (http ? " HTTP" : " 同进程") + " 四席只需三次读取，状态与聊天一起返回，保留本席确认", async t => {
    const { host, calls, start, surface, dispatch, players: [a, b] } = await table(t, game, 4, http);
    const waiting = await host.buildView(a.session);
    assert.deepEqual(calls, reads);
    assert.equal(waiting.hand, null);
    start();
    surface.dispatch("chat.say", { ...auth(b), text: "一起玩", idempotency_key: "chat" });
    const [intent] = surface.dispatch("ai.take_intents", auth(b)).intents;
    const { started } = surface.dispatch("ai.start", {
      ...auth(b), intent_id: intent.intent_id, claim_token: intent.claim_token,
    });
    const request = { ...auth(a), viewer_seat_id: a.seat.seat_id, include_table_ai: true };
    const snap = await dispatch("view.timeline", request);
    const frame = snap.table_ai;
    assert.equal(frame.seats.length, 4);
    assert.equal(frame.seats[0].public_scope_confirmation.seat_id, a.seat.seat_id);
    for (const other of frame.seats.slice(1)) {
      assert.equal(Object.hasOwn(other, "public_scope_confirmation"), false);
    }
    assert.equal(frame.seats[1].active, true);
    assert.equal(Object.hasOwn(await dispatch("view.timeline", { include_table_ai: true }), "table_ai"), false);
    assert.equal(Object.hasOwn(await dispatch("view.timeline", { ...request, include_table_ai: "true" }), "table_ai"), false);
    await assert.rejects(dispatch("view.timeline", { ...request, viewer_seat_id: b.seat.seat_id }),
      { code: "recovery_credential_rejected" });
    calls.length = 0;
    const view = await host.buildView(a.session);
    assert.deepEqual(calls, reads);
    assert.equal(view.seats.find(s => s.is_viewer).public_scope_confirmed, true);
    assert.equal(view.seats.find(s => s.seat_id === b.seat.seat_id).ai.active, true);
    assert.equal(view.messages.at(-1).text, "一起玩");
    assert.equal(view.seats.filter(s => !s.is_viewer && s.hole_cards).length, 0);
    assert.doesNotMatch(JSON.stringify(frame), /hole_cards|turn_id|pending_intent|claim_token|recovery_credential|context_revision/);
    for (const secret of [a.recovery_credential, b.recovery_credential, intent.intent_id, started.turn_id]) {
      assert.equal(JSON.stringify([view, frame]).includes(secret), false);
    }
  });
}

test("最后一次读取前有人加入，只重读一次，更新名单和对应 AI", async t => {
  const { host, players: [a], intercept, dispatch, surface, calls } = await table(t);
  let guest;
  intercept((cmd, p) => {
    if (cmd === "view.timeline" && !guest) {
      guest = surface.dispatch("room.join", { player_id: "visitor", invite_code: a.invite_code });
    }
    return dispatch(cmd, p);
  });
  const view = await host.buildView(a.session);
  assert.deepEqual(calls, [...reads, ...reads]);
  assert.equal(view.seats.length, 3);
  assert.ok(view.seats.find(s => s.seat_id === guest.seat.seat_id).ai.mode);
});

test("本席手牌读取后已有行动，旧下注面板不能与新消息拼接，行动只执行一次", async t => {
  const { host, players, start, intercept, dispatch, surface, calls } = await table(t);
  start();
  const o = surface.orchestrator;
  const actor = players.find(e => e.seat.player_id === o.hand.publicProjection().actor_player_id);
  let submitted = 0;
  intercept((cmd, p) => {
    if (cmd === "view.timeline" && !submitted) {
      submitted++;
      surface.dispatch("hand.act", { ...auth(actor), ...actionBindingParams(o), action: "call" });
      surface.dispatch("chat.say", { ...auth(actor), text: "跟了", idempotency_key: "after-call" });
    }
    return dispatch(cmd, p);
  });
  const view = await host.buildView(actor.session);
  assert.deepEqual(calls, [...reads, ...reads]);
  assert.equal(submitted, 1);
  assert.equal(view.hand.revision, o.hand.revision);
  assert.equal(view.messages.at(-1).text, "跟了");
  assert.equal(view.seats.find(s => s.is_viewer).is_actor, false);
});

test("新权威摘要缺失、跨房、错序、错手或版本不连续时不退回逐席拼接，最多重读一次", async t => {
  const { host, players: [a], start, intercept, dispatch, calls } = await table(t);
  start();
  for (const mutate of [
    s => { delete s.table_ai; },
    s => { s.table_ai.room_id = "wrong"; },
    s => { s.table_ai.seats.reverse(); },
    s => { s.table_ai.seats.pop(); },
    s => { s.table_ai.hand_id = "previous"; },
    s => { s.table_ai.hand_revision++; },
    s => { s.table_ai.table_revision++; },
    s => { delete s.table_ai.seats[1].active; },
  ]) {
    calls.length = 0;
    intercept(async (cmd, p) => {
      const result = await dispatch(cmd, p);
      if (cmd === "view.timeline") mutate(result);
      return result;
    });
    await assert.rejects(host.buildView(a.session), { code: "table_projection_changed" });
    assert.deepEqual(calls, [...reads, ...reads]);
  }
});

test("旧核心未提供房间版本时逐席读取，最终以本席凭据取时间线", async t => {
  const { host, players: [a], start, intercept, dispatch, calls } = await table(t);
  start();
  const current = await host.buildView(a.session);
  calls.length = 0;
  intercept(async (cmd, p) => {
    const { include_table_revision, include_table_ai, ...legacy } = p;
    return dispatch(cmd, legacy);
  });
  assert.deepEqual(await host.buildView(a.session), current);
  assert.deepEqual(calls, ["view.projection", "view.hand", "view.seat", "view.seat", "view.timeline"]);
});

test("旧单桌会话可不存房间号，但仍必须核对本席、房间和查看者", async t => {
  const { host, players: [a], surface, intercept, dispatch } = await table(t);
  const session = a.session;
  const id = session.room_id;
  delete session.room_id;
  assert.equal((await host.buildView(session)).room.room_id, id);
  for (const wrong of [
    s => { s.table_ai.room_id = "wrong"; },
    s => { delete s.viewer_seat_id; delete s.local_hidden; },
  ]) {
    intercept(async (cmd, p) => {
      const result = await dispatch(cmd, p);
      if (cmd === "view.timeline") wrong(result);
      return result;
    });
    await assert.rejects(host.buildView(session), { code: "table_projection_changed" });
  }
  intercept();
  surface.dispatch("room.create", { player_id: "different-room" });
  await assert.rejects(host.buildView(session), { code: "room_scope_required" });
  session.room_id = id;
  assert.equal((await host.buildView(session)).room.room_id, id);
});
