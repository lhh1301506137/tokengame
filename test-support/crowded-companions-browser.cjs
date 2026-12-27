"use strict";
// 三四席真实 Web 对局，玩家走网页，模拟适配器在全桌说完后统一领取一次。
// 不注入 DOM、牌序、计时器或牌桌投影。只落盘几何与合成截图。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { createScriptedModelAdapter } = require("./scripted-model-adapter.cjs");
const { outputDirectory } = require("./review-recovery-browser.cjs");
const each = (pages, fn) => Promise.all(pages.map(fn));
const labels = ["追风的旅行爱好者","牌友小蓝","RiverRider","牌友小蓝"];
const speech = "先别急着加注，上一手也是你喊得最响，结果跑得最快。";
const state = p => p.evaluate(()=>JSON.parse(window.render_game_to_text()));
const handReady = (p, status) => p.waitForFunction(status=>{
  const v=JSON.parse(window.render_game_to_text());
  return v.hand?.status===status && v.room.hand_index===1 && !document.getElementById("actions").inert;
},status);

async function dimensions(p) {
  return p.evaluate(async()=>{
    window.scrollTo({top:0,left:0,behavior:"instant"});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    const rect = n=>n.getBoundingClientRect();
    const fits = (r,outer)=>r.left>=outer.left-1 && r.right<=outer.right+1 && r.top>=outer.top-1 && r.bottom<=outer.bottom+1;
    const field=document.querySelector(".play-field"), actions=document.getElementById("actions");
    const pane=getComputedStyle(field).display==="contents"?{top:0,bottom:innerHeight}:rect(field);
    const bounds={top:Math.max(0,pane.top),left:0,right:innerWidth,
      bottom:Math.min(innerHeight,pane.bottom,actions.dataset.canAct==="true"?rect(actions).top:innerHeight)};
    const seats=[...document.querySelectorAll("#seats .seat")];
    const inField=n=>fits(rect(n),bounds);
    const contains=(n,r)=>n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    const records=seats.map(seat=>{
      const node=seat.querySelector(".seat-bubble"), link=node?.querySelector(".seat-speech-link");
      if (!link) return {missing:true};
      const box=rect(node), number=node.querySelector(".seat-bubble-number"), text=node.querySelector(".seat-bubble-text");
      const mark=node.querySelector(".late"), badge=node.querySelector(".ai-badge");
      // 入场时可视矩形会缩放，滚动宽度不会。分别比较绘制边界与排版宽度。
      const visible=n=>!!n && n.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
        rect(n).width>0 && rect(n).height>0 && fits(rect(n),box) && n.clientWidth>=n.scrollWidth;
      const ink=document.createRange();
      if(badge)ink.selectNodeContents(badge);
      const letters=ink.getBoundingClientRect();
      const range=document.createRange();
      // 首字可见仍可能只剩一个字，至少留出连续四个汉字和一个省略号。
      range.setStart(text.firstChild,0);range.setEnd(text.firstChild,4);
      const initial=range.getBoundingClientRect();
      const short=mark && getComputedStyle(mark).fontSize==="0px";
      return {sequence:Number(link.dataset.sequence),type:node.dataset.speaker,
        label:number?.textContent,mark:mark?.textContent,number:visible(number),
        badge:visible(badge) && letters.width>0 && fits(letters,rect(badge)),
        badge_sizes:badge?[rect(badge).width,badge.clientWidth,badge.scrollWidth,letters.width]:null,
        timing:mark?visible(mark) && link.getAttribute("aria-label").includes(mark.textContent) &&
          (!short || getComputedStyle(mark,"::after").content==='"已变"'):null,
        excerpt:initial.width>0 && initial.height>0 && fits(initial,box) &&
          rect(text).width-initial.width>=parseFloat(getComputedStyle(text).fontSize)-1,
        target:inField(link) && contains(link,rect(link)),box:[box.x,box.y,box.width,box.height].map(Math.round)};
    });
    const essentials=[...document.querySelectorAll('.seat-player,.seat-ai-row,.seat-bubble,.board-area')].filter(n=>rect(n).width);
    const overlap=essentials.some((n,i)=>essentials.slice(i+1).some(other=>{
      const a=rect(n), b=rect(other);
      return a.left<b.right-1 && a.right>b.left+1 && a.top<b.bottom-1 && a.bottom>b.top+1;
    }));
    const holes=document.querySelector('.seat[data-viewer="true"] .seat-hole');
    const actor=actions.dataset.canAct==="true";
    const controls=[...actions.querySelectorAll("button[data-action],#raise-row button,#raise-row input")].filter(n=>n.getClientRects().length && !n.disabled);
    const sizing=!document.getElementById("raise-row").hidden;
    return {width:innerWidth,height:innerHeight,font:document.documentElement.dataset.fontSize,actor,records,overlap,
      sizing,nav:!!rect(document.querySelector(".workspace-nav")).height,
      overflow:document.documentElement.scrollWidth-innerWidth,field_scroll:field.scrollHeight-field.clientHeight,
      board:inField(document.querySelector(".board-area")),hand:!holes || !rect(holes).width || inField(holes),
      buttons:!actor || (controls.length>0 && controls.every(n=>contains(n,rect(n)) && rect(n).bottom<=innerHeight+1)),
      heights:[".seat:not([data-viewer=true])",".board-area",".seat[data-viewer=true]",".actions"].map(s=>Math.round(rect(document.querySelector(s)).height)),
      available:Math.round(bounds.bottom-bounds.top),
      wagers:[...document.querySelectorAll(".seat-wager")].every(n=>inField(n)),
      stack:seats.every(s=>inField(s.querySelector(".seat-player")))};
  });
}

