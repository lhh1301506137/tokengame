"use strict";

// Local fixture only. This synthesizes model protocol data; it never calls a
// model or executes the tools named in its input. No default product import.
function responseStream(items, responseId = "resp_synthetic") {
  if (!Array.isArray(items) || items.length < 1 || items.length > 8) throw new TypeError("fixture_items_invalid");
  let sequence = 0;
  const frames = [];
  const emit = (type, fields) => frames.push(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...fields })}\n\n`);
  emit("response.created", { response: { id: responseId, object: "response", status: "in_progress", output: [] } });
  items.forEach((item, index) => {
    const base = { response_id: responseId, output_index: index };
    emit("response.output_item.added", { ...base, item: { ...item, status: "in_progress" } });
    emit("response.output_item.done", { ...base, item: { ...item, status: "completed" } });
  });
  emit("response.completed", { response: { id: responseId, object: "response", status: "completed", output: items,
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } } });
  return frames.join("");
}
function finalMessage(text = '{"decision":{"kind":"public_speech","text":"合成连接已就绪"}}') {
  return { type: "message", id: "msg_synthetic", role: "assistant", phase: "final_answer",
    content: [{ type: "output_text", text, annotations: [] }] };
}
module.exports = { responseStream, finalMessage };
