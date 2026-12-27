"use strict";

// Both tables receive the legal target range from the game. A shortcut
// only fills the editor. It never makes an action legal or commits chips.
(function expose() {
  function quote({ min, max, current, pot, committed, stack, call }) {
    const chips = n => Number.isSafeInteger(n) && n >= 0;
    if (![min, max, current, pot, committed, stack, call].every(chips)
        || committed > current || call !== current - committed
        || min <= current || max < min || max - committed > stack
        || !chips(pot + call)) return null;

    // To raise by a pot fraction, first match the current bet. Chips
    // already posted this street are included in the target, not paid twice.
    const afterCall = pot + call;
    const sizes = [{ size: "min", label: "最小", to: min }];
    for (const [size, label, extra] of [
      ["half", "半池", Math.round(afterCall / 2)], ["pot", "一池", afterCall],
    ]) {
      // Clipped picks share the existing minimum or maximum button.
      if (extra > sizes.at(-1).to - current && extra < max - current) {
        sizes.push({ size, label, to: current + extra });
      }
    }
    const limit = max - committed === stack
      ? { size: "all-in", label: "全下", to: max }
      : { size: "max", label: "最大", to: max };
    if (min === max) sizes[0] = limit;
    else sizes.push(limit);
    return {
      sizes,
      preview(to) {
        if (!chips(to) || to < min || to > max) return null;
        const extra = to - committed;
        return { extra, remaining: stack - extra };
      },
    };
  }

  const api = Object.freeze({ quote });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldWagerSizing = api;
})();
