"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DeviceState, SEAT_GAME_TASK_SCHEMA, SEAT_GAME_TASK_LIMITS } = require("../src/agent/device-state.cjs");
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { GAME_TASK_SCHEMA } = require("../src/shared/game-task-state.cjs");
const { ROOT, EXECUTABLE } = require("../test-support/fake-codex-app-server.cjs");

const A = Object.freeze({ origin: "https://table.example", token: "MODEL_PRIVATE_A_" + "a".repeat(32) });
const B = Object.freeze({ origin: A.origin, token: "MODEL_PRIVATE_B_" + "b".repeat(32) });
const runtime = (id) => ({ thread_id: id, model: "configured", model_provider: "provider", reasoning_effort: "max" });
const record = (state = "owned", id = "legacy-only") => ({
  schema: GAME_TASK_SCHEMA, binding: "a".repeat(64), state,
  runtime: state === "creating" ? null : runtime(id),
});
const scopeOf = (connection) => createHash("sha256").update(JSON.stringify([
  "tokengold-seat-game-task-v1", connection.origin, connection.token,
])).digest("hex");
const registry = (entries) => ({ schema: SEAT_GAME_TASK_SCHEMA, entries });

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-seat-tasks-"));
  const states = [], drivers = [];
  t.after(async () => {
    for (const driver of drivers) await driver.close();
    for (const state of states) state.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const open = () => {
    const state = new DeviceState(directory);
    state.open();
    states.push(state);
    return state;
  };
  const file = path.join(directory, "seat-game-tasks.json");
  return { directory, file, open, drivers,
    read: () => JSON.parse(fs.readFileSync(file, "utf8")),
    write: (value) => fs.writeFileSync(file, JSON.stringify(value)),
  };
}

// Real driver, fake App Server client, real DeviceState and filesystem. The
// per-thread history lets the test observe which task receives each prompt.
function harness(f) {
  const histories = new Map(), traces = [];
  let next = 0;
  function driver(taskStore, overrides = {}, options = {}, dependencies = {}) {
    const calls = [];
    const instance = createCodexGameDriver({ clientOptions: { codexExecutable: EXECUTABLE, cwd: ROOT, ...options } }, {
      ...dependencies, taskStore,
      clientFactory(clientOptions) {
        calls.push("spawn");
        traces.push({ kind: "client", clientOptions });
        return {
          async start() { calls.push("start"); },
          async startDedicatedThread(input) {
            assert.equal(taskStore.load().state, "creating", "reservation precedes the host creation request");
            const id = `owned-game-${++next}`;
            calls.push(["new", id]);
            traces.push({ kind: "new", input });
            histories.set(id, []);
            return runtime(id);
          },
          async resumeThread(id, input) {
            calls.push(["resume", id]);
            traces.push({ kind: "resume", input });
            assert.equal(histories.has(id), true, "only an existing owned task may be resumed");
            return runtime(id);
          },
          async runStructuredTurn(input) {
            calls.push(["turn", input.threadId]);
            histories.get(input.threadId).push(input.prompt);
            traces.push({ kind: "turn", input });
            return { turn_id: "fake-turn", output: { kind: "silent" } };
          },
          async close() { calls.push("close"); return { cleanup_ok: true }; },
          ...overrides,
        };
      },
    });
    f.drivers.push(instance);
    return { instance, calls };
  }
  return { driver, histories, traces };
}

test("A/B 授权使用不同任务，重开 A 只恢复自己的历史，旧 owned 任务保持原样", async (t) => {
  const f = fixture(t), host = harness(f), firstState = f.open();
  firstState.approve(A.origin);
  firstState.saveGameTask(record());
  const legacyFile = path.join(f.directory, "game-task.json");
  const deviceFile = path.join(f.directory, "device.json");
  const legacyBefore = fs.readFileSync(legacyFile, "utf8"), deviceBefore = fs.readFileSync(deviceFile, "utf8");
  const aStore = firstState.seatGameTaskStore(A), a = host.driver(aStore);
  assert.deepEqual(Object.keys(aStore), ["load", "save"]);
  assert.equal(Object.isFrozen(aStore), true);
  assert.equal(aStore.load(), null);
  assert.equal(fs.existsSync(f.file), false, "loading an empty scope does not allocate metadata");
  const ready = await a.instance.connect();
  assert.equal(ready.task_persistence, "local_store");
  assert.equal(ready.tool_isolation, "not_verified");
  await a.instance.evaluate({ modelContext: { private_fact: "ONLY_A_PRIVATE_CARDS", cards: ["As", "Kh"] } });
  const aId = aStore.load().runtime.thread_id;
  await a.instance.close();
  firstState.close();

  const secondState = f.open(), bStore = secondState.seatGameTaskStore(B), b = host.driver(bStore);
  await b.instance.connect();
  await b.instance.evaluate({ modelContext: { private_fact: "ONLY_B_PRIVATE_CARDS", cards: ["2c", "3c"] } });
  const bId = bStore.load().runtime.thread_id;
  assert.notEqual(bId, aId);
  assert.equal(b.calls.some((call) => call[0] === "resume"), false);
  await b.instance.close();
  secondState.close();

  const thirdState = f.open(), restored = host.driver(thirdState.seatGameTaskStore({ ...A }));
  assert.equal((await restored.instance.connect()).runtime.source, "thread_resume");
  assert.deepEqual(restored.calls, ["spawn", "start", ["resume", aId]]);
  await restored.instance.evaluate({ modelContext: { private_fact: "A_RECONNECTED" } });
  assert.equal(host.histories.size, 2);
  assert.equal(host.histories.get(aId).length, 2);
  assert.equal(host.histories.get(bId).length, 1);
  assert.match(host.histories.get(aId).join("\n"), /ONLY_A_PRIVATE_CARDS/);
  assert.doesNotMatch(host.histories.get(bId).join("\n"), /ONLY_A_PRIVATE_CARDS|A_RECONNECTED/);
  assert.doesNotMatch(host.histories.get(aId).join("\n"), /ONLY_B_PRIVATE_CARDS/);
  assert.equal(fs.readFileSync(legacyFile, "utf8"), legacyBefore);
  assert.equal(fs.readFileSync(deviceFile, "utf8"), deviceBefore);
  assert.equal(f.read().entries.length, 2);
  const metadata = fs.readFileSync(f.file, "utf8");
  for (const secret of [A.origin, A.token, B.token, "ONLY_A_PRIVATE_CARDS", "ONLY_B_PRIVATE_CARDS", "A_RECONNECTED"]) {
    assert.equal(metadata.includes(secret), false);
  }
  for (const entry of f.read().entries) {
    assert.deepEqual(Object.keys(entry), ["scope", "task"]);
    assert.equal(JSON.stringify(host.traces).includes(entry.scope), false);
  }
  for (const secret of [A.origin, A.token, B.token]) assert.equal(JSON.stringify(host.traces).includes(secret), false);
  assert.doesNotMatch(JSON.stringify(ready), /thread_id|binding|owned-game/);
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ["agent.lock", "device.json", "game-task.json", "seat-game-tasks.json"]);
});

