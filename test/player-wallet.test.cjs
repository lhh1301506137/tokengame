"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PlayerWallet } = require("../src/authority/player-wallet.cjs");
const { CommandSurface } = require("../src/authority/command-surface.cjs");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { HttpCoreClient } = require("../src/host/core-client.cjs");
const { startBeta } = require("../src/run-beta.cjs");

const key = () => randomBytes(32).toString("hex");
const read = (wallet, k) => wallet.profile("read", { profile_key: k }, 200);
function buySeat(wallet, k, seat_id, room_id = "r") {
  const { id: player_id } = read(wallet, k);
  wallet.buyIn(player_id, room_id, seat_id, 200);
  return { seat_id, player_id, room_id, stack: 200 };
}
const post = async (origin, route, body) => {
  const response = await fetch(origin + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return response.json();
};

test("玩家公开 ID、同名与私有钱包独立，头像按字素检查", t => {
  const wallet = new PlayerWallet();
  t.after(() => wallet.close());
  const a = key(), b = key(), profile = read(wallet, a);
  assert.equal(profile.balance, 1000);
  assert.equal(profile.table_chips, null);
  assert.equal(read(wallet, a).id, profile.id);
  read(wallet, b);
  for (const k of [a, b]) wallet.profile("save", { profile_key: k, nickname: "小鲨鱼", avatar: "🧑🏾‍🚀" }, 200);
  assert.notEqual(read(wallet, b).id, profile.id);
  assert.equal(read(wallet, a).avatar, "🧑🏾‍🚀");
  assert.throws(() => read(wallet, profile.id), { code: "player_key_required" });
  assert.throws(() => wallet.profile("save", { profile_key: a, nickname: "鲨".repeat(11), avatar: "" }, 200), { code: "player_identity_invalid" });
  assert.equal(read(wallet, a).nickname, "小鲨鱼");
});

test("结算、平分、补筹和退款幂等，共用一份真实账本", t => {
  const wallet = new PlayerWallet();
  t.after(() => wallet.close());
  const k = key(), p = read(wallet, k), seat = buySeat(wallet, k, "s");
  const other = buySeat(wallet, key(), "other");
  assert.throws(() => wallet.buyIn(p.id, "r", "s2", 200), { code: "player_binding_not_released" });
  for (let i = 0; i < 2; i++) wallet.settle(1, [
    { seat, stack: 200, won: true }, { seat: other, stack: 200, won: true },
  ]);
  assert.equal(read(wallet, k).won, 1);
  wallet.settle(2, [{ seat, stack: 0, won: false }, { seat: other, stack: 400, won: true }]);
  wallet.refill("s", 200);
  assert.throws(() => wallet.refill("s", 200), { code: "test_chip_refill_not_available" });
  assert.equal(read(wallet, k).balance, 600);
  const partner = { profile_key: k, seat_id: "s", host: "codex", model: "fixture-model" };
  for (let i = 0; i < 2; i++) wallet.profile("partner", partner, 200);
  assert.deepEqual(read(wallet, k).partners.map(p => [p.host, p.model, p.seats]), [["codex", "fixture-model", 1]]);
  wallet.cashOut("s"); wallet.cashOut("s");
  assert.throws(() => wallet.profile("partner", partner, 200), { code: "player_seat_required" });
  assert.deepEqual([read(wallet, k).balance, read(wallet, k).played, read(wallet, k).table_chips], [800, 2, null]);
  assert.throws(() => wallet.buyIn(p.id, "r2", "s2", 1000), { code: "wallet_insufficient" });
  assert.equal(read(wallet, k).balance, 800);
});

test("只有停掉前一个权威才能恢复，按最后一手完整结算返还所有在桌余额", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-player-"));
  const file = path.join(dir, "players.sqlite");
  const first = new PlayerWallet(file), second = new PlayerWallet(file);
  t.after(() => { first.close(); second.close(); fs.rmSync(file, { force: true }); fs.rmdirSync(dir); });
  const k = key(), k2 = key();
  const a = buySeat(first, k, "s"), b = buySeat(first, k2, "s2");
  first.settle(1, [{ seat: a, stack: 208, won: true }, { seat: b, stack: 192, won: false }]);
  assert.throws(() => read(second, k), { code: "wallet_store_busy" });
  assert.equal(read(first, k).balance, 800);
  first.close();
  assert.equal(read(second, k).balance, 1008);
  assert.equal(read(second, k).table_chips, null);
  assert.equal(read(second, k).won, 1);
  assert.equal(read(second, k2).balance, 992);
  assert.equal(read(second, k2).played, 1);
  second.close();
  assert.equal(read(first, k).balance, 1008);
  assert.equal(read(first, k2).balance, 992);
});

