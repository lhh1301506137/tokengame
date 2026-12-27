"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { AI_PROFILE_SCHEMA, AI_PROFILE_STORE_SCHEMA, AI_PROFILE_STORE_LIMITS } = require("../src/shared/ai-profile.cjs");
const { GAME_TASK_SCHEMA } = require("../src/shared/game-task-state.cjs");

const content = (name = "全局助手") => ({ global: { name, avatar: "🤖", persona: "先看事实。" },
  games: { holdem: { identity: { name: null, avatar: null, persona: null },
    behavior: { mode: "default", max_public_speeches_per_hand: 6, max_wait_ms: 25_000 } } } });
const record = () => ({ schema: AI_PROFILE_STORE_SCHEMA, profile_id: randomUUID(),
  revisions: [{ revision: 1, content: content() }] });
const stateError = { code: "agent_state_unavailable", status: 503, message: "agent_state_unavailable" };

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-ai-profile-")), states = [];
  t.after(() => {
    try { for (const state of states) state.close(); }
    finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
  const file = path.join(directory, "ai-profile.json");
  return { directory, file, open() {
    const state = new DeviceState(directory); state.open(); states.push(state); return state;
  }, bytes: () => fs.readFileSync(file), stored: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}

test("新版计算设置与炸金花身份可保存、重启、逐版读取和显式恢复，旧客户端不能误降级", t => {
  const f = fixture(t);
  const { companionProfileContent, defaultProfileContent } = require("../src/shared/ai-profile.cjs");
  const store = f.open();
  const old = store.saveAiProfile(defaultProfileContent(), { expectedRevision: 0 });
  const next = companionProfileContent();
  next.games.zhajinhua.identity.name = "暗号";
  next.games.holdem.companion.insight = "equity";
  const latest = store.saveAiProfile(next, { expectedRevision: 1 });
  assert.equal(latest.profile_id, old.profile_id);
  assert.equal(latest.schema, "tokengold.ai.profile.v3");
  assert.throws(() => store.saveAiProfile(old.content, { expectedRevision: 2 }), { code: "agent_profile_conflict" });
  store.close();
  const reopened = f.open();
  assert.deepEqual(reopened.readAiProfile(), latest);
  assert.deepEqual(reopened.readAiProfileRevision(latest.profile_id, 2, 1), old);
  assert.deepEqual(reopened.restoreAiProfile(1, { expectedRevision: 2 }), { ...old, revision: 3 });
  assert.deepEqual(reopened.restoreAiProfile(2, { expectedRevision: 3 }), { ...latest, revision: 4 });
});

test("旧昵称从历史完整读取和恢复，新建修订采用10字素，旧客户端不能覆盖新版模块", t => {
  const f = fixture(t), state = f.open(), old = record(), name = "甲乙丙丁戊己庚辛壬癸到此";
  old.revisions[0].content.global.name = name;
  fs.writeFileSync(f.file, JSON.stringify(old));
  const { defaultProfileContent, resolveAiProfile } = require("../src/shared/ai-profile.cjs");
  const read = state.readAiProfile(), original = f.bytes();
  assert.equal(read.content.global.name, name);
  assert.equal(resolveAiProfile(read, "holdem").identity.name, "甲乙丙丁戊己庚辛壬癸");
  assert.throws(() => state.saveAiProfile(read.content, { expectedRevision: 1 }), {code:"agent_profile_invalid"});
  assert.deepEqual(f.bytes(), original);
  const modern = defaultProfileContent();
  const saved = state.saveAiProfile(modern, { expectedRevision: 1 });
  assert.equal(saved.schema, "tokengold.ai.profile.v2");
  assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 2 }), {code:"agent_profile_conflict"});
  assert.deepEqual(state.readAiProfile(), saved);
  const restored = state.restoreAiProfile(1, { expectedRevision: 2 });
  assert.equal(restored.schema, AI_PROFILE_SCHEMA); assert.equal(restored.content.global.name, name);
  assert.deepEqual(f.stored().revisions[0], old.revisions[0]);
});

test("读取缺失档案返回null且不创建默认档案；首次显式保存才生成UUID", (t) => {
  const f = fixture(t), state = f.open();
  assert.equal(state.readAiProfile(), null);
  assert.equal(state.readAiProfile(), null);
  assert.deepEqual(fs.readdirSync(f.directory), ["agent.lock"]);
  const input = content(), saved = state.saveAiProfile(input, { expectedRevision: 0 });
  assert.equal(saved.schema, AI_PROFILE_SCHEMA);
  assert.match(saved.profile_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.content, input);
  assert.deepEqual(f.stored(), { schema: AI_PROFILE_STORE_SCHEMA, profile_id: saved.profile_id,
    revisions: [{ revision: 1, content: input }] });
  input.global.name = "changed input";
  saved.content.global.name = "changed result";
  assert.equal(state.readAiProfile().content.global.name, "全局助手");
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ["agent.lock", "ai-profile.json"]);
});

