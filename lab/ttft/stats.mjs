// Print numeric evidence only. Each receipt stands alone so baselines, workloads and hosts
// cannot be pooled accidentally. Round zero is cold and reported separately.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

export function distribution(values) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return undefined;
  const n = xs.length;
  return {
    n,
    p50: (xs[Math.floor((n - 1) / 2)] + xs[Math.floor(n / 2)]) / 2,
    p95: xs[Math.ceil(0.95 * n) - 1],
  };
}
export function summary(receipt) {
  assert(receipt.id?.startsWith("candidate-"));
  const rows = receipt.outcome.stdout
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l));
  const groups = new Map();
  function add(label, results) {
    if (!groups.has(label)) groups.set(label, {});
    const group = groups.get(label);
    for (const [k, v] of Object.entries(results)) if (Number.isFinite(v)) (group[k] ??= []).push(v);
  }
  const turns = rows.filter((x) => x.timeline);
  const stagger = new Map(rows.filter((x) => x.stagger).map((x) => [x.stagger.i, x.stagger]));
  // Older receipts only recorded lane IDs and the staggered pair's measured send gap.
  const lanes = Math.max(1, ...turns.map((x) => x.lanes ?? (x.lane ?? 0) + 1));
  const batches = new Map();
  for (const row of rows) {
    if (row.test) {
      add([row.test, row.arm ?? row.rows].join("/"), {
        apiMs: row.textAt,
        tokens: row.input,
        cached: row.cached,
        reasoning: row.reasoning,
      });
    }
    if (row.fixture && row.ms != null) add([row.fixture, row.arm].join("/"), { readMs: row.ms });
    if (row.phase === "memory" && row.i >= 2) {
      add([row.phase, row.mode, row.arm].join("/"), {
        gateMs: row.elapsed,
        statsMs: row.counts.statsMs,
        tailMs: row.counts.tailMs,
      });
    } else if (row.mode && row.equal != null && row.phase !== "memory") {
      for (const arm of ["A", "B"]) add([row.mode, arm].join("/"), { readMs: row[arm] });
    }
    for (const pair of row.pairs ?? []) {
      for (const arm of ["A", "B"]) add("paired/" + arm, { readMs: pair[arm] });
    }
    if (!row.timeline) continue;
    const t = row.timeline,
      rx = t.receivedAtMs,
      req = row.calls?.[0];
    const arm = row.variant ?? (receipt.patchCount ? "B" : "A");
    const label = [row.runtime, row.task, row.i ? "warm" : "cold", arm].join("/");
    const timings = {
      injectToAcceptedMs: rx,
      acceptedToStartMs: t.runStartAtMs - rx,
      acceptedToRequestMs: req?.at - rx,
      providerMs: req?.textAt - req?.at || row.cli?.["write->firstText"],
      acceptedToFirstTextMs:
        Number.isFinite(t.firstAnswerTokenAtMs) && Number.isFinite(rx)
          ? t.firstAnswerTokenAtMs - rx
          : undefined,
      acceptedToFirstPushMs: t.firstAnswerPushAtMs - rx,
      injectToMockDisplayMs: row.visible,
      lagMs: row.lag,
      inputTokens: req?.input,
      cacheHits: req?.cached,
    };
    if (lanes === 1 || !Number.isInteger(row.lane)) {
      add(label, timings);
      continue;
    }
    const delay = stagger.get(row.i);
    const offset = row.injectionOffsetMs ?? (delay && (row.lane === 0 ? 0 : delay.sentGapMs));
    const schedule = delay ? "/stagger-" + delay.offset + "ms" : "";
    add(label + "/lane-" + row.lane + schedule, { ...timings, injectionOffsetMs: offset });
    if (lanes === 3) {
      const key = label + "/" + row.i;
      if (!batches.has(key)) batches.set(key, { label, samples: [] });
      batches.get(key).samples.push({ lane: row.lane, timings, offset, t });
    }
  }
  let incompleteBatches = 0;
  for (const { label, samples } of batches.values()) {
    if (samples.length !== 3 || ![0, 1, 2].every((i) => samples.some((s) => s.lane === i))) {
      incompleteBatches++;
      continue;
    }
    const max = (measure) => {
      const values = samples.map(measure);
      return values.every(Number.isFinite) ? Math.max(...values) : undefined;
    };
    // Per-lane waits and wall time from the earliest injection are distinct quantities.
    // Without per-lane offsets older receipts can prove only the former.
    const elapsed = (offset, value) =>
      Number.isFinite(offset) && Number.isFinite(value) ? offset + value : undefined;
    add(label + "/batch-3", {
      maxAcceptedToFirstTextMs: max((s) => s.timings.acceptedToFirstTextMs),
      maxInjectToMockDisplayMs: max((s) => s.timings.injectToMockDisplayMs),
      batchStartToLastFirstTextMs: max((s) => elapsed(s.offset, s.t.firstAnswerTokenAtMs)),
      batchStartToLastMockDisplayMs: max((s) => elapsed(s.offset, s.timings.injectToMockDisplayMs)),
    });
  }
  const checks = rows.filter(
    (x) => x.good != null || x.correct != null || x.equal != null || x.matched != null,
  );
  for (const x of rows) checks.push(...(x.pairs ?? []));
  const controls = rows.filter((x) => x.test);
  return {
    id: receipt.id,
    base: receipt.baseRelease,
    commit: receipt.sourceCommit,
    dirty: receipt.dirty,
    ok: receipt.ok,
    sharedUnchanged: receipt.sharedUnchanged,
    turns: turns.length,
    incompleteBatches: batches.size ? incompleteBatches : undefined,
    failedChecks: checks.filter((x) => (x.good ?? x.equal ?? x.correct ?? x.matched) !== true)
      .length,
    controlMatches: controls.length ? controls.filter((x) => x.correct === true).length : undefined,
    controlCount: controls.length || undefined,
    reportedPasses: rows.findLast((x) => Number.isFinite(x.passed))?.passed,
    groups: Object.fromEntries(
      [...groups].map(([key, entries]) => [
        key,
        Object.fromEntries(
          Object.entries(entries).map(([name, data]) => [name, distribution(data)]),
        ),
      ]),
    ),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert(process.argv.length > 2, "Pass candidate receipt paths");
  for (const file of process.argv.slice(2)) {
    const data = summary(JSON.parse(readFileSync(file, "utf8")));
    console.log(JSON.stringify(data, null, 2));
    if (!data.ok || data.sharedUnchanged !== true) process.exitCode = 1;
  }
}
