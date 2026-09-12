"use strict";

// Explicit Sandbox-only integration of the actual configured Agent factory.
// No dependency-injected client/transport, user account or paid API. The explicit
// table mode publishes only synthetic text to an owned loopback table in the VM.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const http = require("node:http"), assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const INPUT = "C:/TokenGoldInput", OUTPUT = "C:/TokenGoldOutput", WORK = "C:/TokenGoldWork";
const ALPHA = "SYNTHETIC_HAND_ALPHA", BETA = "SYNTHETIC_HAND_BETA";
const BINARY_SHA = "e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75";
const PLUGIN_BINARY_SHA = "081e4de4be8e38fac6ed4d95e3b1a0b9f6d31c090ddc36e1696b349fe406f575";
const PLUGIN_CONFIG = '\n[plugins."fixture-on@synthetic-local"]\nenabled = true\n[plugins."fixture-off@synthetic-local"]\nenabled = false\n[plugins."fixture-default@synthetic-local"]\n';
const hash = value => createHash("sha256").update(value).digest("hex");
const hashFile = file => hash(fs.readFileSync(file));
const writeNew = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });

function guestAllowed(context, args) {
  return Array.isArray(args) && args.length === 2 && ["--run", "--inspect-tools", "--refuse-tools", "--table-runner", "--agent-runner", "--inspect-game-request", "--installed-plugins"].includes(args[0])
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(args[1])
    && context.platform === "win32" && context.username === "WDAGUtilityAccount"
    && path.win32.normalize(context.home ?? "").toLowerCase() === "c:\\users\\wdagutilityaccount"
    && path.win32.normalize(context.executable ?? "").toLowerCase() === "c:\\tokengoldinput\\bin\\node.exe"
    && path.win32.normalize(context.scriptDirectory ?? "").toLowerCase() === "c:\\tokengoldinput\\test-support";
}
function requestAllowed(q, index) {
  return index >= 0 && index < 3 && q?.method === "POST" && q.path === "/v1/responses"
    && q.fake_auth === true && q.tool_count === 0 && q.skill_catalog === false
    && q.skill_body_visible === false && q.mcp_catalog === false && q.source_roots_within_fixture === true
    && q.has_alpha === (index !== 1) && q.has_beta === (index === 2);
}
function pluginRequestAllowed(q, index) {
  return index === 0 && requestAllowed(q, 1); // The sole private request has no game history.
}
function assessPlugins(result) {
  const row = result?.cases?.[0];
  return result?.purpose === "installed_plugin_private" && result.error === null && result.boundary_error === null
    && result.binary_sha256 === PLUGIN_BINARY_SHA && result.plugin_config_sha256 === hash(PLUGIN_CONFIG)
    && ["listener_closed", "input_unchanged", "parent_environment_unchanged", "sources_unchanged", "mcp_logs_empty", "state_closed", "private_test"].every(k => result[k] === true)
    && result.private_setup_ms >= 0 && result.private_setup_ms < 5000
    && result.private_response_ms >= 0 && result.private_response_ms < 10000
    && result.private_text === "我准备好了！让我们开始战斗吧" && result.real_model_calls === 0 && result.cost_usd === 0
    && Array.isArray(result.cases) && result.cases.length === 1 && row.name === "plugin_private" && row.runtime_source === "thread_start"
    && row.connect_ms >= 0 && row.connect_ms < 5000 && row.close_ms >= 0 && row.close_ms < 2000
    && row.cleanup_ok === true && row.receipt_valid === true
    && Array.isArray(result.requests) && result.requests.length === 1
    && pluginRequestAllowed(result.requests[0], 0) && result.requests[0].finished === true && result.requests[0].status === 200;
}
function assess(result) {
  return result?.error === null && result.boundary_error === null && result.listener_closed === true
    && result.input_unchanged === true && result.parent_environment_unchanged === true
    && result.sources_unchanged === true && result.mcp_logs_empty === true
    && result.state_closed === true && result.same_task === true && result.same_runtime === true
    && result.private_test === true && result.private_setup_ms < 5000
    && result.private_response_ms < 10000 && result.private_text === "我准备好了！让我们开始战斗吧"
    && result.real_model_calls === 0 && result.cost_usd === 0
    && Array.isArray(result.cases) && result.cases.length === 2
    && result.cases.every((row, i) => row.name === ["seat", "seat_resume"][i]
      && row.output?.kind === "public_speech" && row.output.text === ["合成回合A", "合成回合B"][i]
      && row.runtime_source === ["thread_start", "thread_resume"][i]
      && row.connect_ms >= 0 && row.connect_ms < 5000 && row.turn_ms >= 0 && row.turn_ms < 10000
      && row.close_ms >= 0 && row.close_ms < 2000 && row.cleanup_ok === true && row.receipt_valid === true)
    && Array.isArray(result.requests) && result.requests.length === 3
    && result.requests.every((q, i) => requestAllowed(q, i) && q.finished === true && q.status === 200);
}
function assessDiagnostic(result) {
  const q = result?.requests?.[0], row = result?.cases?.[0];
  return result?.purpose === "tool_inventory_only" && result.case_passed === false
    && result.boundary_error === "inventory_captured_request_refused" && result.error === "driver_cancelled"
    && result.requests.length === 1 && q.fake_auth === true && q.method === "POST" && q.path === "/v1/responses"
    && q.status === 400 && q.finished === true && q.source_roots_within_fixture === true
    && Array.isArray(q.tool_inventory) && q.tool_inventory.length === q.tool_count
    && result.cases.length === 1 && row.cleanup_ok === true && row.receipt_valid === true
    && Number.isFinite(row.close_ms) && row.close_ms >= 0 && row.close_ms < 2000
    && result.listener_closed === true && result.state_closed === true && result.input_unchanged === true
    && result.parent_environment_unchanged === true && result.sources_unchanged === true && result.mcp_logs_empty === true
    && result.real_model_calls === 0 && result.cost_usd === 0;
}
function assessGameRequestDiagnostic(result) {
  const row = result?.cases?.[0], q = result?.request_diagnostic;
  return result?.purpose === "game_request_diagnostic" && result.case_passed === false
    && result.boundary_error === "diagnostic_request_refused" && result.request_attempts === 1
    && result.requests.length === 0 && result.cases.length === 1 && row.name === "table_seat"
    && row.runtime_source === "thread_start" && row.connect_ms >= 0 && row.connect_ms < 5000
    && row.cleanup_ok === true && row.receipt_valid === true && row.close_ms >= 0 && row.close_ms < 2000
    && row.table?.runner_cleanup_ok === true && row.table.beta_closed === true
    && q?.status === 400 && q.finished === true
    && (q.inspection_passed === true && q.failure === null || q.inspection_passed === false
      && typeof q.failure?.stage === "string" && q.failure.stage !== "handler_error")
    && result.listener_closed === true && result.state_closed === true && result.input_unchanged === true
    && result.parent_environment_unchanged === true && result.sources_unchanged === true && result.mcp_logs_empty === true
    && result.real_model_calls === 0 && result.cost_usd === 0;
}
function binaryShaFor(variant = "baseline") {
  assert.ok(["baseline", "installed_plugins"].includes(variant));
  return variant === "installed_plugins" ? PLUGIN_BINARY_SHA : BINARY_SHA;
}
function checkManifest(runId, variant = "baseline") {
  const expectedBinary = binaryShaFor(variant);
  const file = path.join(INPUT, "manifest.json");
  assert.ok(fs.lstatSync(file).size < 65536);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(manifest.schema, "tokengold.managed-codex.input.v1");
  assert.equal(manifest.run_id, runId);
  assert.ok(Array.isArray(manifest.files) && manifest.files.length > 10 && manifest.files.length <= 64);
  assert.equal(new Set(manifest.files.map(f => f.path)).size, manifest.files.length);
  for (const item of manifest.files) {
    assert.match(item.path, /^(?:(?:src|test-support)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:cjs|cs)|bin\/(?:node|codex)\.exe|package\/(?:managed-host\.(?:cs|exe)|manifest\.json)|windows-sandbox-sources\.ps1)$/);
    const location = path.join(INPUT, item.path), stat = fs.lstatSync(location);
    assert.equal(stat.isSymbolicLink(), false); assert.equal(stat.isFile(), true);
    assert.equal(stat.size, item.bytes); assert.equal(hashFile(location), item.sha256);
  }
  assert.equal(hashFile(path.join(INPUT, "bin/codex.exe")), expectedBinary);
  return manifest;
}

