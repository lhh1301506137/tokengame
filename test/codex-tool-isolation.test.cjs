"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { fixture, initialize, threadResult, ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const finalItem = () => ({type:"agentMessage",id:"final",phase:"final_answer",text:'{"decision":{"kind":"silent"}}'});
function finish(api, threadId = "game", turnId = "turn", extra = []) {
  api.notify("turn/completed",{threadId,turn:{id:turnId,status:"completed",items:[...extra,finalItem()]}});
}
function ready(message, api) {
  initialize(message,api);
  if(message.method === "thread/start") api.respond(message.id,threadResult(message.params.ephemeral ? "probe" : "game"));
  if(message.method === "thread/resume") api.respond(message.id,threadResult(message.params.threadId));
}
const expectedToolRestrictions = {
  web_search: "disabled",
  "tools.experimental_request_user_input.enabled": false,
  "orchestrator.skills.enabled": false,
  "orchestrator.mcp.enabled": false,
  "agents.enabled": false,
  "features.multi_agent_v2": false,
  "features.goals": false,
};

for (const event of ["tool_activity", "server_request", "invalid_json"]) {
  test(`工具退出防护：空闲EOF宽限期间的${event}立即终止自有宿主`, async () => {
    const f = fixture(ready);
    const c = f.client();
    try {
      await c.startDedicatedThread();
      const closing = c.close();
      assert.deepEqual(f.child.kills, [], "合法空闲关闭仍应先给EOF机会");
      if (event === "tool_activity") {
        f.notify("item/started", {
          threadId: "game", turnId: "late-turn",
          item: { id: "tool", type: "commandExecution", command: "private-close-canary" },
        });
      } else if (event === "server_request") {
        f.raw(JSON.stringify({
          id: "approval", method: "item/commandExecution/requestApproval",
          params: { threadId: "game", command: "private-close-canary" },
        }) + "\n");
      } else {
        f.raw("{broken-private-close-canary\n");
      }
      // Synchronous assertion: waiting for close would conceal the old bug,
      // which only killed once the grace timer expired.
      assert.deepEqual([...f.child.kills], ["SIGTERM"]);
      const receipt = await closing;
      assert.deepEqual(receipt, { cleanup_ok: true });
      assert.equal(await c.close(), receipt);
      await assert.rejects(c.startDedicatedThread());
      assert.equal(f.spawns.length, 1);
      assert.equal(f.messages.filter(m => m.method === "thread/start").length, 1);
      assert.equal(f.messages.filter(m => m.method === "turn/start").length, 0);
      assert.equal(f.messages.some(m => m.id === "approval"), false, "不回复或批准宿主工具请求");
      assert.equal(JSON.stringify(receipt).includes("private-close-canary"), false);
    } finally { await c.close(); }
  });
}

test("工具退出防护：异常即时终止仍需close回执，不重置原清理截止", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(ready);
  f.child.kill = (signal = "SIGTERM") => { f.child.kills.push(signal); return true; };
  const c = f.client({ cleanupTimeoutMs: 100 });
  try {
    await c.startDedicatedThread();
    let settled = false;
    const closing = c.close();
    void closing.then(() => { settled = true; });
    t.mock.timers.tick(40);
    f.notify("item/started", { threadId: "game", turnId: "late", item: { id: "tool", type: "webSearch" } });
    assert.deepEqual([...f.child.kills], ["SIGTERM"]);
    f.child.emit("exit", 0, null);
    t.mock.timers.tick(59);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    assert.equal(settled, false, "exit和kill成功均不是close回执");
    t.mock.timers.tick(1);
    const receipt = await closing;
    assert.deepEqual(receipt, { cleanup_ok: false });
    assert.ok(f.child.kills.includes("SIGKILL"));
    f.child.emit("close", 0, null);
    assert.equal(await c.close(), receipt, "迟到close不能回写原失败");
    await assert.rejects(c.startDedicatedThread());
    assert.equal(f.spawns.length, 1);
  } finally {
    t.mock.timers.tick(1000);
    await c.close();
    t.mock.timers.reset();
  }
});

