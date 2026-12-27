"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");

// 只用内存权威与协调器。通过真实动作入口写偏好，通过本席投影读结果。
async function table(t) {
  let at = 1000;
  const now = () => at;
  const surface = new CommandSurface({ walletFile: ":memory:", now });
  const core = new InProcessCoreClient({ surface });
  const host = new TableWebHost({ core, now });
  t.after(() => host.stop());
  const send = (s, cmd, p = {}) => surface.dispatch(cmd, host.injected(cmd, s, p));
  const enter = async (result) => {
    const s = await host.openSession(host.custody.bindFromResult(result), result.room);
    host.stopSweeper();
    send(s, "room.confirm_public_scope", { acknowledged: true });
    return s;
  };
  const created = surface.dispatch("room.create", { player_id: "A", table_rules_version: "rules" });
  const join = player_id => enter(surface.dispatch("room.join", { player_id, invite_code: created.invite_code }));
  const a = await enter(created);
  const b = await join("B");
  const chat = (s, text) => send(s, "chat.say", { text, idempotency_key: text });
  const hide = (target, target_id, hidden = true) => host.postAction(
    { writeHead() {}, end() {}, setHeader() {} },
    { session_token: a.token, command: "ai.hide_local", params: { target, target_id, hidden } },
  );
  const auth = s => ({ ...host.injected("view.hand", s, {}), viewer_seat_id: s.seat_id });
  const read = s => surface.dispatch("view.timeline", auth(s));
  return { a, b, join, chat, hide, auth, read, send, core, host, surface, setTime: value => at = value };
}

const buttons = (view, s) => view.seats.find(row => row.seat_id === s.seat_id).locally_hidden;
const flags = view => view.messages.map(m => [m.text, m.hidden]);
const visible = { player: false, ai: false, seat: false };

test("同手交错提问仅对本席报告进度，聊天游标复用时仍能看到状态，隐藏任一端就移走引用", async t => {
  const { a, b, send, hide, setTime, surface, host } = await table(t);
  const { questions } = require("../src/shared/companion-presets.js");
  const { chatRequest, acceptChat } = require("../web/table/room-tools.js");
  const poll = async (session, previous) => {
    let data;
    await host.postView({ writeHead() {}, end(body) { data = JSON.parse(body); } },
      { session_token: session.token, ...chatRequest(previous) });
    acceptChat(data, previous);
    return data.view;
  };
  const start = session => {
    const [item] = send(session, "ai.take_intents").intents;
    return send(session, "ai.start", { intent_id: item.intent_id, claim_token: item.claim_token }).started.turn_id;
  };
  for (const s of [a,b]) send(s, "seat.ready", { ready: true });
  surface.dispatch("hand.evaluate_start");
  setTime(4200);
  assert.equal(surface.dispatch("hand.start_if_due").started, true);
  const hand_id = surface.dispatch("view.projection").public_hand.hand_id;
  const ask = (s, key) => send(s, "chat.say", { text: questions[0].text, idempotency_key: key, question_hand_id: hand_id });
  ask(a,"q-a"); ask(b,"q-b");
  assert.equal(ask(b,"q-b").replay, true);
  const before = await poll(b, null), [first, second] = before.messages;
  assert.equal(before.messages.length, 2);
  assert.deepEqual(before.question_progress, [{ sequence: second.sequence, state: "waiting" }]);
  assert.deepEqual((await poll(a,null)).question_progress, [{ sequence: first.sequence, state: "waiting" }]);
  const tb = start(b), ta = start(a);
  const during = await poll(b, before);
  assert.equal(during.messages, before.messages);
  assert.deepEqual(during.question_progress, [{ sequence: second.sequence, state: "active" }]);
  assert.equal(surface.dispatch("view.timeline").question_progress, undefined);
  assert.equal(surface.dispatch("view.seat", {seat_id: b.seat_id}).ai.question_progress, undefined);
  send(a, "ai.resolve", { turn_id: ta, decision: "silent" });
  const quiet = await poll(a, during);
  assert.deepEqual(quiet.question_progress, [{ sequence: first.sequence, state: "closed" }]);
  send(b, "ai.resolve", { turn_id: tb, decision: "public_speech", text: "简短回复", question_sequence: first.sequence });
  const answered = await poll(b, during);
  assert.equal(answered.question_progress, undefined);
  assert.notEqual(answered.messages, before.messages);
  const pair = messages => {
    assert.equal(messages.length, 3);
    assert.equal(messages[0].reply_sequence, undefined);
    assert.equal(messages[1].reply_sequence, messages[2].sequence);
    assert.equal(messages[2].question_sequence, messages[1].sequence);
    assert.doesNotMatch(JSON.stringify(messages), /turn_id|source_event|question_event|claim_token/);
  };
  pair(answered.messages);
  pair((await poll(a,quiet)).messages);
  for (const [target, id] of [["player","B"], ["ai", b.seat_id], ["seat", b.seat_id]]) {
    await hide(target, id);
    const hidden = await poll(a, null);
    assert.ok(hidden.messages.every(row => !row.reply_sequence && !row.question_sequence), target);
    pair((await poll(b, answered)).messages);
    await hide(target, id, false);
    pair((await poll(a,hidden)).messages);
  }
});

