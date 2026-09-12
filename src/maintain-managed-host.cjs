#!/usr/bin/env node
"use strict";
const { inspectManagedRuns, archiveManagedRuns } = require("./agent/managed-maintenance.cjs");
function main(args = process.argv.slice(2)) {
  if (!args.length) { process.stdout.write("用法：npm run agent:maintain -- inspect | archive-confirmed\n默认不操作；归档前请停止Agent，不要删除agent.lock。\n"); return; }
  if (args.length !== 1 || !["inspect", "archive-confirmed"].includes(args[0])) { process.stderr.write("maintenance_arguments_invalid\n"); process.exitCode = 2; return; }
  try {
    const result = args[0] === "inspect" ? inspectManagedRuns() : archiveManagedRuns();
    process.stdout.write(JSON.stringify(result) + "\n");
    if (result.status === "partial_unknown") { process.stderr.write("归档未完整确认，已保留部分批次与剩余记录。请检查，不要自动重试。\n"); process.exitCode = 1; }
  } catch { process.stderr.write("维护未完成：请确认Agent已正常停止、状态目录可读且没有未知任务/残留锁。不要删除锁或任务记录绕过。\n"); process.exitCode = 1; }
}
if (require.main === module) main();
module.exports = { main };
