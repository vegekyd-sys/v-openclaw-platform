// Use the same scheduler seam as lab/candidate/workboard-sweep-links.mjs.
// No plugin registration or channel startup. Only the listing and clock are simulated.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
export async function runService({ file, open, patched, cold, hash, runtime }) {
  const dist = join(runtime, "openclaw/dist");
  const {
    r: WorkboardStore,
    a: workboardCardSessionLookupKey,
    c: cardSessionKey,
    s: cardRunId,
    i: workboardCardMatchesLifecycleLink,
    u: isWorkboardWorktreeCleanupCandidate,
    l: cleanupWorkboardCardWorktree,
  } = await import(join(dist, "runtime-api-1CCazqtv.js"));
  const sessions = Array.from({ length: 20000 }, (_, i) => ({
    key: "agent:test:subagent:workboard-" + hash("fixture:" + i).slice(0, 32),
    status: "done",
    updatedAt: 1000,
  }));
  const recent = sessions.filter((s, i) => i % 4 !== 0);
  const reports = [];
  const recovery = process.env.SWEEP_RECOVERY === "1";
  const saved = file + ".seed";
  if (recovery)
    await pipeline(createReadStream(file), createGzip({ level: 1 }), createWriteStream(saved));

  const order = process.env.REVERSE === "1" ? ["worker", "base"] : ["base", "worker"];
  for (const kind of order) {
    const source = readFileSync(
      kind === "base"
        ? "lab/release-files/workboard-list-page/extensions/workboard/index.js"
        : join(dist, "extensions/workboard/index.js"),
      "utf8",
    );
    const start = source.indexOf("//#region extensions/workboard/src/lifecycle-sync.ts");
    assert(start >= 0);
    const region = source.slice(start, source.indexOf("//#endregion", start));
    let resume,
      done,
      now = Date.now(),
      selected = 0;
    const deps = {
      resolveGlobalSingleton: (_k, init) => init(),
      isRecord: (x) => typeof x === "object" && x !== null && !Array.isArray(x),
      cardSessionKey,
      cardRunId,
      workboardCardSessionLookupKey,
      workboardCardMatchesLifecycleLink,
      isWorkboardWorktreeCleanupCandidate,
      cleanupWorkboardCardWorktree,
      setTimeout: (fn, ms) => {
        assert.equal(ms, 60000);
        resume = fn;
        done();
        return { unref() {} };
      },
      Date: { now: () => now },
    };
    const create = Function(
      ...Object.keys(deps),
      region + "\nreturn createWorkboardLifecycleService;",
    )(...Object.values(deps));
    if (recovery && reports.length)
      await pipeline(createReadStream(saved), createGunzip(), createWriteStream(file));
    const h = (kind === "base" ? open : patched)({ dbPath: file });
    const store = new WorkboardStore(h.cards, h);
    let metrics,
      errors = 0;
    for (const name of ["listLifecycleSweepLinks", "listLifecycleStates", "lookup", "entries"]) {
      const actual = store.cardStore[name].bind(store.cardStore);
      store.cardStore[name] = async (...args) => {
        const t = performance.now();
        const rows = await actual(...args);
        metrics[name] = (metrics[name] ?? 0) + 1;
        if (Array.isArray(rows)) metrics[name + "Ms"] = Math.round(performance.now() - t);
        return rows;
      };
    }
    const realList = store.list.bind(store);
    store.list = async (opt) => {
      assert(Array.isArray(opt?.cardIds));
      metrics.ids = hash(JSON.stringify(opt.cardIds));
      return realList(opt);
    };
    const realSync = store.syncLifecycle.bind(store);
    store.syncLifecycle = async (...args) => {
      const changed = await realSync(...args);
      metrics.syncs++;
      if (changed) metrics.writes++;
      return changed;
    };
    const svc = create({
      store,
      readSessions: async ({ activeMinutes }) => {
        assert.equal(!!activeMinutes, selected !== null);
        return {
          sessions: selected === null ? sessions : recent.slice(0, selected),
          complete: selected === null,
          listed: true,
        };
      },
    });
    svc.start({
      logger: {
        warn: (msg) => {
          errors++;
          console.error(String(msg).slice(0, 180));
        },
      },
    });
    const result = [];
    try {
      for (const [minutes, matches, chill] of recovery
        ? [
            [0, null, true],
            [10, null, false],
          ]
        : [
            [0, null, true],
            [1, 0, true],
            [2, 1, false],
            [3, 64, false],
            [4, 65, false],
            [10, null, false],
          ]) {
        now += minutes === 10 ? 3600000 : 60000;
        selected = matches;
        metrics = { writes: 0, syncs: 0 };
        const resident = chill ? cold() : null;
        const t = performance.now();
        let last = t,
          gap = 0,
          count = 0;
        const tick = () => {
          const ts = performance.now();
          gap = Math.max(gap, ts - last);
          last = ts;
          count++;
        };
        const timer = setInterval(tick, 10);
        try {
          await new Promise((resolve) => {
            done = resolve;
            if (resume) resume();
            else svc.onGatewayStart();
          });
          tick();
        } finally {
          clearInterval(timer);
        }
        console.log(
          JSON.stringify({
            kind,
            matches,
            resident,
            wall: Math.round(last - t),
            maxGap: Math.round(gap),
            ticks: count - 1,
            ...metrics,
          }),
        );
        assert.equal(errors, 0);
        assert.equal(metrics.listLifecycleSweepLinks, 1);
        assert.equal(metrics.listLifecycleStates ?? 0, matches === null || matches > 64 ? 1 : 0);
        assert.equal(metrics.entries ?? 0, 0);
        assert.equal(metrics.syncs, recovery && minutes === 0 ? 15000 : 0);
        assert.equal(metrics.writes, metrics.syncs);
        if (recovery) {
          const check = new DatabaseSync(file, { readOnly: true });
          const bad = check
            .prepare(
              "SELECT count(*) AS n FROM workboard_cards WHERE created_at<20000 AND archived_at IS NULL AND json_extract(automation_json,'$.launch.acceptedSessionKey') IS NOT session_key",
            )
            .get().n;
          assert.equal(bad, 0);
          assert.equal(
            check
              .prepare(
                "SELECT count(*) AS n FROM workboard_cards WHERE created_at<20000 AND archived_at IS NOT NULL AND json_extract(automation_json,'$.launch.acceptedSessionKey') IS NOT session_key",
              )
              .get().n,
            5000,
          );
          check.close();
        }
        if (kind === "worker") assert(gap < 1000);
        result.push([metrics.ids, metrics.lookup, metrics.writes]);
        await delay(150);
      }
      reports.push(result);
    } finally {
      svc.onGatewayStop();
      h.close();
    }
  }
  assert.deepEqual(reports[0], reports[1]);
  console.log(
    recovery
      ? "15000 associations repaired; 5000 archived unchanged; next full idempotent"
      : "Two full sweeps and 0/1/64/65 incremental selection matched",
  );
}
