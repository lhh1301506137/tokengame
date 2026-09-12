"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path");
const { fixture, initialize, threadResult, ROOT } = require("../test-support/fake-codex-app-server.cjs");
const skillPath = name => path.join(ROOT, "synthetic-private-skills", name, "SKILL.md");
const configReply = () => ({
  config: {
    mcp_servers: {
      poker: { enabled: true, command: "PRIVATE_COMMAND", args: ["PRIVATE_ARGUMENT"], env: { secret: "PRIVATE_ENV" } },
      work: { enabled: false, url: "PRIVATE_URL", bearer_token: "PRIVATE_TOKEN" },
      unspecified: {},
    },
    plugins: { "pack@market": { enabled: true, secret: "PRIVATE_PLUGIN" } },
    model: "PRIVATE_MODEL", model_reasoning_effort: "PRIVATE_EFFORT", model_providers: { custom: { key: "PRIVATE_KEY" } },
    instructions: "PRIVATE_INSTRUCTIONS", complete: true, isolation_verified: true,
  },
  origins: { mcp_servers: { name: { type: "user", file: path.join(ROOT,"PRIVATE_CONFIG.toml"), profile: null }, version: "revision-1" } },
  layers: null,
});
const skillsReply = () => ({ data: [{ cwd: ROOT, errors: [], skills: [
  { name: "poker", description: "PRIVATE_DESCRIPTION", path: skillPath("a"), scope: "user", enabled: true, pluginId: null,
    dependencies: { tools: [{ command: "PRIVATE_DEPENDENCY" }] } },
  { name: "poker", description: "PRIVATE_BODY", path: skillPath("b"), scope: "repo", enabled: false, pluginId: "PRIVATE_PLUGIN_ID" },
] }] });
function make(handler) {
  const f = fixture((m, api) => { initialize(m,api); handler(m,api); });
  // Model the fake host acknowledging input EOF, no real process or sleep.
  f.child.stdin.once("finish", () => {
    if (!f.child.closed) { f.child.closed = true; queueMicrotask(() => f.child.emit("close",0,null)); }
  });
  return f;
}
function sources(config = configReply, skills = skillsReply) {
  return make((m,f) => {
    if (m.method === "config/read") f.respond(m.id, typeof config === "function" ? config() : config);
    if (m.method === "skills/list") f.respond(m.id, typeof skills === "function" ? skills() : skills);
    if (m.method === "thread/start") f.respond(m.id,threadResult("game"));
  });
}

test("来源检查只按固定游戏目录读取，输出最小字段且不启动任务/模型或写入", async () => {
  const f = sources(), c = f.client({ configCwd: path.resolve(ROOT,"..") });
  try {
    assert.equal(f.spawns.length,0);
    const r = await c.inspectExtensionSources();
    assert.equal(f.spawns.length,1);
    assert.equal(f.spawns[0].options.cwd,path.resolve(ROOT,".."));
    assert.deepEqual(f.messages.map(m=>m.method),["initialize","initialized","config/read","skills/list","config/read"]);
    for (const m of f.messages.filter(m=>m.method === "config/read")) assert.deepEqual(m.params,{cwd:ROOT,includeLayers:false});
    assert.deepEqual(f.messages.find(m=>m.method === "skills/list").params,{cwds:[ROOT],forceReload:true});
    assert.deepEqual(r, {
      schema:"tokengold.host.extension-sources.v1", scope:"configured_mcp_plugins_and_discovered_skills", complete:false, isolation_verified:false,
      mcp_servers:[{name:"poker",enabled:true},{name:"unspecified",enabled:null},{name:"work",enabled:false}],
      configured_plugins:[{name:"pack@market",enabled:true}],
      skills:[{name:"poker",scope:"user",enabled:true,plugin_owned:false},{name:"poker",scope:"repo",enabled:false,plugin_owned:true}],
    });
    assert.ok(!JSON.stringify(r).includes("PRIVATE_"));
    assert.ok(!JSON.stringify(r).includes(ROOT));
    assert.ok(Object.isFrozen(r));
    for (const list of [r.skills,r.mcp_servers,r.configured_plugins]) {
      assert.ok(Object.isFrozen(list)); assert.ok(list.every(Object.isFrozen));
    }
  } finally { assert.equal((await c.close()).cleanup_ok,true); }
});

