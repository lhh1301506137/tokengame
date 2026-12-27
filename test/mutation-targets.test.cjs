"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const directory = path.join(root, "test-support", "mutations");

const { planMutation } = require("../test-support/mutation-target.cjs");
const checkTarget = (source, needle, replacement) => planMutation(source, needle, replacement).issue;

test("变异位置检查能识别缺失、重复、重叠和无效替换，并允许有意删除", () => {
  assert.equal(checkTarget("a", "", ""), "变异字段缺失");
  assert.equal(checkTarget("a", "z", ""), "找不到原串");
  assert.equal(checkTarget("aba", "a", ""), "原串不唯一");
  assert.equal(checkTarget("aaa", "aa", ""), "原串不唯一");
  assert.equal(checkTarget("a", "a", "$&"), "替换不会改变源文件");
  assert.equal(checkTarget("a", "a", ""), null);
});

test("全部变异规格均有可执行的测试、唯一目标和有效替换（只读预检）", () => {
  const files = fs.readdirSync(directory).filter(name => name.endsWith(".json"));
  assert.ok(files.length > 0);
  const sources = new Map(), errors = [];
  for (const name of files) {
    const spec = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
    const ids = new Set();
    assert.ok(Array.isArray(spec.mutations) && spec.mutations.length, name);
    for (const change of spec.mutations) {
      const ref = name + " / " + change.id;
      if (!change.id || ids.has(change.id)) errors.push(ref + " 标识缺失或重复");
      ids.add(change.id);
      const file = change.test ?? spec.test;
      if (!file || !fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) {
        errors.push(ref + " 缺少对应测试");
      }
      if (!sources.has(change.file)) sources.set(change.file, fs.readFileSync(path.join(root, change.file), "utf8"));
      const issue = checkTarget(sources.get(change.file), change.find ?? change.needle, change.replace ?? change.replacement);
      if (issue) errors.push(ref + " " + issue);
    }
  }
  assert.deepEqual(errors, []);
});

