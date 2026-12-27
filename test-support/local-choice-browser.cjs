"use strict";
// Exercise the actual dialog above live turns, using two empty browser profiles.
const path = require("node:path");
const assert = require("node:assert/strict");
const { main } = require("./seat-exit-browser.cjs");

async function play({ pages, dir, data, check, open, waitText }) {
  const [a,b] = pages;
  const active = (p, n) => p.waitForFunction(n => {
    const v = JSON.parse(window.render_game_to_text());
    return v.room?.hand_index===n && v.action_panel?.is_actor;
  }, n);
  const saved = p => p.waitForFunction(() => !!document.querySelector(".library-row"));
  const seatStack = p => p.evaluate(()=>JSON.parse(window.render_game_to_text()).seats.find(s=>s.is_viewer).stack);
  const clickIn = (p, label) => p.locator("#hand-library").getByRole("button",{name:label,exact:true}).click();
  async function capture(p,name) {
    const dialog = p.locator("#local-choice");
    await dialog.waitFor();
    const ok = await dialog.evaluate(n=>{
      const rect=n.getBoundingClientRect();
      return rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight
        && n.scrollWidth<=n.clientWidth+1 && [...n.querySelectorAll("button")].filter(b=>b.offsetWidth)
          .every(b=>b.offsetHeight>=42 && b.getBoundingClientRect().bottom<=innerHeight);
    });
    check(name+" 确认内容、按钮和返回入口不出屏",ok);
    const file=name+".png";
    await dialog.screenshot({path:path.join(dir,file),animations:"disabled"});
    data.pictures.push(file);
  }
  data.phase="legacy";
  const legacy = (name) => a.evaluate(n => localStorage.setItem("tokengold.ai-studio.v1",JSON.stringify({
    name:n,avatar:"练",persona:"本机合成草稿",mode:"default",maxSpeeches:6,maxWaitSeconds:25,
  })),name);
  await a.click("#nav-studio");
  await a.click("#ai-global-tab");
  await a.fill("#ai-profile-name","保留编辑");
  const details=a.locator(".studio-history:has(#ai-profile-import)");
  await details.locator("summary").click();
  await legacy("旧记录");
  await a.click("#ai-profile-import");
  await a.waitForSelector("#local-choice:modal");
  check("弹窗初始焦点是取消，既不显示人格也不暴露游戏身份",await a.evaluate(()=>
    document.activeElement.id==="local-cancel" && !/旧记录|本机合成草稿|TG-/.test(document.getElementById("local-choice").textContent)));
  const n0=data.views[0];
  await legacy("后写记录");
  await a.waitForSelector("#local-change");
  check("确认时草稿来源已变化，不采纳旧稿也不自动改用新稿", data.views[0]>n0 && await a.isDisabled("#local-accept")
    && await a.inputValue("#ai-profile-name")==="保留编辑");
  await capture(a,"legacy-replaced");
  await a.keyboard.press("Escape");
  await a.waitForSelector("#ai-profile-import:enabled");
  await a.click("#ai-profile-import");
  await a.click("#local-accept");
  await a.waitForFunction(()=>document.getElementById("ai-profile-name").value==="后写记录");
  check("重开后只改草稿，未接入模型或改变原本机记录", await a.evaluate(()=>
    JSON.parse(localStorage.getItem("tokengold.ai-studio.v1")).name==="后写记录"));
  await a.click("#nav-game");
  data.phase="first";
  for (const p of pages) {
    await p.click("#nav-profile");
    await p.check("#hand-library-save");
    await p.click("#nav-game");
    await p.click("#ready-toggle");
  }
  await active(a,1);
  await a.click('#action-buttons [data-action="fold"]');
  await Promise.all(pages.map(saved));
  data.phase="local-choices";
  await b.click("#nav-profile");
  await clickIn(b,"清空牌谱");
  await b.waitForSelector("#local-choice:modal");
  await active(b,2);
  await b.waitForSelector("#local-return");
  const ms = await b.innerText("#local-clock");
  const n = data.actions[1].length;
  await b.waitForFunction(old=>document.getElementById("local-clock").innerText!==old,ms);
  check("打开清空时新一手轮到自己，仍显示秒数且持续更新", /轮到你.*\d+ 秒/.test(ms));
  await capture(b,"turn-320");
  await b.click("#local-return");
  check("返回行动只取消本机操作，保留原牌谱、保存选项和行动权",data.actions[1].length===n &&
    await b.isHidden("#local-choice") && await b.isChecked("#hand-library-save") &&
    await b.locator(".library-row").count()===1 && await b.evaluate(()=>document.activeElement.id==="actions"));
  data.phase="second";
  await b.click("#sitout-toggle");
  await b.waitForFunction(()=>JSON.parse(window.render_game_to_text()).seats.some(s=>s.is_viewer && s.sit_out_after_hand));
  await b.click('#action-buttons [data-action="fold"]');
  for (const p of pages) {
    await p.waitForFunction(()=>document.querySelectorAll(".library-row").length===2);
    check("两手结算后各自回到 200", (await seatStack(p))===200);
  }
  data.phase="review";
  await b.click("#nav-profile");
  await clickIn(b,"删除本手");
  await capture(b,"delete-320");
  await b.click("#local-cancel");
  check("取消删除未移除任何记录",await b.locator(".library-row").count()===2);
  await clickIn(b,"删除本手");
  await b.click("#local-accept");
  await b.waitForFunction(()=>document.querySelectorAll(".library-row").length===1);
  await clickIn(b,"清空牌谱");
  await b.click("#local-accept");
  await b.waitForFunction(()=>!document.querySelector("#hand-library-save").checked);
  check("本机清空后两页互不影响",await b.locator(".library-row").count()===0 && await a.locator(".library-row").count()===2);
  await b.click("#nav-game");
  data.phase="release";
  for(const p of pages) {
    await open(p);
    await p.click("#exit-confirm");
    await waitText(p,"cash-out-status","钱包余额 1000");
  }
  assert.deepEqual(data.releases,[1,1]);
  check("两手均为玩家本人弃牌，不产生额外指令或模型调用", data.actions.every(list=>list.filter(x=>x==="hand.act").length===1)
    && data.errors.length===0 && !data.blocked);
}
if (require.main===module) main({play}).catch(e=>{console.error(e.name);process.exitCode=1;});
