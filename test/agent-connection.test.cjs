"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { LocalAgent } = require("../src/agent/server.cjs");

const TABLE_ORIGIN = "http://127.0.0.1:7802";
const json = (value) => JSON.stringify(value);

async function approvePair(agent, approvalUrl, decision = "approve") {
  const page = await fetch(approvalUrl);
  assert.equal(page.status, 200);
  const html = await page.text();
  const csrf = JSON.parse(html.match(/const csrf=("(?:[^"\\]|\\.)*")/)[1]);
  const cookie = page.headers.get("set-cookie").split(";")[0];
  const id = new URL(approvalUrl).pathname.split("/").pop();
  const response = await fetch(`${agent.origin}/v1/local/pairings/${id}/decision`, {
    method: "POST",
    headers: {
      Origin: agent.origin,
      Cookie: cookie,
      "content-type": "application/json",
      "x-tokengold-agent-protocol": "1",
    },
    body: json({ csrf_token: csrf, decision }),
  });
  assert.equal(response.status, 200);
}

function agentFetch(agent) {
  return (input, options = {}) => fetch(input, {
    ...options,
    headers: {
      ...(options.headers ?? {}),
      Origin: TABLE_ORIGIN,
    },
  });
}

test("API 搭档只在本机已授权的连接中显示型号，失败提示可操作且不自动补发", async t => {
  const { createApiDriverFactory } = require("../src/run-api-agent.cjs");
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const endpoint = "https://example.invalid/v1/chat/completions", apiKey = "synthetic-credential-55";
  const model = "org/" + "i".repeat(96);
  assert.throws(() => createApiDriverFactory({ endpoint, apiKey, model: model + "x" }));
  assert.throws(() => createApiDriverFactory({ endpoint, apiKey: apiKey + "。", model }));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-api-errors-"));
  let reply, requests = 0;
  const driverFactory = createApiDriverFactory({ endpoint, apiKey, model }, { fetchImpl: async () => {
    requests++;
    return reply();
  } });
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 }, { driverFactory });
  await agent.start(); agent.device.approve(TABLE_ORIGIN);
  const controller = () => new AgentConnection({ agentOrigin: agent.origin, fetchImpl: agentFetch(agent) });
  const client = controller(), other = controller();
  t.after(async () => {
    client.close(); other.close(); await agent.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const sample = (status, reason) => () => new Response(reason ? json({
    choices: [{ finish_reason: reason, message: { role: "assistant", content: "不应采用" } }],
  }) : apiKey + " " + endpoint, { status, headers: { "Content-Type": "application/json" } });
  for (const [respond, hint] of [
    [sample(401), /密钥/], [sample(403), /权限/], [sample(404), /地址/],
    [sample(429), /频率/], [sample(503), /网络/], [sample(200), /格式/],
    [sample(200, "length"), /不完整/], [sample(200, "tool_calls"), /格式/],
  ]) {
    const before = requests;
    reply = respond;
    await client.connect();
    assert.equal(client.snapshot().companion?.host, "api");
    assert.equal(client.snapshot().companion.settings.model, model);
    if (before === 0) {
      await other.authorize();
      assert.equal(other.snapshot().approved, true);
      assert.equal(other.snapshot().companion, null);
      assert.ok(!json(other.snapshot()).includes(model));
    }
    assert.equal(requests, before);
    await client.testAiResponse();
    const view = client.snapshot();
    assert.equal(requests, before + 1);
    assert.equal(view.deviceAiReady, false);
    assert.ok(!json(view).includes(apiKey) && !json(view).includes(endpoint));
    assert.match(view.error, hint);
  }
});

test("managed capacity is actionable in the UI module and never automatically retried", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-managed-message-")); let connects = 0;
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 }, { driverFactory: () => ({
    async connect() { connects++; throw Object.assign(new Error("not for UI"), { driverError: true, code: "driver_host_failed", host_code: "app_server_managed_capacity" }); },
    async evaluate() {}, async testAiResponse() {}, status: () => ({ state: "failed" }), async close() { return { cleanup_ok: true }; },
  }) });
  await agent.start(); agent.device.approve(TABLE_ORIGIN);
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const connection = new AgentConnection({ agentOrigin: agent.origin, fetchImpl: agentFetch(agent) });
  t.after(async () => { connection.close(); await agent.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  await connection.connect(); assert.equal(connects, 1); assert.equal(connection.snapshot().deviceDriverReady, false);
  assert.match(connection.snapshot().error, /回执已满/); assert.match(connection.snapshot().error, /07-Maintenance\.cmd/);
  assert.doesNotMatch(connection.snapshot().error, /npm|archive-confirmed/);
  assert.equal(connection.snapshot().error.includes("not for UI"), false); assert.equal(connects, 1);
});

test("设置页 Agent 连接模块只在显式调用时访问本机，并完成配对、状态检查和断开", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-connection-"));
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 });
  await agent.start();
  t.after(async () => {
    await agent.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  let calls = 0;
  const connection = new AgentConnection({
    agentOrigin: agent.origin,
    fetchImpl: async (input, options) => {
      calls += 1;
      return agentFetch(agent)(input, options);
    },
  });
  t.after(() => connection.close());
  assert.equal(calls, 0);
  assert.deepEqual(connection.snapshot(), {
    state: "idle", busy: false, reachable: false, approved: false, seat: "unknown",
    checkedAt: null, error: "", approvalUrl: null, driverReady: false, aiReady: false,
    hostState: "unknown", deviceConnection: false, deviceDriverReady: false, deviceAiReady: false, companion: null, privateTest: null,
    canDisconnect: false, canSelectAgent: true, deviceUrl: `${agent.origin}/`,
    profileRevision: null, seatProfileRevision: null, canRevokeSeat: false, seatSlotOccupied: false,
    autoSeatBinding: false, seatRecovery: false, statusRetryPending: false,
  });

  await connection.check();
  assert.equal(calls, 1);
  assert.equal(connection.snapshot().state, "available");
  assert.equal(connection.snapshot().companionCards, true);
  assert.equal(connection.snapshot().approved, false);

  await connection.connect();
  const pending = connection.snapshot();
  assert.equal(pending.state, "approval_required");
  assert.equal(pending.canSelectAgent, false);
  assert.match(pending.approvalUrl, new RegExp(`^${agent.origin}/pair/`));
  await approvePair(agent, pending.approvalUrl);
  await connection.waitForApproval();
  const authorized = connection.snapshot();
  assert.equal(authorized.state, "authorized");
  assert.equal(authorized.approved, true);
  assert.equal(authorized.canSelectAgent, false);
  assert.equal(authorized.driverReady, false);
  assert.equal(authorized.aiReady, false);
  assert.equal(authorized.seat, "inactive");

  await connection.check();
  assert.equal(connection.snapshot().state, "authorized");
  await connection.disconnect();
  assert.equal(connection.snapshot().state, "disconnected");
  assert.equal(connection.snapshot().approved, false);
  assert.equal(connection.snapshot().canDisconnect, false);
  assert.equal(connection.snapshot().canSelectAgent, true);
  connection.close();
});

