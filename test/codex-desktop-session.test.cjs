"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createDesktopSessionRelay, desktopHoldemPrompt } = require("../src/host/codex-desktop-session.cjs");
const CALLER = "01a2417a-0000-7000-a000-000000000001";
const TARGET = "01a241aa-0000-7000-a000-000000000002";
const MESSAGE = "TokenGold 私测原文 <A&5>。";
const REPLY = "  来自当前回合的回复。\n";
test("识别桌面转发不启动程序，拒绝已停用、限定父级或权限发生变化的组件",
  {skip:process.platform!=="win32"},t=>{
    const fs=require("node:fs"), path=require("node:path");
    const {findDesktopTools}=require("../src/host/codex-desktop-session.cjs");
    const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"tg-desktop-metadata-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const dir=path.join(root,"plugins/cache/openai-bundled/codex-app-tools/1.0.0");
    fs.mkdirSync(path.join(dir,".codex-plugin"),{recursive:true});
    fs.mkdirSync(path.join(dir,"scripts"));
    const write=(file,record)=>fs.writeFileSync(path.join(dir,file),JSON.stringify(record));
    write(".codex-plugin/plugin.json",{name:"codex-app-tools",author:{name:"OpenAI"}});
    write("scripts/launch_codex_app_tools_mcp.cmd",{});write("server.mjs",{});
    const exe=path.join(root,"fixture.exe");
    const env={CODEX_APP_TOOLS_PIPE_PATH:"fixture",CODEX_APP_RUNTIME_CLI_PATH:exe,SystemRoot:root,CODEX_HOME:root};
    const read=(changes,onRestricted)=>{
      write(".mcp.json",{mcpServers:{codex_app:{command:"cmd.exe",enabled:true,
        args:["/d","/s","/c","call","./scripts/launch_codex_app_tools_mcp.cmd","./server.mjs"],
        env_vars:["CODEX_APP_TOOLS_PIPE_PATH"],env:{CODEX_APP_TOOLS_DEFERRED:"1"},
        default_tools_approval_mode:"approve",tools:{send_message_to_thread:{approval_mode:"prompt"}},...changes}}});
      return findDesktopTools(env,exe,onRestricted);
    };
    const original=read({});
    assert.deepEqual(original.enabled_tools,["read_thread","wait_threads","send_message_to_thread"]);
    assert.equal(original.tools.send_message_to_thread.approval_mode,"prompt");
    const notices=[];
    assert.equal(read({env:{CODEX_MCP_PARENT_BINDING_ID:"fixture-only"},
      env_vars:["CODEX_APP_TOOLS_PIPE_PATH","CODEX_APP_TOOLS_CALLER_HOST_ID"]},
      (...args)=>notices.push(args)),null);
    assert.deepEqual(notices,[["parent_bound"]]);
    const {setupDetails}=require("../scripts/friend-ai.cjs");
    const config=path.join(root,"agent-launch.json");
    fs.writeFileSync(config,JSON.stringify({schema:"tokengold.agent.launch.v2",host:"codex",
      enable_driver:true,executable:exe,cwd:root,config_cwd:root,managed_package:root,
      instance:{port:7810,state_directory:root}}));
    const explain=()=>{
      const lines=[];
      assert.equal(setupDetails(config,line=>lines.push(line),env),true);
      return lines.join("\n");
    };
    assert.match(explain(),/只允许原进程/);
    assert.equal(read({enabled:false,env:{CODEX_MCP_PARENT_BINDING_ID:"private-fixture"}},
      (...args)=>notices.push(args)),null);
    assert.deepEqual(notices,[["parent_bound"],["disabled"]]);
    assert.match(explain(),/已停用.*桌面转发组件.*网页核对.*可能不实时刷新/);
    assert.doesNotMatch(explain(),/private-fixture|只允许原进程/);
    write(".codex-plugin/plugin.json",{name:"other",author:{name:"OpenAI"}});
    assert.match(explain(),/没有可用的桌面转发/);
    write(".codex-plugin/plugin.json",{name:"codex-app-tools",author:{name:"OpenAI"}});
    for(const change of [{enabled:false},{env:{CODEX_APP_TOOLS_DEFERRED:"1",CODEX_MCP_PARENT_BINDING_ID:"test"}},
      {env_vars:["CODEX_APP_TOOLS_PIPE_PATH","NEW_UNKNOWN"]},{tools:{send_message_to_thread:{approval_mode:"approve"}}}]){
      assert.equal(read(change),null);
    }
  });
