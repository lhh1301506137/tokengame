"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { InProcessCoreClient, CoreError } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");

// 模拟两端使用不同时间原点，避免把协调器的时间戳当作权威时钟。
// 真 HTTP 与子进程强退另见 test-support/independent-lease.cjs。
async function open(t, game = "holdem", split = true) {
  let clock = 0;
  const surface = new RoomDirectory({ walletFile: ":memory:", now: () => 700000 + clock });
  const core = new InProcessCoreClient({ surface });
  if (split) core.transport = "http";
  const dispatch = core.dispatch.bind(core);
  const web = new TableWebHost({ core, now: () => clock, sweepIntervalMs: 3_600_000 });
  t.after(async () => {
    core.dispatch = dispatch;
    try { await web.stop(); } finally { surface.wallet.close(); }
  });
  const profile_key = crypto.randomBytes(32).toString("hex");
  const wallet = () => surface.playerProfile("read", { profile_key });
  assert.equal(wallet().balance, 1000);
  let reply;
  await web.postRoomEntry("create", {
    writeHead(status) { assert.equal(status, 200); }, end(bytes) { reply = JSON.parse(bytes); }
  }, { profile_key, entry_key: crypto.randomUUID(), game_id: game, without_ai: true });
  const id = reply.connection_id;
  const session = web.requireSession(reply.session_token);
  const rooms = surface.orchestrator.rooms;
  const seat = rooms.requireSeat(reply.seat_id);
  const events = type => rooms.events.filter(e => e.type === type);
  assert.equal(wallet().balance, 800);
  return { web, core, session, dispatch, wallet, id, seat, rooms, events,
    preview: () => surface.previewInvite(reply.invite_code),
    view: () => web.buildView(session, { connectionId: id }),
    renew: () => web.touchConnection(session, id),
    advance(ms) { clock += ms; } };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 独立权威按最后一个续约截止时刻起算，保留 120 秒后只退款一次", async t => {
    const x = await open(t, game);
    const seat_id = x.seat.seat_id;
    x.advance(11999);
    assert.equal((await x.dispatch("view.seat", { seat_id })).seat.connected, true);
    x.advance(1);
    const status = (await x.dispatch("view.seat", { seat_id })).seat;
    assert.equal(status.connected, false);
    assert.equal(status.retention_remaining_ms, 120000);
    assert.equal(x.events("SEAT_CONNECTION_CLOSED").length, 1);
    x.advance(119999);
    assert.deepEqual(x.rooms.releaseExpiredSeats(), []);
    assert.equal(x.wallet().balance, 800);
    x.advance(1);
    assert.deepEqual(x.rooms.releaseExpiredSeats(), [seat_id]);
    assert.deepEqual(x.rooms.releaseExpiredSeats(), []);
    assert.equal(x.wallet().balance, 1000);
    assert.equal(x.events("SEAT_RELEASED").length, 1);
    assert.equal(x.seat.webLeases.size, 0);
  });
}

test("没有中间扫描，预览按最后一页算占座，不提前退筹或修改连接", async t => {
  const x = await open(t);
  x.advance(1000);
  await x.web.connect(x.session, "second");
  x.advance(3000);
  await x.renew();
  const before = x.rooms.events.length;
  x.advance(131999);
  assert.equal(x.preview().occupied, 1);
  x.advance(1);
  assert.throws(x.preview, { code: "invite_rejected" });
  assert.equal(x.seat.connections.size, 2);
  assert.equal(x.rooms.events.length, before);
  assert.equal(x.wallet().balance, 800);
});

test("同席另有普通直连时，即使网页全过期也不应被邀请预览排除", async t => {
  const x = await open(t);
  const other = { seatId: x.seat.seat_id, connectionId: "plain" };
  x.rooms.markConnected(other);
  x.advance(132000);
  assert.equal(x.preview().occupied, 1);
  x.rooms.releaseExpiredSeats();
  assert.equal(x.seat.connections.size, 1);
  assert.equal(x.seat.retention_expires_at, null);
  x.rooms.markDisconnected(other);
  assert.equal(x.rooms.retentionRemainingMs(x.seat), 120000);
});

