// sessions-list-listable A/B on a V-scale store (lab/sessions-list-listable.md).
//
// V 2026-12-06 22:03:42-22:05:58 CST: four sessions_list tool calls sent sessions.list with the tool's page parameters
// (limit 200, archived false, includeGlobal/includeUnknown true, no agentId). Each ordinary listing read every row of
// every store on the snapshot worker, one read after another, for callers that had already given up after 10 s.
// This harness calls the real sessions.list handler in-process, one child process per arm:
//   A    the runtime as cached (V's bytes; checked against the plan's `before`)
//   B    the release files from PLAN
//   A2   A again, after B: what the time-dependent variants change by themselves between runs
// Data (private, nothing from V): v-scale-session-fixture.mjs inflated to V's 2026-12-06 makaron size (39,663 rows,
// ~105 KB of entry JSON a row), 72.5 % archived like V (28,754 / 39,663), plus lineage: 30 unarchived parents near the
// top of the list, each with 4 archived and some unarchived children (spawnedBy = parentSessionKey = parent, status
// running, no subagent run, so the parent's row lists them as stored children), two rows not validated yet (one
// archived), and subagent_runs grown to V's size. Every arm gets its own copy.
// Measured per call: wall time, longest event-loop gap (5 ms timer), worker threads started, peak heap growth.
// Checks:
//   - every variant's payload is identical in A and B (apart from `ts` and the arm's own state path; the two variants
//     whose rows depend on the time of the listing may differ only where A differs from A2), and in B with
//     OPENCLAW_V_SESSIONS_LIST_LISTABLE=0 (every row, same process, right after);
//   - the fixture exercises the risk: some selected parent lists an archived child;
//   - B: four concurrent tool listings start at most two worker reads; three callers that leave before their read
//     starts cost no read and get UNAVAILABLE; a lone caller that leaves during its read skips the main-thread rows.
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
const PLAN = JSON.parse(fs.readFileSync(path.resolve(process.env.PLAN ?? "lab/sessions-list-listable.plan.json"), "utf8"));
const sha = (v) => createHash("sha256").update(v).digest("hex");
const AGENT = "makaron";
// variants whose payloads are kept for the A/B comparison (other variants compare by digest)
const SAMPLES = ["toolPage", "archivedTrue", "spawnedByParent", "everyUnarchived", "activeWindow"];
// Variants whose rows depend on the time of the listing (the activeMinutes cutoff; child links of finished children
// expire 30 min after they ended, among 10,000 rows some always cross while the arms run): A and B are compared
// beyond what A differs from itself in a second run (arm A2).
const TIME_DEPENDENT = new Set(["everyUnarchived", "activeWindow"]);
const SUBAGENT_RUNS = Number(process.env.SUBAGENT_RUNS ?? 22033);
const ARCHIVED_SHARE = Number(process.env.ARCHIVED_SHARE ?? 0.725);
const PARENTS = 30;
const ARCHIVED_CHILDREN_PER_PARENT = 4;
// the sessions_list tool's page, as the wire carries it (undefined keys dropped)
const TOOL_PAGE = { limit: 200, offset: 0, archived: false, includeDerivedTitles: false, includeLastMessage: false, includeGlobal: true, includeUnknown: true };
// four requests the response cache cannot join (on V every listing saw a new fence: transcripts kept changing)
const BURST = [
  TOOL_PAGE,
  { ...TOOL_PAGE, includeDerivedTitles: undefined },
  { ...TOOL_PAGE, includeLastMessage: undefined },
  { ...TOOL_PAGE, includeDerivedTitles: undefined, includeLastMessage: undefined },
].map((p) => JSON.parse(JSON.stringify(p)));
const dbOf = (stateDir) => path.join(stateDir, "agents", AGENT, "agent", "openclaw-agent.sqlite");
const stateDbOf = (stateDir) => path.join(stateDir, "state", "openclaw.sqlite");
const WORK = path.join(process.env.WORK_ROOT ?? "/var/tmp", `sll-ab-${process.env.VLAB_CANDIDATE_ID ?? process.pid}`);

