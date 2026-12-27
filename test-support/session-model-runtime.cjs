"use strict";
// 合成宿主的进程和协议。保留真实游戏驱动、账户隔离和额度路径，不具备启动外部 CLI 的能力。
const { configuredDriverFactory } = require("../src/run-agent.cjs");
const { fixture, initialize, threadResult, ROOT, EXECUTABLE } = require("./fake-codex-app-server.cjs");
const fallback = { model: "device-default", modelProvider: "local", reasoningEffort: "low" };
function makeRuntime(source, configure = configuredDriverFactory, createClient) {
  const state = { settings: { model: "chat-model", modelProvider: "local", reasoningEffort: "high" },
    replyId: source, turns: [], fallback: false, rejectRead: false, starts: 0, paid: 0, messages: [] };
  const clientFactory = options => {
    const f = fixture((m, api) => {
      initialize(m, api);
      state.messages.push(m);
      const p = m.params;
      if (m.method === "thread/read") {
        if (state.rejectRead) api.reject(m.id);
        else api.respond(m.id, { thread: { id: state.replyId, ...state.settings, name: state.sourceTitle ?? null, turns: state.turns,
          cwd: state.sourceCwd ?? ROOT, status: { type: state.sourceStatus ?? "idle" },
          preview: "private-source-preview", path: "private-source-path" } });
      }
      if (m.method === "config/read") api.respond(m.id, { origins: {}, config: { features: { plugins: false, remote_plugin: false },
        model_reasoning_effort: state.readEffort ? state.readEffort() : state.localEffort ?? null } });
      if (m.method === "skills/list") api.respond(m.id, { data: [{ cwd: ROOT, skills: [], errors: [] }] });
      if (m.method === "thread/start" || m.method === "thread/resume") {
        if (m.method === "thread/resume" && state.writerThread) {
          api.raw(`${JSON.stringify({ id: m.id, error: {
            code: -32600, message: `thread ${state.writerThread} already has an active writer`,
          } })}\n`);
          return;
        }
        const forgetEffort = m.method === "thread/resume" && state.legacyResume
          && (!p.config.model_reasoning_effort || state.ignoreEffort);
        const actual = state.fallback ? fallback : { model: p.model ?? fallback.model,
          modelProvider: p.modelProvider ?? fallback.modelProvider,
          reasoningEffort: forgetEffort ? null : (p.config.model_reasoning_effort ?? state.localEffort ?? fallback.reasoningEffort) };
        const id = p.threadId ?? "game-" + ++state.starts;
        api.respond(m.id, { ...threadResult(id, actual.model, actual.reasoningEffort), modelProvider: actual.modelProvider });
      }
      if (m.method === "thread/unsubscribe") api.respond(m.id, { status: "unsubscribed" });
      if (m.method === "turn/start") {
        const id = "turn-" + ++state.paid;
        state.inspect?.(p);
        api.respond(m.id, { turn: { id } });
        const finish = (text = state.text ?? "模拟响应", threadId = p.threadId) => {
          // 仅在首个结构化牌局回复完成前插入协议事件。私测照常完成，错误由真实客户端产生。
          if (p.outputSchema && state.changeSourcesBeforeReply) {
            state.changeSourcesBeforeReply = false;
            state.sourceChanges = (state.sourceChanges ?? 0) + 1;
            state.sourceDiagnostics = () => client.localDiagnostics().source_change;
            api.notify("skills/changed", {});
          }
          api.notify("turn/completed", { threadId, turn: { id, status: "completed", items: [{
            type: "agentMessage", id: "answer", phase: "final_answer",
            text: p.outputSchema ? JSON.stringify({ decision: state.decide?.(p) ?? { kind: "public_speech", text } }) : text,
          }] } });
        };
        if (state.holdReply) state.releaseReply = finish;
        else finish();
      }
    });
    f.child.stdin.once("finish", () => {
      if (!f.child.closed) { f.child.closed = true; queueMicrotask(() => f.child.emit("close", 0, null)); }
    });
    const config = { ...options, requestTimeoutMs: 2000, turnTimeoutMs: 25_000 };
    // 好友包的驱动和客户端必须来自同一份模块，保留 AppServerFailure 的类型判断。
    const client = createClient
      ? createClient({ codexExecutable: EXECUTABLE, cwd: ROOT, cleanupTimeoutMs: 100, ...config }, { spawn: f.spawn })
      : f.client(config);
    return client;
  };
  const factory = configure({ TOKENGAME_AGENT_CODEX: "1", TOKENGAME_CODEX_EXECUTABLE: EXECUTABLE,
    TOKENGAME_CODEX_CWD: ROOT }, ROOT, { clientFactory });
  return { state, factory };
}
module.exports = { makeRuntime, fallback, ROOT };
