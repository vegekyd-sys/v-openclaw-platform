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
