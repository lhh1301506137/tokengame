"use strict";

const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), "utf8");

// 只处理已验证的 JSON 数据。来源事件、手牌以及待答问题的原文必须保持完整。
// 必要数据本身已超过预算时，留给调用方的最终大小检查拒绝。
function fitModelTimeline(context, maxBytes) {
  const rows = context?.timeline;
  if (!Array.isArray(rows) || !rows.length || jsonBytes(context) <= maxBytes) return context;

  const questionId = context.source_event?.question_event_id;
  const trimmed = { ...context, timeline_truncated: true };
  let size = jsonBytes(trimmed);
  let remaining = rows.length;
  trimmed.timeline = rows.filter(row => {
    if (questionId && row?.event_id === questionId) return true;
    // false 改成 true 本身就少一字节。只有真正舍弃过消息，才允许标为截断。
    if (remaining < rows.length && size <= maxBytes) return true;
    remaining -= 1;
    size -= jsonBytes(row) + (remaining ? 1 : 0); // 非最后一条还省一个逗号。
    return false;
  });
  return remaining === rows.length ? context : trimmed;
}

module.exports = { fitModelTimeline };
