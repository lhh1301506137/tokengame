"use strict";
// 真正的同源标签页、Web Locks 与 storage 通知。牌局结算是合成输入，不启动牌桌。
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync, mkdirSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { denyWorkers } = require("./replay-browser.cjs");

async function run() {
  const out = path.resolve(process.argv[2]);
  mkdirSync(out);
  const started = performance.now();
  const report = { status: "fail", steps: [], models: 0, requests_outside_fixture: 0, pages: 0, errors: [] };
  const player = "TG-" + randomUUID();
  const ids = Array.from({ length: 10 }, () => randomUUID());
  const origin = "http://127.0.0.1:62928";
  const markup = readFileSync(path.resolve(__dirname, "../web/table/index.html"), "utf8")
    .match(/<dialog id="local-choice"[\s\S]*?<\/dialog>/)[0];
  const sources = new Map(["hand-library.mjs", "hand-insights.mjs", "companion-feedback.mjs","table-experience.js"]
    .map(name => [origin + "/" + name, readFileSync(path.resolve(__dirname, "../web/table", name))]));
  let browser, phase = "start";
  try {
    browser = await loadPlaywright().chromium.launch({ headless:true, args:["--disable-background-networking"] });
    const context = await browser.newContext();
    await denyWorkers(context, () => report.errors.push("worker"));
    await context.route("**/*", route => {
      const url = route.request().url();
      if (url === origin + "/") return route.fulfill({ contentType: "text/html; charset=utf-8",
        body: '<!doctype html><meta charset="utf-8"><main></main>' + markup + '<script src="/table-experience.js"></script>' });
      if (sources.has(url)) return route.fulfill({ contentType:"text/javascript", body:sources.get(url) });
      report.requests_outside_fixture++;
      return route.abort();
    });
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    report.pages = pages.length;
    await Promise.all(pages.map(async p => {
      p.setDefaultTimeout(4000);
      p.on("pageerror", () => report.errors.push("page"));
      p.on("dialog", d => { report.errors.push("native"); return d.dismiss(); });
      await p.goto(origin);
      await p.evaluate(async ({player,ids}) => {
        const { createHandLibrary } = await import("/hand-library.mjs");
        const modal = window.TokenGoldPlay.localPrompt(id=>document.getElementById(id),()=>{});
        const library = createHandLibrary({root:document.querySelector("main"),labels:{fold:"弃牌"},
          ask:(info,valid)=>modal.ask(info,()=>({valid:valid()}))});
        window.addEventListener("storage", () => modal.update());
        library.setPlayer(player);
        window.key = "tokengold.hand-library.v1." + player;
        const review = n => ({
          hand_id:"hand-" + n + "-" + ids[n], hand_index:n, board:[], omitted:0, actions:[{seat:1,action:"fold"}],
          seats:[{seat:1,seat_id:"me",start:200,end:199,net:-1},{seat:2,seat_id:"other",start:200,end:201,net:1}]
        });
        window.observe = n => library.observe({viewer_seat_id:"me", room:{game_id:"holdem"},
          seats:[{seat_id:"me",player_id:player,is_viewer:true,seat_index:0}],
          last_review:review(n), review_window:{reviews:[review(7)]} });
        window.drain = () => navigator.locks.request(window.key, () => {});
      }, {player,ids});
    }));
    const [a,b] = pages;
    const observe = (p,n) => p.evaluate(async n => { window.observe(n); await window.drain(); },n);
    const verify = async (description, numbers) => {
      phase = description;
      await Promise.all(pages.map(async p => {
        await p.waitForFunction(length => document.querySelectorAll(".library-row").length === length, numbers.length);
        const stored = await p.evaluate(() => JSON.parse(localStorage.getItem(window.key))?.hands.map(h=>h.number) ?? []);
        assert.deepEqual(stored,numbers);
      }));
      report.steps.push(description);
    };
    const toggle = async enabled => {
      phase = enabled ? "enable" : "disable";
      await a.locator("#hand-library-save").setChecked(enabled);
      await a.evaluate(() => window.drain());
      await b.waitForFunction(v => document.querySelector("#hand-library-save").checked === v, enabled);
    };
    const confirm = async label => {
      phase = label;
      await a.getByRole("button", { name:label, exact:true }).click();
      await a.click("#local-accept");
      await a.evaluate(() => window.drain());
    };
    await toggle(true);
    await observe(a,1);
    await verify("只保存最新结算，补回的旧手未写入",[1]);
    await confirm("删除本手");
    await verify("删除同步到第二页",[]);
    await observe(a,2);
    await observe(b,1);
    await verify("第二页迟到的第一手未复活",[2]);
    await toggle(false);
    await observe(a,3);
    await toggle(true);
    await observe(a,4);
    await observe(b,3);
    await verify("暂停期间跳过的结算未被另一页补存",[4,2]);
    phase = "queue";
    // 同一个真实浏览器锁上先排暂停、再开两个操作，另一页仍依据旧开关排入旧结算。
    await a.evaluate(async () => {
      await new Promise(ready => {
        window.held = navigator.locks.request(window.key, () => new Promise(release => {
          window.release = release; ready();
        }));
      });
      const toggle = document.querySelector("#hand-library-save");
      toggle.click();
      toggle.click();
    });
    await b.evaluate(() => window.observe(5));
    await a.waitForFunction(async () => (await navigator.locks.query()).pending.filter(l => l.name === window.key).length === 3);
    await a.evaluate(async () => { window.release(); await window.drain(); });
    assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem(window.key)).enabled), true);
    await verify("暂停前排队的旧结算未穿过新一轮保存授权",[4,2]);
    await observe(b,6);
    await verify("重新开启后新手正常保存",[6,4,2]);
    phase = "clear-reading";
    const clear = () => a.locator("main").getByRole("button",{name:"清空牌谱"}).click();
    await clear();
    assert.match(await a.innerText("#local-message"),/共 3 手/);
    await observe(b,7);
    await a.waitForSelector("#local-change");
    assert.equal(await a.isDisabled("#local-accept"),true);
    await a.click("#local-cancel");
    await verify("清空提示打开后另一页新增一手，旧确认失效",[7,6,4,2]);
    phase = "clear-queue";
    await clear();
    await b.evaluate(async () => new Promise(ready => {
      window.held = navigator.locks.request(window.key, () => new Promise(release => {
        window.release=release;
        window.observe(8);
        ready();
      }));
    }));
    await b.waitForFunction(async()=> (await navigator.locks.query()).pending.filter(x=>x.name===window.key).length===1);
    await a.click("#local-accept");
    await a.waitForFunction(async()=> (await navigator.locks.query()).pending.filter(x=>x.name===window.key).length===2);
    await b.evaluate(async()=>{window.release();await window.drain();});
    await a.waitForFunction(()=>document.querySelector(".library-status").textContent.includes("未清空"));
    await verify("已确认后等待玩家锁，抢先结算的新牌谱仍保留",[8,7,6,4,2]);
    await confirm("清空牌谱");
    await verify("清空后两页均无牌谱",[]);
    for (const p of pages) assert.equal(await p.evaluate(() => localStorage.getItem(window.key)),null);
    assert.equal(context.pages().length,2);
    assert.deepEqual(report.errors,[]);
    assert.equal(report.requests_outside_fixture,0);
    report.status = "pass";
  } catch (err) {
    report.errors.push({ phase, name:err.name, line:err.stack?.match(/library-tabs-browser\.cjs:(\d+)/)?.[1] ?? null });
    process.exitCode = 1;
  } finally {
    await browser?.close();
    report.ms = Math.round(performance.now() - started);
    writeFileSync(path.join(out,"result.json"),JSON.stringify(report,null,2),{flag:"wx"});
    console.log(JSON.stringify(report));
  }
}
run().catch(err=>{ console.error(err.name); process.exitCode = 1; });
