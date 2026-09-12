"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { buildManagedHost, readManagedHostPackage, requireDirectory } = require("../src/host/managed-host-package.cjs");
const { root, fixture, sha } = require("../test-support/managed-package-fixture.cjs");
test("program package checks current source, selected image and exact manifest without executing", t => {
  const f = fixture(t), result = readManagedHostPackage(f.dir);
  assert.equal(result.executable, path.join(f.dir, "managed-host.exe")); assert.equal(result.binary_sha256, f.manifest.binary_sha256);
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ["managed-host.cs", "managed-host.exe", "manifest.json"]);
});
test("malformed, replaced, truncated and forged manifests fail rather than choosing an alternate image", t => {
  for (const mode of ["binary", "source", "source-and-hash", "hash", "extra", "platform", "size", "missing"]) {
    const f = fixture(t);
    if (mode === "binary") fs.appendFileSync(path.join(f.dir, "managed-host.exe"), "changed");
    if (mode.startsWith("source")) fs.appendFileSync(path.join(f.dir, "managed-host.cs"), "changed");
    if (mode === "source-and-hash") { f.manifest.source_sha256 = sha(fs.readFileSync(path.join(f.dir, "managed-host.cs"))); f.writeManifest(); }
    if (mode === "hash") { f.manifest.binary_sha256 = "a".repeat(64); f.writeManifest(); }
    if (mode === "extra") { f.manifest.executable = "other.exe"; f.writeManifest(); }
    if (mode === "platform") { f.manifest.platform = "linux"; f.writeManifest(); }
    if (mode === "size") fs.writeFileSync(path.join(f.dir, "manifest.json"), " ".repeat(8193));
    if (mode === "missing") fs.unlinkSync(path.join(f.dir, "manifest.json"));
    assert.throws(() => readManagedHostPackage(f.dir), { code: "app_server_invalid_configuration" }, mode);
  }
});
test("directory ancestors cannot be links, even when the final image is a regular file", t => {
  const f = fixture(t), parent = root(t), link = path.join(parent, "link");
  fs.symlinkSync(f.dir, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => readManagedHostPackage(link), { code: "app_server_invalid_configuration" });
  assert.throws(() => requireDirectory(path.join(link, "child"), true), { code: "app_server_invalid_configuration" });
  assert.equal(fs.existsSync(path.join(f.dir, "child")), false);
});
test("explicit builder uses fixed source/compiler, bounded hidden invocation and publishes manifest last", { skip: process.platform !== "win32" || process.arch !== "x64" }, t => {
  const parent = root(t), directory = path.join(parent, "build"); let calls = 0;
  const result = buildManagedHost({ directory }, { compile(file, args, options) {
    calls++; assert.match(file, /Framework64\/v4\.0\.30319\/csc\.exe$/u);
    assert.equal(options.shell, false); assert.equal(options.windowsHide, true); assert.equal(options.timeout, 10000);
    assert.ok(args.includes("/warnaserror+")); assert.equal(args.at(-1), path.join(directory, "managed-host.cs"));
    assert.equal(fs.existsSync(path.join(directory, "manifest.json")), false);
    assert.ok(Object.keys(options.env).every(k => ["SystemRoot", "WINDIR", "PATH", "PATHEXT", "TEMP", "TMP"].includes(k)));
    fs.writeFileSync(path.join(directory, "managed-host.exe"), "compiled-fixture");
    return { status: 0, signal: null, stdout: "", stderr: "" };
  } });
  assert.equal(calls, 1); assert.equal(result.binary_sha256, sha("compiled-fixture"));
  const before = fs.readFileSync(path.join(directory, "manifest.json"));
  assert.throws(() => buildManagedHost({ directory }, { compile() { throw Error("must not run"); } }), { code: "app_server_invalid_configuration" });
  assert.deepEqual(fs.readFileSync(path.join(directory, "manifest.json")), before);
});
test("compile failures preserve a partial directory but never produce a usable package", { skip: process.platform !== "win32" || process.arch !== "x64" }, t => {
  const parent = root(t);
  for (const [i, result] of [{ status: 1, signal: null }, { status: 0, signal: null, stdout: "warning" }, { status: 0, signal: "SIGTERM" }, { status: 0, signal: null, error: Error("private compiler failure") }].entries()) {
    const directory = path.join(parent, `failed-${i}`);
    assert.throws(() => buildManagedHost({ directory }, { compile() { return result; } }), { code: "app_server_invalid_configuration" });
    assert.equal(fs.existsSync(directory), true); assert.equal(fs.existsSync(path.join(directory, "manifest.json")), false);
    assert.throws(() => readManagedHostPackage(directory), { code: "app_server_invalid_configuration" });
  }
});
