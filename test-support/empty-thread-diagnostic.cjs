"use strict";
// Diagnostic-only passive observation. Production transport and host bytes stay unchanged.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), http = require("node:http");
const cp = require("node:child_process"), assert = require("node:assert/strict"), { createHash } = require("node:crypto");
const { guestAllowed, checkManifest } = require("./managed-codex-sandbox.cjs");
const sha = value => createHash("sha256").update(value).digest("hex");
const fileSha = f => sha(fs.readFileSync(f));

function rpcObserver() {
  const requests = new Map(), methods = [], errors = [], threads = [];
  const metadata = { user_agent: "unknown", history_mode: "unknown" };
  let incoming = Buffer.alloc(0), outgoing = Buffer.alloc(0), invalid = false, frames = 0;
  function request(data) {
    const q = JSON.parse(data.toString("utf8"));
    if (typeof q.method !== "string") throw new Error("method missing");
    if (methods.length >= 128) throw new Error("observation limit");
    methods.push(q.method);
    if (Number.isSafeInteger(q.id)) requests.set(q.id, { method: q.method, threadId: q.params?.threadId });
  }
  function response(data) {
    const q = JSON.parse(data.toString("utf8")), request = requests.get(q.id);
    if (!request) return;
    requests.delete(q.id);
    if (q.error) {
      const message = typeof q.error.message === "string" ? q.error.message : "";
      errors.push({ method: request.method, rpc_code: Number.isSafeInteger(q.error.code) ? q.error.code : null,
        category: request.method === "thread/resume" && typeof request.threadId === "string"
          && message === `no rollout found for thread id ${request.threadId}` ? "rollout_not_found" : "other_rpc_error",
        message_sha256: sha(message), message_bytes: Buffer.byteLength(message) });
    }
    if (!q.error && request.method === "initialize" && typeof q.result?.userAgent === "string"
      && q.result.userAgent.length > 0 && q.result.userAgent.length <= 512 && !/[\0\r\n]/.test(q.result.userAgent)) {
      metadata.user_agent = q.result.userAgent;
    }
    if (request.method === "thread/start" && q.result?.thread) {
      const t = q.result.thread;
      threads.push({ id: t.id, path: t.path }); // Only synthetic data, kept in memory for exact path validation.
      if (["legacy", "paginated"].includes(t.historyMode)) metadata.history_mode = t.historyMode;
    }
  }
  const guard = fn => chunk => {
    if (invalid) return;
    try { fn(Buffer.from(chunk)); } catch { invalid = true; }
  };
  const write = guard(chunk => {
    outgoing = Buffer.concat([outgoing, chunk]);
    if (outgoing.length > 2 * 1024 * 1024) throw new Error("frame overflow");
    while (outgoing.length >= 5) {
      const n = outgoing.readUInt32LE(1), kind = outgoing[0];
      if (n > 1024 * 1024 || ![1, 2, 3, 4].includes(kind)) throw new Error("bad frame");
      if (outgoing.length < n + 5) break;
      if (++frames > 1024) throw new Error("frame count");
      if (kind === 2) request(outgoing.subarray(5, 5 + n));
      else if (n !== 0) throw new Error("bad control");
      outgoing = outgoing.subarray(n + 5);
    }
  });
  const data = guard(chunk => {
    incoming = Buffer.concat([incoming, chunk]);
    if (incoming.length > 1024 * 1024) throw new Error("line overflow");
    let end;
    while ((end = incoming.indexOf(10)) !== -1) {
      if (end) response(incoming.subarray(0, end));
      incoming = incoming.subarray(end + 1);
    }
  });
  return { write, data, metadata: () => ({ ...metadata }), thread: () => threads.length === 1 ? { ...threads[0] } : null,
    snapshot: () => ({ invalid, complete: !invalid && incoming.length === 0 && outgoing.length === 0 && requests.size === 0,
      methods: [...methods], errors: errors.map(r => ({ ...r })) }) };
}

function observeSpawn(spawn, observations) {
  return (...args) => {
    const child = spawn(...args), observer = rpcObserver();
    observations.push(observer);
    const write = child.stdin.write;
    child.stdin.write = function (...values) { observer.write(values[0]); return Reflect.apply(write, this, values); };
    child.stdout.on("data", observer.data);
    return child;
  };
}

