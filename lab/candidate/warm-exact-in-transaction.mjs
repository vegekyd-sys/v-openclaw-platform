// Does sessions.create still stop the Gateway while its commit guard re-checks authorization? (2026-12-10)
//
// V 2026-12-09 19:20:24-19:21:32 CST: a makaron sessions_spawn(visible) -> sessions.create (dashboard session, parent = a Feishu
// group) took 91.9 s; the makaron write transaction of the new session's header (appendTranscriptEvent)
// held 68.1 s, the lifecycle upsert right after 10.2 s. Both run sessions.create's commit guard
// (session-mutation authorization) as beforeCommitInTransaction, whose sharing lookup lists the whole
// store while the writer is in a transaction (lab/patch-warm-exact-in-transaction.mjs).
//
// This harness builds a V-scale makaron session store (v-scale-session-fixture.mjs: 43,587 rows,
// ~112 KB of entry JSON each as on V; nothing read from production V), starts a private Gateway on it
// and calls sessions.create over Gateway RPC as an operator, with a parent Feishu group session,
// the way sessions_spawn does (least-privilege operator scopes, no operator.admin). Arms alternate the
// candidate runtime's session-utils-store chunk: A = V's
// bytes, B = lab/release-files/warm-exact-in-transaction. Each arm is a fresh Gateway: one warm-up
// call (what a long-running Gateway has paid), then the measured calls: warm = pages as left by the
// previous call, cold = the database file evicted from the page cache first. Per call it records the
// RPC wall time, the Gateway main thread's longest stall during the call (5 ms ticker in a preload),
// the slow SQLite transaction holds with their callers (from the Gateway's JSON file log), and the
// created entry (volatile fields stripped) so the arms can be compared. LABEL_EVERY=58 labels one row
// in 58 as on V (745 of 43,633); the default labels every row, which makes the label check expensive.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const DIST = path.join(runtime, "openclaw", "dist");
const DB_REL = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const dbPath = path.join(stateDir, DB_REL);
const removeFixture = () => { for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true }); };
process.on("exit", removeFixture);
const workDir = process.env.VLAB_CANDIDATE_DATA ?? path.dirname(stateDir);
const ARMS = (process.env.ARMS ?? "A,B,A,B").split(",").filter(Boolean);
const MODES = (process.env.MODES ?? "warm,cold").split(",").filter(Boolean);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const log = (key, value) => console.error(`[weit ${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
for (const [name, dir] of [["TMPDIR", "weit-tmp"], ["XDG_CACHE_HOME", "weit-cache"]]) {
  const target = path.join(workDir, dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}

// ---- dist arms ----
const plan = JSON.parse(fs.readFileSync("lab/warm-exact-in-transaction.plan.json", "utf8"));
const NAME = path.basename(plan.files[0].target);
const vBytes = fs.readFileSync(path.join(DIST, NAME));
assert.equal(sha(vBytes), plan.files[0].before, `candidate runtime ${NAME} is not V's bytes`);
const relBytes = fs.readFileSync(plan.files[0].source);
assert.equal(sha(relBytes), plan.files[0].after);
const setDist = (arm) => fs.writeFileSync(path.join(DIST, NAME), arm === "A" ? vBytes : relBytes);
process.on("exit", () => setDist("A"));
// the other chunks on the path are V's bytes too (db91-release-v2026.9.1-db91.6, read 2026-12-10)
const V_SHA = {
  "sessions-create-DsVre8e5.js": "e713338d4f633e9352cff3b59407d2d93fd1fffbc009fec708b2a982618ba2b4",
  "session-sharing-BlMqwMBH.js": "615cd9d6b87f11be7453c5c1fe46c75a6b1c7b9eebe97eceedc87ba2dd58f0bf",
};
const distBytes = Object.fromEntries(Object.entries(V_SHA).map(([f, p]) => [f, sha(fs.readFileSync(path.join(DIST, f))) === p ? "V" : "differs"]));
log("runtime.vs-V", distBytes);

// ---- preload: main-thread stall ticker ----
const gapsFile = path.join(workDir, "weit-gaps.jsonl");
const preload = path.join(workDir, "weit-preload.mjs");
fs.writeFileSync(preload, `
import fs from "node:fs";
let last = performance.now();
setInterval(() => {
  const now = performance.now(), gap = now - last; last = now;
  if (gap >= 100) fs.appendFileSync(${JSON.stringify(gapsFile)}, JSON.stringify({ end: Date.now(), ms: Math.round(gap) }) + "\\n");
}, 5).unref();
`);

// ---- config: no channels, no cron; V's session maintenance; one worker ----
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const port = Number(config.gateway?.port);
const token = config.gateway?.auth?.token;
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");
config.channels = {};
config.cron = { ...(config.cron ?? {}), enabled: false };
config.session = { ...(config.session ?? {}), maintenance: { mode: "warn", pruneAfter: "14d", maxEntries: 6000, resetArchiveRetention: "14d", maxDiskBytes: "48gb" } };
const workerPlugin = config.plugins?.entries?.["vlab-agent-worker-isolation"]?.config;
if (workerPlugin) {
  Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 1, warmSpareWorkers: 0 });
  const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
  assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
  const workerConfig = JSON.parse(fs.readFileSync(path.join(sharedState, workerRel), "utf8")
    .replaceAll(sharedState, stateDir)
    .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime));
  workerConfig.channels = {};
  workerConfig.session = config.session;
  fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
  fs.writeFileSync(workerPlugin.workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
  workerPlugin.gatewayConfigPath = configPath;
}
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

