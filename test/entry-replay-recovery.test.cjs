"use strict";

// 两端只在内存中交互。权威留存，模拟协调器单独关闭和两个扫描周期之间的请求。
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { InProcessCoreClient, CoreError } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");

function fixture(t) {
  let clock = 1000;
  const now = () => clock;
  const surface = new RoomDirectory({ walletFile: ":memory:", now });
  const core = new InProcessCoreClient({ surface });
  const dispatch = core.dispatch.bind(core);
  const web = new TableWebHost({ core, now, sweepIntervalMs: 3_600_000 });
  t.after(async () => {
    core.dispatch = dispatch;
    try { await web.stop(); } finally { surface.wallet.close(); }
  });
  const profile = ({ profile_key }) => surface.playerProfile("read", { profile_key });
  function player(invite_code) {
    const input = { profile_key: crypto.randomBytes(32).toString("hex"), entry_key: crypto.randomUUID(), without_ai: true };
    if (invite_code) input.invite_code = invite_code;
    profile(input);
    return input;
  }
  async function submit(body, receipt = false) {
    let result;
    const response = { writeHead(s) { assert.equal(s, 200); }, end(bytes) { result = JSON.parse(bytes); } };
    if (receipt) {
      await web.postEntryReceipt(response, { profile_key: body.profile_key,
        receipt_ref: crypto.createHash("sha256").update(body.entry_key).digest("hex") });
    } else await web.postRoomEntry(body.invite_code ? "join" : "create", response, body);
    return result;
  }
  const rooms = surface.orchestrator.rooms;
  const seat = answer => rooms.requireSeat(answer.seat_id);
  const session = answer => web.requireSession(answer.session_token);
  return { player, profile, submit, core, dispatch, web, rooms, seat, session, advance(ms) { clock += ms; } };
}

for (const join of [false, true]) {
  test((join ? "加入" : "建房") + "重放不续租，权威释放后即使协调器尚未清理也不能回放", async t => {
    const x = fixture(t);
    const input = x.player(join ? (await x.submit(x.player())).invite_code : undefined);
    const original = await x.submit(input);
    await x.web.disconnect(x.session(original), original.connection_id);
    x.advance(119999);
    assert.deepEqual(await x.submit(input), original);
    assert.equal(x.seat(original).connections.size, 0);
    x.advance(1);
    assert.deepEqual(x.rooms.releaseExpiredSeats(), [original.seat_id]);
    assert.ok(x.web.entryKeys.has(input.entry_key));
    await assert.rejects(x.submit(input), { code: "entry_key_expired" });
    assert.equal(x.profile(input).balance, 1000);
    assert.equal(x.profile(input).table_chips, null);
  });
}

test("查回执不复活已释放的席位，核验期间确认公开范围也不能交付短时回执", async t => {
  const x = fixture(t), input = x.player(), first = await x.submit(input);
  assert.equal((await x.submit(input, true)).session_token, first.session_token);
  x.core.dispatch = async (name, args, options) => {
    const result = await x.dispatch(name, args, options);
    if (name === "view.hand") await x.web.postAction({ writeHead() {}, end() {} }, {
      session_token: first.session_token, command: "room.confirm_public_scope", params: { acknowledged: true },
    });
    return result;
  };
  assert.equal((await x.submit(input, true)).session_token, null);
  x.core.dispatch = x.dispatch;
  const other = x.player(first.invite_code), second = await x.submit(other);
  x.rooms.leaveTable({ seatId: second.seat_id });
  assert.equal((await x.submit(other, true)).session_token, null);
  assert.equal(x.seat(first).connections.size, 1);
});

test("权威读取失败或返回畸形结果不能交付旧凭据，也不应当作重新买入", async t => {
  const x = fixture(t), input = x.player(), first = await x.submit(input);
  for (const receipt of [false, true]) {
    for (const malformed of [false, true]) {
      x.core.dispatch = async name => {
        assert.equal(name, "view.hand");
        if (!malformed) throw new CoreError("core_unreachable", 502);
        return {};
      };
      await assert.rejects(x.submit(input, receipt), { code: malformed ? "connection_unconfirmed" : "core_unreachable" });
    }
  }
  x.core.dispatch = x.dispatch;
  assert.deepEqual(await x.submit(input), first);
  assert.equal(x.profile(input).balance, 800);
  assert.equal(x.rooms.occupiedSeats().length, 1);
});