test("Agent 连接模块拒绝不兼容的版本能力", async () => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const connection = new AgentConnection({
    fetchImpl: async () => new Response(JSON.stringify({
      ok: true, schema: "tokengold.agent.discovery.v1", protocol: { min: 1, max: 1 }, agent_version: "x",
      boot_id: "00000000-0000-4000-8000-000000000000", origin_state: "approved",
      capabilities: { seat_activation: true, driver: false, ai_test: true },
    }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  await connection.check();
  assert.equal(connection.snapshot().state, "error");
  assert.equal(connection.snapshot().error, "本机助手版本与页面不兼容，请更新后重试。");
  connection.close();
});

test("连接检查过期后不继续显示绿色，取消也不会让迟到响应恢复状态", async () => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  let now = 1_000;
  const timers = [];
  const discovery = {
    ok: true, schema: "tokengold.agent.discovery.v1", protocol: { min: 1, max: 1 },
    agent_version: "0.1.0", boot_id: "00000000-0000-4000-8000-000000000000",
    origin_state: "approval_required",
    capabilities: { seat_activation: true, driver: false, ai_test: false },
  };
  const connection = new AgentConnection({
    now: () => now,
    setTimeoutImpl: (fn, ms) => { const entry = { fn, ms, cleared: false }; timers.push(entry); return entry; },
    clearTimeoutImpl: (entry) => { if (entry) entry.cleared = true; },
    fetchImpl: async () => new Response(JSON.stringify(discovery), {
      status: 200, headers: { "content-type": "application/json" },
    }),
  });
  await connection.check();
  assert.equal(connection.snapshot().state, "available");
  assert.ok(timers.some((timer) => timer.ms >= 30_000));
  const freshness = timers.find((timer) => timer.ms >= 30_000);
  now += freshness.ms;
  freshness.fn();
  assert.equal(connection.snapshot().state, "stale");
  assert.equal(connection.snapshot().reachable, false);
  assert.equal(connection.snapshot().approved, false);

  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const delayed = new AgentConnection({
    fetchImpl: () => pending,
  });
  const checking = delayed.check();
  delayed.cancel("用户停止");
  release(new Response(JSON.stringify(discovery), {
    status: 200, headers: { "content-type": "application/json" },
  }));
  await checking;
  assert.equal(delayed.snapshot().state, "idle");
  assert.equal(delayed.snapshot().error, "用户停止");
  connection.close(); delayed.close();
});

const DISCOVERY = {
  ok: true, schema: "tokengold.agent.discovery.v1", protocol: { min: 1, max: 1 },
  agent_version: "0.1.0", boot_id: "00000000-0000-4000-8000-000000000000",
  origin_state: "approval_required",
  capabilities: { seat_activation: true, driver: false, ai_test: false },
};
const response = (value, status = 200) => new Response(JSON.stringify(value), { status,
  headers: { "content-type": "application/json" } });
const settle = () => new Promise((resolve) => setImmediate(resolve));

const PROFILE_ID = "00000000-0000-4000-8000-000000000099";
async function profileClient(t, { intercept, onChange } = {}) {
  const { defaultProfileContent } = await import("../web/table/ai-studio.mjs");
  let stored = null;
  const history = [];
  const f = await protocolClient(t, { onChange, fetchWrapper: (url, request, next) => {
    const reply = () => {
      if (!url.includes("/v1/profile/")) return next(url, request);
      const body = JSON.parse(request.body);
      if (body.schema === "tokengold.agent.profile.read.v2") {
        return response({ ok: true, schema: "tokengold.agent.profile.result.v1", profile: history[body.revision - 1] });
      }
      if (!url.endsWith("/read")) {
        if (body.expected_revision !== (stored?.revision ?? 0)) return response({ ok: false, code: "agent_profile_conflict" }, 409);
        const content = url.endsWith("/save") ? body.content : history[body.revision - 1].content;
        stored = { schema: "tokengold.ai.profile.v2", profile_id: PROFILE_ID,
          revision: (stored?.revision ?? 0) + 1, content: structuredClone(content) };
        history.push(structuredClone(stored));
      }
      return response({ ok: true, schema: "tokengold.agent.profile.result.v1", profile: stored });
    };
    return intercept ? intercept(url, request, reply) : reply();
  } });
  return { ...f, content: defaultProfileContent(), stored: () => stored };
}

test("档案显式读取/保存/恢复，个人payload不进入普通snapshot，保存不改本席采用版", async (t) => {
  const snapshots = [], f = await profileClient(t, { onChange: (s) => snapshots.push(s) });
  assert.equal(f.calls.filter((c) => c.url.includes("/profile/")).length, 0);
  assert.equal(await f.client.readProfile(), null);
  f.content.global.persona = "PRIVATE_PROFILE_PERSONA";
  const one = await f.client.saveProfile(f.content, { expectedRevision: 0 });
  await f.client.activateSeat(CONNECTION, { profileBinding: { profile_id: one.profile_id, revision: 1, configuration_revision: 1 } });
  assert.equal(f.client.snapshot().seatProfileRevision, 1);
  f.content.global.persona = "NEW_PRIVATE_PROFILE_PERSONA";
  assert.equal((await f.client.saveProfile(f.content, { expectedRevision: 1 })).revision, 2);
  assert.equal(f.client.snapshot().profileRevision, 2);
  assert.equal(f.client.snapshot().seatProfileRevision, 1);
  const beforeRead = f.calls.length;
  const old = await f.client.readProfileRevision(1, { profileId: one.profile_id, expectedRevision: 2 });
  assert.deepEqual(old, one);
  assert.equal(f.client.snapshot().profileRevision, 2);
  assert.equal(f.client.snapshot().seatProfileRevision, 1);
  assert.equal(f.stored().revision, 2);
  assert.deepEqual(f.calls.slice(beforeRead).filter(r => r.url.includes("/profile/")).map(r => new URL(r.url).pathname),
    ["/v1/profile/read"]);
  const restored = await f.client.restoreProfile(1, { expectedRevision: 2 });
  assert.equal(restored.revision, 3);
  assert.equal(restored.content.global.persona, "PRIVATE_PROFILE_PERSONA");
  assert.doesNotMatch(JSON.stringify(snapshots), /PRIVATE_PROFILE_PERSONA|profile_id|000000000099/);
  assert.equal(await f.client.revokeSeat(), true);
  assert.equal(f.client.snapshot().seatProfileRevision, null);
  assert.equal(f.client.snapshot().canRevokeSeat, false);
  assert.equal(f.calls.some((c) => c.url.endsWith("/v1/ai/test")), false);
});

test("对比不接收其他档案或错误版本，只有先读取的当前版本可作为基准", async t => {
  for (const corrupt of ["profile_id", "revision", "absent"]) {
    const f = await profileClient(t, { intercept: async (url, req, reply) => {
      const res = await reply();
      if (url.endsWith("/profile/read") && JSON.parse(req.body).schema.endsWith(".v2")) {
        const data = await res.json();
        if (corrupt === "profile_id") data.profile.profile_id = "00000000-0000-4000-8000-000000000001";
        if (corrupt === "revision") data.profile.revision = 2;
        if (corrupt === "absent") data.profile = null;
        return response(data);
      }
      return res;
    } });
    const one = await f.client.saveProfile(f.content, { expectedRevision: 0 });
    await f.client.saveProfile(f.content, { expectedRevision: 1 });
    await assert.rejects(f.client.readProfileRevision(1, { profileId: one.profile_id, expectedRevision: 2 }),
      { code: "agent_response_invalid" });
    assert.equal(f.stored().revision, 2);
  }
});

test("档案冲突只核对授权，保留本席和先前版本，允许本人重新读取", async t => {
  for (const operation of ["read", "save", "restore", "local"]) {
    let conflict = false;
    const f = await profileClient(t, { intercept(url, request, reply) {
      if (conflict && url.endsWith("/profile/" + operation)) {
        return response({ ok: false, code: "agent_profile_conflict" }, 409);
      }
      return reply();
    } });
    const one = await f.client.saveProfile(f.content, { expectedRevision: 0 });
    await f.client.activateSeat(CONNECTION, { profileBinding: { profile_id: PROFILE_ID, revision: 1, configuration_revision: 1 } });
    const two = await f.client.saveProfile(f.content, { expectedRevision: 1 });
    const before = f.calls.length;
    conflict = true;
    const pending = operation === "save" ? f.client.saveProfile(f.content, { expectedRevision: 2 })
      : operation === "restore" ? f.client.restoreProfile(1, { expectedRevision: 2 })
        : f.client.readProfileRevision(one.revision, { profileId: PROFILE_ID, expectedRevision: operation === "local" ? 1 : 2 });
    await assert.rejects(pending, { code: "agent_profile_conflict" });
    const rejected = operation === "local" ? [] : operation === "read" ? ["/v1/profile/read"]
      : ["/v1/challenges", "/v1/profile/" + operation];
    assert.deepEqual(f.calls.slice(before).map(c => new URL(c.url).pathname), [...rejected, "/v1/status"]);
    assert.deepEqual(f.stored(), two);
    const view = f.client.snapshot();
    assert.equal(view.approved, true);
    assert.equal(view.busy, false);
    assert.equal(view.driverReady, true);
    assert.equal(view.seatProfileRevision, 1);
    assert.equal(view.profileRevision, 2);
    conflict = false;
    assert.deepEqual(await f.client.readProfile(), two);
  }
});

test("档案冲突后核对失权或无效状态，禁止继续使用旧授权", async t => {
  for (const revoked of [true, false]) {
    let conflict = false;
    const f = await profileClient(t, { intercept(url, request, reply) {
      if (conflict && url.endsWith("/profile/read")) return response({ ok: false, code: "agent_profile_conflict" }, 409);
      if (conflict && url.endsWith("/status")) return revoked
        ? response({ ok: false, code: "agent_grant_rejected" }, 403) : response({ ok: true });
      return reply();
    } });
    await f.client.saveProfile(f.content, { expectedRevision: 0 });
    conflict = true;
    const before = f.calls.length;
    await assert.rejects(f.client.readProfileRevision(1, { profileId: PROFILE_ID, expectedRevision: 1 }),
      { code: revoked ? "agent_grant_rejected" : "agent_response_invalid" });
    assert.equal(f.client.snapshot().approved, false);
    if (revoked) assert.equal(f.client.snapshot().profileRevision, null);
    await assert.rejects(f.client.readProfile(), { code: "agent_grant_rejected" });
    assert.deepEqual(f.calls.slice(before).map(c => new URL(c.url).pathname), ["/v1/profile/read", "/v1/status"]);
  }
});

test("档案冲突核对中禁止并发写，取消后迟到状态不可恢复授权", async t => {
  const pendingStatus = deferred(), entered = deferred();
  let conflict = false;
  const f = await profileClient(t, { async intercept(url, request, reply) {
    if (conflict && url.endsWith("/profile/save")) return response({ ok: false, code: "agent_profile_conflict" }, 409);
    if (conflict && url.endsWith("/status")) {
      entered.resolve(request.signal);
      await pendingStatus.promise;
    }
    return reply();
  } });
  await f.client.readProfile();
  const before = f.calls.length;
  conflict = true;
  const save = f.client.saveProfile(f.content, { expectedRevision: 0 });
  const signal = await Promise.race([entered.promise, save]);
  await assert.rejects(f.client.saveProfile(f.content, { expectedRevision: 0 }), { code: "agent_driver_busy" });
  f.client.cancel();
  pendingStatus.resolve();
  await assert.rejects(save);
  assert.equal(signal.aborted, true);
  assert.equal(f.client.snapshot().state, "idle");
  assert.equal(f.client.snapshot().approved, false);
  assert.deepEqual(f.calls.slice(before).map(c => new URL(c.url).pathname), ["/v1/challenges", "/v1/profile/save", "/v1/status"]);
  assert.equal(f.stored(), null);
});

test("只有档案端点的标准 409 拒绝回执才按版本冲突处理", async t => {
  for (const [status, extra] of [[403, {}], [409, { internal: true }], [200, {}]]) {
    const f = await profileClient(t, { intercept: (url, request, reply) => url.endsWith("/profile/save")
      ? response({ ok: false, code: "agent_profile_conflict", ...extra }, status) : reply() });
    const before = f.calls.length;
    await assert.rejects(f.client.saveProfile(f.content, { expectedRevision: 0 }), { code: "agent_response_invalid" });
    assert.equal(f.client.snapshot().approved, false);
    assert.deepEqual(f.calls.slice(before).map(c => new URL(c.url).pathname), ["/v1/challenges", "/v1/profile/save"]);
    assert.equal(f.stored(), null);
  }
});

test("未批准档案操作零HTTP，非法内容在挑战之前拒绝", async (t) => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  let calls = 0;
  const client = new AgentConnection({ fetchImpl: () => { calls++; throw new Error("unexpected"); } });
  t.after(() => client.close());
  await assert.rejects(client.readProfile(), { code: "agent_grant_rejected" });
  assert.equal(calls, 0);
  const f = await profileClient(t);
  const before = f.calls.length;
  f.content.global.name = "";
  await assert.rejects(f.client.saveProfile(f.content, { expectedRevision: 0 }), { code: "agent_profile_invalid" });
  assert.equal(f.calls.length, before);
});

test("保存双击不重复挑战或写请求，取消后迟到成功不返回个人payload", async (t) => {
  const entered = deferred(), release = deferred();
  const f = await profileClient(t, { intercept: async (url, request, reply) => {
    if (url.endsWith("/save")) { entered.resolve(request.signal); await release.promise; }
    return reply();
  } });
  await f.client.readProfile();
  const pending = f.client.saveProfile(f.content, { expectedRevision: 0 });
  const signal = await entered.promise;
  await assert.rejects(f.client.saveProfile(f.content, { expectedRevision: 0 }), { code: "agent_driver_busy" });
  f.client.cancel();
  release.resolve();
  await assert.rejects(pending);
  assert.equal(signal.aborted, true);
  assert.equal(f.client.snapshot().profileRevision, 0);
  assert.equal(f.client.snapshot().state, "idle");
  assert.equal(f.calls.filter((c) => c.url.endsWith("/save")).length, 1);
});

for (const [label, mutate] of [
  ["旧成功版本", (p) => { p.revision = 1; }],
  ["另一档案ID", (p) => { p.profile_id = crypto.randomUUID(); }],
  ["保存内容替换", (p) => { p.content.global.name = "wrong"; }],
  ["额外字段", (p) => { p.path = "private"; }],
  ["非法Unicode", (p) => { p.content.global.persona = "\ud800"; }],
]) test(`保存拒绝${label}回执，不晋升修订`, async (t) => {
  let poison = false;
  const f = await profileClient(t, { intercept: async (url, request, reply) => {
    const r = await reply();
    if (!poison || !url.endsWith("/save")) return r;
    const body = await r.json(); mutate(body.profile); return response(body);
  } });
  await f.client.readProfile(); await f.client.saveProfile(f.content, { expectedRevision: 0 });
  poison = true;
  await assert.rejects(f.client.saveProfile(f.content, { expectedRevision: 1 }), { code: "agent_response_invalid" });
  assert.equal(f.client.snapshot().profileRevision, 1);
});

test("档案响应32KiB和严格UTF8，不读入超长或破损流", async (t) => {
  for (const bytes of [new Uint8Array(32769).fill(32), new Uint8Array([0xc0, 0xaf])]) {
    const f = await profileClient(t, { intercept: (url, request, reply) => url.endsWith("/read")
      ? new Response(bytes, { headers: { "content-type": "application/json" } }) : reply() });
    await assert.rejects(f.client.readProfile(), { code: "agent_response_invalid" });
    assert.equal(f.client.snapshot().profileRevision, null);
  }
});

test("活动席不能再次激活，肯定撤销后可采用新版；过期状态不展示采用版", async (t) => {
  const f = await profileClient(t);
  const binding = { profile_id: PROFILE_ID, revision: 1, configuration_revision: 1 };
  await f.client.activateSeat(CONNECTION, { profileBinding: binding });
  assert.equal(f.client.snapshot().seatProfileRevision, 1);
  const before = f.calls.length;
  await f.client.activateSeat(CONNECTION, { profileBinding: { ...binding, revision: 2 } });
  assert.equal(f.calls.length, before);
  assert.equal(f.client.snapshot().seatProfileRevision, null);
  assert.equal(await f.client.revokeSeat(), true);
  await f.client.activateSeat(CONNECTION, { profileBinding: { ...binding, revision: 2 } });
  assert.equal(f.client.snapshot().seatProfileRevision, 2);
  f.time.advance(30000);
  assert.equal(f.client.snapshot().seatProfileRevision, null);
});

test("激活诊断采用版本不符，不能显示driver就绪", async (t) => {
  const f = await profileClient(t, { intercept: async (url, request, reply) => {
    const r = await reply();
    if (!url.endsWith("/diagnostics/check")) return r;
    const body = await r.json(); body.seat.profile_revision = 2; return response(body);
  } });
  await f.client.activateSeat(CONNECTION, { profileBinding: { profile_id: PROFILE_ID, revision: 1, configuration_revision: 1 } });
  assert.equal(f.client.snapshot().driverReady, false);
  assert.equal(f.client.snapshot().seatProfileRevision, null);
});

function clock() {
  let current = Date.now(), seq = 0;
  const timers = new Map();
  return {
    now: () => current,
    setTimeoutImpl: (fn, ms) => { timers.set(++seq, { fn, at: current + ms }); return seq; },
    clearTimeoutImpl: (id) => timers.delete(id),
    jump(ms) { current += ms; },
    advance(ms) {
      const until = current + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, item]) => item.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timers.delete(next[0]); current = next[1].at; next[1].fn();
      }
      current = until;
    },
    timers,
  };
}
async function fixture(t, { fetchWrapper, fakeClock = clock(), dependencies = {} } = {}) {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-client-"));
  const agent = new LocalAgent({ stateDirectory: directory, port: 0 }, { now: fakeClock.now, ...dependencies });
  const clients = [];
  const calls = [];
  await agent.start();
  const native = (url, options) => {
    calls.push({ url, options });
    return agentFetch(agent)(url, options);
  };
  const make = () => {
    const client = new AgentConnection({ agentOrigin: agent.origin, ...fakeClock,
      fetchImpl: fetchWrapper ? (url, options) => fetchWrapper(url, options, native) : native });
    clients.push(client);
    return client;
  };
  t.after(async () => {
    for (const client of clients) client.close();
    await agent.stop();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith("tokengold-agent-client-"));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const connect = async (client) => {
    await client.connect();
    const approval = client.snapshot().approvalUrl;
    if (approval) { await approvePair(agent, approval); await client.waitForApproval(); }
    assert.equal(client.snapshot().state, "authorized");
  };
  return { agent, make, calls, connect, clock: fakeClock };
}

// The browser loses only the response: these requests reach a real loopback
// LocalAgent, which creates a fake driver/runner and owns actual temp state.
async function seatCleanupFixture(t, { dropRoute, closeGate, closeEntered } = {}) {
  let dropped = false, closes = 0, starts = 0;
  const f = await fixture(t, {
    fetchWrapper: async (url, options, next) => {
      const result = await next(url, options);
      if (!dropped && dropRoute && url.endsWith(dropRoute)) {
        dropped = true; await result.body.cancel(); throw new TypeError("lost response");
      }
      return result;
    },
    dependencies: {
      fetchImpl: async () => response({ ok: true, binding: "active" }),
      driverFactory: () => ({
        async connect() {}, status: () => ({ state: "ready" }),
        async evaluate() { throw new Error("no model evaluation allowed"); },
        async testAiResponse() { throw new Error("no private test allowed"); },
        async close() {
          closes++; closeEntered?.resolve();
          if (closeGate) await closeGate.promise;
          return { cleanup_ok: true };
        },
      }),
      runnerFactory: () => ({ start() { starts++; }, status: () => ({ busy: false }),
        async stop() { return { cleanup_ok: true }; } }),
    },
  });
  const client = f.make(); await f.connect(client);
  return { ...f, client, closes: () => closes, starts: () => starts };
}

for (const dropRoute of ["/v1/seats/activate", "/v1/diagnostics/check"]) {
  test(`席位清理围栏：真实HTTP丢失${dropRoute}回执，取消和检查不能抹去占用`, async (t) => {
    const f = await seatCleanupFixture(t, { dropRoute });
    await f.client.activateSeat(CONNECTION);
    assert.equal(f.agent.active.state, "active", "真实Agent已创建本席driver和runner");
    assert.equal(f.starts(), 1);
    const lost = f.client.snapshot();
    assert.equal(lost.state, "error"); assert.equal(lost.seat, "unknown");
    assert.equal(lost.canRevokeSeat, false, "丢回执时尚未获得activation ID");
    assert.equal(lost.seatSlotOccupied, true);
    assert.doesNotMatch(JSON.stringify(lost), /activation_id|model_token|grant_id|verifier/);
    f.client.cancel();
    assert.equal(f.client.snapshot().seatSlotOccupied, true);
    await f.client.activateSeat(CONNECTION);
    assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/seats/activate")).length, 1, "未知占用不能自动或显式重新激活");
    await f.client.check();
    assert.equal(f.client.snapshot().seatSlotOccupied, true);
    assert.equal(f.client.snapshot().canRevokeSeat, true, "同grant只读检查可取得撤销控制，但不解除围栏");
    assert.equal(await f.client.revokeSeat(), true);
    assert.equal(f.client.snapshot().seatSlotOccupied, false);
    assert.equal(f.agent.active, null);
    assert.equal(f.closes(), 1, "仅本席被肯定清理，设备仍可连接");
  });
}

test("席位清理围栏：真实Agent的inactive只代表active已清空，慢清理仍需肯定disconnect", async (t) => {
  const closeGate = deferred(), closeEntered = deferred();
  const f = await seatCleanupFixture(t, { dropRoute: "/v1/seats/activate", closeGate, closeEntered });
  try {
    await f.client.activateSeat(CONNECTION);
    const clearing = f.agent.clearSeat();
    await closeEntered.promise;
    assert.equal(f.agent.active, null); assert.equal(f.agent.driverCleanupOk, false);
    await f.client.check();
    assert.equal(f.client.snapshot().seat, "inactive");
    assert.equal(f.client.snapshot().canRevokeSeat, false);
    assert.equal(f.client.snapshot().seatSlotOccupied, true, "inactive不是cleanup_ok回执");
    const pending = f.client.disconnect();
    while (!f.calls.some((call) => call.url.endsWith("/v1/origin/disconnect"))) await settle();
    assert.equal(f.client.snapshot().seatSlotOccupied, true);
    closeGate.resolve(); await clearing; await pending;
    assert.equal(f.client.snapshot().state, "disconnected");
    assert.equal(f.client.snapshot().seatSlotOccupied, false);
    assert.equal(f.agent.driverCleanupOk, true);
  } finally { closeGate.resolve(); }
});

test("席位清理围栏：grant到期或普通检查忘记授权，本地disconnect分支不能假装清理", async (t) => {
  const f = await seatCleanupFixture(t, { dropRoute: "/v1/seats/activate" });
  await f.client.activateSeat(CONNECTION);
  f.clock.advance(8 * 60 * 60_000);
  assert.equal(f.client.snapshot().canDisconnect, false);
  assert.equal(f.client.snapshot().canRevokeSeat, false);
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  const calls = f.calls.length;
  await f.client.disconnect();
  assert.equal(f.calls.length, calls, "没有grant只停止本页，不发送或伪造撤销");
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  await f.client.check();
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
});

test("席位清理围栏：真实HTTP拒绝旧grant后的forgetGrant仍保留占用", async (t) => {
  const f = await seatCleanupFixture(t, { dropRoute: "/v1/seats/activate" });
  await f.client.activateSeat(CONNECTION);
  f.agent.grants.clear(); // Only this fixture's grants; simulate an external revocation.
  await f.client.check();
  assert.equal(f.client.snapshot().canDisconnect, false);
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  await f.client.disconnect();
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
});

test("席位清理围栏：丢激活回执后本人可直接肯定disconnect，不需先取得activation ID", async (t) => {
  const f = await seatCleanupFixture(t, { dropRoute: "/v1/seats/activate" });
  await f.client.activateSeat(CONNECTION);
  assert.equal(f.client.snapshot().canRevokeSeat, false);
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  await f.client.disconnect();
  assert.equal(f.client.snapshot().state, "disconnected");
  assert.equal(f.client.snapshot().seatSlotOccupied, false);
  assert.equal(f.agent.active, null);
  assert.equal(f.closes(), 2, "本人来源断开肯定清理设备与本席两个资源");
});

test("席位清理围栏：真实disconnect已执行但响应丢失，不得把本机可能成功当肯定清理", async (t) => {
  const f = await seatCleanupFixture(t, { dropRoute: "/v1/origin/disconnect" });
  await f.client.activateSeat(CONNECTION);
  assert.equal(f.client.snapshot().seatSlotOccupied, true, "成功激活仍须清理");
  await f.client.disconnect();
  assert.equal(f.agent.active, null);
  assert.equal(f.client.snapshot().state, "error");
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  await f.client.check();
  assert.equal(f.client.snapshot().canDisconnect, false);
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
});

test("席位清理围栏：revoke的非肯定cleanup回执不能解除占用", async (t) => {
  const f = await protocolClient(t, { fetchWrapper: (url, request, next) => {
    if (url.endsWith("/v1/seats/revoke")) return response({ok:true,state:"inactive",cleanup_ok:false});
    return next(url, request);
  } });
  await f.activate();
  await assert.rejects(f.client.revokeSeat(), {code:"agent_response_invalid"});
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  f.client.cancel();
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
});

test("席位清理围栏：未发送激活时无虚假占用，challenge取消也不留下占用", async (t) => {
  const entered = deferred(), release = deferred();
  const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
    const result = next(url, request);
    if (url.endsWith("/v1/challenges") && JSON.parse(request.body).operation === "seat.activate") {
      entered.resolve(); await release.promise;
    }
    return result;
  } });
  assert.equal(f.client.snapshot().seatSlotOccupied, false);
  await f.client.activateSeat({});
  assert.equal(f.client.snapshot().seatSlotOccupied, false);
  const pending = f.activate();
  await entered.promise;
  f.client.cancel(); release.resolve(); await pending;
  assert.equal(f.client.snapshot().seatSlotOccupied, false);
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/seats/activate")), false);
});

