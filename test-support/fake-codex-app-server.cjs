"use strict";

const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { createCodexAppServerClient } = require("../src/host/codex-app-server-client.cjs");
const ROOT = path.resolve(__dirname, "..");
const EXECUTABLE = path.resolve(ROOT, "test-support", "fake-codex.exe");

function fixture(handler = () => {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kills = [];
  child.closed = false;
  child.kill = (signal = "SIGTERM") => {
    child.kills.push(signal);
    if (!child.closed) {
      child.closed = true;
      queueMicrotask(() => child.emit("close", 0, signal === "SIGTERM" ? null : signal));
    }
    return true;
  };
  const messages = [], spawns = [];
  let input = "";
  const api = {
    child, messages, spawns,
    respond(id, result) { child.stdout.write(`${JSON.stringify({ id, result })}\n`); },
    reject(id) { child.stdout.write(`${JSON.stringify({ id, error: { code: -1, message: "hidden" } })}\n`); },
    notify(method, params) { child.stdout.write(`${JSON.stringify({ method, params })}\n`); },
    raw(value) { child.stdout.write(value); },
  };
  child.stdin.on("data", (chunk) => {
    input += chunk.toString("utf8");
    let newline;
    while ((newline = input.indexOf("\n")) !== -1) {
      const line = input.slice(0, newline);
      input = input.slice(newline + 1);
      if (line === "") continue;
      const message = JSON.parse(line);
      messages.push(message);
      handler(message, api);
    }
  });
  api.spawn = (executable, args, options) => {
    spawns.push({ executable, args, options });
    return child;
  };
  api.client = (options = {}) => createCodexAppServerClient({
    codexExecutable: EXECUTABLE, cwd: ROOT,
    requestTimeoutMs: 200, turnTimeoutMs: 200, cleanupTimeoutMs: 100, ...options,
  }, { spawn: api.spawn });
  return api;
}
function initialize(message, f) {
  // Failure tests intercept this fixed fresh-task operation before the helper.
  if (message.method === "thread/name/set") f.respond(message.id, {});
  if (message.method === "initialize") f.respond(message.id, {
    codexHome: ROOT, platformFamily: process.platform === "win32" ? "windows" : "unix",
    platformOs: process.platform, userAgent: "fake-codex-app-server/0.145.0",
  });
}
function threadResult(id, model = "gpt-test", effort = "high") {
  return { thread: { id, ephemeral: false, historyMode: "legacy" }, model, modelProvider: "openai", reasoningEffort: effort };
}
module.exports = { fixture, initialize, threadResult, ROOT, EXECUTABLE };
