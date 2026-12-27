"use strict";

// 实际 HTTP，分离监听与同进程权威两种路径。所有凭据仅本轮生成，报告只输出计数。
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { startBeta } = require("../src/run-beta.cjs");
const { createCommandServer } = require("../src/authority/command-server.cjs");

async function exercise(separate, count = 16) {
  assert.ok(Number.isSafeInteger(count) && count >= 2 && count <= 32 && count % 2 === 0);
  const secret = randomUUID();
  const command = separate && createCommandServer({ internalToken: secret, walletFile: ":memory:" });
  const totals = { transport: separate ? "http" : "in_process", tables: count, players: count * 2,
    actions: 0, replays: 0, messages: 0, resumed: 0, refunds: 0, completed: 0, reads: 0 };
  const started = Date.now();
  let beta;
  async function post(route, body) {
    const response = await fetch(beta.origin + "/api/" + route, { method: "POST", redirect: "error",
      body: JSON.stringify(body), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(12000) });
    const row = await response.json();
    assert.equal(response.status, 200, route + " " + row.code);
    assert.equal(row.ok, true);
    return row;
  }
  const act = (seat, name, params = {}) =>
    post("action", { session_token: seat.session_token, command: name, params }).then(row => row.result);
  const read = async seat => {
    const { view } = await post("view", seat);
    totals.reads++;
    return view;
  };
  const profile = async profile_key => (await post("player/read", { profile_key })).player;
  const auth = ({ session_token, connection_id }) => ({ session_token, connection_id });
  const rooms = Array.from({ length: count }, (_, i) => ({ game_id: i % 2 ? "zhajinhua" : "holdem",
    keys: [0, 1].map(() => randomBytes(32).toString("hex")), marker: "仅本桌可见-" + i }));
  // 任一请求失败也要等其他在途请求退出后再关闭服务。失败的写入不会自动重发。
  async function batch(items, fn) {
    const results = await Promise.allSettled(items.map(fn));
    const failure = results.find(r => r.status === "rejected");
    if (failure) throw failure.reason;
    return results.map(r => r.value);
  }
  try {
    const env = { TOKENGAME_WEB_HOST: "127.0.0.1", TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" };
    if (command) {
      env.TOKENGAME_COMMAND_ORIGIN = await command.start({ host: "127.0.0.1", port: 0 });
      env.TOKENGAME_AUTHORITY_TOKEN = secret;
    }
    beta = await startBeta({ env, walletFile: ":memory:" });
    assert.equal(beta.adapter, null);
    const directory = command ? command.surface : beta.surface;
    await batch(rooms, async room => {
      const [a, b] = room.keys;
      for (const p of await batch(room.keys, profile)) assert.equal(p.balance, 1000);
      const host = await post("room/create", { profile_key: a, game_id: room.game_id, max_seats: 2, without_ai: true });
      const guest = await post("room/join", { profile_key: b, invite_code: host.invite_code, without_ai: true });
      assert.equal(guest.room_id, host.room_id);
      assert.equal(guest.game_id, room.game_id);
      room.id = host.room_id;
      room.seats = [auth(host), auth(guest)];
      await batch(room.seats, seat => act(seat, "room.confirm_public_scope", { acknowledged: true }));
      const resumed = await post("session/resume", room.seats[1]);
      assert.equal(resumed.room_id, room.id);
      room.seats[1].connection_id = resumed.connection_id;
      totals.resumed++;
      await act(room.seats[0], "chat.say", { text: room.marker, idempotency_key: "same-per-room" });
      totals.messages++;
    });
    assert.equal(new Set(rooms.map(r => r.id)).size, count);
    await batch(rooms.flatMap(r => r.seats), seat => act(seat, "seat.ready"));
    const deadline = Date.now() + 12000;
    await batch(rooms, async room => {
      let views;
      do {
        await delay(150);
        views = await batch(room.seats, read);
        if (views.every(v => v.hand?.status === "active")) break;
      } while (Date.now() < deadline);
      for (const v of views) {
        assert.equal(v.room.room_id, room.id);
        assert.equal(v.room.game_id, room.game_id);
        assert.equal(v.hand?.status, "active");
        assert.equal(v.seats.length, 2);
        assert.equal(v.seats.find(s => !s.is_viewer).hole_cards, null);
        const own = v.seats.find(s => s.is_viewer).hole_cards;
        if (room.game_id === "holdem") assert.equal(own.length, 2);
        else assert.equal(own, null);
        assert.deepEqual(v.messages.map(m => m.text).filter(text => text?.startsWith("仅本桌可见-")), [room.marker]);
      }
      assert.equal(views[0].hand.hand_id, views[1].hand.hand_id);
      assert.equal(views.filter(v => v.action_panel.is_actor).length, 1);
      room.views = views;
    });
    assert.equal(new Set(rooms.map(r => r.views[0].hand.hand_id)).size, count);
    await batch(rooms, async room => {
      const index = room.views.findIndex(v => v.action_panel.is_actor);
      const { hand_id, revision } = room.views[index].hand;
      const data = { hand_id, expected_revision: revision, action: "fold", idempotency_key: "same-move" };
      // 并行抵达的相同请求，一个推进牌局，另一个只能取回原结果。
      const results = await batch([0, 1], () => act(room.seats[index], "hand.act", data));
      assert.equal(results.filter(r => r.replay === true).length, 1);
      assert.deepEqual(results[0].result, results[1].result);
      totals.actions++;
      totals.replays++;
      const [a, b] = await batch(room.seats, read);
      for (const v of [a, b]) {
        assert.equal(v.hand.status, "complete");
        assert.equal(v.hand.hand_id, hand_id);
        assert.equal(v.hand.revision, revision + 1);
        assert.ok(v.hand.settlement.total_pot > 0);
      }
      assert.deepEqual(a.hand.settlement, b.hand.settlement);
      totals.completed++;
    });
    await batch(rooms, async room => {
      await batch(room.seats, seat => act(seat, "seat.leave"));
      const balances = await batch(room.keys, profile);
      for (const p of balances) {
        assert.equal(p.table_chips, null);
        assert.equal(p.game_stats[room.game_id].played, 1);
        assert.equal(p.game_stats[room.game_id === "holdem" ? "zhajinhua" : "holdem"]?.played ?? 0, 0);
      }
      const balance = balances[0].balance + balances[1].balance;
      assert.equal(balance, 2000);
      totals.refunds += balance;
    });
    const drain = Date.now() + 3000;
    while (directory.rooms.size && Date.now() < drain) await delay(50);
    for (const map of ["rooms", "invites", "seats", "players"]) assert.equal(directory[map].size, 0, map);
    return { ...totals, remaining_routes: 0, elapsed_ms: Date.now() - started };
  } finally {
    try { await beta?.close(); } finally { if (command) await command.stop(); }
  }
}

if (require.main === module) {
  (async () => {
    for (const separate of [false, true]) console.log(JSON.stringify(await exercise(separate)));
  })().catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { exercise };
