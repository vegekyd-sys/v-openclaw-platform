import assert from "node:assert/strict";

// CardKit has one sequence per card, including note, settings, body and
// whole-card writes. Keep the counter out of the visible card and snapshots.
const lastSequence = new WeakMap();
function checkSequence(card, { sequence }) {
  assert(
    card && Number.isSafeInteger(sequence) && sequence > (lastSequence.get(card) ?? 0),
    "missing or stale CardKit sequence",
  );
}

// The shared fake stores unknown operations for diagnostics. Materialize the
// two CardKit action types here so the final rendered body is an independent check.
export function applyCardBatch(card, b) {
  checkSequence(card, b);
  assert(b.sequence >= 2 && b.uuid);
  const actions = JSON.parse(b.actions);
  assert([2, 3].includes(actions.length));
  const updates = { ...card.updates };
  const seen = [];
  for (const { action, params } of actions) {
    if (action === "update_element") {
      const { element_id: id, element } = params;
      assert(
        ["content", "note"].includes(id) &&
          element.tag === "markdown" &&
          element.element_id === id &&
          typeof element.content === "string",
      );
      delete updates["/elements/" + id + "/content"];
      updates["/elements/" + id] = element;
      seen.push(id);
    } else {
      assert.equal(action, "partial_update_setting");
      assert.equal(params.settings.config.streaming_mode, false);
      assert.equal(typeof params.settings.config.summary.content, "string");
      updates["/settings"] = params.settings;
      seen.push("settings");
    }
  }
  assert.deepEqual(
    seen,
    actions.length === 3 ? ["content", "note", "settings"] : ["note", "settings"],
  );
  card.updates = updates;
  lastSequence.set(card, b.sequence);
}
// Present one current value for the same element even if the transport
// alternates streamed text (…/content/content) with whole-element PUTs.
// Snapshots taken before a later edit remain unchanged.
export function watchCards(fake) {
  const handle = fake.handle.bind(fake);
  const perMessage = new Map();
  let batches = 0;
  fake.handle = (method, url, b, q) => {
    const match = url.match(/^\/open-apis\/cardkit\/v1\/cards\/([^/]+)(\/.*)?$/);
    if (!match || method === "GET") return handle(method, url, b, q);
    const [, id, tail = ""] = match;
    const current = fake.cards.get(id);
    checkSequence(current, b);
    // The shared fake materializes snapshots synchronously from its card map.
    // Stage updates on a copy, so a rejected retry cannot erase a prior write.
    const card = structuredClone(current);
    const batch = tail === "/batch_update" && method === "POST";
    if (batch) applyCardBatch(card, b);
    const element = tail.match(/^\/elements\/(content|note)(\/content)?$/);
    if (element && card?.updates && (method === "PUT" || method === "PATCH")) {
      delete card.updates["/elements/" + element[1] + (element[2] ? "" : "/content")];
    }
    const before = fake.snapshots.length;
    fake.cards.set(id, card);
    let accepted = false;
    try {
      const result = handle(method, url, b, q);
      if (result.code !== 0) return result;
      // A whole-card update may have replaced the object in the shared fake.
      lastSequence.set(fake.cards.get(id), b.sequence);
      if (batch) {
        batches++;
        for (let i = before; i < fake.snapshots.length; i++) {
          const key = fake.snapshots[i].message.message_id;
          const positions = perMessage.get(key) ?? [];
          positions.push(i);
          perMessage.set(key, positions);
        }
      }
      accepted = true;
      return result;
    } finally {
      if (!accepted) {
        fake.cards.set(id, current);
        fake.snapshots.length = before;
      }
    }
  };
  return (messageId, from = 0, to = fake.snapshots.length) =>
    messageId === undefined
      ? batches
      : (perMessage.get(messageId) ?? []).filter((i) => from <= i && i < to).length;
}

// The V adapter may send public work commentary through streamText before
// onPartialReply runs. It can also timestamp raw text before cleanup. Treat
// reversed or incomplete records as unclassified. Never clamp them to zero.
export function classifyTiming(t) {
  const phases = [t.sent, t.received, t.runStart, t.firstAnswerToken, t.firstAnswerPush, t.end];
  if (!phases.every(Number.isFinite)) return "incomplete";
  if (t.firstAnswerPush < t.firstAnswerToken) return "push-before-token";
  if (phases.some((v, i) => i > 0 && v < phases[i - 1])) return "out-of-order";
  return "ordered";
}

// A push is logged on completion. An earlier progress push cannot be
// attributed to a body that was only applied later, even on the same card.
export function corroboratePush(t, bodyAt, lowerBound = t.firstAnswerToken) {
  const timing = classifyTiming(t);
  if (timing !== "ordered") return timing;
  if (!Number.isFinite(bodyAt) || !Number.isFinite(lowerBound)) return "missing-body-evidence";
  if (bodyAt < lowerBound) return "body-before-token";
  if (bodyAt > t.firstAnswerPush) return "push-before-body";
  return "ordered";
}

// A separate check of what the loopback API actually held. Only an exact
// whole-body numeric prefix on the same card that displays the final answer
// qualifies. Exclude a prefix erased by a later correction or status.
export function firstNumericBody(snaps, finalMessage, expected, parts) {
  if (!finalMessage?.message_id || !finalMessage.chat_id || !/^[0-9]{1,8}$/.test(expected)) return;
  let first;
  for (const { at, message } of snaps) {
    if (message.message_id !== finalMessage.message_id || message.chat_id !== finalMessage.chat_id)
      continue;
    const valid = parts(message).some((text) => text.length > 0 && expected.startsWith(text));
    if (!valid) first = undefined;
    else if (first === undefined) first = at;
  }
  return first;
}
