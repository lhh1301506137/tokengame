"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { TABLE_LIFECYCLE_V1 } = require("../src/authority/room-store.cjs");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { actionBindingParams } = require("../test-support/action-binding.cjs");

function table(t, game_id, options = {}) {
  let at = 1000;
  const dir = new RoomDirectory({ now: () => at, deckFactory: standardDeck, ...options });
  t.after(() => dir.wallet.close());
  const first = dir.dispatch("room.create", { game_id, player_id: "first" });
  const join = player_id => dir.dispatch("room.join", { player_id, invite_code: first.invite_code });
  const send = (p, cmd, data) => dir.dispatch(cmd, {
    seat_id: p.seat.seat_id, recovery_credential: p.recovery_credential, ...data,
  });
  const o = dir.orchestrator;
  const advance = ms => { at += ms; };
  function begin() {
    const second = join("second");
    for (const p of [first, second]) {
      send(p, "seat.connect", { connection_id: "web" });
      send(p, "seat.ready", { ready: true });
    }
    dir.dispatch("hand.evaluate_start");
    advance(TABLE_LIFECYCLE_V1.readyCountdownMs);
    assert.ok(dir.dispatch("hand.start_if_due").started);
    return o.hand.publicProjection().actor_player_id === "first" ? [first, second] : [second, first];
  }
  return { dir, o, first, join, send, begin, advance };
}

for (const game of ["holdem", "zhajinhua"]) {
  test(game + " 结算后保留期刚满，未走表前旧席也不能再主动亮牌", t => {
    const { o, send, begin, advance } = table(t, game);
    const [fold, winner] = begin();
    send(fold, "hand.act", { ...actionBindingParams(o), action: "fold" });
    assert.equal(o.hand.status, "complete");
    send(winner, "seat.disconnect", { connection_id: "web" });
    const before = o.publicHandView();
    const request = actionBindingParams(o);
    advance(TABLE_LIFECYCLE_V1.recoveryRetentionMs);
    assert.throws(() => send(winner, "hand.reveal", request), { code: "seat_credential_revoked" });
    assert.deepEqual(o.publicHandView(), before);
    assert.equal(o.rooms.seatState(winner.seat.seat_id).state, "RELEASED");
  });

  test(game + " 长行动时钟跨过保留期，迟到的行动不能抢在强制弃牌之前执行", t => {
    const { o, send, begin, advance } = table(t, game, { actionTimeoutMs: 150_000 });
    const [actor] = begin();
    const before = o.publicHandView();
    send(actor, "seat.disconnect", { connection_id: "web" });
    advance(TABLE_LIFECYCLE_V1.recoveryRetentionMs);
    assert.throws(() => send(actor, "hand.act", { ...actionBindingParams(o), action: "fold" }),
      { code: "seat_credential_revoked" });
    assert.deepEqual(o.publicHandView(), before);
    assert.ok(o.rooms.requireSeat(actor.seat.seat_id).pending_fold);
    o.settleExpiredAction();
    assert.equal(o.hand.status, "complete");
    assert.equal(o.rooms.seatState(actor.seat.seat_id).state, "RELEASED");
  });
}

test("公开同意以本席保留窗为准，真正到期不能补签", t => {
  const { o, send, first, advance } = table(t, "holdem");
  send(first, "seat.connect", { connection_id: "web" });
  send(first, "seat.disconnect", { connection_id: "web" });
  advance(TABLE_LIFECYCLE_V1.recoveryRetentionMs - 1);
  const confirm = () => send(first, "room.confirm_public_scope", { acknowledged: true });
  confirm();
  const prior = o.ai.seatState(first.seat.seat_id).public_scope_confirmation;
  advance(1);
  assert.throws(confirm, { code: "seat_credential_revoked" });
  assert.deepEqual(o.ai.seatState(first.seat.seat_id).public_scope_confirmation, prior);
});

test("手内已经提出离桌的玩家即使尚待结算也不能重新确认公开范围", t => {
  const { begin, o, send } = table(t, "holdem");
  const [, waiting] = begin();
  send(waiting, "seat.leave");
  assert.equal(o.rooms.handActive, true);
  assert.equal(o.rooms.requireSeat(waiting.seat.seat_id).privacy_fence, true);
  assert.throws(() => send(waiting, "room.confirm_public_scope", { acknowledged: true }), { code: "seat_leaving" });
  assert.equal(o.ai.seatState(waiting.seat.seat_id).public_scope_confirmation, null);
});

test("同名重新落座后旧席保持已解绑，不能从新席借到绑定状态", t => {
  const { join, send } = table(t, "holdem");
  const old = join("returning");
  send(old, "seat.leave");
  const replacement = join("returning");
  assert.equal(send(replacement, "view.seat").seat.binding_state, "BOUND");
  const prior = send(old, "view.seat");
  assert.equal(prior.seat.state, "RELEASED");
  assert.equal(prior.seat.binding_state, "UNBOUND");
  assert.equal(prior.ai.mode, "OFF");
  assert.throws(() => send(old, "view.hand"), { code: "seat_credential_revoked" });
});

test("长期保留一名房主，多轮换人后旧席索引有界，聊天仍按原席保留，邻桌不受影响", t => {
  const { dir, o, first, join, send } = table(t, "holdem");
  const neighbor = dir.dispatch("room.create", { game_id: "zhajinhua", player_id: "neighbor" });
  const firstGuest = join("guest");
  send(firstGuest, "room.confirm_public_scope", { acknowledged: true });
  send(firstGuest, "chat.say", { text: "换座前", idempotency_key: "single" });
  send(firstGuest, "seat.leave");
  const current = join("guest");
  let recent;
  for (let i = 0; i < 96; i++) {
    recent = join("guest-" + i);
    send(recent, "seat.leave");
  }
  const oldId = firstGuest.seat.seat_id;
  assert.ok(o.rooms.seats.size <= 34);
  assert.ok(o.ai.seats.size <= 34);
  assert.equal(o.rooms.bindings.size, 2);
  assert.equal(dir.seats.size, o.rooms.seats.size + 1);
  assert.equal(o.ai.seats.has(oldId), false);
  assert.equal(dir.seats.has(oldId), false);
  assert.throws(() => send(firstGuest, "view.hand"), { code: "seat_not_found" });
  assert.equal(send(recent, "view.seat").seat.state, "RELEASED");
  assert.equal(send(current, "view.seat").seat.binding_state, "BOUND");
  assert.equal(o.rooms.bindingState("guest").seat_id, current.seat.seat_id);
  assert.equal(send(neighbor, "view.projection").room.seats.length, 1);
  assert.equal(o.ai.publicTimeline()[0].payload.seat_id, oldId);
  assert.equal(o.ai.publicTimeline()[0].payload.text, "换座前");
  assert.ok(o.rooms.events.some(e => e.type === "SEAT_RELEASED" && e.payload.seat_id === oldId));
  send(current, "seat.leave");
  send(first, "seat.leave");
  dir.retireEmpty();
  assert.equal(dir.rooms.size, 1);
  assert.equal(dir.invites.size, 1);
  assert.equal(dir.seats.size, 1);
  assert.equal(dir.players.size, 1);
  assert.equal(send(neighbor, "view.seat").seat.binding_state, "BOUND");
});
