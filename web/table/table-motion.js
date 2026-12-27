"use strict";

// 牌桌和练习桌按同一拍点安排纸牌、筹码与声音。单位为毫秒，均相对本次已确认变化。
// 这里只读公开动作和屏幕位置。临时牌背不复制任何玩家节点、牌码、昵称或对话。
const tableMotion = (() => {
  const beats = Object.freeze({
    deal: Object.freeze([0, 102, 202]),
    board: Object.freeze([0, 40, 80, 170, 295]),
    flip: 235, discard: 255, stake: 315, split: 235, multi: 135, check: 80, show: 48, warning: 1200,
    practiceBoard: 100, practiceRound: 125,
  });
  const captions = Object.freeze({
    check: "过牌", fold: "弃牌", bet: "下注", call: "跟注", raise: "加注",
    all_in: "全下", compare: "比牌", look: "看牌", show: "亮牌",
  });
  function dealOrder(seats) {
    // 庄家左侧开始，每圈只发一张，空位与旁观者跳过。屏幕下方永远是本人。
    const inHand = seats.filter(seat => seat.in_hand).sort((a, b) => a.seat_index - b.seat_index);
    const first = inHand.findIndex(seat => seat.is_dealer) + 1;
    return inHand.slice(first).concat(inHand.slice(0, first));
  }

  // 一次刷新可能包括换街前和换街后的动作。先给原动作定位，再分别给音效和画面消费。
  function plan(moves, step, street, dealing, three = false) {
    let boundary = step;
    if (street) while (moves.some(move => move.step === boundary)) boundary--;
    const intro = dealing ? (three ? 257 : 155) : 0;
    const before = street ? moves.filter(move => move.step < boundary).length : moves.length;
    const streetAt = intro + before * 90;
    const after = street ? 146 : 0;
    const offsets = moves.map((_, i) => intro + i * 90 + (i >= before ? after : 0));
    const end = Math.max(streetAt + after, (offsets.at(-1) ?? -110) + 110);
    return { offsets, streetAt, end, turn: Math.min(160, end) };
  }

  function scene(stage, doc, animate) {
    // 重排前先取当前舞台坐标。视口改变时由上层同步取消，永远不改牌桌布局或焦点。
    const frame = stage?.getBoundingClientRect();
    if (!frame?.width || !frame.height) return;
    function point(el) {
      const b = el?.getBoundingClientRect();
      if (!b?.width || !b.height) return null;
      return { x: b.left + b.width / 2 - frame.left, y: b.top + b.height / 2 - frame.top,
        w: b.width, h: b.height };
    }
    function prop(css, at, label = "") {
      const el = doc.createElement("span");
      el.className = css;
      el.setAttribute("aria-hidden", "true");
      el.style.left = at.x + "px";
      el.style.top = at.y + "px";
      if (label) el.textContent = label;
      return el;
    }
    const drift = (x, y) => "translate(" + x + "px," + y + "px)";
    const pot = point(doc.getElementById("pot-total")) ?? point(doc.getElementById("hand-result")) ??
      { x: frame.width / 2, y: frame.height / 2 };
    function ring(at, delay, style, duration = 340) {
      if (!at) return;
      const el = prop("table-fx-ring", at);
      el.dataset.effect = style;
      animate(el, [
        { transform: "scale(.46)", opacity: 0 },
        { transform: "scale(.82)", opacity: .95, offset: .19 },
        { transform: "scale(1.5)", opacity: 0 },
      ], duration, delay, stage);
    }
    function burst(at, delay, kind) {
      if (!at) return;
      const wide = kind === "winner";
      const count = wide ? 9 : 5;
      for (let i = 0; i < count; i++) {
        const ray = prop("table-fx-spark", at);
        ray.dataset.effect = kind;
        const angle = Math.PI * 2 * (i + .27) / count;
        const d = (wide ? 34 : 20) + i % 3 * 7;
        const end = drift(Math.cos(angle) * d, Math.sin(angle) * d);
        animate(ray, [
          { opacity: 0, transform: "scale(.2)" },
          { opacity: 1, transform: drift(Math.cos(angle) * d * .65, Math.sin(angle) * d * .65) + " scale(1)", offset: .32 },
          { opacity: 0, transform: end + " scale(.3) rotate(88deg)" },
        ], wide ? 550 : 350, delay + i % 3 * 23, stage);
      }
    }
    function passDealer(from, to) {
      const a = point(from), b = point(to);
      if (!a || !b) return;
      const el = prop("table-fx-dealer", a, "D");
      animate(el, [
        { transform: "scale(.75)", opacity: 0 },
        { transform: drift((b.x - a.x) * .38 + 23, (b.y - a.y) * .38 - 14) + " rotate(-12deg)", opacity: 1, offset: .34 },
        { transform: drift(b.x - a.x, b.y - a.y), opacity: 1, offset: .91 },
        { transform: drift(b.x - a.x, b.y - a.y), opacity: 0 },
      ], 365, 0, stage);
      ring(b, 315, "dealer");
    }
    function deal(card, order, index, seats) {
      const at = point(card);
      if (!at || order < 0 || !Number.isFinite(beats.deal[index])) return;
      // 一圈共用一次纸牌声。相邻座位稍错开，四人时也不拖到下一圈。
      const delay = beats.deal[index] + Math.round(order * 72 / seats);
      const duration = 185;
      const x = pot.x - at.x, y = pot.y - at.y;
      const tilt = x < 0 ? 1 : -1;
      const back = prop("table-fx-card", at);
      back.dataset.effect = "deal";
      animate(back, [
        { transform: drift(x, y) + " scale(.74) rotate(" + tilt * 55 + "deg)", opacity: 0 },
        { transform: drift(x * .82, y * .82) + " rotate(" + tilt * 42 + "deg)", opacity: 1, offset: .17 },
        { transform: drift(x * .03, y * .03) + " rotate(" + tilt * 9 + "deg)", opacity: 1, offset: .82 },
        { transform: "scale(.96)", opacity: 0 },
      ], duration, delay, stage);
      animate(card, [
        { opacity: 0, scale: ".84" }, { opacity: 0, scale: ".84", offset: .68 },
        { opacity: 1, scale: "1.03", offset: .91 }, { opacity: 1, scale: "1" },
      ], duration + 35, delay);
    }
    function turn(card, delay) {
      const at = point(card);
      if (!at) return;
      const back = prop("table-fx-card", at);
      back.dataset.effect = "flip";
      back.style.width = at.w + "px";
      back.style.height = at.h + "px";
      back.style.marginLeft = -at.w / 2 + "px";
      back.style.marginTop = -at.h / 2 + "px";
      // 同一缓动、同一翻面时刻。仅使用样式和位置，不从牌面提取任何文本或属性。
      animate(back, [
        { transform: "perspective(390px) rotateY(0deg)", opacity: 1 },
        { transform: "perspective(390px) translateY(-4px) rotateY(-90deg)", opacity: 1, offset: .42 },
        { transform: "rotateY(-90deg)", opacity: 0, offset: .43 },
        { opacity: 0 },
      ], beats.flip, delay, stage);
      animate(card, [
        { rotate: "y 90deg", opacity: 0 },
        { rotate: "y 90deg", translate: "0 -4px", opacity: 1, offset: .42 },
        { rotate: "y -6deg", translate: "0 1px", opacity: 1, offset: .83 },
        { rotate: "y 0deg", translate: "0 0", opacity: 1 },
      ], beats.flip, delay);
    }
    function discard(cards, anchor, delay, three) {
      const a = point(cards) ?? anchor;
      for (let i = 0; i < (three ? 3 : 2); i++) {
        const back = prop("table-fx-card", a);
        back.dataset.effect = "fold";
        const d = drift((pot.x - a.x) * .73, (pot.y - a.y) * .73);
        animate(back, [
          { opacity: 0, transform: "rotate(" + (i ? 9 : -10) + "deg)" },
          { opacity: .91, offset: .16 },
          { opacity: .8, offset: .64 },
          { opacity: 0, transform: d + " scale(.68) rotate(" + (i ? -38 : -18) + "deg)" },
        ], beats.discard, delay + i * 18, stage);
      }
    }
    let reserved;
    function captionPoint(anchor) {
      // 头像下方在三人桌可能紧挨筹码。预留整段动画（含放大、上下浮动）的空间；
      // 找不到空位就保留动作和原有文字，不覆盖下注数字或操作。
      reserved ??= Array.from(stage.querySelectorAll(
        ".seat-chips > span,.seat-head > span,.seat-head button,.seat-hole .card-face," +
        ".seat-bubble,.seat-wager,.seat-ai-row,#board,#pot-total,#hand-result"
      ), point).filter(Boolean);
      const x = Math.min(frame.width - 25, Math.max(25, anchor.x - 3));
      const positions = [[x, anchor.y + anchor.h / 3], [x, anchor.y - anchor.h / 2],
        [x - 6, anchor.y], [x, anchor.y - anchor.h / 2 - 16], [x + 14, anchor.y - anchor.h / 2 - 16]];
      for (const [left, top] of positions) {
        if (left < 25 || left > frame.width - 25 || top < 18 || top > frame.height - 18) continue;
        if (!reserved.some(b => Math.abs(b.x - left) < 25 + b.w / 2 && Math.abs(b.y - top) < 18 + b.h / 2)) {
          return { x: left, y: top };
        }
      }
      // 紧凑横排下只占用头像本身，既不扩大也不平移。
      if (anchor.w >= 28 && anchor.h >= 22) return { x: anchor.x, y: anchor.y, compact: true };
    }
    function move(node, cue, delay, three, label = true) {
      const anchor = point(node?.querySelector(".seat-avatar") ?? node?.querySelector(".seat-player"));
      if (!anchor || !Object.hasOwn(captions, cue)) return;
      if (cue === "fold") discard(node.querySelector(".seat-hole"), anchor, delay, three);
      if (cue === "check") {
        ring(anchor, delay, cue, 220);
        ring(anchor, delay + beats.check, cue, 240);
      }
      if (cue === "all_in" || cue === "compare") {
        ring(anchor, delay, cue, 440);
        burst(anchor, delay + 35, cue);
      }
      if (label) {
        const at = captionPoint(anchor);
        if (!at) return;
        const text = three && cue === "raise" ? "升档" : captions[cue];
        const el = prop("table-fx-caption", at, text);
        el.dataset.effect = cue;
        if (at.compact) el.dataset.compact = "true";
        animate(el, at.compact ? [
          { opacity: 0 }, { opacity: 1, offset: .1 }, { opacity: 1, offset: .77 }, { opacity: 0 },
        ] : [
          { translate: "0 4px", opacity: 0, scale: ".82" },
          { translate: "0 0", opacity: 1, scale: "1.06", offset: .12 },
          { scale: "1", translate: "0 0", opacity: 1, offset: .7 },
          { translate: "0 -5px", opacity: 0, scale: ".97" },
        ], 910, delay, stage, node.dataset.seatId);
      }
    }
    function celebrate(node, delay) {
      const a = point(node.querySelector(".seat-avatar"));
      ring(a, delay, "winner", 540);
      burst(a, delay, "winner");
    }
    function notify(target, kind, delay = 0) {
      const a = point(target);
      if (!a) return;
      ring(a, delay, kind, 420);
      if (kind === "reaction") burst(a, delay, kind);
    }
    function shine(target, delay) {
      const at = point(target);
      if (!at) return;
      const rim = prop("table-fx-rim", at);
      rim.style.width = at.w + "px";
      rim.style.height = at.h + "px";
      animate(rim, [
        { backgroundPosition: "180% 0", opacity: 0 },
        { opacity: 1, offset: .27 },
        { opacity: .75, offset: .68 },
        { backgroundPosition: "-80% 0", opacity: 0 },
      ], 650, delay, stage);
    }
    return { deal, passDealer, turn, move, celebrate, notify, shine };
  }
  return Object.freeze({ beats, plan, dealOrder, scene });
})();

if (typeof module === "object" && module.exports) module.exports = tableMotion;
else globalThis.TokenGoldTableMotion = tableMotion;