// ---- V-scale private makaron store ----
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
{
  const fsStat = fs.statfsSync(path.dirname(dbPath));
  log("disk.before-fixture", { freeGiB: Number((fsStat.bavail * fsStat.bsize / 2 ** 30).toFixed(1)) });
  const t0 = performance.now();
  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const built = buildVScaleSessionDatabase({
    runtime, srcPath: path.join(sharedState, DB_REL), dstPath: dbPath,
    targetRows: Number(process.env.TARGET_ROWS ?? 43587), targetEntryBytes: Number(process.env.TARGET_ENTRY_BYTES ?? 112000), orphanWindows: 0, buildJournalMode: "DELETE", labelEvery: Number(process.env.LABEL_EVERY ?? 1),
  });
  log("fixture", { ...built, ms: Math.round(performance.now() - t0) });
}
const parentKey = (() => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const row = db.prepare("SELECT session_key FROM session_nodes WHERE session_key LIKE 'agent:makaron:feishu:group:%' AND entry_valid = 1 ORDER BY length(entry_json) DESC LIMIT 1").get();
  db.close();
  assert(row, "no feishu group session in the fixture");
  return row.session_key;
})();
log("fixture.parent", { parentKey });
// plugin directories that live in state (managed npm plugins, local plugins such as v-map-cards):
// the snapshot holds only the databases, so copy what the config loads from there
for (const dir of new Set(["npm", ...(config.plugins?.load?.paths ?? []).filter((p) => typeof p === "string" && p.startsWith(`${stateDir}/`)).map((p) => path.relative(stateDir, p).split(path.sep)[0])])) {
  const src = path.join(sharedState, dir);
  if (fs.existsSync(path.join(stateDir, dir)) || !fs.existsSync(src)) continue;
  assert.equal(spawnSync("cp", ["-a", "--reflink=auto", src, path.join(stateDir, dir)]).status, 0, `copy state plugin dir ${dir}`);
  log("state.plugin-dir", { dir });
}

