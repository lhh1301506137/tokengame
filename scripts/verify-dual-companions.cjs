"use strict";

// Unattended companion endurance rehearsal. Two actual LocalAgents with isolated
// state, real HTTP, runners, clocks and UI. Only model responses are synthetic.
// No user browser, auth, host executable, fixed port or persistent wallet.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const { startBeta } = require("../src/run-beta.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { loadPlaywright } = require("../test-support/playwright-resolve.cjs");

const players = ["海盐", "青柠"];
const caps = [8, 9];
const quiet = [2, 7];
const expected = (i, n) => n > caps[i] || n === quiet[i] ? null : players[i] + "搭档第" + n + "手，先看牌风。";

// --status-gap --visibility: arm before either player readies. A fast response
// can reach a page before the test has even sampled its new hand number.
async function observeBubbles(page, seats) {
  return page.evaluate(({seats,lines})=>{
    const frames = new Map();
    const selector = '.seat-bubble[data-speaker="SEAT_AI"][data-hidden="false"]';
    const sequence = node => Number(node.querySelector(".seat-speech-link")?.dataset.sequence);
    let scrollHand = null;
    function sample() {
      for (const node of document.querySelectorAll(selector)) {
        const id = sequence(node);
        if (frames.get(id)?.visible_at) continue;
        const line = node.querySelector(".seat-bubble-text");
        const speaker = seats.indexOf(node.dataset.seatId);
        const hand = Number(document.getElementById("hand-index").textContent);
        if (!line || speaker < 0 || node.closest(".seat")?.dataset.seatId !== seats[speaker] ||
            lines[hand-1]?.[speaker] !== line.textContent) continue;
        const record = frames.get(id) ?? {hand, speaker, first_frame_at:Date.now(), visible_at:null};
        frames.set(id,record);
        if (document.hidden || !line.checkVisibility({opacityProperty:true,visibilityProperty:true})) {
          record.obstruction ??= "hidden";
          continue;
        }
        // An inline paragraph may wrap. The centre of its bounding box may
        // be empty, so hit-test the actual text fragments individually.
        const boxes = [...line.getClientRects()].filter(r=>r.width>0 && r.height>0);
        const visible = boxes.some(r=>node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)));
        if (visible) {
          record.visible_at = Date.now();
          record.after_scroll = scrollHand===hand;
        } else {
          record.obstruction ??= boxes.some(r=>r.top<innerHeight && r.bottom>0 && r.left<innerWidth && r.right>0)
            ? "clipped_or_covered" : "outside_viewport";
        }
      }
      requestAnimationFrame(sample);
    }
    window.__bubbleProbe = {
      frames,
      reveal(id, hand) {
        if (frames.get(id)?.visible_at) return;
        const node = [...document.querySelectorAll(selector)].find(n=>sequence(n)===id);
        if (!node) return;
        scrollHand = hand;
        node.scrollIntoView({block:"center",behavior:"instant"});
      }
    };
    requestAnimationFrame(sample);
    return {width:innerWidth,height:innerHeight,armed_at:Date.now()};
  },{seats,lines:Array.from({length:10},(_,n)=>seats.map((_,i)=>expected(i,n+1)))});
}

async function readVisibility(page, events) {
  if (!events.length) return [];
  const ids=events.map(e=>e.sequence);
  await page.waitForFunction(ids=>ids.every(id=>window.__bubbleProbe.frames.has(id)),ids,{timeout:3000});
  for (const event of events) {
    const id=event.sequence;
    await page.evaluate(([id,n])=>window.__bubbleProbe.reveal(id,n),[id,event.payload.hand_index]);
    await page.waitForFunction(id=>window.__bubbleProbe.frames.get(id)?.visible_at,id,{timeout:2000});
  }
  return page.evaluate(ids=>ids.map(id=>window.__bubbleProbe.frames.get(id)),ids);
}