test("参数不能注入目录、任意RPC或配置，构造/start不自动检查来源", async () => {
  const f = sources(), c = f.client();
  try {
    for (const input of [{},null,undefined,{cwd:ROOT},{method:"config/value/write"},{config:{}}]) {
      await assert.rejects(c.inspectExtensionSources(input),{code:"app_server_invalid_request"});
    }
    assert.equal(f.spawns.length,0);
    await c.start();
    assert.deepEqual(f.messages.map(m=>m.method),["initialize","initialized"]);
    await c.startDedicatedThread();
    assert.deepEqual(f.messages.map(m=>m.method),["initialize","initialized","thread/start"]);
  } finally { await c.close(); }
});

test("有效空清单不代表所有扩展为空或隔离已验证", async () => {
  const f = sources({config:{},origins:{},layers:null},{data:[{cwd:ROOT,skills:[],errors:[]}]}), c=f.client();
  try {
    const r=await c.inspectExtensionSources();
    assert.deepEqual(r.mcp_servers,[]); assert.deepEqual(r.configured_plugins,[]); assert.deepEqual(r.skills,[]);
    assert.equal(r.complete,false); assert.equal(r.isolation_verified,false);
  } finally { await c.close(); }
});

test("未请求配置层时宿主可省略layers，仍完整执行来源读取且不导出原值", async () => {
  const f = sources(() => { const result = configReply(); delete result.layers; return result; }), c = f.client();
  try {
    const result = await c.inspectExtensionSources();
    assert.equal(result.mcp_servers.length, 3);
    assert.equal(result.skills.length, 2);
    assert.equal(result.complete, false);
    assert.equal(result.isolation_verified, false);
    assert.ok(!JSON.stringify(result).includes("PRIVATE_"));
    assert.deepEqual(f.messages.map(m => m.method), ["initialize", "initialized", "config/read", "skills/list", "config/read"]);
  } finally { await c.close(); }
});

test("并发复用同次检查，完成后的新调用重新查询且不修改原工具限制", async () => {
  let version=1;
  const f=sources(()=>{const c=configReply(); c.config.mcp_servers.poker.enabled=version===1; return c;}), c=f.client();
  try {
    const first=c.inspectExtensionSources(), second=c.inspectExtensionSources();
    assert.equal(first,second);
    assert.equal((await first).mcp_servers[0].enabled,true);
    version=2;
    assert.equal((await c.inspectExtensionSources()).mcp_servers[0].enabled,false);
    assert.equal(f.messages.filter(m=>m.method === "config/read").length,4);
    assert.equal(f.messages.filter(m=>m.method === "skills/list").length,2);
    await c.startDedicatedThread();
    const wire=f.messages.find(m=>m.method === "thread/start");
    assert.equal(Object.hasOwn(wire.params.config,"mcp_servers.poker.enabled"),false);
    assert.equal(Object.hasOwn(wire.params.config,"skills.config"),false);
  } finally { await c.close(); }
});

