"use strict";
// Explicit, disposable native integration. No arbitrary executables or accounts.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const assert = require("node:assert/strict"), { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { buildManagedHost } = require("../src/host/managed-host-package.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { DeviceState, defaultStateDirectory } = require("../src/agent/device-state.cjs");
const { verifyManagedReceipt } = require("../src/host/windows-managed-transport.cjs");
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function run() {
  if (process.platform !== "win32" || process.arch !== "x64") throw Error("windows_x64_required");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-managed-agent-"));
  const compiler = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
  const fixture = path.join(__dirname, "managed-jsonl-fixture.cs"), executable = path.join(directory, "fake host.exe");
  const workspace = path.join(directory, "game task"), packageDirectory = path.join(directory, "package");
  fs.mkdirSync(workspace);
  const environment = Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  Object.assign(environment, { LOCALAPPDATA: path.join(directory, "private"), TG_MANAGED_FIXTURE: "agent",
    TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: executable, TOKENGAME_CODEX_CWD: workspace,
    TOKENGAME_CODEX_MANAGED_PACKAGE: packageDirectory });
  const sources = [__filename, fixture, ...["run-agent.cjs", "agent/device-state.cjs", "host/managed-host-package.cjs", "host/managed-codex-client.cjs",
    "host/windows-managed-host.cs", "host/windows-managed-transport.cjs", "host/codex-game-driver.cjs", "host/codex-app-server-client.cjs",
    "host/game-ai-contract.cjs"].map(f => path.join(__dirname, "../src", f))];
  const report = { observed_at: new Date().toISOString(), directory, node: process.version,
    sources: Object.fromEntries(sources.map(f => [f, hash(f)])), cases: [], verified: false,
    codex_processes: 0, sandbox_starts: 0, model_calls: 0, cost_usd: 0 };
  const began = performance.now(); let state, current, expired = false;
  const deadline = setTimeout(() => { expired = true; if (current) void current.close(); }, 30000);
  try {
    report.package = buildManagedHost({ directory: packageDirectory });
    const compiled = spawnSync(compiler, ["/nologo", "/warnaserror+", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", `/out:${executable}`, fixture],
      { cwd: directory, env: environment, windowsHide: true, shell: false, timeout: 10000, maxBuffer: 128 * 1024, encoding: "utf8" });
    report.fixture_compile = { exit: compiled.status, signal: compiled.signal, error: compiled.error?.code ?? null, stdout: compiled.stdout, stderr: compiled.stderr };
    assert.equal(compiled.status, 0); assert.equal(compiled.signal, null); assert.equal(compiled.error, undefined);
    assert.equal(compiled.stdout.trim(), ""); assert.equal(compiled.stderr.trim(), ""); report.fixture_sha256 = hash(executable);
    // The formal factory is used without dependency injection or transport bypass.
    const make = configuredDriverFactory(environment, workspace), stateDirectory = defaultStateDirectory(environment);
    const runs = path.join(stateDirectory, "managed-runs");
    state = new DeviceState(stateDirectory); state.open(); let originalSeat;
    for (const name of ["device", "seat", "seat_resume"]) {
      assert.equal(expired, false);
      if (name === "seat_resume") { state.close(); state = new DeviceState(stateDirectory); state.open(); }
      const store = name === "device" ? { load: () => state.readGameTask(), save: value => state.saveGameTask(value) }
        : state.seatGameTaskStore({ origin: "http://127.0.0.1:7802", token: "synthetic-local-seat-credential-0000" });
      const before = fs.existsSync(runs) ? fs.readdirSync(runs) : [];
      const row = { name, passed: false }; report.cases.push(row); current = make({ taskStore: store });
      try {
        await current.connect(); row.task_state = store.load().state;
        if (name === "seat") originalSeat = store.load().runtime.thread_id;
        if (name === "seat_resume") { row.original_task_resumed = store.load().runtime.thread_id === originalSeat; assert.equal(row.original_task_resumed, true); }
        const turn = await current.evaluate({ modelContext: { hand: 1, table_status: "synthetic" } });
        assert.equal(turn.output.kind, "public_speech"); assert.equal(turn.output.text, "合成回合1"); row.structured_turn = true;
        // Check diagnostics on a resumed process too: no fresh-task ID aliasing.
        const diagnostic = await current.testAiResponse();
        assert.equal(diagnostic.visibility, "private"); assert.equal(diagnostic.terminal_received, true); assert.equal(diagnostic.text, "合成回合2");
        row.private_diagnostic = true;
      } finally {
        const closing = performance.now(); row.close = await current.close(); row.close_ms = performance.now() - closing; current = null;
      }
      assert.equal(row.close.cleanup_ok, true); assert.ok(row.close_ms < 2000);
      const added = fs.readdirSync(runs).filter(entry => !before.includes(entry)); assert.equal(added.length, 1);
      row.receipt_file = path.join(runs, added[0], "managed-receipt.json");
      const receipt = JSON.parse(fs.readFileSync(row.receipt_file, "utf8"));
      assert.equal(verifyManagedReceipt(receipt, receipt.run_id), true); row.receipt_sha256 = hash(row.receipt_file);
      row.group_empty = receipt.group_empty_confirmed; row.output_eof = receipt.stdio.stdout_eof && receipt.stdio.stderr_eof;
      row.passed = true;
    }
    assert.equal(expired, false); assert.equal(new Set(report.cases.map(row => row.receipt_file)).size, 3);
    assert.ok(sources.every(f => hash(f) === report.sources[f])); report.verified = true;
  } catch (error) { report.error = error.code ?? "synthetic_assertion_failed"; report.detail = error.message; }
  finally {
    clearTimeout(deadline);
    if (current) { report.final_cleanup = await current.close(); report.verified = false; }
    if (state) { try { state.close(); report.state_closed = true; } catch { report.state_closed = false; report.verified = false; } }
    report.wall_ms = performance.now() - began;
    fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify(report, null, 2), { flag: "wx", mode: 0o600 });
  }
  process.stdout.write(JSON.stringify({ directory, verified: report.verified, wall_ms: report.wall_ms, error: report.error ?? null }) + "\n");
  if (!report.verified) process.exitCode = 1;
}
if (require.main === module) {
  if (process.argv.length === 3 && process.argv[2] === "--run") void run().catch(() => { process.stderr.write("synthetic_setup_failed\n"); process.exitCode = 1; });
  else { process.stdout.write("用法：node test-support/managed-agent-probe.cjs --run（仅自编译假宿主，不运行Codex）\n"); if (process.argv.length !== 2) process.exitCode = 2; }
}
