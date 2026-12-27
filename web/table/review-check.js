// 同桌核对单是可读的数字清单。仅在复盘窗口中粘贴和核对，不向牌桌发送。
(() => {
  "use strict";
  const games = new Map([["holdem","德州扑克"],["zhajinhua","炸金花"]]);
  const title = id => "TokenGold 同桌核对 v1 · " + games.get(id);
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const positive = n => valid(n) && n > 0;
  const sizeLimit = 4096, handLimit = 12;

  function balanced(seats) {
    if (seats.length < 2 || seats.length > 4) return false;
    let previous = 0, startTotal = 0, endTotal = 0;
    for (const {seat, start, end} of seats) {
      if (!positive(seat) || seat <= previous || seat > 4 || !valid(start) || !valid(end)) return false;
      previous = seat;
      startTotal += start;
      endTotal += end;
    }
    return positive(startTotal) && startTotal === endTotal;
  }

  function report(history, view) {
    const game = view?.room?.game_id;
    if (!games.has(game) || !Array.isArray(view.messages)) return null;
    const recent = Array.from(history).sort((a,b) => a.hand_index - b.hand_index).slice(-handLimit);
    const hands = [];
    for (const hand of recent) {
      const index = hand.hand_index;
      if (!positive(index) || hands.at(-1)?.index === index || !Array.isArray(hand.seats)) return null;
      const roster = new Map(), seats = [];
      for (const s of hand.seats) {
        if (!s || typeof s.seat_id !== "string" || !s.seat_id || roster.has(s.seat_id) ||
            !valid(s.start) || !valid(s.end) || s.net !== s.end - s.start) return null;
        roster.set(s.seat_id, s.seat);
        seats.push({seat: s.seat, start: s.start, end: s.end});
      }
      seats.sort((a,b) => a.seat - b.seat);
      if (!balanced(seats)) return null;
      const seq = new Map();
      let known = true;
      for (const m of view.messages) {
        if (m?.hand_index !== index || m.channel !== "TABLE_PUBLIC" ||
            m.speaker_type !== "SEAT_AI" || m.hidden !== false) continue;
        const seat = roster.get(m.seat_id);
        if (!seat || !positive(m.sequence) || (seq.has(m.sequence) && seq.get(m.sequence) !== seat)) {
          known = false;
          break;
        }
        seq.set(m.sequence, seat);
      }
      const order = known && seq.size <= 64 ? [...seq].sort((a,b) => a[0]-b[0]).map(pair => pair[1]) : null;
      hands.push({index, seats, order});
    }
    return hands.length ? {game, hands} : null;
  }

  const chips = seats => seats.map(s => s.seat+"席 "+s.start+"→"+s.end).join("，");
  const speech = order => order === null ? "待确认" : order.join(" ") || "无";
  function encode(data) {
    if (!data) return "";
    return [title(data.game), ...data.hands.map(h =>
      "第"+h.index+"手 | "+chips(h.seats)+" | AI "+speech(h.order))].join("\n");
  }

  function parse(raw) {
    if (typeof raw !== "string" || raw.length > sizeLimit) return null;
    const text = raw.replace(/\r\n/g,"\n").trim();
    const [heading, ...rows] = text.split("\n");
    const game = [...games.keys()].find(g => title(g) === heading);
    if (!game || !rows.length || rows.length > handLimit) return null;
    const hands = [];
    for (const row of rows) {
      const match = /^第([0-9]+)手 \| (.+) \| AI (无|待确认|[1-4](?: [1-4]){0,63})$/.exec(row);
      if (!match) return null;
      const index = Number(match[1]);
      if (!positive(index) || index <= (hands.at(-1)?.index ?? 0)) return null;
      const seats = [];
      for (const token of match[2].split("，")) {
        const values = /^([1-4])席 ([0-9]+)→([0-9]+)$/.exec(token);
        if (!values) return null;
        seats.push({seat: Number(values[1]), start: Number(values[2]), end: Number(values[3])});
      }
      if (!balanced(seats)) return null;
      const order = match[3] === "待确认" ? null : match[3] === "无" ? [] : match[3].split(" ").map(Number);
      if (order?.some(n => !seats.some(s => s.seat === n))) return null;
      hands.push({index, seats, order});
    }
    const data = {game, hands};
    return encode(data) === text ? data : null;
  }

  function compare(local, other) {
    if (!local || !other) return {error: "请粘贴完整核对单，包含标题、每手结算和 AI 席号。"};
    if (local.game !== other.game) return {error: "游戏不同。请核对双方是否在同一张牌桌。"};
    const byHand = d => new Map(d.hands.map(h => [h.index,h]));
    const left = byHand(local), right = byHand(other);
    const rows = [];
    let common = 0, differences = 0, complete = 0;
    for (const index of [...new Set([...left.keys(),...right.keys()])].sort((a,b)=>a-b)) {
      const a = left.get(index), b = right.get(index);
      if (!a || !b) {
        rows.push({index, state: "missing", result: a ? "仅本页有" : "仅好友有", ai: "无法核对"});
        continue;
      }
      common++;
      const equal = chips(a.seats) === chips(b.seats);
      const unknown = a.order === null || b.order === null;
      const same = !unknown && speech(a.order) === speech(b.order);
      const all = equal && same && new Set(a.order).size === a.seats.length;
      const state = !equal || (!same && !unknown) ? "difference" : all ? "complete" : "partial";
      if (state === "difference") differences++;
      if (all) complete++;
      rows.push({index, state, result: equal ? "结算相同" : "结算不同",
        ai: unknown ? "顺序待确认" : !same ? "顺序不同" : !a.order.length ? "双方均未见" :
          all ? "全席可见，顺序相同" : "顺序相同，未确认全席"});
    }
    return {rows, common, differences, complete};
  }

  function mount(el) {
    const box = el("review-check");
    if (!box) return null;
    const own = el("check-local"), peer = el("check-peer"), copy = el("check-copy");
    const note = el("check-status"), results = el("check-rows"), table = el("check-results");
    let local = null, version = 0;
    function clear(message = "") {
      note.textContent = message;
      results.replaceChildren();
      table.hidden = true;
    }
    function reset() {
      version++;
      local = null;
      box.open = false;
      box.hidden = true;
      own.value = peer.value = "";
      copy.textContent = "复制本页核对单";
      clear();
    }
    function render(history, view) {
      const data = report(history, view);
      if (!data) { reset(); return; }
      const value = encode(data);
      if (local && own.value === value) return;
      version++;
      clear(local && peer.value ? "本页记录有更新，请重新核对。" : "");
      local = data;
      box.hidden = false;
      own.value = value;
      copy.textContent = "复制本页核对单";
    }
    copy.addEventListener("click", async () => {
      if (!local || !box.open) return;
      const ticket = ++version;
      try {
        await navigator.clipboard.writeText(encode(local));
        if (ticket === version) copy.textContent = "已复制核对单";
      } catch {
        if (ticket !== version || !box.open) return;
        own.focus();
        own.select();
        copy.textContent = "已选中，请手动复制";
      }
    });
    peer.addEventListener("input", () => clear());
    el("check-clear").addEventListener("click", () => {
      peer.value = "";
      clear();
      peer.focus();
    });
    el("check-compare").addEventListener("click", () => {
      if (!local || !box.open) return;
      const comparison = compare(local, parse(peer.value));
      if (comparison.error) {
        peer.value = "";
        clear(comparison.error);
        return;
      }
      const {rows, common, differences, complete} = comparison;
      clear(common ? "共同 "+common+" 手 · 记录不同 "+differences+" 手 · 结算相同且全席 AI 顺序相同 "+complete+" 手" :
        "没有相同手号，请核对房间和手号。");
      for (const row of rows) {
        const line = document.createElement("tr");
        line.dataset.state = row.state;
        for (const cell of ["第"+row.index+"手",row.result,row.ai]) {
          const td = document.createElement("td");
          td.textContent = cell;
          line.append(td);
        }
        results.append(line);
      }
      table.hidden = false;
    });
    return {render, reset};
  }

  const api = Object.freeze({report, encode, parse, compare, mount});
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldReviewCheck = api;
})();
