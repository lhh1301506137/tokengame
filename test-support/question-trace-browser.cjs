"use strict";

// 复用双助手的真实网页、审批、限额和临时回环牌桌。只暂停合成模型的返回。
const path = require("node:path");
const { questions, pendingQuestion } = require("../src/shared/companion-presets.js");
const { hand, snapshot, fold } = require("./review-recovery-browser.cjs");
const { ask, until } = require("./companion-rejoin-browser.cjs");

function createTrace({ check, row, game, ids, pages, dir, report }) {
  const first = Promise.withResolvers(), late = Promise.withResolvers();
  const seen = new Map();
  const both = fn => Promise.all(pages.map(fn));
  const text = "我盯着这一手呢。";
  const cases = [["read", "banter", "read", "read"], ["read", "read"]];

  async function evaluate(i,c) {
    const n = c.room.hand_index, q = pendingQuestion(c), expected = cases[i][row.calls[i].length];
    const other = c.hand.seats.find(s => s.seat_id === ids[1-i]);
    check("第 "+n+" 手 "+(i?"B":"A")+" 仅收到本席的有效新问题 "+expected,
      c.room.room.game_id===game && c.seat_id===ids[i] && !!q && q.prompt.id===expected &&
      !seen.has(q.id) && other && !other.hole_cards?.length && !("question_progress" in c));
    seen.set(q.id, { turn:c.turn_id, n, seat:i });
    row.calls[i].push(n);
    if (n===1 && expected==="read") await first.promise;
    if (n===2) await late.promise;
    return { output: { kind:"public_speech", text } };
  }

  async function choose(p, index, hint, locked = false) {
    await p.click(".reaction-toggle");
    await p.locator(".question-option").nth(index).click();
    const blocked = await p.isDisabled(".reaction-send");
    check("选项 "+questions[index].label+" 提示有效，确认按钮"+(locked?"锁定":"可用"),
      (await p.textContent(".reaction-hint")).includes(hint) && blocked===locked);
    await p.click(locked ? ".reaction-cancel" : ".reaction-send");
  }

  function timing(tokens, askSequence, answerSequence) {
    const wait = tokens.find(row=>row.sequence===answerSequence).at - tokens.find(row=>row.sequence===askSequence).at;
    if (!Number.isSafeInteger(wait) || wait<0) throw new Error("bad table clock");
    return "提问后 " + (wait < 100 ? "不足 0.1 秒" : (wait/1000).toFixed(1)+" 秒");
  }
  async function verifyLinks(p, index, expected, capture, events) {
    await p.waitForFunction(count => document.querySelectorAll("#timeline .bubble-reference").length === count*2, expected.length);
    const notes = await p.locator("#timeline").evaluate(list => ({
      pairs:[...list.querySelectorAll('.bubble[data-speaker="SEAT_AI"]')].map(reply => {
        const q = [...list.children].find(row=>row._seq===reply._link);
        return [reply._seq, q?._seq, q?._link===reply._seq, reply.dataset.seatId===q?.dataset.seatId,
          reply.querySelector(".bubble-reference")?.textContent==="↳ "+q?.querySelector(".bubble-text")?.textContent,
          reply.querySelector(".bubble-hand")?.textContent===q?.querySelector(".bubble-hand")?.textContent];
      }),
      timing:[...list.querySelectorAll(".reply-time")].map(el=>[el.closest(".bubble")._seq,el.textContent]),
      overflow:list.scrollWidth>list.clientWidth+1 || document.documentElement.scrollWidth>innerWidth+1,
    }));
    row.pages_seen.push({page:index+1, ...notes});
    const times = expected.filter(([seq])=>events.find(e=>e.sequence===seq).payload.seat_id===ids[index])
      .map(([seq,q])=>[seq,timing(events,q,seq)]);
    check("页面 "+(index+1)+" 只显示自己的提问到公开间隔，与牌桌两个时间点一致",
      JSON.stringify(notes.timing)===JSON.stringify(times));
    check("页面 "+(index+1)+" 共 "+expected.length+" 对双向引用与权威同序，同手同席且无横向溢出",
      !notes.overflow && notes.pairs.length===expected.length && notes.pairs.every(([a,b,...checks],j)=>
        a===expected[j][0] && b===expected[j][1] && checks.every(Boolean)));
    const last = p.locator('#timeline .bubble[data-speaker="SEAT_AI"]').last();
    const [answer, question] = expected.at(-1);
    await last.locator(".bubble-reference").click();
    const focus = () => p.evaluate(()=>document.activeElement?._seq);
    check("页面 "+(index+1)+" 定位到最后一条回复的原问题",await focus()===question);
    await p.keyboard.press("Tab");
    await p.keyboard.press("Enter");
    check("页面 "+(index+1)+" 用键盘从原问题回到同一回复",await focus()===answer);
    if (capture) await p.locator("#timeline").screenshot({
      path:path.join(dir,game+"-pairs-"+(index+1)+".png"), animations:"disabled",
    });
  }

  async function play(ai, usage) {
    const [a,b] = pages;
    const speeches = () => ai.publicTimeline().filter(e => e.type==="AI_PUBLIC_SPEECH");
    const players = () => ai.publicTimeline().filter(e => e.type==="PLAYER_PUBLIC_SPEECH");
    const observed = () => speeches().map(e=>{
      const q = players().find(m=>m.sequence===e.payload.question_sequence);
      const expected = seen.get(q?.event_id);
      check("公开发言 "+e.sequence+" 绑定实际评估的问题，与发言正文无关",expected &&
        expected.n===e.payload.hand_index && expected.n!==2 && ids[expected.seat]===e.payload.seat_id &&
        expected.turn===e.payload.turn_id && q.payload.seat_id===e.payload.seat_id && e.payload.text===text);
      return [e.sequence,q.sequence];
    });
    for (let n=1; n<=3; n++) {
      row.phase="start-"+n;
      await both(p=>hand(p,n,"active"));
      const initial=await snapshot(a);
      if (n===1) {
        row.phase="two-active";
        await both(p=>ask(p,row));
        await until(()=>seen.size===2,12000);
        await both(p=>p.waitForSelector('.question-progress[data-phase="active"]'));
        check("同句并发，两页各自只显示自己的一条进度",
          (await both(p=>p.locator(".question-progress").count())).every(n=>n===1) && !speeches().length);
        row.phase="waiting";
        await choose(a,0,"暂不重复",true);
        await choose(a,1,"当前评估结束");
        await a.waitForSelector('.question-progress[data-phase="waiting"]');
        await choose(a,1,"暂不重复",true);
        await choose(a,3,"将替换等待中的「算代价」");
        await a.waitForSelector('.question-progress[data-phase="replaced"]');
        await b.waitForFunction(()=>document.querySelectorAll("#timeline .bubble").length===4);
        const phases = await a.locator(".question-progress").evaluateAll(nodes=>nodes.map(n=>n.dataset.phase));
        check("重复提问均未发送，原问题保持在途，两个追问只保留最后一个",phases.join()==="active,replaced,waiting" &&
          seen.size===2 && players().length===4 && await b.locator(".question-progress").count()===1);
        await a.locator("#timeline").screenshot({path:path.join(dir,game+"-waiting.png"),animations:"disabled"});
        row.phase="responses";
        first.resolve();
        await until(()=>speeches().length===3 && usage(0).published===2 && usage(1).published===1,12000);
        await b.setViewportSize({width:320,height:700});
        await b.click("#open-table-chat");
        const pairs=observed();
        await both((p,i)=>verifyLinks(p,i,pairs,true,ai.publicTimeline()));
        await b.setViewportSize({width:1440,height:960});
        check("问答定位和追问不改变当前行动人、筹码与截止时间",
          (await both(snapshot)).every(s=>s.actor===initial.actor && s.deadline===initial.deadline &&
            JSON.stringify(s.seats)===JSON.stringify(initial.seats)));
      } else if (n===2) {
        row.phase="carry";
        await ask(a,row);
        await until(()=>row.calls[0].length===3,12000);
        await a.waitForSelector('.question-progress[data-phase="active"]');
        check("第二手不再保留第一手等待提示，旧问答留存",await a.locator(".question-progress").count()===1 &&
          await a.locator(".bubble-reference").count()===6);
      } else {
        row.phase="late";
        check("第三手未显示上手在途进度",await a.locator(".question-progress").count()===0);
        late.resolve();
        await until(()=>usage(0).unknown===0,6000);
        check("上手迟到回复被丢弃，不关联任何新问题",usage(0).discarded===1 && speeches().length===3);
        row.phase="repeat";
        await both(p=>ask(p,row));
        await until(()=>speeches().length===5,12000);
        const pairs=observed();
        await both((p,i)=>verifyLinks(p,i,pairs,false,ai.publicTimeline()));
        check("只调用 6 次，无重试，无错席，无重复公开",seen.size===6 && players().length===7 &&
          row.calls[0].join()==="1,1,2,3" && row.calls[1].join()==="1,3" &&
          usage(0).published===3 && usage(1).published===2 && !report.errors.length);
        await both(p=>p.click("#sitout-toggle"));
      }
      row.phase="settle-"+n;
      await fold(pages[ids.indexOf(initial.actor)],n);
      await both(p=>hand(p,n,"complete"));
      const [x,y] = await both(snapshot);
      check("第 "+n+" 手两页结算与筹码一致",x.id===y.id && x.id===initial.id &&
        x.seats.reduce((sum,s)=>sum+s.chips,0)===400 && JSON.stringify(x.seats)===JSON.stringify(y.seats));
      row.hands.push(n);
    }
    row.phase="review";
    await both(async (p,i) => {
      if (i) await p.setViewportSize({width:320,height:720});
      if (!await p.isVisible("#open-review")) await p.click("#toggle-room-details");
      await p.click("#open-review");
      for (const n of [1,2,3]) {
        await p.selectOption("#review-choice",{label:"第 "+n+" 手"});
        const visible = ai.publicTimeline().filter(item=>item.payload.hand_index===n);
        const lines = await p.locator("#review-chat li").allTextContents();
        check("页面 "+(i+1)+" 回看第 "+n+" 手仅引用本手正确行号",lines.length===visible.length &&
          visible.every((event,j)=>{
            const ref = event.payload.question_sequence;
            if (!ref) return !lines[j].includes("回应第 ");
            const index = visible.findIndex(item=>item.sequence===ref);
            const prompt = questions.find(q=>q.text===visible[index]?.payload.text);
            return prompt && index<j && lines[j].includes("回应第 "+(index+1)+" 条「"+prompt.label+"」");
          }));
        const pairs = visible.filter(e=>e.payload.seat_id===ids[i] && e.payload.question_sequence)
          .sort((a,b)=>a.payload.question_sequence-b.payload.question_sequence);
        const filter = p.locator("#review-questions");
        const summary = await p.textContent("#review-timing");
        check("页面 "+(i+1)+" 第 "+n+" 手只统计可见的本席完整问答，切换手牌退出筛选",
          await filter.isVisible()===!!pairs.length && await filter.getAttribute("aria-pressed")==="false" &&
          await p.isHidden("#review-clock-note") && (pairs.length ? summary.includes("我的问答 "+pairs.length+" 组") : summary===""));
        if (!pairs.length) continue;
        await filter.click();
        const grouped = await p.locator("#review-chat li").allTextContents();
        check("页面 "+(i+1)+" 第 "+n+" 手问答相邻，角色与等待准确",
          await p.isVisible("#review-clock-note") && await filter.getAttribute("aria-pressed")==="true" &&
          grouped.length===pairs.length*2 && pairs.every((answer,j)=>{
            const ask = visible.find(e=>e.sequence===answer.payload.question_sequence);
            return grouped[j*2]==="你\n"+ask.payload.text && grouped[j*2+1].endsWith("\n"+answer.payload.text) &&
              grouped[j*2+1].startsWith("搭档 · "+timing(visible,ask.sequence,answer.sequence));
          }));
        if (n===1) {
          const section = p.locator("#review-timing");
          await section.evaluate(node=>node.scrollIntoView({block:"center"}));
          const fit = await p.evaluate(()=>["hand-review","review-timing","review-chat","review-questions"]
            .every(id=>{const node=document.getElementById(id); return node.scrollWidth<=node.clientWidth+1;}));
          check("本席问答筛选和时间说明无横向溢出，页面 "+(i+1),fit);
          await p.screenshot({path:path.join(dir,game+"-review-"+(i+1)+".png"),animations:"disabled"});
          await filter.click();
          check("返回完整顺序，内容和引用号复原，页面 "+(i+1), JSON.stringify(lines)===
            JSON.stringify(await p.locator("#review-chat li").allTextContents()));
          await filter.click();
        }
      }
      await p.click("#review-close");
      await p.waitForFunction(()=>document.getElementById("review-chat").childElementCount===0);
      check("关闭窗口清空问答计时且重置筛选，页面 "+(i+1), await p.textContent("#review-timing")==="" &&
        await p.locator("#review-questions").getAttribute("aria-pressed")==="false" && !await p.textContent("#review-speech-summary"));
      check("关闭复盘后聊天原文退出窗口，牌桌引用保留",await p.locator("#timeline .bubble-reference").count()===10);
    });
    row.phase="complete";
  }
  return { evaluate, play, release() { first.resolve(); late.resolve(); } };
}
module.exports = { createTrace };