test("工具防护：新建、临时及恢复后每轮均发精确环境限制，不覆盖模型认证",async()=>{
  let turn = 0;
  const f=fixture((m,a)=>{
    ready(m,a);
    if(m.method === "turn/start") {const id=`turn-${++turn}`;a.respond(m.id,{turn:{id}});finish(a,m.params.threadId,id);}
  });
  const c=f.client();
  try {
    await c.startDedicatedThread(); await c.startEphemeralProbeThread(); await c.resumeThread("game");
    for(const id of ["game","game","probe"]) await c.runStructuredTurn({threadId:id,prompt:"synthetic context"});
    const starts=f.messages.filter(m=>m.method==="thread/start");
    assert.equal(starts.length,2);
    for(const {params:p} of starts) {
      assert.deepEqual(p.environments,[]);assert.deepEqual(p.dynamicTools,[]);assert.deepEqual(p.selectedCapabilityRoots,[]);
    }
    const resume=f.messages.find(m=>m.method==="thread/resume").params;
    for(const field of ["environments","dynamicTools","selectedCapabilityRoots"])assert.equal(Object.hasOwn(resume,field),false);
    for(const p of [...starts.map(m=>m.params),resume])assert.deepEqual(p.config,expectedToolRestrictions);
    const turns=f.messages.filter(m=>m.method==="turn/start");assert.equal(turns.length,3);
    for(const {params:p} of turns){assert.deepEqual(p.environments,[]);assert.equal(p.approvalPolicy,"never");
      assert.deepEqual(p.sandboxPolicy,{type:"readOnly",networkAccess:false});}
    for(const {params:p} of [...starts,...turns,{params:resume}])for(const key of ["model","modelProvider","effort","permissions"])
      assert.equal(Object.hasOwn(p,key),false);
    for(const {params:p} of turns)assert.equal(Object.hasOwn(p,"config"),false);
    assert.deepEqual(f.spawns[0].args,["app-server","--stdio"]);
  } finally {assert.equal((await c.close()).cleanup_ok,true);}
});

