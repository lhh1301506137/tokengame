"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { launcher } = require("../scripts/package-friends.cjs");
const { MANIFEST, aiPreparationHint } = require("../scripts/friend-start.cjs");

// 只生成单个检查命令和合成清单。牌桌入口不能执行，不打包，不读个人配置。
function fixture(t, missing) {
  const base = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, "tokengold-preflight-"));
  t.after(() => {
    assert.equal(path.dirname(dir), base);
    assert.match(path.basename(dir), /^tokengold-preflight-\w{6}$/);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
  });
  const root = path.join(dir, "好友 体验 & 检查!");
  const items = new Map([
    ["scripts/friend-start.cjs", fs.readFileSync(path.join(__dirname, "../scripts/friend-start.cjs"))],
    ["01-Check.cmd", launcher("check")], ["06-Practice.html", "offline-fixture"],
    ["src/run-beta.cjs", 'throw new Error("unexpected table start");'],
    ["web/table/index.html", "fixture"], ["web/table/table.js", "fixture"],
  ]);
  const lines = [];
  for (const [file, bytes] of items) {
    lines.push(createHash("sha256").update(bytes).digest("hex") + "  " + file);
    if (file === missing) continue;
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), bytes);
  }
  if (missing !== MANIFEST) fs.writeFileSync(path.join(root, MANIFEST), lines.join("\n"));
  return root;
}

function run(root, mode = "node") {
  const windows = process.env.SystemRoot, env = { SystemRoot: windows };
  const viaCmd = mode === "cmd" || mode === "no-node";
  if (viaCmd) {
    env.PATH = [path.join(windows, "System32"), ...(mode === "cmd" ? [path.dirname(process.execPath)] : [])].join(";");
    env.PATHEXT = ".COM;.EXE;.BAT;.CMD";
    env.NODE_OPTIONS = "--require=do-not-load-personal-settings";
  }
  const result = spawnSync(viaCmd ? path.join(windows, "System32/cmd.exe") : process.execPath,
    viaCmd ? ["/d", "/c", "01-Check.cmd"] :
      [...(mode === "no-sqlite" ? ["--no-experimental-sqlite"] : []), "scripts/friend-start.cjs", "check"],
    { cwd: root, env, input: "\r\n", encoding: "utf8", windowsHide: true, timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(fs.existsSync(path.join(root, ".tokengame-private")), false);
  assert.doesNotMatch(result.stdout + result.stderr, /unexpected table start|do-not-load-personal-settings/);
  return result;
}

function assertPlayOptions(output) {
  assert.match(output, /06-Practice\.html.*无需安装.*不用联网/);
  assert.match(output, /手动加入.*HTTPS.*邀请码.*这桌先不带 AI/);
}

test("预检分别提示离线练习、手动加入、本机与异地开桌，以及可跳过的 AI", t => {
  const { stdout, stderr, status } = run(fixture(t));
  assert.equal(status, 0, stderr);
  assertPlayOptions(stdout);
  assert.match(stdout, /SQLite 可用.*未读取钱包或启动服务/);
  assert.match(stdout, /02-Local\.cmd.*两个独立的浏览器个人资料/);
  assert.match(stdout, /HTTPS 转发.*03-Host\.cmd.*不会开启隧道/);
  assert.match(stdout, /可跳过 AI.*未检查宿主.*未调用模型/);
});

test("只有首次准备 Codex 需要编译器，有本人配置时仍能选择检查", () => {
  assert.match(aiPreparationHint("win32", "x64", true), /已找到.*05-AI\.cmd.*配置选 1.*首次准备 Codex 选 2/);
  assert.match(aiPreparationHint("win32", "x64", false), /未找到.*csc\.exe.*首次准备.*已有本人配置.*05-AI\.cmd 选 1/);
  for (const found of [true, false]) {
    assert.match(aiPreparationHint("win32", "x64", found), /Claude Code 选 4.*模型 API 选 6.*无需编译器.*不回显/);
  }
  for (const [platform, arch] of [["win32", "ia32"], ["linux", "x64"]]) {
    assert.match(aiPreparationHint(platform, arch, true), /Windows x64.*x64 版 Node\.js.*仍可手动打牌/);
  }
});

test("SQLite 不可用时保留免安装玩法，不误报开桌通过", {
  skip: !process.allowedNodeEnvironmentFlags.has("--no-experimental-sqlite"),
}, t => {
  const result = run(fixture(t), "no-sqlite");
  assert.equal(result.status, 1);
  assertPlayOptions(result.stdout);
  assert.match(result.stderr, /内置 SQLite.*01-Check\.cmd/);
  assert.doesNotMatch(result.stdout, /检查通过|02-Local|03-Host/);
});

for (const missing of [MANIFEST, "web/table/table.js"]) {
  test(`缺失 ${missing} 时指向完整解压，避免反复重跑或提示检查成功`, t => {
    const result = run(fixture(t, missing));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /完整解压到新的本机目录/);
    assert.doesNotMatch(result.stdout + result.stderr, /检查通过|再运行 01-Check|ENOENT|好友 体验/);
  });
}

test("Windows 双击检查命令的有 Node、无 Node 和缺启动脚本分支", { skip: process.platform !== "win32" }, t => {
  const root = fixture(t);
  const ready = run(root, "cmd");
  assert.equal(ready.status, 0, ready.stdout + ready.stderr);
  assertPlayOptions(ready.stdout);
  assert.match(ready.stdout, /SQLite 可用/);
  assert.equal(ready.stderr, "");
  const missing = run(root, "no-node");
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assertPlayOptions(missing.stdout);
  assert.match(missing.stdout, /本机开桌或使用助手需要 Node\.js 22\.13\.0/);
  assert.doesNotMatch(missing.stdout, /检查通过/);
  assert.equal(missing.stderr, "");
  const incomplete = run(fixture(t, "scripts/friend-start.cjs"), "cmd");
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stdout, /完整解压.*01-Check\.cmd/);
  assert.equal(incomplete.stderr, "");
});