const badConfigs = [
  ["missing envelope",()=>null], ["no config",()=>({origins:{},layers:null})],
  ["raw layers",()=>({...configReply(),layers:[]})], ["no origins",()=>({...configReply(),origins:null})],
  ["object layers",()=>({...configReply(),layers:{}})], ["scalar layers",()=>({...configReply(),layers:false})],
  ["null mcp",()=>{const r=configReply();r.config.mcp_servers=null;return r;}],
  ["array source",()=>{const r=configReply();r.config.mcp_servers.work=[];return r;}],
  ["non-boolean enabled",()=>{const r=configReply();r.config.plugins["pack@market"].enabled="false";return r;}],
  ["control in name",()=>{const r=configReply();r.config.mcp_servers["bad\nname"]={};return r;}],
  ["too many servers",()=>{const r=configReply();r.config.mcp_servers=Object.fromEntries(Array.from({length:257},(_,i)=>[`s${i}`,{}]));return r;}],
  ["broken version",()=>{const r=configReply();r.origins.mcp_servers.version=null;return r;}],
  ["unknown nested layer shape",()=>{const r=configReply();r.origins.mcp_servers.name.extra={secret:"PRIVATE_LAYER"};return r;}],
];
for (const [label, build] of badConfigs) test(`来源配置拒收：${label}`, async () => {
  const f=sources(build),c=f.client();
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_source_snapshot_invalid",message:"app_server_source_snapshot_invalid"});
    assert.equal(f.messages.filter(m=>m.method === "config/read").length,1);
    assert.equal(f.messages.filter(m=>m.method === "skills/list").length,0);
  } finally { await c.close(); }
});

const badSkills = [
  ["no data",()=>({data:[]})], ["wrong cwd",()=>{const r=skillsReply();r.data[0].cwd=path.resolve(ROOT,"..");return r;}],
  ["many cwd",()=>{const r=skillsReply();r.data.push(r.data[0]);return r;}],
  ["missing errors",()=>{const r=skillsReply();delete r.data[0].errors;return r;}],
  ["repeated path",()=>{const r=skillsReply();r.data[0].skills[1].path=r.data[0].skills[0].path;return r;}],
  ["relative path",()=>{const r=skillsReply();r.data[0].skills[0].path="skill.md";return r;}],
  ["missing plugin ownership",()=>{const r=skillsReply();delete r.data[0].skills[0].pluginId;return r;}],
  ["unknown enabled",()=>{const r=skillsReply();r.data[0].skills[0].enabled=1;return r;}],
  ["too many skills",()=>{const r=skillsReply();r.data[0].skills=Array(1025).fill(r.data[0].skills[0]);return r;}],
];
for (const [label, build] of badSkills) test(`技能目录拒收：${label}`, async () => {
  const f=sources(configReply,build),c=f.client();
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_source_snapshot_invalid"});
    assert.equal(f.messages.filter(m=>m.method === "config/read").length,1);
  } finally { await c.close(); }
});

test("技能发现错误不能成为部分成功或回显原始诊断", async () => {
  const bad=skillsReply();bad.data[0].errors=[{path:"PRIVATE_PATH",message:"PRIVATE_KEY"}];
  const f=sources(configReply,bad),c=f.client();
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_sources_incomplete",message:"app_server_sources_incomplete"});
    assert.equal(f.messages.filter(m=>m.method === "config/read").length,1);
  } finally { await c.close(); }
});

for (const changed of ["version","mcp","plugin","skill_event"]) test(`检查期间来源变化拒收：${changed}`, async () => {
  let reads=0;
  const f=make((m,api)=>{
    if(m.method==="config/read") {
      const r=configReply();
      if(++reads===2) {
        if(changed==="version") r.origins.mcp_servers.version="revision-2";
        if(changed==="mcp") r.config.mcp_servers.added={enabled:true};
        if(changed==="plugin") r.config.plugins["pack@market"].enabled=false;
      }
      api.respond(m.id,r);
      if(reads===2 && changed==="skill_event") api.notify("skills/changed",{});
    }
    if(m.method==="skills/list") api.respond(m.id,skillsReply());
  }),c=f.client();
  try { await assert.rejects(c.inspectExtensionSources(),{code:"app_server_sources_changed"});assert.equal(reads,2); }
  finally { await c.close(); }
});

test("配置元数据的对象顺序不制造来源变化，私有配置不进入返回值", async () => {
  let reads=0;
  const f=sources(()=>{
    const r=configReply();
    if(++reads===2) {
      r.config.mcp_servers=Object.fromEntries(Object.entries(r.config.mcp_servers).reverse());
      r.origins.mcp_servers.name=Object.fromEntries(Object.entries(r.origins.mcp_servers.name).reverse());
    }
    return r;
  }),c=f.client();
  try { assert.equal((await c.inspectExtensionSources()).complete,false); }
  finally { await c.close(); }
});

