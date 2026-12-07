// recovery-alias-narrow A/B on a V-scale store (lab/recovery-alias-narrow.md).
//
// V 2026-12-07 19:07 and 19:14 CST: during restart recovery every alias scan (validate/release_foreground,
// validate/admit_recovery, cancel/abandon_reservation, an inspect retry with scanAliases) and the shutdown restart
// marker read all 40,044 makaron rows (each with its saved skills catalog) on the Gateway thread; the JS heap ran
// out and the Gateway crash-looped. This harness drives the real restart-recovery flow through the dist exports,
// one child process per arm:
//   A    the runtime as cached (V's bytes; checked against the plan's `before`)
//   B    the release files from the plan
//   B0   B with OPENCLAW_V_RECOVERY_ALIAS_NARROW=0 (the switch back to the whole-store read)
// Data (private, nothing from V): v-scale-session-fixture.mjs inflated to V's 2026-12-07 makaron size (40,044 rows,
// ~120 KB of entry JSON a row), plus four main sessions running at restart: three with an active run, one owned only
// by an id-only work admission (a turn that had not started its run yet). Two fixtures:
//   v-scale  V's row count and row size. A runs under the same heap cap as B (4 GB here; V ran with 40 GB) and is expected to run out of heap.
//   small    the same 40,044 rows with the skills catalog and prompt report stripped, so A completes: A, B and B0 are
//            compared op by op and row by row.
// Flow per arm (each step timed, its longest event-loop gap, the session entry rows it read - every row a statement
// returns with entry_json, per statement - and, on Linux, its peak RSS): mark (markRestartAbortedMainSessions) -> claim -> validate_foreground -> release_foreground on S1;
// inspect -> prepare_attempt -> validate_recovery -> admit_recovery on S2; on S3 the failure chain V hit on 2026-12-07
// (prepare -> an admission for a superseded run is rejected -> abandon_reservation -> a second attempt is admitted);
// on S4, inspect under a key it no longer has (keyed miss, then the scanAliases retry finds it by session id), then
// prepare -> cancel_reservation addressed to the old key (found by the reservation's session id).
// Peak heap per child from --trace-gc (no heap snapshots); peak RSS per child polled from /proc.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync, StatementSync } from "node:sqlite";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
assert(runtime, "candidate runtime environment is required");
const DIST = path.join(runtime, "openclaw", "dist");
const PLAN = JSON.parse(fs.readFileSync(path.resolve(process.env.PLAN ?? "lab/recovery-alias-narrow.plan.json"), "utf8"));
const sha = (v) => createHash("sha256").update(v).digest("hex");
const AGENT = "makaron";
const ENV_SWITCH = "OPENCLAW_V_RECOVERY_ALIAS_NARROW";
const dbOf = (stateDir) => path.join(stateDir, "agents", AGENT, "agent", "openclaw-agent.sqlite");
const WORK = path.join(process.env.WORK_ROOT ?? "/var/tmp", `ran-ab-${process.env.VLAB_CANDIDATE_ID ?? process.pid}`);
const MAIN_KEYS = [1, 2, 3, 4].map((i) => `agent:${AGENT}:feishu:direct:ou_raan_candidate_${i}`);
// Entry rows a narrowed step may read: each candidate row once in the candidate store read and up to twice as an exact
// CAS row (prepare, and again in the commit transaction for a row it rewrites), plus a keyed retry: 4 per row it touches.
const rowBound = (kind) => 4 * (kind === "mark" ? MAIN_KEYS.length : 2);
const ALIAS_OPS = new Set(["validate_foreground", "release_foreground", "validate_recovery", "admit_recovery", "admit_stale_s3", "abandon_reservation", "admit_recovery_s3_retry", "cancel_reservation", "inspect_moved"]);

if (process.argv[2] === "child") await child(process.argv[3]);
else if (process.argv[2] === "canon") await canon(process.argv[3]);
else await parent();