test("工具限制：调用方不能开启工具，宿主拒绝限制时不做无约束回退",async()=>{
  const f=fixture((m,a)=>{
    initialize(m,a);
    if(m.method==="thread/start")a.raw(JSON.stringify({id:m.id,error:{code:-32602,message:"unsupported restriction"}})+"\n");
  });
  const c=f.client();
  try {
    await assert.rejects(c.startDedicatedThread({config:{web_search:"live"}}),{code:"app_server_invalid_request"});
    await assert.rejects(c.resumeThread("game",{config:{"agents.enabled":true}}),{code:"app_server_invalid_request"});
    assert.equal(f.spawns.length,0);
    await assert.rejects(c.startDedicatedThread(),{code:"app_server_request_rejected"});
    const starts=f.messages.filter(m=>m.method==="thread/start");assert.equal(starts.length,1);
    assert.deepEqual(starts[0].params.config,expectedToolRestrictions);
    assert.equal(f.messages.filter(m=>m.method==="turn/start").length,0);
  }finally{assert.equal((await c.close()).cleanup_ok,true);}
});
for(const type of ["commandExecution","fileChange","mcpToolCall","dynamicToolCall","collabAgentToolCall","webSearch","imageView","imageGeneration","futureUnknownTool"]){
  test(`工具防护：拒收${type}，不让合法final掩盖工具活动`,async()=>{
    const f=fixture((m,a)=>{initialize(m,a);if(m.method!=="turn/start")return;
      a.respond(m.id,{turn:{id:"turn"}});
      a.notify("item/started",{threadId:"game",turnId:"turn",item:{id:"tool",type,arguments:"private-argument-canary"}});
      finish(a);
    });
    const c=f.client();
    try {await assert.rejects(c.runStructuredTurn({threadId:"game",prompt:"synthetic"}),e=>{
      assert.equal(e.code,"app_server_tool_activity_detected");assert.equal(e.message.includes("private-argument"),false);return true;});
      assert.ok(f.child.kills.length>0);assert.equal(f.messages.filter(m=>m.method==="turn/start").length,1);
      await assert.rejects(c.runStructuredTurn({threadId:"game",prompt:"do not retry"}));
      assert.equal(f.messages.filter(m=>m.method==="turn/start").length,1);
    }finally{assert.equal((await c.close()).cleanup_ok,true);}
  });
}
for(const phase of ["before_ack","completed_item","start_items","terminal_items","after_terminal"]){
  test(`工具防护：${phase}不能绕过拒收`,async()=>{
    const tool={id:"tool",type:"mcpToolCall",arguments:"private-synthetic"};
    const f=fixture((m,a)=>{initialize(m,a);if(m.method!=="turn/start")return;
      if(phase==="before_ack")a.notify("item/started",{threadId:"game",turnId:"turn",item:tool});
      a.respond(m.id,{turn:{id:"turn",items:phase==="start_items"?[tool]:[]}});
      if(phase==="completed_item")a.notify("item/completed",{threadId:"game",turnId:"turn",item:tool});
      finish(a,"game","turn",phase==="terminal_items"?[tool]:[]);
      if(phase==="after_terminal")a.notify("item/started",{threadId:"game",turnId:"turn",item:tool});
    });
    const c=f.client();try{await assert.rejects(c.runStructuredTurn({threadId:"game",prompt:"synthetic"}),{code:"app_server_tool_activity_detected"});}
    finally{assert.equal((await c.close()).cleanup_ok,true);}
  });
}
test("工具防护：非工具项、未知通知与其他线程不被误认作本次工具活动",async()=>{
  const f=fixture((m,a)=>{initialize(m,a);if(m.method!=="turn/start")return;
    a.respond(m.id,{turn:{id:"turn"}});
    a.notify("future/notification",{threadId:"game",item:{type:"futureTool"}});
    a.notify("item/started",{threadId:"other",turnId:"turn",item:{id:"other-tool",type:"commandExecution"}});
    const passive=["userMessage","reasoning","plan","contextCompaction"].map(type=>({id:type,type}));
    for(const item of passive)for(const method of ["item/started","item/completed"])a.notify(method,{threadId:"game",turnId:"turn",item});
    finish(a,"game","turn",passive);
  });const c=f.client();
  try{assert.deepEqual((await c.runStructuredTurn({threadId:"game",prompt:"synthetic"})).output,{kind:"silent"});assert.equal(f.child.kills.length,0);}
  finally{await c.close();}
});
test("工具防护：真实driver传播失败、清理，仍不声称工具隔离已验证",async()=>{
  const f=fixture((m,a)=>{ready(m,a);if(m.method!=="turn/start")return;
    a.respond(m.id,{turn:{id:"turn"}});finish(a,"game","turn",[{type:"fileChange",id:"tool"}]);
  });
  const driver=createCodexGameDriver({clientOptions:{codexExecutable:EXECUTABLE,cwd:path.resolve(ROOT)}},{clientFactory:()=>f.client()});
  try{assert.equal((await driver.connect()).tool_isolation,"not_verified");
    await assert.rejects(driver.evaluate({modelContext:{hand:1},timeoutMs:100}),e=>{
      assert.equal(e.code,"driver_host_failed");assert.equal(e.host_code,"app_server_tool_activity_detected");return true;});
    assert.equal(driver.status().state,"failed");assert.equal(driver.status().tool_isolation,"not_verified");
    assert.equal(f.messages.filter(m=>m.method==="turn/start").length,1);
  }finally{assert.equal((await driver.close()).cleanup_ok,true);}
});

