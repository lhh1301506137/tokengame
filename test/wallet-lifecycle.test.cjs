"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");

// 不监听端口。只用合成档案，牌桌按实际买入开手，再把指定输赢交给权威结算。
function setup(t, walletFile = ":memory:") {
  let at = 1000;
  const now = () => at;
  const surface = new RoomDirectory({ now, walletFile });
  const web = new TableWebHost({ core: new InProcessCoreClient({ surface }), now });
  async function close() {
    await web.stop();
    surface.wallet.close();
  }
  t?.after(close);
  const profile = ({ profile_key }) => surface.playerProfile("read", { profile_key });
  function player() {
    const input = { profile_key: randomBytes(32).toString("hex"), entry_key: randomUUID(), without_ai: true };
    profile(input);
    return input;
  }
  async function call(route, body) {
    let reply;
    const response = { writeHead(status) { assert.equal(status, 200); }, end(bytes) { reply = JSON.parse(bytes); } };
    if (route === "action") await web.postAction(response, body);
    else await web.postRoomEntry(route, response, body);
    assert.equal(reply.ok, true);
    return reply;
  }
  const action = ({ session_token }, command, params) => call("action", { session_token, command, params });
  function funds(input) {
    const { balance, table_chips } = profile(input);
    return [balance, table_chips];
  }
  return { surface, web, close, call, player, funds, action, advance(ms) { at += ms; } };
}

async function seated(t) {
  const x = setup(t), a = x.player(), b = x.player();
  const A = await x.call("create", a);
  b.invite_code = A.invite_code;
  const B = await x.call("join", b);
  const rooms = x.surface.orchestrator.rooms;
  function start(...seats) {
    for (const seat of seats) rooms.setReady({ seatId: seat.seat_id });
    rooms.evaluateStart();
    x.advance(5000);
    rooms.startHand();
  }
  function finish(...pairs) {
    rooms.settleStacks({ handIndex: rooms.handIndex,
      stacks: pairs.map(([seat, stack]) => ({ seatId: seat.seat_id, stack })) });
    rooms.handSettled();
  }
  const refill = expected_hand_index => x.action(A, "seat.refill_test_chips", { expected_hand_index });
  return { ...x, a, b, A, B, rooms, start, finish, refill };
}

test("网页离桌保留本席确认版本，跨手拒绝不会误弃牌或提前退款", async t => {
  const { a, A, B, rooms, funds, start, finish, action } = await seated(t);
  const me = () => rooms.seatState(A.seat_id);
  const leave = version => action(A, "seat.leave", { expected_participation: version });
  start(A, B);
  finish([A, 201], [B, 199]);
  const reviewed = me().participation_version;
  start(A, B);
  const current = me();
  await assert.rejects(leave(reviewed), { code: "seat_participation_changed" });
  assert.deepEqual(me(), current);
  assert.deepEqual(funds(a), [800, 201]);
  finish([A, 198], [B, 202]);
  const accepted = await leave(me().participation_version);
  assert.deepEqual(accepted.result.cash_out, { state: "returned", amount: 198 });
  assert.deepEqual(funds(a), [998, null]);
});

test("再次输光后，旧补筹请求不能跨手扣款，旁观了一手仍可按最新手号补筹", async t => {
  const { a, A, B, rooms, funds, start, finish, refill, action, call, player } = await seated(t);
  start(A, B);
  finish([A, 0], [B, 400]);
  for (const hand of [undefined, null, "1", 0, 2]) {
    await assert.rejects(refill(hand), { code: "test_chip_refill_stale" });
  }
  assert.deepEqual(funds(a), [800, 0]);
  assert.equal((await refill(1)).result.refilled.state, "SIT_OUT");
  await assert.rejects(refill(1), { code: "test_chip_refill_not_available" });
  start(A, B);
  finish([A, 0], [B, 600]);
  await assert.rejects(refill(1), { code: "test_chip_refill_stale" });
  assert.deepEqual(funds(a), [600, 0]);
  const C = await call("join", { ...player(), invite_code: A.invite_code });
  start(B, C);
  await assert.rejects(refill(2), { code: "test_chip_refill_during_hand" });
  finish([B, 601], [C, 199]);
  await assert.rejects(refill(2), { code: "test_chip_refill_stale" });
  await refill(3);
  assert.equal(rooms.events.filter(event => event.type === "SEAT_TEST_CHIPS_REFILLED").length, 2);
  assert.deepEqual(funds(a), [400, 200]);
  assert.deepEqual((await action(A, "seat.leave")).result.cash_out, { state: "returned", amount: 200 });
  assert.deepEqual(funds(a), [600, null]);
});

