// fts-delete-unindexed A/B (lab/release-files/gateway-freeze-20261215, marker fts-delete-unindexed-session).
// V 2026-12-15 13:43, 15:45, 16:48 CST: prepareInternalSessionEffectsSession held the makaron writer
// ~60 s on the Gateway main thread; the armed profile put 1203/1400 samples in deleteFtsRows
// (DELETE FROM session_transcript_fts WHERE session_id = ?, an UNINDEXED column) under
// deleteSessionTranscriptIndexInTransaction, the main thread in D state on pread64 at 30-40 MB/s.
// This builds a store with a large FTS table and runs V's own prepareInternalSessionEffectsSession
// with V's session-transcript-index bytes (A) and the release bytes (B), each in fresh processes,
// twice per process. Besides time it reports rchar (bytes the process read through read/pread,
// page-cache hits included), which does not depend on how warm the cache is.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const scratch = process.env.VLAB_CANDIDATE_DATA ?? path.dirname(stateDir);
const DIST = path.join(runtime, "openclaw", "dist");
const NAME = "session-transcript-index-9itOio9h.js";
const DB_REL = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const dbPath = path.join(stateDir, DB_REL);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
const rchar = () => Number(/rchar: (\d+)/.exec(fs.readFileSync("/proc/self/io", "utf8"))[1]);
for (const [name, dir] of [["TMPDIR", "fts-tmp"], ["XDG_CACHE_HOME", "fts-cache"]]) {
  const target = path.join(scratch, dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}

if ((process.argv[2] ?? "parent") === "parent") {
  const plan = JSON.parse(fs.readFileSync("lab/gateway-freeze-20261215.plan.json", "utf8"));
  const entry = plan.files.find((f) => f.target.endsWith(NAME));
  const live = fs.readFileSync(path.join(DIST, NAME));
  const release = fs.readFileSync(entry.source);
  log("runtime." + NAME, { sha256: sha(live), expected: entry.before });
  assert.equal(sha(live), entry.before, "candidate runtime is not V's bytes");
  assert.equal(sha(release), entry.after);
  const setDist = (bytes) => fs.writeFileSync(path.join(DIST, NAME), bytes);

  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const t0 = performance.now();
  const built = buildVScaleSessionDatabase({
    runtime, srcPath: path.join(sharedState, DB_REL), dstPath: dbPath,
    targetRows: Number(process.env.TARGET_ROWS ?? 5000), targetEntryBytes: Number(process.env.ENTRY_BYTES ?? 24000),
    orphanWindows: 0, buildJournalMode: "DELETE", labelEvery: 58,
    templateWhere: "session_key LIKE 'agent:makaron:%' AND session_key <> 'agent:makaron:main' AND session_key NOT LIKE '%internal-session-effects%' AND entry_valid = 1 AND coalesce(json_extract(entry_json, '$.delivery.kind'), 'none') <> 'external'",
  });
  log("fixture", { ...built, ms: Math.round(performance.now() - t0) });

  // Fill the FTS table: FTS_ROWS rows of ~FTS_TEXT_BYTES of word text over 3,000 sessions.
  const ftsRows = Number(process.env.FTS_ROWS ?? 300000);
  const textBytes = Number(process.env.FTS_TEXT_BYTES ?? 1400);
  const words = Array.from({ length: 5000 }, (_, i) => `w${(i * 7919).toString(36)}`);
  const db = new DatabaseSync(dbPath);
  const before = db.prepare("SELECT count(*) AS n FROM session_transcript_fts").get().n;
  const insert = db.prepare("INSERT INTO session_transcript_fts (text, session_id, message_id, role, timestamp) VALUES (?, ?, ?, ?, ?)");
  const t1 = performance.now();
  let seed = 1;
  db.exec("BEGIN");
  for (let i = 0; i < ftsRows; i++) {
    let text = "";
    while (text.length < textBytes) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; text += words[seed % words.length] + " "; }
    insert.run(text, `fts-filler-${i % 3000}`, `m-${i}`, i % 2 ? "assistant" : "user", 1700000000000 + i);
    if (i % 20000 === 19999) { db.exec("COMMIT"); db.exec("BEGIN"); }
  }
  db.exec("COMMIT");
  const after = db.prepare("SELECT count(*) AS n FROM session_transcript_fts").get().n;
  db.close();
  log("fts", { before, after, textMb: Math.round((ftsRows * textBytes) / 1048576), dbMb: Math.round(fs.statSync(dbPath).size / 1048576), ms: Math.round(performance.now() - t1) });

  const results = {};
  try {
    for (const arm of ["B", "A", "B", "A"]) {
      setDist(arm === "A" ? live : release);
      const r = spawnSync(process.execPath, ["--experimental-async-context-frame", "--max-old-space-size=12288", process.argv[1], "child"], { encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
      const result = r.stdout.split("\n").filter((l) => l.startsWith("RESULT ")).map((l) => JSON.parse(l.slice(7))).at(-1);
      if (r.status !== 0 || !result) { console.log(r.stdout.slice(-4000)); console.log(r.stderr.slice(-6000)); throw new Error(`child exited ${r.status}`); }
      log(`arm.${arm}`, result);
      (results[arm] ??= []).push(result);
    }
  } finally {
    setDist(live);
  }
  const check = new DatabaseSync(dbPath, { readOnly: true });
  const filler = check.prepare("SELECT count(*) AS n FROM session_transcript_fts WHERE session_id LIKE 'fts-filler-%'").get().n;
  check.close();
  log("fts.filler-intact", { filler, expected: ftsRows });
  assert.equal(filler, ftsRows);
  const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  log("summary", Object.fromEntries(Object.entries(results).map(([arm, rs]) => [arm, {
    firstMs: rs.map((r) => r.first.ms), secondMs: rs.map((r) => r.second.ms),
    firstMaxBlockMs: rs.map((r) => r.first.maxBlockMs),
    firstReadMb: median(rs.map((r) => r.first.readMb)), secondReadMb: median(rs.map((r) => r.second.readMb)),
  }])));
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
    const r0 = rchar();
    const t = performance.now();
    const target = await prepare({ agentId: "makaron", cwd: scratch, runId: randomUUID(), storePath });
    const ms = Math.round(performance.now() - t);
    const readMb = Math.round((rchar() - r0) / 1048576);
    clearInterval(timer); max = Math.max(max, performance.now() - last);
    await remove(target, { runOwned: true });
    return { ms, maxBlockMs: Math.round(max), readMb, sessionKey: target.sessionKey.slice(0, 48) };
  };
  const first = await once();
  const second = await once();
  console.log(`RESULT ${JSON.stringify({ first, second })}`);
  process.exit(0);
}