if (process.argv[2] === "child") await child(process.argv[3]);
else if (process.argv[2] === "canon") await canon(process.argv[3]);
else await parent();

function childEnv(state, extra = {}) {
  const tmp = path.join(WORK, "tmp");
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  return { ...process.env, OPENCLAW_STATE_DIR: state, OPENCLAW_DB91_INTEGRITY_STATE_ROOT: state, OPENCLAW_HOME: state, TMPDIR: tmp, XDG_CACHE_HOME: tmp, WORK_DIR: WORK, ...extra };
}

function log(label, value) {
  console.error(`[${new Date().toISOString()}] ${label}: ${JSON.stringify(value)}`);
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
    targetRows: Number(process.env.TARGET_ROWS ?? 39663),
    targetEntryBytes: Number(process.env.TARGET_ENTRY_BYTES ?? 105000),
    orphanWindows: 0,
  });
  const canonRun = spawnSync(process.execPath, [new URL(import.meta.url).pathname, "canon", fixtureState], { env: childEnv(fixtureState), encoding: "utf8" });
  process.stderr.write(canonRun.stderr ?? "");
  assert.equal(canonRun.status, 0, "canonical cleanup failed");
  const runs = buildSubagentRuns({ sharedStateDb: stateDbOf(sharedState), stateDb: stateDbOf(fixtureState), agentDb: dbOf(fixtureState) });
  const shape = shapeRows(dbOf(fixtureState), stateDbOf(fixtureState));
  const canonAfter = spawnSync(process.execPath, [new URL(import.meta.url).pathname, "canon", fixtureState], { env: childEnv(fixtureState, { CANON_STRICT: "1" }), encoding: "utf8" });
  process.stderr.write(canonAfter.stderr ?? "");
  assert.equal(canonAfter.status, 0, "the shaped fixture is not canonical");
  const fixtureMb = Math.round(fs.statSync(dbOf(fixtureState)).size / 1048576);
  const fixtureInfo = { ...fixture, runs, shape: { ...shape, lineage: undefined }, fixtureMb };
  log("fixture", { ...fixtureInfo, builtS: Math.round((performance.now() - t0) / 1000) });

  const arms = (process.env.ARMS ?? "A,B").split(",");
  const results = {};
  for (const arm of arms) {
    const state = path.join(WORK, arm);
    for (const file of [dbOf, stateDbOf]) {
      fs.mkdirSync(path.dirname(file(state)), { recursive: true });
      execFileSync("cp", ["--reflink=auto", file(fixtureState), file(state)]);
    }
    restore();
    if (arm.startsWith("B")) for (const file of PLAN.files) fs.copyFileSync(path.resolve(file.source), path.join(runtime, file.target));
    const env = childEnv(state, { AB_ARM: arm, LINEAGE: JSON.stringify(shape.lineage) });
    const run = spawnSync(process.execPath, ["--expose-gc", `--max-old-space-size=${process.env.HEAP_MB ?? 7168}`, new URL(import.meta.url).pathname, "child", state], { env, encoding: "utf8", maxBuffer: 64 << 20 });
    process.stderr.write(run.stderr ?? "");
    assert.equal(run.status, 0, `arm ${arm} failed`);
    results[arm] = JSON.parse(run.stdout.trim().split("\n").at(-1));
    log(`arm ${arm}`, { ops: results[arm].ops, parentRow: results[arm].parentRow, archivedChildRows: results[arm].archivedChildRows, warnings: results[arm].warnings.slice(0, 8) });
    fs.rmSync(state, { recursive: true, force: true });
  }
  restore();
  const failures = [];
  const check = (ok, message) => { if (!ok) failures.push(message); };
  const diffs = {};
  const sample = (arm, name) => JSON.parse(fs.readFileSync(path.join(WORK, `${arm}-${name}.json`), "utf8"));
  if (results.A && results.B) {
    for (const name of SAMPLES) {
      diffs[name] = { AB: diffPaths(sample("A", name), sample("B", name)) };
      if (results.A2) diffs[name].AA2 = diffPaths(sample("A", name), sample("A2", name));
    }
    log("sample differences (A vs B, A vs A2)", diffs);
    for (const [name, digest] of Object.entries(results.A.digests)) {
      if (TIME_DEPENDENT.has(name)) continue;
      check(results.B.digests[name] === digest, `variant ${name} differs between A and B`);
    }
    for (const [name, d] of Object.entries(diffs)) {
      const ab = d.AB.filter((x) => !isVolatile(x.path));
      if (!TIME_DEPENDENT.has(name)) {
        check(ab.length === 0, `variant ${name}: A and B differ beyond time fields: ${JSON.stringify(ab.slice(0, 5))}`);
        continue;
      }
      // a time-dependent variant: A and B may differ only where A also differs from A2, the same code run later
      check(Boolean(results.A2), `variant ${name} needs arm A2`);
      if (!results.A2) continue;
      const aa2 = d.AA2.filter((x) => !isVolatile(x.path));
      const aa2Paths = new Set(aa2.map((x) => x.path));
      const unexplained = ab.filter((x) => !aa2Paths.has(x.path));
      check(unexplained.length === 0, `variant ${name}: A and B differ where A and A2 do not: ${JSON.stringify(unexplained.slice(0, 5))}`);
    }
  }
  if (results.B) {
    for (const [name, pair] of Object.entries(results.B.pairs)) check(pair.on === pair.off, `variant ${name}: B differs from B with the switch off`);
    check(results.B.archivedChildRows > 0, "no selected row lists an archived child; the fixture does not exercise the lineage rows");
    const burst = results.B.ops.find((op) => op.kind === "burst4");
    check(burst.workers <= 2, `B burst started ${burst.workers} worker reads`);
    const abandon = results.B.ops.find((op) => op.kind === "abandon3");
    check(abandon.workers === 1 && abandon.abandoned === 3, `B abandon: ${abandon.workers} reads, ${abandon.abandoned} abandoned`);
    const lone = results.B.ops.find((op) => op.kind === "abandon-during-read");
    check(lone.abandoned === 1, "B lone abandoned caller still got rows");
    check(results.B.unexpectedWarnings.length === 0, `B warned: ${results.B.unexpectedWarnings.join(" | ")}`);
  }
  const summary = Object.fromEntries(Object.entries(results).map(([arm, r]) => [arm, Object.fromEntries(r.ops.map((op) => [op.kind, `${op.wallMs}ms block ${op.maxBlockMs}ms workers ${op.workers} heap+${op.heapMb}MB${op.abandoned ? ` abandoned ${op.abandoned}` : ""}${op.error ? ` ERR ${op.error.slice(0, 60)}` : ""}`]))]));
  const report = JSON.stringify({ fixture: fixtureInfo, summary, diffs, parentRows: Object.fromEntries(Object.entries(results).map(([a, r]) => [a, r.parentRow])), results, variants: results.B ? Object.keys(results.B.pairs).length : 0, archivedChildRows: results.B?.archivedChildRows, failures }, null, 1);
  // kept outside WORK too, so a dropped ssh session does not lose the result (removed by hand after reading)
  fs.writeFileSync(`${WORK}.result.json`, report, { mode: 0o600 });
  console.log(report);
  assert.deepEqual(failures, [], failures.join("\n"));
  console.log("PASS sessions-list-listable");
}