test("没有中间扫描，迟到视图也不能在第 132 秒复活已经释放的座位", async t => {
  const x = await open(t);
  x.advance(132000);
  await assert.rejects(x.view(), { code: "seat_released" });
  assert.equal(x.events("SEAT_CONNECTION_OPENED").length, 1);
  assert.equal(x.wallet().balance, 1000);
  assert.equal(x.wallet().table_chips, null);
});

test("视图每三秒最多续一次，无入座事件、无内部代次泄漏，诊断和后台读取不续约", async t => {
  const x = await open(t);
  const calls = [];
  x.core.dispatch = (cmd, p, opts) => {
    if (cmd === "seat.connect") calls.push(p);
    return x.dispatch(cmd, p, opts);
  };
  for (let i = 0; i < 30; i++) {
    await x.renew();
    x.advance(100);
  }
  assert.equal(calls.length, 0);
  const view = await x.view();
  assert.doesNotMatch(JSON.stringify(view), /web_lease|webLeases|renew_only/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].renew_only, true);
  assert.equal(calls[0].web_lease, 1);
  assert.equal(x.events("SEAT_CONNECTION_OPENED").length, 1);
  x.advance(6000);
  await x.web.sweepConnections();
  await x.web.buildView(x.session);
  assert.equal(calls.length, 1);
  x.advance(5999);
  x.rooms.releaseExpiredSeats();
  assert.equal(x.seat.connections.size, 1);
  x.advance(1);
  x.rooms.releaseExpiredSeats();
  assert.equal(x.seat.connections.size, 0);
});

test("同席双页逆序到期，以较晚的截止时刻为准，迟到关闭不延长保留期", async t => {
  const x = await open(t);
  x.advance(1000);
  await x.web.connect(x.session, "second");
  x.advance(3000);
  await x.renew();
  x.advance(15000);
  x.rooms.releaseExpiredSeats();
  const events = x.events("SEAT_CONNECTION_CLOSED");
  assert.deepEqual(events.map(e => [e.payload.connection_id, e.payload.retention_started]),
    [["second", false], [x.id, true]]);
  assert.equal(x.rooms.retentionRemainingMs(x.seat), 117000);
  await x.web.disconnect(x.session, x.id);
  assert.equal(x.rooms.retentionRemainingMs(x.seat), 117000);
});

test("协调器仍在时，超过 12 秒的恢复保留原席、清除准备，不再扣买入", async t => {
  const x = await open(t);
  x.rooms.setReady({ seatId: x.seat.seat_id });
  x.advance(12000);
  assert.throws(() => x.rooms.setReady({ seatId: x.seat.seat_id }), { code: "seat_not_connected" });
  await x.view();
  assert.equal(x.seat.state, "SEATED");
  assert.equal(x.seat.retention_expires_at, null);
  assert.equal(x.seat.connections.size, 1);
  assert.equal(x.events("SEAT_CONNECTION_OPENED").length, 2);
  assert.equal(x.events("SEAT_BOUND").length, 1);
  assert.equal(x.wallet().balance, 800);
  assert.equal(x.seat.webLeases.get(x.id).generation, 2);
});

test("续约请求合并。错误确认不当成功、不重建连接，下次真实轮询可再续约", async t => {
  const x = await open(t);
  const pending = Promise.withResolvers();
  let calls = 0;
  x.core.dispatch = (cmd, p, opts) => {
    if (cmd === "seat.connect" && ++calls === 1) return pending.promise;
    return x.dispatch(cmd, p, opts);
  };
  x.advance(3000);
  const first = x.renew(), second = x.renew();
  assert.equal(calls, 1);
  pending.resolve({ connected: { seat_id: "other", connection_id: x.id, connection_count: 1 } });
  await Promise.all([first, second].map(p => assert.rejects(p, { code: "connection_unconfirmed" })));
  assert.equal(calls, 1);
  await x.renew();
  assert.equal(calls, 2);
  assert.equal(x.events("SEAT_CONNECTION_OPENED").length, 1);
});

