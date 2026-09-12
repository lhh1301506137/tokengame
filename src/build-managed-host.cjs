#!/usr/bin/env node
"use strict";
const { buildManagedHost } = require("./host/managed-host-package.cjs");
function main(args = process.argv.slice(2)) {
  if (args.length === 0) {
    process.stdout.write("用法：npm run agent:build-host -- <全新绝对目录>（仅构建，不启动 Codex）\n");
    return 0;
  }
  if (args.length !== 1) { process.stderr.write("TokenGold: build_arguments_invalid\n"); return 2; }
  try { const result = buildManagedHost({ directory: args[0] }); process.stdout.write(`TokenGold: managed host built (${result.binary_sha256})\n`); return 0; }
  catch { process.stderr.write("TokenGold: managed_host_build_failed；未启动宿主，部分构建目录保留。\n"); return 1; }
}
if (require.main === module) process.exitCode = main();
module.exports = { main };
