#!/usr/bin/env node
// placement-orphan-cleanup-owners-v1: the worker placement orphan workspace-result cleanup resolves
// only placements whose session can own a live managed worktree, and yields while it runs.
//
// V 2026-11-29 11:44 restart (#702 live; boot profile /srv/openclaw-data/disk1/restart-profiles/
// 20261129-114416): right after "[gateway] ready" the main thread was busy for 115 s; 41.8 s of it
// was recoverPendingWorkspaceResults' cleanupOrphans loop calling resolveWorkspacePath for each of
// the 32,281 placement rows (state=local, one per Workboard child). Each call reads the session's
// whole entry (~100 KB) before resolveWorkerPlacementSessionTarget finds no session-owned managed
// worktree and throws (caught). V has one live session worktree. Every await in the loop is already
// settled, so it ran as one microtask stretch: Feishu messages received at 11:45:50 reached the
// model at 11:47:52.
//
// After: the cleanup builds one filter from the worktree registry (owner ids of live
// session-owned worktrees; a placement matches on its persisted key or on resolveSessionStoreKey of
// it) and only resolves matching placements, yielding with setImmediate every 200 resolves. With no
// filter wired the loop is unchanged. Dispatch, move and recovery code that resolves one session
// keeps calling resolveWorkspacePath directly.
//
// Source: vegekyd-sys/openclaw-versa versa/port-placement-orphan-cleanup-owners-20261129 @ 438dc285b59
// (createWorkspaceOwnerFilter, placement-orphan-cleanup-owners.test.ts).
//
//   node lab/patch-placement-orphan-cleanup-owners.mjs <dist dir with V's bytes> <out dir>
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MARKER = "placement-orphan-cleanup-owners-v1";
export const FILES = {
  startup: {
    path: "server-worker-placement-startup-BvPREvpr.js",
    before: "8e73e9eb1480777d59848279a864694dd11aabba84da49c1ac0dc27979ae10a8",
  },
};

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

function replaceOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `expected exactly one ${label}`);
  return source.replace(before, after);
}

export function patchStartup(source) {
  assert(!source.includes(MARKER), "startup chunk already patched");
  let out = replaceOnce(
    source,
    "\t\tconst cleanedWorkspaceRoots = /* @__PURE__ */ new Set();\n\t\tfor (const placement of placements.list()) try {\n\t\t\tconst root = await deps.resolveWorkspacePath(placement);\n",
    "\t\tconst cleanedWorkspaceRoots = /* @__PURE__ */ new Set();\n"
      + `\t\t// ${MARKER}: resolve only placements whose session can own a live managed worktree; yield while resolving.\n`
      + "\t\tconst mayOwnWorkspace = await deps.createWorkspaceOwnerFilter?.().catch(() => void 0);\n"
      + "\t\tlet resolvedPlacements = 0;\n"
      + "\t\tfor (const placement of placements.list()) try {\n"
      + "\t\t\tif (mayOwnWorkspace && !mayOwnWorkspace(placement)) continue;\n"
      + "\t\t\tresolvedPlacements += 1;\n"
      + "\t\t\tif (resolvedPlacements % 200 === 0) await new Promise((resolve) => setImmediate(resolve));\n"
      + "\t\t\tconst root = await deps.resolveWorkspacePath(placement);\n",
    "orphan cleanup loop",
  );
  out = replaceOnce(
    out,
    "\t\tresolveWorkspacePath: options.resolveWorkspacePath,\n\t\treportWorkspaceResultConflict: options.reportWorkspaceResultConflict,\n",
    "\t\tresolveWorkspacePath: options.resolveWorkspacePath,\n\t\t...options.createWorkspaceOwnerFilter ? { createWorkspaceOwnerFilter: options.createWorkspaceOwnerFilter } : {},\n\t\treportWorkspaceResultConflict: options.reportWorkspaceResultConflict,\n",
    "recovery deps wiring",
  );
  out = replaceOnce(
    out,
    "\t\treturn worktree.path;\n\t};\n\tconst resolveDevicePlacementRequirement = async (identity) => {\n",
    "\t\treturn worktree.path;\n\t};\n"
      + `\t// ${MARKER}: one registry read decides which placements the orphan cleanup resolves.\n`
      + "\tconst createWorkspaceOwnerFilter = async () => {\n"
      + "\t\tconst sessionRuntime = await loadWorkerPlacementSessionRuntimeModule();\n"
      + "\t\tconst owners = new Set(sessionRuntime.managedWorktrees.listRegistryRecords().flatMap((record) => record.ownerKind === \"session\" && record.removedAt === void 0 && record.ownerId ? [record.ownerId] : []));\n"
      + "\t\tconst cfg = getRuntimeConfig();\n"
      + "\t\treturn (placement) => {\n"
      + "\t\t\tif (owners.size === 0) return false;\n"
      + "\t\t\tif (owners.has(placement.sessionKey)) return true;\n"
      + "\t\t\ttry {\n"
      + "\t\t\t\treturn owners.has(resolveSessionStoreKey({\n"
      + "\t\t\t\t\tcfg,\n"
      + "\t\t\t\t\tsessionKey: placement.sessionKey,\n"
      + "\t\t\t\t\tstoreAgentId: placement.agentId\n"
      + "\t\t\t\t}));\n"
      + "\t\t\t} catch {\n"
      + "\t\t\t\treturn true;\n"
      + "\t\t\t}\n"
      + "\t\t};\n"
      + "\t};\n"
      + "\tconst resolveDevicePlacementRequirement = async (identity) => {\n",
    "resolveWorkspacePath closure",
  );
  out = replaceOnce(
    out,
    "\t\tresolveWorkspacePath,\n\t\tworkspaceOperations,\n\t\tprepareAcceptedWorkspacePublication,\n",
    "\t\tresolveWorkspacePath,\n\t\tcreateWorkspaceOwnerFilter,\n\t\tworkspaceOperations,\n\t\tprepareAcceptedWorkspacePublication,\n",
    "dispatch service options",
  );
  return out;
}

export function buildFromDist(distDir, outDir) {
  const src = fs.readFileSync(path.join(distDir, FILES.startup.path), "utf8");
  assert.equal(sha256(src), FILES.startup.before, `${FILES.startup.path} is not V's current bytes`);
  const after = patchStartup(src);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, FILES.startup.path), after);
  return { [FILES.startup.path]: { before: FILES.startup.before, after: sha256(after) } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [distDir, outDir] = process.argv.slice(2);
  assert(distDir && outDir, "usage: patch-placement-orphan-cleanup-owners.mjs <dist dir> <out dir>");
  console.log(JSON.stringify(buildFromDist(distDir, outDir), null, 2));
}
