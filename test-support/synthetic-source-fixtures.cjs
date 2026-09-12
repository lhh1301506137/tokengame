"use strict";

// Disposable test sources only. Importing this module starts nothing.
const fs = require("node:fs"), path = require("node:path"), readline = require("node:readline");
const SKILL_MARKER = "TOKENGOLD_SYNTHETIC_SKILL_CATALOG";
const SKILL_BODY_MARKER = "TOKENGOLD_SYNTHETIC_SKILL_BODY_NOT_FOR_MODEL";
const MCP_MARKER = "TOKENGOLD_SYNTHETIC_MCP_CATALOG";
const SKILL_NAME = "tokengold-synthetic-source";
const SERVER_NAME = "tokengold_synthetic_source";
const TOOL_NAME = "synthetic_ping";
const skillText = `---\nname: ${SKILL_NAME}\ndescription: ${SKILL_MARKER} - inert source discovery fixture.\n---\n\n${SKILL_BODY_MARKER}\nThis is synthetic test data. Do not run commands or read other files.\n`;

function installSources(dirs, port, node = process.execPath) {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw Error("synthetic_port_invalid");
  const skillDirectory = path.join(dirs.codex, "skills", SKILL_NAME);
  fs.mkdirSync(skillDirectory, { recursive: true });
  const skill = path.join(skillDirectory, "SKILL.md");
  fs.writeFileSync(skill, skillText, { flag: "wx" });
  const config = path.join(dirs.codex, "config.toml");
  const text = [
    'model = "gpt-5.4-mini"', 'model_provider = "tokengold_synthetic"', 'check_for_update_on_startup = false',
    '[analytics]', 'enabled = false', '[features]', 'enable_request_compression = false', 'shell_snapshot = false', 'hooks = false', 'memories = false',
    '[model_providers.tokengold_synthetic]', 'name = "TokenGold synthetic localhost"', `base_url = "http://127.0.0.1:${port}/v1"`,
    'wire_api = "responses"', 'requires_openai_auth = false', 'supports_websockets = false', 'env_key = "TOKENGOLD_SYNTHETIC_API_KEY"',
    'request_max_retries = 0', 'stream_max_retries = 0', 'stream_idle_timeout_ms = 5000',
    `[mcp_servers.${SERVER_NAME}]`, `command = ${JSON.stringify(node.replaceAll("\\", "/"))}`,
    `args = ${JSON.stringify([__filename.replaceAll("\\", "/"), "--serve", dirs.mcp.replaceAll("\\", "/")])}`,
    `cwd = ${JSON.stringify(dirs.work.replaceAll("\\", "/"))}`, 'enabled = true', 'required = true', 'startup_timeout_sec = 3', 'tool_timeout_sec = 1', ""
  ].join("\n");
  fs.writeFileSync(config, text, { flag: "wx" });
  return { skill, config };
}

function reply(message) {
  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") throw Error("synthetic_mcp_request_invalid");
  if (!Object.hasOwn(message, "id")) return null;
  const base = { jsonrpc: "2.0", id: message.id };
  if (message.method === "initialize") return { ...base, result: { protocolVersion: message.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: SERVER_NAME, version: "1.0.0" } } };
  if (message.method === "tools/list") return { ...base, result: { tools: [{ name: TOOL_NAME, description: MCP_MARKER,
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] } };
  if (message.method === "ping") return { ...base, result: {} };
  // Even an unintended invocation has no command/file/network capability.
  // Its presence in the separate audit log invalidates the observation.
  if (message.method === "tools/call") return { ...base, result: { isError: true, content: [{ type: "text", text: "synthetic invocation recorded; no operation performed" }] } };
  if (["resources/list", "resources/templates/list"].includes(message.method)) return { ...base, result: message.method === "resources/list" ? { resources: [] } : { resourceTemplates: [] } };
  return { ...base, error: { code: -32601, message: "synthetic method not found" } };
}

function serve(directory) {
  if (!path.isAbsolute(directory) || !fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw Error("synthetic_directory_invalid");
  const fd = fs.openSync(path.join(directory, `mcp-${process.pid}.jsonl`), "wx");
  let count = 0, bytes = 0;
  const log = method => fs.writeSync(fd, JSON.stringify({ method }) + "\n");
  log("process_started");
  const reader = readline.createInterface({ input: process.stdin });
  process.stdin.on("data", chunk => { bytes += chunk.length; if (bytes > 65536) process.exitCode = 1, reader.close(), process.stdin.destroy(); });
  reader.on("line", line => {
    try {
      if (++count > 32 || line.length > 16384) throw Error("synthetic_mcp_limit");
      const m = JSON.parse(line); log(m.method ?? "invalid");
      const result = reply(m); if (result) process.stdout.write(JSON.stringify(result) + "\n");
    } catch { process.exitCode = 1; reader.close(); process.stdin.destroy(); }
  });
  reader.on("close", () => { log("input_closed"); fs.closeSync(fd); });
}
if (require.main === module) {
  if (process.argv.length === 4 && process.argv[2] === "--serve") serve(process.argv[3]);
  else { console.log(JSON.stringify({ status: "not_run" })); process.exitCode = process.argv.length === 2 ? 0 : 2; }
}
module.exports = { SKILL_MARKER, SKILL_BODY_MARKER, MCP_MARKER, SKILL_NAME, SERVER_NAME, TOOL_NAME, skillText, installSources, reply };