test("真实 Agent 无房间设备连接和私测，不访问牌桌或创建 runner", async (t) => {
  const calls = { test: 0, connect: 0, table: 0, runner: 0 };
  const f = await fixture(t, {
    dependencies: {
      fetchImpl: async () => {
        calls.table++;
        throw new Error("unexpected table request");
      },
      driverFactory: () => ({
        async connect() { calls.connect++; },
        async evaluate() { throw new Error("private test must not evaluate table context"); },
        status() { return { state: "ready" }; },
        async testAiResponse() {
          calls.test++;
          return {
            schema: "tokengold.driver.private-test.v1",
            test_id: "00000000-0000-4000-8000-000000000005",
            status: "completed", visibility: "private", text: "我准备好了！让我们开始战斗吧",
            response_elapsed_ms: 12,
            runtime: { host: "codex_app_server", model: "fake", model_provider: "fake",
              reasoning_effort: "medium", source: "fake" },
          };
        },
        async close() { return { cleanup_ok: true }; },
      }),
      runnerFactory: () => { calls.runner++; throw new Error("no seat runner allowed"); },
    },
  });
  const client = f.make();
  await f.connect(client);
  assert.equal(client.snapshot().state, "authorized");
  assert.equal(client.snapshot().deviceDriverReady, true);
  assert.equal(client.snapshot().driverReady, false);
  assert.equal(client.snapshot().aiReady, false);
  const result = await client.testAiResponse();
  assert.equal(result.text, "我准备好了！让我们开始战斗吧");
  assert.equal(client.snapshot().deviceAiReady, true);
  assert.equal(client.snapshot().aiReady, false);
  assert.equal(result.scope, "device");
  assert.equal(calls.test, 1);
  assert.equal(f.agent.active, null);
  assert.deepEqual(calls, { test: 1, connect: 1, table: 0, runner: 0 });
  await client.check();
  assert.equal(client.snapshot().deviceAiReady, true, "同一连接与测试的只读检查保留本页证明");
  assert.equal(client.snapshot().privateTest.text, result.text);
  await client.connect();
  await client.check();
  assert.deepEqual(calls, { test: 1, connect: 1, table: 0, runner: 0 });
  assert.equal(client.snapshot().deviceAiReady, false, "显式重连后只读检查不能从true新建证明");
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/diagnostics/check")), false);
  assert.doesNotMatch(JSON.stringify(client.snapshot()), /aaaa/);
  client.close();
});

test("已批准来源需点击才复用；检查不兑换grant，刷新客户端没有旧秘密", async (t) => {
  const f = await fixture(t);
  const a = f.make(); await f.connect(a);
  const calls = f.calls.length;
  const b = f.make();
  assert.equal(f.calls.length, calls);
  assert.equal(b.snapshot().canDisconnect, false);
  await b.check();
  assert.equal(b.snapshot().state, "available");
  assert.equal(f.agent.grants.size, 1);
  await f.connect(b);
  assert.equal(b.snapshot().approvalUrl, null);
  assert.equal(f.agent.grants.size, 2);
  await b.disconnect();
  assert.equal(f.agent.grants.size, 0);
  await a.check();
  assert.equal(a.snapshot().approved, false);
  assert.equal(a.snapshot().canDisconnect, false);
});

test("拒绝授权停止等待；授权页面必须仍属于精确本机来源", async (t) => {
  const f = await fixture(t);
  const client = f.make();
  await client.connect();
  await approvePair(f.agent, client.snapshot().approvalUrl, "deny");
  await client.waitForApproval();
  assert.equal(client.snapshot().state, "error");
  assert.match(client.snapshot().error, /拒绝或已过期/);
  assert.equal(f.agent.grants.size, 0);
  assert.equal(f.clock.timers.size, 0);
});

test("配对等待两分钟到期，停止后不继续poll或兑换grant", async (t) => {
  const f = await fixture(t);
  const client = f.make();
  await client.connect();
  const pending = client.waitForApproval();
  // 观察实际complete收到pending，之后只有本地等待计时器；不sleep等两分钟。
  await new Promise((resolve) => {
    const original = f.agent.complete.bind(f.agent);
    f.agent.complete = (...args) => { try { return original(...args); } finally { resolve(); } };
  });
  await settle();
  f.clock.advance(120_000);
  await pending;
  const after = f.calls.length;
  f.clock.advance(120_000);
  assert.equal(f.calls.length, after);
  assert.equal(client.snapshot().state, "idle");
  assert.equal(client.snapshot().approved, false);
  assert.equal(f.agent.grants.size, 0);
  assert.equal(f.clock.timers.size, 0);
});

test("网页grant过期取消请求并清除秘密；设备批准不会被伪称一并撤销", async (t) => {
  const f = await fixture(t);
  const client = f.make(); await f.connect(client);
  f.clock.advance(8 * 60 * 60_000);
  assert.equal(client.snapshot().canDisconnect, false);
  assert.equal(client.snapshot().approved, false);
  assert.match(client.snapshot().error, /到期/);
  assert.equal(f.agent.device.approved(TABLE_ORIGIN), true);
  assert.equal(f.clock.timers.size, 0);
});

test("Agent重启标识变化时废弃旧grant，不向新进程发送旧授权头", async (t) => {
  let changed = false;
  const f = await fixture(t, { fetchWrapper: async (url, options, next) => {
    const result = await next(url, options);
    if (changed && url.endsWith("/v1/discovery")) {
      const value = await result.json();
      value.boot_id = "11111111-1111-4111-8111-111111111111";
      return response(value);
    }
    return result;
  } });
  const client = f.make(); await f.connect(client);
  changed = true;
  const before = f.calls.length;
  await client.check();
  assert.equal(f.calls.length, before + 1);
  assert.equal(client.snapshot().state, "available");
  assert.equal(client.snapshot().canDisconnect, false);
  assert.equal(f.calls.at(-1).options.headers.authorization, undefined);
});

test("快照与失败提示不含grant/verifier，所有请求省略cookie且禁止redirect", async (t) => {
  const f = await fixture(t);
  const client = f.make(); await f.connect(client);
  const serialized = JSON.stringify(client.snapshot());
  const completed = f.calls.find((call) => call.url.endsWith("/complete"));
  const verifier = JSON.parse(completed.options.body).code_verifier;
  for (const grant of f.agent.grants.values()) assert.ok(!serialized.includes(grant.id));
  assert.ok(!serialized.includes(verifier));
  assert.equal(f.calls.length, 4);
  for (const call of f.calls) {
    assert.equal(call.options.credentials, "omit");
    assert.equal(call.options.redirect, "error");
    assert.equal(call.options.cache, "no-store");
    assert.equal(call.options.referrerPolicy, "no-referrer");
    assert.equal(call.options.mode, "cors");
    assert.ok(!call.url.includes(verifier));
  }
});

test("断开响应丢失不宣称成功，显式重试复用原操作且不恢复被撤销grant", async (t) => {
  const bodies = [];
  const f = await fixture(t, { fetchWrapper: async (url, options, next) => {
    if (!url.endsWith("/v1/origin/disconnect")) return next(url, options);
    bodies.push(options.body);
    const result = await next(url, options);
    if (bodies.length === 1) { await result.body.cancel(); throw new TypeError("lost PRIVATE_REMOTE_TEXT"); }
    return result;
  } });
  const client = f.make(); await f.connect(client);
  await client.disconnect();
  assert.equal(f.agent.device.approved(TABLE_ORIGIN), false);
  assert.equal(client.snapshot().state, "error");
  assert.match(client.snapshot().error, /尚未确认/);
  assert.ok(!client.snapshot().error.includes("PRIVATE_REMOTE_TEXT"));
  await client.disconnect();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.equal(client.snapshot().canDisconnect, false);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/challenges")).length, 1);
});

for (const [label, makeResponse] of [
  ["额外字段", () => response({ ...DISCOVERY, private_path: "PRIVATE_REMOTE_TEXT" })],
  ["错误的UUID", () => response({ ...DISCOVERY, boot_id: "bad" })],
  ["错误的结构", () => response([])],
  ["超大响应", () => new Response("x".repeat(8193))],
  ["无效JSON", () => new Response("{")],
  ["无效UTF8", () => new Response(new Uint8Array([0xc3, 0x28]))],
  ["未知错误正文", () => response({ ok: false, code: "PRIVATE_REMOTE_TEXT", message: "secret" }, 500)],
]) {
  test(`响应负例：${label}失败关闭，不展示未净化正文`, async () => {
    const { AgentConnection } = await import("../web/table/agent-connection.mjs");
    const client = new AgentConnection({ fetchImpl: async () => makeResponse() });
    await client.check();
    assert.equal(client.snapshot().state, "error");
    assert.equal(client.snapshot().approved, false);
    assert.ok(!JSON.stringify(client.snapshot()).includes("PRIVATE_REMOTE_TEXT"));
    if (label === "无效UTF8") assert.match(client.snapshot().error, /无法识别/);
    client.close();
  });
}