test("同 token 换 Origin 隔离，调用者修改 connection 或 load 返回值不能重定向", async (t) => {
  const f = fixture(t), state = f.open(), host = harness(f), mutable = { ...A };
  const original = state.seatGameTaskStore(mutable);
  mutable.origin = "https://another.example";
  mutable.token = B.token;
  const a = host.driver(original);
  await a.instance.connect();
  const aId = original.load().runtime.thread_id;
  const copy = original.load();
  copy.runtime.thread_id = "caller-chosen-task";
  assert.equal(original.load().runtime.thread_id, aId);
  assert.equal(state.seatGameTaskStore(mutable).load(), null);
  await a.instance.close();
  const elsewhere = { ...A, origin: "https://another.example" };
  const b = host.driver(state.seatGameTaskStore(elsewhere));
  await b.instance.connect();
  assert.notEqual(state.seatGameTaskStore(elsewhere).load().runtime.thread_id, aId);
  assert.deepEqual(f.read().entries.map((entry) => entry.scope).sort(), [scopeOf(A), scopeOf(elsewhere)].sort());
});

test("作用域只接受规范化根 Origin 与严格能力令牌，非法输入零文件分配", (t) => {
  const f = fixture(t), state = f.open();
  const invalid = [null, {}, { ...A, origin: "https://table.example/" }, { ...A, origin: "HTTPS://TABLE.example" },
    { ...A, origin: "https://table.example/path" }, { ...A, origin: "http://table.example" },
    { ...A, origin: "https://user@table.example" }, { ...A, origin: "https://table.example?query" },
    { ...A, token: "x".repeat(31) }, { ...A, token: "x".repeat(257) }, { ...A, token: "x".repeat(40) + "\n" },
    { ...A, token: [A.token] }, { ...A, token: "x".repeat(39) + "/" }];
  assert.equal(invalid.length, 13);
  for (const connection of invalid) assert.throws(() => state.seatGameTaskStore(connection), { code: "agent_state_unavailable" });
  assert.equal(fs.existsSync(f.file), false);
});

