// Candidate A/B for lab/release-files/memory-search-knn-late-join (2026-12-01).
//
// The KNN child asks sqlite-vec for k = 8 x limit nearest vectors and joins every one of them to
// memory_index_chunks before ORDER BY dist LIMIT limit. On V each chunk row carries its 3072-d
// embedding as 66 KB of JSON, the agent DB is 55.7 GB with 25% in page cache, and only the vec0
// pages are mlocked, so most of those k row reads are cold. The patch ranks inside vec0 and reads
// chunk rows in distance order only until `limit` rows pass the filter.
//
// Steps (on a work DB built from read-only copies of the shared index's chunk and vector tables):
// 1. Rebuild the vec0 table V-shaped: chunk_size=64 and ~45% empty slots (V on 2026-12-01:
//    48,631 live of 87,232 slots), by inserting decoys between the real vectors and deleting them.
// 2. For real query vectors (other chunks' embeddings) and V's request sizes limit 12/48/192
//    (k 96/384/1536), run the stock child and the patched child, alternating order:
//    hot (everything cached) and cold (page cache dropped, then vec0 + id index re-warmed, which is
//    V's state: vectors mlocked, chunk rows mostly not). Rows must be identical.
// 3. Scan cost of empty slots: the same stock query against the V-shaped table and a compact one.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const candidate = path.join(process.env.VLAB_CANDIDATE_RUNTIME ?? "", "openclaw");
const stock = process.env.MEMSEARCH_STOCK_RUNTIME ?? "/srv/vlab-production-mirror/labs/instances/db91-parity/runtime/openclaw";
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(process.env.VLAB_CANDIDATE_RUNTIME && sharedState, "candidate environment is required");
// Read-only source: the shared VLab makaron index (the full 7 GB snapshot does not fit on /srv twice).
const sourcePath = process.env.MEMSEARCH_SRC_DB ?? path.join(sharedState, "agents/makaron/agent/openclaw-agent.sqlite");
// Work DB on the root disk with only the tables the KNN child reads; removed at the end.
const workDir = process.env.MEMSEARCH_WORK_DIR ?? "/var/tmp/claude-memsearch-20261201";
fs.mkdirSync(workDir, { recursive: true });
const dbPath = path.join(workDir, "knn-ab.sqlite");
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });
fs.rmSync(keepPagesPath, { force: true });
const QUERIES = Number(process.env.QUERIES ?? 16);
const LIMITS = (process.env.LIMITS ?? "12,48,192").split(",").map(Number);
const EMPTY_FRACTION = Number(process.env.EMPTY_FRACTION ?? 0.45);
const MODEL = process.env.MODEL ?? "gemini-embedding-2-preview";

const vecExtension = createRequire(path.join(stock, "dist/index.js")).resolve("sqlite-vec-linux-x64/vec0.so");
const open = (readOnly) => {
  const db = new DatabaseSync(dbPath, { allowExtension: true, readOnly });
  db.loadExtension(vecExtension);
  return db;
};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
const log = (event, fields) => console.log(JSON.stringify({ event, ...fields }));

// --- 1. V-shaped vec0 table -----------------------------------------------------------------
function copyFromSource() {
  const started = performance.now();
  const db = open(false);
  db.exec(`ATTACH DATABASE 'file:${sourcePath}?mode=ro' AS src`);
  const chunkSql = db.prepare("SELECT sql FROM src.sqlite_master WHERE type = 'table' AND name = 'memory_index_chunks'").get().sql;
  db.exec(chunkSql.replace(/"memory_index_chunks"/u, "main.memory_index_chunks").replace(/IF NOT EXISTS /u, ""));
  db.exec("INSERT INTO main.memory_index_chunks SELECT * FROM src.memory_index_chunks");
  db.exec("CREATE TABLE main.source_vec(id TEXT PRIMARY KEY, embedding BLOB NOT NULL)");
  db.exec("INSERT INTO main.source_vec SELECT id, embedding FROM src.memory_index_chunks_vec");
  db.exec("CREATE VIRTUAL TABLE main.memory_index_chunks_vec USING vec0(id TEXT PRIMARY KEY, embedding FLOAT[3072], chunk_size=64)");
  db.exec("INSERT INTO main.memory_index_chunks_vec(id, embedding) SELECT id, embedding FROM main.source_vec ORDER BY rowid");
  db.exec("DROP TABLE main.source_vec");
  db.exec("DETACH DATABASE src");
  const rows = db.prepare("SELECT count(*) AS n FROM memory_index_chunks").get().n;
  db.close();
  log("copied", { rows, bytes: fs.statSync(dbPath).size, ms: Math.round(performance.now() - started) });
}

