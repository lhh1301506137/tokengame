"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { PLAYER_TEXT, AI_TEXT, PROMPT_PREFIX, assertPublication, requestAllowed, assess, openTableScenario }
  = require("../test-support/managed-table-scenario.cjs");

function evidence() {
  const before = { room: { hand_index: 1 }, hand: { hand_id: "hand1", revision: 2, action_deadline_at: 1000 } };
  const messages = [{ text: PLAYER_TEXT, speaker_type: "PLAYER" },
    { sequence: 5, text: AI_TEXT, speaker_type: "SEAT_AI", seat_id: "a" }];
  return { before, seatId: "a",
    source: { event_id: "source1", type: "PLAYER_PUBLIC_SPEECH", sequence: 3, payload: { text: PLAYER_TEXT } },
    starts: [{ sequence: 4, payload: { source_event_id: "source1", seat_id: "a", turn_id: "turn1", hand_index: 1 } }],
    speeches: [{ at: 999, sequence: 5, payload: { text: AI_TEXT, seat_id: "a", turn_id: "turn1", hand_index: 1,
      source_event_id: "source1", speaker_type: "SEAT_AI", poker_action_effect: null } }],
    views: [0, 1].map(i => ({ room: { hand_index: 1, hand_active: true }, hand: { ...before.hand },
      messages: structuredClone(messages), seats: [
        { seat_id: "a", is_viewer: i === 0, hole_cards: i === 0 ? ["Ac", "Ad"] : null, recent_speech: [messages[1]] },
        { seat_id: "b", is_viewer: i === 1, hole_cards: i === 1 ? ["2c", "3d"] : null, recent_speech: [] },
      ] })),
  };
}
function request() {
  return { method: "POST", path: "/v1/responses", fake_auth: true, tool_count: 0, skill_catalog: false,
    skill_body_visible: false, mcp_catalog: false, source_roots_within_fixture: true,
    context_matches_authority: true, own_cards_present: true, opponent_cards_absent: true, credentials_absent: true,
    finished: true, status: 200 };
}
function result() {
  return { purpose: "table_runner_integration", error: null, boundary_error: null,
    listener_closed: true, state_closed: true, input_unchanged: true, parent_environment_unchanged: true,
    sources_unchanged: true, mcp_logs_empty: true, real_model_calls: 0, cost_usd: 0, requests: [request()],
    cases: [{ name: "table_seat", runtime_source: "thread_start", connect_ms: 100, close_ms: 100,
      cleanup_ok: true, receipt_valid: true, table: { publication_checked: true, runner_cleanup_ok: true,
        beta_closed: true, runner_ms: 100, claimed: 1, resolved: 1, idle_claimed: 0, idle_resolved: 0,
        fatal_code: null, model_inputs_checked: 1, public_count: 1, start_count: 1 } }],
  };
}
test("publication evidence rejects no event, duplicates, wrong cause/hand and one-sided views", () => {
  assertPublication(evidence());
  for (const mutate of [
    e => { e.speeches = []; },
    e => { e.speeches.push(structuredClone(e.speeches[0])); },
    e => { e.starts = []; },
    e => { e.views.pop(); },
    e => { e.speeches[0].payload.source_event_id = "wrong"; },
    e => { e.speeches[0].payload.hand_index = 2; },
    e => { e.speeches[0].at = 1000; },
    e => { e.views[1].messages.pop(); },
    e => { e.views[1].seats[0].recent_speech = []; },
    e => { e.views[1].hand.revision++; },
    e => { e.views[0].seats[1].hole_cards = ["2c", "3d"]; },
  ]) { const value = evidence(); mutate(value); assert.throws(() => assertPublication(value)); }
});
test("request gate requires a single isolated, authority-identical input", () => {
  assert.equal(requestAllowed(request(), 0), true);
  assert.equal(requestAllowed(request(), 1), false);
  assert.equal(requestAllowed({ ...request(), tool_count: 1 }, 0), false);
  for (const [key, value] of Object.entries(request()).filter(([, v]) => typeof v === "boolean")) {
    if (key === "finished") continue;
    assert.equal(requestAllowed({ ...request(), [key]: !value }, 0), false, key);
  }
});
test("overall result requires publication and all three cleanup boundaries", () => {
  assert.equal(assess(result()), true);
  for (const key of ["listener_closed", "state_closed", "input_unchanged", "sources_unchanged", "mcp_logs_empty",
    "parent_environment_unchanged"]) assert.equal(assess({ ...result(), [key]: false }), false, key);
  for (const key of ["publication_checked", "runner_cleanup_ok", "beta_closed"]) {
    const value = result(); value.cases[0].table[key] = false; assert.equal(assess(value), false, key);
  }
  for (const key of ["cleanup_ok", "receipt_valid"]) {
    const value = result(); value.cases[0][key] = false; assert.equal(assess(value), false, key);
  }
  for (const key of ["model_inputs_checked", "public_count", "start_count", "claimed", "resolved"]) {
    const value = result(); value.cases[0].table[key] = 0; assert.equal(assess(value), false, key);
  }
  const duplicate = result(); duplicate.cases[0].table.idle_claimed = 1;
  assert.equal(assess(duplicate), false);
});
test("normal beta HTTP, real due-work and real seat runner publish once using a synthetic driver", { timeout: 15000 }, async () => {
  const scenario = await openTableScenario();
  let evaluated = 0;
  try {
    const summary = await scenario.run({ async evaluate(input) {
      evaluated++;
      const body = { input: [{ role: "user", content: [{ type: "input_text",
        text: PROMPT_PREFIX + JSON.stringify({ model_context: input.modelContext, ai_profile: input.aiProfile }) }] }] };
      assert.equal(JSON.stringify(input).includes(scenario.connection.token), false);
      const wrong = structuredClone(body);
      wrong.input[0].content[0].text = wrong.input[0].content[0].text.replace("synthetic-table-a", "wrong-player");
      assert.throws(() => scenario.inspect(wrong));
      scenario.inspect(body);
      return { output: { kind: "public_speech", text: AI_TEXT } };
    } });
    assert.equal(evaluated, 1);
    assert.equal(summary.publication_checked, true);
    assert.equal(summary.model_inputs_checked, 1);
    assert.equal(summary.runner_cleanup_ok, true);
    assert.equal(summary.beta_closed, true);
    assert.equal(summary.claimed, 1); assert.equal(summary.resolved, 1);
    assert.equal(summary.idle_claimed, 0); assert.equal(summary.idle_resolved, 0);
  } finally { await scenario.close(); }
});
test("driver failure cannot be reported as a public event; runner and beta still close", { timeout: 15000 }, async () => {
  const scenario = await openTableScenario();
  try {
    await assert.rejects(scenario.run({ async evaluate() { throw new Error("synthetic-failure"); } }));
    assert.equal(scenario.summary.publication_checked, false);
    assert.equal(scenario.summary.fatal_code, "agent_driver_failed");
    assert.equal(scenario.summary.runner_cleanup_ok, true);
    assert.equal(scenario.summary.beta_closed, true);
  } finally { await scenario.close(); }
});
