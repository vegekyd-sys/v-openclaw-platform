// sqlite-in-chunks A/B on a makaron store past SQLite's 32,766 bound-parameter limit (V: 33,665 sessions on
// 2026-12-01). A = the candidate runtime (V's bytes), B = lab/sqlite-in-chunks.plan.json. For each arm, in a fresh
// child process: the Workboard lifecycle snapshot worker, #714's list snapshot worker (allFields), the
// main-thread merged store, and ordinary sessions.list requests (worker path and, with the worker switched off,
// the main-thread path) -- ok/error, duration, longest event-loop block. On B: worker vs main-thread stores and
// responses compared field by field.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const DIST = path.join(runtime, "openclaw", "dist");
const DB_REL = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const sha = (value) => createHash("sha256").update(value).digest("hex");
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
for (const [name, dir] of [["TMPDIR", "sic-tmp"], ["XDG_CACHE_HOME", "sic-cache"]]) {
  const target = path.join(path.dirname(stateDir), dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}
const role = process.argv[2] ?? "parent";
if (role === "parent") await parent();
else await child(JSON.parse(process.argv[3]));

async function parent() {
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.channels = {};
  config.cron = { ...(config.cron ?? {}), enabled: false };
  config.tools = { ...(config.tools ?? {}), sessions: { visibility: "all" } };
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const t0 = performance.now();
  const built = buildVScaleSessionDatabase({ runtime, srcPath: path.join(sharedState, DB_REL), dstPath: path.join(stateDir, DB_REL), targetRows: Number(process.env.TARGET_ROWS ?? 34000), targetEntryBytes: Number(process.env.ENTRY_BYTES ?? 4000), orphanWindows: 0 });
  log("fixture", { ...built, ms: Math.round(performance.now() - t0) });
  const plan = JSON.parse(fs.readFileSync("lab/sqlite-in-chunks.plan.json", "utf8"));
  const names = plan.files.map((f) => path.basename(f.target));
  const vBytes = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(DIST, n))]));
  for (const f of plan.files) assert.equal(sha(vBytes[path.basename(f.target)]), f.before, "candidate runtime is not V's bytes");
  const relBytes = Object.fromEntries(plan.files.map((f) => [path.basename(f.target), fs.readFileSync(f.source)]));
  for (const f of plan.files) assert.equal(sha(relBytes[path.basename(f.target)]), f.after);
  const setDist = (bytes) => { for (const n of names) fs.writeFileSync(path.join(DIST, n), bytes[n]); };
  process.on("exit", () => setDist(vBytes));
  const runChild = () => {
    const out = path.join(path.dirname(stateDir), `sic-result-${randomUUID()}.json`);
    const r = spawnSync(process.execPath, ["--max-old-space-size=8192", process.argv[1], "child", JSON.stringify({ out })], { encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
    if (r.status !== 0 || !fs.existsSync(out)) { log("child.failed", { status: r.status, stderr: r.stderr.slice(-3000) }); throw new Error("child failed"); }
    const value = JSON.parse(fs.readFileSync(out, "utf8"));
    fs.rmSync(out, { force: true });
    return value;
  };
  const results = {};
  for (const [arm, bytes] of [["A", vBytes], ["B", relBytes]]) {
    setDist(bytes);
    results[arm] = runChild();
    log(`arm.${arm}`, results[arm]);
  }
  setDist(vBytes);
  const b = results.B;
  const ok = b.lifecycleWorker.ok && b.listWorker.ok && b.mainStore.ok && b.requests.every((r) => r.worker.ok && r.main.ok)
    && b.storeDiff.onlyMain === 0 && b.storeDiff.onlyWorker === 0 && b.storeDiff.fieldDiffs === 0 && b.lifecycleDiff === 0 && b.responseMismatches === 0 && b.workerWarnings.length === 0;
  log("verdict", { rows: built, aFailures: Object.entries(results.A).filter(([, v]) => v && v.ok === false).map(([k, v]) => [k, v.error]), aRequestErrors: results.A.requests.filter((r) => !r.worker.ok || !r.main.ok).length, bOk: ok });
  if (!ok) process.exitCode = 1;
}

async function child(args) {
  process.env.OPENCLAW_STATE_DIR = stateDir;
  const imp = (name) => import(path.join(DIST, name));
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const combinedMod = await imp("combined-store-gateway-BwDhjbIt.js");
  const { t: sessionReadHandlers } = await imp("sessions-read-C6mAMxyQ.js");
  const warnings = [];
  const context = { getRuntimeConfig: () => config, logGateway: { warn: (m) => warnings.push(String(m)) } };
  const monitor = () => {
    let last = performance.now(); let max = 0;
    const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last); last = now; }, 5);
    return () => { clearInterval(timer); max = Math.max(max, performance.now() - last); return Math.round(max); };
  };
  const timed = async (fn) => {
    const stop = monitor(); const t = performance.now();
    try { const value = await fn(); return { ok: true, ms: Math.round(performance.now() - t), block: stop(), value }; }
    catch (error) { return { ok: false, ms: Math.round(performance.now() - t), block: stop(), error: String(error?.message ?? error).slice(0, 200) }; }
  };
  const call = (params) => new Promise((resolve, reject) => {
    Promise.resolve(sessionReadHandlers["sessions.list"]({
      req: { type: "req", id: randomUUID(), method: "sessions.list", params }, params, client: null, isWebchatConnect: () => false, context,
      respond: (ok, payload, error) => (ok ? resolve(payload) : reject(new Error(error?.message ?? "gateway error"))),
    })).catch(reject);
  });
  const FROZEN = Date.now(); Date.now = () => FROZEN;
  const lifecycleWorker = await timed(() => combinedMod.readCombinedLifecycleSnapshotInWorker(config, {}));
  const listWorker = await timed(() => combinedMod.readCombinedLifecycleSnapshotInWorker(config, { allFields: true }));
  const mainStore = await timed(() => combinedMod.n(config, { projection: "list" }));
  const storeDiff = { onlyMain: -1, onlyWorker: -1, fieldDiffs: -1 };
  let lifecycleDiff = -1;
  if (listWorker.ok && mainStore.ok) {
    const w = new Map(listWorker.value.entries); const main = mainStore.value.store;
    storeDiff.main = Object.keys(main).length; storeDiff.worker = w.size;
    storeDiff.onlyMain = Object.keys(main).filter((k) => !w.has(k)).length;
    storeDiff.onlyWorker = [...w.keys()].filter((k) => !(k in main)).length;
    storeDiff.fieldDiffs = Object.keys(main).filter((k) => w.has(k) && JSON.stringify(main[k]) !== JSON.stringify(w.get(k))).length;
  }
  if (lifecycleWorker.ok && mainStore.ok) {
    const main = mainStore.value.store;
    lifecycleDiff = lifecycleWorker.value.entries.filter(([k, kept]) => !(k in main) || Object.entries(kept).some(([f, v]) => JSON.stringify(main[k][f]) !== JSON.stringify(v))).length
      + Math.abs(Object.keys(main).length - lifecycleWorker.value.entries.length);
  }
  const toolParams = (extra) => ({ limit: 200, offset: 0, archived: false, includeDerivedTitles: false, includeLastMessage: false, includeGlobal: true, includeUnknown: true, ...extra });
  const matrix = [toolParams({ search: "康浩源", activeMinutes: 20000, limit: 8 }), toolParams({ search: "subagent", activeMinutes: 20000 }), toolParams({ search: "agent:makaron" }), toolParams({}), toolParams({ limit: 50, offset: 100 }), { limit: 100 }, toolParams({ search: "zzz-no-match" })];
  const requests = []; let responseMismatches = 0;
  const strip = (r) => { const { ts, ...rest } = r ?? {}; return rest; };
  for (const request of matrix) {
    delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER;
    const before = warnings.length;
    const worker = await timed(() => call(request));
    const workerWarned = warnings.slice(before);
    process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER = "0";
    const main = await timed(() => call(request));
    delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER;
    if (worker.ok && main.ok && JSON.stringify(strip(worker.value)) !== JSON.stringify(strip(main.value))) responseMismatches += 1;
    requests.push({ request: { search: request.search, limit: request.limit, activeMinutes: request.activeMinutes }, worker: { ok: worker.ok, ms: worker.ms, block: worker.block, error: worker.error, count: worker.value?.count, warned: workerWarned.length }, main: { ok: main.ok, ms: main.ms, block: main.block, error: main.error, count: main.value?.count } });
  }
  const brief = (r) => ({ ok: r.ok, ms: r.ms, block: r.block, ...(r.ok ? {} : { error: r.error }) });
  fs.writeFileSync(args.out, JSON.stringify({ lifecycleWorker: brief(lifecycleWorker), listWorker: brief(listWorker), mainStore: brief(mainStore), storeDiff, lifecycleDiff, requests, responseMismatches, workerWarnings: warnings.filter((w) => /snapshot worker failed/.test(w)).slice(0, 3) }));
  process.exit(0);
}
