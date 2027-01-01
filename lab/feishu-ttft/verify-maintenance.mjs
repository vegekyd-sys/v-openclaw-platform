import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
const out = process.stdout.write.bind(process.stdout);
const emit = (v) => out(JSON.stringify(v) + "\n");
process.stderr.write = process.stdout.write = () => true;
const id = process.env.VLAB_CANDIDATE_ID;
assert(id && /^[a-zA-Z0-9_-]+$/.test(id));
const root =
  "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + process.env.VLAB_CANDIDATE_ID;
const d = join(root, "runtime/openclaw/dist");
assert.equal(process.env.VLAB_CANDIDATE_DATA, join(root, "data"));
assert.equal(process.env.VLAB_CANDIDATE_RUNTIME, join(root, "runtime"));
const p = join(root, "data/state/agents/makaron/agent/openclaw-agent.sqlite");
assert.equal(realpathSync(p), p);
assert.equal(statSync(p).nlink, 1);
const sha = (b) => createHash("sha256").update(b).digest("hex");
const filename = "session-history-eviction-d5aiCsHS.js";
const original = readFileSync(join(d, filename), "utf8");
const db = new DatabaseSync(p, { readOnly: true });
const scope = { db, path: p, agentId: "makaron" };
const owner = db
  .prepare("select session_key from session_nodes order by updated_at desc limit 1")
  .get().session_key;

const budget = "disk-budget-BzLS0kmH.js";
const dt = Date.now(),
  day = 86400000;
