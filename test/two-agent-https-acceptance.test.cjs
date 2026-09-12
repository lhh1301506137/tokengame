"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { MARKERS, noSecrets, captureModelInput, verifySeatEvidence, runAcceptance, main } = require("../test-support/two-agent-https-acceptance.cjs");

function evidence() {
  const players = [{ seat_id: "a", player_id: "alice" }, { seat_id: "b", player_id: "bob" }];
  const cards = [["Ac", "Kd"], ["2h", "3s"]];
  const messages = players.map((player, index) => ({ ...player, speaker_type: "SEAT_AI", channel: "TABLE_PUBLIC", late: false, text: MARKERS[index] }));
  return { players, secrets: ["synthetic-private-value"],
    views: players.map((player, viewer) => ({ viewer_seat_id: player.seat_id, hand: { hand_id: "same-hand" }, messages: structuredClone(messages),
      seats: players.map((seat, index) => ({ ...seat, is_viewer: index === viewer, hole_cards: index === viewer ? cards[index] : null })) })),
    captures: players.map((player, viewer) => [{ modelContext: { seat_id: player.seat_id, player_id: player.player_id,
      hand: { hand_id: "same-hand", seats: players.map((seat, index) => ({ id: seat.player_id, hole_cards: index === viewer ? cards[index] : null })) } } }]) };
}

test("默认入口与导入不启动TLS、Agent、OpenSSL或模型", async () => {
  assert.deepEqual(await runAcceptance(), { status: "disabled" });
  assert.deepEqual(await main([]), { status: "disabled" });
  assert.deepEqual(await main(["--openssl", "missing"]), { status: "disabled" });
});

test("合法双席证据必须同时有两条正确归属公开和每席私有输入", () => {
  assert.deepEqual(verifySeatEvidence(evidence()), { same_hand: true, public_messages_per_view: [2, 2],
    correctly_owned_markers: true, own_cards_in_every_input: true, opponent_cards_absent: true,
    secrets_absent: true, captures_per_agent: [1, 1] });
});

function fullInput(value) {
  return { modelContext: value.captures[0][0].modelContext, aiProfile: {}, timeoutMs: 1000,
    signal: new AbortController().signal };
}

test("完整采集入口保留全部模型数据，仅排除合法控制signal", () => {
  const value = evidence(), input = fullInput(value);
  const captured = captureModelInput(input);
  assert.deepEqual(Object.keys(captured), ["modelContext", "aiProfile", "timeoutMs"]);
  assert.deepEqual(captured, { modelContext: input.modelContext, aiProfile: {}, timeoutMs: 1000 });
  assert.notEqual(captured.modelContext, input.modelContext);
  value.captures[0] = [captured];
  assert.equal(verifySeatEvidence(value).secrets_absent, true);
});

test("完整采集入口拒绝伪装成signal的任意对象", () => {
  assert.throws(() => captureModelInput({ ...fullInput(evidence()), signal: { model_token: "synthetic-private-value" } }),
    /model_input_signal_invalid/);
});

for (const [name, extra] of [["顶层模型令牌", { model_token: "synthetic-private-value" }], ["顶层对手底牌", { extra: "2h" }]]) {
  test("完整采集入口拒绝：" + name, () => {
    const value = evidence(), input = { ...fullInput(value), ...extra };
    assert.throws(() => {
      value.captures[0] = [captureModelInput(input)];
      verifySeatEvidence(value);
    }, /model_input_fields_invalid/);
  });
}

const negatives = [
  ["空模型输入", value => { value.captures[0] = []; }, /model_capture_required/],
  ["少一席投影", value => { value.views.pop(); }, /two_seats_required/],
  ["消息重复且错席", value => { value.views[0].messages[1] = structuredClone(value.views[0].messages[0]); }, /public_message_ownership/],
  ["消息只有一条", value => { value.views[1].messages.pop(); }, /exactly_two_public_messages/],
  ["模型跨手", value => { value.captures[1][0].modelContext.hand.hand_id = "another"; }, /model_same_hand/],
  ["模型丢本席底牌", value => { value.captures[0][0].modelContext.hand.seats[0].hole_cards = []; }, /model_own_cards_required/],
  ["模型归属错误", value => { value.captures[0][0].modelContext.seat_id = "b"; }, /model_seat_ownership/],
  ["模型含对手底牌", value => { value.captures[0][0].extra = "2h"; }, /model_opponent_card_leak/],
  ["投影含对手底牌", value => { value.views[0].extra = "2h"; }, /view_opponent_card_leak/],
  ["模型秘密值", value => { value.captures[1][0].extra = value.secrets[0]; }, /model_secret_leak/],
  ["投影秘密字段", value => { value.views[0].model_token = "not-in-known-secret-list"; }, /projection_secret_leak/],
  ["后续输入泄漏", value => { value.captures[1].push({ ...value.captures[1][0], extra: "Ac" }); }, /model_opponent_card_leak/],
];
for (const [name, mutate, expected] of negatives) test("预检拒绝：" + name, () => {
  const value = evidence(); mutate(value); assert.throws(() => verifySeatEvidence(value), expected);
});

test("持久摘要的秘密检查同时覆盖已知值与凭据键", () => {
  assert.equal(noSecrets({ count: 2 }, ["private"]), true);
  assert.equal(noSecrets({ result: "private" }, ["private"]), false);
  assert.equal(noSecrets({ nested: { grant_id: "new-secret" } }, []), false);
});

test("显式运行缺少可信输入时在启动前拒绝", async () => {
  await assert.rejects(runAcceptance({ run: true }), /explicit_openssl_required/);
  await assert.rejects(main(["--run", "--arbitrary"]), /unknown_argument/);
  await assert.rejects(main(["--run", "--run"]), /duplicate_argument/);
});
