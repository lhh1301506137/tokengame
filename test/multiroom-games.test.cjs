"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { RoomDirectory } = require("../src/authority/room-directory.cjs");
const { createDueWorkDriver } = require("../src/authority/due-work.cjs");
const { createSeatRunner } = require("../src/agent/seat-runner.cjs");
const { createCommandServer } = require("../src/authority/command-server.cjs");
const { startBeta } = require("../src/run-beta.cjs");

function auth(result) {
  return { seat_id: result.seat.seat_id, recovery_credential: result.recovery_credential };
}

test("同游戏能开多房，邀请码、席位、房间及回收不串桌", () => {
  const dir = new RoomDirectory();
  const first = dir.dispatch("room.create", { player_id: "A" });
  const second = dir.dispatch("room.create", { player_id: "B" });
  const third = dir.dispatch("room.create", { player_id: "C", game_id: "zhajinhua" });
  const ids = [first,second,third].map(p => p.room.room_id);
  assert.equal(new Set(ids).size, 3);
  assert.equal(first.room.game_id,"holdem");
  assert.throws(() => dir.dispatch("room.create",{ player_id:"X", game_id:"unknown" }),{code:"unknown_game"});
  assert.throws(() => dir.dispatch("room.create",{ player_id:"A" }),{code:"player_binding_not_released"});
  assert.throws(() => dir.dispatch("view.projection"),{code:"room_scope_required"});
  assert.throws(() => dir.dispatch("view.projection",{room_id:ids[0],seat_id:third.seat.seat_id}),{code:"room_scope_mismatch"});
  const d = dir.dispatch("room.join",{ player_id:"D", invite_code:third.invite_code });
  assert.equal(d.room.game_id,"zhajinhua");
  dir.dispatch("seat.leave",auth(first));
  assert.throws(() => dir.dispatch("room.join",{player_id:"E",invite_code:first.invite_code}),{code:"invite_rejected"});
  assert.equal(dir.rooms.size,2);
  assert.throws(() => dir.dispatch("room.join",{player_id:"E",invite_code:first.invite_code}),{code:"invite_rejected"});
  assert.equal(dir.dispatch("view.projection",{room_id:ids[2]}).room.seats.length,2);
  assert.equal(dir.dispatch("view.projection",{room_id:ids[1]}).room.seats.length,1);
});

test("一桌时钟报错仍推进其他桌的准备、超时和结算", () => {
  let now=0;
  const dir = new RoomDirectory({ now: () => now });
  const h=dir.dispatch("room.create",{player_id:"h"});
  const z=dir.dispatch("room.create",{player_id:"z",game_id:"zhajinhua"});
  const j=dir.dispatch("room.join",{player_id:"j",invite_code:z.invite_code});
  for (const entry of [z,j]) {
    dir.dispatch("seat.connect",{...auth(entry),connection_id:"con-"+entry.seat.seat_id});
    dir.dispatch("seat.ready",auth(entry));
  }
  const bad = dir.rooms.get(h.room.room_id).orchestrator;
  bad.settleExpiredAction=()=>{throw new Error("simulated room failure");};
  const clock=createDueWorkDriver({orchestrator:bad,roomDirectory:dir});
  assert.throws(()=>clock.tick(),/simulated room failure/);
  now=3001;
  assert.throws(()=>clock.tick(),/simulated room failure/);
  const other=dir.rooms.get(z.room.room_id).orchestrator;
  assert.equal(other.hand.status,"active");
  now=other.hand.actionDeadlineAt;
  assert.throws(()=>clock.tick(),/simulated room failure/);
  assert.equal(other.hand.status,"complete");
});

