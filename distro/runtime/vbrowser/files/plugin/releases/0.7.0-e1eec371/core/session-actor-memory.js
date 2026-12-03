// Turns the Gateway starts by itself (the desktop hand-off's 「交还给 V」 wake,
// in a group Session) carry no inbound sender, so the actor that owns the
// borrowed Chrome cannot be resolved there. Remember, per Session, which
// trusted actor last acquired which device, and let a sender-less turn of the
// same Session reuse that actor for a short while. A turn that carries any
// sender identity never falls back: another group member stays themselves.
export class SessionActorMemory {
  // `entries` may be handed in so a hot-swapped implementation keeps the memory.
  constructor({ ttlMs = 30 * 60_000, now = Date.now, entries = new Map() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = entries; // sessionKey -> { actorUserId, deviceIds: Set, at }
  }

  /** After an acquire by an actor resolved from the turn itself (never from this memory). */
  remember(sessionKey, actorUserId, deviceId) {
    if (!sessionKey || !actorUserId || this.ttlMs <= 0) {
      return;
    }
    const current = this.entries.get(sessionKey);
    const deviceIds = current?.actorUserId === actorUserId ? current.deviceIds : new Set();
    if (deviceId) deviceIds.add(deviceId);
    this.entries.set(sessionKey, { actorUserId, deviceIds, at: this.now() });
  }

  /** The remembered actor of this Session, if fresh and (when given) it used this device. */
  recall(sessionKey, deviceId) {
    const entry = sessionKey ? this.entries.get(sessionKey) : null;
    if (!entry) {
      return null;
    }
    if (this.now() - entry.at > this.ttlMs) {
      this.entries.delete(sessionKey);
      return null;
    }
    if (deviceId && !entry.deviceIds.has(deviceId)) {
      return null;
    }
    return entry.actorUserId;
  }
}

/** True when the turn itself names a sender: such a turn must never borrow a remembered actor. */
export function turnHasSender(context = {}) {
  return (typeof context.requesterSenderId === "string" && context.requesterSenderId.trim() !== "") || context.senderIsOwner === true;
}