async function offlineEditor(p, before, row) {
  row.phase="offline-editor";
  const toggle=p.locator('#action-buttons [data-action="raise"]');
  const editor=p.locator("#raise-row"), nav=p.locator("#nav-settings");
  const commands=[];
  const watch=r=>{
    if(new URL(r.url()).pathname==="/api/action" && r.postDataJSON()?.command==="hand.act")commands.push(1);
  };
  p.on("request",watch);
  try {
    await toggle.click();
    await p.fill("#raise-amount","9");
    assert.equal(await nav.isVisible(),false);
    await p.context().setOffline(true);
    try {
      await p.waitForSelector('#table-main[data-stale="true"]');
      const paused=await p.evaluate(()=>({
        nav:document.getElementById("nav-settings").getClientRects().length>0,
        locked:["raise-row","action-buttons"].every(id=>document.getElementById(id).inert),
        sizing:document.getElementById("raise-row").getClientRects().length>0,
        notice:!document.getElementById("sync-notice").hidden
      }));
      row.offline={paused};
      assert.deepEqual(paused,{nav:true,locked:true,sizing:false,notice:true});
      await nav.click();
      await p.waitForSelector("#settings-appearance-tab");
      await p.click("#nav-game");
      await p.waitForSelector('#table-main[data-stale="true"]');
    } finally { await p.context().setOffline(false); }
    await p.waitForSelector('#table-main[data-stale="false"]');
    await editor.waitFor({state:"visible"});
    const after=await state(p);
    assert.equal(after.hand.hand_id,before.hand.hand_id);
    assert.equal(after.hand.revision,before.hand.revision);
    assert.equal(await p.inputValue("#raise-amount"),"9");
    assert.equal(await editor.evaluate(n=>n.inert),false);
    await toggle.click();
    await nav.waitFor({state:"visible"});
    assert.equal(commands.length,0);
    Object.assign(row.offline,{settings:true,restored:true,amount:9,commands:0});
  } finally { p.off("request",watch); }
}

