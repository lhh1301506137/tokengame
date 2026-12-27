"use strict";

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { buildPlaytestCard } = require("../scripts/playtest-card.cjs");
const { loadPlaywright } = require("./playwright-resolve.cjs");
const { outputDirectory } = require("./review-recovery-browser.cjs");

async function run(out) {
  const dir = outputDirectory(out);
  const card = buildPlaytestCard(dir);
  const report = { result:"fail", zip:card.bundle.sha256, card:card.sha256, network:[], errors:[], checks:[], models:0 };
  const check = (message, expected) => { assert.ok(expected, message); report.checks.push(message); };
  const browser = await loadPlaywright().chromium.launch({ headless:true, args:["--disable-background-networking"] });
  try {
    const context = await browser.newContext({ offline:true, serviceWorkers:"block" });
    await context.route(/^https?:/,route=>{
      report.network.push(new URL(route.request().url()).protocol);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror",error=>report.errors.push(error.name));
    page.on("console",message=>{if(message.type()==="error")report.errors.push(message.text().slice(0,100));});
    await page.addInitScript(()=>{
      window.clipboardCalls=[];
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
        async writeText(text){
          window.clipboardCalls.push(text);
          if(window.deny)throw Error("denied");
          if(window.hold)await new Promise(resolve=>{ window.release=resolve; });
        }
      }});
    });
    await page.goto(pathToFileURL(card.file).href);
    const tab = i => page.locator("nav button").nth(i);
    const choose = (i,option) => page.locator("select").nth(i).selectOption({label:option});
    const feedback = ()=>page.inputValue("#result");
    const untested = async ()=>await page.isDisabled("#copy") && (await page.textContent("#total")).startsWith("0 / ");
    check("同目录入口指向实际生成的包和练习文件",await page.evaluate(([zip,practice])=>{
      const a=Array.from(document.links);
      return a.length===2 && a[0].href===zip && a[1].href===practice;
    }, [card.bundle.file,card.bundle.practice.file].map(s=>pathToFileURL(s).href)));
    for(const width of [1366,1024,850]){
      await page.setViewportSize({width,height:768});
      for(let i=0;i<3;i++){
        await tab(i).click();
        check(width+" · "+i+" · 未填默认为未试，整页和各选择框可读",await untested() && await page.evaluate(n=>
          document.documentElement.scrollWidth<=innerWidth &&
          document.querySelectorAll("select").length===n &&
          Array.from(document.querySelectorAll("select")).every(s=>s.labels.length===1 && s.getBoundingClientRect().right<=innerWidth &&
            s.clientWidth>=124 && s.selectedIndex===0), [5,7,6][i]));
        if(width===1366 || (width===850 && i===1)) {
          await page.screenshot({path:path.join(dir,"path-"+i+"-"+width+".png"),fullPage:true});
        }
      }
    }
    await tab(0).click();
    await choose(0,"有问题");
    check("提示对应该步骤，摘要只包含本轮结论", (await page.textContent("#guide")).includes("01-Check") &&
      (await feedback()).includes("有问题") && !(await feedback()).includes("仅我提问"));
    await tab(1).click();
    await page.getByText("怎样绑定两段已有的 Codex 对话").click();
    check("原会话绑定说明可按需展开", await page.isVisible("details[open] p") && (await page.textContent("details[open] p")).includes("5 分钟"));
    await choose(4,"已确认沉默");
    check("最末一行反馈完整可见",await page.locator("#result").evaluate(el=>el.scrollHeight<=el.clientHeight));
    check("静默单列，未把手动试打的结果带入双会话", (await feedback()).includes("已确认沉默") &&
      !(await feedback()).includes("有问题") && (await feedback()).includes(card.version));
    await tab(2).click();
    for(let i=0;i<6;i++)await choose(i,i===3?"只打了部分":i===4?"两席当手可见":"符合预期");
    check("全部选择不等于验收通过，未满十手有提示", (await page.textContent("#guide")).includes("部分") &&
      !/验收通过|已打满十手/.test(await feedback()));
    check("没有自动复制",await page.evaluate(()=>window.clipboardCalls.length===0));
    await page.click("#copy");
    check("只复制当前可见摘要",await page.evaluate(()=>window.clipboardCalls.length===1 &&
      window.clipboardCalls[0]===document.querySelector("#result").value));
    await page.evaluate(()=>{window.deny=true;});
    await page.click("#copy");
    check("剪贴板不可用时完整选中",await page.evaluate(()=>{
      const box=document.getElementById("result");return document.activeElement===box &&
        box.readOnly && box.selectionStart===0 && box.selectionEnd===box.value.length;
    }));
    await page.evaluate(()=>{window.deny=false;window.hold=true;});
    await page.click("#copy");
    await tab(0).focus();
    await page.keyboard.press("Enter");
    await page.evaluate(()=>window.release());
    check("返回保留选择，延迟复制不覆盖新路线提示", (await feedback()).includes("有问题") &&
      !(await page.textContent("#status")).includes("已复制"));
    await choose(0,"还没试");
    check("撤回最后一项重新锁定复制",await untested());
    await page.reload();
    await tab(2).click();
    check("刷新后清空，未访问外部站点",await untested() && report.errors.length+report.network.length===0);
    report.result="pass";
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(dir,"card-check.json"),JSON.stringify(report,null,2)+"\n",{ flag:"wx" });
    console.log(report.result,report.checks.length,card.sha256);
  }
}

if(require.main===module)run(process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1;});
