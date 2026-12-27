"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { CoreError, InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { actionBindingParams } = require("../test-support/action-binding.cjs");

// 走真实房间目录、协调器、席位托管和内存钱包；无 HTTP 监听或模型。
async function table(t, game) {
  let at = 1000;
  const now = () => at;
  const surface = new RoomDirectory({ now, walletFile: ":memory:", deckFactory: standardDeck });
  const core = new InProcessCoreClient({ surface });
  const dispatch = core.dispatch.bind(core);
  const web = new TableWebHost({ core, now, sweepIntervalMs: 3_600_000 });
  t.after(async () => {
    core.dispatch = dispatch;
    try { await web.stop(); } finally { surface.wallet.close(); }
  });

  async function request(op, body) {
    let reply;
    const response = { writeHead(status) { assert.equal(status, 200); }, end(data) { reply = JSON.parse(data); } };
    if (op === "action") await web.postAction(response, body);
    else await web.postRoomEntry(op, response, body);
    assert.equal(reply.ok, true);
    return reply;
  }
  const act = (p, command, params = {}) => request("action", { ...p.auth, command, params });
  const players = [];
  let invite;
  for (const name of ["1", "2"]) {
    const profile_key = name.repeat(64);
    const { id } = surface.playerProfile("read", { profile_key });
    const row = await request(invite ? "join" : "create", {
      profile_key, entry_key: randomUUID(), without_ai: true,
      ...(invite ? { invite_code: invite } : { game_id: game, max_seats: 2 }),
    });
    invite ??= row.invite_code;
    const p = { id, session: web.requireSession(row.session_token),
      auth: { session_token: row.session_token, connection_id: row.connection_id } };
    players.push(p);
    await act(p, "room.confirm_public_scope", { acknowledged: true });
    await act(p, "seat.ready", { ready: true });
  }
  const o = surface.orchestrator;
  const { tick } = createDueWorkDriver({ orchestrator: o, roomDirectory: surface });
  function start() {
    o.evaluateStart();
    at += o.rooms.firstHandStarted ? o.rooms.limits.interHandDisplayMs : o.rooms.limits.readyCountdownMs;
    assert.equal(tick().started, true);
  }
  async function move(action) {
    const p = players.find(p => p.id === o.hand.publicProjection().actor_player_id);
    await act(p, "hand.act", { action, ...actionBindingParams(o) });
  }
  async function finish() {
    await move("fold");
    assert.equal(o.hand.status, "complete");
  }
  function view(p, reviewAfter) {
    return web.buildView(p.session, { connectionId: p.auth.connection_id,
      ...(reviewAfter === undefined ? {} : { reviewAfter }) });
  }
  // 公共投影已经从权威取得，私手尚未读取。在这个确定的边界真实推进一次牌局。
  function betweenReads(change) {
    core.dispatch = async (...args) => {
      const result = await dispatch(...args);
      if (args[0] === "view.projection") {
        core.dispatch = dispatch;
        await change();
      }
      return result;
    };
  }
  return { a: players[0], b: players[1], start, move, finish, view, betweenReads, o, web };
}

