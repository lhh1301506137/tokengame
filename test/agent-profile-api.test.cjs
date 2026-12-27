"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const { LocalAgent } = require("../src/agent/server.cjs");
const { resolveAiProfile } = require("../src/shared/ai-profile.cjs");
const { SeatAiStore } = require("../src/authority/seat-ai-store.cjs");
const { AGENT_LIMITS, AGENT_POLICY_VERSION } = require("../src/shared/agent-protocol.cjs");
const ORIGIN = "https://profile.example";
const content = (name = "贾维斯") => ({ global: { name, avatar: "AI", persona: "私人策略配置，不是公共聊天。" },
  games: { holdem: { identity: { name: null, avatar: null, persona: null },
    behavior: { mode: "default", max_public_speeches_per_hand: 6, max_wait_ms: 25_000 } } } });

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-profile-api-"));
  let now = Date.now(), calls = 0;
  const create = () => new LocalAgent({ stateDirectory: directory, port: 0 }, {
    now: () => now, fetchImpl: async () => { calls++; throw new Error("no table call allowed"); },
    driverFactory: () => { calls++; throw new Error("no driver allowed"); },
  });
  let agent = create();
  t.after(async () => {
    await agent.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await agent.start();
  async function send(route, body, grant = {}, raw = false) {
    const r = await fetch(agent.origin + route, { method: "POST", headers: {
      Origin: grant.origin ?? ORIGIN, "content-type": "application/json", "x-tokengold-agent-protocol": "1",
      ...(grant.auth ? { Authorization: grant.auth } : {}),
    }, body: raw ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  }
  async function authorize(origin = ORIGIN) {
    const verifier = randomBytes(32).toString("base64url");
    agent.device.approve(origin); // Synthetic local approval; grant exchange uses the real HTTP path.
    const pair = await send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1",
      request_id: randomUUID(), code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      challenge_method: "S256" }, { origin });
    assert.equal(pair.status, 200);
    const grant = await send(`/v1/pairings/${pair.body.pairing_id}/complete`, {
      schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: verifier,
    }, { origin });
    assert.equal(grant.status, 200);
    return { origin, auth: `TokenGold ${grant.body.grant_id}.${verifier}` };
  }
  async function request(grant, operation, extra) {
    const c = await send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1",
      request_id: randomUUID(), operation }, grant);
    assert.equal(c.status, 200);
    return { schema: `tokengold.agent.${operation}.v1`, operation_id: randomUUID(),
      challenge_id: c.body.challenge_id, nonce: c.body.nonce, ...extra };
  }
  const read = (grant) => send("/v1/profile/read", { schema: "tokengold.agent.profile.read.v1", request_id: randomUUID() }, grant);
  const save = async (grant, value, revision) => send("/v1/profile/save", await request(grant, "profile.save",
    { content: value, expected_revision: revision }), grant);
  return { get agent() { return agent; }, directory, send, authorize, request, read, save,
    advance: (ms) => { now += ms; }, calls: () => calls,
    async restart() { assert.equal((await agent.stop()).cleanup_ok, true); agent = create(); await agent.start(); } };
}

test("已批准来源读取空档案不创建文件、不启动宿主或触碰牌桌", async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  const r = await f.read(grant);
  assert.deepEqual(r, { status: 200, body: { ok: true, schema: "tokengold.agent.profile.result.v1", profile: null } });
  assert.equal(fs.existsSync(path.join(f.directory, "ai-profile.json")), false);
  assert.equal(f.calls(), 0);
});

test("保存和同操作重放只写一版；新保存后旧回执拒收；恢复创建新版", async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  const first = await f.request(grant, "profile.save", { content: content(), expected_revision: 0 });
  const saved = await f.send("/v1/profile/save", first, grant);
  assert.equal(saved.status, 200); assert.equal(saved.body.profile.revision, 1);
  assert.deepEqual(await f.send("/v1/profile/save", first, grant), saved);
  assert.equal((await f.read(grant)).body.profile.revision, 1);
  const changed = await f.save(grant, content("Kitty"), 1);
  assert.equal(changed.status, 200); assert.equal(changed.body.profile.revision, 2);
  assert.equal(changed.body.profile.profile_id, saved.body.profile.profile_id);
  assert.deepEqual(await f.send("/v1/profile/save", first, grant), {
    status: 409, body: { ok: false, code: "agent_profile_conflict" },
  });
  const restore = await f.request(grant, "profile.restore", { revision: 1, expected_revision: 2 });
  const restored = await f.send("/v1/profile/restore", restore, grant);
  assert.equal(restored.status, 200); assert.equal(restored.body.profile.revision, 3);
  assert.deepEqual(restored.body.profile.content, content());
  assert.deepEqual(await f.send("/v1/profile/restore", restore, grant), restored);
  assert.equal((await f.save(grant, content("旧窗口"), 1)).body.code, "agent_profile_conflict");
  assert.equal((await f.read(grant)).body.profile.revision, 3);
  assert.equal(f.calls(), 0);
});

