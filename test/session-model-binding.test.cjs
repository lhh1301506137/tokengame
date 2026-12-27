"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, randomBytes } = require("node:crypto");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { bindSession, requestTicket } = require("../plugins/tokengame/codex/bind-session.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { makeRuntime, fallback, ROOT } = require("../test-support/session-model-runtime.cjs");
const { openTableScenario, AI_TEXT } = require("../test-support/managed-table-scenario.cjs");

const TABLE = "http://127.0.0.1:7802", SOURCE = randomUUID();
const runtimeFixture = () => makeRuntime(SOURCE);


test("会话入口只读宿主给当前会话的 ID，链接只带一次性票据和目标实例", async () => {
  const token = randomBytes(32).toString("base64url"), calls = [];
  const issue = async (port, data) => { calls.push([port, data]); return { ok: true, schema: "tokengold.agent.session-link.v1", token }; };
  const env = { CODEX_THREAD_ID: SOURCE.toUpperCase(), CODEX_SESSION_ID: randomUUID() };
  assert.equal(await bindSession(["--secondary", "--table", "https://table.example/"], env, issue),
    "https://table.example/?from=codex#tg-session=secondary." + token);
  assert.deepEqual(calls, [[7811, { schema: "tokengold.agent.session-link.request.v1", thread_id: SOURCE, table_origin: "https://table.example" }]]);
  await assert.rejects(bindSession([], { CODEX_SESSION_ID: SOURCE }, issue), /current_session_required/);
  for (const args of [["--thread", SOURCE], ["--model", "other"], ["--table", "http://remote.example"]]) {
    await assert.rejects(bindSession(args, env, issue));
  }
  assert.equal(calls.length, 1);
  assert.equal(await bindSession(["--game"], env, issue), TABLE + "/?from=codex#tg-session=primary." + token);
  assert.deepEqual(calls[1], [7810, { schema: "tokengold.agent.session-link.request.v2", thread_id: SOURCE, table_origin: TABLE }]);
  await assert.rejects(bindSession(["--game", "--game"], env, issue), /invalid_arguments/);
});

test("CLI、网页配对和正式驱动沿用所选会话，网页直连仍用默认，凭据和对话不进入模型", async t => {
  const { state, factory } = runtimeFixture();
  state.localEffort = "low";
  state.sourceTitle = "我的德扑联调";
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tg-session-settings-"));
  const agent = new LocalAgent({ port: 0, stateDirectory: directory }, { driverFactory: factory });
  await agent.start();
  const pages = [];
  t.after(async () => { for (const page of pages) page.close(); await agent.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  agent.device.approve(TABLE);
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const page = (ticket, origin = TABLE) => {
    const control = new AgentConnection({ agentOrigin: agent.origin, sessionTicket: ticket,
      fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin } }) });
    pages.push(control); return control;
  };
  const port = new URL(agent.origin).port;
  const link = await bindSession([], { CODEX_THREAD_ID: SOURCE }, (_, body) => requestTicket(port, body));
  const token = new URL(link).hash.split(".").pop();
  assert.ok(!link.includes(SOURCE));
  const wrong = page(token, "http://localhost:7802");
  await wrong.connect(); assert.match(wrong.snapshot().error, /链接已失效/);
  const bound = page(token);
  await bound.connect();
  assert.equal(bound.snapshot().deviceDriverReady, false);
  assert.equal(bound.snapshot().gameCatalog.sessions.length, 0);
  assert.equal(state.messages.length, 0);
  await bound.connectGameSession("new");
  assert.deepEqual(bound.snapshot().companion.settings, { source: "bound_session", model: "chat-model", reasoning_effort: "high" });
  assert.equal(bound.snapshot().companion.sourceSessionLabel, state.sourceTitle);
  assert.equal(state.paid, 0);
  assert.doesNotMatch(JSON.stringify(bound.snapshot()), new RegExp(SOURCE + "|private-source"));
  const reused = page(token);
  await reused.connect(); assert.match(reused.snapshot().error, /链接已失效/);
  const game = agent.hostConnection.driver;
  assert.ok(!JSON.stringify(game.status()).includes(state.sourceTitle));
  state.settings = { model: "new-chat-model", modelProvider: "second-provider", reasoningEffort: "max" };
  const turn = await game.evaluate({ modelContext: { public_chat: "牌桌消息" } });
  assert.equal(turn.runtime.model, "new-chat-model"); assert.equal(turn.runtime.model_provider, "second-provider");
  state.settings.reasoningEffort = "medium";
  const probe = await game.testAiResponse();
  assert.equal(probe.runtime.reasoning_effort, "medium");
  const turns = state.messages.filter(m => m.method === "turn/start");
  assert.deepEqual(turns.map(m => [m.params.model, m.params.effort]), [["new-chat-model", "max"], ["new-chat-model", "medium"]]);
  assert.notEqual(turns[0].params.threadId, turns[1].params.threadId);
  assert.equal(state.messages.filter(m => m.method === "thread/read").length, 3);
  for (const m of state.messages) {
    assert.ok(!JSON.stringify(m).includes(state.sourceTitle), "显示名称不能进入发往宿主的游戏或私测请求");
    if (m.method === "thread/read") assert.deepEqual(m.params, { threadId: SOURCE, includeTurns: false });
    else assert.doesNotMatch(JSON.stringify(m), new RegExp(SOURCE + "|private-source|" + token));
  }
  const direct = page(null); await direct.connect();
  await direct.connectGameSession("new");
  assert.equal(direct.snapshot().companion.sourceSessionLabel, undefined);
  assert.deepEqual(direct.snapshot().companion.settings, { source: "host_default", model: fallback.model, reasoning_effort: "low" });
  assert.equal(state.messages.at(-2).method, "thread/start");
  assert.equal(Object.hasOwn(state.messages.at(-2).params, "model"), false);
  assert.equal(state.paid, 2);
});

