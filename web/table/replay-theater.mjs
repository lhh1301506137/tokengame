import { publicHand, renderDistribution } from "./hand-library.mjs";

// This pure function is also embedded verbatim in the network-free document.
// A frame is a view of public observations only. It never runs betting rules.
export function replayFrames(hand) {
  const poker = hand.game === "holdem";
  const seats = hand.seats.map(s => ({ seat: s.seat, stack: s.start, detail: "", out: false }));
  const get = n => seats.find(row => row.seat === n);
  const seat = n => "第 " + n + " 席";
  const fmt = n => n.toLocaleString("zh-CN");
  const streets = { flop: "翻牌", turn: "转牌", river: "河牌" };
  const verbs = { call: "跟注", bet: "下注", raise: poker ? "加注" : "加一档", raise_stake: "加一档",
    fold: "弃牌", check: "过牌", all_in: "全下", look: "看牌", compare: "比牌" };
  const frames = [];
  let stage = hand.omitted ? "记录起点" : poker ? "翻牌前" : "第 1 轮";
  let shown = 0, invested = 0;
  let reliable = !hand.omitted && !!hand.opening;
  function frame(label, event) {
    frames.push({ stage, label, actor: event?.seat, target: event?.target, invested,
      board: hand.board.slice(0, shown), seats: seats.map(s => ({ ...s })) });
  }
  function pay(row, paid) {
    if (row.stack < paid) reliable = false;
    row.stack -= paid;
    invested += paid;
  }
  if (reliable) {
    for (const post of hand.opening.posted) {
      const row = get(post.seat);
      pay(row, post.paid);
      row.detail = ({ ante: "底注", small_blind: "小盲", big_blind: "大盲" })[post.kind] + " " + fmt(post.paid);
    }
  }
  frame(hand.omitted ? "前 " + fmt(hand.omitted) + " 步未收录" :
    !reliable ? "开局 · 未收录起始投入" : poker ? "小盲与大盲已投入" : "各席底注已投入");
  for (const event of hand.actions) {
    if (event.street) {
      stage = poker ? streets[event.street] : "第 " + event.street.slice(6) + " 轮";
      const nextCount = ({ flop: 3, turn: 4, river: 5 })[event.street] ?? 0;
      if (nextCount < shown || nextCount > hand.board.length) reliable = false;
      shown = nextCount;
      for (const s of seats) if (!s.out && s.stack !== 0) s.detail = "";
      frame(stage);
      continue;
    }
    const row = get(event.seat);
    if (row.out || (["call","all_in","bet","raise","raise_stake","compare"].includes(event.action)
      ? event.paid === 0 : event.paid !== 0)) reliable = false;
    pay(row, event.paid);
    const cost = event.paid ? " " + fmt(event.paid) : "";
    row.detail = verbs[event.action] + cost;
    let text = seat(event.seat) + " · " + row.detail;
    if (event.action === "fold") row.out = true;
    if (event.action === "compare" && event.target) {
      const loser = get(event.eliminated);
      loser.out = true;
      loser.detail = "出局";
      text = event.seat + " 席比 " + event.target + " 席 · 投入" + cost + "，" + event.eliminated + " 席出局";
    }
    if (event.automatic) text += "（自动）";
    frame(text, event);
  }
  // A payout or refund may increase a stack. A further unrecorded deduction
  // means the action trail is incomplete, so suppress *all* interim amounts.
  if (hand.seats.some(s => get(s.seat).stack > s.end)) reliable = false;
  if (!reliable) {
    for (const f of frames) {
      f.invested = null;
      for (const s of f.seats) s.stack = null;
    }
  }
  const gains = hand.seats.filter(s => s.net > 0).map(s => s.seat + " 席 +" + fmt(s.net));
  frames.push({ stage: "结算", end: true, label: gains.length ? "净赢 · " + gains.join("　") : "各席筹码无变化",
    board: hand.board, invested: null, seats: hand.seats.map(s => ({ seat: s.seat, stack: s.end, net: s.net,
      detail: "净额 " + (s.net > 0 ? "+" : "") + fmt(s.net) })) });
  return frames;
}

