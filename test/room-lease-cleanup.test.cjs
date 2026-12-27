"use strict";

// Exercise the real directory + wallet + web lease code without a socket,
// a live profile, clock sleeps, or an adapter.
const assert = require("node:assert/strict");
const test = require("node:test");
const crypto = require("node:crypto");
const { TableWebHost, CONNECTION_LEASE_MS } = require("../src/host/table-web-host.cjs");
const { InProcessCoreClient, CoreError } = require("../src/host/core-client.cjs");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");

function setup(t) {
  let at = 1_000_000;
  const now = () => at;
  const surface = new RoomDirectory({ walletFile: ":memory:", now });
  const driver = createDueWorkDriver({ orchestrator: surface.orchestrator, roomDirectory: surface });
  const core = new InProcessCoreClient({ surface });
  const web = new TableWebHost({ core, now, sweepIntervalMs: 3_600_000 });
  t.after(async () => {
    await web.stop();
    surface.wallet.close();
  });
  function player() {
    const profile_key = crypto.randomBytes(32).toString("hex");
    surface.playerProfile("read", { profile_key });
    return { profile_key, entry_key: crypto.randomUUID(), without_ai: true };
  }
  async function call(op, body) {
    let reply;
    const response = { writeHead(status) { assert.equal(status, 200); }, end(bytes) { reply = JSON.parse(bytes); } };
    if (op === "create" || op === "join") await web.postRoomEntry(op, response, body);
    else await web[op](response, body);
    return reply;
  }
  function seat(reply) {
    return surface.rooms.get(reply.room_id).orchestrator.rooms.requireSeat(reply.seat_id);
  }
  function balance({ profile_key }, expected) {
    const { balance, table_chips } = surface.playerProfile("read", { profile_key });
    assert.deepEqual({ balance, table_chips }, { balance: expected, table_chips: expected === 1000 ? null : 200 });
  }
  async function receive({ profile_key, entry_key }) {
    const answer = await call("postEntryReceipt", { profile_key,
      receipt_ref: crypto.createHash("sha256").update(entry_key).digest("hex") });
    return answer.session_token;
  }
  const dispatch = core.dispatch.bind(core);
  function once(command, effect) {
    core.dispatch = async (name, args, options) => {
      if (name !== command) return dispatch(name, args, options);
      core.dispatch = dispatch;
      return effect(() => dispatch(name, args, options));
    };
  }
  const lost = () => { throw new CoreError("core_unreachable", 502); };
  async function expire() {
    at += CONNECTION_LEASE_MS + 1;
    await web.sweepConnections();
    at += 120_000;
    driver.tick();
    await web.sweepConnections();
  }
  function empty() {
    assert.equal(surface.rooms.size, 0);
    assert.equal(web.custody.handles().length, 0);
    assert.equal(web.sessions.size, 0);
    assert.equal(web.pendingEntries.size, 0);
    assert.equal(web.entryKeys.size, 0);
  }
  return { core, web, surface, player, call, seat, balance, receive, lost, once, expire, empty,
    tick: driver.tick, advance: (ms = CONNECTION_LEASE_MS + 1) => { at += ms; } };
}

for (const op of ["create","join"]) {
  for (const lostEntry of [true,false]) {
    test("匿名 Web/MCP " + op + (lostEntry ? " 创建座位的应答丢失" : " 首个连接请求未抵达") +
        "，外部参数不能取消初始保留窗", async t => {
      const x = setup(t);
      const params = { player_id:"visitor", initial_connection_required:false };
      const host = op === "join" ? await x.call("create",{player_id:"host"}) : null;
      if (host) params.invite_code = host.invite_code;
      if (lostEntry) {
        x.once("room." + op, async run => { await run(); x.lost(); });
      } else {
        x.once("seat.connect",x.lost);
      }
      await assert.rejects(x.call(op,params),{code:"core_unreachable"});
      const rooms = x.surface.orchestrator.rooms;
      const entrant = rooms.occupiedSeats().find(s => s.player_id === "visitor");
      assert.equal(entrant.connections.size,0);
      assert.equal(entrant.retention_expires_at,1_120_000);
      assert.equal(x.web.sessions.size,Number(!lostEntry) + Number(!!host));
      x.advance(119_999);
      x.tick();
      assert.equal(entrant.state,"SEATED");
      x.advance(1);
      x.tick();
      assert.equal(entrant.state,"RELEASED");
      assert.equal(x.surface.players.has("visitor"),false);
      if (host) {
        assert.equal(x.seat(host).retention_expires_at,null);
        await x.call("postAction",{session_token:host.session_token,command:"seat.leave"});
        x.tick();
      }
      await x.web.sweepConnections();
      x.empty();
    });
  }
}

