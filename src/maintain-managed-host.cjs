#!/usr/bin/env node
"use strict";
const { maintenanceTarget, inspectManagedRuns, archiveManagedRuns } = require("./agent/managed-maintenance.cjs");
const { parseLaunchArgs } = require("./agent/launch-config.cjs");
function main(args = process.argv.slice(2)) {
  if (!args.length) { process.stdout.write("npm run agent:maintain -- inspect | archive-confirmed [--config <启动文件绝对路径>]\n不指定文件时仅针对旧版默认助手。先检查，再正常停止助手后手动归档。请勿删除 agent.lock。\n"); return; }
  const parsed = parseLaunchArgs(args.slice(1));
  if (!parsed || !["inspect", "archive-confirmed"].includes(args[0])) { process.stderr.write("maintenance_arguments_invalid\n"); process.exitCode = 2; return; }
  try {
    const target = parsed.config ? maintenanceTarget(parsed.config) : undefined;
    const result = args[0] === "inspect" ? inspectManagedRuns(target) : archiveManagedRuns(target);
    process.stdout.write(JSON.stringify(result) + "\n");
    if (result.status === "partial_unknown") { process.stderr.write("归档未完整确认，已保留部分批次与剩余记录。请检查，不要自动重试。\n"); process.exitCode = 1; }
  } catch { process.stderr.write("维护未完成：请确认Agent已正常停止、状态目录可读且没有未知任务/残留锁。不要删除锁或任务记录绕过。\n"); process.exitCode = 1; }
}
if (require.main === module) main();
module.exports = { main };
