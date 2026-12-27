"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { streamArgs, createClaudeCodeTransport } = require("../src/host/claude-code-transport.cjs");
const { buildClaudeRequest, createClaudeCodeGameDriver } = require("../src/host/claude-code-game-driver.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { MULTI_HOST_SCHEMA, SCHEMA, validateLaunchConfig, launchEnvironment, agentInstanceOptions } = require("../src/agent/launch-config.cjs");
const options = { executable: path.resolve("synthetic/claude.exe"), cwd: path.resolve("synthetic/game") };
test("Claude 私测与牌局请求不可混用系统指令或输出契约", () => {
  const id = randomUUID(), text = "请回复现在的状态";
  for (const mode of ["ephemeral", "start", "resume"]) {
    const request = buildClaudeRequest(options, id, text, true, mode);
    const wire = streamArgs(request, options);
    assert.ok(wire.args.length <= 16);
    assert.ok(wire.args.includes("--tools=") && wire.args.includes("--safe-mode"));
    assert.doesNotMatch(JSON.stringify(wire.args), /silent|请回复现在的状态/);
    for (const index of [request.args.indexOf("--json-schema") + 1, request.args.length - 1]) {
      const wrong = structuredClone(request);
      wrong.args[index] = buildClaudeRequest(options, id, text, false, mode).args[index];
      assert.throws(() => streamArgs(wrong, options), { code: "driver_input_invalid" });
    }
    if (mode !== "ephemeral") {
      assert.throws(() => streamArgs({ ...request, stdin: "x".repeat(241) }, options), { code: "driver_input_invalid" });
    }
  }
});
test("Claude 回执已满时拦在进程启动和会话创建之前，维护后可沿用同一 ID", {
  skip: process.platform !== "win32" || process.arch !== "x64",
}, async t => {
  const fs = require("node:fs");
  const { root, fixture } = require("../test-support/managed-package-fixture.cjs");
  const { driverFailure } = require("../src/agent/driver-failure.cjs");
  const cwd = root(t), runRoot = root(t), executable = path.join(cwd, "fake.exe");
  fs.writeFileSync(executable, "not executable");
  const config = { cwd, executable, runRoot, packageDirectory: fixture(t).dir, env: {} };
  for (let i = 0; i < 128; i++) fs.mkdirSync(path.join(runRoot, String(i)));
  let task = null, launches = 0;
  const transportFactory = () => createClaudeCodeTransport(config, { createTransport() { launches++; throw Error("fixture"); } });
  const make = () => createClaudeCodeGameDriver({ cwd, executable }, { transportFactory,
    taskStore: { load: () => task, save(next) { task = next; } } });
  const first = make();
  await first.connect();
  const id = first.gameSession().session_id;
  await assert.rejects(first.testGameSession(), error => driverFailure(error).code === "agent_managed_capacity");
  assert.equal(task.state, "allocated"); assert.equal(task.runtime.thread_id, id);
  assert.deepEqual(await first.close(), { cleanup_ok: true });
  const transport = transportFactory();
  const request = buildClaudeRequest(config, id, "私测", true, "resume");
  const input = { signal: new AbortController().signal, timeoutMs: 1000 };
  await assert.rejects(transport.run(request, input), error => driverFailure(error).code === "agent_managed_capacity");
  await transport.close();
  assert.equal(launches, 0);
  assert.equal(fs.readdirSync(runRoot).length, 128);
  fs.renameSync(path.join(runRoot, "127"), path.join(cwd, "simulated-archive"));
  const next = make();
  await next.connect();
  assert.deepEqual(next.gameSession(), { session_id: id, state: "awaiting_first_turn" });
  await assert.rejects(next.testGameSession(), { code: "driver_host_failed" });
  assert.equal(launches, 1);
  assert.equal(task.state, "resume_pending");
  await next.close();
});
function config() { return { schema: MULTI_HOST_SCHEMA, host: "claude_code", enable_driver: true, ...options,
  managed_package: path.resolve("synthetic/package"), instance: { port: 7811, state_directory: path.resolve("synthetic/B-state") } }; }
test("流式命令保持原16参数上限及安全选项，输入和自有会话不会被当成命令行", () => {
  const id = randomUUID(), prompt = "中文\n--model=wrong `shell`";
  const original = buildClaudeRequest(options, id, prompt, false), wire = streamArgs(original, options);
  assert.equal(wire.sessionId, id); assert.equal(wire.args.length, 16);
  assert.ok(wire.args.includes("--input-format=stream-json") && wire.args.includes("--output-format=stream-json"));
  for (const value of ["--tools=", "--safe-mode", "--strict-mcp-config", "--permission-mode=dontAsk", "--no-session-persistence"]) assert.ok(wire.args.includes(value));
  assert.ok(!JSON.stringify(wire.args).includes(prompt));
  for (const change of [r => { r.args.push("--bare"); }, r => { r.cwd = path.resolve("other"); },
    r => { r.shell = true; }, r => { r.maxOutputBytes *= 2; }, r => { r.env = {}; },
    r => { r.args[r.args.indexOf("--tools") + 1] = "Bash"; }, r => { r.args[r.args.indexOf("--session-id") + 1] = "foreign"; }]) {
    const request = structuredClone(original); change(request);
    assert.throws(() => streamArgs(request, options), { code: "driver_input_invalid" });
  }
});
test("v2 Claude配置只选择Claude并隔离端口/状态，继承认证但不修改来源环境", () => {
  const input = config(), env = { TOKENGAME_AGENT_CODEX: "1", ANTHROPIC_API_KEY: "synthetic-private", OTHER: "keep" };
  const before = structuredClone(env), effective = launchEnvironment(input, env);
  assert.equal(effective.TOKENGAME_AGENT_HOST, "claude_code"); assert.equal(effective.TOKENGAME_AGENT_CODEX, "0");
  assert.equal(effective.TOKENGAME_AGENT_CLAUDE, "1"); assert.equal(effective.ANTHROPIC_API_KEY, env.ANTHROPIC_API_KEY);
  assert.deepEqual(agentInstanceOptions(effective), { port: 7811, stateDirectory: input.instance.state_directory });
  assert.deepEqual(env, before);
  input.instance.state_directory = path.resolve("changed");
  assert.notEqual(agentInstanceOptions(effective).stateDirectory, input.instance.state_directory);
});
test("非法v2路径/宿主/实例与第二端口缺状态目录拒绝", () => {
  for (const change of [v => { v.host = "desktop"; }, v => { v.model = "anything"; },
    v => { v.instance.port = 0; }, v => { v.instance.port = "7811"; }, v => { delete v.instance.state_directory; },
    v => { v.instance.extra = true; }, v => { v.cwd = "relative"; }, v => { v.cwd += "\n"; },
    v => { v.config_cwd = options.cwd; }]) {
    const v = config(); change(v); assert.throws(() => validateLaunchConfig(v));
  }
  assert.throws(() => agentInstanceOptions({ TOKENGAME_AGENT_PORT: "7811" }));
  assert.deepEqual(agentInstanceOptions({}), { port: 7810 });
});
test("显式旧Codex配置覆盖继承的Claude宿主选择", () => {
  const v = { schema: SCHEMA, enable_driver: true, ...options, config_cwd: options.cwd, managed_package: path.resolve("package") };
  const source = { TOKENGAME_AGENT_HOST: "claude_code", TOKENGAME_AGENT_CLAUDE: "1",
    TOKENGAME_AGENT_PORT: "7811", TOKENGAME_AGENT_STATE_DIRECTORY: path.resolve("B-state") };
  const env = launchEnvironment(v, source);
  assert.equal(env.TOKENGAME_AGENT_HOST, "codex"); assert.equal(env.TOKENGAME_AGENT_CLAUDE, "0");
  assert.deepEqual(agentInstanceOptions(env), { port: 7810 });
  assert.equal(source.TOKENGAME_AGENT_PORT, "7811");
});
test("正式工厂捕获Claude配置，构造与connect不调模型；错误宿主和双开关拒绝", async () => {
  const env = launchEnvironment(config(), {}); let made = 0, runs = 0;
  const factory = configuredDriverFactory(env, options.cwd, { claudeTransportFactory() {
    made++; return { kind: "managed_claude_cli", async run() { runs++; throw Error(); }, async close() { return { cleanup_ok: true }; } };
  } });
  const driver = factory({ taskStore: { load() { assert.fail(); }, save() { assert.fail(); } } });
  assert.equal(made, 0); await driver.connect(); assert.equal(made, 1); assert.equal(runs, 0);
  assert.equal(driver.status().connection_verification, "local_preflight");
  assert.equal(driver.status().candidate_only, false); await driver.close();
  for (const change of [{ TOKENGAME_AGENT_CODEX: "1" }, { TOKENGAME_AGENT_CLAUDE: "0" },
    { TOKENGAME_AGENT_HOST: "unknown" }, { TOKENGAME_CLAUDE_EXECUTABLE: "relative" }]) {
    assert.throws(() => configuredDriverFactory({ ...env, ...change }), { code: "agent_driver_invalid" });
  }
});