// Fields that differ between arms by construction: the response time and the arm's own state directory.
function isVolatile(at) {
  return at === "ts" || at === "path";
}
function diffPaths(a, b, at = "", out = []) {
  if (out.length >= 5000) return out;
  if (a === b) return out;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    out.push({ path: at.replace(/\.\d+(?=\.|$)/gu, "[]"), a: JSON.stringify(a)?.slice(0, 80), b: JSON.stringify(b)?.slice(0, 80) });
    return out;
  }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[key], b[key], at ? `${at}.${key}` : key, out);
  return out;
}

// V's archived share, lineage (archived and unarchived children of recent unarchived parents) and two unvalidated
// rows; columns in step with the entry as the canonical writer keeps them.
function shapeRows(file, stateFile) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 30000");
  const keys = db.prepare("SELECT session_key FROM session_nodes WHERE session_key LIKE 'agent:makaron:subagent:%' ORDER BY session_key").all().map((r) => r.session_key);
  const now = Date.now();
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
  const archivedEvery = Math.round(ARCHIVED_SHARE * 1000);
  const isArchived = (i) => i % 1000 < archivedEvery;
  db.exec("BEGIN");
  const counts = { archived: 0, killed: 0, failed: 0, pinned: 0 };
  keys.forEach((key, i) => {
    if (isArchived(i)) { const at = now - 86400e3 - i * 1000; update(key, { archivedAt: at }, { archived_at: at }); counts.archived += 1; }
    if (i % 97 === 1) { update(key, { abortedLastRun: true, status: "killed" }, { status: "killed" }); counts.killed += 1; }
    if (i % 89 === 3) { update(key, { status: "failed" }, { status: "failed" }); counts.failed += 1; }
    if (i % 1999 === 5) { update(key, { pinnedAt: now - 7200e3 }, { pinned_at: now - 7200e3 }); counts.pinned += 1; }
  });
  const live = keys.filter((_, i) => !isArchived(i));
  const gone = keys.filter((_, i) => isArchived(i));
  assert(live.length > PARENTS * 7 + 200 && gone.length > PARENTS * ARCHIVED_CHILDREN_PER_PARENT + 200, `too few subagent rows to shape (${live.length} unarchived, ${gone.length} archived)`);
  // lineage: parents are recent unarchived rows (top of the page); each has archived children and every third an
  // unarchived child, all running with no subagent run (stored children)
  const lineage = { parents: [], archivedChildren: [], liveChildren: [] };
  // a running child: the clones carry their template's endedAt, which marks a child finished long ago
  const dropEnded = db.prepare("UPDATE session_nodes SET entry_json = json_remove(entry_json, '$.endedAt') WHERE session_key = ?");
  const childOf = (child, parentKey, at) => {
    update(child, { spawnedBy: parentKey, parentSessionKey: parentKey, status: "running", updatedAt: at, startedAt: at - 60e3 }, { spawned_by: parentKey, parent_session_key: parentKey, status: "running", updated_at: at });
    dropEnded.run(child);
  };
  for (let p = 0; p < PARENTS; p += 1) {
    const parentKey = live[p * 7];
    const at = now + 3 * 3600e3 - p * 60e3;
    update(parentKey, { updatedAt: at }, { updated_at: at });
    lineage.parents.push(parentKey);
    for (let c = 0; c < ARCHIVED_CHILDREN_PER_PARENT; c += 1) {
      const child = gone[p * ARCHIVED_CHILDREN_PER_PARENT + c];
      childOf(child, parentKey, now - 10 * 60e3);
      lineage.archivedChildren.push(child);
    }
    if (p % 3 === 0) {
      const child = live[p * 7 + 3];
      childOf(child, parentKey, now - 10 * 60e3);
      lineage.liveChildren.push(child);
    }
  }
  // archived rows with lineage whose parent is not listed (a parent that is itself archived)
  for (let i = 0; i < 25; i += 1) {
    const child = gone[PARENTS * ARCHIVED_CHILDREN_PER_PARENT + i];
    childOf(child, gone[gone.length - 1 - i], now - 86400e3);
  }
  // V 2026-12-06: 115 of 28,754 archived makaron rows have lineage. Clear it on every other archived row (the clones
  // carry their template's spawnedBy), in the entry and in its columns.
  const keepLineage = new Set(lineage.archivedChildren);
  const clear = db.prepare("UPDATE session_nodes SET entry_json = json_remove(entry_json, '$.spawnedBy', '$.parentSessionKey'), spawned_by = NULL, parent_session_key = NULL WHERE session_key = ?");
  for (let i = 0; i < 25; i += 1) keepLineage.add(gone[PARENTS * ARCHIVED_CHILDREN_PER_PARENT + i]);
  for (const key of gone) if (!keepLineage.has(key)) clear.run(key);
  db.exec("UPDATE session_nodes SET entry_valid = 1 WHERE entry_valid = 0");
  // unvalidated rows: an archived one and an unarchived one (a raw write); both must be read
  const archivedKey = gone[gone.length - 100];
  const plainKey = live[live.length - 100];
  db.prepare("UPDATE session_nodes SET entry_json = json_set(entry_json, '$.subject', 'raw') WHERE session_key IN (?, ?)").run(archivedKey, plainKey);
  counts.unvalidated = db.prepare("SELECT count(*) n FROM session_nodes WHERE entry_valid = 0").get().n;
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  counts.archivedRows = db.prepare("SELECT count(*) n FROM session_nodes WHERE archived_at IS NOT NULL").get().n;
  counts.total = db.prepare("SELECT count(*) n FROM session_nodes").get().n;
  counts.archivedWithLineage = db.prepare("SELECT count(*) n FROM session_nodes WHERE archived_at IS NOT NULL AND (spawned_by IS NOT NULL OR parent_session_key IS NOT NULL)").get().n;
  db.close();
  // stored children only: no subagent run names them
  const sdb = new DatabaseSync(stateFile);
  sdb.exec("PRAGMA busy_timeout = 30000");
  const del = sdb.prepare("DELETE FROM subagent_runs WHERE child_session_key = ?");
  let removedRuns = 0;
  sdb.exec("BEGIN");
  for (const child of [...lineage.archivedChildren, ...lineage.liveChildren]) removedRuns += Number(del.run(child).changes);
  sdb.exec("COMMIT");
  sdb.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  sdb.close();
  return { ...counts, parents: lineage.parents.length, archivedChildren: lineage.archivedChildren.length, liveChildren: lineage.liveChildren.length, removedRuns, lineage };
}