test("系统连接优先恢复上次选择，空目录等待确认，自建 Codex 会话须由该会话的链接登记", async t => {
  const { state, factory } = runtimeFixture();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tg-game-assignment-"));
  const agent = new LocalAgent({ port: 0, stateDirectory: directory }, { driverFactory: factory });
  const pages = [];
  await agent.start();
  t.after(async () => {
    for (const p of pages) p.close();
    await agent.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  agent.device.approve(TABLE);
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  function page(ticket = null) {
    const p = new AgentConnection({ agentOrigin: agent.origin, sessionTicket: ticket,
      fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin: TABLE } }) });
    pages.push(p);
    return p;
  }

  const first = page();
  await first.connect({ automatic: true });
  assert.deepEqual(first.snapshot().gameCatalog.sessions, []);
  assert.equal(state.messages.length, 0);
  const [grant] = agent.grants.values();
  await assert.rejects(agent.connectHost(grant, "adopt"), { code: "agent_game_session_not_found" });
  await first.connectGameSession("new", { automatic: true });
  const preferred = first.snapshot().gameCatalog.sessions[0];
  assert.equal(first.snapshot().gameAssignment, "system");
  await first.connectGameSession("new");
  assert.notEqual(first.snapshot().gameSession.session_id, preferred.session_id);
  assert.equal(first.snapshot().gameAssignment, "manual");

  const returning = page();
  await returning.connect({ automatic: true, preferredKey: preferred.key });
  assert.equal(returning.snapshot().gameSession.session_id, preferred.session_id);
  assert.equal(returning.snapshot().gameAssignment, "system");
  assert.equal(state.starts, 2);
  assert.equal(state.paid, 0);

  const link = await bindSession(["--game"], { CODEX_THREAD_ID: SOURCE },
    (_, body) => requestTicket(new URL(agent.origin).port, body));
  const imported = page(new URL(link).hash.split(".").at(-1));
  await imported.connect({ automatic: true });
  assert.equal(imported.snapshot().gameCatalog.adoptableId, SOURCE);
  assert.equal(imported.snapshot().gameSession, null);
  const before = state.messages.length;
  await imported.connectGameSession(SOURCE);
  await imported.connectGameSession("new");
  assert.equal(state.messages.length, before);

  state.sourceCwd = path.dirname(ROOT);
  await imported.connectGameSession("adopt");
  assert.match(imported.snapshot().error, /当前项目/);
  assert.equal(state.messages.at(-1).method, "thread/read");
  state.sourceCwd = ROOT;
  state.sourceStatus = "active";
  await imported.connect();
  await imported.connectGameSession("adopt");
  assert.match(imported.snapshot().error, /空闲/);
  assert.equal(state.messages.at(-1).method, "thread/read");

  state.sourceStatus = "notLoaded";
  state.writerThread = randomUUID();
  await imported.connect();
  await imported.connectGameSession("adopt");
  assert.match(imported.snapshot().error, /宿主拒绝了请求/);
  assert.doesNotMatch(imported.snapshot().error, /另一个 Codex 客户端使用/);
  assert.ok(!imported.snapshot().error.includes(state.writerThread));
  assert.equal(imported.snapshot().writerRetryId, undefined);

  state.sourceStatus = "idle";
  state.writerThread = SOURCE;
  await imported.connect();
  await imported.connectGameSession("adopt");
  assert.match(imported.snapshot().error, /另一个 Codex 客户端使用/);
  assert.equal(imported.snapshot().writerRetryId, SOURCE);
  assert.equal(imported.snapshot().approved, false);
  assert.equal(imported.snapshot().deviceDriverReady, false);
  assert.equal(imported.snapshot().canDisconnect, true);
  assert.equal(imported.snapshot().gameCatalog, null);
  assert.equal(imported.snapshot().gameSession, null);
  assert.equal(state.starts, 2);
  assert.equal(state.paid, 0);

  delete state.writerThread;
  state.sourceTitle = "游戏对战测试";
  const resumes = () => state.messages.filter(message => message.method === "thread/resume").length;
  const attempted = resumes();
  await Promise.all([imported.retryGameSession(), imported.retryGameSession()]);
  await imported.retryGameSession();
  assert.equal(resumes(), attempted + 1);
  const adopted = imported.snapshot();
  assert.equal(adopted.writerRetryId, undefined);
  assert.equal(adopted.gameAssignment, "manual");
  assert.equal(adopted.gameSession.session_id, SOURCE);
  assert.equal(adopted.companion.sourceSessionLabel, state.sourceTitle);
  assert.deepEqual(adopted.companion.settings, { source: "game_session", model: "chat-model", reasoning_effort: "high" });
  const read = state.messages.filter(message => message.method === "thread/read");
  assert.ok(read.every(message => message.params.threadId === SOURCE && message.params.includeTurns === false));
  const adoptedResume = state.messages.find(message => message.method === "thread/resume" && message.params.threadId === SOURCE);
  assert.equal(adoptedResume.params.excludeTurns, true);
  assert.equal(adoptedResume.params.sandbox, "read-only");
  assert.equal(adoptedResume.params.approvalPolicy, "never");
  assert.equal(state.starts, 2);
  assert.equal(state.paid, 0);

  const saved = adopted.gameCatalog.sessions.find(item => item.session_id === SOURCE);
  const sentBefore = state.messages.length;
  const fresh = page();
  for (const preferredKey of [null, "f".repeat(64)]) {
    await fresh.connect({ automatic: true, preferredKey });
    assert.equal(fresh.snapshot().approved, true);
    assert.equal(fresh.snapshot().gameSession, null, "未指定或已丢失的偏好不能由他人的会话补位");
    assert.ok(fresh.snapshot().gameCatalog.sessions.some(item => item.key === saved.key));
    assert.equal(state.messages.length, sentBefore, "不发送读取、恢复或模型请求");
  }
  const ordinary = page();
  state.writerThread = SOURCE;
  await ordinary.connect({ automatic: true, preferredKey: saved.key });
  assert.equal(ordinary.snapshot().writerRetryId, SOURCE);
  delete state.writerThread;
  await ordinary.retryGameSession();
  assert.equal(ordinary.snapshot().error, "");
  assert.equal(ordinary.snapshot().gameSession.session_id, SOURCE);
  assert.equal(ordinary.snapshot().companion.settings.source, "game_session");
  assert.equal(Object.hasOwn(ordinary.snapshot().gameCatalog, "adoptableId"), false);
  assert.equal(state.starts, 2);
  assert.equal(state.paid, 0);

  state.settings.reasoningEffort = "low";
  const result = await agent.hostConnection.driver.evaluate({ modelContext: { sample: "合成牌局" }, aiProfile: {} });
  assert.equal(result.runtime.reasoning_effort, "low");
  assert.equal(state.paid, 1);
  const turn = state.messages.find(message => message.method === "turn/start");
  assert.equal(turn.params.threadId, SOURCE);
  assert.doesNotMatch(JSON.stringify(turn.params), /private-source/);
});