// 只在本桌临时复盘使用。按实际发街事件核对牌面，不把整手公共牌提前到开局。
// 不向牌谱、独立回放或工作室添加聊天内容，结果帧也不参与两处时点的比较。
export function speechFrames(source, game) {
  const hand = publicHand(source, game);
  if (!hand?.opening || hand.omitted) return [];
  const poker = game === "holdem";
  const frames = replayFrames(hand);
  if (frames[0].invested === null) return [];
  const rows = [];
  let street = poker ? "preflop" : "round_1", dealt = 0;
  for (let i = 0; i <= hand.actions.length; i++) {
    const entry = hand.actions[i-1], frame = frames[i];
    if (entry?.street) {
      const expected = poker ? ["flop","turn","river"][dealt] : "round_" + (dealt + 2);
      const board = source.actions[i-1].board;
      if (entry.street !== expected || !Array.isArray(board) || board.length !== frame.board.length ||
          frame.board.some((card, n) => card !== board[n])) return [];
      street = entry.street;
      dealt++;
    }
    rows.push({ street, stage: frame.stage, cards: frame.board, actor: frame.actor,
      label: frame.label, invested: frame.invested });
  }
  return rows.at(-1).cards.length === hand.board.length ? rows : [];
}

// 从一次主动决策之前的公开帧生成工作室可用的最小描述。
// 不把这次选择、结算、座位标识或完整牌谱传给编辑器。这里不执行下一步。
export function decisionScenes(source, analyze = globalThis.TokenGoldCardInsight?.analyze) {
  const hand = publicHand(source, source?.game);
  if (!hand?.opening || hand.omitted || !hand.seats.some(s => s.seat === source.mine)) return [];
  const frames = replayFrames(hand);
  if (frames[0].invested === null) return [];
  const poker = hand.game === "holdem", mine = source.mine;
  const bets = new Map(hand.seats.map(s => [s.seat, 0]));
  const looked = new Set();
  const points = [];
  let stake = 1, street = 0;
  let unknownBlind = false;
  for (const post of hand.opening.posted) {
    if (poker) {
      bets.set(post.seat, post.paid);
      // 旧记录没有名义大盲。大盲恰好投尽时不能用实付推断完整下注额。
      if (post.kind === "big_blind") unknownBlind = post.paid === hand.seats.find(s => s.seat === post.seat).start;
    } else if (post.paid !== 1) return [];
  }
  for (const [i, event] of hand.actions.entries()) {
    const frame = frames[i];
    if (event.street) {
      street++;
      if (event.street !== (poker ? ["flop", "turn", "river"][street - 1] : "round_" + (street + 1))) return [];
      for (const seat of bets.keys()) bets.set(seat, 0);
      unknownBlind = false;
      continue;
    }
    const actor = frame.seats.find(s => s.seat === event.seat);
    if (!actor || actor.out || !actor.stack) return [];
    if (event.seat === mine && !event.automatic) {
      const seats = frame.seats.map(s => ({
        seat: s.seat, stack: s.stack, bet_on_street: bets.get(s.seat), looked: looked.has(s.seat),
        status: s.out ? "folded" : s.stack === 0 ? "all_in" : "active",
      }));
      const uncertain = unknownBlind && seats.some(s => s.seat !== mine && s.status === "active");
      const price = uncertain ? null : analyze?.({game: hand.game, acting_seat: mine, your_seat: mine, seats,
        stake, current_bet: Math.max(...bets.values())}, "price");
      const cards = frame.board.map(c => (c[0] === "T" ? "10" : c[0]) + ({s:"♠",h:"♥",d:"♦",c:"♣"})[c[1]]);
      const stage = poker ? frame.stage : frame.stage + (looked.has(mine) ? " · 已看牌" : " · 闷牌");
      // 牌谱只保存每次实付。还原加注目标时累加本街盲注、跟注及这次补入。
      const last = hand.actions[i-1];
      const before = poker && last?.action === "raise"
        ? "第 " + last.seat + " 席 · 加注到 " + bets.get(last.seat) + "（补 " + last.paid + "）" +
          (last.automatic ? "（自动）" : "") : frame.label;
      points.push({
        step: i + 1, stage, cards,
        caption: "已投入合计 " + frame.invested + " · 我还剩 " + actor.stack +
          (poker ? "" : " · 底价 " + stake) +
          (before === frame.stage ? "" : "\n此前 · " + before),
        price: price?.cannot_call ? "余筹不足以跟注" : !Number.isSafeInteger(price?.call_cost)
          ? "这一步缺少可靠的跟注金额" : !price.call_cost ? "无需补筹码"
          : "跟注需补 " + price.call_cost + (price.call_all_in ? "（全下）" : "") +
            (price.compare_cost ? " · 主动比牌需付 " + price.compare_cost : ""),
      });
    }
    if (poker) bets.set(event.seat, bets.get(event.seat) + event.paid);
    else if (event.action === "look") {
      if (looked.has(event.seat)) return [];
      looked.add(event.seat);
    } else if (event.action !== "fold") {
      if (event.action === "raise" || event.action === "raise_stake") stake *= 2;
      if (stake > 8 || (event.action === "compare" && !event.target)
        || event.paid !== stake * (looked.has(event.seat) ? 2 : 1) * (event.action === "compare" ? 2 : 1)) return [];
    }
  }
  return points;
}