for (const legacy of ["creating", "cleanup_unconfirmed", "corrupt", "oversize", "wrong_schema"]) {
  test(`旧任务 ${legacy} 不能被新授权绕过或覆盖`, async (t) => {
    const f = fixture(t), state = f.open(), host = harness(f);
    const file = path.join(f.directory, "game-task.json");
    const raw = legacy === "corrupt" ? "{" : legacy === "oversize" ? JSON.stringify(record()) + " ".repeat(16 * 1024)
      : JSON.stringify(legacy === "wrong_schema" ? { ...record(), schema: "future-v2" } : record(legacy));
    fs.writeFileSync(file, raw);
    const store = state.seatGameTaskStore(A), driver = host.driver(store);
    await assert.rejects(driver.instance.connect(), { code: "driver_state_unavailable" });
    assert.deepEqual(driver.calls, []);
    assert.throws(() => store.save(record("creating")), { code: "agent_state_unavailable" });
    assert.equal(fs.readFileSync(file, "utf8"), raw);
    assert.equal(fs.existsSync(f.file), false);
  });
}

for (const failure of ["receipt_lost", "owned_write_failed", "cleanup_unconfirmed"]) {
  test(`${failure} 重启后保留围栏，原授权、其他授权与旧探针不能新建替代任务`, async (t) => {
    const f = fixture(t), state = f.open(), host = harness(f), store = state.seatGameTaskStore(A);
    let attempted = 0;
    const overrides = failure === "receipt_lost" ? { async startDedicatedThread() {
      assert.equal(store.load().state, "creating"); attempted++; throw new Error("private receipt lost");
    } } : failure === "cleanup_unconfirmed" ? { async close() { return { cleanup_ok: false }; } } : {};
    if (failure === "owned_write_failed") {
      const rename = fs.renameSync;
      t.mock.method(fs, "renameSync", (from, to) => {
        if (to === f.file && JSON.parse(fs.readFileSync(from, "utf8")).entries[0].task.state === "owned") {
          throw new Error("private owned write failure");
        }
        return rename(from, to);
      });
    }
    const first = host.driver(store, overrides);
    if (failure === "cleanup_unconfirmed") await first.instance.connect();
    else await assert.rejects(first.instance.connect(), {
      code: failure === "receipt_lost" ? "driver_host_failed" : "driver_state_unavailable",
    });
    await first.instance.close();
    t.mock.restoreAll();
    assert.equal(f.read().entries.length, 1);
    assert.equal(f.read().entries[0].task.state, failure === "cleanup_unconfirmed" ? failure : "creating");
    assert.equal(attempted + first.calls.filter((call) => call[0] === "new").length, 1);
    const before = fs.readFileSync(f.file, "utf8");
    state.close();
    const reopened = f.open();
    const same = host.driver(reopened.seatGameTaskStore(A));
    await assert.rejects(same.instance.connect(), {
      code: failure === "cleanup_unconfirmed" ? "driver_cleanup_unconfirmed" : "driver_task_outcome_unknown",
    });
    assert.deepEqual(same.calls, []);
    const different = host.driver(reopened.seatGameTaskStore(B));
    await assert.rejects(different.instance.connect(), { code: "driver_state_unavailable" });
    assert.deepEqual(different.calls, []);
    const legacy = host.driver({ load: () => reopened.readGameTask(), save: (value) => reopened.saveGameTask(value) });
    await assert.rejects(legacy.instance.connect(), { code: "driver_state_unavailable" });
    assert.deepEqual(legacy.calls, []);
    assert.throws(() => reopened.saveGameTask(record("creating")), { code: "agent_state_unavailable" });
    assert.equal(fs.existsSync(path.join(f.directory, "game-task.json")), false);
    assert.equal(fs.readFileSync(f.file, "utf8"), before);
    assert.deepEqual(fs.readdirSync(f.directory).sort(), ["agent.lock", "seat-game-tasks.json"]);
  });
}