function walletBatch(t) {
  const wallet = new PlayerWallet();
  t.after(() => wallet.close());
  const keys = [key(), key(), key()];
  const seats = keys.map((k, i) => buySeat(wallet, k, String(i), i === 2 ? "b" : "a"));
  const profiles = () => keys.map(k => read(wallet, k));
  const rows = seats.map((seat, i) => ({ seat, stack: i ? 180 : 220, won: !i }));
  return { wallet, seats, profiles, rows };
}

test("账本独立拦住两桌合法席位拼成的守恒结算，保留各自战绩和余额", t => {
  const { wallet, profiles, rows: [a, b, c] } = walletBatch(t);
  const before = profiles();
  assert.throws(() => wallet.settle(1, [a, c], "zhajinhua"), { code: "settlement_invalid" });
  const disguised = { ...c, seat: { ...c.seat, room_id: a.seat.room_id } };
  assert.throws(() => wallet.settle(1, [a, disguised], "zhajinhua"), { code: "settlement_invalid" });
  assert.deepEqual(profiles(), before);
  wallet.settle(1, [a, b], "zhajinhua");
  assert.deepEqual(profiles().map(p => p.table_chips), [220, 180, 200]);
  assert.deepEqual(profiles().map(p => p.game_stats.zhajinhua?.played ?? 0), [1, 1, 0]);
});

test("账本拒绝空批次、非整数、缺少房间及总额漂移，后续合法批次和重放只生效一次", t => {
  const { wallet, profiles, rows: [a, b] } = walletBatch(t);
  const before = profiles();
  for (const [hand, batch] of [[1, []], [0, [a, b]], [1.5, [a, b]], [1, [a, { ...b, stack: 181 }]],
    [1, [{ ...a, stack: 220.5 }, { ...b, stack: 179.5 }]],
    [1, [a, { ...b, won: "false" }]],
    [1, [a, { ...b, seat: { ...b.seat, room_id: undefined } }]]]) {
    assert.throws(() => wallet.settle(hand, batch), { code: "settlement_invalid" });
    assert.deepEqual(profiles(), before);
  }
  wallet.settle(1, [a, b]);
  const settled = profiles();
  wallet.settle(1, [b, a]);
  assert.throws(() => wallet.settle(1, [a, a]), { code: "settlement_invalid" });
  assert.deepEqual(profiles(), settled);
  assert.deepEqual(settled.map(p => [p.table_chips, p.played, p.won]), [[220, 1, 1], [180, 1, 0], [200, 0, 0]]);
});

test("新记录和已结算记录即使总差为零也不能混合写入", t => {
  const { wallet, rows: [a, b], profiles } = walletBatch(t);
  wallet.settle(1, [a, b]);
  const extraKey = key();
  const extra = buySeat(wallet, extraKey, "late", "a");
  const before = profiles();
  assert.throws(() => wallet.settle(1, [a, { seat: extra, stack: 200, won: false }]), { code: "settlement_invalid" });
  assert.equal(read(wallet, extraKey).played, 0);
  assert.deepEqual(profiles(), before);
});

test("同时退桌必须属于同一房间，失败后能正常整批退回", t => {
  const { wallet, seats: [a, b, c], profiles } = walletBatch(t);
  const before = profiles();
  assert.throws(() => wallet.cashOutTogether([a, c]), { code: "settlement_invalid" });
  assert.deepEqual(profiles(), before);
  wallet.cashOutTogether([a, b]);
  assert.deepEqual(profiles().map(p => p.balance), [1000, 1000, 800]);
});

