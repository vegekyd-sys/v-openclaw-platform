// Who may call which node-hosted tool. Pure functions; the plugin feeds them the hook context,
// the policy file and the connected nodes' tool names.
//
// A tool is guarded (owner only) when:
//   - its name matches a policy `ownerOnly` glob, or
//   - allNodeTools is on (default) and a connected node publishes a tool of that name,
// unless its name matches a policy `public` glob.
// A guarded call passes only when the host proved the requester is an owner: the channel sender
// (`<channel>:<senderId>`) is in owners, or, with no sender id, the host itself marked the sender
// as owner (senderIsOwner === true). No requester means no call (fail closed).
//
// Direct calls (tools.invoke: the Gateway makes the toolCallId "rpc-…" / "http-…"; a model's calls
// carry the provider's or MCP's ids) come from a client holding Gateway operator credentials, such
// as the voice service, and carry no requester. With directInvoke (default on) they pass, except
// from a Public voice visitor's session (below).
//
// directOnlyArgs ({"<tool glob>": ["arg", …]}) are arguments only a direct call may carry, e.g. the
// caller's position for the map tool: the node passes only arguments to its MCP server, so this is
// where "a model cannot send a position" is enforced. Applies to every tool, guarded or not.
//
// sessionLimits restricts tools to exact host session keys, even for direct calls.
// An opt-in account also admits owner-authored group turns to the single handoff tool.
// Matching patterns are cumulative. The owner check still applies to model calls.
//
// Public voice visitors (session keys with ":ou_voicepublic<hex>" or "voice:guest:") get no node
// tool, direct or not, unless it matches a publicVisitors glob.

const globCache = new Map();

export function globToRegExp(glob) {
  let re = globCache.get(glob);
  if (!re) {
    const body = String(glob)
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"))
      .join(".*");
    re = new RegExp(`^${body}$`, "iu");
    globCache.set(glob, re);
  }
  return re;
}

export const matchesAny = (name, globs = []) => globs.some((g) => typeof g === "string" && globToRegExp(g).test(name));

// The node can have a cached descriptor during an upgrade. Evaluate every
// restriction under either name. Never copy a public grant to the other one.
const phoneControlNames = ["iphone_control", "iphone_ask_poki"];
export const isPhoneControl = name => typeof name === "string" && phoneControlNames.includes(name.toLowerCase());
function restricted(name, globs) {
  return isPhoneControl(name) ? phoneControlNames.some(n => matchesAny(n, globs)) : matchesAny(name, globs);
}

export function normalizePolicy(raw = {}) {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);
  return {
    owners: list(raw.owners),
    iphoneGroupAccount: typeof raw.iphoneGroupAccount === "string" ? raw.iphoneGroupAccount.trim() : "",
    ownerOnly: list(raw.ownerOnly),
    public: list(raw.public),
    allNodeTools: raw.allNodeTools !== false,
    directInvoke: raw.directInvoke !== false,
    directOnlyArgs: Object.fromEntries(
      Object.entries(raw.directOnlyArgs && typeof raw.directOnlyArgs === "object" && !Array.isArray(raw.directOnlyArgs) ? raw.directOnlyArgs : {})
        .map(([glob, args]) => [glob.trim(), list(args)])
        .filter(([glob, args]) => glob && args.length),
    ),
    publicVisitors: list(raw.publicVisitors),
    // These are additional restrictions. A bad or empty allowlist grants nothing.
    sessionLimits: Object.entries(raw.sessionLimits ?? {}).map(([pattern, sessions]) =>
      [pattern.trim(), list(sessions)]).filter(([pattern]) => pattern),
  };
}

/** Merge plugin config (static) with the policy file (hot). File entries add to config entries. */
export function mergePolicy(config = {}, file = {}) {
  const a = normalizePolicy(config);
  const b = normalizePolicy(file);
  return {
    owners: [...new Set([...a.owners, ...b.owners])],
    iphoneGroupAccount: file && Object.hasOwn(file, "iphoneGroupAccount") ? b.iphoneGroupAccount : a.iphoneGroupAccount,
    ownerOnly: [...new Set([...a.ownerOnly, ...b.ownerOnly])],
    public: [...new Set([...a.public, ...b.public])],
    allNodeTools: file && Object.hasOwn(file, "allNodeTools") ? b.allNodeTools : a.allNodeTools,
    directInvoke: file && Object.hasOwn(file, "directInvoke") ? b.directInvoke : a.directInvoke,
    directOnlyArgs: { ...a.directOnlyArgs, ...b.directOnlyArgs },
    publicVisitors: [...new Set([...a.publicVisitors, ...b.publicVisitors])],
    sessionLimits: [...a.sessionLimits, ...b.sessionLimits],
  };
}

export const isDirectInvoke = (toolCallId) => typeof toolCallId === "string" && /^(rpc|http)-/u.test(toolCallId);
export const isPublicVisitorSession = (sessionKey) => typeof sessionKey === "string" && /:ou_voicepublic[0-9a-f]|^voice:guest:/u.test(sessionKey);