const markup = `
<main>
 <header><strong>TokenGold</strong><span id="game"></span><small>公开回放</small></header>
 <div class="columns">
  <section aria-label="牌桌">
   <div class="table">
    <div class="felt"></div>
    <div id="chairs"></div>
    <div id="center">
     <div id="status"></div>
     <div id="board"></div>
    </div>
   </div>
   <div class="line"><b id="phase"></b><span aria-live="polite" id="current"></span></div>
   <div class="rail"><output id="counter"></output><input type="range" id="progress" aria-label="回放进度" min="0" step="1"></div>
   <div class="controls">
    <button id="prev" aria-label="上一步">‹</button>
    <button id="play">播放</button>
    <button id="next" aria-label="下一步">›</button>
    <button id="end">结算</button>
    <button id="speed" aria-label="播放速度">1×</button>
   </div>
  </section>
  <aside><h2>行动记录</h2><ol id="history"></ol>
   <section id="distribution" aria-label="底池分配" hidden></section>
  </aside>
 </div>
 <footer id="disclaimer"></footer>
</main>`;

function mountPlayer(hand, frames, showDistribution) {
  const el = id => document.getElementById(id);
  const node = (tag, name, value) => {
    const item = document.createElement(tag);
    item.className = name;
    if (value !== undefined) item.textContent = value;
    return item;
  };
  const poker = hand.game === "holdem";
  el("game").textContent = poker ? "德州扑克" : "炸金花";
  const total = frames.length - 1;
  const progress = el("progress"), play = el("play"), speed = el("speed");
  const rates = [1, 1.5, 2, 0.5];
  let index = 0, timer, rate = 0;
  progress.max = total;
  const disclaimer = hand.omitted ? "前 " + hand.omitted + " 步未收录，仅展示余下记录和结算。"
    : frames[0].invested === null ? "记录不完整，仅展示动作和结算。"
    : "投入含可能退回的筹码，结算显示各席净变化。";
  el("disclaimer").textContent = disclaimer + " 不含底牌、昵称和对话。";
  const places = hand.seats.length === 2 ? ["south","north"] :
    hand.seats.length === 3 ? ["south","west","east"] : ["south","west","north","east"];
  const chairs = hand.seats.map((s, i) => {
    const tile = node("div", "chair " + places[i]);
    const title = node("span", "name", "第 " + s.seat + " 席");
    if (s.seat === hand.opening?.dealer) title.append(node("b", "dealer", "庄"));
    const stack = node("b", "stack"), detail = node("span", "move");
    tile.append(title, stack, detail);
    el("chairs").append(tile);
    return { tile, stack, detail };
  });
  const suits = { s: "♠", d: "♦", h: "♥", c: "♣" };
  const cardNodes = [];
  if (poker) {
    for (let i=0; i<5; i++) {
      const slot = node("span", "slot", "◇");
      el("board").append(slot);
      cardNodes.push(slot);
    }
  } else {
    for (let i=0; i<3; i++) el("board").append(node("span", "back", "TG"));
    el("board").setAttribute("aria-label","炸金花没有公共牌");
  }
  const rows = frames.map((f, i) => {
    const li = node("li", "");
    const jump = node("button", "");
    jump.append(node("small", "", String(i).padStart(2,"0")), node("span", "", f.label));
    jump.onclick = () => seek(i);
    li.append(jump);
    el("history").append(li);
    return li;
  });
  function render() {
    const f = frames[index];
    el("current").textContent = f.label;
    el("phase").textContent = f.stage;
    el("status").textContent = f.invested !== null ? "投入  " + f.invested.toLocaleString("zh-CN") : f.stage;
    el("counter").textContent = index + " / " + total;
    progress.value = index;
    el("prev").disabled = index === 0;
    el("next").disabled = el("end").disabled = !!f.end;
    showDistribution(el("distribution"), f.end ? hand.distribution : null);
    play.textContent = timer !== undefined ? "暂停" : f.end ? "重播" : "播放";
    f.seats.forEach((s, i) => {
      const { tile, stack, detail } = chairs[i];
      tile.classList.toggle("actor", f.actor === s.seat);
      tile.classList.toggle("target", f.target === s.seat);
      tile.classList.toggle("out", !!s.out);
      tile.classList.toggle("up", s.net > 0);
      tile.classList.toggle("down", s.net < 0);
      stack.textContent = s.stack === null ? "—" : s.stack.toLocaleString("zh-CN");
      detail.textContent = s.detail || "　";
    });
    cardNodes.forEach((slot, i) => {
      const code = f.board[i] || "";
      if ((slot.dataset.card ?? "") === code) return;
      slot.dataset.card = code;
      slot.className = code ? "card" + ("hd".includes(code[1]) ? " red" : "") : "slot";
      if (!code) slot.textContent = "◇";
      else slot.replaceChildren(node("b", "", code[0] === "T" ? "10" : code[0]), node("span","",suits[code[1]]));
    });
    rows.forEach((row, i) => {
      row.hidden = i > index;
      row.firstElementChild.setAttribute("aria-current", String(i === index));
    });
    const history = el("history");
    history.scrollTop = history.scrollHeight;
  }
  function pause() {
    clearTimeout(timer);
    timer = undefined;
    play.textContent = index === total ? "重播" : "播放";
  }
  function seek(i) {
    pause();
    index = Math.max(0, Math.min(total, i));
    render();
  }
  function schedule() {
    timer = setTimeout(() => {
      if (++index >= total) pause();
      else schedule();
      render();
    }, 1500 / rates[rate]);
  }
  play.onclick = () => {
    if (timer !== undefined) return pause();
    if (index === total) index = 0;
    schedule();
    render();
  };
  el("prev").onclick = () => seek(index-1);
  el("next").onclick = () => seek(index+1);
  el("end").onclick = () => seek(total);
  progress.oninput = () => seek(Number(progress.value));
  speed.onclick = () => {
    rate = (rate+1) % rates.length;
    speed.textContent = rates[rate] + "×";
    if (timer !== undefined) { clearTimeout(timer); schedule(); }
  };
  document.addEventListener("keydown", e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target === progress) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      seek(index + (e.key === "ArrowLeft" ? -1 : 1));
    } else if (e.code === "Space" && e.target.tagName !== "BUTTON") {
      e.preventDefault();
      play.click();
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
  window.addEventListener("pagehide", pause);
  render();
}