test("创建预留落盘失败时不发起任何任务创建请求", async (t) => {
  const f = fixture(t), state = f.open(), host = harness(f);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === f.file) throw new Error("reservation write failed");
    return rename(from, to);
  });
  const driver = host.driver(state.seatGameTaskStore(A));
  await assert.rejects(driver.instance.connect(), { code: "driver_state_unavailable" });
  assert.deepEqual(driver.calls, ["spawn", "start", "close"]);
  assert.equal(host.histories.size, 0);
  assert.equal(fs.existsSync(f.file), false);
  assert.deepEqual(fs.readdirSync(f.directory), ["agent.lock"]);
});

test("owned 写入后恰好到期且进程清理未知，仍持久围栏并保留已知任务 ID", async (t) => {
  const f = fixture(t), state = f.open(), host = harness(f), store = state.seatGameTaskStore(A);
  let now = 0;
  const driver = host.driver({
    load: store.load,
    save(value) { store.save(value); if (value.state === "owned") now = 60_000; },
  }, { async close() { return { cleanup_ok: false }; } }, {}, { now: () => now });
  await assert.rejects(driver.instance.connect(), { code: "driver_cleanup_unconfirmed" });
  assert.deepEqual(await driver.instance.close(), { cleanup_ok: false });
  assert.equal(store.load().state, "cleanup_unconfirmed");
  assert.equal(store.load().runtime.thread_id, "owned-game-1");
  state.close();
  const reopened = f.open(), different = host.driver(reopened.seatGameTaskStore(B));
  await assert.rejects(different.instance.connect(), { code: "driver_state_unavailable" });
  assert.deepEqual(different.calls, []);
});

const badRegistries = [
  ["bad_json", "{"], ["wrong_schema", { schema: "future-v2", entries: [] }],
  ["oversize", JSON.stringify(registry([])) + " ".repeat(SEAT_GAME_TASK_LIMITS.bytes)],
  ["wrong_shape", { schema: SEAT_GAME_TASK_SCHEMA, entries: {} }],
  ["extra_field", { ...registry([]), token: "forbidden" }],
  ["invalid_scope", registry([{ scope: "__proto__", task: record() }])],
  ["array_scope", registry([{ scope: ["a".repeat(64)], task: record() }])],
  ["uppercase_scope", registry([{ scope: "A".repeat(64), task: record() }])],
  ["bad_task", registry([{ scope: scopeOf(A), task: { ...record(), runtime: null } }])],
  ["secret_task", registry([{ scope: scopeOf(A), task: { ...record(), token: "forbidden" } }])],
  ["unknown_state", registry([{ scope: scopeOf(A), task: { ...record(), state: "future" } }])],
  ["duplicate_scope", registry([{ scope: scopeOf(A), task: record() }, { scope: scopeOf(A), task: record() }])],
  ["excess_entries", registry(Array.from({ length: SEAT_GAME_TASK_LIMITS.entries + 1 }, (_, i) => ({
    scope: i.toString(16).padStart(64, "0"), task: record(),
  })))],
  ["prototype_field", '{"schema":"tokengold.agent.seat-game-tasks.v1","__proto__":{"entries":[]}}'],
];
for (const [name, value] of badRegistries) {
  test(`注册表 ${name} 失败关闭，原字节保持且不启动宿主`, async (t) => {
    const f = fixture(t), state = f.open(), host = harness(f);
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    fs.writeFileSync(f.file, raw);
    const store = state.seatGameTaskStore(A), driver = host.driver(store);
    await assert.rejects(driver.instance.connect(), { code: "driver_state_unavailable" });
    assert.deepEqual(driver.calls, []);
    assert.throws(() => store.save(record("creating")), { code: "agent_state_unavailable" });
    assert.throws(() => state.readGameTask(), { code: "agent_state_unavailable" });
    assert.throws(() => state.saveGameTask(record()), { code: "agent_state_unavailable" });
    assert.equal(fs.readFileSync(f.file, "utf8"), raw);
  });
}

