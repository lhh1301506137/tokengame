"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { once } = require("node:events");
const http = require("node:http");
const { startBeta } = require("../src/run-beta.cjs");
const { MODEL_COMMAND_TOKEN_HEADER } = require("../src/host/table-web-host.cjs");
const { requestEnvelope } = require("../src/contract/adapter-contract.cjs");

const configured = "https://FRIENDS.example:443/";
const publicOrigin = "https://friends.example";

async function fixture(t, publicAddress = "") {
  const beta = await startBeta({
    walletFile: ":memory:",
    env: { TOKENGAME_WEB_PORT: "0", TOKENGAME_MODEL_ADAPTER: "", TOKENGAME_PUBLIC_ORIGIN: publicAddress },
  });
  t.after(() => beta.close());
  assert.match(beta.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  // 只向回环端口发请求。使用原生 http 以确保伪造的 Host 头实际送达。
  async function api(route, body, status = 200, headers = {}) {
    const request = http.request(beta.origin + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", host: "wrong.invalid",
        forwarded: "host=other.invalid;proto=https", "x-forwarded-host": "third.invalid",
        "x-forwarded-proto": "https", ...headers },
    });
    const pending = once(request, "response");
    request.end(JSON.stringify(body));
    const [response] = await pending;
    let text = "";
    for await (const chunk of response.setEncoding("utf8")) text += chunk;
    assert.equal(response.statusCode, status, route);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.ok(!text.includes(".invalid"), "不得从代理头推断邀请地址");
    return JSON.parse(text);
  }
  async function entry() {
    const profile_key = randomBytes(32).toString("hex");
    await api("player/read", { profile_key });
    return { profile_key, entry_key: randomUUID() };
  }
  return { api, entry };
}

for (const address of ["", configured]) {
  test((address ? "已配置 HTTPS " : "仅回环") + "时，建房、重放及恢复带同一站点码，地址只取显式配置", async t => {
    const { api, entry } = await fixture(t, address);
    const catalog = await api("games");
    assert.match(catalog.invitation_site, /^[0-9a-f]{12}$/);
    assert.equal(catalog.invite_https_configured, Boolean(address));
    assert.deepEqual(Object.keys(catalog).sort(), ["games", "invitation_site", "invite_https_configured", "ok"]);
    const input = { ...await entry(), invite_origin: "https://body.invalid", invitation_site: "spoofed" };
    const host = await api("room/create", input);
    const replay = await api("room/create", input);
    const resumed = await api("session/resume", { session_token: host.session_token });
    const another = await api("room/create", await entry());
    assert.ok(host.invite_code && another.invite_code && another.invite_code !== host.invite_code);
    for (const result of [host, replay, resumed, another]) {
      assert.equal(result.invitation_site, catalog.invitation_site);
      if (address) assert.equal(result.invite_origin, publicOrigin);
      else assert.equal(Object.hasOwn(result, "invite_origin"), false);
    }
    for (const result of [replay, resumed]) {
      assert.ok(result.session_token === host.session_token && result.invite_code === host.invite_code);
    }
    const again = await api("games");
    assert.deepEqual(again, catalog);
    assert.ok(!JSON.stringify(again).includes("friends.example"));
    const fresh = await fixture(t, address);
    assert.notEqual((await fresh.api("games")).invitation_site, catalog.invitation_site);
  });
}

test("预览或落座前转发切换则拒绝，不占座、不消费入座键", async t => {
  const { api, entry } = await fixture(t, configured);
  const { invite_code, invitation_site } = await api("room/create", await entry());
  const body = { ...await entry(), invite_code };
  const header = id => ({ "x-tokengold-invitation-site": id });
  for (const id of ["invalid", "000000000000" === invitation_site ? "111111111111" : "000000000000"]) {
    for (const [route, request] of [["room/preview", { invite_code }], ["room/join", body]]) {
      const response = await api(route, request, 409, header(id));
      assert.deepEqual(response, { ok: false, code: "invite_site_changed" });
    }
  }
  assert.equal((await api("room/preview", { invite_code }, 200, header(invitation_site))).preview.occupied, 1);
  assert.ok((await api("room/join", body, 200, header(invitation_site))).session_token);
});

test("公开短码不授予入座或恢复权限，访客、查找回执、健康检查与人机投影不含邀请材料", async t => {
  const { api, entry } = await fixture(t, configured);
  const input = await entry();
  const host = await api("room/create", input);
  const { invitation_site, invite_code, session_token } = host;
  function check(result) {
    const text = JSON.stringify(result);
    for (const value of [invitation_site, invite_code, "friends.example", '"invite_code"', '"invite_origin"',
      '"invitation_site"', '"invite_https_configured"']) {
      assert.ok(!text.includes(value), "邀请信息出现在非建房者接口中");
    }
  }
  check(await api("health"));
  check(await api("room/preview", { invite_code }));
  check(await api("session/resume", { session_token: invitation_site }, 403));
  const receipt = await api("room/receipt", {
    profile_key: input.profile_key, receipt_ref: createHash("sha256").update(input.entry_key).digest("hex"),
  });
  assert.ok(receipt.session_token === session_token);
  check(receipt);
  const join = { ...await entry(), invite_code };
  check(await api("room/join", { ...join, invite_code: invitation_site }, 403));
  const guest = await api("room/join", join);
  check(guest);
  check(await api("room/join", join));
  check(await api("session/resume", { session_token: guest.session_token, invite_code, invitation_site, invite_origin: publicOrigin }));
  for (const seat of [host, guest]) {
    check(await api("action", { session_token: seat.session_token, command: "room.confirm_public_scope", params: { acknowledged: true } }));
    const view = await api("view", { session_token: seat.session_token });
    assert.ok(view.view.room);
    check(view);
  }
  const { connection } = await api("model/bind", { session_token, acknowledged: true, binding_request_id: randomUUID() });
  assert.equal(connection.table_origin, publicOrigin);
  check(await api("model/command", requestEnvelope("view.projection", {}), 403,
    { [MODEL_COMMAND_TOKEN_HEADER]: invitation_site }));
  const model = (command, params = {}) => api("model/command", requestEnvelope(command, params), 200,
    { [MODEL_COMMAND_TOKEN_HEADER]: connection.model_token });
  const projection = await model("view.projection");
  assert.ok(projection.result);
  check(projection);
  check(await api("action", { session_token, command: "chat.say", params: { text: "本席测试", idempotency_key: randomUUID() } }));
  const pending = await model("ai.take_intents");
  check(pending);
  const started = await model("ai.start", { intent_id: pending.result.intents[0].intent_id });
  assert.equal(started.result.model_context.seat_id, host.seat_id);
  check(started);
});