// 描述桌边标签实际占用的范围，不向记录写牌面、头像、聊天原文或会话标识。
function watchTableMotion() {
  const run=Element.prototype.animate;
  const records=window.tableLabels=[];
  Element.prototype.animate=function(...args) {
    if(innerWidth>=1280 && this.classList.contains("table-fx-caption")) {
      const hit=[];
      const r=this.getBoundingClientRect();
      const stage=this.parentNode.getBoundingClientRect();
      for (const selector of [".seat-hole .card-face",".seat-chips .n",".seat-wager",".seat-bubble-text",
        ".seat-player button:not([hidden])","#action-buttons button","#raise-row input"]) {
        for(const node of document.querySelectorAll(selector)) {
          const b=node.getBoundingClientRect();
          if(b.width && b.height && Math.min(b.right,r.right)-Math.max(b.left,r.left)>1 &&
             Math.min(b.bottom,r.bottom)-Math.max(b.top,r.top)>1) hit.push(selector);
        }
      }
      records.push({cue:this.dataset.effect,hit,inert:getComputedStyle(this).pointerEvents==="none",
        bounded:r.left>=stage.left && r.right<=stage.right && r.top>=stage.top && r.bottom<=stage.bottom});
    }
    return run.apply(this,args);
  };
}

async function play(browser,dir,game,count,report) {
  const key=game+"-"+count, row={key,phase:"init",observations:[],jumps:[],moves:[]};
  report.tables.push(row);
  const beta=await startBeta({env:{TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:"test-support/scripted-model-adapter.cjs"},walletFile:":memory:"});
  const scripted=createScriptedModelAdapter({lines:[speech]});
  beta.adapter.evaluate=scripted.evaluate;
  const workspace=report.workspace && require("./workspace-catchup-browser.cjs")
    .workspaceCatchup({beta,scripted,speech,game,row,report,dir});
  const pages=[];
  async function capture(phase,allViews=false) {
    row.phase=phase;
    const metrics=await each(pages,dimensions);
    row.observations.push({phase,metrics});
    await each(pages,async(p,i)=>{
      if (!allViews && !(phase.startsWith("reopen-") ? metrics[i].actor : metrics[i].width===320)) return;
      const name=key+"-"+phase+"-"+metrics[i].width+".png";
      await p.screenshot({path:path.join(dir,name),animations:"disabled",maskColor:"#33483a",
        mask:[p.locator("#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole [data-rank]")]});
      report.pictures.push(name);
    });
  }
  async function move(i,action) {
    const p=pages[i];
    const button=p.locator('#action-buttons [data-action="'+action+'"]');
    const response=p.waitForResponse(r=>new URL(r.url()).pathname==="/api/action" && r.request().postDataJSON().command==="hand.act");
    const submit=action==="raise"?p.locator("#raise-submit"):button;
    const [r]=await Promise.all([response,report.touch?submit.tap():submit.click()]);
    assert.ok(r.ok() && (await r.json()).ok);
    row.moves.push(action);
  }
  try {
    assert.equal(beta.banner.model_adapter.simulated,true);
    row.phase="entry";
    let code;
    for(let i=0;i<count;i++) {
      const ctx=await browser.newContext({viewport:{width:1440,height:900},colorScheme:i%2?"dark":"light",
        ...(report.touch && {isMobile:true,hasTouch:true})});
      await denyWorkers(ctx,()=>report.errors.push("worker"));
      await ctx.route("**/*",route=>{
        if(new URL(route.request().url()).origin!==beta.publicOrigin) {
          report.errors.push("non_local");return route.abort();
        }
        return route.continue();
      });
      if(workspace)await workspace.guard(ctx,i,code);
      if(!workspace && !report.touch)await ctx.addInitScript(watchTableMotion);
      const p=await ctx.newPage();pages.push(p);
      p.setDefaultTimeout(7000);
      p.on("pageerror",e=>report.errors.push(e.name));
      p.on("download",()=>report.errors.push("unexpected_download"));
      const kind=i?"join":"create";
      await p.goto(beta.publicOrigin+"/?room="+kind);
      if(await p.isVisible(".first-play-skip"))await p.click(".first-play-skip");
      if(report.touch || i===0 || i===2) {
        await p.click("#nav-settings");await p.click("#settings-appearance-tab");
        await p.selectOption("#appearance-font-size","large");await p.click("#nav-game");
      }
      if(i===0) {
        await p.selectOption("#create-game",game);
        await p.selectOption("#create-max-seats",String(count));
      } else await p.fill("#join-code",code);
      await p.fill("#"+kind+"-player",report.touch ? "长昵称的测试牌友"+(i+1) : labels[i]);
      await p.click("#"+kind+"-form [type=submit]");
      await p.click("#scope-accept");
      await p.waitForSelector("#scope-gate",{state:"hidden"});
      await p.waitForFunction(expected=>document.getElementById("room-occupancy").textContent===expected,(i+1)+" / "+count);
      if(!i) code=await p.textContent("#invite-code");
    }
    row.phase="ready";
    // 每次入座都会启动内建轮询，待所有人就位后再切到单次驱动。
    beta.host.stopDriver();
    assert.equal(scripted.calls.length,0);
    await each(pages,p=>p.click("#ready-toggle"));
    await each(pages,p=>handReady(p,"active"));
    const views=await each(pages,state);
    const first=views.findIndex(v=>v.action_panel.is_actor);
    const ids=views.map(v=>v.viewer_seat_id ?? v.seats.find(s=>s.is_viewer).seat_id);
    assert.equal(new Set(ids).size,count);
    assert.ok(first>=0 && views.every(v=>v.seats.length===count && v.seats.every(s=>s.ai.mode==="ON")));
    if(workspace){
      await workspace.run({pages,first,views,ids,move,state,handReady});
      row.phase="settled";
      return;
    }
    if(report.touch){
      const {testTouch}=require("./touch-table-browser.cjs");
      await testTouch({pages,first,views,dir,report,row,game,move,state,handReady});
      assert.equal(scripted.calls.length,0);
      row.phase="settled";
      return;
    }
    if(report.expireEditor){
      // 让真实权威时钟推进到超时，旁席继续收牌局。绝不向浏览器注入局面。
      const p=pages[first], peer=pages[(first+1)%count], initial=views[first].hand;
      await p.setViewportSize({width:320,height:640});
      await p.click('#action-buttons [data-action="raise"]');
      await p.fill("#raise-amount","9");
      let commands=0;
      p.on("request",request=>{
        if(new URL(request.url()).pathname==="/api/action" && request.postDataJSON()?.command==="hand.act")commands++;
      });
      row.phase="waiting-for-timeout";
      const start=Date.now();
      await p.context().setOffline(true);
      try {
        await p.waitForSelector('#table-main[data-stale="true"]');
        await p.waitForSelector("#nav-settings");
        await peer.waitForFunction(()=>JSON.parse(window.render_game_to_text()).action_panel.is_actor,null,{timeout:42000});
        assert.equal(await p.locator("#raise-row").evaluate(n=>n.inert && !n.getClientRects().length),true);
      } finally { await p.context().setOffline(false); }
      row.phase="return-after-timeout";
      await p.waitForSelector('#table-main[data-stale="false"]');
      const current=await state(p);
      assert.ok(!current.action_panel.is_actor && initial.hand_id===current.hand.hand_id &&
        current.hand.revision>initial.revision && current.hand.pot_total===initial.pot_total);
      assert.equal(await p.locator("#raise-row").evaluate(n=>n.hidden),true);
      assert.equal(await p.locator("#action-buttons button").count(),0);
      assert.equal(await p.isVisible("#nav-settings"),true);
      assert.equal(commands,0);
      row.timeout={elapsed:Date.now()-start,revision:[initial.revision,current.hand.revision],commands,nav:true,editor:false};
      await each(pages,page=>page.click("#sitout-toggle"));
      await move((first+1)%count,"fold");
      await each(pages,page=>handReady(page,"complete"));
      const final=await each(pages,state);
      const review=beta.surface.rooms.get(final[0].room.room_id).orchestrator.projection().last_review;
      // 权威复盘仅为自动动作附 automatic:true，手动动作省略该字段。
      row.timeout.executed=review.actions.filter(a=>a.action).map(a=>[a.seat,a.action,a.automatic===undefined?false:a.automatic]);
      assert.deepEqual(row.timeout.executed,[[first+1,"fold",true],[(first+1)%count+1,"fold",false]]);
      assert.ok(final.every(v=>v.seats.reduce((s,seat)=>s+seat.stack,0)===count*200));
      assert.equal(commands,0);
      assert.equal(scripted.calls.length,0);
      row.phase="settled";
      return;
    }
    await each(pages,async(p,i)=>{
      const [width,height]=[[320,640],[390,844],[1440,900],[768,920]][(i-first+count)%count];
      await p.setViewportSize({width,height});
    });
    if(game==="holdem")await offlineEditor(pages[first],views[first],row);
    await each(pages,async p=>{
      await p.fill("#say-text","别光看我，看看你自己的筹码。");await p.click("#say-submit");
      await p.waitForFunction(()=>!document.getElementById("say-text").value);
    });
    row.phase="chat";
    await each(pages,p=>p.waitForFunction(count=>document.querySelectorAll(".seat-bubble[data-speaker=PLAYER]").length===count,count));
    await capture("players");
    row.phase="drive";
    const ai=beta.surface.orchestrator.ai;
    row.work={queued:ai.workItems.size, applied:scripted.calls.length,handles:beta.host.custody.handles().length,
      eligible:[...beta.host.sessions.values()].filter(s=>beta.host.modelScopeIsCurrent({seat_handle:s.seat_handle,binding_id:null})).length};
    row.driver=await beta.host.driveOnce();
    row.work.errors=beta.host.driveErrors.map(e=>e.code);
    row.work.remaining=ai.workItems.size;
    assert.deepEqual(row.driver,{started:count,resolved:count});
    assert.equal(scripted.calls.length,count);
    await each(pages,p=>p.waitForFunction(count=>document.querySelectorAll(".seat-bubble[data-speaker=SEAT_AI]").length===count,count));
    await capture("fresh");
    const original=await each(pages,state);
    const messages=original[0].messages;
    assert.equal(messages.length,2*count);
    assert.ok(original.every(v=>v.hand.revision===views[0].hand.revision && v.hand.pot_total===views[0].hand.pot_total &&
      JSON.stringify(v.messages)===JSON.stringify(messages)));
    const actor=pages[first];
    if(game==="holdem"){
      await actor.click('#action-buttons [data-action="raise"]');await actor.fill("#raise-amount","8");
      await capture("raise-open");
    }
    await move(first,game==="holdem"?"raise":"raise_stake");
    row.phase="wait change";
    await each(pages,p=>p.waitForFunction(n=>document.querySelectorAll(".seat-bubble .late").length===n,count));
    await capture("changed",true);
    if(game==="holdem"){
      // 下一位可能已下盲注。换到矮屏且打开再加注，气泡上此时有完整时效。
      const next=pages[(first+1)%count];
      const toggle=next.locator('#action-buttons [data-action="raise"]');
      await toggle.click();
      await capture("reopen",true);
      for (const [width,height] of [[390,791],[375,740],[320,640]]) {
        await next.setViewportSize({width,height});
        await capture("reopen-"+height);
      }
      await toggle.click();
      await next.waitForSelector(".workspace-nav",{state:"visible"});
      await next.setViewportSize({width:390,height:844});
    }
    row.phase="locate";
    await each(pages,async(p,i)=>{
      const target=messages.find(m=>m.speaker_type==="SEAT_AI" && m.seat_id===ids[(i+1)%count]);
      assert.ok(target && target.text.includes(speech));
      const draft="我的草稿";
      await p.fill("#say-text",draft);
      const link=p.locator('.seat-speech-link[data-sequence="'+target.sequence+'"]');
      if (i%2) await link.press("Enter"); else await link.click();
      const matches=await p.evaluate(t=>{
        const r=document.activeElement;
        return r.matches("#timeline > .bubble") && r._seq===t.sequence && r.dataset.seatId===t.seat_id &&
          r.querySelector(".bubble-text").textContent===t.text &&
          r.querySelector(".late")?.textContent==="发言后局势已变";
      },target);
      assert.ok(matches && await p.inputValue("#say-text")===draft);
      row.jumps.push(target.sequence);
    });
    row.phase="settle";
    await each(pages,p=>p.click("#sitout-toggle"));
    for(let n=1;n<count;n++) {
      const next=pages[(first+n)%count];
      await next.waitForFunction(()=>JSON.parse(window.render_game_to_text()).action_panel.is_actor);
      await move((first+n)%count,"fold");
    }
    await each(pages,p=>handReady(p,"complete"));
    const final=await each(pages,state);
    if(!report.touch) {
      row.desktopLabels=(await each(pages,p=>p.evaluate(()=>window.tableLabels))).flat();
      assert.ok(row.desktopLabels.some(item=>item.cue==="raise"));
      assert.equal(row.desktopLabels.filter(item=>item.cue==="fold").length,count-1);
      assert.ok(row.desktopLabels.every(item=>item.inert && !item.hit.length && item.bounded),"桌边标签无遮挡");
    }
    const stacks=v=>v.seats.map(s=>s.stack);
    assert.ok(final.every(v=>v.hand.hand_id===views[0].hand.hand_id && v.messages.length===2*count &&
      stacks(v).join(",")===stacks(final[0]).join(",") && stacks(v).reduce((a,b)=>a+b,0)===200*count));
    assert.equal(scripted.calls.length,count);
    row.phase="settled";
  } finally {
    await each(pages,p=>p.context().close());
    await beta.close();
  }
}

