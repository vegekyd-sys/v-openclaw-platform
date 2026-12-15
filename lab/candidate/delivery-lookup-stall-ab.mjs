// delivery-lookup-stall A/B (lab/release-files/gateway-freeze-20261215, marker delivery-lookup-keyed).
//
// Production V, 2026-12-15 12:31:04-12:35:27 CST: a cron `command` job with no agent and no session
// was auto-disabled after its 10th failure; the notice resolved the default agent's main session
// (agent:makaron:main, delivery {kind:"none"}) through extractDeliveryInfo, whose lookup found no
// routable row by exact key and indexed every row of the makaron store, twice (49,175 rows, 5.6 GB of
// entry JSON). The Gateway main thread stopped for 240 s; heap 11.2 GiB of its 12 GiB cap.
//
// A = the candidate runtime's delivery-info chunk (checked equal to V's), B = the release file.
// Fixture (private copy, nothing from V): the shared VLab makaron schema and metadata inflated to V's
// session count by lab/candidate/v-scale-session-fixture.mjs (rows as they are; agent:makaron:main and
// a key with no row both take the fallback index when they have no route). Entries are smaller than V's (~24 KB vs ~114 KB) so arm A fits next to the
// shared VLab instance; the stall scales with total entry bytes.
//
// Each case runs in a fresh child process that calls V's own extractDeliveryInfo twice (first: cold
// process; second: steady state); a 5 ms interval timer measures the longest event-loop gap. The
// result of every case must be identical in both arms.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
const DB_REL = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const dbPath = path.join(stateDir, DB_REL);
const NAME = "delivery-info-rRPpTaD0.js";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const role = process.argv[2] ?? "parent";
for (const [name, dir] of [["TMPDIR", "dls-tmp"], ["XDG_CACHE_HOME", "dls-cache"]]) {
  const target = path.join(scratch, dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);

if (role === "parent") parent();
else await child(JSON.parse(process.argv[3]));

// ---------------------------------------------------------------------------------------------------
function parent() {
  const plan = JSON.parse(fs.readFileSync("lab/gateway-freeze-20261215.plan.json", "utf8"));
  const file = plan.files.find((f) => path.basename(f.target) === NAME);
  const live = fs.readFileSync(path.join(DIST, NAME));
  assert.equal(sha(live), file.before, "candidate runtime delivery-info chunk is not V's bytes");
  const release = fs.readFileSync(file.source);
  assert.equal(sha(release), file.after, "release bytes");
  log("runtime.v-session-entries-matching.mjs", { sha256: sha(fs.readFileSync(path.join(DIST, "v-session-entries-matching.mjs"))) });
  const arms = { A: live, B: release };
  const setDist = (bytes) => fs.writeFileSync(path.join(DIST, NAME), bytes);
  process.on("exit", () => setDist(live));

  const t0 = performance.now();
  return import("./v-scale-session-fixture.mjs").then(({ buildVScaleSessionDatabase }) => {
    const built = buildVScaleSessionDatabase({
      runtime, srcPath: path.join(sharedState, DB_REL), dstPath: dbPath,
      targetRows: Number(process.env.TARGET_ROWS ?? 49175), targetEntryBytes: Number(process.env.ENTRY_BYTES ?? 24000),
      orphanWindows: 0, buildJournalMode: "DELETE", labelEvery: 58,
      // clones get agent:makaron:subagent:<uuid> keys; take templates without a delivery route of their own
      templateWhere: process.env.DLS_TEMPLATE_WHERE ?? "session_key LIKE 'agent:makaron:%' AND session_key <> 'agent:makaron:main' AND session_key NOT LIKE '%internal-session-effects%' AND entry_valid = 1 AND coalesce(json_extract(entry_json, '$.delivery.kind'), 'none') <> 'external'",
    });
    log("fixture", { ...built, ms: Math.round(performance.now() - t0) });

    // V's main row: no delivery route. Pick a routed row for the control case.
    const db = new DatabaseSync(dbPath);
    const main = db.prepare("SELECT count(*) AS n FROM session_nodes WHERE session_key = 'agent:makaron:main'").get().n;
    assert.equal(main, 1, "fixture has no agent:makaron:main row");
    // V's main row has delivery {kind:"none"}; any key whose exact row has no route (or no row) takes
    // the fallback index, so the fixture's rows are used as they are (rewriting entry_json would break
    // the row's canonical proof)
    const mainKind = db.prepare(`SELECT json_extract(entry_json, '$.delivery.kind') AS kind FROM session_nodes WHERE session_key = 'agent:makaron:main'`).get().kind;
    const routed = db.prepare(`SELECT session_key FROM session_nodes WHERE json_extract(entry_json, '$.delivery.kind') = 'external' AND session_key NOT LIKE '%internal-session-effects%' ORDER BY session_key LIMIT 1`).get()?.session_key;
    const counts = db.prepare(`SELECT count(*) AS rows, sum(length(entry_json)) AS bytes FROM session_nodes`).get();
    db.close();
    log("fixture.cases", { mainKind, routed, rows: counts.rows, entryMb: Math.round(counts.bytes / 1048576) });

    const cases = {
      "main-no-route": "agent:makaron:main", // V 2026-12-15 12:31
      "missing-key": "agent:makaron:feishu:group:oc_dls_missing",
      ...(routed ? { routed } : {}),
      "routed-thread": routed ? `${routed}:thread:dls-1` : undefined,
    };
    const results = {};
    const outputs = {};
    for (let i = 0; i < Number(process.env.DLS_REPEAT ?? 1); i += 1) {
      for (const arm of ["A", "B"]) {
        setDist(arms[arm]);
        for (const [kind, sessionKey] of Object.entries(cases)) {
          if (!sessionKey) continue;
          const r = run({ arm, kind, sessionKey });
          (results[`${arm}/${kind}`] ??= []).push(r);
          (outputs[kind] ??= new Set()).add(r.first.output);
          outputs[kind].add(r.second.output);
        }
      }
    }
    log("equivalence", Object.fromEntries(Object.entries(outputs).map(([k, v]) => [k, [...v]])));
    for (const [kind, set] of Object.entries(outputs)) assert.equal(set.size, 1, `${kind}: the arms disagree`);
    setDist(live);
    log("summary", results);
    fs.rmSync(path.dirname(path.dirname(dbPath)), { recursive: true, force: true });
    log("cleanup", { removed: path.dirname(path.dirname(dbPath)) });
    process.exit(0);
  });
}

function run(args) {
  const r = spawnSync(process.execPath, ["--experimental-async-context-frame", "--expose-gc", "--max-old-space-size=12288", process.argv[1], "child", JSON.stringify(args)], { encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
  const result = `${r.stdout}`.split("\n").filter((l) => l.startsWith("RESULT ")).map((l) => JSON.parse(l.slice(7))).at(-1);
  if (r.status !== 0 || !result) {
    console.log(r.stdout.slice(-4000)); console.log(r.stderr.slice(-8000));
    throw new Error(`child ${JSON.stringify(args)} exited ${r.status}`);
  }
  log(`${args.arm}.${args.kind}`, result);
  return result;
}

// ---------------------------------------------------------------------------------------------------
async function child(args) {
  process.env.OPENCLAW_STATE_DIR = stateDir;
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const { t: extractDeliveryInfo } = await import(path.join(DIST, NAME));
  const once = () => {
    let last = performance.now(); let max = 0;
    const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last); last = now; }, 5);
    const rss0 = process.resourceUsage().maxRSS;
    const heap0 = process.memoryUsage().heapUsed;
    const t = performance.now();
    const info = extractDeliveryInfo(args.sessionKey, { cfg });
    const totalMs = Math.round(performance.now() - t);
    const heapGrowthMb = Math.round((process.memoryUsage().heapUsed - heap0) / 1048576);
    return new Promise((resolve) => setImmediate(() => {
      clearInterval(timer);
      max = Math.max(max, performance.now() - last);
      resolve({ totalMs, maxBlockMs: Math.round(max), maxRssGrowthMb: Math.round((process.resourceUsage().maxRSS - rss0) / 1024), heapGrowthMb, output: JSON.stringify(info) });
    }));
  };
  // extractDeliveryInfo swallows every error (returns {}): read the row the same way first, so a
  // wrong store path or a throwing read shows up instead of passing as "no route"
  const { o: resolveSessionStorePathCore } = await import(path.join(DIST, "paths-DDTeIhCT.js"));
  const { n: openSessionEntryReadView } = await import(path.join(DIST, "session-accessor.entry-B8arwR7t.js"));
  const storePath = resolveSessionStorePathCore(cfg.session?.store, { agentId: "makaron" });
  let probe;
  try {
    const entry = openSessionEntryReadView({ storePath }).get(args.sessionKey.replace(/:thread:.*$/u, ""));
    probe = { storePath, found: Boolean(entry), deliveryKind: entry?.delivery?.kind ?? null };
  } catch (error) {
    probe = { storePath, error: String(error?.stack ?? error).slice(0, 1500) };
  }
  const first = await once();
  globalThis.gc?.();
  const second = await once();
  console.log(`RESULT ${JSON.stringify({ probe, first, second })}`);
  process.exit(0);
}