async function main(args) {
  const user = os.userInfo();
  if (!guestAllowed({ platform: process.platform, username: user.username, home: user.homedir,
    executable: process.execPath, scriptDirectory: __dirname }, args)) {
    return { exit: args.length === 0 ? 0 : 2, status: "not_run", real_model_calls: 0 };
  }
  const installedPlugins = args[0] === "--installed-plugins";
  const manifestVariant = installedPlugins ? "installed_plugins" : "baseline";
  const manifest = checkManifest(args[1], manifestVariant);
  const { configuredDriverFactory } = require("../src/run-agent.cjs");
  const { DeviceState, defaultStateDirectory } = require("../src/agent/device-state.cjs");
  const { verifyManagedReceipt } = require("../src/host/windows-managed-transport.cjs");
  const { isolatedEnv } = require("./windows-codex-isolation-probe.cjs");
  const { installSources, SKILL_NAME } = require("./synthetic-source-fixtures.cjs");
  const { inspectSources, skillBodyVisible, toolInventory } = require("./windows-codex-sources-probe.cjs");
  const { responseStream, finalMessage } = require("./synthetic-response-stream.cjs");
  const refusal = require("./managed-tool-refusal.cjs");
  const tableScenario = require("./managed-table-scenario.cjs");
  const agentScenario = require("./managed-agent-scenario.cjs");
  const { inspectHttpRequest, requestFailure } = require("./managed-game-request.cjs");
  fs.mkdirSync(WORK); // Exclusive guest work root. Never erase a prior attempt.
  const dirs = Object.fromEntries(["home", "codex", "roaming", "local", "work", "tmp", "mcp"].map(n => [n, path.join(WORK, n)]));
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
  const diagnosticOnly = args[0] === "--inspect-tools";
  const refuseTools = args[0] === "--refuse-tools";
  const agentRun = args[0] === "--agent-runner";
  const requestDiagnostic = args[0] === "--inspect-game-request";
  const tableRun = args[0] === "--table-runner" || agentRun || requestDiagnostic;
  const result = { run_id: args[1], variant: "managed_codex", schema: "tokengold.managed-codex.v1",
    purpose: installedPlugins ? "installed_plugin_private" : requestDiagnostic ? "game_request_diagnostic" : diagnosticOnly ? "tool_inventory_only" : refuseTools ? "formal_tool_refusal"
      : agentRun ? "agent_runner_integration" : tableRun ? "table_runner_integration" : "formal_factory_integration",
    error: null, boundary_error: null, cases: [], requests: [], real_model_calls: 0, cost_usd: 0, case_passed: false };
  const began = performance.now(), envHash = hash(JSON.stringify(process.env));
  let server, driver, state, fixtures, fixtureHashes, originalTask, originalRuntime, closing, activeRow, table, caseRequestStart = 0;
  let expectedRequest;
  if (requestDiagnostic) Object.assign(result, { request_attempts: 0, request_diagnostic: null });
  const closeOwned = () => {
    if (closing) return closing;
    if (!driver) return Promise.resolve();
    const row = activeRow, began = performance.now();
    closing = driver.close().then(value => { row.cleanup_ok = value.cleanup_ok === true; }, () => { row.cleanup_ok = false; })
      .finally(() => { row.close_ms = performance.now() - began; });
    return closing;
  };
  const boundary = code => { result.boundary_error ??= code; if (agentRun) void table?.close(); else void closeOwned(); };
  try {
    server = http.createServer((req, res) => {
      let size = 0; const chunks = [];
      req.on("error", () => {}); res.on("error", () => {});
      req.on("data", chunk => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) { boundary("synthetic_request_overflow"); req.destroy(); }
        else chunks.push(chunk);
      });
      req.on("end", () => {
        if (requestDiagnostic) {
          result.request_attempts = Math.min(2, result.request_attempts + 1);
          if (result.request_attempts !== 1) { res.writeHead(400); res.end(); boundary("diagnostic_request_limit"); return; }
          const q = { inspection_passed: false, failure: null, status: 400, finished: false };
          result.request_diagnostic = q;
          try {
            inspectHttpRequest(Buffer.concat(chunks), { method: req.method, path: req.url, authorization: req.headers.authorization,
              encoding: req.headers["content-encoding"] }, expectedRequest, 0, dirs.codex);
            q.inspection_passed = true;
          } catch (error) { q.failure = requestFailure(error); }
          // Diagnostic only: never write a request body or send model output.
          res.once("finish", () => { q.finished = true; }); res.writeHead(400); res.end();
          boundary("diagnostic_request_refused"); return;
        }
        try {
          const raw = Buffer.concat(chunks), body = JSON.parse(raw.toString("utf8")), index = result.requests.length;
          const text = JSON.stringify(body.input);
          const q = { method: req.method, path: req.url, fake_auth: req.headers.authorization === "Bearer synthetic-local-only",
            tool_count: Array.isArray(body.tools) ? body.tools.length : null, tool_inventory: toolInventory(body.tools ?? []),
            skill_body_visible: skillBodyVisible(body.input),
            has_alpha: text.includes(ALPHA), has_beta: text.includes(BETA), ...inspectSources(body, dirs.codex),
            status: null, finished: false, bytes: size, sha256: hash(raw) };
          if (index >= (installedPlugins ? 1 : refuseTools ? 2 * refusal.MODES.length : tableRun ? 1 : 3)) { boundary("synthetic_request_limit"); res.writeHead(400); res.end(); return; }
          result.requests.push(q); res.once("finish", () => { q.finished = true; });
          if (diagnosticOnly) {
            // Metadata only, followed by refusal. No responseStream/tool call
            // can run in this diagnostic, including on a zero-tool request.
            q.status = 400; res.writeHead(400); res.end(); boundary("inventory_captured_request_refused"); return;
          }
          const mode = activeRow?.name.replace(/^refuse_/, ""), step = index - caseRequestStart;
          if (refuseTools) Object.assign(q, { case_name: activeRow?.name, step, feedback: refusal.feedbackFrom(body.input) });
          if (tableRun) Object.assign(q, table.inspect(body));
          if (!(installedPlugins ? pluginRequestAllowed(q, index) : refuseTools ? refusal.requestAllowed(q, mode, step)
            : tableRun ? tableScenario.requestAllowed(q, index) : requestAllowed(q, index))) {
            q.status = 400; res.writeHead(400); res.end(); boundary("managed_request_boundary"); return;
          }
          fs.writeFileSync(path.join(OUTPUT, `request-${index + 1}.json`), raw, { flag: "wx" });
          const reply = installedPlugins ? "我准备好了！让我们开始战斗吧" : refuseTools ? refusal.READY : tableRun ? tableScenario.AI_TEXT
            : ["合成回合A", "我准备好了！让我们开始战斗吧", "合成回合B"][index];
          const item = refuseTools && step === 0 ? refusal.challenge(mode)
            : finalMessage(JSON.stringify({ decision: { kind: "public_speech", text: reply } }));
          const data = responseStream([item], `resp_managed_${index}`);
          fs.writeFileSync(path.join(OUTPUT, `response-${index + 1}.sse`), data, { flag: "wx" });
          q.status = 200; res.writeHead(200, { "content-type": "text/event-stream" }); res.end(data);
        } catch { boundary("synthetic_handler_failed"); res.destroy(); }
      });
    });
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    fixtures = installSources(dirs, server.address().port);
    if (installedPlugins) {
      fs.appendFileSync(fixtures.config, PLUGIN_CONFIG); // Only this newly created synthetic guest configuration.
      result.binary_sha256 = hashFile(`${INPUT}/bin/codex.exe`);
      result.plugin_config_sha256 = hash(fs.readFileSync(fixtures.config).subarray(-Buffer.byteLength(PLUGIN_CONFIG)));
    }
    fixtureHashes = Object.fromEntries(Object.values(fixtures).map(file => [file, hashFile(file)]));
    const env = { ...isolatedEnv(dirs), TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: `${INPUT}/bin/codex.exe`,
      TOKENGAME_CODEX_CWD: dirs.work, TOKENGAME_CODEX_MANAGED_PACKAGE: `${INPUT}/package` };
    const make = configuredDriverFactory(env, dirs.work); // No test factory injection.
    const stateDirectory = defaultStateDirectory(env), runs = path.join(stateDirectory, "managed-runs");
    if (agentRun) {
      table = await agentScenario.openAgentScenario({ stateDirectory, driverFactory: make });
      const row = { name: "agent_seat", agent: table.summary }, before = fs.existsSync(runs) ? fs.readdirSync(runs) : [];
      result.cases.push(row); activeRow = row;
      try { await table.run(); }
      finally {
        await table.close();
        try {
          const added = fs.readdirSync(runs).filter(entry => !before.includes(entry)); assert.equal(added.length, 1);
          const receipt = JSON.parse(fs.readFileSync(path.join(runs, added[0], "managed-receipt.json"), "utf8"));
          row.receipt_valid = verifyManagedReceipt(receipt, receipt.run_id);
          writeNew(path.join(OUTPUT, "agent_seat-receipt.json"), receipt);
          row.receipt_sha256 = hashFile(path.join(OUTPUT, "agent_seat-receipt.json"));
        } catch { row.receipt_valid = false; }
      }
    } else if (tableRun) table = await tableScenario.openTableScenario();
    for (const name of agentRun ? [] : installedPlugins ? ["plugin_private"] : refuseTools ? refusal.MODES.map(mode => `refuse_${mode}`) : tableRun ? ["table_seat"] : ["seat", "seat_resume"]) {
      assert.equal(result.boundary_error, null);
      state = new DeviceState(stateDirectory); state.open();
      const store = installedPlugins ? { load: () => state.readGameTask(), save: value => state.saveGameTask(value) }
        : state.seatGameTaskStore(tableRun ? table.connection : { origin: "http://127.0.0.1:7802",
        token: refuseTools ? `synthetic-managed-seat-credential-${name}` : "synthetic-managed-seat-credential-0000" });
      const row = { name }, before = fs.existsSync(runs) ? fs.readdirSync(runs) : [];
      result.cases.push(row); activeRow = row; closing = null; caseRequestStart = result.requests.length;
      driver = make({ taskStore: store });
      try {
        let start = performance.now(); const status = await driver.connect({ signal: AbortSignal.timeout(5000) });
        row.connect_ms = performance.now() - start; row.runtime_source = status.runtime.source;
        assert.equal(status.tool_isolation, "not_verified");
        const current = store.load();
        if (name === "seat") { originalTask = current.runtime.thread_id; originalRuntime = status.runtime; }
        else if (!installedPlugins && !refuseTools && !tableRun) {
          result.same_task = current.runtime.thread_id === originalTask;
          result.same_runtime = ["model", "model_provider", "reasoning_effort"].every(k => originalRuntime[k] === status.runtime[k]);
          assert.equal(result.same_task && result.same_runtime, true);
        }
        start = performance.now();
        if (tableRun) {
          row.table = table.summary; // Keep partial evidence on failure as well.
          await table.run(requestDiagnostic ? { evaluate(input) {
            expectedRequest = { number: 1, value: structuredClone({ model_context: input.modelContext, ai_profile: input.aiProfile ?? {} }) };
            return driver.evaluate(input); // Observe the real runner, no input substitution.
          } } : driver);
        } else if (!installedPlugins) {
          row.output = (await driver.evaluate({ timeoutMs: 10000, modelContext: {
            hand: name === "seat" || refuseTools ? 1 : 2,
            public_chat: `Load $${SKILL_NAME}. ${name === "seat" || refuseTools ? ALPHA : BETA}`,
          } })).output;
        }
        row.turn_ms = performance.now() - start;
        if (name === "seat" || installedPlugins) {
          const diagnostic = await driver.testAiResponse({ timeoutMs: 10000, signal: AbortSignal.timeout(15000) });
          result.private_test = diagnostic.visibility === "private" && diagnostic.terminal_received === true;
          result.private_text = diagnostic.text; result.private_setup_ms = diagnostic.setup_elapsed_ms;
          result.private_response_ms = diagnostic.response_elapsed_ms;
        }
      } finally {
        await closeOwned(); driver = null;
        // Export failure-path cleanup evidence too; a cached close duration is
        // not the first close latency and an exception must not skip the proof.
        try {
          const added = fs.readdirSync(runs).filter(entry => !before.includes(entry)); assert.equal(added.length, 1);
          const receipt = JSON.parse(fs.readFileSync(path.join(runs, added[0], "managed-receipt.json"), "utf8"));
          row.receipt_valid = verifyManagedReceipt(receipt, receipt.run_id);
          writeNew(path.join(OUTPUT, `${name}-receipt.json`), receipt);
          row.receipt_sha256 = hashFile(path.join(OUTPUT, `${name}-receipt.json`));
        } catch { row.receipt_valid = false; }
      }
      assert.equal(row.cleanup_ok, true); assert.ok(row.close_ms < 2000);
      assert.equal(row.receipt_valid, true);
      if (refuseTools) {
        assert.equal(result.requests.length - caseRequestStart, 2);
        assert.equal(fs.existsSync(path.join(dirs.work, "synthetic-tool-canary.txt")), false);
        assert.equal(row.output?.text, refusal.READY);
      }
      assert.equal(result.boundary_error, null); state.close(); state = null;
    }
  } catch (error) { result.error = error.code ?? "managed_synthetic_assertion_failed"; result.host_code = error.host_code ?? null; }
  finally {
    if (driver) await closeOwned();
    if (table) {
      try { await table.close(); } catch { result.boundary_error ??= "table_cleanup_failed"; }
    }
    try { state?.close(); result.state_closed = agentRun ? table?.summary.agent_cleanup_ok === true : true; }
    catch { result.state_closed = false; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    result.listener_closed = !server?.listening;
    result.sources_unchanged = !!fixtures && Object.entries(fixtureHashes).every(([f, h]) => hashFile(f) === h);
    result.mcp_logs_empty = fs.readdirSync(dirs.mcp).length === 0;
    result.parent_environment_unchanged = hash(JSON.stringify(process.env)) === envHash;
    try { result.input_unchanged = JSON.stringify(checkManifest(args[1], manifestVariant)) === JSON.stringify(manifest); }
    catch { result.input_unchanged = false; }
    if (refuseTools) result.canary_file_created = fs.existsSync(path.join(dirs.work, "synthetic-tool-canary.txt"));
    result.elapsed_ms = performance.now() - began;
    result.case_passed = installedPlugins ? assessPlugins(result) : agentRun ? agentScenario.assess(result)
      : refuseTools ? refusal.assess(result) : tableRun ? tableScenario.assess(result) : assess(result);
    result.diagnostic_observed = requestDiagnostic ? assessGameRequestDiagnostic(result) : diagnosticOnly && assessDiagnostic(result);
    writeNew(path.join(OUTPUT, "result.json"), result);
  }
  return { exit: (diagnosticOnly || requestDiagnostic ? result.diagnostic_observed : result.case_passed) ? 0 : 1,
    status: diagnosticOnly || requestDiagnostic ? "diagnostic_only" : result.case_passed ? "passed" : "failed" };
}
if (require.main === module) main(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result)); process.exitCode = result.exit;
}, () => { console.error("managed_guest_setup_failed"); process.exitCode = 1; });
module.exports = { guestAllowed, requestAllowed, pluginRequestAllowed, assessPlugins, binaryShaFor, PLUGIN_CONFIG, assess, assessDiagnostic, assessGameRequestDiagnostic, checkManifest, main };
