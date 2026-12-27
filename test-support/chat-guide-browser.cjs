"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { questions, reactions } = require("../src/shared/companion-presets.js");
const { desktopGamePrompt } = require("../src/host/desktop-table-prompt.cjs");

function syntheticGameSession(i, make) {
  const binding = (i ? "b" : "a").repeat(64);
  const factory = ({ gameSession, taskStore }) => {
    assert.equal(gameSession, true);
    const driver = make(), id = randomUUID();
    return {
      ...driver,
      async connect() {
        assert.equal(taskStore.load(), null);
        const task = {schema:"tokengold.agent.game-task.v1",binding};
        taskStore.save({...task,state:"creating",runtime:null});
        taskStore.save({...task,state:"owned",
          runtime:{thread_id:id,model:"synthetic",model_provider:"fake",reasoning_effort:"low"}});
        await driver.connect();
      },
      gameSession:()=>({session_id:id,state:i ? "connected" : "desktop_game"}),
    };
  };
  factory.gameSessions = { host:"codex", binding:()=>binding };
  return factory;
}

// 仅接通合成会话。A 用正式的桌面消息生成函数，B 检查独立会话的公开时间线。
// 同一条普通聊天两边都可见，进入评估时的可读范围却不同。
function createGuide({ check, row, pages, game, dir }) {
  const ordinary = "开局随便聊一句。", prompt = questions[0];
  const hint = p => p.locator("#chat-guide");
  const note = p => hint(p).textContent();
  function inspect(i,c) {
    if (c.room.hand_index !== 1) return;
    const raw = c.timeline.some(m => m.payload?.text === ordinary);
    if (i) {
      check("B 的独立会话输入有公开原文", raw);
    } else {
      const value = desktopGamePrompt(c) ?? "";
      check("A 的桌面输入只含预设含义，普通聊天和问题原文均未转发",
        raw && !value.includes(ordinary) && !value.includes(prompt.text) && value.includes(prompt.meaning));
    }
  }
  async function before(usage) {
    row.phase = "guide-input";
    const [a,b] = pages;
    await Promise.all(pages.map(p=>p.waitForFunction(()=>document.querySelector(".reaction-toggle").textContent.includes("问 AI"))));
    check("A 桌面会话、B 独立会话，分别解释自己的聊天范围",
      (await note(a)).includes("不读原文") && (await note(b)).includes("可读对话"));
    await a.setViewportSize({width:320,height:568});
    await a.click("#open-table-chat");
    for (const [draft, expected] of [[prompt.text,"公开提问"], [prompt.text+" ","普通聊天"],
      [reactions[0][0],reactions[0][1]], [ordinary,"不读原文"]]) {
      await a.fill("#say-text",draft);
      check("A 草稿识别 "+expected+"，不回显或改写原文，无隐藏调用", (await note(a)).includes(expected) &&
        !(await note(a)).includes(draft) && await a.inputValue("#say-text") === draft &&
        !usage(0).calls && !usage(1).calls && !await a.isDisabled("#say-submit"));
    }
    for (const [i,p] of pages.entries()) {
      const form=p.locator("#say-form");
      check("页面 "+(i+1)+" 输入提示、表情和提交按钮无横向溢出",await form.evaluate(node=>
        document.documentElement.scrollWidth<=innerWidth+1 && node.scrollWidth<=node.clientWidth+1 &&
        ["chat-guide","say-submit","say-text","table-reactions"].every(id=>{
          const item=document.getElementById(id), box=item.getBoundingClientRect();
          return box.width>0 && box.left>=0 && box.right<=innerWidth+1 && item.scrollWidth<=item.clientWidth+1;
        })));
      await form.screenshot({path:path.join(dir,game+"-guide-"+i+".png"),animations:"disabled"});
    }
    await a.click("#say-submit");
    await Promise.all(pages.map(p=>p.locator("#timeline .bubble-text").filter({hasText:ordinary}).waitFor()));
    check("两页可读普通桌聊，均未为此调用",!usage(0).calls && !usage(1).calls);
    await a.setViewportSize({width:1440,height:960});
  }
  async function inFlight() {
    const a = pages[0];
    await a.waitForFunction(()=>document.getElementById("chat-guide").textContent.includes("结果待确认"));
    check("最后一次评估尚未结束，不会把次数用尽说成已得到答复",
      (await note(a)).includes("整场预算已用完"));
  }
  async function direct() {
    const [a,b] = pages;
    row.phase = "guide-reply";
    check("A 只提示本席直接回复，B 读到末尾不多提示",
      await a.isVisible("#chat-direct") && await a.isVisible("#chat-reply") && !await b.isVisible("#chat-reply"));
    await a.locator(".game-heading").screenshot({path:path.join(dir,game+"-unread.png"),animations:"disabled"});
    await a.click("#open-table-chat");
    check("从桌面直接读到自己的回答，不受两席到达顺序影响",await a.evaluate(()=>{
      const el=document.activeElement;
      return el.dataset.speaker==="SEAT_AI" && el.dataset.viewer==="true" && !!el.querySelector(".bubble-reference");
    }));
    await a.locator(".timeline-area").screenshot({path:path.join(dir,game+"-reply.png"),animations:"disabled"});
    if (await a.isVisible("#new-messages")) await a.click("#new-messages");
  }
  async function capped(n) {
    const [a,b] = pages;
    check("第 "+n+" 手 A 耗尽整场额度只可聊天，B 保留自己的提问入口",
      (await note(a)).includes("整场预算已用完") && (await note(b)).includes("可读对话")
      && (await b.textContent(".reaction-toggle")).includes("问 AI"));
  }
  async function withdrawn() {
    await hint(pages[0]).waitFor({state:"hidden"});
    check("撤权后清除原席会话提示，B 仍显示独立预算", !(await note(pages[0])) && !!await note(pages[1]));
  }
  return {sessions:syntheticGameSession, inspect, before, inFlight, direct, capped, withdrawn};
}
module.exports = { createGuide, syntheticGameSession };