test("最大合法 UTF-16 转义元数据可保存全部 64 项，满表仍可恢复已有作用域且不能驱逐旧项", async (t) => {
  const f = fixture(t), state = f.open(), host = harness(f);
  const maximal = Object.fromEntries(Object.keys(runtime("unused")).map((key) => [key, "\u0001".repeat(256)]));
  const entries = Array.from({ length: SEAT_GAME_TASK_LIMITS.entries }, (_, i) => ({
    scope: i === 0 ? scopeOf(A) : i.toString(16).padStart(64, "0"), task: { ...record(), runtime: { ...maximal } },
  }));
  f.write(registry(entries));
  const before = fs.readFileSync(f.file, "utf8");
  assert.ok(Buffer.byteLength(before) > 16 * 1024);
  assert.ok(Buffer.byteLength(before) < SEAT_GAME_TASK_LIMITS.bytes);
  const current = state.seatGameTaskStore(A);
  assert.deepEqual(current.load().runtime, maximal);
  current.save(current.load());
  assert.deepEqual(f.read(), registry(entries));
  assert.equal(state.readGameTask(), null, "resolved scopes do not prevent the private legacy probe");
  const blocked = host.driver(state.seatGameTaskStore(B));
  await assert.rejects(blocked.instance.connect(), { code: "driver_state_unavailable" });
  assert.deepEqual(blocked.calls, []);
  assert.throws(() => state.seatGameTaskStore(B).save(record("creating")), { code: "agent_state_unavailable" });
  assert.deepEqual(f.read(), registry(entries));
  state.saveGameTask(record());
  assert.equal(state.readGameTask().runtime.thread_id, "legacy-only");
  fs.writeFileSync(path.join(f.directory, "game-task.json"), JSON.stringify(record()) + " ".repeat(16 * 1024));
  assert.throws(() => state.readGameTask(), { code: "agent_state_unavailable" });
  assert.throws(() => current.load(), { code: "agent_state_unavailable" });
});

test("设备文件继续受 16 KiB 上限保护", (t) => {
  const f = fixture(t), state = f.open();
  state.approve(A.origin);
  state.close();
  const file = path.join(f.directory, "device.json");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8") + " ".repeat(16 * 1024));
  assert.throws(() => f.open(), { code: "agent_state_unavailable" });
});

