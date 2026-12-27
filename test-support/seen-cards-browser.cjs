"use strict";
// 桌面两人炸金花。真实 HTTP、时钟和鼠标，第二击不重新定位目标，也不拦截误发的出牌请求。
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

async function main() {
  const root = path.resolve(__dirname, "../artifacts/seen-cards");
  fs.mkdirSync(root, { recursive:true });
  const dir = fs.mkdtempSync(path.join(root, "browser-"));
  console.log(dir);
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const out = { result:"fail", phase:"start", game:"zhajinhua", viewport:{width:1366,height:900},
    clock:"real", wallet:":memory:", model_calls:0, pages:0, entries:0, blocked:0, views:{},
    commands:[[],[]], actions:[], checks:[], errors:[], cleanup:{} };
  const fail = reason => out.errors.push({phase:out.phase,reason,ms:elapsed()});
  function check(label, ok) {
    if (!ok) { out.failed_check = label; throw Error("check"); }
    out.checks.push(label);
  }
  let beta, browser, invite, handId, roomId;
  const pages = [];
  const both = fn => Promise.all(pages.map(fn));
  const button = (page,name) => page.locator('#action-buttons button[data-action="'+name+'"]');
  async function enter(i) {
    const ctx = await browser.newContext({viewport:out.viewport,acceptDownloads:false,colorScheme:i?"dark":"light"});
    await denyWorkers(ctx, () => fail("worker"));
    await ctx.routeWebSocket("**/*", ws => { fail("websocket"); return ws.close(); });
    ctx.on("page", () => { if (++out.pages > 2) fail("extra_page"); });
    await ctx.route("**/*", route => {
      const r=route.request(), url=new URL(r.url());
      const deny=()=>{out.blocked++;fail("request");return route.abort();};
      if(url.origin!==beta.origin || url.pathname.startsWith("/api/model/")) return deny();
      if(r.method()==="GET") return route.continue();
      if(r.method()!=="POST") return deny();
      if(["/api/player/read","/api/player/save","/api/view","/api/room/preview","/api/session/disconnect"].includes(url.pathname)) return route.continue();
      if(url.pathname===(i?"/api/room/join":"/api/room/create")) {
        if(r.postDataJSON().without_ai!==true || ++out.entries>2) return deny();
        return route.continue();
      }
      if(url.pathname!=="/api/action") return deny();
      const {command,params}=r.postDataJSON();
      out.commands[i].push(command);
      if(command==="hand.act") {
        out.actions.push({seat:i+1,action:params.action,revision:params.expected_revision,same_hand:params.hand_id===handId,ms:elapsed()});
      } else if(!["room.confirm_public_scope","seat.ready","seat.sit_out_after_hand"].includes(command)) return deny();
      return route.continue();
    });
    const p = await ctx.newPage();
    pages.push(p);
    p.setDefaultTimeout(9000);
    p.on("pageerror",()=>fail("page_error"));
    p.on("download",()=>fail("download"));
    p.on("dialog",d=>{ fail("dialog"); void d.dismiss(); });
    const kind=i?"join":"create";
    await p.goto(beta.origin+"/?room="+kind);
    if(await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
    if(i) await p.fill("#join-code",invite);
    else {
      await p.selectOption("#create-game",out.game);
      await p.selectOption("#create-max-seats","2");
    }
    await p.fill("#"+kind+"-player",i?"松月":"春山");
    await p.click("#"+kind+"-form [type=submit]");
    await p.check("#scope-without-ai");
    await p.click("#scope-accept");
    await p.waitForFunction(n=>JSON.parse(window.render_game_to_text()).seats.length===n,i+1);
    if(!i) invite=await p.textContent("#invite-code");
  }
  // 只记可复核的手号、版本、价格、张数与筹码，不落盘底牌或连接标识。
  async function sample(page) {
    return page.evaluate(id=>{
      const v=JSON.parse(window.render_game_to_text()), me=v.seats.find(s=>s.is_viewer);
      const call=document.querySelector('#action-buttons button[data-action="call"]');
      return { index:v.room.hand_index,same_hand:v.hand.hand_id===id,status:v.hand.status,revision:v.hand.revision,
        pot:v.hand.pot_total,seat:me.seat_index+1,actor:v.action_panel.is_actor,looked:me.looked,folded:me.hand_status==="folded",
        deadline:v.action_panel.action_deadline_at,price:v.action_panel.legal_actions.find(a=>a.type==="call")?.amount??null,
        call:call?.innerText??null,faces:me.hole_cards?.length??0,
        private_opponent:v.seats.every(s=>s.is_viewer||!s.hole_cards?.length),
        stacks:v.seats.map(s=>s.stack),ai_off:v.seats.every(s=>s.ai.mode==="OFF") };
    },handId);
  }
  async function capture(key) {
    const rows=out.views[key]=await both(sample);
    check(key+" 两页同手、同版本，未读取对手底牌",rows.every((v,i)=>v.index===1 && v.same_hand && v.seat===i+1 &&
      v.private_opponent && v.ai_off && v.status===rows[0].status && v.revision===rows[0].revision &&
      v.pot===rows[0].pot && v.stacks.join()===rows[0].stacks.join()));
    check(key+" 两席筹码守恒",rows[0].stacks[0]+rows[0].stacks[1]+(rows[0].status==="active"?rows[0].pot:0)===400);
    return rows;
  }
  async function move(p,action) {
    const [res]=await Promise.all([p.waitForResponse(r=>r.url()===beta.origin+"/api/action" &&
      r.request().postDataJSON()?.params?.action===action),button(p,action).click()]);
    check("主动操作已接受 "+action,res.ok() && (await res.json()).ok===true);
  }
  try {
    beta=await startBeta({env:{TOKENGAME_WEB_HOST:"127.0.0.1",TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:"",
      TOKENGAME_COMMAND_ORIGIN:"",TOKENGAME_REMOTE_WAKE:"0"},walletFile:":memory:"});
    check("临时本机牌桌，不接模型和宿主",/^http:\/\/127\.0\.0\.1:\d+$/.test(beta.origin) &&
      beta.publicOrigin===beta.origin && beta.adapter===null && beta.banner.core_origin==="in_process" &&
      beta.banner.managed_wake==="disabled" && beta.banner.remote_wake_connector==="disabled");
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking",
      "--no-proxy-server","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
    out.phase="enter";
    await enter(0);await enter(1);
    await both(p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.length===2));
    await both(p=>p.click("#ready-toggle"));
    await both(p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).hand?.status==="active"));
    await both(p=>p.click("#sitout-toggle"));
    await both(p=>p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.every(s=>s.sit_out_after_hand)));
    [roomId,handId]=await pages[0].evaluate(()=>{
      const v=JSON.parse(window.render_game_to_text());return [v.room.room_id,v.hand.hand_id];
    });
    out.phase="before";
    const opening=await capture("opening"), i=opening.findIndex(v=>v.actor);
    check("闷牌仅一人行动，底池为两份底注",i>=0 && !opening[1-i].actor && opening[0].pot===2 &&
      opening.every(v=>!v.looked && !v.faces && v.status==="active"));
    const p=pages[i], other=pages[1-i], before=opening[i];
    check("闷牌跟注一枚",before.price===1 && before.call==="跟注 1");
    const look=button(p,"look");
    await look.scrollIntoViewIfNeeded();
    const point=out.point=await look.evaluate(node=>{
      const r=node.getBoundingClientRect();
      const x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2);
      return {x,y,hit:node.contains(document.elementFromPoint(x,y))};
    });
    check("看牌原坐标命中可用按钮",point.hit && await look.isEnabled());
    const events=await p.evaluateHandle(()=>{
      const presses=[];
      const observe=e=>{
        presses.push({x:e.clientX,y:e.clientY,ms:e.timeStamp,trusted:e.isTrusted,
          action:e.target.closest("button")?.dataset.action??null});
        if(presses.length===2) window.removeEventListener("pointerdown",observe,true);
      };
      window.addEventListener("pointerdown",observe,true);
      return presses;
    });
    out.phase="look";
    await p.mouse.click(point.x,point.y);
    // 只等真实看牌快照换价并解锁，不能等对手轮询或截图后才做第二击。
    await p.waitForFunction(rev=>{
      const v=JSON.parse(window.render_game_to_text());
      return v.hand.revision>rev && v.action_panel.is_actor && !document.getElementById("action-buttons").inert
        && v.seats.some(s=>s.is_viewer&&s.looked);
    },before.revision);
    out.views.looked=await sample(p);
    out.phase="second";
    await p.mouse.down({clickCount:2});
    await p.mouse.up({clickCount:2});
    out.presses=await events.jsonValue();
    await events.dispose();
    out.interval_ms=out.presses[1]?.ms-out.presses[0]?.ms;
    await both(p=>p.waitForResponse(r=>r.url()===beta.origin+"/api/view" && r.ok()));
    await both(p=>p.waitForFunction(rev=>JSON.parse(window.render_game_to_text()).hand.revision>rev,before.revision));
    const now=(await capture("second"))[i];
    out.after_second_requests=out.actions.length;
    check("两次真实按下，均在原看牌坐标，间隔不超过半秒",out.presses.length===2 && out.presses[0].action==="look" &&
      out.presses.every(e=>e.trusted && e.x===point.x && e.y===point.y) && out.interval_ms>=0 && out.interval_ms<=500);
    check("看牌前后同一行动人，跟注变两枚，时限和底池不变",[out.views.looked,now].every(v=>
      v.same_hand && v.actor && v.status==="active" && v.revision===before.revision+1 && v.looked && !v.folded &&
      v.faces===3 && v.call==="跟注 2" && v.price===2 && v.deadline===before.deadline && v.pot===before.pot));
    check("原坐标再点一次没有出牌或弹出行动确认",out.actions.length===1 && out.actions[0].action==="look"
      && await p.isHidden("#action-risk"));
    out.phase="call";
    await move(p,"call");
    await both(p=>p.waitForFunction(rev=>JSON.parse(window.render_game_to_text()).hand.revision===rev,now.revision+1));
    const called=await capture("called");
    check("本人跟注两枚后交给闷牌对手",called[1-i].actor && called[1-i].price===1 && called[i].pot===4);
    out.phase="settle";
    await move(other,"fold");
    await both(p=>p.waitForSelector("#hand-result:not([hidden])"));
    const final=await capture("settled"), winners=await both(p=>p.innerText("#result-winners"));
    check("对手主动弃牌，两页结算一致",final[i].status==="complete" && final[i].stacks[i]===201 &&
      final[i].stacks[1-i]===199 && winners[0].length>0 && winners[0]===winners[1]);
    const review=beta.surface.rooms.get(roomId).orchestrator.projection().last_review;
    out.executed=review.actions.filter(a=>a.action).map(({seat,action,paid,automatic})=>({seat,action,paid,automatic}));
    const planned=["look","call","fold"];
    check("三次请求与权威行动、席号、费用及版本逐项对应",out.actions.length===3 && out.executed.length===3 &&
      planned.every((action,k)=>{
        const request=out.actions[k], result=out.executed[k];
        return request.action===action && request.same_hand && request.revision===before.revision+k &&
          request.seat===(k===2?1-i:i)+1 && result.action===action && result.seat===request.seat &&
          result.paid===(k===1?2:0) && !result.automatic;
      }));
    check("两页各准备和暂离一次，没有额外命令或模型连接",out.entries===2 && out.pages===2 &&
      out.commands.every((list,n)=>list.filter(c=>c==="seat.ready").length===1 &&
        list.filter(c=>c==="seat.sit_out_after_hand").length===1 &&
        list.filter(c=>c==="room.confirm_public_scope").length<=1 &&
        list.filter(c=>c==="hand.act").length===(n===i?2:1)) && beta.host.modelBindings.size===0);
    out.phase="complete";
  } catch(error) {
    fail(error.name==="TimeoutError"?"timeout":out.failed_check?"assertion":"runtime");
  } finally {
    for(const [label,service] of [["browser",browser],["table",beta]]) {
      if(!service) continue;
      try { await service.close();out.cleanup[label]=true; }
      catch { fail(label+"_cleanup");out.cleanup[label]=false; }
    }
    out.duration_ms=elapsed();
    if(out.phase==="complete"&&!out.errors.length&&!out.blocked)out.result="pass";
    fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(out,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify({dir,result:out.result,phase:out.phase,checks:out.checks.length,
      failed_check:out.failed_check,interval_ms:out.interval_ms,actions:out.actions,errors:out.errors}));
    if(out.result!=="pass") process.exitCode=1;
  }
}
if(require.main===module) main().catch(()=>{ console.error("未生成看牌连击验收记录");process.exitCode=1; });
