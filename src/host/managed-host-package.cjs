"use strict";
const fs = require("node:fs"), path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { AppServerFailure } = require("./codex-app-server-client.cjs");

const PACKAGE_SCHEMA = "tokengold.managed-host-package.v1";
const SOURCE = path.join(__dirname, "windows-managed-host.cs");
const COMPILER = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
const plain = value => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const invalid = () => new AppServerFailure("app_server_invalid_configuration");

function localAbsolute(value) {
  if (typeof value !== "string" || value.length > 4096 || value.includes("\0") || !path.isAbsolute(value)
    || (process.platform === "win32" && !/^[A-Za-z]:[\\/]/u.test(value))) throw invalid();
  return path.resolve(value);
}
function requireDirectory(directory, create = false) {
  const resolved = localAbsolute(directory), ancestors = []; let current = resolved;
  for (;;) { ancestors.unshift(current); const parent = path.dirname(current); if (parent === current) break; current = parent; }
  for (const entry of ancestors) {
    let stat;
    try { stat = fs.lstatSync(entry); }
    catch (error) { if (!create || error.code !== "ENOENT") throw invalid(); fs.mkdirSync(entry, { mode: 0o700 }); stat = fs.lstatSync(entry); }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw invalid();
  }
  return resolved;
}
function readRegular(file, cap) {
  requireDirectory(path.dirname(file));
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > cap) throw invalid();
  const fd = fs.openSync(file, "r");
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) throw invalid();
    const buffer = Buffer.alloc(stat.size + 1); let size = 0, count;
    while (size < buffer.length && (count = fs.readSync(fd, buffer, size, buffer.length - size, null)) > 0) size += count;
    if (size !== stat.size) throw invalid();
    return buffer.subarray(0, size);
  } finally { fs.closeSync(fd); }
}
function writeExclusive(file, bytes) {
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function readManagedHostPackage(directory) {
  try {
    const root = requireDirectory(directory);
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readRegular(path.join(root, "manifest.json"), 8192)));
    const hashes = ["source_sha256", "binary_sha256", "compiler_sha256"];
    if (!plain(value) || Object.keys(value).length !== 6 || value.schema !== PACKAGE_SCHEMA || value.platform !== "win32" || value.arch !== "x64"
      || !hashes.every(key => typeof value[key] === "string" && /^[a-f0-9]{64}$/u.test(value[key]))) throw invalid();
    const source = readRegular(path.join(root, "managed-host.cs"), 1024 * 1024);
    const executable = path.join(root, "managed-host.exe");
    if (digest(source) !== value.source_sha256 || digest(readRegular(SOURCE, 1024 * 1024)) !== value.source_sha256
      || digest(readRegular(executable, 32 * 1024 * 1024)) !== value.binary_sha256) throw invalid();
    return Object.freeze({ executable, source_sha256: value.source_sha256, binary_sha256: value.binary_sha256 });
  } catch { throw invalid(); }
}

function buildManagedHost(options, dependencies = {}) {
  if (process.platform !== "win32" || process.arch !== "x64" || !plain(options) || Object.keys(options).length !== 1
    || !Object.hasOwn(options, "directory") || !plain(dependencies) || Object.keys(dependencies).some(k => k !== "compile")
    || !(dependencies.compile === undefined || typeof dependencies.compile === "function")) throw invalid();
  try {
    const directory = localAbsolute(options.directory);
    requireDirectory(path.dirname(directory));
    // Exclusive directory, including on build failure. Never reuse a partial install.
    fs.mkdirSync(directory, { mode: 0o700 }); requireDirectory(directory);
    const source = readRegular(SOURCE, 1024 * 1024);
    const compilerHash = digest(readRegular(COMPILER, 64 * 1024 * 1024));
    writeExclusive(path.join(directory, "managed-host.cs"), source);
    const env = Object.fromEntries(["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
    const compile = dependencies.compile ?? spawnSync;
    const result = compile(COMPILER, ["/nologo", "/warnaserror+", "/target:exe", "/platform:x64", "/r:System.Web.Extensions.dll",
      `/out:${path.join(directory, "managed-host.exe")}`, path.join(directory, "managed-host.cs")],
    { cwd: directory, env, shell: false, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 128 * 1024 });
    if (!result || result.status !== 0 || result.signal !== null || result.error || result.stdout?.trim() || result.stderr?.trim()) throw invalid();
    if (digest(readRegular(COMPILER, 64 * 1024 * 1024)) !== compilerHash || digest(readRegular(SOURCE, 1024 * 1024)) !== digest(source)
      || digest(readRegular(path.join(directory, "managed-host.cs"), 1024 * 1024)) !== digest(source)) throw invalid();
    const manifest = { schema: PACKAGE_SCHEMA, platform: "win32", arch: "x64", source_sha256: digest(source),
      binary_sha256: digest(readRegular(path.join(directory, "managed-host.exe"), 32 * 1024 * 1024)), compiler_sha256: compilerHash };
    writeExclusive(path.join(directory, "manifest.json"), JSON.stringify(manifest) + "\n");
    return readManagedHostPackage(directory);
  } catch { throw invalid(); }
}
module.exports = { PACKAGE_SCHEMA, localAbsolute, requireDirectory, readRegular, readManagedHostPackage, buildManagedHost };
