"use strict";
const fs = require("node:fs"), path = require("node:path"), { createHash, randomUUID } = require("node:crypto");
const { DeviceState, defaultStateDirectory } = require("./device-state.cjs");
const { agentInstanceOptions, readLaunchEnvironment, managedDirectories } = require("./launch-config.cjs");
const { agentError, UUID } = require("../shared/agent-protocol.cjs");
const { localAbsolute, requireDirectory, readRegular } = require("../host/managed-host-package.cjs");
const { verifyManagedReceipt } = require("../host/windows-managed-transport.cjs");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const failure = () => agentError("agent_maintenance_failed", 503);

// Match run-agent's explicit launch file, including the legacy default A.
// Never infer the state directory from the file's parent or the current shell.
function maintenanceTarget(file) {
  const env = readLaunchEnvironment(file, {});
  const { port, stateDirectory } = agentInstanceOptions(env);
  return { host: env.TOKENGAME_AGENT_HOST, port, stateDirectory: stateDirectory ?? defaultStateDirectory() };
}
function candidate(root, name) {
  if (!name.startsWith("run-") || !UUID.test(name.slice(4))) return null;
  try {
    const directory = requireDirectory(path.join(root, name));
    if (fs.readdirSync(directory).join("\n") !== "managed-receipt.json") return null;
    const file = path.join(directory, "managed-receipt.json");
    if (fs.lstatSync(file).nlink !== 1) return null;
    const bytes = readRegular(file, 128 * 1024);
    const receipt = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    // Both hosts allocate the directory before the supervisor generates its own run ID.
    if (typeof receipt?.run_id !== "string" || !UUID.test(receipt.run_id) || !verifyManagedReceipt(receipt, receipt.run_id)) return null;
    return { name, sha256: sha(bytes) };
  } catch { return null; }
}
function scan(directory, host) {
  const root = path.join(directory, managedDirectories(host).runs);
  try { fs.lstatSync(root); }
  catch (error) { if (error.code === "ENOENT") return { root, names: [], accepted: [] }; throw error; }
  requireDirectory(root);
  const names = []; const handle = fs.opendirSync(root);
  try {
    let entry;
    while ((entry = handle.readSync()) !== null) {
      if (names.length >= 1024) throw failure();
      names.push(entry.name);
    }
  } finally { handle.closeSync(); }
  names.sort();
  return { root, names, accepted: names.map(name => candidate(root, name)).filter(Boolean) };
}
function directoryFor(value) {
  try { return requireDirectory(localAbsolute(value ?? defaultStateDirectory())); }
  catch { throw failure(); }
}
function previewManagedRuns({ stateDirectory, host } = {}) {
  try {
    const directory = directoryFor(stateDirectory), found = scan(directory, host);
    const report = { schema: "tokengold.managed-maintenance.v1", mode: "inspect", used: found.names.length,
      limit: 128, confirmed: found.accepted.length, unconfirmed: found.names.length - found.accepted.length,
      agent_lock_present: !!fs.lstatSync(path.join(directory, "agent.lock"), { throwIfNoEntry: false }) };
    // Hold the exact batch in memory only. Do not archive a different set after the user confirms.
    const expected = sha(JSON.stringify(found));
    return { report, archive: () => archiveManagedRuns({ stateDirectory: directory, host, expected }) };
  } catch { throw failure(); }
}
function inspectManagedRuns(options) { return previewManagedRuns(options).report; }
function archiveManagedRuns({ stateDirectory, host, expected } = {}, dependencies = {}) {
  if (!dependencies || Object.getPrototypeOf(dependencies) !== Object.prototype
    || Object.keys(dependencies).some(k => k !== "rename") || !(dependencies.rename === undefined || typeof dependencies.rename === "function")) throw failure();
  const archiveName = managedDirectories(host).archive;
  const directory = directoryFor(stateDirectory), device = new DeviceState(directory);
  let result, archive, moved = 0;
  const checkOwnership = () => {
    const task = device.readGameTask(); // Also rejects other unresolved seat tasks.
    if (task && task.state !== "owned") throw failure();
  };
  try {
    device.open(); checkOwnership();
    const found = scan(directory, host);
    if (expected !== undefined && sha(JSON.stringify(found)) !== expected) throw failure();
    result = { schema: "tokengold.managed-maintenance.v1", mode: "archive-confirmed", status: "completed",
      scanned: found.names.length, confirmed: found.accepted.length, unconfirmed: found.names.length - found.accepted.length,
      archived_confirmed: 0, archive_relative: null };
    if (found.accepted.length) {
      const parent = requireDirectory(path.join(directory, archiveName), true);
      const id = randomUUID(); archive = path.join(parent, id); fs.mkdirSync(archive, { mode: 0o700 }); requireDirectory(archive);
      result.archive_relative = `${archiveName}/${id}`;
      const fd = fs.openSync(path.join(archive, "plan.json"), "wx", 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ schema: "tokengold.managed-archive.v1", items: found.accepted })); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      for (const item of found.accepted) {
        checkOwnership(); requireDirectory(found.root); requireDirectory(archive);
        if (candidate(found.root, item.name)?.sha256 !== item.sha256) throw failure();
        const source = path.resolve(found.root, item.name), target = path.resolve(archive, item.name);
        if (path.dirname(source) !== found.root || path.dirname(target) !== archive || fs.existsSync(target)) throw failure();
        (dependencies.rename ?? fs.renameSync)(source, target);
        if (fs.existsSync(source) || candidate(archive, item.name)?.sha256 !== item.sha256) throw failure();
        moved++; result.archived_confirmed = moved;
      }
    }
  } catch (error) {
    if (result && archive) result = { ...result, status: "partial_unknown", archived_confirmed: moved };
    else throw error?.agentError ? error : failure();
  } finally { device.close(); }
  return result;
}
module.exports = { maintenanceTarget, previewManagedRuns, inspectManagedRuns, archiveManagedRuns };
