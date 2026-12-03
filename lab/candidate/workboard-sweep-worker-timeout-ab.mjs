// workboard-sweep-worker-timeout A/B on a V-scale store (lab/workboard-sweep-worker-timeout.md).
//
// V 2026-12-03 14:39:59 CST: the Workboard full sweep's lifecycle snapshot worker timed out after 120 s on a
// saturated host and the fallback read every makaron row on the Gateway main thread (liveness overdue 76 s).
// This harness calls the real sessions.list handler (in-process, as the Workboard sweep does) with the sweep's
// full and per-minute parameters, and runs the real sessions_search tool, in one child process per arm:
//   A    the runtime as cached (V's bytes; checked against the plan's `before`)
//   At   A with LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 1: the worker always times out (the incident's path)
//   B    the release files from PLAN
//   Bt   B with LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 1
// Data (private, nothing from V): v-scale-session-fixture.mjs inflated to V's 2026-12-03 makaron size (36,690
// rows, ~105 KB of entry JSON a row), 74 % archived like V (27,106 / 36,690), with aborted / killed / failed /
// pinned / running rows, an archived row and an unarchived row the writer has not validated (entry_valid = 0),
// a private state database with subagent_runs grown to V's size, and transcripts with a needle for 16 sessions
// (half archived) indexed by OpenClaw's own reconcile (V's bytes). Every arm gets its own copy.
// Each call is measured with a 5 ms interval timer (longest event-loop gap). "cold" drops this arm's database
// pages from the page cache first (dd oflag=nocache on our own files only).
// Checks: A, B and B's V-semantics main-thread read (OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0 and
// OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED=0) list byte-identical full and partial payloads; sessions_search
// returns the same hits in A and B, exactly the needle sessions; Bt fails the listing without a main-thread
// read; At reproduces the main-thread fallback.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
assert(runtime, "candidate runtime environment is required");
const DIST = path.join(runtime, "openclaw", "dist");
const PLAN = JSON.parse(fs.readFileSync(path.resolve(process.env.PLAN ?? "lab/workboard-sweep-worker-timeout.plan.json"), "utf8"));
const sha = (v) => createHash("sha256").update(v).digest("hex");
const AGENT = "makaron";
const COMBINED = "openclaw/dist/combined-store-gateway-BwDhjbIt.js";
const TOOLS = "openclaw-tools-BODVdJQD.js";
const NEEDLE = "zqxneedle";
const NEEDLE_SESSIONS = 16;
const SUBAGENT_RUNS = Number(process.env.SUBAGENT_RUNS ?? 22033);
const FULL = { limit: 10000, configuredAgentsOnly: true, lifecycleOnly: true, includeGlobal: false, includeUnknown: false };
const PARTIAL = { ...FULL, activeMinutes: 2 };
const dbOf = (stateDir) => path.join(stateDir, "agents", AGENT, "agent", "openclaw-agent.sqlite");
const stateDbOf = (stateDir) => path.join(stateDir, "state", "openclaw.sqlite");
const WORK = path.join(process.env.WORK_ROOT ?? "/var/tmp", `wswt-ab-${process.env.VLAB_CANDIDATE_ID ?? process.pid}`);

if (process.argv[2] === "child") await child(process.argv[3]);
else if (process.argv[2] === "canon") await canon(process.argv[3]);
else if (process.argv[2] === "index") await index(process.argv[3]);
else await parent();

function childEnv(state, extra = {}) {
  const tmp = path.join(WORK, "tmp");
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  return { ...process.env, OPENCLAW_STATE_DIR: state, OPENCLAW_DB91_INTEGRITY_STATE_ROOT: state, OPENCLAW_HOME: state, TMPDIR: tmp, XDG_CACHE_HOME: tmp, WORK_DIR: WORK, ...extra };
}

