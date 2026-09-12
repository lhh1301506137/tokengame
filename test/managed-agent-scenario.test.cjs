"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { assertStopped, assess, openAgentScenario } = require("../test-support/managed-agent-scenario.cjs");
const { PROMPT_PREFIX, AI_TEXT } = require("../test-support/managed-table-scenario.cjs");

function stopped() {
  return { revoke_cleanup_ok: true, inactive_after_revoke: true, requests_after_revoke: 0, observation_ms: 600,
    runner_after_revoke: { state: "stopped", busy: false, stage: "stopped", code: null, cleanup_ok: true } };
}
test("revocation evidence rejects incomplete cleanup, polling and still-live runner", () => {
  assertStopped(stopped());
  assertStopped({ ...stopped(), runner_after_revoke: { ...stopped().runner_after_revoke, stage: "idle" } });
  for (const change of [s => { s.revoke_cleanup_ok = false; }, s => { s.inactive_after_revoke = false; },
    s => { s.requests_after_revoke = 1; }, s => { s.observation_ms = 599; },
    s => { s.runner_after_revoke.busy = true; }, s => { s.runner_after_revoke.state = "ready"; },
    s => { s.runner_after_revoke.cleanup_ok = false; }, s => { s.runner_after_revoke.stage = "evaluating"; }]) {
    const s = stopped(); change(s); assert.throws(() => assertStopped(s));
  }
});
test("Sandbox assessment needs normal authorization, actual runtime and every cleanup boundary", () => {
  const good = () => ({ purpose: "agent_runner_integration", error: null, boundary_error: null,
    listener_closed: true, state_closed: true, input_unchanged: true, parent_environment_unchanged: true,
    sources_unchanged: true, mcp_logs_empty: true, real_model_calls: 0, cost_usd: 0,
    cases: [{ name: "agent_seat", receipt_valid: true, agent: { ...stopped(), authorization_checked: true,
      replay_checked: true, publication_checked: true, runtime_source: "thread_start", tool_isolation: "not_verified",
      activate_ms: 100, revoke_ms: 100, agent_cleanup_ok: true, agent_port_closed: true,
      table: { publication_checked: true, runner_cleanup_ok: true, beta_closed: true,
        model_inputs_checked: 1, public_count: 1, start_count: 1 } } }],
    requests: [{ method: "POST", path: "/v1/responses", fake_auth: true, tool_count: 0, skill_catalog: false,
      skill_body_visible: false, mcp_catalog: false, source_roots_within_fixture: true, context_matches_authority: true,
      own_cards_present: true, opponent_cards_absent: true, credentials_absent: true, finished: true, status: 200 }],
  });
  assert.equal(assess(good()), true);
  for (const change of [s => { s.cases[0].receipt_valid = false; }, s => { s.cases[0].agent.authorization_checked = false; },
    s => { s.cases[0].agent.replay_checked = false; }, s => { s.cases[0].agent.agent_cleanup_ok = false; },
    s => { s.cases[0].agent.agent_port_closed = false; }, s => { s.cases[0].agent.runtime_source = "synthetic_driver"; },
    s => { s.cases[0].agent.table.beta_closed = false; }, s => { s.cases[0].agent.table.model_inputs_checked = 0; },
    s => { s.cases[0].agent.table.public_count = 0; }, s => { s.requests.push(s.requests[0]); },
    s => { s.requests[0].credentials_absent = false; }, s => { s.cases[0].agent.revoke_ms = 2000; }]) {
    const s = good(); change(s); assert.equal(assess(s), false);
  }
});
test("normal Agent HTTP authorization activates one background runner and revokes it", { timeout: 20000 }, async t => {
  const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-table-"));
  t.after(() => fs.rmSync(stateDirectory, { recursive: true, force: true }));
  let factories = 0, connects = 0, evaluations = 0, closes = 0;
  const scenario = await openAgentScenario({ stateDirectory, driverFactory() {
    factories++;
    let state = "new";
    return {
      async connect() { connects++; state = "ready"; },
      status: () => ({ state, tool_isolation: "not_verified", runtime: { source: "synthetic_driver" } }),
      async evaluate(input) {
        evaluations++;
        scenario.inspect({ input: [{ role: "user", content: [{ type: "input_text",
          text: PROMPT_PREFIX + JSON.stringify({ model_context: input.modelContext }) }] }] });
        return { output: { kind: "public_speech", text: AI_TEXT } };
      },
      async testAiResponse() { throw Error("private test is out of scope"); },
      async close() { closes++; state = "closed"; return { cleanup_ok: true }; },
    };
  } });
  try {
    const summary = await scenario.run();
    assert.deepEqual([factories, connects, evaluations, closes], [1, 1, 1, 1]);
    for (const key of ["authorization_checked", "replay_checked", "publication_checked", "agent_cleanup_ok", "agent_port_closed"])
      assert.equal(summary[key], true, key);
    assert.equal(summary.table.model_inputs_checked, 1);
    assert.equal(summary.table.publication_checked, true);
    assert.equal(summary.table.start_count, 1); assert.equal(summary.table.public_count, 1);
    assertStopped(summary);
  } finally { await scenario.close(); }
});
test("Agent driver connection failure cannot pass the publication slice and both listeners close", { timeout: 10000 }, async t => {
  const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-agent-table-failure-"));
  t.after(() => fs.rmSync(stateDirectory, { recursive: true, force: true }));
  let evaluations = 0, closes = 0;
  const scenario = await openAgentScenario({ stateDirectory, driverFactory: () => ({
    async connect() { throw Error("synthetic_connect_failure"); }, status: () => ({ state: "failed" }),
    async evaluate() { evaluations++; }, async testAiResponse() {},
    async close() { closes++; return { cleanup_ok: true }; },
  }) });
  try {
    await assert.rejects(scenario.run(), /agent_driver_failed/);
    assert.equal(scenario.summary.publication_checked, false);
    assert.equal(scenario.summary.table.publication_checked, false);
    assert.equal(scenario.summary.agent_cleanup_ok, true);
    assert.equal(scenario.summary.agent_port_closed, true);
    assert.equal(scenario.summary.table.beta_closed, true);
    assert.equal(evaluations, 0); assert.equal(closes, 1);
  } finally { await scenario.close(); }
});
