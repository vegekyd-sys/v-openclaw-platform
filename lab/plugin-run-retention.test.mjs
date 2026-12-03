import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { FILES, HELPER, MARKER, buildFromDist, patchRegistry } from "./patch-plugin-run-retention.mjs";

const repo = path.resolve(import.meta.dirname, "..");
// Base = V's bytes plus #702 (lab/release-files/subagent-activate-settled).
const BASE = path.join(repo, "lab/release-files/subagent-activate-settled");
const RELEASE = path.join(repo, "lab/release-files/plugin-run-retention");
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const original = fs.readFileSync(path.join(BASE, FILES.registry.path), "utf8");

test("release file is the #702 bytes plus this patch, reproducibly", () => {
  assert.equal(sha256(original), FILES.registry.before);
  const out = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "plugin-run-retention-"));
  const built = buildFromDist(BASE, out);
  const released = fs.readFileSync(path.join(RELEASE, FILES.registry.path), "utf8");
  assert.equal(released, fs.readFileSync(path.join(out, FILES.registry.path), "utf8"));
  assert.equal(sha256(released), built[FILES.registry.path].after);
  assert(released.includes(MARKER));
});

test("only the helper, one counter and the keep-run branch change", () => {
  const patched = patchRegistry(original);
  assert.throws(() => patchRegistry(patched), /already patched/u);
  const before = original.split("\n");
  const removed = before.filter((line) => !patched.split("\n").includes(line));
  assert.deepEqual(removed.map((l) => l.trim()), ['if (!entry.archiveAtMs && entry.cleanup === "keep" && entry.spawnMode !== "session") continue;']);
  // the retirement sits inside sweepOnce, after the delivery/pause skip and before the archive branches
  const sweep = patched.indexOf("async function sweepOnce()");
  const branch = patched.indexOf("isRetainedPluginRunExpired(entry, now)) {", sweep);
  const deliverySkip = patched.lastIndexOf('entry.pauseReason === "sessions_yield" || entry.delivery?.status === "in_progress"', branch);
  const archive = patched.indexOf("if (!entry.archiveAtMs) {", branch);
  assert(sweep > 0 && deliverySkip > sweep && branch > deliverySkip && archive > branch);
  // the branch forgets the row only: no sessions.delete, no context-engine swept call, no attachment removal
  const body = patched.slice(branch, patched.indexOf("continue;", branch));
  assert(!/deleteSession|notifyContextEngine|safeRemoveAttachmentsDir/u.test(body));
});

function helper(env = {}) {
  const context = vm.createContext({ process: { env } });
  vm.runInContext(`${HELPER}\nthis.expired = isRetainedPluginRunExpired; this.retention = resolvePluginRunRetentionMs;`, context);
  return context;
}
const DAY = 86_400_000;
const now = 10 * DAY;
const row = (o = {}) => ({ label: "plugin:workboard", cleanup: "keep", spawnMode: "run", execution: { status: "terminal", endedAt: now - 3 * DAY }, cleanupCompletedAt: now - 2 * DAY, delivery: { status: "not_required" }, ...o });

test("retention rule", () => {
  const h = helper();
  assert.equal(h.retention({}), DAY);
  assert.equal(h.retention({ OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS: "72" }), 3 * DAY);
  assert.equal(h.retention({ OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS: "0" }), 0);
  assert.equal(h.expired(row(), now), true);
  assert.equal(h.expired(row({ label: "plugin:v-meeting-bridge" }), now), true);
  for (const o of [
    { label: "research" }, { label: undefined }, { cleanup: "delete" }, { spawnMode: "session" },
    { cleanupCompletedAt: undefined }, { cleanupCompletedAt: now - DAY + 1 }, { execution: { status: "running" } },
    { requesterSettleWake: {} }, { killIntent: {} }, { killReconciliation: {} }, { execution: { status: "terminal", endedAt: 1, restartRecovery: {} } },
    { terminalOwner: "interrupted-recovery" }, { delivery: { status: "pending" } }, { delivery: { status: "in_progress" } },
  ]) assert.equal(h.expired(row(o), now), false, JSON.stringify(o));
  assert.equal(helper({ OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS: "0" }).expired(row(), now), false);
});
