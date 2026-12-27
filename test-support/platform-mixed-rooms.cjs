"use strict";

// 内存中的多房回归。使用正式命令和到期驱动，固定牌序和时间，绝不启动网络或模型。
// 记录的是一次进程内同步耗时，不能用来推算真实网络、模型延迟或可承诺的在线人数。
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver, DEFAULT_INTERVAL_MS } = require("../src/authority/due-work.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingFromProjection } = require("./action-binding.cjs");

function measure(count) {
  assert.ok(Number.isSafeInteger(count) && count >= 2 && count % 2 === 0 && count <= 128);
  let at = 1000;
  const dir = new RoomDirectory({ now: () => at, deckFactory: standardDeck, walletFile: ":memory:" });
  const due = createDueWorkDriver({ roomDirectory: dir, orchestrator: dir.orchestrator });
  const tables = [], ids = new Set();
  const summary = { tables: count, players: count * 2, hands: 0, actions: 0, replays: 0,
    ai_decisions: 0, timeouts: 0, refunded_balance: 0, tick_ms: {} };
  const send = (e, name, params) => dir.dispatch(name, { seat_id: e.seat.seat_id,
    recovery_credential: e.recovery_credential, ...params });
  const tick = stage => {
    const started = performance.now();
    due.tick();
    summary.tick_ms[stage] = +(performance.now() - started).toFixed(3);
  };
  function player(number) {
    const key = (number + 1).toString(16).padStart(64, "0");
    const profile = () => dir.playerProfile("read", { profile_key: key });
    assert.equal(profile().balance, 1000);
    return { key, profile };
  }
  function current(table) {
    const view = dir.dispatch("view.projection", { room_id: table.room, omit_public_timeline: true });
    assert.equal(view.room.room.game_id, table.game);
    assert.deepEqual(view.room.seats.map(s => s.seat_id), table.seats.map(e => e.seat.seat_id));
    return view.public_hand;
  }
  function act(table, preferences) {
    const hand = current(table);
    const e = table.seats.find(s => s.seat.player_id === hand.actor_player_id);
    const privateHand = send(e, "view.hand").hand;
    const action = preferences.map(kind => privateHand.legal_actions.find(m => m.type === kind)).find(Boolean);
    assert.ok(action);
    const data = { ...actionBindingFromProjection(hand), action: action.type,
      ...(action.target_player_id && { target_player_id: action.target_player_id }) };
    const answer = send(e, "hand.act", data);
    summary.actions++;
    const again = send(e, "hand.act", data);
    assert.equal(again.replay, true);
    assert.deepEqual(again.result, answer.result);
    summary.replays++;
  }
  function chat(table) {
    const [a, b] = table.seats;
    const text = "第" + table.n + "桌";
    const line = { text, idempotency_key: "same-room-local-key" };
    send(a, "chat.say", line);
    assert.equal(send(a, "chat.say", line).replay, true);
    const [intent] = send(b, "ai.take_intents").intents;
    assert.ok(intent);
    const { started, model_context: ctx } = send(b, "ai.start", {
      intent_id: intent.intent_id, claim_token: intent.claim_token,
    });
    assert.equal(ctx.room.room.room_id, table.room);
    assert.deepEqual(ctx.timeline.map(e => e.payload.text), [text]);
    assert.equal(ctx.hand.seats.find(s => s.id === a.seat.player_id).hole_cards, null);
    const own = ctx.hand.seats.find(s => s.id === b.seat.player_id);
    if (table.game === "holdem") assert.equal(own.hole_cards.length, 2);
    else assert.equal(own.hole_cards, null);
    const reply = text + "合成助手";
    const { resolved } = send(b, "ai.resolve", { turn_id: started.turn_id, decision: "public_speech", text: reply });
    assert.equal(resolved.text, reply);
    for (const s of table.seats) {
      const view = send(s, "view.timeline", { viewer_seat_id: s.seat.seat_id, include_table_ai: true });
      assert.equal(view.table_ai.room_id, table.room);
      assert.deepEqual(view.timeline.map(e => e.payload.text), [text, reply]);
    }
    summary.ai_decisions++;
  }
  function checkSettled(table, index) {
    const final = current(table);
    assert.equal(final.status, "complete");
    const after = table.players.map(p => p.profile());
    for (const p of after) {
      assert.equal(p.game_stats[table.game].played, index);
      assert.equal(p.table_chips, final.seats.find(s => s.id === p.id).stack);
    }
    assert.equal(after.reduce((n, p) => n + p.balance + p.table_chips, 0), 2000);
    summary.hands++;
  }
  try {
    for (let n = 0; n < count; n++) {
      const game = n % 2 ? "zhajinhua" : "holdem";
      const players = [player(n * 2), player(n * 2 + 1)];
      const a = dir.dispatch("room.create", { game_id: game, profile_key: players[0].key });
      const b = dir.dispatch("room.join", { invite_code: a.invite_code, profile_key: players[1].key });
      for (const e of [a, b]) {
        send(e, "room.confirm_public_scope", { acknowledged: true });
        send(e, "seat.connect", { connection_id: "same-connection" });
        send(e, "seat.ready");
      }
      tables.push({ n, game, room: a.room.room_id, seats: [a, b], players });
    }
    assert.equal(dir.rooms.size, count);
    assert.throws(() => send(tables[0].seats[0], "view.hand", {room_id: tables[1].room}),
      { code: "room_scope_mismatch" });
    tick("ready");
    for (let wave = 1; wave <= 3; wave++) {
      at += wave === 1 ? TABLE_LIFECYCLE_V1.readyCountdownMs : TABLE_LIFECYCLE_V1.interHandDisplayMs;
      tick("deal_" + wave);
      for (const table of tables) {
        const hand = current(table);
        assert.equal(hand.status, "active");
        assert.ok(hand.hand_id && !ids.has(hand.hand_id));
        ids.add(hand.hand_id);
        if (wave === 1) chat(table);
      }
      if (wave === 3) {
        at = Math.max(...tables.map(t => current(t).action_deadline_at));
        tick("timeout");
        summary.timeouts += count;
      } else {
        let round = 0;
        while (tables.some(t => current(t).status === "active")) {
          assert.ok(++round <= 24);
          for (const table of tables) {
            if (current(table).status === "active") act(table, wave === 1 ? ["fold"] : ["look", "compare", "check", "call"]);
          }
        }
      }
      for (const table of tables) checkSettled(table, wave);
    }
    for (const table of tables) {
      for (const e of table.seats) send(e, "seat.leave");
      const post = table.players.map(p => p.profile());
      assert.ok(post.every(p => p.table_chips === null));
      const balance = post.reduce((sum, p) => sum + p.balance, 0);
      assert.equal(balance, 2000);
      summary.refunded_balance += balance;
    }
    tick("retire");
    summary.remaining = Object.fromEntries(["rooms", "seats", "invites", "players"].map(k => [k, dir[k].size]));
    assert.ok(Object.values(summary.remaining).every(n => n === 0));
    return summary;
  } finally {
    dir.wallet.close();
  }
}

if (require.main === module) {
  console.log(JSON.stringify({ node: process.version, wallet: ":memory:", model_calls: 0, network: false,
    driver_interval_ms: DEFAULT_INTERVAL_MS, samples: [8, 32, 128].map(measure) }, null, 2));
}
module.exports = { measure };
