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
  const keyOwner = resolveSessionKeyOwnerActor(context, config);
  if (keyOwner) {
    const aliases =
      config.principalAliases && typeof config.principalAliases === "object"
        ? config.principalAliases
        : {};
    return aliases[keyOwner] ?? keyOwner;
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

/**
 * A wake/continuation turn carries no inbound sender: the Gateway starts it
 * itself (for example the desktop-handoff plugin resuming V after the user
 * pressed 「交还给 V」 on the takeover page). For a direct conversation the
 * Session key still names the peer, so accept that peer as the actor — but only
 * when this exact `channel:peer` is a configured owner of the channel. Nothing
 * is derived for a group: its key does not name the sender, and guessing there
 * could hand owner rights to a channel-initiated run.
 */
export function resolveSessionKeyOwnerActor(context = {}, config = {}) {
  const sessionKey = typeof context.sessionKey === "string" ? context.sessionKey.trim() : "";
  const match = sessionKey.match(/^agent:[^:]+:([^:]+):(?:direct|dm):([^:]+)$/iu);
  if (!match) {
    return null;
  }
  const channel = match[1].toLowerCase();
  const peer = match[2].toLowerCase();
  const cfg = config && typeof config === "object" ? config : context.runtimeConfig;
  const raw = cfg?.commands?.ownerAllowFrom;
  const owners = Array.isArray(raw) ? raw : [];
  return owners.find((id) => typeof id === "string" && id.toLowerCase() === `${channel}:${peer}`) ?? null;
}

export function isTrustedDirectSession(context = {}) {
  if (context.oneShotCliRun === true) {
    return false;
  }
  const sessionKey =
    typeof context.sessionKey === "string" ? context.sessionKey.trim().toLowerCase() : "";
  return sessionKey.includes(":direct:") || sessionKey.includes(":dm:");
}
