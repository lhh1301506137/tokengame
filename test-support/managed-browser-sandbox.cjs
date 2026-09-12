"use strict";

// Guest-only full Web path. Actual configured factory; fixed loopback Responses.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), http = require("node:http");
const assert = require("node:assert/strict"), { createHash } = require("node:crypto");
const { guestAllowed } = require("./managed-codex-sandbox.cjs");
const { main: runBrowser, speech } = require("./manual-profile-browser-acceptance.cjs");
const { inspectRequest, inspectHttpRequest, requestFailure } = require("./managed-game-request.cjs");
const { responseStream, finalMessage } = require("./synthetic-response-stream.cjs");
const INPUT = "C:/TokenGoldInput", OUTPUT = "C:/TokenGoldOutput", WORK = "C:/TokenGoldWork";
const CODEX_SHA = "e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75";
const hash = data => createHash("sha256").update(data).digest("hex"), sha = file => hash(fs.readFileSync(file));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2), { flag: "wx" });
const PHASES = new Set(["guest_entered", "input_checked", "browser_failed", "result_written",
  ...["agent_start", "beta_start", "skill_client", "browser_launch", "player_page", "device_connect", "seat_bind", "speech_wait", "profile_save", "browser_cleanup", "driver_connect", "driver_evaluate", "driver_close"].flatMap(name => [`${name}:start`, `${name}:done`])]);
