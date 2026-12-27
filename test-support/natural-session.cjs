"use strict";

// Only used by the unpacked two-page rehearsal. Real browser actions and
// ordinary polling. The substitute can decide only from its actual prompt.
const { until } = require("./companion-rejoin-browser.cjs");
const { snapshot } = require("./review-recovery-browser.cjs");

const remarks = ["这桌筹码刚摆好，气势先到位了。", "翻牌了，先看看大家的表情。"];
const replies = ["开口就加到六，气势比筹码先到。", "翻牌一出，刚才的气势还剩几分？"];

function readContext(params) {
  const text = params.input[0].text;
  return JSON.parse(text.slice(text.indexOf("\n")+1)).model_context;
}
function decide(i, request) {
  const context = readContext(request);
  const chat = context.timeline.map(e=>e.payload.text);
  const raised = context.recent_table_events.some(e=>e.type==="player_action" && e.action==="raise" && e.to===6);
  const stage = context.hand.street;
  const speak = !i ? stage==="preflop" && raised && chat.includes(remarks[0])
    : stage==="flop" && context.hand.board.length===3 && chat.includes(replies[0]) && chat.includes(remarks[1]);
  return speak ? { kind: "public_speech", text: replies[i] } : { kind: "silent" };
}

async function playNatural({ pages, agents, initial, turns, events, row, report, check, move }) {
  const all = fn => Promise.all(pages.map(fn));
  const usage = () => agents.map(a=>a.active.runner.usage());
  row.phases = [];
  async function waitForCount(n, expected) {
    await until(()=>usage().every(s=>s.calls>=n && !s.unknown),10000);
    const seen = usage();
    const contexts = [0,1].map(i=>readContext(turns(i)[n].params));
    const received = contexts.map(c=>c.source_event.source_event_type);
    const spoken = events();
    row.phases.push({events:received, decisions:seen.map(s=>({calls:s.calls,silent:s.silent,published:s.published}))});
    check("第 "+n+" 轮 · 两席持续使用标准预算，静默照计且无多余发言", seen.every((s,i)=>
      s.policy.mode==="standard" && s.policy.per_hand===3 && s.policy.per_session===30 &&
      s.calls===n && s.published===Number(n>i+1) && s.silent===n-s.published) && spoken.length===n-1);
    check("第 "+n+" 轮 · 两席私有牌分开，实际公开上下文包含本轮事件",contexts.every((c,i)=>
      c.seat_id===initial[i].me && c.source_event.hand_index===1 && !c.source_event.question_event_id &&
      c.hand.seats.find(s=>s.seat_id===initial[i].me)?.hole_cards?.length===2 &&
      c.hand.seats.find(s=>s.seat_id===initial[1-i].me)?.hole_cards===null && expected(c)));
    if(n===1) return;
    const latest=spoken.at(-1);
    const index=n-2;
    check("第 "+n+" 轮 · 无定向提问，搭档按公开变化发言",latest.payload.seat_id===initial[index].me &&
      !latest.payload.question_sequence && latest.payload.text===replies[index]);
    await all(async p=>{
      await p.waitForFunction(([seq,text])=>[...document.querySelectorAll('#timeline .bubble[data-speaker="SEAT_AI"]')]
        .some(b=>b._seq===seq && b.querySelector(".bubble-text")?.textContent===text && b.getClientRects().length),
        [latest.sequence,replies[index]]);
    });
  }
  async function chat(i) {
    const p=pages[i];
    await p.fill("#say-text",remarks[i]);
    await p.click("#say-submit");
    await all(page=>page.waitForFunction(text=>[...document.querySelectorAll('#timeline .bubble[data-speaker="PLAYER"] .bubble-text')]
      .some(n=>n.textContent===text),remarks[i]));
  }
  report.phase="natural-opening";
  await waitForCount(1,c=>c.hand.street==="preflop" && c.hand.board.length===0 &&
    c.source_event.source_event_type==="SEAT_ACTION_WINDOW_OPENED");
  report.phase="natural-raise";
  await chat(0);
  await move("raise:6");
  await waitForCount(2,c=>c.hand.street==="preflop" && c.hand.current_bet===6 &&
    c.timeline.some(e=>e.payload.text===remarks[0]) && c.recent_table_events.some(e=>e.action==="raise"));
  report.phase="natural-flop";
  await move("call");
  const before = await all(snapshot);
  await chat(1);
  await waitForCount(3,c=>c.hand.street==="flop" && c.hand.board.length===3 &&
    c.source_event.source_event_type==="PLAYER_PUBLIC_SPEECH" && c.timeline.some(e=>e.payload.text===remarks[1]) &&
    c.timeline.some(e=>e.payload.text===replies[0]));
  const after=await all(snapshot);
  check("翻牌后双方聊天与助手回答不改变行动席和时限",before.every((s,i)=>s.actor===after[i].actor &&
    s.deadline===after[i].deadline && s.deadline>0));
  return before;
}

module.exports = { decide, playNatural };