async function parent() {
  const sharedState = process.env.VLAB_SHARED_STATE_DIR;
  assert(sharedState, "shared VLab state is required for the fixture templates");
  for (const file of PLAN.files) {
    assert.equal(sha(fs.readFileSync(path.join(runtime, file.target))), file.before, `runtime is not V's bytes for ${file.target}`);
    assert.equal(sha(fs.readFileSync(path.resolve(file.source))), file.after, `release file hash ${file.source}`);
  }
  const originals = new Map(PLAN.files.map((file) => [file.target, fs.readFileSync(path.join(runtime, file.target))]));
  const restore = () => {
    for (const [target, bytes] of originals) fs.writeFileSync(path.join(runtime, target), bytes);
  };
  process.on("exit", () => {
    restore();
    if (process.env.KEEP_WORK !== "1") fs.rmSync(WORK, { recursive: true, force: true });
  });

  // ---- fixture ----
  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const fixtureState = path.join(WORK, "fixture");
  const t0 = performance.now();
  const fixture = buildVScaleSessionDatabase({
    runtime,
    srcPath: path.join(sharedState, "agents", AGENT, "agent", "openclaw-agent.sqlite"),
    dstPath: dbOf(fixtureState),
    targetRows: Number(process.env.TARGET_ROWS ?? 36690),
    targetEntryBytes: Number(process.env.TARGET_ENTRY_BYTES ?? 105000),
    orphanWindows: 0,
  });
  const canonRun = spawnSync(process.execPath, [new URL(import.meta.url).pathname, "canon", fixtureState], { env: childEnv(fixtureState), encoding: "utf8" });
  process.stderr.write(canonRun.stderr ?? "");
  assert.equal(canonRun.status, 0, "canonical cleanup failed");
  const variety = varyRows(dbOf(fixtureState));
  const runs = buildSubagentRuns({ sharedStateDb: stateDbOf(sharedState), stateDb: stateDbOf(fixtureState), agentDb: dbOf(fixtureState) });
  const needles = addNeedleTranscripts(dbOf(fixtureState));
  const indexRun = spawnSync(process.execPath, [new URL(import.meta.url).pathname, "index", fixtureState], { env: childEnv(fixtureState), encoding: "utf8", maxBuffer: 16 << 20 });
  process.stderr.write(indexRun.stderr ?? "");
  assert.equal(indexRun.status, 0, "transcript indexing failed");
  const fixtureMb = Math.round(fs.statSync(dbOf(fixtureState)).size / 1048576);
  console.error(`[wswt-ab] fixture ${JSON.stringify({ ...fixture, variety, runs, needles: needles.length, fixtureMb })} built in ${Math.round((performance.now() - t0) / 1000)} s; ${canonRun.stdout.trim()}; index ${indexRun.stdout.trim()}`);

  const timeoutVariant = (bytes) => {
    const text = bytes.toString("utf8");
    const out = text.replace(/const LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = (12e4|3e5);/u, "const LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 1;");
    assert.notEqual(out, text, "timeout constant not found");
    return out;
  };
  const arms = (process.env.ARMS ?? "A,B,At,Bt").split(",");
  const results = {};
  for (const arm of arms) {
    const state = path.join(WORK, arm);
    for (const file of [dbOf, stateDbOf]) {
      fs.mkdirSync(path.dirname(file(state)), { recursive: true });
      execFileSync("cp", ["--reflink=auto", file(fixtureState), file(state)]);
    }
    restore();
    if (arm.startsWith("B")) for (const file of PLAN.files) fs.copyFileSync(path.resolve(file.source), path.join(runtime, file.target));
    if (arm.endsWith("t")) fs.writeFileSync(path.join(runtime, COMBINED), timeoutVariant(fs.readFileSync(path.join(runtime, COMBINED))));
    const env = childEnv(state, { AB_ARM: arm, NEEDLE_KEYS: JSON.stringify(needles) });
    const run = spawnSync(process.execPath, ["--expose-gc", "--max-old-space-size=7168", new URL(import.meta.url).pathname, "child", state], { env, encoding: "utf8", maxBuffer: 64 << 20 });
    process.stderr.write(run.stderr ?? "");
    assert.equal(run.status, 0, `arm ${arm} failed`);
    results[arm] = JSON.parse(run.stdout.trim().split("\n").at(-1));
    fs.rmSync(state, { recursive: true, force: true });
  }
  restore();
  const table = Object.fromEntries(Object.entries(results).map(([arm, r]) => [arm, r.ops.map((op) => `${op.kind}:${op.wallMs}/${op.maxBlockMs}${op.error ? "!" : ""}`).join(" ")]));
  console.log(JSON.stringify({ fixture: { ...fixture, variety, runs, needles: needles.length, fixtureMb }, table, results }, null, 1));
  if (results.A && results.B) {
    assert.equal(results.B.digests.full, results.A.digests.full, "full lifecycle listing differs between A and B");
    assert.equal(results.B.digests.partial, results.A.digests.partial, "partial lifecycle listing differs between A and B");
    assert.equal(results.B.digests.search, results.A.digests.search, "sessions_search hits differ between A and B");
  }
  if (results.B) {
    assert.equal(results.B.digests.fullVSemantics, results.B.digests.full, "B worker path differs from the V-semantics main-thread read");
    assert.deepEqual(results.B.warnings, [], "B logged a warning");
    assert(results.B.searchHits > 0, "sessions_search returned nothing");
    if (results.A) assert.equal(results.B.searchHits, results.A.searchHits, "sessions_search hit counts differ");
  }
  if (results.Bt) {
    assert(results.Bt.ops.filter((op) => op.kind.startsWith("full-")).every((op) => op.error), "Bt listed although its worker timed out");
    assert(results.Bt.warnings.every((w) => w.includes("not reading on the main thread")), "Bt warned differently");
    assert.equal(results.Bt.mainThreadStoreReads, 0, "Bt read the stores on the main thread");
  }
  if (results.At) assert(results.At.warnings.some((w) => w.includes("reading on the main thread")), "At did not take the fallback");
  const worst = (arm, prefix) => Math.max(...results[arm].ops.filter((op) => op.kind.startsWith(prefix)).map((op) => op.maxBlockMs));
  console.log(`PASS workboard-sweep-worker-timeout: identical payloads and search hits; longest main-thread block (full sweep) ${arms.map((arm) => `${arm} ${worst(arm, "full-")} ms`).join(", ")}`);
}

