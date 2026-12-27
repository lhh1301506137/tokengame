"use strict";
// Synthetic models only. The original page, local approval, seat runner,
// expiry scan, model protocol, game actions and publication are real.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { startBeta } = require("../src/run-beta.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { pendingQuestion } = require("../src/shared/companion-presets.js");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { outputDirectory, hand, snapshot, fold } = require("./review-recovery-browser.cjs");

const late = "合成旧手：这条不能出现在桌上。";
const fresh = "新一手，别把上一手的底气也押进来。";
const all = (pages, fn) => Promise.all(pages.map(fn));
async function until(ok, ms = 6000) {
  const stop = performance.now() + ms;
  while (!ok()) {
    if (performance.now() >= stop) throw Error("wait_limit");
    await sleep(50);
  }
}
async function ask(page,row) {
  try {
    await page.waitForFunction(() => document.querySelector(".reaction-toggle")?.textContent.includes("问 AI"));
  } catch (error) {
    row.unavailable=await page.evaluate(()=>{
      const state=JSON.parse(window.render_game_to_text()), agent=state.agent_connection;
      const own=state.seats.find(s=>s.is_viewer);
      return {agent:agent.state,approved:agent.approved,seat:agent.seat,ready:agent.driver_ready,
        profile:state.ai_studio.seat_profile_revision,table:state.model_connection?.state,
        hand:state.room?.hand_index,active:state.hand?.status,playing:own?.in_hand,
        connected:own?.connected,mode:own?.ai?.mode,quota:own?.ai?.hand_quota_remaining,
        online:navigator.onLine,visible:!document.hidden,connection:document.getElementById("conn-state").dataset.state};
    });
    throw error;
  }
  await page.click(".reaction-toggle");
  await page.click(".question-option");
  await page.click(".reaction-send");
}
async function captureMeter(page,dir,label,row) {
  const meter=page.locator("#companion-meter");
  await meter.locator("summary").click();
  await page.evaluate(()=>document.fonts.ready);
  const size=await meter.evaluate(node=>{
    const details=node.querySelector("div");
    const form=document.getElementById("say-form");
    return {width:node.clientWidth,extraWidth:node.scrollWidth-node.clientWidth,
      extraHeight:details.scrollHeight-details.clientHeight,
      clear:node.getBoundingClientRect().bottom<=form.getBoundingClientRect().top};
  });
  (row.layout??={})[label]=size;
  assert.ok(size.width>0 && size.extraWidth<=1 && size.extraHeight<=1 && size.clear);
  await meter.screenshot({path:path.join(dir,label+".png")});
  await meter.locator("summary").click();
}
async function play(game, dir, browser, report) {
  const row = report.games[game] = { phase:"setup", checks:[], hands:[], sent:0, activations:0, agent_tests:0 };
  const check = (label, value) => {
    if (!value) row.failed_check = label;
    assert.ok(value,label);
    row.checks.push(label);
  };
  const index = game === "holdem" ? 0 : 1;
  const slowStart = game === "zhajinhua";
  const returnHand = slowStart ? 4 : 3;
  const fixture = fs.mkdtempSync(path.join(dir,"fixture-"));
  const release = Promise.withResolvers(), contexts = [], pages = [];
  let firstTurn, secondTurn, seat, runner, beta, launched = false;
  const keys = new Set(), questionIds = new Set();
  async function deliver(url, options) {
    assert.equal(new URL(url).origin,beta.origin);
    const response=await fetch(url,options);
    if (slowStart && !row.delayed_ms && row.phase==="slow-start" &&
        url.endsWith("/api/model/command") && JSON.parse(options.body).command==="ai.start" && response.ok) {
      const c=(await response.clone().json()).result.model_context;
      if (c.source_event.hand_index===returnHand && pendingQuestion(c)) {
        assert.equal(c.source_event.ai_configuration.response_timeout_ms,1000);
        // The authority has already started this turn. Delay only transport of
        // this real receipt, not the clock, its contents or the next question.
        const at=performance.now();
        await sleep(1250);
        row.delayed_ms=Math.round(performance.now()-at);
      }
    }
    return response;
  }
  const agent = new LocalAgent({port:0,stateDirectory:path.join(fixture,"device")}, {fetchImpl:deliver,driverFactory:() => {
    let ready = false;
    return {
      hostKind:"codex",
      async connect() { ready = true; },
      status() { return {state:ready?"ready":"idle",runtime:{model:"synthetic",reasoning_effort:"low"}}; },
      async testAiResponse() { row.agent_tests++; throw Error("private_test"); },
      async evaluate({modelContext:c,aiProfile}) {
        const n=c.room.hand_index;
        row.hands.push(n);
        const q = pendingQuestion(c);
        check("第 "+n+" 手仅收到原席本次提问，未附加补回记录",
          c.room.room.game_id === game && (!agent.active.profileSnapshot || aiProfile.game_id === game) &&
          c.seat_id === seat && !!q && !questionIds.has(q.id) &&
          !Object.hasOwn(c,"review_window") && !Object.hasOwn(c,"last_review") &&
          (row.hands.length===1 ? n===1 : row.hands.length===2 && n===returnHand));
        questionIds.add(q.id);
        if (n===1) { firstTurn=c.turn_id; await release.promise; }
        else secondTurn=c.turn_id;
        return {output:{kind:"public_speech",text:n===1?late:fresh}};
      },
      async close(){ready=false;return {cleanup_ok:true};}
    };
  }});
  try {
    await agent.start(); launched=true;
    beta = await startBeta({walletFile:":memory:",env:{TOKENGAME_WEB_HOST:"127.0.0.1",TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:""}});
    prepareAgentWebRoot(beta,agent,fixture);
    check("临时设备与内存桌仅用独立回环端口",beta.adapter===null &&
      [beta.origin,agent.origin].every(s=>/^http:\/\/127\.0\.0\.1:\d+$/.test(s)));
    let invite;
    for (let i=0;i<3;i++) {
      row.phase="seat-"+i;
      const ctx=await browser.newContext({viewport:{width:1440,height:960},acceptDownloads:false});
      contexts.push(ctx);
      await denyWorkers(ctx,()=>report.errors.push("worker"));
      ctx.on("page",page=>{
        page.on("download",()=>report.errors.push("download"));
        page.on("pageerror",()=>report.errors.push("page"));
      });
      await ctx.route("**/*",async route=>{
        const req=route.request(), u=new URL(req.url());
        if (![beta.origin,agent.origin].includes(u.origin)) {
          report.errors.push("external"); return route.abort();
        }
        if (req.method()==="POST") {
          if (i===index && u.origin===agent.origin && req.headers().accept==="application/vnd.tokengold.seat-budget.v3+json") row.timing=true;
          if (u.pathname==="/v1/seats/activate") row.activations++;
          if (u.pathname==="/api/action" && req.postDataJSON().command==="chat.say") {
            row.sent++;
            const p = req.postDataJSON().params;
            keys.add(p.idempotency_key);
            if (!p.question_hand_id || i!==index) report.errors.push("unscoped_question");
            if (row.sent===1) {
              // The question reached the authority, but its HTTP reply was lost.
              const response=await route.fetch({maxRetries:0,maxRedirects:0});
              row.first_accepted=response.ok() && (await response.json()).ok;
              return route.abort("failed");
            }
          }
        }
        return route.continue();
      });
      const p=await ctx.newPage();
      p.setDefaultTimeout(10000);
      pages.push(p);
      await p.goto(beta.origin);
      if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
      if (i===index) {
        row.phase="approve";
        await p.click("#nav-settings");
        await p.click("#agent-connect");
        const opened=ctx.waitForEvent("page",{timeout:8000});
        await p.click("#agent-approval-link");
        const approval=await opened;
        await approval.getByRole("button",{name:"允许连接",exact:true}).click();
        await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
        await approval.close();
        await p.selectOption("#ai-usage select","on_request");
        await p.locator("#ai-usage input").first().fill("1");
        await p.getByRole("button",{name:"保存下次接入预算",exact:true}).click();
        if (slowStart) {
          row.phase="profile";
          await p.click("#nav-studio");
          await p.click("#ai-profile-read");
          await p.waitForFunction(()=>!document.getElementById("ai-profile-save").disabled);
          await p.click("#ai-zhajinhua-tab");
          await p.check("#ai-zhajinhua-behavior-custom");
          await p.fill("#ai-zhajinhua-max-wait","1");
          await p.click("#ai-profile-save");
          await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).ai_studio.saved_revision===1);
        }
        await p.click("#nav-game");
      }
      row.phase="entry-"+i;
      const mode=i?"join":"create";
      await p.click("#route-"+mode);
      if (i) await p.fill("#join-code",invite);
      else {await p.selectOption("#create-game",game);await p.selectOption("#create-max-seats","3");}
      await p.fill("#"+mode+"-player",["春山","晚风","松月"][i]);
      await p.click("#"+mode+"-form [type=submit]");
      if (i!==index) await p.check("#scope-without-ai");
      await p.click("#scope-accept");
      await p.waitForSelector("#scope-gate",{state:"hidden"});
      if (!i) invite=await p.textContent("#invite-code");
      if (i===index) {
        await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
        runner=agent.active.runner;
        check("只批准一席，单手一次且仅本人提问", runner.usage().policy.mode==="on_request" && runner.usage().policy.per_hand===1);
      }
    }
    const off=pages[index], peers=pages.filter(p=>p!==off);
    const core=beta.surface.orchestrator;
    row.phase="first";
    await all(pages,p=>p.click("#ready-toggle"));
    await all(pages,p=>hand(p,1,"active"));
    const ids=(await all(pages,snapshot)).map(s=>s.me);
    seat=ids[index];
    const dropped=()=>core.rooms.events.filter(e=>e.type==="SEAT_CONNECTION_CLOSED"&&e.payload.seat_id===seat&&e.payload.retention_started);
    const messages=()=>core.ai.publicTimeline().filter(e=>e.type==="AI_PUBLIC_SPEECH");
    const usage=()=>runner.usage(true);
    row.phase="lost-receipt";
    await ask(off,row);
    await off.locator("#say-error").filter({hasText:"未确认"}).waitFor();
    await until(()=>firstTurn || row.failed_check);
    assert.ok(firstTurn);
    check("服务端已收第一手问题，网页丢回执不重发",row.first_accepted && row.sent===1 && usage().calls===1 && usage().unknown===1);
    await fold(off,1);
    row.phase="offline";
    const began=performance.now();
    await off.context().setOffline(true);
    await off.waitForSelector("#sync-notice:visible");
    for (const n of [1,2]) {
      row.phase="hand-"+n;
      await all(peers,p=>hand(p,n,"active"));
      if (n===2) {
        // 确定第二手名单后再等掉线生效，避免靠轮询与开局倒计时谁更快来决定第三手名单。
        assert.ok((await snapshot(peers[0])).seats.find(s=>s.id===seat)?.inHand);
        await until(()=>dropped().length>0,14000);
        if (!slowStart) {
          await all(peers,p=>p.click("#sitout-toggle"));
          await all(peers,p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats
            .some(s=>s.is_viewer && s.sit_out_after_hand)));
        }
      }
      if (n===1) await peers[0].waitForFunction(id=>JSON.parse(window.render_game_to_text()).hand.actor_seat_id!==id,seat);
      for (let j=0;j<n;j++) {
        const current=await snapshot(peers[0]);
        const p=pages[ids.indexOf(current.actor)];
        assert.ok(peers.includes(p));
        await fold(p,n);
        if (j===0 && n===2) await peers[0].waitForFunction(old=>JSON.parse(window.render_game_to_text()).hand.actor_seat_id!==old,current.actor);
      }
      await all(peers,p=>hand(p,n,"complete"));
    }
    row.phase="disconnected";
    if (slowStart) await all(peers,p=>hand(p,3,"active"));
    row.offline_ms=Math.round(performance.now()-began);
    check("核心确认最后一页失联，原页仍停在第一手",dropped().length===1 && (await snapshot(off)).index===1 && !messages().length);
    row.phase="reconnect";
    await off.context().setOffline(false);
    if (!slowStart) {
      await hand(off,2,"complete");
      await all(pages,p=>p.click("#ready-toggle"));
    }
    await all(pages,p=>hand(p,3,"active"));
    const back=await snapshot(off);
    row.third_participant=back.inHand;
    check("第三手名单按发牌前是否准备确定",back.inHand===!slowStart);
    check("回原座，未重新接入或清空预算",back.me===seat && back.ai==="ON" && agent.active?.runner===runner && row.activations===1);
    row.phase="release";
    release.resolve();
    await until(()=>usage().discarded===1);
    const discarded=core.ai.events.filter(e=>e.type==="SEAT_AI_OUTPUT_DISCARDED"&&e.payload.turn_id===firstTurn);
    row.discard=discarded[0]?.payload.reason;
    check("旧答确实按取消丢弃且只扣一次",discarded.length===1 && row.discard==="turn_cancelled" && usage().calls===1 && usage().unknown===0 && messages().length===0);
    row.phase="review";
    if(!await off.isVisible("#open-review")) await off.click("#toggle-room-details");
    await off.click("#open-review");
    const options=await off.locator("#review-choice option").allTextContents();
    await off.selectOption("#review-choice",{label:"第 1 手"});
    await off.click("#review-close");
    check("复盘两手没有额外调用或重发",options.join(",")==="第 2 手,第 1 手"&&row.hands.length===1&&row.sent===1);
    if (slowStart) {
      row.phase="watching";
      check("缺席时明确显示旁观和回桌入口，不开放行动或提问",!back.canAct && !back.buttons &&
        back.turn==="本手旁观 · 点「回到牌桌」参加下一手" &&
        !(await off.textContent(".reaction-toggle")).includes("问 AI") &&
        (await off.textContent("#action-deadline")).includes("对方剩余"));
      await off.click("#ready-toggle");
      await off.waitForFunction(()=>document.getElementById("action-turn-status").textContent==="本手旁观 · 已准备下一手");
      const watching=await snapshot(off);
      check("重新准备不插入当前手，旧决策时钟和用量均未改变",!watching.inHand &&
        watching.actor===back.actor && watching.deadline===back.deadline && usage().calls===1 && !messages().length);
      const next=pages[ids.indexOf(watching.actor)];
      assert.ok(peers.includes(next));
      await fold(next,3);
      await all(pages,p=>hand(p,3,"complete"));
      await all(pages,p=>hand(p,returnHand,"active"));
      row.phase="slow-start";
      await ask(off,row);
      await off.waitForFunction(()=>document.getElementById("companion-outcomes").textContent.includes("超时未调用 1"));
      row.expired=runner.handUsage(true);
      row.notice=await off.textContent("#companion-activity");
      check("启动回执超时不扣本手次数，原页给出明确原因",row.delayed_ms>=1000 && usage().skipped_expired===1 &&
        usage().calls===1 && row.expired.calls===0 && row.hands.length===1 && row.sent===2 &&
        row.notice.includes("尚未调用模型") && !messages().length);
      await captureMeter(off,dir,"late-start",row);
    }
    row.phase="fresh";
    const current=await snapshot(off);
    assert.ok(current.inHand && current.me===seat && current.index===returnHand);
    await ask(off,row);
    await until(()=>usage().published===1);
    await all(pages,p=>p.waitForFunction(text=>document.getElementById("timeline").textContent.includes(text),fresh));
    const texts=await all(pages,p=>p.textContent("#timeline"));
    const speeches=messages();
    check("同一句新提问收到独立回执，原席一次发布，三页各见一条且均无旧答",
      keys.size===row.sent && row.sent===(slowStart?3:2) && speeches.length===1 && speeches[0].payload.turn_id===secondTurn &&
      speeches[0].payload.hand_index===returnHand && texts.every(t=>!t.includes(late)&&t.split(fresh).length===2));
    row.phase="meter";
    await off.waitForFunction(()=>document.getElementById("companion-outcomes").textContent.includes("公开 1"));
    row.usage=usage();
    row.current=runner.handUsage(true);
    check("本手和整场分开计数，用量仅本人可见",row.usage.calls===2 && row.usage.discarded===1 && row.usage.unknown===0 &&
      row.current.hand_index===returnHand && row.current.calls===1 && row.current.published===1 && row.current.discarded===0 &&
      row.timing && row.current.skipped_expired===Number(slowStart) &&
      !row.agent_tests && (await all(peers,p=>p.isHidden("#companion-meter"))).every(Boolean));
    await captureMeter(off,dir,game+"-meter",row);
    row.phase="settle";
    for(let j=0;j<2;j++) {
      const actor=(await snapshot(off)).actor;
      await fold(pages[ids.indexOf(actor)],returnHand);
      if(!j) await off.waitForFunction(old=>JSON.parse(window.render_game_to_text()).hand.actor_seat_id!==old,actor);
    }
    await all(pages,p=>hand(p,returnHand,"complete"));
    const balances=await all(pages,snapshot);
    check("重新参局后三页相同且筹码守恒，没有额外模型请求",balances.every(v=>v.id===current.id && v.seats.reduce((s,x)=>s+x.chips,0)===600 &&
      JSON.stringify(v.seats)===JSON.stringify(balances[0].seats)) && row.hands.join(",")==="1,"+returnHand && usage().calls===2);
    row.phase="complete";
  } finally {
    release.resolve();
    await Promise.allSettled(contexts.map(c=>c.close()));
    if (launched) row.cleanup=(await agent.stop()).cleanup_ok;
    await beta?.close();
    // The private temporary grant never leaves this disposable directory.
    if (path.dirname(fixture)===dir && path.basename(fixture).startsWith("fixture-")) fs.rmSync(fixture,{recursive:true,force:true});
  }
}
async function run(out) {
  const dir=outputDirectory(out);
  const report={games:{},errors:[],models:0,wallet:":memory:",result:"fail",driver:"synthetic"};
  const start=performance.now();
  let browser;
  try {
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking"]});
    for (const game of ["holdem","zhajinhua"]) await play(game,dir,browser,report);
    assert.ok(!report.errors.length && Object.values(report.games).every(r=>r.cleanup && r.phase==="complete"));
    report.result="pass";
  } catch (e) {
    report.errors.push({name:e.name,line:e.stack?.match(/companion-rejoin-browser\.cjs:(\d+)/)?.[1] ?? null});
    process.exitCode=1;
  } finally {
    await browser?.close();
    report.elapsed_ms=Math.round(performance.now()-start);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify(report));
  }
}
if(require.main===module) run(process.argv[2]).catch(e=>{console.error(e.name);process.exitCode=1;});
module.exports = { ask, until };
