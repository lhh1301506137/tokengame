"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const rules = require("../web/table/ai-profile-rules.js")();
const ui = fs.readFileSync(require.resolve("../web/table/table.js"), "utf8");
const profileId = "00000000-0000-4000-8000-000000000172";
function saved(content) {
  return rules.validateProfile({schema:rules.schemaFor(content), profile_id:profileId, revision:3, content});
}
async function compare(profile, draft) {
  const {draftImpact} = await import("../web/table/profile-lab.mjs");
  return draftImpact(profile, draft);
}
const both = () => rules.companionProfileContent();

test("首版对照初始草稿。只开德扑计算也启用两种游戏的风格", async () => {
  const c = both();
  c.games.holdem.companion.insight = "price";
  const before = structuredClone(c);
  assert.equal(await compare(null,rules.defaultProfileContent()),null);
  const result = await compare(null,c);
  assert.match(result.title,/初始草稿/);
  assert.deepEqual(result.rows.map(row=>row.id),["holdem","zhajinhua"]);
  assert.match(result.rows[0].lines.join("/"),/未附加风格 → 自然.*关闭 → 跟注成本/);
  assert.deepEqual(result.rows[1].lines,["风格　未附加风格 → 自然"]);
  assert.deepEqual(c,before);
});

test("读取过的旧版保留无风格事实。相同内容没有提示",async()=>{
  for (const v of [1,2]) {
    const old = rules.defaultProfileContent();
    if (v===1) { delete old.modules; delete old.global_behavior; old.global.avatar="史"; }
    const p = saved(old);
    const result = await compare(p,both());
    assert.match(result.title,/第 3 版/);
    for (const row of result.rows) assert.match(row.lines.join(" "),/未附加风格 → 自然/);
    assert.equal(await compare(p,old),null);
  }
});

test("只写入全局值的游戏跟着变化。专属同值与恢复继承分开说明",async()=>{
  const base=both();
  base.games.holdem.companion.style="natural";
  base.games.zhajinhua.companion.insight="off";
  const c=structuredClone(base);
  c.companion.style="witty";c.companion.insight="price";
  const {rows:[p,z]}=await compare(saved(base),c);
  assert.deepEqual(p.lines,["计算　关闭 → 跟注成本"]);
  assert.deepEqual(z.lines,["风格　自然 → 毒舌牌友"]);
  const {rows:[one,two]}=await compare(saved(both()),base);
  assert.match(one.lines.join(" "),/风格.*改为专属.*不变/);
  assert.match(two.lines.join(" "),/计算.*改为专属.*不变/);
  assert.match((await compare(saved(base),both())).rows[0].lines.join(" "),/风格.*继承全局.*不变/);
});

test("当前两款游戏都覆盖全局时，保存改动仍存在但游戏内不变",async()=>{
  const base=both();
  for(const game of Object.values(base.games))game.companion.style="analyst";
  const draft=structuredClone(base);draft.companion.style="quiet";
  const result=await compare(saved(base),draft);
  assert.deepEqual(result.rows.map(r=>r.lines),[[],[]]);
  assert.match(result.note,/全局/);
});

test("按真实继承显示发言次数和等待时间，只给修改过的游戏显示差异",async()=>{
  const base=both();
  base.games.holdem.behavior.mode="custom";
  const c=structuredClone(base);
  c.global_behavior={mode:"custom",max_public_speeches_per_round:4,max_wait_ms:9000};
  const data=await compare(saved(base),c);
  assert.deepEqual(data.rows[0].lines,[]);
  assert.match(data.rows[1].lines.join(" "),/6 条 → 4 条.*25 秒 → 9 秒/);
});