/** The direct-only arguments this (non-direct) call carries, if any. */
export function forbiddenArgs(toolName, params, policy) {
  if (!params || typeof params !== "object") return [];
  const found = new Set();
  for (const [glob, args] of Object.entries(policy.directOnlyArgs ?? {})) {
    if (!restricted(toolName, [glob])) continue;
    for (const arg of args) if (Object.hasOwn(params, arg) && params[arg] !== undefined) found.add(arg);
  }
  return [...found];
}

// The sender belongs to this turn, never to the chat. The DM pinned by
// each matching policy must name this same actor. No operator RPC, fallback
// owner flag, other logged-in owner or caller-supplied argument can satisfy it.
function ownerGroupTurn(requester, sessionKey, policy, sessions) {
  const account = policy.iphoneGroupAccount;
  if (!account || requester?.accountId !== account || requester.channel !== "feishu") return false;
  const sender = requester.senderId;
  if (typeof sender !== "string" || !/^ou_[a-zA-Z0-9]+$/u.test(sender) ||
      !sessions.includes("agent:makaron:feishu:direct:" + sender)) return false;
  const group = /^agent:makaron:feishu:group:oc_[a-zA-Z0-9]+(?::topic:[a-zA-Z0-9_-]+)?(?::sender:(ou_[a-zA-Z0-9]+))?$/u.exec(sessionKey);
  return Boolean(group && (!group[1] || group[1] === sender) && decideRequester(requester, policy.owners).allowed);
}

/**
 * The whole decision for one call. Returns null (no opinion) or
 * {allowed, guarded, why, basis, actor}. Only host facts are used: the toolCallId the host made,
 * the session key and requester it passed; arguments only to refuse.
 */
export function decideCall({ toolName, params, toolCallId, sessionKey, requester }, policy, nodeToolNames) {
  // Session match can never authorize a caller. The usual owner, visitor and
  // direct argument checks still apply after all matching restrictions pass.
  const direct = isDirectInvoke(toolCallId);
  for (const [pattern, sessions] of policy.sessionLimits ?? []) {
    if (!restricted(toolName, [pattern])) continue;
    const groupPhone = isPhoneControl(toolName) && typeof sessionKey === "string" &&
      sessionKey.startsWith("agent:makaron:feishu:group:");
    if (groupPhone ? direct || !ownerGroupTurn(requester, sessionKey, policy, sessions)
                   : !sessionKey || !sessions.includes(sessionKey))
      return { allowed: false, guarded: true, why: "session-limit", basis: "session", actor: null };
  }
  if (!direct) {
    const bad = forbiddenArgs(toolName, params, policy);
    if (bad.length) return { allowed: false, guarded: true, why: "direct-only-args", basis: `args=${bad.join("+")}`, actor: null };
  }
  const guarded = isGuarded(toolName, policy, nodeToolNames);
  const nodeTool = isPhoneControl(toolName) || Boolean(nodeToolNames?.has(toolName.toLowerCase())) || restricted(toolName, policy.ownerOnly) || matchesAny(toolName, policy.public);
  if (nodeTool && isPublicVisitorSession(sessionKey) && !matchesAny(toolName, policy.publicVisitors)) {
    return { allowed: false, guarded: true, why: "public-visitor", basis: direct ? "direct-invoke" : "session", actor: null };
  }
  if (!guarded.guarded) return null;
  if (direct && policy.directInvoke) return { allowed: true, guarded: true, why: guarded.why, basis: "direct-invoke", actor: "operator" };
  return { ...decideRequester(requester, policy.owners), guarded: true, why: guarded.why };
}

export function isGuarded(toolName, policy, nodeToolNames) {
  if (!toolName) return { guarded: false };
  // A hot public wildcard must not turn an owner-bound tool into a public one.
  if (policy.sessionLimits?.some(([pattern]) => restricted(toolName, [pattern]))) {
    return { guarded: true, why: "owner-session" };
  }
  if (isPhoneControl(toolName)) return { guarded: true, why: "ownerOnly" };
  if (matchesAny(toolName, policy.public)) return { guarded: false };
  if (restricted(toolName, policy.ownerOnly)) return { guarded: true, why: "ownerOnly" };
  if (policy.allNodeTools && nodeToolNames?.has(toolName.toLowerCase())) return { guarded: true, why: "node-tool" };
  return { guarded: false };
}

/** The canonical actor and whether it is an owner, from the host's requester context only. */
export function decideRequester(requester, owners) {
  const channel = typeof requester?.channel === "string" ? requester.channel.trim().toLowerCase() : "";
  const sender = typeof requester?.senderId === "string" ? requester.senderId.trim() : "";
  if (channel && sender) {
    const actor = `${channel}:${sender}`;
    const ok = owners.some((o) => o.toLowerCase() === actor.toLowerCase());
    return { allowed: ok, actor, basis: "sender" };
  }
  if (requester?.senderIsOwner === true) return { allowed: true, actor: channel ? `${channel}:<owner>` : "<owner>", basis: "senderIsOwner" };
  return { allowed: false, actor: null, basis: requester ? "no-sender" : "no-requester" };
}

export function describeRequester(requester) {
  if (!requester) return "none";
  return Object.keys(requester)
    .map((k) => (k === "senderId" ? `senderId=${String(requester[k]).slice(0, 6)}…` : `${k}=${String(requester[k]).slice(0, 24)}`))
    .join(",");
}
