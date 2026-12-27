"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { desktopHoldemPrompt, desktopGamePrompt } = require("./desktop-table-prompt.cjs");

const TOOL_SERVER = "codex_app";
const PLUGIN_NAME = "codex-app-tools";
const PLUGIN_DESCRIPTOR = ".codex-plugin/plugin.json";
const DEFAULT_HOME = ".codex";
const TOOLS = Object.freeze(["read_thread", "wait_threads", "send_message_to_thread"]);
const LAUNCH_ARGS = ["/d", "/s", "/c", "call", "./scripts/launch_codex_app_tools_mcp.cmd", "./server.mjs"];
const LAUNCH_ENV = new Set(["CODEX_APP_TOOLS_PIPE_PATH", "CODEX_MCP_NODE_PATH", "CODEX_BROWSER_USE_NODE_PATH",
  "CODEX_ELECTRON_RESOURCES_PATH", "CODEX_CLI_PATH", "XDG_CACHE_HOME", "HOME", "USERPROFILE", "LOCALAPPDATA", "PATH"]);
const ordinalVersion = value => value.split(".").map(Number);

function findDesktopTools(env, executable, onRestricted) {
  if (process.platform !== "win32" || typeof env.CODEX_APP_TOOLS_PIPE_PATH !== "string" || !env.CODEX_APP_TOOLS_PIPE_PATH
    || typeof env.CODEX_APP_RUNTIME_CLI_PATH !== "string" || typeof env.SystemRoot !== "string"
    || path.resolve(env.CODEX_APP_RUNTIME_CLI_PATH).toLowerCase() !== path.resolve(executable).toLowerCase()) return null;
  try {
    const cache = path.join(env.CODEX_HOME || path.join(os.homedir(), DEFAULT_HOME), "plugins", "cache", "openai-bundled", PLUGIN_NAME);
    const versions = fs.readdirSync(cache, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name))
      .map(entry => entry.name).sort((a, b) => {
        const left = ordinalVersion(a), right = ordinalVersion(b);
        return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
      });
    for (const version of versions) {
      const directory = path.join(cache, version);
      const file = relative => {
        const absolute = path.join(directory, relative);
        const stat = fs.lstatSync(absolute);
        if (!stat.isFile() || stat.size > 32 * 1024) throw new Error("invalid bundled metadata");
        return JSON.parse(fs.readFileSync(absolute, "utf8"));
      };
      if (!fs.existsSync(path.join(directory, ".mcp.json"))) continue;
      const manifest = file(PLUGIN_DESCRIPTOR);
      const configured = file(".mcp.json").mcpServers?.[TOOL_SERVER];
      if (manifest.name !== PLUGIN_NAME || manifest.author?.name !== "OpenAI") return null;
      if (configured?.enabled === false) {
        onRestricted?.("disabled");
        return null;
      }
      if (Object.hasOwn(configured?.env ?? {}, "CODEX_MCP_PARENT_BINDING_ID")) {
        // Report the restriction only. Never copy a parent binding or select an older plugin.
        onRestricted?.("parent_bound");
        return null;
      }
      if (configured?.command !== "cmd.exe" || JSON.stringify(configured.args) !== JSON.stringify(LAUNCH_ARGS)
        || !Array.isArray(configured.env_vars) || !configured.env_vars.includes("CODEX_APP_TOOLS_PIPE_PATH")
        || !configured.env_vars.every(name => LAUNCH_ENV.has(name))
        || configured.default_tools_approval_mode !== "approve" || configured.tools?.send_message_to_thread?.approval_mode !== "prompt"
        || configured.env?.CODEX_APP_TOOLS_DEFERRED !== "1") return null;
      for (const relative of ["server.mjs", "scripts/launch_codex_app_tools_mcp.cmd"]) {
        if (!fs.lstatSync(path.join(directory, relative)).isFile()) return null;
      }
      return Object.freeze({
        command: path.join(env.SystemRoot, "System32", "cmd.exe"), cwd: directory, args: [...LAUNCH_ARGS],
        enabled: true, enabled_tools: [...TOOLS], env_vars: [...configured.env_vars], env: { CODEX_APP_TOOLS_DEFERRED: "1" },
        default_tools_approval_mode: configured.default_tools_approval_mode, tools: {
          send_message_to_thread: { approval_mode: "prompt" },
        }, startup_timeout_sec: 8, tool_timeout_sec: 8,
      });
    }
  } catch { return null; }
  return null;
}