const conflict = e => e instanceof CoreError && e.status === 409 && e.code === "table_projection_changed";

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 公开投影和最终摘要一致时仍须单独核对私有手牌的手次和版本", async t => {
    const f = await table(t, game);
    f.start();
    const core = f.web.core;
    const dispatch = core.dispatch.bind(core);
    for (const field of ["hand_id", "revision"]) {
      let reads = 0;
      core.dispatch = async (...args) => {
        const result = await dispatch(...args);
        if (args[0] !== "view.hand") return result;
        reads += 1;
        // 仅私有读返回另一帧。让起点和终点都保持不变，避免被二次摘要检查兜底。
        const stale = field === "revision" ? result.hand.revision + 1 : "another-hand";
        return { ...result, hand: { ...result.hand, [field]: stale } };
      };
      await assert.rejects(f.view(f.a), conflict);
      assert.equal(reads, 2);
    }
    core.dispatch = dispatch;
    assert.equal((await f.view(f.a)).hand.hand_id, f.o.hand.id);
  });

  test(game + " 手间补发多手缺口，常规轮询、只差一手和已经追平时不附窗口", async t => {
    const f = await table(t, game);
    f.start();
    await f.finish();
    const one = await f.view(f.a, 0);
    assert.equal(one.last_review.hand_index, 1);
    assert.equal(Object.hasOwn(one, "review_window"), false);
    f.start();
    await f.finish();
    for (const after of [undefined, -1, "0", 0.5, 1, 2, 3]) {
      const v = await f.view(f.a, after);
      assert.equal(v.last_review.hand_index, 2);
      assert.equal(Object.hasOwn(v, "review_window"), false);
    }
    const v = await f.view(f.a, 0);
    const window = v.review_window;
    assert.deepEqual([window.after, window.first, window.through], [0, 1, 2]);
    assert.deepEqual(window.reviews.map(r => r.hand_id), [one.last_review.hand_id, v.last_review.hand_id]);
    assert.deepEqual(window.reviews.map(r => r.hand_index), [1, 2]);
    assert.doesNotMatch(JSON.stringify(window), /nickname|hole_cards|credential|token|invite|profile_key/);
    assert.deepEqual((await f.view(f.b, 0)).review_window, window);
    assert.equal((await f.view(f.b)).review_window, undefined);
    assert.equal((await f.web.buildView(f.a.session, { reviewAfter: 0 })).review_window, undefined);
  });

  test(game + " 补发时两次读取跨手必须拒绝拼接，下次可读回完整历史，普通轮询不新增冲突", async t => {
    const f = await table(t, game);
    f.start();
    await f.finish();
    f.start();
    await f.finish();
    // 新的一手跟注后也恰好是 revision 2，单验行动版本会漏过这次换手。
    const revisionBefore = f.o.hand.revision;
    f.betweenReads(async () => { f.start(); await f.move("call"); });
    await assert.rejects(f.view(f.a, 0), conflict);
    assert.equal(f.o.hand.revision, revisionBefore);
    assert.equal(f.o.rooms.handIndex, 3);
    const current = await f.view(f.a, 0);
    assert.equal(current.room.hand_index, 3);
    assert.equal(current.hand.hand_id, f.o.hand.id);
    assert.deepEqual(current.review_window.reviews.map(r => r.hand_index), [1, 2]);
    await f.finish();
    f.betweenReads(f.start);
    const plain = await f.view(f.a);
    assert.equal(f.o.rooms.handIndex, 4);
    assert.equal(plain.room.hand_index, 4);
    assert.equal(plain.hand.hand_id, f.o.hand.id);
    assert.equal(Object.hasOwn(plain, "review_window"), false);
  });

  test(game + " 普通轮询恰逢开局或结算，只重读公私牌，不重放玩家动作", async t => {
    const f = await table(t, game);
    f.betweenReads(f.start);
    const initial = await f.view(f.b);
    assert.equal(initial.room.hand_index, 1);
    assert.equal(initial.hand.hand_id, f.o.hand.id);
    const revision = initial.hand.revision;
    f.betweenReads(f.finish);
    const closed = await f.view(f.a);
    assert.equal(closed.hand.revision, revision + 1);
    assert.equal(closed.hand.status, "complete");
    assert.equal(closed.last_review.hand_id, initial.hand.hand_id);
    assert.equal(closed.last_review.actions.filter(e=>e.action==="fold").length, 1);
  });

  test(game + " 普通轮询连续两次混版，拒绝本帧，下次按当前手恢复", async t => {
    const f = await table(t, game);
    f.start();
    f.betweenReads(async () => {
      await f.move("call");
      f.betweenReads(f.finish);
    });
    await assert.rejects(f.view(f.a), conflict);
    assert.equal(f.o.hand.status, "complete");
    const closed = await f.view(f.a);
    assert.equal(closed.hand.revision, f.o.hand.revision);
    assert.equal(closed.last_review.hand_id, f.o.hand.id);
  });

  test(game + " 已开下一手仍可追上一手，补发时同手行动版本变化也拒绝，重读拿到新版本", async t => {
    const f = await table(t, game);
    f.start();
    await f.finish();
    f.start();
    const { id, revision } = f.o.hand;
    f.betweenReads(() => f.move("call"));
    await assert.rejects(f.view(f.a, 0), conflict);
    assert.equal(f.o.hand.id, id);
    assert.equal(f.o.hand.revision, revision + 1);
    assert.equal(f.o.hand.status, "active");
    const current = await f.view(f.a, 0);
    assert.equal(current.hand.revision, revision + 1);
    assert.deepEqual(current.review_window.reviews.map(r => r.hand_index), [1]);
    assert.equal(current.review_window.through, 1);
    assert.equal((await f.view(f.a, 1)).review_window, undefined);
  });
}
