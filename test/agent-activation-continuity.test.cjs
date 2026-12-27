"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const connection = { schema: "tokengame.model-connection.v1", table_origin: "http://127.0.0.1:7802", model_token: "x".repeat(40) };

// 全部控制面响应均由内存提供。额外构造真实单席 Agent 不应产生的无过渡换号。
async function fixture(t, reserveHeader) {
  const { AgentConnection } = await import("../web/table/agent-connection.mjs");
  const timers = new Map(), views = [], calls = [];
  const boot_id = randomUUID(), pairing_id = randomUUID();
  const f = { id: null, lost: false, calls, views };
  const expiry = ms => new Date(Date.now() + ms).toISOString();
  const reply = data => Response.json({ ok: true, ...data }, {
    headers: reserveHeader && data.schema === "tokengold.agent.discovery.v1"
      ? { "X-TokenGold-Question-Reserve": reserveHeader } : {},
  });
  const client = f.client = new AgentConnection({
    autoRefresh: true, onChange: view => views.push(view), now: () => f.now ?? Date.now(),
    setTimeoutImpl(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeoutImpl(fn) { timers.delete(fn); },
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname, body = options.body && JSON.parse(options.body);
      calls.push({ path, body });
      if (path === "/v1/discovery") return reply({ schema: "tokengold.agent.discovery.v1", boot_id,
        protocol: { min: 1, max: 1 }, agent_version: "fixture", origin_state: "approved",
        capabilities: { driver: true, ai_test: true, seat_activation: true, seat_recovery: true } });
      if (path === "/v1/pairings/begin") return reply({ schema: "tokengold.agent.pair.pending.v1", pairing_id,
        state: "approved_origin", approval_url: new URL(url).origin + "/pair/" + pairing_id, expires_at: expiry(120000) });
      if (path.endsWith("/complete")) return reply({ schema: "tokengold.agent.grant.v1",
        grant_id: randomUUID(), expires_at: expiry(3600000) });
      if (path === "/v1/challenges") return reply({ schema: "tokengold.agent.challenge.v1", nonce: "n".repeat(43),
        operation: body.operation, challenge_id: randomUUID(), expires_at: expiry(30000) });
      if (path === "/v1/seats/activate" || path === "/v1/seats/resume") {
        f.id = randomUUID();
        if (f.lost) throw new TypeError("模拟回执丢失");
        return reply({ schema: "tokengold.agent.seat.activation.v1", activation_id: f.id, state: "active" });
      }
      if (path === "/v1/seats/revoke") {
        f.id = null;
        return reply({ state: "inactive", cleanup_ok: true });
      }
      if (path === "/v1/status" || path === "/v1/diagnostics/check") {
        if (path === "/v1/status" && f.hold) await f.hold;
        if (f.unreachable && path === "/v1/status") throw new TypeError("模拟状态查询中断");
        const active = !!f.id, count = f.count ?? 1;
        const usage = { policy: { mode: "standard", per_hand: 3, per_session: 30, ...f.policy }, hand_index: 1, hand_calls: 1,
          calls: count, published: count, silent: 0, discarded: 0, unknown: 0, skipped_mode: 0, skipped_budget: 0 };
        return reply({ schema: "tokengold.agent.status.v2", boot_id, agent: "ready", ...(!f.unsupported && {seat_budget:true}),
          device: { enabled: true, trust: "approved_driver_not_verified" },
          host_connection: { state: "inactive", driver_ready: false, ai_test: false },
          seat: active ? { state: "active", activation_id: f.id, ...(!f.unsupported && {usage}) } : { state: f.empty ?? "inactive" },
          gates: { loopback: true, origin_grant: true, seat_credential: active, driver: active, ai_test: false },
          manual_fallback: true });
      }
      throw new Error("未预期的请求");
    }
  });
  t.after(() => client.close());
  await client.authorize();
  assert.equal(client.snapshot().approved, true);
  f.delays = () => [...timers.values()].filter(ms => ms === 3000 || ms === 20000);
  f.fast = () => [...timers.values()].filter(ms => ms >= 0 && ms < 3000);
  f.poll = async (delay = 3000) => {
    const timer = [...timers.keys()].find(fn => timers.get(fn) === delay);
    assert.ok(timer);
    timers.delete(timer);
    timer();
    await new Promise(resolve => setImmediate(resolve));
  };
  return f;
}

