"use strict";
// Explicit local synthetic run. No external executable or account options.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createCodexAppServerClient } = require("../src/host/codex-app-server-client.cjs");
const { createManagedTransport } = require("../src/host/windows-managed-transport.cjs");
const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
async function run() {
  if (process.platform !== "win32") throw Error("windows_required");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-managed-host-"));
  const supervisor = path.join(directory, "managed host.exe"), executable = path.join(directory, "fake host.exe");
  const compiler = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
  const native = path.join(__dirname, "../src/host/windows-managed-host.cs"), fixture = path.join(__dirname, "managed-jsonl-fixture.cs");
  const sources = [native, fixture, __filename, path.join(__dirname, "../src/host/windows-managed-transport.cjs"), path.join(__dirname, "../src/host/codex-app-server-client.cjs")];
  const env = Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  const report = { observed_at: new Date().toISOString(), directory, node: process.version, sources: Object.fromEntries(sources.map(f => [f, hash(f)])),
    compiles: [], cases: [], verified: false, model_calls: 0, codex_processes: 0, sandbox_starts: 0, cost_usd: 0 };
  const began = performance.now();
  try {
    for (const [source, output] of [[native, supervisor], [fixture, executable]]) {
      const result = spawnSync(compiler, ["/nologo", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", `/out:${output}`, source],
        { cwd: directory, env, shell: false, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 128 * 1024 });
      report.compiles.push({ source, exit: result.status, signal: result.signal, error: result.error?.code ?? null, stdout: result.stdout, stderr: result.stderr });
      if (result.status !== 0 || result.error) throw Error("compile_failed");
    }
    report.binaries = { supervisor: hash(supervisor), fixture: hash(executable) };
    for (const mode of ["continuous", "stubborn", "orphan", "owner_eof", "early", "invalid_control", "lease", "flood"]) {
      const cwd = path.join(directory, mode); fs.mkdirSync(cwd);
      let raw;
      const transport = createManagedTransport({ supervisor, executable, cwd, proofDirectory: cwd, args: ["app-server", "--stdio"], env: { ...env, TG_MANAGED_FIXTURE: mode } },
        { spawn: (...args) => { raw = spawn(...args); return raw; }, ...(mode === "lease" ? { setInterval: () => ({ unref() {} }), clearInterval: () => {} } : {}) });
      const row = { mode, verified: false, directory: cwd }; report.cases.push(row);
      const started = performance.now(); let client, timeout, ackListener, sleepTimer;
      const closeClient = async () => { const t = performance.now(); row.close = await client.close(); row.client_close_ms = performance.now() - t; };
      try {
        const expired = new Promise((resolve, reject) => { timeout = setTimeout(() => { transport.active?.child.kill("SIGKILL"); reject(Error("synthetic_case_timeout")); }, mode === "continuous" ? 30000 : 18000); });
        const scenario = (async () => {
          if (mode === "flood") {
            transport.spawn(executable, ["app-server", "--stdio"], { cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
          } else {
            client = createCodexAppServerClient({ codexExecutable: executable, cwd, requestTimeoutMs: 5000, turnTimeoutMs: 5000, cleanupTimeoutMs: 2000 }, { spawn: transport.spawn });
            if (mode === "early") {
              const beginning = client.start().then(() => null, error => error.code);
              await closeClient(); row.start_error = await beginning;
            } else await client.start();
            if (mode === "lease") { /* intentionally no further renewal */ }
            else if (mode === "early") { /* already closed before initialize ACK */ }
            else if (mode === "invalid_control") raw.stdin.end(Buffer.from([5, 0, 0, 0, 0]));
            else if (mode === "owner_eof") raw.stdin.end();
            else {
              row.runtime = await client.startDedicatedThread(); row.turns = [];
              const turn = () => client.runStructuredTurn({ threadId: row.runtime.thread_id, prompt: "synthetic-only" });
              if (mode === "stubborn") {
                let confirmAck; const ack = new Promise(resolve => { confirmAck = resolve; }); let buffer = "";
                ackListener = chunk => { buffer += chunk.toString(); if (buffer.includes('"status":"inProgress"')) confirmAck(); };
                transport.active.child.stdout.on("data", ackListener);
                const pending = turn().then(value => ({ value }), error => ({ error: error.code }));
                if (await Promise.race([ack.then(() => true), pending.then(() => false)]) !== true) throw Error("turn_ack_missing");
                await closeClient(); row.turns.push(await pending);
              } else {
                row.turns.push(await turn());
                if (mode === "continuous") {
                  // The real elapsed interval is the assertion target: no activity
                  // beyond transport lease renewal for longer than the old lifetime.
                  await new Promise(resolve => { sleepTimer = setTimeout(resolve, 21500); });
                  row.turns.push(await turn()); row.turns.push(await turn());
                }
                await closeClient();
              }
            }
          }
          row.transport = await transport.active.done;
          const name = path.join(cwd, "managed-receipt.json");
          if (fs.existsSync(name)) row.receipt = JSON.parse(fs.readFileSync(name, "utf8"));
          if (client && !row.close) await closeClient();
          const r = row.receipt;
          if (mode === "lease" || mode === "flood" || mode === "invalid_control") {
            row.verified = !row.transport.acknowledged && r?.passed === false && r.group_empty_confirmed === true && r.root_exit_confirmed === true
              && r.reason === (mode === "lease" ? "lease_expired" : "io_error");
          } else {
            row.verified = row.transport.acknowledged && row.close.cleanup_ok === true && row.client_close_ms < 2000;
            if (mode === "continuous") row.verified &&= performance.now() - started > 20000 && r.heartbeats >= 10
              && row.turns.length === 3 && row.turns.every((value, i) => value.output?.text === `合成回合${i + 1}`);
            if (mode === "stubborn") row.verified &&= r.reason === "stop" && row.turns[0].error === "app_server_closed";
            if (mode === "orphan") row.verified &&= r.root_exit_code === 0 && r.members_at_cleanup.length > 0 && !r.members_at_cleanup.includes(r.root_pid);
            if (mode === "owner_eof") row.verified &&= r.reason === "owner_eof";
            if (mode === "early") row.verified &&= r.reason === "stop" && row.start_error === "app_server_closed";
          }
        })();
        await Promise.race([scenario, expired]);
      } catch (error) { row.error = error.message; row.verified = false; }
      finally {
        clearTimeout(timeout); clearTimeout(sleepTimer);
        if (ackListener) transport.active?.child.stdout.removeListener("data", ackListener);
        if (client && !row.close) await closeClient();
        if (transport.active && !row.transport) {
          transport.active.child.kill("SIGKILL");
          row.transport = await Promise.race([transport.active.done, new Promise(resolve => { const t = setTimeout(() => resolve({ acknowledged: false, timed_out: true }), 2000); t.unref(); })]);
        }
        row.wall_ms = performance.now() - started;
        fs.writeFileSync(path.join(cwd, "result.json"), JSON.stringify(row, null, 2), { flag: "wx" });
      }
      if (!row.verified) throw Error(`case_failed:${mode}`);
    }
    report.verified = sources.every(f => hash(f) === report.sources[f]);
  } catch (error) { report.error = error.message; }
  finally {
    report.wall_ms = performance.now() - began;
    fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    console.log(JSON.stringify(report));
  }
  return report;
}
if (require.main === module) {
  if (process.argv.length === 3 && process.argv[2] === "--run") run().then(r => { process.exitCode = r.verified ? 0 : 1; }, e => { console.error(e.message); process.exitCode = 1; });
  else { console.log(JSON.stringify({ status: "not_run", model_calls: 0, codex_processes: 0 })); process.exitCode = process.argv.length === 2 ? 0 : 2; }
}
module.exports = { run };