test("按需只读一版，要求当前档案和来源授权，不恢复、不改账、不触发模型", async t => {
  const f = await fixture(t), grant = await f.authorize();
  const one = (await f.save(grant, content("旧搭档"), 0)).body.profile;
  const two = (await f.save(grant, content("新搭档"), 1)).body.profile;
  const file = path.join(f.directory, "ai-profile.json"), before = fs.readFileSync(file);
  const body = { schema: "tokengold.agent.profile.read.v2", request_id: randomUUID(),
    profile_id: two.profile_id, expected_revision: 2, revision: 1 };
  const read = (data, auth = grant) => f.send("/v1/profile/read", { ...body, ...data }, auth);
  assert.deepEqual((await read({})).body.profile, one);
  for (const revision of [0, -1, 3, 0.2, "1", null]) assert.equal((await read({ revision })).status, 400);
  for (const extra of [{ profile_id: randomUUID() }, { expected_revision: 1 }]) {
    assert.deepEqual(await read(extra), { status: 409, body: { ok: false, code: "agent_profile_conflict" } });
  }
  assert.equal((await read({ details: true })).status, 400);
  assert.equal((await read({}, {})).status, 403);
  assert.equal((await read({}, { ...grant, origin: "https://other.example" })).status, 403);
  assert.deepEqual((await f.read(grant)).body.profile, two);
  f.advance(AGENT_LIMITS.grantMs + 1);
  assert.equal((await read({})).status, 403);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(f.calls(), 0);
});

