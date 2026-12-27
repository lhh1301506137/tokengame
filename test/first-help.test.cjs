"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { describe } = require("../web/table/connection-guide.js");
const driver = { reachable:true, approved:true, deviceDriverReady:true, state:"authorized" };
const playing = { seated:true, synced:true, playing:true };
const active = { ...driver, driverReady:true };
const status = (s,label) => describe(s).rows.find(r=>r.label===label).value;

test("排查不回显宿主、身份、错误和用户输入", () => {
  const secret = "NEVER_IN_A_REPORT_112233";
  const agent = { ...driver, error:secret, checkedAt:secret, deviceAiReady:true,
    gameSession:{state:secret, session_id:secret}, companion:{host:secret, settings:{model:secret}},
    privateTest:{scope:"device",text:secret, runtime:{model:secret}} };
  const report=describe({agent, player:{id:secret}, incoming:secret, catalog:secret, receipt:secret});
  assert.ok(!JSON.stringify(report).includes(secret));
  assert.equal(report.summary.split("\n").length,8);
  assert.equal(report.summary,["TokenGold · 网页版本 源码版", ...report.rows.map(r=>r.label+" · "+r.value)].join("\n"));
  assert.equal(report.rows.filter(r=>r.tone==="ok").length,5);
});

test("游戏库、钱包、待核入座与原席断网分开判断，优先恢复原座", () => {
  assert.equal(status({catalog:"ready"},"牌桌"),"游戏库可用 · 未入座");
  assert.match(describe({walletError:true, player:true}).tip,/保留本站数据/);
  assert.match(describe({occupied:true, agent:driver}).tip,/原浏览器/);
  assert.match(describe({receipt:true, catalog:"unavailable",walletError:true}).tip,/找回原座位/);
  assert.match(describe({receipt:true,scopeOpen:true,settling:true}).tip,/返回查找原座位.*找回原座位/);
  assert.match(describe({receipt:true, retryOnly:true}).tip,/重试本次入座/);
  assert.equal(status({receipt:true},"本席 AI"),"等待入座结果");
  assert.match(describe({...playing,confirm:true}).tip,/无需再次买入/);
  assert.equal(status({seated:true,agent:active},"牌桌"),"等待同步");
  assert.equal(status({seated:true,agent:active},"本席 AI"),"待核对");
  assert.equal(status({seated:true,agent:{...active,aiReady:true,privateTest:{scope:"seat"}}},"AI 私测"),"可选 · 暂无验证");
  assert.match(describe({seated:true,cleanup:true}).tip,/原页面/);
  assert.match(describe({previewError:true}).tip,/核对邀请/);
  assert.match(describe({previewIssue:"version"}).tip,/刷新/);
  assert.match(describe({previewIssue:"full"}).tip,/空位/);
});

test("尚未检查、仅保留授权、状态过期、助手暂时失联和拒绝授权给出不同处理方式", () => {
  assert.equal(status({},"本机助手"),"未检查");
  const agent = {state:"error",canDisconnect:true,approved:true,deviceDriverReady:true};
  assert.equal(status({agent},"网页授权"),"待核对");
  assert.doesNotMatch(describe({agent}).tip,/自动核对/);
  assert.match(describe({agent:{...agent,statusRetryPending:true}}).tip,/自动核对/);
  assert.equal(status({agent:{...driver,state:"stale"}},"网页授权"),"待核对");
  assert.match(describe({agent:{state:"error",setup:{step:1}}}).tip,/05-AI/);
  assert.match(describe({agent:{state:"error",reachable:true,setup:{step:2}}}).tip,/检查网页授权/);
  assert.match(describe({agent:{...driver, approvalUrl:"secret"}}).tip,/本机确认页/);
  assert.match(describe({agent:driver,missingLink:true}).tip,/完整链接/);
});

test("原座位未释放、钱包或桌规未读、买入不足时不建议直接入桌", () => {
  const s = {agent:driver, player:true};
  assert.match(describe({...s,settling:true}).tip,/不要再次买入/);
  assert.match(describe({...s,settling:true,walletError:true}).tip,/核对钱包/);
  assert.match(describe({...s,walletPending:true}).tip,/等待钱包/);
  assert.match(describe({...s,previewWaiting:true}).tip,/等待牌桌/);
  assert.match(describe({...s,scopeOpen:true,insufficient:true}).tip,/筹码不足/);
  assert.equal(status({...s,settling:true},"本席 AI"),"待核对");
});