function phaseRecorder(emit, now = () => performance.now()) {
  const started = now(); let sequence = 0;
  return phase => {
    assert.ok(PHASES.has(phase)); assert.ok(sequence < 128);
    const elapsed_ms = now() - started; assert.ok(Number.isFinite(elapsed_ms) && elapsed_ms >= 0);
    emit({ sequence: ++sequence, phase, elapsed_ms });
  };
}
function allowedInput(file) {
  return typeof file === "string" && file.length < 240 && !file.split("/").some(s => !s || s === "." || s === "..")
    && !/[\\:\0]/.test(file) && /^(?:src\/[a-z0-9/-]+\.(?:cjs|cs)|test-support\/[a-z0-9-]+\.(?:cjs|mjs|js)|web\/table\/[a-z0-9.-]+|bin\/(?:node|codex)\.exe|package\/(?:managed-host\.(?:cs|exe)|manifest\.json)|runtime\/(?:playwright|playwright-core|browsers)\/[a-zA-Z0-9_@+.,/ -]+|windows-sandbox-sources\.ps1)$/.test(file);
}
function validateManifest(manifest, runId, inventory) {
  return manifest?.schema === "tokengold.managed-browser.input.v1" && manifest.run_id === runId
    && Array.isArray(manifest.files) && manifest.files.length > 60 && manifest.files.length <= 4096
    && manifest.files.every(f => typeof f?.path === "string")
    && new Set(manifest.files.map(f => f.path.toLowerCase())).size === manifest.files.length
    && manifest.files.every(f => allowedInput(f.path) && /^[a-f0-9]{64}$/.test(f.sha256)
      && Number.isSafeInteger(f.bytes) && f.bytes >= 0 && f.bytes <= 300 * 1024 * 1024)
    && manifest.files.reduce((sum, f) => sum + f.bytes, 0) <= 1024 * 1024 * 1024
    && manifest.files.find(f => f.path === "bin/codex.exe")?.sha256 === CODEX_SHA
    && Array.isArray(inventory) && inventory.length === manifest.files.length + 1
    && new Set(inventory).size === inventory.length && inventory.includes("manifest.json")
    && manifest.files.every(f => inventory.includes(f.path));
}
function verifyInput(runId) {
  const manifestFile = path.join(INPUT, "manifest.json");
  assert.ok(fs.lstatSync(manifestFile).size <= 2 * 1024 * 1024);
  const manifest = JSON.parse(fs.readFileSync(manifestFile)), files = [];
  function walk(directory, prefix = "") {
    assert.equal(fs.lstatSync(directory).isSymbolicLink(), false);
    for (const name of fs.readdirSync(directory)) {
      const full = path.join(directory, name), rel = prefix + name, stat = fs.lstatSync(full);
      assert.equal(stat.isSymbolicLink(), false);
      if (stat.isDirectory()) walk(full, rel + "/");
      else { assert.equal(stat.isFile(), true); files.push(rel); assert.ok(files.length <= 4097); }
    }
  }
  walk(INPUT); assert.equal(validateManifest(manifest, runId, files), true);
  for (const f of manifest.files) { assert.equal(fs.statSync(path.join(INPUT, f.path)).size, f.bytes); assert.equal(sha(path.join(INPUT, f.path)), f.sha256, f.path); }
  return manifest;
}
function createRequestHandler({ result, expected, codexHome, accepted, fail }) {
  const reject = (error, stage) => {
    result.request_failure ??= stage ? { ...requestFailure(null), stage } : requestFailure(error);
    fail("model_request_boundary");
  };
  return (req, res) => {
    result.request_attempts_capped ||= result.request_attempts >= 3;
    result.request_attempts = Math.min(3, result.request_attempts + 1);
    let size = 0; const chunks = [];
    req.on("error", () => reject(null, "request_body")); res.on("error", () => {});
    req.on("data", chunk => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) { reject(null, "body_size"); req.destroy(); } else chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        if (result.boundary_error !== null) { reject(null, "previous_rejection"); res.writeHead(400); res.end(); return; }
        const raw = Buffer.concat(chunks), index = result.requests.length;
        const row = inspectHttpRequest(raw, { method: req.method, path: req.url, authorization: req.headers.authorization,
          encoding: req.headers["content-encoding"] }, expected(), index, codexHome);
        accepted(row, raw, index, res);
      } catch (error) { reject(error); if (!res.headersSent) res.writeHead(400); res.end(); }
    });
  };
}
function assess(result) {
  const browser = result?.browser;
  return result?.error === null && result.boundary_error === null && result.listener_closed === true
    && result.request_failure === null && result.request_attempts === 2 && result.request_attempts_capped === false
    && result.input_unchanged === true && result.sources_unchanged === true && result.parent_environment_unchanged === true
    && result.mcp_logs_empty === true && result.actual_codex === 4 && result.real_model_calls === 0 && result.cost_usd === 0
    && browser?.result === "pass" && browser.checks.length === 29 && browser.failure === null && browser.cleanupErrors.length === 0
    && browser.boundary === "real_browser_with_caller_driver_identity_unverified"
    && browser.actual_codex === null && browser.real_model_calls === null && browser.cost_usd === null
    && browser.counts.connect === 4 && browser.counts.evaluate === 2 && browser.counts.public === 2 && browser.counts.close === 4
    && browser.counts.downloads === 0 && browser.counts.private_test === 0
    && result.requests.length === 2 && result.requests.every((r, i) => r.profile === i + 1 && r.input_matches_runner === true
      && r.own_cards_only === true && r.tool_count === 0 && r.source_checked === true && r.finished === true && r.status === 200)
    && result.closes.length === 4 && result.closes.every(r => r.cleanup_ok === true && r.elapsed_ms >= 0 && r.elapsed_ms < 2000)
    && result.receipts.length === 4 && result.receipts.every(r => r.valid === true);
}
async function main(args) {
  const user = os.userInfo();
  if (!Array.isArray(args) || args.length !== 2 || args[0] !== "--web-profile"
    || !guestAllowed({ platform: process.platform, username: user.username, home: user.homedir,
      executable: process.execPath, scriptDirectory: __dirname }, ["--run", args[1]])) return { exit: 2, status: "guest_context_refused" };
  // Flush fixed phase names before expensive work. Never serialize user data,
  // request bodies, paths or exception messages into progress evidence.
  const progress = phaseRecorder(row => write(path.join(OUTPUT, `phase-${String(row.sequence).padStart(3, "0")}.json`), row));
  progress("guest_entered");
  const manifest = verifyInput(args[1]); // Before any fixture, server or process.
  progress("input_checked");
  const { configuredDriverFactory } = require("../src/run-agent.cjs");
  const { defaultStateDirectory } = require("../src/agent/device-state.cjs");
  const { verifyManagedReceipt } = require("../src/host/windows-managed-transport.cjs");
  const { isolatedEnv } = require("./windows-codex-isolation-probe.cjs");
  const { installSources } = require("./synthetic-source-fixtures.cjs");
  fs.mkdirSync(WORK);
  const dirs = Object.fromEntries(["home", "codex", "roaming", "local", "work", "tmp", "mcp"].map(n => [n, path.join(WORK, n)]));
  for (const directory of Object.values(dirs)) fs.mkdirSync(directory);
  const result = { run_id: args[1], variant: "managed_codex", purpose: "browser_profile_integration", error: null,
    boundary_error: null, request_failure: null, request_attempts: 0, request_attempts_capped: false,
    requests: [], closes: [], receipts: [], actual_codex: null, real_model_calls: 0, cost_usd: 0, case_passed: false };
  let server, agent, expected, fixtures, fixtureHashes, stateDirectory;
  const envHash = hash(JSON.stringify(process.env)), started = performance.now();
  const fail = code => { result.boundary_error ??= code; void agent?.stop().catch(() => {}); };
  try {
    server = http.createServer(createRequestHandler({ result, expected: () => expected, codexHome: dirs.codex, fail,
      accepted(row, raw, index, res) {
          Object.assign(row, { status: 200, finished: false, sha256: hash(raw) });
          expected = null; result.requests.push(row);
          fs.writeFileSync(path.join(OUTPUT, `request-${index + 1}.json`), raw, { flag: "wx" });
          const data = responseStream([finalMessage(JSON.stringify({ decision: { kind: "public_speech", text: speech(index + 1) } }))], `resp_web_${index}`);
          fs.writeFileSync(path.join(OUTPUT, `response-${index + 1}.sse`), data, { flag: "wx" });
          res.once("finish", () => { row.finished = true; }); res.writeHead(200, { "content-type": "text/event-stream" }); res.end(data);
      },
    }));
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    fixtures = installSources(dirs, server.address().port); fixtureHashes = Object.values(fixtures).map(file => ({ file, sha256: sha(file) }));
    const env = { ...isolatedEnv(dirs), TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: `${INPUT}/bin/codex.exe`,
      TOKENGAME_CODEX_CWD: dirs.work, TOKENGAME_CODEX_MANAGED_PACKAGE: `${INPUT}/package` };
    stateDirectory = defaultStateDirectory(env);
    result.browser = await runBrowser(`${OUTPUT}/browser`, `${INPUT}/test-support/web-game-playwright-client.js`, {
      driverFactory: configuredDriverFactory(env, dirs.work), stateDirectory, onProgress: progress,
      onAgent: value => { agent = value; },
      onEvaluate: (value, number) => { assert.ok(expected == null, "one in-flight game input"); expected = { value, number }; },
      onClose: (value, elapsed_ms) => { result.closes.push({ cleanup_ok: value?.cleanup_ok === true, elapsed_ms }); },
    });
  } catch (error) { result.error = error.code ?? "managed_browser_failed"; }
  finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    result.listener_closed = !server?.listening;
    try {
      const runs = path.join(stateDirectory, "managed-runs");
      for (const directory of fs.readdirSync(runs)) {
        const file = path.join(runs, directory, "managed-receipt.json"), receipt = JSON.parse(fs.readFileSync(file));
        result.receipts.push({ run_id: receipt.run_id, valid: verifyManagedReceipt(receipt, receipt.run_id), sha256: sha(file) });
        write(path.join(OUTPUT, `receipt-${result.receipts.length}.json`), receipt);
      }
      result.actual_codex = result.receipts.length;
    } catch { result.boundary_error ??= "managed_receipt_missing"; }
    result.sources_unchanged = !!fixtureHashes && fixtureHashes.every(f => sha(f.file) === f.sha256);
    result.mcp_logs_empty = fs.readdirSync(dirs.mcp).length === 0;
    result.parent_environment_unchanged = hash(JSON.stringify(process.env)) === envHash;
    try { result.input_unchanged = JSON.stringify(verifyInput(args[1])) === JSON.stringify(manifest); } catch { result.input_unchanged = false; }
    result.elapsed_ms = performance.now() - started; result.case_passed = assess(result);
    write(path.join(OUTPUT, "result.json"), result);
    progress("result_written");
  }
  return { exit: result.case_passed ? 0 : 1, status: result.case_passed ? "passed" : "failed" };
}
if (require.main === module) main(process.argv.slice(2)).then(r => { console.log(JSON.stringify(r)); process.exitCode = r.exit; },
  () => { console.error("managed_browser_guest_setup_failed"); process.exitCode = 1; });
module.exports = { allowedInput, validateManifest, inspectRequest, assess, main, phaseRecorder, createRequestHandler };
