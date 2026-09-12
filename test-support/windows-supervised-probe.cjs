"use strict";
// Explicit synthetic verification only. No external path or host flag accepted.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { createCodexAppServerClient } = require("../src/host/codex-app-server-client.cjs");
const { createSupervisedTransport, createStrictAppServerSpawn } = require("./windows-supervised-transport.cjs");
const MODES = ["normal", "orphan", "fanout", "stubborn", "early", "quoted", "envelope"];
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
async function run() {
  if (process.platform !== "win32") throw Error("windows_required");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold supervised-"));
  const supervisor = path.join(directory, "supervisor.exe"), executable = path.join(directory, "independent fake.exe");
  const compiler = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
  const sources = ["windows-process-family-probe.cs", "windows-process-family-stdio.cs", "windows-app-server-fixture.cs", "windows-supervised-host.cs", "independent-jsonl-host.cs", "windows-app-server-probe.cjs", "windows-supervised-transport.cjs", "windows-supervised-probe.cjs", "../src/host/codex-app-server-client.cjs"].map(n => path.join(__dirname, n));
  const env = Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  const report = { observed_at: new Date().toISOString(), directory, node: process.version, sources: Object.fromEntries(sources.map(f => [f, digest(f)])), compiler_sha256: digest(compiler), compiles: [], cases: [], verified: false, model_calls: 0, codex_processes: 0, cost_usd: 0 };
  const began = performance.now();
  try {
    for (const build of [{ main: "WindowsSupervisedProgram", exe: supervisor, files: sources.slice(0, 4) }, { main: "IndependentJsonlHost", exe: executable, files: [sources[4]] }]) {
      const t = performance.now();
      const result = spawnSync(compiler, ["/nologo", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll", `/main:${build.main}`, `/out:${build.exe}`, ...build.files], { cwd: directory, env, shell: false, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 128 * 1024 });
      report.compiles.push({ main: build.main, exit: result.status, signal: result.signal, error: result.error?.code ?? null, stdout: result.stdout, stderr: result.stderr, wall_ms: performance.now() - t });
      if (result.status !== 0 || result.error) throw Error("compile_failed");
    }
    report.binary_sha256 = { supervisor: digest(supervisor), fake: digest(executable) };
    for (const mode of MODES) {
      const cwd = path.join(directory, mode); fs.mkdirSync(cwd);
      const args = mode === "quoted" ? ["", "two words", 'say "hello"', "trailing\\", 'back\\\"quote', "中文🂡"] : ["app-server", "--stdio"];
      const expanded = mode === "envelope";
      const transport = createSupervisedTransport({ supervisor, executable, cwd, proofDirectory: cwd,
        args: expanded ? [...args, "--strict-config"] : args, profile: expanded ? "isolation" : "synthetic", env: { ...env, TG_SYNTHETIC_MODE: mode } });
      const row = { mode, directory: cwd, verified: false }; report.cases.push(row);
      let client, timer;
      const started = performance.now();
      const closeClient = async () => { const t = performance.now(); row.close = await client.close(); row.client_close_ms = performance.now() - t; };
      try {
        if (mode === "quoted") {
          const child = transport.spawn(executable, args, { cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
          child.on("error", () => {});
          timer = setTimeout(() => child.kill("SIGKILL"), 12000);
          child.stdin.end();
          row.transport = await transport.active.done;
          row.verified = row.transport.acknowledged && JSON.stringify(JSON.parse(row.transport.stdout)) === JSON.stringify(args);
        } else {
          client = createCodexAppServerClient({ codexExecutable: executable, cwd, requestTimeoutMs: 5000, turnTimeoutMs: expanded ? 10000 : 5000, cleanupTimeoutMs: 2000 },
            { spawn: expanded ? createStrictAppServerSpawn(transport, executable) : transport.spawn });
          const beginning = client.start().then(() => ({ error: null }), error => ({ error: error.code ?? "unknown" }));
          timer = setTimeout(() => transport.active?.child.kill("SIGKILL"), expanded ? 24000 : 12000);
          if (mode === "early") {
            // Same synchronous turn as start(): no readiness / first reply wait.
            await closeClient(); row.start = await beginning;
            row.verified = row.start.error === "app_server_closed";
          } else {
            row.start = await beginning; if (row.start.error) throw Error(row.start.error);
            row.runtime = await client.startDedicatedThread(expanded ? { developerInstructions: "测".repeat(16384) } : {});
            let ackResolve; const ack = new Promise(resolve => { ackResolve = resolve; });
            let buffer = "";
            transport.active.child.stdout.on("data", chunk => { buffer += chunk.toString("utf8"); if (buffer.includes('"status":"inProgress"')) ackResolve(); });
            const prompt = `fixture-${randomUUID()}-测试`; row.synthetic_prompt = prompt;
            const settled = client.runStructuredTurn({ threadId: row.runtime.thread_id, prompt }).then(value => ({ value, error: null }), error => ({ value: null, error: error.code ?? "unknown" }));
            if (mode === "stubborn") {
              if (await Promise.race([ack.then(() => "ack"), settled.then(() => "settled")]) !== "ack") throw Error("turn_ack_missing");
              await closeClient();
            }
            row.turn = await settled;
            if (!row.close) await closeClient();
            row.verified = mode === "stubborn" ? row.turn.error === "app_server_closed"
              : row.turn.error === null && row.turn.value?.output?.kind === "public_speech" && row.turn.value.output.text === `${prompt}：准备好了🂡`;
          }
          row.transport = await transport.active.done;
          row.verified &&= row.close.cleanup_ok === true && row.client_close_ms < 2000 && row.transport.acknowledged;
          const r = row.transport.receipt;
          if (mode === "orphan") row.verified &&= r?.root_exit_code === 0 && r.members_at_cleanup.length > 0 && !r.members_at_cleanup.includes(r.root_pid);
          if (mode === "fanout") row.verified &&= r?.members_at_cleanup.length > 4;
          if (expanded) row.verified &&= r?.profile === "isolation" && r.stdio.input_bytes > 16384 && r.stdio.stdout_bytes > 16384 && performance.now() - started > 10000;
          if (mode === "stubborn" || mode === "early") row.verified &&= r?.stop_received === true && r.root_exit_code === 73 && transport.report.stop_sender?.close_confirmed === true;
        }
      } catch (error) { row.error = error.message; row.verified = false; }
      finally {
        if (client && !row.close) await closeClient();
        if (transport.active && !row.transport) row.transport = await transport.active.done;
        clearTimeout(timer); row.stop_sender = transport.report.stop_sender ?? null; row.wall_ms = performance.now() - started;
        fs.writeFileSync(path.join(cwd, "result.json"), JSON.stringify(row, null, 2), { flag: "wx" });
      }
      if (!row.verified) throw Error(`case_failed:${mode}`);
    }
    report.verified = sources.every(f => digest(f) === report.sources[f]);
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