test("直连内核的匿名建席仍允许延后接入，带钱包的席位不能关闭首连计时", t => {
  const x = setup(t);
  const direct = x.surface.dispatch("room.create",{player_id:"script"});
  const guest = x.surface.dispatch("room.join",{player_id:"guest",invite_code:direct.invite_code});
  const account = x.player();
  const wallet = x.surface.dispatch("room.create",{...account,initial_connection_required:false});
  x.advance(120_001);
  x.tick();
  assert.equal(x.surface.rooms.has(wallet.room.room_id),false);
  x.balance(account,1000);
  for (const entry of [direct, guest]) {
    const auth = {seat_id:entry.seat.seat_id, recovery_credential:entry.recovery_credential};
    assert.equal(x.surface.dispatch("seat.connect",{...auth,connection_id:"manual"}).connected.connection_count,1);
    x.surface.dispatch("seat.leave",auth);
  }
  x.tick();
  x.empty();
});

test("已退休旧桌不会堵住新桌租约扫描，退筹一次且清空全部托管", async t => {
  const x = setup(t);
  const a = x.player(), b = x.player();
  const old = await x.call("create", a);
  await x.call("postAction", {session_token:old.session_token, command:"seat.leave"});
  x.tick();
  assert.equal(x.surface.rooms.size, 0);
  x.balance(a, 1000);
  const fresh = await x.call("create", { ...b, game_id: "zhajinhua" });
  x.balance(b, 800);
  x.advance();
  const sweep = await x.web.sweepConnections();
  assert.deepEqual(sweep.cleaned, [old.seat_id]);
  assert.equal(x.web.entryKeys.has(a.entry_key), false);
  assert.equal(x.web.entryKeys.has(b.entry_key), true);
  assert.equal(x.seat(fresh).connections.size, 0);
  x.advance(119_999);
  x.tick();
  x.balance(b, 800);
  x.advance(1);
  x.tick();
  await x.web.sweepConnections();
  x.empty();
  x.balance(a, 1000);
  x.balance(b, 1000);
  await x.web.sweepConnections();
  x.balance(b, 1000);
});

for (const op of ["create", "join"]) {
  for (const applied of [false,true]) {
    test(op + (applied ? " 首连回执丢失" : " 首连请求未抵达") + "，同键重试只补连接，绝不再买入", async t => {
      const x = setup(t);
      const actor = x.player();
      if (op === "join") actor.invite_code = (await x.call("create", x.player())).invite_code;
      x.once("seat.connect", async run => {
        if (applied) await run();
        x.lost();
      });
      await assert.rejects(x.call(op, actor), { code:"core_unreachable" });
      x.balance(actor, 800);
      const token = await x.receive(actor);
      assert.ok(token);
      const session = x.web.requireSession(token);
      assert.equal(session.connections.size, 0);
      assert.equal(session.connecting.size, 1);
      assert.equal(x.seat(session).connections.size, Number(applied));
      assert.ok(x.web.sweepTimer);
      await assert.rejects(x.call(op, {...actor, without_ai:false}), {code:"entry_key_conflict"});
      const answers = await Promise.all([x.call(op,actor), x.call(op,actor)]);
      assert.deepEqual(answers[0],answers[1]);
      assert.equal(answers[0].session_token, token);
      assert.equal(answers[0].seat_id, session.seat_id);
      assert.equal(x.seat(session).connections.size, 1);
      assert.equal(session.connecting.size, 0);
      assert.equal(x.surface.rooms.size, 1);
      x.balance(actor, 800);
      x.advance(1000);
      const original = [...session.last_seen];
      await x.call(op,actor);
      assert.deepEqual([...session.last_seen],original);
      await x.expire();
      x.balance(actor, 1000);
      x.empty();
    });
  }
}

