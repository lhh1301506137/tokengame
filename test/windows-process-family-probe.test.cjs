"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { verifyReceipt } = require("../test-support/windows-process-family-probe.cjs");
function receipt(mode = "family") {
  return { schema: "tokengold.synthetic-process-family.v1", mode, error: null, passed: true,
    root_pid: 100, leaf_pid: mode === "family" ? 200 : 0, assignment_succeeded: mode === "family", assignment_error: mode === "family" ? 0 : 6,
    resumed: mode === "family", root_exit_confirmed: true, root_exit_code: mode === "family" ? 0 : 72,
    before_pids: mode === "family" ? [100, 200, 300, 400] : null, after_root_exit_pids: mode === "family" ? [200, 400] : null,
    final_pids: [], exited_member_pids: mode === "family" ? [100, 200, 300, 400] : [],
    group_empty_confirmed: true, termination_requested: true, handles_closed: true, cleanup_ms: 10 };
}
test("family proof requires membership before and after root exit, not a passing label alone", () => {
  assert.equal(verifyReceipt(receipt(), "family"), true);
  for (const delta of [{ before_pids: [] }, { before_pids: [100, 100] }, { before_pids: [200, 300] },
    { after_root_exit_pids: [100] }, { after_root_exit_pids: [300] }, { final_pids: [200] },
    { before_pids: [100, 200, 300, 400, 500] }, { after_root_exit_pids: [200, 900] },
    { after_root_exit_pids: [200, 200] }, { leaf_pid: 100 }, { leaf_pid: 900 },
    { exited_member_pids: undefined }, { exited_member_pids: [] }, { exited_member_pids: [100, 200, 300] },
    { exited_member_pids: [100, 200, 300, 300] }, { exited_member_pids: [100, 200, 300, 999] },
    { group_empty_confirmed: false }, { termination_requested: false }, { handles_closed: false },
    { root_exit_confirmed: false }, { cleanup_ms: 2000 }, { cleanup_ms: NaN }, { cleanup_ms: "10" },
    { error: "failed" }, { passed: false }, { root_exit_code: 80 }, { resumed: false }]) {
    assert.equal(verifyReceipt({ ...receipt(), ...delta }, "family"), false, JSON.stringify(delta));
  }
});
test("rejected assignment must never be resumed or passed as a successful family cleanup", () => {
  assert.equal(verifyReceipt(receipt("rollback"), "rollback"), true);
  for (const delta of [{ resumed: true }, { assignment_succeeded: true }, { assignment_error: 0 },
    { root_exit_code: 0 }, { before_pids: [100] }, { after_root_exit_pids: [100] },
    { exited_member_pids: [100] }, { exited_member_pids: undefined }])
    assert.equal(verifyReceipt({ ...receipt("rollback"), ...delta }, "rollback"), false);
  assert.equal(verifyReceipt(receipt("rollback"), "family"), false);
  assert.equal(verifyReceipt(receipt(), "rollback"), false);
  assert.equal(verifyReceipt(null, "family"), false);
});
