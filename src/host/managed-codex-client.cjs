"use strict";
const fs = require("node:fs"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createCodexAppServerClient, AppServerFailure, SOURCE_POLICY_APP_SERVER_ARGS } = require("./codex-app-server-client.cjs");
const { createManagedTransport } = require("./windows-managed-transport.cjs");
const { localAbsolute, requireDirectory, readManagedHostPackage } = require("./managed-host-package.cjs");
const plain = x => x !== null && typeof x === "object" && Object.getPrototypeOf(x) === Object.prototype;
const invalid = () => new AppServerFailure("app_server_invalid_configuration");
function checkedPackage(directory) {
  try { return readManagedHostPackage(directory); }
  catch { throw new AppServerFailure("app_server_managed_package_unavailable"); }
}
const contains = (a, b) => { const rel = path.relative(a, b); return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`)); };

function createManagedClientFactory(options, dependencies = {}) {
  if (!plain(options) || Object.keys(options).length !== 3 || !plain(options.env)
    || !Object.entries(options.env).every(([k, v]) => k && !/[=\0]/u.test(k) && typeof v === "string" && !v.includes("\0"))
    || !plain(dependencies) || Object.keys(dependencies).some(k => k !== "spawn")
    || !(dependencies.spawn === undefined || typeof dependencies.spawn === "function")) throw invalid();
  const packageDirectory = localAbsolute(options.packageDirectory), runRoot = localAbsolute(options.runRoot);
  if (contains(packageDirectory, runRoot) || contains(runRoot, packageDirectory)) throw invalid();
  const env = Object.fromEntries(Object.entries(options.env).filter(([k]) => !k.toUpperCase().startsWith("TOKENGAME_")));
  const spawn = dependencies.spawn;
  return clientOptions => {
    // Executed by driver.connect, never by driver construction or status().
    if (!plain(clientOptions) || clientOptions.sourcePolicy !== "disable_local_candidate") throw invalid();
    const executable = localAbsolute(clientOptions.codexExecutable), cwd = localAbsolute(clientOptions.configCwd ?? clientOptions.cwd);
    const installed = checkedPackage(packageDirectory);
    let used = false;
    return createCodexAppServerClient(clientOptions, { spawn(file, args, config) {
      if (used || path.resolve(file) !== executable || !Array.isArray(args) || args.length !== SOURCE_POLICY_APP_SERVER_ARGS.length
        || !SOURCE_POLICY_APP_SERVER_ARGS.every((v, i) => v === args[i]) || path.resolve(config?.cwd ?? "") !== cwd
        || config?.shell !== false || config.windowsHide !== true || !Array.isArray(config.stdio)
        || config.stdio.length !== 3 || !config.stdio.every(v => v === "pipe")) throw invalid();
      used = true;
      const current = checkedPackage(packageDirectory);
      if (current.binary_sha256 !== installed.binary_sha256) throw invalid();
      try {
        requireDirectory(runRoot, true);
        if (fs.readdirSync(runRoot).length >= 128) throw new AppServerFailure("app_server_managed_capacity");
        const directory = path.join(runRoot, `run-${randomUUID()}`);
        fs.mkdirSync(directory, { mode: 0o700 }); requireDirectory(directory);
        const transport = createManagedTransport({ supervisor: current.executable, executable, cwd, proofDirectory: directory,
          args: [...SOURCE_POLICY_APP_SERVER_ARGS], env }, spawn ? { spawn } : {});
        // The caller's cwd was already proven path-equivalent above. Pass the
        // same canonical spelling to the strict transport, not C:/ vs C:\ aliases.
        return transport.spawn(executable, args, { ...config, cwd });
      } catch (error) {
        if (error instanceof AppServerFailure && error.code === "app_server_managed_capacity") throw error;
        throw invalid();
      }
    } });
  };
}
module.exports = { createManagedClientFactory };