// The shared VLab state database (consistent backup), with subagent_runs grown to V's size (one run per fixture
// subagent session, cloned from a real row): the construction of workboard-sweep-worker-timeout-ab.mjs.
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
  for (let i = 0; made < SUBAGENT_RUNS - 10 && keys.length > 0; i += 1) {
    const { session_key: childSessionKey, updated_at: at } = keys[i % keys.length];
    const runId = randomUUID();
    const execution = { ...base.execution, status: "terminal", startedAt: at - 60e3, endedAt: at, outcome: { ...(base.execution?.outcome ?? {}), status: i % 37 === 0 ? "error" : "ok" } };
    const payload = { ...base, runId, taskRunId: runId, childSessionKey, createdAt: at - 61e3, execution, task: `${base.task ?? ""}${filler}` };
    ins.run(runId, childSessionKey, template.controller_session_key, template.requester_session_key, at - 61e3, JSON.stringify(payload));
    made += 1;
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const total = db.prepare("SELECT count(*) n FROM subagent_runs").get().n;
  db.close();
  return { made, total };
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
      assert(process.env.CANON_STRICT !== "1", `shaped row is not canonical: ${key}`);
      raw.prepare("DELETE FROM session_nodes WHERE session_key = ?").run(key);
      removed.push(key);
    }
  }
  throw new Error("canonical cleanup did not converge");
}