function rolloutState(thread, root) {
  if (!thread || typeof thread.id !== "string" || typeof thread.path !== "string") return "unknown";
  const rel = path.relative(root, thread.path);
  if (!rel || path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`)) return "outside_fixture_rejected";
  try { const s = fs.lstatSync(thread.path); return s.isFile() && !s.isSymbolicLink() ? "present" : "unexpected_type"; }
  catch (e) { return e.code === "ENOENT" ? "absent" : "unknown"; }
}

function assess(r) {
  return r?.purpose === "empty_thread_diagnostic" && r.case_passed === false && r.error === null
    && r.requests === 0 && r.actual_codex === 2 && r.real_model_calls === 0 && r.cost_usd === 0
    && ["input_unchanged", "sources_unchanged", "parent_environment_unchanged", "mcp_logs_empty", "listener_closed", "state_closed", "task_unchanged"].every(k => r[k] === true)
    && Array.isArray(r.cases) && r.cases.length === 2 && r.cases[0].connected === true
    && r.cases.every(c => c.cleanup_ok === true && c.receipt_valid === true && c.rpc.complete === true)
    && r.cases[0].rpc.methods.filter(x => x === "thread/start").length === 1
    && r.cases[1].rpc.methods.filter(x => x === "thread/resume").length === 1
    && r.cases.every((c, i) => c.rpc.methods.filter(x => x === "thread/start").length === (i === 0 ? 1 : 0)
      && !c.rpc.methods.some(x => ["turn/start", "thread/fork", "thread/inject_items"].includes(x)))
    && (r.cases[1].connected === true || (r.cases[1].host_code === "app_server_request_rejected"
      && r.cases[1].rpc.errors.length === 1 && r.cases[1].rpc.errors[0].method === "thread/resume"));
}

function assessMaterialized(r) {
  const methods = [
    ["initialize", "initialized", "config/read", "skills/list", "config/read", "thread/start", "thread/name/set"],
    ["initialize", "initialized", "config/read", "skills/list", "config/read", "thread/resume"],
  ];
  return r?.purpose === "empty_thread_materialization"
    && assess({ ...r, purpose: "empty_thread_diagnostic", case_passed: false })
    && r.cases[0].rollout_after_close === "present"
    && r.cases[0].host_metadata?.history_mode === "legacy"
    && r.cases.every((c, i) => c.connected === true && c.rpc.errors.length === 0
      && JSON.stringify(c.rpc.methods) === JSON.stringify(methods[i]));
}

function assessIdentity(r) {
  const c = r?.cases?.[0];
  return r?.purpose === "empty_thread_host_identity" && r.case_passed === false && r.error === null
    && r.requests === 0 && r.actual_codex === 1 && r.real_model_calls === 0 && r.cost_usd === 0
    && ["input_unchanged", "sources_unchanged", "parent_environment_unchanged", "mcp_logs_empty", "listener_closed", "state_closed"].every(k => r[k] === true)
    && Array.isArray(r.cases) && r.cases.length === 1 && c.connected === true
    && c.cleanup_ok === true && c.receipt_valid === true && c.rpc?.complete === true
    && c.rpc.errors.length === 0
    && typeof c.host_metadata?.user_agent === "string" && c.host_metadata.user_agent !== "unknown"
    && ["legacy", "paginated", "unknown"].includes(c.host_metadata.history_mode)
    && JSON.stringify(c.rpc.methods) === JSON.stringify(["initialize", "initialized", "config/read", "skills/list", "config/read", "thread/start", "thread/name/set"]);
}

async function main(args) {
  const u = os.userInfo(), ctx = { platform: process.platform, username: u.username, home: u.homedir, executable: process.execPath, scriptDirectory: __dirname };
  if (args.length !== 2 || !["--empty-resume", "--materialized-resume", "--inspect-empty-host"].includes(args[0]) || !guestAllowed(ctx, ["--run", args[1]])) return { exit: args.length ? 2 : 0, status: "not_run" };
  const materialized = args[0] === "--materialized-resume";
  const identity = args[0] === "--inspect-empty-host";
  const manifest = checkManifest(args[1]), base = "C:/TokenGoldWork", output = "C:/TokenGoldOutput";
  const write = (name, value) => fs.writeFileSync(`${output}/${name}`, JSON.stringify(value, null, 2), { flag: "wx" });
  const { configuredDriverFactory } = require("../src/run-agent.cjs");
  const { createManagedClientFactory } = require("../src/host/managed-codex-client.cjs");
  const { DeviceState, defaultStateDirectory } = require("../src/agent/device-state.cjs");
  const { verifyManagedReceipt } = require("../src/host/windows-managed-transport.cjs");
  const { isolatedEnv } = require("./windows-codex-isolation-probe.cjs");
  const { installSources } = require("./synthetic-source-fixtures.cjs");
  fs.mkdirSync(base);
  const dirs = Object.fromEntries(["home", "codex", "roaming", "local", "work", "tmp", "mcp"].map(k => [k, `${base}/${k}`]));
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
  const envBefore = sha(JSON.stringify(process.env)), r = { run_id: args[1], variant: "managed_codex", purpose: identity ? "empty_thread_host_identity" : materialized ? "empty_thread_materialization" : "empty_thread_diagnostic", case_passed: false, error: null,
    requests: 0, actual_codex: 0, real_model_calls: 0, cost_usd: 0, cases: [], observation_injection: "passive_real_spawn" };
  let server, state, fixtures, hashes, driver, saved;
  const observers = [];
  try {
    server = http.createServer((req, res) => { r.requests++; res.writeHead(400); res.end(); });
    await new Promise((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", yes); });
    fixtures = installSources(dirs, server.address().port); hashes = Object.values(fixtures).map(f => [f, fileSha(f)]);
    const env = { ...isolatedEnv(dirs), TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: "C:/TokenGoldInput/bin/codex.exe", TOKENGAME_CODEX_CWD: dirs.work, TOKENGAME_CODEX_MANAGED_PACKAGE: "C:/TokenGoldInput/package" };
    const stateDir = defaultStateDirectory(env), runs = path.join(stateDir, "managed-runs");
    const clientFactory = createManagedClientFactory({ packageDirectory: env.TOKENGAME_CODEX_MANAGED_PACKAGE, runRoot: runs, env }, { spawn: observeSpawn(cp.spawn, observers) });
    const make = configuredDriverFactory(env, dirs.work, { clientFactory });
    state = new DeviceState(stateDir); state.open();
    const store = { load: () => state.readGameTask(), save: v => state.saveGameTask(v) };
    for (const name of (identity ? ["create_without_turn"] : ["create_without_turn", "resume_without_turn"])) {
      const before = fs.existsSync(runs) ? fs.readdirSync(runs) : [], c = { name, connected: false };
      r.cases.push(c); driver = make({ taskStore: store });
      try { await driver.connect({ signal: AbortSignal.timeout(10000) }); c.connected = true; }
      catch (e) { c.code = e.code ?? "unknown"; c.host_code = e.host_code ?? null; }
      finally {
        const started = performance.now(); c.cleanup_ok = (await driver.close()).cleanup_ok === true; c.wrapper_close_ms = performance.now() - started; driver = null;
        const added = fs.existsSync(runs) ? fs.readdirSync(runs).filter(s => !before.includes(s)) : [];
        c.receipt_valid = false;
        if (added.length === 1) {
          try {
            const receipt = JSON.parse(fs.readFileSync(path.join(runs, added[0], "managed-receipt.json")));
            c.receipt_valid = verifyManagedReceipt(receipt, receipt.run_id); write(`receipt-${r.cases.length}.json`, receipt);
          } catch { c.receipt_export_failed = true; }
        }
        const observer = observers.at(-1); c.rpc = observer?.snapshot() ?? { complete: false, methods: [], errors: [] };
        if (identity || materialized) c.host_metadata = observer?.metadata() ?? { user_agent: "unknown", history_mode: "unknown" };
        if (name === "create_without_turn") { saved = JSON.stringify(store.load()); c.rollout_after_close = rolloutState(observer?.thread(), dirs.codex); }
        else r.task_unchanged = JSON.stringify(store.load()) === saved;
        r.actual_codex = observers.length; write(`case-${r.cases.length}.json`, c);
      }
      assert.equal(c.cleanup_ok && c.receipt_valid && c.rpc.complete, true);
      if (name === "create_without_turn") assert.equal(c.connected, true);
      assert.equal(r.requests, 0);
    }
  } catch (e) { r.error = e.code ?? "empty_thread_diagnostic_failed"; }
  finally {
    if (driver) { try { await driver.close(); } catch { r.error ??= "cleanup_failed"; } }
    try { state?.close(); r.state_closed = true; } catch { r.state_closed = false; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    r.listener_closed = !server?.listening;
    r.sources_unchanged = !!hashes && hashes.every(([f, h]) => fileSha(f) === h);
    r.parent_environment_unchanged = sha(JSON.stringify(process.env)) === envBefore;
    r.mcp_logs_empty = fs.readdirSync(dirs.mcp).length === 0;
    r.spawn_attempts = observers.length;
    r.actual_codex = r.cases.filter(c => c.receipt_valid === true).length === observers.length ? observers.length : "unknown";
    try { r.input_unchanged = JSON.stringify(checkManifest(args[1])) === JSON.stringify(manifest); } catch { r.input_unchanged = false; }
    r.diagnostic_observed = !materialized && assess(r);
    r.case_passed = materialized && assessMaterialized(r);
    if (identity) r.identity_observed = assessIdentity(r);
    write("result.json", r);
  }
  return { exit: (r.diagnostic_observed || r.case_passed || r.identity_observed) ? 0 : 1, status: materialized ? "materialization_check" : "diagnostic_only" };
}
if (require.main === module) main(process.argv.slice(2)).then(r => { console.log(JSON.stringify(r)); process.exitCode = r.exit; }, () => { console.error("empty_thread_setup_failed"); process.exitCode = 1; });
module.exports = { rpcObserver, observeSpawn, rolloutState, assess, assessMaterialized, assessIdentity, main };
