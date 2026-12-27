"use strict";

// 只量空轮询的本机处理时间和返回字节。合成聊天跳过发言限额，不能外推并发人数。
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { InProcessCoreClient } = require("../src/host/core-client.cjs");
const { TableWebHost } = require("../src/host/table-web-host.cjs");

async function measure(count, interval = 1000) {
  let at = 1_000;
  const now = () => at;
  const surface = new RoomDirectory({ walletFile: ":memory:", now });
  const core = new InProcessCoreClient({ surface });
  const host = new TableWebHost({ core, now });
  try {
    const a = surface.dispatch("room.create", { player_id: "viewer" });
    const b = surface.dispatch("room.join", { player_id: "friend", invite_code: a.invite_code });
    const session = await host.openSession(host.custody.bindFromResult(a), a.room);
    host.stopSweeper();
    for (const s of [a, b]) surface.dispatch("room.confirm_public_scope", { seat_id: s.seat.seat_id,
      recovery_credential: s.recovery_credential, acknowledged: true });
    const ai = surface.orchestrator.ai;
    const append = i => ai.record("PLAYER_PUBLIC_SPEECH", { seat_id: b.seat.seat_id, player_id: b.seat.player_id,
      hand_index: 0, speaker_type: "PLAYER", scope: "TABLE_PUBLIC", text: "第" + i + "轮的历史聊天" });
    for (let i = 1; i <= count; i++) {
      at += interval;
      append(i);
    }
    const poll = async cursor => {
      let body;
      await host.postView({ writeHead(status) { assert.equal(status, 200); }, end(value) { body = value; } },
        { session_token: session.token, chat_cursor: cursor });
      return body;
    };
    const first = await poll("v1");
    const { chat_cursor: cursor, view } = JSON.parse(first);
    assert.equal(view.messages.length, count);
    const same = JSON.parse(await poll(cursor));
    assert.equal(same.chat_unchanged, true);
    assert.equal(Object.hasOwn(same.view, "messages"), false);
    for (let i = 0; i < 4; i++) await poll(cursor);
    const samples = [];
    let last;
    for (let batch = 0; batch < 7; batch++) {
      const started = performance.now();
      for (let n = 0; n < 6; n++) last = await poll(cursor);
      samples.push((performance.now() - started) / 6);
    }
    assert.equal(JSON.parse(last).chat_unchanged, true);
    append(count + 1);
    const next = JSON.parse(await poll(cursor));
    assert.equal(next.chat_unchanged, false);
    assert.equal(next.view.messages.length, count + 1);
    return { count, interval, full_bytes: Buffer.byteLength(first), unchanged_bytes: Buffer.byteLength(last),
      unchanged_ms: +samples.sort((a, b) => a - b)[3].toFixed(4) };
  } finally {
    await host.stop();
    surface.wallet.close();
  }
}

if (require.main === module) {
  (async () => {
    for (const n of [50, 500, 2000]) console.log(JSON.stringify(await measure(n)));
    console.log(JSON.stringify(await measure(2000, 0)));
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { measure };