const css = `
*{box-sizing:border-box}
html{color-scheme:dark;min-width:0;background:#141a18;color:#ffefcf;font:15px/1.5 system-ui,"Microsoft Yahei",sans-serif;font-variant-numeric:tabular-nums}
body,h2,ol{margin:0;padding:0}
button,input{cursor:pointer;color:inherit;font:inherit;min-width:0;accent-color:#edc37e}
button{background:#262e2a;border:1px solid #485047;border-radius:10px;min-height:40px;padding:6px 10px}
button:disabled{opacity:.36;cursor:default}
button:hover:enabled,button:focus-visible{border-color:#f3c879;filter:brightness(1.12)}
:focus-visible{outline:2px solid #ffe39d;outline-offset:2px}
main{max-width:1130px;margin:auto;padding:clamp(10px,2.6vw,28px)}
header,.line,.rail,.controls{display:flex;align-items:center;gap:12px}
header{margin-bottom:18px}
header strong{font:700 26px Georgia,serif;color:#f3c57f;letter-spacing:-1px}
header span{padding-left:14px;border-left:1px solid #776345;font-weight:650}
header small{color:#adc5b9;margin-left:auto}
.columns{display:grid;gap:24px;grid-template-columns:minmax(0,1fr) minmax(200px,26%)}
section{min-width:0}
.table{position:relative;isolation:isolate;height:clamp(295px,45vh,460px);container-type:inline-size;}
.felt{position:absolute;inset:24px 3.4%;z-index:-1;border:8px solid #4e3a2a;border-radius:220px;
box-shadow:0 0 0 1px #926c3f,inset 0 0 0 2px #ae8756,inset 0 0 44px #041d18,0 9px 18px #06090780;
background:repeating-linear-gradient(42deg,#fff1,#fff0 1px,transparent 4px),radial-gradient(ellipse at 50% 45%,#205f50,#103f36 64%,#0c2b25)}
.felt::before{content:"";position:absolute;inset:12px;border:1px dashed #b6c09c56;border-radius:inherit}
.chair{width:min(20%,144px);background:linear-gradient(140deg,#26352f,#14201c);border:1px solid #7b8272;box-shadow:0 4px 14px #041b1890;
border-radius:14px;position:absolute;text-align:center;padding:6px 3px;transition:box-shadow .2s,border-color .2s}
.north,.south{left:50%;transform:translateX(-50%)}
.north{top:0}.south{bottom:0}
.west,.east{top:50%;transform:translateY(-50%)}
.west{left:0}.east{right:0}
.name{font-size:14px;color:#cfd9d4;white-space:nowrap}
.dealer{color:#291c0a;background:#f3ce85;border-radius:50%;font-size:11px;padding:2px 4px;margin-left:4px}
.stack{display:block;color:#ffedbe;font-size:clamp(15px,3.3cqw,21px);line-height:1.25;overflow-wrap:anywhere}
.move{display:block;font-size:13px;color:#c2d5cc;overflow-wrap:anywhere}
.out{opacity:.65}
.actor,.target,.up{opacity:1;border-color:#f6cc87;box-shadow:0 0 0 2px #e2ae65,0 0 22px #d1a44355}
.target{box-shadow:0 0 0 2px #add8d1}
.actor .move{color:#ffdc92}.up .move{color:#91e5b4}.down .move{color:#ffae99}
#center{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);display:grid;justify-items:center;gap:11px;width:55%}
#status{border-radius:99px;border:1px solid #cba97188;color:#ffe0a4;background:#092b24;white-space:pre-wrap;font-size:14px;padding:2px 13px;font-weight:700}
#board{display:flex;justify-content:center;gap:1cqw}
#board:has(.back){padding:1cqw 2cqw}
#board>span{display:flex;width:min(9.4cqw,58px);aspect-ratio: .74;align-items:center;justify-content:center;border-radius:8%;font:700 min(3.9cqw,24px)/1.05 Georgia,serif}
.slot{color:#c0ebcf50;border:1px dashed #a5c9ae60;background:#062d261a}
.card{flex-direction:column;color:#141819;background:#fffaf0;box-shadow:0 3px 5px #04191266}
.card.red{color:#b21832}
.card span{font-size:1.15em}
.back{background:repeating-linear-gradient(45deg,#643934,#69352d 2px,#935340 3px);outline:1px solid #dbbf82;outline-offset:-4px;border:1px solid #ffeac1;color:#ffedcc}
#board .back{font-size:min(2.8cqw,16px);transform:rotate(-9deg)}
#board .back:nth-child(2){transform:translateY(-4%);z-index:1;margin-inline:-2.6cqw}
#board .back:nth-child(3){transform:rotate(9deg)}
.line{margin-top:18px;background:#22322c;border-radius:10px;padding:11px 14px;min-height:52px}
#phase{color:#9bd7bd;font-size:13px;flex-shrink:0}
#current{font-weight:650}
.rail{padding:10px 0}
output{font:13px ui-monospace,monospace;color:#cbd6cc}
input{flex:1;height:22px}
.controls{gap:7px}
.controls button{font-weight:600;flex:1;padding:4px}
#prev,#next{font-size:22px}
#play{background:#f3c57f;color:#231914;flex:2}
aside{align-self:start;min-width:0;background:#1b221f;border:1px solid #34453c;border-radius:16px;overflow:hidden}
h2{font-size:15px;padding:12px 16px;border-bottom:1px solid #38493f}
ol{list-style:none;padding:6px;overflow-y:auto;max-height:clamp(270px,56vh,535px)}
li button{display:flex;align-items:center;gap:10px;background:transparent;width:100%;text-align:left;font-size:13px;border-color:transparent;overflow-wrap:anywhere;color:#c0cdc6}
li small{font-family:ui-monospace,monospace;color:#c5a66a}
li button[aria-current=true]{background:#32453b;color:#fff0c9}
footer{color:#a9bcb2;font-size:12px;margin-top:14px}
#distribution{font-size:14px;line-height:1.55;margin:12px 0 2px;overflow-wrap:anywhere}
#distribution strong{display:block;padding:0 10px 3px;color:#ffe0a2}
#distribution div{padding:7px 10px;background:#24392f;margin-top:4px;border-left:2px solid #748c77}
#distribution div:first-of-type{border-color:#ecc06e}
#distribution b{margin-right:12px;color:#ffeaca}
#distribution small{display:block;color:#b5cabe}
@media(min-width:780px) and (min-height:790px){main{padding-top:5vh}}
@media(max-width:779px){
 .columns{grid-template-columns:100%;gap:14px} ol{max-height:154px}
 .table{height:clamp(288px,47vh,382px)}
 header{margin-bottom:12px;gap:8px}header strong{font-size:21px}header span{font-size:14px;padding-left:10px}
 .line{margin-top:12px;padding:9px;min-height:48px;font-size:14px}
}
@container(max-width:490px){
 .chair{width:22%;padding:6px 1px;border-radius:9px}
 .north,.south{width:34%}
 .name{font-size:12px}.dealer{font-size:10px;padding:1px 3px;margin-left:1px}
 .move{font-size:11px}.stack{font-size:14px}
 #center{width:52%;gap:8px}#status{font-size:12px;padding:2px 8px}
 .felt{inset:20px 3%;border-width:5px;border-radius:34%}
}
@media(prefers-reduced-motion:no-preference){
 .card{animation:deal .22s ease-out}.actor .move{animation:deal .18s ease-out}
 @keyframes deal{from{opacity:.35;translate:0 -5px} to{opacity:1;translate:0}}
}`;