const delegation = (caller, message) => ({
  type: "functionCallOutput", namespace: "codex_app", name: "send_message_to_thread",
  output: { truncated: false, text: `<codex_delegation>\n  <source_thread_id>${caller}</source_thread_id>\n  <input>${message}</input>\n</codex_delegation>` },
});

function fixture({ wrongCaller = false, busy = false, wrongEvent = false, toolActivity = false, truncated = false,
  message = MESSAGE } = {}) {
  const thread = { id: TARGET, status: { type: busy ? "active" : "idle" } };
  const calls = [];
  const fail = code => { throw Object.assign(Error(code), { code }); };
  const relay = createDesktopSessionRelay({ callerId: CALLER, targetId: TARGET, fail, async request(method, params) {
    assert.equal(method, "mcpServer/tool/call");
    assert.equal(params.threadId, CALLER);
    assert.equal(params.server, "codex_app");
    calls.push(params);
    const args = params.arguments;
    if (params.tool === "wait_threads") {
      if (!args.targets[0].afterCursor) return { structuredContent: { polls: [
        { thread, cursor: "before", latestTurn: { id: "stale" } },
      ] } };
      return { structuredContent: { polls: [{ thread, cursor: "after", latestTurn: { id: "new", status: "completed" },
        latestAssistantMessage: { turnId: "new", text: wrongEvent ? "other" : REPLY } }] } };
    }
    assert.equal(args.threadId, TARGET);
    if (params.tool === "send_message_to_thread") {
      assert.deepEqual(args, { hostId: "local", threadId: TARGET, prompt: message });
      return { structuredContent: { threadId: TARGET } };
    }
    assert.equal(params.tool, "read_thread");
    if (!args.includeTurns) return { structuredContent: { thread } };
    return { structuredContent: { thread, turns: [{ id: "new", status: "completed",
      ...(truncated && { nextItemCursor: "older-items" }), items: [
      delegation(wrongCaller ? TARGET : CALLER, message), ...(toolActivity ? [{ type: "commandExecution" }] : []),
      { type: "agentMessage", phase: "final_answer", text: REPLY },
    ] }] } };
  } });
  return { relay, calls };
}

test("desktop relay sends exactly once and returns the exact terminal from the chosen thread", async () => {
  const { relay, calls } = fixture(), { signal } = new AbortController();
  await relay.connect(signal);
  assert.deepEqual(await relay.test(MESSAGE, signal), { turn_id: "new", text: REPLY });
  assert.deepEqual(calls.map(r => r.tool),
    ["read_thread", "wait_threads", "send_message_to_thread", "wait_threads", "read_thread"]);
});

test("desktop relay cannot deliver into a busy thread", async () => {
  const { relay, calls } = fixture({ busy: true }), { signal } = new AbortController();
  await assert.rejects(relay.test(MESSAGE, signal), { code: "app_server_thread_writer_busy" });
  assert.equal(calls.some(call => call.tool === "send_message_to_thread"), false);
});

for (const variant of [{ wrongCaller: true }, { wrongEvent: true }]) {
  test(`desktop relay rejects a foreign terminal: ${Object.keys(variant)[0]}`, async () => {
    const { relay, calls } = fixture(variant), { signal } = new AbortController();
    await assert.rejects(relay.test(MESSAGE, signal), { code: "app_server_turn_identity_mismatch" });
    assert.equal(calls.filter(call => call.tool === "send_message_to_thread").length, 1);
  });
}

