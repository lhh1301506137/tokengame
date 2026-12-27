"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { root, fixture } = require("../test-support/managed-package-fixture.cjs");
const { DeviceState } = require("../src/agent/device-state.cjs");

// 独立进程用临时状态和启动配置。端口仅作提示，测试不启动监听或宿主。
function run(directory, setup = "", wizard = false) {
  const entry = path.resolve(__dirname, "../src/run-agent.cjs");
  const server = path.resolve(__dirname, "../src/agent/server.cjs");
  const friend = path.resolve(__dirname, "../scripts/friend-ai.cjs");
  const result = spawnSync(process.execPath, ["-e", `
    const { LocalAgent } = require(${JSON.stringify(server)});
    require("node:http").createServer = () => { throw Error("unexpected listener"); };
    ${setup}
    if (${wizard}) {
      const replies = ["1", require("node:path").resolve("agent-launch.json"), "Y"];
      require(${JSON.stringify(friend)}).wizard({
        ask: async () => replies.shift(), say() {}, close() {},
      }).then(code => { process.exitCode = code; });
    } else void require(${JSON.stringify(entry)}).main([]);
  `], {
    cwd: directory, windowsHide: true, encoding: "utf8", timeout: 5000,
    env: { LOCALAPPDATA: directory, HOME: directory, USERPROFILE: directory,
      TOKENGAME_AGENT_STATE_DIRECTORY: directory, TOKENGAME_AGENT_PORT: wizard ? "7810" : "7811" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /tg-managed-package-|DO_NOT_LOG|unexpected listener/);
  assert.match(result.stderr, /这桌先不带 AI/);
  return result.stderr;
}

test("同一目录已有助手时拒绝启动，提示核对原窗口和端口，锁保持原样", t => {
  const directory = root(t), device = new DeviceState(directory);
  device.open();
  try {
    const file = path.join(directory, "agent.lock"), before = fs.readFileSync(file, "utf8");
    const message = run(directory);
    assert.match(message, /^TokenGold Agent: agent_already_running\n/);
    assert.match(message, /状态锁.*可能/);
    assert.match(message, /本次选择 7811/);
    assert.match(message, /原窗口按 Ctrl\+C/);
    assert.match(message, /保留现场.*不要删锁/);
    assert.equal(message.includes(JSON.parse(before).owner), false);
    assert.equal(fs.readFileSync(file, "utf8"), before);
  } finally { device.close(); }
});

test("好友向导启动 B 遇上次遗留的锁，保留原件且只显示所选配置的端口",
  { skip: process.platform !== "win32" || process.arch !== "x64" }, t => {
    const directory = root(t), executable = path.join(directory, "synthetic.exe");
    fs.writeFileSync(executable, "FAKE - NEVER EXECUTE");
    fs.writeFileSync(path.join(directory, "agent-launch.json"), JSON.stringify({
      schema: "tokengold.agent.launch.v2", host: "codex", enable_driver: true, executable,
      cwd: directory, config_cwd: directory, managed_package: fixture(t).dir,
      instance: { port: 7811, state_directory: directory },
    }));
    const lock = path.join(directory, "agent.lock");
    fs.writeFileSync(lock, "DO_NOT_LOG");
    const message = run(directory, "", true);
    assert.match(message, /^TokenGold Agent: agent_already_running\n/);
    assert.match(message, /本次选择 7811/);
    assert.match(message, /原窗口按 Ctrl\+C.*保留现场.*不要删锁/);
    assert.equal(fs.readFileSync(lock, "utf8"), "DO_NOT_LOG");
  });

test("损坏的助手状态不误报为另一助手在运行，不回显私人记录", t => {
  const directory = root(t), file = path.join(directory, "device.json");
  fs.writeFileSync(file, "DO_NOT_LOG");
  const message = run(directory);
  assert.match(message, /^TokenGold Agent: agent_state_unavailable\n/);
  assert.match(message, /目录权限.*不要删锁/);
  assert.doesNotMatch(message, /原窗口|Ctrl\+C/);
  assert.equal(fs.readFileSync(file, "utf8"), "DO_NOT_LOG");
  assert.equal(fs.existsSync(path.join(directory, "agent.lock")), false);
});

test("监听失败只提示核对选定端口，不推断状态锁冲突", t => {
  const message = run(root(t), `
    LocalAgent.prototype.start = async function () {
      throw Object.assign(Error("DO_NOT_LOG"), { agentError: true, code: "agent_listen_failed" });
    };
  `);
  assert.match(message, /^TokenGold Agent: agent_listen_failed\n/);
  assert.match(message, /监听失败/);
  assert.match(message, /本次选择 7811/);
  assert.doesNotMatch(message, /发现助手状态锁|agent_already_running/);
});

test("清理未确认时保留助手锁并提示停止重试，下次启动仍拒绝", t => {
  const directory = root(t), file = path.join(directory, "agent.lock");
  const message = run(directory, `
    LocalAgent.prototype.start = async function () {
      this.device.open();
      this.trackCleanup([async () => ({ cleanup_ok: false })]);
      process.emit("SIGINT");
    };
  `);
  assert.match(message, /^TokenGold Agent: cleanup_failed\n/);
  assert.match(message, /保留现场.*不要删锁.*任务记录.*直接重启/);
  const before = fs.readFileSync(file, "utf8");
  assert.match(run(directory), /^TokenGold Agent: agent_already_running\n/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});
