// Candidate A/B for lab/release-files/db91-bounded-admission at makaron's real data (a consistent
// full copy of shared VLab's makaron agent database, 7.1 GB; V's is 59 GB), with a private Gateway
// launched like V's unit (same node flags and DB91 environment).
//
// One database copy, two byte sets swapped into the runtime dist between rounds:
//   baseline = V's current bytes (lab/release-files/db91-lifecycle-proof + V's verifier/read-ahead)
//   fixed    = lab/release-files/db91-bounded-admission
// Each round: fresh lifecycle state and a first boot (full preflight), then
//   clean-hot, clean-cold : clean stop, makaron's pages warm / evicted, start, then the post-start
//                           verifier window (its 5 min delay plus its run)
//   crash-hot, crash-cold : SIGKILL of the Gateway and its children, start, the first memory search on
//                           the main thread, then the verifier window
// Measured: time to ready, preflight time, the verifier child's disk reads and time, the test cgroup's
// disk reads over the window, the main thread's integrity time on the first memory search.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const stateRoot = fs.realpathSync(stateDir);
const dist = path.join(runtime, "openclaw", "dist");
const MAKARON = "full";
const ROUNDS = (process.env.ROUNDS ?? "baseline,fixed").split(",");
const PHASES = (process.env.PHASES ?? "clean-hot,clean-cold,crash-hot,crash-cold").split(",");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer|password)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const data = process.env.VLAB_CANDIDATE_DATA ?? path.join(stateDir, "..");
const summary = { makaron: MAKARON, rounds: {} };
const here = process.cwd();

// ---------------------------------------------------------------- configuration: V's routing, no channels, no cron
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
config.channels = {};
config.cron = { ...(config.cron ?? {}), enabled: false };
if (config.plugins?.entries?.codex) config.plugins.entries.codex.enabled = false;
const workerPlugin = config.plugins?.entries?.["vlab-agent-worker-isolation"]?.config;
if (workerPlugin) {
  Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 2, sessionsPerWorker: 3 });
  const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
  assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
  const workerConfig = JSON.parse(fs.readFileSync(path.join(sharedState, workerRel), "utf8")
    .replaceAll(sharedState, stateDir)
    .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime));
  workerConfig.channels = {};
  fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
  fs.writeFileSync(workerPlugin.workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
  workerPlugin.gatewayConfigPath = configPath;
}
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
const port = Number(config.gateway?.port);
const token = config.gateway?.auth?.token;
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");

// ---------------------------------------------------------------- private makaron database
const makaronPath = path.join(stateRoot, "agents", "makaron", "agent", "openclaw-agent.sqlite");
function buildMakaron() {
  if (fs.existsSync(makaronPath)) return { reused: true, bytes: fs.statSync(makaronPath).size };
  fs.mkdirSync(path.dirname(makaronPath), { recursive: true });
  const srcPath = path.join(sharedState, "agents", "makaron", "agent", "openclaw-agent.sqlite");
  const vec = path.join(runtime, "openclaw", "node_modules", "sqlite-vec-linux-x64", "vec0.so");
  const src = new DatabaseSync(srcPath, { readOnly: true, allowExtension: true });
  src.loadExtension(vec);
  if (MAKARON === "full") { // consistent online copy, page for page
    src.exec(`VACUUM INTO '${makaronPath.replaceAll("'", "''")}'`);
    src.close();
    const db = new DatabaseSync(makaronPath); db.exec("PRAGMA journal_mode = WAL"); db.close();
    return { full: true, bytes: fs.statSync(makaronPath).size };
  }
  const META = ["session_nodes", "session_windows", "conversations", "session_conversations", "session_participants", "session_members"];
  const dst = new DatabaseSync(makaronPath, { allowExtension: true });
  dst.loadExtension(vec);
  dst.exec("PRAGMA foreign_keys = OFF");
  const master = src.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all();
  const virtual = master.filter((m) => m.type === "table" && /CREATE VIRTUAL TABLE/iu.test(m.sql)).map((m) => m.name);
  const shadow = (name) => virtual.some((v) => name.startsWith(`${v}_`));
  const tables = master.filter((m) => m.type === "table" && !m.name.startsWith("sqlite_") && !shadow(m.name));
  for (const t of tables) dst.exec(t.sql);
  for (const i of master.filter((m) => m.type === "index" && !shadow(m.tbl_name))) dst.exec(i.sql);
  for (const t of tables) {
    const cols = src.prepare(`PRAGMA table_info("${t.name}")`).all().map((c) => c.name);
    if (t.name.startsWith("memory_") || t.name.startsWith("standing_intents_fts")) continue;
    if (!META.includes(t.name) && (cols.includes("session_id") || cols.includes("session_key") || cols.includes("conversation_id"))) continue;
    const list = cols.map((c) => `"${c}"`).join(",");
    const ins = dst.prepare(`INSERT OR IGNORE INTO "${t.name}" (${list}) VALUES (${cols.map(() => "?").join(",")})`);
    dst.exec("BEGIN");
    for (const r of src.prepare(`SELECT ${list} FROM "${t.name}"`).iterate()) ins.run(...cols.map((c) => r[c]));
    dst.exec("COMMIT");
  }
  for (const tr of master.filter((m) => m.type === "trigger" && !shadow(m.tbl_name))) dst.exec(tr.sql);
  for (const v of master.filter((m) => m.type === "view")) dst.exec(v.sql);
  dst.exec(`PRAGMA user_version = ${src.prepare("PRAGMA user_version").get().user_version}`);
  dst.exec("PRAGMA journal_mode = WAL");
  src.close(); dst.close();
  return { meta: true, bytes: fs.statSync(makaronPath).size };
}

