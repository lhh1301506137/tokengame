"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../web/table/ai-profile-rules.js")();
const both = () => rules.companionProfileContent();
const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
async function changes(base, draft, game = "holdem") {
  const {draftImpact} = await import("../web/table/profile-lab.mjs");
  const stored = base && {content:base, profile_id:uuid(300), revision:4, schema:rules.schemaFor(base)};
  const row = draftImpact(stored,draft).rows.find(r=>r.id===game);
  assert.deepEqual(row.changes.map(c=>c.text),row.lines);
  return Object.fromEntries(row.changes.map(c=>[c.field,c.target]));
}

test("专属同值定位游戏，未覆盖的另一项定位全局",async()=>{
  const draft=both();
  draft.games.holdem.companion.style="natural";
  draft.companion.insight="price";
  const poker=await changes(both(),draft);
  assert.deepEqual(poker.style,{scope:"holdem",control:"ai-holdem-style"});
  assert.deepEqual(poker.insight,{scope:"global",control:"ai-global-insight"});
  assert.deepEqual(await changes(both(),draft,"zhajinhua"),{insight:poker.insight});
});

test("恢复继承要回到实际改变的游戏下拉框、身份开关和行为开关",async()=>{
  const base=both();
  for(const [id,game] of Object.entries(base.games)) {
    game.companion.insight="off";
    game.identity.persona="原私有人格";
    game.behavior.mode="custom";
    const prefix=id==="holdem" ? "ai-" : "ai-zhajinhua-";
    const row=await changes(base,both(),id);
    assert.deepEqual(row.insight,{scope:id,control:"ai-"+id+"-insight"});
    assert.deepEqual(row.persona,{scope:id,control:prefix+"inherit-persona"});
    assert.deepEqual(row.max_wait_ms,{scope:id,control:prefix+"behavior-default"});
  }
});

test("全局和游戏发言上限分别定位可编辑数字，恢复默认不聚焦灰色框",async()=>{
  const draft=both();
  draft.global_behavior={mode:"custom",max_public_speeches_per_round:8,max_wait_ms:12000};
  draft.games.zhajinhua.behavior={mode:"custom",max_public_speeches_per_hand:4,max_wait_ms:22000};
  const one=await changes(both(),draft),two=await changes(both(),draft,"zhajinhua");
  assert.equal(one.max_public_speeches_per_hand.control,"ai-global-max-speeches");
  assert.equal(one.max_wait_ms.control,"ai-global-max-wait");
  assert.equal(two.max_public_speeches_per_hand.control,"ai-zhajinhua-max-speeches");
  assert.equal(two.max_wait_ms.control,"ai-zhajinhua-max-wait");
  assert.equal((await changes(draft,both())).max_wait_ms.control,"ai-global-behavior-default");
});

test("文字头像和昵称分别定位，初始无档案和旧版都可用",async()=>{
  const draft=both();
  draft.games.zhajinhua.identity.name="小红";
  draft.global.persona="私人说明";
  for(const base of [null,rules.defaultProfileContent()]){
    const row=await changes(base,draft,"zhajinhua");
    assert.equal(row.name.control,"ai-zhajinhua-name");
    assert.equal(row.avatar.control,"ai-profile-avatar");
    assert.equal(row.persona.control,"ai-profile-persona");
    assert.equal(row.style.control,"ai-global-style");
  }
});

const mod=(n,scope)=>({id:uuid(n),scope,name:"私有"+n,enabled:true,kind:"growth_note",config:{text:"私人正文"+n}});
test("生效顺序与表单顺序不同时只定位变动的模块，不把正文或标识带入摘要",async()=>{
  const base=both();
  base.modules=[mod(1,"zhajinhua"),mod(2,"holdem"),mod(3,"global")];
  const draft=structuredClone(base);
  draft.modules[1].config.text="敏感改动";
  const row=await changes(base,draft);
  assert.deepEqual(row.modules,{scope:"modules",control:"ai-module-list",index:1,part:"text"});
  assert.deepEqual(await changes(base,draft,"zhajinhua"),{});
  const {draftImpact}=await import("../web/table/profile-lab.mjs");
  assert.doesNotMatch(JSON.stringify(draftImpact(null,draft)),/私人|私有|敏感|00000000-/);
});

test("模块被停用或移到其他游戏可查原开关，移除后只定位模块标题",async()=>{
  const base=both();
  base.modules=[mod(1,"global"),mod(2,"global")];
  const draft=structuredClone(base);
  draft.modules[0].enabled=false;
  assert.equal((await changes(base,draft)).modules.part,"enabled");
  draft.modules[0].enabled=true;draft.modules[0].scope="zhajinhua";
  assert.equal((await changes(base,draft)).modules.part,"scope");
  draft.modules.shift();
  assert.deepEqual((await changes(base,draft)).modules,{scope:"modules",control:"ai-modules-title"});
});

test("模块类型、名称、启用与范围变化指向各自的控件",async()=>{
  for (const [part,value] of [["name","我的备注"],["kind","skill_prompt"],["enabled",true],["scope","global"]]) {
    const base=both();
    base.modules=[mod(1,"zhajinhua")];
    if (part==="enabled") base.modules[0].enabled=false;
    const draft=structuredClone(base);
    draft.modules[0][part]=value;
    const row=await changes(base,draft,part==="scope"?"holdem":"zhajinhua");
    assert.equal(row.modules.part,part);
  }
});