function childEnv(state, extra = {}) {
  const tmp = path.join(WORK, "tmp");
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  return {
    ...process.env,
    OPENCLAW_STATE_DIR: state,
    OPENCLAW_DB91_INTEGRITY_STATE_ROOT: state,
    OPENCLAW_HOME: state,
    OPENCLAW_CONFIG_PATH: path.join(state, "openclaw.json"),
    TMPDIR: tmp,
    XDG_CACHE_HOME: tmp,
    ...extra,
  };
}

function log(label, value) {
  console.error(`[${new Date().toISOString()}] ${label}: ${JSON.stringify(value)}`);
}

// V's session maintenance setting (2026-12-07): warn only, so no arm prunes the store under the test.
function writeConfig(state) {
  fs.mkdirSync(path.join(state, "agents", AGENT, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(state, "openclaw.json"), JSON.stringify({ session: { maintenance: { mode: "warn", maxEntries: 6000 } } }));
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

  // ---- v-scale fixture ----
  const { buildVScaleSessionDatabase } = await import(process.env.FIXTURE_MODULE ?? "./v-scale-session-fixture.mjs");
  const vscale = path.join(WORK, "fixture-v-scale");
  const t0 = performance.now();
  const built = buildVScaleSessionDatabase({
    runtime,
    srcPath: path.join(sharedState, "agents", AGENT, "agent", "openclaw-agent.sqlite"),
    dstPath: dbOf(vscale),
    targetRows: Number(process.env.TARGET_ROWS ?? 40044),
    targetEntryBytes: Number(process.env.TARGET_ENTRY_BYTES ?? 120000),
    orphanWindows: 0,
  });
  canonCleanup(vscale);
  const mainSessions = addMainSessions(dbOf(vscale));
  canonCleanup(vscale, true);
  const fixtures = { "v-scale": { state: vscale, info: { ...built, builtS: Math.round((performance.now() - t0) / 1000) } } };
  log("fixture v-scale", fixtures["v-scale"].info);

  // ---- small fixture: the same rows without the skills catalog and prompt report ----
  const phases = (process.env.PHASES ?? "v-scale:A,B;small:A,B,B0").split(";").map((p) => {
    const [name, arms] = p.split(":");
    return { name, arms: arms.split(",") };
  });
  if (phases.some((p) => p.name === "small")) {
    const small = path.join(WORK, "fixture-small");
    fs.mkdirSync(path.dirname(dbOf(small)), { recursive: true });
    const db = new DatabaseSync(dbOf(vscale));
    db.exec(`VACUUM INTO '${dbOf(small).replaceAll("'", "''")}'`);
    db.close();
    const sdb = new DatabaseSync(dbOf(small));
    sdb.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 30000");
    sdb.exec("UPDATE session_nodes SET entry_json = json_remove(entry_json, '$.skillsSnapshot', '$.systemPromptReport')");
    sdb.exec("VACUUM");
    const size = sdb.prepare("SELECT count(*) n, sum(length(entry_json)) b, avg(length(entry_json)) a FROM session_nodes").get();
    sdb.close();
    canonCleanup(small, true);
    fixtures.small = { state: small, info: { sessions: size.n, entryMb: Math.round(size.b / 1048576), avgEntryKb: Math.round(size.a / 1024), dbMb: Math.round(fs.statSync(dbOf(small)).size / 1048576) } };
    log("fixture small", fixtures.small.info);
  }

  const results = {};
  for (const phase of phases) {
    const fixture = fixtures[phase.name];
    assert(fixture, `unknown fixture ${phase.name}`);
    results[phase.name] = {};
    for (const arm of phase.arms) {
      const state = path.join(WORK, `${phase.name}-${arm}`);
      fs.mkdirSync(path.dirname(dbOf(state)), { recursive: true });
      execFileSync("cp", ["--reflink=auto", dbOf(fixture.state), dbOf(state)]);
      writeConfig(state);
      restore();
      if (arm.startsWith("B")) for (const file of PLAN.files) fs.copyFileSync(path.resolve(file.source), path.join(runtime, file.target));
      const env = childEnv(state, { AB_ARM: arm, AB_PHASE: phase.name, MAIN_SESSIONS: JSON.stringify(mainSessions), ...(arm === "B0" ? { [ENV_SWITCH]: "0" } : {}), DIGEST: phase.name === "small" ? "1" : "0" });
      const heapMb = Number(process.env.HEAP_MB ?? 6144);
      results[phase.name][arm] = await runChild(state, env, heapMb);
      const r = results[phase.name][arm];
      log(`${phase.name} ${arm}`, { exit: r.exit, peakHeapMb: r.peakHeapMb, peakRssMb: r.peakRssMb, wallS: r.wallS, ops: r.ops.map((op) => `${op.kind} ${op.wallMs}ms block ${op.maxBlockMs}ms rows ${op.rowsRead} rss ${op.rssPeakMb ?? "-"}MB ${op.outcome}`) });
      fs.rmSync(state, { recursive: true, force: true });
    }
  }
  restore();

  // ---- checks ----
  const failures = [];
  const check = (ok, message) => {
    if (!ok) failures.push(message);
  };
  const bigRows = fixtures["v-scale"].info.sessions;
  const vb = results["v-scale"]?.B;
  if (vb) {
    check(vb.exit === 0 && vb.done, `v-scale B did not complete (exit ${vb.exit})`);
    for (const op of vb.ops) {
      if (ALIAS_OPS.has(op.kind) || op.kind === "mark") check(op.rowsRead <= rowBound(op.kind), `v-scale B ${op.kind} read ${op.rowsRead} entry rows`);
    }
    checkFlow(vb, "v-scale B", check);
  }
  const va = results["v-scale"]?.A;
  if (va && vb) check(va.peakHeapMb > 4 * Math.max(vb.peakHeapMb, 1), `v-scale A peak heap ${va.peakHeapMb} MB is not well above B's ${vb.peakHeapMb} MB`);
  const small = results.small ?? {};
  if (small.A && small.B) {
    for (const arm of ["A", "B", "B0"].filter((a) => small[a])) {
      check(small[arm].exit === 0 && small[arm].done, `small ${arm} did not complete (exit ${small[arm].exit})`);
      checkFlow(small[arm], `small ${arm}`, check);
    }
    for (const other of ["B", "B0"].filter((a) => small[a])) {
      check(JSON.stringify(small[other].outcomes) === JSON.stringify(small.A.outcomes), `small: ${other} outcomes differ from A: ${JSON.stringify({ A: small.A.outcomes, [other]: small[other].outcomes })}`);
      check(JSON.stringify(small[other].finalRows) === JSON.stringify(small.A.finalRows), `small: ${other} final rows differ from A`);
      check(small[other].untouchedDigest === small.A.untouchedDigest, `small: ${other} changed rows outside the four sessions`);
    }
    check(small.A.untouchedDigest === small.A.untouchedDigestBefore, "small A changed rows outside the four sessions");
    for (const op of small.B.ops) if (ALIAS_OPS.has(op.kind) || op.kind === "mark") check(op.rowsRead <= rowBound(op.kind), `small B ${op.kind} read ${op.rowsRead} entry rows`);
    for (const arm of ["A", "B0"].filter((a) => small[a])) {
      for (const op of small[arm].ops) if (ALIAS_OPS.has(op.kind) || op.kind === "mark") check(op.rowsRead >= bigRows, `small ${arm} ${op.kind} read only ${op.rowsRead} rows: the whole-store path was not exercised`);
    }
  }
  const summary = Object.fromEntries(Object.entries(results).map(([phase, arms]) => [phase, Object.fromEntries(Object.entries(arms).map(([arm, r]) => [arm, {
    exit: r.exit, signal: r.signal, done: r.done, wallS: r.wallS, peakHeapMb: r.peakHeapMb, peakRssMb: r.peakRssMb, oom: r.oom,
    ops: Object.fromEntries(r.ops.map((op) => [op.kind, `${op.wallMs}ms block ${op.maxBlockMs}ms rows ${op.rowsRead} rss ${op.rssPeakMb ?? "-"}MB ${op.outcome}`])),
  }]))]));
  const report = JSON.stringify({ fixtures: Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, v.info])), summary, results, failures }, null, 1);
  fs.writeFileSync(`${WORK}.result.json`, report, { mode: 0o600 });
  console.log(report);
  assert.deepEqual(failures, [], failures.join("\n"));
  console.log("PASS recovery-alias-narrow");
}