test("本机检查验证浏览器配对组件，失败停在第一步", async t => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  let requests = 0;
  const client = new AgentConnection({ cryptoImpl: {}, fetchImpl: async () => { requests++; return response(DISCOVERY); } });
  t.after(() => client.close());
  await client.check();
  assert.deepEqual(client.snapshot().setup, { step: 1, passed: 0 });
  assert.equal(client.snapshot().reachable, false);
  assert.match(client.snapshot().error, /安全配对/);
  assert.equal(requests, 0);
});

test("已完成本机检查与授权，载体准备失败时指出第三步", async t => {
  const f = await protocolClient(t, { device: true, skipConnect: true,
    fetchWrapper: (url, request, next) => url.endsWith("/v1/host/connect")
      ? response({ ok: false, code: "agent_driver_not_ready" }, 409) : next(url, request) });
  await f.client.connect();
  const view = f.client.snapshot();
  assert.equal(view.state, "error");
  assert.deepEqual(view.setup, { step: 3, passed: 2 });
  assert.equal(view.deviceDriverReady, false);
  assert.equal(f.calls.some(({ url }) => url.endsWith("/v1/ai/test")), false);
});

test("配对URL注入被拒绝，不能把用户引到远程页面", async (t) => {
  const f = await fixture(t, { fetchWrapper: async (url, options, next) => {
    const result = await next(url, options);
    if (!url.endsWith("/v1/pairings/begin")) return result;
    const body = await result.json(); body.approval_url = "https://attacker.invalid/";
    return response(body);
  } });
  const client = f.make(); await client.connect();
  assert.equal(client.snapshot().state, "error");
  assert.equal(client.snapshot().approvalUrl, null);
  assert.equal(f.agent.grants.size, 0);
});

test("请求5秒硬超时到达实际fetch信号，不是只改界面", async () => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const time = clock();
  let signal;
  const client = new AgentConnection({ ...time, fetchImpl: (_url, options) => {
    signal = options.signal;
    return new Promise((_, reject) => signal.addEventListener("abort", () =>
      reject(new DOMException("aborted", "AbortError")), { once: true }));
  } });
  const pending = client.check();
  time.advance(4_999);
  assert.equal(signal.aborted, false);
  assert.equal(client.snapshot().busy, true);
  time.advance(1);
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(client.snapshot().state, "error");
  assert.match(client.snapshot().error, /未能连接/);
  assert.equal(time.timers.size, 0);
  client.close();
});

test("取消响应体读取会中止底层请求，双击与close之后都不新增请求", async () => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  let calls = 0, signal;
  const client = new AgentConnection({ fetchImpl: async (_url, options) => {
    calls++; signal = options.signal;
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"ok":'));
      signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
    } }));
  } });
  const pending = client.check();
  await client.connect();
  await settle();
  client.close();
  await pending;
  await client.check(); await client.connect(); await client.disconnect();
  assert.equal(calls, 1);
  assert.equal(signal.aborted, true);
  assert.equal(client.snapshot().approved, false);
});

test("取消发生于异步摘要后，不得再发配对请求", async () => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  let resolveDigest, digestStarted;
  const started = new Promise((resolve) => { digestStarted = resolve; });
  let calls = 0;
  const client = new AgentConnection({
    cryptoImpl: { randomUUID: crypto.randomUUID.bind(crypto), getRandomValues: crypto.getRandomValues.bind(crypto),
      subtle: { digest: () => { digestStarted(); return new Promise((resolve) => { resolveDigest = resolve; }); } } },
    fetchImpl: async () => { calls++; return response(DISCOVERY); },
  });
  const pending = client.connect();
  await started;
  client.cancel();
  resolveDigest(new ArrayBuffer(32));
  await pending;
  assert.equal(calls, 1);
  assert.equal(client.snapshot().state, "idle");
  client.close();
});

const CONNECTION = { schema: "tokengame.model-connection.v1", table_origin: TABLE_ORIGIN,
  model_token: "a".repeat(43) };

for (const scenario of ["limited", "busy", "lost", "offline", "cancelled"]) {
  test("在座 API 私测和本席运行分开核对，撤销权、预算和费用提示不混用 " + scenario, async t => {
    const { createApiDriverFactory } = require("../src/run-api-agent.cjs");
    const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
    const endpoint = "https://example.invalid/v1/chat/completions", apiKey = "only-for-this-fixture";
    const model = "test/rate";
    let calls = 0, phase = "prepare", statusReads = 0;
    const entered = deferred(), hold = deferred();
    const driverFactory = createApiDriverFactory({ endpoint, apiKey, model }, { fetchImpl: async () => {
      calls++;
      if (phase === "test" && scenario !== "lost") return new Response(apiKey + endpoint, { status: 429 });
      return Response.json({ choices: [{ finish_reason: "stop",
        message: { role: "assistant", content: "独立私测，请勿公开" } }] });
    } });
    const f = await fixture(t, {
      fetchWrapper: async (url, options, next) => {
        if (phase === "test" && url.endsWith("/v1/status")) {
          statusReads++;
          if (scenario === "offline") throw new TypeError("offline");
          if (scenario === "cancelled") { entered.resolve(); await hold.promise; }
        }
        const result = await next(url, options);
        if (phase === "test" && scenario === "lost" && url.endsWith("/v1/ai/test")) {
          await result.body.cancel(); throw new TypeError("reply lost");
        }
        return result;
      },
      dependencies: { driverFactory, fetchImpl: async (url, init) => {
        if (url.endsWith("/api/model/check")) return Response.json({ ok: true, binding: "active" });
        assert.equal(JSON.parse(init.body).command, "ai.take_intents");
        if (scenario === "busy") { entered.resolve(); await hold.promise; }
        return Response.json({ ok: true, status: 200, contract_version: CONTRACT_VERSION,
          result: { seats_polled: 1, intents: [] } });
      } },
    });
    t.after(() => hold.resolve());
    const client = f.make();
    await f.connect(client);
    assert.equal((await client.testAiResponse()).scope, "device");
    await client.activateSeat(CONNECTION);
    const { active, hostConnection } = f.agent;
    assert.notEqual(active.driver, hostConnection.driver);
    if (scenario === "busy") await entered.promise;
    else await active.runner.tick();
    const budget = client.snapshot().seatUsage;
    assert.equal(budget.calls, 0);
    phase = "test";
    const pending = client.testAiResponse();
    if (scenario === "cancelled") {
      await Promise.race([entered.promise, pending]);
      client.cancel();
      hold.resolve();
    }
    assert.equal(await pending, null);
    hold.resolve();
    const result = client.snapshot();
    assert.equal(calls, scenario === "busy" ? 1 : 2, "无隐式重发");
    assert.equal(statusReads, 1, "只读一次状态，不重发测试也不换连接");
    assert.equal(f.agent.active, active);
    assert.equal(f.agent.hostConnection, hostConnection);
    assert.equal(result.deviceAiReady, false);
    assert.equal(result.privateTest, null);
    assert.equal(result.canRevokeSeat, true);
    assert.ok(!json(result).includes(apiKey) && !json(result).includes(endpoint));
    if (scenario === "offline" || scenario === "cancelled") {
      assert.equal(result.approved, false);
      assert.equal(result.driverReady, false);
      assert.ok(!result.seatUsage);
      assert.equal(result.state, scenario === "offline" ? "error" : "idle");
    } else {
      assert.match(result.error, scenario === "limited" ? /频率/ : scenario === "busy" ? /正在处理/ : /未确认|没能确认/);
      assert.equal(result.approved, true);
      assert.equal(result.seat, "active");
      assert.equal(result.driverReady, true);
      assert.deepEqual(result.seatUsage, budget);
      assert.equal(result.companion.settings.model, model);
      assert.equal(result.setup.step, 4);
    }
    phase = "cleanup";
    assert.equal(await client.revokeSeat(), true);
    assert.equal(f.agent.active, null);
    assert.equal(calls, scenario === "busy" ? 1 : 2);
  });
}

// Keep the real driver, HTTP grant, diagnostics, runner and web client. Stub
// only native calls and the authority replies. Never launch either host.
function failingCodex({ stage, code, cleanup = true }) {
  const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
  const { AppServerFailure } = require("../src/host/codex-app-server-client.cjs");
  const options = { codexExecutable: path.resolve("synthetic/codex.exe"), cwd: path.resolve("synthetic") };
  const calls = [];
  function fail(where) {
    calls.push(where);
    if (stage === where) {
      const failure = new AppServerFailure(code);
      failure.message = "PRIVATE_HOST_MESSAGE";
      throw failure;
    }
  }
  const driverFactory = ({ taskStore }) => createCodexGameDriver({ clientOptions: options }, {
    taskStore, clientFactory: () => ({
      async start() { fail("connect"); },
      async startDedicatedThread() {
        return { thread_id: crypto.randomUUID(), model: "fake", model_provider: "fake", reasoning_effort: "low" };
      },
      async runSessionTestTurn() { fail("test"); },
      async runStructuredTurn() { fail("play"); },
      async close() { return { cleanup_ok: cleanup }; },
    }),
  });
  driverFactory.gameSessions = { host: "codex", canTest: true, binding: () => createCodexGameDriver.taskBinding(options) };
  return { driverFactory, calls };
}

test("连接失败仅显示已登记的精确诊断，回执未知时优先保护清理状态", async t => {
  for (const [code, hint, cleanup] of [
    ["app_server_source_policy_unsupported", /隔离要求/],
    ["app_server_sources_changed", /来源.*手动/],
    ["app_server_request_timeout", /请求超时/],
    ["app_server_request_rejected", /宿主拒绝了请求/],
    ["app_server_protocol_invalid", /无法解析宿主/],
    ["app_server_turn_response_invalid", /有效的回合信息/],
    ["app_server_turn_failed", /未能完成这次回复/],
    ["app_server_turn_interrupted", /回复已中断/],
    ["app_server_turn_identity_mismatch", /回合不匹配，已忽略/],
    ["app_server_turn_identity_mismatch_PRIVATE", /游戏任务连接失败/],
    ["app_server_tool_activity_detected", /工具活动/],
    ["app_server_output_invalid", /回复格式无效/],
    ["app_server_output_limit", /输出超过安全上限/],
    ["app_server_output_limit", /清理结果未确认/, false],
    ["app_server_output_limit_PRIVATE", /游戏任务连接失败/],
    ["constructor", /游戏任务连接失败/],
  ]) {
    const { driverFactory, calls } = failingCodex({ stage: "connect", code, cleanup });
    const f = await fixture(t, { dependencies: { driverFactory } });
    const client = f.make();
    await f.connect(client);
    await client.connectGameSession("new");
    assert.match(client.snapshot().error, hint);
    assert.doesNotMatch(JSON.stringify(client.snapshot()), /PRIVATE|npm|\.toml/);
    assert.equal(client.snapshot().deviceDriverReady, false);
    assert.deepEqual(calls, ["connect"]);
  }
});

test("会话私测轮询保留实际驱动的工具拒绝，不重发测试消息", async t => {
  const { driverFactory, calls } = failingCodex({ stage: "test", code: "app_server_tool_activity_detected" });
  const f = await fixture(t, { fakeClock: { now: Date.now }, dependencies: { driverFactory } });
  const client = f.make();
  await f.connect(client);
  await client.connectGameSession("new");
  assert.equal(client.snapshot().deviceDriverReady, true);
  assert.equal(await client.testGameSession("请回复一句话"), null);
  assert.match(client.snapshot().error, /工具活动/);
  assert.doesNotMatch(JSON.stringify(client.snapshot()), /PRIVATE/);
  assert.equal(client.snapshot().deviceAiReady, false);
  assert.equal(client.snapshot().privateTest, null);
  assert.deepEqual(calls, ["connect", "test"]);
});

