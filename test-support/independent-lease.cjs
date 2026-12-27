"use strict";

// Run directly with Node. Only the disposable Web coordinator exits without stop().
// The command server and the other Web coordinator keep serving over loopback.
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { HttpCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");

const key = () => randomBytes(32).toString("hex");
const local = origin => assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const CRASH = 75;
const TTL = 12_000;
const HOLD = 120_000;
const STAGGER = 4_000;

function web(origin, token, now) {
  local(origin);
  return new TableWebHost({ core: new HttpCoreClient({ origin, token }), now });
}

function childMain() {
  if (!process.send) process.exit(2);
  let code = 2;
  // On Windows Node 24, exiting in the IPC callback can hit UV_HANDLE_CLOSING.
  // Drain pending I/O first. No Web shutdown or seat action runs in this delay,
  // and authority time stays frozen until the parent observes process exit.
  process.once("disconnect", () => setTimeout(() => process.exit(code), 250));
  setTimeout(() => process.exit(2), 15_000).unref();
  process.once("message", async ({ origin, token }) => {
    try {
      const host = web(origin, token);
      const address = await host.start();
      process.once("message", action => {
        code = action === "crash" ? CRASH : 2;
        process.disconnect();
      });
      process.send(address);
    } catch {
      process.exit(2);
    }
  });
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("fixture_timeout")), 6000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function disposable(origin, token) {
  // No shell, external process IDs, inherited host settings or files of credentials.
  const child = fork(__filename, ["--web-child"], {
    windowsHide: true, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
  });
  const done = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.once("message", resolve);
    child.once("close", () => reject(new Error("early_exit")));
    child.send({ origin, token });
  });
  return {
    address: () => bounded(ready),
    async crash(report) {
      child.send("crash");
      const exit = await bounded(done);
      report.child_exit = exit.code;
      assert.deepEqual(exit, { code: CRASH, signal: null });
    },
    async close() {
      if (child.connected) child.disconnect();
      await bounded(done);
    },
  };
}

async function post(origin, route, body) {
  local(origin);
  const reply = await fetch(origin + "/api/" + route, {
    method: "POST", headers: { "content-type": "application/json" },
    redirect: "error", signal: AbortSignal.timeout(4000), body: JSON.stringify(body),
  });
  assert.equal(reply.status, 200);
  const data = await reply.json();
  assert.equal(data.ok, true);
  return data;
}

const act = (origin, auth, command, params = {}) => post(origin, "action", { ...auth, command, params });
async function wallet(origin, profile_key, seated) {
  const { player } = await post(origin, "player/read", { profile_key });
  assert.equal(player.balance, seated ? 800 : 1000);
  assert.equal(player.table_chips, seated ? 200 : null);
  return player.balance + (player.table_chips ?? 0);
}

async function enter(origin, profile_key, table, create = false) {
  await wallet(origin, profile_key, false);
  const row = await post(origin, create ? "room/create" : "room/join", {
    profile_key, entry_key: randomUUID(), without_ai: true,
    ...(create ? { game_id: table.game, max_seats: 2 } : { invite_code: table.invite }),
  });
  if (create) {
    table.id = row.room_id;
    table.invite = row.invite_code;
  }
  assert.equal(row.room_id, table.id);
  assert.equal(row.game_id, table.game);
  const auth = { session_token: row.session_token, connection_id: row.connection_id };
  await act(origin, auth, "room.confirm_public_scope", { acknowledged: true });
  await wallet(origin, profile_key, true);
  return { auth, seat: row.seat_id };
}

function events(t, type, seat = t.oldSeat) {
  return t.rooms.events.filter(e => e.type === type && e.payload.seat_id === seat);
}