test("原聊天占用诊断分别记录首次状态、实际恢复和转发，不保留身份或错误原文", async t => {
  const { fixture, initialize, threadResult } = require("../test-support/fake-codex-app-server.cjs");
  for (const [status, result] of [["idle", "writer_busy"], ["notLoaded", "rejected"], ["notLoaded", "confirmed"],
    ["active", "not_attempted"], ["private-host-value", "not_attempted"]]) {
    const caller = randomUUID();
    const f = fixture((m, api) => {
      initialize(m, api);
      if (m.method === "config/read") api.respond(m.id, { origins: {}, config: {
        features: { plugins: false, remote_plugin: false }, model_reasoning_effort: null } });
      if (m.method === "skills/list") api.respond(m.id, { data: [{ cwd: ROOT, skills: [], errors: [] }] });
      if (m.method === "thread/read") api.respond(m.id, { thread: { id: m.params.threadId, turns: [], cwd: ROOT,
        model: "gpt-test", modelProvider: "openai", reasoningEffort: "high", status: { type: status } } });
      if (m.method === "thread/resume") {
        if (result === "confirmed") api.respond(m.id, threadResult(SOURCE));
        else api.raw(JSON.stringify({ id: m.id, error: { code: -32600,
          message: "thread " + (result === "writer_busy" ? SOURCE : caller) + " already has an active writer" } }) + "\n");
      }
    });
    const relay = result === "writer_busy";
    const client = f.client({ adoptedThreadId: SOURCE, sourcePolicy: "disable_local_candidate",
      ...(relay && { desktopRelay: { callerId: caller, server: {} } }) });
    t.after(() => client.close());
    const before = client.localDiagnostics().adoption;
    if (result === "not_attempted") {
      await assert.rejects(client.readSessionModel(), { code: "app_server_session_model_unavailable" });
    } else {
      const selection = await client.readSessionModel();
      const work = client.resumeThread(SOURCE, {}, selection);
      if (result === "confirmed") await work;
      else await assert.rejects(work, { code: relay ? "app_server_thread_writer_busy" : "app_server_request_rejected" });
      if (relay) {
        assert.equal(client.localDiagnostics().adoption.relay, "available");
        await assert.rejects(client.connectDesktopRelay(selection, new AbortController().signal), { code: "app_server_thread_writer_busy" });
      }
    }
    assert.deepEqual(client.localDiagnostics().adoption, {
      first_status: status === "private-host-value" ? "unknown" : status, direct_resume: result, relay: relay ? "attempted" : "unavailable",
    });
    assert.equal(before.first_status, null);
    assert.equal(Object.isFrozen(client.localDiagnostics().adoption), true);
    assert.equal(f.messages.filter(m => m.method === "thread/resume").length, result === "not_attempted" ? 0 : 1);
    assert.equal(f.messages.some(m => m.method === "turn/start"), false);
  }
});