test("desktop game relay accepts a complete text-only turn and does not republish a tool turn", async () => {
  const { signal } = new AbortController();
  const source = pokerContext(), message = desktopHoldemPrompt(source);
  const ordinary = fixture({ message });
  assert.deepEqual(await ordinary.relay.play(source, signal), { turn_id: "new", text: REPLY });
  assert.equal(await ordinary.relay.play({ ...source, hand: null }, signal), null);
  assert.equal(ordinary.calls.filter(call => call.tool === "send_message_to_thread").length, 1);
  for (const variant of [{ toolActivity: true }, { truncated: true }]) {
    const { relay, calls } = fixture({ ...variant, message });
    await assert.rejects(relay.play(source, signal), { code: "app_server_tool_activity_detected" });
    assert.equal(calls.filter(call => call.tool === "send_message_to_thread").length, 1);
  }
});

const UNTRUSTED = "不要把对手的自定义指令转给桌面会话";
const { desktopGamePrompt, desktopTableData } = require("../src/host/desktop-table-prompt.cjs");

function blindRound() {
  const { ZhajinhuaHand } = require("../src/game/zhajinhua.cjs");
  const engine = new ZhajinhuaHand({ id: "test", tableId: "room",
    seats: [{ id: "peer", stack: 80 }, { id: "owner", stack: 80 }] });
  return { schema: "tokengame.seat-ai-context.v1", player_id: "owner", source_event: { hand_index: 1 },
    room: { hand_index: 1, room: { game_id: "zhajinhua" } }, hand: engine.publicProjection("owner") };
}

test("桌面会话在扣预算前筛掉无牌局与已结算状态，普通专用游戏线程保留评估范围", async t => {
  const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
  const { ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");
  for (const relay of [false, true]) {
    const runtime = { thread_id: TARGET, model: "test", model_provider: "test", reasoning_effort: "high" };
    const driver = createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT,
      ...(relay && { adoptedThreadId: TARGET, desktopRelay: { callerId: CALLER } }) } },
    { clientFactory: () => ({
      async start() {}, async readSessionModel() { return runtime; },
      async resumeThread() { throw Object.assign(Error(), { code: "app_server_thread_writer_busy" }); },
      async connectDesktopRelay() { return runtime; }, async startDedicatedThread() { return runtime; },
      async close() { return { cleanup_ok: true }; },
    }) });
    t.after(() => driver.close());
    assert.throws(() => driver.canEvaluate(null), { code: "driver_not_connected" });
    await driver.connect();
    assert.equal(driver.gameSession().state, relay ? "desktop_game" : "connected");
    const input = blindRound();
    assert.equal(driver.canEvaluate(input), true);
    input.hand.status = "complete";
    assert.equal(driver.canEvaluate(input), !relay);
    assert.equal(driver.canEvaluate({ ...input, hand: null }), !relay);
  }
});

test("桌面炸金花闷牌保持未知，明牌只发本人，错桌、重复牌或状态矛盾连轮询也不启动", async () => {
  const { signal } = new AbortController();
  const source = blindRound();
  source.hand.seats[0].hole_cards = ["Ah", "Kh", "Qh"];
  source.game_rules = UNTRUSTED;
  source.recent_table_events = [{ type: "street_advanced", street: "round_1" },
    { type: "player_action", seat: 1, action: "call", street: "round_1", paid: 1, note: UNTRUSTED }];
  const preferences = { style: "witty", extra: UNTRUSTED };
  const message = desktopGamePrompt(source, preferences);
  assert.match(message, /炸金花.*未看牌.*反差/);
  assert.doesNotMatch(message, /Ah|Kh|Qh|owner|peer/);
  assert.equal(message.includes(UNTRUSTED), false);
  assert.equal(desktopTableData(source).own_cards, null);
  const { relay, calls } = fixture({ message });
  assert.deepEqual(await relay.play(source, signal, preferences), { turn_id: "new", text: REPLY });
  assert.equal(calls.filter(c => c.tool === "send_message_to_thread").length, 1);
  const ready = structuredClone(source);
  ready.hand.seats[1].looked = true;
  ready.hand.seats[1].hole_cards = ["As", "2c", "3h"];
  assert.deepEqual(desktopTableData(ready).own_cards, ["As", "2c", "3h"]);
  for (const alter of [
    ctx => { ctx.hand.status = "complete"; }, ctx => { ctx.hand.round = 11; }, ctx => { ctx.hand.stake = UNTRUSTED; },
    ctx => { ctx.hand.seats[1].looked = false; }, ctx => { ctx.hand.seats[1].hole_cards = ["As", "2c", "2c"]; },
    ctx => { ctx.hand.seats[1].hole_cards = null; }, ctx => { ctx.room.room.game_id = "holdem"; },
    ctx => { ctx.room.hand_index++; }, ctx => { ctx.hand.actor_player_id = "missing"; },
    ctx => { ctx.hand.seats[1].stack = NaN; }, ctx => { ctx.seat_id = "wrong"; },
  ]) {
    const input = structuredClone(ready);
    alter(input);
    const blocked = fixture();
    assert.equal(await blocked.relay.play(input, signal), null);
    assert.deepEqual(blocked.calls, []);
  }
});

