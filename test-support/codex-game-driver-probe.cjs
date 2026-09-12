#!/usr/bin/env node
"use strict";

// Explicit opt-in, one private diagnostic turn, no table/queue/MCP commands.
// This entry is not imported by the Agent or any default game launcher.
const { createCodexGameDriver } = require("../src/host/codex-game-driver.cjs");
const { DeviceState } = require("../src/agent/device-state.cjs");
const { performance } = require("node:perf_hooks");
const { spawn } = require("node:child_process");
const { createCodexAppServerClient } = require("../src/host/codex-app-server-client.cjs");
const { createChildLifecycleObserver } = require("./child-lifecycle-observer.cjs");

function parse(argv) {
  if (!Array.isArray(argv) || argv.some((arg) => typeof arg !== "string")) return null;
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (!["--live-private-ai-test", "--codex", "--cwd", "--config-cwd", "--state-directory"].includes(name)
      || flags.has(name)) return null;
    if (name === "--live-private-ai-test") flags.set(name, true);
    else {
      const value = argv[++i];
      if (!value || value.startsWith("--")) return null;
      flags.set(name, value);
    }
  }
  if (!flags.has("--live-private-ai-test")) return { live: false };
  if (!flags.has("--codex") || !flags.has("--cwd") || !flags.has("--state-directory")) return null;
  return { live: true, stateDirectory: flags.get("--state-directory"), clientOptions: {
    codexExecutable: flags.get("--codex"), cwd: flags.get("--cwd"),
    ...(flags.has("--config-cwd") ? { configCwd: flags.get("--config-cwd") } : {}),
  } };
}

async function runProbe(argv = [], { createDriver = createCodexGameDriver,
  createState = (directory) => new DeviceState(directory), spawnHost = spawn, signal } = {}) {
  const options = parse(argv);
  const base = { schema: "tokengold.codex-driver-probe.v1", real_host_evidence: "not_run",
    table_commands: 0, public_speech_published: false };
  if (!options) return { ...base, status: "invalid_arguments", cleanup_ok: true };
  if (!options.live) return { ...base, status: "disabled", cleanup_ok: true };
  if (signal?.aborted) return { ...base, status: "cancelled", cleanup_ok: true };
  let driver, state, result, cleanupOk = false, stage = "state";
  let connectAttempted = false, testAttempted = false, connected = null;
  const lifecycle = createChildLifecycleObserver();
  const began = performance.now();
  try {
    state = createState(options.stateDirectory);
    state.open();
    stage = "construct";
    driver = createDriver({ clientOptions: options.clientOptions }, {
      taskStore: { load: () => state.readGameTask(), save: (value) => state.saveGameTask(value) },
      clientFactory: (clientOptions) => createCodexAppServerClient(clientOptions, {
        spawn: (...args) => lifecycle.observe(spawnHost(...args)),
      }),
    });
    stage = "connect";
    connectAttempted = true;
    connected = await driver.connect({ signal });
    stage = "private_test";
    testAttempted = true;
    const receipt = await driver.testAiResponse({ signal, timeoutMs: 25_000 });
    result = { ...base, status: "completed", real_host_evidence: "private_terminal_received",
      test_id: receipt.test_id, runtime: receipt.runtime,
      setup_elapsed_ms: receipt.setup_elapsed_ms, response_elapsed_ms: receipt.response_elapsed_ms,
      terminal_received: receipt.terminal_received,
      game_task_persistence: "local_store", tool_isolation: "not_verified" };
    // Full text, native ids, paths and upstream errors never enter the report.
  } catch (error) {
    result = { ...base, status: "failed", stage,
      code: error?.driverError === true ? error.code : "probe_failed",
      real_host_evidence: connectAttempted ? "attempted_no_private_terminal" : "not_run",
      ...(error?.driverError === true && /^app_server_[a-z_]+$/.test(error.host_code)
        ? { host_code: error.host_code } : {}) };
  } finally {
    if (driver) {
      try { cleanupOk = (await driver.close())?.cleanup_ok === true; }
      catch { /* Do not claim success when teardown is unknown. */ }
    } else cleanupOk = true;
    // Keep the lock as a recovery fence if a child might still be alive or
    // persisting its failure fence failed. Never let a second probe race it.
    if (state && cleanupOk) {
      try { state.close(); } catch { cleanupOk = false; }
    }
  }
  // Capture at the cleanup return boundary, then detach. A late exit/close
  // must not retroactively turn this failure into a success.
  const processLifecycle = lifecycle.snapshot();
  lifecycle.detach();
  return { ...result, status: cleanupOk ? result.status : "cleanup_unconfirmed", cleanup_ok: cleanupOk,
    driver_connect_attempted: connectAttempted, private_test_attempted: testAttempted,
    connect_runtime: connected?.runtime ?? null,
    process_lifecycle: processLifecycle,
    elapsed_ms: Math.max(0, Math.round(performance.now() - began)) };
}

async function main(argv = process.argv.slice(2)) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel); process.once("SIGTERM", cancel);
  try {
    const result = await runProbe(argv, { signal: controller.signal });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!["disabled", "completed"].includes(result.status)) process.exitCode = 1;
  } finally {
    process.off("SIGINT", cancel); process.off("SIGTERM", cancel);
  }
}
if (require.main === module) void main();
module.exports = { runProbe };