function summarizeVisibility(proof) {
  const times=proof.samples.flatMap(s=>s.pages);
  const unassisted=times.filter(t=>!t.after_scroll && !t.prealigned).map(t=>t.visible_ms).sort((a,b)=>a-b);
  const percentile=f=>unassisted[Math.ceil(unassisted.length*f)-1] ?? null;
  proof.summary={
    events:proof.samples.length, page_samples:times.length,
    after_scroll:times.filter(t=>t.after_scroll).length, prealigned:times.filter(t=>t.prealigned).length,
    unassisted:unassisted.length, unassisted_p50_ms:percentile(.5), unassisted_p95_ms:percentile(.95),
    unassisted_max_ms:unassisted.at(-1) ?? null,
    min_remaining_ms:Math.min(...times.map(t=>t.remaining_ms))
  };
}

// Only the observer's target is synthetic. Use the rendered text and real
// page clock, not a later polling receipt or a fabricated event timestamp.
async function watchBubble(page, seat, text) {
  await page.evaluate(({seat,text})=>{
    const player = [...document.querySelectorAll(".seat")].find(node=>node.dataset.seatId===seat);
    if (!player) throw Error("speech seat not on table");
    player.scrollIntoView({block:"center",behavior:"instant"});
    window.__firstBubble = null;
    const until = performance.now()+10000;
    function frame() {
      for (const node of document.querySelectorAll('.seat-bubble[data-speaker="SEAT_AI"][data-hidden="false"]')) {
        const line=node.querySelector(".seat-bubble-text");
        if(node.dataset.seatId!==seat || line?.textContent!==text) continue;
        if (window.__bubbleProbe) {
          const sequence=Number(node.querySelector(".seat-speech-link")?.dataset.sequence);
          const first=window.__bubbleProbe.frames.get(sequence)?.visible_at;
          if (first) { window.__firstBubble=first; return; }
          continue;
        }
        if (!line.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
        const r=line.getBoundingClientRect();
        const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        if(r.width>0 && r.height>0 && node.contains(hit)) {
          window.__firstBubble=Date.now();
          return;
        }
      }
      if(performance.now()<until) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  },{seat,text});
}

async function main() {
  const measure = process.argv.includes("--visibility");
  if (measure && !process.argv.includes("--status-gap")) throw Error("--visibility requires --status-gap");
  const dir = path.join(__dirname, "..", "artifacts", "dual-companions");
  fs.mkdirSync(dir, { recursive: true });
  const out = fs.mkdtempSync(path.join(dir, "run-"));
  const start = Date.now();
  const result = { result: "fail", wallet: ":memory:", real_models: 0, real_hosts: 0, cost: 0,
    scope: "two local HTTP agents, synthetic decisions and two isolated browser contexts",
    fixture: "only agent-connection.mjs DEFAULT_ORIGIN changed to the respective random loopback port",
    hands: [], evaluations: [[], []], errors: [], cleanup: [], pairing_pending: [0,0], activations: [0,0] };
  const agents = [], pages = [], seatIds = [];
  const responseChecks = [];
  const gap = process.argv.includes("--status-gap") ? Promise.withResolvers() : null;
  const proof = measure ? {viewports:[], samples:[], outcomes:[]} : null;
  if (measure) result.visibility=proof;
  let cutStatus=false, blockedStatus=0;
  let browser, beta, phase;
  function step(label) { phase = label; console.log(Date.now()-start, label); }
  function factory(i) {
    return () => {
      let ready = false;
      return {
        hostKind: "codex",
        async connect() { ready = true; },
        status() { return { state: ready ? "ready" : "idle", runtime: { model: "synthetic", reasoning_effort: "low" } }; },
        async testAiResponse() { result.errors.push("unexpected private test"); throw Error("unexpected private test"); },
        async evaluate({ modelContext: c }) {
          const n = c.source_event.hand_index;
          const list = result.evaluations[i];
          // Keep only counts and the public decision type. No hands or grants on disk.
          const valid = c.seat_id === seatIds[i] && n === list.length + 1 && n <= caps[i]
            && c.hand.seats.length === 2 && c.hand.seats.find(s=>s.seat_id===seatIds[i])?.hole_cards?.length === 2
            && c.hand.seats.find(s=>s.seat_id===seatIds[1-i])?.hole_cards === null;
          if (!valid) { result.errors.push("invalid seat, hole-card scope or budget"); throw Error("invalid evaluation"); }
          const text = expected(i,n);
          list.push({ hand:n, trigger:c.source_event.source_event_type, public: !!text });
          if (gap && n===quiet[1]) await gap.promise;
          await wait(50 + i * 140);
          if (measure) list.at(-1).returned_at=Date.now();
          return { output: text ? {kind:"public_speech", text} : {kind:"silent"} };
        },
        async close() { ready = false; return {cleanup_ok:true}; },
      };
    };
  }
  async function prepare(i) {
    const agent = new LocalAgent({ port:0, stateDirectory:path.join(out,"device-"+i) }, {driverFactory:factory(i)});
    await agent.start();
    agents.push(agent);
    assert.match(agent.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(new URL(agent.origin).port,"7810");
    const ctx = await browser.newContext({viewport:i ? {width:390,height:844} : {width:1440,height:900}, serviceWorkers:"block"});
    await ctx.route("**/*",async route=>{
      const url = new URL(route.request().url());
      if (![beta.origin, agent.origin].includes(url.origin)) {
        result.errors.push("unexpected origin");return route.abort();
      }
      if (i===1 && cutStatus && url.origin===agent.origin && url.pathname==="/v1/status" &&
        route.request().method()==="POST") {
        blockedStatus++;
        return route.abort("connectionfailed");
      }
      if (url.origin === beta.origin && url.pathname === "/agent-connection.mjs") {
        const response = await route.fetch({ maxRedirects:0 });
        const source = await response.text();
        const before = 'const DEFAULT_ORIGIN = "http://127.0.0.1:7810";';
        assert.equal(source.split(before).length,2);
        return route.fulfill({ response, body:source.replace(before,"const DEFAULT_ORIGIN = "+JSON.stringify(agent.origin)+";") });
      }
      return route.continue();
    });
    ctx.on("page",p=>{
      p.on("pageerror",e=>result.errors.push(e.name));
      p.on("download",()=>result.errors.push("unexpected download"));
      p.on("request",req=>{
        if(req.url()===agent.origin+"/v1/seats/activate" && req.method()==="POST")result.activations[i]++;
      });
      p.on("response",r=>{
        if(r.status()<400)return;
        const url=new URL(r.url());
        // Pending local consent is the poll protocol's only allowed 409.
        if(url.origin===agent.origin && r.status()===409 && r.request().method()==="POST"
          && /^\/v1\/pairings\/[0-9a-f-]{36}\/complete$/.test(url.pathname)){
          responseChecks.push(r.json().then(body=>{
            assert.deepEqual(body,{ok:false,code:"agent_pairing_pending"});
            result.pairing_pending[i]++;
          }).catch(()=>result.errors.push("unexpected pairing error")));
        }else result.errors.push([r.status(),url.pathname.replace(/[0-9a-f-]{36}/g,"[id]")]);
      });
    });
    const p = await ctx.newPage();
    pages.push(p);
    p.setDefaultTimeout(12000);
    p.on("dialog", d => d.dismiss());
    await p.goto(beta.origin+"/?room="+(i?"join":"create"));
    if (await p.isVisible(".first-play-skip")) await p.locator(".first-play-skip").click();
    await p.click("#nav-settings");
    await p.click("#agent-connect");
    const opened = ctx.waitForEvent("page");
    await p.click("#agent-approval-link");
    const popup = await opened;
    await popup.getByRole("button",{name:"允许连接",exact:true}).click();
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.device_driver_ready);
    await popup.close();
    await p.locator("#ai-usage input").first().fill("1");
    await p.locator("#ai-usage input").last().fill(String(caps[i]));
    await p.getByRole("button",{name:"保存下次接入预算",exact:true}).click();
    await p.click("#nav-game");
    const route = i ? "join" : "create";
    await p.click("#route-"+route);
    await p.fill("#"+route+"-player",players[i]);
    if(i) await p.fill("#join-code", await pages[0].textContent("#invite-code"));
    else await p.selectOption("#create-game","holdem");
    await p.click("#"+route+"-form [type=submit]");
    await p.click("#scope-accept");
    await p.waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.driver_ready);
    seatIds.push(await p.locator('.seat[data-viewer="true"]').getAttribute("data-seat-id"));
    assert.ok(seatIds[i]);
    assert.equal(agent.active.runner.usage().policy.per_session, caps[i]);
    assert.equal(agent.active.runner.usage().policy.per_hand, 1);
  }
  const both = f => Promise.all(pages.map(f));
  async function verifyVisibility(n, events) {
    const deadlines=await both(p=>p.evaluate(()=>JSON.parse(window.render_game_to_text()).action_panel.action_deadline_at));
    assert.ok(Number.isSafeInteger(deadlines[0]) && deadlines[0]===deadlines[1]);
    const readings=await both(p=>readVisibility(p,events));
    const decisions=seatIds.map((seat,i)=>{
      const outcome=n>caps[i]?"budget_skipped":n===quiet[i]?"silent":"published";
      assert.equal(events.filter(e=>e.payload.seat_id===seat).length,Number(outcome==="published"));
      return outcome;
    });
    proof.outcomes.push({hand:n,seats:decisions});
    for(const [k,event] of events.entries()){
      const i=seatIds.indexOf(event.payload.seat_id);
      const returned=result.evaluations[i][n-1].returned_at;
      assert.ok(Number.isSafeInteger(event.sequence) && returned<=event.at);
      assert.ok(proof.samples.every(s=>s.sequence!==event.sequence));
      const entry={hand:n,speaker:i?"B":"A",sequence:event.sequence,returned_at:returned,
        published_at:event.at, deadline_at:deadlines[0], pages:[]};
      for(const [page,records] of readings.entries()){
        const rec=records[k];
        assert.ok(rec.hand===n && rec.speaker===i);
        assert.ok(proof.viewports[page].armed_at<=returned && event.at<=rec.first_frame_at &&
          rec.first_frame_at<=rec.visible_at && rec.visible_at<entry.deadline_at);
        entry.pages.push({...rec, speaker:entry.speaker, page:page?"B":"A", prealigned:n===quiet[1],
          visible_ms:rec.visible_at-event.at,remaining_ms:entry.deadline_at-rec.visible_at});
      }
      proof.samples.push(entry);
      if (n===quiet[1]) assert.deepEqual(entry.pages.map(p=>p.visible_ms),result.status_gap.first_visible_ms);
    }
  }
  async function checkStatusGap(n) {
    const [a,b]=pages;
    const readTurn=p=>p.evaluate(()=>{
      const view=JSON.parse(window.render_game_to_text());
      return [view.room.hand_index,view.hand.actor_seat_id,view.action_panel.action_deadline_at];
    });
    const [initial,peer]=await both(readTurn);
    assert.deepEqual(peer,initial);
    assert.equal(initial[0],n);
    assert.ok(seatIds.includes(initial[1]) && Number.isFinite(initial[2]));
    const evidence = result.status_gap = {hand:n,blocked:0};
    const pending=()=>agents.every((agent,i)=>agent.active.runner.usage().unknown===1 && result.evaluations[i].length===n);
    const unverified=async()=>{
      const state=await b.evaluate(()=>({
        online:document.querySelector("#conn-state").textContent==="已连接",
        retry:!document.querySelector("#companion-recheck").hidden,
        no_meter:document.querySelector("#companion-meter").hidden,
        no_outcome:document.querySelector("#companion-outcomes").textContent==="",
        no_result:document.querySelector("#companion-result").hidden && !document.querySelector("#companion-result").textContent,
      }));
      assert.ok(Object.values(state).every(Boolean),"unknown is not silence");
      assert.equal(await a.locator("#companion-recheck").isHidden(),true);
      return state;
    };
    try {
      step("agent B status only");
      // A quick fold can leave the next hand inside the 5 s per-seat
      // evaluation interval. Use the normal hand's runner synchronization budget.
      const since=Date.now(), until=since+11000;
      while (!pending() && Date.now()<until) await wait(40);
      evidence.await_both_ms=Date.now()-since;
      assert.ok(pending());
      cutStatus=true;
      await b.waitForFunction(()=>!document.getElementById("companion-recheck").hidden,null,{timeout:6000});
      assert.ok(blockedStatus>0 && pending());
      evidence.pending=await unverified();
      await both(p=>watchBubble(p,seatIds[0],expected(0,n)));
      gap.resolve();
      await both(p=>p.waitForFunction(()=>Number.isFinite(window.__firstBubble),null,{timeout:6000}));
      const settledBy=Date.now()+1500;
      while(!agents[1].active.runner.usage().silent && Date.now()<settledBy) await wait(30);
      assert.equal(agents[1].active.runner.usage().silent,1);
      const speech=beta.surface.orchestrator.projection().public_timeline.filter(e=>
        e.type==="AI_PUBLIC_SPEECH" && e.payload.hand_index===n);
      assert.equal(speech.length,1);
      assert.equal(speech[0].payload.seat_id,seatIds[0]);
      const times=await both(p=>p.evaluate(()=>window.__firstBubble));
      evidence.first_visible_ms=times.map(at=>at-speech[0].at);
      evidence.remaining_ms=times.map(at=>initial[2]-at);
      assert.ok(evidence.first_visible_ms.every(t=>t>=0 && t<6000));
      assert.ok(evidence.remaining_ms.every(t=>t>0));
      evidence.before_restore=await unverified();
    } finally {
      gap.resolve();
      cutStatus=false;
      evidence.blocked=blockedStatus;
    }
    step("agent B automatic status recovery");
    const back=Date.now();
    await both((p,i)=>p.waitForFunction(([n,own])=>
      document.getElementById("companion-recheck").hidden &&
      !document.getElementById("companion-meter").hidden &&
      document.getElementById("companion-hand").textContent.includes("第 "+n+" 手") &&
      [...document.querySelectorAll("#companion-outcomes span")].some(node=>node.textContent===own),
      [n,i?"沉默 1":"公开 1"],{timeout:10000}));
    evidence.restore_ms=Date.now()-back;
    assert.doesNotMatch(await a.textContent("#companion-outcomes"),/沉默/);
    const ownOutcomes=await b.locator("#companion-outcomes span").allTextContents();
    assert.deepEqual(ownOutcomes.filter(t=>t.startsWith("沉默")),["沉默 1"]);
    await b.click("#companion-meter summary");
    await b.locator("#companion-outcomes span").filter({hasText:/^沉默 1$/}).waitFor();
    await b.click("#companion-meter summary");
    for(const turn of await both(readTurn))assert.deepEqual(turn,initial);
    assert.deepEqual(result.activations,[1,1]);
    assert.deepEqual(result.evaluations.map(list=>list.length),[n,n]);
    evidence.unchanged_turn=true;
    evidence.private_silence=true;
  }
  async function hand(n) {
    step("hand "+n+" opening");
    const row = {n};
    await both(p=>p.waitForFunction(n=>Number(document.querySelector("#hand-index").textContent)===n &&
      document.querySelector(".seat[data-actor=true]"), n));
    const opened = Date.now();
    const lines = players.map((_,i)=>expected(i,n)).filter(Boolean);
    if(gap && n===quiet[1]) await checkStatusGap(n);
    const until = opened+11000;
    const usage = ()=>agents.map(a=>a.active?.runner.usage());
    while(Date.now()<until && usage().some((u,i)=>u?.hand_index!==n || u.calls!==Math.min(n,caps[i]) || u.unknown)) await wait(100);
    row.usage = usage();
    for(const [i,u] of row.usage.entries()){
      assert.equal(u.hand_index,n);
      assert.equal(u.hand_calls,Number(n<=caps[i]));
      assert.equal(u.calls,Math.min(n,caps[i]));
      assert.equal(u.silent,Number(n>=quiet[i]));
      assert.equal(u.published,u.calls-u.silent);
      assert.equal(u.unknown+u.discarded,0);
    }
    const publicRows = beta.surface.orchestrator.projection().public_timeline.filter(e=>e.type==="AI_PUBLIC_SPEECH" && e.payload.hand_index===n);
    assert.equal(publicRows.length, lines.length);
    for(const e of publicRows) {
      const i=seatIds.indexOf(e.payload.seat_id);
      assert.notEqual(i,-1);
      assert.equal(e.payload.text,expected(i,n));
      assert.equal(e.payload.poker_action_effect,null);
    }
    row.public_messages=lines.length;
    if (measure) await verifyVisibility(n,publicRows);
    row.both_pages = await both(async (p,i)=>{
      await p.waitForFunction(lines=>lines.every(t=>document.querySelector("#timeline").textContent.includes(t)),lines);
      const timeline=await p.textContent("#timeline");
      for(const text of lines) assert.equal(timeline.split(text).length,2);
      const reply = "第 "+n+" 手 · 评估 "+Number(n<=caps[i])+" 次 · 可见发言 "+Number(!!expected(i,n))+" 条";
      await p.waitForFunction(t=>document.querySelector("#companion-hand").textContent.includes(t),reply);
      const cap=await p.textContent("#companion-remaining");
      assert.ok(cap.includes(n>=caps[i]?"整场预算已用完":"本手预算已用完"),cap);
      if (measure) {
        const label=n>caps[i]?"预算跳过":n===quiet[i]?"本手沉默":"";
        await p.waitForFunction(label=>{
          const result=document.getElementById("companion-result");
          return result.hidden===!label && result.textContent===label;
        },label,{timeout:5500});
        const badge=await p.locator("#companion-result").evaluate(node=>{
          const box=node.getBoundingClientRect(), summary=node.closest("summary");
          return {text:node.textContent,collapsed:!node.closest("details").open,
            width:box.width, fits:summary.scrollWidth<=summary.clientWidth+1 && box.left>=0 && box.right<=innerWidth+1};
        });
        assert.equal(badge.text,label);
        if (label) assert.ok(badge.width && badge.fits && badge.collapsed);
        if (n===quiet[i]) await p.locator("#companion-meter summary").screenshot({
          path:path.join(out,"private-"+i+".png"),animations:"disabled"});
        return { hand_activity:reply, badge, confirmed_ms:Date.now()-opened };
      }
      return { hand_activity:reply, confirmed_ms: Date.now()-opened };
    });
    step("hand "+n+" action");
    if(n===5 || n===10) await pages[0].click("#sitout-toggle");
    const moves = n%3 === 1 ? ["call",...Array(7).fill("check")] : ["fold"];
    for (const [k,action] of moves.entries()) {
      const street = k<2 ? "preflop" : k<4 ? "flop" : k<6 ? "turn" : "river";
      const css = '#action-buttons button[data-action="'+action+'"]';
      const deadline=Date.now()+9000;
      let actor=-1;
      do {
        const current=await both(p=>p.evaluate(([css,street])=>{
          const s=JSON.parse(window.render_game_to_text());
          if(s.hand?.street!==street || document.getElementById("actions").inert ||
            document.getElementById("action-buttons").inert) return null;
          return [!!s.action_panel?.is_actor, !!document.querySelector(css+":enabled"),s.hand.revision];
        },[css,street]));
        if(current.every(Boolean) && current[0][0]!==current[1][0] && current[0][2]===current[1][2]){
          const i=current[0][0]?0:1;
          if(current[i][1]){actor=i;break;}
        }
        await wait(70);
      } while(Date.now()<deadline);
      assert.notEqual(actor,-1,"desynchronized action "+street+" "+action);
      const p=pages[actor];
      step("hand "+n+" "+street+" "+(k+1)+" "+action);
      const [response] = await Promise.all([p.waitForResponse(r=> r.url()===beta.origin+"/api/action" &&
          r.request().postDataJSON().command==="hand.act"),p.click(css)]);
      const params=response.request().postDataJSON().params;
      assert.equal(params.action,action);
      assert.ok(response.ok() && (await response.json()).ok);
      // A response does not mean either page has advanced. In heads-up play
      // the same seat can act twice across streets, and check stays legal.
      if(k+1<moves.length) await both(page=>page.waitForFunction(([id,revision])=>{
        const s=JSON.parse(window.render_game_to_text());
        return s.hand?.hand_id===id && s.hand.revision===revision &&
          !document.getElementById("actions").inert && !document.getElementById("action-buttons").inert;
      },[params.hand_id,params.expected_revision+1]));
    }
    step("hand "+n+" settlement");
    await both(p=>p.waitForSelector("#hand-result:not([hidden])"));
    const review=beta.surface.orchestrator.projection().last_review;
    assert.equal(review.hand_index,n);
    assert.deepEqual(review.actions.filter(e=>e.action).map(e=>e.action),moves);
    assert.ok(review.actions.every(e=>!e.automatic));
    row.actions=moves.length;
    const endings=await both(async(p,i)=>{
      const me=review.seats.find(s=>s.seat===i+1);
      const net=me.net===0?"你本手持平":me.net>0?"你净赢 +"+me.net:"你净输 "+me.net;
      assert.equal(await p.textContent("#result-net"),net);
      return await p.textContent("#result-winners");
    });
    assert.equal(endings[0],endings[1]);
    row.settlement_equal=true;
    result.hands.push(row);
  }
  try {
    step("isolated startup");
    beta=await startBeta({env:{ TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:"" },walletFile:":memory:"});
    assert.equal(beta.adapter,null);
    assert.equal(new URL(beta.origin).hostname,"127.0.0.1");
    browser=await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking"]});
    step("A approval");await prepare(0);
    step("B approval");await prepare(1);
    assert.notEqual(seatIds[0],seatIds[1]);
    if (measure) proof.viewports=await both(p=>observeBubbles(p,seatIds));
    await both(p=>p.click("#ready-toggle"));
    for(let n=1;n<=10;n++){
      await hand(n);
      if(n===5){
        step("offline");
        const ctx=pages[1].context();
        let back, firstStatus;
        await ctx.setOffline(true);
        try {
          await pages[0].waitForSelector('.seat[data-viewer="false"] .retention');
          await pages[1].waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.state==="error");
        } finally {
          back=Date.now();
          pages[1].on("response",r=>{
            if(!firstStatus && r.status()===200 && r.request().method()==="POST" &&
              r.url()===agents[1].origin+"/v1/status")firstStatus=Date.now();
          });
          await ctx.setOffline(false);
        }
        await pages[1].waitForFunction(()=>JSON.parse(window.render_game_to_text()).agent_connection.driver_ready,null,{timeout:5000});
        assert.ok(firstStatus && firstStatus-back<5000);
        result.restored_status_ms=firstStatus-back;
        await pages[0].locator('.seat[data-viewer="false"] .retention').waitFor({state:"hidden"});
        await pages[1].waitForFunction(()=>document.getElementById("conn-state").textContent==="已连接");
        assert.equal(await pages[1].locator('.seat[data-viewer="true"]').getAttribute("data-seat-id"),seatIds[1]);
        result.reconnected=true;
        await both(p=>p.click("#ready-toggle"));
      }
    }
    if (measure) {
      summarizeVisibility(proof);
      assert.equal(proof.summary.events,15);
      assert.equal(proof.summary.page_samples,30);
    }
    step("leave");
    result.balances=[];
    for(const p of pages){
      if(!await p.isVisible("#leave-btn"))await p.click("#toggle-room-details");
      await p.click("#leave-btn");
      await p.click("#exit-confirm");
      await p.waitForSelector("#entry-view");
      await p.click("#nav-profile");
      result.balances.push(Number((await p.textContent("#player-balance")).replaceAll(",","")));
    }
    assert.equal(result.balances[0]+result.balances[1],2000);
    await Promise.all(responseChecks);
    assert.deepEqual(result.activations,[1,1]);
    assert.deepEqual(result.evaluations.map(list=>list.length),caps);
    assert.deepEqual(result.errors,[]);
    result.result="pass";
  } catch(e) {
    if (measure) proof.partial_frames=await both(p=>p.evaluate(()=>
      [...(window.__bubbleProbe?.frames ?? [])].map(([sequence,frame])=>({sequence,...frame}))
    ).catch(()=>null));
    result.failure={phase, error:e.message, stack:e.stack?.split("\n").slice(1,5)};
    result.usage=agents.map(a=>a.active?.runner.usage());
    result.ui=await both(p=>p.evaluate(()=>["companion-hand","companion-remaining","model-connection-state","global-error","conn-state","hand-index","street"].map(id=>document.getElementById(id)?.textContent)).catch(()=>null));
    throw e;
  } finally {
    gap?.resolve();
    const cleanup=async f=>{try{await f();}catch(e){result.cleanup.push(e.name);}};
    await cleanup(()=>browser?.close());
    for (const a of agents)await cleanup(async()=>assert.equal((await a.stop()).cleanup_ok,true));
    await cleanup(()=>beta?.close());
    if(result.cleanup.length)result.result="fail";
    result.wall_ms=Date.now()-start;
    fs.writeFileSync(path.join(out,"result.json"),JSON.stringify(result,null,2)+"\n",{flag:"wx"});
    console.log(out,result.result);
    assert.equal(result.cleanup.length,0);
  }
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