test("正式 Web 入口四席双房：选游戏、邀请码、聊天与暗牌隔离、独立结算和退回钱包", async t => {
  const beta=await startBeta({env:{TOKENGAME_WEB_PORT:"0",TOKENGAME_MODEL_ADAPTER:""},walletFile:":memory:"});
  t.after(()=>beta.close());
  async function request(route, body) {
    const options=body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{};
    return (await fetch(beta.origin+route,options)).json();
  }
  async function ok(route, body) {
    const result=await request(route,body);
    assert.equal(result.ok,true,route+" "+JSON.stringify(result.code));
    return result;
  }
  const catalog=await ok("/api/games");
  assert.deepEqual(catalog.games.map(g=>g.id),["holdem","zhajinhua"]);
  assert.ok(catalog.games.every(g=>!Object.hasOwn(g,"Hand")));
  const keys=Array.from({length:4},()=>crypto.randomBytes(32).toString("hex"));
  for (const key of keys) await ok("/api/player/read",{profile_key:key});
  const invalid=await request("/api/room/create",{profile_key:keys[0],game_id:"other"});
  assert.equal(invalid.code,"unknown_game");
  assert.equal((await ok("/api/player/read",{profile_key:keys[0]})).player.balance,1000);
  const entryKey=crypto.randomUUID();
  const [a,c] = await Promise.all([
    ok("/api/room/create",{profile_key:keys[0]}),
    ok("/api/room/create",{profile_key:keys[2],game_id:"zhajinhua",entry_key:entryKey}),
  ]);
  assert.notEqual(a.room_id,c.room_id);
  const replay=await ok("/api/room/create",{profile_key:keys[2],game_id:"zhajinhua",entry_key:entryKey});
  assert.equal(replay.session_token,c.session_token);
  const conflict=await request("/api/room/create",{profile_key:keys[2],game_id:"holdem",entry_key:entryKey});
  assert.equal(conflict.code,"entry_key_conflict");
  const changedCapacity=await request("/api/room/create",{profile_key:keys[2],game_id:"zhajinhua",entry_key:entryKey,max_seats:3});
  assert.equal(changedCapacity.code,"entry_key_conflict");
  const [b,d]=await Promise.all([ok("/api/room/join",{profile_key:keys[1],invite_code:a.invite_code}),
    ok("/api/room/join",{profile_key:keys[3],invite_code:c.invite_code})]);
  assert.equal(b.game_id,"holdem");
  assert.equal(d.game_id,"zhajinhua");
  const players=[a,b,c,d];
  const act=(p,command,params={})=>ok("/api/action",{session_token:p.session_token,command,params});
  const view=async p=>(await ok("/api/view",{session_token:p.session_token,connection_id:p.connection_id})).view;
  for (const p of players) {
    await act(p,"room.confirm_public_scope",{acknowledged:true});
    await act(p,"seat.ready");
  }
  const cross=await request("/api/action",{session_token:a.session_token,command:"seat.leave",params:{room_id:c.room_id}});
  assert.equal(cross.code,"room_scope_mismatch");
  const resume=await ok("/api/session/resume",{session_token:d.session_token,connection_id:d.connection_id});
  assert.equal(resume.room_id,c.room_id);
  const mark="只在炸金花桌";
  await act(c,"chat.say",{text:mark,idempotency_key:"room-chat"});
  const deadline=Date.now()+9000;
  let tables;
  do {
    tables=await Promise.all(players.map(view));
    if (tables.every(v=>v.hand?.status==="active")) break;
    await new Promise(resolve=>setTimeout(resolve,80));
  } while (Date.now()<deadline);
  assert.ok(tables.every(v=>v.hand?.status==="active"));
  assert.equal(tables[0].hand.hand_id,tables[1].hand.hand_id);
  assert.equal(tables[2].hand.hand_id,tables[3].hand.hand_id);
  assert.notEqual(tables[0].hand.hand_id,tables[2].hand.hand_id);
  for (let i=0;i<4;i++) {
    assert.equal(tables[i].seats.length,2);
    assert.equal(tables[i].messages.some(m=>m.text===mark),i>=2);
  }
  const zi=tables[2].action_panel.is_actor?2:3, opponent=5-zi;
  const hi=tables[0].action_panel.is_actor?0:1;
  const official=(i,v,action,extra={})=>act(players[i],"hand.act",{hand_id:v.hand.hand_id,
    expected_revision:v.hand.revision,idempotency_key:crypto.randomUUID(),action,...extra});
  assert.ok(tables[zi].seats.every(s=>s.hole_cards===null));
  // Exercise the same seat-bound model route as both harnesses, with an in-process scripted reply.
  const bound=await ok("/api/model/bind",{session_token:players[zi].session_token,acknowledged:true,binding_request_id:crypto.randomUUID()});
  let privateContext;
  const runner=createSeatRunner({connection:{origin:beta.origin,token:bound.connection.model_token},driver:{
    async evaluate({modelContext}) {
      privateContext=modelContext;
      return {output:{kind:"public_speech",text:"合成金花搭档：还没看牌。"}};
    },
  }});
  try { assert.deepEqual(await runner.tick(),{claimed:1,resolved:1}); }
  finally { await runner.stop(); }
  assert.equal(privateContext.room.room.room_id,c.room_id);
  assert.equal(privateContext.room.room.game_id,"zhajinhua");
  assert.match(privateContext.game_rules,/闷牌/);
  assert.equal(privateContext.hand.street,"round_1");
  assert.equal(privateContext.source_event.street,"round_1");
  assert.ok(privateContext.hand.seats.every(s=>s.hole_cards===null));
  assert.equal((await view(players[opponent])).messages.some(m=>m.text==="合成金花搭档：还没看牌。"),true);
  assert.equal((await view(players[hi])).messages.some(m=>m.text==="合成金花搭档：还没看牌。"),false);
  await official(zi,tables[zi],"look");
  const seen=await view(players[zi]), unseen=await view(players[opponent]);
  assert.equal(seen.seats.find(s=>s.is_viewer).hole_cards.length,3);
  assert.ok(unseen.seats.every(s=>s.hole_cards===null));
  assert.equal(seen.action_panel.action_deadline_at,tables[zi].action_panel.action_deadline_at);
  const target=seen.seats.find(s=>!s.is_viewer).player_id;
  await official(zi,seen,"compare",{target_player_id:target});
  assert.equal((await view(players[opponent])).hand.settlement.total_pot,6);
  assert.equal((await view(players[hi])).hand.revision,tables[hi].hand.revision);
  await official(hi,tables[hi],"fold");
  for (const p of players) await act(p,"seat.leave");
  const profiles=await Promise.all(keys.map(async profile_key=>(await ok("/api/player/read",{profile_key})).player));
  assert.equal(profiles.reduce((n,p)=>n+p.balance,0),4000);
  assert.ok(profiles.every(p=>p.table_chips===null));
  assert.deepEqual(profiles.map(p=>p.game_stats.holdem.played),[1,1,0,0]);
  assert.deepEqual(profiles.map(p=>p.game_stats.zhajinhua?.played??0),[0,0,1,1]);
});