test("本席事件合并到一次只读查询，普通三秒刷新不会被推迟或叠加", async t => {
  const f=await fixture(t);
  f.now=Date.now();
  const notify=()=>f.client.noteSeatActivity();
  notify();
  assert.deepEqual(f.fast(),[]);
  await f.client.activateSeat(connection);
  const before=f.calls.length;
  notify();notify();notify();
  assert.deepEqual(f.fast(),[800]);
  assert.deepEqual(f.delays(),[]);
  assert.equal(f.client.snapshot().seatUsage.refreshing,true);
  assert.equal(f.client.snapshot().seatUsage.calls,1);
  f.count=2;f.now+=800;
  await f.poll(800);
  assert.equal(f.client.snapshot().seatUsage.refreshing,undefined);
  assert.equal(f.client.snapshot().seatUsage.calls,2);
  assert.deepEqual(f.delays(),[3000]);
  f.now+=1500;notify();
  assert.deepEqual(f.fast(),[160]);
  f.now+=160;await f.poll(160);
  f.now+=2970;notify();
  assert.deepEqual(f.fast(),[30]);
  f.now+=30;await f.poll(30);
  assert.deepEqual(f.calls.slice(before).map(c=>c.path),Array(3).fill("/v1/status"));
  notify();
  await f.client.revokeSeat();
  assert.equal(f.client.snapshot().seatUsage,null);
  assert.deepEqual(f.fast(),[]);
  assert.deepEqual(f.delays(),[20000]);
});

test("查询期间的多次变化只追加一次核对，不早显旧值，不加速失败重试", async t=>{
  const f=await fixture(t);
  f.now=Date.now();
  await f.client.activateSeat(connection);
  const start=f.calls.length;
  let release;
  f.hold=new Promise(resolve=>{release=resolve;});
  await f.poll();
  f.client.noteSeatActivity();f.client.noteSeatActivity();
  assert.ok(f.client.snapshot().seatUsage.refreshing);
  assert.deepEqual(f.fast(),[]);
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.fast(),[800]);
  assert.ok(f.client.snapshot().seatUsage.refreshing);
  f.unreachable=true;
  await f.poll(800);
  f.client.noteSeatActivity();
  assert.equal(f.client.snapshot().seatUsage??null,null);
  assert.deepEqual(f.fast(),[]);
  assert.deepEqual(f.delays(),[3000]);
  await f.poll();
  f.client.noteSeatActivity();
  assert.deepEqual(f.fast(),[]);
  assert.deepEqual(f.delays(),[20000]);
  assert.deepEqual(f.calls.slice(start).map(c=>c.path),Array(3).fill("/v1/status"));
});

test("后台、已过期、未协商用量和关闭中的助手不追加查询",async t=>{
  const hidden=Object.getOwnPropertyDescriptor(globalThis,"document");
  t.after(()=>{if(hidden)Object.defineProperty(globalThis,"document",hidden);else delete globalThis.document;});
  for (const scenario of ["background","switch","expired","unsupported","closed"]) {
    globalThis.document={hidden:false};
    const f=await fixture(t);
    f.now=Date.now();
    if (scenario==="unsupported") f.unsupported=true;
    await f.client.activateSeat(connection);
    const before=f.calls.length;
    if(scenario==="background") globalThis.document.hidden=true;
    if(scenario==="closed") f.client.close();
    if(scenario==="expired") f.now+=30001;
    f.client.noteSeatActivity();
    if (scenario==="background") {
      // A background event must not mark the displayed count as pending,
      // or silently replace the existing check with a twenty-second wait.
      assert.equal(f.client.snapshot().seatUsage.refreshing,undefined);
      assert.deepEqual(f.delays(),[3000]);
    }
    if(scenario==="switch"){
      globalThis.document.hidden=true;
      await f.poll(800);
      assert.deepEqual(f.delays(),[20000]);
    }
    assert.equal(f.calls.length,before,scenario);
    assert.deepEqual(f.fast(),[],scenario);
  }
});