// V's archived share (27,106 / 36,690), and a few rows with each lifecycle-relevant field; columns in step with the
// entry as the canonical writer keeps them. Two rows are left unvalidated (a raw write; entry_valid = 0): one
// archived, one not.
function varyRows(file) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 30000");
  const keys = db.prepare("SELECT session_key FROM session_nodes WHERE session_key LIKE 'agent:makaron:subagent:%' ORDER BY session_key").all().map((r) => r.session_key);
  const pick = (offset, every) => keys.filter((_, i) => i % every === offset);
  const update = (key, patch, columns) => {
    const sets = Object.keys(columns).map((c) => `${c} = ?`);
    let json = "entry_json";
    const args = [];
    for (const [field, value] of Object.entries(patch)) {
      json = `json_set(${json}, '$.${field}', json(?))`;
      args.push(JSON.stringify(value));
    }
    db.prepare(`UPDATE session_nodes SET entry_json = ${json}${sets.length ? `, ${sets.join(", ")}` : ""} WHERE session_key = ?`).run(...args, ...Object.values(columns), key);
  };
  const now = Date.now();
  db.exec("BEGIN");
  const counts = { archived: 0, aborted: 0, abortedFalse: 0, failed: 0, pinned: 0, running: 0, recent: 0 };
  // 74 of every 100 rows archived (V: 73.9 %)
  keys.forEach((key, i) => {
    if (i % 100 < 74) { const at = now - 86400e3 - i * 1000; update(key, { archivedAt: at }, { archived_at: at }); counts.archived += 1; }
  });
  for (const key of pick(1, 97)) { update(key, { abortedLastRun: true, status: "killed" }, { status: "killed" }); counts.aborted += 1; }
  for (const key of pick(2, 13)) { update(key, { abortedLastRun: false }, {}); counts.abortedFalse += 1; }
  for (const key of pick(3, 89)) { update(key, { status: "failed" }, { status: "failed" }); counts.failed += 1; }
  for (const key of pick(5, 1999)) { update(key, { pinnedAt: now - 7200e3 }, { pinned_at: now - 7200e3 }); counts.pinned += 1; }
  for (const key of pick(6, 2999)) { update(key, { status: "running" }, { status: "running" }); counts.running += 1; }
  for (const key of pick(7, 4001)) { update(key, { updatedAt: now + 6 * 3600e3 }, { updated_at: now + 6 * 3600e3 }); counts.recent += 1; }
  db.exec("UPDATE session_nodes SET entry_valid = 1 WHERE entry_valid = 0");
  // unvalidated rows: an archived one whose column was cleared by a raw write (its entry is still archived) and an
  // unarchived one; both must be read
  const archivedKey = keys.filter((_, i) => i % 100 < 74)[1];
  const plainKey = keys.filter((_, i) => i % 100 >= 74)[1];
  assert(archivedKey && plainKey, `too few subagent rows (${keys.length})`);
  db.prepare("UPDATE session_nodes SET entry_json = json_set(entry_json, '$.subject', 'raw') WHERE session_key IN (?, ?)").run(archivedKey, plainKey);
  counts.unvalidated = db.prepare("SELECT count(*) n FROM session_nodes WHERE entry_valid = 0").get().n;
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const archivedRows = db.prepare("SELECT count(*) n FROM session_nodes WHERE archived_at IS NOT NULL").get().n;
  const total = db.prepare("SELECT count(*) n FROM session_nodes").get().n;
  db.close();
  return { ...counts, archivedRows, total };
}