test("凭据恢复未连上时仍限时释放，原钱包只收一次应退筹码", async t => {
  const { surface, player, advance, funds } = setup(t);
  const a = player(), receipt = surface.dispatch("room.create", a);
  const auth = { seat_id: receipt.seat.seat_id, recovery_credential: receipt.recovery_credential };
  const rooms = surface.orchestrator.rooms;
  surface.dispatch("seat.connect", { ...auth, connection_id: "old" });
  surface.dispatch("seat.disconnect", { ...auth, connection_id: "old" });
  advance(119999);
  assert.equal(surface.dispatch("seat.recover", auth).retention_remaining_ms, 1);
  advance(1);
  assert.deepEqual(rooms.releaseExpiredSeats(), [auth.seat_id]);
  assert.deepEqual(rooms.releaseExpiredSeats(), []);
  assert.deepEqual(funds(a), [1000, null]);
  assert.throws(() => surface.dispatch("seat.leave", auth), { code: "seat_credential_revoked" });
  assert.deepEqual(funds(a), [1000, null]);
});

test("钱包席掉线不能代补，重连后继续补筹和开手，输光离桌有明确的零额回执", async t => {
  const { a, A, B, rooms, start, finish, refill, action, funds } = await seated(t);
  start(A, B);
  finish([A, 0], [B, 400]);
  await action(A, "seat.disconnect", { connection_id: A.connection_id });
  assert.equal(rooms.seatState(A.seat_id).test_chip_refill_available, false);
  await assert.rejects(refill(1), { code: "seat_not_connected" });
  await action(A, "seat.connect", { connection_id: "again" });
  await refill(1);
  start(A, B);
  finish([A, 0], [B, 600]);
  assert.deepEqual((await action(A, "seat.leave")).result, { fenced: true, cash_out: { state: "returned", amount: 0 } });
  assert.deepEqual(funds(a), [600, null]);
});

test("手内重复离桌只显示待结算，按最终筹码各退一次，公共席位不带钱包回执", async t => {
  const { a, A, b, B, rooms, start, finish, action, funds } = await seated(t);
  start(A, B);
  rooms.markAllIn({ seatId: A.seat_id });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await action(A, "seat.leave")).result, { fenced: true, cash_out: { state: "pending" } });
    assert.deepEqual(funds(a), [800, 200]);
  }
  assert.equal(rooms.events.filter(e => e.type === "SEAT_PRIVACY_FENCED").length, 1);
  finish([A, 350], [B, 50]);
  assert.deepEqual(funds(a), [1150, null]);
  await assert.rejects(action(A, "seat.leave"), { code: "seat_credential_revoked" });
  assert.deepEqual((await action(B, "seat.leave")).result.cash_out, { state: "returned", amount: 50 });
  assert.deepEqual(funds(b), [850, null]);
  assert.equal(JSON.stringify(rooms.roomState()).includes("cash_out"), false);
  assert.deepEqual(rooms.events.filter(e => e.type === "SEAT_RELEASED").map(e => e.payload.returned_stack), [350, 50]);
});

test("连续五手输光后离桌领取一次测试筹码，重入原桌可继续，前席请求不能动新席", async t => {
  const { a, A, B, start, finish, refill, action, funds, surface, call } = await seated(t);
  const auth = { profile_key: a.profile_key };
  for (let hand = 1; hand <= 5; hand++) {
    start(A, B);
    finish([A, 0], [B, 200 + hand * 200]);
    assert.deepEqual(funds(a), [1000 - hand * 200, 0]);
    if (hand < 5) await refill(hand);
  }
  await assert.rejects(refill(5), { code: "wallet_insufficient" });
  assert.deepEqual(funds(a), [0, 0]);
  assert.equal(surface.playerProfile("read", auth).relief, null);
  assert.deepEqual((await action(A, "seat.leave")).result.cash_out, { state: "returned", amount: 0 });
  const offer = surface.playerProfile("read", auth).relief;
  const claim = () => surface.playerProfile("relief", { ...auth, offer_id: offer.offer_id });
  assert.equal(claim().balance, 200);
  const next = await call("join", { ...a, invite_code: A.invite_code, entry_key: randomUUID() });
  assert.notEqual(A.seat_id, next.seat_id);
  await assert.rejects(refill(5), { code: "seat_credential_revoked" });
  await assert.rejects(action(A, "seat.leave"), { code: "seat_credential_revoked" });
  assert.throws(claim, { code: "wallet_relief_unavailable" });
  assert.deepEqual(funds(a), [0, 200]);
  start(next, B);
  finish([next, 230], [B, 1170]);
  assert.deepEqual((await action(next, "seat.leave")).result.cash_out, { state: "returned", amount: 230 });
  assert.deepEqual(funds(a), [230, null]);
});

