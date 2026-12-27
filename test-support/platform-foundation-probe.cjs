"use strict";

// 只测本项目的内存实现。模拟历史不受正常发言预算限制，不向真实宿主发送任何消息。
// 两组工作量分别测离席周转与长聊天，不能把毫秒数换算成在线人数。
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");

function roundTime(run, loops) {
  for (let i = 0; i < 8; i++) run();
  const samples = [];
  for (let batch = 0; batch < 7; batch++) {
    const start = performance.now();
    for (let i = 0; i < loops; i++) run();
    samples.push((performance.now() - start) / loops);
  }
  return +samples.sort((a, b) => a - b)[3].toFixed(4);
}

const auth = entry => ({ seat_id: entry.seat.seat_id, recovery_credential: entry.recovery_credential });
function churn(count) {
  const dir = new RoomDirectory({ now: () => 1_000 });
  try {
    const a = dir.dispatch("room.create", { player_id: "anchor" });
    const o = dir.orchestrator;
    const { tick } = createDueWorkDriver({ orchestrator: o, roomDirectory: dir });
    for (let i = 0; i < count; i++) {
      const guest = dir.dispatch("room.join", { invite_code: a.invite_code, player_id: "guest-" + i });
      dir.dispatch("seat.leave", auth(guest));
    }
    assert.equal(o.rooms.occupiedSeats().length, 1);
    const reading = {
      released: count, seats: o.rooms.seats.size, ai: o.ai.seats.size, routes: dir.seats.size,
      bindings: o.rooms.bindings.size, tick_ms: roundTime(tick, 120),
    };
    dir.dispatch("seat.leave", auth(a));
    dir.retireEmpty();
    assert.equal(dir.seats.size + dir.players.size + dir.rooms.size + dir.invites.size, 0);
    return reading;
  } finally { dir.wallet.close(); }
}

function context(count) {
  const dir = new RoomDirectory({ now: () => 1_000 });
  try {
    const a = dir.dispatch("room.create", { player_id: "model-sample" });
    const o = dir.orchestrator;
    dir.dispatch("room.confirm_public_scope", { ...auth(a), acknowledged: true });
    for (let i = 0; i < count; i++) {
      o.ai.record("PLAYER_PUBLIC_SPEECH", { text: "合成历史 " + i, seat_id: a.seat.seat_id,
        player_id: a.seat.player_id, hand_index: 0, speaker_type: "PLAYER", scope: "TABLE_PUBLIC" });
      o.ai.record("SEAT_AI_MODE_UNCHANGED", { seat_id: a.seat.seat_id, mode: "ON" });
    }
    dir.dispatch("chat.say", { ...auth(a), text: "最新一条", idempotency_key: "last" });
    const [claim] = dir.dispatch("ai.take_intents", auth(a)).intents;
    assert.ok(claim);
    const { started, model_context: model } = dir.dispatch("ai.start",
      { ...auth(a), intent_id: claim.intent_id, claim_token: claim.claim_token });
    const read = () => o.modelContext({ seatId: a.seat.seat_id, turnId: started.turn_id });
    assert.equal(model.timeline_total, count + 1);
    assert.equal(model.timeline.length, Math.min(50, count + 1));
    assert.equal(model.timeline.at(-1).payload.text, "最新一条");
    assert.deepEqual(read(), model);
    return { prior: count, events: o.ai.events.length, sent: model.timeline.length,
      context_ms: roundTime(read, 14) };
  } finally { dir.wallet.close(); }
}

async function reads(count) {
  let time = 1_000;
  const now = () => time;
  const surface = new RoomDirectory({ now, deckFactory: standardDeck });
  const core = new InProcessCoreClient({ surface });
  const host = new TableWebHost({ core, now });
  const calls = [];
  const dispatch = core.dispatch.bind(core);
  core.dispatch = (cmd, ...args) => { calls.push(cmd); return dispatch(cmd, ...args); };
  try {
    const a = surface.dispatch("room.create", { player_id: "table-0" });
    let player;
    for (let i = 0; i < count; i++) {
      const entry = i ? surface.dispatch("room.join", { invite_code: a.invite_code, player_id: "table-" + i }) : a;
      const session = await host.openSession(host.custody.bindFromResult(entry), entry.room);
      host.stopSweeper();
      player ??= session;
      surface.dispatch("room.confirm_public_scope", { ...auth(entry), acknowledged: true });
      surface.dispatch("seat.ready", auth(entry));
    }
    surface.dispatch("hand.evaluate_start");
    time += 3000;
    assert.ok(surface.dispatch("hand.start_if_due").started);
    calls.length = 0;
    const view = await host.buildView(player);
    assert.equal(view.seats.length, count);
    assert.equal(view.seats.filter(s => s.hole_cards?.length > 0).length, 1);
    return { players: count, commands: calls.slice(), total: calls.length };
  } finally {
    await host.stop();
    surface.wallet.close();
  }
}

async function run() {
  const result = { node: process.version, model_calls: 0, wallet: ":memory:",
    timing: "median of 7 batches after warmup, ms per operation",
    churn: [0, 256, 1024].map(churn), context: [50, 500, 2000].map(context), views: [] };
  for (const n of [2, 3, 4]) result.views.push(await reads(n));
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