function evictPageCache() {
  const r = spawnSync("python3", ["-c", "import os,sys\nfor p in sys.argv[1:]:\n  try:\n    fd=os.open(p,os.O_RDONLY); os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED); os.close(fd)\n  except FileNotFoundError: pass", dbPath, `${dbPath}-wal`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

// sessions_spawn reaches sessions.create with least-privilege operator scopes (no operator.admin); only a
// non-admin caller gets a session-mutation authorization, i.e. the commit guard this test is about
const CLIENT_SCOPES = (process.env.CLIENT_SCOPES ?? "operator.read,operator.write").split(",").map((x) => x.trim()).filter(Boolean);
log("client.scopes", CLIENT_SCOPES);
const env = { ...process.env, OPENCLAW_GATEWAY_PORT: String(port), NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim() };
async function withGateway(fn) {
  const lines = [];
  let gateway, starts = 0;
  const start = () => {
    starts += 1;
    gateway = spawn(process.execPath, ["--experimental-async-context-frame", "--max-old-space-size=12288", `${DIST}/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [gateway.stdout, gateway.stderr]) {
      s.setEncoding("utf8");
      let rest = "";
      s.on("data", (chunk) => {
        const parts = (rest + chunk).split(/\r?\n/u);
        rest = parts.pop();
        for (const line of parts.filter(Boolean)) lines.push({ at: Date.now(), line });
        if (lines.length > 40_000) lines.splice(0, lines.length - 40_000);
      });
    }
  };
  start();
  const { GatewayClient } = await import(`${DIST}/plugin-sdk/gateway-runtime.js`);
  let client;
  try {
    const deadline = Date.now() + 900_000;
    for (;;) {
      if (gateway.exitCode !== null) {
        if (starts === 1 && lines.some((l) => /Restart OpenClaw so state migrations run/u.test(l.line))) { start(); continue; }
        throw new Error(`Gateway exited ${gateway.exitCode}\n${redact(lines.slice(-60).map((l) => l.line).join("\n"))}`);
      }
      try {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => { client?.stop(); reject(new Error("hello timeout")); }, 5_000);
          client = new GatewayClient({
            url: `ws://127.0.0.1:${port}`, token, deviceIdentity: null, clientName: "cli", mode: "cli",
            scopes: CLIENT_SCOPES,
            onHelloOk: () => { clearTimeout(timeout); resolve(); },
            onConnectError: (error) => { clearTimeout(timeout); reject(error); },
          });
          client.start();
        });
        break;
      } catch (error) {
        client?.stop();
        if (Date.now() > deadline) throw error;
        await sleep(1_000);
      }
    }
    return await fn(client, lines);
  } finally {
    client?.stop();
    gateway.kill("SIGTERM");
    for (let i = 0; i < 20 && gateway.exitCode === null; i += 1) await sleep(500);
    if (gateway.exitCode === null) gateway.kill("SIGKILL");
  }
}

const volatile = new Set(["sessionId", "updatedAt", "createdAt", "label", "lastInteractionAt", "lastActivityAt", "sessionStartedAt", "lifecycleRevision", "creationStamp", "spawnedAt", "key", "sessionKey", "sessionFile"]);
const strip = (value) => Array.isArray(value) ? value.map(strip) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().filter((k) => !volatile.has(k)).map((k) => [k, strip(value[k])])) : typeof value === "string" && /^[0-9a-f-]{36}$/u.test(value) ? "<uuid>" : value;

// the Gateway's JSON file log: /tmp/openclaw when this user owns it, else <TMPDIR>/openclaw-<uid>
const fileLogDirs = [path.join(process.env.TMPDIR ?? "/tmp", `openclaw-${process.getuid?.()}`), path.join(process.env.TMPDIR ?? "/tmp", "openclaw"), `/tmp/openclaw-${process.getuid?.()}`, "/tmp/openclaw"];
function readFileLogHolds(from, to) {
  const out = [];
  for (const dir of fileLogDirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^openclaw-.*\.log$/u.test(n)); } catch { continue; }
    for (const name of names) {
      let text;
      try { text = fs.readFileSync(path.join(dir, name), "utf8"); } catch { continue; }
      for (const line of text.split("\n")) {
        if (!line.includes("slow SQLite transaction hold")) continue;
        let j;
        try { j = JSON.parse(line); } catch { continue; }
        const at = Date.parse(j._meta?.date ?? j.time ?? "");
        const f = j["1"] ?? {};
        if (!(at >= from && at <= to) || !Number.isFinite(f.elapsedMs)) continue;
        out.push({ ms: f.elapsedMs, op: f.operation, callers: (f.callers ?? []).slice(0, 6), file: path.join(dir, name) });
      }
    }
    if (out.length) break;
  }
  return out;
}