test("工具防护：已有等待者时同一缓冲区终态之后的工具事件也须拒收", async () => {
  const f = fixture((m, a) => {
    initialize(m, a);
    if (m.method !== "turn/start") return;
    a.respond(m.id, { turn: { id: "turn" } });
    setImmediate(() => a.raw([
      { method: "turn/completed", params: { threadId: "game", turn: { id: "turn", status: "completed", items: [finalItem()] } } },
      { method: "item/started", params: { threadId: "game", turnId: "turn", item: { id: "tool", type: "webSearch" } } },
    ].map(value => JSON.stringify(value) + "\n").join("")));
  });
  const c = f.client();
  try {
    await assert.rejects(c.runStructuredTurn({ threadId: "game", prompt: "synthetic" }), { code: "app_server_tool_activity_detected" });
  } finally { assert.equal((await c.close()).cleanup_ok, true); }
});

test("工具防护：同线程另一请求先完成不能清除仍在途的登记", async () => {
  const f = fixture((m, a) => {
    initialize(m, a);
    if (m.method !== "turn/start") return;
    a.respond(m.id, { turn: { id: m.params.input[0].text } });
    if (m.params.input[0].text === "first") finish(a, "game", "first");
  });
  const c = f.client();
  try {
    const first = c.runStructuredTurn({ threadId: "game", prompt: "first" });
    const second = c.runStructuredTurn({ threadId: "game", prompt: "second" });
    const rejected = assert.rejects(second, { code: "app_server_tool_activity_detected" });
    await first;
    f.notify("item/started", { threadId: "game", turnId: "second", item: { id: "tool", type: "commandExecution" } });
    await rejected;
  } finally { assert.equal((await c.close()).cleanup_ok, true); }
});

for (const method of ["item/started", "item/completed", "turn/completed"]) {
  test(`工具生命周期：已返回回合后的${method}仍阻止后继调用`, async () => {
    const f = fixture((m, a) => {
      ready(m, a);
      if (m.method === "turn/start") {
        a.respond(m.id, { turn: { id: "turn" } });
        finish(a);
      }
    });
    const c = f.client();
    try {
      await c.startDedicatedThread();
      const result = await c.runStructuredTurn({ threadId: "game", prompt: "synthetic" });
      assert.deepEqual(result.output, { kind: "silent" });
      // Deliberately after await, not the existing same-buffer terminal test.
      const item = { id: "late-tool", type: "mcpToolCall", arguments: "late-private-canary" };
      f.notify(method, method === "turn/completed"
        ? { threadId: "game", turn: { id: "late-turn", status: "completed", items: [item] } }
        : { threadId: "game", turnId: "turn", item });
      assert.ok(f.child.kills.length > 0);
      await assert.rejects(c.runStructuredTurn({ threadId: "game", prompt: "must not send" }), {
        code: "app_server_tool_activity_detected", message: "app_server_tool_activity_detected",
      });
      assert.equal(f.messages.filter(m => m.method === "turn/start").length, 1);
      assert.deepEqual(result.output, { kind: "silent" }); // No retroactive withdrawal promise.
    } finally { assert.equal((await c.close()).cleanup_ok, true); }
  });
}

for (const mode of ["created", "resumed", "ephemeral", "unsubscribed"]) {
  test(`工具生命周期：${mode}任务在空闲时仍受防护`, async () => {
    const f = fixture((m, a) => {
      ready(m, a);
      if (m.method === "thread/unsubscribe") a.respond(m.id, { status: "unsubscribed" });
    });
    const c = f.client();
    try {
      const r = mode === "resumed" ? await c.resumeThread("game")
        : mode === "created" ? await c.startDedicatedThread() : await c.startEphemeralProbeThread();
      if (mode === "unsubscribed") assert.equal((await c.releaseProbeThread(r.thread_id)).subscription_released, true);
      f.notify("item/started", { threadId: r.thread_id, turnId: "late-turn", item: { id: "tool", type: "commandExecution" } });
      assert.ok(f.child.kills.length > 0);
      await assert.rejects(c.startDedicatedThread(), { code: "app_server_tool_activity_detected" });
      assert.equal(f.messages.filter(m => m.method === "turn/start").length, 0);
      assert.equal(f.messages.filter(m => ["thread/start", "thread/resume"].includes(m.method)).length, 1);
    } finally { assert.equal((await c.close()).cleanup_ok, true); }
  });
}

