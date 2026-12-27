"use strict";

// 两页使用真实 HTTP、权威时钟和桌面鼠标。无头浏览器会保持两个窗口同时可见，
// 只模拟文档显隐。延迟在实际请求的回程施加，牌况、行动和结算不注入。
const path = require("node:path");
const {main} = require("./seat-exit-browser.cjs");

async function play({pages, dir, data, check, beta}) {
  const both = fn => Promise.all(pages.map(fn));
  const moves = data.moves = [];
  data.visibility = "synthetic_document_visibility";
  data.snapshots = [];
  data.gates = [];
  const read = page => page.evaluate(() => JSON.parse(window.render_game_to_text()));
  const action = (p,type) => p.locator('#action-buttons [data-action="'+type+'"]');
  const locked = p => p.evaluate(() => ["raise-row","action-buttons"].every(id=>document.getElementById(id).inert));
  const switchTab = (page,hidden) => page.evaluate(hidden => {
    for(const [name,value] of [["hidden",true],["visibilityState","hidden"]]) {
      if(hidden) Object.defineProperty(document,name,{configurable:true,value});
      else delete document[name];
    }
    if (document.hidden!==hidden) throw new Error("unexpected visibility");
    document.dispatchEvent(new Event("visibilitychange"));
  },hidden);
  const shot = async (page,name) => {
    const file=name+".png";
    await page.locator("#actions").screenshot({path:path.join(dir,file),animations:"disabled"});
    data.pictures.push(file);
  };
  const queues = new Map(pages.map(p=>[p,[]]));
  const gates = [];
  function hold(page,what,label) {
    const arrived=Promise.withResolvers(),release=Promise.withResolvers(),done=Promise.withResolvers();
    const record={label,what,delivered:false};
    data.gates.push(record);
    const gate={what,arrived,release,done,record};
    queues.get(page).push(gate);
    gates.push(gate);
    page.once("close",()=>{arrived.reject(new Error("closed_before_"+label));release.resolve();});
    // 相邻两次请求可一并登记。提前失败仍由对应的 await 报告。
    arrived.promise.catch(()=>{});
    return {ready:arrived.promise, async resume(){release.resolve();await done.promise;}};
  }
  let damageNext = false;
  const start=Date.now();
  const watchdog=setTimeout(()=>{
    data.errors.push("desktop_deadline");
    for(const g of gates)g.release.resolve();
    for(const p of pages)void p.close().catch(()=>{});
  },60000);
  try {
    check("桌面双页、临时本机房间、无模型",pages.every(p=>p.viewportSize().width>=1300) &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin) && beta.adapter===null && beta.host.modelBindings.size===0);
    const initial=await read(pages[0]), roomId=initial.room.room_id;
    let handId;
    await both(async (p,index)=>{
      await p.route(beta.origin+"/api/{view,action}",async route=>{
        const req=route.request(),body=req.postDataJSON();
        const what=req.url().endsWith("/view")?"view":body.command==="hand.act"?body.params.action:null;
        if(!what) return route.fallback();
        if(what!=="view"){
          const {expected_revision,hand_id,amount}=body.params;
          moves.push({seat:index+1,action:what,revision:expected_revision,same_hand:hand_id===handId,amount});
        }
        const queue=queues.get(p),gate=queue.find(g=>g.what===what);
        const corrupt = damageNext && what==="bet";
        if(!gate && !corrupt)return route.fallback();
        if(gate) queue.splice(queue.indexOf(gate),1);
        try {
          const response=await route.fetch({maxRedirects:0,maxRetries:0,timeout:5000});
          if(!response.ok())throw new Error("upstream_request_failed");
          if(corrupt){
            damageNext=false;
            const accepted=(await response.json()).result.result;
            data.damaged=accepted.accepted===true && accepted.hand_id===handId &&
              accepted.revision===body.params.expected_revision+1;
            await route.fulfill({response,json:{ok:true}});
            return;
          }
          const received=Date.now();
          gate.arrived.resolve();
          await gate.release.promise;
          await route.fulfill({response});
          gate.record.held_ms=Date.now()-received;
          gate.record.delivered=true;
          gate.done.resolve();
        } catch(error){
          data.errors.push("gate_"+(gate?.record.label??"corrupt"));
          gate?.arrived.reject(error);
          gate?.done.resolve();
          await route.abort().catch(()=>{});
        }
      });
    });
    data.phase="preflop";
    await both(p=>p.click("#ready-toggle"));
    await both(p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).hand?.status==="active"));
    await both(p=>p.click("#sitout-toggle"));
    await both(p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.every(s=>s.sit_out_after_hand)));
    const opening=await both(read);
    handId=opening[0].hand.hand_id;
    const i=opening.findIndex(v=>v.action_panel.is_actor);
    const small=pages[i],big=pages[1-i];
    const wait = (p,street,pot,actor)=>p.waitForFunction(([street,pot,actor])=>{
      const v=JSON.parse(window.render_game_to_text());
      return v.hand.street===street && v.hand.pot_total===pot && v.action_panel.is_actor===actor &&
        !document.getElementById("action-buttons").inert && !document.getElementById("action-issue").textContent;
    },[street,pot,actor]);
    async function table(street,pot,actor) {
      await both(p=>wait(p,street,pot,p===actor));
      const pair=await both(read);
      const v=pair[0];
      data.snapshots.push({street,pot,revision:v.hand.revision,actor:pages.indexOf(actor)+1});
      check(street+" 底池 "+pot+"，两席一致且对手底牌保密",pair.every(x=>
        x.hand.hand_id===handId && x.room.hand_index===1 && x.hand.revision===v.hand.revision &&
        x.seats.every(s=>s.ai.mode==="OFF" && (s.is_viewer||!s.hole_cards?.length)) &&
        x.seats.reduce((sum,s)=>sum+s.stack,0)+pot===400));
    }
    const edit=async (p,type,amount)=>{
      await action(p,type).click();
      await p.fill("#raise-amount",String(amount));
    };
    await table("preflop",3,small);
    await action(small,"call").click();
    await table("preflop",4,big);
    await action(big,"check").click();
    await table("flop",4,big);
    data.phase="return";
    const draft="这句话先不发";
    await big.fill("#say-text",draft);
    await edit(big,"bet",8);
    await action(big,"all_in").click();
    await big.waitForSelector("#action-risk:modal");
    await switchTab(big,true);
    check("离开标签即撤下未确认全下",await big.isHidden("#action-risk") && moves.length===2);
    const old=hold(big,"view","hidden"),fresh=hold(big,"view","foreground");
    await old.ready;
    await switchTab(big,false);
    await fresh.ready;
    await old.resume();
    await big.waitForTimeout(120);
    check("旧查询先回不能解锁，旧价和确认均不可见",await locked(big) &&
      await big.isHidden("#action-buttons") && await big.isHidden("#raise-row") &&
      await big.isHidden("#turn-context") && (await big.innerText("#action-deadline")).includes("正在核对"));
    await shot(big,"checking");
    await fresh.resume();
    await big.waitForSelector("#raise-row:visible");
    check("同版恢复原金额及聊天草稿，未确认的全下不再弹出",await big.inputValue("#raise-amount")==="8" &&
      await big.inputValue("#say-text")===draft && await big.isHidden("#action-risk") && !await locked(big) &&
      moves.length===2);
    await shot(big,"resumed");
    data.phase="incomplete";
    const verify=hold(big,"view","receipt-check");
    const firstPoll=hold(big,"view","receipt-newer");
    await verify.ready;
    damageNext=true;
    await big.click("#raise-submit");
    await firstPoll.ready;
    await big.waitForSelector("#action-issue:visible");
    check("下注已入账但返回包缺失确认，核对期间不能改投",data.damaged && await locked(big) &&
      (await big.innerText("#action-issue")).includes("未收到出牌确认"));
    await verify.resume();
    await firstPoll.resume();
    await table("flop",12,small);
    data.phase="late-raise";
    const late=hold(small,"raise","late-raise");
    await edit(small,"raise",22);
    await small.click("#raise-submit");
    await late.ready;
    await table("flop",34,big);
    await edit(big,"raise",46);
    await big.click("#raise-submit");
    await table("flop",72,small);
    await edit(small,"raise",78);
    await late.resume();
    await small.waitForResponse(r=>r.url()===beta.origin+"/api/view"&&r.ok());
    check("上一轮加注回执迟到，当前可跟 24 且新草稿 78 原样保留",await small.isVisible("#raise-row") &&
      await small.inputValue("#raise-amount")==="78" && await action(small,"call").innerText()==="跟注 24" &&
      moves.length===5 && !await locked(small));
    await shot(small,"late-raise");
    await action(small,"call").click();
    await table("turn",96,big);
    data.phase="offline";
    await small.context().setOffline(true);
    await small.waitForSelector("#sync-notice");
    check("断网暂停行动",await locked(small)&&await small.isHidden("#action-deadline"));
    await edit(big,"bet",14);
    await big.click("#raise-submit");
    await wait(big,"turn",110,false);
    await small.context().setOffline(false);
    await table("turn",110,small);
    check("重新连线后按实际新增投入跟 14",await action(small,"call").innerText()==="跟注 14" &&
      (await small.innerText("#recovery-notice")).includes("底池 96 → 110"));
    await shot(small,"network-resumed");
    await action(small,"call").click();
    await table("river",124,big);
    data.phase="focus";
    // 关闭自动化的强制聚焦后，切到同窗口的临时空白页，再回到真实牌桌。
    const ctx=big.context(),cdp=await ctx.newCDPSession(big);
    await cdp.send("Emulation.setFocusEmulationEnabled",{enabled:false});
    await big.bringToFront();
    await big.waitForFunction(()=>document.hasFocus());
    const events=await big.evaluateHandle(()=>{
      const seen=[];
      for(const name of ["blur","focus"]) window.addEventListener(name,event=>
        seen.push({name,trusted:event.isTrusted,hidden:document.hidden,active:document.hasFocus()}));
      return seen;
    });
    await action(big,"fold").click();
    await big.waitForSelector("#action-risk:modal");
    const away=await ctx.newPage();
    await away.bringToFront();
    await big.waitForFunction(()=>!document.hasFocus());
    check("切离桌面窗口撤下免费过牌时的弃牌确认",await big.isHidden("#action-risk"));
    const paused=hold(big,"view","blur"),front=hold(big,"view","focus");
    await paused.ready;
    await away.waitForTimeout(790);
    await big.bringToFront();
    await front.ready;
    data.focus=await events.jsonValue();
    await events.dispose();
    check("原生失焦和聚焦事件均可信，页面仍显示且操作等待新帧",data.focus.some(e=>e.name==="blur" &&
      e.trusted && !e.active && !e.hidden) && data.focus.some(e=>e.name==="focus" && e.trusted && e.active &&
      !e.hidden) && await locked(big) && await big.isHidden("#action-buttons"));
    await front.resume();
    await action(big,"check").waitFor();
    await paused.resume();
    await away.close();
    await cdp.detach();
    check("新帧先到，原报价可用，旧帧迟到不重新打开弃牌确认",moves.length===8 &&
      await big.isHidden("#action-risk") && !await locked(big) && await big.inputValue("#say-text")===draft);
    data.phase="river";
    await switchTab(small,true);
    const behind=hold(small,"view","before-bet");
    await behind.ready;
    await edit(big,"bet",12);
    await big.click("#raise-submit");
    await wait(big,"river",136,false);
    await switchTab(small,false);
    await wait(small,"river",136,true);
    await behind.resume();
    await small.waitForTimeout(160);
    check("对手已下注，切回后旧的未下注帧迟到不回滚",await action(small,"call").innerText()==="跟注 12" &&
      (await read(small)).hand.pot_total===136 && !await locked(small) && moves.length===9);
    await table("river",136,small);
    await action(small,"call").click();
    await both(p=>p.waitForSelector("#hand-result:visible"));
    const winners=await both(p=>p.innerText("#result-winners"));
    const final=await both(read);
    data.final=final.map(v=>({revision:v.hand.revision,stacks:v.seats.map(s=>s.stack),status:v.hand.status,pot:v.hand.pot_total}));
    check("双页同一手摊牌、赢家和余额一致，聊天草稿未被发送",winners[0]&&winners[0]===winners[1]&&
      final.every(v=>v.hand.hand_id===handId && v.hand.status==="complete" && v.hand.finish_reason==="showdown" &&
        v.hand.pot_total===148 &&
        v.hand.revision===final[0].hand.revision && v.seats.every((s,j)=>s.stack===final[0].seats[j].stack) &&
        v.seats.reduce((sum,s)=>sum+s.stack,0)===400 && !v.messages.some(m=>m.text===draft)));
    const review=beta.surface.rooms.get(roomId).orchestrator.projection().last_review;
    const planned=["call","check","bet","raise","raise","call","bet","call","bet","call"];
    const costs=[1,0,8,22,38,24,14,14,12,12];
    data.executed=review.actions.filter(a=>a.action).map(({action,seat,paid,automatic})=>({action,seat,paid,automatic}));
    check("十次点击提交与权威复盘逐笔一致，未重发、未自动超时",moves.length===10 && data.executed.length===10 &&
      planned.every((action,k)=>moves[k].action===action && moves[k].same_hand &&
        moves[k].revision===opening[0].hand.revision+k && moves[k].seat===data.executed[k].seat &&
        data.executed[k].action===action && !data.executed[k].automatic && data.executed[k].paid===costs[k]));
    check("无外连、无模型、八次延迟均确实放行且未超时",!data.blocked && !beta.host.modelBindings.size &&
      data.gates.length===8 && data.gates.every(g=>g.delivered && g.held_ms<6000) && Date.now()-start<60000);
  } finally {
    clearTimeout(watchdog);
    for(const g of gates)g.release.resolve();
  }
}
if(require.main===module)main({play,desktopTurn:true}).catch(()=>{process.exitCode=1;});
