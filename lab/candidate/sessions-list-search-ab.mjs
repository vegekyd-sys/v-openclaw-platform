// sessions-list-search A/B: sessions.list with `search` (what the sessions_list tool sends) on a V-scale makaron
// store. V 2026-11-30 16:06: one call {search:"康浩源", activeMinutes:20000, limit:200} held the Gateway's main
// thread 108 s. Modes: "profile" (V's bytes, CPU profile of one call), "ab" (A = V's bytes, B = release files;
// equivalence of every response of a request matrix, timing, longest event-loop block).
//
// Fixture (private copy, nothing from V): lab/candidate/v-scale-session-fixture.mjs inflates the shared VLab
// makaron store to V's node count and entry size. Each measurement is a fresh child process calling the
// sessions.read handlers in-process (as a tool running inside the Gateway does).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
const dbPath = path.join(stateDir, DB_REL);
const sha = (value) => createHash("sha256").update(value).digest("hex");
const role = process.argv[2] ?? "parent";
for (const [name, dir] of [["TMPDIR", "sls-tmp"], ["XDG_CACHE_HOME", "sls-cache"]]) {
  const target = path.join(path.dirname(stateDir), dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
const MODE = process.env.MODE ?? "profile";
const PLAN = process.env.PLAN ?? "lab/sessions-list-snapshot.plan.json";

if (role === "parent") await parent();
else await child(JSON.parse(process.argv[3]));

async function parent() {
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.channels = {};
  config.cron = { ...(config.cron ?? {}), enabled: false };
  config.tools = { ...(config.tools ?? {}), sessions: { visibility: "all" } };
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  const t0 = performance.now();
  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const built = buildVScaleSessionDatabase({ runtime, srcPath: path.join(sharedState, DB_REL), dstPath: dbPath, targetRows: Number(process.env.TARGET_ROWS ?? 32700), targetEntryBytes: Number(process.env.ENTRY_BYTES ?? 100000), orphanWindows: 0 });
  log("fixture", { ...built, ms: Math.round(performance.now() - t0) });

  // the child writes its result to a file: a large stdout line is cut short when the child exits
  const runChild = (args) => {
    const out = path.join(path.dirname(stateDir), `sls-result-${randomUUID()}.json`);
    const r = spawnSync(process.execPath, ["--max-old-space-size=8192", process.argv[1], "child", JSON.stringify({ ...args, out })], { encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
    if (r.status !== 0 || !fs.existsSync(out)) { log("child.failed", { status: r.status, stderr: r.stderr.slice(-3000), stdout: r.stdout.slice(-2000) }); throw new Error("child failed"); }
    const value = JSON.parse(fs.readFileSync(out, "utf8"));
    fs.rmSync(out, { force: true });
    return value;
  };
  if (MODE === "profile") {
    log("profile", runChild({ mode: "profile" }));
    return;
  }
  if (MODE === "storediff" || MODE === "order") {
    const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));
    const names = plan.files.map((f) => path.basename(f.target));
    const vBytes = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(DIST, n))]));
    process.on("exit", () => { for (const n of names) fs.writeFileSync(path.join(DIST, n), vBytes[n]); });
    for (const f of plan.files) fs.writeFileSync(path.join(DIST, path.basename(f.target)), fs.readFileSync(f.source));
    log(MODE, runChild({ mode: MODE }));
    return;
  }
  if (MODE === "pair") {
    // Paired equivalence: with the release files, each request is answered by the worker read and, seconds later
    // in the same process, by the main-thread read (OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0, V's code path);
    // the time windows (activeMinutes) cannot drift between arms.
    const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));
    const names = plan.files.map((f) => path.basename(f.target));
    const vBytes = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(DIST, n))]));
    for (const f of plan.files) assert.equal(sha(vBytes[path.basename(f.target)]), f.before, "candidate runtime is not V's bytes");
    process.on("exit", () => { for (const n of names) fs.writeFileSync(path.join(DIST, n), vBytes[n]); });
    for (const f of plan.files) { const b = fs.readFileSync(f.source); assert.equal(sha(b), f.after); fs.writeFileSync(path.join(DIST, path.basename(f.target)), b); }
    const r = runChild({ mode: "pair" });
    log("pair", r);
    if (r.mismatches.length || r.workerReads !== r.requests || r.warnings.length) process.exitCode = 1;
    return;
  }
  const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));
  const names = plan.files.map((f) => path.basename(f.target));
  const vBytes = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(DIST, n))]));
  const relBytes = Object.fromEntries(plan.files.map((f) => [path.basename(f.target), fs.readFileSync(f.source)]));
  for (const f of plan.files) {
    const n = path.basename(f.target);
    if (f.before) assert.equal(sha(vBytes[n]), f.before, `candidate runtime is not V's bytes: ${n}`);
    assert.equal(sha(relBytes[n]), f.after ?? sha(relBytes[n]), `release bytes: ${n}`);
  }
  const setDist = (bytes) => { for (const n of names) fs.writeFileSync(path.join(DIST, n), bytes[n]); };
  process.on("exit", () => setDist(vBytes));
  const results = {};
  for (const [arm, bytes, env] of [["A", vBytes, {}], ["B", relBytes, {}], ["B0", relBytes, { OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER: "0" }], ["A2", vBytes, {}]]) {
    setDist(bytes);
    Object.assign(process.env, env);
    results[arm] = runChild({ mode: "ab" });
    for (const k of Object.keys(env)) delete process.env[k];
    log(`arm.${arm}`, { timing: results[arm].timing });
  }
  setDist(vBytes);
  // Field paths that differ between two responses of the same request (sessions[i].field ...).
  const paths = (a, b, prefix = "", out = new Set()) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return out;
    if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) paths(a[k], b[k], Array.isArray(a) ? `${prefix}[]` : `${prefix}.${k}`, out);
    } else out.add(prefix || "(root)");
    return out;
  };
  // Noise: what differs between two runs of the same bytes (A, A2) for the same request. B and B0 must not
  // differ from A anywhere else, and with those noisy fields removed they must be byte-equal.
  const report = {};
  for (const other of ["B", "B0", "A2"]) {
    let differing = 0; const all = new Set(); const extra = new Set(); const examples = [];
    for (const [i, a] of results.A.responses.entries()) {
      const b = results[other].responses[i]; const a2 = results.A2.responses[i];
      const d = paths(a.body, b.body);
      if (d.size) differing += 1;
      const noise = paths(a.body, a2.body);
      for (const p of d) { all.add(p); if (!noise.has(p)) { extra.add(p); if (examples.length < 3) examples.push({ request: a.request, path: p }); } }
    }
    report[other] = { differing, paths: [...all].sort(), notNoise: [...extra].sort(), examples };
  }
  log("equivalence", { requests: results.A.responses.length, keysEqual: Object.fromEntries(["B", "B0", "A2"].map((o) => [o, results.A.responses.every((r, i) => JSON.stringify(r.keys) === JSON.stringify(results[o].responses[i].keys) && r.count === results[o].responses[i].count)])), report });
  if (report.B.notNoise.length || report.B0.notNoise.length) process.exitCode = 1;
}