test("分离部署：Web 从权威读取游戏目录，通过 HTTP 按邀请码找回其中一桌", async t => {
  const command=createCommandServer({walletFile:":memory:"});
  const authority=await command.start({port:0});
  let beta;
  t.after(async () => {try {await beta?.close();} finally {await command.stop();}});
  beta=await startBeta({env:{TOKENGAME_WEB_PORT:"0",TOKENGAME_COMMAND_ORIGIN:authority,TOKENGAME_MODEL_ADAPTER:""}});
  async function req(route,body) {
    const res=await fetch(beta.origin+route,body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});
    const payload=await res.json();
    assert.equal(res.status,200,route+" "+String(payload.code));
    return payload;
  }
  assert.deepEqual((await req("/api/games")).games.map(g=>g.id),["holdem","zhajinhua"]);
  const x=await req("/api/room/create",{player_id:"one",game_id:"holdem",without_ai:true});
  const y=await req("/api/room/create",{player_id:"two",game_id:"zhajinhua"});
  const guest=await req("/api/room/join",{player_id:"three",invite_code:y.invite_code,without_ai:true});
  const read=async p=>(await req("/api/view",{session_token:p.session_token,connection_id:p.connection_id})).view;
  assert.equal((await read(x)).seats.length,1);
  assert.equal((await read(x)).seats[0].ai.mode,"OFF");
  assert.equal((await read(y)).seats.find(s=>s.is_viewer).ai.mode,"ON");
  const other=await read(guest);
  assert.equal(other.seats.find(s=>s.is_viewer).ai.mode,"OFF");
  assert.equal(other.room.room_id,y.room_id);
  assert.equal(other.room.game_id,"zhajinhua");
  assert.deepEqual(other.seats.map(s=>s.player_id),["two","three"]);
});

test("AI 档案按游戏选用全局人格及模块，保留德扑原有的专属配置", () => {
  const {defaultProfileContent,resolveAiProfile,copyResolvedAiProfile}=require("../src/shared/ai-profile.cjs");
  const content=defaultProfileContent();
  content.global.name="平台搭档";
  content.games.holdem.identity.name="德扑搭档";
  content.modules=["global","holdem","zhajinhua"].map(scope=>({id:crypto.randomUUID(),kind:"skill_prompt",
    name:scope,scope,enabled:true,config:{text:"范围 "+scope}}));
  const profile={schema:"tokengold.ai.profile.v2",profile_id:crypto.randomUUID(),revision:1,content};
  for(const gameId of ["zhajinhua","holdem"]){
    const snapshot=copyResolvedAiProfile(resolveAiProfile(profile,gameId));
    assert.deepEqual(snapshot.modules.map(m=>m.scope),["global",gameId]);
    assert.equal(snapshot.identity.name, gameId==="holdem"?"德扑搭档":"平台搭档");
  }
});

