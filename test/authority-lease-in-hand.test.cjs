"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { standardDeck, stackedDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams, chatBindingParams } = require("../test-support/action-binding.cjs");

// 模拟独立 Web 协调器退出，命令核心继续走表。只推进内存时钟和本地钱包。
function table(t, game, count, deckFactory = standardDeck) {
  let at = 1000, invite;
  const dir = new RoomDirectory({ walletFile: ":memory:", now: () => at, deckFactory, actionTimeoutMs: 60_000 });
  t.after(() => dir.wallet.close());
  const players = new Map();
  const send = (p, name, args) => dir.dispatch(name, { ...p.auth, ...args });
  const lease = { connection_id: "web", web_lease: 1 };
  for (let i = 1; i <= count; i++) {
    const profile_key = String(i).repeat(64);
    const { id } = dir.playerProfile("read", { profile_key });
    const fields = { profile_key, initial_connection_required: true };
    const row = invite ? dir.dispatch("room.join", { ...fields, invite_code: invite })
      : dir.dispatch("room.create", { ...fields, game_id: game, max_seats: count });
    invite ??= row.invite_code;
    const p = { profile_key, auth: { seat_id: row.seat.seat_id, recovery_credential: row.recovery_credential } };
    players.set(id, p);
    send(p, "seat.connect", lease);
    send(p, "room.confirm_public_scope", { acknowledged: true });
    send(p, "seat.ready", { ready: true });
  }
  const o = dir.orchestrator;
  const { tick } = createDueWorkDriver({ orchestrator: o, roomDirectory: dir });
  o.evaluateStart();
  const countdown = o.rooms.limits.readyCountdownMs;
  at += countdown;
  assert.equal(tick().started, true);
  const actor = () => players.get(o.hand.publicProjection().actor_player_id);
  const lost = actor();
  const peers = [...players.values()].filter(p => p !== lost);
  const id = lost.auth.seat_id;
  // 第二条连接晚一个准备倒计时才出现。之后两条都无人续期。
  send(lost, "seat.connect", { connection_id: "web2", web_lease: 1 });
  const start = at;
  function until(ms) {
    const target = start + ms;
    assert.ok(at < target);
    while (at < target) {
      at = Math.min(target, at + 6000);
      tick();
      for (const p of peers) send(p, "seat.connect", { ...lease, renew_only: true });
    }
  }
  const act = action => send(actor(), "hand.act", { action, ...actionBindingParams(o) });
  const profile = ({ profile_key }) => dir.playerProfile("read", { profile_key });
  const events = type => o.rooms.events.filter(e => e.type === type);
  return { o, send, act, peers, lost, id, events, profile, until, countdown, tick,
    state: () => o.rooms.seatState(id), ai: () => o.ai.seatState(id) };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 手内最后一条 Web 租约过期才取消评估和待办，迟到回复不公开，原行动截止照常生效", t => {
    const f = table(t, game, 2);
    const before = f.o.hand.publicProjection();
    const [{ intent_id, claim_token }] = f.send(f.lost, "ai.take_intents").intents;
    const { turn_id } = f.send(f.lost, "ai.start", { intent_id, claim_token }).started;
    f.send(f.peers[0], "chat.say", { ...chatBindingParams(), text: "这一手挺安静" });
    f.until(12_000 - f.countdown);
    assert.deepEqual(f.events("SEAT_CONNECTION_CLOSED").map(e => e.payload.retention_started), [false]);
    assert.equal(f.state().connected, true);
    assert.equal(f.state().retention_remaining_ms, null);
    f.until(11_999);
    assert.equal(f.ai().active_turn_id, turn_id);
    assert.equal(f.ai().has_pending_context, true);
    f.until(12_000);
    assert.deepEqual(f.events("SEAT_CONNECTION_CLOSED").map(e => e.payload.retention_started), [false, true]);
    assert.equal(f.state().connected, false);
    assert.equal(f.state().retention_remaining_ms, 120_000);
    assert.equal(f.ai().active_turn_id, null);
    assert.equal(f.ai().has_pending_context, false);
    const late = f.send(f.lost, "ai.resolve", { turn_id, decision: "public_speech", text: "迟到发言" });
    assert.equal(late.resolved.reason, "turn_cancelled");
    assert.equal(f.ai().ai_published_this_hand, 0);
    assert.ok(!f.o.ai.publicTimeline().some(e => e.payload.text === "迟到发言"));
    f.until(59_999);
    assert.deepEqual(f.o.hand.publicProjection(), before);
    f.until(60_000);
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.equal(f.o.lastReview.actions.at(-1).automatic, true);
    assert.equal(f.o.lastReview.actions.at(-1).action, "fold");
    assert.equal(f.state().retention_remaining_ms, 72_000);
    assert.equal(f.events("SEAT_RELEASED").length, 0);
    const finalStack = f.state().stack;
    assert.ok(finalStack > 0 && finalStack < 200);
    f.until(132_000);
    assert.equal(f.profile(f.lost).balance, 800 + finalStack);
    assert.equal(f.profile(f.lost).table_chips, null);
    assert.equal(f.events("SEAT_RELEASED").length, 1);
  });
}

