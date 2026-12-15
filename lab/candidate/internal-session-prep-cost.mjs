// internal-session-prep-cost: how long V's prepareInternalSessionEffectsSession holds the makaron write
// transaction on a V-scale store, in a fresh process (canonical-key proof not yet cached) and again in
// the same process (cached). V 2026-12-15 13:43:22-13:44:23 CST: one such hold took 60.5 s on the
// Gateway main thread (sqlite/transaction agent.write, caller session-accessor-K0XuW6ln.js:2115 =
// replaceTranscriptEvents), right before internal-session-effects run abfdc85b started.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const scratch = process.env.VLAB_CANDIDATE_DATA ?? path.dirname(stateDir);
const DIST = path.join(runtime, "openclaw", "dist");
const DB_REL = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const dbPath = path.join(stateDir, DB_REL);
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
for (const [name, dir] of [["TMPDIR", "isp-tmp"], ["XDG_CACHE_HOME", "isp-cache"]]) {
  const target = path.join(scratch, dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}

if ((process.argv[2] ?? "parent") === "parent") {
  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const t0 = performance.now();
  const built = buildVScaleSessionDatabase({
    runtime, srcPath: path.join(sharedState, DB_REL), dstPath: dbPath,
    targetRows: Number(process.env.TARGET_ROWS ?? 49175), targetEntryBytes: Number(process.env.ENTRY_BYTES ?? 24000),
    orphanWindows: 0, buildJournalMode: "DELETE", labelEvery: 58,
    templateWhere: "session_key LIKE 'agent:makaron:%' AND session_key <> 'agent:makaron:main' AND session_key NOT LIKE '%internal-session-effects%' AND entry_valid = 1 AND coalesce(json_extract(entry_json, '$.delivery.kind'), 'none') <> 'external'",
  });
  log("fixture", { ...built, ms: Math.round(performance.now() - t0) });
  for (const env of [{}, { OPENCLAW_CANONICAL_SCAN_LEAN: "0" }]) {
    const r = spawnSync(process.execPath, ["--experimental-async-context-frame", "--max-old-space-size=12288", process.argv[1], "child"], { encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
    const result = r.stdout.split("\n").filter((l) => l.startsWith("RESULT ")).map((l) => JSON.parse(l.slice(7))).at(-1);
    if (r.status !== 0 || !result) { console.log(r.stdout.slice(-4000)); console.log(r.stderr.slice(-6000)); throw new Error(`child exited ${r.status}`); }
    log(`prep${env.OPENCLAW_CANONICAL_SCAN_LEAN === "0" ? ".lean-off" : ""}`, result);
  }
  fs.rmSync(path.dirname(path.dirname(dbPath)), { recursive: true, force: true });
  log("cleanup", { removed: path.dirname(path.dirname(dbPath)) });
  process.exit(0);
} else {
  process.env.OPENCLAW_STATE_DIR = stateDir;
  const { o: resolveSessionStorePathCore } = await import(path.join(DIST, "paths-DDTeIhCT.js"));
  const { n: prepare, r: remove } = await import(path.join(DIST, "internal-session-effects-C8FWqbuL.js"));
  const storePath = resolveSessionStorePathCore(undefined, { agentId: "makaron" });
  const once = async () => {
    let last = performance.now(); let max = 0;
    const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last); last = now; }, 5);
    const heap0 = process.memoryUsage().heapUsed;
    const t = performance.now();
    const target = await prepare({ agentId: "makaron", cwd: scratch, runId: randomUUID(), storePath });
    const ms = Math.round(performance.now() - t);
    clearInterval(timer); max = Math.max(max, performance.now() - last);
    await remove(target, { runOwned: true });
    return { ms, maxBlockMs: Math.round(max), heapGrowthMb: Math.round((process.memoryUsage().heapUsed - heap0) / 1048576), sessionKey: target.sessionKey.slice(0, 48) };
  };
  const cold = await once();
  const warm = await once();
  console.log(`RESULT ${JSON.stringify({ storePath, cold, warm })}`);
  process.exit(0);
}