test("前台已接入席位只补一次三秒状态核对，连续失联退回二十秒，重新核实后才恢复用量", async t => {
  const f = await fixture(t);
  await f.client.activateSeat(connection);
  const start = f.calls.length;
  f.unreachable = true;
  await f.poll();
  assert.equal(f.client.snapshot().driverReady, false);
  assert.equal(f.client.snapshot().seatUsage ?? null, null);
  assert.equal(f.client.snapshot().statusRetryPending, true);
  assert.deepEqual(f.delays(), [3000]);
  await f.poll();
  assert.deepEqual(f.delays(), [20000]);
  await f.poll(20000);
  assert.deepEqual(f.delays(), [20000]);
  f.count = 2;
  f.unreachable = false;
  await f.poll(20000);
  assert.equal(f.client.snapshot().seatUsage.calls, 2);
  assert.deepEqual(f.delays(), [3000]);
  f.unreachable = true;
  await f.poll();
  assert.deepEqual(f.delays(), [3000]);
  f.unreachable = false;
  await f.poll();
  assert.equal(f.client.snapshot().driverReady, true);
  assert.deepEqual(f.calls.slice(start).map(c => c.path), Array(6).fill("/v1/status"));
});

test("手动检查和后台席位断网走普通重试，关闭后不再补查", async t => {
  const hidden = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => { if (hidden) Object.defineProperty(globalThis, "document", hidden); else delete globalThis.document; });
  for (const method of ["manual","hidden","hide_after_error","close"]) {
    globalThis.document = { hidden: false };
    const f = await fixture(t);
    await f.client.activateSeat(connection);
    f.unreachable = true;
    globalThis.document.hidden = method === "hidden";
    if (method === "manual") await f.client.check();
    else await f.poll();
    if (method === "close") {
      f.client.close();
      assert.deepEqual(f.delays(), []);
      continue;
    }
    if (method === "hide_after_error") {
      globalThis.document.hidden = true;
      const before = f.calls.length;
      await f.poll();
      assert.equal(f.calls.length, before);
    }
    assert.deepEqual(f.delays(), [20000],method);
  }
});

test("提前收到联网信号会取代三秒补查，失败后不叠加快速计时器", async t => {
  const f = await fixture(t);
  await f.client.activateSeat(connection);
  f.unreachable = true;
  await f.poll();
  const start = f.calls.length;
  await Promise.all([f.client.networkRestored(),f.client.networkRestored()]);
  assert.deepEqual(f.calls.slice(start).map(c=>c.path), ["/v1/status"]);
  assert.deepEqual(f.delays(), [20000]);
});

test("自动轮询拒绝相同版本下无过渡换号，不展示新用量或将撤销指向另一席", async t => {
  const f = await fixture(t);
  await f.client.activateSeat(connection);
  const original = f.id;
  f.count = 2;
  await f.poll();
  assert.equal(f.client.snapshot().seatUsage.calls, 2);
  const from = f.views.length;
  f.id = randomUUID();
  f.count = 21;
  await f.poll();
  assert.equal(f.client.snapshot().state, "error");
  assert.deepEqual(f.delays(), []);
  assert.equal(f.client.snapshot().driverReady, false);
  assert.equal(f.views.slice(from).some(view => view.seatUsage || view.driverReady), false);
  assert.ok(!JSON.stringify(f.views).includes(f.id));
  f.id = original;
  await f.client.revokeSeat();
  assert.equal(f.calls.find(c => c.path.endsWith("/revoke")).body.activation_id, original);
  await f.client.activateSeat(connection);
  assert.notEqual(f.id, original);
  assert.equal(f.client.snapshot().seatUsage.calls, 21);
});

test("丢失激活回执时可主动检查、找回撤销入口，随后可正常恢复和失去该席", async t => {
  const f = await fixture(t);
  f.lost = true;
  await f.client.activateSeat(connection);
  assert.equal(f.client.snapshot().canRevokeSeat, false);
  const original = f.id;
  f.lost = false;
  await f.client.check();
  assert.equal(f.client.snapshot().canRevokeSeat, true);
  assert.equal(f.calls.filter(c => c.path.endsWith("/activate")).length, 1);
  await f.client.revokeSeat();
  assert.equal(f.calls.find(c => c.path.endsWith("/revoke")).body.activation_id, original);
  assert.equal(await f.client.resumeSeat(connection), true);
  f.id = null;
  f.empty = "in_use";
  await f.poll();
  assert.equal(f.client.snapshot().seat, "in_use");
  assert.equal(f.client.snapshot().canRevokeSeat, false);
  assert.equal(f.client.snapshot().seatUsage, null);
});

