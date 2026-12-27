"use strict";

// Public metadata shared by the authority, the local AI and the Web client.
(function publish() {
  const games = Object.freeze([
  { id: "holdem", name: "德州扑克", board_slots: 5, private_cards: 2, rules_version: "table-rules-v1", initial_street: "preflop",
    first_play: "跟注就是补齐这一轮的差额。倒计时结束时，能过牌就过牌，否则弃牌。对手全弃就收池，摊牌时从两张底牌和五张公共牌中选最强的五张。",
    rules: "2–4 人，每人 2 张底牌。大小盲先投入筹码，随后分四轮行动，公共牌依次翻出 3、1、1 张。无人下注时可过牌，有人下注时可跟注、加注或弃牌。超时能过则过，否则弃牌。其他人都弃牌即可获胜，摊牌时从底牌和公共牌中选最强的 5 张，同牌力平分有资格争取的底池。" },
  { id: "zhajinhua", name: "炸金花", board_slots: 0, private_cards: 3, rules_version: "zhajinhua-private-v1", initial_street: "round_1",
    first_play: "闷牌按底价跟注，看过牌后跟注翻倍。看牌不重置倒计时，超时弃牌。可以选对手比牌，平手时发起者出局。最后一人收池，摊牌时比三张牌。",
    rules: "2–4 人，每人 3 张暗牌，底注 1。简版单池，无边池，未获跟注的筹码不退回。轮到你可免费看牌一次，倒计时不重置，超时弃牌。闷牌按底价跟注，看牌后翻倍。加注升一档（1、2、4、8），本轮已经行动的玩家不用再补注。比牌需支付自己跟注额的两倍，选一名对手，输家出局，平手时发起者出局。最后一人收池，仍在局的玩家用尽筹码或打满十轮即摊牌。豹子＞同花顺＞同花＞顺子＞对子＞单张，A23 是最小顺子，无特殊 235。摊牌同分平分，零头从庄家左侧先分。" },
].map(Object.freeze));
  if (typeof module === "object" && module.exports) module.exports = games;
  else globalThis.TokenGoldGames = games;
})();