function rebuildVecTable({ emptyFraction }) {
  const db = open(false);
  const started = performance.now();
  const ids = db.prepare("SELECT id FROM memory_index_chunks_vec").all().map((r) => r.id);
  db.exec("CREATE TEMP TABLE keep_vec(id TEXT PRIMARY KEY, embedding BLOB NOT NULL)");
  db.exec("INSERT INTO keep_vec SELECT id, embedding FROM memory_index_chunks_vec");
  db.exec("DROP TABLE memory_index_chunks_vec");
  db.exec("CREATE VIRTUAL TABLE memory_index_chunks_vec USING vec0(id TEXT PRIMARY KEY, embedding FLOAT[3072], chunk_size=64)");
  const insert = db.prepare("INSERT INTO memory_index_chunks_vec(id, embedding) VALUES (?, ?)");
  const read = db.prepare("SELECT embedding FROM keep_vec WHERE id = ?");
  const decoys = Math.round((ids.length * emptyFraction) / (1 - emptyFraction));
  const decoyEvery = decoys > 0 ? ids.length / decoys : Infinity;
  const decoyBlob = Buffer.from(new Float32Array(3072).fill(1 / Math.sqrt(3072)).buffer);
  db.exec("BEGIN");
  let nextDecoy = 0;
  let decoyCount = 0;
  ids.forEach((id, index) => {
    while (index >= nextDecoy && decoyCount < decoys) {
      insert.run(`decoy-${decoyCount++}`, decoyBlob);
      nextDecoy += decoyEvery;
    }
    insert.run(id, read.get(id).embedding);
  });
  db.exec("COMMIT");
  db.exec("DELETE FROM memory_index_chunks_vec WHERE id LIKE 'decoy-%'");
  db.exec("DROP TABLE keep_vec");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const slots = db.prepare("SELECT sum(size) AS slots, count(*) AS chunks FROM memory_index_chunks_vec_chunks").get();
  const live = db.prepare("SELECT count(*) AS n FROM memory_index_chunks_vec_rowids").get().n;
  db.close();
  const shape = { live, slots: Number(slots.slots), vecChunks: Number(slots.chunks), liveFraction: +(live / Number(slots.slots)).toFixed(3), ms: Math.round(performance.now() - started) };
  log("vec-table", shape);
  return shape;
}

// --- page cache control ---------------------------------------------------------------------
// V's state: vec0 shadow tables mlocked by v-memory-vector-pin, the small chunk id index hot, chunk
// rows mostly cold. "cold" evicts every page of the work DB except those b-trees.
const keepPagesPath = path.join(workDir, "keep-pages.json");
function recordKeepPages() {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const pages = db.prepare("SELECT pageno FROM dbstat WHERE name LIKE 'memory_index_chunks_vec%' OR name = 'sqlite_autoindex_memory_index_chunks_1'").all().map((r) => r.pageno);
  const pageSize = db.prepare("PRAGMA page_size").get().page_size;
  db.close();
  fs.writeFileSync(keepPagesPath, JSON.stringify({ pageSize, pages }));
  log("keep-pages", { pages: pages.length, MB: Math.round((pages.length * pageSize) / 1e6) });
}
const EVICT_PY = `
import json, os, sys, mmap, ctypes
path, keep = sys.argv[1], json.load(open(sys.argv[2]))
ps, pages = keep["pageSize"], sorted(set(keep["pages"]))
fd = os.open(path, os.O_RDONLY); size = os.fstat(fd).st_size
start = 0
for p in pages + [size // ps + 1]:
    off = (p - 1) * ps
    if off > start: os.posix_fadvise(fd, start, off - start, os.POSIX_FADV_DONTNEED)
    start = max(start, off + ps)
libc = ctypes.CDLL("libc.so.6"); libc.mmap.restype = ctypes.c_void_p
libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
libc.mincore.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p]
addr = libc.mmap(None, size, mmap.PROT_READ, mmap.MAP_SHARED, fd, 0)
n = (size + 4095) // 4096; vec = ctypes.create_string_buffer(n); libc.mincore(addr, size, vec)
res = vec.raw
kept = sum(1 for p in pages if res[((p - 1) * ps) // 4096] & 1)
total = sum(1 for b in res if b & 1)
print(json.dumps({"keptResident": round(kept / max(1, len(pages)), 3), "residentMB": round(total * 4096 / 1e6)}))
`;
function dropCache() {
  const r = spawnSync("python3", ["-c", EVICT_PY, dbPath, keepPagesPath], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
function warmVectorPages() {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.prepare("SELECT count(*) FROM dbstat WHERE name LIKE 'memory_index_chunks_vec%' OR name = 'sqlite_autoindex_memory_index_chunks_1'").get();
  db.close();
}

// --- children ---------------------------------------------------------------------------------
const childPath = (root) => path.join(root, "dist/extensions/memory-core/memory-search-knn.child.js");
function runChild(root, request) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, [childPath(root)], { stdio: ["pipe", "pipe", "inherit"] });
    const out = [];
    child.stdout.on("data", (d) => out.push(d));
    child.on("error", reject);
    // Decode once: per-chunk decoding splits multi-byte characters at chunk boundaries.
    child.on("close", () => resolve({ ms: performance.now() - started, result: JSON.parse(Buffer.concat(out).toString("utf8")) }));
    child.stdin.end(JSON.stringify({ databasePath: dbPath, request }));
  });
}
const request = (queryVec, limit) => ({
  vectorTable: "memory_index_chunks_vec",
  providerModels: [MODEL],
  queryVec,
  limit,
  snippetMaxChars: 700,
  sourceFilter: { sql: " AND c.source IN (?)", params: ["memory"] },
});

