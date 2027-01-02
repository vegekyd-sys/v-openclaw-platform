import assert from "node:assert/strict";

// The mock keeps the initial card alongside later writes. Only the current
// content element can establish a timestamp, never a superseded initial value.
export function firstVisibleBody(snapshots, cards, chatId, parts) {
  if (cards.length !== 1 || cards[0].chat_id !== chatId) return;
  const current = (message) => {
    let updates;
    try {
      updates = JSON.parse(message.body.content)?.updates;
    } catch {
      return [];
    }
    const keys = ["/elements/content", "/elements/content/content"].filter(
      (key) => updates && Object.hasOwn(updates, key),
    );
    if (keys.length > 1) return [];
    const visible = keys.length
      ? { body: { content: JSON.stringify({ [keys[0]]: updates[keys[0]] }) } }
      : message;
    const text = [...new Set(parts(visible).filter(Boolean))];
    return text.length === 1 ? text : [];
  };
  const [actual] = current(cards[0]);
  return firstStablePrefix(snapshots, cards[0], actual, current);
}

// Only one ACP tool call may contribute evidence. Updates can omit the name
// but must agree on the call id and never contradict its explicit identity.
export function verifiedViewFile(proof, history, accessed) {
  const [call] = proof;
  // agy exposes view_file in the agent definition but currently emits
  // read_file on the ACP wire. Never infer the name from the title or kind.
  const names = new Set(proof.map((x) => x.identity).filter((name) => name !== "unknown"));
  return Boolean(
    call?.call &&
      call.ref &&
      proof.filter((x) => x.call).length === 1 &&
      proof.every((x) => x.ref === call.ref && x.file !== false && x.status !== "failed") &&
      names.size === 1 &&
      (names.has("view_file") || names.has("read_file")) &&
      proof.some((x) => x.file === true) &&
      proof.some((x) => x.status === "completed" && (x.ok || accessed)) &&
      (history.toolOk || (history.tools.length === 0 && history.toolResults === 0)),
  );
}

export function scenarioTurns(standard, context, count) {
  if (!context) return standard;
  assert.equal(context.length, 5);
  assert.equal(count, context.length);
  return context;
}

// Use only the body on the actual final message. A prefix superseded by a
// tool line, correction or another generation cannot establish first text.
export function firstStablePrefix(snapshots, finalMessage, expected, parts) {
  if (!finalMessage?.message_id || !finalMessage.chat_id || !expected) return;
  let first;
  let length = 0;
  for (const { at, message } of snapshots) {
    if (message.message_id !== finalMessage.message_id || message.chat_id !== finalMessage.chat_id)
      continue;
    const current = parts(message).reduce(
      (best, part) => (part && expected.startsWith(part) ? Math.max(best, part.length) : best),
      0,
    );
    if (!current) first = undefined;
    else if (first === undefined || current < length) first = at;
    length = current;
  }
  return length === expected.length ? first : undefined;
}
