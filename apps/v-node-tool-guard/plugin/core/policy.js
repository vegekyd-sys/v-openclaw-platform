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

export function normalizePolicy(raw = {}) {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []);
  return {
    owners: list(raw.owners),
    ownerOnly: list(raw.ownerOnly),
    public: list(raw.public),
    allNodeTools: raw.allNodeTools !== false,
  };
}

/** Merge plugin config (static) with the policy file (hot). File entries add to config entries. */
export function mergePolicy(config = {}, file = {}) {
  const a = normalizePolicy(config);
  const b = normalizePolicy(file);
  return {
    owners: [...new Set([...a.owners, ...b.owners])],
    ownerOnly: [...new Set([...a.ownerOnly, ...b.ownerOnly])],
    public: [...new Set([...a.public, ...b.public])],
    allNodeTools: file && Object.hasOwn(file, "allNodeTools") ? b.allNodeTools : a.allNodeTools,
  };
}

export function isGuarded(toolName, policy, nodeToolNames) {
  if (!toolName || matchesAny(toolName, policy.public)) return { guarded: false };
  if (matchesAny(toolName, policy.ownerOnly)) return { guarded: true, why: "ownerOnly" };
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