for (const [code, cleanup, expected, hint] of [
  ["app_server_sources_changed", true, "app_server_sources_changed", /来源.*手动/],
  ["app_server_output_limit", true, "app_server_output_limit", /输出超过安全上限.*累计输出.*手动/],
  ["app_server_output_limit", false, "agent_cleanup_failed", /清理结果未确认/],
  ["app_server_turn_timeout", true, "driver_response_timeout", /时限内回复/],
  ["app_server_turn_identity_mismatch", true, "app_server_turn_identity_mismatch", /不匹配，已忽略/],
  ["app_server_tool_activity_detected_PRIVATE", true, "agent_driver_failed", /游戏任务连接失败/],
]) {
  test("后台评估失败仅向本席授权页说明原因，静默释放一次，不自动重启 " + expected, { timeout: 10000 }, async t => {
    const { CONTRACT_VERSION } = require("../src/shared/contract-version.cjs");
    const { driverFactory, calls } = failingCodex({ stage: "play", code, cleanup });
    const releases = [], headers = [], gate = deferred(), done = deferred();
    const response = result => Response.json({ contract_version: CONTRACT_VERSION, ok: true, status: 200, result });
    const f = await fixture(t, {
      fetchWrapper: async (url, options, next) => {
        const reply = await next(url, options);
        if (url.endsWith("/v1/status")) headers.push(reply.headers);
        return reply;
      },
      dependencies: { driverFactory, fetchImpl: async (url, init) => {
        if (url.endsWith("/api/model/check")) return Response.json({ ok: true, binding: "active" });
        const { command, params } = JSON.parse(init.body);
        if (command === "ai.take_intents") {
          await gate.promise;
          return response({ seats_polled: 1, intents: [{ accepted: true, intent_id: "intent" }] });
        }
        if (command === "ai.start") return response({ started: { turn_id: "turn" },
          model_context: { schema: "tokengame.seat-ai-context.v1", seat_id: "seat", turn_id: "turn",
            room: { room: { room_binding_id: "room" }, hand_index: 1 },
            source_event: { source_event_type: "PLAYER_PUBLIC_SPEECH", hand_index: 1, source_event_id: "event" } } });
        assert.equal(command, "ai.resolve");
        releases.push(params);
        done.resolve();
        return response({ resolved: { turn_id: "turn" } });
      } },
    });
    const client = f.make();
    await f.connect(client);
    await client.connectGameSession("new");
    await client.activateSeat(CONNECTION);
    assert.equal(client.snapshot().driverReady, true);
    gate.resolve();
    await done.promise;
    await f.agent.driverCleanup;
    await client.check();
    const message = client.snapshot().seatFailure;
    assert.match(message, hint);
    assert.equal(client.snapshot().error, message);
    assert.equal(client.snapshot().driverReady, false);
    assert.equal(client.snapshot().seatSlotOccupied, true, "状态查询不能解除清理围栏");
    assert.equal(headers.at(-1).get("x-tokengold-seat-failure"), expected);
    assert.match(headers.at(-1).get("access-control-expose-headers"), /X-TokenGold-Seat-Failure/i);
    assert.doesNotMatch(JSON.stringify(client.snapshot()), /PRIVATE/);
    const other = f.make();
    await other.authorize();
    assert.equal(other.snapshot().approved, true);
    assert.equal(other.snapshot().seatFailure, undefined);
    assert.equal(headers.at(-1).get("x-tokengold-seat-failure"), null);
    await client.check();
    assert.equal(client.snapshot().seatFailure, message);
    assert.deepEqual(calls, ["connect", "play"]);
    assert.deepEqual(releases, [{ turn_id: "turn", decision: "silent" }]);
  });
}

const PRIVATE_RESULT = {
  ok: true, schema: "tokengold.agent.ai.test.result.v1", status: "completed", visibility: "private",
  test_id: "00000000-0000-4000-8000-000000000006", text: "本次私有回应",
  response_elapsed_ms: 24_999,
  runtime: { host: "codex_app_server", model: "fake", model_provider: "fake",
    reasoning_effort: "unknown", source: "diagnostic_thread_start" },
};
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("私测接受合法的长UTF16和UTF8正文，但维持4096码元界限", async (t) => {
  for (const text of ["👩‍👩‍👧‍👦".repeat(47), "测" + "\u0301".repeat(4095), "x".repeat(4097)]) {
    await t.test(`code_units_${text.length}`, async (t) => {
      const f = await protocolClient(t, { device: true, fetchWrapper: async (url, request, next) => {
        const res = next(url, request);
        if (!url.endsWith("/v1/ai/test")) return res;
        const value = await res.json(); value.text = text; return response(value);
      } });
      const result = await f.client.testAiResponse();
      if (text.length <= 4096) {
        assert.equal(result?.text, text);
        assert.equal(f.client.snapshot().deviceAiReady, true);
      } else {
        assert.equal(result, null);
        assert.equal(f.client.snapshot().deviceAiReady, false);
      }
    });
  }
});

test("旧 v1 席位私测可用但不升级为设备能力或设备通过", async (t) => {
  const f = await protocolClient(t);
  await f.activate();
  assert.equal((await f.client.testAiResponse()).scope, "seat");
  const view = f.client.snapshot();
  assert.equal(view.aiReady, true);
  assert.equal(view.deviceConnection, false);
  assert.equal(view.deviceDriverReady, false);
  assert.equal(view.deviceAiReady, false);
  assert.equal(view.hostState, "unsupported");
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/host/connect")), false);
});

test("设备私测仅接受本次连接与测试回执；快照与返回值没有控制 ID", async (t) => {
  const f = await protocolClient(t, { device: true });
  assert.equal(f.client.snapshot().deviceDriverReady, true);
  assert.equal(f.client.snapshot().driverReady, false);
  const result = await f.client.testAiResponse();
  assert.equal(result.scope, "device");
  assert.equal(f.client.snapshot().deviceAiReady, true);
  assert.equal(f.client.snapshot().aiReady, false);
  const output = JSON.stringify({ view: f.client.snapshot(), result });
  assert.doesNotMatch(output, /connection_id|test_id|activation_id|grant_id|nonce|verifier/);
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/diagnostics/check")), false);
  const tests = f.calls.filter((call) => call.url.endsWith("/v1/ai/test"));
  assert.equal(tests.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(tests[0].request.body)).sort(),
    ["schema", "operation_id", "challenge_id", "nonce"].sort());
  await f.client.check();
  assert.equal(f.client.snapshot().deviceDriverReady, true);
  assert.equal(f.client.snapshot().deviceAiReady, true);
  assert.equal(f.client.snapshot().privateTest.text, result.text);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/ai/test")).length, 1);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/host/connect")).length, 1);
});

for (const [label, route, mutate] of [
  ["旧版回执", "/v1/ai/test", (v) => { v.schema = PRIVATE_RESULT.schema; delete v.scope; delete v.connection_id; }],
  ["席位作用域", "/v1/ai/test", (v) => { v.scope = "seat"; }],
  ["错连接回执", "/v1/ai/test", (v) => { v.connection_id = crypto.randomUUID(); }],
  ["私测额外字段", "/v1/ai/test", (v) => { v.path = "PRIVATE_REMOTE_TEXT"; }],
  ["错误测试UUID", "/v1/ai/test", (v) => { v.test_id = "invalid"; }],
  ["正文回显测试ID", "/v1/ai/test", (v) => { v.text = `准备好了 ${v.test_id.toUpperCase()}`; }],
  ["正文回显连接ID", "/v1/ai/test", (v) => { v.text = `准备好了 ${v.connection_id}`; }],
  ["不完整runtime", "/v1/ai/test", (v) => { delete v.runtime.host; }],
  ["错状态连接", "/v1/status", (v) => { v.host_connection.connection_id = crypto.randomUUID(); }],
  ["旧状态测试", "/v1/status", (v) => { v.host_connection.test_id = crypto.randomUUID(); }],
  ["状态无通过", "/v1/status", (v) => { v.host_connection.ai_test = false; v.host_connection.test_id = null; }],
  ["测试ID缺失", "/v1/status", (v) => { delete v.host_connection.test_id; }],
  ["非布尔通过", "/v1/status", (v) => { v.host_connection.ai_test = 1; }],
  ["未就绪通过", "/v1/status", (v) => { v.host_connection.driver_ready = false; }],
  ["准备中通过", "/v1/status", (v) => { v.host_connection.state = "connecting"; }],
  ["他人状态夹带ID", "/v1/status", (v) => { v.host_connection.state = "in_use"; }],
  ["新增宿主字段", "/v1/status", (v) => { v.host_connection.thread_id = "PRIVATE_REMOTE_TEXT"; }],
  ["新boot", "/v1/status", (v) => { v.boot_id = crypto.randomUUID(); }],
]) {
  test(`设备私测严格协议：${label}不返回正文、不留绿色`, async (t) => {
    let testing = false;
    const f = await protocolClient(t, { device: true, fetchWrapper: async (url, request, next) => {
      const res = next(url, request);
      if (url.endsWith("/v1/ai/test")) testing = true;
      if (!testing || !url.endsWith(route)) return res;
      const value = await res.json(); mutate(value); return response(value);
    } });
    assert.equal(await f.client.testAiResponse(), null);
    const view = f.client.snapshot();
    assert.equal(view.state, "error");
    assert.equal(view.deviceDriverReady, false);
    assert.equal(view.deviceAiReady, false);
    assert.equal(view.privateTest, null);
    assert.doesNotMatch(JSON.stringify(view), /PRIVATE_REMOTE_TEXT/);
    if (label === "错连接回执") assert.deepEqual(view.setup, { step: 4, passed: 2 });
    if (label === "新boot") assert.equal(view.canDisconnect, false);
    assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/ai/test")).length, 1);
  });
}

for (const mode of ["cancel", "close", "stale", "delayed_timer", "grant", "new_boot"]) {
  test(`设备测试证明在 ${mode} 后清除，不回显旧正文`, async (t) => {
    let changed = false;
    const f = await protocolClient(t, { device: true, fetchWrapper: async (url, request, next) => {
      const res = next(url, request);
      if (!changed || !url.endsWith("/v1/discovery")) return res;
      const value = await res.json(); value.boot_id = crypto.randomUUID(); return response(value);
    } });
    assert.ok(await f.client.testAiResponse());
    if (mode === "cancel") f.client.cancel();
    else if (mode === "close") f.client.close();
    else if (mode === "stale") f.time.advance(30_000);
    else if (mode === "delayed_timer") f.time.jump(30_000);
    else if (mode === "grant") f.time.jump(8 * 60 * 60_000);
    else { changed = true; await f.client.check(); }
    assert.equal(f.client.snapshot().deviceAiReady, false);
    assert.equal(f.client.snapshot().privateTest, null);
    if (["cancel", "close", "stale", "delayed_timer", "grant", "new_boot"].includes(mode)) {
      assert.equal(f.client.snapshot().deviceDriverReady, false);
    }
    if (["stale", "delayed_timer"].includes(mode)) {
      await f.client.check();
      assert.equal(f.client.snapshot().deviceAiReady, true, "重新核对同一连接与测试，无需再次付费");
      assert.equal(f.client.snapshot().privateTest.text, PRIVATE_RESULT.text);
      assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/ai/test")).length, 1);
    }
  });
}

test("同设备的本席激活保留设备证明，但设备状态关联变化必须丢弃", async (t) => {
  for (const mode of ["same", "connection", "test", "gate"]) {
    await t.test(mode, async (t) => {
      let changed = false;
      const f = await protocolClient(t, { device: true, fetchWrapper: async (url, request, next) => {
        const res = next(url, request);
        if (!changed || !["/v1/status", "/v1/diagnostics/check"].some((route) => url.endsWith(route))) return res;
        const value = await res.json();
        if (mode === "connection") value.host_connection.connection_id = crypto.randomUUID();
        if (mode === "test") value.host_connection.test_id = crypto.randomUUID();
        if (mode === "gate") { value.host_connection.ai_test = false; value.host_connection.test_id = null; }
        return response(value);
      } });
      assert.ok(await f.client.testAiResponse());
      changed = true;
      await f.activate();
      assert.equal(f.client.snapshot().deviceAiReady, mode === "same");
      assert.equal(f.client.snapshot().privateTest?.text ?? null, mode === "same" ? PRIVATE_RESULT.text : null);
      await f.client.check();
      assert.equal(f.client.snapshot().deviceAiReady, mode === "same");
      assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/ai/test")).length, 1);
    });
  }
});

for (const route of ["/v1/host/connect", "/v1/ai/test"]) {
  for (const mode of ["success", "cancel", "close", "timeout", "late_timer", "grant"]) {
    test(`设备 ${route} ${mode}：单槽有界等待，晚到无重试`, async (t) => {
      const entered = deferred(), release = deferred();
      const f = await protocolClient(t, { device: true, skipConnect: route.endsWith("/connect"),
        fetchWrapper: async (url, request, next) => {
          if (!url.endsWith(route)) return next(url, request);
          entered.resolve(request.signal); await release.promise; return next(url, request);
        } });
      if (mode === "grant" && route.endsWith("/test")) {
        f.time.jump(8 * 60 * 60_000 - 1_000); await f.client.check();
      }
      const pending = route.endsWith("/connect") ? f.client.connect() : f.client.testAiResponse();
      const signal = await entered.promise;
      await f.client.connect(); await f.client.testAiResponse(); await f.client.check();
      const budget = route.endsWith("/connect") ? 70_000 : 92_000;
      if (mode === "success") f.time.advance(budget - 1);
      if (mode === "cancel") f.client.cancel();
      if (mode === "close") f.client.close();
      if (mode === "timeout") f.time.advance(budget);
      if (mode === "late_timer") f.time.jump(budget);
      if (mode === "grant") f.time.jump(route.endsWith("/test") ? 1_000 : 8 * 60 * 60_000);
      release.resolve(); await pending; await settle();
      assert.equal(f.calls.filter((call) => call.url.endsWith(route)).length, 1);
      if (mode === "success") {
        assert.equal(f.client.snapshot().deviceDriverReady, true);
        assert.equal(f.client.snapshot().deviceAiReady, route.endsWith("/test"));
      } else {
        assert.equal(signal.aborted, true);
        assert.equal(f.client.snapshot().deviceDriverReady, false);
        assert.equal(f.client.snapshot().deviceAiReady, false);
        assert.equal(f.client.snapshot().privateTest, null);
      }
    });
  }
}

test("自动接入只在新能力及新鲜已批准设备状态下可用，旧能力与过期不继承", async (t) => {
  const modern = await protocolClient(t, { device: true, autoSeat: true });
  assert.equal(modern.client.snapshot().autoSeatBinding, true);
  modern.time.advance(30_000);
  assert.equal(modern.client.snapshot().autoSeatBinding, false);
  await modern.client.check();
  assert.equal(modern.client.snapshot().autoSeatBinding, true);
  modern.client.cancel();
  assert.equal(modern.client.snapshot().autoSeatBinding, false);
  const legacy = await protocolClient(t, { device: true });
  assert.equal(legacy.client.snapshot().autoSeatBinding, false);
});

