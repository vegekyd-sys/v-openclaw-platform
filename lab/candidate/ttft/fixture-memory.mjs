// The inter-session harness intentionally filters the plugin allowlist.
// Only the Gateway in an isolated, synthetic TTFT run needs the memory flush resolver.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";

export function enableFixtureMemory(c) {
  assert(c.fake && c.platformMode === "mock" && ["vds", "worker"].includes(c.harness));
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = join("/srv/vlab-production-mirror/labs/candidate-tests/runs", id, "data/state");
  assert.equal(realpathSync(c.stateDir), root);
  const cfg = c.config;
  const agent = cfg.agents.entries.makaron;
  assert(realpathSync(agent.workspace).startsWith(join(root, "../..") + "/"));
  assert.notEqual(cfg.agents.defaults.compaction?.memoryFlush?.enabled, false);
  const plugins = cfg.plugins;
  assert(Array.isArray(plugins.allow));
  if (!plugins.allow.includes("memory-core")) plugins.allow.push("memory-core");
  plugins.slots = { ...plugins.slots, memory: "memory-core" };
  plugins.entries["memory-core"] = { enabled: true };
  // No embeddings or background indexing on the test host. Keep the flush policy intact.
  cfg.agents.defaults.memorySearch = { enabled: false };
  agent.memorySearch = { enabled: false };
}

// Check each private session independently. Three events for one session cannot
// be substituted for one per session. Export only numeric evidence in lane order.
export function verifyThreeDeferrals(rooms, decisions, expected) {
  assert.equal(rooms.length, 3);
  const tags = rooms.map(({ key }) => {
    assert(typeof key === "string" && key.length > 0);
    return createHash("sha256").update(key).digest("hex").slice(0, 12);
  });
  assert.equal(new Set(tags).size, 3);
  assert.equal(decisions.length, expected ? tags.length : 0, "unexpected batch size");
  return tags.map((tag) => {
    if (!expected) return { sizeDeferred: 0 };
    const found = decisions.filter((d) => d.session === tag);
    assert.equal(found.length, 1, "missing or repeated per-session deferral");
    const [d] = found;
    assert(d.phase === "deferred" && d.trigger === "transcript_bytes");
    const { threshold, tokens, idleMs } = d;
    assert(Number.isSafeInteger(tokens) && tokens > 0);
    assert(Number.isSafeInteger(threshold) && threshold > tokens && idleMs === 120000);
    return { sizeDeferred: 1, memoryPolicy: { tokens, threshold, idleMs } };
  });
}