const time = Date.now;
// Compare the complete decisions, including planned writes, with a fixed
// selection clock. Only counts and timings leave the isolated process.
let phase = "load";
function totals(plan) {
  return Object.fromEntries(
    [
      "archived",
      "capped",
      "pruned",
      "modelRunPruned",
      "entryRemovals",
      "stateDeletePlans",
      "plannedEntryArchives",
    ].map((k) => [k, Array.isArray(plan[k]) ? plan[k].length : plan[k]]),
  );
}
try {
  assert.equal(sha(original), "2dce5e13809133fec7c135084d1167aba1a44d2cabf0f3c485bf478a7ba2cbee");
  assert.equal(
    sha(readFileSync(join(d, budget))),
    "aa6aaf56f629b42588b905607ec5d0372a97c76c7fa58deb7186a4ebfc9665a4",
  );
  const A = await import(join(d, filename));
  const baselineBudget = await import(join(d, budget));
  const resolveMaintenanceConfig = baselineBudget.s;
  const src = "tmp/e2e/ms";
  const candidate = readFileSync(join(src, filename), "utf8"),
    candidateBudget = readFileSync(join(src, budget), "utf8");
  assert.equal(sha(candidate), "cb353f934689701ad082d38f3e70c1591fd909a1b33af53797c66f3d1a9f5b7c");
  assert.equal(
    sha(candidateBudget),
    "ca6561277cba131269c3ccc73996a8efbde0b402c35def5c90905ddf69e48f22",
  );
  const privateDep = "candidate-maintenance-budget.js";
  assert.equal(candidate.split("./" + budget).length, 2);
  assert.equal(realpathSync(d), d);
  writeFileSync(join(d, privateDep), candidateBudget, { flag: "wx" });
  writeFileSync(
    join(d, "candidate-maintenance.js"),
    candidate.replace("./" + budget, "./" + privateDep),
    { flag: "wx" },
  );
  const B = await import(join(d, "candidate-maintenance.js"));
  const newBudget = await import(join(d, privateDep));
  const { n: begin, i: admissions } = await import(
    join(d, "session-lifecycle-admission-siUq03Jk.js")
  );
  const { spawnSync } = await import("node:child_process");
  const maintenanceConfig = {
    ...resolveMaintenanceConfig(),
    mode: "enforce",
    maxEntries: 6000,
    pruneAfterMs: 14 * day,
  };
  const opts = {
    maintenanceConfig,
    storePath: p,
    activeSessionKeys: [owner],
    archiveDirectory: join(root, "data/archive"),
    planOnly: true,
  };
  db.exec("PRAGMA query_only=ON; BEGIN DEFERRED");
  const n = db.prepare("select count(*) n from session_nodes").get().n;
  const archived = db
    .prepare("select count(*) n from session_nodes where archived_at is not null")
    .get().n;
  emit({
    size: statSync(p).size,
    n,
    archived,
    before: sha(original),
    after: sha(candidate),
    budgetAfter: sha(candidateBudget),
  });
  let comparisons = 0;
  const run = (f, tag, overrides = {}) => {
    phase = tag;
    const start = performance.now();
    Date.now = () => dt;
    let plan;
    try {
      plan = f.a(scope, { ...opts, ...overrides });
    } finally {
      Date.now = time;
    }
    emit({ tag, ms: +(performance.now() - start).toFixed(2), summary: totals(plan) });
    return plan;
  };
  const compare = (a, b) => {
    assert(isDeepStrictEqual(a, b), "plan mismatch");
    comparisons++;
  };
  const beforeRead = run(A, "init");
  compare(beforeRead, run(B, "initB"));
  const cold = () => {
    db.exec("ROLLBACK; PRAGMA shrink_memory");
    const res = spawnSync("python3", [
      "-c",
      'import os,sys;f=open(sys.argv[1],"rb"); assert os.stat(f.fileno()).st_nlink==1 and "/candidate-tests/runs/" in f.name; os.posix_fadvise(f.fileno(),0,0,os.POSIX_FADV_DONTNEED)',
      p,
    ]);
    assert.equal(res.status, 0);
    db.exec("BEGIN DEFERRED");
  };

  const aggressive = {
    ...maintenanceConfig,
    pruneAfterMs: 3600000,
    archiveDashboardAfterMs: 1,
    preserveRecentMs: null,
  };
  const force = { maintenanceConfig: aggressive, forceMaintenance: true };
  const actions = run(A, "prune", force);
  compare(actions, run(B, "pruneB", force));
  const keys = actions.entryRemovals.map((x) => x.sessionKey);
  const first = actions.entryRemovals[0];
  const seed =
    first?.expectedEntry?.sessionId ??
    db
      .prepare("select current_session_id from session_nodes order by updated_at desc limit 1")
      .get().current_session_id;
  for (const active of [false, true]) {
    const lease = active
      ? await begin({
          scope: p,
          identities: [
            owner,
            seed,
            keys[1]?.toUpperCase(),
            ...Array.from({ length: 280 }, (_, i) => "probe-" + i),
          ],
          assertAllowed: () => {},
        })
      : null;
    assert.equal(!!admissions().get(p)?.size, active);
    try {
      const prefix = active ? "active" : "idle";
      const normal = run(A, prefix + "_reference");
      for (const [i, arm] of [..."BAAB"].entries()) {
        cold();
        compare(normal, run(arm === "A" ? A : B, prefix + "_cold_" + arm + i));
      }
      compare(normal, run(A, prefix + "_warmup"));
      for (const [i, arm] of [..."ABBABAAB"].entries())
        compare(normal, run(arm === "A" ? A : B, prefix + "_warm_" + arm + i));
      const unsubs = [baselineBudget, newBudget].map((mod) =>
        mod.u(() => (keys[2] ? [keys[2]] : [])),
      );
      try {
        for (const [i, cfg] of [
          aggressive,
          { ...maintenanceConfig, mode: "warn" },
          { ...maintenanceConfig, maxEntries: n - 2 },
          { ...maintenanceConfig, pruneAfterMs: 0, archiveDashboardAfterMs: null },
        ].entries()) {
          const o = { maintenanceConfig: cfg, forceMaintenance: true };
          const a = run(A, prefix + "_vA" + i, o),
            b = run(B, prefix + "_vB" + i, o);
          compare(a, b);
          if (i === 0 && active && first)
            assert(!b.entryRemovals.some((r) => r.sessionKey === first.sessionKey));
        }
      } finally {
        for (const unsub of unsubs) unsub();
      }
    } finally {
      lease?.release();
    }
  }
  db.exec("ROLLBACK");
  emit({ comparisons, unchanged: !db.isTransaction, readOnly: true });
} catch (e) {
  emit({
    phase,
    error: e.name,
    code: e.code,
    stack: e.stack
      .split("\n")
      .slice(1, 4)
      .map((x) => x.match(/[\w.-]+\.m?js:\d+:\d+/)?.[0] || "hidden"),
  });
  process.exitCode = 1;
} finally {
  db.close();
}
