"use strict";
// Three at the table, four separate profiles. No real device or paid model.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { pendingQuestion, questions } = require("../src/shared/companion-presets.js");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { outputDirectory, hand, snapshot, fold } = require("./review-recovery-browser.cjs");
const { ask, until } = require("./companion-rejoin-browser.cjs");

const all = (pages, fn) => Promise.all(pages.map(fn));
const reply = n => "第" + n + "手，先看看谁能坐得住。";
const prompt = questions[0].text;
const readyAgent = p => p.waitForFunction(() => JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
async function say(p, text) {
  await p.fill("#say-text", text);
  await p.click("#say-submit");
  await p.locator("#timeline .bubble-text").filter({ hasText: text }).last().waitFor();
}
async function toggle(page, target, expected) {
  // 座位实名和整席隐藏使用不同标题，始终核对第 1 席的入口。
  const trigger = page.getByLabel(/^第 1 席(?: · .+)? 发言设置$/);
  const menu = trigger.locator("..");
  if (!await menu.evaluate(node => node.open)) await trigger.click();
  await menu.locator('[data-hide-target="' + target + '"]').click();
  await page.waitForFunction(([key, on]) => JSON.parse(window.render_game_to_text()).seats
    .some(s => s.seat_index === 0 && s.locally_hidden[key] === on), [target, expected]);
}
async function visible(p, id, count, hidden) {
  await p.waitForFunction(([seat, expected, flags]) => {
    const items = Array.from(document.querySelectorAll("#timeline .bubble")).filter(el => el.dataset.seatId === seat);
    return items.length === expected && items.every(item => {
      const mute = flags.includes(item.dataset.speaker);
      return item.dataset.hidden === String(mute) && !!item.querySelector(".bubble-text") === !mute &&
        (!mute || item.querySelector(".bubble-who").textContent === "已隐藏");
    });
  }, [id, count, hidden]);
}
async function reconnect(a) {
  await a.click("#nav-settings");
  if (!await a.isVisible("#model-consent")) await a.click("#model-manual-controls summary");
  await a.click("#model-unbind");
  await a.locator("#model-connection-feedback").filter({ hasText: "已肯定撤销" }).waitFor();
  await a.check("#model-consent");
  await a.click("#model-connect-seat");
  await readyAgent(a);
  await a.click("#nav-game");
}
async function play(game, dir, browser, report) {
  const row = report.games[game] = { phase:"setup", checks:[], hands:[], calls:[], activations:0, agent_tests:0, cash:[], reused:0 };
  const check = (label, value) => {
    if (!value) row.failed_check = label;
    assert.ok(value,label);
    row.checks.push(label);
  };
  const fixture = fs.mkdtempSync(path.join(dir,"fixture-"));
  const contexts = [], pages = [], balances = [1000,1000,1000,1000];
  const questionIds = new Set();
  let seat, beta, launched = false, invite;
  const agent = new LocalAgent({port:0,stateDirectory:path.join(fixture,"device")}, {driverFactory:() => {
    let ready = false;
    return {
      hostKind:"codex",
      async connect(){ ready=true; },
      status(){ return {state:ready?"ready":"idle",runtime:{model:"synthetic",reasoning_effort:"low"}}; },
      async testAiResponse(){ row.agent_tests++; throw Error("private_test"); },
      async evaluate({modelContext:c}) {
        const n=c.room.hand_index;
        row.calls.push(n);
        const q=pendingQuestion(c);
        check("第 "+n+" 手只处理本席本人本次提问", c.room.room.game_id===game && c.seat_id===seat &&
          !!q && !questionIds.has(q.id) && n===[1,2,8][row.calls.length-1]);
        questionIds.add(q.id);
        return {output:{kind:"public_speech",text:reply(n)}};
      },
      async close(){ ready=false; return {cleanup_ok:true}; }
    };
  }});
  async function enter(i, create=false) {
    row.phase="entry-"+i;
    const p=pages[i], kind=create?"create":"join";
    if (!await p.isVisible("#"+kind+"-form")) await p.click("#route-"+kind);
    if (!create) await p.fill("#join-code",invite);
    else { await p.selectOption("#create-game",game); await p.selectOption("#create-max-seats","3"); }
    await p.fill("#"+kind+"-player",["春山","晚风","松月","清河"][i]);
    await p.click("#"+kind+"-form [type=submit]");
    if (i!==0) await p.check("#scope-without-ai");
    await p.click("#scope-accept");
    await p.waitForSelector("#scope-gate",{state:"hidden"});
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.some(s=>s.is_viewer));
    if (create) invite=await p.textContent("#invite-code");
    if (i===0) await readyAgent(p);
    balances[i]-=200;
    return (await snapshot(p)).me;
  }
  async function leave(i) {
    row.phase="leave-"+i;
    const p=pages[i], amount=(await snapshot(p)).ledger;
    if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
    await p.click("#leave-btn");
    await p.click("#exit-confirm");
    await p.waitForSelector("#entry-view");
    balances[i]+=amount;
    await p.waitForFunction(([x,total])=>document.getElementById("cash-out-status").textContent===
      "已离桌 · 已退回 "+x+" 测试筹码 · 钱包余额 "+total,[amount,balances[i]]);
    row.cash.push({player:i,amount,total:balances[i]});
  }
  try {
    await agent.start(); launched=true;
    beta=await startBeta({walletFile:":memory:",env:{TOKENGAME_WEB_HOST:"127.0.0.1",TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:""}});
    prepareAgentWebRoot(beta,agent,fixture);
    check("临时设备与内存桌仅用独立回环端口", beta.adapter===null &&
      [beta.origin,agent.origin].every(s=>/^http:\/\/127\.0\.0\.1:\d+$/.test(s)));
    for(let i=0;i<4;i++) {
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
        if(req.method()==="POST" && u.pathname==="/v1/seats/activate") row.activations++;
        return route.continue();
      });
      const p=await ctx.newPage();
      p.on("response",async response=>{
        if (new URL(response.url()).pathname !== "/api/view" || !response.ok()) return;
        const frame = await response.json().catch(() => null);
        if (frame?.chat_unchanged && !("messages" in frame.view)) row.reused++;
      });
      p.setDefaultTimeout(9000);
      p.on("dialog", d => d.dismiss());
      pages.push(p);
      await p.goto(beta.origin);
      if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
      if (i===0) {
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
        await p.locator("#ai-usage input").last().fill("2");
        await p.getByRole("button",{name:"保存下次接入预算",exact:true}).click();
        await p.click("#nav-game");
      }
      if (i<3) await enter(i,!i);
    }
    const [a,b,c,d]=pages, core=beta.surface.orchestrator;
    const usage=()=>agent.active.runner.usage(true);
    const hidden=["PLAYER","SEAT_AI"];
    const publicAI=()=>core.ai.publicTimeline().filter(e=>e.type==="AI_PUBLIC_SPEECH");
    const original=seat=(await snapshot(a)).me;
    check("仅本人提问，单手一次，原席整场两次",usage().policy.mode==="on_request" &&
      usage().policy.per_hand===1 && usage().policy.per_session===2);
    let replacement;
    for(let n=1;n<=8;n++){
      const current=n===7?[d,b,c]:[a,b,c];
      row.phase="start-"+n;
      if([1,3,7,8].includes(n)) await all(current,p=>p.click("#ready-toggle"));
      await all(current,p=>hand(p,n,"active"));
      const first=await all(current,snapshot);
      check("第 "+n+" 手三人同时在局",first.every(v=>v.inHand && v.id===first[0].id && v.seats.length===3));
      row.phase="speech-"+n;
      if ([1,2,8].includes(n)) {
        await ask(a,row);
        await all(current,p=>p.waitForFunction(text=>JSON.parse(window.render_game_to_text()).messages
          .some(m=>m.text===text),reply(n)));
        await until(()=>usage().published===(n===2?2:1));
        await visible(b,seat,n===2?4:2,n===2?hidden:[]);
        await visible(c,seat,n===2?4:2,[]);
        if(n===1) {
          row.phase="visibility";
          await toggle(b,"ai",true);
          await visible(b,seat,2,["SEAT_AI"]);
          await toggle(b,"player",true);
          await visible(b,seat,2,hidden);
          await toggle(b,"seat",true);
          await toggle(b,"ai",false);
          await visible(b,seat,2,hidden);
          await visible(c,seat,2,[]);
          check("叠加隐藏保留占位，不改变另一页和公开原文",!(await b.textContent("#timeline")).includes(reply(1)) &&
            (await c.textContent("#timeline")).includes(reply(1)) && publicAI().length===1);
        }
      } else if (n<7) {
        await a.locator("#companion-remaining").filter({hasText:"整场预算已用完"}).waitFor();
        check("第 "+n+" 手额度用完，仍可聊天",!(await a.textContent(".reaction-toggle")).includes("问 AI"));
        const prev=usage().skipped_budget;
        await say(a,prompt);
        await until(()=>usage().skipped_budget>prev);
        await visible(b,seat,n+2,hidden);
        await visible(c,seat,n+2,[]);
        assert.equal(usage().calls,2);
      } else {
        row.phase="newcomer";
        await say(d,"新来报到");
        await visible(b,replacement,1,[]);
        await visible(b,original,8,hidden);
        check("新人占同一位置，旧消息仍隐藏，新消息能看到",replacement!==original &&
          (await b.textContent("#timeline")).includes("新来报到") && !(await b.textContent("#timeline")).includes(reply(1)));
        await toggle(b,"seat",true);
        await visible(b,replacement,1,["PLAYER"]);
        row.phase="restore";
        const old=b.locator("#timeline .bubble").filter({hasText:"恢复原席发言"});
        check("原席八条历史只留两个对应恢复入口",await old.count()===1 &&
          await b.locator(".restore-hidden button").count()===2);
        await old.scrollIntoViewIfNeeded();
        await old.screenshot({path:path.join(dir,game+"-restore.png")});
        await old.getByRole("button",{name:"恢复原席发言"}).click();
        await visible(b,original,8,["PLAYER"]);
        await visible(b,replacement,1,["PLAYER"]);
        await b.getByRole("button",{name:"恢复这位玩家"}).first().click();
        await visible(b,original,8,[]);
        await visible(b,replacement,1,["PLAYER"]);
        check("逐层恢复原席，不动新席屏蔽或其他查看者", (await b.textContent("#timeline")).includes(reply(1)) &&
          !(await b.textContent("#timeline")).includes("新来报到") && (await c.textContent("#timeline")).includes("新来报到"));
      }
      row.phase="settle-"+n;
      if ([2,6,7,8].includes(n)) {
        await all(current,p=>p.click("#sitout-toggle"));
        await all(current,p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.some(s=>s.is_viewer && s.sit_out_after_hand)));
      }
      for(let j=0;j<2;j++){
        const actor=(await snapshot(b)).actor;
        await fold(current[first.findIndex(v=>v.me===actor)],n);
        if(!j) await b.waitForFunction(old=>JSON.parse(window.render_game_to_text()).hand.actor_seat_id!==old,actor);
      }
      await all(current,p=>hand(p,n,"complete"));
      const after=await all(current,snapshot);
      const sum=after[0].seats.reduce((s,x)=>s+x.chips,0);
      check("第 "+n+" 手三页结算一致，桌上与钱包合计守恒",after.every(v=>v.id===first[0].id &&
        JSON.stringify(v.seats)===JSON.stringify(after[0].seats)) && sum+balances.reduce((s,x)=>s+x,0)===4000);
      row.hands.push({n,sum});
      if(n===2){
        row.phase="rebind";
        const previous=agent.active.runner;
        await reconnect(a);
        row.before_next=usage().calls;
        check("原席重新接入，下一手前已恢复两次消耗",agent.active.runner!==previous && usage().calls===2 &&
          usage().published===2 && usage().hand_index===2 && publicAI().length===2);
      }
      if(n===6){
        row.skipped=usage().skipped_budget;
        await leave(0);
        await until(()=>agent.active===null);
        replacement=await enter(3);
      }
      if(n===7){
        await leave(3);
        seat=await enter(0);
        check("原玩家离桌后买入新席，新的用量独立",seat!==original && seat!==replacement &&
          usage().calls===0 && usage().published===0 && row.activations===3);
      }
    }
    row.phase="final";
    check("普通心跳沿用聊天，行动区和提问额度仍随手号刷新",row.reused>=8);
    await visible(b,replacement,1,["PLAYER"]);
    check("三次合成发言只归属两次入座，没有私测或额外调用",row.calls.join(",")==="1,2,8" && !row.agent_tests &&
      publicAI().length===3 && publicAI().every((e,i)=>e.payload.seat_id===(i<2?original:seat) && e.payload.text===reply(row.calls[i])) &&
      (await all([b,c],p=>p.isHidden("#companion-meter"))).every(Boolean));
    for(const i of [0,1,2]) await leave(i);
    await until(()=>agent.active===null);
    row.total=balances.reduce((s,x)=>s+x,0);
    check("五次入桌均已退回，四个独立钱包合计四千", row.total===4000 && row.cash.length===5);
    row.phase="complete";
  } finally {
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
    report.errors.push({name:e.name,line:e.stack?.match(/companion-rotation-browser\.cjs:(\d+)/)?.[1] ?? null});
    process.exitCode=1;
  } finally {
    await browser?.close();
    report.elapsed_ms=Math.round(performance.now()-start);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify(report));
  }
}
if(require.main===module) run(process.argv[2]).catch(e=>{console.error(e.name);process.exitCode=1;});
