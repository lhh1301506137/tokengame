"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash } = require("node:crypto");

const digest = s => createHash("sha256").update(s).digest("hex");
async function playerChecks(scope, count) {
  await scope.locator("#play").waitFor({ state: "visible" });
  // Only actions up to the selected step may appear in the timeline.
  assert.equal(await scope.locator("#history li:visible").count(), 1);
  assert.equal(await scope.locator("#chairs .chair").count(), count);
  assert.equal(await scope.locator("#chairs .dealer").count(), 1);
  const checks = await scope.locator("main").evaluate(el => {
    const doc = el.ownerDocument, w = doc.documentElement.clientWidth;
    const bad = [...doc.querySelectorAll(".chair,.stack,.line,.controls,header,#board,#status,aside")].filter(node => {
      const r = node.getBoundingClientRect();
      return r.left < -1 || r.right > w + 1 || node.scrollWidth > node.clientWidth + 2;
    }).map(node => node.id || node.className || node.tagName);
    return {bad,wide: doc.documentElement.scrollWidth > w + 1};
  });
  assert.deepEqual(checks, {bad:[],wide:false});
}

async function checkTableReplay(page, dir, game, review, i) {
  await page.click("#review-watch");
  const frame = page.frameLocator("#public-replay iframe");
  await playerChecks(frame, review.seats.length);
  const posts = review.opening.posted.reduce((sum, p) => sum+p.paid,0);
  assert.equal((await frame.locator("#status").innerText()).replace(/\s+/g,""), "投入"+posts);
  const save = page.waitForEvent("download");
  await page.click("#replay-save");
  const file = path.join(dir, game+"-seat-"+i+".html");
  const download = await save;
  assert.equal(download.suggestedFilename(),"TokenGold-"+game+"-replay.html");
  await download.saveAs(file);
  const html=fs.readFileSync(file,"utf8");
  for (const token of [review.hand_id, ...review.seats.flatMap(s => [s.seat_id,s.nickname]),
    "profile_key","viewer_seat_id","savedAt","hole_cards","session_token","invite_code"]) {
    assert.ok(!html.includes(token), "匿名回放不得携带牌桌凭据和身份");
  }
  const last = review.actions.length+1;
  assert.equal(await frame.locator("#progress").getAttribute("max"), String(last));
  for (let j = 1; j <= review.actions.length; j++) {
    await frame.locator("#next").click();
    if (j === review.actions.length) await page.screenshot({
      path:path.join(dir,game+"-table-replay-"+i+".png"),animations:"disabled",
      mask:[page.locator("#invite-code, #join-code, .seat-hole, #player-id")],
    });
    const actions = review.actions.slice(0,j);
    const expected = review.seats.map(row => row.start -
      review.opening.posted.filter(p=>p.seat===row.seat).reduce((sum,p)=>sum+p.paid,0) -
      actions.filter(a=>a.seat===row.seat).reduce((sum,a)=>sum+(a.paid||0),0));
    const numbers = await frame.locator(".stack").allTextContents();
    assert.deepEqual(numbers.map(Number),expected);
    assert.equal(await frame.locator(".card").count(),actions.findLast(a=>a.street)?.board?.length??0);
    assert.equal(await frame.locator("#history li:visible").count(),j+1);
  }
  await frame.locator("#next").click();
  assert.deepEqual((await frame.locator(".stack").allTextContents()).map(Number),review.seats.map(s=>s.end));
  assert.equal(await frame.locator("#play").innerText(),"重播");
  await frame.locator("#prev").click();
  assert.equal(await frame.locator("#progress").inputValue(),String(last-1));
  await page.click("#replay-close");
  await page.locator("#public-replay").waitFor({state:"hidden"});
  assert.equal(await page.locator("#public-replay iframe").count(),0);
  assert.ok(await page.isVisible("#hand-review"));
  return digest(html);
}

async function checkFile(browser, dir, game) {
  const file = path.join(dir, game+"-seat-0.html");
  const url = pathToFileURL(file).href;
  const context = await browser.newContext({offline:true,viewport:{width:375,height:812},serviceWorkers:"block"});
  const unexpected=[];
  try {
    const p = await context.newPage();
    p.setDefaultTimeout(6000);
    p.on("pageerror",e=>unexpected.push(e.message));
    p.on("console",m=>{ if(m.type()==="error") unexpected.push(m.text()); });
    p.on("request",r=>{ if(r.url()!==url) unexpected.push(r.resourceType()); });
    await p.goto(url);
    await playerChecks(p,2);
    await p.click("#speed"); await p.click("#speed");
    assert.equal(await p.innerText("#speed"),"2×");
    await p.click("#play");
    await p.waitForFunction(()=>document.querySelector("#progress").valueAsNumber>=1);
    await p.click("#play");
    assert.equal(await p.innerText("#play"),"播放");
    await p.focus("#progress");
    await p.keyboard.press("Home");
    assert.equal(await p.inputValue("#progress"),"0");
    await p.click("#end");
    await p.click("#play");
    assert.equal(await p.inputValue("#progress"),"0");
    await p.click("#play");
    const bar=p.locator("#progress");
    await bar.evaluate(b=>{b.value=String(Number(b.max)-1);b.dispatchEvent(new Event("input"));});
    await p.click("#play");
    await p.waitForFunction(()=>document.getElementById("play").textContent==="重播");
    await p.screenshot({path:path.join(dir,game+"-offline.png"),animations:"disabled",fullPage:true});
    assert.ok(await p.evaluate(()=> !navigator.onLine && !localStorage.length && !sessionStorage.length && !document.cookie));
    assert.deepEqual(unexpected,[]);
  } finally { await context.close(); }
}

async function checkLibraryReplay(page, expected) {
  await page.getByRole("button",{name:"牌桌回放",exact:true}).click();
  const frame = page.frameLocator("#public-replay iframe");
  await playerChecks(frame,2);
  const html=await page.locator("#public-replay iframe").getAttribute("srcdoc");
  assert.equal(digest(html),expected);
  await page.keyboard.press("Escape");
  await page.locator("#public-replay").waitFor({state:"hidden"});
}
module.exports = { checkTableReplay, checkFile, checkLibraryReplay };
