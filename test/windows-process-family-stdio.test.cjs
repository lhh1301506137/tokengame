"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { verifyReceipt, verifyStdioOutput } = require("../test-support/windows-process-family-probe.cjs");
function sample(mode) {
  const input = "TokenGold-测试🂡\n", challenge = input.slice(0, -1);
  const tail = mode === "stdio-cancel" ? "" : `${mode === "stdio-eof" ? "EOF" : "POST"}:${challenge}\n`;
  const stdout = `OUT:${challenge}\n${tail}`, stderr = `ERR:${challenge}\n${tail}`;
  const r = { schema: "tokengold.synthetic-process-family.v1", mode, error: null, passed: true,
    root_pid: 100, leaf_pid: 200, assignment_succeeded: true, assignment_error: 0, resumed: true,
    root_exit_confirmed: true, root_exit_code: mode === "stdio-cancel" ? 73 : 0,
    before_pids: [100, 200, 300, 400], after_root_exit_pids: mode === "stdio-cancel" ? null : mode === "stdio-eof" ? [] : [200, 300],
    final_pids: [], exited_member_pids: [100, 200, 300, 400], group_empty_confirmed: true,
    termination_requested: true, handles_closed: true, cleanup_ms: 10, alive_at_cancel: mode === "stdio-cancel",
    leaf_exit_code: mode === "stdio-eof" ? 0 : 259,
    stdio: { input_eof: true, stdout_eof: true, stderr_eof: true, pumps_joined: true, errors: [],
      input_bytes: Buffer.byteLength(input), stdout_bytes: Buffer.byteLength(stdout), stderr_bytes: Buffer.byteLength(stderr) } };
  return { r, input, stdout, stderr };
}
for (const mode of ["stdio-eof", "stdio-orphan", "stdio-cancel"]) {
  test(`${mode} requires caller-observed Unicode payload, both EOFs, and the owned group proof`, () => {
    const { r, input, stdout, stderr } = sample(mode);
    assert.equal(verifyStdioOutput(r, mode, input, stdout, stderr), true);
    for (const delta of [{ passed: false }, { final_pids: [200] }, { exited_member_pids: [100] }, { cleanup_ms: 2000 }, { handles_closed: false }, { stdio: null }])
      assert.equal(verifyStdioOutput({ ...r, ...delta }, mode, input, stdout, stderr), false, JSON.stringify(delta));
    for (const delta of [{ input_eof: false }, { stdout_eof: false }, { stderr_eof: false }, { pumps_joined: false },
      { errors: ["broken"] }, { input_bytes: 0 }, { stdout_bytes: 0 }, { stderr_bytes: NaN }])
      assert.equal(verifyStdioOutput({ ...r, stdio: { ...r.stdio, ...delta } }, mode, input, stdout, stderr), false, JSON.stringify(delta));
    for (const [out, err] of [["", stderr], [stdout, ""], [stdout + "x", stderr], [stdout.replace("🂡", "?"), stderr], [stdout, stderr + "late\n"],
      [stdout.replace("OUT", "BAD"), stderr], [stdout, stderr.replace("ERR", "BAD")]])
      assert.equal(verifyStdioOutput(r, mode, input, out, err), false);
    assert.equal(verifyStdioOutput(r, mode, "old\n", stdout, stderr), false);
    assert.equal(verifyStdioOutput(r, mode, "a\nb\n", stdout, stderr), false);
  });
}
test("EOF, live cancellation, and a surviving output holder are distinct scenarios", () => {
  const eof = sample("stdio-eof").r, cancel = sample("stdio-cancel").r, orphan = sample("stdio-orphan").r;
  assert.equal(verifyReceipt({ ...eof, leaf_exit_code: 80 }, "stdio-eof"), false);
  assert.equal(verifyReceipt({ ...eof, after_root_exit_pids: [200] }, "stdio-eof"), false);
  assert.equal(verifyReceipt({ ...cancel, alive_at_cancel: false }, "stdio-cancel"), false);
  assert.equal(verifyReceipt({ ...cancel, root_exit_code: 0 }, "stdio-cancel"), false);
  assert.equal(verifyReceipt({ ...orphan, after_root_exit_pids: [] }, "stdio-orphan"), false);
  assert.equal(verifyReceipt({ ...orphan, after_root_exit_pids: [900] }, "stdio-orphan"), false);
});