for (const [label, mutate] of [
  ["设备能力非布尔", (v) => { v.capabilities.device_connection = 1; }],
  ["设备能力无driver", (v) => { v.capabilities.device_connection = true; }],
  ["能力未知字段", (v) => { v.capabilities.extra = true; }],
  ["自动接入能力非布尔", (v) => { v.capabilities.auto_seat_binding = 1; }],
  ["恢复能力非布尔", (v) => { v.capabilities.seat_recovery = 1; }],
  ["自动接入无设备能力", (v) => { v.capabilities.auto_seat_binding = true; }],
]) {
  test(`发现能力严格兼容：${label}`, async () => {
    const { AgentConnection } = await import("../web/table/agent-connection.mjs");
    const value = structuredClone(DISCOVERY); mutate(value);
    const client = new AgentConnection({ fetchImpl: () => response(value) });
    await client.check();
    assert.equal(client.snapshot().state, "error");
    assert.equal(client.snapshot().deviceConnection, false);
    client.close();
  });
}

// Protocol-only adapter. It performs no host, table or filesystem I/O; the real
// loopback Agent + fake driver integration remains covered above.
test("恢复模型 API 时拒绝未就绪、异常型号、带会话标记或混合原生游戏会话的状态", async t => {
  for (const scenario of ["api", "not_ready", "long", "wrong_type", "ticket", "session"]) {
    let checked = false;
    const { client } = await protocolClient(t, { device: true, recovery: true, skipConnect: true,
      sessionTicket: scenario === "ticket" ? "" : null,
      async fetchWrapper(url, request, next) {
        const res = next(url, request);
        if (scenario === "session" && url.endsWith("/v1/discovery")) {
          const value = await res.json();
          value.capabilities.game_sessions = true;
          return response(value);
        }
        if (!url.endsWith("/v1/status")) return res;
        const value = await res.json();
        value.host_connection = { state: "connected", driver_ready: scenario !== "not_ready",
          connection_id: "00000000-0000-4000-8000-000000000007", ai_test: false, test_id: null,
          api_model: scenario === "long" ? "i".repeat(101) : scenario === "wrong_type" ? true : "trial" };
        if (scenario === "session") value.game_session = { host: "codex", state: "connected",
          session_id: "00000000-0000-4000-8000-000000000008" };
        checked = true;
        return response(value);
      },
    });
    await client.authorize({ recoverSeat: true });
    assert.equal(checked, true, scenario);
    const view = client.snapshot();
    assert.equal(view.deviceAiReady, false, scenario);
    if (scenario === "api") {
      assert.equal(view.companion.host, "api");
      assert.equal(view.companion.settings.model, "trial");
    } else {
      assert.equal(view.state, "error", scenario);
      assert.equal(view.companion, null, scenario);
      assert.equal(view.deviceDriverReady, false, scenario);
    }
  }
});

async function protocolClient(t, options = {}) {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const time = clock(), calls = [];
  const activationId = "00000000-0000-4000-8000-000000000003";
  const connectionId = "00000000-0000-4000-8000-000000000007";
  let active = false, tested = false, connected = false, deviceTestId = null, profileRevision;
  const status = () => ({
    ok: true, schema: `tokengold.agent.status.v${options.device ? 2 : 1}`, boot_id: DISCOVERY.boot_id, agent: "ready",
    device: { enabled: true, trust: "approved_driver_not_verified" },
    seat: active ? { state: "active", activation_id: activationId,
      ...(profileRevision === undefined ? {} : { profile_revision: profileRevision }) } : { state: "inactive" },
    gates: { loopback: true, origin_grant: true, seat_credential: active, driver: active, ai_test: tested },
    manual_fallback: true,
    ...(options.device ? { host_connection: connected
      ? { state: "connected", connection_id: connectionId, driver_ready: true,
        ai_test: deviceTestId !== null, test_id: deviceTestId }
      : { state: "inactive", driver_ready: false, ai_test: false } } : {}),
  });
  const next = (url, request) => {
    if (url.endsWith("/v1/discovery")) return response({ ...DISCOVERY,
      origin_state: "approved", capabilities: { seat_activation: true, driver: true, ai_test: true,
        ...(options.device ? { device_connection: true } : {}),
        ...(options.autoSeat ? { auto_seat_binding: true } : {}),
        ...(options.recovery ? { seat_recovery: true } : {}) } });
    if (url.endsWith("/v1/pairings/begin")) return response({
      ok: true, schema: "tokengold.agent.pair.pending.v1", pairing_id: activationId,
      state: "approved_origin", expires_at: new Date(time.now() + 120_000).toISOString(),
      approval_url: `http://127.0.0.1:7810/pair/${activationId}`,
    });
    if (url.endsWith("/complete")) return response({ ok: true, schema: "tokengold.agent.grant.v1",
      grant_id: "00000000-0000-4000-8000-000000000004",
      expires_at: new Date(time.now() + 8 * 60 * 60_000).toISOString() });
    if (url.endsWith("/v1/diagnostics/check") || url.endsWith("/v1/status")) return response(status());
    if (url.endsWith("/v1/challenges")) return response({
      ok: true, schema: "tokengold.agent.challenge.v1", challenge_id: crypto.randomUUID(),
      nonce: "n".repeat(43), operation: JSON.parse(request.body).operation,
      expires_at: new Date(time.now() + 30_000).toISOString(),
    });
    if (url.endsWith("/v1/seats/resume")) {
      active = true; tested = false; profileRevision = 2;
      return response({ ok: true, schema: "tokengold.agent.seat.activation.v1",
        activation_id: activationId, state: "active", profile_revision: profileRevision });
    }
    if (url.endsWith("/v1/seats/activate")) {
      active = true;
      profileRevision = JSON.parse(request.body).profile_binding?.revision;
      return response({ ok: true, schema: "tokengold.agent.seat.activation.v1",
        activation_id: activationId, state: "active",
        ...(profileRevision === undefined ? {} : { profile_revision: profileRevision }) });
    }
    if (url.endsWith("/v1/seats/revoke")) {
      active = false; tested = false; profileRevision = undefined;
      return response({ ok: true, state: "inactive", cleanup_ok: true });
    }
    if (url.endsWith("/v1/host/connect")) {
      connected = true;
      return response({ ok: true, schema: "tokengold.agent.host.connection.v1", connection_id: connectionId,
        state: "connected" });
    }
    if (url.endsWith("/v1/ai/test")) {
      if (options.device) {
        deviceTestId = crypto.randomUUID();
        return response({ ...structuredClone(PRIVATE_RESULT), schema: "tokengold.agent.ai.test.result.v2",
          scope: "device", connection_id: connectionId, test_id: deviceTestId });
      }
      tested = true; return response(structuredClone(PRIVATE_RESULT));
    }
    throw new Error("unexpected protocol route");
  };
  const client = new AgentConnection({ ...time, onChange: options.onChange, autoRefresh: options.autoRefresh ?? false,
    sessionTicket: options.sessionTicket ?? null,
    fetchImpl: (url, request) => {
      calls.push({ url, request });
      return options.fetchWrapper ? options.fetchWrapper(url, request, next) : next(url, request);
    },
  });
  t.after(() => { client.close(); assert.equal(time.timers.size, 0); });
  if (!options.skipConnect) { await client.connect(); assert.equal(client.snapshot().state, "authorized"); }
  return { client, time, calls, activate: () => client.activateSeat(CONNECTION) };
}

test("首页搭档回执兼容旧助手，只在同一设备连接仍就绪时可见", async t => {
  const old = await protocolClient(t, { device: true });
  assert.equal(old.client.snapshot().deviceDriverReady, true);
  assert.equal(old.client.snapshot().companion, null);
  let replaced = false;
  const current = await protocolClient(t, { device: true, async fetchWrapper(url, request, next) {
    const result = next(url, request);
    if (url.endsWith("/v1/host/connect")) {
      assert.match(request.headers.accept, /host-connection\.v2/);
      assert.match(request.headers.accept, /host-connection\.v3/);
      assert.match(request.headers.accept, /application\/json;v=4/);
      assert.ok(Buffer.byteLength(request.headers.accept) <= 128, "浏览器跨来源连接须兼容旧版助手的预检");
      return response({ ...await result.json(), schema: "tokengold.agent.host.connection.v2",
        companion: { host: "claude_code", profile: "saved" } });
    }
    if (replaced && url.endsWith("/v1/status")) {
      const status = await result.json();
      status.host_connection.connection_id = crypto.randomUUID();
      return response(status);
    }
    return result;
  } });
  assert.deepEqual(current.client.snapshot().companion, { host: "claude_code", profile: "saved" });
  replaced = true;
  await current.client.check();
  assert.equal(current.client.snapshot().companion, null);
});

test("网页直连拒绝带有来源会话名称的设备回执", async t => {
  const fixture = await protocolClient(t, { device: true, skipConnect: true, async fetchWrapper(url, req, next) {
    const result = await next(url, req);
    if (!url.endsWith("/v1/host/connect")) return result;
    return response({ ...await result.json(), schema: "tokengold.agent.host.connection.v4",
      companion: { host: "codex", profile: "default" }, source_session_label: "未绑定的聊天",
      model_settings: { source: "host_default", model: "local-model", reasoning_effort: "high" } });
  } });
  await fixture.client.connect();
  const view = fixture.client.snapshot();
  assert.equal(view.state, "error"); assert.equal(view.companion, null);
  assert.ok(!JSON.stringify(view).includes("未绑定的聊天"));
});

