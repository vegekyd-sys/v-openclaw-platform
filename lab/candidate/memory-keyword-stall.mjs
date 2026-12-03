// Candidate measurement for the nightly 22:00 Gateway stall (2026-12-01).
//
// On V, memory_search runs its keyword (FTS) retrieval synchronously on the Gateway main thread
// (manager-runtime.js: "the keyword search is synchronous SQLite"). Every night the 22:00
// "Memory 整理" cron's first query ("Memory Librarian <date> 独立质检 ...") takes 9.5-22 s and
// the Gateway event loop stalls 15-17 s at the same moment; "Universal Memory 现在默认怎么接入"
// takes 11-13 s inside a batch where its neighbours take ~1 s.
//
// This script replays the stock keyword path (MemoryIndexManager.prototype.searchKeywordWithFallback
// from the runtime under test) against a work DB copied from the shared VLab makaron index, and
// times every SQL statement it runs. Each query runs in a fresh child process (fresh module state,
// so the hourly coverage sample is taken, as on the first search after an hour), cold (work DB
// dropped from page cache) and hot.
//
// Env: MODE=measure (default) or ab (stock runtime vs candidate runtime, results must match).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const log = (event, fields) => console.log(JSON.stringify({ event, ...fields }));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const QUERIES = [
  // slow on V (searchMs, date)
  ["Memory Librarian 22:00 独立质检 前20 完整图谱 2026-11-29 指标", 3], // 17953 ms 11-30
  ["2026-11-27 Memory Librarian 独立质检 原编译 夜班滚动复核 五大页 旧日报隐私公开 Universal Memory unsafe_scan", 3], // 15672 11-28
  ["Memory Librarian 11-26 原编译独立质检 Living 网页 UM 11-25 私人标识 发布", 3], // 12210 11-26
  ["Memory Librarian 2026-11-17 编译 质检", 5], // 22103 11-17
  ["Universal Memory 现在默认怎么接入", 5], // 11188 11-22, 13110 11-29
  // ~1 s on V
  ["V 能不能进入自己建的飞书会议", 5],
  ["小奥稳定性现在什么状态 P0 关了吗", 5],
  ["康浩源每周什么时候汇报", 5],
  ["首字延迟慢的根因是什么", 5],
];
const CANDIDATE_MULTIPLIER = 16;

