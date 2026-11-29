#!/usr/bin/env node
// plugin-run-retention-v1: the subagent sweeper forgets settled plugin-launched keep runs after a
// retention window instead of keeping them forever.
//
// registerPluginSubagentRunFromGateway (Workboard cards, v-meeting-bridge) always registers
// cleanup=keep, spawnMode=run with no archiveAtMs, and the sweep's
// `if (!entry.archiveAtMs && entry.cleanup === "keep" && entry.spawnMode !== "session") continue;`
// never removes them. V 2026-11-29: 33,478 settled plugin runs (30,987 Workboard, 2,405 meeting
// bridge), 33,309 of them settled more than 24 h ago; every Gateway start and every fresh worker's
// first turn restores all of them (lab/subagent-activate-settled.md). Their tasks in task_runs are
// all terminal with their own cleanup_after; Workboard only calls subagent.run, the meeting bridge
// only waitForRun while the run is live.
//
// After: in that branch, a row labelled plugin:* whose execution ended and whose cleanup completed
// more than OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS ago (default 24; 0 disables) and that owes
// nothing (no requester wake, kill intent/reconciliation, restart recovery, interrupted-recovery
// owner, pending or leased delivery) is removed from the registry and persisted as a delete, at
// most 500 a sweep. The child session, its transcript and attachments are untouched (no
// sessions.delete, no context-engine "swept" call), unlike the spawnMode=session TTL branch.
//
// Base: subagent-activate-settled-v1's release file (V's bytes plus #702).
// Source: vegekyd-sys/openclaw-versa versa/port-plugin-run-retention-20261129 @ 59c363e4a1a
// (isRetainedPluginRunExpired, subagent-registry-sweeper-plugin-retention.test.ts).
//
//   node lab/patch-plugin-run-retention.mjs <dir with the base file> <out dir>
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MARKER = "plugin-run-retention-v1";
export const FILES = {
  registry: {
    path: "subagent-registry-C24yr_PF.js",
    before: "4b2d1abcfa0b980353b428046e308bb56e0fb2d785079a90a3e3cdc59f73f418",
  },
};

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

function replaceOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `expected exactly one ${label}`);
  return source.replace(before, after);
}

export const HELPER = [
  `// ${MARKER}: settled plugin-launched keep runs are forgotten after a retention window (sessions are kept).`,
  "const PLUGIN_RUN_RETIRE_PER_SWEEP = 500;",
  "function resolvePluginRunRetentionMs(env = process.env) {",
  "\tconst raw = env.OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS?.trim();",
  "\tconst hours = raw === void 0 || raw === \"\" ? 24 : Number(raw);",
  "\treturn Number.isFinite(hours) && hours > 0 ? hours * 36e5 : 0;",
  "}",
  "function isRetainedPluginRunExpired(entry, now, retentionMs = resolvePluginRunRetentionMs()) {",
  "\treturn retentionMs > 0 && typeof entry.label === \"string\" && entry.label.startsWith(\"plugin:\") && entry.cleanup === \"keep\" && entry.spawnMode !== \"session\" && typeof entry.execution.endedAt === \"number\" && typeof entry.cleanupCompletedAt === \"number\" && now - entry.cleanupCompletedAt > retentionMs && !entry.requesterSettleWake && !entry.killIntent && !entry.killReconciliation && !entry.execution.restartRecovery && entry.terminalOwner !== \"interrupted-recovery\" && entry.delivery?.status !== \"pending\" && entry.delivery?.status !== \"in_progress\";",
  "}",
].join("\n");

export function patchRegistry(source) {
  assert(!source.includes(MARKER), "registry already patched");
  let out = replaceOnce(source, "const SESSION_RUN_TTL_MS = 3e5;\n", `const SESSION_RUN_TTL_MS = 3e5;\n${HELPER}\n`, "SESSION_RUN_TTL_MS");
  out = replaceOnce(
    out,
    "\t\t\tlet mutated = false;\n\t\t\tconst mutatedRunIds = /* @__PURE__ */ new Set();\n",
    "\t\t\tlet mutated = false;\n\t\t\tconst mutatedRunIds = /* @__PURE__ */ new Set();\n\t\t\tlet retiredPluginRuns = 0;\n",
    "sweep mutation set",
  );
  out = replaceOnce(
    out,
    "\t\t\t\tif (!entry.archiveAtMs && entry.cleanup === \"keep\" && entry.spawnMode !== \"session\") continue;\n",
    "\t\t\t\tif (!entry.archiveAtMs && entry.cleanup === \"keep\" && entry.spawnMode !== \"session\") {\n"
      + "\t\t\t\t\tif (retiredPluginRuns < PLUGIN_RUN_RETIRE_PER_SWEEP && isRetainedPluginRunExpired(entry, now)) {\n"
      + "\t\t\t\t\t\tparams.clearPendingLifecycleError(runId);\n"
      + "\t\t\t\t\t\truns.delete(runId);\n"
      + "\t\t\t\t\t\tmutated = true;\n"
      + "\t\t\t\t\t\tmutatedRunIds.add(runId);\n"
      + "\t\t\t\t\t\tretiredPluginRuns += 1;\n"
      + "\t\t\t\t\t}\n"
      + "\t\t\t\t\tcontinue;\n"
      + "\t\t\t\t}\n",
    "keep-run skip",
  );
  return out;
}

export function buildFromDist(baseDir, outDir) {
  const src = fs.readFileSync(path.join(baseDir, FILES.registry.path), "utf8");
  assert.equal(sha256(src), FILES.registry.before, `${FILES.registry.path} is not the subagent-activate-settled release file`);
  const after = patchRegistry(src);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, FILES.registry.path), after);
  return { [FILES.registry.path]: { before: FILES.registry.before, after: sha256(after) } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [baseDir, outDir] = process.argv.slice(2);
  assert(baseDir && outDir, "usage: patch-plugin-run-retention.mjs <base dir> <out dir>");
  console.log(JSON.stringify(buildFromDist(baseDir, outDir), null, 2));
}
