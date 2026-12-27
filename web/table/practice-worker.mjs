// Static, same-origin engines only. The practice page and worker both forbid
// API connections. Nothing here loads table.js, player state or a model driver.
import "/practice/cards.mjs";
import "/practice/holdem.mjs";
import "/practice/zhajinhua.mjs";
import "/card-insight.js";
import { createPractice } from "/practice-core.mjs";

const game = createPractice({
  ...globalThis.TokenGoldPracticeHoldem,
  ...globalThis.TokenGoldPracticeThree,
  shuffledDeck: globalThis.TokenGoldPracticeCards.shuffledDeck,
  analysis: globalThis.TokenGoldCardInsight,
});
globalThis.onmessage = ({ data }) => {
  try { globalThis.postMessage({ ok: true, view: game.dispatch(data) }); }
  catch (error) {
    globalThis.postMessage({ ok: false, code: /^practice_[a-z_]+$/.test(error.message) ? error.message : "practice_error" });
  }
};