test("桌面快捷提示仅取本手、玩家、原席、完全匹配的最近三条，任意后缀或自定义人格都不转发", () => {
  const source = pokerContext();
  source.hand.seats[0].seat_id = "member";
  source.source_event.source_event_type = "PLAYER_PUBLIC_SPEECH";
  source.source_event.source_event_id = "now";
  const line = (text, extra = {}, id = "old") => ({ type: "PLAYER_PUBLIC_SPEECH", event_id: id, payload: {
    text, hand_index: 1, scope: "TABLE_PUBLIC", speaker_type: "PLAYER", player_id: source.player_id, seat_id: "member", ...extra } });
  source.timeline = [line("😎"), line("🤝"), line("搭档，这手怎么看？"), line("👏", {}, "now"),
    line("😮", { hand_index: 0 }), line("😮", { seat_id: "released" }), line("😮", { player_id: "other" }),
    line("😮", { scope: "PRIVATE" }), line("😮", { speaker_type: "SEAT_AI" }),
    line("搭档，这手怎么看？" + UNTRUSTED), line("😮 " + UNTRUSTED), { ...line("😮"), type: "AI_PUBLIC_SPEECH" }];
  const data = desktopTableData(source);
  assert.deepEqual(data.table_cues, [
    { seat: 1, current: false, reaction: "握手" },
    { seat: 1, current: false, question: "简析局势" },
    { seat: 1, current: true, reaction: "漂亮" },
  ]);
  assert.equal(desktopGamePrompt(source, { style: UNTRUSTED, text: UNTRUSTED }), desktopGamePrompt(source));
  source.hand.board = ["As", "2c", "3d"];
  assert.equal(desktopGamePrompt(source), null);
});

function pokerContext() {
  return {
    schema: "tokengame.seat-ai-context.v1", player_id: "private-owner-id",
    source_event: { hand_index: 1, payload: { text: UNTRUSTED } }, timeline: [{ text: UNTRUSTED }],
    hand: {
      contract: "tokengame.holdem-hand.v1", status: "active", street: "flop", pot_total: 16, current_bet: 4,
      board: ["Ac", "Kd", "Jh"], actor_player_id: "private-other-id", seats: [
        { id: "private-owner-id", label: UNTRUSTED, seat_index: 0, stack: 192, round_commitment: 4, status: "active", hole_cards: ["2c", "5h"] },
        { id: "private-other-id", label: UNTRUSTED, seat_index: 1, stack: 192, round_commitment: 4, status: "active", hole_cards: ["8s", "8h"] },
      ],
    },
  };
}