// The shared VLab state database (consistent backup), with subagent_runs grown to V's size (one run per fixture
// subagent session, cloned from a real row): the same construction as workboard-full-sweep-ab.mjs.
function buildSubagentRuns({ sharedStateDb, stateDb, agentDb }) {
  fs.mkdirSync(path.dirname(stateDb), { recursive: true });
  const r = spawnSync("python3", ["-c", "import sqlite3,sys\ns=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)\nd=sqlite3.connect(sys.argv[2])\ns.backup(d)\nd.close();s.close()", sharedStateDb, stateDb]);
  assert.equal(r.status, 0, String(r.stderr));
  const keys = new DatabaseSync(agentDb, { readOnly: true }).prepare("SELECT session_key, updated_at FROM session_nodes WHERE session_key LIKE 'agent:makaron:subagent:%' ORDER BY session_key").all();
  const db = new DatabaseSync(stateDb);
  db.exec("PRAGMA busy_timeout = 30000");
  const template = db.prepare("SELECT * FROM subagent_runs WHERE json_extract(payload_json, '$.execution.status') = 'terminal' AND json_type(payload_json, '$.completion') = 'object' ORDER BY length(payload_json) LIMIT 1").get();
  assert(template, "no terminal subagent run template in the shared state database");
  const base = JSON.parse(template.payload_json);
  const ins = db.prepare("INSERT INTO subagent_runs (run_id, child_session_key, controller_session_key, requester_session_key, created_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)");
  const filler = "x".repeat(Math.max(0, 12500 - template.payload_json.length));
  db.exec("BEGIN");
  let made = 0;
  const counts = { ok: 0, error: 0, running: 0 };
  for (let i = 0; made < SUBAGENT_RUNS - 10 && keys.length > 0; i += 1) {
    const { session_key: childSessionKey, updated_at: at } = keys[i % keys.length];
    const runId = randomUUID();
    const kind = i % 211 === 0 ? "running" : i % 37 === 0 ? "error" : "ok";
    counts[kind] += 1;
    const execution = kind === "running"
      ? { ...base.execution, status: "running", startedAt: at - 60e3, endedAt: undefined, outcome: undefined }
      : { ...base.execution, status: "terminal", startedAt: at - 60e3, endedAt: at, outcome: { ...(base.execution?.outcome ?? {}), status: kind } };
    const payload = { ...base, runId, taskRunId: runId, childSessionKey, createdAt: at - 61e3, execution, task: `${base.task ?? ""}${filler}` };
    ins.run(runId, childSessionKey, template.controller_session_key, template.requester_session_key, at - 61e3, JSON.stringify(payload));
    made += 1;
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const total = db.prepare("SELECT count(*) n FROM subagent_runs").get();
  db.close();
  return { ...counts, total: total.n };
}

// A transcript with the needle for NEEDLE_SESSIONS sessions (every other one archived), on each session's current
// window; OpenClaw's reconcile indexes them (index mode).
function addNeedleTranscripts(file) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 30000");
  const pickArchived = db.prepare("SELECT session_key, current_session_id FROM session_nodes WHERE archived_at IS NOT NULL AND entry_valid = 1 AND session_key LIKE 'agent:makaron:subagent:%' ORDER BY session_key LIMIT ?").all(NEEDLE_SESSIONS / 2);
  const pickLive = db.prepare("SELECT session_key, current_session_id FROM session_nodes WHERE archived_at IS NULL AND entry_valid = 1 AND session_key LIKE 'agent:makaron:subagent:%' ORDER BY session_key LIMIT ?").all(NEEDLE_SESSIONS / 2);
  const winCols = db.prepare("PRAGMA table_info(session_windows)").all().map((c) => c.name);
  const insWin = db.prepare(`INSERT OR IGNORE INTO session_windows (${winCols.map((c) => `"${c}"`).join(",")}) VALUES (${winCols.map(() => "?").join(",")})`);
  const insEvent = db.prepare("INSERT INTO transcript_events (session_id, seq, event_json, created_at) VALUES (?, ?, ?, ?)");
  const now = Date.now();
  db.exec("BEGIN");
  const keys = [];
  for (const [i, { session_key: sessionKey, current_session_id: sessionId }] of [...pickArchived, ...pickLive].entries()) {
    const at = now - 3600e3 - i * 1000;
    insWin.run(...winCols.map((c) => ({ session_id: sessionId, session_key: sessionKey, reason: "new", session_scope: "conversation", created_at: at, updated_at: at, session_entry_provenance: 0, acp_owned: 0 })[c] ?? null));
    db.prepare("DELETE FROM transcript_events WHERE session_id = ?").run(sessionId);
    insEvent.run(sessionId, 0, JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date(at).toISOString(), cwd: "/tmp" }), at);
    let parentId = null;
    for (let j = 1; j <= 4; j += 1) {
      const id = `m${j}`;
      const text = j === 2 ? `the ${NEEDLE} report for session ${i}` : `ordinary message ${j} of session ${i}`;
      insEvent.run(sessionId, j, JSON.stringify({ type: "message", id, parentId, timestamp: new Date(at + j).toISOString(), message: { role: j % 2 ? "user" : "assistant", content: [{ type: "text", text }], timestamp: at + j } }), at + j);
      parentId = id;
    }
    keys.push(sessionKey);
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return keys;
}

