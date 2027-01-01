// The inter-session harness intentionally filters the plugin allowlist.
// Only the Gateway in an isolated, synthetic TTFT run needs the memory flush resolver.
import assert from "node:assert/strict";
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