async function child(stateDir) {
  const arm = process.env.AB_ARM;
  const lineage = JSON.parse(process.env.LINEAGE);
  const archivedChildren = new Set(lineage.archivedChildren);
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
  const cfg = getRuntimeConfig();
  // the Gateway proves the store canonical once, at start (and keeps the writable handle open)
  transcriptState.p(openOpenClawAgentDatabase({ agentId: AGENT }));

  const warnings = [];
  const context = {
    getRuntimeConfig: () => cfg,
    chatAbortControllers: new Map(),
    logGateway: { warn: (m) => warnings.push(String(m)), info() {}, debug() {}, error: (m) => warnings.push(String(m)) },
  };
  // the response cache is per context: a fresh context per call reads every time (equivalence checks)
  const list = (params, signal, fresh = false) => new Promise((resolve, reject) => {
    Promise.resolve(sessionReadHandlers["sessions.list"]({
      req: { type: "req", id: randomUUID(), method: "sessions.list", params },
      params,
      client: null,
      isWebchatConnect: () => false,
      context: fresh ? { ...context } : context,
      ...(signal ? { signal } : {}),
      respond: (ok, payload, error) => (ok ? resolve(payload) : reject(new Error(error?.message ?? "gateway error"))),
    })).catch(reject);
  });
  const evict = () => {
    for (const f of [dbOf(stateDir), `${dbOf(stateDir)}-wal`, stateDbOf(stateDir)]) if (fs.existsSync(f)) execFileSync("dd", [`of=${f}`, "oflag=nocache", "conv=notrunc,fdatasync", "count=0"], { stdio: "ignore" });
  };
  // ts and this arm's state directory differ between arms by construction
  const digest = (payload) => {
    if (payload instanceof Error) return `error:${payload.message}`;
    const { ts: _ts, path: storePath, ...rest } = payload;
    return sha(JSON.stringify({ ...rest, path: typeof storePath === "string" ? storePath.replace(stateDir, "<state>") : storePath }));
  };
  async function measure(kind, fn) {
    global.gc?.();
    const heap0 = process.memoryUsage().heapUsed;
    let heapPeak = heap0;
    let last = performance.now();
    let maxBlock = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxBlock = Math.max(maxBlock, now - last);
      last = now;
      heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
    }, 5);
    const workers0 = started;
    const t = performance.now();
    let result;
    let error;
    try {
      result = await fn();
    } catch (err) {
      error = String(err?.message ?? err);
    }
    const wallMs = Math.round(performance.now() - t);
    await new Promise((r) => setTimeout(r, 6));
    clearInterval(timer);
    return { kind, wallMs, maxBlockMs: Math.round(maxBlock), workers: started - workers0, heapMb: Math.round((heapPeak - heap0) / 1048576), ...(error ? { error } : {}), result };
  }
  const strip = ({ result, ...op }) => op;
  const ops = [];

  // 1. one tool page, cold then warm
  evict();
  const cold = await measure("tool-cold", () => list(TOOL_PAGE));
  assert(!cold.error, `tool page failed: ${cold.error}`);
  ops.push({ ...strip(cold), rows: cold.result.sessions.length });
  for (let i = 0; i < 2; i += 1) {
    const warm = await measure("tool-warm", () => list(TOOL_PAGE, undefined, true));
    assert.equal(digest(warm.result), digest(cold.result), "cold and warm tool pages differ");
    ops.push(strip(warm));
  }
  // 2. the incident: four tool listings at once (the response cache cannot join them)
  const burst = await measure("burst4", async () => {
    const started0 = performance.now();
    const each = await Promise.all(BURST.map(async (params) => {
      const payload = await list(params, undefined, true);
      return { ms: Math.round(performance.now() - started0), digest: digest(payload) };
    }));
    return each;
  });
  assert(!burst.error, `burst failed: ${burst.error}`);
  assert.equal(new Set(burst.result.map((r) => r.digest)).size, 1, "burst listings differ");
  ops.push({ ...strip(burst), eachMs: burst.result.map((r) => r.ms) });
  // 3. three callers leave before their read starts: one listing reads, three wait behind it and go away at 50 ms
  const abandon = await measure("abandon3", async () => {
    const controllers = BURST.slice(1).map(() => new AbortController());
    const outcomes = await Promise.allSettled([
      list(BURST[0], undefined, true),
      ...BURST.slice(1).map((params, i) => {
        setTimeout(() => controllers[i].abort(), 50);
        return list(params, controllers[i].signal, true);
      }),
    ]);
    return outcomes;
  });
  const abandoned3 = abandon.result.filter((o) => o.status === "rejected" && /abandoned/u.test(o.reason?.message)).length;
  assert.equal(abandon.result[0].status, "fulfilled", "the caller that stayed got no listing");
  ops.push({ ...strip(abandon), abandoned: abandoned3, outcomes: abandon.result.map((o) => o.status) });
  // 4. a lone caller leaves while its read runs
  const lone = await measure("abandon-during-read", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const [outcome] = await Promise.allSettled([list(BURST[0], controller.signal, true)]);
    return outcome;
  });
  ops.push({ ...strip(lone), abandoned: lone.result.status === "rejected" && /abandoned/u.test(lone.result.reason?.message) ? 1 : 0, outcome: lone.result.status });

  // 5. equivalence: each variant with the switch on, then off (every row, one read per request), same process
  const variants = {
    toolPage: TOOL_PAGE,
    limit8: { ...TOOL_PAGE, limit: 8 },
    offset200: { ...TOOL_PAGE, offset: 200 },
    everyUnarchived: { limit: 10000, includeGlobal: true, includeUnknown: true },
    noArchivedParam: { limit: 200 },
    searchSubagent: { ...TOOL_PAGE, search: "subagent" },
    agentMakaron: { ...TOOL_PAGE, agentId: AGENT },
    configuredOnly: { ...TOOL_PAGE, configuredAgentsOnly: true },
    archivedTrue: { ...TOOL_PAGE, archived: true },
    archivedAll: { ...TOOL_PAGE, archived: "all" },
    spawnedByParent: { ...TOOL_PAGE, spawnedBy: lineage.parents[0] },
    activeWindow: { ...TOOL_PAGE, activeMinutes: 20000 },
    titles: { ...TOOL_PAGE, limit: 20, includeDerivedTitles: true, includeLastMessage: true },
  };
  const digests = {};
  let parentRow;
  const pairs = {};
  let archivedChildRows = 0;
  for (const [name, params] of Object.entries(variants)) {
    const on = await list(params, undefined, true).catch((error) => error);
    if (name === "everyUnarchived" && !(on instanceof Error)) {
      archivedChildRows = on.sessions.filter((row) => (row.childSessions ?? []).some((key) => archivedChildren.has(key))).length;
    }
    process.env.OPENCLAW_V_SESSIONS_LIST_LISTABLE = "0";
    const off = await list(params, undefined, true).catch((error) => error);
    delete process.env.OPENCLAW_V_SESSIONS_LIST_LISTABLE;
    digests[name] = digest(on);
    if (SAMPLES.includes(name)) fs.writeFileSync(path.join(WORK, `${arm}-${name}.json`), JSON.stringify(on));
    if (name === "everyUnarchived" && !(on instanceof Error)) {
      const index = on.sessions.findIndex((row) => row.key === lineage.parents[0]);
      parentRow = { index, row: index >= 0 ? Object.fromEntries(Object.entries(on.sessions[index]).filter(([k]) => /child|updated|status|spawn|parent|archived|key/iu.test(k))) : null };
    }
    pairs[name] = { on: digests[name], off: digest(off), rows: on instanceof Error ? on.message.slice(0, 80) : on.sessions.length };
  }
  const unexpectedWarnings = warnings.filter((w) => !/abandoned/u.test(w));
  console.log(JSON.stringify({ arm, ops, digests, pairs, archivedChildRows, parentRow, warnings, unexpectedWarnings }));
  process.exit(0);
}
