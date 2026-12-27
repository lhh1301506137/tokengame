"use strict";

// This is also served to the browser. Only exact matches become desktop cues.
// An operator may translate the UI labels without changing the wire vocabulary.
(function publish() {
  const entries = list => Object.freeze(list.map(Object.freeze));
  const questions = entries([
    { id: "read", label: "看局势", text: "搭档，这手怎么看？", meaning: "简析局势" },
    { id: "price", label: "算代价", text: "搭档，继续跟注要多少？", meaning: "解释跟注代价" },
    { id: "bluff", label: "读对手", text: "搭档，你觉得对手在诈唬吗？", meaning: "据行动推测，不装作知道对手牌" },
    { id: "banter", label: "来点吐槽", text: "搭档，来句吐槽？", meaning: "友善调侃刚才的打法" },
  ]);
  const reactions = entries([
    ["👏", "漂亮"], ["😎", "淡定"], ["😂", "笑了"],
    ["🤔", "琢磨"], ["😮", "惊讶"], ["🤝", "握手"],
  ]);
  const styles = entries([
    { id: "natural", label: "自然", description: "有新看法或好梗时接话，没必要时安静观战。" },
    { id: "witty", label: "毒舌牌友", description: "用短促幽默的反差调侃刚才的打法，别攻击玩家，不要重复梗。" },
    { id: "coach", label: "陪练教练", description: "优先指出一个容易忽略的风险，用新手听得懂的话讲原因，不替玩家决定。" },
    { id: "analyst", label: "数据派", description: "优先讲有依据的数字和代价，缺数据就说明不确定，不虚构概率。" },
    { id: "quiet", label: "惜字如金", description: "只在本席提问或牌局出现关键转折时发言，能用一句短话讲完就收住。" },
  ]);
  const insights = entries([
    { id: "off", label: "关闭" },
    { id: "price", label: "跟注成本" },
    { id: "equity", label: "跟注成本和随机对手胜率估算" },
  ]);
  function ownQuestion(payload, seat, player, hand) {
    if (!Number.isSafeInteger(hand) || hand < 1 || typeof seat !== "string" || !seat ||
        typeof player !== "string" || !player || payload?.seat_id !== seat || payload.player_id !== player
        || payload.speaker_type !== "PLAYER" || payload.scope !== "TABLE_PUBLIC"
        || payload.hand_index !== hand) return null;
    return questions.find(item => item.text === payload.text) ?? null;
  }

  // Match a single still-unanswered event against the trusted seat and the public
  // log. Never infer a request from a name, substring or an old timeline entry.
  function pendingQuestion(context) {
    const event = context?.source_event;
    const index = event?.hand_index;
    const id = event?.question_event_id ??
      (event?.source_event_type === "PLAYER_PUBLIC_SPEECH" ? event.source_event_id : undefined);
    if (typeof id !== "string" || !id || id.length > 128 || context?.schema !== "tokengame.seat-ai-context.v1"
        || context.room?.hand_index !== index || context.hand?.status !== "active"
        || !Array.isArray(context.hand.seats) || !Array.isArray(context.timeline)
        || !context.hand.seats.some(seat => seat && seat.id === context.player_id && seat.seat_id === context.seat_id)) return null;
    const entry = context.timeline.slice(-50).find(item => item?.event_id === id);
    if (entry?.type !== "PLAYER_PUBLIC_SPEECH") return null;
    const prompt = ownQuestion(entry.payload, context.seat_id, context.player_id, index);
    return prompt ? { id, prompt } : null;
  }
  // 两种输入方式共用本席投影。只返回固定选项，隐藏或缺失的原文不参与判断。
  function visibleQuestions(view, withSequence = false) {
    const slots = { active: null, waiting: null };
    const seat = view?.viewer_seat_id, hand = view?.room?.hand_index;
    if (!seat || !Number.isSafeInteger(hand) || hand < 1) return slots;
    const me = view.seats?.find(s => s.seat_id === seat);
    if (me?.locally_hidden?.seat || me?.locally_hidden?.player || me?.locally_hidden?.ai) return slots;
    for (const item of view.question_progress ?? []) {
      if (item.state !== "active" && item.state !== "waiting") continue;
      if (!Number.isSafeInteger(item.sequence)) continue;
      const source = view.messages?.findLast(m => m.sequence === item.sequence);
      if (!source || source.hidden || source.speaker_type !== "PLAYER" ||
          (source.channel != null && source.channel !== "TABLE_PUBLIC") ||
          (me?.player_id && me.player_id !== source.player_id) || source.reply_sequence != null ||
          source.seat_id !== seat || source.hand_index !== hand) continue;
      const prompt = questions.find(q => q.text === source.text);
      if (prompt) slots[item.state] = withSequence ? { prompt, sequence: item.sequence } : prompt;
    }
    return slots;
  }
  const api = Object.freeze({ questions, reactions, styles, insights, ownQuestion, pendingQuestion, visibleQuestions });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TokenGoldCompanion = api;
})();
