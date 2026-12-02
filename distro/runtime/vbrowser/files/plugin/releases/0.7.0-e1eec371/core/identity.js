export function resolveTrustedActor(context = {}, config = {}) {
  const senderId =
    typeof context.requesterSenderId === "string" && context.requesterSenderId.trim()
      ? context.requesterSenderId.trim()
      : null;
  if (senderId) {
    const channel =
      typeof context.messageChannel === "string" && context.messageChannel.trim()
        ? context.messageChannel.trim()
        : "channel";
    const canonical = `${channel}:${senderId}`;
    const aliases =
      config.principalAliases && typeof config.principalAliases === "object"
        ? config.principalAliases
        : {};
    return aliases[canonical] ?? aliases[senderId] ?? canonical;
  }
  if (
    context.oneShotCliRun === true &&
    typeof config.cliActorUserId === "string" &&
    config.cliActorUserId.trim()
  ) {
    return config.cliActorUserId.trim();
  }
  const owner = resolveOwnerActor(context);
  if (owner) {
    const aliases =
      config.principalAliases && typeof config.principalAliases === "object"
        ? config.principalAliases
        : {};
    return aliases[owner] ?? owner;
  }
  // Test-only: `openclaw agent --session-key agent:<a>:<channel>:direct:<sender>` runs carry no
  // sender identity into the tool context; derive it from the key when explicitly enabled.
  if (config.sessionKeyActorFallback === true && typeof context.sessionKey === "string") {
    const m = context.sessionKey.match(/^agent:[^:]+:([^:]+):(?:direct|dm):([^:]+)$/iu);
    if (m) {
      const canonical = `${m[1]}:${m[2]}`;
      const aliases =
        config.principalAliases && typeof config.principalAliases === "object"
          ? config.principalAliases
          : {};
      return aliases[canonical] ?? canonical;
    }
  }
  return null;
}

/**
 * Harness runtimes (Claude Code via the MCP loopback) hand the plugin
 * `senderIsOwner` but no `requesterSenderId`. `senderIsOwner` is decided by the
 * Gateway from `commands.ownerAllowFrom`, so when it is true the actor is one of
 * the configured owners of this channel: the DM peer when the conversation is a
 * direct chat with an owner, otherwise the only owner configured for the channel.
 * Never guesses for non-owners or when several owners share the channel.
 * Same rule as the v-desktop-handoff plugin.
 */
export function resolveOwnerActor(context = {}) {
  if (context.senderIsOwner !== true) {
    return null;
  }
  const channel =
    typeof context.messageChannel === "string" && context.messageChannel.trim()
      ? context.messageChannel.trim()
      : null;
  if (!channel) {
    return null;
  }
  const cfg = context.config && typeof context.config === "object" ? context.config : context.runtimeConfig;
  const raw = cfg?.commands?.ownerAllowFrom;
  const owners = (Array.isArray(raw) ? raw : []).filter(
    (id) => typeof id === "string" && id.toLowerCase().startsWith(`${channel.toLowerCase()}:`),
  );
  if (owners.length === 0) {
    return null;
  }
  const to = typeof context.deliveryContext?.to === "string" ? context.deliveryContext.to.trim() : "";
  const peer = to.replace(/^user:/iu, "");
  if (peer && !/^chat:/iu.test(to)) {
    const match = owners.find((id) => id.toLowerCase() === `${channel.toLowerCase()}:${peer.toLowerCase()}`);
    if (match) {
      return match;
    }
  }
  return owners.length === 1 ? owners[0] : null;
}

export function isTrustedDirectSession(context = {}) {
  if (context.oneShotCliRun === true) {
    return false;
  }
  const sessionKey =
    typeof context.sessionKey === "string" ? context.sessionKey.trim().toLowerCase() : "";
  return sessionKey.includes(":direct:") || sessionKey.includes(":dm:");
}

const ID_LIKE_LABEL = /^(?:[a-z][a-z0-9_-]*:)*(?:ou|on|oc|uid|u)_[a-z0-9_-]+$/iu;

function usableName(value, senderId) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > 120) return null;
  // A channel id is not a name ("feishu:ou_…", "user:ou_…").
  if (ID_LIKE_LABEL.test(name)) return null;
  if (senderId && name.toLowerCase().includes(senderId.toLowerCase())) return null;
  return name;
}

/**
 * The display name of the person asking, for "paired for <name>" only — never
 * for authorization (that is resolveTrustedActor). OpenClaw 2026.9.x gives
 * plugin tools `requesterSenderId` but no sender name on any harness (embedded,
 * Codex, claude-cli), so after any name the context does carry, read the direct
 * Session's own origin label: for a direct chat OpenClaw sets it to the
 * channel's SenderName (falling back to the sender id, which is rejected here).
 * Every failure returns null; the Broker may still resolve a name itself.
 */
export function resolveRequesterDisplayName(context = {}, { getSessionEntry } = {}) {
  const senderId =
    typeof context.requesterSenderId === "string" && context.requesterSenderId.trim()
      ? context.requesterSenderId.trim()
      : null;
  for (const value of [context.requesterSenderName, context.requesterSenderUsername]) {
    const name = usableName(value, senderId);
    if (name) return name;
  }
  if (typeof getSessionEntry !== "function" || typeof context.sessionKey !== "string" || !isTrustedDirectSession(context)) {
    return null;
  }
  let entry;
  try {
    entry = getSessionEntry({
      sessionKey: context.sessionKey,
      ...(typeof context.agentId === "string" && context.agentId ? { agentId: context.agentId } : {}),
    });
  } catch {
    return null;
  }
  for (const origin of [entry?.delivery?.origin, entry?.origin]) {
    if (!origin || typeof origin !== "object") continue;
    if (origin.chatType && origin.chatType !== "direct") continue;
    if (typeof origin.from === "string" && origin.label === origin.from) continue;
    const name = usableName(origin.label, senderId);
    if (name) return name;
  }
  return null;
}
