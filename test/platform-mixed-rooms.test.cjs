"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { measure } = require("../test-support/platform-mixed-rooms.cjs");

test("两种游戏四桌交错运行，重复动作只结算一次，超时后能退回全部筹码并释放路由", () => {
  const { tick_ms, ...result } = measure(4);
  assert.deepEqual(result, {
    tables: 4, players: 8, hands: 12, actions: 24, replays: 24,
    ai_decisions: 4, timeouts: 4, refunded_balance: 8000,
    remaining: { rooms: 0, seats: 0, invites: 0, players: 0 },
  });
  assert.ok(Object.hasOwn(tick_ms, "timeout"));
});