test("买入和补筹只接受正的安全整数，无效额度不改变余额", t => {
  const wallet = new PlayerWallet();
  t.after(() => wallet.close());
  const k = key(), p = read(wallet, k);
  const invalid = [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1];
  for (const amount of invalid) {
    assert.throws(() => wallet.buyIn(p.id, "r", "s", amount), { code: "invalid_field" });
    assert.deepEqual(read(wallet, k), p);
  }
  const a = buySeat(wallet, k, "s"), b = buySeat(wallet, key(), "s2");
  wallet.settle(1, [{ seat: a, stack: 0, won: false }, { seat: b, stack: 400, won: true }]);
  for (const amount of invalid) {
    assert.throws(() => wallet.refill("s", amount), { code: "invalid_field" });
    assert.equal(read(wallet, k).balance, 800);
    assert.equal(read(wallet, k).table_chips, 0);
  }
});

test("网页重复入座、同名及跨桌买入经 HTTP 权威服务完成，两套房间筹码互不混用", async t => {
  const core = createCommandServer({ dueWork: false, internalToken: "private-test" });
  const origin = await core.start();
  let beta;
  t.after(async () => {
    try { await beta?.close(); } finally { await core.stop(); }
  });
  const client = new HttpCoreClient({ origin, token: "private-test" });
  beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_COMMAND_ORIGIN: origin, TOKENGAME_AUTHORITY_TOKEN: "private-test" } });
  const k = key(), other = key();
  const player = await client.playerProfile("read", { profile_key: k });
  const b = await post(beta.origin, "/api/player/read", { profile_key: other });
  assert.notEqual(b.player.id, player.id);
  const body = { profile_key: k, entry_key: randomUUID() };
  const [a1,a2] = await Promise.all([post(beta.origin, "/api/room/create", body), post(beta.origin, "/api/room/create", body)]);
  assert.equal(a1.ok, true); assert.deepEqual(a1, a2);
  assert.equal((await post(beta.origin, "/api/room/join", { player_id: "old-client", invite_code: a1.invite_code })).code, "room_wallet_mismatch");
  assert.equal((await post(beta.origin, "/api/room/create", { entry_key: body.entry_key, profile_key: other })).code, "entry_key_conflict");
  assert.equal((await post(beta.origin, "/api/room/join", { player_id: player.id, invite_code: a1.invite_code })).code, "player_key_required");
  assert.equal((await post(beta.origin, "/api/room/join", { profile_key: other, invite_code: "invalid" })).code, "invite_rejected");
  assert.equal((await client.playerProfile("read", { profile_key: other })).balance, 1000);
  const guest = await post(beta.origin, "/api/room/join", { profile_key: other, invite_code: a1.invite_code });
  assert.equal(guest.ok, true);
  const view = (await post(beta.origin, "/api/view", { session_token: guest.session_token })).view;
  assert.deepEqual(view.seats.find(s => s.player_id === player.id).player_identity, { nickname: player.nickname, avatar: "" });
  assert.ok(!JSON.stringify(view).includes(k));
  assert.ok(!JSON.stringify(view).includes('"balance"'));
  for (const receipt of [a1,guest]) assert.equal((await post(beta.origin, "/api/action", { session_token: receipt.session_token, command: "seat.leave" })).ok, true);
  assert.equal((await client.playerProfile("read", { profile_key: k })).balance, 1000);
  const newRoom = await post(beta.origin, "/api/room/create", { profile_key: k, entry_key: randomUUID() });
  assert.equal(newRoom.ok, true);
  assert.notEqual(a1.room_id, newRoom.room_id);
  assert.equal((await post(beta.origin, "/api/room/join", { profile_key: other, invite_code: a1.invite_code })).code, "invite_rejected");
  assert.equal((await client.playerProfile("read", { profile_key: k })).balance, 800);
});

test("参与本手的断线者在结算前不会拿回未结算的买入", t => {
  let now = 0;
  const surface = new CommandSurface({ now: () => now });
  const rooms = surface.orchestrator.rooms;
  t.after(() => rooms.playerWallet.close());
  const a = key(), b = key();
  for (const k of [a,b]) surface.playerProfile("read", { profile_key: k });
  const one = surface.dispatch("room.create", { profile_key: a, table_rules_version: "v1" });
  const two = surface.dispatch("room.join", { profile_key: b, invite_code: one.invite_code });
  for (const p of [one,two]) {
    const seatId = p.seat.seat_id;
    rooms.markConnected({ seatId, connectionId: "browser" });
    rooms.setReady({ seatId });
  }
  rooms.evaluateStart(); now += 3001; rooms.startHand();
  rooms.markDisconnected({ seatId: one.seat.seat_id, connectionId: "browser" });
  now += 120001;
  rooms.releaseExpiredSeats();
  assert.equal(rooms.requireSeat(one.seat.seat_id).leave_requested, true);
  assert.throws(() => rooms.recoverSeat({ seatId: one.seat.seat_id, recoveryCredential: one.recovery_credential }), { code: "seat_released" });
  assert.equal(read(rooms.playerWallet, a).balance, 800);
  rooms.settleStacks({ handIndex: 1, stacks: [{ seatId: one.seat.seat_id, stack: 198 }, { seatId: two.seat.seat_id, stack: 202, won: true }] });
  rooms.handSettled();
  assert.equal(read(rooms.playerWallet, a).balance, 998);
  assert.equal(read(rooms.playerWallet, b).won, 1);
});

