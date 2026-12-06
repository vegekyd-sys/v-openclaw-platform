// What a full DB91 check of makaron costs, part by part, on a consistent full copy of shared VLab's
// makaron agent database (7.1 GB; V's is 59 GB on a host with about 37-52 GB of page cache).
//
// Each measurement runs in its own child process (`systemd-run --scope`, so its page cache can be
// capped like V's cache-to-file ratio) and reports wall time and the bytes it read from disk
// (/proc/self/io read_bytes). The copy's pages are evicted before every cold run.
//   full        PRAGMA integrity_check + PRAGMA foreign_key_check (what the verifier and preflight run)
//   integrity   PRAGMA integrity_check only
//   quick       PRAGMA quick_check (no index-versus-table cross-check, no UNIQUE check)
//   fk          PRAGMA foreign_key_check only
// Variants: the verifier's sequential pre-read on/off; SQLite page cache 2 MiB (node:sqlite default,
// what V's verifier uses) or 64 MiB (upstream OpenClaw's integrity child); page cache capped at
// file/1.6 (V: 59 GB file / ~37 GB cache) or not.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
assert(stateDir && sharedState && runtime);
const data = process.env.VLAB_CANDIDATE_DATA ?? path.join(stateDir, "..");
const copy = path.join(data, "makaron-check-cost.sqlite");
const child = path.join(data, "check-child.mjs");
const GiB = (b) => Math.round((b / 2 ** 30) * 100) / 100;

fs.writeFileSync(child, `
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
const [file, mode, readAhead, cacheKiB] = process.argv.slice(2);
const io = () => Object.fromEntries(fs.readFileSync("/proc/self/io", "utf8").trim().split("\\n").map((l) => l.split(": ")).map(([k, v]) => [k, Number(v)]));
const t0 = performance.now();
let readAheadMs = 0;
if (readAhead === "1") {
  const fd = fs.openSync(file, "r"); const buf = Buffer.allocUnsafe(1 << 20); let pos = 0, n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) pos += n;
  fs.closeSync(fd); readAheadMs = performance.now() - t0;
}
const db = new DatabaseSync(file, { readOnly: true });
db.exec("PRAGMA cache_size = -" + Number(cacheKiB));
db.exec("BEGIN");
const out = {};
const timed = (name, fn) => { const t = performance.now(); out[name] = fn(); out[name + "Ms"] = Math.round(performance.now() - t); };
if (mode === "full" || mode === "integrity") timed("integrity", () => db.prepare("PRAGMA integrity_check").all().map((r) => Object.values(r)[0]).join(";").slice(0, 200));
if (mode === "quick") timed("quick", () => db.prepare("PRAGMA quick_check").all().map((r) => Object.values(r)[0]).join(";").slice(0, 200));
if (mode === "full" || mode === "fk") timed("fk", () => { let n = 0; for (const _ of db.prepare("PRAGMA foreign_key_check").iterate()) n++; return n; });
db.exec("ROLLBACK"); db.close();
const i = io();
process.stdout.write(JSON.stringify({ ...out, readAheadMs: Math.round(readAheadMs), totalMs: Math.round(performance.now() - t0), readBytes: i.read_bytes, rchar: i.rchar }));
`);

function build() {
  if (fs.existsSync(copy)) return fs.statSync(copy).size;
  const src = new DatabaseSync(path.join(sharedState, "agents", "makaron", "agent", "openclaw-agent.sqlite"), { readOnly: true, allowExtension: true });
  src.loadExtension(path.join(runtime, "openclaw", "node_modules", "sqlite-vec-linux-x64", "vec0.so"));
  src.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
  src.close();
  return fs.statSync(copy).size;
}
function evict() { spawnSync("python3", ["-c", "import os,sys;fd=os.open(sys.argv[1],os.O_RDONLY);os.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED)", copy]); }
function warm() { spawnSync("sh", ["-c", `cat "${copy}" > /dev/null`]); }

const size = build();
const capBytes = Math.round(size / 1.6);
const RUNS = [
  // the verifier as V runs it today, and without its pre-read, at V's cache ratio and uncapped
  { mode: "full", readAhead: "1", cache: "cold", cap: true },
  { mode: "full", readAhead: "0", cache: "cold", cap: true },
  { mode: "full", readAhead: "1", cache: "cold", cap: false },
  { mode: "full", readAhead: "0", cache: "cold", cap: false },
  // where the time goes
  { mode: "integrity", readAhead: "0", cache: "cold", cap: false },
  { mode: "fk", readAhead: "0", cache: "cold", cap: false },
  { mode: "quick", readAhead: "0", cache: "cold", cap: false },
  { mode: "quick", readAhead: "0", cache: "cold", cap: true },
  // upstream's 64 MiB SQLite cache for the integrity child
  { mode: "full", readAhead: "0", cache: "cold", cap: true, cacheKiB: 65536 },
  { mode: "full", readAhead: "0", cache: "cold", cap: false, cacheKiB: 65536 },
  // hot page cache
  { mode: "full", readAhead: "0", cache: "hot", cap: false },
  { mode: "quick", readAhead: "0", cache: "hot", cap: false },
];
const results = [];
for (const run of RUNS) {
  if (run.cache === "cold") evict(); else warm();
  const cacheKiB = run.cacheKiB ?? 2000;
  const argv = ["--scope", "--quiet", "--collect", ...(run.cap ? ["-p", `MemoryMax=${capBytes}`, "-p", "MemorySwapMax=0"] : []), "/opt/vlab/node-v22.23.1-linux-x64/bin/node", child, copy, run.mode, run.readAhead, String(cacheKiB)];
  const t0 = Date.now();
  const r = spawnSync("systemd-run", argv, { encoding: "utf8", maxBuffer: 1 << 20 });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch {}
  const row = { ...run, cacheKiB, capGiB: run.cap ? GiB(capBytes) : null, wallMs: Date.now() - t0, ...(parsed ?? { error: (r.stderr || r.stdout || "").slice(0, 400), status: r.status }) };
  if (parsed) { row.readGiB = GiB(parsed.readBytes); row.rcharGiB = GiB(parsed.rchar); }
  results.push(row);
  console.log(JSON.stringify(row));
}
// Where makaron's bytes are (one more full read of the copy; never run on V).
let tables = null;
try {
  const db = new DatabaseSync(copy, { readOnly: true });
  const pageSize = db.prepare("PRAGMA page_size").get().page_size;
  const master = new Map(db.prepare("SELECT name, tbl_name, type FROM sqlite_master").all().map((r) => [r.name, r]));
  const rows = db.prepare("SELECT name, count(*) AS pages FROM dbstat GROUP BY name ORDER BY pages DESC").all();
  db.close();
  const byTable = new Map();
  for (const r of rows) {
    const m = master.get(r.name);
    const table = m?.tbl_name ?? r.name;
    const t = byTable.get(table) ?? { table, bytes: 0, indexBytes: 0 };
    t.bytes += r.pages * pageSize;
    if (m?.type === "index" || r.name.startsWith("sqlite_autoindex")) t.indexBytes += r.pages * pageSize;
    byTable.set(table, t);
  }
  tables = [...byTable.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 25).map((t) => ({ ...t, GiB: GiB(t.bytes), share: Math.round((t.bytes / size) * 1000) / 10 }));
} catch (error) { tables = String(error?.message ?? error); }
console.log(JSON.stringify({ makaronBytes: size, makaronGiB: GiB(size), results, tables }, null, 1));
fs.rmSync(copy, { force: true });