// 在权威已经同步完成、Web 尚未收到数据的边界截留一份结果，顺序无需依赖计时器。
function holdResponse(core, command) {
  const dispatch = core.dispatch.bind(core);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  core.dispatch = async (name, params) => {
    const result = await dispatch(name, params);
    if (name === command) {
      core.dispatch = dispatch;
      entered.resolve();
      await release.promise;
    }
    return result;
  };
  return { entered: entered.promise, release: release.resolve };
}

test("24 条聊天按原规则送达，心跳只省掉重复历史，丢一帧后新消息仍能补齐", async t => {
  const { a, b, chat, host, setTime } = await table(t);
  const { chatRequest, acceptChat } = require("../web/table/room-tools.js");
  async function wire(cursor) {
    let payload;
    await host.postView({ writeHead() {}, end(text) { payload = text; } },
      { session_token: a.token, ...cursor });
    return { bytes: Buffer.byteLength(payload), frame: JSON.parse(payload) };
  }
  const pair = n => { setTime(1000 + n * 2100); chat(a, "加注吗 " + n); chat(b, "还在想 " + n); };
  for (let i=0; i<11; i++) pair(i);
  const old = (await wire(chatRequest(null))).frame;
  acceptChat(old, null);
  pair(11);
  const dropped = await wire(chatRequest(old.view));
  const recovered = await wire(chatRequest(old.view));
  assert.equal(recovered.frame.chat_cursor, dropped.frame.chat_cursor);
  assert.equal(recovered.frame.view.messages.length, 24);
  acceptChat(recovered.frame, old.view);
  const full = await wire();
  const heartbeat = await wire(chatRequest(recovered.frame.view));
  assert.ok(heartbeat.bytes < full.bytes);
  acceptChat(heartbeat.frame, recovered.frame.view);
  assert.deepEqual(heartbeat.frame.view, full.frame.view);
  t.diagnostic("chat_wire_bytes full=" + full.bytes + " heartbeat=" + heartbeat.bytes);
});

test("聊天无变化的轮询减少传输，旧客户端仍收全量，新发言和隐藏变化立即更新", async t => {
  const { a, b, chat, hide, host, surface } = await table(t);
  const { chatRequest, acceptChat } = require("../web/table/room-tools.js");
  let reads = 0;
  const ai = surface.orchestrator.ai, read = ai.publicTimeline.bind(ai);
  ai.publicTimeline = (...args) => { reads++; return read(...args); };
  const poll = async (viewer, options) => {
    let data;
    const before = reads;
    await host.postView({ writeHead() {}, end(payload) { data = JSON.parse(payload); } },
      { session_token: viewer.token, ...options });
    assert.equal(reads, before + 1, "每次仅取一份聊天快照");
    return data;
  };
  const blank = await poll(a, chatRequest(null));
  assert.deepEqual(blank.view.messages, []);
  chat(b, "第一条");
  const first = await poll(a, chatRequest(blank.view));
  assert.match(first.chat_cursor, /^v1\.[a-f0-9]{64}$/);
  assert.equal(first.chat_unchanged, false);
  acceptChat(first, blank.view);
  const same = await poll(a, chatRequest(first.view));
  assert.equal(same.chat_unchanged, true);
  assert.equal(Object.hasOwn(same.view, "messages"), false);
  acceptChat(same, first.view);
  assert.equal(same.view.messages, first.view.messages);
  const other = await poll(b, chatRequest(same.view));
  assert.notEqual(other.chat_cursor, first.chat_cursor);
  assert.deepEqual(flags(other.view), [["第一条", false]]);
  await hide("player", "B");
  const muted = await poll(a, chatRequest(same.view));
  assert.notEqual(muted.chat_cursor, first.chat_cursor);
  assert.deepEqual(flags(muted.view), [["第一条", true]]);
  acceptChat(muted, same.view);
  await hide("player", "B", false);
  const restored = await poll(a, chatRequest(muted.view));
  assert.deepEqual(flags(restored.view), [["第一条", false]]);
  chat(b, "第二条");
  for (const opts of [undefined, { chat_cursor: 1 }, { chat_cursor: "malformed" }, chatRequest(first.view)]) {
    const fresh = await poll(a, opts);
    assert.deepEqual(flags(fresh.view), [["第一条", false], ["第二条", false]]);
    if (opts?.chat_cursor !== first.chat_cursor) assert.equal(fresh.chat_cursor, undefined);
  }
});

