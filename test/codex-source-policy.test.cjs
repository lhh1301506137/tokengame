"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path");
const { fixture, initialize, threadResult, ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const sourcePolicy = "disable_local_candidate";
const skillPath = name => path.join(ROOT, "synthetic-sources", name, "SKILL.md");
function setup(options = {}) {
  const state = {
    config: { config: {
      // Synthetic acknowledgement, not evidence that the installed host obeys CLI overrides.
      features: { plugins: false, remote_plugin: false },
      mcp_servers: { calculator: { command: "PRIVATE_COMMAND", env: { secret: "PRIVATE_TOKEN" } } },
      model: "PRIVATE_MODEL", model_providers: { relay: { key: "PRIVATE_KEY" } },
    }, origins: { skills: { name: { type: "user", file: path.join(ROOT,"PRIVATE_CONFIG") }, version: "v1" } }, layers: null },
    skills: { data: [{ cwd: ROOT, errors: [], skills: [
      { name: "same", path: skillPath("a"), enabled: true, scope: "user", pluginId: null, description: "PRIVATE_BODY" },
      { name: "same", path: skillPath("b"), enabled: false, scope: "repo", pluginId: null, description: "PRIVATE_BODY" },
    ] }] },
    intercept: () => false, created: 0, turns: 0,
  };
  const f = fixture((m,api) => {
    initialize(m,api);
    if (state.intercept(m,api)) return;
    if (m.method === "config/read") api.respond(m.id,state.config);
    if (m.method === "skills/list") api.respond(m.id,state.skills);
    if (m.method === "thread/start") api.respond(m.id,threadResult(`${m.params.ephemeral ? "probe" : "game"}-${++state.created}`));
    if (m.method === "thread/resume") api.respond(m.id,threadResult(m.params.threadId));
    if (m.method === "thread/unsubscribe") api.respond(m.id,{status:"unsubscribed"});
    if (m.method === "turn/interrupt") api.respond(m.id,{});
    if (m.method === "turn/start") {
      const id = `turn-${++state.turns}`;
      api.respond(m.id,{turn:{id}});
      api.notify("turn/completed",{threadId:m.params.threadId,turn:{id,status:"completed",items:[
        {id:"answer",type:"agentMessage",phase:"final_answer",text:JSON.stringify({decision:{kind:"public_speech",text:"合成候选已就绪"}})},
      ]}});
    }
  });
  f.child.stdin.once("finish",()=>{
    if (!f.child.closed) { f.child.closed=true;queueMicrotask(()=>f.child.emit("close",0,null)); }
  });
  return { state, f, c:f.client({sourcePolicy,...options}) };
}
const methodCount = (f,method) => f.messages.filter(m=>m.method===method).length;
const run = (c,threadId="game-1",extra={}) => c.runStructuredTurn({threadId,prompt:"只有本席合成上下文",...extra});
const deferred = () => {let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test("插件抑制在进程启动即生效，三种准备共用一次固定启动；默认路径不变", async () => {
  for (const enabled of [false, true]) {
    const { f, c } = setup(enabled ? {} : { sourcePolicy: undefined });
    try {
      assert.equal(f.spawns.length, 0);
      await c.startDedicatedThread(); await c.startEphemeralProbeThread(); await c.resumeThread("owned");
      assert.equal(f.spawns.length, 1);
      assert.deepEqual(f.spawns[0].args, enabled
        ? ["app-server", "--stdio", "-c", "features.plugins=false", "-c", "features.remote_plugin=false"]
        : ["app-server", "--stdio"]);
      for (const m of f.messages.filter(m => ["thread/start", "thread/resume"].includes(m.method))) {
        assert.equal(m.params.config["features.plugins"], enabled ? false : undefined);
        assert.equal(m.params.config["features.remote_plugin"], enabled ? false : undefined);
        assert.equal(Object.hasOwn(m.params, "model"), false);
        assert.equal(Object.hasOwn(m.params, "reasoningEffort"), false);
      }
      assert.equal(methodCount(f, "config/read"), enabled ? 6 : 0);
    } finally { assert.equal((await c.close()).cleanup_ok, true); }
  }
});

test("插件关闭必须有明确回执，缺省不是false；不创建任务、不去掉参数重试", async () => {
  for (const key of ["plugins", "remote_plugin"]) for (const value of [undefined, null, true, 0, "false"]) {
    const { state, f, c } = setup();
    state.config.config.plugins = { "installed@fixture": { enabled: true } };
    if (value === undefined) delete state.config.config.features[key];
    else state.config.config.features[key] = value;
    try {
      await assert.rejects(c.startDedicatedThread(), { code: "app_server_source_policy_unsupported" });
      assert.equal(state.created, 0); assert.equal(state.turns, 0);
      assert.equal(f.spawns.length, 1); assert.equal(methodCount(f, "config/read"), 1);
      assert.equal(methodCount(f, "skills/list"), 0);
    } finally { await c.close(); }
  }
  for (const features of [undefined, null, {}, []]) {
    const { state, c } = setup(); state.config.config.features = features;
    try {
      await assert.rejects(c.startDedicatedThread(), { code: Array.isArray(features)
        ? "app_server_source_snapshot_invalid" : "app_server_source_policy_unsupported" });
      assert.equal(state.created, 0);
    } finally { await c.close(); }
  }
});

test("准备和模型前的两次来源读取都复核插件关闭，任何一次反转都不发模型请求", async () => {
  for (const key of ["plugins", "remote_plugin"]) for (const failAt of [2, 3, 4]) {
    const { state, f, c } = setup(); let reads = 0;
    state.config.config.plugins = { "installed@fixture": { enabled: true } };
    state.intercept = m => {
      if (m.method === "config/read" && ++reads === failAt) state.config.config.features[key] = true;
      return false;
    };
    try {
      if (failAt === 2) await assert.rejects(c.startDedicatedThread(), { code: "app_server_source_policy_unsupported" });
      else {
        await c.startDedicatedThread();
        await assert.rejects(run(c), { code: "app_server_source_policy_unsupported" });
      }
      assert.equal(reads, failAt); assert.equal(state.created, failAt === 2 ? 0 : 1);
      assert.equal(state.turns, 0); assert.equal(f.spawns.length, 1);
    } finally { await c.close(); }
  }
});

test("来源候选须可信显式开启，非法构造与运行时覆盖零启动",async()=>{
  const f=fixture();
  for(const value of [null,true,false,"",{},"all","disable_local_candidate "])
    assert.throws(()=>f.client({sourcePolicy:value}),{code:"app_server_invalid_configuration"});
  const c=f.client({sourcePolicy});
  try {
    await assert.rejects(c.startDedicatedThread({sourcePolicy}),{code:"app_server_invalid_request"});
    await assert.rejects(c.resumeThread("game",{config:{}}),{code:"app_server_invalid_request"});
    await assert.rejects(run(c,"game",{sources:[]}),{code:"app_server_invalid_request"});
    assert.equal(f.spawns.length,0);
  } finally {await c.close();}
});

test("三种任务准备采用同一候选，每轮先刷新；输出不暴露选择器或内部摘要",async()=>{
  const {state,f,c}=setup();
  try {
    const a=await c.startDedicatedThread(), b=await c.startEphemeralProbeThread(), d=await c.resumeThread("owned");
    assert.deepEqual([a.thread_id,b.thread_id,d.thread_id],["game-1","probe-2","owned"]);
    const prepares=f.messages.filter(m=>["thread/start","thread/resume"].includes(m.method));
    assert.equal(prepares.length,3);
    for(const m of prepares) {
      assert.deepEqual(m.params.config,{
        web_search:"disabled","tools.experimental_request_user_input.enabled":false,
        "orchestrator.skills.enabled":false,"orchestrator.mcp.enabled":false,"agents.enabled":false,"features.multi_agent_v2":false,
        "features.plugins":false,"features.remote_plugin":false,"features.goals":false,
        "skills.include_instructions":false,"skills.bundled.enabled":false,
        "skills.config":[{path:skillPath("a"),enabled:false},{path:skillPath("b"),enabled:false}],
        mcp_servers:{calculator:{enabled:false}},
      });
      assert.equal(m.params.cwd,ROOT);
      assert.equal(m.params.approvalPolicy,"never");
      assert.equal(m.params.sandbox,"read-only");
      assert.ok(!JSON.stringify(m.params.config).includes("PRIVATE_"));
    }
    assert.equal(methodCount(f,"config/read"),6);assert.equal(methodCount(f,"skills/list"),3);
    for(const id of [a.thread_id,b.thread_id,d.thread_id]) {
      assert.deepEqual((await run(c,id)).output,{kind:"public_speech",text:"合成候选已就绪"});
    }
    assert.equal(methodCount(f,"config/read"),12);assert.equal(state.turns,3);
    const report=await c.inspectExtensionSources();
    assert.equal(report.complete,false);assert.equal(report.isolation_verified,false);
    assert.ok(!JSON.stringify(report).includes(ROOT));assert.ok(!JSON.stringify(report).includes("PRIVATE_"));
    assert.ok(!Object.hasOwn(report,"fingerprint"));assert.ok(!Object.hasOwn(report,"overrides"));
    for(const m of f.messages.filter(m=>m.method==="turn/start")) {
      assert.equal(Object.hasOwn(m.params,"config"),false);assert.equal(JSON.stringify(m.params).includes("PRIVATE_"),false);
    }
    assert.equal(f.messages.some(m=>/write|plugin\/|config\/.+write/.test(m.method)),false);
  } finally {assert.equal((await c.close()).cleanup_ok,true);}
});

test("MCP名称为字面键，不把点、引号、Unicode和原型属性拼成配置路径",async()=>{
  const {state,f,c}=setup();
  const names=["a.b",'quote"name',"工具","__proto__","constructor"];
  state.config.config.mcp_servers=Object.fromEntries(names.map(name=>[name,{enabled:true,command:"PRIVATE"}]));
  try {
    await c.startDedicatedThread();
    const config=f.messages.find(m=>m.method==="thread/start").params.config;
    assert.deepEqual(Object.keys(config.mcp_servers).sort(),names.sort());
    for(const name of names) assert.deepEqual(config.mcp_servers[name],{enabled:false});
    assert.equal(Object.getPrototypeOf(config.mcp_servers),Object.prototype);
    assert.equal(Object.hasOwn(Object.prototype,"enabled"),false);
    assert.equal(Object.keys(config).some(name=>name.startsWith("mcp_servers.")),false);
  } finally {await c.close();}
});

test("已有name/path选择器保留为禁用，未发现规则不丢失，同名路径分别覆盖",async()=>{
  const {state,f,c}=setup();
  state.config.config.skills={config:[{name:"not-discovered",enabled:false},{path:skillPath("old"),enabled:false},{path:skillPath("a"),enabled:true}]};
  try {
    await c.startDedicatedThread();
    assert.deepEqual(f.messages.find(m=>m.method==="thread/start").params.config["skills.config"],[
      {name:"not-discovered",enabled:false},{path:skillPath("old"),enabled:false},{path:skillPath("a"),enabled:false},{path:skillPath("b"),enabled:false},
    ]);
  } finally {await c.close();}
});

const unsupported=[
  ["app",s=>{s.config.config.apps={calendar:{enabled:true}};}],
  ["hook",s=>{s.config.config.hooks={SessionStart:[{command:"PRIVATE"}]};}],
  ["feature",s=>{s.config.config.features.codex_hooks=true;}],
  ["unknown skill source",s=>{s.skills.data[0].skills[0].scope="future";}],
  ["plugin skill",s=>{s.skills.data[0].skills[0].pluginId="PRIVATE_PLUGIN";}],
  ["future skill configuration",s=>{s.config.config.skills={extra_roots:["PRIVATE"]};}],
  ["ambiguous selector",s=>{s.config.config.skills={config:[{name:"a",path:skillPath("a"),enabled:false}]};}],
  ["missing selector",s=>{s.config.config.skills={config:[{enabled:false}]};}],
  ["relative selector",s=>{s.config.config.skills={config:[{path:"relative/SKILL.md",enabled:false}]};}],
  ["non-boolean selector",s=>{s.config.config.skills={config:[{name:"a",enabled:0}]};}],
];

test("已配置插件不等于已启用：三种任务均逐项禁用且不把插件正文带给模型", async () => {
  const { state, f, c } = setup();
  const names = ["calc.v1@local", 'quote"name@local', "工具@本地", "__proto__", "constructor", "features.plugins"];
  state.config.config.plugins = Object.fromEntries(names.map((name, i) => [name, {
    ...(i % 3 === 2 ? {} : { enabled: i % 3 === 0 }),
    command: "PRIVATE_PLUGIN_COMMAND", description: "PRIVATE_PLUGIN_BODY", env: { token: "PRIVATE_PLUGIN_TOKEN" },
  }]));
  const original = structuredClone(state.config);
  try {
    const tasks = [await c.startDedicatedThread(), await c.startEphemeralProbeThread(), await c.resumeThread("owned")];
    const requests = f.messages.filter(m => ["thread/start", "thread/resume"].includes(m.method));
    assert.equal(requests.length, 3);
    for (const request of requests) {
      const config = request.params.config;
      assert.deepEqual(Object.keys(config.plugins).sort(), [...names].sort());
      for (const name of names) assert.deepEqual(config.plugins[name], { enabled: false });
      assert.equal(Object.getPrototypeOf(config.plugins), Object.prototype);
      assert.equal(Object.hasOwn(Object.prototype, "enabled"), false);
      assert.equal(Object.keys(config).some(key => key.startsWith("plugins.")), false);
      assert.equal(config["features.plugins"], false); assert.equal(config["features.remote_plugin"], false);
      assert.doesNotMatch(JSON.stringify(config), /PRIVATE_/);
    }
    for (const task of tasks) assert.equal((await run(c, task.thread_id)).output.kind, "public_speech");
    const turns = f.messages.filter(m => m.method === "turn/start");
    assert.equal(turns.length, 3); assert.doesNotMatch(JSON.stringify(turns), /PRIVATE_|calc\.v1@local/);
    assert.deepEqual(state.config, original);
    assert.equal(f.messages.some(m => /write|plugin\//.test(m.method)), false);
  } finally { assert.equal((await c.close()).cleanup_ok, true); }
});

test("已安装插件存在时，禁用标记不能把插件所属技能或其他执行来源变成安全", async () => {
  for (const mutate of [
    s => { s.skills.data[0].skills[0].pluginId = "installed@fixture"; },
    s => { Object.assign(s.skills.data[0].skills[0], { pluginId: "installed@fixture", enabled: false }); },
    s => { s.config.config.apps = { service: { enabled: false } }; },
    s => { s.config.config.hooks = { SessionStart: [{ command: "PRIVATE_COMMAND" }] }; },
  ]) {
    const { state, f, c } = setup(); state.config.config.plugins = { "installed@fixture": { enabled: false } }; mutate(state);
    try {
      await assert.rejects(c.startDedicatedThread(), { code: "app_server_source_policy_unsupported" });
      assert.equal(methodCount(f, "thread/start"), 0); assert.equal(state.turns, 0);
    } finally { await c.close(); }
  }
});

test("插件配置在准备中或模型前增删改仍拒收，不重新准备或生成", async () => {
  for (const failAt of [2, 3, 4]) for (const change of [
    s => { s.config.config.plugins.extra = { enabled: false }; },
    s => { delete s.config.config.plugins["installed@fixture"]; },
    s => { s.config.config.plugins["installed@fixture"].enabled = false; },
  ]) {
    const { state, f, c } = setup(); state.config.config.plugins = { "installed@fixture": { enabled: true } }; let reads = 0;
    state.intercept = m => { if (m.method === "config/read" && ++reads === failAt) change(state); return false; };
    try {
      if (failAt === 2) await assert.rejects(c.startDedicatedThread(), { code: "app_server_sources_changed" });
      else { await c.startDedicatedThread(); await assert.rejects(run(c), { code: "app_server_sources_changed" }); }
      assert.equal(state.created, failAt === 2 ? 0 : 1); assert.equal(state.turns, 0);
      assert.equal(methodCount(f, "thread/resume"), 0); assert.equal(f.spawns.length, 1);
    } finally { await c.close(); }
  }
});

test("插件配置坏形状继续拒收，无插件时保持原请求形状", async () => {
  for (const plugins of [null, [], { broken: null }, { broken: { enabled: "false" } }, { "bad\nname": {} }]) {
    const { state, c } = setup(); state.config.config.plugins = plugins;
    try { await assert.rejects(c.startDedicatedThread(), { code: "app_server_source_snapshot_invalid" }); assert.equal(state.created, 0); }
    finally { await c.close(); }
  }
  const { f, c } = setup();
  try { await c.startDedicatedThread(); assert.equal(Object.hasOwn(f.messages.find(m => m.method === "thread/start").params.config, "plugins"), false); }
  finally { await c.close(); }
});

for (const [label, change] of [
  ["缺省layers", s => { delete s.config.layers; }],
  ["未配置skills为null", s => { s.config.config.skills = null; }],
  ["实机的缺省layers与null skills组合", s => { delete s.config.layers; s.config.config.skills = null; }],
]) test(`合法可选字段仍发现并禁用全部本地来源：${label}`, async () => {
  const { state, f, c } = setup(); change(state);
  try {
    const tasks = [await c.startDedicatedThread(), await c.startEphemeralProbeThread(), await c.resumeThread("owned")];
    for (const task of tasks) assert.equal((await run(c, task.thread_id)).output.kind, "public_speech");
    assert.equal(methodCount(f, "config/read"), 12);
    assert.equal(methodCount(f, "skills/list"), 6);
    assert.equal(state.turns, 3);
    for (const request of f.messages.filter(m => ["thread/start", "thread/resume"].includes(m.method))) {
      assert.equal(request.params.config["skills.include_instructions"], false);
      assert.equal(request.params.config["skills.bundled.enabled"], false);
      assert.deepEqual(request.params.config["skills.config"], [
        {path:skillPath("a"),enabled:false}, {path:skillPath("b"),enabled:false},
      ]);
      assert.deepEqual(request.params.config.mcp_servers, {calculator:{enabled:false}});
      assert.ok(!JSON.stringify(request.params).includes("PRIVATE_"));
    }
  } finally { assert.equal((await c.close()).cleanup_ok, true); }
});

for(const [name,change] of unsupported) test(`未覆盖来源拒收：${name}`,async()=>{
  const {state,f,c}=setup();change(state);
  try {
    await assert.rejects(c.startDedicatedThread(),{code:"app_server_source_policy_unsupported",message:"app_server_source_policy_unsupported"});
    assert.equal(methodCount(f,"thread/start"),0);assert.equal(methodCount(f,"turn/start"),0);
  } finally {await c.close();}
});
for(const value of [[],false,0,"",{config:null},{include_instructions:0},{max_context_tokens:0}]) test(`来源配置坏字段不当空表：${JSON.stringify(value)}`,async()=>{
  const {state,f,c}=setup();state.config.config.skills=value;
  try {
    await assert.rejects(c.startDedicatedThread(),{code:"app_server_source_snapshot_invalid"});assert.equal(state.created,0);
  } finally {await c.close();}
});

test("未准备任务和只读检查不能获得模型入口；退订后原任务也失去准备记录",async()=>{
  const {f,c}=setup();
  try {
    await assert.rejects(run(c,"other"),{code:"app_server_source_policy_required"});assert.equal(f.spawns.length,0);
    await c.inspectExtensionSources();
    await assert.rejects(run(c,"other"),{code:"app_server_source_policy_required"});
    const probe=await c.startEphemeralProbeThread();await c.releaseProbeThread(probe.thread_id);
    await assert.rejects(run(c,probe.thread_id),{code:"app_server_source_policy_required"});assert.equal(methodCount(f,"turn/start"),0);
  } finally {await c.close();}
});

const changes=[
  ["MCP",s=>{s.config.config.mcp_servers.added={enabled:true};}],
  ["skill path",s=>{s.skills.data[0].skills[0].path=skillPath("changed");}],
  ["source version",s=>{s.config.origins.skills.version="v2";}],
  ["saved selector",s=>{s.config.config.skills={config:[{name:"new",enabled:false}]};}],
];
for(const [name,change] of changes) test(`已准备后改变${name}不发模型请求，也不自动恢复任务`,async()=>{
  const {state,f,c}=setup();
  try {
    await c.startDedicatedThread();change(state);
    await assert.rejects(run(c),{code:"app_server_sources_changed"});
    assert.deepEqual(c.localDiagnostics().source_change, { phase:"before_dispatch",
      comparison_changed:true, skill_notifications:0, terminal_received:false });
    assert.equal(state.turns,0);assert.equal(state.created,1);assert.equal(methodCount(f,"thread/resume"),0);
  } finally {await c.close();}
});

test("技能返回顺序改变不冒充来源改变；另一任务也须独立准备",async()=>{
  const {state,c}=setup();
  try {await c.startDedicatedThread();state.skills.data[0].skills.reverse();await run(c);assert.equal(state.turns,1);}
  finally {await c.close();}
});

for(const phase of ["prepare","idle","turn"]) test(`技能变化通知在${phase}边界阻止成功`,async()=>{
  const {state,f,c}=setup();
  try {
    if(phase==="prepare") state.intercept=(m,a)=>{
      if(m.method!=="thread/start")return false;
      a.respond(m.id,threadResult("game-1"));a.notify("skills/changed",{});return true;
    };
    if(phase==="prepare") {
      await assert.rejects(c.startDedicatedThread(),{code:"app_server_sources_changed"});
      assert.equal(c.localDiagnostics().source_change.phase,"prepare");
      return;
    }
    await c.startDedicatedThread();
    if(phase==="idle") f.notify("skills/changed",{});
    else state.intercept=(m,a)=>{if(m.method==="turn/start")a.notify("skills/changed",{});return false;};
    await assert.rejects(run(c),{code:"app_server_sources_changed"});
    assert.equal(state.turns,phase==="turn"?1:0);
    assert.deepEqual(c.localDiagnostics().source_change, { phase:phase==="turn"?"terminal":"before_turn",
      comparison_changed:null, skill_notifications:1, terminal_received:phase==="turn" });
    assert.equal(c.localDiagnostics().last_skill_signal.cwd_exact,null);
  } finally {await c.close();}
});

test("技能列表读取时的通知和配置不一致分别计量，不能由相同配置或其他目录放行",async()=>{
  for(const changed of [false,true]){
    const {state,c}=setup();
    try {
      await c.startDedicatedThread();
      state.intercept=(m,a)=>{
        if(m.method==="skills/list"){
          assert.equal(m.params.forceReload,true);
          a.notify("skills/changed",{cwd:changed?ROOT:"PRIVATE_OTHER",name:"PRIVATE_NAME"});
          if(changed)state.config.origins.skills.version="v2";
        }
        return false;
      };
      await assert.rejects(run(c),{code:"app_server_sources_changed"});
      const d=c.localDiagnostics();
      assert.deepEqual(d.source_change,{phase:"snapshot",skill_notifications:1,
        comparison_changed:changed, terminal_received:false});
      assert.equal(d.last_skill_signal.cwd_exact,changed);
      assert.equal(d.last_skill_signal.skills_list_pending,true);
      assert.ok(d.last_skill_signal.at_ms>0&&d.last_skills_list_ms>=d.last_skill_signal.at_ms);
      assert.doesNotMatch(JSON.stringify(d),/PRIVATE|SKILL\.md|same|calculator/);
      assert.equal(state.turns,0);
    }finally{await c.close();}
  }
});

test("快照返回和派发之间收到技能变更时零模型请求",async t=>{
  const {state,f,c}=setup();
  try {
    await c.startDedicatedThread();
    // Schedule only after the final synchronous snapshot deadline check.
    let reads=0, checks=0;
    state.intercept=m=>{if(m.method==="config/read")reads++;return false;};
    t.mock.method(performance,"now",()=>{
      if(reads===2&&++checks===2)queueMicrotask(()=>f.notify("skills/changed",{}));
      return 0;
    });
    await assert.rejects(run(c),{code:"app_server_sources_changed"});
    assert.equal(methodCount(f,"turn/start"),0);
    assert.equal(methodCount(f,"turn/interrupt"),0);
    assert.deepEqual(c.localDiagnostics().source_change,{phase:"before_dispatch",
      skill_notifications:1,comparison_changed:false,terminal_received:false});
  }finally{await c.close();}
});

test("累计字节按协议分桶，含分片中文、换行和标准错误；驱动停机保留本地计数",async()=>{
  const {state,f,c}=setup({turnTimeoutMs:25_000});
  const driver=createCodexGameDriver({clientOptions:{codexExecutable:EXECUTABLE,cwd:ROOT,sourcePolicy}},{clientFactory:()=>c});
  let wire=0;
  for(const stream of [f.child.stdout,f.child.stderr])stream.on("data",chunk=>{wire+=chunk.length;});
  try {
    assert.equal(driver.localDiagnostics(),null);
    await driver.connect();
    const start=driver.localDiagnostics();
    assert.equal(start.output_limit_bytes,4194304);
    assert.equal(start.source_change,null);
    assert.equal(start.output_bytes,wire);
    assert.ok(start.bytes.config_read>0&&start.bytes.skills_list>0&&start.bytes.other_responses>0);
    const line=Buffer.from('{"method":"trace","params":{"text":"秘密"}}\r\n');
    f.raw(line.subarray(0,-6));
    assert.equal(driver.localDiagnostics().bytes.unclassified,line.length-6);
    f.raw(line.subarray(-6));
    assert.equal(driver.localDiagnostics().bytes.notifications-start.bytes.notifications,line.length);
    f.child.stderr.write("PRIVATE");
    await driver.evaluate({modelContext:{}});
    const first=driver.localDiagnostics();
    assert.ok(first.bytes.turn_start>0&&first.bytes.skills_list>start.bytes.skills_list);
    assert.equal(first.bytes.stderr,7);
    assert.equal(first.output_bytes,wire);
    state.intercept=(m,a)=>{
      if(m.method==="turn/start")a.notify("skills/changed",{cwd:"PRIVATE",body:"PRIVATE"});
      return false;
    };
    await assert.rejects(driver.evaluate({modelContext:{}}),{host_code:"app_server_sources_changed"});
    const end=driver.localDiagnostics();
    assert.equal(end.source_change.phase,"terminal");
    assert.equal(end.bytes.unclassified,0);
    assert.equal(end.output_bytes,wire);
    assert.equal(Object.values(end.bytes).reduce((a,b)=>a+b,0),wire);
    assert.ok(Object.isFrozen(end)&&Object.isFrozen(end.bytes)&&Object.isFrozen(end.last_skill_signal));
    assert.doesNotMatch(JSON.stringify(end),/PRIVATE|秘密|calculator/);
    assert.doesNotMatch(JSON.stringify(driver.status()),/skill_notifications|source_change|output_bytes/);
    assert.equal(state.turns,2);
    assert.equal(f.spawns.length,1);
  }finally{assert.equal((await driver.close()).cleanup_ok,true);}
});

test("准备期间互斥，关闭停止后继RPC且释放在途等待",async()=>{
  const {state,f,c}=setup(), ready=deferred();
  state.intercept=m=>{if(m.method==="skills/list"){ready.resolve();return true;}return false;};
  const pending=c.startDedicatedThread(), rejected=assert.rejects(pending,{code:"app_server_closed"});
  try {
    await ready.promise;
    await assert.rejects(c.resumeThread("other"),{code:"app_server_source_policy_busy"});
    await assert.rejects(c.startEphemeralProbeThread(),{code:"app_server_source_policy_busy"});
    await assert.rejects(run(c),{code:"app_server_source_policy_busy"});
    await c.close();await rejected;
    assert.equal(methodCount(f,"config/read"),1);assert.equal(state.created,0);
  } finally {await c.close();}
});

test("模型前来源检查接受取消，不发送模型或interrupt来伪装已开始",async()=>{
  const {state,f,c}=setup(), ready=deferred(), controller=new AbortController();
  try {
    await c.startDedicatedThread();
    state.intercept=m=>{if(m.method==="skills/list"){ready.resolve();return true;}return false;};
    const rejected=assert.rejects(run(c,"game-1",{signal:controller.signal}),{code:"app_server_cancelled"});
    await ready.promise;controller.abort();await rejected;
    assert.equal(state.turns,0);assert.equal(methodCount(f,"turn/interrupt"),0);assert.equal(methodCount(f,"config/read"),3);
  } finally {await c.close();}
});

test("来源准备与模型共用原回合截止，不因每次RPC重置模型预算",async t=>{
  const {state,f,c}=setup({requestTimeoutMs:100,turnTimeoutMs:100});
  try {
    await c.startDedicatedThread();
    let now=0,reads=0;t.mock.method(performance,"now",()=>now);
    state.intercept=m=>{if(m.method==="config/read")now=++reads===1?40:50;return false;};
    await assert.rejects(run(c,"game-1",{timeoutMs:50}),{code:"app_server_turn_timeout"});
    assert.equal(reads,2);assert.equal(state.turns,0);assert.equal(methodCount(f,"turn/interrupt"),0);
  } finally {await c.close();}
});

test("短来源请求超时不冒充整个模型回合已到期",async t=>{
  const {state,f,c}=setup({requestTimeoutMs:100,turnTimeoutMs:200});
  try {
    await c.startDedicatedThread();
    let now=0;t.mock.method(performance,"now",()=>now);
    state.intercept=m=>{if(m.method==="skills/list")now=100;return false;};
    await assert.rejects(run(c),{code:"app_server_request_timeout"});
    assert.equal(state.turns,0);assert.equal(methodCount(f,"turn/interrupt"),0);
  } finally {await c.close();}
});

test("来源读取后模型终态仍受同一单调截止限制",async t=>{
  const {state,f,c}=setup({requestTimeoutMs:100,turnTimeoutMs:100});
  try {
    await c.startDedicatedThread();
    let now=0;t.mock.method(performance,"now",()=>now);t.mock.method(Date,"now",()=>1_000);
    state.intercept=m=>{
      if(m.method==="skills/list")now=40;
      if(m.method==="turn/start")now=50;
      return false;
    };
    await assert.rejects(run(c,"game-1",{timeoutMs:50}),{code:"app_server_turn_timeout"});
    assert.equal(state.turns,1);assert.equal(methodCount(f,"turn/interrupt"),1);
  } finally {await c.close();}
});

for(const method of ["thread/resume","thread/unsubscribe"]) test(`${method}失败撤销旧准备记录，不允许继续生成`,async()=>{
  const {state,f,c}=setup();
  try {
    const task=await c.startEphemeralProbeThread();
    state.intercept=(m,a)=>{if(m.method!==method)return false;a.reject(m.id);return true;};
    const operation=method==="thread/resume"?c.resumeThread(task.thread_id):c.releaseProbeThread(task.thread_id);
    await assert.rejects(operation,{code:"app_server_request_rejected"});
    await assert.rejects(run(c,task.thread_id),{code:"app_server_source_policy_required"});
    assert.equal(methodCount(f,method),1);assert.equal(state.turns,0);
  } finally {await c.close();}
});

test("宿主拒绝候选不去掉限制重试",async()=>{
  const {state,f,c}=setup();state.intercept=(m,a)=>{if(m.method==="thread/start"){a.reject(m.id);return true;}return false;};
  try {
    await assert.rejects(c.startDedicatedThread(),{code:"app_server_request_rejected"});
    assert.equal(methodCount(f,"thread/start"),1);assert.equal(methodCount(f,"turn/start"),0);
  } finally {await c.close();}
});

test("真实driver可显式采用候选但仍不报告隔离已验证，私测任务独立准备",async()=>{
  const {f,c}=setup({turnTimeoutMs:25_000});let options;
  const driver=createCodexGameDriver({clientOptions:{codexExecutable:EXECUTABLE,cwd:ROOT,sourcePolicy}},
    {clientFactory:received=>{options=received;return c;}});
  try {
    await driver.connect();assert.equal(options.sourcePolicy,sourcePolicy);
    assert.equal(driver.status().tool_isolation,"not_verified");
    await driver.testAiResponse();
    assert.equal(methodCount(f,"thread/start"),2);assert.equal(methodCount(f,"turn/start"),1);
    assert.equal(methodCount(f,"thread/unsubscribe"),1);assert.equal(driver.status().tool_isolation,"not_verified");
  } finally {assert.equal((await driver.close()).cleanup_ok,true);}
});