function inspectAuthority(t, at) {
  const until = t.enteredAt + TTL;
  const expired = at >= until;
  const released = at >= until + HOLD;
  // Inspect the driver's result before a view or wallet read has a chance to advance it.
  const old = t.rooms.seatState(t.oldSeat);
  assert.equal(old.connected, !expired);
  assert.equal(old.state, released ? "RELEASED" : expired ? "DISCONNECTED" : "SEATED");
  assert.equal(old.credential_revoked, released);
  const remaining = expired && !released ? until + HOLD - at : null;
  assert.equal(old.retention_remaining_ms, remaining);
  const closed = events(t, "SEAT_CONNECTION_CLOSED");
  assert.equal(closed.length, Number(expired));
  if (expired) {
    assert.equal(closed[0].payload.retention_started, true);
    assert.equal(closed[0].payload.retention_expires_at, until + HOLD);
  }
  const refunds = events(t, "SEAT_RELEASED");
  assert.equal(refunds.length, Number(released));
  if (released) {
    assert.equal(refunds[0].payload.reason, "recovery_window_expired");
    assert.equal(refunds[0].payload.returned_stack, 200);
  }
  assert.equal(t.rooms.seatState(t.owner.seat).connected, true);
  // A transient expiration followed by immediate reconnection is still a failure.
  assert.equal(events(t, "SEAT_CONNECTION_OPENED", t.owner.seat).length, 1);
  assert.equal(events(t, "SEAT_CONNECTION_CLOSED", t.owner.seat).length, 0);
  assert.equal(events(t, "SEAT_RELEASED", t.owner.seat).length, 0);
  return { expired, released, remaining };
}

async function inspectView(origin, t, { expired, released, remaining }) {
  const { view } = await post(origin, "view", t.owner.auth);
  assert.equal(view.room.room_id, t.id);
  assert.equal(view.room.game_id, t.game);
  assert.equal(view.seats.length, released ? 1 : 2);
  assert.ok(view.seats.some(s => s.seat_id === t.owner.seat && s.connected));
  if (!released) {
    const guest = view.seats.find(s => s.seat_id === t.oldSeat);
    assert.equal(guest.connected, !expired);
    assert.equal(guest.retention_remaining_ms, remaining);
  }
}

async function run(report) {
  let at = 1_000_000;
  const now = () => at;
  const token = key();
  const authority = createCommandServer({ internalToken: token, now, walletFile: ":memory:", dueWork: false });
  let live, child;
  try {
    report.phase = "start";
    const core = await authority.start();
    live = web(core, token, now);
    const origin = await live.start();
    child = disposable(core, token);
    const other = await child.address();
    local(other);
    assert.notEqual(other, origin);
    const tables = ["holdem", "zhajinhua"].map(game => ({ game, hostKey: key(), guestKey: key() }));
    report.phase = "entry";
    for (const [i, t] of tables.entries()) {
      if (i) at += STAGGER;
      t.enteredAt = at;
      t.owner = await enter(origin, t.hostKey, t, true);
      // Keep only the seat ID. No takeover of the crashed Web's sessions or recovery handles.
      t.oldSeat = (await enter(other, t.guestKey, t)).seat;
      t.rooms = authority.surface.rooms.get(t.id).orchestrator.rooms;
    }
    assert.equal(authority.surface.rooms.size, 2);
    assert.notEqual(tables[0].id, tables[1].id);
    report.phase = "abrupt_exit";
    await child.crash(report);
    async function checkpoint() {
      authority.dueWork.tick();
      const states = tables.map(t => inspectAuthority(t, at));
      for (const [i, t] of tables.entries()) await inspectView(origin, t, states[i]);
    }
    await checkpoint();
    for (const boundary of [TTL, TTL + HOLD]) {
      for (const t of tables) {
        report.phase = (boundary === TTL ? "disconnect_" : "release_") + t.game;
        const deadline = t.enteredAt + boundary;
        for (const target of [deadline - 1, deadline]) {
          while (at < target) {
            at = Math.min(target, at + 4000);
            await checkpoint();
          }
          for (const room of tables) {
            const owner = await wallet(origin, room.hostKey, true);
            const guest = await wallet(origin, room.guestKey, at < room.enteredAt + TTL + HOLD);
            assert.equal(owner + guest, 2000);
          }
        }
      }
    }
    await checkpoint();
    report.phase = "fresh_entry";
    for (const t of tables) {
      const fresh = await enter(origin, t.guestKey, t);
      assert.notEqual(fresh.seat, t.oldSeat);
      for (const { auth } of [fresh, t.owner]) {
        const { view } = await post(origin, "view", auth);
        assert.equal(view.room.room_id, t.id);
        assert.deepEqual(new Set(view.seats.filter(s => s.connected).map(s => s.seat_id)),
          new Set([fresh.seat, t.owner.seat]));
      }
      await act(origin, fresh.auth, "seat.leave");
      await act(origin, t.owner.auth, "seat.leave");
      authority.dueWork.tick();
      const total = await wallet(origin, t.hostKey, false) + await wallet(origin, t.guestKey, false);
      assert.equal(total, 2000);
      assert.equal(events(t, "SEAT_RELEASED").length, 1);
      report[t.game] = { offline_ms: TTL, held_ms: HOLD, owner_drops: 0, refunds: 1, new_seat: true, chips: total };
    }
    assert.equal(authority.surface.rooms.size, 0);
    report.ticks = authority.dueWork.ticks;
    report.phase = "cleanup";
  } finally {
    try {
      await child?.close();
    } finally {
      try {
        await live?.stop();
      } finally {
        await authority.stop();
      }
    }
    assert.equal(authority.server.listening, false);
    assert.ok(!live?.server.listening);
    report.closed = true;
  }
}

