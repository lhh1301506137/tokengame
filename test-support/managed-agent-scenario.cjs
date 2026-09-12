"use strict";

// Normal HTTP authorization and the product's default background runner. The
// caller owns only the test state directory and a trusted driver factory.
const assert = require("node:assert/strict");
const net = require("node:net");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { LocalAgent } = require("../src/agent/server.cjs");
const { openTableScenario, requestAllowed } = require("./managed-table-scenario.cjs");

function assertStopped(summary) {
  assert.equal(summary.revoke_cleanup_ok, true);
  const runner = summary.runner_after_revoke;
  assert.equal(runner.state, "stopped"); assert.equal(runner.busy, false);
  assert.equal(runner.code, null); assert.equal(runner.cleanup_ok, true);
  // stop() during the idle delay leaves the last phase as idle; state is the
  // lifecycle fact. In-flight cleanup instead writes stage=stopped in finally.
  assert.ok(["idle", "stopped"].includes(runner.stage));
  assert.equal(summary.requests_after_revoke, 0, "revoked background loop makes no table model requests");
  assert.ok(summary.observation_ms >= 600, "observe more than two default polling intervals");
  assert.equal(summary.inactive_after_revoke, true);
}

function assess(result) {
  const row = result?.cases?.[0], agent = row?.agent, table = agent?.table;
  try { assertStopped(agent); } catch { return false; }
  return result.purpose === "agent_runner_integration" && result.error === null && result.boundary_error === null
    && result.listener_closed === true && result.state_closed === true && result.input_unchanged === true
    && result.parent_environment_unchanged === true && result.sources_unchanged === true && result.mcp_logs_empty === true
    && result.real_model_calls === 0 && result.cost_usd === 0
    && result.cases.length === 1 && row.name === "agent_seat" && row.receipt_valid === true
    && agent.authorization_checked === true && agent.replay_checked === true && agent.publication_checked === true
    && agent.runtime_source === "thread_start" && agent.tool_isolation === "not_verified"
    && agent.activate_ms >= 0 && agent.activate_ms < 5000 && agent.revoke_ms >= 0 && agent.revoke_ms < 2000
    && agent.agent_cleanup_ok === true && agent.agent_port_closed === true
    && table.publication_checked === true && table.runner_cleanup_ok === true && table.beta_closed === true
    && table.model_inputs_checked === 1 && table.public_count === 1 && table.start_count === 1
    && result.requests.length === 1 && requestAllowed(result.requests[0], 0)
    && result.requests[0].finished === true && result.requests[0].status === 200;
}

