"use strict";
// Explicit local fake executable only. Never discovers or launches real Claude.
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict"), cp = require("node:child_process"), crypto = require("node:crypto");
const { buildManagedHost, readManagedHostPackage } = require("../src/host/managed-host-package.cjs");
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { launchEnvironment, MULTI_HOST_SCHEMA } = require("../src/agent/launch-config.cjs");
const { openTableScenario } = require("./managed-table-scenario.cjs");
async function run(outputDirectory) {
  if (process.platform !== "win32" || process.arch !== "x64") throw Error("windows_x64_required");
  const directory = path.resolve(outputDirectory), allowed = path.resolve(__dirname, "../artifacts");
  const relative = path.relative(allowed, directory);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Error("artifact_directory_required");
  fs.mkdirSync(directory, { recursive: false });
  const result = { node: process.version, passed: false, cases: [], real_claude_calls: 0, real_model_calls: 0, cost_usd: 0 };
  const began = performance.now();
  try {
    const packageDirectory = path.join(directory, "host"); buildManagedHost({ directory: packageDirectory });
    const executable = path.join(directory, "synthetic claude.exe"), source = path.join(__dirname, "claude-code-native-fixture.cs");
    const compile = cp.spawnSync("C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe", ["/nologo", "/warnaserror+", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", `/out:${executable}`, source],
      { windowsHide: true, shell: false, timeout: 10000, encoding: "utf8" });
    assert.equal(compile.status, 0, compile.stdout + compile.stderr);
    result.fixture_sha256 = crypto.createHash("sha256").update(fs.readFileSync(executable)).digest("hex");
    result.package = readManagedHostPackage(packageDirectory);
    for (const name of ["private", "table", "managed_end", "wrong_session", "nonzero", "hang", "oversize_result", "flood"]) {
      const cwd = path.join(directory, name); fs.mkdirSync(cwd);
      const config = { schema: MULTI_HOST_SCHEMA, host: "claude_code", enable_driver: true, executable, cwd,
        managed_package: packageDirectory, instance: { port: 7811, state_directory: path.join(cwd, "state") } };
      const env = launchEnvironment(config, Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]])));
      env.TG_CLAUDE_FIXTURE = name === "private" ? "normal" : name === "table" ? "stream_heavy" : name;
      const row = { name, passed: false }; result.cases.push(row);
      const driver = configuredDriverFactory(env, cwd)({}); const start = performance.now();
      try {
        await driver.connect();
        if (name === "private") {
          const output = await driver.testAiResponse(); assert.equal(output.visibility, "private");
          assert.equal(output.runtime.host, "claude_code"); row.terminal_received = output.terminal_received;
        } else if (name === "table") {
          const scenario = await openTableScenario();
          try {
            row.table = await scenario.run({ async evaluate(input) {
              const output = await driver.evaluate(input);
              const prompt = fs.readFileSync(path.join(cwd, "synthetic-input.txt"), "utf8");
              scenario.inspect({ input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }] });
              return output;
            } });
            assert.equal(scenario.summary.model_inputs_checked, 1);
            row.table = { ...scenario.summary };
          } finally { await scenario.close(); }
        } else if (name === "managed_end") {
          const reply = await driver.evaluate({ modelContext: { hand: "synthetic" } });
          assert.deepEqual(reply.output, { kind: "public_speech", text: "合成回复：筹码还没动，气势已经拉满。" });
        } else {
          const code = { wrong_session: "driver_response_invalid", nonzero: "driver_host_failed", hang: "driver_response_timeout",
            oversize_result: "driver_response_invalid", flood: "driver_response_invalid" }[name];
          await assert.rejects(driver.evaluate({ modelContext: { hand: "synthetic" }, timeoutMs: name === "hang" ? 2000 : 5000 }), { code });
          row.rejected_code = code;
        }
        row.passed = true;
      } finally {
        row.close = await driver.close(); assert.equal(row.close.cleanup_ok, true); row.wall_ms = performance.now() - start;
        const root = path.join(config.instance.state_directory, "claude-runs");
        row.receipts = fs.readdirSync(root).map(file => JSON.parse(fs.readFileSync(path.join(root, file, "managed-receipt.json"), "utf8")));
        assert.equal(row.receipts.length, 1);
        for (const proof of row.receipts) { assert.equal(proof.passed, true); assert.deepEqual(proof.final_pids, []);
          assert.equal(proof.stdio.stdout_eof, true); assert.equal(proof.stdio.stderr_eof, true);
          if (name === "table") assert.ok(proof.stdio.stdout_bytes > 512 * 1024,
            "the valid terminal must survive more than 512 KiB of preceding stream output");
          if (name === "managed_end") { assert.equal(proof.reason, "input_end"); assert.equal(proof.root_exit_code, 73); } }
      }
    }
    result.passed = result.cases.length === 8 && result.cases.every(c => c.passed);
  } catch (error) { result.error = { code: error.code ?? null, message: error.message }; throw error; }
  finally { result.wall_ms = performance.now() - began; fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" }); }
  return result;
}
if (require.main === module) {
  if (process.argv.length === 4 && process.argv[2] === "--run") run(process.argv[3]).then(r => console.log(JSON.stringify(r))).catch(e => { console.error(e.message); process.exitCode = 1; });
  else process.stdout.write("显式 --run <项目artifacts内全新目录> 才运行本地假进程验证；默认零启动。\n");
}
module.exports = { run };
