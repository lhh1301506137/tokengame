"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { HoldemHand, stackedDeck } = require("../src/game/holdem.cjs");
const { ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");
const analysis = require("../src/shared/card-insight.js");
const { standardDeck, shuffledDeck } = require("../src/game/playing-cards.cjs");
const fixture = import("../web/table/practice-core.mjs");

async function table(game, count = 2, level = "gentle", makeDeck = standardDeck, ai = analysis) {
  const { createPractice } = await fixture;
  const controller = createPractice({ HoldemHand, ZhajinhuaHand, shuffledDeck: makeDeck, analysis: ai });
  let view;
  const send = (op, extra = {}) => view = controller.dispatch({ version: view?.version ?? 0, op, ...extra });
  const play = (type, extra) => send("move", { action: { type, ...extra } });
  send("start", { config: { game, count, level } });
  return { send, play, get v() { return view; } };
}

function loopBots(game) {
  let steps = 0;
  while (game.v.hand.actor_player_id && game.v.hand.actor_player_id !== "p0") {
    assert.ok(steps++ < 60, "computer must yield or finish");
    game.send("bot");
  }
}
function playToEnd(game, variant = 0, onDecision = () => {}) {
  let turns = 0;
  for (;;) {
    loopBots(game);
    const { hand, version } = game.v;
    assert.ok(turns++ < 100);
    assert.equal(hand.seats.reduce((n, s) => n + s.stack, 0) + (hand.status === "active" ? hand.pot_total : 0),
      200 * hand.seats.length);
    if (hand.status === "complete") break;
    assert.equal(hand.actor_player_id, "p0");
    assert.ok(hand.seats.slice(1).every(s => !s.hole_cards));
    assert.equal(Object.hasOwn(hand, "action_deadline_at"), false);
    onDecision(game.v);
    const prefer = variant === 1 ? ["all_in", "compare", "raise_stake"] : variant === 2 && turns < 3 ? ["raise", "bet", "raise_stake"] : [];
    const action = [...prefer, "look", "check", "call", "fold"].map(t => hand.legal_actions.find(a => a.type === t)).find(Boolean);
    game.play(action.type, { amount: action.min_to, targetPlayerId: action.target_player_id });
    assert.equal(game.v.version, version + 1);
  }
  assert.equal(game.v.net, game.v.hand.seats[0].stack - 200);
  assert.ok(game.v.history.every(({ paid }) => paid >= 0));
  assert.equal(game.v.hand.seats.reduce((n, s) => n + s.stack, 0), game.v.hand.seats.length * 200);
}

for (const game of ["holdem", "zhajinhua"]) {
  for (const count of [2, 3, 4]) {
    test("只重放本人所选行动以前的记录，可来回试打和原样还原 " + game + " " + count + " 人", async () => {
      let shuffles = 0;
      const decks = () => { shuffles++; return standardDeck(); };
      // 可见的已知牌作为试算输入指纹。另有真实试算和牌力测试。
      const t = await table(game, count, "gentle", decks, {
        score: analysis.score, equity: x => x.own?.length ? x : null,
      });
      const choose = step => t.send("revisit", { step });
      assert.throws(() => choose(1), /practice_not_over/);
      assert.throws(() => t.send("restore"), /practice_no_original/);
      assert.throws(() => t.send("repeat_decision"), /practice_no_attempt/);
      // 先制造一次整手重打，验证还原时连上一次的对照成绩也保留。
      t.play("fold");
      loopBots(t);
      const earlier = t.v.net;
      t.send("retry");
      const turns = [];
      playToEnd(t, 0, v => turns.push(v));
      const source = structuredClone(t.v);
      assert.equal(source.previous_net, earlier);
      assert.equal(source.decision, null);
      assert.ok(turns.length >= 2);
      const bot = source.history.findIndex(r => r.action.playerId !== "p0") + 1;
      assert.ok(bot > 0);
      for (const step of [0, -1, "1", 1.5, NaN, null, undefined, source.history.length + 1, bot]) {
        assert.throws(() => choose(step), /practice_invalid_decision/);
        assert.deepEqual(t.v, source);
      }
      assert.throws(() => t.send("revisit", { step: 1, version: source.version - 1 }), /practice_stale/);
      for (const before of turns) {
        const step = before.history.length + 1;
        const { street, action, paid } = source.history[step - 1];
        choose(step);
        const atStep = structuredClone(t.v);
        assert.deepEqual(atStep, { ...before, version: t.v.version, previous_net: source.net, can_undo: false,
          decision: { step, street, action, paid } });
        assert.ok(!atStep.hand.seats.slice(1).some(s => s.hole_cards));
        assert.throws(() => t.send("undo"), /practice_no_undo/);
        assert.throws(() => t.send("next"), /practice_not_over/);
        assert.throws(() => t.send("retry"), /practice_decision_active/);
        assert.throws(() => t.send("repeat_decision"), /practice_no_attempt/);
        t.v.decision.action.type = "edited";
        t.v.history.length = 0;
        t.play("fold");
        assert.equal(t.v.can_undo, true);
        assert.deepEqual(t.v.decision, atStep.decision);
        t.send("undo");
        assert.deepEqual(t.v, { ...atStep, version: t.v.version });
        t.play("fold");
        loopBots(t);
        assert.equal(t.v.tally.hands, 1);
        assert.equal(t.v.previous_net, source.net);
        assert.throws(() => choose(step), /practice_invalid_decision/);
        t.send("repeat_decision");
        assert.deepEqual(t.v, { ...atStep, version: t.v.version });
        t.send("restore");
        assert.deepEqual(t.v, { ...source, version: t.v.version });
        assert.equal(shuffles, 1);
      }
      choose(1);
      t.play("call");
      assert.notEqual(t.v.hand.actor_player_id, "p0");
      t.send("restore");
      assert.deepEqual(t.v, { ...source, version: t.v.version });
      choose(1);
      t.play("fold");
      loopBots(t);
      t.send("next");
      assert.equal(shuffles, 2);
      assert.equal(t.v.hand_no, 2);
      assert.equal(t.v.decision, null);
      assert.equal(t.v.previous_net, null);
      assert.deepEqual(t.v.tally, { hands: 1, net: earlier, wins: 0 });
      assert.throws(() => t.send("restore"), /practice_no_original/);
    });
    test("练习桌连续结算、轮庄和仅本页记账 " + game + " " + count + " 人", async () => {
      for (const level of ["gentle", "balanced", "bold"]) {
        // Use several reproducible permutations, not ambient bot randomness.
        let seed = count * 97;
        const create = () => shuffledDeck(max => { seed = (seed * 48271) % 2147483647; return seed % max; });
        const t = await table(game, count, level, create, { score: analysis.score, equity: () => null });
        let profit = 0, wins = 0, dealer;
        for (let i = 1; i <= 12; ++i) {
          if (i > 1) t.send("next");
          else assert.equal(t.v.hand.actor_player_id, "p0");
          assert.notEqual(t.v.hand.dealer_player_id, dealer);
          dealer = t.v.hand.dealer_player_id;
          assert.equal(t.v.hand_no, i);
          playToEnd(t, i % 3);
          profit += t.v.net;
          if (t.v.net > 0) wins++;
          assert.deepEqual(t.v.tally, { hands: i, wins, net: profit });
          assert.throws(() => t.play("fold"), /practice_not_your_turn/);
          assert.throws(() => t.send("bot"), /practice_not_bot_turn/);
        }
      }
    });
  }
  test("练习的本人视图与正式引擎同牌同动作一致，重试不重洗或累计统计 " + game, async () => {
    let shuffles = 0;
    const t = await table(game, 2, "gentle", () => { shuffles++; return standardDeck(); });
    const first = t.v;
    const Engine = game === "holdem" ? HoldemHand : ZhajinhuaHand;
    const hand = new Engine({ id: "practice-1", tableId: "practice", dealerIndex: game === "holdem" ? 0 : 1,
      seats: ["p0", "p1"].map(id => ({ id, stack: 200 })), now: () => 0, deck: standardDeck() });
    const official = () => {
      const result = hand.publicProjection("p0");
      delete result.action_deadline_at; delete result.completed_at;
      return result;
    };
    assert.deepEqual(first.hand, official());
    assert.equal(first.can_undo, false);
    assert.throws(() => t.send("undo"), /practice_no_undo/);
    assert.throws(() => t.send("next"), /practice_not_over/);
    assert.throws(() => t.send("bot"), /practice_not_bot_turn/);
    assert.throws(() => t.send("retry", { version: 0 }), /practice_stale/);
    assert.throws(() => t.play("forfeit"), /practice_illegal_action/);
    assert.ok(!Object.hasOwn(first, "deck") && !Object.hasOwn(first.hand, "events"));
    t.play("fold");
    assert.equal(t.v.hand.status, "complete");
    assert.equal(t.v.tally.hands, 1);
    const loss = t.v.net;
    assert.ok(loss < 0);
    assert.equal(t.v.hand.seats[1].hole_cards, null);
    t.send("undo");
    assert.equal(t.v.previous_net, loss);
    assert.deepEqual(t.v.hand, first.hand);
    assert.equal(t.v.tally.hands, 0);
    playToEnd(t);
    const result = t.v;
    for (const entry of result.history) hand.act(entry.action);
    assert.deepEqual(result.hand, official());
    assert.equal(result.tally.hands, 1);
    t.send("retry");
    assert.equal(t.v.previous_net, result.net);
    assert.deepEqual(t.v.hand, first.hand);
    playToEnd(t);
    assert.deepEqual(t.v.history, result.history);
    assert.deepEqual(t.v.hand, result.hand);
    assert.deepEqual(t.v.tally, result.tally);
    assert.equal(shuffles, 1);
    t.send("next");
    assert.equal(t.v.previous_net, null);
    assert.equal(shuffles, 2);
  });
}

test("炸金花重选比牌只显示当时的目标和代价，不能预告淘汰者", async () => {
  const t = await table("zhajinhua");
  t.play("compare", { targetPlayerId: "p1" });
  const original = t.v;
  assert.ok(original.history[0].eliminated);
  t.send("revisit", { step: 1, history: original.history, deck: [] });
  assert.deepEqual(t.v.decision, { step: 1, action: { type: "compare", playerId: "p0", targetPlayerId: "p1" },
    street: original.history[0].street, paid: original.history[0].paid });
  assert.equal(t.v.estimate, null);
  assert.ok(t.v.hand.seats.every(s => !s.hole_cards));
  t.play("look");
  assert.ok(t.v.estimate);
  t.send("repeat_decision");
  assert.equal(t.v.estimate, null);
  assert.ok(t.v.hand.seats.every(s => !s.hole_cards));
  t.play("fold");
  t.send("restore");
  assert.deepEqual(t.v, { ...original, version: t.v.version });
});

test("炸金花闷牌不试算，切换比牌目标和撤回看牌不泄露未授权牌面", async () => {
  const t = await table("zhajinhua", 3, "gentle", () => stackedDeck(["Ah", "2c", "4c", "Ad", "3h", "7d", "As", "5c", "Tc"]));
  assert.equal(t.v.estimate, null);
  assert.ok(t.v.hand.seats.every(s => s.hole_cards === null));
  assert.throws(() => t.play("compare", { targetPlayerId: "p0" }), /practice_illegal_action/);
  t.play("look");
  assert.deepEqual(t.v.hand.seats[0].hole_cards, ["Ah", "Ad", "As"]);
  assert.equal(t.v.estimate.made_hand, "豹子");
  t.send("undo");
  assert.equal(t.v.hand.seats[0].hole_cards, null);
  assert.equal(t.v.estimate, null);
  t.play("compare", { targetPlayerId: "p2" });
  assert.equal(t.v.history.at(-1).eliminated, "p2");
  assert.equal(t.v.history.at(-1).paid, 2);
  assert.ok(!JSON.stringify(t.v).includes("Ah"));
  loopBots(t);
  t.send("undo");
  assert.deepEqual(t.v.history, []);
  assert.equal(t.v.hand.seats[2].status, "active");
});

test("德扑试算不会依据未知牌变化。改动 UI 返回对象不改变牌局，非法金额不推进", async () => {
  const t = await table("holdem", 2, "balanced", () => stackedDeck(["Qc", "Ac", "Qd", "Ad"]));
  const b = await table("holdem", 2, "balanced", () => stackedDeck(["2s", "Ac", "3s", "Ad"]));
  assert.deepEqual(t.v.estimate, b.v.estimate);
  t.v.hand.seats[0].stack = 0;
  t.v.history.push({ action: { type: "fake" } });
  t.v.config.level = "bogus";
  assert.throws(() => t.play("raise", { amount: 201 }), /practice_amount/);
  assert.throws(() => t.play("raise", { amount: "12" }), /practice_amount/);
  assert.throws(() => t.play("call", { amount: 3 }), /practice_amount/);
  assert.throws(() => t.send("start", { config: { game: "bad", count: 9, level: "fake" } }), /practice_config/);
  t.play("raise", { amount: 12 });
  assert.equal(t.v.config.level, "balanced");
  assert.equal(t.v.hand.seats[0].stack, 188);
  assert.equal(t.v.history.length, 1);
  assert.equal(t.v.history[0].paid, 11);
  assert.throws(() => t.play("fold"), /practice_not_your_turn/);
});

test("电脑只按自己的视图行动，改变对手未公开手牌不会改变选择", async () => {
  const { practiceChoice } = await fixture;
  for (const game of ["holdem", "zhajinhua"]) for (const level of ["gentle", "balanced", "bold"]) {
    const t = await table(game);
    t.play("call");
    t.v.hand.seats[1].hole_cards = game === "holdem" ? ["2c", "8c"] : null;
    const view = { ...t.v.hand, legal_actions: [{ type: "call" }, { type: "raise", min_to: 4, max_to: 200 }] };
    const decision = practiceChoice(view, level, analysis.score);
    view.seats[0].hole_cards = ["7d", "Th"];
    assert.deepEqual(practiceChoice(view, level, analysis.score), decision);
  }
});
