"use strict";

// Optional constraint on a single seat's claim. The authority already knows
// which question is pending. No question text, policy or budget goes on the wire.
function validQuestionFilter(params) {
  const always = Object.hasOwn(params, "question_only");
  const scoped = Object.hasOwn(params, "question_only_hand");
  // Skip only this poll's unclaimed work. A hand limit must not hide the
  // first event after the deal. Keep question_only for that next hand.
  if (Object.hasOwn(params, "skip_work")) {
    if (params.skip_work === "session") return !always && !scoped;
    if (scoped || !Number.isSafeInteger(params.skip_work) || params.skip_work < 0) return false;
  }
  if (!always && !scoped) return true;
  return always ? !scoped && params.question_only === true
    : Number.isSafeInteger(params.question_only_hand) && params.question_only_hand > 0;
}

function questionOnlyFor(params, hand) {
  return params.question_only === true || (params.question_only_hand !== undefined && params.question_only_hand === hand);
}

function skipWorkFor(params, hand) {
  return params.skip_work === "session" || (Number.isSafeInteger(hand) && params.skip_work === hand);
}

// Only this minimal accounting receipt can cross the authenticated seat
// boundary instead of an intent. It never reaches a driver or the public log.
function validQuestionSkip(params, receipt) {
  return !!receipt && typeof receipt === "object" && !Array.isArray(receipt) && Object.keys(receipt).length === 5
    && Number.isSafeInteger(receipt.hand_index) && receipt.hand_index >= 0
    && (receipt.reason === "not_requested" ? skipWorkFor(params, receipt.hand_index)
      : receipt.reason === "no_pending_question" && questionOnlyFor(params, receipt.hand_index))
    && [receipt.room_id, receipt.room_binding_id, receipt.seat_id].every(value =>
      typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value));
}

module.exports = { validQuestionFilter, questionOnlyFor, skipWorkFor, validQuestionSkip };
