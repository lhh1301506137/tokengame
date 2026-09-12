"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), cp = require("node:child_process");
const { inspectAgentSetup, main } = require("../src/check-agent.cjs");
const { root, fixture, sha } = require("../test-support/managed-package-fixture.cjs");
const win = { skip: process.platform !== "win32" || process.arch !== "x64" };
const rows = result => Object.fromEntries(result.checks.map(row => [row.id, row]));
function setup(t) {
  const directory = root(t), pkg = fixture(t), executable = path.join(directory, "synthetic.exe");
  fs.writeFileSync(executable, "FAKE FILE - NEVER EXECUTE");
  const env = { TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: executable,
    TOKENGAME_CODEX_CWD: directory, TOKENGAME_CODEX_MANAGED_PACKAGE: pkg.dir, LOCALAPPDATA: directory };
  return { directory, pkg, executable, env };
}
function invoke(args, env, extra = {}) {
  let stdout = "", stderr = "";
  const exit = main(args, { env, ...extra, stdout: { write(value) { stdout += value; } }, stderr: { write(value) { stderr += value; } } });
  return { exit, stdout, stderr };
}
test("disabled setup is read-only and does not inspect other environment values or files", t => {
  t.mock.method(fs, "lstatSync", () => { throw Error("must not inspect files"); });
  const env = { TOKENGAME_AGENT_CODEX: undefined, get TOKENGAME_CODEX_EXECUTABLE() { throw Error("must not read"); } };
  const result = inspectAgentSetup(env);
  assert.equal(result.status, "not_ready"); assert.equal(rows(result).opt_in.code, "driver_disabled");
  assert.equal(result.checks.filter(row => row.status === "skipped").length, 5);
  assert.equal(result.codex_started, false); assert.equal(result.real_model_calls, 0);
});
test("unsupported Node or host cannot pass or reach filesystem preparation", t => {
  t.mock.method(fs, "lstatSync", () => { throw Error("must not inspect files"); });
  for (const runtime of [{ nodeVersion: "20.19.0" }, { nodeVersion: "not-a-version" }, { platform: "linux" }, { arch: "arm64" }]) {
    const result = inspectAgentSetup({ TOKENGAME_AGENT_CODEX: "1" }, process.cwd(), runtime);
    assert.equal(result.status, "not_ready"); assert.equal(rows(result).executable.status, "skipped");
    assert.ok(result.checks.some(row => ["node_unsupported", "host_unsupported"].includes(row.code)));
  }
});
test("valid preparation checks the real factory without executing, writing or reading private state", win, t => {
  const f = setup(t), envBefore = structuredClone(f.env);
  const packageBefore = fs.readdirSync(f.pkg.dir).map(name => [name, sha(fs.readFileSync(path.join(f.pkg.dir, name)))]);
  try {
    for (const method of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync"]) t.mock.method(cp, method, () => { throw Error("no process may start"); });
    // A mistakenly invoked driver factory/client would create per-run state or
    // attempt to execute the fixture. Construction alone does neither.
    for (const method of ["mkdirSync", "writeFileSync", "unlinkSync", "renameSync"]) t.mock.method(fs, method, () => { throw Error("no writes"); });
    const result = inspectAgentSetup(f.env, f.directory);
    assert.equal(result.status, "configuration_checks_passed"); assert.equal(result.checks.length, 8);
    assert.ok(result.checks.every(row => row.status === "pass" && typeof row.message === "string"));
    assert.equal(result.read_only, true); assert.equal(result.codex_started, false);
    assert.deepEqual(f.env, envBefore); assert.deepEqual(fs.readdirSync(f.directory), ["synthetic.exe"]);
    assert.deepEqual(fs.readdirSync(f.pkg.dir).map(name => [name, sha(fs.readFileSync(path.join(f.pkg.dir, name)))]), packageBefore);
  } finally {
    // Restore before fixture after-hooks, even when an assertion fails.
    t.mock.restoreAll();
  }
});
test("missing setup reports every actionable field without falling back to PATH or creating directories", win, t => {
  const f = setup(t); delete f.env.TOKENGAME_CODEX_EXECUTABLE; delete f.env.TOKENGAME_CODEX_MANAGED_PACKAGE;
  f.env.TOKENGAME_CODEX_CWD = path.join(f.directory, "missing"); f.env.TOKENGAME_CODEX_CONFIG_CWD = "relative";
  const result = inspectAgentSetup(f.env), item = rows(result);
  assert.equal(result.status, "not_ready"); assert.equal(item.executable.code, "executable_missing");
  assert.equal(item.package.code, "package_missing"); assert.equal(item.cwd.code, "cwd_invalid"); assert.equal(item.config_cwd.code, "config_cwd_invalid");
  assert.equal(item.factory.status, "skipped"); assert.equal(fs.existsSync(f.env.TOKENGAME_CODEX_CWD), false);
});
test("path defaults follow the Agent and a separate existing configuration root is supported", win, t => {
  const f = setup(t); delete f.env.TOKENGAME_CODEX_CWD;
  assert.equal(inspectAgentSetup(f.env, f.directory).status, "configuration_checks_passed");
  f.env.TOKENGAME_CODEX_CONFIG_CWD = root(t);
  assert.equal(inspectAgentSetup(f.env, f.directory).status, "configuration_checks_passed");
  f.env.TOKENGAME_CODEX_CONFIG_CWD = path.join(f.directory, "absent");
  assert.equal(rows(inspectAgentSetup(f.env, f.directory)).config_cwd.code, "config_cwd_invalid");
});
test("missing, empty, directory and linked executable paths are rejected before any execution", win, t => {
  const f = setup(t), empty = path.join(f.directory, "empty.exe"); fs.writeFileSync(empty, "");
  const target = root(t), link = path.join(f.directory, "linked"); fs.symlinkSync(target, link, "junction");
  fs.writeFileSync(path.join(target, "test.exe"), "fake");
  for (const executable of ["relative.exe", "\\root-relative.exe", f.directory, empty, path.join(f.directory, "missing.exe"), path.join(link, "test.exe")]) {
    const result = inspectAgentSetup({ ...f.env, TOKENGAME_CODEX_EXECUTABLE: executable });
    assert.equal(rows(result).executable.code, "executable_invalid"); assert.equal(result.status, "not_ready");
  }
});
test("changed package bytes are rejected using the existing package verifier", win, t => {
  const f = setup(t); fs.appendFileSync(path.join(f.pkg.dir, "managed-host.exe"), "changed");
  const result = inspectAgentSetup(f.env);
  assert.equal(rows(result).package.code, "package_invalid"); assert.equal(result.status, "not_ready");
  assert.equal(rows(result).factory.status, "skipped");
});
test("factory rejects run-directory overlap instead of a green file-existence-only result", win, t => {
  const f = setup(t), { defaultStateDirectory } = require("../src/agent/device-state.cjs");
  const location = path.join(defaultStateDirectory(f.env), "managed-runs");
  fs.mkdirSync(location, { recursive: true });
  for (const name of fs.readdirSync(f.pkg.dir)) fs.copyFileSync(path.join(f.pkg.dir, name), path.join(location, name));
  f.env.TOKENGAME_CODEX_MANAGED_PACKAGE = location;
  const result = inspectAgentSetup(f.env); assert.equal(rows(result).package.status, "pass");
  assert.equal(rows(result).factory.code, "factory_invalid"); assert.equal(result.status, "not_ready");
});
test("CLI help and invalid arguments perform no inspection and return stable exit codes", () => {
  const env = new Proxy({}, { get() { throw Error("DO_NOT_READ"); } });
  assert.equal(invoke(["--help"], env).exit, 0);
  for (const args of [null, {}, "--json", ["--start"], ["--json", "--start"]]) {
    const result = invoke(args, env); assert.equal(result.exit, 2); assert.doesNotMatch(result.stdout + result.stderr, /DO_NOT_READ|--start/);
  }
});
test("human and JSON outputs do not contain environment values, private paths or original errors", win, t => {
  const f = setup(t); f.env.TOKENGAME_CODEX_EXECUTABLE = path.join(f.directory, "DO_NOT_LOG_SECRET.exe"); f.env.OPENAI_API_KEY = "DO_NOT_LOG_KEY";
  for (const args of [[], ["--json"]]) {
    const result = invoke(args, f.env); assert.equal(result.exit, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /DO_NOT_LOG|tg-managed-package-|synthetic\.exe/);
    assert.ok(!result.stdout.includes(f.pkg.dir));
    if (args.length) assert.equal(JSON.parse(result.stdout).status, "not_ready");
  }
  const unexpected = invoke([], new Proxy({}, { get() { throw Error("DO_NOT_LOG_EXCEPTION"); } }));
  assert.equal(unexpected.exit, 1); assert.doesNotMatch(unexpected.stderr, /DO_NOT_LOG/);
});
test("actual CLI default reports disabled and exits without starting an Agent or creating state", t => {
  const directory = root(t), env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("TOKENGAME_")));
  env.LOCALAPPDATA = directory;
  const result = cp.spawnSync(process.execPath, [path.resolve(__dirname, "../src/check-agent.cjs"), "--json"], { env, cwd: directory,
    encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.ifError(result.error); assert.equal(result.status, 1); assert.equal(result.stderr, "");
  const value = JSON.parse(result.stdout); assert.equal(value.status, "not_ready"); assert.equal(rows(value).opt_in.code, "driver_disabled");
  assert.deepEqual(fs.readdirSync(directory), []);
});
