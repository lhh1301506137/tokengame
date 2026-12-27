"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../web/table/ai-profile-rules.js")();
const profileId = "00000000-0000-4000-8000-000000000172";
const otherId = "00000000-0000-4000-8000-000000000173";
const saved = (revision, edit = () => {}, content = rules.companionProfileContent()) => {
  edit(content);
  return rules.validateProfile({ schema:rules.schemaFor(content), profile_id:profileId, revision, content });
};
function note(n, text, scope = "global", enabled = true) {
  return { id:"a00e7779-420b-4f16-911d-b62f0576562" + n, name:"私人模块名 " + n,
    kind:"growth_note", config:{ text }, scope, enabled };
}
const params = () => ({
  binding:{ profileId, profileRevision:1 }, revision:1, basis:saved(1), profile:saved(3),
  gameId:"holdem", route:"connected", cards:true,
});
async function build() {
  const { createSeatImpact } = await import("../web/table/profile-lab.mjs");
  return createSeatImpact();
}

test("默认搭档使用真实的无风格基线，旧版只改名称时不报自然风格", async () => {
  const compare = await build();
  const options = {...params(), binding:{profileRevision:null}, revision:null, basis:null,
    profile:saved(1,c=>{c.global.name="私人昵称";}, rules.defaultProfileContent()) };
  assert.deepEqual(compare(options),{title:"德州扑克 · 独立游戏会话",applied:["昵称","文字头像"],ignored:[]});
  assert.deepEqual(compare({...options,profile:saved(1)}).applied,["说话风格 未附加风格 → 自然"]);
  assert.deepEqual(compare({...options,profile:saved(2,()=>{},rules.defaultProfileContent())}).applied,[]);
});

test("只比较本游戏实际字段，继承来源、其他游戏和停用模块不造成误报", async () => {
  const compare = await build();
  const options = params();
  options.profile = saved(2,c=>{
    c.games.holdem.identity.name = c.global.name;
    c.games.holdem.companion.style = c.companion.style;
    c.games.holdem.behavior.mode = "custom";
    c.games.zhajinhua.companion.style = "quiet";
    c.modules = [note(1,"不读这个","holdem",false),note(2,"不要把正文写进摘要","zhajinhua")];
  });
  assert.deepEqual(compare(options),{title:"德州扑克 · 独立游戏会话",applied:[],ignored:[]});
  assert.deepEqual(compare({...options,gameId:"zhajinhua"}),{title:"炸金花 · 独立游戏会话",
    applied:["说话风格 自然 → 惜字如金","文本模块"],ignored:[]});
});

test("全局限制与游戏覆盖按实际数值比较，包含精确的等待毫秒", async () => {
  const compare = await build();
  const profile = saved(4,c=>{
    c.global_behavior = {mode:"custom",max_wait_ms:2150,max_public_speeches_per_round:10};
    c.games.holdem.behavior = {mode:"custom",max_wait_ms:12000,max_public_speeches_per_hand:1};
    c.global.avatar = "S";
  });
  const p = {...params(),profile};
  assert.deepEqual(compare(p).applied,["文字头像","每手公开发言上限 6 条 → 1 条","单次等待上限 25 秒 → 12 秒"]);
  assert.deepEqual(compare({...p,gameId:"zhajinhua"}).applied,
    ["文字头像","每手公开发言上限 6 条 → 10 条","单次等待上限 25 秒 → 2.15 秒"]);
});