async function useReservedBudget(t) {
  const { fakeRoot } = require("../test-support/usage-dom.cjs");
  const { mountAiUsage } = await import("../web/table/ai-usage.mjs");
  const { root, all, button } = fakeRoot();
  mountAiUsage(root);
  all("select")[0].value = "reserve";
  button("保存下次接入预算").click();
  t.after(() => button("恢复默认预算").click());
  return () => button("恢复默认预算").click();
}

test("预留模式只承认本机助手发现回执的 v1 声明，缺失或陌生版本时不申请挑战也不发席位材料", async t => {
  await useReservedBudget(t);
  for (const header of [undefined, "v2", "v1, v1"]) {
    const f = await fixture(t, header);
    assert.equal(f.client.snapshot().questionReserve, undefined);
    assert.match(f.client.budgetIssue(), /不支持给提问/);
    const before = f.calls.length;
    await f.client.activateSeat(connection);
    assert.equal(f.calls.length, before);
    assert.equal(f.client.snapshot().state, "error");
    assert.equal(f.client.snapshot().seatSlotOccupied, false);
  }
});

test("预留模式逐项核对回执，普通轮询也不能将仍在生效的预算换成其他策略", async t => {
  await useReservedBudget(t);
  for (const change of [{mode:"standard"}, {per_hand:12}, {per_session:300}, {unsupported:true}]) {
    const f = await fixture(t, "v1");
    f.policy = {mode:"reserve"};
    assert.equal(f.client.snapshot().questionReserve, true);
    assert.equal(f.client.budgetIssue(), "");
    await f.client.activateSeat(connection);
    const body = f.calls.find(c => c.path.endsWith("/activate")).body;
    assert.deepEqual(body.usage_policy, {mode:"reserve",per_hand:3,per_session:30});
    assert.equal(f.client.snapshot().driverReady, true);
    assert.deepEqual(f.client.snapshot().seatUsage.policy, body.usage_policy);
    const original = f.id;
    if (change.unsupported) f.unsupported = true;
    else f.policy = {...f.policy,...change};
    await f.poll();
    assert.equal(f.client.snapshot().state, "error");
    assert.equal(f.client.snapshot().driverReady, false);
    assert.ok(!f.client.snapshot().seatUsage);
    assert.equal(f.client.snapshot().canRevokeSeat, true);
    f.policy = {mode:"reserve"};
    f.unsupported = false;
    await f.client.check();
    assert.equal(f.client.snapshot().driverReady, true);
    await f.client.revokeSeat();
    assert.equal(f.calls.find(c => c.path.endsWith("/revoke")).body.activation_id, original);
  }
});

test("旧助手返回未声明的预留模式或新助手在激活回执中改用标准，均不能宣布已接入", async t => {
  const old = await fixture(t);
  old.id = randomUUID();
  old.policy = {mode:"reserve"};
  await old.client.check();
  assert.equal(old.client.snapshot().state,"error");
  assert.equal(old.client.snapshot().driverReady,false);
  await useReservedBudget(t);
  const f = await fixture(t,"v1");
  await f.client.activateSeat(connection);
  assert.equal(f.client.snapshot().state, "error");
  assert.equal(f.client.snapshot().driverReady,false);
  assert.equal(f.client.snapshot().seatSlotOccupied,true);
  await f.client.check();
  assert.equal(f.client.snapshot().driverReady,false);
  assert.match(f.client.snapshot().error,/预算与接入时不一致/);
});

test("丢失回执也按发出时的策略核对。本页编辑下次预算不会改掉已发请求，明确撤销后可正常换回标准", async t => {
  const restore = await useReservedBudget(t);
  const f = await fixture(t,"v1");
  f.lost = true;
  await f.client.activateSeat(connection);
  restore();
  f.lost = false;
  await f.client.check();
  assert.match(f.client.snapshot().error, /预算与接入时不一致/);
  assert.equal(f.client.snapshot().driverReady, false);
  assert.equal(f.client.snapshot().seatSlotOccupied, true);
  f.policy = {mode:"reserve"};
  await f.client.check();
  assert.equal(f.client.snapshot().seatUsage.policy.mode, "reserve");
  assert.equal(f.calls.filter(c => c.path.endsWith("/activate")).length,1);
  await f.client.revokeSeat();
  f.policy = {mode:"standard"};
  await f.client.activateSeat(connection);
  assert.equal(f.client.snapshot().seatUsage.policy.mode, "standard");
});
