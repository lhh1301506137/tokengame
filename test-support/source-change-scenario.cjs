"use strict";

// 由 friend-session-browser.cjs <新输出目录> --source-change 进入。
// A 的协议替身在回复前通知来源变化。页面、助手、牌桌、钱包均沿用好友包的正常入口。
const {hand,snapshot}=require("./review-recovery-browser.cjs");
const {ask,until}=require("./companion-rejoin-browser.cjs");
const failure="app_server_sources_changed";

async function playSourceChange({pages,agents,states,beta,targets,turns,answer,events,check,report,play}) {
  const all=fn=>Promise.all(pages.map(fn));
  const row={hand:1,actions:[]};
  report.hands.push(row);
  report.phase="source-deal";
  await all(p=>hand(p,1,"active"));
  const initial=await all(snapshot), owner=agents[0].active.grant, peer=agents[1].active;
  check("两席用不同会话进入同一手，私测未触发来源变更",initial[0].id===initial[1].id &&
    initial[0].me!==initial[1].me && targets[0]!==targets[1] && !!peer &&
    states.every(s=>s.paid===1 && !s.sourceChanges));

  report.phase="source-stop";
  await ask(pages[0],report);
  await until(()=>agents[0].seatFailure(owner)===failure);
  const diagnostics=states[0].sourceDiagnostics();
  check("解压包客户端在收到终态后因一次技能通知拒绝该回复",diagnostics?.phase==="terminal" &&
    diagnostics.terminal_received && diagnostics.skill_notifications===1);
  report.source_change={phase:diagnostics.phase,skill_notifications:diagnostics.skill_notifications,
    terminal_received:diagnostics.terminal_received};
  await pages[0].waitForFunction(()=>{
    const note=document.getElementById("companion-recheck-note");
    return note?.checkVisibility() && note.textContent.includes("来源") && note.textContent.includes("手动")
      && !JSON.parse(window.render_game_to_text()).agent_connection.driver_ready;
  });
  const note=await pages[0].innerText("#companion-recheck-note");
  check("A 收到一次来源变化，助手停用并提示手动打牌，未公开回复",
    states[0].sourceChanges===1 && !agents[0].active && !events().length && await pages[0].isVisible("#companion-recheck"));

  // 在 A 的停用提示出现后再问 B，避免把故障前已完成的回复当作故障后的可用性。
  report.phase="source-peer";
  await ask(pages[1],report);
  await until(()=>events().length>0);
  const published=events()[0];
  check("A 停用后仅 B 在本手公开了预期原文",events().length===1 && published.payload.hand_index===1 &&
    published.payload.seat_id===initial[1].me && published.payload.text===answer(1));
  row.visible_ms=await all(async (p,i)=>{
    await p.waitForFunction(([seq,seat,text])=>{
      const bubbles=document.querySelectorAll('#timeline .bubble[data-speaker="SEAT_AI"]');
      return window.visibleSpeech.has(seq) && bubbles.length===1 && bubbles[0].dataset.seatId===seat &&
        bubbles[0].querySelector(".bubble-text")?.textContent===text;
    },[published.sequence,initial[1].me,answer(1)]);
    const after=await snapshot(p);
    check((i?"B":"A")+" 页仅看见 B 的回复，行动权与截止时间不变",
      !(await p.textContent("#timeline")).includes(answer(0)) && after.id===initial[i].id &&
      after.actor===initial[i].actor && after.deadline===initial[i].deadline && after.status==="active");
    return (await p.evaluate(seq=>window.visibleSpeech.get(seq),published.sequence))-published.at;
  });
  check("B 助手仍在原会话，未收到 A 的私有原因",agents[1].active===peer && !peer.grant.seatFailure &&
    !states[1].sourceChanges && await pages[1].isHidden("#companion-recheck") &&
    await pages[1].evaluate(([message,reason])=>{
      const view=window.render_game_to_text();
      return JSON.parse(view).agent_connection.driver_ready && [message,reason].every(s=>
        !document.body.innerText.includes(s) && !view.includes(s));
    },[note,failure]) && !JSON.stringify(turns(1)).includes(failure));

  report.phase="source-manual";
  await pages[0].click("#sitout-toggle");
  await pages[0].waitForFunction(()=>document.getElementById("sitout-toggle").textContent.includes("已排定"));
  await play(initial[0],row);
  await all(p=>hand(p,1,"complete"));
  const settled=await all(snapshot), review=beta.surface.orchestrator.projection().last_review;
  const seats=initial.map(v=>review.seats.find(s=>s.seat_id===v.me));
  const actions=review.actions.filter(a=>a.action);
  check("两席手动跟注和过牌到摊牌，权威记录没有自动代打",review.hand_index===1 &&
    row.actions.length===8 && actions.length===row.actions.length && actions.every((a,i)=>a.action===row.actions[i]) &&
    review.actions.every(a=>!a.automatic));
  check("两页结算与权威筹码一致，桌上总额守恒",seats.every(s=>s.start===200 && s.net===s.end-s.start) &&
    settled.every(s=>s.id===initial[0].id && s.seats.reduce((n,v)=>n+v.chips,0)===400 &&
      seats.every(v=>s.seats.find(t=>t.id===v.seat_id)?.chips===v.end)));
  row.end=seats.map(s=>s.end);

  report.phase="source-audit";
  const log=beta.surface.orchestrator.ai.events;
  report.evaluations=initial.map(({me},i)=>{
    const mine=log.filter(e=>e.payload.seat_id===me);
    const starts=mine.filter(e=>e.type==="SEAT_AI_EVALUATION_STARTED");
    const outcomes=mine.filter(e=>e.type==="SEAT_AI_SILENT" || e.type==="AI_PUBLIC_SPEECH");
    const [start]=starts, [end]=outcomes;
    check((i?"B 仅公开一次":"A 仅静默释放一次")+"，同手回合有唯一终态",starts.length===1 && outcomes.length===1 &&
      start.payload.hand_index===1 && end.payload.hand_index===1 && start.payload.turn_id===end.payload.turn_id &&
      start.sequence<end.sequence && end.type===(i?"AI_PUBLIC_SPEECH":"SEAT_AI_SILENT"));
    return {starts:starts.length,resolved:outcomes.length,silent:Number(end.type==="SEAT_AI_SILENT"),paired:true,
      start_sequence:start.sequence,end_sequence:end.sequence};
  });
  report.calls=states.map(s=>s.paid);
  check("A 静默后 B 才开始评估，未泄露故障原因或 A 的原话",
    report.evaluations[0].end_sequence<report.evaluations[1].start_sequence && events().length===1 &&
    [note,failure,answer(0)].every(s=>!JSON.stringify(beta.surface.orchestrator.ai.publicTimeline()).includes(s)));
  check("每席原会话仅一次私测、一次牌局请求，未重发或替换会话",states.every((s,i)=>{
    const requests=turns(i).map(t=>t.params);
    return s.paid===2 && report.tests[i]===1 && requests.length===2 && !requests[0].outputSchema &&
      !!requests[1].outputSchema && requests.every(p=>p.threadId===targets[i] && p.model===s.settings.model);
  }) && !agents[0].active && agents[1].active===peer && states[0].sourceChanges===1);
}

async function checkWallet(page,i,report,check) {
  await page.click("#nav-profile");
  await page.waitForFunction(()=>document.getElementById("player-chips").textContent==="未入座" &&
    document.getElementById("player-hands").textContent==="1");
  const read=async id=>Number((await page.innerText("#"+id)).replace(/[,，\s]/g,""));
  const balance=await read("player-balance");
  check((i?"B":"A")+" 离桌后钱包退回本席余筹，仅结算一次",
    balance===800+report.hands[0].end[i] && balance===await read("player-total"));
  (report.balances??=[])[i]=balance;
}

module.exports={playSourceChange,checkWallet};