test("重放核验返回之前已开始离桌，不发出迟到的成功回执", async t => {
  const x = fixture(t), input = x.player(), first = await x.submit(input);
  x.core.dispatch = async (name, args, options) => {
    const result = await x.dispatch(name, args, options);
    if (name === "view.hand") await x.web.postAction({ writeHead() {}, end() {} },
      { session_token: first.session_token, command: "seat.leave" });
    return result;
  };
  await assert.rejects(x.submit(input), { code: "entry_key_expired" });
  assert.equal(x.profile(input).balance, 1000);
});

test("首连缺少有效确认不交付入座成功，换回原键仅补首连", async t => {
  const x = fixture(t), input = x.player();
  x.core.dispatch = async (name, args, options) => {
    const result = await x.dispatch(name, args, options);
    if (name === "seat.connect") result.connected.connection_count = 0;
    return result;
  };
  await assert.rejects(x.submit(input), { code: "connection_unconfirmed" });
  x.core.dispatch = x.dispatch;
  const next = await x.submit(input);
  assert.equal(x.seat(next).connections.size, 1);
  assert.equal(x.profile(input).balance, 800);
  assert.equal(x.rooms.occupiedSeats().length, 1);
});

test("关停时权威拒绝凭据不能当作原连接已断开", async t => {
  const x = fixture(t), first = await x.submit(x.player());
  x.core.dispatch = async () => { throw new CoreError("recovery_credential_rejected", 403); };
  await assert.rejects(x.web.stop(), { code: "recovery_credential_rejected" });
  assert.equal(x.seat(first).connections.size, 1);
  x.core.dispatch = x.dispatch;
  await x.web.stop();
  assert.equal(x.seat(first).connections.size, 0);
});

test("协调器正常关闭断开多窗及确认丢失的连接，独立权威按原保留期退款", async t => {
  const x = fixture(t), input = x.player(), first = await x.submit(input);
  await x.web.connect(x.session(first), "second");
  x.core.dispatch = async (name, args, options) => {
    const result = await x.dispatch(name, args, options);
    if (name === "seat.connect") throw new CoreError("core_unreachable", 502);
    return result;
  };
  await assert.rejects(x.web.connect(x.session(first), "lost"), { code: "core_unreachable" });
  assert.equal(x.seat(first).connections.size, 3);
  await x.web.stop();
  assert.equal(x.seat(first).connections.size, 0);
  assert.equal(x.profile(input).balance, 800);
  x.advance(119999);
  await x.web.stop();
  assert.deepEqual(x.rooms.releaseExpiredSeats(), []);
  x.advance(1);
  assert.deepEqual(x.rooms.releaseExpiredSeats(), [first.seat_id]);
  assert.equal(x.profile(input).balance, 1000);
  assert.deepEqual(x.rooms.releaseExpiredSeats(), []);
});

for (const malformed of [false, true]) {
  test("关闭时某席断开" + (malformed ? "回执错位" : "请求失败") + "明确报错，其他席不受阻", async t => {
    const x = fixture(t), first = await x.submit(x.player()), second = await x.submit(x.player(first.invite_code));
    x.core.dispatch = async (name, args, options) => {
      if (name === "seat.disconnect" && args.seat_id === first.seat_id) {
        if (malformed) return { disconnected: { ...args, connection_id: "wrong", connection_count: 0 } };
        throw new CoreError("core_unreachable", 502);
      }
      return x.dispatch(name, args, options);
    };
    await assert.rejects(x.web.stop(), { code: malformed ? "connection_unconfirmed" : "core_unreachable" });
    assert.equal(x.seat(first).connections.size, 1);
    assert.equal(x.seat(second).connections.size, 0);
    x.core.dispatch = x.dispatch;
    await x.web.stop();
    assert.equal(x.seat(first).connections.size, 0);
  });
}

test("先前已离桌不阻止其他窗口关闭，晚到连接在关闭返回前也已断开", async t => {
  const x = fixture(t), first = await x.submit(x.player()), second = await x.submit(x.player(first.invite_code));
  x.rooms.leaveTable({ seatId: first.seat_id });
  const release = Promise.withResolvers();
  x.core.dispatch = async (name, args, options) => {
    if (name === "seat.connect" && args.connection_id === "late") await release.promise;
    return x.dispatch(name, args, options);
  };
  const opening = x.web.connect(x.session(second), "late");
  const closing = x.web.stop();
  await new Promise(resolve => setImmediate(resolve));
  try {
    await assert.rejects(x.web.connect(x.session(second), "after-stop"), { code: "connection_unconfirmed" });
  } finally {
    release.resolve();
  }
  await Promise.all([opening, closing]);
  assert.equal(x.seat(second).connections.size, 0);
  assert.equal(x.web.sweepTimer, null);
  assert.equal(x.web.driveTimer, null);
});
