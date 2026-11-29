import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { FILES, MARKER, buildFromDist, patchStartup } from "./patch-placement-orphan-cleanup-owners.mjs";

const repo = path.resolve(import.meta.dirname, "..");
// V's current bytes of this chunk (unchanged since big-session-reads-20261008).
const V_DIST = path.join(repo, "release/captured/v2026.9.1-db91.6-big-session-reads-20261008/dist");
const RELEASE = path.join(repo, "lab/release-files/placement-orphan-cleanup-owners");
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const original = fs.readFileSync(path.join(V_DIST, FILES.startup.path), "utf8");

test("release file is V's bytes plus this patch, reproducibly", () => {
  assert.equal(sha256(original), FILES.startup.before);
  const out = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "placement-owners-"));
  const built = buildFromDist(V_DIST, out);
  const released = fs.readFileSync(path.join(RELEASE, FILES.startup.path), "utf8");
  assert.equal(released, fs.readFileSync(path.join(out, FILES.startup.path), "utf8"));
  assert.equal(sha256(released), built[FILES.startup.path].after);
  assert(released.includes(MARKER));
});

test("only additions; nothing removed", () => {
  const patched = patchStartup(original);
  assert.throws(() => patchStartup(patched), /already patched/u);
  const after = new Set(patched.split("\n"));
  assert.deepEqual(original.split("\n").filter((line) => !after.has(line)), []);
  // the filter is wired into the recovery deps and the dispatch service options only
  assert.equal(patched.split("createWorkspaceOwnerFilter").length - 1, 6);
});

// Run V's patched recoverPendingWorkspaceResults with stand-ins: no pending results, N placements.
function loadRecover() {
  const patched = patchStartup(original);
  const start = patched.indexOf("async function recoverPendingWorkspaceResults(deps, cleanupOrphans, environmentId) {");
  const end = patched.indexOf("\n}\n", start) + 3;
  const cleaned = [];
  const context = vm.createContext({
    setImmediate,
    Set,
    Promise,
    cleaned,
    deleteWorkerWorkspaceResultCleanupRefs: async ({ root }) => { cleaned.push(root); },
    cleanupWorkerWorkspaceResultRef: (ref) => ref,
  });
  vm.runInContext(`${patched.slice(start, end)}\nthis.recover = recoverPendingWorkspaceResults;`, context);
  return context;
}
const placements = (n) => Array.from({ length: n }, (_, i) => ({ sessionId: `s${i}`, sessionKey: `agent:makaron:subagent:${i}`, agentId: "makaron" }));
function deps(rows, filter) {
  const resolved = [];
  return {
    resolved,
    value: {
      placements: { list: () => rows, listPendingWorkspaceResults: () => [] },
      resolveWorkspacePath: async (p) => {
        resolved.push(p.sessionKey);
        if (p.sessionKey !== "agent:makaron:subagent:3") throw new Error("requires a session-owned managed worktree");
        return "/wt/3";
      },
      ...(filter ? { createWorkspaceOwnerFilter: async () => filter } : {}),
    },
  };
}

test("without a filter every placement is resolved, as before", async () => {
  const ctx = loadRecover();
  const d = deps(placements(10));
  await ctx.recover(d.value, true);
  assert.equal(d.resolved.length, 10);
  assert.deepEqual(ctx.cleaned, ["/wt/3"]);
});

test("with the filter only owners are resolved and their refs still cleaned", async () => {
  const ctx = loadRecover();
  const d = deps(placements(32_000), (p) => p.sessionKey === "agent:makaron:subagent:3");
  await ctx.recover(d.value, true);
  assert.deepEqual(d.resolved, ["agent:makaron:subagent:3"]);
  assert.deepEqual(ctx.cleaned, ["/wt/3"]);
});

test("a failing filter falls back to resolving everything; the loop yields", async () => {
  const ctx = loadRecover();
  const d = deps(placements(450));
  d.value.createWorkspaceOwnerFilter = async () => { throw new Error("registry unavailable"); };
  let immediates = 0;
  const tick = () => { immediates += 1; if (immediates < 1000) setImmediate(tick); };
  setImmediate(tick);
  await ctx.recover(d.value, true);
  assert.equal(d.resolved.length, 450);
  assert(immediates >= 2, `event loop did not run during the loop (${immediates})`);
});
