"use strict";
// Two real pages. Only the deck and the in-memory wallet are supplied.
// All decisions go through the player's controls. No model or model route.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBeta } = require("../src/run-beta.cjs");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { stackedDeck } = require("../src/game/holdem.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { hand, outputDirectory } = require("./review-recovery-browser.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

const scenarios = [
  { id:"kicker", game:"holdem", deal:"Ac As 8h 9h Qc Ad 2s 3s 9c 4d 5h Kd", marks:["9","8"],
    cause:"第 2 张踢脚牌，9 胜 8" },
  { id:"common", game:"holdem", deal:"Ac As 8h 9h Qc 6h 5d 4s 9c 3d 5h 2d", marks:[],
    cause:"公共牌" },
  { id:"pair", game:"zhajinhua", deal:"Kc Kh Ks Kd Qh Ah", marks:["A","Q"], cause:"踢脚牌，A 胜 Q" }
];
async function main() {
  const start = performance.now();
  const output = outputDirectory(process.argv[2]);
  console.log(output);
  const out = {phase:"start", checks:[], games:[], errors:[], wallet:":memory:", blocked:0, real_models:0};
  const check = (msg, pass) => {assert.ok(pass, msg); out.checks.push(msg);};
  let directory, beta, browser, deck;
  try {
    directory = new RoomDirectory({walletFile:out.wallet, deckFactory:()=>stackedDeck(deck)});
    beta = await startBeta({env:{TOKENGAME_WEB_PORT:"0", TOKENGAME_MODEL_ADAPTER:""},surface:directory});
    assert.equal(beta.adapter,null);
    assert.equal(new URL(beta.publicOrigin).hostname,"127.0.0.1");
    browser = await loadPlaywright().chromium.launch({headless:true});
    const pages = [];
    for (const width of [1440, 360]) {
      const context = await browser.newContext({viewport:{width,height:width>400?940:740},
        colorScheme:width>400?"light":"dark", acceptDownloads:false});
      await denyWorkers(context, () => out.errors.push("worker"));
      await context.route("**/*", route=>{
        const url = new URL(route.request().url());
        if(url.origin===beta.publicOrigin && !url.pathname.startsWith("/api/model/"))return route.continue();
        out.blocked++;
        return route.abort();
      });
      const p = await context.newPage();
      p.on("pageerror",e=>out.errors.push(e.name));
      p.setDefaultTimeout(11000);
      pages.push(p);
    }
    const both = fn=>Promise.all(pages.map(fn));
    for (const {id, game, deal, cause, marks} of scenarios) {
      out.phase = id+"-open";
      deck = deal.split(" ");
      let invite;
      for(const [i,p] of pages.entries()){
        const mode=i?"join":"create";
        await p.goto(beta.publicOrigin+"/?room="+mode);
        if (await p.isVisible(".first-play-skip")) await p.click(".first-play-skip");
        if (i) await p.fill("#join-code",invite);
        else {
          await p.selectOption("#create-game",game);
          await p.selectOption("#create-max-seats","2");
        }
        await p.fill("#"+mode+"-player",i?"松月":"春山");
        await p.click("#"+mode+"-form [type=submit]");
        await p.check("#scope-without-ai");
        await p.click("#scope-accept");
        await p.waitForSelector("#scope-gate",{state:"hidden"});
        await p.waitForFunction(count=>document.getElementById("room-occupancy").textContent===count+" / 2",i+1);
        if (!i) invite=await p.textContent("#invite-code");
      }
      await both(p=>p.click("#ready-toggle"));
      await both(p=>hand(p,1,"active"));
      await pages[0].click("#sitout-toggle");
      const holdem=game==="holdem", moves=holdem?8:20;
      const row={id,game,moves:0};
      out.games.push(row);
      for(let j=0;j<moves;j++){
        out.phase=id+"-move-"+j;
        const type=holdem&&j?"check":"call";
        // First hand has the dealer at the first seat. In heads-up holdem
        // the dealer opens preflop and acts second on subsequent streets.
        const seat=holdem&&j<2?j:1-j%2;
        const p=pages[seat];
        const button=p.locator('#action-buttons [data-action="'+type+'"]');
        await button.waitFor();
        const [response]=await Promise.all([
          p.waitForResponse(r=>r.url().endsWith("/api/action")&&r.request().postDataJSON()?.command==="hand.act"),
          button.click()
        ]);
        assert.ok(response.ok() && (await response.json()).ok);
        row.moves++;
      }
      out.phase=id+"-review";
      await both(p=>hand(p,1,"complete"));
      const results=await both(async(p,i)=>{
        if(!await p.isVisible("#open-review"))await p.click("#toggle-room-details");
        await p.click("#open-review");
        const box=p.locator("#review-decider .rank-match");
        await box.locator("summary").click();
        const evidence=await box.evaluate(el=>({
          key:[...el.querySelectorAll(".match-key")].map(n=>n.textContent),
          ranks:[...el.querySelectorAll(".match-faces")].map(n=>n.childElementCount),
          winners:el.querySelectorAll(".match-lead").length,
          text:el.querySelector(".match-reason").textContent,
          safe:!/[♠♥♦♣]|松月|春山/.test(el.textContent),
          overflow:[el,...el.querySelectorAll(".match-row,.match-faces,.match-faces b")].some(n=>n.scrollWidth>n.clientWidth+1)
        }));
        assert.deepEqual(evidence.key,marks);
        assert.deepEqual(evidence.ranks,holdem?[5,5]:[3,3]);
        assert.equal(evidence.winners,id==="common"?2:1);
        assert.ok(evidence.text.includes(cause) && evidence.safe && !evidence.overflow);
        await box.screenshot({path:path.join(output,id+"-"+i+".png")});
        await p.click("#review-back");
        assert.equal(await p.textContent("#review-decider"),"");
        await p.click("#review-next");
        assert.equal(await box.locator(".match-reason").textContent(),evidence.text);
        await p.click("#review-close");
        return evidence;
      });
      assert.deepEqual(results[0],results[1]);
      check(id+" 两席成牌与决胜点数一致，退步清除，末步恢复",row.moves===moves);
      row.verdict=results[0].text;
      out.phase=id+"-leave";
      await both(async p=>{
        if(!await p.isVisible("#leave-btn")) await p.click("#toggle-room-details");
        await p.click("#leave-btn");
        await p.click("#exit-confirm");
        await p.waitForSelector("#entry-view");
        assert.equal(await p.textContent("#review-decider"),"");
      });
      check(id+" 两席都已离桌清空",(await both(p=>p.locator("#review-decider .rank-match").count())).every(n=>n===0));
    }
    out.phase="complete";
  } catch(e) {
    const line=e.stack?.match(/showdown-browser\.cjs:(\d+)/)?.[1];
    out.errors.push({name:e.name,line,phase:out.phase,...(e.code==="ERR_ASSERTION"&&{error:e.message.slice(0,150)})});
  } finally {
    for (const object of [browser,beta,directory?.wallet]) {
      try {await object?.close?.();} catch(e){out.errors.push("cleanup:"+e.name);}
    }
    out.wall_ms=Math.round(performance.now()-start);
    out.result=out.phase==="complete" && !out.errors.length && !out.blocked?"pass":"fail";
    fs.writeFileSync(path.join(output,"result.json"),JSON.stringify(out,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify(out));
    if(out.result!=="pass")process.exitCode=1;
  }
}
if(require.main===module) main().catch(e=>{console.error(e.name);process.exitCode=1;});
