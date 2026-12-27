"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { build, collect, FILES } = require("../scripts/package-friends.cjs");
const { httpsRoot, MANIFEST } = require("../scripts/friend-start.cjs");
const { wizard, sessionCommand, setupDetails } = require("../scripts/friend-ai.cjs");

function isolatedDir(t) {
  const base = path.resolve(__dirname, "../artifacts");
  fs.mkdirSync(base, { recursive: true });
  const parent = fs.realpathSync(base);
  const folder = fs.mkdtempSync(path.join(parent, "friends-alpha-test-"));
  t.after(() => {
    const resolved = fs.realpathSync(folder);
    assert.equal(path.dirname(resolved), parent);
    assert.match(path.basename(resolved), /^friends-alpha-test-\w{6}$/);
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 2 });
  });
  return folder;
}

// 注入记录器，无论输入怎样都不进入真实宿主、编译器或模型。
async function simulateWizard(answers, options = {}) {
  const calls = [], text = [];
  const code = await (options.wizard ?? wizard)({
    ask: async question => { text.push(question); return answers.shift(); },
    say: message => text.push(message),
    close: () => calls.push(["close"]),
    interactive: options.interactive ?? true,
    operations: {
      prepare(args) { calls.push(["prepare", ...args]); return options.prepare?.(args) ?? 0; },
      check(args) { calls.push(["check", ...args]); return options.check?.(args) ?? 0; },
      setupDetails: options.setupDetails,
      api() { calls.push(["api"]); return 0; },
      run(args) { calls.push(["run", ...args]); return 0; },
    },
  });
  return { code, calls, output: text.join("\n") };
}

test("模型 API 在关闭明文菜单后进入单独配置，不复用原生宿主参数，不接收重定向输入", async () => {
  const active = await simulateWizard(["6"]);
  assert.equal(active.code, 0);
  assert.match(active.output, /7812/);
  assert.match(active.output, /可能计费/);
  assert.deepEqual(active.calls, [["close"], ["api"]]);
  const denied = await simulateWizard(["6"], { interactive: false });
  assert.deepEqual(denied.calls, [["close"]]);
});
test("助手向导取消、缺失文件、异常路径和非可信输入均不能启动", async t => {
  const dir = isolatedDir(t);
  fs.writeFileSync(path.join(dir, "wrong.json"), "{}");
  const cases = [
    [""], ["0"], ["--config"], ["1", ""], ["1", "agent-launch.json"], ["1", path.join(dir, "agent-launch.json")],
    ["1", path.join(dir, "wrong.json")], ["1", "\\\\remote\\share\\agent-launch.json"],
    ["1", 'C:\\test\\agent-launch.json" & calc.exe'], ["1", "C:\\test\\agent-launch.json:other"],
    ["1", "do-not-echo\nsome text"], ["2", "--help"], ["2", path.join(dir, "wrong.json")],
  ];
  for (const answers of cases) {
    const { calls, output } = await simulateWizard(answers);
    assert.deepEqual(calls, [["close"]]);
    assert.doesNotMatch(output, /do-not-echo|calc\.exe/);
  }
});

test("同一配置完成检查并得到本人确认才可启动，拒绝非交互脚本、失败或中途替换", async t => {
  const dir = path.join(isolatedDir(t), "朋友 & AI");
  fs.mkdirSync(dir);
  const file = path.join(dir, "agent-launch.json");
  fs.writeFileSync(file, "{}");
  const checked = [["check", "--config", file], ["close"]];
  for (const [answer, options] of [["", {}], ["yes", {}], ["Y", { interactive: false }], ["Y", { check: () => 1 }]]) {
    const result = await simulateWizard(["1", file, answer], options);
    assert.deepEqual(result.calls, checked);
  }
  const approved = await simulateWizard(["1", '"' + file + '"', "y"]);
  assert.equal(approved.code, 0);
  assert.deepEqual(approved.calls, [...checked, ["run", "--config", file]]);
  const changed = await simulateWizard(["1", file, "Y"], { check() { fs.appendFileSync(file, " "); } });
  assert.equal(changed.code, 1);
  assert.deepEqual(changed.calls, checked);
  assert.match(changed.output, /发生变化/);
});

function extractWizard(dir) {
  const root = path.join(dir, "package");
  for (const [name, bytes] of collect()) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
  return { root, extracted:require(path.join(root, "scripts/friend-ai.cjs")) };
}