test("两次真实存储实例保留相同档案身份；来源授权变更不改变档案", (t) => {
  const f = fixture(t), first = f.open();
  const saved = first.saveAiProfile(content(), { expectedRevision: 0 });
  assert.throws(() => new DeviceState(f.directory).open(), { code: "agent_already_running" });
  first.close();
  const second = f.open();
  assert.deepEqual(second.readAiProfile(), saved);
  second.approve("https://one.example");
  second.approve("https://two.example");
  second.disconnectOrigin("https://one.example");
  second.disable();
  assert.deepEqual(second.readAiProfile(), saved);
  const next = second.saveAiProfile(content("新版助手"), { expectedRevision: 1 });
  assert.equal(next.profile_id, saved.profile_id);
  assert.equal(next.revision, 2);
  second.close();
  assert.deepEqual(f.open().readAiProfile(), next);
});

test("恢复只追加旧内容为新版本，不覆盖旧历史或更换档案ID", (t) => {
  const f = fixture(t), state = f.open();
  const first = state.saveAiProfile(content("版本一"), { expectedRevision: 0 });
  state.saveAiProfile(content("版本二"), { expectedRevision: 1 });
  state.saveAiProfile(content("版本三"), { expectedRevision: 2 });
  const before = f.stored();
  const restored = state.restoreAiProfile(1, { expectedRevision: 3 });
  assert.equal(restored.profile_id, first.profile_id);
  assert.equal(restored.revision, 4);
  assert.deepEqual(restored.content, first.content);
  assert.deepEqual(f.stored().revisions.slice(0, 3), before.revisions);
  assert.deepEqual(f.stored().revisions.map((entry) => entry.revision), [1, 2, 3, 4]);
  restored.content.global.name = "caller mutation";
  assert.equal(state.readAiProfile().content.global.name, "版本一");
});

test("乐观版本冲突和不存在的恢复目标都不覆盖字节", (t) => {
  const f = fixture(t), state = f.open();
  assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 1 }), { code: "agent_profile_conflict", status: 409 });
  assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 0 }), { code: "agent_profile_invalid", status: 400 });
  assert.equal(fs.existsSync(f.file), false);
  const saved = state.saveAiProfile(content(), { expectedRevision: 0 }), before = f.bytes();
  for (const expectedRevision of [0, 2, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => state.saveAiProfile(content("不应覆盖"), { expectedRevision }), { code: "agent_profile_conflict", status: 409 });
    assert.throws(() => state.restoreAiProfile(1, { expectedRevision }), { code: "agent_profile_conflict", status: 409 });
  }
  for (const target of [0, -1, 1.5, "1", 2, Infinity]) {
    assert.throws(() => state.restoreAiProfile(target, { expectedRevision: 1 }), { code: "agent_profile_invalid", status: 400 });
  }
  assert.deepEqual(f.bytes(), before);
  assert.deepEqual(state.readAiProfile(), saved);
});

test("expectedRevision精确形状且无访问器执行；非法内容不会分配档案", (t) => {
  const f = fixture(t), state = f.open();
  let reads = 0;
  const accessor = { get expectedRevision() { reads++; return 0; } };
  const extras = [undefined, null, {}, [], { expectedRevision: -1 }, { expectedRevision: 0.5 },
    { expectedRevision: "0" }, { expectedRevision: 0, profile_id: randomUUID() }, accessor,
    Object.assign(Object.create(null), { expectedRevision: 0 }),
    new Proxy({}, { ownKeys() { reads++; throw new Error("private-proxy"); } })];
  for (const options of extras) {
    assert.throws(() => state.saveAiProfile(content(), options), { code: "agent_profile_invalid", status: 400 });
    assert.throws(() => state.restoreAiProfile(1, options), { code: "agent_profile_invalid", status: 400 });
  }
  assert.equal(reads, 0);
  const malformed = content(); malformed.global.name = "\ud800";
  assert.throws(() => state.saveAiProfile(malformed, { expectedRevision: 0 }), { code: "agent_profile_invalid", status: 400 });
  assert.equal(state.readAiProfile(), null);
  assert.equal(fs.existsSync(f.file), false);
});

test("第64版可保存，第65版或恢复均拒绝，不能驱逐历史", (t) => {
  const f = fixture(t), state = f.open();
  let saved;
  for (let revision = 0; revision < AI_PROFILE_STORE_LIMITS.revisions; revision++) {
    saved = state.saveAiProfile(content(`版本${revision + 1}`), { expectedRevision: revision });
  }
  assert.equal(saved.revision, 64);
  const before = f.bytes();
  assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 64 }), { code: "agent_profile_capacity", status: 429 });
  assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 64 }), { code: "agent_profile_capacity", status: 429 });
  assert.deepEqual(f.bytes(), before);
  assert.equal(f.stored().revisions.length, 64);
});