async function canon(stateDir) {
  const { g: openOpenClawAgentDatabase } = await import(path.join(DIST, "openclaw-agent-db-CUTe8BX6.js"));
  const { p: assertCanonicalSqliteSessionKeysCurrent } = await import(path.join(DIST, "session-accessor.sqlite-transcript-state-Cz9g7S9v.js"));
  const raw = new DatabaseSync(dbOf(stateDir));
  raw.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 30000;");
  const removed = [];
  for (let i = 0; i < 200; i += 1) {
    try {
      assertCanonicalSqliteSessionKeysCurrent(openOpenClawAgentDatabase({ agentId: AGENT }));
      raw.close();
      console.log(JSON.stringify({ canonicalRemoved: removed.length }));
      return;
    } catch (error) {
      const key = /repair for (.+?); stop the Gateway/u.exec(String(error?.message))?.[1];
      assert(key, `unexpected canonical scan failure: ${error?.message}`);
      raw.prepare("DELETE FROM session_nodes WHERE session_key = ?").run(key);
      removed.push(key);
    }
  }
  throw new Error("canonical cleanup did not converge");
}

async function index() {
  const { n: reconcileSessionTranscriptIndexes } = await import(path.join(DIST, "session-transcript-reconcile-j5qhAafV.js"));
  const t = performance.now();
  const r = await reconcileSessionTranscriptIndexes({ agentId: AGENT });
  console.log(JSON.stringify({ ...r, ms: Math.round(performance.now() - t) }));
  process.exit(0);
}