for (const replace of [true, false]) {
  test("迟到续约不能" + (replace ? "刷新或关闭同 ID 的新连接" : "把已断开的连接重新打开"), async t => {
    const x = await open(t);
    const pending = Promise.withResolvers();
    x.core.dispatch = async (cmd, p, opts) => {
      if (p.renew_only) await pending.promise;
      return x.dispatch(cmd, p, opts);
    };
    x.advance(3000);
    const late = x.renew();
    await x.web.dispatchDisconnect(x.session, { connection_id: x.id, web_lease: 900 });
    if (replace) await x.web.dispatchConnect(x.session, { connection_id: x.id, web_lease: 900, renew_only: true });
    x.advance(2000);
    pending.resolve();
    await assert.rejects(late, { code: replace ? "connection_superseded" : "seat_not_connected" });
    assert.equal(x.events("SEAT_CONNECTION_OPENED").length, replace ? 2 : 1);
    assert.equal(x.seat.connections.size, Number(replace));
    if (replace) {
      const old = { seatId: x.seat.seat_id, connectionId: x.id, webLease: 1 };
      assert.throws(() => x.rooms.markDisconnected(old), { code: "connection_superseded" });
      assert.throws(() => x.rooms.markConnected(old), { code: "connection_superseded" });
      assert.equal(x.seat.webLeases.get(x.id).generation, 2);
      x.advance(10000);
      x.rooms.releaseExpiredSeats();
      assert.equal(x.seat.connections.size, 0);
    }
  });
}

test("关闭后收到旧的续约成功或过期回执，都不能再触发视图读或重新连接", async t => {
  for (const success of [true, false]) {
    const x = await open(t);
    const pending = Promise.withResolvers();
    x.core.dispatch = (cmd, p, opts) => p.renew_only ? pending.promise : x.dispatch(cmd, p, opts);
    x.advance(3000);
    const late = x.view();
    await x.web.disconnect(x.session, x.id);
    if (success) pending.resolve({ connected: { seat_id: x.seat.seat_id, connection_id: x.id, connection_count: 1 } });
    else pending.reject(new CoreError("seat_not_connected", 409));
    await assert.rejects(late, { code: success ? "connection_superseded" : "seat_not_connected" });
    assert.equal(x.seat.connections.size, 0);
    assert.equal(x.events("SEAT_CONNECTION_OPENED").length, 1);
  }
});

test("未使用钱包的网页访客只核验原凭据、没有建立连接时，不能把座位变成永久占用", t => {
  let clock = 0;
  const surface = new RoomDirectory({ walletFile: ":memory:", now: () => clock });
  t.after(() => surface.wallet.close());
  const created = surface.dispatch("room.create", {
    player_id: "guest", initial_connection_required: true, table_rules_version: "table-rules-v1",
  });
  const rooms = surface.orchestrator.rooms, seatId = created.seat.seat_id;
  rooms.markConnected({ seatId, connectionId: "A", webLease: 1 });
  clock = 131999;
  const seat = rooms.recoverSeat({ seatId, recoveryCredential: created.recovery_credential });
  assert.equal(seat.retention_remaining_ms, 1);
  clock++;
  assert.deepEqual(rooms.releaseExpiredSeats(), [seatId]);
});

test("同进程网页不可自行选择权威租约。传统直连不被独立核心的时限误踢", async t => {
  const x = await open(t, "holdem", false);
  await x.web.dispatchConnect(x.session, { connection_id: "plain", web_lease: 24, renew_only: true });
  assert.equal(x.seat.webLeases.size, 0);
  const input = { seatId: x.seat.seat_id, connectionId: "plain" };
  for (const webLease of [0, -1, 1.5, "3", null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => x.rooms.markConnected({ ...input, webLease }), { code: "invalid_field" });
  }
  assert.throws(() => x.rooms.markConnected({ ...input, renewOnly: true, webLease: 1 }), { code: "seat_not_connected" });
  x.advance(132001);
  x.rooms.releaseExpiredSeats();
  assert.equal(x.seat.connections.size, 2);
  assert.equal(x.wallet().balance, 800);
});