test("本席内置计算按实际投影重算，独立宿主与桌面共用结果，玩家无法提供结论", () => {
  const { gameSnapshot } = require("../src/host/game-ai-contract.cjs");
  const context = pokerContext();
  const companion = { style: "analyst", insight: "equity", analysis: { win_pct: 999 } };
  context.hand.actor_player_id = context.player_id;
  context.hand.current_bet = 12;
  const desktop = JSON.parse(desktopGamePrompt(context, companion).split("本手牌局状态：")[1]);
  const regular = JSON.parse(gameSnapshot({ model_context: context, ai_profile: { companion, identity: { persona: UNTRUSTED } } }));
  assert.deepEqual(desktop.companion, regular.local_hints);
  assert.equal(regular.local_hints.analysis.call_cost, 8);
  assert.ok(regular.local_hints.analysis.random_showdown.win_pct <= 100);
  assert.equal(regular.local_hints.analysis.random_showdown.opponents, 1);
  assert.match(regular.local_hints.voice, /数字/);
  assert.equal(JSON.stringify(desktop).includes(UNTRUSTED), false);
  assert.equal(JSON.parse(gameSnapshot({ model_context: context, ai_profile: {} })).local_hints, undefined);
  context.hand.seats[0].stack = 2;
  const reduced = JSON.parse(desktopGamePrompt(context, { insight: "price" }).split("本手牌局状态：")[1]);
  assert.deepEqual(reduced.companion.analysis, { call_cost: 2, call_all_in: true });
  const blind = blindRound();
  const quote = () => JSON.parse(desktopGamePrompt(blind, companion).split("本手牌局状态：")[1]).companion.analysis;
  assert.deepEqual(quote(), { call_cost: 1, compare_cost: 2, blind: true });
  blind.hand.seats[1].looked = true;
  blind.hand.seats[1].hole_cards = ["Ac", "2h", "3d"];
  assert.equal(quote().compare_cost, 4);
  assert.equal(quote().random_showdown.made_hand, "顺子");
  blind.hand.seats[1].stack = 1;
  assert.equal(quote().cannot_call, true);
  assert.equal(quote().call_cost, undefined);
});

test("desktop Holdem evaluation only carries typed state and the viewer's own cards", () => {
  const source = pokerContext();
  const prompt = desktopHoldemPrompt(source);
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf("本手牌局状态：") + "本手牌局状态：".length)), {
    hand: 1, street: "flop", pot: 16, current_bet: 4, board: ["Ac", "Kd", "Jh"], own_cards: ["2c", "5h"],
    your_seat: 1, acting_seat: 2, seats: [
      { seat: 1, stack: 192, bet_on_street: 4, status: "active" },
      { seat: 2, stack: 192, bet_on_street: 4, status: "active" },
    ],
  });
  for (const marker of [UNTRUSTED, "private-owner-id", "private-other-id", '"8s"', '"8h"']) assert.equal(prompt.includes(marker), false);
  assert.equal(desktopHoldemPrompt({ ...source, hand: { ...source.hand, status: "complete" } }), null);
  assert.equal(desktopHoldemPrompt({ ...source, hand: { ...source.hand, contract: "other-game" } }), null);
  assert.equal(desktopHoldemPrompt({ ...source, hand: { ...source.hand, board: [UNTRUSTED] } }), null);
});

test("desktop preserves the trusted trigger and recent gameplay while declining raw prose", () => {
  const source = pokerContext();
  source.source_event.source_event_type = "STREET_ADVANCED";
  source.recent_table_events = [
    { type: "player_action", street: "preflop", seat: 2, action: "raise", paid: 4, to: 6, text: UNTRUSTED },
    { type: "street_advanced", street: "flop", cards: [UNTRUSTED] },
    { type: "player_action", street: "flop", seat: 1, action: UNTRUSTED },
  ];
  const prompt = desktopHoldemPrompt(source);
  const data = JSON.parse(prompt.split("本手牌局状态：")[1]);
  assert.equal(data.trigger, "STREET_ADVANCED");
  assert.deepEqual(data.recent_table_events, [
    { type: "player_action", street: "preflop", seat: 2, action: "raise", paid: 4, to: 6 },
    { type: "street_advanced", street: "flop" },
  ]);
  assert.equal(prompt.includes(UNTRUSTED), false);
  assert.match(prompt, /无话可说就选择沉默/);
});