test("首次准备只在同意后创建全新目录，沿用原参数合同，准备和启动各自确认", async t => {
  const dir = isolatedDir(t);
  const {root,extracted} = extractWizard(dir);
  const exe = path.join(dir, "codex.exe");
  fs.writeFileSync(exe, "fixture, never executed");
  const folder = path.join(dir, "private");
  const options = {
    wizard: extracted.wizard,
    prepare(args) {
      const setup = args[args.indexOf("--directory") + 1];
      fs.mkdirSync(setup);
      fs.writeFileSync(path.join(setup, "agent-launch.json"), "{}");
    },
  };
  for (const args of [[folder, "1", ""], [dir, "1", "Y"], [path.join(root, "private"), "1", "Y"],
    [folder, "2", path.join(dir, "absent"), "Y"]]) {
    const result = await simulateWizard(["2", exe, ...args], options);
    assert.deepEqual(result.calls, [["close"]]);
    assert.ok(!fs.existsSync(folder));
  }
  const result = await simulateWizard(["2", exe, folder, "1", "Y", ""], options);
  const play = path.join(folder, "play"), assistant = path.join(folder, "assistant");
  assert.equal(result.code, 0);
  assert.ok(fs.statSync(play).isDirectory());
  assert.deepEqual(result.calls, [
    ["prepare", "--executable", exe, "--cwd", play, "--config-cwd", play, "--directory", assistant, "--port", "7810"],
    ["check", "--config", path.join(assistant, "agent-launch.json")], ["close"],
  ]);
  const stopped = await simulateWizard(["2", exe, folder + "2", "2", dir, "Y", "Y"], { ...options, prepare: () => 1 });
  assert.equal(stopped.code, 1);
  assert.equal(stopped.calls[0][6], dir);
  assert.deepEqual(stopped.calls.map(call => call[0]), ["prepare", "close"]);
  assert.ok(fs.existsSync(path.join(folder + "2", "play")));
});

test("同机 Codex B 与 Claude Code 分别准备专用目录，只有 Codex 可以另选配置来源",async t=>{
  const dir=isolatedDir(t), exe=path.join(dir,"fixture.exe");
  const {extracted}=extractWizard(dir);
  fs.writeFileSync(exe,"not an executable");
  for(const choice of ["3","4"]){
    const folder=path.join(dir,"new-"+choice);
    const setup=path.join(folder,"assistant"), play=path.join(folder,"play");
    const input=[choice,exe,folder,...(choice==="3"?["2",dir]:[]),"y","y"];
    const calls=await simulateWizard(input,{wizard:extracted.wizard,prepare:()=>{
      fs.mkdirSync(setup);
      fs.writeFileSync(path.join(setup,"agent-launch.json"),"{}");
    }});
    assert.equal(calls.code,0);
    assert.deepEqual(calls.calls[0],["prepare","--executable",exe,"--cwd",play,
      ...(choice==="3"?["--config-cwd",dir]:["--host","claude_code"]),"--directory",setup,"--port","7811"]);
    assert.deepEqual(calls.calls.slice(1).map(c=>c[0]),["check","close","run"]);
    assert.match(calls.output,/助手 B/);
  }
});

test("向导显示实际载体和实例，不向控制台输出配置路径，不能用网页管理的端口不会误启动",async t=>{
  const dir=isolatedDir(t),file=path.join(dir,"agent-launch.json");
  const config={schema:"tokengold.agent.launch.v2",host:"codex",enable_driver:true,
    executable:path.join(dir,"no-host.exe"),cwd:dir,config_cwd:dir,managed_package:path.join(dir,"host"),
    instance:{port:7810,state_directory:path.join(dir,"private-state")}};
  async function trySetup(port){
    config.instance.port=port;
    fs.writeFileSync(file,JSON.stringify(config));
    const r=await simulateWizard(["1",file,"Y"],{setupDetails});
    assert.doesNotMatch(r.output,/private-state|no-host|friends-alpha-test-/);
    return r;
  }
  const a=await trySetup(7810);
  assert.match(a.output,/Codex · 默认助手 A · 7810/);
  assert.match(a.output,/桌面聊天可能不实时刷新/);
  assert.equal(a.code,0);
  config.host="claude_code";delete config.config_cwd;
  const b=await trySetup(7811);
  assert.match(b.output,/Claude Code · 第二个助手 B · 7811/);
  assert.doesNotMatch(b.output,/桌面聊天可能/);
  const other=await trySetup(7812);
  assert.equal(other.code,1);
  assert.ok(!other.calls.some(c=>c[0]==="run"));
});

