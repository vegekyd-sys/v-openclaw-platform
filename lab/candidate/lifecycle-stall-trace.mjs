// Where do V's lifecycle writes still spend seconds in the makaron write transaction? (2026-12-04)
//
// V 12/04 12:04:04, with session-delete-stall-v1 live: cron-reaper removed one expired cron run and
// held the transaction 40.8 s (cold page cache). 11:17 / 13:37: Feishu /new resets held it 1.0 s /
// 3.6 s. lifecycle-stall-v1 removes the two remaining whole-table reads from the transaction: the
// FTS delete by UNINDEXED session_id, and the entry count on every lifecycle write.
//
// Same harness as session-delete-stall-trace.mjs: a private Gateway (candidate runtime = V's dist
// bytes, plus the plan's files) on FIXTURE (lab/candidate/lifecycle-stall-fixture.mjs: V's
// session_nodes, windows and every FTS row), a preload that times every statement, BEGIN..COMMIT
// spans, a CPU profile and the longest event-loop stall.
// Runs (RUNS, comma list): deletions take the oldest remaining cron run session with the
// parameters V's sweep passes; reset* runs rewrite one existing Feishu session's entry through
// applySessionEntryLifecycleMutation with an upsert and no removal (the /new shape). cold = evict
// the database file from the page cache first; writer = a second connection rewrites 100 other
// session_nodes rows every 250 ms meanwhile.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
const fixture = process.env.FIXTURE;
assert(runtime && configPath && stateDir && sharedState && fixture, "candidate runtime environment and FIXTURE are required");
const RUNS = (process.env.RUNS ?? "first,again,cold,writer,cold+writer").split(",").filter(Boolean);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const dist = path.join(runtime, "openclaw", "dist");
const workDir = process.env.VLAB_CANDIDATE_DATA ?? stateDir;
const resultDir = path.join(workDir, "sds-results");
const triggerFile = path.join(workDir, "sds-trigger.json");
fs.mkdirSync(resultDir, { recursive: true });