test("并发相同预期版本只能有一个提交，内容不同的同操作不能覆盖", async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  const a = await f.request(grant, "profile.save", { content: content("甲"), expected_revision: 0 });
  const b = await f.request(grant, "profile.save", { content: content("乙"), expected_revision: 0 });
  const replies = await Promise.all([f.send("/v1/profile/save", a, grant), f.send("/v1/profile/save", b, grant)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const winner = replies[0].status === 200 ? a : b;
  assert.equal((await f.send("/v1/profile/save", { ...winner, content: content("篡改") }, grant)).body.code,
    "agent_operation_conflict");
  assert.equal((await f.read(grant)).body.profile.revision, 1);
});

test("来源授权不被档案身份替代；批准另一来源后共享同一本机档案", async (t) => {
  const f = await fixture(t), a = await f.authorize(), b = await f.authorize("https://other.example");
  assert.equal((await f.read()).status, 403);
  const op = await f.request(a, "profile.save", { content: content(), expected_revision: 0 });
  assert.equal((await f.send("/v1/profile/save", op, b)).body.code, "agent_challenge_rejected");
  assert.equal((await f.send("/v1/profile/save", op, { ...a, origin: b.origin })).body.code, "agent_grant_rejected");
  const saved = await f.send("/v1/profile/save", op, a);
  assert.equal(saved.status, 200);
  assert.deepEqual((await f.read(b)).body.profile, saved.body.profile);
  const unauth = await f.read({ origin: "https://unapproved.example" });
  assert.equal(unauth.status, 403);
  assert.doesNotMatch(JSON.stringify(unauth.body), /贾维斯|私人策略|profile_id|persona/);
  const status = await f.send("/v1/status", { schema: "tokengold.agent.status.request.v1", request_id: randomUUID() }, a);
  assert.doesNotMatch(JSON.stringify(status.body), /贾维斯|私人策略|profile_id|persona/);
});

test("Agent 重启不丢身份和修订，但必须重新取得来源 grant", async (t) => {
  const f = await fixture(t), old = await f.authorize();
  const saved = await f.save(old, content(), 0);
  assert.equal(saved.status, 200);
  await f.restart();
  assert.equal((await f.read(old)).status, 403);
  const current = await f.authorize();
  assert.deepEqual((await f.read(current)).body.profile, saved.body.profile);
  assert.equal(f.calls(), 0);
});

test("档案HTTP到有效配置再到权威的接口衔接：覆盖、房间收紧、截止和隐私", async (t) => {
  // Deliberate test-only mapping: the ordinary UI/human command/runner is not wired yet.
  const f = await fixture(t), grant = await f.authorize(), input = content();
  input.games.holdem.identity.name = "德扑助手";
  input.games.holdem.behavior = { mode: "custom", max_public_speeches_per_hand: 12, max_wait_ms: 1000 };
  assert.equal((await f.save(grant, input, 0)).status, 200);
  const profile = (await f.read(grant)).body.profile, resolved = resolveAiProfile(profile, "holdem");
  assert.equal(resolved.identity.persona, input.global.persona);
  let now = 1000, seq = 0;
  const table = new SeatAiStore({ now: () => now, idFactory: () => String(++seq) });
  table.registerSeat({ seatId: "a", playerId: "player-a" });
  table.confirmDefaultPublicScope({ seatId: "a", roomBindingId: "room", tableRulesVersion: "v1", acknowledged: true });
  const accepted = table.configureSeatAi({ seatId: "a", expectedRevision: 0, configuration: {
    name: resolved.identity.name, avatar: resolved.identity.avatar,
    maxPublicPerHand: resolved.behavior.max_public_speeches_per_hand, responseTimeoutMs: resolved.behavior.max_wait_ms,
  } });
  assert.equal(accepted.configuration.max_public_per_hand, 8);
  assert.equal(accepted.configuration.name, "德扑助手");
  const begin = () => {
    const intent = table.notifyDomainEvent({ type: "BET", eventId: `source-${++seq}`, payload: {} })[0];
    return table.startEvaluation({ seatId: "a", intentId: intent.intent_id }).payload.turn_id;
  };
  const finish = (turnId) => table.resolveEvaluation({ seatId: "a", turnId, decision: "public_speech", text: "收到。",
    roomBindingId: "room", tableRulesVersion: "v1" });
  const turn = begin();
  assert.equal(table.evaluationContext("a", turn).response_deadline_at, 2000);
  now = 1999;
  const published = finish(turn);
  assert.equal(published.type, "AI_PUBLIC_SPEECH");
  assert.deepEqual(published.payload.ai_identity, { name: "德扑助手", avatar: "AI" });
  now = 6000;
  const late = begin(); now += 1000;
  assert.equal(finish(late).payload.reason, "response_timeout");
  assert.equal(table.seatState("a").ai_published_this_hand, 1);
  const publicText = JSON.stringify(table.publicTimeline());
  assert.equal(publicText.includes(profile.profile_id), false);
  assert.equal(publicText.includes(input.global.persona), false);
  assert.equal(f.calls(), 0);
});

test("到期授权拒绝档案读写和旧成功回执，落盘内容不变", async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  const op = await f.request(grant, "profile.save", { content: content(), expected_revision: 0 });
  assert.equal((await f.send("/v1/profile/save", op, grant)).status, 200);
  const before = fs.readFileSync(path.join(f.directory, "ai-profile.json"));
  f.advance(AGENT_LIMITS.grantMs);
  assert.equal((await f.read(grant)).status, 403);
  assert.equal((await f.send("/v1/profile/save", op, grant)).status, 403);
  assert.deepEqual(fs.readFileSync(path.join(f.directory, "ai-profile.json")), before);
});

test("未知字段、坏正文和非法UTF8不被规范化为成功写入", async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  const bad = content(); bad.global.command = "do-not-execute";
  assert.equal((await f.save(grant, bad, 0)).body.code, "agent_profile_invalid");
  const op = await f.request(grant, "profile.save", { content: content(), expected_revision: 0 });
  assert.equal((await f.send("/v1/profile/save", { ...op, path: "should-not-write" }, grant)).body.code, "agent_invalid_request");
  const raw = Buffer.from(JSON.stringify(op).replace("贾维斯", "BADUTF8"));
  const pos = raw.indexOf("BADUTF8"); raw[pos] = 0xc3; raw[pos + 1] = 0x28;
  assert.equal((await f.send("/v1/profile/save", raw, grant, true)).body.code, "agent_invalid_request");
  assert.equal((await f.read(grant)).body.profile, null);
  assert.equal((await f.send("/v1/profile/save", op, grant)).status, 200, "无效体没有消耗合法挑战");
});