// The content is generated from trusted constants and re-projected data only.
// No imported JavaScript, remote images, storage, cookies or table messages.
export async function replayDocument(source, game) {
  const hand = publicHand(source, game);
  if (!hand) throw new Error("invalid public hand");
  const json = JSON.stringify(hand).replaceAll("<","\\u003c");
  // An embedded srcdoc also inherits the table's CSP. Keep both executable
  // blocks byte-stable across hands, OS line endings and the standalone export.
  const script = ("'use strict';\nconst hand=JSON.parse(document.getElementById('replay-data').textContent);\n(" + mountPlayer.toString() +
    ")(hand,(" + replayFrames.toString() + ")(hand)," + renderDistribution.toString() + ");").replace(/\r\n?/g,"\n");
  const style = css.replace(/\r\n?/g,"\n");
  const digest = async bytes => btoa(String.fromCharCode(...new Uint8Array(
    await crypto.subtle.digest("SHA-256",new TextEncoder().encode(bytes)))));
  const policy = "default-src 'none'; script-src 'sha256-" + await digest(script) +
    "'; style-src 'sha256-" + await digest(style) + "'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'";
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">' +
    '<title>TokenGold · 牌桌回放</title><link rel="icon" href="data:,"><style>' + style +
    '</style></head><body>' + markup + '<script id="replay-data" type="application/json">' + json +
    '</script><script>' + script + '</script></body></html>';
}