test("只有本席凭据能取隐藏名单和逐条标记，公共事件、模型与他席保持原样", async t => {
  const { a, b, chat, hide, auth, read, send, host, surface } = await table(t);
  chat(b, "一条公开消息");
  const events = surface.dispatch("view.ai_events");
  const publicRead = surface.dispatch("view.timeline");
  const projection = surface.dispatch("view.projection");
  await hide("player", "B");
  const mine = read(a);
  assert.equal(mine.viewer_seat_id, a.seat_id);
  assert.equal(mine.timeline[0].locally_hidden_for_viewer, true);
  assert.deepEqual(mine.local_hidden, { players: ["B"], ais: [], seats: [] });
  mine.local_hidden.players.pop();
  assert.deepEqual(read(a).local_hidden.players, ["B"]);
  assert.deepEqual(read(b).local_hidden, { players: [], ais: [], seats: [] });
  assert.deepEqual(buttons(await host.buildView(b), b), visible);
  assert.deepEqual(surface.dispatch("view.ai_events"), events);
  assert.deepEqual(surface.dispatch("view.projection"), projection);
  assert.deepEqual(surface.dispatch("view.timeline"), publicRead);
  assert.deepEqual(surface.dispatch("view.timeline", { viewer_seat_id: a.seat_id }), publicRead);
  assert.throws(() => surface.dispatch("view.timeline", { ...auth(b), viewer_seat_id: a.seat_id }),
    { code: "recovery_credential_rejected" });
  assert.throws(() => surface.dispatch("view.timeline", { ...auth(a), recovery_credential: auth(b).recovery_credential }),
    { code: "recovery_credential_rejected" });
  assert.deepEqual((await host.modelCommand("view.timeline")).body.result, publicRead);
  assert.equal((await host.modelCommand("view.timeline", { viewer_seat_id: a.seat_id })).body.code,
    "seat_identity_not_model_supplied");
  const [intent] = send(a, "ai.take_intents").intents;
  const { model_context } = send(a, "ai.start", { intent_id: intent.intent_id, claim_token: intent.claim_token });
  assert.deepEqual(model_context.timeline, publicRead.timeline);
  assert.equal(Object.hasOwn(model_context, "local_hidden"), false);
});

test("权威已写入但回执丢失时，未发言的 AI 也能显示取消隐藏，发言后只隐藏 AI", async t => {
  const { a, b, chat, hide, send, core, host } = await table(t);
  const dispatch = core.dispatch.bind(core);
  core.dispatch = async (name, params) => {
    const result = await dispatch(name, params);
    if (name === "ai.hide_local") throw new Error("ack lost");
    return result;
  };
  await assert.rejects(hide("ai", b.seat_id), /ack lost/);
  core.dispatch = dispatch;
  assert.deepEqual(buttons(await host.buildView(a), b), { ...visible, ai: true });
  chat(a, "问一句");
  const [intent] = send(b, "ai.take_intents").intents;
  const { started } = send(b, "ai.start", { intent_id: intent.intent_id, claim_token: intent.claim_token });
  send(b, "ai.resolve", { turn_id: started.turn_id, decision: "public_speech", text: "AI 回复" });
  chat(b, "本人回复");
  assert.deepEqual(flags(await host.buildView(a)), [["问一句", false], ["AI 回复", true], ["本人回复", false]]);
  await hide("ai", b.seat_id, false);
  assert.deepEqual(flags(await host.buildView(a)), [["问一句", false], ["AI 回复", false], ["本人回复", false]]);
});