test("合法大组合字符历史受1MiB上限约束，失败保持上一版完整文件", (t) => {
  const f = fixture(t), state = f.open(), large = content();
  for (const target of [large.global, large.games.holdem.identity]) {
    target.name = "a" + "\u0301".repeat(255);
    target.avatar = "a" + "\u0301".repeat(63);
    target.persona = "a" + "\u0301".repeat(4095);
  }
  let saved = null, before;
  for (let revision = 0; revision < 64; revision++) {
    try { saved = state.saveAiProfile(large, { expectedRevision: revision }); before = f.bytes(); }
    catch (error) { assert.equal(error.code, "agent_profile_capacity"); break; }
  }
  assert.ok(saved.revision > 1 && saved.revision < 64, "字节门在版数门之前实际到达");
  assert.ok(before.length <= 1024 * 1024);
  assert.throws(() => state.restoreAiProfile(1, { expectedRevision: saved.revision }), { code: "agent_profile_capacity", status: 429 });
  assert.deepEqual(f.bytes(), before);
  assert.equal(state.readAiProfile().revision, saved.revision);
});

test("坏记录、旧版坏内容、未知版本和超限均失败关闭，不作为空档案覆盖", (t) => {
  const f = fixture(t), state = f.open();
  const cases = ["{", JSON.stringify({ ...record(), schema: "future-v2" }),
    JSON.stringify({ ...record(), profile_id: "not-profile-id" }), JSON.stringify({ ...record(), extra: true }),
    JSON.stringify({ ...record(), revisions: [] }), JSON.stringify({ ...record(), revisions: {} }),
    JSON.stringify({ ...record(), revisions: [{ revision: 2, content: content() }] }),
    JSON.stringify({ ...record(), revisions: [{ revision: 1, content: content(), origin: "https://web.example" }] }),
    JSON.stringify({ ...record(), revisions: [{ revision: 1, content: {} }, { revision: 2, content: content() }] }),
    JSON.stringify({ ...record(), revisions: [{ revision: 1, content: content() }, { revision: 1, content: content() }] }),
    JSON.stringify({ ...record(), revisions: Array.from({ length: 65 }, (_, i) => ({ revision: i + 1, content: content() })) }),
    " ".repeat(AI_PROFILE_STORE_LIMITS.bytes + 1)];
  const invalidUnicode = record(); invalidUnicode.revisions[0].content.global.persona = "\ud800";
  cases.push(JSON.stringify(invalidUnicode));
  for (const raw of cases) {
    fs.writeFileSync(f.file, raw);
    assert.throws(() => state.readAiProfile(), stateError);
    assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 0 }), stateError);
    assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 1 }), stateError);
    assert.equal(fs.readFileSync(f.file, "utf8"), raw);
  }
});

test("非法UTF8不能被替换字符洗成合法档案；真实U+FFFD文本保持有效", (t) => {
  const f = fixture(t), state = f.open();
  const valid = record(); valid.revisions[0].content.global.persona = "\ufffd";
  fs.writeFileSync(f.file, JSON.stringify(valid));
  assert.equal(state.readAiProfile().content.global.persona, "\ufffd");
  const malformed = Buffer.from(JSON.stringify(record()).replace("先看事实。", "MARKER"));
  const at = malformed.indexOf("MARKER");
  assert.ok(at >= 0);
  malformed[at] = 0xff;
  fs.writeFileSync(f.file, malformed);
  assert.throws(() => state.readAiProfile(), stateError);
  assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 0 }), stateError);
  assert.deepEqual(f.bytes(), malformed);
});

test("读取过程中变大的文件也检查实际字节上限", (t) => {
  const f = fixture(t), state = f.open();
  state.saveAiProfile(content(), { expectedRevision: 0 });
  const read = fs.readFileSync, bytes = f.bytes();
  t.mock.method(fs, "readFileSync", (file, ...args) => file === f.file
    ? Buffer.concat([bytes, Buffer.alloc(AI_PROFILE_STORE_LIMITS.bytes, 0x20)]) : read(file, ...args));
  assert.throws(() => state.readAiProfile(), stateError);
});

test("真实链接及悬空链接不当作空文件（Windows使用目录联接），目标保持原样", (t) => {
  const f = fixture(t), state = f.open(), linkedDirectory = path.join(f.directory, "linked-directory");
  fs.mkdirSync(linkedDirectory);
  const target = path.join(linkedDirectory, "target.json");
  fs.writeFileSync(target, JSON.stringify(record()));
  const before = fs.readFileSync(target);
  for (const destination of [process.platform === "win32" ? linkedDirectory : target, path.join(f.directory, "missing")]) {
    fs.symlinkSync(destination, f.file, process.platform === "win32" ? "junction" : "file");
    try {
      assert.throws(() => state.readAiProfile(), stateError);
      assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 0 }), stateError);
      assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 1 }), stateError);
      assert.deepEqual(fs.readFileSync(target), before);
    } finally { fs.unlinkSync(f.file); }
  }
});