function walletTable(t) {
  let now = 0;
  const dir = new RoomDirectory({ now: () => now, startingStack: 1000, walletFile: ":memory:" });
  t.after(() => dir.wallet.close());
  const keys = [key(), key(), key()];
  const profile = i => dir.playerProfile("read", { profile_key: keys[i] });
  keys.forEach((_, index) => profile(index));
  function begin(game) {
    const first = dir.dispatch("room.create", { game_id: game, profile_key: keys[0] });
    const join = i => dir.dispatch("room.join", { profile_key: keys[i], invite_code: first.invite_code });
    const second = join(1);
    const rooms = dir.rooms.get(first.room.room_id).orchestrator.rooms;
    const ids = [first, second].map(result => result.seat.seat_id);
    for (const seatId of ids) {
      rooms.markConnected({ seatId, connectionId: "browser" });
      rooms.setReady({ seatId });
    }
    rooms.evaluateStart();
    now += 3001;
    const started = rooms.startHand();
    return { rooms, ids, join, started };
  }
  return { dir, keys, profile, begin };
}

test("离桌才可主动补到一次买入额，拒绝冒领、重复点击及下一桌后的延迟请求", t => {
  const { dir, keys, profile, begin } = walletTable(t);
  const claim = (offer, k = keys[0], fields = {}) => dir.playerProfile("relief", {
    profile_key: k, offer_id: offer, ...fields,
  });
  assert.equal(profile(0).relief, null);
  assert.throws(() => claim(randomUUID()), { code: "wallet_relief_unavailable" });
  let oldOffer;
  for (const game of ["holdem", "zhajinhua"]) {
    const { rooms, ids: [a, b] } = begin(game);
    rooms.leaveTable({ seatId: a });
    assert.equal(profile(0).relief, null);
    assert.throws(() => claim(oldOffer ?? randomUUID()), { code: "wallet_relief_unavailable" });
    rooms.settleStacks({ handIndex: 1, stacks: [{ seatId: a, stack: 700 }, { seatId: b, stack: 1300, won: true }] });
    assert.equal(profile(0).relief, null);
    rooms.handSettled();
    rooms.leaveTable({ seatId: b });
    const firstTab = profile(0), secondTab = profile(0);
    const offer = firstTab.relief.offer_id;
    assert.equal(firstTab.balance, 700);
    assert.equal(firstTab.relief.amount, 300);
    assert.deepEqual(secondTab.relief, firstTab.relief);
    assert.notEqual(offer, oldOffer);
    if (oldOffer) assert.throws(() => claim(oldOffer), { code: "wallet_relief_unavailable" });
    assert.throws(() => claim(offer, firstTab.id), { code: "player_key_required" });
    assert.throws(() => claim(offer, keys[1]), { code: "wallet_relief_unavailable" });
    assert.throws(() => claim(offer, keys[0], { amount: 5000 }), { code: "invalid_field" });
    assert.equal(profile(0).balance, 700);
    const granted = claim(offer);
    assert.equal(granted.balance, granted.buy_in);
    assert.equal(granted.relief, null);
    assert.equal(granted.table_chips, null);
    assert.throws(() => claim(secondTab.relief.offer_id), { code: "wallet_relief_unavailable" });
    assert.equal(profile(0).balance, 1000);
    oldOffer = offer;
  }
  assert.deepEqual(profile(1).game_stats, { holdem: { played: 1, won: 1 }, zhajinhua: { played: 1, won: 1 } });
  assert.equal(profile(1).balance, 1600);
});