async function create(client, lines, mode) {
  const id = randomUUID();
  const params = { agentId: "makaron", key: `agent:makaron:dashboard:${id}`, label: `weit ${id.slice(0, 8)}`, parentSessionKey: parentKey };
  if (mode === "cold") evictPageCache();
  await sleep(300);
  const from = Date.now();
  const t = performance.now();
  let payload, error;
  try { payload = await client.request("sessions.create", params, { timeoutMs: 600_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 500); }
  const wallMs = Math.round(performance.now() - t);
  await sleep(1_500);
  const to = Date.now();
  const gaps = fs.existsSync(gapsFile) ? fs.readFileSync(gapsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((g) => g.end >= from && g.end - g.ms <= to) : [];
  // a hold prints a header line and its fields on the following lines (until the next timestamped line)
  const plain = lines.map((l) => ({ at: l.at, line: l.line.replace(/\x1b\[[0-9;]*m/gu, "") }));
  const holds = plain.flatMap((l, i) => {
    if (!(l.at >= from && l.at <= to && /slow SQLite transaction hold/u.test(l.line))) return [];
    let text = l.line;
    for (let j = i + 1; j < plain.length && j <= i + 60 && !/^\d{4}-\d\d-\d\dT/u.test(plain[j].line); j += 1) text += `\n${plain[j].line}`;
    const elapsed = text.match(/elapsedMs["'=: ]+(\d+)/u)?.[1];
    const op = text.match(/operation["'=: ]+["']?([\w.:-]+)/u)?.[1];
    const callers = [...text.matchAll(/["']([\w.$<> -]+ \(dist\/[^)]+\))["']/gu)].map((m) => m[1]).slice(0, 6);
    return [{ ms: elapsed ? Number(elapsed) : null, op, callers, ...(callers.length ? {} : { raw: text.slice(0, 1500) }) }];
  });
  // the console line carries no fields; the JSON file log does (elapsedMs, operation, callers)
  const fileHolds = readFileLogHolds(from, to);
  if (fileHolds.length) holds.splice(0, holds.length, ...fileHolds);
  const entry = payload?.entry;
  // the created row as stored: committed, valid, with the parent lineage
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const row = db.prepare("SELECT entry_valid, parent_session_key, spawned_by, label FROM session_nodes WHERE session_key = ?").get(params.key);
  const windows = db.prepare("SELECT count(*) n FROM session_windows WHERE session_key = ?").get(params.key).n;
  db.close();
  return { mode, ok: Boolean(payload) && !error, error, wallMs, maxStallMs: Math.max(0, ...gaps.map((g) => g.ms)), stallsOver1s: gaps.filter((g) => g.ms >= 1000).map((g) => g.ms), holds,
    stored: row ? { ...row, label: row.label === params.label, windows } : null, entryShape: JSON.stringify(strip(entry ?? null)) };
}

const results = [];
for (const [i, arm] of ARMS.entries()) {
  setDist(arm);
  fs.rmSync(gapsFile, { force: true });
  const r = await withGateway(async (client, lines) => {
    await sleep(Number(process.env.SETTLE_MS ?? 60_000));
    const warmup = await create(client, lines, "warm");
    log(`arm${i}.${arm}.warmup`, { wallMs: warmup.wallMs, maxStallMs: warmup.maxStallMs, ok: warmup.ok, error: warmup.error });
    const runs = [];
    for (const mode of MODES) {
      const run = await create(client, lines, mode);
      log(`arm${i}.${arm}.${mode}`, { ok: run.ok, error: run.error, wallMs: run.wallMs, maxStallMs: run.maxStallMs, stallsOver1s: run.stallsOver1s, holds: run.holds, stored: run.stored });
      runs.push(run);
      await sleep(5_000);
    }
    return { arm, warmup, runs, gatewayWarnings: lines.filter((l) => /liveness warning|timing gap|SQLite transaction lock wait failed/u.test(l.line)).slice(-10).map((l) => redact(l.line).slice(0, 300)) };
  });
  results.push(r);
}
setDist("A");

const summary = results.flatMap((r) => r.runs.map((x) => ({ arm: r.arm, mode: x.mode, ok: x.ok, wallMs: x.wallMs, maxStallMs: x.maxStallMs, holdsMs: x.holds.map((h) => `${h.ms}:${h.op}:${h.callers?.[0] ?? ""}`) })));
console.log(JSON.stringify({ distBytes, parentKey, summary, results }, null, 1));
log("summary", summary);
// fixture removal (5 GB): the candidate directory is reclaimed too, but do not leave it to that
removeFixture();

for (const r of results) for (const x of [r.warmup, ...r.runs]) {
  assert(x.ok, `${r.arm} ${x.mode} failed: ${x.error}`);
  assert.equal(x.stored?.entry_valid, 1, `${r.arm} ${x.mode}: created row not valid`);
  assert.equal(x.stored?.label, true);
}
const shapes = new Set(results.flatMap((r) => [r.warmup, ...r.runs].map((x) => x.entryShape)));
assert.equal(shapes.size, 1, `created entries differ between arms: ${[...shapes].join("\n")}`);
