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
    add([row.runtime, row.task, row.i ? "warm" : "cold", arm].join("/"), {
      acceptedToStartMs: t.runStartAtMs - rx,
      acceptedToRequestMs: req?.at - rx,
      providerMs: req?.textAt - req?.at || row.cli?.["write->firstText"],
      acceptedToFirstTextMs: t.firstAnswerTokenAtMs - rx,
      acceptedToFirstPushMs: t.firstAnswerPushAtMs - rx,
      injectToMockDisplayMs: row.visible,
      lagMs: row.lag,
      inputTokens: req?.input,
      cacheHits: req?.cached,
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