async function child(args) {
  process.env.OPENCLAW_STATE_DIR = stateDir;
  const imp = (name) => import(path.join(DIST, name));
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const { t: sessionReadHandlers } = await imp("sessions-read-C6mAMxyQ.js");
  const warnings = [];
  const context = { getRuntimeConfig: () => config, logGateway: { warn: (m) => warnings.push(String(m)) } };
  const call = (method, params) => new Promise((resolve, reject) => {
    Promise.resolve(sessionReadHandlers[method]({
      req: { type: "req", id: randomUUID(), method, params }, params, client: null, isWebchatConnect: () => false, context,
      respond: (ok, payload, error) => (ok ? resolve(payload) : reject(new Error(error?.message ?? "gateway error"))),
    })).catch(reject);
  });
  const monitor = () => {
    let last = performance.now(); let max = 0;
    const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last); last = now; }, 5);
    return () => { clearInterval(timer); max = Math.max(max, performance.now() - last); return Math.round(max); };
  };
  const toolParams = (extra) => ({ limit: 200, offset: 0, archived: false, includeDerivedTitles: false, includeLastMessage: false, includeGlobal: true, includeUnknown: true, ...extra });
  // warm the store the way a running Gateway has it (validated, page cache warm)
  await call("sessions.list", { limit: 1 });
  if (args.mode === "profile") {
    const { Session } = await import("node:inspector/promises");
    const s = new Session(); s.connect();
    await s.post("Profiler.enable"); await s.post("Profiler.setSamplingInterval", { interval: 1000 });
    await s.post("Profiler.start");
    const stop = monitor(); const t = performance.now();
    const res = await call("sessions.list", toolParams({ search: "康浩源", activeMinutes: 43200 }));
    const ms = Math.round(performance.now() - t); const block = stop();
    const { profile } = await s.post("Profiler.stop");
    fs.writeFileSync(path.join(path.dirname(stateDir), "sessions-list-search.cpuprofile"), JSON.stringify(profile));
    const self = new Map(); const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const dt = profile.timeDeltas; const counts = new Map();
    profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) ?? 0) + (dt[i] ?? 0)));
    for (const [id, us] of counts) { const n = byId.get(id); const k = `${n.callFrame.functionName || "(anon)"} ${path.basename(n.callFrame.url)}:${n.callFrame.lineNumber + 1}`; self.set(k, (self.get(k) ?? 0) + us); }
    // inclusive time of a few named frames
    const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const incl = new Map();
    for (const [id, us] of counts) { const seen = new Set(); for (let cur = id; cur !== undefined; cur = parent.get(cur)) { const fn = byId.get(cur).callFrame.functionName; if (fn && !seen.has(fn)) { seen.add(fn); incl.set(fn, (incl.get(fn) ?? 0) + us); } } }
    const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, us]) => [k, Math.round(us / 1000)]);
    fs.writeFileSync(args.out, JSON.stringify({ ms, block, count: res.sessions.length, total: res.count, selfTop: top(self, 25), inclusiveTop: top(incl, 40) }));
    process.exit(0);
  }
  if (args.mode === "storediff") {
    // the merged durable store read on this thread vs on the snapshot worker (allFields), same moment
    const combinedMod = await imp("combined-store-gateway-BwDhjbIt.js");
    const loadMain = combinedMod.n;
    const viaWorker = await combinedMod.readCombinedLifecycleSnapshotInWorker(config, { allFields: true });
    const main = loadMain(config, { projection: "list" });
    const w = new Map(viaWorker.entries);
    const mainKeys = Object.keys(main.store);
    const onlyMain = mainKeys.filter((k) => !w.has(k));
    const onlyWorker = [...w.keys()].filter((k) => !(k in main.store));
    const fieldDiffs = new Map(); const examples = [];
    for (const k of mainKeys) {
      if (!w.has(k)) continue;
      const a = main.store[k], b = w.get(k);
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[f]) !== JSON.stringify(b[f])) { fieldDiffs.set(f, (fieldDiffs.get(f) ?? 0) + 1); if (examples.length < 6) examples.push({ k, f, main: a[f], worker: b[f] }); }
      const order = JSON.stringify(Object.keys(a)) === JSON.stringify(Object.keys(b));
      if (!order) fieldDiffs.set("(key order)", (fieldDiffs.get("(key order)") ?? 0) + 1);
    }
    fs.writeFileSync(args.out, JSON.stringify({ main: mainKeys.length, worker: w.size, onlyMain: onlyMain.slice(0, 5), onlyMainCount: onlyMain.length, onlyWorker: onlyWorker.slice(0, 5), onlyWorkerCount: onlyWorker.length, fieldDiffs: [...fieldDiffs], examples, mainAgentIds: main.agentIdBySessionKey.size, workerAgentIds: viaWorker.agentIds.length }, (k, v) => (typeof v === "string" && v.length > 300 ? v.slice(0, 300) : v)));
    process.exit(0);
  }
  if (args.mode === "order") {
    // the same requests on a fresh process, main first and worker first, before and after a run of other listings
    const R = [toolParams({ search: "flash", activeMinutes: 60 }), toolParams({ search: "agent:makaron", activeMinutes: 60, limit: 8 }), toolParams({ search: "subagent", activeMinutes: 20000, limit: 8 })];
    const once = async (req, worker) => { if (worker) delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER; else process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER = "0"; try { const r = await call("sessions.list", req); return { total: r.totalCount, count: r.count, keys: r.sessions.map((x) => x.key) }; } finally { delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER; } };
    const steps = [];
    for (const [i, req] of R.entries()) { steps.push({ step: `fresh.main.${i}`, ...(await once(req, false)) }); steps.push({ step: `fresh.worker.${i}`, ...(await once(req, true)) }); }
    for (const search of ["subagent", "deepseek", "agent:makaron", "MAKARON", "飞书", "gpt"]) for (const activeMinutes of [undefined, 20000, 60]) { await once(toolParams({ search, ...(activeMinutes ? { activeMinutes } : {}) }), true); await once(toolParams({ search, ...(activeMinutes ? { activeMinutes } : {}) }), false); }
    for (const [i, req] of R.entries()) { steps.push({ step: `after.main.${i}`, ...(await once(req, false)) }); steps.push({ step: `after.worker.${i}`, ...(await once(req, true)) }); }
    const base = steps.filter((x) => x.step.startsWith("fresh.main"));
    const extraKeys = [...new Set(steps.flatMap((x) => x.keys))].filter((k) => !steps.every((x) => x.keys.includes(k)));
    fs.writeFileSync(args.out, JSON.stringify({ steps: steps.map(({ keys, ...rest }) => ({ ...rest, n: keys.length })), extraKeys, keyPresence: extraKeys.map((k) => ({ k, in: steps.filter((x) => x.keys.includes(k)).map((x) => x.step) })), now: Date.now() }));
    process.exit(0);
  }
  if (args.mode === "pair") {
    // One clock for both reads of a request: activeMinutes cutoffs and row ages are taken on this thread, and rows
    // near a cutoff otherwise cross it in the seconds between the two reads (seen: a row at exactly now - 60 min).
    const FROZEN = Date.now(); Date.now = () => FROZEN;
    const sample = (await call("sessions.list", { limit: 5, archived: "all" })).sessions.map((x) => x.key);
    const labelOf = (await call("sessions.list", { limit: 3 })).sessions.map((x) => x.label).filter(Boolean);
    const searches = ["康浩源", "subagent", "deepseek", "agent:makaron", "MAKARON", sample[0]?.slice(-12) ?? "zz", labelOf[0] ?? "x", "飞书", "gpt", "flash", "zzz-no-match"];
    const matrix = [];
    for (const search of searches) for (const activeMinutes of [undefined, 20000, 60]) for (const limit of [8, 200]) matrix.push(toolParams({ search, limit, ...(activeMinutes ? { activeMinutes } : {}) }));
    matrix.push(toolParams({ search: "subagent", archived: true }), toolParams({ search: "subagent", archived: "all", offset: 200 }), toolParams({ search: "subagent", agentId: "makaron" }), toolParams({ search: "deepseek", label: labelOf[0] }), toolParams({}), toolParams({ limit: 50, offset: 100 }), { limit: 100 }, { limit: 20, archived: "all", includeDerivedTitles: true, includeLastMessage: true });
    const strip = (r) => { const { ts, ...rest } = r; return rest; };
    const mismatches = []; let workerReads = 0; const counts = [];
    for (const request of matrix) {
      delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER;
      const viaWorker = await call("sessions.list", request);
      workerReads += 1;
      process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER = "0";
      const mainThread = await call("sessions.list", request);
      delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER;
      counts.push(viaWorker.count);
      const a = JSON.stringify(strip(mainThread)), b = JSON.stringify(strip(viaWorker));
      if (a !== b) {
        const diffs = [];
        const walk = (x, y, at) => {
          if (JSON.stringify(x) === JSON.stringify(y)) return;
          if (x && y && typeof x === "object" && typeof y === "object") { for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], `${at}.${k}`); return; }
          if (diffs.length < 6) diffs.push({ at, main: x, worker: y });
        };
        walk(strip(mainThread), strip(viaWorker), "");
        // the same request again on the main thread: a field that also changes between two main-thread reads is time, not path
        const again = JSON.stringify(strip(await (async () => { process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER = "0"; try { return await call("sessions.list", request); } finally { delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER; } })()));
        mismatches.push({ request, mainCount: mainThread.count, workerCount: viaWorker.count, diffs, mainAgainEqualsMain: again === a, mainAgainEqualsWorker: again === b });
      }
    }
    fs.writeFileSync(args.out, JSON.stringify({ frozenNow: FROZEN, requests: matrix.length, workerReads, warnings, mismatches, rowsCompared: counts.reduce((x, y) => x + (y ?? 0), 0), nonEmpty: counts.filter((c) => c > 0).length }));
    process.exit(0);
  }
  // ab: request matrix; equivalence on the full response (minus ts), timing of the incident request
  const keyOf = (r) => (r.sessions ?? []).map((x) => x.key);
  const strip = (r) => { const { ts, ...rest } = r; return rest; };
  const sample = (await call("sessions.list", { limit: 5, archived: "all" })).sessions.map((x) => x.key);
  const labelOf = (await call("sessions.list", { limit: 3 })).sessions.map((x) => x.label).filter(Boolean);
  const searches = ["康浩源", "subagent", "deepseek", "agent:makaron", "MAKARON", sample[0]?.slice(-12) ?? "zz", labelOf[0] ?? "x", "飞书", "gpt", "flash", "zzz-no-match"];
  const matrix = [];
  for (const search of searches) for (const activeMinutes of [undefined, 20000, 60]) for (const limit of [8, 200]) matrix.push(toolParams({ search, limit, ...(activeMinutes ? { activeMinutes } : {}) }));
  matrix.push(toolParams({ search: "subagent", archived: true }), toolParams({ search: "subagent", archived: "all", offset: 200 }), toolParams({ search: "subagent", agentId: "makaron" }), toolParams({ search: "deepseek", label: labelOf[0] }));
  const responses = [];
  for (const request of matrix) {
    const r = await call("sessions.list", request);
    responses.push({ request, count: r.count, keys: keyOf(r), body: strip(r) });
  }
  const timing = {};
  for (const [name, req] of [["incident", toolParams({ search: "康浩源", activeMinutes: 20000 })], ["incident_all", toolParams({ search: "康浩源", activeMinutes: 43200 })], ["model_hit", toolParams({ search: "deepseek", activeMinutes: 43200 })], ["no_search", toolParams({ activeMinutes: 43200 })]]) {
    const runs = [];
    for (let i = 0; i < 2; i += 1) { const stop = monitor(); const t = performance.now(); const r = await call("sessions.list", req); runs.push({ ms: Math.round(performance.now() - t), block: stop(), count: r.sessions.length }); }
    timing[name] = runs;
  }
  // cold: this database file dropped from the page cache (V's usual state for this table) before the call
  const evict = () => { for (const f of [dbPath, `${dbPath}-wal`]) if (fs.existsSync(f)) execFileSync("dd", [`of=${f}`, "oflag=nocache", "conv=notrunc,fdatasync", "count=0"], { stdio: "ignore" }); };
  for (const [name, req] of [["incident_cold", toolParams({ search: "康浩源", activeMinutes: 20000 })]]) {
    const runs = [];
    for (let i = 0; i < 2; i += 1) { evict(); const stop = monitor(); const t = performance.now(); const r = await call("sessions.list", req); runs.push({ ms: Math.round(performance.now() - t), block: stop(), count: r.sessions.length }); }
    timing[name] = runs;
  }
  // a burst: three listings at once (one worker at a time per target set in B)
  { const stop = monitor(); const t = performance.now(); await Promise.all([0, 1, 2].map(() => call("sessions.list", toolParams({ search: "康浩源", activeMinutes: 20000 })))); timing.burst3 = [{ ms: Math.round(performance.now() - t), block: stop() }]; }
  fs.writeFileSync(args.out, JSON.stringify({ responses, timing }));
  process.exit(0);
}