test("核对任务、确认采用和创建会话按界面实际可用入口提示", () => {
  const agent = {...driver, deviceDriverReady:false, gameCatalog:{adoptableId:"sensitive"}};
  assert.match(describe({agent}).tip,/确认使用此游戏会话/);
  assert.match(describe({agent:{...agent,hostState:"in_use"}}).tip,/其他页面/);
  assert.match(describe({agent:{...agent,seatSlotOccupied:true}}).tip,/核对本机任务/);
  assert.match(describe({agent:{...agent,gameCatalog:{sessions:[]}}}).tip,/创建/);
  assert.match(describe({agent,cleanup:true}).tip,/重新授权网页/);
  assert.match(describe({agent:{...agent,canDisconnect:true},cleanup:true}).tip,/断开本网页授权/);
  assert.equal(status({agent:{...agent,state:"testing"}},"AI 私测"),"正在核对测试状态");
});

test("已连载体、首次创建、仅可私测与真实私测回执分开", () => {
  const seatTest = {...driver,deviceAiReady:true,privateTest:{scope:"seat"}};
  assert.equal(status({agent:driver},"游戏会话"),"载体已连接 · 会话未报告");
  assert.match(status({agent:{...driver,gameSession:{state:"awaiting_first_turn"}}},"游戏会话"),/首次发言时建立/);
  assert.match(describe({agent:{...driver,gameSession:{state:"desktop_test_only"}}}).tip,/只能测试/);
  assert.match(describe({agent:driver,incompatible:true}).tip,/支持本桌/);
  assert.equal(status({agent:seatTest},"AI 私测"),"可选 · 暂无验证");
  assert.equal(status({agent:{...driver,privateTest:{scope:"device"}}},"AI 私测"),"可选 · 暂无验证");
  assert.equal(status({agent:{...driver,deviceAiReady:true,privateTest:{scope:"device"}}},"AI 私测"),"已收到设备回复");
  assert.equal(status({...playing,agent:{...seatTest,driverReady:true,aiReady:true}},"AI 私测"),"已收到本席回复");
  assert.match(describe({agent:{...driver,state:"testing",sessionTestWaiting:true}}).tip,/不要重发/);
  const failed={...driver,setup:{step:4},error:"failed"};
  assert.equal(status({agent:failed},"AI 私测"),"回执未确认");
  assert.match(describe({agent:failed}).tip,/原游戏会话/);
});

test("旧席清理、已有绑定、其他窗口、本席可用不能互换", () => {
  const session = {...playing, bound:true, agent:driver};
  assert.match(describe({...session,cleanup:true}).tip,/旧席还需清理/);
  assert.match(describe(session).tip,/保留原任务/);
  assert.match(describe({...session,mismatch:true}).tip,/不一致/);
  assert.doesNotMatch(describe({...session,agent:{...driver,seatSlotOccupied:true}}).tip,/恢复选项/);
  assert.match(describe({...session,agent:active}).tip,/沉默/);
});

test("关 AI、未参局、手牌额度、整场预算与仅提问模式分别引导", () => {
  const base={...playing,agent:active};
  assert.match(describe({...base,off:true,capped:true}).tip,/打开座位/);
  assert.match(describe({...base,playing:false}).tip,/入局后/);
  assert.match(describe({...base,capped:true}).tip,/下一手/);
  assert.match(describe({...base,capped:true,exhausted:true}).tip,/不会清零/);
  assert.match(describe({...base,byRequest:true}).tip,/提问后/);
  assert.match(status({...base,reserved:"hand"},"本席 AI"),/本手最后 1 次留给提问/);
  assert.match(status({...base,reserved:"session"},"本席 AI"),/整场最后 1 次留给提问/);
  assert.match(describe({...base,reserved:"hand",capped:true}).tip,/下一手/);
  assert.match(describe({...base,reserved:"session",playing:false}).tip,/入局后/);
});