test("首次建连没有返回且无人重试，也会断开原连接并把钱退还本人", async t => {
  const x = setup(t), a = x.player();
  x.once("seat.connect", async run => { await run(); x.lost(); });
  await assert.rejects(x.call("create", a), {code:"core_unreachable"});
  x.balance(a,800);
  const session = x.web.requireSession(await x.receive(a));
  assert.equal(x.seat(session).retention_expires_at, null);
  await x.expire();
  x.balance(a,1000);
  assert.equal(await x.receive(a), null);
  x.empty();
});

test("另一窗口按收据恢复，清掉首连和重连的未知回执不应误判活跃窗口离线", async t => {
  const x = setup(t), a = x.player();
  x.once("seat.connect", async run => { await run(); x.lost(); });
  await assert.rejects(x.call("create",a), {code:"core_unreachable"});
  const session_token = await x.receive(a);
  const session = x.web.requireSession(session_token);
  x.once("seat.connect", async run => { await run(); x.lost(); });
  await assert.rejects(x.call("postResume",{session_token,connection_id:"old"}), {code:"core_unreachable"});
  const live = await x.call("postResume",{session_token,connection_id:"new"});
  assert.ok(live.invite_code);
  assert.equal(live.connection_count,1);
  assert.equal(x.seat(live).connections.size,3);
  x.advance();
  await x.web.touchConnection(session,"new");
  await x.web.sweepConnections();
  assert.deepEqual([...x.seat(live).connections],["new"]);
  assert.deepEqual([...session.connections],["new"]);
  assert.equal(session.connecting.size,0);
  assert.equal(x.seat(live).retention_expires_at, null);
  x.balance(a,800);
  await x.expire();
  x.balance(a,1000);
  x.empty();
});

for (const reuse of [false,true]) {
  test("迟到首连不会复活已断连接" + (reuse ? "或覆盖同一 ID 的新连接" : "，即使权威在断开之后才处理"), async t => {
    const x = setup(t), a = x.player();
    const envelope = Promise.withResolvers(), resume = Promise.withResolvers();
    x.once("seat.connect", async run => {
      envelope.resolve();
      await resume.promise;
      return run();
    });
    const first = x.call("create",a);
    await envelope.promise;
    const session_token = await x.receive(a);
    const session = x.web.requireSession(session_token);
    const id = session.first_connection_id;
    x.advance();
    await x.web.sweepConnections();
    if (reuse) await x.call("postResume", {session_token,connection_id:id});
    resume.resolve();
    await assert.rejects(first,{code:"connection_superseded"});
    assert.equal(session.connections.has(id),reuse);
    await x.web.sweepConnections();
    assert.equal(x.seat(session).connections.has(id),reuse);
    assert.equal(session.connecting.size,0);
    await x.expire();
    x.balance(a,1000);
    x.empty();
  });
}

test("远端核心超时保留重试语义，过期后迟到且确认丢失的建连仍会清除", async t => {
  const x = setup(t), a = x.player();
  const envelope = Promise.withResolvers(), resume = Promise.withResolvers();
  x.once("seat.connect", async run => {
    envelope.resolve();
    await resume.promise;
    await run();
    throw new CoreError("core_request_cancelled",409);
  });
  const first = x.call("create",a);
  await envelope.promise;
  const session = x.web.requireSession(await x.receive(a));
  x.advance();
  await x.web.sweepConnections();
  resume.resolve();
  await assert.rejects(first,{code:"connection_unconfirmed", status:503});
  assert.equal(x.seat(session).connections.size,1);
  assert.equal(session.connections.size,0);
  await x.web.sweepConnections();
  assert.equal(x.seat(session).connections.size,0);
  assert.equal(await x.receive(a),session.token);
  await x.expire();
  x.balance(a,1000);
  x.empty();
});

