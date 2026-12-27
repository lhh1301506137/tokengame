"use strict";

// 用好友 ZIP 的牌桌、本机助手和绑定入口。仅把两个助手改到随机回环端口。
// App Server 的进程替身按真实协议应答。没有真实用户会话、宿主子进程、远端网络或付费调用。
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const {randomUUID} = require("node:crypto");
const {spawnSync} = require("node:child_process");
const {build} = require("../scripts/package-friends.cjs");
const {loadPlaywright} = require("./playwright-resolve.cjs");
const {denyWorkers} = require("./replay-browser.cjs");
const {makeRuntime} = require("./session-model-runtime.cjs");
const {outputDirectory,hand,snapshot,fold} = require("./review-recovery-browser.cjs");
const {ask,until} = require("./companion-rejoin-browser.cjs");
const {decide,playNatural}=require("./natural-session.cjs");
const {playSourceChange,checkWallet}=require("./source-change-scenario.cjs");

function unpack(dir) {
  const zip=build(dir);
  const result=process.platform==="win32"
    ? spawnSync(path.join(process.env.SystemRoot,"System32/tar.exe"),["-xf",zip.file,"-C",dir],{windowsHide:true})
    : spawnSync("unzip",["-q",zip.file,"-d",dir]);
  assert.equal(result.status,0);
  const root=path.join(dir,"TokenGold-Alpha");
  const start=require(path.join(root,"scripts/friend-start.cjs"));
  assert.equal(start.verifyPackage(root),zip.count-1);
  return {root,start,zip};
}
function prepareWeb(bundle,beta,agents,tmp) {
  // 使用解压内容的隔离副本，原始包在最后再次核验。
  for (const dir of ["web/table","src/shared","src/game"]) {
    fs.cpSync(path.join(bundle.root,dir),path.join(tmp,dir),{recursive:true});
  }
  beta.host.webRoot=path.join(tmp,"web/table");
  beta.host.setAgentPortsForTesting(agents.map(a => Number(new URL(a.origin).port)));
  for (const [i,file] of ["agent-connection.mjs","table.js"].entries()) {
    const p=path.join(beta.host.webRoot,file);
    const text=fs.readFileSync(p,"utf8");
    const target=(i?"const SECOND_AGENT_ORIGIN":"const DEFAULT_ORIGIN")+' = "http://127.0.0.1:'+(7810+i)+'";';
    assert.equal(text.split(target).length,2);
    fs.writeFileSync(p,text.replace(target,target.replace("http://127.0.0.1:"+(7810+i),agents[i].origin)));
  }
}

// 连续十手使用同一对浏览器、凭据、会话、牌桌与钱包。操作全部通过页面，
// 没有给聊天、行动或倒计时开测试通道。
const show = ["call","check","check","check","check","check","check","check"];
const seriesPlans = [
  ["fold"], show, ["raise:6","call","check","bet:4","fold"], ["call","check","bet:4","fold"],
  ["raise:8","call",...show.slice(2)], ["fold"], show, ["raise:6","fold"], ["call","check","bet:8","fold"], show,
];
async function playMoves(pages, begin, plan, row, ongoing=false) {
  for(const [step,move] of plan.entries()) {
    const [action,size]=move.split(":");
    const state=await Promise.all(pages.map(snapshot));
    const i=state.findIndex(s=>s.canAct);
    assert.ok(i!==-1 && !state[1-i].canAct && state.every(s=>s.actor===state[i].me && s.id===begin.id && !s.stale));
    const p=pages[i];
    const prior=await p.evaluate(()=>JSON.parse(window.render_game_to_text()).hand.revision);
    const button=p.locator('#action-buttons button[data-action="'+action+'"]');
    if(size) {
      await button.click();
      await p.fill("#raise-amount",size);
    }
    const [reply]=await Promise.all([
      p.waitForResponse(r=>new URL(r.url()).pathname==="/api/action" && r.request().postDataJSON().command==="hand.act"),
      size ? p.click("#raise-submit") : button.click()
    ]);
    const sent=reply.request().postDataJSON().params;
    assert.ok(reply.ok() && (await reply.json()).ok && sent.action===action && (!size || sent.amount===Number(size)));
    row.actions.push(move);
    if(ongoing || step+1<plan.length) await Promise.all(pages.map(page=>page.waitForFunction(([id,revision])=>{
      const v=JSON.parse(window.render_game_to_text());
      return v.hand?.hand_id===id && v.hand.revision===revision && v.hand.status==="active" &&
        !document.getElementById("actions").inert && !document.getElementById("action-buttons").inert;
    },[begin.id,prior+1])));
  }
}