test("退桌时钱包与座位不符则拒绝假回执，核对后仍可从原席退回", async t => {
  const { a, A, rooms, action, funds } = await seated(t);
  const seat = rooms.requireSeat(A.seat_id);
  seat.stack++;
  await assert.rejects(action(A, "seat.leave"), { code: "settlement_invalid" });
  assert.deepEqual(funds(a), [800, 200]);
  assert.equal(rooms.events.some(e => e.type === "SEAT_RELEASED"), false);
  seat.stack--;
  assert.deepEqual((await action(A, "seat.leave")).result.cash_out, { state: "returned", amount: 200 });
  assert.deepEqual(funds(a), [1000, null]);
});

test("离桌前同键只重放原凭据，离桌后和清理后旧键不能再买入，换键可回原桌", async t => {
  const { a, b, A, B, web, action, funds, call, rooms } = await seated(t);
  assert.deepEqual(await call("create", a), A);
  assert.deepEqual(await call("join", b), B);
  await action(B, "seat.leave");
  await assert.rejects(call("join", b), { code: "entry_key_expired" });
  await web.sweepConnections();
  assert.equal(web.entryKeys.has(b.entry_key), false);
  await assert.rejects(call("join", b), { code: "entry_key_expired" });
  assert.deepEqual(funds(b), [1000, null]);
  const next = await call("join", { ...b, entry_key: randomUUID() });
  assert.notEqual(next.seat_id, B.seat_id);
  assert.deepEqual(funds(b), [800, 200]);
  await action(A, "seat.leave");
  await web.sweepConnections();
  await assert.rejects(call("create", a), { code: "entry_key_expired" });
  assert.deepEqual(funds(a), [1000, null]);
  for (const key of [a.entry_key, b.entry_key, a.profile_key, b.profile_key, "entry_digest"]) {
    assert.equal(JSON.stringify(rooms.events).includes(key), false);
  }
});

test("钱包重启返还保留栈后仍拒绝旧买入，旧无键入口保持兼容，失败买入不消费摘要", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "tg-buyin-"));
  const file = path.join(folder, "wallet.sqlite");
  try {
    const before = setup(null, file);
    const a = before.player();
    try {
      const wallet = before.surface.wallet, id = before.surface.playerProfile("read", { profile_key: a.profile_key }).id;
      const digest = "a".repeat(64);
      assert.throws(() => wallet.buyIn(id, "test", "tmp", 1100, digest), { code: "wallet_insufficient" });
      wallet.buyIn(id, "test", "tmp", 200, digest);
      assert.equal(wallet.cashOut("tmp"), 200);
      await before.call("create", a);
      assert.deepEqual(before.funds(a), [800, 200]);
      const stored = wallet.db.prepare("SELECT * FROM wallet_buy_ins").all();
      assert.equal(stored.length, 2);
      assert.equal(JSON.stringify(stored).includes(a.entry_key), false);
      assert.equal(JSON.stringify(stored).includes(a.profile_key), false);
    } finally { await before.close(); }
    const after = setup(null, file);
    try {
      assert.deepEqual(after.funds(a), [1000, null]);
      await assert.rejects(after.call("create", a), { code: "entry_key_expired" });
      assert.deepEqual(after.funds(a), [1000, null]);
      await after.call("create", { profile_key: a.profile_key });
      assert.deepEqual(after.funds(a), [800, 200]);
    } finally { await after.close(); }
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(folder);
  }
});
