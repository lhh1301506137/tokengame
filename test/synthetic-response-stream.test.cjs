"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { responseStream, finalMessage } = require("../test-support/synthetic-response-stream.cjs");
function frames(text) { return text.trim().split("\n\n").map(s => JSON.parse(s.split("\ndata: ")[1])); }
test("合成Responses：文本正常终态和工具调用均有独立完成事件", () => {
  for (const item of [finalMessage(), { type: "function_call", id: "fc_test", call_id: "call_test", name: "exec_command", arguments: '{"cmd":"echo synthetic"}' }]) {
    const frozen = JSON.stringify(item);
    const result = frames(responseStream([item]));
    assert.equal(result.length, 4);
    assert.deepEqual(result.map(r => r.sequence_number), [0, 1, 2, 3]);
    assert.deepEqual(result.map(r => r.type), ["response.created", "response.output_item.added", "response.output_item.done", "response.completed"]);
    assert.equal(result[2].item.type, item.type);
    assert.equal(result[2].item.status, "completed");
    assert.deepEqual(result[3].response.output, [item]);
    assert.equal(JSON.stringify(item), frozen);
  }
});
test("合成Responses：拒绝空输入和无界条数，不生成假通过", () => {
  for (const items of [null, {}, [], Array(9).fill(finalMessage())]) assert.throws(() => responseStream(items));
});