test("桌面转发按能力划分变化，独立会话采用文本，但两者都不在摘要回显用户输入", async () => {
  const compare = await build();
  const o = params();
  o.profile = saved(4,c=>{
    c.global = {name:"PRIVATE",avatar:"T",persona:"<script>secret</script>"};
    c.modules = [note(1,"不回显"),note(2,"不回显","holdem")];
    c.companion = {style:"witty",insight:"price"};
  });
  const display = ["昵称","文字头像"];
  const features = ["说话风格 自然 → 毒舌牌友","计算辅助 关闭 → 跟注成本"];
  for (const route of ["connected","resume_on_play","awaiting_first_turn"]) {
    const result=compare({...o,route});
    assert.deepEqual(result.applied,[...display,"人格提示词",...features,"文本模块"]);
    assert.deepEqual(result.ignored,[]);
    assert.doesNotMatch(JSON.stringify(result),/SECRET|private|不回显|私人|<script>|00000000/i);
  }
  assert.deepEqual(compare({...o,route:"api"}), {title:"德州扑克 · 模型 API", applied:[...display,...features],
    ignored:["人格提示词","文本模块"]});
  const desktop={...o,route:"desktop_game"};
  assert.deepEqual(compare(desktop),{title:"德州扑克 · 桌面转发",applied:[...display,...features],ignored:["人格提示词","文本模块"]});
  assert.deepEqual(compare({...desktop,cards:false}),{title:"德州扑克 · 桌面转发",applied:display,
    ignored:["人格提示词","说话风格","计算辅助","文本模块"]});
  assert.equal(compare({...desktop,cards:false,gameId:"zhajinhua"}),null);
  assert.deepEqual(compare({...desktop,gameId:"zhajinhua"}).ignored,["人格提示词","文本模块"]);
});

test("比较有效模块的先后、名称、类型和正文，同文换编号或作用域不算发言变化", async () => {
  const compare=await build();
  const first=note(1,"甲"),last=note(2,"乙");
  const basis=saved(1,c=>{c.modules=[first,last];});
  const diff=list=>compare({...params(),basis,profile:saved(3,c=>{c.modules=list;})}).applied;
  assert.deepEqual(diff([first,{...last,id:note(3,"").id,scope:"holdem"}]),[]);
  for(const list of [[last,first],[first],[first,note(2,"新")],[first,{...last,kind:"skill_prompt"}],
    [first,{...last,name:"另一个名字"}]]) assert.deepEqual(diff(list),["文本模块"]);
});

test("未知载体、错档案、未确认版本、错误席位或不能还原的记录不建议换版", async () => {
  const compare=await build();
  const p=params();
  for (const patch of [{binding:null},{profile:null},{route:null},{route:"desktop_test_only"},{route:"uploaded"},
    {gameId:"future"},{revision:0,binding:{profileId,profileRevision:0}},{revision:null},{revision:undefined},
    {binding:{profileId:otherId,profileRevision:1}},{binding:{profileRevision:1}},{binding:{profileId,profileRevision:2}},
    {profile:saved(1)},{profile:{...p.profile,bad:true}},{basis:{...p.basis,bad:true}},
    {profile:saved(3),revision:4,binding:{profileId,profileRevision:4}}]) {
    assert.equal(compare({...p,...patch}),null, JSON.stringify(Object.keys(patch)));
  }
});

test("缓存只复用同一份档案、席位、接入方式和游戏，其他情况要求显式核对", async () => {
  const compare=await build();
  const p=params();
  const read={read:true};
  for(const basis of [null,saved(2),{...p.basis,profile_id:otherId}]) assert.deepEqual(compare({...p,basis}),read);
  const result=compare(p);
  const absent={...p,basis:null};
  assert.equal(compare(absent),result);
  for(const patch of [{profile:saved(3)}, {profile:saved(4)}, {binding:{...p.binding}}, {gameId:"zhajinhua"},
    {route:"desktop_game"}, {cards:false}]) assert.deepEqual(compare({...absent,...patch}),read);
  p.profile.revision = 5;
  assert.deepEqual(compare(absent),read);
  p.profile.revision = 3;
  p.binding.profileRevision = 2;
  assert.deepEqual(compare({...absent,revision:2}),read);
  p.profile.profile_id=p.binding.profileId=otherId;
  p.binding.profileRevision=1;
  assert.deepEqual(compare(absent),read);
});