// Four main sessions running at restart, cloned from the newest template row (as big as the store's rows) the way
// v-scale-session-fixture.mjs clones rows; the strict canonical scan afterwards proves the columns match the entries.
function addMainSessions(file) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 30000");
  const nodeCols = db.prepare("PRAGMA table_info(session_nodes)").all().map((c) => c.name);
  const winCols = db.prepare("PRAGMA table_info(session_windows)").all().map((c) => c.name);
  const t = db.prepare("SELECT * FROM session_nodes WHERE session_key LIKE 'agent:makaron:subagent:%' AND entry_valid = 1 ORDER BY rowid DESC LIMIT 1").get();
  assert(t, "no subagent template row");
  const win = db.prepare("SELECT * FROM session_windows WHERE session_id = ?").get(t.current_session_id);
  const base = JSON.parse(t.entry_json);
  for (const field of ["spawnDepth", "subagentRole", "spawnedBy", "parentSessionKey", "endedAt", "runtimeMs", "abortedLastRun", "mainRestartRecovery", "restartRecoveryRuns", "lifecycleRunId", "lastRunId", "archivedAt", "pinnedAt"]) delete base[field];
  const insNode = db.prepare(`INSERT INTO session_nodes (${nodeCols.map((c) => `"${c}"`).join(",")}) VALUES (${nodeCols.map(() => "?").join(",")})`);
  const insWin = db.prepare(`INSERT INTO session_windows (${winCols.map((c) => `"${c}"`).join(",")}) VALUES (${winCols.map(() => "?").join(",")})`);
  const now = Date.now();
  const sessions = MAIN_KEYS.map((sessionKey, i) => ({ sessionKey, sessionId: randomUUID(), index: i + 1 }));
  const cleared = new Set(["spawned_by", "parent_session_key", "archived_at", "pinned_at", "spawn_depth", "subagent_role", "ended_at"]);
  db.exec("BEGIN");
  for (const s of sessions) {
    const updatedAt = now - 60_000;
    const entry = { ...base, sessionId: s.sessionId, updatedAt, startedAt: now - 120_000, status: "running", label: `restart candidate ${s.index}` };
    const r = { ...t, session_key: s.sessionKey, current_session_id: s.sessionId, entry_json: JSON.stringify(entry), updated_at: updatedAt, status: "running", label: entry.label };
    insNode.run(...nodeCols.map((c) => (cleared.has(c) ? null : r[c] ?? null)));
    if (win) {
      const w = { ...win, session_id: s.sessionId, session_key: s.sessionKey, primary_conversation_id: null, created_at: updatedAt, updated_at: updatedAt };
      insWin.run(...winCols.map((c) => w[c] ?? null));
    }
  }
  db.prepare(`UPDATE session_nodes SET entry_valid = 1 WHERE session_key IN (${MAIN_KEYS.map(() => "?").join(",")})`).run(...MAIN_KEYS);
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return sessions;
}

