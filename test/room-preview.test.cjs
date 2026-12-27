"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { startBeta } = require("../src/run-beta.cjs");
const { previewInfo } = require("../web/table/room-tools.js");
const catalog = require("../src/shared/game-catalog.js");

test("创建页与预览的玩家数随所选座位上限，而非游戏的最大支持人数", () => {
  const { roomRules } = require("../web/table/room-tools.js");
  for (const game of catalog) {
    assert.match(roomRules(game, 2), /^双人桌，/);
    if (game.id === "zhajinhua") assert.match(roomRules(game, 2), /无边池.*未获跟注的筹码不退回/);
    assert.equal(roomRules(game, 3).includes("2–4"), false);
    assert.match(roomRules(game, 4), /^本桌 2–4 人，/);
  }
});

const key = () => crypto.randomBytes(32).toString("hex");
function expected(game, occupied, seats, active = false) {
  return { game_id: game, rules_version: catalog.find(g => g.id === game).rules_version, max_seats: seats,
    occupied, hand_active: active, buy_in: 200 };
}

test("预览忽略保留窗已过的非在局座位，不触发任何回收、追加事件、退还或新买入", () => {
  let now = 0;
  const dir = new RoomDirectory({ walletFile: ":memory:", now: () => now });
  const profiles = [key(), key()];
  profiles.forEach(profile_key => dir.playerProfile("read", { profile_key }));
  const host = dir.dispatch("room.create", { profile_key: profiles[0], max_seats: 2 });
  const rooms = dir.orchestrator.rooms;
  const { invite_code: code } = host;
  now = 500;
  dir.dispatch("room.join", { profile_key: profiles[1], invite_code: code });
  const before = profiles.map(profile_key => dir.playerProfile("read", { profile_key }));
  const events = [];
  rooms.onEvent(e => events.push(e.type));
  assert.deepEqual(dir.previewInvite(code), expected("holdem", 2, 2));
  now = 120000;
  assert.deepEqual(dir.previewInvite(code), expected("holdem", 1, 2));
  now += 500;
  assert.throws(() => dir.previewInvite(code), { code: "invite_rejected" });
  assert.equal(rooms.occupiedSeats().length, 2);
  assert.equal(dir.rooms.size, 1);
  assert.deepEqual(profiles.map(profile_key => dir.playerProfile("read", { profile_key })), before);
  assert.deepEqual(events, []);
});

test("两人桌打牌期间显示已满，有效邀请也不能超过上限", () => {
  let now = 0;
  const dir = new RoomDirectory({ walletFile: ":memory:", now: () => now });
  const host = dir.dispatch("room.create", { game_id: "zhajinhua", player_id: "first", max_seats: 2 });
  const guest = dir.dispatch("room.join", { invite_code: host.invite_code, player_id: "second" });
  for (const entry of [host, guest]) {
    const auth = { seat_id: entry.seat.seat_id, recovery_credential: entry.recovery_credential };
    dir.dispatch("seat.connect", { ...auth, connection_id: "conn-" + entry.seat.seat_id });
    dir.dispatch("seat.ready", auth);
  }
  const tick = createDueWorkDriver({ orchestrator: dir.orchestrator, roomDirectory: dir });
  tick.tick(); now += 3001; tick.tick();
  assert.deepEqual(dir.previewInvite(host.invite_code), expected("zhajinhua", 2, 2, true));
  assert.throws(() => dir.dispatch("room.join", { invite_code: host.invite_code, player_id: "third" }), { code: "room_full" });
});

for (const transport of ["in_process", "http"]) {
  test(transport + " 预览使用邀请本身选桌，查询不新建会话，错误不泄漏邀请、档案或其他玩家", async t => {
    const authority = transport === "http" ? createCommandServer({ walletFile: ":memory:" }) : null;
    let beta;
    t.after(async () => { try { await beta?.close(); } finally { await authority?.stop(); } });
    const origin = await authority?.start({ port: 0 });
    beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "",
      ...(origin ? { TOKENGAME_COMMAND_ORIGIN: origin } : {}) }, walletFile: ":memory:" });
    const req = async (path, body) => {
      const res = await fetch(beta.origin + "/api/" + path, body === undefined ? {} : {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      assert.equal(res.headers.get("cache-control"), "no-store");
      return res.json();
    };
    const x = await req("room/create", { player_id: "one-secret", game_id: "holdem", max_seats: 3 });
    const y = await req("room/create", { player_id: "two-secret", game_id: "zhajinhua", max_seats: 2 });
    const inspect = invite_code => req("room/preview", { invite_code });
    assert.deepEqual(await inspect(x.invite_code), { ok: true, preview: expected("holdem", 1, 3) });
    assert.deepEqual(await inspect(y.invite_code), { ok: true, preview: expected("zhajinhua", 1, 2) });
    for (const invite_code of [null, true, {}, "X", "a".repeat(43)]) {
      assert.deepEqual(await inspect(invite_code), { ok: false, code: "invite_rejected" });
    }
    assert.deepEqual(await req("room/preview", { invite_code: x.invite_code, profile_key: key() }),
      { ok: false, code: "invite_rejected" });
    assert.equal((await req("health")).sessions, 2);
    await req("room/join", { invite_code: y.invite_code, player_id: "other" });
    assert.deepEqual(await inspect(y.invite_code), { ok: true, preview: expected("zhajinhua", 2, 2) });
    assert.deepEqual(await inspect(x.invite_code), { ok: true, preview: expected("holdem", 1, 3) });
    const old = beta.host.core.previewInvite;
    try {
      beta.host.core.previewInvite = async () => ({ ...expected("holdem", 1, 3), secret: "should never reach the web" });
      assert.deepEqual(await inspect(x.invite_code), { ok: true, preview: expected("holdem", 1, 3) });
      for (const wrong of [catalog, undefined, { ...expected("holdem", 1, 3), occupied: -1 }]) {
        beta.host.core.previewInvite = async () => wrong;
        assert.deepEqual(await inspect(x.invite_code), { ok: false, code: "room_preview_unavailable" });
      }
    } finally { beta.host.core.previewInvite = old; }
  });
}

test("不让旧目录响应、错误桌规、超额人数和非数值买入启用确认", () => {
  const good = expected("zhajinhua", 2, 3, true);
  assert.deepEqual(previewInfo(good, catalog), { game: catalog[1], max: 3, occupied: 2, active: true, full: false, amount: 200 });
  assert.equal(previewInfo({ ...good, max_seats: 2 }, catalog).full, true);
  for (const bad of [null, catalog, ...[{ rules_version: "unknown" }, { game_id: "holdem" }, { max_seats: 5 },
    { occupied: 4 }, { occupied: 0 }, { occupied: 2.5 }, { hand_active: "no" }, { buy_in: "100" },
    { buy_in: 0 }].map(patch => ({ ...good, ...patch }))]) assert.equal(previewInfo(bad, catalog), null);
});

