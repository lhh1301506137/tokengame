"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams } = require("../test-support/action-binding.cjs");

// 只推进内存时钟，不启动定时器。四人桌可在正常 60 秒行动窗内走到断线第 120 秒。
function fixture(t, gameId, count = 2) {
  let now = 1000, invite;
  const surface = new CommandSurface({ gameId, now: () => now, deckFactory: standardDeck,
    walletFile: ":memory:", actionTimeoutMs: 60_000 });
  const o = surface.orchestrator, { rooms } = o, wallet = rooms.playerWallet;
  t.after(() => wallet.close());
  const seats = new Map();
  const send = (seat, name, args) => surface.dispatch(name, { ...seat, ...args });
  for (let n = 1; n <= count; n++) {
    const key = String(n).repeat(64);
    const id = wallet.identity(key, true).id;
    const fields = { profile_key: key, without_ai: true };
    const row = invite ? surface.dispatch("room.join", { ...fields, invite_code: invite })
      : surface.dispatch("room.create", { ...fields, table_rules_version: o.game.rules_version });
    invite ??= row.invite_code;
    const seat = { seat_id: row.seat.seat_id, recovery_credential: row.recovery_credential };
    seats.set(id, seat);
    send(seat, "seat.connect", { connection_id: "tab" });
    send(seat, "room.confirm_public_scope", { acknowledged: true });
    send(seat, "seat.ready", { ready: true });
  }
  const { tick } = createDueWorkDriver({ orchestrator: o });
  o.evaluateStart();
  now += rooms.limits.readyCountdownMs;
  assert.equal(tick().started, true);
  const actor = () => seats.get(o.hand.publicProjection().actor_player_id);
  const act = action => send(actor(), "hand.act", { action, ...actionBindingParams(o) });
  const disconnect = seat => send(seat, "seat.disconnect", { connection_id: "tab" });
  const events = type => rooms.events.filter(e => e.type === type);
  return { o, wallet, seats, send, tick, actor, act, disconnect, events, advance(ms) { now += ms; } };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 旧的离桌确认不能跨过结算或下一手，拒绝后仍能正常行动和退款", t => {
    const f = fixture(t, game);
    const [a, b] = [...f.seats.values()];
    const state = () => f.o.rooms.seatState(b.seat_id);
    const leave = version => f.send(b, "seat.leave", { expected_participation: version });
    const changed = { code: "seat_participation_changed", status: 409 };
    const playing = state().participation_version;
    f.act("fold");
    f.tick();
    const settled = state().participation_version;
    assert.notEqual(playing, settled);
    assert.throws(() => leave(playing), changed);
    assert.throws(() => leave(null), changed);
    assert.equal(state().leave_requested, false);
    f.advance(f.o.rooms.limits.interHandDisplayMs);
    assert.equal(f.tick().started, true);
    const before = state();
    const balance = key => f.wallet.profile("read", { profile_key: key.repeat(64) }, 200).balance;
    const previousBalance = balance("2");
    assert.throws(() => leave(settled), changed);
    assert.deepEqual(state(), before);
    f.tick();
    assert.equal(f.events("SEAT_PRIVACY_FENCED").length, 0);
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 0);
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.equal(balance("2"), previousBalance);
    f.act("fold");
    f.tick();
    const final = state();
    const receipt = leave(final.participation_version);
    assert.deepEqual(receipt.cash_out, { state: "returned", amount: final.stack });
    assert.equal(balance("2"), previousBalance + final.stack);
    f.send(a, "seat.leave");
    assert.equal(balance("1") + balance("2"), 2000);
  });

  test(game + " 有效手内离桌回执可重查，同一确认只设一次离桌标志", t => {
    const f = fixture(t, game), seat = f.actor();
    const version = f.o.rooms.seatState(seat.seat_id).participation_version;
    const leave = () => f.send(seat, "seat.leave", { expected_participation: version });
    const first = leave();
    assert.equal(first.cash_out.state, "pending");
    assert.deepEqual(leave(), first);
    assert.equal(f.events("SEAT_PRIVACY_FENCED").length, 1);
    f.tick();
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 1);
  });

  test(game + " 当前行动席离桌后拒绝迟到的新动作，下次走表立刻弃牌且只结算一次", t => {
    const f = fixture(t, game);
    const seat = f.actor(), before = f.o.hand.revision;
    const request = { action: "call", ...actionBindingParams(f.o) };
    f.send(seat, "seat.leave");
    assert.throws(() => f.send(seat, "hand.act", request), { code: "seat_leaving", status: 409 });
    assert.equal(f.o.hand.revision, before);
    assert.equal(f.tick().settled.accepted, true);
    assert.equal(f.tick().settled, null);
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 1);
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.equal(f.o.lastReview.actions.at(-1).action, "fold");
    assert.equal(f.o.lastReview.actions.at(-1).automatic, true);
    assert.equal(f.o.rooms.seatState(seat.seat_id).credential_revoked, true);
  });

  test(game + " 离桌前已成功的同键动作仍可查回，轮到原席才弃牌", t => {
    const f = fixture(t, game), seat = f.actor();
    const request = { action: "call", ...actionBindingParams(f.o) };
    const first = f.send(seat, "hand.act", request);
    f.send(seat, "seat.leave");
    assert.equal(f.tick().settled, null);
    assert.deepEqual(f.send(seat, "hand.act", request), { ...first, replay: true });
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 0);
    f.act(game === "holdem" ? "check" : "call");
    if (f.o.hand.status !== "complete") f.act("check");
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 1);
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.throws(() => f.send(seat, "hand.act", request), { code: "seat_credential_revoked" });
  });

  for (const race of ["request", "tick"]) test(game + " 断线满 120 秒仍有行动时间，" +
    (race === "request" ? "走表前拒绝原凭据出手" : "先走表时当次处置弃牌"), t => {
    const f = fixture(t, game, 4);
    const hand = f.o.hand;
    const target = f.seats.get(hand.seats[(hand.actorIndex + 3) % 4].id);
    f.disconnect(target);
    for (const delay of [40000, 40000, 39999]) {
      f.advance(delay);
      f.act("call");
    }
    assert.equal(f.actor(), target);
    const request = { action: "fold", ...actionBindingParams(f.o) };
    f.advance(1);
    if (race === "request") assert.throws(() => f.send(target, "hand.act", request), { code: "seat_credential_revoked" });
    assert.equal(hand.revision, request.expected_revision);
    assert.equal(f.tick().settled.accepted, true);
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 1);
    assert.equal(hand.status, "active");
  });

  test(game + " 弃牌获胜后掉线，保留窗到点不能抢在走表前亮牌", t => {
    const f = fixture(t, game);
    if (game === "zhajinhua") { f.act("look"); f.act("call"); }
    const winner = [...f.seats.values()].find(seat => seat !== f.actor());
    f.act("fold");
    const before = f.o.hand.publicProjection();
    const request = actionBindingParams(f.o);
    f.disconnect(winner);
    f.advance(f.o.rooms.limits.recoveryRetentionMs);
    assert.throws(() => f.send(winner, "hand.reveal", request), { code: "seat_credential_revoked" });
    assert.deepEqual(f.o.hand.publicProjection(), before);
  });

  test(game + " 钱包遇忙时赢家离桌，结算尚未入账也不能再自愿亮牌", t => {
    const f = fixture(t, game);
    if (game === "zhajinhua") { f.act("look"); f.act("call"); }
    const winner = [...f.seats.values()].find(seat => seat !== f.actor());
    const settle = f.wallet.settle;
    f.wallet.settle = () => { f.wallet.settle = settle; throw Object.assign(Error("busy"), { code: "wallet_store_busy" }); };
    assert.throws(() => f.act("fold"), { code: "wallet_store_busy" });
    assert.equal(f.o.hand.status, "complete");
    assert.equal(f.o.rooms.handActive, true);
    f.send(winner, "seat.leave");
    const before = f.o.hand.publicProjection();
    assert.throws(() => f.send(winner, "hand.reveal", actionBindingParams(f.o)), { code: "seat_leaving" });
    assert.deepEqual(f.o.hand.publicProjection(), before);
    f.tick();
    assert.equal(f.events("HAND_SETTLED").length, 1);
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 0);
  });

  test(game + " 本手后暂离保留当前操作权", t => {
    const f = fixture(t, game), seat = f.actor();
    f.send(seat, "seat.sit_out_after_hand");
    assert.equal(f.tick().settled, null);
    assert.equal(f.act("call").result.accepted, true);
    f.act("fold");
    assert.equal(f.o.rooms.seatState(seat.seat_id).state, "SIT_OUT");
    assert.equal(f.events("SEAT_FORCED_FOLD").length, 0);
  });
}

test("德扑大盲原可过牌，行动超时与离桌待办相遇时优先弃牌", t => {
  const f = fixture(t, "holdem");
  f.act("call");
  f.send(f.actor(), "seat.leave");
  f.advance(60_000);
  f.tick();
  assert.equal(f.events("SEAT_FORCED_FOLD").length, 1);
  assert.equal(f.o.hand.publicProjection().finish_reason, "all_others_folded");
  assert.deepEqual(f.o.lastReview.actions.map(row => row.action), ["call", "fold"]);
});

test("德扑全下后离桌不插入自动弃牌，跟注摊牌后再释放", t => {
  const f = fixture(t, "holdem"), seat = f.actor();
  f.act("all_in");
  f.send(seat, "seat.leave");
  assert.equal(f.tick().settled, null);
  f.act("call");
  assert.equal(f.o.hand.publicProjection().finish_reason, "showdown");
  assert.equal(f.events("SEAT_FORCED_FOLD").length, 0);
  assert.equal(f.events("HAND_SETTLED").length, 1);
  assert.equal(f.o.rooms.seatState(seat.seat_id).credential_revoked, true);
});