async function openAgentScenario({ stateDirectory, driverFactory }) {
  const table = await openTableScenario();
  const agent = new LocalAgent({ stateDirectory, port: 0 }, { driverFactory });
  const summary = { table: table.summary, http: [], authorization_checked: false, replay_checked: false,
    publication_checked: false, revoke_cleanup_ok: false, agent_cleanup_ok: false, agent_port_closed: false };
  let closing;
  const secret = () => randomBytes(32).toString("base64url");
  async function send(route, body, { origin = table.connection.origin, auth, cookie } = {}) {
    const response = await fetch(agent.origin + route, { method: "POST", redirect: "error",
      signal: AbortSignal.timeout(15000), headers: { "content-type": "application/json",
        "x-tokengold-agent-protocol": "1", Origin: origin,
        ...(auth ? { Authorization: auth } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body) });
    const value = await response.json();
    // Route templates and fixed status/code only; never persist grant/CSRF bodies.
    summary.http.push({ route: route.replace(/[0-9a-f-]{36}/g, ":id"), status: response.status,
      code: value.code ?? null, ok: value.ok === true });
    return { status: response.status, body: value };
  }
  function good(reply) {
    assert.equal(reply.status, 200, reply.body.code ?? "agent_http_failure");
    assert.equal(reply.body.ok, true);
    return reply.body;
  }
  async function operation(auth, name, extra) {
    const challenge = good(await send("/v1/challenges", { schema: "tokengold.agent.challenge.request.v1",
      request_id: randomUUID(), operation: name }, { auth }));
    table.addPrivateValues([challenge.nonce]);
    return { schema: `tokengold.agent.${name}.v1`, operation_id: randomUUID(),
      challenge_id: challenge.challenge_id, nonce: challenge.nonce, ...extra };
  }
  const status = auth => send("/v1/status", { schema: "tokengold.agent.status.request.v1",
    request_id: randomUUID() }, { auth });
  function close() {
    if (closing) return closing;
    closing = (async () => {
      try {
        summary.agent_cleanup_ok = (await agent.stop()).cleanup_ok === true;
        if (agent.origin && agent.server?.listening === false) {
          const url = new URL(agent.origin);
          summary.agent_port_closed = await new Promise(resolve => {
            let refused = false;
            const socket = net.createConnection({ host: url.hostname, port: Number(url.port) });
            socket.setTimeout(1000, () => socket.destroy());
            socket.once("connect", () => socket.destroy());
            socket.once("error", error => { refused = error.code === "ECONNREFUSED"; });
            socket.once("close", () => resolve(refused));
          });
        }
      } finally { await table.close(); }
    })();
    return closing;
  }
  try { await agent.start(); } catch (error) { await close(); throw error; }
  return {
    summary, close, inspect: body => table.inspect(body),
    async run() {
      try {
        assert.equal((await status()).status, 403);
        const verifier = secret();
        table.addPrivateValues([verifier]);
        const pair = good(await send("/v1/pairings/begin", { schema: "tokengold.agent.pair.begin.v1",
          request_id: randomUUID(), code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          challenge_method: "S256" }));
        assert.equal(pair.state, "pending_local_approval");
        const complete = () => send(`/v1/pairings/${pair.pairing_id}/complete`, {
          schema: "tokengold.agent.pair.complete.v1", request_id: randomUUID(), code_verifier: verifier });
        assert.equal((await complete()).status, 409);
        assert.equal(agent.active, null);
        const page = await fetch(`${agent.origin}/pair/${pair.pairing_id}`, {
          redirect: "error", signal: AbortSignal.timeout(5000) });
        assert.equal(page.status, 200);
        const html = await page.text(), cookie = page.headers.get("set-cookie").split(";")[0];
        const csrf = JSON.parse(html.match(/const csrf=("(?:[^"\\]|\\.)*")/)[1]);
        table.addPrivateValues([cookie, cookie.split("=")[1], csrf]);
        const decision = `/v1/local/pairings/${pair.pairing_id}/decision`;
        assert.equal((await send(decision, { csrf_token: secret(), decision: "approve" },
          { origin: agent.origin, cookie })).status, 403);
        assert.equal((await complete()).status, 409);
        good(await send(decision, { csrf_token: csrf, decision: "approve" }, { origin: agent.origin, cookie }));
        const grant = good(await complete());
        table.addPrivateValues([grant.grant_id]);
        const auth = `TokenGold ${grant.grant_id}.${verifier}`;
        assert.equal(good(await status(auth)).seat.state, "inactive");
        summary.authorization_checked = true;
        const activation = await operation(auth, "seat.activate", { connection: table.modelConnection });
        const began = performance.now();
        const active = good(await send("/v1/seats/activate", activation, { auth }));
        summary.activate_ms = performance.now() - began;
        assert.equal(active.state, "active");
        const seat = agent.active, runner = seat.runner; // Read-only observation, no tick/start/stop calls.
        summary.runtime_source = seat.driver.status().runtime?.source ?? null;
        summary.tool_isolation = seat.driver.status().tool_isolation;
        table.addPrivateValues([active.activation_id]);
        assert.deepEqual(good(await send("/v1/seats/activate", activation, { auth })), active);
        assert.equal(agent.active, seat); assert.equal(agent.active.runner, runner);
        summary.replay_checked = true;
        await table.prepare();
        const waiting = performance.now();
        await table.waitForPublic();
        summary.public_wait_ms = performance.now() - waiting;
        await table.verifyPublication();
        assert.equal(good(await status(auth)).gates.ai_test, false, "public speech is not the private connection test");
        summary.publication_checked = true;
        const revoke = await operation(auth, "seat.revoke", { activation_id: active.activation_id });
        const revoking = performance.now();
        const revoked = good(await send("/v1/seats/revoke", revoke, { auth }));
        summary.revoke_ms = performance.now() - revoking;
        summary.revoke_cleanup_ok = revoked.cleanup_ok === true;
        summary.runner_after_revoke = runner.status();
        table.summary.runner_cleanup_ok = summary.runner_after_revoke.cleanup_ok === true;
        summary.inactive_after_revoke = good(await status(auth)).seat.state === "inactive";
        const requestCount = table.modelRequestCount(), observation = performance.now();
        await table.sayAfterRevoke();
        // A bounded silence observation, not a substitute clock or a success delay.
        while (performance.now() - observation < 600) await delay(25);
        summary.observation_ms = performance.now() - observation;
        summary.requests_after_revoke = table.modelRequestCount() - requestCount;
        assertStopped(summary);
      } finally { await close(); }
      assert.equal(summary.agent_cleanup_ok, true); assert.equal(summary.agent_port_closed, true);
      assert.equal(table.summary.beta_closed, true);
      return summary;
    },
  };
}

module.exports = { assertStopped, assess, openAgentScenario };
