"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process");
const { SCHEMA, validateLaunchConfig, launchEnvironment, readLaunchEnvironment, parseLaunchArgs } = require("../src/agent/launch-config.cjs");
const { parsePrepareArgs, prepareAgent, main: prepareMain } = require("../src/prepare-agent.cjs");
const { main: checkMain } = require("../src/check-agent.cjs");
const { main: agentMain } = require("../src/run-agent.cjs");
const { LocalAgent } = require("../src/agent/server.cjs");
const { root, fixture } = require("../test-support/managed-package-fixture.cjs");
const win = { skip: process.platform !== "win32" || process.arch !== "x64" };
function setup(t) {
  const directory = root(t), pkg = fixture(t), executable = path.join(directory, "synthetic.exe");
  fs.writeFileSync(executable, "FAKE - NEVER EXECUTE");
  const value = { schema: SCHEMA, enable_driver: true, executable, cwd: directory,
    config_cwd: directory, managed_package: pkg.dir };
  const file = path.join(directory, "agent-launch.json"); fs.writeFileSync(file, JSON.stringify(value));
  return { directory, file, value, executable, env: { LOCALAPPDATA: directory, TOKENGAME_AGENT_CODEX: "0" } };
}
function output() {
  const log = { stdout: "", stderr: "" };
  return { log, stdout: { write(v) { log.stdout += v; } }, stderr: { write(v) { log.stderr += v; } } };
}
function compileFixture(file, args) {
  fs.writeFileSync(args.find(arg => arg.startsWith("/out:")).slice(5), "compiled fixture - not executable");
  return { status: 0, signal: null, stdout: "", stderr: "" };
}

