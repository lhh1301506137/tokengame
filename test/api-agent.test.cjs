"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const {
  DEFAULT_API_AGENT_PORT,
  apiStateDirectory,
  helpText,
  resolveApiConfig,
  createApiDriverFactory,
  main,
} = require("../src/run-api-agent.cjs");

const ENDPOINT = "https://api.example.test/v1/chat/completions";
const MODEL = "test-model-1";
const API_KEY = "tok-synth-key-88";

function makeBufferStream() {
  let out = "";
  const stream = new PassThrough();
  stream.on("data", chunk => { out += chunk.toString("utf8"); });
  return { stream, text: () => out };
}

function makeFakeTty() {
  const stdin = new PassThrough();
  const rawModes = [];
  stdin.isTTY = true;
  stdin.isRaw = false;
  stdin.setRawMode = mode => {
    rawModes.push(mode);
    stdin.isRaw = mode;
  };
  return { stdin, rawModes };
}

test("--help 输出关键说明且不启动服务；拒绝命令行参数传配置或密钥", async () => {
  const stdout = makeBufferStream();
  const stderr = makeBufferStream();
  let started = false;
  class StubAgent {
    start() { started = true; }
    stop() { return { cleanup_ok: true }; }
  }

  const helpRes = await main({ argv: ["--help"], stdout: stdout.stream, stderr: stderr.stream, AgentClass: StubAgent, installSignals: false });
  assert.equal(helpRes.exitCode, 0);
  assert.equal(started, false);
  const text = stdout.text();
  assert.equal(text, helpText());
  for (const snippet of ["计费", "消耗", "请求头", "白名单", "Ctrl+C", "TOKENGOLD_API_URL", "TOKENGOLD_API_MODEL", "TOKENGOLD_API_KEY", "127.0.0.1:7812"]) {
    assert.equal(text.includes(snippet), true, `missing ${snippet}`);
  }

  const badArgRes = await main({
    argv: [`--api-key=${API_KEY}`],
    stdout: stdout.stream,
    stderr: stderr.stream,
    AgentClass: StubAgent,
    installSignals: false,
  });
  assert.equal(badArgRes.ok, false);
  assert.equal(badArgRes.code, "api_cli_args_forbidden");
  assert.equal(stderr.text().includes(API_KEY), false);
  assert.equal(started, false);
});

test("无终端缺环境变量时拒绝且绝不读取无关应用的 Key", async () => {
  const stdin = new PassThrough();
  stdin.isTTY = false;
  const stdout = makeBufferStream();

  await assert.rejects(() => resolveApiConfig({
    env: { OPENAI_API_KEY: "sk-other-app-key", ANTHROPIC_API_KEY: "sk-ant-other" },
    stdin,
    stdout: stdout.stream,
  }), err => {
    assert.equal(err.code, "api_missing_config");
    assert.equal(err.message.includes("TOKENGOLD_API_URL"), true);
    assert.equal(err.message.includes("TOKENGOLD_API_KEY"), true);
    return true;
  });
});