// ---- preload: statement timing, transaction spans, CPU profile, trigger ----
const preload = path.join(workDir, "sds-preload.mjs");
fs.writeFileSync(preload, `
import { DatabaseSync, StatementSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
Error.stackTraceLimit = 40;
const W = { on: false, t0: 0, stmts: new Map(), slow: [], tx: [], openTx: null };
const norm = (sql) => String(sql).replace(/\\s+/gu, " ").replace(/'[^']{24,}'/gu, "'…'").slice(0, 220);
const short = () => String(new Error().stack).split("\\n").slice(3, 14).map((s) => s.trim().replace(/^at /u, "").replace(/\\(?file:[^)]*\\/dist\\//u, "(")).filter((s) => !s.includes("sds-preload")).slice(0, 8).join(" < ");
const note = (sql, ms) => {
  if (!W.on) return;
  const key = norm(sql);
  const s = W.stmts.get(key) ?? { n: 0, ms: 0, max: 0, stack: short() };
  s.n += 1; s.ms += ms; s.max = Math.max(s.max, ms); W.stmts.set(key, s);
  if (ms >= 20) W.slow.push({ at: Math.round(performance.now() - W.t0), ms: Math.round(ms), sql: key, stack: short() });
};
for (const m of ["run", "get", "all"]) {
  const orig = StatementSync.prototype[m];
  StatementSync.prototype[m] = function (...a) { if (!W.on) return orig.apply(this, a); const t = performance.now(); try { return orig.apply(this, a); } finally { note(this.sourceSQL, performance.now() - t); } };
}
const iter = StatementSync.prototype.iterate;
StatementSync.prototype.iterate = function (...a) {
  const it = iter.apply(this, a); if (!W.on) return it;
  const sql = this.sourceSQL; let ms = 0, done = false;
  const fin = () => { if (!done) { done = true; note(sql, ms); } };
  return { [Symbol.iterator]() { return this; },
    next() { const t = performance.now(); const r = it.next(); ms += performance.now() - t; if (r.done) fin(); return r; },
    return(v) { fin(); return it.return ? it.return(v) : { done: true, value: v }; } };
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  if (!W.on) return exec.call(this, sql);
  const t = performance.now();
  const begin = /^\\s*BEGIN/iu.test(sql), end = /^\\s*(COMMIT|ROLLBACK|END)/iu.test(sql);
  try { return exec.call(this, sql); } finally {
    const now = performance.now(); note(sql, now - t);
    if (begin) W.tx.push({ begin: Math.round(t - W.t0), beginWaitMs: Math.round(now - t), stack: short() });
    if (end) { const open = [...W.tx].reverse().find((x) => x.end === undefined); if (open) { open.end = Math.round(now - W.t0); open.holdMs = open.end - open.begin; open.how = String(sql).trim().split(/\\s/u)[0]; } }
  }
};
let busy = false;
async function runTrigger(req) {
  const { Session } = await import("node:inspector/promises");
  const dist = ${JSON.stringify(dist)};
  const accessor = await import(path.join(dist, "session-accessor-K0XuW6ln.js"));
  const entryStore = await import(path.join(dist, "session-accessor.sqlite-entry-store-VfW3gyuj.js"));
  const { g: openDb } = await import(path.join(dist, "openclaw-agent-db-CUTe8BX6.js"));
  const apply = accessor.It, readExact = entryStore.l;
  const entry = readExact(openDb({ agentId: "makaron" }), req.sessionKey)?.entry;
  if (!entry) throw new Error("target entry missing " + req.sessionKey);
  const inspector = new Session(); inspector.connect();
  await inspector.post("Profiler.enable"); await inspector.post("Profiler.setSamplingInterval", { interval: 1000 }); await inspector.post("Profiler.start");
  let maxGap = 0, last = performance.now();
  const ticker = setInterval(() => { const n = performance.now(); maxGap = Math.max(maxGap, n - last); last = n; }, 5);
  W.stmts = new Map(); W.slow = []; W.tx = []; W.t0 = performance.now(); W.on = true;
  let result, error;
  try {
    if (req.kind === "reset") result = await apply({ agentId: "makaron", storePath: req.storePath, upserts: [{ sessionKey: req.sessionKey, entry: { ...entry, updatedAt: req.nowMs } }] });
    else result = await apply({ agentId: "makaron", storePath: req.storePath,
      removals: [{ sessionKey: req.sessionKey, expectedEntry: entry, ...(entry.sessionId ? { expectedSessionId: entry.sessionId } : {}), expectedUpdatedAt: entry.updatedAt, archiveRemovedTranscript: true }],
      cleanupArchivedTranscripts: { rules: [{ reason: "deleted", olderThanMs: 14 * 86400000 }], nowMs: req.nowMs },
      captureArtifactCleanupError: true, ...(req.skipEntryCounts ? { skipEntryCounts: true } : {}) });
  } catch (e) { error = String(e?.stack ?? e).slice(0, 2000); }
  W.on = false;
  const wallMs = Math.round(performance.now() - W.t0);
  await new Promise((r) => setTimeout(r, 20));
  clearInterval(ticker); maxGap = Math.max(maxGap, performance.now() - last - 20);
  const { profile } = await inspector.post("Profiler.stop"); inspector.disconnect();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const label = (n) => (n.callFrame.functionName || "(anon)") + " " + path.basename(n.callFrame.url || "") + ":" + (n.callFrame.lineNumber + 1);
  const self = new Map(), incl = new Map();
  profile.samples.forEach((id, i) => {
    const dt = (profile.timeDeltas[i] ?? 0) / 1000;
    const n = byId.get(id); self.set(label(n), (self.get(label(n)) ?? 0) + dt);
    const seen = new Set(); let cur = id;
    while (cur !== undefined) { const l = label(byId.get(cur)); if (!seen.has(l)) { seen.add(l); incl.set(l, (incl.get(l) ?? 0) + dt); } cur = parent.get(cur); }
  });
  const top = (m, k) => [...m].filter(([l]) => !/^\\((idle|program|garbage collector|root)\\)/u.test(l)).sort((a, b) => b[1] - a[1]).slice(0, k).map(([l, ms]) => Math.round(ms) + "ms " + l);
  const stmts = [...W.stmts].map(([sql, s]) => ({ sql, n: s.n, ms: Math.round(s.ms), max: Math.round(s.max), stack: s.stack })).sort((a, b) => b.ms - a.ms).slice(0, 25);
  return { kind: req.kind ?? "delete", sessionKey: req.sessionKey, wallMs, maxEventLoopGapMs: Math.round(maxGap), error, removedEntries: result?.removedEntries, artifactCleanupError: result?.artifactCleanupError ? String(result.artifactCleanupError).slice(0, 300) : undefined,
    transactions: W.tx.filter((t) => (t.holdMs ?? 0) >= 50 || (t.beginWaitMs ?? 0) >= 50), stmts, slow: W.slow.slice(0, 60), profileSelf: top(self, 25), profileInclusive: top(incl, 45) };
}
const trigger = ${JSON.stringify(triggerFile)};
const results = ${JSON.stringify(resultDir)};
setInterval(() => {
  if (busy || !fs.existsSync(trigger)) return;
  busy = true;
  let req; try { req = JSON.parse(fs.readFileSync(trigger, "utf8")); fs.rmSync(trigger); } catch { busy = false; return; }
  runTrigger(req).then((r) => fs.writeFileSync(path.join(results, req.id + ".json"), JSON.stringify(r)), (e) => fs.writeFileSync(path.join(results, req.id + ".json"), JSON.stringify({ error: String(e?.stack ?? e) }))).finally(() => { busy = false; });
}, 250).unref();
`);