test("Claude准备命令生成独立v2实例，完整预检不启动宿主或修改认证", win, t => {
  const f = setup(t), directory = path.join(f.directory, "claude-prepared");
  const env = { ...f.env, ANTHROPIC_API_KEY: "synthetic-secret" }, before = { ...env };
  const result = prepareAgent({ host: "claude_code", executable: f.executable, cwd: f.directory, directory }, env, { compile: compileFixture });
  const value = JSON.parse(fs.readFileSync(result.file, "utf8"));
  assert.equal(value.schema, "tokengold.agent.launch.v2"); assert.equal(value.host, "claude_code");
  assert.equal(value.instance.port, 7811); assert.equal(value.instance.state_directory, path.join(directory, "state"));
  assert.equal(Object.hasOwn(value, "config_cwd"), false); assert.deepEqual(env, before);
  const out = output(); assert.equal(checkMain(["--json", "--config", result.file], { ...out, env }), 0);
  const checked = JSON.parse(out.log.stdout); assert.equal(checked.claude_started, false); assert.equal(checked.real_model_calls, 0);
  assert.equal(checked.status, "configuration_checks_passed"); assert.doesNotMatch(fs.readFileSync(result.file, "utf8"), /synthetic-secret|API_KEY/);
  for (const [name, change, failingCheck] of [
    ["wrapper", { executable: path.join(f.directory, "claude.ps1") }, "executable"],
    ["overlap", { instance: { ...value.instance, state_directory: value.managed_package } }, "factory"],
  ]) {
    const variant = path.join(f.directory, name + ".json");
    if (name === "wrapper") fs.writeFileSync(change.executable, "# synthetic wrapper");
    fs.writeFileSync(variant, JSON.stringify({ ...value, ...change }));
    const bad = output(); assert.equal(checkMain(["--json", "--config", variant], { ...bad, env }), 1);
    const report = JSON.parse(bad.log.stdout);
    assert.equal(report.checks.find(row => row.id === failingCheck).status, "fail");
    assert.equal(report.real_model_calls, 0);
  }
});
function cleanEnvironment(directory) {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("TOKENGAME_"))), LOCALAPPDATA: directory };
}
test("launch arguments are explicit, order-independent and reject ambiguity", () => {
  assert.deepEqual(parseLaunchArgs([]), { config: null, json: false });
  for (const args of [["--json", "--config", "file"], ["--config", "file", "--json"]]) assert.deepEqual(parseLaunchArgs(args, true), { config: "file", json: true });
  for (const args of [null, {}, ["--config"], ["--config", ""], ["--config", "--json"], ["--config", "a", "--config", "b"], ["--json", "--json"], ["--model", "anything"]]) assert.equal(parseLaunchArgs(args, true), null);
  assert.equal(parseLaunchArgs(["--json"]), null);
});
test("configuration is an exact path-only schema; no secrets, model or permission knobs", t => {
  const f = setup(t), valid = validateLaunchConfig(f.value); assert.equal(valid.cwd, f.directory);
  for (const extra of ["env", "model", "api_key", "sourcePolicy", "state_directory", "thread_id"]) assert.throws(() => validateLaunchConfig({ ...f.value, [extra]: "DO_NOT_LOG" }));
  for (const value of [null, [], { ...f.value, enable_driver: false }, { ...f.value, schema: "old" }]) assert.throws(() => validateLaunchConfig(value));
  for (const key of ["executable", "cwd", "config_cwd", "managed_package"]) {
    const missing = { ...f.value }; delete missing[key]; assert.throws(() => validateLaunchConfig(missing));
    for (const value of ["relative", "C:\\bad\npath", null, 1]) assert.throws(() => validateLaunchConfig({ ...f.value, [key]: value }));
  }
});
test("explicit file wins over stale launch variables without persisting or replacing authentication", t => {
  const f = setup(t), env = { ...f.env, TOKENGAME_CODEX_CWD: "old", TOKENGAME_CODEX_EXECUTABLE: "old", UNRELATED: "preserved", OPENAI_API_KEY: "synthetic-secret" };
  const before = { ...env }, bytes = fs.readFileSync(f.file), resolved = readLaunchEnvironment(f.file, env);
  assert.equal(resolved.TOKENGAME_AGENT_CODEX, "1"); assert.equal(resolved.TOKENGAME_CODEX_EXECUTABLE, f.executable);
  assert.equal(resolved.TOKENGAME_CODEX_CWD, f.directory); assert.equal(resolved.TOKENGAME_CODEX_CONFIG_CWD, f.directory);
  assert.equal(resolved.TOKENGAME_CODEX_MANAGED_PACKAGE, f.value.managed_package);
  assert.equal(resolved.OPENAI_API_KEY, "synthetic-secret"); assert.equal(resolved.UNRELATED, "preserved");
  assert.deepEqual(env, before); assert.deepEqual(fs.readFileSync(f.file), bytes);
  assert.deepEqual(launchEnvironment(f.value, env), resolved);
});
test("bad, missing, oversized, invalid-UTF8 and linked configuration is never ignored", t => {
  const f = setup(t);
  for (const body of ["{}", "not-json", " ".repeat(32769), Buffer.from([0xff]), ""]) {
    fs.writeFileSync(f.file, body); assert.throws(() => readLaunchEnvironment(f.file, f.env), /launch_config_invalid/);
  }
  for (const name of [f.directory, path.join(f.directory, "missing.json"), "relative.json"]) assert.throws(() => readLaunchEnvironment(name, f.env), /launch_config_invalid/);
  fs.writeFileSync(f.file, JSON.stringify(f.value));
  const parent = root(t), link = path.join(parent, "linked"); fs.symlinkSync(f.directory, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => readLaunchEnvironment(path.join(link, "agent-launch.json"), f.env), /launch_config_invalid/);
});
test("check CLI uses the selected file; missing or invalid file cannot fall back to ambient settings", win, t => {
  const f = setup(t), out = output();
  assert.equal(checkMain(["--config", f.file, "--json"], { ...out, env: f.env, cwd: f.directory }), 0);
  assert.equal(JSON.parse(out.log.stdout).status, "configuration_checks_passed");
  assert.ok(!out.log.stdout.includes(f.directory));
  fs.writeFileSync(f.file, JSON.stringify({ ...f.value, api_key: "DO_NOT_LOG" }));
  const bad = output(); assert.equal(checkMain(["--config", f.file], { ...bad, env: launchEnvironment(f.value, f.env) }), 1);
  assert.doesNotMatch(bad.log.stderr, /DO_NOT_LOG|tg-managed-package-/);
});
test("no argument never discovers a launch file in cwd", win, t => {
  const f = setup(t), out = output();
  assert.equal(checkMain(["--json"], { ...out, env: f.env, cwd: f.directory }), 1);
  assert.equal(JSON.parse(out.log.stdout).checks.find(row => row.id === "opt_in").code, "driver_disabled");
});
test("preparation parser rejects omitted, repeated, unknown and model arguments without reads", () => {
  const args = ["--executable", "a", "--cwd", "b", "--directory", "c"];
  assert.deepEqual(parsePrepareArgs(args), { executable: "a", cwd: "b", directory: "c" });
  for (const bad of [[], null, [...args, "--model", "secret"], [...args, "--directory", "d"], [...args, "__proto__", "e"], ["--executable"], ["--cwd", "--directory"]]) assert.equal(parsePrepareArgs(bad), null);
  const env = new Proxy({}, { get() { throw Error("must not read"); } });
  for (const args of [[], ["--help"]]) assert.equal(prepareMain(args, { ...output(), env }), 0);
  assert.equal(prepareMain(["--model", "DO_NOT_LOG"], { ...output(), env }), 2);
});
test("prepare builds once and publishes only path settings; later checks need no prior env setup", win, t => {
  const f = setup(t), directory = path.join(f.directory, "new setup ' quoted"), before = { ...f.env }; let compiled = 0;
  const result = prepareAgent({ executable: f.executable, cwd: f.directory, directory }, f.env,
    { compile(...args) { compiled++; return compileFixture(...args); } });
  assert.equal(compiled, 1); assert.equal(result.status, "configuration_prepared");
  assert.equal(result.codex_started, false); assert.equal(result.real_model_calls, 0);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(result.file, "utf8"))).sort(), ["schema", "enable_driver", "executable", "cwd", "config_cwd", "managed_package"].sort());
  assert.deepEqual(fs.readdirSync(directory).sort(), ["agent-launch.json", "host"]); assert.deepEqual(f.env, before);
  const out = output(); assert.equal(checkMain(["--json", "--config", result.file], { ...out, env: f.env }), 0);
  assert.equal(JSON.parse(out.log.stdout).codex_started, false);
});
test("invalid preconditions create nothing and existing setup is not replaced or recompiled", win, t => {
  const f = setup(t), directory = path.join(f.directory, "prepared"); let compiled = 0;
  const build = { compile(...args) { compiled++; return compileFixture(...args); } };
  const options = { executable: f.executable, cwd: f.directory, directory };
  const occupied = path.join(f.directory, "existing-empty"); fs.mkdirSync(occupied);
  assert.throws(() => prepareAgent({ ...options, directory: occupied }, f.env, build));
  assert.deepEqual(fs.readdirSync(occupied), []); assert.equal(compiled, 0);
  assert.throws(() => prepareAgent({ ...options, executable: "relative" }, f.env, build));
  assert.throws(() => prepareAgent({ ...options, config_cwd: path.join(f.directory, "missing") }, f.env, build));
  assert.equal(fs.existsSync(directory), false); assert.equal(compiled, 0);
  const result = prepareAgent(options, f.env, build), original = fs.readFileSync(result.file);
  assert.throws(() => prepareAgent(options, f.env, build)); assert.equal(compiled, 1);
  assert.deepEqual(fs.readFileSync(result.file), original);
});
test("compiler failure preserves partial output, returns failure and no successful configuration", win, t => {
  const f = setup(t), directory = path.join(f.directory, "failed"), out = output();
  const exit = prepareMain(["--executable", f.executable, "--cwd", f.directory, "--directory", directory],
    { ...out, env: f.env, dependencies: { compile() { return { status: 1, signal: null, stderr: "DO_NOT_LOG" }; } } });
  assert.equal(exit, 1); assert.equal(out.log.stdout, ""); assert.doesNotMatch(out.log.stderr, /DO_NOT_LOG|tg-managed-package-/);
  assert.equal(fs.existsSync(path.join(directory, "host", "managed-host.cs")), true);
  assert.equal(fs.existsSync(path.join(directory, "agent-launch.json")), false);
});
test("prepare cannot publish a package rejected by the full factory", win, t => {
  const f = setup(t), directory = path.join(f.directory, "TokenGold", "Agent", "v1", "managed-runs", "prepare");
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  assert.throws(() => prepareAgent({ executable: f.executable, cwd: f.directory, directory }, f.env, { compile: compileFixture }));
  assert.equal(fs.existsSync(path.join(directory, "agent-launch.json")), false);
});
test("actual CLI prepares using the fixed compiler then a fresh process reads it; no native host launched", win, t => {
  const f = setup(t), directory = path.join(f.directory, "actual"), env = cleanEnvironment(f.directory), repo = path.resolve(__dirname, "..");
  const prepare = cp.spawnSync(process.execPath, [path.join(repo, "src/prepare-agent.cjs"), "--executable", f.executable, "--cwd", f.directory,
    "--config-cwd", f.directory, "--directory", directory], { env, cwd: repo, encoding: "utf8", windowsHide: true, timeout: 15000 });
  assert.ifError(prepare.error); assert.equal(prepare.status, 0, prepare.stderr); assert.equal(prepare.stderr, "");
  const check = cp.spawnSync(process.execPath, [path.join(repo, "src/check-agent.cjs"), "--config", path.join(directory, "agent-launch.json"), "--json"],
    { env, cwd: f.directory, encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.ifError(check.error); assert.equal(check.status, 0, check.stderr);
  const result = JSON.parse(check.stdout); assert.equal(result.status, "configuration_checks_passed"); assert.equal(result.codex_started, false);
  assert.equal(fs.existsSync(path.join(f.directory, "TokenGold")), false);
});
test("Agent command rejects invalid file or arguments before creating any server", t => {
  const f = setup(t), env = cleanEnvironment(f.directory), file = path.resolve(__dirname, "../src/run-agent.cjs");
  for (const [args, status] of [[["--config", path.join(f.directory, "missing")], 1], [["--model", "DO_NOT_LOG"], 2], [["--help"], 0]]) {
    const result = cp.spawnSync(process.execPath, [file, ...args], { env, cwd: f.directory, encoding: "utf8", windowsHide: true, timeout: 5000 });
    assert.ifError(result.error); assert.equal(result.status, status); assert.doesNotMatch(result.stdout + result.stderr, /DO_NOT_LOG|tg-managed-package-/);
  }
  assert.equal(fs.existsSync(path.join(f.directory, "TokenGold")), false);
});
test("Agent start consumes selected configuration and retains normal explicit shutdown", win, async t => {
  const f = setup(t); let starts = 0, stops = 0, instance;
  const originalStart = LocalAgent.prototype.start, originalStop = LocalAgent.prototype.stop;
  const beforeEnv = { ...process.env }, beforeExit = process.exitCode;
  const beforeListeners = new Map(["SIGINT", "SIGTERM"].map(key => [key, process.listeners(key)]));
  t.after(() => {
    for (const [key, listeners] of beforeListeners) for (const fn of process.listeners(key)) if (!listeners.includes(fn)) process.removeListener(key, fn);
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(beforeEnv, key)) delete process.env[key];
    Object.assign(process.env, beforeEnv); process.exitCode = beforeExit;
  });
  Object.assign(process.env, { LOCALAPPDATA: f.directory, TOKENGAME_AGENT_CODEX: "0" });
  // Only the listener port is isolated. The actual Agent, state open, HTTP
  // discovery and shutdown run; no driver is created or connected.
  t.mock.method(LocalAgent.prototype, "start", async function () {
    starts++; instance = this; this.port = 0; assert.equal(typeof this.driverFactory, "function");
    return originalStart.call(this);
  });
  t.mock.method(LocalAgent.prototype, "stop", async function () { stops++; return originalStop.call(this); });
  try {
    await agentMain(["--config", f.file]); assert.equal(starts, 1);
    assert.equal(process.env.TOKENGAME_AGENT_CODEX, "0");
    const response = await fetch(`${instance.origin}/v1/discovery`, { headers: { origin: "http://127.0.0.1:7802" }, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200); const body = await response.json(); assert.equal(body.capabilities.driver, true);
    assert.equal(body.origin_state, "approval_required"); assert.equal(instance.active, null); assert.equal(instance.hostConnection, null);
    const stop = process.listeners("SIGINT").find(fn => !beforeListeners.get("SIGINT").includes(fn));
    await stop(); await stop(); assert.equal(stops, 1); assert.equal(instance.server.listening, false);
    assert.equal(fs.existsSync(path.join(f.directory, "TokenGold", "Agent", "v1", "managed-runs")), false);
  } finally { if (instance && !instance.closed) await originalStop.call(instance); }
});
