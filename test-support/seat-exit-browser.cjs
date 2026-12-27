"use strict";

// Two normal browser seats. No model or persistent wallet. One local offline
// interval checks that the open confirmation cannot quote a stale refund.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const both = (pages, fn) => Promise.all(pages.map(fn));
const waitText = (p, id, word) => p.waitForFunction(([id, word]) =>
  document.getElementById(id).textContent.includes(word), [id, word]);
const hand = (p, status) => p.waitForFunction(status => {
  const v = JSON.parse(window.render_game_to_text());
  return v.room?.hand_index === 1 && v.hand?.status === status;
}, status);

async function main({play, desktopTurn = false} = {}) {
  const root = path.resolve(__dirname, desktopTurn ? "../artifacts/desktop-turn" :
    play ? "../artifacts/local-choice" : "../artifacts/seat-exit");
  fs.mkdirSync(root, {recursive:true});
  const dir = fs.mkdtempSync(path.join(root, "browser-"));
  console.log(dir);
  const t0 = performance.now(), pages = [];
  const data = {result:"fail",phase:"init",wallet:":memory:",real_models:0,views:[0,0],
    releases:[0,0],actions:[[],[]],blocked:0,checks:[],errors:[],pictures:[]};
  const check = (label, value) => { assert.ok(value, label); data.checks.push(label); };
  let beta, browser, invite;
  async function open(p) {
    if (!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
    await p.click("#leave-btn");
    await p.waitForSelector("#seat-exit:modal");
  }
  async function shot(p, name) {
    const file = name + ".png";
    const size = await p.locator("#seat-exit").evaluate(n => {
      const rect = n.getBoundingClientRect(), button = n.querySelector("#exit-confirm").getBoundingClientRect();
      return n.scrollWidth <= n.clientWidth + 1 && rect.left >= 0 && rect.right <= innerWidth &&
        rect.top >= 0 && rect.bottom <= innerHeight && button.bottom <= innerHeight;
    });
    check(name + " 弹窗及确认按钮在视口内，无横向溢出",size);
    await p.locator("#seat-exit").screenshot({path:path.join(dir,file),animations:"disabled"});
    data.pictures.push(file);
  }
  async function enter(p, i) {
    const kind = i ? "join" : "create";
    await p.goto(beta.publicOrigin + "/?room=" + kind);
    if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
    if (i) await p.fill("#join-code", invite);
    else {
      await p.selectOption("#create-game", "holdem");
      await p.selectOption("#create-max-seats", "2");
    }
    await p.fill("#" + kind + "-player", i ? "小雨" : "青山");
    await p.click("#" + kind + "-form [type=submit]");
    await p.check("#scope-without-ai");
    await p.click("#scope-accept");
    await p.waitForSelector("#scope-gate",{state:"hidden"});
    await waitText(p,"room-occupancy",(i+1) + " / 2");
    if (!i) invite = await p.textContent("#invite-code");
    check(kind + " 正常入桌，使用测试筹码且 AI 已关闭", await p.evaluate(() => {
      const me = JSON.parse(window.render_game_to_text()).seats.find(s => s.is_viewer);
      return me.stack === 200 && me.ai.mode === "OFF";
    }));
  }
  async function sample() {
    const start = performance.now(), count = data.views[0];
    await new Promise(resolve => setTimeout(resolve,2100));
    return { ms:Math.round(performance.now()-start), views:data.views[0]-count };
  }
  const noLeave = () => data.releases.every(v=>v===0);
  try {
    beta = await startBeta({env:{TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:""},walletFile:":memory:"});
    assert.equal(beta.adapter,null);
    assert.equal(new URL(beta.publicOrigin).hostname,"127.0.0.1");
    browser = await loadPlaywright().chromium.launch({headless:true,...(desktopTurn ? {channel:"chromium"} : {}),
      args:["--disable-background-networking","--no-proxy-server","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
    for (const [i,width] of (desktopTurn ? [1366,1536] : [1366,320]).entries()) {
      const ctx = await browser.newContext({viewport:{width,height:desktopTurn ? 864 : i?690:900},colorScheme:i?"dark":"light"});
      await denyWorkers(ctx, message => data.errors.push(message));
      await ctx.route("**/*", route => {
        const u = new URL(route.request().url());
        if (u.origin === beta.publicOrigin && !u.pathname.startsWith("/api/model/")) return route.continue();
        data.blocked++;
        return route.abort();
      });
      const p = await ctx.newPage();
      pages.push(p);
      p.setDefaultTimeout(9000);
      p.on("pageerror", e => data.errors.push(e.name));
      p.on("download", () => data.errors.push("download"));
      p.on("dialog", d => {data.errors.push(d.type());return d.dismiss();});
      p.on("response", res => { if (res.ok() && res.url().endsWith("/api/view")) data.views[i]++; });
      p.on("request", req => {
        if (!req.url().endsWith("/api/action")) return;
        const command = req.postDataJSON().command;
        data.actions[i].push(command);
        if (command === "seat.leave") data.releases[i]++;
      });
    }
    const [a,b] = pages;
    data.phase = "entry";
    await enter(a,0);
    if (play) {
      await enter(b,1);
      await waitText(a,"room-occupancy","2 / 2");
      await play({pages,dir,data,check,open,waitText,beta});
      data.phase="complete";
      return;
    }
    data.before = await sample();
    await open(a);
    check("默认焦点留在安全返回",await a.evaluate(()=>document.activeElement.id==="exit-back"));
    check("开局前可见自己的 200 测试筹码",await a.innerText("#exit-numbers")==="桌上剩余 200");
    data.during = await sample();
    check("弹窗打开期间继续收到牌桌回执", data.before.views>0 && data.during.views>=2);
    await shot(a,"prehand");
    await enter(b,1);
    await waitText(a,"room-occupancy","2 / 2");
    check("对手入座同步，不影响本席离桌决定",await a.isVisible("#seat-exit") && await a.isEnabled("#exit-confirm") && noLeave());
    await a.keyboard.press("Escape");
    await a.waitForSelector("#seat-exit",{state:"hidden"});
    data.after = await sample();
    check("Esc 后仍在同桌且不提交离桌", data.after.views>0 && noLeave());
    data.phase = "identity";
    await open(b);
    const count = data.actions[1].length;
    await b.click("#exit-sit");
    check("暂离链接仅聚焦，没有代发命令",await b.evaluate(()=>document.activeElement.id==="sitout-toggle") && count===data.actions[1].length);
    data.phase = "hand";
    await a.click("#ready-toggle");
    await open(a);
    await b.click("#ready-toggle");
    await both(pages,p=>hand(p,"active"));
    await a.waitForSelector("#exit-recheck");
    check("真实开局使旧同意失效", await a.isDisabled("#exit-confirm") && noLeave());
    await shot(a,"new-hand");
    const pos = await a.locator("#exit-confirm").boundingBox();
    await a.dblclick("#exit-recheck");
    check("连点核对只会取消勾选，不移动也不确认离桌",await a.isDisabled("#exit-confirm") &&
      !await a.isChecked("#exit-recheck") && noLeave());
    await a.check("#exit-recheck");
    assert.deepEqual(await a.locator("#exit-confirm").boundingBox(),pos);
    check("手动核对后解锁",await a.isEnabled("#exit-confirm") && noLeave());
    await a.click("#exit-back");
    const actor = await a.evaluate(()=>JSON.parse(window.render_game_to_text()).action_panel.is_actor) ? a : b;
    const other = actor===a ? b : a;
    check("轮到自己可回到行动栏", actor !== a || await a.evaluate(()=>document.activeElement.id==="actions"));
    await open(other);
    await actor.click('#action-buttons [data-action="call"]');
    await waitText(other,"exit-situation","轮到你");
    check("对手跟注，自己成为行动方，旧同意失效",await other.isDisabled("#exit-confirm") && noLeave());
    const clock = await other.innerText("#exit-time");
    await other.waitForFunction(old=>document.getElementById("exit-time").innerText!==old,clock);
    check("打开弹窗仍能看到秒数变化", /还剩 \d+ 秒/.test(clock) && await other.isVisible("#exit-time"));
    await shot(other,"your-turn");
    await other.check("#exit-recheck");
    data.phase = "offline";
    await other.context().setOffline(true);
    await waitText(other,"exit-situation","连接中断");
    check("断线时撤销核对并收起旧金额和行动秒数", !await other.isChecked("#exit-recheck") &&
      await other.isHidden("#exit-numbers") && await other.isHidden("#exit-time") &&
      await other.isDisabled("#exit-confirm") && noLeave());
    await shot(other,"offline");
    await other.context().setOffline(false);
    await waitText(other,"exit-situation","轮到你");
    check("恢复连接也不自动确认离桌",await other.isDisabled("#exit-confirm") && await other.isVisible("#exit-numbers") && noLeave());
    await other.click("#exit-back");
    await other.click('#action-buttons [data-action="check"]');
    await other.waitForFunction(()=>JSON.parse(window.render_game_to_text()).hand?.street==="flop");
    check("恢复后可正常过牌到翻牌",noLeave());
    await a.click("#sitout-toggle");
    await a.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.some(s=>s.is_viewer && s.sit_out_after_hand));
    data.phase = "settlement";
    await other.click('#action-buttons [data-action="fold"]');
    await other.click("#risk-confirm");
    await both(pages,p=>hand(p,"complete"));
    check("独立行动确认保留，双方都收到结算",noLeave());
    const amounts = await both(pages,p=>p.evaluate(()=>JSON.parse(window.render_game_to_text()).seats.find(s=>s.is_viewer).stack));
    check("跟注后弃牌，余额与底池守恒", amounts[0]+amounts[1]===400 && amounts[pages.indexOf(other)]===198);
    for (const [i,p] of pages.entries()) {
      await open(p);
      check("第 " + (i+1) + " 席只展示结算后的可用筹码",await p.innerText("#exit-numbers")==="桌上剩余 " + amounts[i]);
      await shot(p,"settled-"+i);
      await p.click("#exit-confirm");
      await p.waitForSelector("#entry-view");
      await waitText(p,"cash-out-status","已退回 " + amounts[i] + " 测试筹码 · 钱包余额 " + (800+amounts[i]));
      check("第 " + (i+1) + " 席仅离桌一次，钱包按实际到账",data.releases[i]===1);
    }
    data.final = amounts.map(n=>n+800);
    check("两钱包合计 2000",data.final[0]+data.final[1]===2000);
    check("未弹原生对话框，无模型、外部请求或页面错误",!data.blocked && !data.errors.length);
    data.phase = "complete";
  } catch(e) {
    data.errors.push(String(e.stack||e).slice(0,750));
  } finally {
    for (const item of [browser,beta]) {
      try { await item?.close(); } catch(e) { data.errors.push(e.name); }
    }
    data.wall_ms = Math.round(performance.now()-t0);
    if (data.phase==="complete" && !data.errors.length) data.result="pass";
    let raw = JSON.stringify(data,null,2);
    if (invite) raw=raw.replaceAll(invite,"[invite]");
    fs.writeFileSync(path.join(dir,"result.json"),raw+"\n",{flag:"wx"});
    console.log({result:data.result,phase:data.phase,checks:data.checks.length,errors:JSON.parse(raw).errors,wall_ms:data.wall_ms});
    if(data.result!=="pass") process.exitCode=1;
  }
}
if(require.main===module)main().catch(e=>{console.error(e.name);process.exitCode=1;});
module.exports={main};