// ---------------------------------------------------------------- Gateway launched like V's unit
const elFile = path.join(data, "el.jsonl");
const monitor = path.join(data, "el-monitor.mjs");
fs.writeFileSync(monitor, `
import { monitorEventLoopDelay } from "node:perf_hooks";
import { appendFileSync } from "node:fs";
if (process.argv.includes("gateway") && !process.argv.includes("--openclaw-database-verify-child")) {
  const h = monitorEventLoopDelay({ resolution: 10 }); h.enable();
  setInterval(() => { try { appendFileSync(${JSON.stringify(elFile)}, JSON.stringify({ t: Date.now(), pid: process.pid, max: Math.round(h.max / 1e6), p99: Math.round(h.percentile(99) / 1e6) }) + "\\n"); } catch {} h.reset(); }, 1000).unref();
}
`);
const env = {
  ...process.env,
  OPENCLAW_GATEWAY_PORT: String(port),
  OPENCLAW_DB91_INTEGRITY_ENABLE: "1",
  OPENCLAW_DB91_INTEGRITY_STATE_ROOT: stateRoot,
  OPENCLAW_DB91_PROVENANCE_ENABLE: "1",
  OPENCLAW_DB91_MEMORY_SCHEMA_ENABLE: "1",
  OPENCLAW_DB91_MAINTENANCE_ENABLE: "1",
  OPENCLAW_DB91_READ_AHEAD_ENABLE: "1",
  OPENCLAW_DB91_STATE_READ_AHEAD_ENABLE: "1",
  OPENCLAW_DB91_TRAJECTORY_SWEEP_ENABLE: "1",
  OPENCLAW_WORKER_SESSION_AFFINITY_ENABLE: "1",
  OPENCLAW_DB91_PREFLIGHT_TIMEOUT_MS: "3600000",
  OPENCLAW_CONFIG_PATH: configPath,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(monitor).href}`.trim(),
};
for (const key of Object.keys(env)) if (/^OPENCLAW_DB91_INTEGRITY_(EPOCH|DIR)$/u.test(key)) delete env[key];
const FLAGS = ["--experimental-async-context-frame", "--max-old-space-size=12288"];
const lines = [];
let gateway;
function capture(child, tag) {
  for (const s of [child.stdout, child.stderr]) {
    s.setEncoding("utf8");
    let rest = "";
    s.on("data", (chunk) => {
      const parts = (rest + chunk).split(/\r?\n/u); rest = parts.pop();
      for (const line of parts.filter(Boolean)) lines.push({ at: Date.now(), tag, line: line.replace(/\x1b\[[0-9;]*m/gu, "") });
      if (lines.length > 100_000) lines.splice(0, lines.length - 100_000);
    });
  }
}
let GatewayClient;
async function connect(timeoutMs = 5000) {
  GatewayClient ??= (await import(`${dist}/plugin-sdk/gateway-runtime.js`)).GatewayClient;
  let client;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { client?.stop(); reject(new Error("hello timeout")); }, timeoutMs);
    client = new GatewayClient({
      url: `ws://127.0.0.1:${port}`, token, deviceIdentity: null, clientName: "cli", mode: "cli",
      scopes: ["operator.admin", "operator.read", "operator.write"],
      onHelloOk: () => { clearTimeout(timeout); resolve(); },
      onConnectError: (error) => { clearTimeout(timeout); reject(error); },
    });
    client.start();
  });
  return client;
}
const pick = (from, re) => lines.slice(from).filter((l) => l.tag === "gw" && re.test(l.line)).map((l) => l.line);
async function start(label) {
  const from = lines.length;
  const t0 = Date.now();
  gateway = spawn(process.execPath, [...FLAGS, `${dist}/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  capture(gateway, "gw");
  let restarted = false;
  while (Date.now() - t0 < 3_600_000) {
    if (gateway.exitCode !== null) {
      if (!restarted && lines.slice(from).some((l) => /Restart OpenClaw so state migrations run|migration inputs changed/u.test(l.line))) { restarted = true; return start(label); }
      throw new Error(`Gateway exited ${gateway.exitCode}\n${redact(lines.slice(-60).map((l) => l.line).join("\n"))}`);
    }
    if (lines.slice(from).some((l) => /\[gateway\] ready/u.test(l.line))) break;
    await sleep(250);
  }
  const ready = Date.now() - t0;
  const preflight = pick(from, /\[db91-integrity\]/u);
  return { label, readyMs: ready, pid: gateway.pid, preflight, epoch: currentEpoch(), receipts: receipts() };
}
async function stop() {
  if (!gateway || gateway.exitCode !== null) return null;
  const t = Date.now();
  gateway.kill("SIGTERM");
  for (let i = 0; i < 240 && gateway.exitCode === null; i += 1) await sleep(250);
  if (gateway.exitCode === null) { gateway.kill("SIGKILL"); await sleep(500); return { stopMs: Date.now() - t, killed: true }; }
  return { stopMs: Date.now() - t, exitCode: gateway.exitCode };
}
async function crash() { // an unclean exit: the Gateway and everything it started die at once
  const pids = spawnSync("pgrep", ["-P", String(gateway.pid)], { encoding: "utf8" }).stdout.split(/\s+/u).filter(Boolean).map(Number);
  gateway.kill("SIGKILL");
  for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
  for (let i = 0; i < 40 && gateway.exitCode === null && gateway.signalCode === null; i += 1) await sleep(250);
  await sleep(2_000);
}
const base = path.join(stateRoot, ".db91-integrity");
function currentEpoch() { try { return JSON.parse(fs.readFileSync(path.join(base, "last-lifecycle.json"), "utf8")).epoch; } catch { return null; } }
function epochs() { try { return fs.readdirSync(base).filter((f) => /^[a-f0-9-]{36}$/u.test(f)).sort(); } catch { return []; } }
function receipts(epoch = currentEpoch()) {
  if (!epoch) return null;
  const dir = path.join(base, epoch);
  try {
    return fs.readdirSync(dir).filter((f) => /^[a-f0-9]{64}(\.revoked)?\.json$/u.test(f) || f === "admission.json").map((f) => {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (f === "admission.json") return { admission: Object.keys(r.databases ?? {}).length };
      if (f.endsWith(".revoked.json")) return { revoked: r.reason };
      return { agent: r.identity?.agentId, source: r.source, ageS: Math.round((Date.now() - r.checkedAt) / 1000) };
    });
  } catch (error) { return `unavailable: ${error.code ?? error.message}`; }
}
const makaronReceipt = (epoch = currentEpoch()) => path.join(base, epoch, `${createHashHex(makaronPath)}.json`);
function createHashHex(value) { return spawnSync(process.execPath, ["-e", `process.stdout.write(require("crypto").createHash("sha256").update(${JSON.stringify(value)}).digest("hex"))`], { encoding: "utf8" }).stdout; }
const loopDelay = (t0, t1, pid) => (fs.existsSync(elFile) ? fs.readFileSync(elFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.pid === pid && e.t >= t0 && e.t <= t1 + 1500) : []);

// Opens makaron's memory search connection on the Gateway main thread and measures what it costs.
async function memorySearch(label) {
  const from = lines.length;
  const client = await connect();
  const t0 = Date.now();
  let response;
  try { response = await client.request("tools.invoke", { name: "memory_search", args: { query: "db91 lifecycle proof" }, agentId: "makaron", sessionKey: "agent:makaron:main" }, { timeoutMs: 3_600_000 }); }
  catch (error) { response = { error: String(error?.message ?? error).slice(0, 200) }; }
  finally { client.stop(); }
  const t1 = Date.now();
  await sleep(2_000);
  const samples = loopDelay(t0, t1, gateway.pid);
  const integrity = pick(from, /\[memory-database-preparation\].*"stage":"integrity"/u).map((l) => JSON.parse(l.slice(l.indexOf("{"))).ms);
  return {
    label, wallMs: t1 - t0, integrityMs: integrity, eventLoopMaxMs: Math.max(0, ...samples.map((s) => s.max)), samples: samples.length,
    gate: pick(from, /\[db91-integrity\]/u).slice(0, 6),
    toolOk: response?.ok ?? null, toolError: response?.error?.message ?? response?.error ?? null,
    receipts: receipts(),
  };
}

// ---------------------------------------------------------------- byte sets, page cache, disk reads
const BYTES = {
  baseline: {
    "db91-integrity-bootstrap.mjs": "lab/release-files/db91-lifecycle-proof/db91-integrity-bootstrap.mjs",
    "db91-restart-carry.mjs": "lab/release-files/db91-lifecycle-proof/db91-restart-carry.mjs",
    "db91-integrity-gate.mjs": "lab/release-files/db91-lifecycle-proof/db91-integrity-gate.mjs",
    "db91-read-ahead.mjs": "lab/release-files/db91-bounded-admission/before/db91-read-ahead.mjs",
    "openclaw-database-verify-a3Yme38Y.js": "lab/release-files/db91-bounded-admission/before/openclaw-database-verify-a3Yme38Y.js",
  },
  fixed: Object.fromEntries(["db91-integrity-bootstrap.mjs", "db91-restart-carry.mjs", "db91-integrity-gate.mjs", "db91-read-ahead.mjs", "openclaw-database-verify-a3Yme38Y.js"].map((f) => [f, `lab/release-files/db91-bounded-admission/${f}`])),
};
function install(round) {
  for (const [name, source] of Object.entries(BYTES[round])) {
    assert(fs.existsSync(path.join(dist, name)), `runtime has ${name}`);
    fs.copyFileSync(path.join(here, source), path.join(dist, name));
  }
}
function evict(file) { // drop only this file's pages (not the host's whole cache)
  for (const f of [file, `${file}-wal`]) if (fs.existsSync(f)) spawnSync("python3", ["-c", "import os,sys;fd=os.open(sys.argv[1],os.O_RDONLY);os.fsync(fd) if False else None;os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED)", f]);
}
function warm(file) { spawnSync("sh", ["-c", `cat "${file}" > /dev/null`]); }
function cachedFraction(file) { // fincore-like via mincore is unavailable in node; use fincore(1) if present
  const r = spawnSync("fincore", ["-b", "-n", "-o", "RES,SIZE", file], { encoding: "utf8" });
  const m = /^(\d+)\s+(\d+)/mu.exec(r.stdout ?? "");
  return m ? Math.round((Number(m[1]) / Number(m[2])) * 1000) / 1000 : null;
}
const cgroupPath = (() => { const line = fs.readFileSync("/proc/self/cgroup", "utf8").split("\n").find((l) => l.startsWith("0::")); return line ? `/sys/fs/cgroup${line.slice(3)}` : null; })();
function cgroupReadBytes() {
  try { return fs.readFileSync(path.join(cgroupPath, "io.stat"), "utf8").split("\n").reduce((sum, l) => sum + Number(/rbytes=(\d+)/u.exec(l)?.[1] ?? 0), 0); } catch { return null; }
}
const GiB = (b) => (b === null || b === undefined ? null : Math.round((b / 2 ** 30) * 100) / 100);
function verifyChildren() {
  const out = spawnSync("pgrep", ["-f", "openclaw-database-verify-child"], { encoding: "utf8" }).stdout.split(/\s+/u).filter(Boolean).map(Number);
  return out.filter((pid) => { try { return Number(/^PPid:\s+(\d+)/mu.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]) === gateway.pid; } catch { return false; } });
}
function procRead(pid) { try { return Number(/^read_bytes:\s+(\d+)/mu.exec(fs.readFileSync(`/proc/${pid}/io`, "utf8"))[1]); } catch { return null; } }
// The verifier window: from ready until the post-start verifier child has run and exited (or, if no
// child appears, until its 5 min delay plus 60 s have passed).
async function verifierWindow(readyAt) {
  const from = lines.length;
  const r0 = cgroupReadBytes();
  const deadline = readyAt + 5 * 60_000 + 60_000;
  let child = null; let started = null; let lastRead = 0;
  while (true) {
    const kids = verifyChildren();
    if (!child && kids.length) { child = kids[0]; started = Date.now(); }
    if (child) {
      const r = procRead(child);
      if (r === null) break; // exited
      lastRead = r;
    } else if (Date.now() > deadline) break;
    if (Date.now() - readyAt > 3_600_000) break;
    await sleep(500);
  }
  await sleep(3_000);
  const logs = pick(from, /state\/database-verify|database integrity verification/u).map((l) => l.replace(/^\S+\s+/u, "").slice(0, 300));
  return {
    verifierRan: Boolean(child), verifierMs: started ? Date.now() - 3_000 - started : 0, verifierReadGiB: GiB(lastRead),
    windowReadGiB: GiB(r0 === null ? null : cgroupReadBytes() - r0), windowMs: Date.now() - readyAt,
    verifierLog: logs.slice(0, 12), makaronReceipt: receipts()?.find?.((r) => r.agent === "makaron") ?? null,
  };
}
async function startMeasured(label, cache) {
  if (cache === "cold") evict(makaronPath); else warm(makaronPath);
  const cached = cachedFraction(makaronPath);
  const r0 = cgroupReadBytes();
  const t0 = Date.now();
  const s = await start(label);
  const preflight = s.preflight.join(" | ");
  return { label, cache, cachedBefore: cached, readyMs: s.readyMs, startReadGiB: GiB(r0 === null ? null : cgroupReadBytes() - r0), preflightMs: Number(/preflight passed in (\d+)ms/u.exec(preflight)?.[1] ?? NaN), carry: /clean-restart carry: [^;]*;[^;]*;\s*(.*)$/mu.exec(preflight)?.[0]?.slice(0, 300) ?? null, bounded: /bounded crash admission/u.test(preflight), readyAt: t0 + s.readyMs };
}

// ---------------------------------------------------------------- rounds
console.log(JSON.stringify({ node: process.version, rounds: ROUNDS, phases: PHASES, cgroup: cgroupPath }));
summary.built = buildMakaron();
summary.makaronBytes = fs.statSync(makaronPath).size;
try {
  for (const round of ROUNDS) {
    const out = [];
    summary.rounds[round] = out;
    await stop();
    install(round);
    fs.rmSync(base, { recursive: true, force: true });
    const first = await start(`${round}: first boot`); // full preflight; also runs state migrations once
    out.push({ phase: "first-boot", readyMs: first.readyMs, preflight: first.preflight.slice(0, 3) });
    out.push({ stop: await stop() });
    for (const phase of PHASES) {
      const [exit, cache] = phase.split("-");
      if (exit === "crash") await crash(); else out.push({ stop: await stop() });
      const m = await startMeasured(`${round}: ${phase}`, cache);
      if (exit === "crash") { await sleep(5_000); m.firstMemorySearch = await memorySearch(`${round}: ${phase} memory search`); }
      Object.assign(m, await verifierWindow(m.readyAt));
      out.push({ phase, ...m });
      console.log(JSON.stringify({ round, phase, readyMs: m.readyMs, preflightMs: m.preflightMs, bounded: m.bounded, verifierRan: m.verifierRan, verifierMs: m.verifierMs, verifierReadGiB: m.verifierReadGiB, windowReadGiB: m.windowReadGiB }));
    }
    out.push({ stop: await stop() });
  }
} catch (error) {
  summary.error = redact(error?.stack ?? error).slice(0, 2000);
} finally {
  await stop();
  install("baseline");
}
console.log(JSON.stringify(summary, null, 1));
if (summary.error) process.exitCode = 1;