async function run(out, mode, relay) {
  const writerSeries=mode==="--writer-series";
  const follow = mode==="--follow", series = mode==="--series" || writerSeries;
  const natural=mode==="--natural";
  const sourceChange=mode==="--source-change";
  const writerRecovery=mode==="--writer-recovery";
  if ((mode && !follow && !series && !natural && !sourceChange && !writerRecovery)
    || ((sourceChange || writerRecovery || writerSeries) && relay)) throw Error("invalid mode");
  const limit=writerSeries?5:series?seriesPlans.length:1, calls=natural?3:limit;
  const dir=outputDirectory(out), before=performance.now();
  const tmp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"tg-zip-pair-"));
  const r={driver:"synthetic-app-server",models:0,wallet:":memory:",roleB:follow?"follow-model":"game",
    phase:"unpack",checks:[],errors:[],pairings:[0,0],polls:[0,0],tests:[0,0],result:"fail"};
  const check=(message,pass)=>{if (!pass) r.failed_check=message; assert.ok(pass,message); r.checks.push(message);};
  const sources=[randomUUID(),randomUUID()], aliases=["山茶","青竹"];
  const pages=[],agents=[],states=[],tokens=[],targets=[],turns=i=>states[i].messages.filter(m=>m.method==="turn/start");
  const all=fn=>Promise.all(pages.map(fn));
  const answer=i=>aliases[i]+"的模拟搭档：好牌可以慢慢看，倒计时可不会等人。";
  const custom=i=>"私测 "+aliases[i]+"，只确认席位 "+(i+1)+"。";
  const reply=i=>"合成回执 "+aliases[i]+" ✓\n第 "+(i+1)+" 席在线。";
  let beta,browser,bundle,invite;
  const manual=async p=>{if (!await p.isVisible("#agent-instance")) await p.click("#agent-manual-connection > summary");};
  async function connect(i) {
    const p=pages[i],agent=agents[i], q=i&&follow;
    const row=s=>aliases[i]+" · "+s;
    r.phase="link-"+i;
    const {bindSession,requestTicket}=require(path.join(bundle.root,"plugins/tokengame/codex/bind-session.cjs"));
    const args=[...(q?[]:["--game"]),...(i?["--secondary"]:[]),"--table",beta.publicOrigin];
    const link=await bindSession(args,{CODEX_THREAD_ID:sources[i]},(port,data)=>{
      assert.equal(port,7810+i);
      return requestTicket(new URL(agent.origin).port,data);
    });
    tokens[i]=new URL(link).hash.split(".").at(-1);
    if(i) {
      await p.goto(beta.publicOrigin+"/?from=codex");
      if(await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
      if(!await p.isVisible("#agent-status-chip")) await p.click("#nav-settings");
      await manual(p);
      check(row("不完整链接不会默认接入 A"),await p.isHidden("#agent-connect") && !r.pairings[i]);
      await p.click("#agent-clear-session-link");
      check(row("主动放弃残缺链接，可再次选助手"),await p.isEnabled("#agent-instance") &&
        await p.isVisible("#agent-connect") && await p.evaluate(()=>!history.state?.tgSessionInstance));
      await p.fill("#agent-session-link",link);
      await p.click("#agent-import-session-link");
    } else {
      await p.goto(link);
      if(await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
      if(!await p.isVisible("#agent-status-chip")) await p.click("#nav-settings");
      await p.click("#agent-connect");
    }
    r.phase="approval-"+i;
    const [approval]=await Promise.all([p.context().waitForEvent("page"),p.click("#agent-approval-link")]);
    check(row("打开本人助手的批准页"),new URL(approval.url()).origin===agent.origin &&
      (await approval.locator("strong").first().textContent())===beta.publicOrigin);
    await approval.getByRole("button",{name:"允许连接",exact:true}).click();
    await manual(p);
    const choose=q?"#agent-manual-game-session-create":"#agent-game-session-adopt";
    await p.locator(choose).waitFor({state:"visible"});
    await approval.close();
    check(row("确认前没有创建会话或发送模型请求"),!states[i].messages.length && await p.isDisabled("#agent-clear-session-link") &&
      await p.isDisabled("#agent-session-link") && await p.inputValue("#agent-instance")===(i?"secondary":"primary"));
    if(!q) check(row("登记的会话为签发链接的那一段"),await p.textContent("#agent-adopt-session-id")===sources[i]);
    if(!q) check(row("确认前明确原聊天转发范围"),(await p.innerText("#agent-adopt-game-session")).includes("自由聊天、人格和模块不会转发"));
    r.phase="select-"+i;
    const resumes=()=>states[i].messages.filter(m=>m.method==="thread/resume");
    if(writerRecovery || (writerSeries && !i)) {
      states[i].sourceStatus="idle";
      states[i].writerThread=sources[i];
      await p.click(choose);
      await p.getByRole("button",{name:"重试此会话",exact:true}).waitFor();
      check(row("原聊天空闲仍被占用，设置页仅保留待重试的原 ID"),await p.textContent("#agent-status-chip")==="会话被占用"
        && await p.textContent("#agent-detail-host")==="Codex · 未连接" && await p.textContent("#agent-detail-game-session")==="原会话被占用"
        && (await p.textContent("#agent-game-session-state")).includes(sources[i]) && await p.isVisible("#agent-game-session-state")
        && (await p.textContent("#agent-error")).includes("空闲") && await p.isHidden("#agent-optional-test")
        && await p.isHidden("#agent-manual-connect") && await p.isEnabled("#agent-disconnect")
        && !await p.textContent("#agent-game-session-id") && !agents[i].hostConnection);
      check(row("原 ID 未进入公开视图、机器视图或页面存储"),await p.evaluate(id=>
        !JSON.stringify([window.render_game_to_text(),localStorage,sessionStorage,history.state]).includes(id)
          && !document.getElementById("table-main").textContent.includes(id),sources[i]));
      if(!i) await p.locator("#agent-wizard").screenshot({path:path.join(dir,"writer-busy.png")});
      delete states[i].writerThread;
      await p.click("#nav-profile");
      await p.click("#nav-settings");
      check(row("释放后返回设置仍等待人工选择，不自行恢复"),resumes().length===1 && await p.textContent("#agent-connect")==="重试此会话");
      if(!i) {
        await p.click("#agent-connect");
        await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
        check(row("一次手动重试连接同一会话，未沿用 AI 测试绿灯"),
          await p.textContent("#agent-game-session-id")===sources[i] && await p.isHidden("#agent-game-session-state")
          && await p.locator("#agent-progress").evaluate(n=>n.value===3) && await p.isEnabled("#agent-test-ai")
          && resumes().length===2 && resumes().every(m=>m.params.threadId===sources[i]) && r.tests[i]===0 && states[i].paid===0);
      }
    } else await p.click(choose);
    if(writerRecovery) {
      await p.click("#agent-disconnect");
      await p.locator("#agent-disconnect").waitFor({state:"hidden"});
      check(row("断开后清空待重试身份，不创建、换会话、补发或重新配对"),
        !await p.textContent("#agent-game-session-state") && !await p.textContent("#agent-game-session-id")
        && r.pairings[i]===1 && r.tests[i]===0 && states[i].paid===0 && !states[i].starts
        && resumes().length===(i?1:2) && resumes().every(m=>m.params.threadId===sources[i])
        && !agents[i].hostConnection && !agents[i].active && !agents[i].grants.size);
      return;
    }
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
    const route=await p.innerText("#agent-detail-route");
    targets[i]=await p.textContent("#agent-game-session-id");
    check(row("模型、会话名称和消息去向正确"),await p.textContent("#agent-detail-model")===states[i].settings.model &&
      (q ? targets[i]!==sources[i] && states[i].starts===1 && route.includes("只跟随原聊天")
      : targets[i]===sources[i] && states[i].starts===0 && route.includes("桌面聊天可能不会实时刷新") &&
        await p.textContent("#agent-detail-game-session")===states[i].sourceTitle));
    check(row("配对请求唯一，链接不进历史和浏览器存储"),r.pairings[i]===1 && !p.url().includes("tg-session") &&
      await p.evaluate(values=>values.every(v=>!JSON.stringify([localStorage,sessionStorage,history.state]).includes(v)),
        [tokens[i],sources[i]]) && await p.inputValue("#agent-session-link")==="");
    r.phase="test-"+i;
    states[i].holdReply=true;
    await p.fill("#agent-test-message",custom(i));
    await p.click("#agent-test-ai");
    await until(()=>r.polls[i]>0 && !!states[i].releaseReply,9000);
    check(row("仅发一次自定义原文，收到前不会亮绿"),turns(i).length===1 && turns(i)[0].params.threadId===targets[i] &&
      turns(i)[0].params.input[0].text===custom(i) && await p.isHidden("#agent-private-result") &&
      await p.isDisabled("#agent-test-ai"));
    states[i].releaseReply(reply(i));
    states[i].holdReply=false;
    await p.locator("#agent-private-result").waitFor({state:"visible"});
    check(row("本次请求和多行回复逐字独立显示，不混入另一席、耗时或载体信息"),r.tests[i]===1 && r.polls[i]>0 &&
      await p.textContent("#agent-test-sent")===custom(i) && await p.textContent("#agent-test-reply")===reply(i) &&
      !(await p.textContent("#agent-private-result")).includes(reply(1-i)) &&
      await p.locator("#agent-progress").evaluate(n=>n.value===4));
    const draft="下一条尚未发送的文字 "+aliases[i];
    await p.fill("#agent-test-message",draft);
    // Only exercise a page-local clipboard stub, never the user's clipboard.
    await p.evaluate(()=>{Object.defineProperty(navigator,"clipboard",{value:{
      writeText:async text=>{if(window.copiedReply)throw Error();window.copiedReply=text;}
    }});});
    await p.click("#agent-copy-reply");
    check(row("编辑下一条不会篡改回执，只有回复原文进入模拟剪贴板"),
      await p.textContent("#agent-test-sent")===custom(i) && await p.inputValue("#agent-test-message")===draft &&
      await p.evaluate(expected=>window.copiedReply===expected,reply(i)) && r.tests[i]===1);
    await p.click("#agent-copy-reply");
    check(row("复制失败仍能手动选择，私测原文不进机器视图或储存"),
      (await p.textContent("#agent-copy-status")).includes("手动复制") &&
      await p.evaluate(list=>list.every(s=>![window.render_game_to_text(),JSON.stringify([localStorage,sessionStorage,history.state])]
        .some(value=>value.includes(s))),[custom(i),reply(i).split("\n")[0],draft]));
    await p.locator("#agent-manual-connection").evaluate(n=>{n.open=false;});
    await p.locator("#agent-wizard").screenshot({path:path.join(dir,"assistant-"+i+".png"),
      mask:[p.locator("#agent-game-session-id,#agent-adopt-session-id")],animations:"disabled"});
    if(natural) states[i].decide=p=>decide(i,p);
    else {
      states[i].text=answer(i);
      await p.selectOption("#ai-usage select","on_request");
      await p.locator("#ai-usage input").first().fill("1");
      await p.locator("#ai-usage input").last().fill(String(limit));
      await p.getByRole("button",{name:"保存下次接入预算",exact:true}).click();
    }
    await p.click("#agent-to-game");
    r.phase="seat-"+i;
    const op=i?"join":"create";
    await p.click("#route-"+op);
    if(i) await p.fill("#join-code",invite);
    else {await p.selectOption("#create-game","holdem");await p.selectOption("#create-max-seats","2");}
    await p.fill("#"+op+"-player",aliases[i]);
    // Observe the first actionable state, without waiting for the expected text.
    const firstReady=await p.evaluateHandle(()=>{
      const gate=document.querySelector("#scope-gate"), accept=document.querySelector("#scope-accept");
      const help=document.querySelector("#scope-ai-help"), result={};
      const observer=new MutationObserver(()=>{
        if(accept.disabled || !accept.checkVisibility()) return;
        result.visible=help.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
          help.getBoundingClientRect().height>0;
        result.text=help.innerText;
        observer.disconnect();
      });
      observer.observe(gate,{subtree:true,attributes:true,childList:true,characterData:true});
      return result;
    });
    await p.click("#"+op+"-form [type=submit]");
    await p.locator("#scope-accept:enabled").waitFor({state:"visible"});
    if(i) {
      check(row("邀请码核对时确认按钮可见但不可用，不显示旧预算也不抢先入座"),
        r.preview_wait?.visible && r.preview_wait.disabled && r.preview_wait.optionHidden && r.join_requests===0);
    }
    const {visible,text:budget=""}=await firstReady.jsonValue();
    await firstReady.dispose();
    const observed={visible:visible===true,standard:budget.includes("标准房 8 条"),
      speeches:budget.includes("最多发言 "+(natural?3:1)+" 条"),silence:budget.includes("沉默也占评估次数")};
    (r.first_enabled??=[]).push(observed);
    check(row("首次可确认落座时已展示评估、发言限制和沉默计次"),Object.values(observed).every(Boolean));
    await p.click("#scope-accept");
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
    if(i) check(row("本人确认后才提交一次加入请求"),r.join_requests===1);
    if(!i) invite=await p.textContent("#invite-code");
    check(row("正常入座，无额外测试或自动评估"),turns(i).length===1 && !!agent.active);
  }
  async function release() {
    r.phase="release";
    for(const [i,p] of pages.entries()){
      if(!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
      await p.click("#leave-btn");await p.click("#exit-confirm");await p.waitForSelector("#entry-view");
      if(sourceChange) await checkWallet(p,i,r,check);
      await p.click("#nav-settings");
      await p.click("#agent-disconnect");
      await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.state==="disconnected");
      await manual(p);
      check(aliases[i]+" · 断开后原链接不能再次发起配对",await p.isHidden("#agent-connect") &&
        await p.isEnabled("#agent-clear-session-link"));
      await p.click("#agent-clear-session-link");
      check(aliases[i]+" · 退出指定会话，不会擅自切换、重连、测试或保留原回复",
        await p.isEnabled("#agent-instance") && await p.isVisible("#agent-connect") &&
        !await p.textContent("#agent-detail-route") && !await p.textContent("#agent-game-session-id") &&
        !(await p.textContent("#agent-private-result")).trim() &&
        await p.locator("#agent-test-message").evaluate(n=>!!n.value&&n.value===n.defaultValue) &&
        states[i].paid===calls+1 && r.pairings[i]===1 &&
        !agents[i].active && !agents[i].grants.size);
    }
    check("解压内容未改动，两个助手未互访，未下载或访问外部网址",
      bundle.start.verifyPackage(bundle.root)===r.package.files-1 && !r.errors.length);
    if(sourceChange) check("双方离桌后测试钱包总额守恒",r.balances[0]+r.balances[1]===2000);
  }
  try{
    bundle=unpack(dir);
    r.package={sha256:bundle.zip.sha256,files:bundle.zip.count,version:bundle.start.packageVersion};
    const fromBundle=file=>require(path.join(bundle.root,file));
    r.phase="start";
    beta=await bundle.start.startTable({port:0,walletFile:":memory:",origin:relay?.origin});
    relay?.forwardTo(beta.origin);
    const {LocalAgent}=fromBundle("src/agent/server.cjs");
    const {configuredDriverFactory}=fromBundle("src/run-agent.cjs");
    const {createCodexAppServerClient}=fromBundle("src/host/codex-app-server-client.cjs");
    for(const [i,id] of sources.entries()){
      const {state,factory}=makeRuntime(id,configuredDriverFactory,createCodexAppServerClient);
      if(sourceChange && i===0) state.changeSourcesBeforeReply=true;
      state.settings.model="synthetic-seat-"+(i+1);
      state.sourceTitle="演练专用 · "+aliases[i];
      states.push(state);
      const agent=new LocalAgent({port:0,stateDirectory:path.join(tmp,"agent-"+i)},{driverFactory:factory});
      agents.push(agent);
      await agent.start();
    }
    const origins=[beta.origin,...agents.map(a=>a.origin)];
    check("压缩包内核和两个独立本机助手均在随机回环端口",new Set(origins).size===3 && origins.every(s=>
      /^http:\/\/127\.0\.0\.1:\d+$/.test(s) && ![7802,7810,7811].includes(Number(new URL(s).port))));
    prepareWeb(bundle,beta,agents,tmp);
    const args=["--disable-background-networking"];
    // Only this disposable loopback test certificate is trusted by the isolated browser.
    if (relay) args.push("--ignore-certificate-errors-spki-list="+relay.spki);
    browser=await loadPlaywright().chromium.launch({headless:true,args});
    for(const i of [0,1]){
      const context=await browser.newContext({viewport:{width:i?1280:1440,height:i?800:900},acceptDownloads:false});
      context.setDefaultTimeout(11000);
      await denyWorkers(context,()=>r.errors.push("worker"));
      if(i) r.join_requests=0;
      context.on("page",p=>{p.on("pageerror",()=>r.errors.push("page"));p.on("download",()=>r.errors.push("download"));});
      await context.route("**/*",async route=>{
        const req=route.request(),u=new URL(req.url());
        if(![beta.publicOrigin,agents[i].origin].includes(u.origin)){r.errors.push("origin");return route.abort();}
        if(i && req.method()==="POST" && u.origin===beta.publicOrigin) {
          if(u.pathname==="/api/room/join") r.join_requests++;
          // Inspect once while the preview cannot have arrived yet. The original
          // request is forwarded below without changing its body or reply.
          if(u.pathname==="/api/room/preview" && !r.preview_wait) {
            r.preview_wait=await pages[i].evaluate(()=>({
              visible:document.querySelector("#scope-accept").checkVisibility(),
              disabled:document.querySelector("#scope-accept").disabled,
              optionHidden:!document.querySelector("#scope-ai-option").checkVisibility(),
            })).catch(()=>({failed:true}));
          }
        }
        if(req.method()==="POST" && u.origin===agents[i].origin){
          if(u.pathname==="/v1/pairings/begin") r.pairings[i]++;
          if(u.pathname==="/v1/game-sessions/test") r.tests[i]++;
          if(u.pathname==="/v1/game-sessions/test-status") r.polls[i]++;
        }
        return route.continue();
      });
      pages.push(await context.newPage());
      await connect(i);
    }
    if(writerRecovery) {
      check("两页只访问各自的回环助手与牌桌，未改解压内容",bundle.start.verifyPackage(bundle.root)===r.package.files-1 && !r.errors.length);
      r.phase="complete";
      return;
    }
    r.phase="questions";
    r.hands=[];
    // 两页同机。只记发言序号和第一次进入聊天可见区的帧时间，不采集正文。
    await all(p=>p.evaluate(()=>{
      const list=document.getElementById("timeline"), seen=window.visibleSpeech=new Map();
      function capture(){
        const bounds=list.getBoundingClientRect();
        for (const item of list.querySelectorAll('.bubble[data-speaker="SEAT_AI"]')) {
          if (seen.has(item._seq)) continue;
          const text=item.querySelector(".bubble-text");
          if (!text) continue;
          const rect=text.getBoundingClientRect();
          if (rect.height>0 && rect.width>0 && rect.left>=0 && rect.right<=innerWidth+1 &&
              rect.top>=Math.max(0,bounds.top)-1 && rect.bottom<=Math.min(innerHeight,bounds.bottom)+1 &&
              text.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2))) {
            seen.set(item._seq,Date.now());
          }
        }
        requestAnimationFrame(capture);
      }
      requestAnimationFrame(capture);
    }));
    await all(p=>p.click("#ready-toggle"));
    const events=()=>beta.surface.orchestrator.ai.publicTimeline().filter(e=>e.type==="AI_PUBLIC_SPEECH");
    if(sourceChange) {
      await playSourceChange({pages,agents,states,beta,targets,turns,answer,events,check,report:r,
        play:(begin,row)=>playMoves(pages,begin,show,row)});
      await release();
      r.phase="complete";
      return;
    }
    const lines=["TokenGold 同桌核对 v1 · 德州扑克"];
    let prior=null;
    for(let h=1;h<=limit;h++) {
      const last=h===limit, tag="第"+h+"手 · ";
      const row={hand:h,actions:[],meter_wait_ms:[]};
      r.hands.push(row);
      r.phase="deal-"+h;
      await all(p=>hand(p,h,"active"));
      const initial=await all(snapshot);
      const dealer=await all(p=>p.evaluate(()=>{
        const seats=JSON.parse(window.render_game_to_text()).seats;
        return seats.find(s=>s.is_dealer && s.is_small_blind)?.seat_id;
      }));
      row.dealer=initial.findIndex(s=>s.me===dealer[0])+1;
      check(tag+"双方进入同一手，庄位和首次行动轮转正确",row.dealer>0 && dealer[0]===dealer[1] &&
        initial[0].id===initial[1].id && initial[0].me!==initial[1].me && initial.every(s=>s.actor===dealer[0]) &&
        (!prior || (prior.dealer!==row.dealer && prior.id!==initial[0].id && prior.seats.every((s,i)=>s.id===initial[i].me))) &&
        targets[0]!==targets[1] && states.every(s=>natural ? s.paid===1||s.paid===2 : s.paid===h));
      const speech=i=>series?"第"+h+"手，"+answer(i):answer(i);
      let position=initial;
      if(natural) {
        position=await playNatural({pages,agents,initial,turns,events,row,report:r,check,
          move:action=>playMoves(pages,initial[0],[action],row,true)});
      } else {
        for(const i of [0,1]) states[i].text=speech(i);
        r.phase="ask-"+h;
        await all(p=>ask(p,r));
        await until(()=>events().length>=2*h,12000);
      }
      const current=events().filter(e=>e.payload.hand_index===h);
      assert.equal(current.length,2);
      if (!natural) {
        const log=beta.surface.orchestrator.ai.events;
        row.response=initial.map(s=>{
          const answer=current.find(e=>e.payload.seat_id===s.me);
          const question=log.find(e=>e.sequence===answer.payload.question_sequence);
          const starts=log.filter(e=>e.type==="SEAT_AI_EVALUATION_STARTED" && e.payload.seat_id===s.me);
          const pos=starts.findIndex(e=>e.payload.turn_id===answer.payload.turn_id);
          const started=starts[pos], prior=starts[pos-1];
          assert.ok(question?.type==="PLAYER_PUBLIC_SPEECH" && question.payload.seat_id===s.me &&
            question.payload.hand_index===h && question.sequence<started?.sequence && started.sequence<answer.sequence);
          return {queue_ms:started.at-question.at, evaluation_ms:answer.at-started.at,
            previous_start_gap_ms:prior?started.at-prior.at:null,
            earlier_same_hand:starts.slice(0,pos).filter(e=>e.payload.hand_index===h).length};
        });
        check(tag+"只在提问时回答 · 两席未为无关事件空跑冷却",
          row.response.every(r=>r.earlier_same_hand===0 && (r.previous_start_gap_ms===null || r.previous_start_gap_ms>=5000)));
      }
      const published=current.map(e=>({text:e.payload.text,seat:e.payload.seat_id}));
      for(const i of [0,1]) {
        const requests=turns(i).slice(1).map(turn=>turn.params);
        check(tag+aliases[i]+" · 仅用本人会话，私测未混入牌局",requests.length===(natural?3:h) &&
          requests.every(turn=>turn.threadId===targets[i] && turn.model===states[i].settings.model &&
            ![custom(0),custom(1),reply(0),reply(1),...tokens].some(s=>JSON.stringify(turn).includes(s))) &&
          published.some(e=>e.seat===initial[i].me&&(natural || e.text===speech(i))));
      }
      r.phase="readback-"+h;
      row.visible_ms=[];
      await all(async(p,i)=>{
        await p.waitForFunction(expected=>{
          const list=Array.from(document.querySelectorAll('#timeline .bubble[data-speaker="SEAT_AI"]'))
            .filter(n=>expected.some(e=>e.text===n.querySelector(".bubble-text")?.textContent));
          return list.length===2 && list.every((n,k)=>n.dataset.seatId===expected[k].seat &&
            n.querySelector(".bubble-text")?.textContent===expected[k].text && n.getClientRects().length>0);
        },published);
        const ids=current.map(e=>e.sequence);
        await p.waitForFunction(seq=>seq.every(id=>window.visibleSpeech.has(id)),ids,{timeout:4000});
        row.visible_ms[i]=(await p.evaluate(seq=>seq.map(id=>window.visibleSpeech.get(id)),ids)).map((at,j)=>at-current[j].at);
        check(tag+aliases[i]+" · 两条公开回复均进入本页可见区",row.visible_ms[i].every(n=>Number.isInteger(n)&&n>=0));
        const at=performance.now(), count=natural?"3/30":h+"/"+limit;
        await p.waitForFunction(([count,label])=>document.querySelector("#companion-remaining")?.textContent===label &&
          document.querySelector("#seat-usage-link")?.textContent.includes(count) &&
          Array.from(document.querySelectorAll(".seat-ai-row .ai-status")).some(n=>n.textContent==="本手已发言"),
          [count,!natural&&last?"整场预算已用完":"本手预算已用完"],{timeout:4500});
        row.meter_wait_ms[i]=Math.round(performance.now()-at);
        check(tag+aliases[i]+" · 默认署名分清自己和对方，刷新预算后头像仍在",
          await p.evaluate(peer=>[...document.querySelectorAll("#seats .seat")].every(seat=>{
            const row=seat.querySelector(".seat-ai-row"), name=row.querySelector(".ai-name");
            return name.textContent===(seat.dataset.viewer==="true"?"我的搭档":peer+" 的搭档") &&
              row.querySelectorAll(".table-companion").length===1 && row.querySelector(".ai-avatar").hidden;
          }),aliases[1-i]));
        check(tag+aliases[i]+" · 本机核对为 "+count+"，无额外调用",states[i].paid===(natural?4:h+1) && r.tests[i]===1);
        const after=await snapshot(p);
        check(tag+aliases[i]+" · 两席发言按权威顺序出现，出牌权与时限不变",after.id===initial[i].id &&
          after.status==="active" && after.actor===position[i].actor && after.deadline===position[i].deadline);
        if(last) await p.screenshot({path:path.join(dir,"table-"+i+".png"),animations:"disabled",
          maskColor:"#34473e",mask:[p.locator("#invite-code,.seat-hole,#player-id,#agent-game-session-id")]});
      });
      r.meter_wait_ms=row.meter_wait_ms;
      r.phase="play-"+h;
      if(last) {
        await pages[0].click("#sitout-toggle");
        await pages[0].waitForFunction(()=>document.getElementById("sitout-toggle").textContent.includes("已排定"));
      }
      if(natural) await playMoves(pages,initial[0],show.slice(2),row);
      else if(series) await playMoves(pages,initial[0],seriesPlans[h-1],row);
      else {
        await fold(pages[initial.findIndex(s=>s.canAct)],1);
        row.actions.push("fold");
      }
      r.phase="settle-"+h;
      await all(p=>hand(p,h,"complete"));
      const settled=await all(snapshot);
      const review=beta.surface.orchestrator.projection().last_review;
      assert.equal(review.hand_index,h);
      const seats=initial.map(s=>review.seats.find(a=>a.seat_id===s.me));
      assert.deepEqual(review.actions.filter(s=>s.action).map(s=>s.action),row.actions.map(m=>m.split(":")[0]));
      assert.ok(review.actions.every(a=>!a.automatic));
      check(tag+"两页结算与权威筹码相同，承接上手且总量守恒",
        seats.every((s,i)=>s.start===(prior?prior.seats[i].end:200) && s.net===s.end-s.start) &&
        settled.every(s=>s.id===initial[0].id && s.seats.reduce((sum,v)=>sum+v.chips,0)===400 &&
          seats.every(v=>s.seats.find(t=>t.id===v.seat_id)?.chips===v.end)));
      const order=published.map(e=>seats.find(s=>s.seat_id===e.seat).seat);
      const balances=[...seats].sort((a,b)=>a.seat-b.seat).map(s=>s.seat+"席 "+s.start+"→"+s.end).join("，");
      lines.push("第"+h+"手 | "+balances+" | AI "+order.join(" "));
      row.end=seats.map(s=>s.end);
      row.order=order;
      prior={dealer:row.dealer,id:initial[0].id,seats:seats.map(s=>({id:s.seat_id,end:s.end}))};
    }
    check("整场两席评估数、公开数和可见手数一致",events().length===2*limit && r.hands.length===limit &&
      states.every(s=>s.paid===calls+1));
    r.phase="crosscheck";
    const expected=lines.join("\n");
    const records=await all(async (p,i)=>{
      await p.click("#open-review");
      await p.click("#review-check > summary");
      await p.evaluate(()=>{navigator.clipboard.writeText=async s=>{window.reviewCopy=s;};});
      await p.click("#check-copy");
      await p.waitForFunction(()=>!!window.reviewCopy);
      const copied=await p.evaluate(()=>window.reviewCopy);
      check(aliases[i]+" · 复制内容严格等于权威手号、各席筹码和发言顺序",copied===expected &&
        await p.inputValue("#check-local")===expected);
      return copied;
    });
    await all(async (p,i)=>{
      const other=records[1-i];
      await p.fill("#check-peer",other);
      await p.click("#check-compare");
      check(aliases[i]+" · 和另一页互换核对单，正确识别全席及筹码",
        await p.locator('#check-rows tr[data-state="complete"]').count()===limit &&
        (await p.textContent("#check-rows")).includes("全席可见"));
      if(i===0) await p.locator("#review-check").screenshot({path:path.join(dir,"checks.png"),animations:"disabled"});
      await p.fill("#check-peer",other.replace(/AI .+$/,"AI 无"));
      check(aliases[i]+" · 编辑后不保留旧核对结果",await p.isHidden("#check-results"));
      await p.click("#check-compare");
      check(aliases[i]+" · 一方未见时只标记发言差异",await p.locator('#check-rows tr[data-state="difference"]').count()===1 &&
        (await p.textContent("#check-rows")).includes("结算相同顺序不同"));
      const reopen = await p.evaluate(()=>{
        document.getElementById("review-close").click();
        document.getElementById("open-review").click();
        return document.getElementById("hand-review").open && !document.getElementById("review-check").open &&
          !document.getElementById("check-peer").value && !document.getElementById("check-rows").childElementCount;
      });
      check(aliases[i]+" · 同步关闭再打开不残留好友输入或结果",reopen);
      await p.click("#review-check > summary");
      await p.fill("#check-peer","未授权材料-不是核对单");
      await p.click("#check-compare");
      check(aliases[i]+" · 意外粘贴的其他材料不回显",await p.inputValue("#check-peer")==="" &&
        (await p.textContent("#check-status")).includes("完整核对单") && !(await p.textContent("#review-check")).includes("未授权材料"));
      await p.fill("#check-peer",other);
      await p.click("#check-compare");
      await p.click("#review-close");
      await p.waitForFunction(()=>document.getElementById("check-peer").value==="");
      check(aliases[i]+" · 关闭后清除现场记录，粘贴内容未入储存",await p.evaluate(()=>!document.getElementById("check-local").value &&
        !document.getElementById("check-rows").childElementCount && !JSON.stringify([localStorage,sessionStorage,history.state]).includes("TokenGold 同桌核对")));
    });
    // The coordinator discards an empty room. Inspect the live authority
    // before releasing either seat. The relay counts through the final revoke.
    r.phase="verify-turns";
    const seatLog=beta.surface.orchestrator.ai.events;
    r.evaluations=prior.seats.map(({id})=>{
      const mine=seatLog.filter(e=>e.payload.seat_id===id);
      const starts=mine.filter(e=>e.type==="SEAT_AI_EVALUATION_STARTED");
      const outcomes=mine.filter(e=>e.type==="SEAT_AI_SILENT" || e.type==="AI_PUBLIC_SPEECH");
      return {starts:starts.length, resolved:outcomes.length,
        silent:outcomes.filter(e=>e.type==="SEAT_AI_SILENT").length,
        paired:starts.every(e=>outcomes.filter(t=>t.payload.turn_id===e.payload.turn_id && t.sequence>e.sequence).length===1)};
    });
    check("两席均无空跑的评估，静默和发布均有唯一对应的权威回合",
      r.evaluations.every(s=>s.starts===calls && s.resolved===calls && s.silent===calls-limit && s.paired));
    await release();

    if (relay) {
      r.phase="verify-https";
      r.https=relay.evidence();
      check("两页公开地址一致，双方的检查、评估与回填均走回环 HTTPS",
        beta.publicOrigin===relay.origin && beta.publicOrigin!==beta.origin && r.https.origins_verified &&
        r.https.connections===2 && r.https.commands===2*calls*2 && r.https.checks>=2 && r.https.pages>=2);
    }
    r.phase="complete";
  }catch(e){
    const line=e.stack?.match(/friend-session-browser\.cjs:(\d+)/);
    if(sourceChange) r.scenario_line=e.stack?.match(/source-change-scenario\.cjs:(\d+)/)?.[1];
    r.errors.push({name:e.name,line:line?.[1]});
    r.calls=states.map(s=>s.paid);
    r.observed=await all(async p=>p.evaluate(()=>{
      const a=JSON.parse(window.render_game_to_text()).agent_connection;
      return {state:a.state,approved:a.approved,device:a.device_driver_ready,seat:a.seat,
        progress:document.getElementById("agent-progress")?.value,
        usage:document.getElementById("seat-usage-link")?.textContent?.slice(0,80),
        remaining:document.getElementById("companion-remaining")?.textContent?.slice(0,80),
        timeline:document.querySelectorAll('#timeline .bubble[data-speaker="SEAT_AI"]').length,
        hand:document.getElementById("hand-index")?.textContent?.slice(0,8),
        error:document.getElementById("agent-error")?.textContent?.slice(0,160)};
    }).catch(()=>null));
  }finally{
    try{await browser?.close();}catch{r.errors.push("browser cleanup");}
    for(const agent of agents)try{if(!(await agent.stop()).cleanup_ok) r.errors.push("agent cleanup");}
    catch{r.errors.push("agent stop");}
    try{await beta?.close();}catch{r.errors.push("table cleanup");}
    try{
      assert.equal(path.dirname(fs.realpathSync(tmp)),fs.realpathSync(os.tmpdir()));
      assert.match(path.basename(tmp),/^tg-zip-pair-\w{6}$/);
      fs.rmSync(tmp,{recursive:true,force:true,maxRetries:2});
    }catch{r.errors.push("tmp cleanup");}
    if(!r.errors.length && r.phase==="complete") r.result="pass";
    r.elapsed_ms=Math.round(performance.now()-before);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(r,null,2)+"\n",{flag:"wx"});
    console.log(r.phase,r.result,r.checks.length,r.elapsed_ms);
    if(r.result!=="pass") process.exitCode=1;
  }
}
if(require.main===module)run(process.argv[2],process.argv[3]).catch(e=>{console.error(e.name);process.exitCode=1;});
module.exports = {unpack, run};
