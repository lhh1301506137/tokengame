"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const { standardDeck } = require("../src/game/playing-cards.cjs");
const { ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");
const { build } = require("../src/host/table-view-model.cjs");
const play = require("../web/table/table-experience.js");
const source = fs.readFileSync(require.resolve("../web/table/table.js"), "utf8");
const actions = source.slice(source.indexOf("const ACTION_LABELS ="), source.indexOf("function openSizing("));

// 真实游戏引擎和网页投影。节点只验证行尾顺序、焦点和事件，像素命中另由桌面验收。
function table(stack, count = 2) {
  const seats = Array.from("ABCD".slice(0, count), id => ({ id, stack: id === "B" ? stack : 50 }));
  const hand = new ZhajinhuaHand({ id: "Z", tableId: "t", seats, deck: standardDeck(),
    dealerIndex: 0, now: () => 100, actionTimeoutMs: 30000 });
  const roomState = { room: { game_id: "zhajinhua", max_seats: 4 }, hand_active: true, hand_index: 1,
    seats: seats.map(({ id, stack }, i) => ({ player_id: id, seat_id: id, seat_index: i, stack, connected: true })) };
  const nodes = {}, state = {}, sent = [];
  const document = { createElement: () => ({
    dataset: {}, disabled: false, setAttribute(name, value) { this[name] = value; },
    addEventListener(name, listener) { this[name] = listener; },
    replaceChildren(...children) { this.children = children; },
    focus() { document.activeElement = this; },
  }) };
  const el = id => nodes[id] ??= document.createElement();
  const context = vm.createContext({ document, state, el, play, Date: { now: () => 100 }, actionClocks: new WeakMap(),
    submitAction(type, to, panel, targetPlayerId) {
      assert.equal(panel.expected_revision, hand.revision);
      sent.push(type);
      hand.act({ playerId: "B", type, targetPlayerId });
    } });
  vm.runInContext(actions, context);
  function render() {
    state.view = build({ roomState, viewerSeatId: "B", publicHand: hand.publicProjection(), privateHand: hand.publicProjection("B") });
    context.renderActions(state.view);
    return el("action-buttons").children;
  }
  return { render, sent, document, row: el("action-buttons") };
}

for (const [stack, count] of [[50, 2], [50, 4], [3, 2], [2, 2]]) {
  test("炸金花看牌固定行尾，看牌后原位无命令，余下动作立即可用 · " + count + " 席，筹码 " + stack, () => {
    const { render, sent, document, row } = table(stack, count);
    const before = render();
    const look = before.at(-1);
    assert.equal(look.dataset.action, "look");
    assert.equal(before.find(b => b.dataset.action === "call").textContent, "跟注 1");
    look.click();
    const after = render(), seen = after.at(-1);
    assert.equal(seen.textContent, "已看牌");
    assert.equal(seen.disabled, true);
    assert.equal(seen.dataset.action, undefined);
    assert.equal(after.some(b => b.dataset.action === "look"), false);
    seen.click?.();
    assert.deepEqual(sent, ["look"]);
    assert.equal(row.inert, false);
    const expected = stack === 2 ? ["fold"] : stack === 3 ? ["fold", "call"] : ["fold", "call", "raise_stake", "compare"];
    assert.deepEqual(after.slice(0, -1).map(b => b.dataset.action), expected);
    const next = after.find(b => b.dataset.action === "call") ?? after[0];
    assert.equal(next.textContent, stack === 2 ? "弃牌" : "跟注 2");
    assert.equal(next.disabled, false);
    next.focus();
    assert.equal(render(), after);
    assert.equal(document.activeElement, next);
    next.click();
    assert.deepEqual(sent, ["look", next.dataset.action]);
    assert.deepEqual(render(), []);
  });
}
