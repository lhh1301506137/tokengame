"use strict";
// A can follow play automatically. B deliberately opts for one call per
// hand. Both keep a final call late in hand 1 and across the hand boundary.
const path = require("node:path");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { desktopGamePrompt } = require("../src/host/desktop-table-prompt.cjs");
const { hand, snapshot, fold } = require("./review-recovery-browser.cjs");
const { until } = require("./companion-rejoin-browser.cjs");
const { syntheticGameSession } = require("./chat-guide-browser.cjs");

function createReserve({ check, row, pages, ids, dir, game }) {
  const each = f => Promise.all(pages.map(f));
  const sent = new Map(), seen = new Set();
  const answer = (i,n) => (i ? "松月" : "春山") + "的搭档收到第" + n + "手的提问。";
  const total = i => i ? 2 : 3;
  const policy = i => ({mode:"reserve", per_hand:i?1:2, per_session:total(i)});
  row.shots=[];
  async function shot(p,name,selector){
    const f=game+"-"+name+".png";
    await p.locator(selector).screenshot({path:path.join(dir,f)});
    row.shots.push(f);
  }
  async function setup(i,p){
    const input=p.locator("#ai-usage input");
    const plan=policy(i);
    const preview=p.locator("#ai-usage .usage-allocation");
    if(i){
      await p.emulateMedia({colorScheme:"dark"});
      await p.setViewportSize({width:344,height:740});
    } else {
      await p.selectOption("#ai-usage select","reserve");
      await input.last().fill("1");
      check("整场限制小于每手时，仅供提问",(await preview.textContent())==="仅供提问 1 次");
      await input.last().fill("7");
      await p.selectOption("#ai-usage select","on_request");
      check("只问本人时所有次数都留给提问",(await preview.textContent())==="仅供提问 3 次");
      await input.first().fill("13");
      check("超限时清除预览",!await preview.isVisible() &&
        (await p.locator("#ai-usage .usage-preview").innerText()).includes("整数"));
    }
    await p.selectOption("#ai-usage select",plan.mode);
    await input.first().fill(String(plan.per_hand));
    await input.last().fill(String(plan.per_session));
    check("设置预告第 "+(i+1)+" 席的自动调用上限", (await p.textContent("#ai-usage")).includes(
      i ? "当前上限只有 1 次" : "最多自动评估 1 次"));
    await p.getByRole("button",{name:"保存下次接入预算",exact:true}).click();
    check("助手能识别策略，未降级", !(await p.innerText("#ai-usage")).includes("不支持给提问"));
    check("图示区分共享和提问",(await p.locator("#ai-usage .usage-shared").count())===(i?0:1) &&
      (await p.locator("#ai-usage .usage-question").count())===1);
    check("实际控件不越出卡片",await p.locator("#ai-usage").evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=-1 && r.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1 &&
        Array.from(el.querySelectorAll("select,input,button,.usage-slots,.usage-allocation")).every(n=>{
          const b=n.getBoundingClientRect();
          return b.width>0 && b.left>=r.left-1 && b.right<=r.right+1;
        });
    }));
    await shot(p,i?"settings-phone":"settings","#ai-usage");
    if(i) await p.setViewportSize({width:1440,height:960});
  }
  function evaluate(i,c){
    const n=c.room.hand_index,q=pendingQuestion(c);
    const calls=row.calls[i];
    const own=c.hand.seats.find(s=>s.seat_id===ids[i]);
    const other=c.hand.seats.find(s=>s.seat_id===ids[1-i]);
    calls.push({hand:n,asked:!!q});
    check("本席视角，无对手底牌和预算设置",!!own&&!!other&&!other.hole_cards?.length &&
      c.seat_id===ids[i] && c.room.room.game_id===game && !("usage" in c) && calls.length<=total(i));
    if(!i){
      const message=desktopGamePrompt(c);
      check("桌面消息不含对话原文和预算设置",!!message && !message.includes(questions[0].text) &&
        !message.includes("这是一句闲聊") && !message.includes("per_session"));
    }
    if(!q){
      check("只有 A 在第一手自动跟进一次",!i && n===1 && calls.length===1);
      return {output:{kind:"silent"}};
    }
    check("本人原句只计一次",q.prompt===questions[0] && !seen.has(q.id) && !sent.has(c.turn_id)
      && calls.length===(i?n:n+1));
    seen.add(q.id);
    sent.set(c.turn_id,{seat:i,n});
    return {output:{kind:"public_speech",text:answer(i,n)}};
  }
  async function play(ai,usage) {
    const [a,b]=pages;
    const published=()=>ai.publicTimeline().filter(e=>e.type==="AI_PUBLIC_SPEECH");
    const reserved=i=>usage(i).calls===(i?0:1);
    const skip=()=>[usage(0).skipped_mode,usage(1).skipped_mode];
    async function verifySkipped(before,label) {
      await until(()=>skip().every((s,i)=>s>before[i]) || row.failed_check,6500);
      check(label,!row.failed_check && reserved(0) && reserved(1) && !published().length);
    }
    const meter=(p,text)=>p.waitForFunction(s=>document.getElementById("companion-remaining").textContent.includes(s),text);
    async function askOne(i,n) {
      const p=pages[i];
      row.phase="ask-"+n+"-"+i;
      await p.click(".reaction-toggle");
      await p.locator(".question-option").first().click();
      check("第 "+n+" 手提问前确认本手或整场最后一次",
        (await p.innerText(".reaction-hint")).includes((n===1?"本手":"整场")+"最后 1 次"));
      if(n===2&&!i)await shot(p,"ask",".reaction-picker");
      await p.click(".reaction-send");
      await until(()=>usage(i).published===n || row.failed_check,8500);
      const latest=published().at(-1);
      const match=sent.get(latest?.payload.turn_id);
      check("权威事件属于本席、本手、本次评估",!row.failed_check && match?.seat===i && match.n===n &&
        latest.payload.seat_id===ids[i] && latest.payload.hand_index===n && latest.payload.text===answer(i,n));
      await each(p=>p.waitForFunction(t=>document.getElementById("timeline").textContent.split(t).length===2,answer(i,n)));
      check("两页各出现一次同手回复",published().filter(s=>s.payload.text===answer(i,n)).length===1);
      row.pages_seen.push({seat:i,hand:n,pages:2});
    }
    for(const n of [1,2]){
      row.phase="start-"+n;
      await each(p=>hand(p,n,"active"));
      await each(p=>meter(p,"给提问"));
      let cur=await snapshot(a);
      if(n===1){
        check("第一手 A 自动跟进后沉默，B 只等提问",reserved(0)&&reserved(1)&&usage(0).silent===1);
        row.phase="chat";
        const before=skip();
        await b.fill("#say-text","这是一句闲聊");
        check("普通闲聊不动预留", (await b.textContent("#chat-guide")).includes("留给"));
        await b.click("#say-submit");
        await verifySkipped(before,"双方都收到闲聊事件且没有调用");
        row.phase="raise";
        const actor=pages[ids.indexOf(cur.actor)],count=skip();
        await actor.click(game==="holdem"?"#action-buttons [data-action=raise]":"#action-buttons [data-action=raise_stake]");
        if(game==="holdem"){await actor.fill("#raise-amount","8");await actor.click("#raise-submit");}
        await verifySkipped(count,"加注不占预留");
        await a.waitForFunction(id=>JSON.parse(window.render_game_to_text()).hand.actor_seat_id!==id,cur.actor);
        cur=await snapshot(a);
        await a.setViewportSize({width:320,height:568});
        await a.click("#open-table-chat");
        await a.click("#companion-meter summary");
        check("小屏展开用量仍可聊天和回桌",await a.evaluate(()=>{
          const box=document.querySelector(".timeline-area");
          return box.clientWidth>=box.scrollWidth-1 && ["say-text","return-to-action"].every(id=>{
            const node=document.getElementById(id),r=node.getBoundingClientRect();
            return r.width>0 && r.top>=0 && r.bottom<=innerHeight+1 &&
              node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
          });
        }));
        await shot(a,"phone",".timeline-area");
        await a.click("#companion-meter summary");
        await a.setViewportSize({width:1440,height:960});
      } else {
        check("换手后两席用量都只剩全场最后一次",usage(0).calls===2&&usage(1).calls===1&&
          usage(0).hand_calls===0&&usage(1).hand_calls===0);
      }
      const first=n===1?1:0,second=1-first;
      await askOne(first,n);
      await meter(pages[first],n===1?"本手预算已用完":"整场预算已用完");
      check("对手发出完全相同的问题不能动用本席最后一次",
        usage(second).calls===1 && (await pages[second].textContent("#companion-remaining")).includes("给提问"));
      await askOne(second,n);
      await each(p=>meter(p,n===1?"本手预算已用完":"整场预算已用完"));
      if(n===2)await each(p=>p.click("#sitout-toggle"));
      const after=await each(snapshot);
      check("两席回复不改变行动权和截止时间",after.every(v=>v.actor===cur.actor&&v.deadline===cur.deadline&&v.id===cur.id));
      await fold(pages[ids.indexOf(cur.actor)],n);
      await each(p=>hand(p,n,"complete"));
      const [x,y]=await each(snapshot);
      check("两页结算相同且筹码守恒",x.id===y.id&&cur.id===x.id&&x.seats.reduce((s,p)=>s+p.chips,0)===400&&
        JSON.stringify(x.seats)===JSON.stringify(y.seats));
      row.hands.push(n);
    }
    row.debits=[0,1].map(i=>({calls:usage(i).calls,public:usage(i).published,silent:usage(i).silent}));
    check("两手四次公开提问均有唯一回复，实际调用守住上限",published().length===4 && seen.size===4 &&
      row.debits.every((x,i)=>x.calls===total(i)&&x.public===2&&x.silent===(i?0:1)));
    row.phase="complete";
  }
  return {setup,evaluate,play,policy,sessions:syntheticGameSession};
}
module.exports={createReserve};
