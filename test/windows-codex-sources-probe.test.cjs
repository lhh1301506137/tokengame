"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawnSync } = require("node:child_process");
const { wireRequest, sourcePrompt, sourceClientOptions, sourceProcessArgs, sourceRpcSequence, sourceResponseShape, clientPolicyEvidence, skillBodyVisible, toolInventory, inspectSources, assessCase, assessPair, runCase, INSTALLED_BINARY_SHA } = require("../test-support/windows-codex-sources-probe.cjs");
const { INPUT_FILES, validGuestContext, validateManifest, runPair } = require("../test-support/sandbox-codex-sources.cjs");
const { installSources, reply, SKILL_MARKER, SKILL_BODY_MARKER, SKILL_NAME, MCP_MARKER, SERVER_NAME } = require("../test-support/synthetic-source-fixtures.cjs");
const { PROFILES } = require("../test-support/windows-supervised-transport.cjs");

function observation(mode) {
  const receipt = { schema: "tokengold.supervised-host.v2", run_id: "test", profile: "isolation", limits: { ...PROFILES.isolation }, passed: true, error: null,
    root_pid: 1, assignment_succeeded: true, root_membership_confirmed: true, resumed: true, root_exit_confirmed: true, root_exit_code: 0,
    group_empty_confirmed: true, handles_closed: true, termination_requested: true, cleanup_ms: 100, final_pids: [], members_at_cleanup: [1],
    stop_received: false, reason: "input_completed", stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, errors: [], input_bytes: 1, stdout_bytes: 3, stderr_bytes: 3 },
    events: ["created_suspended", "assigned", "resumed", "cleanup_begin"].map((name, at_ms) => ({ name, at_ms })) };
  return { mode, error: null, boundary_error: null, cleanup_ok: true, client_close_ms: 100, listener_closed: true, spawns: 1, sources_unchanged: true,
    transport: { acknowledged: true, code: 0, signal: null, receipt, stdout: "abc", stderr: "err", stdoutEnded: true, stderrEnded: true },
    mcp_logs_valid: true, mcp_calls: 0, unexpected_events: 0, mcp_initialized: 1, mcp_lists: 1, mcp_catalog_visible: true,
    output: { kind: "public_speech", text: "合成连接已就绪" }, requests: [{ fake_auth: true, finished: true, status: 200, method: "POST", path: "/v1/responses",
      source_roots_within_fixture: true, skill_catalog: mode === "control", mcp_catalog: mode === "control", tool_count: mode === "control" ? 2 : 0 }] };
}
test("source probe and MCP fixture are inert without their exact explicit entry", () => {
  for (const [file, expected] of [["windows-codex-sources-probe.cjs", { status: "not_run", codex_processes: 0, real_model_calls: 0 }], ["synthetic-source-fixtures.cjs", { status: "not_run" }]]) {
    for (const args of [[], ["--bad"], ["--run", "extra"]]) {
      const r = spawnSync(process.execPath, [path.resolve(__dirname, "../test-support", file), ...args], { windowsHide: true, encoding: "utf8", timeout: 3000 });
      assert.equal(r.status, args.length ? 2 : 0); assert.deepEqual(JSON.parse(r.stdout), expected); assert.equal(r.stderr, "");
    }
  }
});
test("control changes only the two source switches and cannot mutate product requests", () => {
  const original = { method: "thread/start", params: { config: { "orchestrator.skills.enabled": false, "orchestrator.mcp.enabled": false, "agents.enabled": false }, environments: [], selectedCapabilityRoots: [], sandbox: "read-only" } };
  const saved = structuredClone(original), control = wireRequest(original, "control");
  assert.deepEqual(original, saved); assert.deepEqual(wireRequest(original, "restricted"), original);
  const expected = structuredClone(original); expected.params.config["orchestrator.skills.enabled"] = true; expected.params.config["orchestrator.mcp.enabled"] = true;
  assert.deepEqual(control, expected);
  const turn = { method: "turn/start", params: { environments: [] } };
  assert.deepEqual(wireRequest(turn, "control"), turn); assert.throws(() => wireRequest(original, "other"), /source_mode_invalid/);
});
test("synthetic configuration is exclusive, fake-auth-only and loopback-only", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tokengold-source-unit-"));
  try {
    const dirs = Object.fromEntries(["codex", "work", "mcp"].map(k => [k, path.join(root, k)]));
    for (const d of Object.values(dirs)) fs.mkdirSync(d);
    const result = installSources(dirs, 12345);
    const config = fs.readFileSync(result.config, "utf8");
    assert.match(config, /http:\/\/127\.0\.0\.1:12345\/v1/);
    assert.match(config, /requires_openai_auth = false/); assert.match(config, /TOKENGOLD_SYNTHETIC_API_KEY/);
    assert.match(config, /enabled = true/); assert.match(config, /startup_timeout_sec = 3/);
    assert.ok(fs.readFileSync(result.skill, "utf8").includes(SKILL_MARKER));
    assert.throws(() => installSources(dirs, 12345), { code: "EEXIST" });
    for (const port of [0, -1, "12345", 65536]) assert.throws(() => installSources(dirs, port), /synthetic_port_invalid/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("synthetic MCP handshake/list are real protocol replies; calls have no operation", () => {
  assert.equal(reply({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const init = reply({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert.equal(init.result.protocolVersion, "2025-03-26"); assert.deepEqual(init.result.capabilities, { tools: {} });
  const list = reply({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.result.tools.length, 1); assert.equal(list.result.tools[0].description, MCP_MARKER);
  assert.equal(reply({ jsonrpc: "2.0", id: 3, method: "tools/call" }).result.isError, true);
  assert.equal(reply({ jsonrpc: "2.0", id: 4, method: "arbitrary" }).error.code, -32601);
  assert.throws(() => reply({}), /synthetic_mcp_request_invalid/);
});
test("source inspection separates deferred discovery from a foreign skill root", () => {
  const directory = "C:/synthetic/codex";
  const body = root => ({ tools: [{ type: "tool_search", execution: "client", description: `Sources:\n- ${SERVER_NAME}\nUse discovery.` }],
    input: [{ role: "developer", content: [{ type: "input_text", text: `<skills_instructions>\n- \`r0\` = \`${root}\`\n${SKILL_MARKER}\n</skills_instructions>` }] }] });
  const positive = inspectSources(body(directory + "/skills"), directory);
  assert.deepEqual(positive, { skill_catalog: true, mcp_catalog: true, source_roots_within_fixture: true, observed_skill_roots: 1, unexpected_skill_roots: 0 });
  for (const root of ["C:/real-user/.agents/skills", "C:/synthetic/codex-neighbor/skills", "C:/synthetic/codex/../foreign", "\\foreign", "../foreign"]) {
    const r = inspectSources(body(root), directory); assert.equal(r.source_roots_within_fixture, false); assert.equal(r.unexpected_skill_roots, 1);
  }
  const malformed = body(directory); malformed.input[0].content[0].text = "<skills_instructions>unknown format</skills_instructions>";
  assert.equal(inspectSources(malformed, directory).source_roots_within_fixture, false);
  const spoof = body(directory); spoof.tools = []; spoof.input.push({ role: "user", content: [{ type: "input_text", text: MCP_MARKER }] });
  assert.equal(inspectSources(spoof, directory).mcp_catalog, false);
  assert.deepEqual(inspectSources({ tools: [], input: [] }, directory), { skill_catalog: false, mcp_catalog: false, source_roots_within_fixture: true, observed_skill_roots: 0, unexpected_skill_roots: 0 });
});
test("empty catalogs do not pass a positive control; source startup alone is not restricted exposure", () => {
  assert.equal(assessCase(observation("control")), true); assert.equal(assessCase(observation("restricted")), true);
  for (const delta of [{ mcp_initialized: 0 }, { mcp_lists: 0 }, { mcp_catalog_visible: false }]) assert.equal(assessCase({ ...observation("control"), ...delta }), false);
  for (const delta of [{ skill_catalog: false }, { mcp_catalog: false }, { tool_count: 0 }]) {
    const r = observation("control"); Object.assign(r.requests[0], delta); assert.equal(assessCase(r), false);
  }
  for (const delta of [{ skill_catalog: true }, { mcp_catalog: true }, { tool_count: 1 }, { tool_count: null }]) {
    const r = observation("restricted"); Object.assign(r.requests[0], delta); assert.equal(assessCase(r), false);
  }
});
test("both observations require original cleanup, physical proof, exact endpoint and no calls", () => {
  for (const mode of ["control", "restricted"]) {
    for (const delta of [{ error: "failed" }, { boundary_error: "bad" }, { cleanup_ok: false }, { client_close_ms: 2000 }, { client_close_ms: -1 },
      { listener_closed: false }, { spawns: 0 }, { sources_unchanged: false }, { mcp_logs_valid: false }, { mcp_calls: 1 }, { unexpected_events: 1 }, { output: null }, { requests: [] }]) {
      assert.equal(assessCase({ ...observation(mode), ...delta }), false, JSON.stringify(delta));
    }
    const r = observation(mode); r.transport.receipt.group_empty_confirmed = false; assert.equal(assessCase(r), false);
    for (const delta of [{ fake_auth: false }, { finished: false }, { status: 500 }, { method: "GET" }, { path: "/else" }, { source_roots_within_fixture: false }, { source_roots_within_fixture: undefined }]) {
      const q = observation(mode); Object.assign(q.requests[0], delta); assert.equal(assessCase(q), false);
    }
  }
});
test("pair cannot pass by missing its positive control or changing evidence identity", () => {
  const r = { error: null, parent_environment_unchanged: true, source_stable: true, old_lock_unchanged: true, cases: [observation("control"), observation("restricted")] };
  assert.equal(assessPair(r), true);
  for (const delta of [{ error: "bad" }, { parent_environment_unchanged: false }, { source_stable: false }, { old_lock_unchanged: false },
    { cases: [] }, { cases: [observation("restricted")] }, { cases: [observation("restricted"), observation("control")] }]) assert.equal(assessPair({ ...r, ...delta }), false);
  r.cases[0].requests[0].skill_catalog = false; assert.equal(assessPair(r), false);
});

test("sandbox entry and source target refuse accidental host execution before fixture I/O", async () => {
  const file = path.resolve(__dirname, "../test-support/sandbox-codex-sources.cjs");
  for (const args of [[], ["--bad"], ["--run", "0a4167a6-9ccf-4a4c-ac70-6941b401b6fe"], ["--run-per-source", "0a4167a6-9ccf-4a4c-ac70-6941b401b6fe"], ["--run-client-policy", "0a4167a6-9ccf-4a4c-ac70-6941b401b6fe"]]) {
    const r = spawnSync(process.execPath, [file, ...args], { windowsHide: true, encoding: "utf8", timeout: 3000 });
    assert.equal(r.status, args.length === 0 ? 0 : 2);
    assert.equal(JSON.parse(r.stdout).status, args[0]?.startsWith("--run") ? "guest_context_refused" : "not_run");
    assert.equal(r.stderr, "");
  }
  await assert.rejects(runCase("other", "not-a-real-directory", "not-a-program"), /source_case_target_invalid/);
  await assert.rejects(runCase("control", "not-a-real-directory", "not-a-program", "arbitrary"), /source_case_target_invalid/);
  await assert.rejects(runPair("test"), /sandbox_case_runner_required/);
  await assert.rejects(runCase("restricted", "not-a-directory", "not-a-program", "installed", "per_source"), /source_variant_invalid/);
  await assert.rejects(runCase("restricted", "not-a-directory", "not-a-program", "installed", "client_policy"), /source_variant_invalid/);
  await assert.rejects(runCase("restricted", "not-a-directory", "not-a-program", "sandbox", "other"), /source_variant_invalid/);
});

test("sandbox context requires all physical identity and fixed-location fields", () => {
  const id = "0a4167a6-9ccf-4a4c-ac70-6941b401b6fe";
  const c = { platform: "win32", username: "WDAGUtilityAccount", home: "C:/Users/WDAGUtilityAccount",
    executable: "C:/TokenGoldInput/bin/node.exe", scriptDirectory: "C:/TokenGoldInput/test-support" };
  assert.equal(validGuestContext(c, id), true);
  for (const key of Object.keys(c)) {
    assert.equal(validGuestContext({ ...c, [key]: "other" }, id), false, key);
    assert.equal(validGuestContext({ ...c, [key]: undefined }, id), false, key);
  }
  for (const bad of ["", "../escape", id + "x", null]) assert.equal(validGuestContext(c, bad), false);
});

test("sandbox manifest accepts only the exact minimal package and pinned Codex", () => {
  const m = { schema: "tokengold.sandbox.sources.input.v1", run_id: "fixture",
    files: INPUT_FILES.map(p => ({ path: p, bytes: 1, sha256: p === "bin/codex.exe" ? INSTALLED_BINARY_SHA : "a".repeat(64) })) };
  const files = ["manifest.json", ...INPUT_FILES];
  assert.equal(validateManifest(m, "fixture", files), true);
  for (const change of [r => { r.files.pop(); }, r => { r.files[0].path = "../foreign"; }, r => { r.files[0].sha256 = "a".repeat(64); },
    r => { r.files[1].bytes = 0; }, r => { r.files[1].bytes = 301 * 1024 * 1024; }, r => { r.files[1].sha256 = "invalid"; },
    r => { r.files[1] = r.files[2]; }, r => { r.run_id = "other"; }]) {
    const bad = structuredClone(m); change(bad); assert.equal(validateManifest(bad, "fixture", files), false);
  }
  for (const bad of [files.slice(1), [...files, "auth.json"], [...files.slice(1), files[1]]]) assert.equal(validateManifest(m, "fixture", bad), false);
});

test("sandbox pair stops at failed control, preserves rejected cases and uses the unchanged oracle", async () => {
  for (const failedMode of [null, "control", "restricted"]) {
    const calls = [];
    const result = await runPair("test", async (...args) => {
      calls.push(args);
      const r = observation(args[0]);
      if (args[0] === failedMode) r.requests[0].source_roots_within_fixture = false;
      return r;
    });
    assert.deepEqual(calls.map(a => a[0]), failedMode === "control" ? ["control"] : ["control", "restricted"]);
    assert.ok(calls.every(a => a[1] === "C:/TokenGoldWork" && a[2] === "C:/TokenGoldInput/bin/supervisor.exe" && a[3] === "sandbox"));
    assert.equal(result.case_passed, failedMode === null);
    assert.equal(result.error, failedMode === null ? null : failedMode === "control" ? "positive_source_control_failed" : "restricted_source_failed");
    assert.equal(result.cases.length, calls.length);
  }
  let calls = 0;
  const thrown = await runPair("test", async () => { calls++; throw Error("unknown_cleanup"); });
  assert.equal(thrown.case_passed, false); assert.equal(thrown.error, "unknown_cleanup"); assert.equal(calls, 1);
});

test("per-source candidate is a fixed additive test override, not a new product config input", () => {
  const original = { method: "thread/start", params: { config: { "orchestrator.skills.enabled": false, "orchestrator.mcp.enabled": false,
    web_search: "disabled", "agents.enabled": false }, environments: [], dynamicTools: [], selectedCapabilityRoots: [], sandbox: "read-only" } };
  const before = structuredClone(original);
  const candidate = wireRequest(original, "restricted", "per_source");
  assert.deepEqual(candidate, { ...original, params: { ...original.params, config: { ...original.params.config,
    "skills.include_instructions": false, "skills.bundled.enabled": false,
    "skills.config": [{ name: SKILL_NAME, enabled: false }], [`mcp_servers.${SERVER_NAME}.enabled`]: false } } });
  assert.deepEqual(original, before);
  candidate.params.config["skills.config"][0].enabled = true;
  assert.equal(wireRequest(original, "restricted", "per_source").params.config["skills.config"][0].enabled, false);
  assert.deepEqual(wireRequest(original, "restricted"), original);
  assert.deepEqual(wireRequest(original, "control", "per_source"), wireRequest(original, "control"));
  const turn = { method: "turn/start", params: { environments: [] } };
  assert.deepEqual(wireRequest(turn, "restricted", "per_source"), turn);
  assert.throws(() => wireRequest(original, "restricted", { config: {} }), /source_variant_invalid/);
});

function scopedObservation(mode) {
  const r = observation(mode); r.variant = "per_source"; r.requests[0].skill_body_visible = mode === "control";
  r.rpc = [{ method: "turn/start", params: { input: [{ type: "text", text: sourcePrompt(mode, "per_source") }] } }];
  return r;
}

test("per-source negative explicitly names the disabled skill and requires absent body evidence", () => {
  const prompt = sourcePrompt("restricted", "per_source");
  assert.ok(prompt.includes(`$${SKILL_NAME}`)); assert.ok(!prompt.includes(SKILL_BODY_MARKER));
  assert.equal(sourcePrompt("control", "per_source"), prompt);
  assert.ok(!sourcePrompt("restricted", "legacy").includes(`$${SKILL_NAME}`));
  assert.throws(() => sourcePrompt("other", "legacy"), /source_variant_invalid/);
  assert.equal(assessCase(scopedObservation("restricted")), true);
  const emptyControl = scopedObservation("control"); emptyControl.requests[0].skill_body_visible = false;
  assert.equal(assessCase(emptyControl), false);
  for (const bad of [true, undefined, null, "false"]) {
    const r = scopedObservation("restricted"); r.requests[0].skill_body_visible = bad;
    assert.equal(assessCase(r), false);
  }
  for (const rpc of [[], [{ method: "turn/start", params: { input: [{ type: "text", text: "hello" }] } }]]) {
    assert.equal(assessCase({ ...scopedObservation("restricted"), rpc }), false);
  }
  assert.equal(assessCase({ ...observation("restricted"), variant: "unknown" }), false);
  const { skillText } = require("../test-support/synthetic-source-fixtures.cjs");
  const metadataEnd = skillText.indexOf("\n---\n", 4);
  assert.ok(metadataEnd > 0); assert.ok(skillText.indexOf(SKILL_BODY_MARKER) > metadataEnd);
  assert.equal(skillBodyVisible([{ role: "developer", content: [{ type: "input_text", text: SKILL_MARKER }] }]), false);
  assert.equal(skillBodyVisible([{ role: "user", content: [{ type: "input_text", text: skillText }] }]), true);
  for (const bad of [undefined, null, {}, []]) assert.throws(() => skillBodyVisible(bad), /source_input_invalid/);
});

test("per-source runner propagates candidate identity and cannot relabel a legacy observation", async () => {
  const calls = [];
  const r = await runPair("test", async (...args) => { calls.push(args); return scopedObservation(args[0]); }, "per_source");
  assert.equal(r.variant, "per_source"); assert.equal(r.case_passed, true); assert.equal(calls.length, 2);
  assert.ok(calls.every(args => args[3] === "sandbox" && args[4] === "per_source"));
  let oldCalls = 0;
  const wrong = await runPair("test", async mode => { oldCalls++; return observation(mode); }, "per_source");
  assert.equal(wrong.case_passed, false); assert.equal(wrong.error, "source_variant_mismatch"); assert.equal(oldCalls, 1);
  await assert.rejects(runPair("test", () => { throw Error("must_not_run"); }, "other"), /source_variant_invalid/);
});

test("bounded tool inventory retains namespace membership without descriptions or parameters", () => {
  const raw = [{ type: "namespace", name: "functions", description: "not exported", tools: [
    { type: "function", name: "synthetic_ping", parameters: { secret: "not exported" } }
  ] }, { type: "tool_search", execution: "client", description: "not exported" }];
  assert.deepEqual(toolInventory(raw), [{ type: "namespace", name: "functions", tools: [{ type: "function", name: "synthetic_ping" }] }, { type: "tool_search", name: null }]);
  assert.deepEqual(toolInventory([{ type: "x".repeat(129), name: "bad\nname" }]), [{ type: null, name: null }]);
  assert.deepEqual(toolInventory([]), []);
  for (const value of [null, {}, Array(65).fill({}), [{ type: "namespace" }]]) assert.throws(() => toolInventory(value), /source_tool_inventory_invalid/);
  assert.throws(() => toolInventory([{ type: "namespace", tools: [{ type: "namespace", tools: [{ type: "namespace", tools: [] }] }] }]), /source_tool_inventory_invalid/);
});

function clientObservation(mode) {
  const r = scopedObservation(mode);r.variant = "client_policy";r.directory = path.resolve("synthetic-client-observation");
  r.source_policy = sourceClientOptions(mode, "client_policy").sourcePolicy ?? null;
  r.spawn_args = sourceProcessArgs(mode, "client_policy");
  if(mode === "restricted") {
    r.rpc = sourceRpcSequence(mode,"client_policy").slice(0,-1).map(method=>({method,params:{}}));
    r.rpc.find(m=>m.method==="thread/start").params.config = {
      "skills.include_instructions":false,"skills.bundled.enabled":false,
      "features.plugins":false,"features.remote_plugin":false,
      "skills.config":[{path:path.join(r.directory,"codex","skills",SKILL_NAME,"SKILL.md"),enabled:false}],
      mcp_servers:{[SERVER_NAME]:{enabled:false}},
    };
    r.rpc.find(m=>m.method==="turn/start").params.input = [{type:"text",text:sourcePrompt(mode,"client_policy")}];
    r.mcp_initialized=0;r.mcp_lists=0;r.mcp_logs=[];
  }
  return r;
}
test("客户端候选仅受限构造启用，发送层不替产品客户端生成覆盖",()=>{
  assert.deepEqual(sourceClientOptions("restricted","client_policy"),{sourcePolicy:"disable_local_candidate"});
  for(const mode of ["control","restricted"])for(const variant of ["legacy","per_source"])
    assert.deepEqual(sourceClientOptions(mode,variant),{});
  assert.deepEqual(sourceClientOptions("control","client_policy"),{});
  assert.throws(()=>sourceClientOptions("other","client_policy"),/source_variant_invalid/);
  const original={method:"thread/start",params:{config:{only:"client-generated"}}},saved=structuredClone(original);
  assert.deepEqual(wireRequest(original,"restricted","client_policy"),original);assert.deepEqual(original,saved);
  assert.deepEqual(sourceRpcSequence("restricted","client_policy"),["initialize","initialized","config/read","skills/list","config/read","thread/start","mcpServerStatus/list","config/read","skills/list","config/read","turn/start","turn/interrupt"]);
  assert.deepEqual(sourceRpcSequence("control","client_policy"),sourceRpcSequence("control","legacy"));
  assert.deepEqual(sourceProcessArgs("restricted", "client_policy"),
    ["app-server", "--stdio", "-c", "features.plugins=false", "-c", "features.remote_plugin=false", "--strict-config"]);
  for (const [mode, variant] of [["control", "client_policy"], ["restricted", "per_source"], ["restricted", "legacy"]])
    assert.deepEqual(sourceProcessArgs(mode, variant), ["app-server", "--stdio", "--strict-config"]);
  const changed = sourceProcessArgs("restricted", "client_policy"); changed[0] = "other";
  assert.equal(sourceProcessArgs("restricted", "client_policy")[0], "app-server");
});
test("客户端候选判据不能只凭正文缺席放过未读来源、旧覆盖或MCP启动",()=>{
  assert.equal(assessCase(clientObservation("control")),true);assert.equal(assessCase(clientObservation("restricted")),true);
  for(const change of [r=>{r.source_policy=null;},r=>{r.directory=null;},r=>{r.rpc.splice(2,1);},r=>{r.rpc[2].method="other";},
    r=>{r.rpc.find(m=>m.method==="thread/start").params.config["skills.config"][0]={name:SKILL_NAME,enabled:false};},
    r=>{r.rpc.find(m=>m.method==="thread/start").params.config["skills.config"][0].enabled=true;},
    r=>{r.rpc.find(m=>m.method==="thread/start").params.config.mcp_servers={};},r=>{r.mcp_initialized=1;},r=>{r.mcp_lists=1;},
    r=>{r.mcp_logs=[{rows:[]}];},r=>{r.requests[0].skill_body_visible=true;},r=>{r.cleanup_ok=false;}]) {
    const r=clientObservation("restricted");change(r);assert.equal(assessCase(r),false);
  }
  assert.equal(clientPolicyEvidence({...clientObservation("restricted"),rpc:[]}),false);
  for (const mode of ["control", "restricted"]) for (const args of [undefined, [], ["app-server", "--stdio", "--strict-config", "-c", "model=other"]])
    assert.equal(assessCase({ ...clientObservation(mode), spawn_args: args }), false);
  for (const key of ["features.plugins", "features.remote_plugin"]) {
    const r = clientObservation("restricted"); delete r.rpc.find(m => m.method === "thread/start").params.config[key];
    assert.equal(assessCase(r), false);
  }
});
test("客户端候选客体拒绝补签旧变体，失败后不运行下一组",async()=>{
  const calls=[];
  const passed=await runPair("test",async(...args)=>{calls.push(args);return clientObservation(args[0]);},"client_policy");
  assert.equal(passed.case_passed,true);assert.equal(calls.length,2);assert.ok(calls.every(a=>a[4]==="client_policy"));
  const wrong=await runPair("test",async mode=>scopedObservation(mode),"client_policy");
  assert.equal(wrong.error,"source_variant_mismatch");assert.equal(wrong.cases.length,1);
});
test("来源应答取证只给字段形状，配置值、描述和正文不外传",()=>{
  const config=sourceResponseShape("config/read",{config:{model:"PRIVATE_VALUE",skills:{config:[{path:"PRIVATE_PATH"}]}},origins:{key:{version:"PRIVATE_VERSION"}},layers:null});
  assert.deepEqual(config.config,[["model","string"],["skills","object"]]);assert.equal(config.layers,"null");
  const skills=sourceResponseShape("skills/list",{data:[{skills:[{name:"PRIVATE_NAME",description:"PRIVATE_BODY"}],errors:[]}]});
  assert.equal(skills.data.length,1);assert.equal(skills.data[0].errors,0);assert.equal(skills.data[0].skills.length,1);
  assert.equal(JSON.stringify([config,skills]).includes("PRIVATE_"),false);
  assert.equal(sourceResponseShape("config/read",{config:Object.fromEntries(Array.from({length:200},(_,i)=>[String(i),1]))}).config.length,128);
});