test("同一锁下第二个空槽快照不能重复预留，旧写入不能清除清理未知围栏", (t) => {
  const f = fixture(t), state = f.open(), a = state.seatGameTaskStore(A), stale = state.seatGameTaskStore(A);
  assert.equal(a.load(), null);
  assert.equal(stale.load(), null);
  assert.throws(() => a.save(record()), { code: "agent_state_unavailable" });
  a.save(record("creating"));
  assert.throws(() => stale.save(record("creating")), { code: "agent_state_unavailable" });
  assert.throws(() => state.seatGameTaskStore(B).save(record("creating")), { code: "agent_state_unavailable" });
  a.save(record());
  assert.throws(() => stale.save(record("creating")), { code: "agent_state_unavailable" });
  assert.throws(() => a.save({ ...record(), binding: "b".repeat(64) }), { code: "agent_state_unavailable" });
  assert.throws(() => a.save(record("owned", "caller-chosen-task")), { code: "agent_state_unavailable" });
  a.save(record("cleanup_unconfirmed"));
  assert.throws(() => stale.save(record()), { code: "agent_state_unavailable" });
  assert.equal(a.load().state, "cleanup_unconfirmed");
  assert.equal(f.read().entries.length, 1);
});

test("其他作用域的未知任务同时阻止新分配和已有 owned 任务的恢复与写入", async (t) => {
  const f = fixture(t), state = f.open(), host = harness(f), b = state.seatGameTaskStore(B);
  b.save(record("creating"));
  b.save(record("owned", "already-owned-b"));
  const a = state.seatGameTaskStore(A);
  a.save(record("creating"));
  const before = fs.readFileSync(f.file, "utf8");
  const driver = host.driver(b);
  await assert.rejects(driver.instance.connect(), { code: "driver_state_unavailable" });
  assert.deepEqual(driver.calls, []);
  assert.throws(() => b.save(record("owned", "already-owned-b")), { code: "agent_state_unavailable" });
  assert.equal(fs.readFileSync(f.file, "utf8"), before);
});

test("未取得锁、失锁与关闭后拒绝读写，不能覆盖新锁持有者的数据", (t) => {
  const f = fixture(t), state = f.open(), store = state.seatGameTaskStore(A);
  store.save(record("creating"));
  store.save(record());
  const before = fs.readFileSync(f.file, "utf8");
  assert.throws(() => new DeviceState(f.directory).open(), { code: "agent_already_running" });
  const unowned = new DeviceState(f.directory).seatGameTaskStore(A);
  assert.throws(() => unowned.load(), { code: "agent_state_unavailable" });
  assert.throws(() => unowned.save(record("creating")), { code: "agent_state_unavailable" });
  const lockFile = path.join(f.directory, "agent.lock");
  fs.writeFileSync(lockFile, "another-lock-owner");
  assert.throws(() => store.load(), { code: "agent_state_unavailable" });
  assert.throws(() => store.save(record()), { code: "agent_state_unavailable" });
  assert.throws(() => state.close(), { code: "agent_cleanup_failed" });
  assert.throws(() => store.load(), { code: "agent_state_unavailable" });
  assert.throws(() => store.save(record()), { code: "agent_state_unavailable" });
  assert.equal(fs.readFileSync(lockFile, "utf8"), "another-lock-owner");
  assert.equal(fs.readFileSync(f.file, "utf8"), before);
});

for (const name of ["seat-game-tasks", "game-task"]) for (const dangling of [false, true]) {
  test(`${name} 的${dangling ? "悬空" : "有效"}链接不被当空槽或覆盖`, (t) => {
    const f = fixture(t), state = f.open(), store = state.seatGameTaskStore(A);
    const target = path.join(f.directory, "external-target"), file = path.join(f.directory, `${name}.json`);
    // Junctions exercise the Windows reparse-point path without requiring the
    // optional OS privilege for file symlinks; both kinds are rejected by lstat.
    if (!dangling) fs.mkdirSync(target);
    fs.symlinkSync(target, file, process.platform === "win32" ? "junction" : "dir");
    assert.equal(fs.existsSync(file), !dangling);
    assert.throws(() => store.load(), { code: "agent_state_unavailable" });
    assert.throws(() => store.save(record("creating")), { code: "agent_state_unavailable" });
    assert.throws(() => state.readGameTask(), { code: "agent_state_unavailable" });
    assert.throws(() => state.saveGameTask(record()), { code: "agent_state_unavailable" });
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
    if (!dangling) assert.deepEqual(fs.readdirSync(target), []);
    else assert.equal(fs.existsSync(target), false);
  });
}