// Real query vectors: embeddings of random chunks, so neighbourhoods look like real searches.
function queryVectors(count) {
  const db = open(true);
  const ids = db.prepare("SELECT id FROM memory_index_chunks_vec_rowids ORDER BY random() LIMIT ?").all(count).map((r) => r.id);
  const read = db.prepare("SELECT embedding FROM memory_index_chunks_vec WHERE id = ?");
  const rows = ids.map((id) => read.get(id));
  db.close();
  return rows.map((r) => Array.from(new Float32Array(r.embedding.buffer, r.embedding.byteOffset, 3072)));
}

async function abRound(vectors, limit, mode) {
  const times = { stock: [], patched: [] };
  let identical = 0;
  for (const [i, vec] of vectors.entries()) {
    const order = i % 2 ? ["patched", "stock"] : ["stock", "patched"];
    const out = {};
    for (const label of order) {
      const root = label === "stock" ? stock : candidate;
      if (mode === "cold") {
        const cache = dropCache();
        if (i < 2) log("cache", { limit, label, ...cache });
      } else {
        await runChild(root, request(vec, limit));
      }
      out[label] = await runChild(root, request(vec, limit));
      assert.equal(out[label].result.status, "ok", JSON.stringify(out[label].result).slice(0, 300));
    }
    assert.deepEqual(out.patched.result, out.stock.result, `rows differ (limit ${limit}, query ${i})`);
    identical += 1;
    times.stock.push(out.stock.ms);
    times.patched.push(out.patched.ms);
  }
  const stat = (xs) => ({ p50: Math.round(median(xs)), p90: Math.round(pct(xs, 0.9)), max: Math.round(Math.max(...xs)) });
  const summary = { limit, k: limit * 8, mode, queries: vectors.length, identical, stock: stat(times.stock), patched: stat(times.patched) };
  log("ab", summary);
  return summary;
}

async function slotScan(vectors, label) {
  const times = [];
  for (const vec of vectors) {
    await runChild(stock, request(vec, 12));
    times.push((await runChild(stock, request(vec, 12))).ms);
  }
  const out = { label, p50: Math.round(median(times)), p90: Math.round(pct(times, 0.9)) };
  log("slot-scan", out);
  return out;
}

const knn = fs.readFileSync(path.join(candidate, "dist/manager-search-knn-NiSMMJUM.js"), "utf8");
assert(knn.includes("v-memory-search-knn-late-join-20261201"), "patched KNN module is not in the candidate runtime");
copyFromSource();
const results = { vShaped: rebuildVecTable({ emptyFraction: EMPTY_FRACTION }) };
const vectors = queryVectors(QUERIES);
recordKeepPages();
warmVectorPages();
results.ab = [];
for (const mode of ["hot", "cold"]) for (const limit of LIMITS) results.ab.push(await abRound(vectors, limit, mode));
results.slotScan = { vShaped: await slotScan(vectors, "v-shaped") };
results.compact = rebuildVecTable({ emptyFraction: 0 });
warmVectorPages();
results.slotScan.compact = await slotScan(vectors, "compact");
log("done", results);
for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${dbPath}${suffix}`, { force: true });
fs.rmSync(keepPagesPath, { force: true });