// ---- config: no channels, no cron timer (the preload is the reaper), V's session maintenance ----
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const port = Number(config.gateway?.port);
const token = config.gateway?.auth?.token;
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");
config.channels = {};
config.cron = { ...(config.cron ?? {}), enabled: false };
config.session = { ...(config.session ?? {}), maintenance: { mode: "warn", pruneAfter: "14d", maxEntries: 6000, resetArchiveRetention: "14d", maxDiskBytes: "48gb" } };
const workerPlugin = config.plugins.entries?.["vlab-agent-worker-isolation"]?.config;
if (workerPlugin) {
  Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 1, warmSpareWorkers: 0 });
  const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
  assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
  const workerConfig = JSON.parse(fs.readFileSync(path.join(sharedState, workerRel), "utf8")
    .replaceAll(sharedState, stateDir)
    .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime));
  workerConfig.channels = {};
  workerConfig.session = config.session;
  fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
  fs.writeFileSync(workerPlugin.workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
  workerPlugin.gatewayConfigPath = configPath;
}
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

// ---- private makaron database = the V slice ----
const dbRel = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const dstPath = path.join(stateDir, dbRel);
fs.mkdirSync(path.dirname(dstPath), { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dstPath + suffix, { force: true });
assert.equal(spawnSync("cp", ["--reflink=auto", fixture, dstPath]).status, 0, "copy fixture");
if (!fs.existsSync(path.join(stateDir, "npm"))) {
  assert.equal(spawnSync("cp", ["-a", "--reflink=auto", path.join(sharedState, "npm"), path.join(stateDir, "npm")]).status, 0, "copy managed npm plugins");
}
const storePath = path.join(stateDir, "agents", "makaron", "sessions", "sessions.json");
const targets = (() => {
  const db = new DatabaseSync(dstPath, { readOnly: true });
  // Only runs whose window survives: their deletion plans delete transcript state, FTS included.
  const rows = db.prepare("SELECT n.session_key AS k, n.updated_at AS u FROM session_nodes n WHERE n.session_key LIKE 'agent:makaron:cron:%:run:%' AND EXISTS (SELECT 1 FROM session_windows w WHERE w.session_id = n.current_session_id AND w.session_key = n.session_key) ORDER BY n.updated_at").all();
  db.close();
  return rows;
})();
const deletionRuns = RUNS.filter((mode) => !mode.startsWith("reset"));
assert(targets.length >= deletionRuns.length, `fixture has ${targets.length} cron run sessions for ${deletionRuns.length} runs`);
const resetKey = (() => {
  const db = new DatabaseSync(dstPath, { readOnly: true });
  const row = db.prepare("SELECT session_key AS k FROM session_nodes WHERE session_key LIKE 'agent:makaron:feishu:%' AND entry_valid = 1 ORDER BY updated_at ASC LIMIT 1").get(); // the oldest: nothing in the Gateway touches it meanwhile
  db.close();
  return row?.k;
})();
assert(resetKey || deletionRuns.length === RUNS.length, "fixture has no Feishu session to reset");

const cacheDir = path.join(workDir, "cache");
fs.mkdirSync(cacheDir, { recursive: true });
const env = { ...process.env, XDG_CACHE_HOME: cacheDir, npm_config_cache: path.join(cacheDir, "npm"), OPENCLAW_GATEWAY_PORT: String(port), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim() };
const lines = [];
let gateway, gatewayStarts = 0;
function startGateway() {
  gatewayStarts += 1;
  gateway = spawn(process.execPath, ["--max-old-space-size=8192", `${dist}/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [gateway.stdout, gateway.stderr]) {
    s.setEncoding("utf8");
    let rest = "";
    s.on("data", (chunk) => {
      const parts = (rest + chunk).split(/\r?\n/u);
      rest = parts.pop();
      for (const line of parts.filter(Boolean)) lines.push({ at: Date.now(), line });
      if (lines.length > 40_000) lines.splice(0, lines.length - 40_000);
    });
  }
}
let client;
async function connectGateway() {
  const { GatewayClient } = await import(`${dist}/plugin-sdk/gateway-runtime.js`);
  const deadline = Date.now() + 900_000;
  let lastError;
  while (Date.now() < deadline) {
    if (gateway.exitCode !== null) {
      if (gatewayStarts === 1 && lines.some((l) => /Restart OpenClaw so state migrations run/u.test(l.line))) { startGateway(); continue; }
      throw new Error(`Gateway exited ${gateway.exitCode}\n${redact(lines.slice(-60).map((l) => l.line).join("\n"))}`);
    }
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { client?.stop(); reject(new Error("hello timeout")); }, 5_000);
        client = new GatewayClient({
          url: `ws://127.0.0.1:${port}`, token, deviceIdentity: null, clientName: "cli", mode: "cli",
          scopes: ["operator.admin", "operator.read", "operator.write"],
          onHelloOk: () => { clearTimeout(timeout); resolve(); },
          onConnectError: (error) => { clearTimeout(timeout); reject(error); },
        });
        client.start();
      });
      return;
    } catch (error) { lastError = error; client?.stop(); await sleep(1_000); }
  }
  throw lastError ?? new Error("candidate Gateway did not become ready");
}