function checkFlow(r, label, check) {
  const o = r.outcomes;
  check(o.mark === "marked 4 skipped 0", `${label} mark: ${o.mark}`);
  check(o.claim === "claimed key1", `${label} claim: ${o.claim}`);
  check(o.validate_foreground === "foreground_validated key1", `${label} validate_foreground: ${o.validate_foreground}`);
  check(o.release_foreground === "applied key1", `${label} release_foreground: ${o.release_foreground}`);
  check(o.prepare_attempt_s2 === "reserved key2", `${label} prepare S2: ${o.prepare_attempt_s2}`);
  check(o.validate_recovery === "recovery_validated key2", `${label} validate_recovery: ${o.validate_recovery}`);
  check(o.admit_recovery === "admitted_recovery key2", `${label} admit_recovery: ${o.admit_recovery}`);
  check(o.prepare_attempt_s3 === "reserved key3", `${label} prepare S3: ${o.prepare_attempt_s3}`);
  check(o.admit_stale_s3 === "rejected:stale_reservation key3", `${label} stale admission S3: ${o.admit_stale_s3}`);
  check(o.abandon_reservation === "applied key3", `${label} abandon_reservation: ${o.abandon_reservation}`);
  check(o.prepare_attempt_s3_retry === "reserved key3", `${label} retry prepare S3: ${o.prepare_attempt_s3_retry}`);
  check(o.admit_recovery_s3_retry === "admitted_recovery key3", `${label} retry admission S3: ${o.admit_recovery_s3_retry}`);
  check(o.inspect_moved === "required", `${label} inspect_moved: ${o.inspect_moved}`);
  check(o.prepare_attempt_s4 === "reserved key4", `${label} prepare S4: ${o.prepare_attempt_s4}`);
  check(o.cancel_reservation === "applied key4", `${label} cancel_reservation (old key): ${o.cancel_reservation}`);
}

