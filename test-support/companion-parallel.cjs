"use strict";

// Explicit local-only acceptance. No browser, persisted wallet or host process.
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { startBeta } = require("../src/run-beta.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");

async function main(report) {
  const beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" },
    walletFile: ":memory:" });
  const tables = ["holdem", "zhajinhua"].map(game => ({
    game, marker: game === "holdem" ? "德扑同桌提问" : "金花同桌提问",
    seats: ["A", "B"].map(name => ({ name, key: randomBytes(32).toString("hex"),
      speech: (game === "holdem" ? "德扑搭档 " : "金花搭档 ") + name, calls: 0 })),
  }));
  const seats = tables.flatMap(t => t.seats);
  const secrets = [];
  const privateFree = data => {
    const serialized = JSON.stringify(data);
    assert.ok(secrets.length >= 22 && secrets.every(s => typeof s === "string" && s.length && !serialized.includes(s)));
  };
  async function post(route, body) {
    const reply = await fetch(beta.origin + route, { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const value = await reply.json();
    assert.ok(reply.status === 200 && value.ok === true);
    return value;
  }
  const view = async s => (await post("/api/view", s.auth)).view;
  const act = (s, command, params = {}) => post("/api/action", { ...s.auth, command, params });
  const eachTable = fn => Promise.all(tables.map(fn));
  const eachSeat = fn => Promise.all(seats.map(fn));
  let unblock, timeout;
  const allStarted = new Promise(resolve => { unblock = resolve; });
  const inspected = new Set();
  try {
    assert.ok(beta.adapter === null && beta.banner.due_work_owned_here === true);
    assert.equal(new URL(beta.origin).hostname, "127.0.0.1");
    report.phase = "join";
    await eachTable(async table => {
      let invite;
      for (const s of table.seats) {
        const fields = { profile_key: s.key };
        await post("/api/player/read", fields);
        const { player } = await post("/api/player/save", { ...fields, nickname: s.name, avatar: "" });
        s.id = player.id;
        const row = invite ? await post("/api/room/join", { ...fields, invite_code: invite })
          : await post("/api/room/create", { ...fields, game_id: table.game, max_seats: 2 });
        invite ??= row.invite_code;
        table.id ??= row.room_id;
        assert.equal(row.room_id, table.id);
        assert.equal(row.game_id, table.game);
        s.seat = row.seat_id;
        s.auth = { session_token: row.session_token, connection_id: row.connection_id };
        await act(s, "room.confirm_public_scope", { acknowledged: true });
        await act(s, "ai.set_mode", { mode: "OFF" });
        const bind = await post("/api/model/bind", { session_token: row.session_token, acknowledged: true,
          binding_request_id: randomUUID() });
        s.connection = { origin: beta.origin, token: bind.connection.model_token };
        secrets.push(s.key, row.session_token, row.connection_id, s.connection.token);
      }
      table.core = beta.surface.rooms.get(table.id).orchestrator;
      secrets.push(invite, ...table.seats.map(s => table.core.rooms.requireSeat(s.seat).recovery_credential));
    });
    assert.notEqual(tables[0].id, tables[1].id);
    for (const key of ["seat", "id"]) assert.equal(new Set(seats.map(s => s[key])).size, 4);
    report.phase = "deal";
    await eachSeat(s => act(s, "seat.ready"));
    const end = performance.now() + 9000;
    for (;;) {
      const views = await eachSeat(view);
      if (views.every(v => v.hand?.status === "active")) break;
      assert.ok(performance.now() < end);
      await delay(80);
    }
    await eachSeat(s => act(s, "ai.set_mode", { mode: "ON" }));
    await eachTable(async table => {
      await act(table.seats[0], "chat.say", { text: table.marker, idempotency_key: randomUUID() });
      table.before = await Promise.all(table.seats.map(view));
      const [first, second] = table.before;
      assert.equal(first.hand.hand_id, second.hand.hand_id);
      table.hand = first.hand.hand_id;
      for (const v of table.before) {
        assert.equal(v.room.hand_index, 1);
        assert.equal(v.room.room_id, table.id);
        assert.deepEqual(v.seats.map(s => s.player_identity.nickname), ["A", "B"]);
      }
    });
    assert.notEqual(tables[0].hand, tables[1].hand);
    report.phase = "evaluate";
    // Do not release any answer before all four independent, live evaluations overlap.
    for (const table of tables) for (const [i, s] of table.seats.entries()) {
      const other = tables.find(room => room !== table);
      s.runner = createSeatRunner({ connection: s.connection, driver: {
        async evaluate({ modelContext: ctx, aiProfile }) {
          try {
            assert.equal(++s.calls, 1);
            privateFree({ ctx, aiProfile });
            assert.equal(ctx.seat_id, s.seat);
            assert.equal(ctx.player_id, s.id);
            assert.equal(ctx.room.room.room_id, table.id);
            assert.equal(ctx.room.room.game_id, table.game);
            assert.equal(ctx.hand.hand_id, table.hand);
            assert.equal(ctx.source_event.hand_index, 1);
            assert.equal(ctx.source_event.payload.text, table.marker);
            assert.deepEqual(ctx, table.core.modelContext({ seatId: s.seat, turnId: ctx.turn_id }));
            assert.ok([other.id, other.hand, other.marker, ...other.seats.flatMap(p => [p.seat, p.id, p.speech])]
              .every(key => !JSON.stringify(ctx).includes(key)));
            const own = ctx.hand.seats.find(p => p.seat_id === s.seat);
            const peer = ctx.hand.seats.find(p => p.seat_id === table.seats[1-i].seat);
            assert.equal(peer.hole_cards, null);
            assert.deepEqual(own.hole_cards, table.before[i].seats.find(p => p.is_viewer).hole_cards);
            if (table.game === "holdem") assert.equal(own.hole_cards.length, 2);
            else assert.equal(own.hole_cards, null); // Both players are still blind.
          } catch (error) {
            report.failed_check = error.stack.match(/companion-parallel\.cjs:(\d+)/)?.[1];
            unblock();
            throw error;
          }
          inspected.add(s.seat);
          if (inspected.size === 4) unblock();
          await allStarted;
          assert.equal(inspected.size, 4);
          return { output: { kind: "public_speech", text: s.speech } };
        },
      } });
    }
    timeout = setTimeout(unblock, 5000);
    const turns = await eachSeat(s => s.runner.tick());
    clearTimeout(timeout);
    assert.equal(inspected.size, 4);
    for (const result of turns) assert.deepEqual(result, { claimed: 1, resolved: 1 });
    report.concurrent_inputs = inspected.size;
    report.phase = "publish";
    await eachTable(async table => {
      const messages = table.core.ai.publicTimeline();
      const sources = messages.filter(e => e.type === "PLAYER_PUBLIC_SPEECH");
      const speeches = messages.filter(e => e.type === "AI_PUBLIC_SPEECH");
      const starts = table.core.ai.events.filter(e => e.type === "SEAT_AI_EVALUATION_STARTED");
      assert.deepEqual(sources.map(e => e.payload.text), [table.marker]);
      assert.equal(speeches.length, 2);
      assert.equal(starts.length, 2);
      const after = await Promise.all(table.seats.map(view));
      privateFree({ messages, after });
      for (const [i, v] of after.entries()) {
        assert.deepEqual(v.hand, table.before[i].hand);
        assert.equal(v.messages.length, 3);
        assert.equal(v.messages[0].text, table.marker);
        for (const s of table.seats) {
          const event = speeches.find(e => e.payload.seat_id === s.seat);
          assert.equal(event.payload.text, s.speech);
          assert.equal(event.payload.source_event_id, sources[0].event_id);
          assert.equal(event.payload.turn_id, starts.find(e => e.payload.seat_id === s.seat).payload.turn_id);
          assert.equal(event.payload.poker_action_effect, null);
          const bubble = v.seats.find(p => p.seat_id === s.seat).recent_speech;
          for (const log of [v.messages, bubble]) {
            const ai = log.filter(m => m.sequence === event.sequence && m.speaker_type === "SEAT_AI");
            assert.equal(ai.length, 1);
            assert.equal(ai[0].text, s.speech);
          }
          assert.equal(s.runner.handUsage().published, 1);
          assert.equal(s.runner.usage().calls, 1);
        }
      }
    });
    report.phase = "settle";
    await eachTable(async table => {
      const index = table.before.findIndex(v => v.action_panel.is_actor);
      assert.equal(table.before.filter(v => v.action_panel.is_actor).length, 1);
      const hand = table.before[index].hand;
      await act(table.seats[index], "hand.act", { hand_id: hand.hand_id, expected_revision: hand.revision,
        idempotency_key: randomUUID(), action: "fold" });
      const final = await Promise.all(table.seats.map(view));
      assert.deepEqual(final[0].last_review, final[1].last_review);
      for (const v of final) {
        assert.equal(v.room.room_id, table.id);
        assert.equal(v.hand.status, "complete");
        assert.deepEqual(v.hand.settlement.winner_ids, [table.seats[1-index].id]);
        assert.equal(v.last_review.hand_id, table.hand);
        assert.equal(v.last_review.hand_index, 1);
        assert.deepEqual(v.last_review.actions.map(row => row.action), ["fold"]);
        assert.deepEqual(v.last_review.seats.map(s => s.seat_id), table.seats.map(s => s.seat));
        assert.equal(v.last_review.seats.reduce((n, s) => n + s.net, 0), 0);
      }
      report.rooms[table.game] = { hand: 1, seats: 2, starts: 2, published: 2, views: 2, review: true };
    });
    await eachSeat(s => act(s, "seat.leave"));
    await eachTable(async table => {
      let total = 0;
      for (const s of table.seats) {
        const { player } = await post("/api/player/read", { profile_key: s.key });
        assert.equal(player.table_chips, null);
        // The legacy top-level played/won pair is scoped to Hold'em.
        assert.equal(player.played, Number(table.game === "holdem"));
        assert.equal(Object.values(player.game_stats).reduce((sum, row) => sum + row.played, 0), 1);
        assert.equal(player.game_stats[table.game].played, 1);
        total += player.balance;
      }
      assert.equal(total, 2000);
      report.rooms[table.game].returned = total;
    });
  } finally {
    clearTimeout(timeout);
    unblock();
    const cleanup = await Promise.allSettled(seats.flatMap(s => s.runner ? [s.runner.stop()] : []));
    await beta.close();
    report.stopped = cleanup.filter(row => row.status === "fulfilled" && row.value.cleanup_ok).length;
    report.closed = !beta.host.server.listening;
    assert.ok(report.closed && cleanup.length === report.stopped);
  }
  report.phase = "complete";
  report.result = "pass";
}

if (require.main === module) {
  const report = { result: "fail", phase: "start", rooms: {}, wallet: ":memory:", real_model_calls: 0, cost: 0 };
  const began = performance.now();
  main(report).catch(error => {
    // Never print assertion arguments, private cards, request bodies or credentials.
    report.failed_check ??= error.stack?.match(/companion-parallel\.cjs:(\d+)/)?.[1] ?? "unknown";
    process.exitCode = 1;
  }).finally(() => console.log(JSON.stringify({ ...report, wall_ms: Math.round(performance.now() - began) })));
}