export function createTheater(doc) {
  const dlg = doc.createElement("dialog");
  dlg.id = "public-replay";
  dlg.setAttribute("aria-label", "牌桌回放");
  const header = doc.createElement("header");
  const caption = doc.createElement("span");
  const save = doc.createElement("button");
  const leave = doc.createElement("button");
  save.id = "replay-save";
  save.type = leave.type = "button";
  save.textContent = "保存匿名回放";
  leave.textContent = "关闭";
  leave.id = "replay-close";
  leave.autofocus = true;
  header.append(caption, save, leave);
  const body = doc.createElement("div");
  body.className = "replay-screen";
  dlg.append(header, body);
  doc.body.append(dlg);
  let current;

  function reset() {
    current = null;
    save.disabled = true;
    caption.textContent = "";
    body.replaceChildren();
  }
  function close(origin) {
    if (!current || (origin && current.origin !== origin)) return;
    reset();
    if (dlg.open) dlg.close();
  }
  dlg.addEventListener("close", () => { if (!dlg.open) reset(); });
  dlg.addEventListener("cancel", reset);
  leave.onclick = () => close();
  doc.defaultView.addEventListener("pagehide", () => close());
  save.onclick = () => {
    if (!dlg.open || !current?.html) return;
    const anchor = doc.createElement("a");
    const blob = new Blob([current.html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = "TokenGold-" + current.game + "-replay.html";
    try { anchor.click(); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
  };
  async function open(hand, game, origin) {
    const ticket = { game, origin };
    if (dlg.open) return;
    current = ticket;
    save.disabled = true;
    caption.textContent = origin === "table" ? "牌局仍在继续，轮到你会自动回桌。" : "本手公开动作与筹码变化，可保存为独立文件。";
    body.textContent = "正在整理本手记录…";
    dlg.showModal();
    try {
      const html = await replayDocument(hand, game);
      if (!dlg.open || current !== ticket) return;
      const frame = doc.createElement("iframe");
      frame.title = "匿名牌局播放器";
      frame.setAttribute("sandbox","allow-scripts");
      frame.referrerPolicy = "no-referrer";
      frame.srcdoc = html;
      body.replaceChildren(frame);
      ticket.html = html;
      save.disabled = false;
    } catch {
      if (dlg.open && current === ticket) body.textContent = "无法生成回放。请关闭此窗口，从原记录查看公开动作。";
    }
  }
  reset();
  return { open, close, decisionScenes, speechFrames };
}