async function main(){
  const touch=process.argv[2]==="--touch";
  const history=process.argv[2]==="--history";
  const workspace=history || process.argv[2]==="--workspace";
  const dir=outputDirectory(touch||workspace?process.argv[3]:process.argv[2]);
  if(workspace)console.log(dir);
  if(touch)console.log(dir);
  const report={result:"fail",driver:"scripted",wallet:":memory:",real_models:0,tables:[],errors:[],pictures:[],issues:[]};
  const start=Date.now();
  let browser;
  try {
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking"]});
    if(workspace){
      report.workspace=true;
      if(history)report.history=true;
      for(const game of ["holdem","zhajinhua"])await play(browser,dir,game,2,report);
    }else if(touch){
      report.touch=true;
      for(const [game,count] of [["holdem",4],["zhajinhua",3],["holdem",2]])await play(browser,dir,game,count,report);
    }else if(process.argv[3]==="--expire-editor"){
      report.expireEditor=true;
      await play(browser,dir,"holdem",3,report);
    }else{
      assert.equal(process.argv[3],undefined);
      for(const game of ["holdem","zhajinhua"])for(const count of [4,3])await play(browser,dir,game,count,report);
    }
    for(const table of report.tables)for(const {phase,metrics} of table.observations)for(const m of metrics){
      const flags=[];
      if(m.records.length!==table.driver.resolved || new Set(m.records.map(r=>r.sequence)).size!==m.records.length ||
        new Set(m.records.map(r=>r.label)).size!==m.records.length)flags.push("identity");
      if(m.actor && (phase.includes("open")!==m.sizing))flags.push("sizing");
      for(const [key,value] of Object.entries({overflow:!m.overflow,overlap:!m.overlap,hand:m.hand,board:m.board,
        buttons:m.buttons,stack:m.stack,wagers:m.wagers,nav:m.nav || m.sizing && m.height<=700}))if(!value)flags.push(key);
      for(const r of m.records){
        if(!(r.number && r.label && r.target))flags.push("seat");
        if(!r.excerpt)flags.push("text");
        if((phase==="players"?"PLAYER":"SEAT_AI")!==r.type)flags.push("speaker");
        if(phase!=="players" && !r.badge)flags.push("badge");
        if((phase==="changed" || phase.startsWith("reopen")) && !r.timing)flags.push("timing");
      }
      if(flags.length)report.issues.push([table.key,phase,m.width,[...new Set(flags)]]);
    }
    assert.equal(report.errors.length,0);
    assert.equal(report.tables.length,workspace?2:report.expireEditor?1:report.touch?3:4);
    assert.equal(report.issues.length,0);
    report.result="pass";
  } catch(e) {
    report.failure={name:e.name,line:e.stack?.match(/(?:touch-table|crowded-companions|workspace-catchup|hand-context)-browser.cjs:(\d+)/)?.[1],
      phase:report.tables.at(-1)?.phase,cause:e.code??"unclassified"};
    process.exitCode=1;
  } finally {
    await browser?.close();
    report.ms=Date.now()-start;
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify({result:report.result,ms:report.ms,errors:report.errors,issues:report.issues.length,failure:report.failure}));
  }
}
if(require.main===module)main().catch(e=>{console.error(e.name);process.exitCode=1;});