test("开局名单和总额独立核对，漏席、重复、替换、跨手及余额失衡均不记账", t => {
  const { begin, profile } = walletTable(t);
  const { rooms, ids: [a, b], join, started } = begin("zhajinhua");
  const late = join(2).seat.seat_id;
  started.payload.stacks[0].stack = 9000;
  started.payload.roster.push(late);
  rooms.markDisconnected({ seatId: a, connectionId: "browser" });
  rooms.markConnected({ seatId: a, connectionId: "new" });
  rooms.leaveTable({ seatId: a });
  const before = [0, 1, 2].map(profile);
  assert.throws(() => rooms.handSettled(), { code: "settlement_invalid" });
  const settle = (pairs, handIndex = 1) => rooms.settleStacks({
    handIndex, stacks: pairs.map(([seatId, stack]) => ({ seatId, stack, won: seatId === b })),
  });
  const valid = [[b, 1300], [a, 700]];
  assert.throws(() => settle(valid, 2), { code: "settlement_invalid" });
  for (const pairs of [[[a, 2000]], [[a, 1000], [a, 1000]], [[b, 1300], [late, 700]],
    [...valid, [late, 0]], [[a, 698], [b, 1300]], [[a, 702], [b, 1300]]]) {
    assert.throws(() => settle(pairs), { code: "settlement_invalid" });
    assert.equal(rooms.stacksSettledForHandIndex, 0);
    assert.deepEqual([0, 1, 2].map(profile), before);
  }
  assert.equal(settle(valid).applied, true);
  assert.equal(settle(valid).applied, false);
  rooms.handSettled();
  assert.equal(profile(0).balance, 700);
  assert.equal(profile(1).table_chips, 1300);
  assert.equal(profile(1).game_stats.zhajinhua.won, 1);
  assert.equal(profile(2).game_stats.zhajinhua, undefined);
  assert.equal(profile(2).table_chips, 1000);
});

test("账本与座位归属冲突时整笔回滚，即使前一席已经开始写入", t => {
  const { dir, begin, profile } = walletTable(t);
  const { rooms, ids: [a, b] } = begin("holdem");
  const before = [0, 1].map(profile);
  const first = { seat: rooms.requireSeat(a), stack: 1200, won: true };
  const second = { seat: { ...rooms.requireSeat(b), room_id: "another" }, stack: 800, won: false };
  assert.throws(() => dir.wallet.settle(1, [first, second]), { code: "settlement_invalid" });
  assert.deepEqual([0, 1].map(profile), before);
});

test("个人面板按目录列出其他游戏战绩，保留德扑统计和已下架游戏的历史", async () => {
  const { otherGameStats } = await import("../web/table/player-panel.mjs");
  const games = [{ id: "new-game", name: "新游戏" }, { id: "holdem", name: "德州扑克" }];
  assert.deepEqual(otherGameStats({ holdem: { played: 1, won: 0 }, "new-game": { played: 8, won: 3 },
    archived: { played: 5, won: 1 } }, games), ["新游戏赢过 3 / 8 手", "archived赢过 1 / 5 手"]);
  assert.deepEqual(otherGameStats(undefined), []);
});

test("本地 HTTP 只允许本人在退桌后领取差额，重放不会增发", async t => {
  const { dir, keys, begin } = walletTable(t);
  const { rooms, ids: [a, b] } = begin("holdem");
  rooms.leaveTable({ seatId: a });
  rooms.settleStacks({ handIndex: 1, stacks: [{ seatId: a, stack: 0 }, { seatId: b, stack: 2000, won: true }] });
  rooms.handSettled();
  const beta = await startBeta({ surface: dir, env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" } });
  t.after(() => beta.close());
  const readPlayer = () => post(beta.origin, "/api/player/read", { profile_key: keys[0] });
  const { player } = await readPlayer();
  assert.equal(player.balance, 0);
  assert.equal(player.relief.amount, 1000);
  const claim = k => post(beta.origin, "/api/player/relief", { profile_key: k, offer_id: player.relief.offer_id });
  assert.equal((await claim(player.id)).code, "player_key_required");
  const responses = await Promise.all([claim(keys[0]), claim(keys[0])]);
  assert.equal(responses.filter(result => result.ok).length, 1);
  assert.equal(responses.find(result => !result.ok).code, "wallet_relief_unavailable");
  const after = (await readPlayer()).player;
  assert.equal(after.balance, 1000);
  assert.equal(after.relief, null);
});