test("刷新只保留助手位置时，显式恢复可以重新配对，但不能借此建立新游戏会话", async t => {
  const { client, calls } = await protocolClient(t, { device: true, recovery: true, skipConnect: true, sessionTicket: "" });
  await client.connect();
  await client.authorize();
  assert.equal(calls.length, 0);
  await client.authorize({ recoverSeat: true });
  assert.equal(client.snapshot().approved, true);
  const pair = calls.filter(c => c.url.endsWith("/v1/pairings/begin"));
  assert.equal(pair.length, 1);
  const body = JSON.parse(pair[0].request.body);
  assert.equal(body.schema, "tokengold.agent.pair.begin.v1");
  assert.ok(!Object.hasOwn(body, "session_ticket"));
  assert.ok(calls.every(c => !/\/(host|seats|ai|game-sessions)\//.test(c.url)));
  const count = calls.length;
  await client.connect({ automatic: true });
  assert.equal(calls.length, count);
  assert.equal(client.snapshot().deviceDriverReady, false);
});

test("非空损坏票据在显式恢复时也不退回普通授权", async t => {
  const { client, calls } = await protocolClient(t, { device: true, recovery: true, skipConnect: true, sessionTicket: "invalid" });
  await client.authorize({ recoverSeat: true });
  assert.equal(calls.length, 0);
  assert.equal(client.snapshot().state, "error");
});

for (const pending of [false, true]) {
  test(`恢复专用授权${pending ? '首次待批准' : '已有来源许可'}只配对及读取，不准备设备`, async (t) => {
    const f = await protocolClient(t, { device: true, recovery: true, skipConnect: true,
      fetchWrapper: async (url, request, next) => {
        const result = await next(url, request);
        if (!pending || !url.endsWith('/v1/pairings/begin')) return result;
        return response({ ...await result.json(), state: 'pending_local_approval' });
      } });
    await f.client.authorize();
    if (pending) {
      assert.equal(f.client.snapshot().state, 'approval_required');
      await f.client.waitForApproval();
    }
    assert.equal(f.client.snapshot().approved, true);
    assert.equal(f.client.snapshot().seatRecovery, true);
    await f.client.authorize(); // A fresh grant is reused, not replaced.
    assert.equal(f.calls.filter(c => c.url.endsWith('/v1/pairings/begin')).length, 1);
    assert.ok(f.calls.every(c => !/\/v1\/(host|seats|ai|profiles|challenges)\//.test(c.url)));
  });
}

test('恢复客户端消费单次肯定回执，保留档案版，零重建零私测', async (t) => {
  const f = await protocolClient(t, { device: true, recovery: true, skipConnect: true });
  await f.client.authorize();
  assert.equal(await f.client.resumeSeat(CONNECTION), true);
  assert.equal(f.client.snapshot().canRevokeSeat, true);
  assert.equal(f.client.snapshot().seatProfileRevision, 2);
  assert.equal(f.client.snapshot().driverReady, true);
  assert.equal(f.client.snapshot().aiReady, false);
  assert.equal(f.client.snapshot().privateTest, null);
  assert.deepEqual(f.calls.filter(c => /\/v1\/seats\//.test(c.url)).map(c => new URL(c.url).pathname), ['/v1/seats/resume']);
  assert.ok(f.calls.every(c => !/\/v1\/(host|ai)\//.test(c.url)));
  const sent = JSON.parse(f.calls.find(c => c.url.endsWith('/v1/seats/resume')).request.body);
  assert.deepEqual(sent.connection, CONNECTION);
  assert.equal(f.calls.filter(c => c.url.endsWith('/v1/diagnostics/check')).length, 1);
  assert.doesNotMatch(JSON.stringify(f.client.snapshot()), new RegExp(CONNECTION.model_token));
  const before = f.calls.length;
  await assert.rejects(f.client.resumeSeat(CONNECTION), { code: 'agent_driver_in_use' });
  assert.equal(f.calls.length, before);
});

for (const reason of ['unapproved', 'old_agent', 'extra_input', 'bad_token']) {
  test(`恢复前置拒绝 ${reason} 零转交请求`, async (t) => {
    const f = await protocolClient(t, { recovery: reason !== 'old_agent', skipConnect: reason === 'unapproved' });
    const payload = { ...CONNECTION, ...(reason === 'extra_input' ? { task_id: 'not allowed' } : {}) };
    if (reason === 'bad_token') payload.model_token = '';
    const before = f.calls.length;
    await assert.rejects(f.client.resumeSeat(payload));
    assert.equal(f.calls.length, before);
    assert.equal(f.client.snapshot().driverReady, false);
  });
}

for (const defect of ['activation', 'revision', 'boot', 'test_proof', 'receipt', 'lost']) {
  test(`恢复回执 ${defect} 不一致或丢失，拒绝绿色且保留清理围栏`, async (t) => {
    const seen = [];
    const f = await protocolClient(t, { recovery: true, onChange: v => seen.push(v),
      fetchWrapper: async (url, request, next) => {
        const result = await next(url, request);
        if (url.endsWith('/v1/seats/resume')) {
          if (defect === 'lost') throw new Error('transport lost after commit');
          if (defect === 'receipt') return response({ ...await result.json(), unexpected: true });
        }
        if (!url.endsWith('/v1/diagnostics/check')) return result;
        const value = await result.json();
        if (defect === 'activation') value.seat.activation_id = crypto.randomUUID();
        if (defect === 'revision') value.seat.profile_revision = 3;
        if (defect === 'boot') value.boot_id = crypto.randomUUID();
        if (defect === 'test_proof') value.gates.ai_test = true;
        return response(value);
      } });
    seen.length = 0;
    await assert.rejects(f.client.resumeSeat(CONNECTION));
    assert.equal(f.client.snapshot().driverReady, false);
    assert.equal(f.client.snapshot().seatSlotOccupied, true);
    assert.ok(seen.every(v => !v.driverReady && !v.aiReady));
    const before = f.calls.length;
    await assert.rejects(f.client.resumeSeat(CONNECTION));
    assert.equal(f.calls.length, before, 'unknown cleanup cannot silently retry');
  });
}

for (const boundary of ['cancel_challenge', 'cancel_sent', 'timeout', 'duplicate', 'copy']) {
  test(`恢复等待边界 ${boundary} 不重复或消费迟到结果`, async (t) => {
    const entered = deferred(), release = deferred();
    const challengeHeld = boundary === 'cancel_challenge' || boundary === 'copy';
    const f = await protocolClient(t, { recovery: true, fetchWrapper: async (url, request, next) => {
      if (url.endsWith(challengeHeld ? '/v1/challenges' : '/v1/seats/resume')) {
        entered.resolve(); await release.promise;
      }
      return next(url, request);
    } });
    const payload = { ...CONNECTION };
    const running = f.client.resumeSeat(payload);
    const rejected = !['duplicate', 'copy'].includes(boundary) ? assert.rejects(running) : null;
    await entered.promise;
    if (boundary === 'copy') payload.model_token = 'x'.repeat(43);
    else if (boundary === 'duplicate') await assert.rejects(f.client.resumeSeat(CONNECTION), { code: 'agent_driver_busy' });
    else if (boundary === 'timeout') { f.time.advance(5_001); await settle(); }
    else f.client.cancel();
    release.resolve();
    if (rejected) await rejected; else assert.equal(await running, true);
    const sent = f.calls.filter(c => c.url.endsWith('/v1/seats/resume'));
    assert.equal(sent.length, boundary === 'cancel_challenge' ? 0 : 1);
    if (boundary === 'copy') assert.equal(JSON.parse(sent[0].request.body).connection.model_token, CONNECTION.model_token);
    if (rejected) {
      assert.equal(f.client.snapshot().driverReady, false);
      assert.equal(f.client.snapshot().seatSlotOccupied, boundary !== 'cancel_challenge');
    }
  });
}

test("定期状态检查在未批准页面零自动网络，检查本身不取得grant", async (t) => {
  const f = await protocolClient(t, { device: true, autoRefresh: true, skipConnect: true });
  await f.client.networkRestored();
  f.time.advance(60_000); await settle();
  assert.equal(f.calls.length, 0);
  await f.client.check();
  f.time.advance(60_000); await settle();
  assert.equal(f.calls.length, 1);
  assert.equal(f.client.snapshot().approved, false);
});

test("已批准页面定期只读status，跨30秒仍新鲜且不重复模型私测", async (t) => {
  const f = await protocolClient(t, { device: true, autoSeat: true, autoRefresh: true });
  await f.activate(); await f.client.testAiResponse();
  const before = f.calls.length, checked = f.client.snapshot().checkedAt;
  f.time.advance(19_999); await settle();
  assert.equal(f.calls.length, before);
  for (let i = 0; i < 2; i++) {
    f.time.advance(i === 0 ? 1 : 20_000); await settle();
    assert.equal(f.client.snapshot().approved, true);
    assert.equal(f.client.snapshot().busy, false);
    assert.equal(f.client.snapshot().deviceAiReady, true);
    assert.equal(f.client.snapshot().autoSeatBinding, true);
    assert.equal(f.client.snapshot().canRevokeSeat, true);
  }
  assert.equal(f.client.snapshot().checkedAt, checked + 40_000);
  assert.equal(f.calls.length, before + 2);
  assert.ok(f.calls.slice(before).every(call => call.url.endsWith("/v1/status")));
});

test("只读status断网显示失败，下一次只读恢复不重连或发起模型", async (t) => {
  let unavailable = false;
  const f = await protocolClient(t, { device: true, autoRefresh: true, fetchWrapper: (url, request, next) => {
    if (unavailable && url.endsWith("/v1/status")) throw new Error("transport down");
    return next(url, request);
  } });
  const before = f.calls.length;
  unavailable = true; f.time.advance(20_000); await settle();
  assert.equal(f.client.snapshot().state, "error");
  assert.equal(f.client.snapshot().statusRetryPending, true);
  assert.equal(f.client.snapshot().deviceDriverReady, false);
  unavailable = false; f.time.advance(20_000); await settle();
  assert.equal(f.client.snapshot().state, "authorized");
  assert.equal(f.client.snapshot().statusRetryPending, false);
  assert.equal(f.client.snapshot().deviceDriverReady, true);
  assert.equal(f.calls.length, before + 2);
  assert.ok(f.calls.slice(before).every(call => call.url.endsWith("/v1/status")));
});

for (const route of ["/v1/discovery", "/v1/status"]) {
  test(`手动检查断网（${route}）后继续只读复查，保留原席清理能力，成功只恢复当前就绪`, async t => {
    let offline = null, changed;
    const f = await protocolClient(t, { device: true, autoRefresh: true, onChange: view => { changed = view; },
      fetchWrapper(url, request, next) {
        if (offline && url.endsWith(offline)) throw new Error("offline");
        return next(url, request);
      } });
    await f.activate();
    assert.equal(f.client.snapshot().statusRetryPending, false);
    offline = "/v1/status";
    f.time.advance(20_000); await settle();
    assert.equal(changed.statusRetryPending, true);
    f.time.advance(2_000);
    offline = route;
    await f.client.check();
    assert.equal(changed.state, "error");
    assert.equal(changed.statusRetryPending, true);
    assert.equal(changed.busy, false);
    assert.equal(changed.approved, false);
    assert.equal(changed.driverReady, false);
    assert.equal(changed.canRevokeSeat, true);
    assert.equal(changed.seatSlotOccupied, true);
    const before = f.calls.length;
    offline = null;
    if (route === "/v1/discovery") {
      f.time.advance(19_999); await settle();
      assert.equal(f.calls.length, before, "手动检查已替换旧的复查计时器");
      f.time.advance(1); await settle();
    } else await Promise.all([f.client.networkRestored(), f.client.networkRestored()]);
    assert.equal(changed.state, "authorized");
    assert.equal(changed.statusRetryPending, false);
    assert.equal(changed.driverReady, true);
    assert.equal(changed.aiReady, false);
    assert.equal(changed.canRevokeSeat, true);
    assert.equal(f.calls.length, before + 1);
    assert.ok(f.calls.at(-1).url.endsWith("/v1/status"));
  });
}

test("手动检查断网前已收到恢复信号，仅补查一次状态", async t => {
  const pending = deferred(), entered = deferred();
  let hold = false;
  const f = await protocolClient(t, { device: true, autoRefresh: true, fetchWrapper: async (url, request, next) => {
    if (hold && url.endsWith("/v1/discovery")) {
      entered.resolve(); await pending.promise;
      throw new Error("offline");
    }
    return next(url, request);
  } });
  await f.activate();
  hold = true;
  const before = f.calls.length;
  const checking = f.client.check();
  await entered.promise;
  f.client.networkRestored();
  f.client.networkRestored();
  pending.resolve(); await checking;
  assert.deepEqual(f.calls.slice(before).map(call => new URL(call.url).pathname), ["/v1/discovery", "/v1/status"]);
  assert.equal(f.client.snapshot().statusRetryPending, false);
  assert.equal(f.client.snapshot().driverReady, true);
});

for (const reason of ["no_grant", "manual_only", "invalid", "revoked", "new_boot", "shutting_down"]) {
  test(`手动检查遇 ${reason} 不自动探测、配对或重试`, async t => {
    let broken = false;
    const f = await protocolClient(t, { device: true, autoRefresh: reason !== "manual_only", skipConnect: reason === "no_grant",
      fetchWrapper: async (url, request, next) => {
        if (!broken) return next(url, request);
        if (reason === "no_grant" || reason === "manual_only") throw new Error("offline");
        if (reason === "new_boot") {
          const result = await next(url, request).json();
          return response({ ...result, boot_id: crypto.randomUUID() });
        }
        if (!url.endsWith("/v1/status")) return next(url, request);
        if (reason === "invalid") return response({ ok: true, unexpected: true });
        return response({ ok: false, code: reason === "revoked" ? "agent_grant_rejected" : "agent_unavailable" });
      } });
    if (reason !== "no_grant") await f.activate();
    broken = true;
    await f.client.check();
    const view = f.client.snapshot();
    assert.equal(view.state, reason === "new_boot" ? "available" : "error");
    assert.equal(view.statusRetryPending, false);
    assert.equal(view.driverReady, false);
    assert.equal(view.seatSlotOccupied, reason !== "no_grant");
    if (["new_boot", "revoked"].includes(reason)) assert.equal(view.canDisconnect, false);
    const before = f.calls.length;
    await f.client.networkRestored();
    f.time.advance(60_000); await settle();
    assert.equal(f.calls.length, before);
  });
}

test("手动检查断网后停止等待保留原席清理权，再次主动核验无需新授权或新任务", async t => {
  const entered = deferred(), late = deferred();
  let offline = false, holding = false;
  const f = await protocolClient(t, { device: true, autoRefresh: true, async fetchWrapper(url, request, next) {
    if (offline) throw new Error("offline");
    if (holding && url.endsWith("/v1/status")) {
      entered.resolve(); await late.promise;
    }
    return next(url, request);
  } });
  await f.activate();
  offline = true;
  await f.client.check();
  assert.equal(f.client.snapshot().statusRetryPending, true);
  offline = false;
  holding = true;
  const checking = f.client.check();
  await entered.promise;
  f.client.networkRestored();
  f.client.cancel();
  late.resolve(); await checking;
  assert.equal(f.client.snapshot().statusRetryPending, false);
  assert.equal(f.client.snapshot().driverReady, false);
  assert.equal(f.client.snapshot().canRevokeSeat, true);
  const before = f.calls.length;
  holding = false;
  await f.client.networkRestored();
  f.time.advance(60_000); await settle();
  assert.equal(f.calls.length, before);
  await f.client.check();
  assert.equal(f.client.snapshot().driverReady, true);
  assert.deepEqual(f.calls.slice(before).map(call => new URL(call.url).pathname), ["/v1/discovery", "/v1/status"]);
});

test("激活回执传输失联不排入只读复查，不解除清理要求", async t => {
  const f = await protocolClient(t, { device: true, autoRefresh: true, fetchWrapper(url, request, next) {
    const result = next(url, request);
    if (url.endsWith("/v1/seats/activate")) throw new Error("offline");
    return result;
  } });
  await f.activate();
  const before = f.calls.length;
  assert.equal(f.client.snapshot().statusRetryPending, false);
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  await f.client.networkRestored();
  f.time.advance(60_000); await settle();
  assert.equal(f.calls.length, before);
});

test("网络恢复只提前一次已排队的助手状态复查，不重复激活、私测或占用旧计时器", async t => {
  let down = false;
  const f = await protocolClient(t, { device:true, autoRefresh:true, fetchWrapper:(url, request, next)=>{
    if (down && url.endsWith("/v1/status")) throw new Error("offline");
    return next(url,request);
  } });
  await f.activate();
  const before = f.calls.length;
  await f.client.networkRestored();
  assert.equal(f.calls.length, before);
  down = true;
  f.time.advance(20_000); await settle();
  assert.equal(f.client.snapshot().state, "error");
  down = false;
  f.time.advance(5_000);
  await Promise.all([f.client.networkRestored(), f.client.networkRestored()]);
  assert.equal(f.client.snapshot().state, "authorized");
  assert.equal(f.client.snapshot().driverReady, true);
  assert.equal(f.calls.length, before+2);
  f.time.advance(15_000); await settle();
  assert.equal(f.calls.length, before+2);
  f.time.advance(5_000); await settle();
  assert.equal(f.calls.length, before+3);
  assert.ok(f.calls.slice(before).every(call => call.url.endsWith("/v1/status")));
});

for (const outcome of ["transport", "valid", "revoked", "invalid", "close", "still_offline"]) {
  test(`网络恢复先于定时读取结束（${outcome}），仅传输失败可紧接一次只读复查`, async t => {
    const pending = deferred(), entered = deferred();
    let holding = false, attempts = 0;
    const f = await protocolClient(t, { device:true, autoRefresh:true, fetchWrapper:async (url, request, next)=>{
      if (!holding || !url.endsWith("/v1/status")) return next(url,request);
      if (++attempts === 1) {
        entered.resolve(); await pending.promise;
        if (outcome === "valid") return next(url,request);
        if (outcome === "revoked") return response({ok:false,code:"agent_grant_rejected"});
        if (outcome === "invalid") return response({ok:true, unexpected:true});
        throw new Error("offline");
      }
      if (outcome === "still_offline") {
        // 模拟补查期间到达的一次上线提示。额外查询仍失败，但不再人为制造
        // 新的上线事件，让下方次数断言能识别重入，避免错误实现无限自激。
        if (attempts === 2) f.client.networkRestored();
        throw new Error("offline");
      }
      return next(url,request);
    } });
    await f.activate();
    const before = f.calls.length;
    holding = true; f.time.advance(20_000); await entered.promise;
    f.client.networkRestored();
    f.client.networkRestored();
    assert.equal(attempts, 1);
    if (outcome === "close") f.client.close();
    pending.resolve(); await settle();
    const retried = ["transport","still_offline"].includes(outcome);
    assert.equal(attempts, retried ? 2 : 1);
    assert.equal(f.client.snapshot().driverReady, ["transport","valid"].includes(outcome));
    assert.ok(f.calls.slice(before).every(c=>c.url.endsWith("/v1/status")));
    f.time.advance(19_999); await settle();
    assert.equal(attempts, retried ? 2 : 1);
  });
}

test("恢复提示仍然断网时仅重排状态查询，关闭后不会再发请求", async t => {
  let down = false;
  const f = await protocolClient(t, { device:true, autoRefresh:true, fetchWrapper:(url, request, next)=>{
    if (down && url.endsWith("/v1/status")) throw new Error("offline");
    return next(url,request);
  } });
  const before = f.calls.length;
  down = true;
  f.time.advance(20_000); await settle();
  await f.client.networkRestored();
  assert.equal(f.client.snapshot().state, "error");
  f.time.advance(20_000); await settle();
  assert.equal(f.calls.length, before+3);
  f.client.close();
  await f.client.networkRestored();
  f.time.advance(60_000); await settle();
  assert.equal(f.calls.length, before+3);
});

for (const reason of ["invalid", "revoked", "new_boot"]) {
  test(`定期status遇${reason}停止，不自动配对或重试`, async (t) => {
    let broken = false;
    const f = await protocolClient(t, { device: true, autoRefresh: true, fetchWrapper: async (url, request, next) => {
      if (!broken || !url.endsWith("/v1/status")) return next(url, request);
      if (reason === "revoked") return response({ ok: false, code: "agent_grant_rejected" });
      const value = await next(url, request).json();
      if (reason === "invalid") value.unexpected = "not a compatible status";
      else value.boot_id = crypto.randomUUID();
      return response(value);
    } });
    const before = f.calls.length;
    broken = true; f.time.advance(20_000); await settle();
    assert.equal(f.client.snapshot().state, "error");
    assert.equal(f.client.snapshot().approved, false);
    await f.client.networkRestored();
    f.time.advance(100_000); await settle();
    assert.equal(f.calls.length, before + 1);
  });
}

for (const action of ["cancel", "close", "revoke", "expiry"]) {
  test(`后台status被${action}优先打断，迟到结果不恢复旧席`, async (t) => {
    let holding = false, heldSignal;
    const pending = deferred(), entered = deferred();
    const f = await protocolClient(t, { device: true, autoRefresh: true, fetchWrapper: async (url, request, next) => {
      const result = next(url, request);
      if (holding && url.endsWith("/v1/status")) {
        heldSignal = request.signal; entered.resolve(); await pending.promise;
      }
      return result;
    } });
    await f.activate();
    holding = true; f.time.advance(20_000); await entered.promise;
    assert.equal(f.client.snapshot().busy, false, "read-only polling cannot disable human controls");
    holding = false;
    if (action === "revoke") await f.client.revokeSeat();
    else if (action === "expiry") f.time.advance(8 * 60 * 60_000);
    else f.client[action]();
    assert.equal(heldSignal.aborted, true);
    pending.resolve(); await settle();
    assert.equal(f.client.snapshot().driverReady, false);
    if (action === "revoke") assert.equal(f.client.snapshot().seat, "inactive");
    else {
      const before = f.calls.length;
      f.time.advance(60_000); await settle();
      assert.equal(f.calls.length, before);
      assert.equal(f.client.snapshot().approved, false);
    }
  });
}

test("后台计时器延迟不会延长30秒绿色期限，悬挂status仍有5秒界限", async (t) => {
  let holding = false;
  const pending = deferred(), entered = deferred();
  const f = await protocolClient(t, { device: true, autoRefresh: true, fetchWrapper: async (url, request, next) => {
    if (holding && url.endsWith("/v1/status")) { entered.resolve(); await pending.promise; }
    return next(url, request);
  } });
  holding = true; f.time.advance(20_000); await entered.promise;
  const checked = f.client.snapshot().checkedAt;
  f.time.jump(15_000); // browser throttles both timers; do not invoke them to hide expiry.
  assert.equal(f.client.snapshot().approved, false);
  assert.equal(f.client.snapshot().deviceDriverReady, false);
  assert.equal(f.client.snapshot().checkedAt, checked);
  pending.resolve(); await settle();
  assert.equal(f.client.snapshot().state, "error");
  assert.equal(f.client.snapshot().approved, false);
});

for (const [route, budget, delay] of [
  ["/v1/seats/activate", 70_000, 59_999],
  ["/v1/ai/test", 92_000, 86_997],
]) {
  test(`长操作 ${route} 覆盖准备/响应/清理等待，双击不重复请求`, async (t) => {
    const entered = deferred(), release = deferred();
    const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
      if (!url.endsWith(route)) return next(url, request);
      entered.resolve(request.signal);
      await release.promise;
      return next(url, request);
    } });
    if (route.endsWith("/test")) await f.activate();
    const pending = route.endsWith("/test") ? f.client.testAiResponse() : f.activate();
    const signal = await entered.promise;
    await f.client.testAiResponse(); await f.activate();
    f.time.advance(5_000);
    assert.equal(signal.aborted, false);
    assert.equal(f.client.snapshot().busy, true);
    assert.equal(f.client.snapshot().aiReady, false);
    f.time.advance(delay - 5_000);
    assert.equal(signal.aborted, false);
    assert.ok(delay < budget);
    release.resolve();
    const result = await pending;
    assert.equal(f.client.snapshot().state, "authorized");
    assert.equal(f.client.snapshot().driverReady, true);
    if (route.endsWith("/test")) {
      assert.equal(result.text, PRIVATE_RESULT.text);
      assert.equal(f.client.snapshot().aiReady, true);
    }
    assert.equal(f.calls.filter((call) => call.url.endsWith(route)).length, 1);
  });

  test(`长操作 ${route} 在 ${budget}ms 终止等待，不因迟到响应自动重试`, async (t) => {
    const entered = deferred(), release = deferred();
    const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
      if (!url.endsWith(route)) return next(url, request);
      entered.resolve(request.signal);
      await release.promise; // Deliberately ignores AbortSignal.
      return next(url, request);
    } });
    if (route.endsWith("/test")) await f.activate();
    const pending = route.endsWith("/test") ? f.client.testAiResponse() : f.activate();
    const signal = await entered.promise;
    f.time.advance(budget - 1);
    assert.equal(signal.aborted, false);
    f.time.advance(1);
    assert.equal(await pending, route.endsWith("/test") ? null : undefined);
    assert.equal(signal.aborted, true);
    assert.equal(f.client.snapshot().state, "error");
    const count = f.calls.length;
    release.resolve(); await settle();
    f.time.advance(120_000);
    assert.equal(f.calls.length, count);
    assert.equal(f.calls.filter((call) => call.url.endsWith(route)).length, 1);
    assert.equal(f.client.snapshot().aiReady, false);
    assert.equal(f.client.snapshot().driverReady, false);
  });
}

for (const point of ["headers", "body", "grant"]) {
  test(`私测 ${point} 边界复查实际到期时间，计时器未执行也不接受迟到成功`, async (t) => {
    const entered = deferred(), release = deferred();
    let time;
    const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
      if (!url.endsWith("/v1/ai/test")) return next(url, request);
      const result = next(url, request);
      if (point === "body") {
        const value = await result.text();
        return new Response(new ReadableStream({ pull(controller) {
          entered.resolve();
          return release.promise.then(() => {
            try { controller.enqueue(new TextEncoder().encode(value)); controller.close(); } catch { /* cancelled stream */ }
          });
        } }, { highWaterMark: 0 }));
      }
      entered.resolve(); await release.promise;
      return result;
    } });
    time = f.time;
    await f.activate();
    if (point === "grant") { time.jump(8 * 60 * 60_000 - 1_000); await f.client.check(); }
    const pending = f.client.testAiResponse();
    await entered.promise;
    time.jump(point === "grant" ? 1_000 : 92_000);
    release.resolve();
    assert.equal(await pending, null);
    assert.equal(f.client.snapshot().state, "error");
    assert.equal(f.client.snapshot().aiReady, false);
    assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/ai/test")).length, 1);
  });
}

