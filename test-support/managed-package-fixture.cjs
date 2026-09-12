"use strict";
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), { createHash } = require("node:crypto");
const { PACKAGE_SCHEMA } = require("../src/host/managed-host-package.cjs");
const sha = value => createHash("sha256").update(value).digest("hex");
function root(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-managed-package-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
function fixture(t) {
  const dir = root(t), source = fs.readFileSync(path.join(__dirname, "../src/host/windows-managed-host.cs")), binary = Buffer.from("FAKE BINARY - NOT EXECUTABLE");
  const manifest = { schema: PACKAGE_SCHEMA, platform: "win32", arch: "x64", source_sha256: sha(source), binary_sha256: sha(binary), compiler_sha256: "a".repeat(64) };
  fs.writeFileSync(path.join(dir, "managed-host.cs"), source); fs.writeFileSync(path.join(dir, "managed-host.exe"), binary);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  return { dir, manifest, writeManifest: () => fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest)) };
}
module.exports = { root, fixture, sha };
