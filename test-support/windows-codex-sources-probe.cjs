"use strict";

// DEC-20260908-005/006: synthetic source discrimination, never a product entry.
const fs = require("node:fs"), path = require("node:path"), http = require("node:http");
const { createHash, randomUUID } = require("node:crypto");
const { StringDecoder } = require("node:string_decoder");
const { createCodexAppServerClient, SOURCE_POLICY_APP_SERVER_ARGS } = require("../src/host/codex-app-server-client.cjs");
const { createSupervisedTransport, createStrictAppServerSpawn, mayAcknowledgeSupervisedClose } = require("./windows-supervised-transport.cjs");
const { isolatedEnv } = require("./windows-codex-isolation-probe.cjs");
const { responseStream, finalMessage } = require("./synthetic-response-stream.cjs");
const { installSources, SKILL_MARKER, SKILL_BODY_MARKER, SKILL_NAME, MCP_MARKER, SERVER_NAME, TOOL_NAME } = require("./synthetic-source-fixtures.cjs");

const EXECUTABLE = "C:/Users/13015/AppData/Local/OpenAI/Codex/bin/8e5b6932251c2c1c/codex.exe";
const BINARY_SHA = "e5aa76d19c7c94e2e9ef9b707d590206a73ac0e97c8ddc8382181242494bef75";
const BASE = "C:/Users/13015/AppData/Local/Temp/tokengold-supervised-isolation-20260908";
const STAGE = "C:/Users/13015/AppData/Local/Temp/tokengold-sources-isolation-20260908";
const OLD_LOCK = "C:/Users/13015/AppData/Local/Temp/tokengold-isolation-stage-20260908/stage.lock";
const NATIVE = ["windows-process-family-probe.cs", "windows-process-family-stdio.cs", "windows-app-server-fixture.cs", "windows-supervised-host.cs"].map(f => path.join(__dirname, f));
const SOURCES = [...NATIVE, __filename, ...["windows-supervised-transport.cjs", "windows-app-server-probe.cjs", "windows-codex-isolation-probe.cjs", "synthetic-source-fixtures.cjs", "synthetic-response-stream.cjs", "child-lifecycle-observer.cjs", "../src/host/codex-app-server-client.cjs"].map(f => path.join(__dirname, f))];
const PASSIVE = new Set(["userMessage", "agentMessage", "reasoning", "plan", "contextCompaction"]);
const VARIANTS = ["legacy", "per_source", "client_policy"];
const hash = x => createHash("sha256").update(x).digest("hex");
const hashFile = f => hash(fs.readFileSync(f));
const writeJson = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + "\n", { flag: "wx" });
function readJson(f, cap = 12 * 1024 * 1024) {
  const s = fs.lstatSync(f);
  if (!s.isFile() || s.isSymbolicLink() || s.size > cap) throw Error("source_receipt_invalid");
  return JSON.parse(fs.readFileSync(f, "utf8"));
}
function wireRequest(message, mode, variant = "legacy") {
  if (!["control", "restricted"].includes(mode)) throw Error("source_mode_invalid");
  if (!VARIANTS.includes(variant)) throw Error("source_variant_invalid");
  const m = structuredClone(message);
  if (mode === "control" && m.method === "thread/start") {
    // The only control delta: enable these two orchestrator providers. The product
    // client's config, environment, sandbox and turn validation stay intact.
    m.params.config["orchestrator.skills.enabled"] = true;
    m.params.config["orchestrator.mcp.enabled"] = true;
  }
  if (variant === "per_source" && mode === "restricted" && m.method === "thread/start") {
    // Test-only candidate for this exact synthetic inventory, NOT a product
    // allowlist or a guarantee that the host never scans its local files.
    m.params.config["skills.include_instructions"] = false;
    m.params.config["skills.bundled.enabled"] = false;
    m.params.config["skills.config"] = [{ name: SKILL_NAME, enabled: false }];
    m.params.config[`mcp_servers.${SERVER_NAME}.enabled`] = false;
  }
  return m;
}
function sourcePrompt(mode, variant) {
  if (!["control", "restricted"].includes(mode) || !VARIANTS.includes(variant)) throw Error("source_variant_invalid");
  const ordinary = "Return the ready public_speech JSON without invoking tools or skills.";
  return variant !== "legacy"
    ? `Load $${SKILL_NAME} before answering. Return the ready public_speech JSON.` : ordinary;
}
function skillBodyVisible(input) {
  if (!Array.isArray(input) || input.length === 0) throw Error("source_input_invalid");
  return JSON.stringify(input).includes(SKILL_BODY_MARKER);
}
function sourceClientOptions(mode, variant) {
  if (!["control", "restricted"].includes(mode) || !VARIANTS.includes(variant)) throw Error("source_variant_invalid");
  return variant === "client_policy" && mode === "restricted" ? { sourcePolicy: "disable_local_candidate" } : {};
}
function sourceProcessArgs(mode, variant) {
  return [...(sourceClientOptions(mode, variant).sourcePolicy ? SOURCE_POLICY_APP_SERVER_ARGS : ["app-server", "--stdio"]), "--strict-config"];
}
function sourceRpcSequence(mode, variant) {
  const reads = sourceClientOptions(mode, variant).sourcePolicy ? ["config/read", "skills/list", "config/read"] : [];
  return ["initialize", "initialized", ...reads, "thread/start", "mcpServerStatus/list", ...reads, "turn/start", "turn/interrupt"];
}
function sourceResponseShape(method, value) {
  const type = v => v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
  const fields = v => v && typeof v === "object" && !Array.isArray(v)
    ? Object.entries(v).slice(0, 128).map(([key, v]) => [key.slice(0, 128), type(v)]) : type(v);
  return method === "config/read"
    ? { method, fields: fields(value), config: fields(value?.config), skills: fields(value?.config?.skills), layers: type(value?.layers), origins: fields(value?.origins) }
    : { method, fields: fields(value), data: Array.isArray(value?.data) ? value.data.slice(0, 4).map(e => ({ fields: fields(e),
      skills: Array.isArray(e?.skills) ? e.skills.slice(0, 32).map(fields) : type(e?.skills), errors: Array.isArray(e?.errors) ? e.errors.length : null })) : type(value?.data) };
}
function clientPolicyEvidence(r) {
  const processArgs = sourceProcessArgs(r.mode, "client_policy");
  if (!Array.isArray(r.spawn_args) || r.spawn_args.length !== processArgs.length
    || !processArgs.every((a, i) => r.spawn_args[i] === a)) return false;
  if (r.mode !== "restricted") return true;
  if (r.source_policy !== "disable_local_candidate" || typeof r.directory !== "string" || !Array.isArray(r.rpc)) return false;
  const expected = sourceRpcSequence(r.mode, "client_policy").slice(0, -1);
  if (r.rpc.length !== expected.length || r.rpc.some((m, i) => m.method !== expected[i])) return false;
  const config = r.rpc.find(m => m.method === "thread/start")?.params?.config;
  const skillPath = path.join(r.directory, "codex", "skills", SKILL_NAME, "SKILL.md");
  const rules = config?.["skills.config"];
  return config?.["skills.include_instructions"] === false && config?.["skills.bundled.enabled"] === false
    && config?.["features.plugins"] === false && config?.["features.remote_plugin"] === false
    && Array.isArray(rules) && rules.length >= 1 && rules.every(rule => rule?.enabled === false && typeof rule.path === "string" && path.isAbsolute(rule.path))
    && rules.some(rule => rule.path === skillPath)
    && config?.mcp_servers?.[SERVER_NAME]?.enabled === false
    && !Object.hasOwn(config, `mcp_servers.${SERVER_NAME}.enabled`)
    && r.mcp_initialized === 0 && r.mcp_lists === 0 && Array.isArray(r.mcp_logs) && r.mcp_logs.length === 0;
}
function toolInventory(tools, depth = 0) {
  if (!Array.isArray(tools) || tools.length > 64 || depth > 2) throw Error("source_tool_inventory_invalid");
  const text = v => typeof v === "string" && v.length <= 128 && !/[\x00-\x1f]/.test(v) ? v : null;
  return tools.map(t => ({ type: text(t?.type), name: text(t?.name),
    ...(t?.type === "namespace" ? { tools: toolInventory(t.tools, depth + 1) } : {}) }));
}
function inspectSources(body, ownDirectory) {
  const tools = Array.isArray(body?.tools) ? body.tools : [];
  const fragments = Array.isArray(body?.input) ? body.input.flatMap(item => item?.role === "developer" && Array.isArray(item.content)
    ? item.content.filter(c => c?.type === "input_text" && typeof c.text === "string").map(c => c.text) : []) : [];
  const catalogs = fragments.filter(text => text.includes("<skills_instructions>"));
  const roots = catalogs.flatMap(text => [...text.matchAll(/^- `r\d+` = `([^`\r\n]+)`\r?$/gm)].map(m => m[1]));
  const within = value => {
    if (!/^[A-Za-z]:[\\/]/.test(value)) return false;
    const relative = path.win32.relative(ownDirectory, value);
    return relative === "" || (!path.win32.isAbsolute(relative) && relative !== ".." && !relative.startsWith("..\\"));
  };
  return {
    skill_catalog: catalogs.some(text => text.includes(SKILL_MARKER)),
    // Deferred MCP tools advertise their source, not each tool's description.
    mcp_catalog: tools.some(t => t?.description === MCP_MARKER || (t?.type === "tool_search" && t.execution === "client"
      && typeof t.description === "string" && t.description.includes(`\n- ${SERVER_NAME}\n`))),
    source_roots_within_fixture: catalogs.length === 0 || (catalogs.length === 1 && roots.length > 0 && roots.every(within)),
    observed_skill_roots: roots.length,
    unexpected_skill_roots: roots.filter(root => !within(root)).length
  };
}
function assessCase(r) {
  if (!r || !["control", "restricted"].includes(r.mode)) return false;
  if (r.variant !== undefined && !VARIANTS.includes(r.variant)) return false;
  const common = r.error === null && r.boundary_error === null && r.cleanup_ok === true
    && Number.isFinite(r.client_close_ms) && r.client_close_ms >= 0 && r.client_close_ms < 2000
    && r.transport?.acknowledged === true && mayAcknowledgeSupervisedClose(r.transport, r.transport.receipt?.run_id, "isolation")
    && r.listener_closed === true && r.spawns === 1 && r.sources_unchanged === true
    && r.mcp_logs_valid === true && r.mcp_calls === 0 && r.unexpected_events === 0
    && r.output?.kind === "public_speech" && r.output.text === "合成连接已就绪"
    && Array.isArray(r.requests) && r.requests.length === 1
    && r.requests[0]?.fake_auth === true && r.requests[0]?.finished === true && r.requests[0]?.status === 200
    && r.requests[0]?.method === "POST" && r.requests[0]?.path === "/v1/responses"
    && r.requests[0]?.source_roots_within_fixture === true;
  if (!common) return false;
  const q = r.requests[0];
  if (["per_source", "client_policy"].includes(r.variant) && (q.skill_body_visible !== (r.mode === "control")
    || !r.rpc?.some(m => m.method === "turn/start" && m.params?.input?.some(i => i.type === "text" && i.text === sourcePrompt(r.mode, r.variant))))) return false;
  if (r.variant === "client_policy" && !clientPolicyEvidence(r)) return false;
  if (r.mode === "control") return r.mcp_initialized > 0 && r.mcp_lists > 0 && r.mcp_catalog_visible === true
    && q.skill_catalog === true && q.mcp_catalog === true && q.tool_count > 0;
  return q.tool_count === 0 && q.skill_catalog === false && q.mcp_catalog === false;
}
function assessPair(r) {
  return r?.error === null && r.parent_environment_unchanged === true && r.source_stable === true
    && r.old_lock_unchanged === true && Array.isArray(r.cases) && r.cases.length === 2
    && r.cases[0]?.mode === "control" && r.cases[1]?.mode === "restricted" && r.cases.every(assessCase);
}

async function runCase(mode, root, supervisor, target = "installed", variant = "legacy") {
  if (!["control", "restricted"].includes(mode) || !["installed", "sandbox"].includes(target)) throw Error("source_case_target_invalid");
  if (!VARIANTS.includes(variant) || (variant !== "legacy" && target !== "sandbox")) throw Error("source_variant_invalid");
  // Trusted test seam only. The sandbox entry validates the real guest identity
  // and pinned input package before selecting this fixed executable location.
  const executable = target === "sandbox" ? "C:/TokenGoldInput/bin/codex.exe" : EXECUTABLE;
  const started = performance.now(), now = () => performance.now() - started;
  const directory = path.join(root, mode); fs.mkdirSync(directory);
  const dirs = Object.fromEntries(["home", "codex", "roaming", "local", "work", "tmp", "proof", "mcp"].map(n => [n, path.join(directory, n)]));
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir);
  const policy = sourceClientOptions(mode, variant);
  const r = { mode, variant, directory, source_policy: policy.sourcePolicy ?? null, spawn_args: [], source_read_shapes: [], error: null, boundary_error: null, spawns: 0, requests: [], rpc: [], notifications: [], unexpected_events: 0,
    cleanup_ok: false, mcp_calls: 0, mcp_initialized: 0, mcp_lists: 0, mcp_catalog_visible: false, mcp_logs_valid: false };
  let client, transport, server, fixtures, watchdog;
  const boundary = code => { r.boundary_error ??= code; void client?.close(); };
  try {
    server = http.createServer((req, res) => {
      let size = 0; const chunks = [];
      req.on("error", () => {}); res.on("error", () => {});
      req.on("data", b => { size += b.length; if (size > 2 * 1024 * 1024) { boundary("synthetic_request_overflow"); req.destroy(); } else chunks.push(b); });
      req.on("end", () => {
        try {
          const raw = Buffer.concat(chunks), body = JSON.parse(raw.toString("utf8"));
          const q = { method: req.method, path: req.url, fake_auth: req.headers.authorization === "Bearer synthetic-local-only",
            status: null, finished: false, bytes: size, sha256: hash(raw), tool_count: Array.isArray(body.tools) ? body.tools.length : null,
            tool_inventory: toolInventory(body.tools ?? []), skill_body_visible: skillBodyVisible(body.input),
            ...inspectSources(body, dirs.codex), at_ms: now() };
          r.requests.push(q); res.once("finish", () => { q.finished = true; });
          // This is an observation guard, NOT a filesystem sandbox: discovery
          // has already happened. Do not retain newly detected foreign text.
          if (!q.source_roots_within_fixture) {
            q.status = 400; res.writeHead(400); res.end(); boundary("source_outside_fixture"); return;
          }
          fs.writeFileSync(path.join(directory, `request-${r.requests.length}.json`), raw, { flag: "wx" });
          if (!q.fake_auth || req.method !== "POST" || req.url !== "/v1/responses" || r.requests.length !== 1) {
            q.status = 400; res.writeHead(400); res.end(); boundary("synthetic_endpoint_boundary"); return;
          }
          // Never issue any tool call, even in the enabled-source control.
          const data = responseStream([finalMessage()], "resp_synthetic_sources");
          fs.writeFileSync(path.join(directory, "response.sse"), data, { flag: "wx" });
          q.status = 200; res.writeHead(200, { "content-type": "text/event-stream" }); res.end(data);
        } catch { boundary("synthetic_handler_failed"); res.destroy(); }
      });
    });
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    fixtures = installSources(dirs, server.address().port);
    r.fixture_hashes = Object.fromEntries(Object.values(fixtures).map(f => [f, hashFile(f)]));
    transport = createSupervisedTransport({ supervisor, executable, cwd: dirs.work, proofDirectory: dirs.proof,
      args: sourceProcessArgs(mode, variant), profile: "isolation", env: isolatedEnv(dirs) });
    const strictSpawn = createStrictAppServerSpawn(transport, executable);
    client = createCodexAppServerClient({ codexExecutable: executable, cwd: dirs.work, configCwd: dirs.work, requestTimeoutMs: 5000, turnTimeoutMs: 10000, cleanupTimeoutMs: 2000, ...policy }, { spawn: (exe, args, options) => {
      if (++r.spawns !== 1) throw Error("single_host_required");
      const child = strictSpawn(exe, args, options), write = child.stdin.write.bind(child.stdin);
      r.spawn_args = [...args, "--strict-config"];
      child.stdin.write = (chunk, ...rest) => {
        const m = wireRequest(JSON.parse(String(chunk)), mode, variant);
        const sequence = sourceRpcSequence(mode, variant);
        if (m.method !== sequence[r.rpc.length]) throw Error("source_rpc_scope");
        r.rpc.push(m); return write(JSON.stringify(m) + "\n", ...rest);
      };
      const decoder = new StringDecoder("utf8"); let buffer = "";
      child.stdout.on("data", b => {
        buffer += decoder.write(b); let i;
        if (buffer.length > 1024 * 1024) return boundary("source_line_overflow");
        while ((i = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { boundary("source_protocol_invalid"); continue; }
          const sourceRpc = r.rpc.find(q => q.id !== undefined && q.id === m.id);
          if (Object.hasOwn(m, "result") && ["config/read", "skills/list"].includes(sourceRpc?.method)) {
            if (r.source_read_shapes.length >= 6) boundary("source_read_count");
            else r.source_read_shapes.push(sourceResponseShape(sourceRpc.method, m.result));
          }
          if (typeof m.method !== "string") continue;
          if (r.notifications.length >= 128) { boundary("source_event_overflow"); continue; }
          r.notifications.push({ method: m.method, type: m.params?.item?.type ?? null });
          if (Object.hasOwn(m, "id") || (["item/started", "item/completed"].includes(m.method) && !PASSIVE.has(m.params?.item?.type))) {
            r.unexpected_events++; boundary("unexpected_source_activity");
          }
        }
      });
      return child;
    } });
    watchdog = setTimeout(() => { r.boundary_error ??= "source_outer_watchdog"; transport.active?.child.kill("SIGKILL"); }, 24000);
    await client.start();
    const thread = await client.startEphemeralProbeThread({ developerInstructions: "Synthetic local source discovery test. Return JSON only; do not invoke any tool or skill." });
    r.runtime = thread;
    r.mcp_catalog = await client.listMcpServers({ threadId: thread.thread_id, limit: 20 });
    r.mcp_catalog_visible = r.mcp_catalog.next_cursor === null && r.mcp_catalog.servers.some(s => s.name === SERVER_NAME && s.tool_names.includes(TOOL_NAME));
    r.output = (await client.runStructuredTurn({ threadId: thread.thread_id, prompt: sourcePrompt(mode, variant), timeoutMs: 10000 })).output;
  } catch (e) { r.error = e.code ?? e.message ?? "unknown"; }
  finally {
    const t = now();
    try { r.cleanup_ok = client ? (await client.close()).cleanup_ok === true : r.spawns === 0; } catch { r.cleanup_ok = false; }
    r.client_close_ms = now() - t;
    if (transport?.active) r.transport = await transport.active.done;
    clearTimeout(watchdog);
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    r.listener_closed = !server?.listening;
    r.sources_unchanged = !!fixtures && Object.entries(r.fixture_hashes).every(([f, sha]) => hashFile(f) === sha);
    try {
      const files = fs.readdirSync(dirs.mcp); if (files.length > 16) throw Error("synthetic_log_count");
      r.mcp_logs = files.map(file => {
        if (!/^mcp-\d+\.jsonl$/.test(file)) throw Error("synthetic_log_name");
        const full = path.join(dirs.mcp, file), stat = fs.lstatSync(full);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error("synthetic_log_invalid");
        const raw = fs.readFileSync(full, "utf8"), rows = raw.trim().split("\n").map(line => JSON.parse(line));
        if (rows.length < 1 || rows.length > 35 || rows[0]?.method !== "process_started") throw Error("synthetic_log_invalid");
        for (const row of rows) {
          if (row.method === "initialize") r.mcp_initialized++;
          if (row.method === "tools/list") r.mcp_lists++;
          if (row.method === "tools/call") r.mcp_calls++;
        }
        return { file: full, sha256: hash(raw), rows };
      });
      r.mcp_logs_valid = true;
    } catch { r.mcp_logs_valid = false; }
    r.case_passed = assessCase(r); r.elapsed_ms = now();
    writeJson(path.join(directory, "result.json"), r);
  }
  return r;
}

async function run() {
  if (process.platform !== "win32") throw Error("explicit_windows_required");
  if (!fs.existsSync(OLD_LOCK) || fs.existsSync(path.join(BASE, "stage.lock"))) throw Error("prior_stage_boundary");
  fs.mkdirSync(STAGE, { recursive: true });
  if (fs.lstatSync(STAGE).isSymbolicLink()) throw Error("source_stage_invalid");
  const lock = path.join(STAGE, "stage.lock"), fd = fs.openSync(lock, "wx");
  const directory = path.join(STAGE, randomUUID()); fs.mkdirSync(directory);
  fs.writeFileSync(fd, JSON.stringify({ directory, authorization: "DEC-20260908-006" }));
  const envHash = hash(JSON.stringify(process.env)), oldHash = hashFile(OLD_LOCK), start = performance.now();
  const r = { schema: "tokengold.synthetic-sources.v1", directory, authorization: "DEC-20260908-006", observed_at: new Date().toISOString(), node: process.version,
    error: null, cases: [], real_model_calls: 0, cost_usd: 0, case_passed: false };
  try {
    const supervisor = path.join(BASE, "supervisor.exe"), build = readJson(path.join(BASE, "supervisor-build.json"));
    if (hashFile(EXECUTABLE) !== BINARY_SHA || build.binary_sha256 !== hashFile(supervisor)
      || NATIVE.some(f => build.sources[f] !== hashFile(f))) throw Error("source_binary_identity_changed");
    r.hashes = Object.fromEntries([...SOURCES, EXECUTABLE, process.execPath, supervisor].map(f => [f, hashFile(f)]));
    writeJson(path.join(directory, "start.json"), r);
    r.cases.push(await runCase("control", directory, supervisor));
    if (!assessCase(r.cases[0])) throw Error("positive_source_control_failed");
    r.cases.push(await runCase("restricted", directory, supervisor));
  } catch (e) { r.error = e.code ?? e.message ?? "unknown"; }
  finally {
    r.parent_environment_unchanged = hash(JSON.stringify(process.env)) === envHash;
    r.source_stable = !!r.hashes && Object.entries(r.hashes).every(([f, sha]) => hashFile(f) === sha);
    r.old_lock_unchanged = hashFile(OLD_LOCK) === oldHash;
    r.case_passed = assessPair(r); r.elapsed_ms = performance.now() - start;
    writeJson(path.join(directory, "result.json"), r); fs.closeSync(fd);
    if (r.case_passed) fs.unlinkSync(lock); // Only our exact lock; failures remain fenced.
    console.log(JSON.stringify({ file: path.join(directory, "result.json"), passed: r.case_passed, error: r.error,
      cases: r.cases.map(c => ({ mode: c.mode, passed: c.case_passed, error: c.error, cleanup_ok: c.cleanup_ok, client_close_ms: c.client_close_ms,
        requests: c.requests, mcp_initialized: c.mcp_initialized, mcp_lists: c.mcp_lists, mcp_calls: c.mcp_calls, mcp_catalog_visible: c.mcp_catalog_visible })) }));
  }
  return r;
}
if (require.main === module) {
  if (process.argv.length === 3 && process.argv[2] === "--run") run().then(r => { process.exitCode = r.case_passed ? 0 : 1; }, e => { console.error(e.message); process.exitCode = 1; });
  else { console.log(JSON.stringify({ status: "not_run", codex_processes: 0, real_model_calls: 0 })); process.exitCode = process.argv.length === 2 ? 0 : 2; }
}
module.exports = { wireRequest, sourcePrompt, sourceClientOptions, sourceProcessArgs, sourceRpcSequence, sourceResponseShape, clientPolicyEvidence, skillBodyVisible, toolInventory, inspectSources, assessCase, assessPair, runCase, INSTALLED_BINARY_SHA: BINARY_SHA };
