"use strict";
// Two local agents, two independent approvals and two synthetic drivers.
// Actual seat/model protocol, request eligibility, UI and authority clocks.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { pendingQuestion } = require("../src/shared/companion-presets.js");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { outputDirectory, hand, snapshot, fold } = require("./review-recovery-browser.cjs");
const { ask, until } = require("./companion-rejoin-browser.cjs");
const { verifySpeechReview } = require("./speech-review-browser.cjs");
const together = (pages, fn) => Promise.all(pages.map(fn));
const text = (i,n) => (i ? "松月" : "春山") + "的搭档，第" + n + "手。";

async function play(game, dir, browser, report, outage) {
  const row = report.games[game] = { phase:"setup", checks:[], calls:[[],[]], binds:[0,0], hands:[], pages_seen:[] };
  const fixture = fs.mkdtempSync(path.join(dir,"fixture-"));
  const pages=[], contexts=[], ids=[], active=[], turnIds=new Map(), questions=new Set();
  const sent=new Map();
  const gate = Promise.withResolvers(), last = Promise.withResolvers(), crossing = Promise.withResolvers();
  const trace = report.questionFlow
    ? require("./question-flow-browser.cjs").createFlow({ check, row, game, ids, pages, dir, report })
    : report.questionTrace && require("./question-trace-browser.cjs").createTrace(
      { check, row, game, ids, pages, dir, report });
  const guide = report.chatGuide && require("./chat-guide-browser.cjs").createGuide(
    { check, row, game, pages, dir });
  const reserve = report.reserve && require("./question-reserve-browser.cjs").createReserve(
    { check, row, game, pages, ids, dir });
  const sessions = guide || reserve;
  let beta, invite;
  function check(label, ok) {
    if (!ok) row.failed_check=label;
    assert.ok(ok,label);
    row.checks.push(label);
  }
  let cut=false, waitingForClaim=false;
  const loseClaim=report.loseClaim;
  const mine=()=>beta.surface.orchestrator.ai.publicTimeline().filter(e=>
    e.type==="PLAYER_PUBLIC_SPEECH" && e.payload.seat_id===ids[0] && e.payload.hand_index===3);
  async function withOneLostReceipt(url, init) {
    assert.equal(new URL(url).origin,beta.origin);
    const response=await fetch(url,init);
    if(waitingForClaim && JSON.parse(init.body).command==="ai.take_intents" && response.ok){
      const result=await response.clone().json();
      if(result.result?.intents?.[0]?.accepted && mine().length===1){
        waitingForClaim=false;
        questions.add(mine()[0].event_id);
        row.dropped++;
        await response.body.cancel();
        throw Error("synthetic_claim_receipt_lost");
      }
    }
    return response;
  }
  if(outage) Object.assign(row,{blocked:0,agent_writes:0,hosts:0});
  const driverFor = i => () => {
    let ready=false;
    return {
      hostKind:"codex",
      async connect(){ ready=true; },
      status(){ return {state:ready?"ready":"idle",runtime:{model:"synthetic-"+i,reasoning_effort:"low"}}; },
      async testAiResponse(){ report.errors.push("private_test"); throw Error("private_test"); },
      async close(){ ready=false; return {cleanup_ok:true}; },
      async evaluate({modelContext:c}){
        if (reserve) return reserve.evaluate(i,c);
        if (trace) return trace.evaluate(i,c);
        if (guide) guide.inspect(i,c);
        const n=c.room.hand_index, q=pendingQuestion(c);
        row.calls[i].push(n);
        const other=c.hand.seats.find(s=>s.seat_id===ids[1-i]);
        check("第 "+n+" 手 "+(i?"B":"A")+" 只收到本人问题与本席视角",
          c.room.room.game_id===game && c.seat_id===ids[i] && !!q && !questions.has(q.id) &&
          !turnIds.has(c.turn_id) && !!other && !other.hole_cards?.length &&
          !("local_hidden" in c) && !("usage" in c) && (i ? row.calls[i].length===n : n===1 || (outage && n===3 && row.calls[0].length===2)));
        questions.add(q.id);
        turnIds.set(c.turn_id,{seat:ids[i],hand:n,expected:text(i,n)});
        if(n===1) await gate.promise;
        if(n===2 && report.basisChange) await crossing.promise;
        if(n===3) await last.promise;
        sent.set(n,performance.now());
        return {output:{kind:"public_speech",text:text(i,n)}};
      }
    };
  };
  const makeAgent=(i,port=0)=>new LocalAgent({
    port, stateDirectory:path.join(fixture,"device-"+i)
  }, {...(loseClaim && !i && {fetchImpl:withOneLostReceipt}),
    driverFactory:sessions ? sessions.sessions(i,driverFor(i)) : driverFor(i)});
  const agents=[makeAgent(0),makeAgent(1)];
  const usage=i=>agents[i].active.runner.usage(true);
  async function approve(i) {
    const p=pages[i];
    await p.click("#agent-connect");
    const opened=contexts[i].waitForEvent("page",{timeout:8000});
    await p.click("#agent-approval-link");
    const approval=await opened;
    assert.equal(new URL(approval.url()).origin,agents[i].origin);
    await approval.getByRole("button",{name:"允许连接",exact:true}).click();
    if (sessions) await p.click(i ? "#agent-manual-game-session-create" : "#agent-game-session-create");
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
    await approval.close();
  }
  const ready = p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
  const publicBet = p=>p.evaluate(()=>{
    const h=JSON.parse(window.render_game_to_text()).hand;
    return {revision:h.revision,street:h.street,round:h.round,pot:h.pot_total,bet:h.stake ?? h.current_bet};
  });
  async function crossStreet(initial) {
    row.phase="basis-cross";
    await until(()=>row.calls[1].length===2,10000);
    let current=initial;
    const holdem=game==="holdem";
    for(const type of ["call",holdem?"check":"call"]) {
      const actor=pages[ids.indexOf(current.actor)];
      row.phase="basis-cross-"+type;
      const prior=(await publicBet(actor)).revision;
      const [response]=await Promise.all([
        actor.waitForResponse(r=>new URL(r.url()).pathname==="/api/action" && r.request().postDataJSON().command==="hand.act"),
        actor.click('#action-buttons button[data-action="'+type+'"]')
      ]);
      assert.ok(response.ok() && (await response.json()).ok && response.request().postDataJSON().params.action===type);
      // 单挑德扑中大盲翻前过牌后，翻牌仍由同一席先动。以权威版本递增确认生效。
      await together(pages,p=>p.waitForFunction(([id,revision])=>{
        const v=JSON.parse(window.render_game_to_text());
        return v.hand?.hand_id===id && v.hand.revision===revision &&
          !document.getElementById("actions").inert && !document.getElementById("action-buttons").inert;
      },[initial.id,prior+1]));
      current=await snapshot(actor);
    }
    const bets=await together(pages,publicBet);
    check("第二手评估仍在进行，两席已看到新一街或新一轮",usage(1).unknown===1 &&
      bets.every(b=>holdem?b.street==="flop":b.round===2) && current.id===initial.id);
    crossing.resolve();
    return current;
  }
  async function changeBasis(initial, published = false) {
    row.phase="basis-raise";
    const holdem=game==="holdem", action=holdem?"raise":"raise_stake";
    const actor=pages[ids.indexOf(initial.actor)], before=await publicBet(actor);
    const button=actor.locator('#action-buttons button[data-action="'+action+'"]');
    if(holdem) {
      await button.click();
      await actor.fill("#raise-amount","8");
    }
    const [response]=await Promise.all([
      actor.waitForResponse(r=>new URL(r.url()).pathname==="/api/action" && r.request().postDataJSON().command==="hand.act"),
      holdem ? actor.click("#raise-submit") : button.click()
    ]);
    const params=response.request().postDataJSON().params;
    check((published ? "两席发言后" : "两席评估中")+"真人通过页面合法加注一次",response.ok() && (await response.json()).ok &&
      params.action===action && (!holdem || params.amount===8));
    await together(pages,p=>p.waitForFunction(old=>{
      const v=JSON.parse(window.render_game_to_text());
      return v.hand?.status==="active" && v.hand.actor_seat_id!==old && !document.getElementById("actions").inert;
    },initial.actor));
    const [views,bets]=await Promise.all([together(pages,snapshot),together(pages,publicBet)]);
    const next=views[0], after=bets[0];
    check(published ? "两席发言后加注，两页同步新行动席、截止时刻和下注" : "放行前两页已同步新行动席、截止时刻和下注，评估均未结束",
      [0,1].every(i=>published ? usage(i).published===1 && usage(i).unknown===0 : usage(i).unknown===1) &&
      Number.isFinite(next.deadline) && next.deadline>initial.deadline &&
      next.actor===ids.find(id=>id!==initial.actor) && views.every(v=>v.id===initial.id &&
        v.actor===next.actor && v.deadline===next.deadline && v.canAct===(v.me===next.actor)) &&
      JSON.stringify(after)===JSON.stringify(bets[1]) && after.revision===before.revision+1 && after.pot>before.pot &&
      (holdem ? after.street===before.street && after.bet===8 : before.round===1 && after.bet>before.bet));
    if (published) row.post_speech={action,prior_bet:before.bet,current_bet:after.bet};
    else row.basis_change={action,prior_bet:before.bet,current_bet:after.bet,
      expected_label:!holdem && after.round!==before.round?"延迟 · 基于第 1 轮":"下注已变"};
    return {next,after};
  }
  async function checkPostSpeech(phase, label, seats) {
    row.phase="post-speech-"+phase;
    const readings=await together(pages,async p=>{
      await p.waitForFunction(({label,seats})=>{
        const match=selector=>{
          const items=[...document.querySelectorAll(selector+'[data-speaker="SEAT_AI"]')];
          return items.length===2 && items.every(item=>{
            const tags=item.querySelectorAll(".late");
            if (item.dataset.late!=="false" || tags.length!==Number(!!label)) return false;
            if (!label) return true;
            const tag=tags[0], box=tag.getBoundingClientRect(), parent=item.getBoundingClientRect();
            return tag.textContent===label && tag.checkVisibility({visibilityProperty:true}) &&
              box.width>0 && box.height>0 && box.left>=parent.left-1 && box.right<=parent.right+1 &&
              box.top>=parent.top-1 && box.bottom<=parent.bottom+1;
          });
        };
        return match("#timeline .bubble") && (!seats || match(".seat-bubble"));
      },{label,seats},{timeout:4500});
      return p.locator('#timeline .bubble[data-speaker="SEAT_AI"] .late').allTextContents();
    });
    (row.live_labels??={})[phase]=readings;
    check("两页的发言与历史时效标记分开 "+phase,readings.every(r=>r.length===(label?2:0)));
    if (phase==="raised") await pages[0].locator("#timeline").screenshot({
      path:path.join(dir,game+"-chat.png"),animations:"disabled"});
    if (phase==="raised") {
      // 不截图整张牌桌。在气泡原来的显示期内核对窄屏，不能因为标签把原话完全挤掉。
      const phone=pages[1], size=phone.viewportSize();
      row.small=[];
      try {
        for (const width of [390,320]) {
          await phone.setViewportSize({width,height:width===390?844:640});
          await phone.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
          const items=await phone.locator('.seat-bubble[data-speaker="SEAT_AI"]').evaluateAll((nodes,label)=>
            nodes.map(node=>{
              const box=node.getBoundingClientRect();
              const tag=node.querySelector(".late"), r=tag?.getBoundingClientRect();
              const text=node.querySelector(".seat-bubble-text");
              return {tag:tag?.textContent===label && r.width>0 && r.height>0 && r.left>=box.left-1 &&
                r.right<=box.right+1 && r.top>=box.top-1 && r.bottom<=box.bottom+1,
                fits:box.left>=-1 && box.right<=innerWidth+1,
                excerpt:[...text.getClientRects()].some(t=>t.width>0 && t.height>0 && t.bottom<=box.bottom+1 &&
                  t.top>=box.top-1 && t.left>=box.left-1 && t.left<box.right-1)};
            }),label);
          row.small.push({width,items});
          check(width+" 宽度下两席时效标签在气泡内且原话仍有可见片段",
            items.length===2 && items.every(i=>i.tag && i.fits && i.excerpt));
        }
      } finally {
        await phone.setViewportSize(size);
      }
    }
  }
  async function checkBasis(after) {
    row.phase="basis-labels";
    const label=row.basis_change.expected_label;
    const counts=await together(pages,async p=>{
      const bubbles=p.locator('#timeline .bubble[data-speaker="SEAT_AI"]');
      const count=await bubbles.evaluateAll((nodes,expected)=>nodes.filter(bubble=>{
        const node=bubble.querySelector(".late");
        return node?.getClientRects().length && getComputedStyle(node).visibility==="visible" &&
          node.textContent===expected;
      }).length,label);
      check("两条公开发言后下注和牌局版本未再改变",JSON.stringify(await publicBet(p))===JSON.stringify(after));
      return count;
    });
    row.basis_change.visible_labels=counts;
    check("两页均显示两席搭档原依据已变的延迟提示",counts.every(n=>n===2));
    const seatLabels=await together(pages,p=>p.locator('.seat-bubble[data-speaker="SEAT_AI"] .late')
      .evaluateAll((tags,want)=>tags.filter(tag=>{
        const box=tag.getBoundingClientRect(), parent=tag.closest(".seat-bubble").getBoundingClientRect();
        return box.width>0 && box.height>0 && box.bottom<=parent.bottom+1 && box.top>=parent.top-1 &&
          getComputedStyle(tag).visibility==="visible" && tag.textContent===want;
      }).length,label));
    row.basis_change.seat_labels=seatLabels;
    check("每页两个桌边 AI 气泡标签均在可见区域内",seatLabels.every(n=>n===2));
    // 只截合成聊天，不包含邀请码、任务标识或私人手牌。
    await pages[0].locator("#timeline").screenshot({path:path.join(dir,game+"-chat.png"),animations:"disabled"});
  }
  const unsent = "再等一等，这句话还在写。";
  async function splitChatViews() {
    const [a,b]=pages;
    await together(pages,async p=>{
      await p.setViewportSize({width:390,height:640});
      await p.click("#open-table-chat");
      await p.waitForFunction(count=>document.querySelectorAll('#timeline .bubble[data-speaker="PLAYER"]').length===count &&
        document.getElementById("chat-unread").hidden,guide ? 3 : 2);
    });
    await b.fill("#say-text",unsent);
    await a.evaluate(()=>window.scrollTo(0,0));
    check("A 读牌桌，B 在对话框输入，发言仍未放行", eventsBeforeRelease() && await a.evaluate(()=>
      document.getElementById("timeline").getBoundingClientRect().bottom > innerHeight));
    if (guide) await guide.inFlight();
    function eventsBeforeRelease() {
      return !beta.surface.orchestrator.ai.publicTimeline().some(e=>e.type==="AI_PUBLIC_SPEECH");
    }
  }
  async function checkChatViews() {
    const [a,b]=pages;
    await a.waitForFunction(()=>document.getElementById("chat-unread").textContent==="2");
    check("A 视窗外两席搭档各算一条，B 已读且输入未被打断", await b.evaluate(value=>
      document.getElementById("chat-unread").hidden && document.activeElement.id==="say-text" &&
      document.activeElement.value===value,unsent));
    if (guide) await guide.direct();
    else await a.click("#open-table-chat");
    await a.locator("#chat-unread").waitFor({state:"hidden"});
    check("A 回到最新内容后清零，两页各有两句 AI，草稿未公开", (await together(pages, p=>p.evaluate(value=>
      !document.getElementById("timeline").textContent.includes(value) &&
      document.querySelectorAll('#timeline .bubble[data-speaker="SEAT_AI"]').length===2 &&
      document.getElementById("new-messages").hidden,unsent))).every(Boolean));
    await b.fill("#say-text","");
    await together(pages,p=>p.setViewportSize({width:1440,height:960}));
  }
  async function isolatePage() {
    const [a,b]=pages;
    row.phase="agent-path-only";
    cut=true;
    const alert=a.locator("#companion-recheck");
    await alert.waitFor();
    await a.click("#companion-recheck-button");
    await a.locator("#companion-recheck-note").filter({hasText:"自动核对"}).waitFor();
    check("A 检查失败仍会复查，两席仍在评估，B 无异常提示",row.blocked>=2 &&
      (await a.textContent("#chat-guide")).includes("待核对") &&
      !await a.isVisible("#companion-meter") && !await b.isVisible("#companion-recheck") &&
      !(await a.textContent(".reaction-toggle")).includes("问 AI") &&
      usage(0).unknown===1 && usage(1).unknown===1);
    for(const width of [390,1440]) {
      await a.setViewportSize({width,height:width===390?844:960});
      await alert.scrollIntoViewIfNeeded();
      const fits=await alert.evaluate(el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1 &&
        el.querySelector("button").getBoundingClientRect().right<=innerWidth+1);
      check(width+" 宽核对入口可见且无横向溢出",fits);
      await alert.screenshot({path:path.join(dir,game+"-"+width+".png")});
    }
  }
  async function restoreReadOnly(a,runner) {
    row.phase="restore-original";
    const writes=row.agent_writes;
    cut=false;
    if(loseClaim) await a.evaluate(()=>window.dispatchEvent(new Event("online")));
    else await a.click("#companion-recheck-button");
    await ready(a);
    check("仅查询原实例，保留原任务、预算和已发布计数",!await a.isVisible("#companion-recheck") &&
      agents[0].active.runner===runner && usage(0).calls===1 && usage(0).published===1 &&
      row.agent_writes===writes && row.binds[0]===1);
  }
  async function loseReceipt(a) {
    row.phase="lose-claim";
    const runner=agents[0].active.runner;
    row.dropped=0;
    waitingForClaim=true;
    await ask(a,row);
    await until(()=>row.dropped===1 && agents[0].active===null,8500);
    assert.ok(await agents[0].driverCleanup);
    await a.locator("#companion-recheck-button").filter({hasText:"管理连接"}).waitFor();
    check("权威已领取，A 未收到回执，旧任务停止，问句未评估",mine().length===1 && row.dropped===1 &&
      runner.usage().calls===1 && row.calls[0].join(",")==="1" && !await a.isVisible("#companion-meter"));
  }
  async function restartA() {
    const [a]=pages, old=agents[0], before=row.agent_writes;
    if(loseClaim) await loseReceipt(a);
    else {
      row.phase="stop-A";
      assert.ok((await old.stop()).cleanup_ok);
      await a.locator("#companion-recheck-note").filter({hasText:"自动核对"}).waitFor();
      const replacement=makeAgent(0,old.port);
      await replacement.start();
      active.push(replacement);
      assert.equal(replacement.origin,old.origin);
      agents[0]=replacement;
      await a.click("#companion-recheck-button");
      await a.locator("#companion-recheck-button").filter({hasText:"管理连接"}).waitFor();
      check("换实例只发现新设备，不重发激活或沿用旧绿色",!await a.isVisible("#companion-meter") &&
        row.agent_writes===before && row.binds[0]===1 && !agents[0].active);
    }
    await a.click("#companion-recheck-button");
    row.phase="revoke-old";
    await a.click("#model-unbind");
    await a.locator("#model-connection-feedback").filter({hasText:"远端已撤权"}).waitFor();
    if(!loseClaim) await a.locator("#agent-connect").filter({hasText:"重新授权网页"}).click();
    await a.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.approved);
    check("旧槽未确认时不能自动或手动激活",row.binds[0]===1 &&
      !agents[0].active && await a.isDisabled("#model-connect-seat") && row.hosts===1);
    row.phase="confirm-cleanup";
    await a.click("#agent-disconnect");
    await a.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.state==="disconnected");
    await approve(0);
    check("重新连接设备后仍需本人重新勾选",row.binds[0]===1 && !agents[0].active && !await a.isChecked("#model-consent"));
    if(!await a.isVisible("#model-consent")) await a.click("#model-manual-controls summary");
    await a.check("#model-consent");
    await a.click("#model-connect-seat");
    await ready(a);
    await a.click("#nav-game");
    check(loseClaim?"显式重接原实例沿用已用次数":"仅显式重新接入 A，重启后从零计数",row.binds.join(",")==="2,1" && usage(0).calls===(loseClaim?1:0) &&
      row.calls[0].length===1 && row.hosts===2);
  }
  async function enter(i){
    row.phase="connect-"+i;
    const ctx=await browser.newContext({viewport:{width:1440,height:960},acceptDownloads:false});
    contexts.push(ctx);
    await denyWorkers(ctx,()=>report.errors.push("worker"));
    ctx.on("page",p=>{
      p.on("pageerror",()=>report.errors.push("page"));
      p.on("download",()=>report.errors.push("download"));
    });
    await ctx.route("**/*",route=>{
      const req=route.request(),u=new URL(req.url());
      if(![beta.origin,agents[i].origin].includes(u.origin)){
        report.errors.push(u.origin===agents[1-i].origin?"wrong_device":"external");
        return route.abort();
      }
      if(outage && !i && u.origin===agents[0].origin && req.method()!=="OPTIONS"){
        if(cut){row.blocked++;return route.abort("connectionfailed");}
        if(req.method()==="POST" && u.pathname!=="/v1/status") row.agent_writes++;
        if(u.pathname==="/v1/host/connect") row.hosts++;
      }
      if (req.method()==="POST" && u.pathname==="/v1/seats/activate") row.binds[i]++;
      return route.continue();
    });
    const p=await ctx.newPage();
    pages.push(p);
    p.setDefaultTimeout(12000);
    await p.goto(beta.origin);
    if(await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
    await p.click("#nav-settings");
    if(i){
      if(!await p.isVisible("#agent-instance")) await p.click("#agent-manual-connection > summary");
      await p.selectOption("#agent-instance","secondary");
    }
    await approve(i);
    if(reserve) await reserve.setup(i,p);
    else {
      await p.selectOption("#ai-usage select","on_request");
      await p.locator("#ai-usage input").first().fill(trace?"3":"1");
      await p.locator("#ai-usage input").last().fill(trace?"6":i||outage?"3":"1");
      await p.getByRole("button",{name:"保存下次接入预算",exact:true}).click();
    }
    await p.click("#nav-game");
    row.phase="enter-"+i;
    const mode=i?"join":"create";
    await p.click("#route-"+mode);
    if(i) await p.fill("#join-code",invite);
    else {await p.selectOption("#create-game",game);await p.selectOption("#create-max-seats","2");}
    await p.fill("#"+mode+"-player",i?"松月":"春山");
    await p.click("#"+mode+"-form [type=submit]");
    if(reserve) await p.locator("#scope-ai-help").filter({hasText:"给提问留一次"}).waitFor();
    await p.click("#scope-accept");
    await p.waitForSelector("#scope-gate",{state:"hidden"});
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
    if(!i) invite=await p.textContent("#invite-code");
    ids[i]=(await snapshot(p)).me;
    check("第 "+(i+1)+" 席独立批准和接入",!!ids[i] && row.binds[i]===1 &&
      (reserve ? Object.entries(reserve.policy(i)).every(([k,v])=>usage(i).policy[k]===v) :
        usage(i).policy.per_session===(trace?6:i||outage?3:1) && usage(i).policy.mode==="on_request"));
  }
  try {
    for(const agent of agents){await agent.start();active.push(agent);}
    beta=await startBeta({walletFile:":memory:",env:{TOKENGAME_WEB_HOST:"127.0.0.1",TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:""}});
    const origins=[beta.origin,...agents.map(a=>a.origin)];
    assert.ok(!beta.adapter && new Set(origins).size===3 && origins.every(s=>/^http:\/\/127\.0\.0\.1:\d+$/.test(s)));
    prepareAgentWebRoot(beta,agents[0],fixture);
    beta.host.setAgentPortsForTesting(agents.map(a => Number(new URL(a.origin).port)));
    const file=path.join(beta.host.webRoot,"table.js"), src=fs.readFileSync(file,"utf8");
    const old='const SECOND_AGENT_ORIGIN = "http://127.0.0.1:7811";';
    assert.equal(src.split(old).length,2);
    fs.writeFileSync(file,src.replace(old,"const SECOND_AGENT_ORIGIN = "+JSON.stringify(agents[1].origin)+";"));
    await enter(0);await enter(1);
    const [a,b]=pages;
    const events=()=>beta.surface.orchestrator.ai.publicTimeline().filter(e=>e.type==="AI_PUBLIC_SPEECH");
    await together(pages,p=>p.click("#ready-toggle"));
    if (reserve) return await reserve.play(beta.surface.orchestrator.ai,usage);
    if (trace) return await trace.play(beta.surface.orchestrator.ai, usage);
    const aRunner=agents[0].active.runner;
    const bRunner=agents[1].active.runner;
    let firstReview,secondReview;
    for(let n=1;n<=3;n++){
      row.phase="start-"+n;
      await together(pages,p=>hand(p,n,"active"));
      const initial=await snapshot(a);
      if(report.postSpeech && n===2) await checkPostSpeech("next","",false);
      let current=initial, changed;
      row.phase="ask-"+n;
      if(n===1) {
        if(guide) await guide.before(usage);
        await together(pages,p=>ask(p,row));
        await until(()=>row.calls.every(list=>list.length===1)||row.failed_check,12000);
        check("两席同时在评估，未放行前没有代发",!row.failed_check && usage(0).unknown===1 && usage(1).unknown===1 && events().length===0);
        if(outage) await isolatePage();
        if(report.chatHandoff) await splitChatViews();
        if(report.basisChange) {
          changed=await changeBasis(initial);
          current=changed.next;
          check("加注后放行前仍无代发",events().length===0);
        }
        gate.resolve();
      } else if(outage) {
        await ask(b,row);
        if(n===3){
          await until(()=>row.calls[1].length===3,10000);
          await restartA();
          check("A 重新接入期间 B 的原任务仍在评估",agents[1].active.runner===bRunner && usage(1).unknown===1);
          await ask(a,row);
          await until(()=>row.calls[0].length===2,10000);
          last.resolve();
        }
      } else {
        await a.locator("#companion-remaining").filter({hasText:"整场预算已用完"}).waitFor();
        if (guide) await guide.capped(n);
        check("第 "+n+" 手仅 A 用完，B 可以继续提问",!(await a.textContent(".reaction-toggle")).includes("问 AI") &&
          usage(0).calls===1 && usage(1).calls===n-1);
        await ask(b,row);
        if(n===2 && report.basisChange) current=await crossStreet(initial);
        if(n===3){
          row.phase="withdraw";
          await until(()=>row.calls[1].length===3,10000);
          await a.click("#nav-settings");
          await a.click("#model-unbind");
          await a.locator("#model-connection-feedback").filter({hasText:"已肯定撤销"}).waitFor();
          await a.click("#nav-game");
          await a.waitForSelector("#companion-meter",{state:"hidden"});
          if (guide) await guide.withdrawn();
          check("A 撤销后 B 仍在原评估，本次行动时限不变",agents[0].active===null && agents[1].active.runner===bRunner &&
            usage(1).unknown===1 && (await snapshot(b)).deadline===initial.deadline);
          last.resolve();
        }
      }
      row.phase="publish-"+n;
      const count=n+1+(outage && n===3?1:0);
      await until(()=>events().length===count && usage(1).published===n,10000);
      const ordered=events();
      check("第 "+n+" 手权威发言按正确身份各一次",ordered.every(e=>{
        const expected=turnIds.get(e.payload.turn_id);
        return !!expected && expected.seat===e.payload.seat_id && expected.hand===e.payload.hand_index && expected.expected===e.payload.text;
      }) && new Set(ordered.map(e=>e.payload.turn_id)).size===count &&
        ordered.some(e=>e.payload.text===text(0,1)) && ordered.some(e=>e.payload.text===text(1,n)));
      const seen=await together(pages,async p=>{
        await p.waitForFunction(expected=>{
          const nodes=Array.from(document.querySelectorAll('#timeline .bubble[data-speaker="SEAT_AI"]'));
          return nodes.length===expected.length && nodes.every((node,j)=>{
            const bubble=node.querySelector(".bubble-text");
            return bubble?.getClientRects().length && getComputedStyle(bubble).visibility==="visible" &&
              bubble.textContent===expected[j].text && node.dataset.seatId===expected[j].seat;
          });
        },ordered.map(e=>({seat:e.payload.seat_id,text:e.payload.text})));
        const delay=Math.round(performance.now()-sent.get(n));
        const v=await snapshot(p);
        assert.ok(v.id===initial.id && v.actor===current.actor && v.deadline===current.deadline && v.status==="active");
        return delay;
      });
      row.pages_seen.push({messages:ordered.length,check_ms:seen});
      if(n===1 && report.chatHandoff) await checkChatViews();
      if(changed) await checkBasis(changed.after);
      await b.waitForFunction(n=>document.getElementById("companion-stats").textContent.includes("整场已评估 "+n+" 次"),n);
      if(outage && n<3){
        check("第 "+n+" 手 A 仍可看到桌上发言，B 计数独立",await a.isVisible("#companion-recheck") &&
          !await a.isVisible("#companion-meter") && row.calls[0].length===1 && usage(1).published===n);
        if(n===2) await restoreReadOnly(a,aRunner);
      } else if(n<3) {
        await a.waitForFunction(()=>document.getElementById("companion-remaining").textContent==="整场预算已用完");
        check("第 "+n+" 手两页只显示本席的次数", (await a.textContent("#companion-stats")).includes("整场已评估 1 次") &&
          !(await b.textContent("#companion-remaining")).includes("整场预算已用完"));
      } else {
        if(outage) check("重接后仅本手新问题被答复，双方独立计数",usage(1).published===3 && usage(0).published===(loseClaim?2:1) && (!loseClaim || mine().length===2) &&
          ordered.some(e=>e.payload.text===text(0,3)) && row.binds.join(",")==="2,1");
        else check("撤销不妨碍 A 接收公开发言，B 独立用完三次", await a.isHidden("#companion-meter") &&
          usage(1).calls===3 && usage(1).published===3 && row.binds.join(",")==="1,1");
        await together(pages,p=>p.click("#sitout-toggle"));
      }
      if (report.postSpeech && n===1) {
        const original=structuredClone(events());
        await checkPostSpeech("fresh","",true);
        current=(await changeBasis(initial,true)).next;
        await checkPostSpeech("raised","发言后局势已变",true);
        assert.deepEqual(events(),original);
      }
      row.phase="settle-"+n;
      const acting=pages[ids.indexOf(current.actor)];
      if (n===2 && report.basisChange && game==="holdem") {
        // 翻牌后可以免费过牌，主动弃牌必须经过防误触确认。
        await acting.click('#action-buttons button[data-action="fold"]');
        await acting.locator("#risk-title").filter({hasText:"免费过牌"}).waitFor();
        const [response]=await Promise.all([
          acting.waitForResponse(r=>new URL(r.url()).pathname==="/api/action" && r.request().postDataJSON().command==="hand.act"),
          acting.click("#risk-confirm")
        ]);
        check("确认放弃免费过牌后才提交弃牌",response.ok() && (await response.json()).ok &&
          response.request().postDataJSON().params.action==="fold");
      } else await fold(acting,n);
      await together(pages,p=>hand(p,n,"complete"));
      if (report.postSpeech && n===1) await checkPostSpeech("closed","发言后已结算",false);
      const [x,y]=await together(pages,snapshot);
      check("第 "+n+" 手两页结算相同且筹码守恒",x.id===y.id && x.id===initial.id &&
        x.seats.reduce((sum,s)=>sum+s.chips,0)===400 && JSON.stringify(x.seats)===JSON.stringify(y.seats));
      if (changed) firstReview=beta.surface.orchestrator.lastReview;
      if (report.basisChange && n===2) secondReview=beta.surface.orchestrator.lastReview;
      row.hands.push(n);
    }
    if (report.basisChange) {
      // 第三手结束后两席均已暂离。此时才打开首手，复盘不能占用行动时钟。
      row.phase="speech-review";
      await verifySpeechReview({
        pages, game, dir, check, ids, firstReview, secondReview, events:events()
      });
    }
    check("未重试、未跨席使用次数",row.calls[0].join(",")===(outage?"1,3":"1") && row.calls[1].join(",")==="1,2,3" && !report.errors.length);
    row.phase="complete";
  } finally {
    gate.resolve();last.resolve();crossing.resolve();
    if (trace) trace.release();
    for(const c of contexts) await c.close();
    for(const a of active) if(!(await a.stop()).cleanup_ok) report.errors.push("cleanup");
    await beta?.close();
    if(path.dirname(fixture)===dir && path.basename(fixture).startsWith("fixture-")) fs.rmSync(fixture,{recursive:true,force:true});
    row.cleanup=true;
  }
}
async function run(out, mode) {
  const loseClaim=mode==="--lost-claim", outage=loseClaim || mode==="--outage";
  const dir=outputDirectory(out);
  const report={outage,loseClaim,games:{},errors:[],models:0,wallet:":memory:",result:"fail",driver:"synthetic"};
  if(mode==="--chat-guide") report.chatGuide=true;
  if(mode==="--chat-handoff" || report.chatGuide) report.chatHandoff=true;
  if(mode==="--basis-change") report.basisChange=true;
  if(mode==="--post-speech") report.postSpeech=true;
  if(mode==="--question-trace") report.questionTrace=true;
  if(mode==="--question-flow") report.questionFlow=true;
  if(mode==="--reserve") report.reserve=true;
  const start=performance.now();
  let browser;
  try {
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking"]});
    for (const game of ["holdem","zhajinhua"]) await play(game,dir,browser,report,outage);
    assert.ok(!report.errors.length && Object.values(report.games).every(r=>r.cleanup && r.phase==="complete"));
    report.result="pass";
  } catch (e) {
    if (!browser) {
      // 仅保留启动故障分类。浏览器诊断原文可能包含用户路径和命令行。
      const cause = /\b(EACCES|EPERM|ENOENT|ENOMEM|ENOSPC|ETIMEDOUT)\b/.exec(e.message)?.[1];
      report.browser_start = cause ?? (/executable doesn't exist/i.test(e.message) ? "missing_browser" :
        /closed|exited/i.test(e.message) ? "early_exit" : "unknown");
    }
    const location=e.stack?.match(/(companion-pair|question-trace|question-flow|question-reserve|chat-guide|speech-review)-browser\.cjs:(\d+)/);
    report.errors.push({name:e.name,file:location?.[1],line:location?.[2] ?? null});
    process.exitCode=1;
  } finally {
    await browser?.close();
    report.elapsed_ms=Math.round(performance.now()-start);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify(report));
  }
}
if (require.main === module) {
  const [first, second] = process.argv.slice(2);
  const modeFirst = first === "--question-flow";
  run(modeFirst ? second : first, modeFirst ? first : second)
    .catch(e => { console.error(e.name); process.exitCode = 1; });
}