test("损坏档案不会被读取或保存当作空槽，错误不泄漏记录", async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  const file = path.join(f.directory, "ai-profile.json"), raw = '{"private":"INVALID_PRIVATE_CONTENT"}';
  fs.writeFileSync(file, raw);
  const read = await f.read(grant), save = await f.save(grant, content(), 0);
  assert.equal(read.status, 503); assert.equal(save.status, 503);
  assert.doesNotMatch(JSON.stringify([read, save]), /INVALID_PRIVATE_CONTENT|贾维斯|directory|ai-profile.json/);
  assert.equal(fs.readFileSync(file, "utf8"), raw);
  assert.equal(f.calls(), 0);
});

for (const [operation, field, expectedCode, expectedStatus] of [
  ["profile.save", "content", "agent_profile_invalid", 400],
  ["profile.save", "expected_revision", "agent_profile_invalid", 400],
  ["profile.restore", "revision", "agent_profile_invalid", 400],
  ["profile.save", "nonce", "agent_challenge_rejected", 403],
]) test(`指纹前拒绝深层${operation}/${field}，不成为内部错误或消耗挑战`, async (t) => {
  const f = await fixture(t), grant = await f.authorize();
  await f.save(grant, content(), 0);
  const before = fs.readFileSync(path.join(f.directory, "ai-profile.json"));
  const extra = operation === "profile.save" ? { content: content(), expected_revision: 1 }
    : { revision: 1, expected_revision: 1 };
  const op = await f.request(grant, operation, extra);
  const nested = '{"x":'.repeat(5000) + "0" + "}".repeat(5000);
  const raw = JSON.stringify({ ...op, [field]: "DEEPLY_NESTED" }).replace('"DEEPLY_NESTED"', nested);
  assert.ok(Buffer.byteLength(raw) < AGENT_LIMITS.bodyBytes);
  const route = `/v1/profile/${operation.split(".")[1]}`;
  assert.deepEqual(await f.send(route, raw, grant, true), { status: expectedStatus, body: { ok: false, code: expectedCode } });
  assert.deepEqual(fs.readFileSync(path.join(f.directory, "ai-profile.json")), before);
  assert.equal((await f.send(route, op, grant)).status, 200, "纠正输入后原挑战仍可使用");
  assert.equal(f.calls(), 0);
});

for (const oldPolicy of [1, 2]) test(`策略${oldPolicy}批准不能自动获得新权限，重新本机确认只恢复当前来源`, async (t) => {
  const f = await fixture(t);
  f.agent.device.save({ schema: "tokengold.agent.device.v1", policy_version: oldPolicy, enabled: true,
    approved_origins: [ORIGIN, "https://old-other.example"] });
  await f.restart();
  assert.equal(AGENT_POLICY_VERSION, 3);
  assert.equal(f.agent.device.approved(ORIGIN), false);
  const file = path.join(f.directory, "device.json"), before = fs.readFileSync(file);
  const verifier = randomBytes(32).toString("base64url");
  const pair = await f.send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1", request_id: randomUUID(),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), challenge_method: "S256" });
  assert.equal(pair.status, 200); assert.equal(pair.body.state, "pending_local_approval");
  const completeRoute = `/v1/pairings/${pair.body.pairing_id}/complete`;
  const completeBody = { schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: verifier };
  assert.equal((await f.send(completeRoute, completeBody)).status, 409);
  assert.deepEqual(fs.readFileSync(file), before, "检查/申请不静默升级已有批准");
  const page = await fetch(pair.body.approval_url);
  const html = await page.text();
  assert.match(html, /读取、保存和恢复本机 AI 基础档案/);
  assert.match(html, /自动接入你的本席 AI/);
  assert.match(html, /公开回复并消耗宿主额度/);
  const csrf = JSON.parse(html.match(/const csrf=("[^"]+")/)[1]);
  const decision = await fetch(`${f.agent.origin}/v1/local/pairings/${pair.body.pairing_id}/decision`, {
    method: "POST", headers: { Origin: f.agent.origin, "content-type": "application/json",
      "x-tokengold-agent-protocol": "1", Cookie: page.headers.get("set-cookie").split(";")[0] },
    body: JSON.stringify({ csrf_token: csrf, decision: "approve" }),
  });
  assert.equal(decision.status, 200); await decision.json();
  const completed = await f.send(completeRoute, completeBody);
  assert.equal(completed.status, 200);
  const grant = { origin: ORIGIN, auth: `TokenGold ${completed.body.grant_id}.${verifier}` };
  assert.equal((await f.read(grant)).status, 200);
  assert.equal(f.agent.device.approved(ORIGIN), true);
  assert.equal(f.agent.device.approved("https://old-other.example"), false);
  assert.equal(f.calls(), 0);
});