// ---- child: run one keyword search and report per-statement timings ----------------------------
if (process.argv[2] === "child") {
  const [, , , runtimeDir, dbPath, query, maxResults, warm] = process.argv;
  // The coverage sample draws random rowids; seed it so both arms rank identically.
  let seed = 0x2200;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const { MemoryIndexManager } = await import(pathToFileURL(path.join(runtimeDir, "dist/extensions/memory-core/manager-runtime.js")).href);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const stats = new Map();
  const realPrepare = db.prepare.bind(db);
  const timed = (sql, stmt) => {
    const key = sql.replace(/\s+/gu, " ").trim().slice(0, 110);
    const wrap = (name) => (...args) => {
      const t0 = performance.now();
      try {
        return stmt[name](...args);
      } finally {
        const s = stats.get(key) ?? { calls: 0, ms: 0 };
        s.calls += 1;
        s.ms += performance.now() - t0;
        stats.set(key, s);
      }
    };
    return new Proxy(stmt, {
      get: (target, prop) => {
        if (["all", "get", "run", "iterate"].includes(prop)) return wrap(prop);
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  db.prepare = (sql, ...rest) => timed(sql, realPrepare(sql, ...rest));
  const manager = Object.create(MemoryIndexManager.prototype);
  // db/fts are getters over the published database; give the bare manager one.
  Object.defineProperty(manager, "publishedDatabase", { value: { db, fts: { enabled: true, available: true }, vector: { enabled: false, available: false }, closed: false } });
  Object.assign(manager, {
    sources: new Set(["memory"]),
    settings: { store: { fts: { tokenizer: "trigram" } } },
  });
  const candidates = Math.min(200, Math.max(1, Math.floor(Number(maxResults) * CANDIDATE_MULTIPLIER)));
  if (warm === "1") await manager.searchKeywordWithFallback("康浩源 每周 汇报", candidates, { boostFallbackRanking: true }, ["memory"]);
  stats.clear();
  const t0 = performance.now();
  const results = await manager.searchKeywordWithFallback(query, candidates, { boostFallbackRanking: true }, ["memory"]);
  const totalMs = performance.now() - t0;
  if (results.length === 0) throw new Error(`no keyword results for ${query}`);
  const sqlMs = [...stats.values()].reduce((a, s) => a + s.ms, 0);
  process.stdout.write(`${JSON.stringify({
    totalMs: Math.round(totalMs),
    sqlMs: Math.round(sqlMs),
    hits: results.length,
    ids: results.map((r) => `${r.id}:${r.score.toFixed(6)}`),
    top: [...stats.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 6).map(([sql, s]) => ({ ms: Math.round(s.ms), calls: s.calls, sql })),
  })}\n`);
  process.exit(0);
}

// ---- parent ---------------------------------------------------------------------------------------
const candidateRuntime = path.join(process.env.VLAB_CANDIDATE_RUNTIME ?? "", "openclaw");
const stockRuntime = process.env.STOCK_RUNTIME ?? "/srv/vlab-production-mirror/labs/instances/db91-parity/runtime/openclaw";
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(process.env.VLAB_CANDIDATE_RUNTIME && sharedState, "candidate environment is required");
const sourcePath = process.env.KW_SRC_DB ?? path.join(sharedState, "agents/makaron/agent/openclaw-agent.sqlite");
const workDir = process.env.KW_WORK_DIR ?? "/var/tmp/claude-kwstall-20261201";
const dbPath = path.join(workDir, "kw.sqlite");
const ROWID_SPREAD = Number(process.env.ROWID_SPREAD ?? 7); // V: max(rowid) 802,700 for 48,631 rows
const REPEATS = Number(process.env.REPEATS ?? 3);
const MODE = process.env.MODE ?? "measure";
fs.mkdirSync(workDir, { recursive: true });

function buildWorkDb() {
  if (fs.existsSync(dbPath) && process.env.KW_REUSE === "1") return;
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });
  const started = performance.now();
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF");
  db.exec(`ATTACH DATABASE 'file:${sourcePath}?mode=ro' AS src`);
  const ddl = (name) => db.prepare("SELECT sql FROM src.sqlite_master WHERE name = ?").get(name).sql;
  for (const t of ["memory_index_chunks", "memory_index_sources", "memory_index_chunk_provenance", "memory_index_chunk_recall_metadata"]) {
    db.exec(ddl(t).replace(/IF NOT EXISTS /u, ""));
  }
  db.exec("BEGIN");
  // V-shaped rowids: the coverage sample probes 2048 random rowids up to max(rowid).
  db.exec(`INSERT INTO memory_index_chunks(rowid, id, path, source, start_line, end_line, hash, model, text, embedding, updated_at)
           SELECT rowid * ${ROWID_SPREAD}, id, path, source, start_line, end_line, hash, model, text, embedding, updated_at FROM src.memory_index_chunks ORDER BY rowid`);
  db.exec("INSERT INTO memory_index_sources SELECT * FROM src.memory_index_sources");
  db.exec("INSERT INTO memory_index_chunk_provenance SELECT * FROM src.memory_index_chunk_provenance");
  db.exec("INSERT INTO memory_index_chunk_recall_metadata SELECT * FROM src.memory_index_chunk_recall_metadata");
  db.exec(ddl("memory_index_chunks_fts"));
  db.exec(`INSERT INTO memory_index_chunks_fts(rowid, text, id, path, source, model, start_line, end_line)
           SELECT rowid, text, id, path, source, model, start_line, end_line FROM src.memory_index_chunks_fts`);
  db.exec(ddl("memory_index_paths_fts"));
  db.exec("INSERT INTO memory_index_paths_fts(rowid, path, source) SELECT id, path, source FROM memory_index_sources");
  db.exec("COMMIT");
  for (const row of db.prepare("SELECT sql FROM src.sqlite_master WHERE type = 'index' AND tbl_name IN ('memory_index_chunks','memory_index_sources') AND sql IS NOT NULL").all()) db.exec(row.sql);
  db.exec("DETACH DATABASE src");
  const counts = db.prepare("SELECT (SELECT count(*) FROM memory_index_chunks) AS chunks, (SELECT count(*) FROM memory_index_sources) AS sources, (SELECT max(rowid) FROM memory_index_chunks) AS maxRowid").get();
  db.close();
  log("work-db", { ...counts, bytes: fs.statSync(dbPath).size, ms: Math.round(performance.now() - started) });
}

function dropCache() {
  const r = spawnSync("python3", ["-c", "import os,sys\nfd=os.open(sys.argv[1],os.O_RDONLY)\nos.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED)", dbPath]);
  assert.equal(r.status, 0, String(r.stderr));
}

function runChild(runtime, query, maxResults, { cold, warm }) {
  if (cold) dropCache();
  const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, "child", runtime, dbPath, query, String(maxResults), warm ? "1" : "0"], { encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").at(-1));
}

buildWorkDb();
const arms = MODE === "ab" ? [["stock", stockRuntime], ["candidate", candidateRuntime]] : [["stock", stockRuntime]];
const summary = [];
for (const [query, maxResults] of QUERIES) {
  for (const cold of [true, false]) {
    const byArm = Object.fromEntries(arms.map(([name]) => [name, []]));
    let first;
    for (let i = 0; i < REPEATS; i++) {
      const order = i % 2 === 0 ? arms : [...arms].reverse();
      for (const [name, runtime] of order) {
        if (!cold) runChild(runtime, query, maxResults, { cold: false, warm: false }); // prime page cache
        const res = runChild(runtime, query, maxResults, { cold, warm: false });
        byArm[name].push(res);
        if (first === undefined) first = res.ids;
        else assert.deepEqual(res.ids, first, `results differ for ${query} (${name})`);
      }
    }
    for (const [name, runs] of Object.entries(byArm)) {
      const row = { query, maxResults, cold, arm: name, totalMs: median(runs.map((r) => r.totalMs)), sqlMs: median(runs.map((r) => r.sqlMs)), hits: runs[0].hits, top: runs[0].top };
      summary.push(row);
      log("result", row);
    }
  }
}
log("summary", { rows: summary.map(({ query, cold, arm, totalMs, sqlMs }) => `${cold ? "cold" : "hot "} ${arm.padEnd(9)} ${String(totalMs).padStart(6)} ms sql ${String(sqlMs).padStart(6)} | ${query}`) });
if (process.env.KW_KEEP !== "1") for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });
