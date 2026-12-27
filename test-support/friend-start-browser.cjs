"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const {pathToFileURL} = require("node:url");
const {unpack} = require("./friend-session-browser.cjs");
const {outputDirectory} = require("./review-recovery-browser.cjs");
const {loadPlaywright} = require("./playwright-resolve.cjs");

async function run(out) {
  const dir = outputDirectory(out);
  const {root,start,zip} = unpack(dir);
  const result = {result:"fail", sha256:zip.sha256, version:start.packageVersion, errors:[],
    network:[], views:[], keyboard:false, manual:false, practice:false, models:0};
  const file = name => pathToFileURL(path.join(root,name)).href;
  const browser = await loadPlaywright().chromium.launch({headless:true,args:["--disable-background-networking"]});
  try {
    const context = await browser.newContext({offline:true,serviceWorkers:"block"});
    await context.route(/^https?:/,route=>{
      result.network.push(new URL(route.request().url()).protocol);
      return route.abort();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    page.on("pageerror",error=>result.errors.push(error.message));
    page.on("console",event=>{if(event.type()==="error") result.errors.push(event.text().slice(0,130));});
    await page.goto(file("00-Open.html"));
    assert.ok((await page.textContent("footer")).includes(result.version));
    await page.locator("#practice").focus();
    await page.keyboard.press("ArrowDown");
    assert.ok(await page.isVisible("#pair"));
    assert.equal(await page.getAttribute("#pair .go","href"),"http://127.0.0.1:7802/");
    await page.keyboard.press("ArrowUp");
    assert.ok(await page.isVisible("#intro"));
    result.keyboard=true;
    for (const [width,height] of [[1366,768],[960,740],[800,820]]) {
      await page.setViewportSize({width,height});
      for(const [input,panel] of Object.entries({local:"pair",join:"guest",host:"room",ai:"assistant",practice:"intro"})){
        await page.locator("nav label").filter({has:page.locator("#"+input)}).click();
        const visible=page.locator("article:visible");
        assert.equal(await visible.count(),1);
        assert.equal(await visible.getAttribute("id"),panel);
        const check=()=>page.evaluate(()=>[...document.querySelectorAll("html,article,nav,li,label,details")].every(n=>n.scrollWidth<=n.clientWidth+1));
        assert.ok(await check(),panel+" "+width);
        if(width===1366 || (width===800 && input==="ai")) {
          await page.screenshot({path:path.join(dir,input+"-"+width+".png"),fullPage:true});
        }
        for(const section of await visible.locator("details").all()){
          await section.locator("summary").click();
          assert.ok(await section.locator("p").first().isVisible());
          assert.ok(await check());
          await section.locator("summary").click();
        }
        result.views.push([width,panel]);
      }
    }
    await page.click("header a");
    await page.waitForURL(file("00-START-HERE.txt"));
    assert.match(await page.textContent("body"),/TokenGold 好友内测 · Windows/);
    result.manual=true;
    await page.goto(file("00-Open.html"));
    await page.click("#intro .go");
    await page.waitForURL(file("06-Practice.html"));
    await page.click("#change");
    assert.deepEqual(await page.locator("#choose-game option").allTextContents(),["德州扑克","炸金花"]);
    result.practice=true;
    assert.equal(start.verifyPackage(root),zip.count-1);
    assert.deepEqual(result.network,[]);
    assert.deepEqual(result.errors,[]);
    result.result="pass";
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(dir,"start-check.json"),JSON.stringify(result,null,2)+"\n",{flag:"wx"});
    console.log(dir,result.result,result.views.length);
  }
}
if(require.main===module)run(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