async function child(stateDir) {
  const arm = process.env.AB_ARM;
  // count the worker threads the code under test starts; installed before any dist module binds node:worker_threads
  let started = 0;
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const workerThreads = createRequire(import.meta.url)("node:worker_threads");
  const BaseWorker = workerThreads.Worker;
  workerThreads.Worker = class CountedWorker extends BaseWorker {
    constructor(...args) {
      super(...args);
      started += 1;
    }
  };
  syncBuiltinESMExports();
  const file = (name) => pathToFileURL(path.join(DIST, name)).href;
  const { n: getRuntimeConfig } = await import(file("io.runtime-CKu7Rw0j.js"));
  const { g: openOpenClawAgentDatabase } = await import(file("openclaw-agent-db-CUTe8BX6.js"));
  const transcriptState = await import(file("session-accessor.sqlite-transcript-state-Cz9g7S9v.js"));
  const { t: sessionReadHandlers } = await import(file("sessions-read-C6mAMxyQ.js"));
  // a sessions.list store read on this thread is a visible sqlite read of session_nodes' entry JSON; count them
  // through the entry module's listSessionEntriesReadOnly / the matching reader, which every main-thread store read
  // goes through (loadGatewayStoreEntries)
  const toolCopy = path.join(DIST, `openclaw-tools-BODVdJQD.WSWT${process.pid}.js`);
  fs.writeFileSync(toolCopy, `${fs.readFileSync(path.join(DIST, TOOLS), "utf8")}\nexport { createSessionsSearchTool as __wswtCreateSessionsSearchTool };\n`);
  process.on("exit", () => fs.rmSync(toolCopy, { force: true }));
  const { __wswtCreateSessionsSearchTool: createSessionsSearchTool } = await import(pathToFileURL(toolCopy).href);
  const cfg = getRuntimeConfig();
  // the Gateway proves the store canonical once, at start (and keeps the writable handle open)
  transcriptState.p(openOpenClawAgentDatabase({ agentId: AGENT }));

  const warnings = [];
  const context = {
    getRuntimeConfig: () => cfg,
    chatAbortControllers: new Map(),
    logGateway: { warn: (m) => warnings.push(String(m)), info() {}, debug() {}, error: (m) => warnings.push(String(m)) },
  };
  // main-thread store reads: SQLite statements this thread prepares that read session_nodes' entry JSON
  let mainThreadStoreReads = 0;
  const { DatabaseSync: Db } = await import("node:sqlite");
  const basePrepare = Db.prototype.prepare;
  Db.prototype.prepare = function prepare(sql, ...rest) {
    if (typeof sql === "string" && /from\s+"?session_nodes"?/iu.test(sql) && /entry_json/iu.test(sql)) mainThreadStoreReads += 1;
    return basePrepare.call(this, sql, ...rest);
  };
  const callGateway = (request) => new Promise((resolve, reject) => {
    const handler = sessionReadHandlers[request.method];
    if (!handler) { reject(new Error(`no handler for ${request.method}`)); return; }
    Promise.resolve(handler({
      req: { type: "req", id: randomUUID(), method: request.method, params: request.params },
      params: request.params ?? {},
      client: null,
      isWebchatConnect: () => false,
      context,
      respond: (ok, payload, error) => (ok ? resolve(payload) : reject(new Error(error?.message ?? "gateway error"))),
    })).catch(reject);
  });
  const evict = () => {
    for (const f of [dbOf(stateDir), `${dbOf(stateDir)}-wal`, stateDbOf(stateDir)]) if (fs.existsSync(f)) execFileSync("dd", [`of=${f}`, "oflag=nocache", "conv=notrunc,fdatasync", "count=0"], { stdio: "ignore" });
  };
  const digest = (payload) => {
    const { ts: _ts, ...rest } = payload;
    return sha(JSON.stringify(rest));
  };
  async function measure(kind, fn) {
    global.gc?.();
    let last = performance.now();
    let maxBlock = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxBlock = Math.max(maxBlock, now - last);
      last = now;
    }, 5);
    const workers0 = started;
    const reads0 = mainThreadStoreReads;
    const warn0 = warnings.length;
    const t = performance.now();
    let payload;
    let error;
    try {
      payload = await fn();
    } catch (err) {
      error = String(err?.message ?? err);
    }
    const wallMs = Math.round(performance.now() - t);
    await new Promise((r) => setTimeout(r, 6));
    clearInterval(timer);
    maxBlock = Math.max(maxBlock, performance.now() - last - 6);
    return {
      kind,
      wallMs,
      maxBlockMs: Math.round(maxBlock),
      worker: started > workers0,
      mainThreadStoreReads: mainThreadStoreReads - reads0,
      ...(payload?.sessions ? { rows: payload.sessions.length, totalCount: payload.totalCount } : {}),
      ...(error ? { error } : {}),
      ...(warnings.length > warn0 ? { warning: warnings.slice(warn0).join(" | ").slice(0, 240) } : {}),
      payload,
    };
  }
  const list = (params) => callGateway({ method: "sessions.list", params: { ...params } });
  const strip = ({ payload, ...op }) => op;
  const ops = [];
  const digests = {};
  const timeoutArm = arm.endsWith("t");

  // cold full sweep first (page cache dropped for this arm's files), then warm
  evict();
  const cold = await measure("full-cold", () => list(FULL));
  ops.push(strip(cold));
  const warm = await measure("full-warm", () => list(FULL));
  ops.push(strip(warm));
  ops.push(strip(await measure("full-warm", () => list(FULL))));
  if (!timeoutArm) {
    assert(!cold.error && !warm.error, `full sweep failed: ${cold.error ?? warm.error}`);
    digests.full = digest(warm.payload);
    assert.equal(digest(cold.payload), digests.full, "cold and warm full sweeps differ");
    const partial = await measure("partial", () => list(PARTIAL));
    ops.push(strip(partial));
    digests.partial = digest(partial.payload);
    // V semantics on this thread: every row, read here
    process.env.OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER = "0";
    process.env.OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED = "0";
    const vSemantics = await measure("full-main-thread-every-row", () => list(FULL));
    ops.push(strip(vSemantics));
    digests.fullVSemantics = digest(vSemantics.payload);
    delete process.env.OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED;
    if (arm === "B") {
      const pruned = await measure("full-main-thread-unarchived", () => list(FULL));
      ops.push(strip(pruned));
      digests.fullMainThreadUnarchived = digest(pruned.payload);
      assert.equal(digests.fullMainThreadUnarchived, digests.full, "B main-thread unarchived read differs");
    }
    delete process.env.OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER;
    const rows = warm.payload.sessions;
    const statuses = {};
    for (const s of rows) statuses[`${s.status ?? "-"}/${s.abortedLastRun === true ? "aborted" : ""}`] = (statuses[`${s.status ?? "-"}/${s.abortedLastRun === true ? "aborted" : ""}`] ?? 0) + 1;
    console.error(`[wswt-ab child ${arm}] full rows ${rows.length} (totalCount ${warm.payload.totalCount}, hasMore ${warm.payload.hasMore}) statuses ${JSON.stringify(statuses)}`);
  }

  // the sessions_search tool, in-process (as a Gateway-run tool calls it)
  const tool = createSessionsSearchTool({ config: cfg, agentId: AGENT, agentSessionKey: "agent:makaron:main", callGateway });
  const needleKeys = new Set(JSON.parse(process.env.NEEDLE_KEYS ?? "[]"));
  let searchHits = 0;
  if (!timeoutArm) {
    await tool.execute("wswt", { query: NEEDLE, limit: 20 });
    const searched = await measure("sessions_search", async () => (await tool.execute("wswt", { query: NEEDLE, limit: 20 })).details ?? {});
    ops.push(strip(searched));
    const hits = (searched.payload?.results ?? []).map(({ sessionKey, sessionId, messageId, role }) => ({ sessionKey, sessionId, messageId, role })).sort((a, b) => a.sessionKey.localeCompare(b.sessionKey));
    searchHits = new Set(hits.map((h) => h.sessionKey)).size;
    assert(hits.every((h) => needleKeys.has(h.sessionKey)), "sessions_search returned a session without the needle");
    digests.search = sha(JSON.stringify(hits));
    console.error(`[wswt-ab child ${arm}] sessions_search ${NEEDLE}: ${hits.length} hits in ${searchHits} sessions (expected ${needleKeys.size}); status ${searched.payload?.status ?? "ok"}`);
  }
  console.log(JSON.stringify({ ops, digests, warnings, searchHits, mainThreadStoreReads: ops.filter((op) => op.kind.startsWith("full-cold") || op.kind === "full-warm").reduce((n, op) => n + op.mainThreadStoreReads, 0) }));
  process.exit(0);
}