for (const wins of [true, false]) {
  test("德扑全下后 Web 租约和保留窗均过期，摊牌前不退，摊牌后仅退一次" + (wins ? "赢得的底池" : "零余额"), t => {
    // 四人桌首位行动者每圈第三个拿牌。交换其 AA / QQ，保持其余动作不变。
    const deck = () => stackedDeck([
      wins ? "Qc" : "Ad", "Ks", wins ? "Ad" : "Qc", "Jh",
      wins ? "Qh" : "As", "Kh", wins ? "As" : "Qh", "Js",
      "4d", "2d", "3s", "6c", "7s", "8h", "9s", "Tc",
    ]);
    const f = table(t, "holdem", 4, deck);
    f.act("all_in");
    assert.equal(f.state().all_in, true);
    f.until(12_000);
    assert.equal(f.state().retention_remaining_ms, 120_000);
    // 三位对手各在合法 60 秒内跟注，最后一次跟注落在保留窗外。
    f.until(49_000);
    f.act("call");
    f.until(98_000);
    f.act("call");
    f.until(131_999);
    assert.equal(f.state().retention_remaining_ms, 1);
    assert.equal(f.state().credential_revoked, false);
    f.until(132_000);
    assert.equal(f.state().credential_revoked, true);
    assert.equal(f.state().pending_fold, false);
    assert.equal(f.state().leave_requested, true);
    assert.throws(() => f.send(f.lost, "seat.connect", { connection_id: "stale", web_lease: 2 }),
      { code: "seat_credential_revoked" });
    f.until(147_000);
    assert.equal(f.o.hand.status, "active");
    assert.equal(f.events("SEAT_RELEASED").length, 0);
    assert.equal(f.profile(f.lost).balance, 800);
    assert.equal(f.profile(f.lost).table_chips, 200);
    f.act("call");
    f.tick();
    f.tick();
    assert.equal(f.o.hand.publicProjection().finish_reason, "showdown");
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 0);
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.equal(f.events("SEAT_RELEASED").length, 1);
    const returned = f.events("SEAT_RELEASED")[0].payload;
    assert.equal(returned.seat_id, f.id);
    assert.equal(returned.reason, "recovery_window_expired");
    assert.equal(returned.returned_stack, wins ? 800 : 0);
    assert.equal(f.profile(f.lost).balance, wins ? 1600 : 800);
    assert.equal(f.profile(f.lost).table_chips, null);
    for (const p of f.peers) f.send(p, "seat.leave");
    const profiles = [f.lost, ...f.peers].map(f.profile);
    assert.ok(profiles.every(p => p.table_chips === null));
    assert.equal(profiles.reduce((sum, p) => sum + p.balance, 0), 4000);
  });
}