test("交互式终端逐项输入：密钥零回显并恢复终端模式，Ctrl+C 立即退出并恢复终端", async () => {
  // 1) 完整交互输入。
  const tty = makeFakeTty();
  const stdout = makeBufferStream();
  const responses = [`${ENDPOINT}\n`, `${MODEL}\n`, `${API_KEY}\r`];
  let step = 0;
  stdout.stream.on("data", chunk => {
    const text = chunk.toString("utf8");
    if (step === 0 && text.includes("HTTPS")) { step = 1; tty.stdin.write(responses[0]); }
    else if (step === 1 && text.includes("模型名称")) { step = 2; tty.stdin.write(responses[1]); tty.rawModes.length = 0; }
    else if (step === 2 && text.includes("API 密钥")) { step = 3; tty.stdin.write(responses[2]); }
  });

  const config = await resolveApiConfig({ env: {}, stdin: tty.stdin, stdout: stdout.stream });
  assert.deepEqual(config, { endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY });
  assert.equal(stdout.text().includes(API_KEY), false);
  assert.deepEqual(tty.rawModes, [true, false]);
  assert.equal(tty.stdin.isRaw, false);

  // 2) 输入密钥时按 Ctrl+C 取消并恢复终端。
  const cancelTty = makeFakeTty();
  const cancelOut = makeBufferStream();
  cancelOut.stream.on("data", chunk => {
    if (chunk.toString("utf8").includes("API 密钥")) {
      cancelTty.stdin.write("part\u0003");
    }
  });
  await assert.rejects(() => resolveApiConfig({
    env: { TOKENGOLD_API_URL: ENDPOINT, TOKENGOLD_API_MODEL: MODEL },
    stdin: cancelTty.stdin,
    stdout: cancelOut.stream,
  }), { code: "api_input_cancelled" });
  assert.equal(cancelOut.text().includes("part"), false);
  assert.deepEqual(cancelTty.rawModes, [true, false]);
  assert.equal(cancelTty.stdin.isRaw, false);

  // 3) 无 setRawMode 或无法启用 raw 模式时拒绝输入密钥。
  const noRawTty = new PassThrough();
  noRawTty.isTTY = true;
  await assert.rejects(() => resolveApiConfig({
    env: { TOKENGOLD_API_URL: ENDPOINT, TOKENGOLD_API_MODEL: MODEL },
    stdin: noRawTty,
    stdout: makeBufferStream().stream,
  }), { code: "api_tty_required" });

  const throwingRawTty = new PassThrough();
  throwingRawTty.isTTY = true;
  throwingRawTty.isRaw = false;
  throwingRawTty.setRawMode = () => { throw new Error("ENOTTY"); };
  await assert.rejects(() => resolveApiConfig({
    env: { TOKENGOLD_API_URL: ENDPOINT, TOKENGOLD_API_MODEL: MODEL },
    stdin: throwingRawTty,
    stdout: makeBufferStream().stream,
  }), { code: "api_tty_required" });

  const noopRawTty = new PassThrough();
  noopRawTty.isTTY = true;
  noopRawTty.isRaw = false;
  noopRawTty.setRawMode = () => {};
  await assert.rejects(() => resolveApiConfig({
    env: { TOKENGOLD_API_URL: ENDPOINT, TOKENGOLD_API_MODEL: MODEL },
    stdin: noopRawTty,
    stdout: makeBufferStream().stream,
  }), { code: "api_tty_required" });
});

test("启动接线：独立端口 7812 与 api 状态目录，驱动工厂独立且不自动私测，日志不泄露密钥或端点", async () => {
  assert.equal(DEFAULT_API_AGENT_PORT, 7812);
  assert.equal(path.basename(apiStateDirectory()), "api");

  let fetchCalls = 0;
  const fetchImpl = async () => { fetchCalls += 1; return new Response("{}", { status: 200 }); };
  const factory = createApiDriverFactory({ endpoint: ENDPOINT, model: MODEL, apiKey: API_KEY }, { fetchImpl });
  assert.equal(factory.apiCompanion, true);
  assert.equal(factory.gameSessions, undefined);
  const d1 = factory();
  const d2 = factory();
  assert.notEqual(d1, d2);
  await d1.connect();
  assert.equal(d1.status().state, "ready");
  assert.equal(d2.status().state, "idle");
  await d1.close();
  await d2.close();

  const captured = [];
  class FakeLocalAgent {
    constructor(instance, deps) {
      this.instance = instance;
      this.deps = deps;
      this.origin = `http://127.0.0.1:${instance.port}`;
      captured.push(this);
    }
    async start() { return { origin: this.origin }; }
    async stop() { return { cleanup_ok: true }; }
  }

  const stdout = makeBufferStream();
  const stderr = makeBufferStream();
  const res = await main({
    argv: [],
    env: { TOKENGOLD_API_URL: ENDPOINT, TOKENGOLD_API_MODEL: MODEL, TOKENGOLD_API_KEY: API_KEY },
    stdout: stdout.stream,
    stderr: stderr.stream,
    fetchImpl,
    AgentClass: FakeLocalAgent,
    installSignals: false,
  });
  assert.equal(res.ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].instance.port, 7812);
  assert.equal(path.basename(captured[0].instance.stateDirectory), "api");
  assert.equal(captured[0].deps.driverFactory.apiCompanion, true);
  assert.equal(captured[0].deps.driverFactory.gameSessions, undefined);
  assert.equal(fetchCalls, 0);
  assert.equal(stdout.text().includes("http://127.0.0.1:7812"), true);
  assert.equal(stdout.text().includes(API_KEY), false);
  assert.equal(stdout.text().includes(ENDPOINT), false);
  assert.equal(stderr.text(), "");
  await res.stop();
});