test("整席隐藏与取消的回执逆序到达，最终按钮与新旧消息仍按权威提交顺序", async t => {
  const { a, b, chat, hide, core, host } = await table(t);
  chat(b, "先发言");
  const held = holdResponse(core, "ai.hide_local");
  const first = hide("seat", b.seat_id);
  await held.entered;
  await hide("seat", b.seat_id, false);
  held.release();
  await first;
  chat(b, "再发言");
  const view = await host.buildView(a);
  assert.deepEqual(buttons(view, b), visible);
  assert.deepEqual(flags(view), [["先发言", false], ["再发言", false]]);
});

test("跨过隐藏写入的旧读取不能覆盖新屏，其他查看者无需重取", async t => {
  const { a, b, chat, hide, core, host } = await table(t);
  chat(b, "先发言");
  const held = holdResponse(core, "view.timeline");
  const old = host.buildView(a);
  await held.entered;
  await hide("seat", b.seat_id);
  const view = await host.buildView(a);
  assert.deepEqual(buttons(view, b), { ...visible, seat: true });
  assert.deepEqual(flags(view), [["先发言", true]]);
  assert.deepEqual(flags(await host.buildView(b)), [["先发言", false]]);
  held.release();
  await assert.rejects(old, { code: "table_projection_changed" });
});

test("同玩家换席时仅玩家隐藏跟随，旧席历史不串到新席，查看者离桌后不继承偏好", async t => {
  const { a, b, join, chat, hide, send, read, host } = await table(t);
  chat(b, "原席");
  await hide("player", "B");
  await hide("ai", b.seat_id);
  await hide("seat", b.seat_id);
  send(b, "seat.leave");
  const nextB = await join("B");
  assert.notEqual(nextB.seat_id, b.seat_id);
  chat(nextB, "新席");
  const view = await host.buildView(a);
  assert.deepEqual(buttons(view, nextB), { ...visible, player: true });
  assert.deepEqual(flags(view), [["原席", true], ["新席", true]]);
  await hide("player", "B", false);
  assert.deepEqual(flags(await host.buildView(a)), [["原席", true], ["新席", false]]);
  send(a, "seat.leave");
  assert.throws(() => read(a), { code: "seat_credential_revoked" });
  const nextA = await join("A");
  assert.deepEqual(read(nextA).local_hidden, { players: [], ais: [], seats: [] });
  assert.deepEqual(flags(await host.buildView(nextA)), [["原席", false], ["新席", false]]);
});

test("查看者保留窗到点后，后台 tick 前也不能读写旧席偏好", async t => {
  const { a, b, hide, read, send, setTime } = await table(t);
  for (const s of [a, b]) {
    const { disconnected } = send(s, "seat.disconnect", { connection_id: s.first_connection_id });
    setTime(disconnected.retention_expires_at);
    if (s === a) await assert.rejects(hide("player", "B"), { code: "seat_credential_revoked" });
    else assert.throws(() => read(b), { code: "seat_credential_revoked" });
  }
});

test("旧核心只有逐条标记时仍兼容，异席或残缺名单不可降级", async t => {
  const { a, b, chat, hide, core, host } = await table(t);
  chat(b, "兼容");
  await hide("player", "B");
  const dispatch = core.dispatch.bind(core);
  let extra = {};
  core.dispatch = async (name, params) => {
    const result = await dispatch(name, params);
    if (name === "view.projection") delete result.table_revision;
    return name === "view.timeline" ? { timeline: result.timeline, ...extra } : result;
  };
  const view = await host.buildView(a);
  assert.deepEqual(buttons(view, b), { ...visible, player: true });
  assert.deepEqual(flags(view), [["兼容", true]]);
  extra = { viewer_seat_id: b.seat_id, local_hidden: { players: [], ais: [], seats: [] } };
  await assert.rejects(host.buildView(a), { code: "table_projection_changed" });
  extra = { viewer_seat_id: a.seat_id, local_hidden: { players: [], ais: [] } };
  await assert.rejects(host.buildView(a), { code: "table_projection_changed" });
});