function evictPageCache() {
  const r = spawnSync("python3", ["-c", "import os,sys\nfor p in sys.argv[1:]:\n  try:\n    fd=os.open(p,os.O_RDONLY); os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED); os.close(fd)\n  except FileNotFoundError: pass", dstPath, `${dstPath}-wal`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}
function startWriter() {
  const db = new DatabaseSync(dstPath);
  db.exec("PRAGMA busy_timeout = 30000");
  const keys = db.prepare("SELECT rowid AS r FROM session_nodes WHERE entry_valid = 1 AND session_key NOT LIKE 'agent:makaron:cron:%' ORDER BY random() LIMIT 20000").all().map((x) => x.r);
  const update = db.prepare("UPDATE session_nodes SET updated_at = updated_at + 1, entry_json = json_set(entry_json, '$.updatedAt', updated_at + 1) WHERE rowid = ?");
  const settle = db.prepare("UPDATE session_nodes SET entry_valid = 1 WHERE rowid = ?");
  let round = 0, commits = 0;
  const timer = setInterval(() => {
    try {
      db.exec("BEGIN IMMEDIATE");
      for (const r of keys.slice((round % 200) * 100, (round % 200) * 100 + 100)) { update.run(r); settle.run(r); }
      db.exec("COMMIT"); commits += 1;
    } catch { try { db.exec("ROLLBACK"); } catch {} }
    round += 1;
  }, 250);
  return () => { clearInterval(timer); db.close(); return commits; };
}
function verify(sessionKey) {
  const db = new DatabaseSync(dstPath, { readOnly: true });
  const sessionId = sessionKey.split(":").pop();
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  const v = {
    node: n("SELECT count(*) AS n FROM session_nodes WHERE session_key = ?", sessionKey),
    windows: n("SELECT count(*) AS n FROM session_windows WHERE session_key = ? OR session_id = ?", sessionKey, sessionId),
    events: n("SELECT count(*) AS n FROM transcript_events WHERE session_id = ?", sessionId),
    activeEvents: n("SELECT count(*) AS n FROM session_transcript_active_events WHERE session_id = ?", sessionId),
    indexState: n("SELECT count(*) AS n FROM session_transcript_index_state WHERE session_id = ?", sessionId),
    fts: n("SELECT count(*) AS n FROM session_transcript_fts WHERE session_id = ?", sessionId),
    archive: n("SELECT count(*) AS n FROM session_transcript_archives WHERE session_id = ? AND reason = 'deleted'", sessionId),
    nodesLeft: n("SELECT count(*) AS n FROM session_nodes"),
  };
  db.close();
  return v;
}

// V's bytes (db91-release-v2026.9.1-db91.6 with session-delete-stall-v1, read 2026-12-04); a mismatch
// means this is not V's code. Arm A overlays the session-delete-stall files so the runtime equals V.
const V_SHA = {
  "session-accessor.sqlite-entry-store-VfW3gyuj.js": "d989625c727dedd7ab59adbb8cf1a4a54adffd4f12234259c38253e6d0a6d98a",
  "service-CzmmKrEg.js": "81bb9a6867a14374433443c926c34cc0fa7194a6885324fe6884134e9afaa2be",
  "session-accessor-K0XuW6ln.js": "64b40f9cd7366e00f03ed726ec4f6eea92fc21f08921c214451497804773821a",
  "session-accessor.sqlite-lifecycle-state-CrB_K2kA.js": "c06721d55b53d7fb2d6ba25a02b2b1a81faa326420e12f4c368942b9947ffe4b",
  "session-transcript-index-9itOio9h.js": "7d14a3c07c3b78a216ce85d764444dce364990a342c77f1dd0230c9ea0025328",
  "cleanup-service-CHVXsp6n.js": "60bc0044a24db17edf235979333713c9bbece93a28e7ffd84fd2531d6149dafd",
  "sessions-eI69vxPt.js": "857f9ba9c282d29f4f20534942356edd9c48f7b953e5a88127b2f769665318b3",
  "session-history-eviction-d5aiCsHS.js": "2dce5e13809133fec7c135084d1167aba1a44d2cabf0f3c485bf478a7ba2cbee",
  "openclaw-agent-db-CUTe8BX6.js": "046d7a8253f5a97b1887bdbe5ae5d3826b6bae53aa84d5240e2f1216f4421cc5",
};
const { createHash } = await import("node:crypto");
const distBytes = Object.fromEntries(Object.entries(V_SHA).map(([f, sha]) => { const got = createHash("sha256").update(fs.readFileSync(path.join(dist, f))).digest("hex"); return [f, got === sha ? "V" : `differs ${got.slice(0, 12)}`]; }));
if (process.env.EXPECT_V_BYTES !== "0") assert(Object.values(distBytes).every((v) => v === "V"), `candidate runtime is not V's bytes: ${JSON.stringify(distBytes)}`);
const out = { distBytes, runtimeDist: dist, fixture: { path: fixture, bytes: fs.statSync(fixture).size, cronRunSessions: targets.length }, runs: [] };
startGateway();
try {
  await connectGateway();
  await sleep(Number(process.env.WARM_MS ?? 90_000));
  let deletion = 0;
  for (const [i, mode] of RUNS.entries()) {
    const reset = mode.startsWith("reset");
    const target = reset ? { k: resetKey, u: Date.now() - 86_400_000 } : targets[deletion++];
    const sessionId = target.k.split(":").pop();
    const before = (() => { const db = new DatabaseSync(dstPath, { readOnly: true }); const r = { events: db.prepare("SELECT count(*) AS n FROM transcript_events WHERE session_id = ?").get(sessionId).n, fts: db.prepare("SELECT count(*) AS n FROM session_transcript_fts WHERE session_id = ?").get(sessionId).n }; db.close(); return r; })();
    if (mode.includes("cold")) evictPageCache();
    const stopWriter = mode.includes("writer") ? startWriter() : null;
    const id = `run-${i}-${mode.replace(/\W/gu, "_")}`;
    // Deletions pass what V's sweep passes since session-delete-stall-v1 (skipEntryCounts); resets pass nothing.
    fs.writeFileSync(triggerFile, JSON.stringify({ id, kind: reset ? "reset" : "delete", sessionKey: target.k, storePath, nowMs: reset ? Date.now() : target.u + 86_400_000 + 1, skipEntryCounts: !reset }));
    const resultPath = path.join(resultDir, `${id}.json`);
    const deadline = Date.now() + 900_000;
    while (!fs.existsSync(resultPath) && Date.now() < deadline) await sleep(500);
    const writerCommits = stopWriter?.();
    assert(fs.existsSync(resultPath), `run ${id} produced no result`);
    const r = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    const after = reset ? (() => { const db = new DatabaseSync(dstPath, { readOnly: true }); const row = db.prepare("SELECT updated_at AS u FROM session_nodes WHERE session_key = ?").get(target.k); db.close(); return { node: row ? 1 : 0, updatedAt: row?.u }; })() : verify(target.k);
    const run = { mode, id, before, after, writerCommits, ...r };
    out.runs.push(run);
    const hold = (r.transactions ?? []).map((t) => `${t.holdMs}ms(wait ${t.beginWaitMs})`).join(" ");
    const ftsScan = (r.stmts ?? []).filter((x) => /session_transcript_fts" where "session_id"/u.test(x.sql)).map((x) => `${x.ms}ms`);
    const counts = (r.stmts ?? []).filter((x) => /CASE WHEN entry_valid = 1 THEN NULL/u.test(x.sql) && !/ where /iu.test(x.sql)).map((x) => `${x.ms}ms x${x.n}`);
    console.error(`[sds] ${mode}: wall ${r.wallMs} ms, max loop gap ${r.maxEventLoopGapMs} ms, tx ${hold}, removed ${r.removedEntries}, ftsScanDelete ${ftsScan.join(",") || "none"}, storeCounts ${counts.join(",") || "none"}, error ${r.error ? r.error.slice(0, 200) : "none"}; after ${JSON.stringify(after)}`);
    for (const s of (r.stmts ?? []).slice(0, 8)) console.error(`[sds]   ${s.ms}ms n=${s.n} max=${s.max} ${s.sql.slice(0, 150)}`);
    for (const p of (r.profileInclusive ?? []).slice(0, 18)) console.error(`[sds]   incl ${p}`);
    await sleep(Number(process.env.GAP_MS ?? 15_000));
  }
  out.gatewayWarnings = lines.filter((l) => /slow SQLite|liveness|timing gap|cron-reaper|reference/u.test(l.line)).slice(-40).map((l) => redact(l.line).slice(0, 400));
} finally {
  client?.stop();
  gateway.kill("SIGTERM");
  await sleep(5_000);
  if (gateway.exitCode === null) gateway.kill("SIGKILL");
}
console.log(JSON.stringify(out));
for (const r of out.runs) {
  assert.equal(r.error, undefined, `${r.id} failed: ${r.error}`);
  if (r.kind === "reset") {
    assert.equal(r.after.node, 1, `${r.id} lost the reset session`);
    continue;
  }
  assert.equal(r.removedEntries, 1, `${r.id} removed ${r.removedEntries}`);
  assert.equal(r.after.node, 0, `${r.id} left its node`);
  if (r.after.windows === 0) {
    // dropped: nothing of the transcript remains and the archive was persisted
    assert.deepEqual({ ...r.after, nodesLeft: 0 }, { node: 0, windows: 0, events: 0, activeEvents: 0, indexState: 0, fts: 0, archive: r.before.events > 0 ? 1 : 0, nodesLeft: 0 }, `${r.id} left state behind`);
  } else {
    // another node references the generation: the window is rehomed with its transcript intact
    assert.deepEqual([r.after.windows, r.after.events, r.after.fts], [1, r.before.events, r.before.fts], `${r.id} retained a damaged window`);
  }
}