test("注入文件symlink属性时即使isFile为真仍拒绝（不宣称Windows文件symlink实测）", (t) => {
  const f = fixture(t), state = f.open();
  state.saveAiProfile(content(), { expectedRevision: 0 });
  const before = f.bytes(), lstat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (file, ...args) => {
    const stat = lstat(file, ...args);
    if (file === f.file) stat.isSymbolicLink = () => true;
    return stat;
  });
  try {
    assert.throws(() => state.readAiProfile(), stateError);
    assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 1 }), stateError);
    assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 1 }), stateError);
    assert.deepEqual(f.bytes(), before);
  } finally { t.mock.restoreAll(); }
});

test("失锁/关闭后读写恢复均失败；锁内容被替换不能覆盖档案", (t) => {
  const f = fixture(t), state = f.open();
  state.saveAiProfile(content(), { expectedRevision: 0 });
  const before = f.bytes(), lock = path.join(f.directory, "agent.lock"), lockBytes = fs.readFileSync(lock);
  fs.writeFileSync(lock, "different-owner");
  try {
    assert.throws(() => state.readAiProfile(), stateError);
    assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 1 }), stateError);
    assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 1 }), stateError);
  } finally { fs.writeFileSync(lock, lockBytes); }
  state.close();
  assert.throws(() => state.readAiProfile(), stateError);
  assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 1 }), stateError);
  assert.throws(() => state.restoreAiProfile(1, { expectedRevision: 1 }), stateError);
  assert.deepEqual(f.bytes(), before);
});

for (const failure of ["writeFileSync", "fsyncSync", "renameSync"]) test(`原子保存${failure}失败不更新档案，临时文件清理且错误不泄密`, (t) => {
  const f = fixture(t), state = f.open();
  const saved = state.saveAiProfile(content(), { expectedRevision: 0 }), before = f.bytes();
  t.mock.method(fs, failure, () => { throw new Error("PRIVATE_PERSONA_AND_LOCAL_PATH"); });
  try { assert.throws(() => state.saveAiProfile(content("未提交"), { expectedRevision: 1 }), stateError); }
  finally { t.mock.restoreAll(); }
  assert.deepEqual(f.bytes(), before);
  assert.deepEqual(state.readAiProfile(), saved);
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ["agent.lock", "ai-profile.json"]);
});

test("rename已生效后报错不伪造成功；重新读取获得磁盘事实，旧预期重试拒绝", (t) => {
  const f = fixture(t), state = f.open();
  const first = state.saveAiProfile(content(), { expectedRevision: 0 });
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (...args) => { rename(...args); throw new Error("PRIVATE_AFTER_EFFECT"); });
  try { assert.throws(() => state.saveAiProfile(content("实际落盘"), { expectedRevision: 1 }), stateError); }
  finally { t.mock.restoreAll(); }
  const current = state.readAiProfile();
  assert.equal(current.revision, 2);
  assert.equal(current.profile_id, first.profile_id);
  assert.equal(current.content.global.name, "实际落盘");
  assert.throws(() => state.saveAiProfile(content(), { expectedRevision: 1 }), { code: "agent_profile_conflict" });
});

test("档案保存和恢复不更改F2任务归属文件，也不能解除既有任务未知围栏", (t) => {
  const f = fixture(t), state = f.open();
  const task = { schema: GAME_TASK_SCHEMA, binding: "a".repeat(64), state: "owned",
    runtime: { thread_id: "old-owned-task", model: "fake", model_provider: "fake", reasoning_effort: "high" } };
  state.saveGameTask(task);
  const store = state.seatGameTaskStore({ origin: "https://seat.example", token: "a".repeat(40) });
  store.save({ ...task, state: "creating", runtime: null });
  const taskBefore = fs.readFileSync(path.join(f.directory, "game-task.json"));
  const seatsBefore = fs.readFileSync(path.join(f.directory, "seat-game-tasks.json"));
  state.saveAiProfile(content(), { expectedRevision: 0 });
  state.restoreAiProfile(1, { expectedRevision: 1 });
  assert.throws(() => state.readGameTask(), stateError);
  assert.throws(() => state.saveGameTask(task), stateError);
  assert.deepEqual(fs.readFileSync(path.join(f.directory, "game-task.json")), taskBefore);
  assert.deepEqual(fs.readFileSync(path.join(f.directory, "seat-game-tasks.json")), seatsBefore);
  assert.equal(state.readAiProfile().revision, 2);
});
