"use strict";

// 预检与真实执行必须对同一处改动达成一致。向前移动一个字符可识别重叠匹配。
function planMutation(source, needle, replacement) {
  if (typeof needle !== "string" || !needle || typeof replacement !== "string") return { issue: "变异字段缺失" };
  const position = source.indexOf(needle);
  if (position < 0) return { issue: "找不到原串" };
  if (source.indexOf(needle, position + 1) >= 0) return { issue: "原串不唯一" };
  const changed = source.replace(needle, replacement);
  if (changed === source) return { issue: "替换不会改变源文件" };
  return { issue: null, changed };
}

module.exports = { planMutation };