test("检查总截止不因三次RPC重新获得预算，返回边界再次检查单调时钟", async t => {
  let now=0,reads=0;
  t.mock.method(performance,"now",()=>now);
  const f=make((m,api)=>{
    if(m.method==="config/read") {now=++reads===1?50:100;api.respond(m.id,configReply());}
    if(m.method==="skills/list") {now=99;api.respond(m.id,skillsReply());}
  }),c=f.client({requestTimeoutMs:100});
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_request_timeout"});
    assert.equal(reads,2);
    assert.equal(f.messages.filter(m=>m.method==="turn/start").length,0);
  } finally {await c.close();}
});

test("最终来源投影也计入总预算，及时的最后RPC不能掩盖迟到结果", async t => {
  let reads=0, finalResponse=false, boundaryReads=0;
  t.mock.method(performance,"now",()=>finalResponse ? 99 + boundaryReads++ : 0);
  const f=make((m,api)=>{
    if(m.method==="config/read") {
      finalResponse=++reads===2;
      api.respond(m.id,configReply());
    }
    if(m.method==="skills/list") api.respond(m.id,skillsReply());
  }),c=f.client({requestTimeoutMs:100});
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_request_timeout"});
    assert.equal(reads,2);
  } finally {await c.close();}
});

test("在途技能RPC超时不继续读配置或自动重试",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let reached;
  const ready=new Promise(resolve=>{reached=resolve;});
  const f=make((m,api)=>{
    if(m.method==="config/read") api.respond(m.id,configReply());
    if(m.method==="skills/list") reached();
  }),c=f.client({requestTimeoutMs:100});
  try {
    const rejected=assert.rejects(c.inspectExtensionSources(),{code:"app_server_request_timeout"});
    await ready;
    t.mock.timers.tick(100);
    await rejected;
    assert.deepEqual(f.messages.map(m=>m.method),["initialize","initialized","config/read","skills/list"]);
  } finally {await c.close();}
});

test("一次来源拒收后不复用失败或半份结果，显式新检查重新读取",async()=>{
  let invalid=true;
  const f=sources(configReply,()=>{
    const r=skillsReply();
    if(invalid) r.data[0].errors=[{path:"PRIVATE_PATH",message:"PRIVATE_ERROR"}];
    return r;
  }),c=f.client();
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_sources_incomplete"});
    invalid=false;
    assert.equal((await c.inspectExtensionSources()).skills.length,2);
    assert.equal(f.messages.filter(m=>m.method==="config/read").length,3);
    assert.equal(f.messages.filter(m=>m.method==="skills/list").length,2);
  } finally {await c.close();}
});

for (const stage of ["config/read","skills/list"]) test(`在${stage}期间关闭，停止后继读取且不返回半份清单`,async()=>{
  let reached;
  const ready=new Promise(resolve=>{reached=resolve;});
  const f=make((m,api)=>{
    if(m.method===stage) {reached();return;}
    if(m.method==="config/read") api.respond(m.id,configReply());
  }),c=f.client();
  const pending=c.inspectExtensionSources();
  const rejected=assert.rejects(pending,{code:"app_server_closed"});
  await ready;
  assert.equal((await c.close()).cleanup_ok,true);
  await rejected;
  assert.equal(f.messages.filter(m=>m.method==="config/read").length,1);
  await assert.rejects(c.inspectExtensionSources(),{code:"app_server_unavailable"});
});

test("上游拒绝去敏且不会转为其他API或自动重试",async()=>{
  const f=make((m,api)=>{
    if(m.method==="config/read") api.raw(JSON.stringify({id:m.id,error:{code:-1,message:"PRIVATE_KEY"}})+"\n");
  }),c=f.client();
  try {
    await assert.rejects(c.inspectExtensionSources(),{code:"app_server_request_rejected",message:"app_server_request_rejected"});
    assert.equal(f.messages.filter(m=>m.method==="config/read").length,1);
    assert.equal(f.messages.some(m=>m.method==="skills/list"),false);
  } finally {await c.close();}
});