// 另一条路径不平移时钟、不调用 tick、不发送后续请求。所有网页都已消失时，
// 必须由默认调度器自行把最后一席和整间空房收回。
async function runWallTime(report) {
  const token = key();
  const authority = createCommandServer({ internalToken: token, walletFile: ":memory:" });
  let child;
  try {
    report.phase = "start";
    const core = await authority.start();
    child = disposable(core, token);
    const table = { game: "holdem" }, owner = key();
    const row = await enter(await child.address(), owner, table, true);
    const rooms = authority.surface.orchestrator.rooms;
    const forSeat = type => rooms.events.filter(e => e.type === type && e.payload.seat_id === row.seat);
    const opened = forSeat("SEAT_CONNECTION_OPENED")[0].at;
    assert.ok(authority.dueWork.running);
    report.phase = "abrupt_exit";
    await child.crash(report);
    report.phase = "waiting_for_driver";
    const limit = performance.now() + TTL + HOLD + 8000;
    while (authority.surface.rooms.size && performance.now() < limit) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const closed = forSeat("SEAT_CONNECTION_CLOSED");
    const released = forSeat("SEAT_RELEASED");
    assert.equal(closed.length, 1);
    assert.equal(released.length, 1);
    assert.equal(authority.surface.rooms.size, 0);
    assert.equal(authority.surface.invites.size, 0);
    assert.equal(released[0].payload.returned_stack, 200);
    assert.equal(released[0].payload.reason, "recovery_window_expired");
    assert.equal(closed[0].payload.retention_started, true);
    report.offline_ms = closed[0].at - opened;
    report.release_ms = released[0].at - opened;
    report.retention_deadline_ms = closed[0].payload.retention_expires_at - opened;
    assert.ok(Math.abs(report.retention_deadline_ms - TTL - HOLD) < 100);
    assert.ok(report.offline_ms >= report.retention_deadline_ms - HOLD);
    assert.ok(report.release_ms >= report.retention_deadline_ms);
    report.ticks = authority.dueWork.ticks;
    report.balance = authority.surface.playerProfile("read", { profile_key: owner }).balance;
    assert.equal(report.balance, 1000);
    report.refunds = released.length;
    report.retired = true;
  } finally {
    try { await child?.close(); } finally { await authority.stop(); }
    assert.ok(!authority.server.listening && !authority.dueWork.running);
    report.closed = true;
  }
}

if (require.main === module) {
  if (process.argv[2] === "--web-child") childMain();
  else {
    const start = performance.now();
    const report = { result: "fail", wallet: ":memory:", real_model_calls: 0 };
    const scenario = process.argv[2] === "--real-time" ? runWallTime : run;
    report.clock = scenario === runWallTime ? "wall" : "controlled";
    scenario(report).then(() => {
      report.phase = "done";
      report.result = "pass";
    }, error => {
      // Never emit raw assertion values, HTTP payloads or tokens.
      report.line = Number(error.stack?.match(/independent-lease\.cjs:(\d+)/)?.[1]) || null;
      process.exitCode = 1;
    }).finally(() => {
      report.wall_ms = Math.round(performance.now() - start);
      console.log(JSON.stringify(report));
    });
  }
}