test("私测读取途中取消立即结束等待；迟到成功不重建就绪状态", async (t) => {
  const entered = deferred(), release = deferred();
  const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
    if (!url.endsWith("/v1/ai/test")) return next(url, request);
    const value = await next(url, request).text();
    return new Response(new ReadableStream({ pull(controller) {
      entered.resolve();
      return release.promise.then(() => {
        try { controller.enqueue(new TextEncoder().encode(value)); controller.close(); } catch { /* cancelled stream */ }
      });
    } }, { highWaterMark: 0 }));
  } });
  await f.activate();
  const pending = f.client.testAiResponse(); await entered.promise;
  f.client.cancel("已取消");
  assert.equal(await pending, null);
  release.resolve(); await settle();
  assert.equal(f.client.snapshot().state, "idle");
  assert.equal(f.client.snapshot().error, "已取消");
  assert.equal(f.client.snapshot().aiReady, false);
  assert.equal(f.client.snapshot().driverReady, false);
});

test("私测终态后的诊断若取消或席位改变，不能把正文返回页面", async (t) => {
  for (const mode of ["cancel", "seat", "gate", "expired"]) {
    await t.test(mode, async (t) => {
      let client, time, tested = false;
      const f = await protocolClient(t, {
        onChange: (view) => {
          if (!view.aiReady) return;
          if (mode === "cancel") client.cancel("已取消");
          if (mode === "expired") time.jump(8 * 60 * 60_000);
        },
        fetchWrapper: async (url, request, next) => {
          const result = next(url, request);
          if (url.endsWith("/v1/ai/test")) tested = true;
          if (!tested || !url.endsWith("/v1/diagnostics/check") || ["cancel", "expired"].includes(mode)) return result;
          const value = await result.json();
          if (mode === "seat") value.seat.activation_id = crypto.randomUUID();
          else value.gates.ai_test = false;
          return response(value);
        },
      });
      client = f.client;
      time = f.time;
      await f.activate();
      assert.equal(await client.testAiResponse(), null);
      assert.equal(client.snapshot().aiReady, false);
      assert.equal(client.snapshot().driverReady, false);
    });
  }
});

test("私测成功的绿色状态在新操作、取消与30秒过期时清除", async (t) => {
  for (const mode of ["checking", "cancel", "stale", "delayed_timer"]) {
    await t.test(mode, async (t) => {
      const f = await protocolClient(t);
      await f.activate();
      assert.ok(await f.client.testAiResponse());
      assert.equal(f.client.snapshot().aiReady, true);
      if (mode === "checking") {
        const pending = f.client.check();
        assert.equal(f.client.snapshot().driverReady, false);
        assert.equal(f.client.snapshot().aiReady, false);
        await pending;
      } else {
        if (mode === "cancel") f.client.cancel();
        else if (mode === "delayed_timer") f.time.jump(30_000);
        else f.time.advance(30_000);
        assert.equal(f.client.snapshot().driverReady, false);
        assert.equal(f.client.snapshot().aiReady, false);
      }
    });
  }
});

for (const [label, mutate] of [
  ["runtime缺字段", (v) => { delete v.runtime.source; }],
  ["runtime额外字段", (v) => { v.runtime.thread_id = "PRIVATE_REMOTE_TEXT"; }],
  ["runtime空对象", (v) => { v.runtime = {}; }],
  ["runtime空值", (v) => { v.runtime = null; }],
  ["runtime数组", (v) => { v.runtime = []; }],
  ["runtime非文本", (v) => { v.runtime.model = {}; }],
  ["runtime空文本", (v) => { v.runtime.model = ""; }],
  ["runtime纯空白", (v) => { v.runtime.model = " "; }],
  ["runtime超长", (v) => { v.runtime.model = "x".repeat(257); }],
  ["runtime换行", (v) => { v.runtime.source = "source\nPRIVATE_REMOTE_TEXT"; }],
  ["runtimeNUL", (v) => { v.runtime.model = "model\0PRIVATE_REMOTE_TEXT"; }],
  ["错误终态", (v) => { v.status = "cancelled"; }],
  ["错误可见性", (v) => { v.visibility = "public"; }],
  ["错误测试ID", (v) => { v.test_id = "old"; }],
  ["响应时间非整数", (v) => { v.response_elapsed_ms = 0.5; }],
  ["响应超过25秒", (v) => { v.response_elapsed_ms = 25_001; }],
]) {
  test(`私测协议负例：${label}失败关闭且不自动重试`, async (t) => {
    const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
      const result = next(url, request);
      if (!url.endsWith("/v1/ai/test")) return result;
      const value = await result.json(); mutate(value); return response(value);
    } });
    await f.activate();
    assert.equal(await f.client.testAiResponse(), null);
    assert.equal(f.client.snapshot().state, "error");
    assert.equal(f.client.snapshot().aiReady, false);
    assert.doesNotMatch(JSON.stringify(f.client.snapshot()), /PRIVATE_REMOTE_TEXT/);
    assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/ai/test")).length, 1);
  });
}

for (const operation of ["seat.activate", "ai.test"]) {
  test(`${operation} 拒绝可被字符串强转的nonce，零副作用请求`, async (t) => {
    let corrupt = false;
    const f = await protocolClient(t, { fetchWrapper: async (url, request, next) => {
      const result = next(url, request);
      if (!corrupt || !url.endsWith("/v1/challenges")) return result;
      const value = await result.json(); value.nonce = [value.nonce]; return response(value);
    } });
    if (operation === "ai.test") await f.activate();
    corrupt = true;
    if (operation === "ai.test") assert.equal(await f.client.testAiResponse(), null);
    else await f.activate();
    assert.equal(f.client.snapshot().state, "error");
    const route = operation === "ai.test" ? "/v1/ai/test" : "/v1/seats/activate";
    assert.equal(f.calls.filter((call) => call.url.endsWith(route)).length, 0);
  });
}
