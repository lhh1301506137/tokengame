"use strict";

// A real loopback table and local approval, synthetic host, memory wallet.
// No machine clipboard, default assistant port, login, or model is used.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { prepareAgentWebRoot } = require("./manual-profile-browser-acceptance.cjs");
const { denyWorkers } = require("./replay-browser.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { outputDirectory } = require("./review-recovery-browser.cjs");

async function run(target) {
  const dir = outputDirectory(target);
  const temp = fs.mkdtempSync(path.join(dir,"fixture-"));
  const start = performance.now();
  const report = { result:"fail", phase:"start", checks:[], errors:[], wallet:":memory:", models:0,
    delivered:0, attempts:0, lookup:0, confirms:0, hosts:0, privateTests:0, seatActivations:0 };
  const agent = new LocalAgent({port:0,stateDirectory:path.join(temp,"device")}, {driverFactory:()=>{
    let ready=false;
    return {
      hostKind:"codex",
      async connect(){ ready=true; report.hosts++; },
      status(){return {state:ready?"ready":"idle",runtime:{model:"DO_NOT_SHARE",reasoning_effort:"low"}};},
      async testAiResponse(){ report.privateTests++; throw Error("unexpected private test"); },
      async evaluate(){ report.errors.push("evaluation"); throw Error("unexpected evaluation"); },
      async close(){ready=false;return {cleanup_ok:true};},
    };
  }});
  let browser,beta,offline=true,key,actions=0,confirmStart=0;
  const release=Promise.withResolvers(), wallet=Promise.withResolvers();
  const check=(name,ok)=>{assert.ok(ok,name);report.checks.push(name);};
  try {
    await agent.start();
    beta=await startBeta({walletFile:":memory:",env:{TOKENGAME_WEB_HOST:"127.0.0.1",TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:""}});
    const origins=[beta.origin,agent.origin];
    assert.ok(!beta.adapter && new Set(origins).size===2 && origins.every(o=>/^http:\/\/127\.0\.0\.1:\d+$/.test(o)));
    prepareAgentWebRoot(beta,agent,temp);
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking"]});
    const context=await browser.newContext({viewport:{width:1440,height:960},colorScheme:"dark",acceptDownloads:false});
    await denyWorkers(context,()=>report.errors.push("worker"));
    await context.addInitScript(()=>{
      window.testCopies=[];
      Object.defineProperty(navigator,"clipboard",{value:{async writeText(value) {
        if (window.testReject) throw new Error("unavailable");
        window.testCopies.push(value);
      }}});
    });
    context.on("page",p=>{
      p.on("pageerror",()=>report.errors.push("page"));
      p.on("download",()=>report.errors.push("download"));
    });
    await context.route("**/*",async route=>{
      const req=route.request(), u=new URL(req.url());
      if(!origins.includes(u.origin)){report.errors.push("external");return route.abort();}
      if(u.origin===agent.origin && offline) return route.abort("connectionfailed");
      if(req.method()!=="POST") return route.continue();
      if(u.pathname==="/api/player/read") await wallet.promise;
      if(u.pathname==="/v1/seats/activate") report.seatActivations++;
      if(u.pathname==="/api/room/create") {
        const body=req.postDataJSON();
        report.attempts++;
        if(report.attempts===1) {
          key=body.entry_key;
          const response=await route.fetch({maxRedirects:0});
          if(response.ok()) report.delivered++;
          return route.abort("connectionreset");
        }
        if(body.entry_key!==key || !body.without_ai) report.errors.push("changed entry");
        return route.fulfill({status:429,json:{code:"rate_limit",ok:false}});
      }
      if(u.pathname==="/api/room/receipt") report.lookup++;
      if(u.pathname==="/api/action") {
        actions++;
        if(req.postDataJSON().command==="room.confirm_public_scope" && ++report.confirms===1) {
          confirmStart=performance.now();
          await release.promise;
          return route.abort("timedout").catch(()=>{});
        }
      }
      return route.continue();
    });
    const p=await context.newPage();
    p.setDefaultTimeout(12500);
    const guide=p.locator("#connection-guide");
    const open=async()=>{
      const trigger=p.locator(".guide-link:visible").last();
      await trigger.click();
      await guide.waitFor();
      return p.innerText("#guide-list");
    };
    const close=async()=>{await p.keyboard.press("Escape");await guide.waitFor({state:"hidden"});};
    report.phase="first";
    await p.goto(beta.origin);
    if(await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
    await p.click("#nav-settings");
    const info=await open();
    check("初次未查，打开排查不连接",info.includes("未检查") && report.hosts===0);
    check("钱包未回时提示等待核对",info.includes("正在核对") && (await p.innerText("#guide-action")).includes("等待钱包"));
    await p.click("#guide-sharing > summary");
    wallet.resolve();
    await p.waitForFunction(()=>document.getElementById("player-balance").textContent==="1,000");
    await p.click("#guide-copy");
    check("钱包状态变化后，先重读固定状态且不复制旧摘要",
      (await p.innerText("#guide-result")).includes("状态已更新") && await p.evaluate(()=>testCopies.length===0));
    await close();
    check("关闭后焦点回到原按钮",await p.evaluate(()=>document.activeElement.matches(".guide-link")));
    await p.click("#agent-connect");
    await p.waitForSelector("#agent-error");
    check("助手离线给出解压包入口",(await open()).includes("未确认可用") && (await p.innerText("#guide-action")).includes("05-AI.cmd"));
    await guide.screenshot({path:path.join(dir,"offline.png")});
    await close();
    report.phase="approval";
    offline=false;
    await p.click("#agent-connect");
    await p.waitForSelector("#agent-approval-link");
    check("网页等待本机确认",(await open()).includes("等待本机确认"));
    await close();
    const opened=context.waitForEvent("page");
    await p.click("#agent-approval-link");
    const approval=await opened;
    assert.equal(new URL(approval.url()).origin,agent.origin);
    await approval.getByRole("button",{name:"允许连接",exact:true}).click();
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
    await approval.close();
    check("载体就绪仍未私测",(await open()).includes("暂无验证") && (await p.innerText("#agent-status-chip")).includes("载体已连接"));
    report.phase="share";
    await p.click("#guide-sharing > summary");
    const preview=await p.inputValue("#guide-preview");
    await p.click("#guide-copy");
    check("只复制可见的固定状态，不带载体模型、链接或会话",preview===await p.evaluate(()=>testCopies[0]) &&
      preview.split("\n").length===8 && !/DO_NOT_SHARE|\d{4}|http|[A-Za-z_-]{20}/.test(preview));
    await p.evaluate(()=>{window.testReject=true;});
    await p.click("#guide-copy");
    check("复制被拒时选中同一份摘要",await p.locator("#guide-preview").evaluate(t=>t.selectionStart===0 && t.selectionEnd===t.value.length));
    await p.evaluate(()=>{window.testReject=false;document.getElementById("guide-preview").value="changed";});
    await p.click("#guide-copy");
    check("预览被改后要求重新核对",await p.evaluate(()=>testCopies.length===1) && await p.inputValue("#guide-preview")===preview);
    await p.click("#guide-settings");
    check("前往设置不测试模型",report.privateTests===0 && report.hosts===1);
    await p.click("#nav-game");
    report.phase="preview";
    await p.click("#route-join");
    await p.fill("#join-code","m".repeat(43));
    await p.fill("#join-player","临时试玩者");
    await p.click("#join-seat");
    await p.waitForSelector("#scope-retry");
    check("无效邀请未入座，排查不跳出确认页",(await open()).includes("邀请不可用") &&
      !await p.isVisible("#guide-settings") && await p.isDisabled("#scope-accept"));
    await close();
    await p.click("#scope-decline");
    await p.click("#route-create");
    await p.fill("#create-player","临时试玩者");
    await p.click("#create-seat");
    await p.check("#scope-without-ai");
    report.phase="lost";
    await p.click("#scope-accept");
    await p.locator("#scope-accept").filter({hasText:"重试本次入座"}).waitFor();
    check("服务已建房，窗口丢失回执",report.delivered===1 && report.attempts===1);
    await p.click("#scope-accept");
    await p.locator("#scope-error").filter({hasText:"频繁"}).waitFor();
    check("限流仍保留原键和本次不用 AI 的选择",report.attempts===2 && await p.isChecked("#scope-without-ai")
      && await p.isDisabled("#scope-without-ai") && (await p.innerText("#scope-decline")).includes("查找原座位"));
    await p.setViewportSize({width:390,height:844});
    await p.emulateMedia({colorScheme:"light"});
    check("待核对优先于已连助手",(await open()).includes("入座结果待核对") && (await p.innerText("#guide-action")).includes("原座位"));
    await guide.screenshot({path:path.join(dir,"receipt.png")});
    await p.click("#guide-sharing > summary");
    await p.click("#guide-copy");
    check("小屏两种摘要均无用户输入与横向溢出",await guide.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      el.getBoundingClientRect().right<=innerWidth && testCopies.length===2 &&
      !/临时试玩者|m{43}|[0-9a-f]{8}|DO_NOT_SHARE/.test(testCopies.join(""))));
    await close();
    report.phase="receipt";
    await p.click("#scope-decline");
    await p.click("#receipt-find");
    await p.locator("#scope-accept").filter({hasText:"确认公开范围"}).waitFor();
    check("从回执找回同一席，无二次建房",report.lookup===1 && report.attempts===2);
    report.phase="confirm";
    await p.click("#scope-accept");
    await p.locator("#scope-error").filter({hasText:"不会再次买入"}).waitFor({timeout:16000});
    report.wait_ms=Math.round(performance.now()-confirmStart);
    release.resolve();
    check("真实确认超时后可重试或离桌",report.confirms===1 && report.wait_ms>=9500 &&
      await p.isEnabled("#scope-accept") && await p.isEnabled("#scope-decline"));
    check("排查识别已坐下，只需补确认",(await open()).includes("已入座 · 待确认"));
    await close();
    await p.click("#scope-accept");
    await p.waitForSelector("#scope-gate",{state:"hidden"});
    await p.waitForSelector("#ready-toggle");
    report.phase="wallet";
    const live=await open();
    check("已同步、座位明确关闭助手，打开排查未触发其他动作",live.includes("已同步") &&
      live.includes("座位已关闭 AI") && report.seatActivations===0 && report.confirms===2 && actions===2);
    await close();
    await p.click("#nav-profile");
    await p.locator("#player-balance").filter({hasText:"800"}).waitFor();
    check("初始一千扣一次买入，桌上二百",report.delivered===1 && (await p.innerText("#nav-player-stack")).includes("200"));
    await context.close();
    assert.equal(report.errors.length,0);
    report.phase="complete";
  } catch(e) {
    report.errors.push({name:e.name,line:e.stack?.match(/first-help-browser\.cjs:(\d+)/)?.[1] ?? null});
    process.exitCode=1;
  } finally {
    wallet.resolve();
    release.resolve();
    await browser?.close();
    report.cleanup=(await agent.stop()).cleanup_ok;
    await beta?.close();
    if(path.dirname(temp)===dir && path.basename(temp).startsWith("fixture-")) fs.rmSync(temp,{recursive:true,force:true});
    if(report.cleanup && !report.errors.length && report.phase==="complete") report.result="pass";
    else process.exitCode=1;
    report.elapsed_ms=Math.round(performance.now()-start);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify(report));
  }
}
if(require.main===module) run(process.argv[2]).catch(e=>{console.error(e.name);process.exitCode=1;});
