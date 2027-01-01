import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, statSync, statfsSync, mkdtempSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const { VLAB_CANDIDATE_RUNTIME: runtime, VLAB_CANDIDATE_DATA: data } = process.env;
assert(runtime && data && data !== process.env.VLAB_SHARED_STATE_DIR);
const dir = mkdtempSync(join(data, "sweep-"));
const file = join(dir, "private.sqlite");
const mod = join(runtime, "openclaw/dist/sqlite-store-CH-caj1l.js");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const before = "b698bea4752f603c92a6c8ef06fa66e34f15ac34494669ab9ced34d34378f02d";
const original = readFileSync("lab/release-files/workboard-list-page/sqlite-store-CH-caj1l.js");
assert.equal(hash(original), before);
const path = join(runtime, "openclaw/dist/baseline-sweep-io.js");
writeFileSync(path, original, { flag: "wx" });
const { t: open } = await import(path);
const n = 62186;
const notes = "x".repeat(Number(process.env.SWEEP_NOTES ?? 5500));
const capacity = statfsSync(dir);
const estimate = (notes.length + 5800) * n * 1.05;
assert(
  capacity.bavail * capacity.bsize > estimate + 1.25 * 1024 ** 3,
  "Insufficient space for fixture and reserve, available bytes " + capacity.bavail * capacity.bsize,
);
const service = process.env.SWEEP_SERVICE === "1";
open({ dbPath: file }).close();
const db = new DatabaseSync(file);
db.exec("PRAGMA synchronous=NORMAL; BEGIN");
const put = db.prepare(`INSERT INTO workboard_cards
 (id,board_id,title,notes,status,priority,position,created_at,updated_at,agent_id,session_key,run_id,automation_json,archived_at,execution_id,execution_session_key,execution_mode,execution_status,execution_started_at,execution_updated_at)
 VALUES(?, 'default','test',?,'done','normal',1,?,?,'test',?,?,?,?,?,?,'autonomous','review',1,1)`);
const scattered = process.env.SWEEP_LAYOUT === "scattered";
for (let j = 0; j < n; j++) {
  if (j && j % 512 === 0) db.exec("COMMIT; BEGIN");
  const i = scattered ? (j * 31337) % n : j;
  const id = hash("fixture:" + i).slice(0, 32);
  const launch =
    !service && i === n - 2
      ? { phase: "prepared", preparedAt: 1 }
      : {
          phase: "accepted",
          acceptedAt: 1,
          acceptedSessionKey: "agent:test:subagent:workboard-" + id,
          acceptedRunId: id,
        };
  // Required by normalizeLaunchState when a card is re-serialized.
  launch.requestedSessionKey = "agent:test:subagent:workboard-" + id;
  launch.provisionalRunId = id;
  launch.preparedAt = 1;
  if (process.env.SWEEP_RECOVERY === "1" && i < 20000) {
    launch.acceptedSessionKey = "agent:test:subagent:workboard-old-" + id;
  }
  const workspace =
    i % 3307 === 0
      ? {
          kind: "worktree",
          path: "/tmp/test-wt",
          sourcePath: "/tmp/test-repo",
          branch: "test",
          sourceBranch: "main",
        }
      : undefined;
  put.run(
    id,
    notes,
    i,
    i,
    "agent:test:subagent:workboard-" + id,
    id,
    JSON.stringify({ boardId: "default", launch, workspace, pad: "y".repeat(1000 + (i % 2200)) }),
    i % 4 === 0 ? 1 : null,
    id,
    "agent:test:subagent:workboard-" + id,
  );
}
db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
db.close();
console.log(
  JSON.stringify({
    n,
    scattered,
    bytes: statSync(file).size,
    baseline: hash(original),
    candidate: hash(readFileSync(mod)),
  }),
);
const results = new Map();
function cold() {
  return Number(
    execFileSync(
      "python3",
      [
        "-B",
        "-c",
        `
import os,sys,ctypes,mmap
with open(sys.argv[1],'rb') as f:
 os.fsync(f.fileno())
 os.posix_fadvise(f.fileno(),0,0,os.POSIX_FADV_DONTNEED)
 m=mmap.mmap(f.fileno(),0,access=mmap.ACCESS_COPY)
 p=ctypes.addressof(ctypes.c_char.from_buffer(m))
 v=(ctypes.c_ubyte*((len(m)+4095)//4096))()
 assert ctypes.CDLL(None).mincore(ctypes.c_void_p(p),ctypes.c_size_t(len(m)),v)==0
 print(round(sum(x&1 for x in v)/len(v),5))
`,
        file,
      ],
      { encoding: "utf8" },
    ),
  );
}
async function bench(fn, kind, method, chill) {
  const resident = chill ? cold() : null;
  const handle = fn({ dbPath: file });
  let max = 0,
    hits = 0,
    prev = performance.now();
  const tick = () => {
    const t = performance.now();
    max = Math.max(max, t - prev);
    prev = t;
    hits++;
  };
  const interval = setInterval(tick, 10);
  const start = performance.now();
  let rows;
  try {
    rows = await handle.cards[method]();
    tick();
  } finally {
    clearInterval(interval);
    handle.close();
  }
  const wall = Math.round(prev - start);
  if (kind === "worker") assert(max < 1000);
  const digest = createHash("sha256");
  for (const row of rows) digest.update(JSON.stringify(row));
  const key = digest.digest("hex");
  if (!results.has(method)) results.set(method, key);
  assert.equal(key, results.get(method));
  assert.equal(rows.length, method === "listLifecycleStates" ? n - Math.ceil(n / 4) : n);
  console.log(
    JSON.stringify({
      kind,
      method,
      cache: chill ? "private-drop" : "warm",
      resident,
      rows: rows.length,
      wall,
      maxGap: Math.round(max),
      ticks: hits - 1,
      match: true,
    }),
  );
  await delay(150);
}
assert.notEqual(hash(readFileSync(mod)), before);
const { t: patched } = await import(mod);
if (service) {
  const { runService } = await import("./service.mjs");
  await runService({ file, open, patched, cold, hash, runtime });
} else {
  for (const method of ["listLifecycleSweepLinks", "listLifecycleStates"]) {
    await bench(open, "base", method, true);
    await bench(open, "base", method, false);
    await bench(patched, "worker", method, true);
    await bench(patched, "worker", method, false);
  }
}