// Run one arm: --trace-gc on stdout (peak heap), op lines on stderr, peak RSS polled from /proc.
function runChild(state, env, heapMb) {
  return new Promise((resolve) => {
    const started = performance.now();
    const proc = spawn(process.execPath, ["--trace-gc", `--max-old-space-size=${heapMb}`, new URL(import.meta.url).pathname, "child", state], { env, stdio: ["ignore", "pipe", "pipe"] });
    let peakHeapMb = 0;
    let peakRssMb = 0;
    let stdoutTail = "";
    let stderrBuf = "";
    const ops = [];
    let final;
    let oom = false;
    proc.stdout.on("data", (chunk) => {
      const text = stdoutTail + chunk.toString();
      const lines = text.split("\n");
      stdoutTail = lines.pop();
      for (const line of lines) {
        // "... Mark-Compact 512.3 (530.1) -> 400.2 (520.0) MB, ..." : the heap in use before the collection
        const m = /(?:Scavenge|Mark-Compact|Mark-sweep|Minor Mark-Sweep)[^\d]*([\d.]+) \(([\d.]+)\) -> ([\d.]+)/u.exec(line);
        if (m) peakHeapMb = Math.max(peakHeapMb, Math.round(Number(m[1])));
        if (/heap out of memory|Ineffective mark-compacts/u.test(line)) oom = true;
      }
    });
    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const lines = stderrBuf.split("\n");
      stderrBuf = lines.pop();
      for (const line of lines) {
        if (line.startsWith("OP ")) ops.push(JSON.parse(line.slice(3)));
        else if (line.startsWith("RESULT ")) final = JSON.parse(line.slice(7));
        else {
          if (/heap out of memory|Ineffective mark-compacts/u.test(line)) oom = true;
          process.stderr.write(`  [child] ${line}\n`);
        }
      }
    });
    const poll = setInterval(() => {
      try {
        const status = fs.readFileSync(`/proc/${proc.pid}/status`, "utf8");
        const hwm = /VmHWM:\s+(\d+) kB/u.exec(status);
        if (hwm) peakRssMb = Math.max(peakRssMb, Math.round(Number(hwm[1]) / 1024));
      } catch {}
    }, 250);
    proc.on("exit", (code, signal) => {
      clearInterval(poll);
      resolve({ exit: code, signal, oom, wallS: Math.round((performance.now() - started) / 100) / 10, peakHeapMb, peakRssMb: peakRssMb || final?.peakRssMb || null, ops, done: Boolean(final), ...(final ?? {}) });
    });
  });
}

