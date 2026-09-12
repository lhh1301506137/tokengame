"use strict";
const fs = require("node:fs"), path = require("node:path"), { createHash, randomUUID } = require("node:crypto");
const { DeviceState, defaultStateDirectory } = require("./device-state.cjs");
const { agentError, UUID } = require("../shared/agent-protocol.cjs");
const { localAbsolute, requireDirectory, readRegular } = require("../host/managed-host-package.cjs");
const { verifyManagedReceipt } = require("../host/windows-managed-transport.cjs");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const failure = () => agentError("agent_maintenance_failed", 503);

function candidate(root, name) {
  if (!name.startsWith("run-") || !UUID.test(name.slice(4))) return null;
  try {
    const directory = requireDirectory(path.join(root, name));
    if (fs.readdirSync(directory).join("\n") !== "managed-receipt.json") return null;
    const bytes = readRegular(path.join(directory, "managed-receipt.json"), 128 * 1024);
    const receipt = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!UUID.test(receipt?.run_id) || !verifyManagedReceipt(receipt, receipt.run_id)) return null;
    return { name, sha256: sha(bytes) };
  } catch { return null; }
}
function scan(directory) {
  const root = path.join(directory, "managed-runs");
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
  return { root, names, accepted: names.map(name => candidate(root, name)).filter(Boolean) };
}
function directoryFor(value) {
  try { return requireDirectory(localAbsolute(value ?? defaultStateDirectory())); }
  catch { throw failure(); }
}
function inspectManagedRuns({ stateDirectory } = {}) {
  try {
    const directory = directoryFor(stateDirectory), found = scan(directory);
    return { schema: "tokengold.managed-maintenance.v1", mode: "inspect", used: found.names.length,
      limit: 128, confirmed: found.accepted.length, unconfirmed: found.names.length - found.accepted.length,
      agent_lock_present: fs.existsSync(path.join(directory, "agent.lock")) };
  } catch { throw failure(); }
}
function archiveManagedRuns({ stateDirectory } = {}, dependencies = {}) {
  if (!dependencies || Object.getPrototypeOf(dependencies) !== Object.prototype
    || Object.keys(dependencies).some(k => k !== "rename") || !(dependencies.rename === undefined || typeof dependencies.rename === "function")) throw failure();
  const directory = directoryFor(stateDirectory), device = new DeviceState(directory);
  let result, archive, moved = 0;
  const checkOwnership = () => {
    const task = device.readGameTask(); // Also rejects other unresolved seat tasks.
    if (task && task.state !== "owned") throw failure();
  };
  try {
    device.open(); checkOwnership();
    const found = scan(directory);
    result = { schema: "tokengold.managed-maintenance.v1", mode: "archive-confirmed", status: "completed",
      scanned: found.names.length, confirmed: found.accepted.length, unconfirmed: found.names.length - found.accepted.length,
      archived_confirmed: 0, archive_relative: null };
    if (found.accepted.length) {
      const parent = requireDirectory(path.join(directory, "managed-archive"), true);
      const id = randomUUID(); archive = path.join(parent, id); fs.mkdirSync(archive, { mode: 0o700 }); requireDirectory(archive);
      result.archive_relative = `managed-archive/${id}`;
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
module.exports = { inspectManagedRuns, archiveManagedRuns };