test("连接指令只展示本机脚本和明确目标，A/B、会话/跟随模型互不替代",async t=>{
  for (const [instance,scope,table] of [["A","1","1"],["B","1","1"],["A","2","2"],["B","2","2"]]) {
    const r=await simulateWizard(["5",instance,scope,table,"https://play.example:4443/"]);
    assert.equal(r.code,0);
    assert.deepEqual(r.calls,[["close"]]);
    const cmd = r.output.split("\n").find(line=>line.startsWith("node "));
    assert.match(cmd,/bind-session\.cjs'/);
    assert.equal(cmd.includes(" --game"),scope==="1");
    assert.equal(cmd.includes(" --secondary"),instance==="B");
    assert.equal(cmd.includes(" --table 'https://play.example:4443'"),table==="2");
    assert.doesNotMatch(r.output,/tg-session=|CODEX_THREAD_ID|session_ticket/);
  }
  const dir=isolatedDir(t);
  assert.match(sessionCommand("B","game","local",path.join(dir,"A B's $3 & 4")), /A B''s \$3 & 4.*' --game --secondary$/);
  assert.throws(()=>sessionCommand("C","game","local"));
  assert.match(sessionCommand("A","game","HTTPS://Game.Example:443/"),/--table 'https:\/\/game\.example'$/);
  assert.match(sessionCommand("A","model","https://[::1]:5443/"),/--table 'https:\/\/\[::1\]:5443'$/);
  assert.throws(()=>sessionCommand("A","anything","local"));
  for(const bad of ["line\nbreak","smart’quote","bidi\u202Eexe"]) {
    assert.throws(()=>sessionCommand("A","game","local",path.join(dir,bad)));
  }
  for(const bad of ["local","http://do-not-echo.example","https://table.example#tg-session=do-not-echo",
    "https://do-not-echo@example.com","https://example.com/a","https://example.com?invite=do-not-echo",
    "https://evil'&do-not-echo","https://example.com;do-not-echo","https://example.com\\.."]){
    const r=await simulateWizard(["5","A","2","2",bad]);
    assert.equal(r.code,1);
    assert.doesNotMatch(r.output,/do-not-echo|^node /m);
    assert.deepEqual(r.calls,[["close"]]);
  }
});

test("好友入口仅接受显式 HTTPS 根地址，拒绝时不回显材料", () => {
  assert.equal(httpsRoot("https://table.example/"), "https://table.example");
  for (const invalid of ["http://127.0.0.1:7802", "http://table.example", "https://seat:secret@table.example",
    "https://table.example/?secret", "https://table.example/secret", "https://table.example/#secret", ""]) {
    assert.throws(() => httpsRoot(invalid), error => /HTTPS/.test(error.message) && !error.message.includes("secret"));
  }
});

test("打包严格按文件名，排除个人数据、版本库和未登记脚本，遇到硬链接或疑似密钥拒收", t => {
  const fixture = isolatedDir(t);
  for (const name of [...FILES, "docs/FRIENDS-ALPHA.md", "docs/friends-start.html"]) {
    const target = path.join(fixture, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, "..", name), target);
  }
  const sentinel = "fixture-user-state-do-not-copy";
  for (const name of [".git/config", "web/table/new.js", ".tokengame-private/players.sqlite",
    "src/agent/agent-launch.json", "src/host/session.pem", "web/table/.env", "scripts/log.txt"]) {
    const target = path.join(fixture, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, sentinel);
  }
  const entries = collect(fixture);
  assert.equal(entries.size, FILES.length + 10);
  assert.ok(entries.has("src/agent/managed-maintenance.cjs") && entries.has("scripts/friend-maintenance.cjs"));
  const maintenance = entries.get("07-Maintenance.cmd").toString();
  assert.match(maintenance, /node scripts\\friend-maintenance\.cjs\r\n/);
  assert.doesNotMatch(maintenance, /npm|archive-confirmed/i);
  for (const [name, data] of entries) {
    assert.doesNotMatch(name, /(^|\/)\.|\.sqlite|\.json|\.pem|\.exe/);
    assert.equal(data.includes(sentinel), false);
    assert.equal(data.includes("local-probe-only-authority-token"), false);
  }
  const script = path.join(fixture, "web/table/table.js");
  const version = pack => pack.get("web/table/connection-guide.js").toString().match(/const packageVersion = "([0-9a-f]{12})";/)[1];
  const guide = entries.get("00-Open.html").toString("utf8");
  assert.ok(guide.includes(version(entries)) && !guide.includes("{{VERSION}}"));
  assert.doesNotMatch(guide, /<script|\son\w+\s*=|<iframe|<form|\bsrc\s*=|url\(\s*[^#]|@import/i);
  assert.deepEqual([...guide.matchAll(/<a\b[^>]*?href="([^"]+)"/g)].map(m=>m[1]),
    ["00-START-HERE.txt", "06-Practice.html", "http://127.0.0.1:7802/"]);
  for (const [, name] of guide.matchAll(/\b(0[0-7]-[\w-]+\.(?:cmd|html|txt))\b/g)) assert.ok(entries.has(name),name);
  assert.equal(version(entries), version(collect()), "个人目录和未登记脚本不影响程序版本");
  fs.appendFileSync(script, "\n// new runtime\n");
  assert.notEqual(version(entries), version(collect(fixture)), "程序内容改动要可识别");
  fs.appendFileSync(script, '\nconst api_key = "' + "x".repeat(35) + '";\n');
  assert.throws(() => collect(fixture), /疑似凭据/);
  fs.linkSync(script, path.join(fixture, "linked-file"));
  assert.throws(() => collect(fixture), /拒绝打包链接/);
});

test("真实 ZIP 解压副本可离线自检并在独立回环端口启动，预期全部网页资源可读", async t => {
  const dir = isolatedDir(t);
  const built = build(dir);
  assert.deepEqual(build(dir), built);
  const sha = createHash("sha256").update(fs.readFileSync(built.file)).digest("hex");
  assert.equal(sha, built.sha256);
  assert.equal(fs.readFileSync(built.file + ".sha256", "utf8"), sha + "  " + path.basename(built.file) + "\n");
  const windows = process.platform === "win32";
  const extract = spawnSync(windows ? path.join(process.env.SystemRoot, "System32/tar.exe") : "unzip",
    windows ? ["-xf", built.file] : ["-q", built.file], { cwd: dir, windowsHide: true, timeout: 15000, encoding: "utf8" });
  assert.equal(extract.status, 0, extract.error?.message ?? extract.stderr);
  const root = path.join(dir, "TokenGold-Alpha");
  const entries = collect();
  const portable = fs.readFileSync(built.practice.file);
  assert.deepEqual(portable,entries.get("06-Practice.html"));
  assert.equal(portable.length,built.practice.bytes);
  assert.equal(createHash("sha256").update(portable).digest("hex"),built.practice.sha256);
  assert.equal(fs.readFileSync(built.practice.file + ".sha256","utf8"),built.practice.sha256 + "  " + path.basename(built.practice.file) + "\n");
  assert.equal(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).length, built.count);
  for (const [name, data] of entries) assert.deepEqual(fs.readFileSync(path.join(root, name)), data, name);
  const start = require(path.join(root, "scripts/friend-start.cjs"));
  assert.equal(start.verifyPackage(root), entries.size - 1);
  const binding = "plugins/tokengame/codex/bind-session.cjs";
  assert.ok(entries.has(binding));
  const {bindSession} = require(path.join(root,binding));
  const id="ae0368d0-e4ae-49c3-b83a-d4a45234d89e";
  const token="x".repeat(43);
  const url=await bindSession(["--game","--secondary"],{CODEX_THREAD_ID:id},async(port,payload)=>{
    assert.equal(port,7811);
    assert.deepEqual(payload,{schema:"tokengold.agent.session-link.request.v2",thread_id:id,table_origin:"http://127.0.0.1:7802"});
    return {ok:true,schema:"tokengold.agent.session-link.v1",token};
  });
  assert.equal(url,"http://127.0.0.1:7802/?from=codex#tg-session=secondary."+token);
  const diag = spawnSync(process.execPath, ["scripts/friend-start.cjs", "check"], {
    cwd: root, timeout: 10000, encoding: "utf8", windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, TOKENGAME_MODEL_ADAPTER: "must-not-be-loaded" },
  });
  assert.equal(diag.status, 0, diag.stderr);
  assert.match(diag.stdout, /SQLite 可用/);
  assert.match(start.packageVersion, /^[0-9a-f]{12}$/);
  assert.ok(diag.stdout.includes("本机包版本 " + start.packageVersion));
  const guide = require(path.join(root, "web/table/connection-guide.js"));
  assert.equal(guide.describe({}).summary.split("\n")[0], "TokenGold · 网页版本 " + start.packageVersion);
  if (windows) {
    const runCmd = name => spawnSync(path.join(process.env.SystemRoot, "System32/cmd.exe"), ["/d", "/c", name], {
      cwd: root, timeout: 10000, windowsHide: true, input: "\r\n\r\n", encoding: "utf8",
    });
    for (const [name, output] of [
      ["01-Check.cmd", /SQLite 可用/], ["03-Host.cmd", /输入已准备好的 HTTPS/], ["04-Join.cmd", /输入邀请码/],
      ["05-AI.cmd", /已取消，未启动助手/],
      ["07-Maintenance.cmd", /已取消，未归档/],
    ]) {
      const cmd = runCmd(name);
      assert.equal(cmd.status, 0, name + " " + (cmd.error?.message ?? cmd.stderr));
      assert.match(cmd.stdout, output);
      assert.doesNotMatch(cmd.stdout, /请在浏览器打开 http:\/\/127/);
    }
  }
  assert.equal(fs.existsSync(path.join(root, ".tokengame-private")), false);
  const run = await start.startTable({ port: 0, walletFile: ":memory:" });
  try {
    assert.match(run.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(run.publicOrigin, run.origin);
    assert.equal(run.banner.model_adapter, null);
    assert.equal(run.banner.managed_wake, "disabled");
    assert.equal(run.banner.remote_wake_connector, "disabled");
    const get = route => fetch(run.origin + route, { redirect: "error", signal: AbortSignal.timeout(3000) });
    const health = await (await get("/api/health")).json();
    assert.equal(health.ok, true);
    assert.equal(health.sessions, 0);
    assert.equal(health.model_adapter_attached, false);
    const games = await (await get("/api/games")).json();
    assert.deepEqual(games.games.map(game => game.id).sort(), ["holdem", "zhajinhua"]);
    const resources = [...entries.keys()].filter(name => name.startsWith("web/table/"));
    assert.ok(resources.length >= 12);
    const served = [...resources, "src/shared/game-catalog.js", "src/shared/companion-presets.js", "src/shared/card-insight.js"];
    for (const name of served) {
      const response = await get("/" + path.basename(name));
      assert.equal(response.status, 200, name);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), entries.get(name), name);
    }
    for (const [route, name] of Object.entries({
      "/practice": "web/table/practice.html", "/practice/cards.mjs": "src/game/playing-cards.cjs",
      "/practice/holdem.mjs": "src/game/holdem.cjs", "/practice/zhajinhua.mjs": "src/game/zhajinhua.cjs",
    })) {
      const response = await get(route);
      assert.equal(response.status, 200, route);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), entries.get(name), route);
    }
    for (const route of ["/practice", "/practice.html", "/practice-worker.mjs"]) {
      assert.match((await get(route)).headers.get("content-security-policy"), /connect-src 'none'/);
    }
    for (const route of ["/src/game/holdem.cjs", "/practice/registry.mjs", "/practice/event-store.cjs"]) {
      assert.equal((await get(route)).status, 404);
    }
    assert.equal((await get("/" + MANIFEST)).status, 404);
    assert.equal((await get("/06-Practice.html")).status,404);
    assert.equal((await get("/00-Open.html")).status,404);
    assert.equal((await get("/scripts/friend-start.cjs")).status, 404);
    assert.equal((await get("/scripts/friend-maintenance.cjs")).status, 404);
    assert.equal((await get("/07-Maintenance.cmd")).status, 404);
    assert.equal((await get("/"+binding)).status,404);
    t.diagnostic("验证 " + built.count + " 个归档文件，" + served.length + " 项网页资源，未创建玩家或连接模型。");
  } finally { await run.close(); }
  assert.equal(fs.existsSync(path.join(root, ".tokengame-private")), false);
  fs.appendFileSync(path.join(root, "web/table/table.js"), "\n// changed");
  assert.throws(() => start.verifyPackage(root), /不匹配/);
});
