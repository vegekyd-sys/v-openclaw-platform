// Who is asking, and whether that is the phone's owner. The sender comes from the channel context the
// Gateway hands to the tool (never from model-supplied parameters), as in v-desktop-handoff and V Browser.

/**
 * The canonical actor of this turn, or null.
 * - requesterSenderId (+ messageChannel): "<channel>:<sender>", e.g. "feishu:ou_…". Every harness that
 *   carries it (embedded, Worker, Codex, and claude-cli's MCP loopback since the 10/04 fix) lands here.
 * - Otherwise senderIsOwner, which the Gateway decides from commands.ownerAllowFrom: the owner id that
 *   matches the DM peer, or the channel's only configured owner. Never guesses for anyone else.
 * No fallback for CLI runs, cron or session keys: a turn without a channel sender gets no phone.
 */
export function resolveActor(context = {}) {
  const sender = typeof context.requesterSenderId === "string" ? context.requesterSenderId.trim() : "";
  const channel = typeof context.messageChannel === "string" ? context.messageChannel.trim() : "";
  if (sender) {
    return channel ? `${channel}:${sender}` : null;
  }
  return resolveOwnerActor(context);
}

export function resolveOwnerActor(context = {}) {
  if (context.senderIsOwner !== true) {
    return null;
  }
  const channel = typeof context.messageChannel === "string" ? context.messageChannel.trim().toLowerCase() : "";
  if (!channel) {
    return null;
  }
  const cfg = context.config && typeof context.config === "object" ? context.config : context.runtimeConfig;
  const raw = cfg?.commands?.ownerAllowFrom;
  const owners = (Array.isArray(raw) ? raw : []).filter((id) => typeof id === "string" && id.toLowerCase().startsWith(`${channel}:`));
  if (owners.length === 0) {
    return null;
  }
  const to = typeof context.deliveryContext?.to === "string" ? context.deliveryContext.to.trim() : "";
  const peer = to.replace(/^user:/iu, "");
  if (peer && !/^chat:/iu.test(to)) {
    const match = owners.find((id) => id.toLowerCase() === `${channel}:${peer.toLowerCase()}`);
    if (match) {
      return match;
    }
  }
  return owners.length === 1 ? owners[0] : null;
}

/** True when the actor is one of the configured phone owners (exact canonical ids, case-insensitive). */
export function isPhoneOwner(actor, owners = []) {
  if (typeof actor !== "string" || !actor) {
    return false;
  }
  const want = actor.toLowerCase();
  return owners.some((id) => typeof id === "string" && id.toLowerCase() === want);
}

/** Non-sensitive shape of the tool context, for the log when a call is refused. */
export function describeContext(context = {}) {
  return Object.keys(context)
    .filter((k) => !/token|secret|auth|key$/iu.test(k))
    .map((k) => `${k}=${typeof context[k] === "string" ? context[k].slice(0, 40) : typeof context[k]}`)
    .join(", ");
}
