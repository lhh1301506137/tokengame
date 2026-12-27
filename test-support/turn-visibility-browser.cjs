"use strict";
// Two isolated players. No actual model, device binding, or persisted wallet.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");

async function main() {
  const parent = path.resolve(__dirname, "../artifacts/turn-visibility");
  fs.mkdirSync(parent, {recursive:true});
  const dir = fs.mkdtempSync(path.join(parent,"browser-"));
  console.log(dir);
  const out = {result:"fail", checks:[], errors:[], geometry:{}, external:0, model_calls:0, wallet:":memory:"};
  const started = performance.now();
  let browser, beta, phase = "start";
  const pages = [];
  const check = (name, ok) => {assert.ok(ok, name);out.checks.push(name);};
  const together = fn => Promise.all(pages.map(fn));
  const shot = async (p,name) => p.screenshot({path:path.join(dir,name+".png"), animations:"disabled",
    mask:[p.locator("#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole [data-rank]")]});
  const action = (p,type) => p.locator('#action-buttons [data-action="'+type+'"]');
  const say = async (p,text) => {
    await p.fill("#say-text",text);
    await p.click("#say-submit");
    await together(v=>v.waitForFunction(msg=>document.querySelector("#timeline").textContent.includes(msg),text));
  };
  const measure = async (p,label) => out.geometry[label] = await p.evaluate(() => {
    const boxes = {};
    for (const id of ["actions","action-buttons","action-deadline","table-main","timeline-title","say-submit",
        "return-to-action","raise-submit","turn-return","recovery-notice","sync-notice"]) {
      const n = document.getElementById(id);
      if (!n?.getClientRects().length) continue;
      const r=n.getBoundingClientRect();
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      boxes[id]={ top: Math.round(r.top), bottom:Math.round(r.bottom), inside:r.top>=-1&&r.bottom<=innerHeight+1&&
        r.left>=-1&&r.right<=innerWidth+1&&n.contains(hit) };
    }
    return {boxes, fits:document.documentElement.scrollWidth<=innerWidth+1};
  });
  const draft="这条草稿还没有发送";
  try {
    beta=await startBeta({env:{TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:"",TOKENGAME_REMOTE_WAKE:"0",TOKENGAME_COMMAND_ORIGIN:""},walletFile:":memory:"});
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking","--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
    for (const width of [390,360]) {
      const ctx=await browser.newContext({viewport:{width,height:640}});
      await ctx.route("**/*", route=>{
        const url = new URL(route.request().url());
        if (url.origin===beta.publicOrigin && !url.pathname.startsWith("/api/model/")) return route.continue();
        out.external++;
        return route.abort();
      });
      const p=await ctx.newPage();pages.push(p);
      await p.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
        value: { async writeText(value) { window.testClip = value; } },
      }));
      p.on("pageerror",e=>out.errors.push(e.message));
      p.setDefaultTimeout(10000);
      await p.goto(beta.publicOrigin+"/?room="+(pages.length===1?"create":"join"));
      if(await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
    }
    const [a,b]=pages;
    phase="enter";
    await a.selectOption("#create-max-seats","4");
    await a.fill("#create-player","春山");await a.click("#create-form [type=submit]");await a.check("#scope-without-ai");await a.click("#scope-accept");
    await a.locator("#invite-code").waitFor();
    await a.click("#copy-invite");
    const code=await a.evaluate(()=>window.testClip);
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(code));
    await b.fill("#join-player","晚风");await b.fill("#join-code",code);
    await b.click("#join-form [type=submit]");await b.check("#scope-without-ai");await b.click("#scope-accept");
    await together(p=>p.waitForFunction(()=>document.querySelector("#room-occupancy").textContent==="2 / 4"));
    phase="opening";
    await say(a,"开局之前");
    await together(p=>p.click("#ready-toggle"));
    await together(p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).hand?.status==="active"));
    const first=await action(a,"call").isVisible()?a:b, next=first===a?b:a;
    const opening = await together(p=>p.evaluate(()=>({
      retained:document.querySelector("#timeline").textContent.includes("开局之前"),
      attached:document.querySelector("#seats").textContent.includes("开局之前"),
      labeled:document.querySelector("#timeline").textContent.includes("开局前")
    })));
    out.opening=opening;
    check("开局前发言只留在双方历史并标记手号",opening.every(m=>m.retained&&!m.attached&&m.labeled));
    phase="turn-in-chat";
    await say(first,"来看看这手牌");
    await next.click("#open-table-chat");
    await next.fill("#say-text",draft);
    await action(first,"call").click();
    await action(next,"check").waitFor({state:"visible"});
    await next.waitForTimeout(150);
    await measure(next,"chat");await shot(next,"chat");
    check("小盲跟注后聊天提醒显示可过牌",await next.innerText("#turn-context")==="翻牌前 · 可过牌");
    check("轮到本人仍保留输入焦点、未发文字和发送入口",await next.evaluate(expected=>
      document.activeElement.id==="say-text"&&document.activeElement.value===expected,draft)&&
      out.geometry.chat.boxes["say-submit"].inside && await next.locator('#return-to-action[data-turn="mine"]').isVisible());
    check("两页只标注当手消息为第 1 手",(await together(p=>p.locator(".bubble-hand").allTextContents()))
      .every(m=>m.join("|")==="开局前|第 1 手"));
    await next.click("#return-to-action");
    await measure(next,"return");await shot(next,"return");
    await action(next,"raise").click();
    await next.fill("#raise-amount","8");
    await next.click("#open-table-chat");
    await next.locator("#say-text").focus();
    await next.click("#return-to-action");
    await measure(next,"sizing");await shot(next,"sizing");
    check("返回后焦点和加注草稿保留，确认按钮完整可见",await next.evaluate(()=>
      document.activeElement.id==="actions"&&document.getElementById("raise-amount").value==="8")&&
      out.geometry.sizing.boxes["raise-submit"].inside&&out.geometry.return.boxes["action-buttons"].inside);
    phase="offline";
    await first.context().setOffline(true);
    await first.locator("#sync-notice").waitFor();
    check("断线期间移除旧行动与气泡提示",await first.isHidden("#action-deadline")&&await first.isHidden("#turn-context")&&
      await first.isHidden(".seat-bubble-text")&&await first.isVisible('#return-to-action[data-turn="syncing"]'));
    await shot(first,"offline");
    await next.click("#raise-submit");
    await action(next,"raise").waitFor({state:"hidden"});
    await first.context().setOffline(false);
    await action(first,"call").waitFor();
    await first.waitForTimeout(250);
    await measure(first,"resumed");await shot(first,"resumed");
    check("离线时对手加注，恢复后显示实际跟注额",await first.innerText("#turn-context")==="翻牌前 · 跟注 6");
    out.recovery=await first.evaluate(()=>document.querySelector("#recovery-notice")?.textContent??"");
    check("同一手未发送的文字保持原样", await next.inputValue("#say-text")===draft);
    check("聊天时能看见行动归属与余时",!!out.geometry.chat.boxes["turn-return"]?.inside);
    check("恢复后可核对底池",/底池 \d+ → \d+ · 轮到你/.test(out.recovery));
    check("恢复后显示净变动且操作可用",out.recovery==="已恢复 · 底池 4 → 10 · 轮到你"&&
      await action(first,"call").isEnabled()&&await first.isVisible("#recovery-notice"));
    phase="short-window";
    for (const [width,height] of [[320,568],[844,390],[390,640]]) {
      await first.setViewportSize({width,height});
      await first.click("#open-table-chat");
      const chat=await measure(first,"chat-"+width);
      check(width+" 牌桌对话与行动提醒不溢出",chat.fits&&chat.boxes["say-submit"].inside&&
        chat.boxes["return-to-action"].inside&&chat.boxes["timeline-title"].inside);
      await first.click("#return-to-action");
      const play=await measure(first,"play-"+width);
      check(width+" 返回后行动和恢复提示在视窗内",play.fits&&play.boxes["action-buttons"].inside&&
        play.boxes["action-deadline"].inside&&play.boxes["recovery-notice"].inside);
    }
    phase="timeout";
    await first.click("#open-table-chat");
    await first.fill("#say-text","等我想想");
    await first.locator('#return-to-action[data-turn="urgent"]').waitFor({timeout:35000});
    await shot(first,"urgent");
    check("最后五秒提示不抢输入焦点",await first.evaluate(()=>document.activeElement.id==="say-text"&&
      /轮到你 · [1-5] 秒/.test(document.querySelector("#turn-return").textContent)));
    await first.context().setOffline(true);
    await first.locator("#sync-notice").waitFor();
    await next.waitForFunction(()=>JSON.parse(window.render_game_to_text()).hand?.status==="complete");
    await first.context().setOffline(false);
    await first.locator("#recovery-notice").waitFor();
    out.settlement=await first.innerText("#recovery-notice");
    await first.click("#return-to-action");
    await shot(first,"missed");
    check("真实超时后按复盘识别本人自动弃牌与净输",out.settlement==="已恢复 · 第 1 手自动弃牌，净输 2");
    check("撤下行动提示，草稿未发送",await first.inputValue("#say-text")==="等我想想"&&await first.isHidden("#turn-context")&&
      await first.isVisible('#return-to-action[data-turn="waiting"]')&&!(await next.innerText("#timeline")).includes("等我想想"));
    phase="next-hand";
    await together(p=>p.waitForFunction(()=>document.querySelector("#hand-index").textContent==="2"));
    check("下一手撤下旧结算提示，上一手对话手号不变",await first.isHidden("#recovery-notice")&&
      (await first.locator(".bubble-hand").allTextContents()).join("|")==="开局前|第 1 手");
    check("没有外部请求和浏览器错误",out.external===0&&!out.errors.length);
    out.result="pass";
  } catch(error) {
    out.errors.push({phase,message:error.message.slice(0,420)});
    for (const [i,p] of pages.entries()) await shot(p,"failure-"+i).catch(()=>{});
    process.exitCode=1;
  } finally {
    await browser?.close();await beta?.close();
    out.wall_ms=Math.round(performance.now()-started);
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(out,null,2)+"\n",{flag:"wx"});
    console.log({result:out.result,checks:out.checks.length,errors:out.errors});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
