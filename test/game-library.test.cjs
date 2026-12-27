"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const library = import("../web/table/game-library.mjs");

test("游戏库按游戏读取私人桌战绩，缺数据不补成绩，也不跨游戏借用统计", async () => {
  const { gameRecord } = await library;
  const record = { played: 12, won: 3, game_stats: { zhajinhua: { played: 9, won: 6 } } };
  assert.equal(gameRecord(record, "holdem"), "私人桌 12 手 · 赢过 3 手");
  assert.equal(gameRecord(record, "zhajinhua"), "私人桌 9 手 · 赢过 6 手");
  assert.equal(gameRecord(null, "holdem"), "暂无战绩数据");
  assert.equal(gameRecord({ played: 12, won: 3 }, "zhajinhua"), "还没打过私人桌");
  assert.equal(gameRecord({ played: 5, won: 8 }, "holdem"), "暂无战绩数据");
});

test("游戏库仅让当前可开房的游戏建桌，正在恢复的座位不能跨游戏重开", async () => {
  const { libraryAvailability } = await library;
  const view = { seated: false, games: [{ id: "zhajinhua" }], status: "ready" };
  assert.equal(libraryAvailability(view, "zhajinhua"), "create");
  assert.equal(libraryAvailability(view, "holdem"), "unavailable");
  for (const status of ["loading", "unavailable"]) {
    assert.equal(libraryAvailability({ ...view, status }, "zhajinhua"), "unavailable");
  }
  for (const activeGame of [null, "holdem", "zhajinhua"]) {
    assert.equal(libraryAvailability({ ...view, seated: true, activeGame }, "zhajinhua"),
      activeGame === "zhajinhua" ? "resume" : "occupied");
  }
});
