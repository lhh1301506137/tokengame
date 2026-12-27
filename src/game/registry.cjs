"use strict";

const { HoldemHand, HoldemButtonRotation } = require("./holdem.cjs");
const { ZhajinhuaHand } = require("./zhajinhua.cjs");
const { ProbeError } = require("../authority/event-store.cjs");

class ClockwiseDealer {
  dealerIndexFor(seats) {
    const index = seats.findIndex(seat => seat.seat_index > (this.lastSeat ?? -1));
    return index < 0 ? 0 : index;
  }
  recordHand(seats, hand) { this.lastSeat = seats[hand.dealerIndex].seat_index; }
}

// Only trusted server code can register an engine. The Web catalog is metadata only.
const catalog = require("../shared/game-catalog.js");
const engines = new Map([
  ["holdem", { Hand: HoldemHand, Rotation: HoldemButtonRotation }],
  ["zhajinhua", { Hand: ZhajinhuaHand, Rotation: ClockwiseDealer }],
]);
const games = new Map(catalog.map(game => {
  const engine = engines.get(game.id);
  if (!engine) throw new Error("Missing game engine for " + game.id);
  return [game.id, Object.freeze({ ...game, ...engine })];
}));
const DEFAULT_GAME_ID = "holdem";
const RECENT_TABLE_EVENT_LIMIT = 8;
// 只有已公开的动作种类和桌号可用于即时反馈。引擎的私有参数、牌面、玩家标识
// 和复盘正文都不随这条短窗口走。炸金花的升档在编排层已统一为 raise。
const publicMoves = new Map([
  ["holdem", new Set(["check", "fold", "call", "bet", "raise", "all_in"])],
  ["zhajinhua", new Set(["look", "fold", "call", "raise", "compare"])],
]);
function publicMove(gameId, entry) {
  if (!publicMoves.get(gameId)?.has(entry?.action) ||
      !Number.isSafeInteger(entry.seat) || entry.seat < 1 || entry.seat > 4) return null;
  const { seat, action } = entry;
  const committedAll = gameId === "holdem" && entry.all_in === true && ["call", "bet", "raise"].includes(action);
  return { seat, action, ...(committedAll && { all_in: true }) };
}
function gameDefinition(id = DEFAULT_GAME_ID) {
  const game = games.get(id);
  if (!game) throw new ProbeError("unknown_game", 400);
  return game;
}
function gameCatalog() {
  return catalog.map(game => ({ ...game }));
}
module.exports = { DEFAULT_GAME_ID, gameCatalog, gameDefinition, publicMove, RECENT_TABLE_EVENT_LIMIT };