function createDesktopSessionRelay({ callerId, targetId, request, fail }) {
  const target = Object.freeze({ threadId: targetId, hostId: "local" });

  async function invoke(tool, args, signal) {
    const wire = await request("mcpServer/tool/call", {
      threadId: callerId, server: TOOL_SERVER, tool, arguments: args,
    }, { signal });
    if (!wire || wire.isError === true) fail("app_server_request_rejected");
    if (wire.structuredContent && typeof wire.structuredContent === "object") return wire.structuredContent;
    if (wire.content?.length !== 1 || typeof wire.content[0]?.text !== "string") fail("app_server_protocol_invalid");
    try { return JSON.parse(wire.content[0].text); }
    catch { fail("app_server_protocol_invalid"); }
  }

  async function connect(signal) {
    const observed = await invoke("read_thread", { ...target, includeTurns: false }, signal);
    if (observed?.thread?.id !== targetId || observed.thread.status?.type !== "idle") fail("app_server_thread_writer_busy");
  }

  async function poll(afterCursor, timeoutMs, signal) {
    const result = await invoke("wait_threads", { targets: [{ ...target, ...(afterCursor && { afterCursor }) }], timeoutMs }, signal);
    const view = result?.polls?.[0];
    if (view?.thread?.id !== targetId || typeof view.cursor !== "string" || result.polls.length !== 1) {
      fail("app_server_turn_response_invalid");
    }
    return view;
  }

  async function turn(message, signal, gameplay = false) {
    const before = await poll(null, 0, signal);
    if (before.thread.status?.type !== "idle") fail("app_server_thread_writer_busy");
    const admission = await invoke("send_message_to_thread", { ...target, prompt: message }, signal);
    if (admission?.threadId !== targetId) fail("app_server_turn_start_outcome_unknown");

    let cursor = before.cursor;
    while (!signal.aborted) {
      const view = await poll(cursor, 2000, signal);
      cursor = view.cursor;
      const finished = view.latestTurn;
      if (!finished?.id || finished.id === before.latestTurn?.id) continue;
      if (finished.status === "failed" || finished.status === "interrupted") fail("app_server_turn_failed");
      if (finished.status !== "completed") continue;
      const record = await invoke("read_thread", {
        ...target, includeTurns: true, includeOutputs: true, turnLimit: 2, itemLimit: 36, maxOutputCharsPerItem: 5000,
      }, signal);
      const completed = record?.turns?.find(item => item.id === finished.id);
      const evidence = `<codex_delegation>\n  <source_thread_id>${callerId}</source_thread_id>\n  <input>${message}</input>\n</codex_delegation>`;
      const messages = completed?.items?.filter(item => item.type === "functionCallOutput"
        && item.namespace === TOOL_SERVER && item.name === "send_message_to_thread"
        && item.output?.truncated === false && item.output.text === evidence);
      const final = completed?.items?.findLast(item => item.type === "agentMessage" && item.phase === "final_answer");
      if (record?.thread?.id !== targetId || completed?.status !== "completed" || messages?.length !== 1
        || typeof final?.text !== "string" || !final.text.trim() || final.text.length > 4096
        || view.latestAssistantMessage?.turnId !== completed.id || view.latestAssistantMessage?.text !== final.text) {
        fail("app_server_turn_identity_mismatch");
      }
      // A desktop turn is owned by the app, so the product can discard output
      // on visible tool activity, but cannot cancel or sandbox that app's work.
      if (gameplay && (completed.nextItemCursor || completed.items.some(item =>
        item !== messages[0] && item.type !== "reasoning" && item.type !== "agentMessage"))) {
        fail("app_server_tool_activity_detected");
      }
      return Object.freeze({ turn_id: completed.id, text: final.text });
    }
    fail("app_server_cancelled");
  }
  async function play(context, signal, preferences) {
    const prompt = desktopGamePrompt(context, preferences);
    return prompt === null ? null : turn(prompt, signal, true);
  }
  return Object.freeze({ connect, test: (message, signal) => turn(message, signal), play });
}

module.exports = { findDesktopTools, createDesktopSessionRelay, desktopHoldemPrompt, TOOL_SERVER };