test("原会话重试须有明确占用回执，过期、换助手、换目录和回执不明均停止", async t => {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  for (const variant of ["wrong-code", "extra", "expired", "boot", "catalog", "lost", "busy-again"]) {
    const { state, factory } = runtimeFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-writer-"));
    const agent = new LocalAgent({ port: 0, stateDirectory: dir }, { driverFactory: factory });
    t.after(async () => { await agent.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
    await agent.start();
    agent.device.approve(TABLE);
    state.writerThread = SOURCE;
    const link = await bindSession(["--game"], { CODEX_THREAD_ID: SOURCE },
      (_, body) => requestTicket(new URL(agent.origin).port, body));
    let now = Date.now(), retry = false;
    const calls = [];
    const page = new AgentConnection({ agentOrigin: agent.origin, sessionTicket: new URL(link).hash.split(".").at(-1),
      now: () => now, autoRefresh: true, fetchImpl: async (url, init) => {
        const res = await fetch(url, { ...init, headers: { ...init.headers, origin: TABLE } });
        const send = async (patch, status = res.status) => Response.json({ ...await res.json(), ...patch }, { status });
        if (url.endsWith("/game-sessions/connect")) {
          calls.push(JSON.parse(init.body));
          if (variant === "wrong-code") return send({}, 502);
          if (variant === "extra") return send({ detail: "private-host-text" });
          if (retry && variant === "lost") { await res.text(); throw Error("lost"); }
        }
        if (retry && variant === "boot" && url.endsWith("/discovery")) return send({ boot_id: randomUUID() });
        if (retry && variant === "catalog" && url.endsWith("/game-sessions/list")) return send({ adoptable_id: randomUUID() });
        return res;
      } });
    try {
      await page.connect();
      await page.connectGameSession("adopt");
      const valid = !["wrong-code", "extra"].includes(variant);
      assert.equal(page.snapshot().writerRetryId, valid ? SOURCE : undefined, variant);
      if (variant === "expired") now += 9 * 60 * 60_000;
      if (variant === "lost") delete state.writerThread;
      retry = true;
      await page.retryGameSession();
      if (variant === "lost") {
        assert.ok(agent.hostConnection);
        await page.retryGameSession();
      }
      assert.equal(page.snapshot().writerRetryId, variant === "busy-again" ? SOURCE : undefined, variant);
      assert.equal(page.snapshot().deviceDriverReady, false);
      assert.equal(calls.length, ["lost", "busy-again"].includes(variant) ? 2 : 1, variant);
      if (calls.length === 2) {
        assert.equal(calls[1].selection, "adopt");
        assert.equal(calls[1].retry_session_id, SOURCE);
        assert.notEqual(calls[0].challenge_id, calls[1].challenge_id);
      }
      assert.equal(state.paid, 0);
      assert.equal(state.starts, 0);
    } finally { page.close(); }
  }
});

test("游戏会话测试只发送一次，轮询同一会话的完成回执，拒绝另一授权和不匹配的回复", async t => {
  const { state, factory } = runtimeFixture();
  state.holdReply = true;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tg-session-readback-"));
  const agent = new LocalAgent({ port: 0, stateDirectory: directory }, { driverFactory: factory });
  await agent.start();
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const pages = [];
  let startRequest, polls = 0, replyFromWrongSession = false, replacement = null;
  const customMessage = "TokenGold 私有连接测试 TG-137。请解释过牌的含义。";
  const fixtureReply = "TG-137：过牌是把行动权交给下一位玩家，自己本轮暂时不下注。";
  const makePage = (track = false) => {
    const page = new AgentConnection({ agentOrigin: agent.origin, fetchImpl: async (url, init) => {
      const opts = { ...init, headers: { ...init.headers, origin: TABLE } };
      const request = new URL(url).pathname;
      if (track && request === "/v1/game-sessions/test") startRequest = [url, opts];
      const response = await fetch(url, opts);
      if (track && request === "/v1/status" && replacement) {
        const data = await response.json();
        data.game_session.session_id = replacement;
        return Response.json(data);
      }
      if (track && request === "/v1/game-sessions/test-status") {
        const result = await response.clone().json();
        if (result.status === "completed") {
          // Replay the wall time seen in the native desktop probe without sleeping.
          return Response.json({ ...result, receipt: { ...result.receipt, response_elapsed_ms: 36_383 } });
        }
        if (result.status === "waiting") {
          polls++;
          if (polls === 1) {
            assert.equal(page.snapshot().sessionTestWaiting, true);
            assert.equal(page.snapshot().deviceAiReady, false);
            assert.equal((await fetch(...startRequest)).status, 200, "同一投递操作只重放收据");
          }
          state.releaseReply(fixtureReply, replyFromWrongSession ? "wrong-session" : undefined);
        }
      }
      return response;
    } });
    pages.push(page); return page;
  };
  t.after(async () => { for (const page of pages) page.close(); await agent.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  agent.device.approve(TABLE);
  const player = makePage(true), anotherTab = makePage();
  await player.connect();
  await player.connectGameSession("new");
  await anotherTab.authorize();
  const selectedId = player.snapshot().gameSession.session_id;
  assert.equal(state.paid, 0);
  assert.equal(await player.testGameSession(" ".repeat(4)), null);
  assert.equal(state.paid, 0);
  const proof = await player.testGameSession(customMessage);
  assert.equal(proof.inGameSession, true);
  assert.equal(proof.requestText, customMessage);
  const visible = player.snapshot().privateTest;
  assert.equal(visible.requestText, customMessage);
  visible.requestText = "本地输入框的下一句";
  assert.equal(player.snapshot().privateTest.requestText, customMessage);
  assert.equal(proof.text, fixtureReply);
  assert.equal(proof.response_elapsed_ms, 36_383);
  assert.equal(player.snapshot().deviceAiReady, true);
  assert.equal(state.paid, 1);
  assert.equal(state.starts, 1, "不会启动临时线程");
  const sent = state.messages.find(message => message.method === "turn/start").params;
  assert.equal(sent.threadId, selectedId);
  assert.equal(Object.hasOwn(sent, "outputSchema"), false);
  assert.equal(sent.input[0].text, customMessage);
  assert.doesNotMatch(sent.input[0].text, /model_context|ai_profile/);
  const testId = JSON.parse(startRequest[1].body).operation_id;
  const otherGrant = [...agent.grants.values()][1];
  assert.throws(() => agent.gameSessionTestStatus(otherGrant, {
    schema: "tokengold.agent.game-session-test.status.v1", test_id: testId,
  }), { code: "agent_activation_cancelled" });

  await player.check();
  assert.equal(player.snapshot().privateTest.text, fixtureReply);
  replacement = randomUUID();
  await player.check();
  assert.equal(player.snapshot().deviceAiReady, false, "同一设备连接换了会话也要清掉上次私测");
  assert.equal(player.snapshot().privateTest, null);
  replacement = null;
  await player.check();
  assert.equal(player.snapshot().privateTest, null, "恢复原目标不复活已经失效的问答");
  assert.equal(state.paid, 1);

  replyFromWrongSession = true;
  assert.equal(await player.testGameSession(), null);
  assert.equal(state.paid, 2, "第二次显式请求只发送一次");
  assert.equal(player.snapshot().approved, true, "授权未被测试失败清除");
  assert.equal(player.snapshot().setup.passed, 2);
  assert.equal(player.snapshot().deviceAiReady, false);
  assert.equal(player.snapshot().privateTest, null);
  assert.match(player.snapshot().error, /回复与当前会话或回合不匹配，已忽略.*不要重复发送/);
  assert.equal(polls, 2);
});

test("会话名称缺失或不可显示时按来源给出稳定识别码，旧网页仅收到原有字段", async t => {
  const { state, factory } = runtimeFixture();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tg-session-label-"));
  const agent = new LocalAgent({ port: 0, stateDirectory: directory }, { driverFactory: factory });
  await agent.start();
  t.after(async () => { await agent.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  async function connect(origin, thread, title, oldPage = false) {
    agent.device.approve(origin);
    state.replyId = thread; state.sourceTitle = title;
    const { token } = await requestTicket(new URL(agent.origin).port, {
      schema: "tokengold.agent.session-link.request.v1", table_origin: origin, thread_id: thread });
    const client = new AgentConnection({ agentOrigin: agent.origin, sessionTicket: token,
      fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin,
        ...(oldPage && url.endsWith("/v1/host/connect") && { accept: "application/vnd.tokengold.host-connection.v3+json" }),
        ...(oldPage && url.endsWith("/v1/discovery") && { accept: "application/json" }) } }) });
    try {
      await client.connect();
      if (!oldPage) await client.connectGameSession(client.snapshot().gameCatalog.sessions[0]?.key ?? "new");
      assert.equal(client.snapshot().deviceDriverReady, true);
      return client.snapshot().companion.sourceSessionLabel;
    } finally {
      await client.disconnect(); client.close();
    }
  }
  const marker = await connect(TABLE, SOURCE, null);
  assert.match(marker, /^会话识别码 [0-9A-F]{8}$/);
  for (const value of [SOURCE, "文件 H:\\private\\example", "旧标题\n来自其他行"]) {
    assert.equal(await connect(TABLE, SOURCE, value), marker);
  }
  assert.notEqual(await connect(TABLE, randomUUID(), null), marker);
  assert.notEqual(await connect("http://localhost:7802", SOURCE, null), marker);
  assert.equal(await connect(TABLE, SOURCE, "只有新网页需要这个标题", true), undefined);
  assert.equal(state.paid, 0);
});

test("已绑定会话的后台席位在下次发言前读取新模型，双方看到同手公开回复", { timeout: 22000 }, async t => {
  const scenario = await openTableScenario();
  const { state, factory } = runtimeFixture();
  state.sourceTitle = "仅限设置页的会话名称";
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tg-bound-table-"));
  const agent = new LocalAgent({ port: 0, stateDirectory: directory }, { driverFactory: factory });
  const pages = [];
  t.after(async () => {
    for (const page of pages) page.close();
    try { await agent.stop(); } finally {
      await scenario.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  await agent.start();
  const origin = scenario.connection.origin;
  agent.device.approve(origin);
  const link = await bindSession(["--table", origin], { CODEX_THREAD_ID: SOURCE },
    (_, body) => requestTicket(new URL(agent.origin).port, body));
  const ticket = new URL(link).hash.split(".").pop();
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const makePage = sessionTicket => {
    const page = new AgentConnection({ agentOrigin: agent.origin, sessionTicket,
      fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, origin } }) });
    pages.push(page);
    return page;
  };
  const bound = makePage(ticket);
  await bound.connect();
  await bound.connectGameSession("new");
  assert.equal(bound.snapshot().deviceDriverReady, true);
  await bound.activateSeat(scenario.modelConnection);
  assert.equal(bound.snapshot().seat, "active");
  const preparations = state.messages.filter(m => m.method === "thread/start");
  assert.deepEqual(preparations.map(m => m.params.model), ["chat-model"]);
  const direct = makePage(null);
  await direct.authorize();
  await assert.rejects(direct.resumeSeat(scenario.modelConnection), e => e.code === "agent_activation_rejected");
  assert.equal(state.paid, 0);
  state.settings = { model: "updated-at-table", modelProvider: "other-provider", reasoningEffort: "max" };
  state.text = AI_TEXT;
  scenario.addPrivateValues([SOURCE, ticket, "private-source-preview", state.sourceTitle]);
  let inspectionError;
  state.inspect = params => {
    try {
      scenario.inspect({ input: [{ role: "user", content: params.input.map(i => ({ type: "input_text", text: i.text })) }] });
    } catch (e) { inspectionError = e; }
  };
  await scenario.prepare();
  await scenario.waitForPublic();
  if (inspectionError) throw inspectionError;
  await scenario.verifyPublication();
  assert.equal(scenario.summary.model_inputs_checked, 1);
  assert.equal(scenario.summary.public_count, 1);
  assert.equal(state.paid, 1);
  const turn = state.messages.find(m => m.method === "turn/start");
  const resume = state.messages.find(m => m.method === "thread/resume");
  assert.deepEqual([turn.params.model, turn.params.effort, turn.params.threadId],
    [state.settings.model, state.settings.reasoningEffort, resume.params.threadId]);
  assert.equal(resume.params.modelProvider, state.settings.modelProvider);
  assert.notEqual(turn.params.threadId, SOURCE);
  assert.equal(await bound.revokeSeat(), true);
});

test("来源错误、无模型或强度、宿主回退均拒绝，不产生模型调用", async () => {
  for (const scenario of ["wrong_id", "missing", "turns", "rejected", "fallback"]) {
    const { state, factory } = runtimeFixture();
    if (scenario === "wrong_id") state.replyId = randomUUID();
    if (scenario === "missing") state.settings.reasoningEffort = null;
    if (scenario === "turns") state.turns = [{ id: "should-not-be-returned" }];
    if (scenario === "rejected") state.rejectRead = true;
    if (scenario === "fallback") state.fallback = true;
    const driver = factory({ sourceThreadId: SOURCE });
    try {
      await assert.rejects(driver.connect(), e => e.host_code === (scenario === "fallback"
        ? "app_server_session_model_mismatch" : "app_server_session_model_unavailable"));
      assert.equal(state.paid, 0);
      assert.equal(state.starts, Number(scenario === "fallback"));
    } finally { await driver.close(); }
  }
});

test("网页直连恢复旧任务使用当前本机强度，宿主确认后私测才发起一次回合", async () => {
  const { state, factory } = runtimeFixture();
  let saved = null;
  const taskStore = { load: () => structuredClone(saved), save: value => { saved = structuredClone(value); } };
  state.localEffort = "high";
  const first = factory({ taskStore });
  try { await first.connect(); } finally { await first.close(); }
  const id = saved.runtime.thread_id;
  state.localEffort = "max";
  state.legacyResume = true;
  const second = factory({ taskStore });
  try {
    const ready = await second.connect();
    assert.equal(saved.runtime.thread_id, id);
    assert.equal(ready.runtime.reasoning_effort, "max");
    assert.equal(state.paid, 0);
    const result = await second.testAiResponse();
    assert.equal(result.status, "completed");
    assert.equal(result.runtime.reasoning_effort, ready.runtime.reasoning_effort);
    assert.equal(state.paid, 1);
    const resume = state.messages.find(m => m.method === "thread/resume");
    assert.equal(resume.params.config.model_reasoning_effort, "max");
    assert.equal(Object.hasOwn(resume.params, "model"), false);
    assert.equal(Object.hasOwn(resume.params, "modelProvider"), false);
    assert.notEqual(state.messages.find(m => m.method === "turn/start").params.threadId, id);
  } finally { await second.close(); }
  state.ignoreEffort = true;
  const third = factory({ taskStore });
  try {
    await assert.rejects(third.connect(), e => e.host_code === "app_server_default_effort_unconfirmed");
    assert.equal(state.paid, 1, "宿主忽略配置时不能发起第二个模型回合");
  } finally { await third.close(); }
});

test("网页直连仅在宿主稳定报告默认强度时传入，未配置时保留宿主选择", async () => {
  const { state, factory } = runtimeFixture();
  let saved = null;
  const taskStore = { load: () => structuredClone(saved), save: v => { saved = structuredClone(v); } };
  const first = factory({ taskStore });
  try { await first.connect(); } finally { await first.close(); }
  const direct = factory({ taskStore });
  try {
    await direct.connect();
    const resume = state.messages.find(m => m.method === "thread/resume");
    assert.equal(Object.hasOwn(resume.params.config, "model_reasoning_effort"), false);
  } finally { await direct.close(); }
  let reads = 0;
  state.readEffort = () => ++reads === 1 ? "low" : "high";
  const changed = factory({ taskStore });
  try {
    await assert.rejects(changed.connect(), e => e.host_code === "app_server_default_effort_unconfirmed");
    assert.equal(state.messages.filter(m => m.method === "thread/resume").length, 1);
    assert.equal(state.paid, 0);
  } finally { await changed.close(); }
});

test("配对回执丢失或取消后不重放一次性链接，不回退普通授权，已有授权仍可续接",async t=>{
  const {factory,state}=runtimeFixture();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"tg-session-sent-"));
  const agent=new LocalAgent({port:0,stateDirectory:dir},{driverFactory:factory});
  await agent.start();
  t.after(async()=>{await agent.stop();fs.rmSync(dir,{recursive:true,force:true});});
  const {AgentConnection}=await import("../web/table/agent-connection.mjs");
  for(const mode of ["drop","cancel","disconnect"]){
    if(mode==="disconnect") agent.device.approve(TABLE);
    const body={schema:"tokengold.agent.session-link.request.v2",thread_id:SOURCE,table_origin:TABLE};
    const {token}=await requestTicket(new URL(agent.origin).port,body);
    let sent=0;
    const p=new AgentConnection({agentOrigin:agent.origin,sessionTicket:token,fetchImpl:async(url,init)=>{
      const res=await fetch(url,{...init,headers:{...init.headers,origin:TABLE}});
      if(new URL(url).pathname==="/v1/pairings/begin"){
        sent++;
        assert.equal(JSON.parse(init.body).session_ticket,token);
        if(mode==="drop"){await res.text();throw Error("receipt lost");}
      }
      return res;
    }});
    try{
      await p.connect();
      assert.equal(sent,1);
      assert.ok(p.snapshot().sessionLinkSpent);
      assert.ok(!JSON.stringify(p.snapshot()).includes(token));
      if(mode==="cancel"){assert.equal(p.snapshot().state,"approval_required");p.cancel();}
      if(mode==="disconnect"){
        assert.equal(p.snapshot().gameCatalog.adoptableId,SOURCE);
        await p.connect();assert.equal(p.snapshot().gameCatalog.adoptableId,SOURCE);
        await p.disconnect();assert.ok(p.snapshot().canSelectAgent);
      }
      await p.connect();
      assert.equal(sent,1);
      assert.match(p.snapshot().error,/链接已失效/);
      assert.equal(state.paid,0);assert.equal(state.starts,0);
    }finally{p.close();}
  }
});

test("浏览器请求和过期链接不能建立会话绑定", async t => {
  const { factory } = runtimeFixture();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tg-session-link-"));
  let clock = Date.now();
  const agent = new LocalAgent({ port: 0, stateDirectory: directory }, { driverFactory: factory, now: () => clock });
  await agent.start();
  t.after(async () => { await agent.stop(); fs.rmSync(directory, { recursive: true, force: true }); });
  const body = { schema: "tokengold.agent.session-link.request.v1", thread_id: SOURCE, table_origin: TABLE };
  for (const init of [{ method: "OPTIONS" }, { method: "POST", body: JSON.stringify(body) }]) {
    const res = await fetch(agent.origin + "/v1/local/session-links", { ...init,
      headers: { origin: TABLE, "content-type": "application/json", "x-tokengold-local-client": "session-launch-v1" } });
    assert.equal(res.status, 403);
  }
  assert.equal(agent.sessionLinks.size, 0);
  const receipt = await requestTicket(new URL(agent.origin).port, body);
  clock = Date.parse(receipt.expires_at);
  const pair = { schema: "tokengold.agent.pair.begin.v2", request_id: randomUUID(), challenge_method: "S256",
    code_challenge: randomBytes(32).toString("base64url"), session_ticket: receipt.token };
  assert.throws(() => agent.begin(TABLE, pair), /agent_session_link_invalid/);
});
