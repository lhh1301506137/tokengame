"use strict";

const nodeDeck = typeof module === "object" && !!module.exports;
const nodeCrypto = nodeDeck ? require("node:crypto") : null;

// Only the standalone practice worker takes the Web Crypto branch. Reject
// the incomplete last bucket so that every position has equal probability.
function randomPosition(maximum) {
  if (nodeCrypto) return nodeCrypto.randomInt(maximum);
  const word = new Uint32Array(1);
  const bound = Math.floor(2 ** 32 / maximum) * maximum;
  do { globalThis.crypto.getRandomValues(word); } while (word[0] >= bound);
  return word[0] % maximum;
}

const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
const SUITS = ["c", "d", "h", "s"];
class CardRuleError extends Error {
  constructor(code, status = 409, details = undefined) {
    super(code);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function standardDeck() {
  const cards = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) cards.push(`${rank}${suit}`);
  }
  return cards;
}

function validateCard(card, RuleError = CardRuleError) {
  if (typeof card !== "string" || card.length !== 2) {
    throw new RuleError("invalid_card", 500, { card });
  }
  if (!RANKS.includes(card[0]) || !SUITS.includes(card[1])) {
    throw new RuleError("invalid_card", 500, { card });
  }
  return card;
}

function validateDeck(deck, RuleError = CardRuleError) {
  if (!Array.isArray(deck) || deck.length !== 52) {
    throw new RuleError("invalid_deck_size", 500, { expected: 52, actual: deck?.length });
  }
  const checked = deck.map(card => validateCard(card, RuleError));
  if (new Set(checked).size !== checked.length) {
    throw new RuleError("duplicate_card_in_deck", 500);
  }
  return [...checked];
}

function shuffledDeck(randomInt = randomPosition) {
  const deck = standardDeck();
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
  }
  return deck;
}

function stackedDeck(topCards, RuleError = CardRuleError) {
  if (!Array.isArray(topCards)) throw new RuleError("invalid_stacked_deck", 500);
  const top = topCards.map(card => validateCard(card, RuleError));
  if (new Set(top).size !== top.length) throw new RuleError("duplicate_card_in_deck", 500);
  const used = new Set(top);
  return [...top, ...standardDeck().filter((card) => !used.has(card))];
}

const cards = { CardRuleError, RANKS, validateCard, validateDeck, shuffledDeck, stackedDeck, standardDeck };
if (nodeDeck) module.exports = cards;
else globalThis.TokenGoldPracticeCards = Object.freeze(cards);