test("旧连接的断开回执迟到时，恢复同一窗口仍有正确的连接和租约", async t => {
  const x = setup(t), a = x.player();
  const reply = await x.call("create",a);
  const session = x.web.requireSession(reply.session_token);
  const sent = Promise.withResolvers(), resume = Promise.withResolvers();
  x.once("seat.disconnect", async run => {
    const done = await run();
    sent.resolve();
    await resume.promise;
    return done;
  });
  x.advance();
  const sweep = x.web.sweepConnections();
  await sent.promise;
  const live = x.web.touchConnection(session,reply.connection_id);
  resume.resolve();
  await Promise.all([sweep, live]);
  assert.equal(session.closing.size,0);
  assert.equal(session.connections.size,1);
  assert.equal(x.seat(reply).connections.size,1);
  await x.expire();
  x.balance(a,1000);
  x.empty();
});

test("老动作入口同样跟踪连接租约，拒绝自报席位和畸形连接 ID", async t => {
  const x = setup(t), a = x.player();
  const reply = await x.call("create",a);
  const session = x.web.requireSession(reply.session_token);
  const act = (command,params) => x.call("postAction", {command,params,session_token:reply.session_token});
  await assert.rejects(act("seat.connect",{seat_id:"forged",connection_id:"fake"}), {code:"seat_id_not_model_supplied"});
  await assert.rejects(act("seat.connect",{connection_id:"  "}), {code:"missing_connectionId"});
  await assert.rejects(act("seat.disconnect",{connection_id:"x".repeat(129)}), {code:"connectionId_too_long"});
  assert.equal(session.connecting.size,0);
  assert.equal((await act("seat.connect",{connection_id:"extra"})).result.connected.connection_count,2);
  assert.equal(session.connections.size,2);
  assert.equal((await act("seat.disconnect",{connection_id:reply.connection_id})).result.disconnected.connection_count,1);
  assert.deepEqual([...session.connections],["extra"]);
  await x.expire();
  x.balance(a,1000);
  x.empty();
});

test("一个房间断开响应丢失会报错，其他房间仍能回收，同一窗口可以真实重连", async t => {
  const x = setup(t), a = x.player(), b = x.player();
  const first = await x.call("create",a);
  const second = await x.call("create",b);
  x.once("seat.disconnect",async run => { await run(); x.lost(); });
  x.advance();
  await assert.rejects(x.web.sweepConnections(), {code:"core_unreachable"});
  assert.equal(x.seat(second).connections.size,0);
  const session = x.web.requireSession(first.session_token);
  assert.equal(session.connections.size,0);
  assert.equal(session.connecting.size,1);
  await x.web.touchConnection(session,first.connection_id);
  assert.equal(x.seat(first).connections.size,1);
  assert.equal(session.connections.size,1);
  await x.expire();
  x.balance(a,1000);
  x.balance(b,1000);
  x.empty();
});

test("同桌清理遇到单席读取失败时，后续已退席的会话照常清理，但本轮仍须报告失败", async t => {
  const x = setup(t), a = x.player(), b = x.player();
  const first = await x.call("create",a);
  const second = await x.call("join",{ ...b,invite_code:first.invite_code });
  await x.call("postAction",{session_token:second.session_token,command:"seat.leave"});
  x.once("view.hand",x.lost);
  await assert.rejects(x.web.sweepConnections(), {code:"core_unreachable"});
  assert.equal(x.web.entryKeys.has(a.entry_key),true);
  assert.equal(x.web.entryKeys.has(b.entry_key),false);
  x.balance(a,800);
  x.balance(b,1000);
  await x.expire();
  x.balance(a,1000);
  x.empty();
});