test("工具生命周期：直接使用过的任务也受防护，未知任务与纯文本不误伤", async () => {
  let count = 0;
  const f = fixture((m, a) => {
    initialize(m, a);
    if (m.method !== "turn/start") return;
    const id = `turn-${++count}`;
    a.respond(m.id, { turn: { id } }); finish(a, "game", id);
  });
  const c = f.client();
  try {
    await c.runStructuredTurn({ threadId: "game", prompt: "first" });
    f.notify("item/started", { threadId: "unowned", turnId: "other", item: { type: "commandExecution", id: "tool" } });
    f.notify("item/completed", { threadId: "game", turnId: "turn-1", item: finalItem() });
    f.notify("future/event", { threadId: "game", item: { type: "futureTool" } });
    assert.equal(f.child.kills.length, 0);
    assert.deepEqual((await c.runStructuredTurn({ threadId: "game", prompt: "second" })).output, { kind: "silent" });
    f.notify("item/started", { threadId: "game", turnId: "late", item: { type: "futureUnknownTool", id: "tool" } });
    assert.ok(f.child.kills.length > 0);
    await assert.rejects(c.runStructuredTurn({ threadId: "game", prompt: "third" }), { code: "app_server_tool_activity_detected" });
    assert.equal(count, 2);
  } finally { assert.equal((await c.close()).cleanup_ok, true); }
});

test("工具生命周期：driver在迟到工具活动后拒绝下一次评估且不重发", async () => {
  const f = fixture((m, a) => {
    ready(m, a);
    if (m.method === "turn/start") { a.respond(m.id, { turn: { id: "turn" } }); finish(a); }
  });
  const driver = createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT } }, {
    clientFactory: () => f.client(),
  });
  try {
    await driver.connect();
    const first = await driver.evaluate({ modelContext: { hand: 1 }, timeoutMs: 100 });
    assert.deepEqual(first.output, { kind: "silent" });
    f.notify("item/started", { threadId: "game", turnId: "turn", item: { type: "fileChange", id: "late" } });
    await assert.rejects(driver.evaluate({ modelContext: { hand: 2 }, timeoutMs: 100 }), {
      code: "driver_host_failed", host_code: "app_server_tool_activity_detected",
    });
    assert.equal(driver.status().state, "failed");
    assert.equal(driver.status().tool_isolation, "not_verified");
    assert.equal(f.messages.filter(m => m.method === "turn/start").length, 1);
  } finally { assert.equal((await driver.close()).cleanup_ok, true); }
});

test("工具生命周期：同线程一个请求返回后关闭仍立即终止另一在途回合", async () => {
  const f = fixture((m, a) => {
    initialize(m, a);
    if (m.method !== "turn/start") return;
    const id = m.params.input[0].text;
    a.respond(m.id, { turn: { id } });
    if (id === "first") finish(a, "game", id);
  });
  const c = f.client();
  try {
    const first = c.runStructuredTurn({ threadId: "game", prompt: "first" });
    const second = c.runStructuredTurn({ threadId: "game", prompt: "second" });
    const rejected = assert.rejects(second, { code: "app_server_closed" });
    await first;
    assert.equal(f.messages.filter(m => m.method === "turn/start").length, 2);
    const closing = c.close();
    assert.deepEqual(f.child.kills, ["SIGTERM"]);
    await rejected;
    assert.equal((await closing).cleanup_ok, true);
  } finally { await c.close(); }
});
