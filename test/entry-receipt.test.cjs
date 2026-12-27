"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { startBeta } = require("../src/run-beta.cjs");
const { entryReceipt } = require("../web/table/room-tools.js");

const digest = key => crypto.createHash("sha256").update(key).digest("hex");
const random = () => crypto.randomBytes(32).toString("hex");
const slot = "tokengold.table.receipt.v1";

test("查找标记仅留摘要和时间，过期、时钟回退、坏记录与禁用存储均安全降级", async () => {
  const data = new Map();
  const storage = () => ({ getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) });
  let now = 50_000;
  const create = () => entryReceipt({ storage, now: () => now });
  const tab = create();
  assert.equal(tab.read(), null);
  assert.equal(await tab.mark("short"), null);
  assert.equal(data.size, 0);
  const key = "entry-" + crypto.randomUUID();
  assert.equal(await tab.mark(key), digest(key));
  assert.equal(data.size, 1);
  assert.deepEqual(JSON.parse(data.get(slot)), { at: now, ref: digest(key) });
  now += 119_999;
  assert.equal(create().read(), digest(key));
  now++;
  assert.equal(create().read(), null);
  assert.equal(data.size, 0);
  await tab.mark(key);
  now--;
  assert.equal(tab.read(), null);
  for (const bad of ["oops", "false", "{}", JSON.stringify({ at: now, ref: "short" }),
    JSON.stringify({ at: now, ref: digest(key), extra: true })]) {
    data.set(slot, bad); assert.equal(create().read(), null);
    assert.equal(data.size, 0);
  }
  const memory = entryReceipt({ storage: () => { throw Error("unavailable"); } });
  assert.equal(await memory.mark(key), digest(key));
  assert.equal(memory.read(), digest(key));
  memory.clear();
  assert.equal(memory.read(), null);
  assert.equal(await entryReceipt({ storage, crypto: null }).mark(key), null);
});

async function scenario(t) {
  const beta = await startBeta({ env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "" }, walletFile: ":memory:" });
  t.after(() => beta.close());
  const post = async (route, body, status = 200) => {
    const response = await fetch(beta.origin + "/api/" + route, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, route + " " + (result.code || "unexpected"));
    return result;
  };
  const entry = async () => {
    const profile_key = random(), entry_key = "entry-" + crypto.randomUUID();
    await post("player/read", { profile_key });
    return { profile_key, entry_key, without_ai: true };
  };
  const receipt = ({ profile_key, entry_key }) => post("room/receipt", { profile_key, receipt_ref: digest(entry_key) });
  return { beta, post, entry, receipt };
}

test("查入座只返回本次未确认的原会话，不入桌、不续租、不交付房间凭据，支持建房和加入", async t => {
  const { beta, post, entry, receipt } = await scenario(t);
  const a = await entry(), b = await entry();
  const none = { ok: true, session_token: null };
  assert.deepEqual(await receipt(a), none);
  assert.equal(beta.host.sessions.size, 0);
  const host = await post("room/create", a);
  const join = { ...b, invite_code: host.invite_code };
  const guest = await post("room/join", join);
  for (const [intent, other, result] of [[a,b,host],[b,a,guest]]) {
    const s = beta.host.sessions.get(result.session_token);
    const before = [...s.last_seen];
    const answer = { ok: true, session_token: s.token };
    assert.deepEqual(await receipt(intent), answer);
    assert.deepEqual(await receipt(intent), answer);
    assert.deepEqual(await receipt({ ...intent, profile_key: other.profile_key }), none);
    assert.deepEqual(await receipt({ ...intent, entry_key: random() }), none);
    assert.deepEqual([...s.last_seen], before);
    assert.equal(s.connections.size, 1);
    const player = (await post("player/read", { profile_key: intent.profile_key })).player;
    assert.equal(player.balance, 800);
    assert.equal(player.table_chips, 200);
  }
  const malformed = { profile_key: a.profile_key, receipt_ref: digest(a.entry_key) };
  for (const body of [{}, { ...malformed, receipt_ref: a.entry_key }, { ...malformed, profile_key: "abc" },
    { ...malformed, player_id: "a" }]) {
    assert.equal((await post("room/receipt", body, 400)).code, "invalid_field");
  }
  await post("action", { session_token: host.session_token, command: "room.confirm_public_scope", params: { acknowledged: true } });
  assert.deepEqual(await receipt(a), none);
  await post("room/create", a);
  assert.deepEqual(await receipt(a), none, "重放不应复活已确认的查找标记");
  await post("action", { session_token: guest.session_token, command: "seat.leave", params: {} });
  assert.deepEqual(await receipt(b), none);
});

test("查询时间以协调器为准，窗口两端严格，未带档案的玩家不能靠同名取回会话", async t => {
  const { beta, post, entry, receipt } = await scenario(t);
  const a = await entry();
  const host = await post("room/create", a);
  const b = await entry();
  assert.equal((await post("room/join", { entry_key: b.entry_key, player_id: "Guest", invite_code: host.invite_code }, 409)).code,
    "room_wallet_mismatch");
  await post("room/create", { entry_key: b.entry_key, player_id: "Guest" });
  assert.equal((await receipt(b)).session_token, null);
  const session = beta.host.sessions.get(host.session_token);
  const opened = session.opened_at;
  const time = beta.host.now;
  try {
    for (const delta of [-1, 0, 119999, 120000]) {
      beta.host.now = () => opened + delta;
      assert.equal((await receipt(a)).session_token, delta >= 0 && delta < 120000 ? host.session_token : null);
    }
  } finally { beta.host.now = time; }
});