function canonCleanup(state, strict = false) {
  const run = spawnSync(process.execPath, [new URL(import.meta.url).pathname, "canon", state], { env: childEnv(state, strict ? { CANON_STRICT: "1" } : {}), encoding: "utf8", maxBuffer: 16 << 20 });
  process.stderr.write(run.stderr ?? "");
  process.stderr.write(run.stdout ?? "");
  assert.equal(run.status, 0, `canonical cleanup failed for ${state}`);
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
      assert(process.env.CANON_STRICT !== "1", `row is not canonical: ${key}`);
      raw.prepare("DELETE FROM session_nodes WHERE session_key = ?").run(key);
      removed.push(key);
    }
  }
  throw new Error("canonical cleanup did not converge");
}

// ---------------------------------------------------------------------------------------------------------------
async function child(stateDir) {
  const out = (prefix, value) => fs.writeSync(2, `${prefix} ${JSON.stringify(value)}\n`);
  // Count the session entry rows the code under test reads: every row a statement returns with an entry_json column
  // (kysely's selectAll included), per statement text.
  let rowsRead = 0;
  let bySql = new Map();
  // The canonical session-key scan reads every row once per database handle as metadata (skills catalog and prompt
  // report removed in SQL): counted apart (metaRows), it is the same in every arm.
  let metaRows = 0;
  const tally = (stmt, n) => {
    const text = String(stmt.sourceSQL ?? "?").replace(/\s+/gu, " ");
    if (/json_remove\(entry_json, '\$\.skillsSnapshot'/u.test(text)) metaRows += n;
    else rowsRead += n;
    const sql = text.slice(0, 120);
    bySql.set(sql, (bySql.get(sql) ?? 0) + n);
  };
  const hasEntry = (row) => row !== null && typeof row === "object" && "entry_json" in row;
  const proto = StatementSync.prototype;
  const baseAll = proto.all;
  const baseGet = proto.get;
  const baseIterate = proto.iterate;
  proto.all = function all(...args) {
    const rows = baseAll.apply(this, args);
    if (rows.length > 0 && hasEntry(rows[0])) tally(this, rows.length);
    return rows;
  };
  proto.get = function get(...args) {
    const row = baseGet.apply(this, args);
    if (hasEntry(row)) tally(this, 1);
    return row;
  };
  proto.iterate = function* iterate(...args) {
    for (const row of baseIterate.apply(this, args)) {
      if (hasEntry(row)) tally(this, 1);
      yield row;
    }
  };
  const file = (name) => pathToFileURL(path.join(DIST, name)).href;
  const { g: openOpenClawAgentDatabase } = await import(file("openclaw-agent-db-CUTe8BX6.js"));
  const transcriptState = await import(file("session-accessor.sqlite-transcript-state-Cz9g7S9v.js"));
  const { c: getAgentEventLifecycleGeneration } = await import(file("agent-events-Con5xUCM.js"));
  const { n: beginSessionWorkAdmission } = await import(file("session-lifecycle-admission-siUq03Jk.js"));
  const { u: discoverRestartRecoveryStorePaths } = await import(file("main-session-recovery-state-DPbN9ZVO.js"));
  const store = await import(file("main-session-recovery-store-CPOjGERP.js"));
  const commitMainSessionRecovery = store.n;
  const claimMainSessionRecoveryOwner = store.t;
  const refreshMainSessionRecoveryOwner = store.i;
  const inspectMainSessionRecoveryRequired = store.r;
  const { t: markRestartAbortedMainSessions } = await import(file("main-session-restart-recovery-marking-UVOGOCs7.js"));
  // The Gateway proves the store canonical once, at start.
  transcriptState.p(openOpenClawAgentDatabase({ agentId: AGENT }));
  const storePaths = await discoverRestartRecoveryStorePaths({ stateDir });
  const storePath = storePaths.find((p) => p.includes(`${path.sep}${AGENT}${path.sep}`));
  assert(storePath, `no ${AGENT} store among ${JSON.stringify(storePaths)}`);

  const raw = new DatabaseSync(dbOf(stateDir), { readOnly: true });
  const untouchedDigest = () => {
    if (process.env.DIGEST !== "1") return undefined;
    const h = createHash("sha256");
    for (const row of baseIterate.call(raw.prepare(`SELECT session_key, entry_json FROM session_nodes WHERE session_key NOT IN (${MAIN_KEYS.map(() => "?").join(",")}) ORDER BY session_key`), ...MAIN_KEYS)) {
      h.update(row.session_key).update("\0").update(row.entry_json).update("\0");
    }
    return h.digest("hex");
  };

  const sessions = JSON.parse(process.env.MAIN_SESSIONS);
  const untouchedDigestBefore = untouchedDigest();

  // ---- measurement ----
  let maxGap = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const t = performance.now();
    maxGap = Math.max(maxGap, t - last - 5);
    last = t;
  }, 5);
  const linux = fs.existsSync("/proc/self/clear_refs");
  const rssPeak = () => {
    if (!linux) return undefined;
    const hwm = /VmHWM:\s+(\d+) kB/u.exec(fs.readFileSync("/proc/self/status", "utf8"));
    return hwm ? Math.round(Number(hwm[1]) / 1024) : undefined;
  };
  const keyName = (key) => {
    const i = MAIN_KEYS.indexOf(key);
    return i >= 0 ? `key${i + 1}` : key === undefined ? "none" : "other";
  };
  const outcomes = {};
  const ops = [];
  const measure = async (kind, fn, describe) => {
    await new Promise((r) => setTimeout(r, 20));
    if (linux) fs.writeFileSync("/proc/self/clear_refs", "5");
    rowsRead = 0;
    metaRows = 0;
    bySql = new Map();
    maxGap = 0;
    last = performance.now();
    const t = performance.now();
    let value;
    let outcome;
    try {
      value = await fn();
      outcome = describe(value);
    } catch (error) {
      outcome = `ERR ${String(error?.message ?? error).slice(0, 200)}`;
    }
    const wallMs = Math.round(performance.now() - t);
    await new Promise((r) => setTimeout(r, 20));
    const op = { kind, wallMs, maxBlockMs: Math.round(maxGap), rowsRead, metaRows, reads: Object.fromEntries([...bySql].sort((a, b) => b[1] - a[1]).slice(0, 4)), rssPeakMb: rssPeak(), heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1048576), outcome };
    outcomes[kind] = outcome;
    ops.push(op);
    out("OP", op);
    return value;
  };
  const generation = getAgentEventLifecycleGeneration();
  const [s1, s2, s3, s4] = sessions;
  const target = (s, key = s.sessionKey) => ({ sessionKey: key, storePath });

  // shutdown: three sessions with an active run, one owned only by an id-only admission (a turn not yet running)
  const admission = await beginSessionWorkAdmission({ scope: storePath, identities: [s4.sessionId], assertAllowed: () => undefined });
  await measure("mark", () => markRestartAbortedMainSessions({
    stateDir,
    reason: "candidate",
    activeRuns: [s1, s2, s3].map((s) => ({ sessionKey: s.sessionKey, sessionId: s.sessionId, runId: `run-${s.index}`, lifecycleGeneration: generation })),
  }), (r) => `marked ${r.marked} skipped ${r.skipped}`);
  admission.release();

  // S1: a foreground turn claims the interrupted session, validates its claim per step, then releases it
  const claim = await measure("claim", () => claimMainSessionRecoveryOwner({ target: target(s1), sessionId: s1.sessionId, lifecycleGeneration: generation }), (r) => `${r.kind} ${keyName(r.sessionKey)}`);
  const lease = claim?.lease;
  await measure("validate_foreground", () => refreshMainSessionRecoveryOwner(lease), (r) => (r ? `foreground_validated ${keyName(r.sessionKey)}` : "none"));
  await measure("release_foreground", () => commitMainSessionRecovery({ command: { kind: "release_foreground", claim: lease }, requireWriteSuccess: true, target: lease }), (r) => `${r.transition.kind} ${keyName(r.sessionKey)}`);

  // S2: recovery reserves an attempt, validates and admits its recovery run
  const observe = async (s, kind) => measure(kind, () => commitMainSessionRecovery({ command: { kind: "inspect", lifecycleGeneration: generation, sessionKey: s.sessionKey }, requireWriteSuccess: true, target: target(s) }), (r) => `${r.transition.kind} ${keyName(r.sessionKey)}`);
  const prepare = async (s, kind) => {
    const seen = await observe(s, `inspect_s${s.index}`);
    const state = seen.entry.mainRestartRecovery;
    return measure(kind, () => commitMainSessionRecovery({
      command: { kind: "prepare_attempt", observation: { sessionId: s.sessionId, cycleId: state.cycleId, revision: state.revision }, attempt: state.chargedAttempts + 1, executionIdentity: { state: "disabled" }, runId: `recovery-${s.index}`, lifecycleGeneration: generation, now: Date.now() },
      requireWriteSuccess: true,
      target: target(s),
    }), (r) => `${r.transition.kind} ${keyName(r.sessionKey)}`);
  };
  const kindOf = (r) => `${r.transition.kind}${r.transition.reason ? `:${r.transition.reason}` : ""} ${keyName(r.sessionKey)}`;
  await prepare(s2, "prepare_attempt_s2");
  const admit = (kind, s, runId, label = kind) => measure(label, () => commitMainSessionRecovery({ command: { kind, lifecycleGeneration: generation, now: Date.now(), runId, sessionId: s.sessionId }, requireWriteSuccess: true, target: target(s) }), kindOf);
  await admit("validate_recovery", s2, "recovery-2");
  await admit("admit_recovery", s2, "recovery-2");

  // S3, the failure chain V hit on 2026-12-07 (admit -> settlement fails -> abandon): an admission for a run that no
  // longer holds the reservation is rejected, the reservation is abandoned, and the next attempt recovers the session
  const reserved = await prepare(s3, "prepare_attempt_s3");
  await admit("admit_recovery", s3, "recovery-3-superseded", "admit_stale_s3");
  await measure("abandon_reservation", () => commitMainSessionRecovery({ command: { kind: "abandon_reservation", reservation: reserved.transition.reservation }, requireWriteSuccess: true, target: target(s3) }), kindOf);
  await prepare(s3, "prepare_attempt_s3_retry");
  await admit("admit_recovery", s3, "recovery-3", "admit_recovery_s3_retry");

  // S4: inspected under a key it no longer has: keyed miss, then the scanAliases retry finds it by session id; a
  // reservation cancelled through the old key is found by its session id
  await measure("inspect_moved", () => inspectMainSessionRecoveryRequired({ target: target(s4, `${s4.sessionKey}-before-move`), expectedSessionId: s4.sessionId, lifecycleGeneration: generation }), (r) => r.kind);
  const reserved4 = await prepare(s4, "prepare_attempt_s4");
  await measure("cancel_reservation", () => commitMainSessionRecovery({ command: { kind: "cancel_reservation", reservation: reserved4.transition.reservation }, requireWriteSuccess: true, target: target(s4, `${s4.sessionKey}-before-move`) }), kindOf);
  clearInterval(timer);

  // final rows of the four sessions, ids and times normalized
  const ids = new Map(sessions.map((s) => [s.sessionId, `sid${s.index}`]));
  const normalize = (value) => JSON.parse(JSON.stringify(value, (k, v) => {
    if (typeof v === "string") {
      if (ids.has(v)) return ids.get(v);
      return v.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, "<uuid>");
    }
    if (typeof v === "number" && v > 1e12) return "<ts>";
    if (k === "skillsSnapshot" || k === "systemPromptReport") return "<same>";
    return v;
  }));
  const finalRows = {};
  for (const s of sessions) {
    const row = baseGet.call(raw.prepare("SELECT entry_json, status FROM session_nodes WHERE session_key = ?"), s.sessionKey);
    finalRows[`key${s.index}`] = row ? { status: row.status, entry: normalize(JSON.parse(row.entry_json)) } : null;
  }
  out("RESULT", { outcomes, finalRows, untouchedDigestBefore, untouchedDigest: untouchedDigest(), rowsInStore: baseGet.call(raw.prepare("SELECT count(*) n FROM session_nodes")).n });
  raw.close();
  process.exit(0);
}