test("只列变化类别。昵称、自动头像、人格和生效模块不回显自由文字及档案标识",async()=>{
  const base=both(), c=both();
  c.games.holdem.identity.name="私密昵称";
  c.games.holdem.identity.persona="私密人格";
  c.modules.push({id:profileId,kind:"growth_note",scope:"holdem",name:"私密名称",enabled:true,config:{text:"私密正文"}});
  const result=await compare(saved(base),c);
  assert.match(result.rows[0].lines.join(" "),/昵称.*文字头像.*人格.*文本模块/);
  assert.deepEqual(result.rows[1].lines,[]);
  assert.doesNotMatch(JSON.stringify(result),/私密|000000000172/);
  c.modules[0].enabled=false;
  assert.doesNotMatch(JSON.stringify(await compare(saved(base),c)),/文本模块/);
});

test("生效模块更换顺序会提示，只换编号或停用模块不算游戏内变化",async()=>{
  const base=both();
  const mod=n=>({id:profileId.slice(0,-1)+n,kind:"skill_prompt",scope:"global",name:"模块"+n,enabled:true,config:{text:"正文"+n}});
  base.modules=[mod(1),mod(2)];
  const draft=structuredClone(base); draft.modules.reverse();
  for(const row of (await compare(saved(base),draft)).rows)assert.deepEqual(row.lines,["文本模块"]);
  draft.modules.reverse();draft.modules[0].id=mod(3).id;
  draft.modules.push({...mod(4),enabled:false});
  for(const row of (await compare(saved(base),draft)).rows) assert.deepEqual(row.lines,[]);
});

test("数值未变时区分改为跟随昵称、全局默认转自定义与重设继承",async()=>{
  const base=both();base.global.name="伙伴";base.global.avatar="伙伴";
  const draft=structuredClone(base);
  draft.global.avatar="";draft.global_behavior.mode="custom";
  const result=await compare(saved(base),draft);
  for(const row of result.rows){
    assert.match(row.lines.join(" "),/文字头像.*跟随昵称.*发言上限.*全局自定义/);
    assert.doesNotMatch(row.lines.join(" "),/改为专属|继承全局|伙伴/);
  }
});

test("编辑区的适用范围按每项的继承关系分别列出，不把同值覆盖算作继承",()=>{
  const ctx={};
  vm.runInNewContext(fs.readFileSync(require.resolve("../web/table/studio-companion.js"),"utf8"),ctx);
  const hint=draft=>ctx.TokenGoldStudioCompanion.scopeHint(draft,rules);
  const c=both();
  assert.match(hint(rules.defaultProfileContent()),/德州扑克、炸金花.*自然/);
  c.games.holdem.companion.style="natural";
  c.games.zhajinhua.companion.insight="off";
  assert.equal(hint(c),"炸金花沿用全局风格。德州扑克沿用全局计算。");
  c.games.zhajinhua.companion.style="quiet";
  assert.equal(hint(c),"风格均由各游戏单独设置。德州扑克沿用全局计算。");
  c.games.holdem.companion.insight="price";
  assert.equal(hint(c),"风格和计算均由各游戏单独设置。");
});

test("空档案与读到的第零版都能过期，拒绝用不确定或已冲突的基线比较和写入",()=>{
  const fn=ui.match(/^function studioBaselineStale\([\s\S]*?^}/m);
  assert.ok(fn);
  const state={profileLoaded:true,savedProfile:null};
  const stale=vm.runInNewContext(fn[0]+";studioBaselineStale",{state});
  assert.equal(stale({profileRevision:0}),false);
  assert.equal(stale({profileRevision:1}),true);
  state.savedProfile=saved(both());
  assert.equal(stale({profileRevision:3}),false);
  assert.equal(stale({profileRevision:0}),true);
  assert.equal(stale({profileRevision:null}),false);
  state.studioConflict=true;assert.equal(stale({profileRevision:3}),true);
  state.studioConflict=false;state.studioUnconfirmed=true;assert.equal(stale({profileRevision:3}),true);
  state.profileLoaded=false;assert.equal(stale({profileRevision:3}),false);
});
