"use strict";

// 固定的教学牌例。只接收游戏名和公开的牌力算法，不接收练习状态、玩家或牌局记录。
(function publish() {
  const examples = {
    holdem: [
      ["As Ks Qs Js Ts", "同花色连续五张。10 到 A 最大，也叫皇家同花顺。"],
      ["8s 8h 8d 8c Ac", "四张同点。先比这四张，再比余下一张。"],
      ["Qh Qs Qc 7s 7d", "三条加一对。先比三条，再比对子。"],
      ["Ad Jd 9d 7d 3d", "五张同花色。按点数从大到小逐张比。"],
      ["5c 4h 3s 2h Ad", "连续五张。A 可接在 2 前，这手只算 5 高。"],
      ["6s 6c 6d Ah 9h", "三张同点。三条一样大时，再比两张散牌。"],
      ["Kc Kh 9h 9s Qc", "依次比大对、小对，再比剩下的一张。"],
      ["Jh Js As 9s 6d", "对子相同，就从大到小比三张散牌。"],
      ["As Qd 8c 7d 3h", "没有以上组合。按点数从大到小逐张比。"],
    ],
    zhajinhua: [
      ["8s 8h 8d", "三张同点。比三张的点数，A 最大。"],
      ["Qs Js Ts", "同花色连续三张。按顺子的顶张比较。"],
      ["Ah Jh 4h", "三张同花色。按点数从大到小逐张比。"],
      ["3s 2c Ah", "连续三张。A、2、3 最小，Q、K、A 最大。"],
      ["9h 9s Qc", "先比对子，同对再比剩下的一张。"],
      ["Kd 7s 3c", "没有以上组合。按点数从大到小逐张比。"],
    ],
  };
  // 公共牌、你的牌、对手的牌、讲解。只有主动比牌额外标出发起方。
  const deals = {
    holdem: [
      ["Kh 9s 7d 4c 2d", "Ks As", "Kc Qs", "都是一对 K。比完对子再比剩下的牌，A 比 Q 大。"],
      ["Ts Js Qs Ks As", "8d 8c", "9d 2c", "五张公共牌已经组成最大的同花顺。双方都不用底牌，平分底池。"],
      ["8s 8h Qc Qd 5h", "As 2s", "Kh 5c", "对手虽有三对，只有最大的两对能用。你们都用 Q 和 8 两对，最后由 A 决胜。"],
      ["2c 3h 4s 5d Kc", "As Qs", "6c Jh", "A 在这里当 1。你的 5 高顺子小于对手的 6 高顺子。"],
      ["Kh Ks 7h 7s 3c", "7c Ad", "Kc Qc", "葫芦先比三条。对手三张 K，你有三张 7，手里的 A 用不上。"],
      ["Ah Jh 8h 3h 2c", "9h Ks", "7h Qs", "都是 A 高同花，共用 A 和 J 之后，第三张 9 比 8 大。"],
      ["9c 9s 9d 9h As", "Kh Kc", "Ts 2d", "四条要搭一张最大的余牌。公共牌里的 A 盖过所有底牌，口袋 K 不再有用。"],
      ["Jd Tc 8s 6h 2s", "Qc 9d", "Jh Js", "你的两张底牌和公共牌组成 Q 高顺子。对手有三条，仍输给顺子。"],
    ],
    zhajinhua: [
      ["", "Ad 2s 3c", "2c 3h 4s", "A、2、3 只能算 3 高。对手的 4 高顺子更大。"],
      ["", "Kh 7h 2h", "Ac Kd Qs", "这桌同花大于顺子。即使对手是最大的顺子，也输给同花。"],
      ["", "3s 3d 3c", "Ah Kh Qh", "豹子大于同花顺，三张 3 也能赢。"],
      ["", "2d 3s 5c", "7s 7d 7h", "本桌没有 2、3、5 吃豹子的特例。这手是普通单张。"],
      ["", "Jd Jc As", "Js Jh 8s", "对子一样大时比较余下一张。你的 A 胜过 8。"],
      ["", "Ad Js 9c", "Ah Jd 9s", "常规摊牌只比点数。三张一样大，花色不分高低，平分底池。"],
      ["", "Qc Jd Th", "Qh Js Tc", "主动比牌遇到相同牌力，发起人出局。这次是你发起的。", "you"],
      ["", "Kc 9c 3c", "Kh 9h 3h", "同花打平。对手主动发起比牌，所以由对手出局。", "other"],
    ],
  };

  const readCards = text => text ? text.split(" ") : [];
  function createLesson(game, guide) {
    if (!Object.hasOwn(examples, game)) return null;
    const holdem = game === "holdem";
    const ranks = examples[game].map(([faces, note], i) => {
      const cards = readCards(faces);
      const n = holdem ? 2 : 3;
      const value = guide.made(game, cards.slice(0, n), cards.slice(n));
      if (!value || value.category !== examples[game].length - i - 1) throw new Error("牌例与本桌规则不一致");
      return { name: guide.categoryName(game, value.category), cards, note };
    });
    const all = deals[game].map(([shared, left, right, note, challenger]) => {
      const board = readCards(shared), you = readCards(left), other = readCards(right);
      const mine = guide.made(game, you, board), theirs = guide.made(game, other, board);
      const seen = new Set([...board, ...you, ...other]);
      if (!mine || !theirs || seen.size !== (holdem ? 9 : 6)) throw new Error("牌例无法比较");
      // 两人同额摊牌，或炸金花中主动比牌。后者平手时发起者出局。
      const tied = !challenger ? "split" : challenger === "you" ? "other" : "you";
      const winner = mine.score === theirs.score ? tied : mine.score > theirs.score ? "you" : "other";
      return { question: { board, you, other, challenger: challenger ?? null },
        result: { winner, note, mine, theirs } };
    });
    let items = all, missed = [], current = 0, pick = null;
    function view() {
      const item = items[current];
      return structuredClone({ ...item.question, index: current + 1, count: items.length,
        retry: items !== all, answered: current + Number(!!pick), mistakes: missed.length,
        last: current === items.length - 1, result: pick ? { ...item.result, pick } : null });
    }
    function choose(answer) {
      if (pick || !["you", "other", "split"].includes(answer)) return false;
      pick = answer;
      if (answer !== items[current].result.winner) missed.push(items[current]);
      return true;
    }
    function next() {
      if (!pick || current + 1 >= items.length) return false;
      current++;
      pick = null;
      return true;
    }
    function again(wrongOnly = false) {
      if (!pick || current !== items.length - 1 || (wrongOnly && !missed.length)) return false;
      items = wrongOnly ? missed : all;
      missed = [];
      current = 0;
      pick = null;
      return true;
    }
    return { ranks, view, choose, next, again };
  }

  function mount(dialog, guide, put, paintFace) {
    const el = id => dialog.querySelector("#" + id);
    const pane = el("rank-page"), list = el("rank-list"), play = el("rank-play");
    const lessons = new Map();
    let game, lesson;
    function drawCards(root, cards, label) {
      const row = put(root, "div", null, "cards");
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", label);
      for (const code of cards) {
        const tile = put(row, "span", "", "playing-card" + (/[hd]$/.test(code) ? " red" : ""));
        paintFace(tile, code);
      }
    }
    function addButton(parent, label, name, handler) {
      const button = put(parent, "button", label);
      button.type = "button";
      button.dataset.choice = name;
      button.addEventListener("click", () => {
        if (button.isConnected && dialog.open && handler()) drawQuiz(true);
      });
      return button;
    }
    function drawList() {
      pane.replaceChildren();
      const holdem = game === "holdem";
      put(pane, "p", holdem
        ? "从强到弱 · 用七张牌里最好的五张，可以不用底牌。花色不分高低。"
        : "从强到弱 · 只比三张牌。花色不分高低，杂色 2、3、5 没有特权。", "rank-intro");
      const rows = put(pane, "ol", null, "rank-rows");
      for (const [index, entry] of lesson.ranks.entries()) {
        const row = put(rows, "li");
        put(row, "span", String(index + 1).padStart(2, "0"), "rank-no").ariaHidden = "true";
        put(row, "strong", entry.name);
        drawCards(row, entry.cards, entry.name + "示例");
        put(row, "p", entry.note);
      }
      put(pane, "p", holdem
        ? "踢脚牌就是同牌型里用来分胜负的散牌。最佳五张同大时，同一底池由有资格的赢家平分。"
        : "两种平手结果要分清。摊牌同分平分底池，主动比牌同分则发起方出局。", "rank-note");
    }
    function drawQuiz(focus) {
      const q = lesson.view(), answer = q.result;
      pane.replaceChildren();
      const header = put(pane, "div", null, "rank-count");
      put(header, "span", (q.retry ? "错题重练" : "示例牌局") + "　" + q.index + " / " + q.count);
      put(header, "span", "答对 " + (q.answered - q.mistakes) + " 题");
      const scene = put(pane, "section", null, "rank-scene");
      const prompt = q.challenger === "you" ? "你向对手发起比牌" : q.challenger === "other" ? "对手向你发起比牌" : "两人等额投入，摊牌";
      const heading = put(scene, "h3", prompt + "，谁收池？");
      heading.tabIndex = -1;
      if (q.board.length) {
        put(scene, "span", "公共牌", "rank-board");
        drawCards(scene, q.board, "公共牌");
      }
      const hands = put(scene, "div", null, "rank-hands");
      for (const [name, label, info] of [["you", "你", answer?.mine], ["other", "对手", answer?.theirs]]) {
        const side = put(hands, "div");
        put(side, "strong", label);
        drawCards(side, q[name], label + "的牌");
        if (info) put(side, "span", info.label);
      }
      const options = put(pane, "div", null, "rank-options");
      const outcomes = { you: "你赢", split: "平分", other: "对手赢" };
      for (const [key, text] of Object.entries(outcomes)) {
        const selected = answer?.pick === key;
        const correct = answer?.winner === key;
        const mark = correct ? "✓ " : selected ? "× " : "";
        const node = addButton(options, mark + text, key, () => lesson.choose(key));
        node.disabled = !!answer;
        if (answer) {
          node.dataset.verdict = correct ? "right" : selected ? "missed" : "idle";
          node.setAttribute("aria-label", text + (selected ? "，你的选择" : "") + (correct ? "，正确答案" : ""));
        }
      }
      let target = heading;
      if (answer) {
        const result = put(pane, "section", null, "rank-reason");
        const good = answer.pick === answer.winner;
        target = put(result, "h3", (good ? "答对了" : "再看一眼") + " · " + outcomes[answer.winner]);
        target.tabIndex = -1;
        put(result, "p", answer.note);
        if (q.board.length) {
          const best = put(result, "div", null, "rank-best");
          for (const [name, info] of [["你", answer.mine], ["对手", answer.theirs]]) {
            const group = put(best, "div");
            const label = name + (info.boardOnly ? " · 只用公共牌" : " · 最佳五张");
            put(group, "span", label);
            drawCards(group, info.best, label);
          }
        }
        const actions = put(pane, "div", null, "rank-footer");
        if (!q.last) addButton(actions, "下一题 →", "next", lesson.next).className = "primary";
        else {
          put(actions, "strong", q.mistakes ? "这轮答对 " + (q.count - q.mistakes) + " / " + q.count : "这轮全对！");
          addButton(actions, "再练全部", "all", () => lesson.again());
          if (q.mistakes) addButton(actions, "只练错题 · " + q.mistakes, "missed", () => lesson.again(true)).className = "primary";
        }
      }
      pane.scrollTop = 0;
      if (focus) {
        target.focus({ preventScroll: true });
        if (answer) {
          const bottom = pane.querySelector(".rank-footer").getBoundingClientRect().bottom;
          const frame = pane.getBoundingClientRect();
          const top = target.getBoundingClientRect().top;
          pane.scrollTop = Math.max(0, Math.min(top - frame.top - 10, bottom - frame.bottom + 16));
        }
      }
    }
    function show(quiz) {
      list.setAttribute("aria-pressed", String(!quiz));
      play.setAttribute("aria-pressed", String(quiz));
      if (quiz) drawQuiz(false);
      else drawList();
      pane.scrollTop = 0;
    }
    list.addEventListener("click", () => show(false));
    play.addEventListener("click", () => show(true));
    el("rank-close").addEventListener("click", () => dialog.close());
    return function open(id, name) {
      if (dialog.open || !Object.hasOwn(examples, id)) return;
      game = id;
      if (!lessons.has(id)) lessons.set(id, createLesson(id, guide));
      lesson = lessons.get(id);
      el("rank-title").textContent = name + " · 牌型课";
      show(false);
      dialog.showModal();
    };
  }

  const api = Object.freeze({ createLesson, mount });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldRankGuide = api;
})();
