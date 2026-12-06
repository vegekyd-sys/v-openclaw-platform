// Does workboard-cards-list-bounded-v1 stop workboard.cards.list from building a whole-board response on the
// Gateway's main thread, and answer everything else exactly as V's bytes do?
//
// V 2026-12-06 17:59:47 CST: a Codex night-shift turn called
// `openclaw gateway call workboard.cards.list --params '{"boardId":"nightshift","status":"running"}'`;
// the main thread stopped for 49 s and the response failed with RangeError: Invalid string length.
//
// Data (outside the repository, FIXTURE on the VLab host): V's workboard.sqlite, read-only `.dump` streamed
// from V on 2026-11-24 (29,105 cards, 440k events). Restored once to a golden copy; every child process works
// on a fresh copy at the plugin's path under the private state directory.
//
// Arms: A = V's bytes (runtime-api 5a7bec4f, sqlite-store b698bea4), B = lab/release-files/
// workboard-cards-list-bounded. Each child is a fresh process that registers the real Gateway methods
// (registerWorkboardGatewayMethods from the arm's runtime-api) and calls the workboard.cards.list handler the
// way the Gateway does, then JSON.stringify()s the response as the Gateway's ws layer does.
//   timing:  the incident request, the Control UI's {} and a Night Shift 200-id chunk: wall time, heap growth,
//            longest event-loop delay, response characters or error.
//   answers: requests both arms must answer identically (small boards, cardIds chunks, single cards); arm B
//            additionally checks status/agentId filters and paging against the unbounded read of the same
//            process (OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED=0).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const stateDir = process.env.OPENCLAW_STATE_DIR;
assert(runtime && stateDir, "candidate runtime environment is required");
const DIST = path.join(runtime, "openclaw", "dist");
const FIXTURE = process.env.FIXTURE ?? "/var/tmp/wblist/workboard.sql.zst";
const WORK = path.join(path.dirname(stateDir), "wbc-work");
const GOLDEN = path.join(WORK, "golden.sqlite");
const DB = path.join(stateDir, "plugins", "workboard", "workboard.sqlite");
const role = process.argv[2] ?? "parent";
const progressFile = path.join(path.dirname(stateDir), "wbc-progress.log");
const log = (key, value) => {
  const line = `[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`;
  console.log(line);
  try { fs.appendFileSync(progressFile, `${line}\n`); } catch {}
};
const sha = (b) => createHash("sha256").update(b).digest("hex");
for (const [name, dir] of [["TMPDIR", "wbc-tmp"], ["XDG_CACHE_HOME", "wbc-cache"]]) {
  const target = path.join(path.dirname(stateDir), dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}

const RUNTIME_API = "runtime-api-1CCazqtv.js";
const STORE = "sqlite-store-CH-caj1l.js";
const V_BYTES = {
  [RUNTIME_API]: { file: "lab/release-files/workboard-list-page/runtime-api-1CCazqtv.js", sha: "5a7bec4f9cd3b3e258cf4b1dc1845ba03e859cb1deae13119cf64b2f335a7663" },
  [STORE]: { file: "lab/release-files/workboard-list-page/sqlite-store-CH-caj1l.js", sha: "b698bea4752f603c92a6c8ef06fa66e34f15ac34494669ab9ced34d34378f02d" },
};

if (role === "parent") parent();
else await child(JSON.parse(process.argv[3]));

function parent() {
  const runtimeBytes = Object.fromEntries([RUNTIME_API, STORE].map((name) => [name, fs.readFileSync(path.join(DIST, name))]));
  log("runtime.isV", Object.fromEntries(Object.entries(runtimeBytes).map(([name, b]) => [name, sha(b) === V_BYTES[name].sha])));
  const vBytes = Object.fromEntries(Object.entries(V_BYTES).map(([name, { file, sha: want }]) => {
    const bytes = fs.readFileSync(file);
    assert.equal(sha(bytes), want, name);
    return [name, bytes];
  }));
  const arms = {
    A: vBytes,
    B: { ...vBytes, [RUNTIME_API]: fs.readFileSync("lab/release-files/workboard-cards-list-bounded/runtime-api-1CCazqtv.js") },
  };
  log("arms", Object.fromEntries(Object.entries(arms).map(([arm, files]) => [arm, Object.fromEntries(Object.entries(files).map(([n, b]) => [n, sha(b).slice(0, 12)]))])));
  const setDist = (bytes) => { for (const [name, b] of Object.entries(bytes)) fs.writeFileSync(path.join(DIST, name), b); };
  process.on("exit", () => setDist(runtimeBytes));
  assert(fs.existsSync(path.join(DIST, "workboard-lookup-cache.mjs")), "runtime lacks workboard-lookup-cache.mjs");

  fs.mkdirSync(WORK, { recursive: true });
  if (!fs.existsSync(GOLDEN)) {
    const t0 = performance.now();
    const r = spawnSync("sh", ["-c", `zstd -dc "${FIXTURE}" | sqlite3 "${GOLDEN}"`], { encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, r.stderr);
    log("golden.restoreMs", Math.round(performance.now() - t0));
  }
  const counts = spawnSync("sqlite3", [GOLDEN, "select count(*), sum(board_id='nightshift'), sum(length(notes)) from workboard_cards; select count(*) from workboard_card_events;"], { encoding: "utf8" }).stdout.trim();
  log("golden.counts", counts);

  const run = (arm, mode) => {
    setDist(arms[arm]);
    fs.mkdirSync(path.dirname(DB), { recursive: true });
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${DB}${suffix}`, { force: true });
    fs.copyFileSync(GOLDEN, DB);
    log("child.start", { arm, mode });
    const r = spawnSync(process.execPath, [`--max-old-space-size=${process.env.HEAP_MB ?? 6144}`, process.argv[1], "child", JSON.stringify({ arm, mode })], {
      encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env },
      timeout: Number(process.env.CHILD_TIMEOUT_MS ?? 40 * 60 * 1000), killSignal: "SIGKILL",
    });
    if (r.status !== 0) { log("child.fail", { arm, mode, status: r.status, signal: r.signal, stderr: r.stderr.slice(-4000) }); process.exit(1); }
    const result = JSON.parse(r.stdout.trim().split("\n").at(-1));
    log(`child.${arm}.${mode}`, result);
    return result;
  };

  const timing = [];
  for (const arm of (process.env.ARMS ?? "A,B,A,B").split(",")) timing.push({ arm, ...run(arm, "timing") });
  const answersA = run("A", "answers");
  const answersB = run("B", "answers");
  const filtersB = run("B", "filters");
  log("summary", {
    timing,
    sharedRequests: answersB.count,
    sharedHashA: answersA.hash,
    sharedHashB: answersB.hash,
    armsAgree: answersA.hash === answersB.hash,
    filterMismatches: filtersB.mismatches,
    filterChecks: filtersB.checks,
  });
  fs.rmSync(path.dirname(DB), { recursive: true, force: true });
  assert.equal(answersA.hash, answersB.hash, "A and B answer the shared requests differently");
  assert.equal(filtersB.mismatches.length, 0, "B's filters or pages differ from the unbounded read");
}

async function child({ arm, mode }) {
  const mod = await import(pathToFileURL(path.join(DIST, RUNTIME_API)).href);
  const methods = new Map();
  const api = {
    registerGatewayMethod: (method, handler, opts) => methods.set(method, { handler, opts }),
    runtime: {},
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  };
  mod.t({ api });
  const handler = methods.get("workboard.cards.list")?.handler;
  assert(handler, "workboard.cards.list not registered");
  // The Gateway awaits the handler, then the ws layer serializes the frame on the same thread.
  const call = async (params) => {
    let reply;
    await handler({ params, respond: (ok, payload, error) => { reply = { ok, payload, error }; }, client: undefined, context: {} });
    let text;
    let serializeError;
    try { text = JSON.stringify(reply.payload ?? null); } catch (error) { serializeError = String(error); }
    return { ...reply, text, serializeError };
  };
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(DB, { readOnly: true });
  const active = db.prepare("SELECT id FROM workboard_cards WHERE board_id = 'nightshift' AND (archived_at IS NULL OR archived_at = 0) AND status <> 'done' ORDER BY created_at, id LIMIT 200").all().map((r) => r.id);
  const recent = db.prepare("SELECT id FROM workboard_cards WHERE board_id = 'nightshift' ORDER BY updated_at DESC LIMIT 600").all().map((r) => r.id);
  const smallBoards = db.prepare("SELECT board_id AS b FROM workboard_cards GROUP BY 1 HAVING count(*) <= 500 ORDER BY 1").all().map((r) => r.b);
  db.close();

  if (mode === "timing") {
    const out = {};
    for (const [name, params] of [
      ["incident", { boardId: "nightshift", status: "running" }],
      ["controlUi", {}],
      ["nightshiftChunk200", { boardId: "nightshift", cardIds: active }],
    ]) {
      const h = monitorEventLoopDelay({ resolution: 5 });
      h.enable();
      const heap0 = process.memoryUsage().heapUsed;
      const t0 = performance.now();
      const r = await call(params);
      const ms = performance.now() - t0;
      await new Promise((resolve) => setImmediate(resolve));
      h.disable();
      out[name] = {
        ms: Math.round(ms),
        loopMaxMs: Math.round(h.max / 1e6),
        heapMB: Math.round((process.memoryUsage().heapUsed - heap0) / 2 ** 20),
        ok: r.ok,
        cards: r.payload?.cards?.length ?? null,
        chars: r.text?.length ?? null,
        error: r.error?.message?.slice(0, 200) ?? r.serializeError ?? null,
      };
      if (global.gc) global.gc();
    }
    console.log(JSON.stringify(out));
    return;
  }

  if (mode === "answers") {
    const requests = [
      ...smallBoards.map((boardId) => ({ boardId })),
      { boardId: "missing-board" },
      { boardId: "nightshift", cardIds: active },
      { cardIds: active.slice(0, 50) },
      ...recent.slice(0, 600).reduce((chunks, id, i) => (i % 200 === 0 ? chunks.push([id]) : chunks.at(-1).push(id), chunks), []).map((cardIds) => ({ boardId: "nightshift", cardIds })),
      ...recent.slice(0, 20).map((id) => ({ cardIds: [id] })),
      { cardIds: ["no-such-card"] },
      { boardId: "nightshift", cardIds: [] },
    ];
    const answers = [];
    for (const params of requests) {
      const r = await call(params);
      assert.equal(r.ok, true, JSON.stringify(params).slice(0, 200));
      answers.push(r.text);
    }
    console.log(JSON.stringify({ count: requests.length, hash: sha(JSON.stringify(answers)) }));
    return;
  }

  // filters: B's narrowed and paged answers against the unbounded read in this process
  process.env.OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED = "0";
  const full = (await call({ boardId: "nightshift" })).payload.cards;
  const fullAll = (await call({})).payload.cards;
  delete process.env.OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED;
  const mismatches = [];
  let checks = 0;
  const ids = (cards) => cards.map((c) => c.id);
  const check = (label, got, want) => {
    checks += 1;
    if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push({ label, got: got.length, want: want.length });
  };
  const statusCounts = {};
  for (const c of full) statusCounts[c.status] = (statusCounts[c.status] ?? 0) + 1;
  for (const status of ["triage", "backlog", "todo", "scheduled", "ready", "running", "review", "blocked", "done"]) {
    for (const includeArchived of [undefined, false]) {
      const want = full.filter((c) => c.status === status && (includeArchived !== false || !c.metadata?.archivedAt));
      const r = await call({ boardId: "nightshift", status, ...(includeArchived === undefined ? {} : { includeArchived }) });
      if (want.length > 500) {
        checks += 1;
        if (r.ok || !/more than the 500/u.test(r.error?.message ?? "")) mismatches.push({ label: `status ${status} should refuse`, ok: r.ok });
      } else {
        check(`status ${status} archived ${includeArchived}`, r.ok ? r.payload.cards : [], want);
      }
    }
  }
  for (const agentId of ["makaron", "nobody"]) {
    const r = await call({ boardId: "nightshift", status: "ready", agentId });
    check(`agent ${agentId}`, r.ok ? r.payload.cards : [], full.filter((c) => c.status === "ready" && c.agentId === agentId));
  }
  // page the whole board (29k cards) 500 at a time and the first pages of the all-boards listing
  const paged = [];
  let cursor;
  let pages = 0;
  let pageMaxMs = 0;
  do {
    const t0 = performance.now();
    const r = await call({ boardId: "nightshift", limit: 500, ...(cursor ? { cursor } : {}) });
    pageMaxMs = Math.max(pageMaxMs, performance.now() - t0);
    assert.equal(r.ok, true, r.error?.message);
    paged.push(...ids(r.payload.cards));
    cursor = r.payload.page.nextCursor;
    pages += 1;
  } while (cursor);
  check("paged nightshift ids", paged, ids(full));
  const firstAll = await call({ limit: 200 });
  check("first page of all boards", ids(firstAll.payload.cards), ids(fullAll.slice(0, 200)));
  const refused = await call({ boardId: "nightshift" });
  checks += 1;
  if (refused.ok) mismatches.push({ label: "whole board should refuse" });
  console.log(JSON.stringify({ checks, mismatches, statusCounts, pages, pageMaxMs: Math.round(pageMaxMs), refusal: refused.error?.message }));
}
