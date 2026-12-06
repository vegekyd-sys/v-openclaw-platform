// What does the paged Control UI ask of the Gateway on a V-sized board, and does it load every open card?
//
// workboard-cards-list-bounded-v1 (lab/release-files/workboard-cards-list-bounded) refuses a whole-board
// workboard.cards.list of more than 500 cards; the Control UI's board page, widgets and card chip sent `{}`.
// workboard-ui-paged (openclaw-versa versa/port-workboard-ui-paged-20261206) pages instead: the board page
// and the widgets list with limit 200 in the Gateway's order (statuses in board order, done last) until the
// first done card, load more of the done column on request, read parent cards they lack by cardIds, and the
// chip reads its card by id.
//
// This candidate runs the UI's own listing code (lab/candidate/workboard-ui-paged-listing.bundle.mjs, bundled
// from ui/src/lib/workboard/card-listing.ts) against the real Gateway handler: registerWorkboardGatewayMethods
// from the bounded runtime-api, on V's workboard.sqlite (read-only `.dump` of 2026-11-24, FIXTURE on the VLab
// host). Each response is JSON.stringify()ed as the ws layer does and parsed back as the browser does.
// Reported per scenario: requests, cards read, the longest request and the sum of all requests (handler +
// serialization, both on the Gateway's main thread), and the characters sent. For a live refresh it also
// reports the gap the UI keeps before the next change-driven refresh (workboardRefreshInterval) and so the
// share of the Gateway's main thread one open board page can take while the board keeps changing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const stateDir = process.env.OPENCLAW_STATE_DIR;
assert(runtime && stateDir, "candidate runtime environment is required");
const DIST = path.join(runtime, "openclaw", "dist");
const FIXTURE = process.env.FIXTURE ?? "/var/tmp/wblist/workboard.sql.zst";
const WORK = path.join(path.dirname(stateDir), "wbui-work");
const GOLDEN = path.join(WORK, "golden.sqlite");
const DB = path.join(stateDir, "plugins", "workboard", "workboard.sqlite");
const role = process.argv[2] ?? "parent";
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
const sha = (b) => createHash("sha256").update(b).digest("hex");
for (const [name, dir] of [["TMPDIR", "wbui-tmp"], ["XDG_CACHE_HOME", "wbui-cache"]]) {
  const target = path.join(path.dirname(stateDir), dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}

const RUNTIME_API = "runtime-api-1CCazqtv.js";
const STORE = "sqlite-store-CH-caj1l.js";
const BYTES = {
  [RUNTIME_API]: { file: "lab/release-files/workboard-cards-list-bounded/runtime-api-1CCazqtv.js" },
  [STORE]: { file: "lab/release-files/workboard-list-page/sqlite-store-CH-caj1l.js", sha: "b698bea4752f603c92a6c8ef06fa66e34f15ac34494669ab9ced34d34378f02d" },
};

if (role === "parent") parent();
else await child();

function parent() {
  const original = Object.fromEntries(Object.keys(BYTES).map((name) => [name, fs.readFileSync(path.join(DIST, name))]));
  const bytes = Object.fromEntries(Object.entries(BYTES).map(([name, { file, sha: want }]) => {
    const b = fs.readFileSync(file);
    if (want) assert.equal(sha(b), want, name);
    return [name, b];
  }));
  log("arm", Object.fromEntries(Object.entries(bytes).map(([n, b]) => [n, sha(b).slice(0, 12)])));
  const setDist = (files) => { for (const [name, b] of Object.entries(files)) fs.writeFileSync(path.join(DIST, name), b); };
  process.on("exit", () => setDist(original));
  setDist(bytes);

  fs.mkdirSync(WORK, { recursive: true });
  if (!fs.existsSync(GOLDEN)) {
    const t0 = performance.now();
    const r = spawnSync("sh", ["-c", `zstd -dc "${FIXTURE}" | sqlite3 "${GOLDEN}"`], { encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(r.status, 0, r.stderr);
    log("golden.restoreMs", Math.round(performance.now() - t0));
  }
  fs.mkdirSync(path.dirname(DB), { recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${DB}${suffix}`, { force: true });
  fs.copyFileSync(GOLDEN, DB);
  const r = spawnSync(process.execPath, [`--max-old-space-size=${process.env.HEAP_MB ?? 6144}`, "--expose-gc", process.argv[1], "child"], {
    encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env }, timeout: 40 * 60 * 1000, killSignal: "SIGKILL",
  });
  fs.rmSync(path.dirname(DB), { recursive: true, force: true });
  fs.rmSync(WORK, { recursive: true, force: true });
  if (r.status !== 0) { log("child.fail", { status: r.status, signal: r.signal, stderr: r.stderr.slice(-4000) }); process.exit(1); }
  const result = JSON.parse(r.stdout.trim().split("\n").at(-1));
  log("summary", result);
  assert.deepEqual(result.problems, [], "the paged UI missed cards or exceeded its budget");
}

async function child() {
  const ui = await import(pathToFileURL(path.resolve("lab/candidate/workboard-ui-paged-listing.bundle.mjs")).href);
  const mod = await import(pathToFileURL(path.join(DIST, RUNTIME_API)).href);
  const methods = new Map();
  mod.t({ api: { registerGatewayMethod: (m, handler) => methods.set(m, handler), runtime: {}, logger: { info() {}, warn() {}, error() {}, debug() {} } } });
  const handler = methods.get("workboard.cards.list");
  assert(handler, "workboard.cards.list not registered");

  // The browser's view of the Gateway: one request, one frame, parsed on arrival.
  const meter = () => ({ requests: 0, cards: 0, chars: 0, maxMs: 0, totalMs: 0, errors: [] });
  let m = meter();
  const client = {
    async request(method, params) {
      assert.equal(method, "workboard.cards.list");
      let reply;
      const t0 = performance.now();
      await handler({ params, respond: (ok, payload, error) => { reply = { ok, payload, error }; }, client: undefined, context: {} });
      const text = JSON.stringify(reply.payload ?? null);
      const ms = performance.now() - t0;
      m.requests += 1;
      m.maxMs = Math.max(m.maxMs, ms);
      m.totalMs += ms;
      m.chars += text.length;
      if (!reply.ok) {
        m.errors.push(reply.error?.message?.slice(0, 160));
        throw new Error(reply.error?.message ?? "workboard.cards.list failed");
      }
      const payload = JSON.parse(text);
      m.cards += payload.cards?.length ?? 0;
      return payload;
    },
  };
  const scenario = async (name, fn) => {
    if (global.gc) global.gc();
    m = meter();
    const t0 = performance.now();
    let detail;
    let error = null;
    try { detail = await fn(); } catch (e) { error = String(e?.message ?? e).slice(0, 200); }
    const wallMs = performance.now() - t0;
    const out = { ...m, maxMs: Math.round(m.maxMs), totalMs: Math.round(m.totalMs), wallMs: Math.round(wallMs), error, ...detail };
    results[name] = out;
    return out;
  };
  const results = {};
  const problems = [];

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(DB, { readOnly: true });
  const openIds = (boardId) => db.prepare(`SELECT id FROM workboard_cards WHERE status <> 'done'${boardId ? " AND board_id = ?" : ""}`).all(...(boardId ? [boardId] : [])).map((r) => r.id);
  const boardCounts = db.prepare("SELECT board_id AS b, count(*) AS n, sum(status <> 'done') AS open FROM workboard_cards GROUP BY 1 ORDER BY 2 DESC").all();
  const running = db.prepare("SELECT id FROM workboard_cards WHERE board_id = 'nightshift' AND status = 'running' LIMIT 20").all().map((r) => r.id);
  const histogram = (cards) => Object.fromEntries(Object.entries(cards.reduce((acc, c) => ({ ...acc, [c.status]: (acc[c.status] ?? 0) + 1 }), {})));

  // The old Control UI request, for contrast: the bounded Gateway refuses it without reading a card.
  await scenario("oldUi{}", async () => {
    try { await client.request("workboard.cards.list", {}); } catch {}
    return {};
  });

  for (const boardId of ["nightshift", null]) {
    const label = boardId ?? "allBoards";
    let listing;
    await scenario(`page.${label}.load`, async () => {
      listing = await ui.listWorkboardCards(client, { boardId });
      const loaded = new Set(listing.cards.map((c) => c.id));
      const missingOpen = openIds(boardId).filter((id) => !loaded.has(id));
      if (missingOpen.length > 0) problems.push(`${label}: ${missingOpen.length} open cards not loaded`);
      return { loaded: listing.cards.length, total: listing.total, nextCursor: listing.nextCursor, statuses: histogram(listing.cards), missingOpen: missingOpen.length };
    });
    await scenario(`page.${label}.parents`, async () => {
      const missing = ui.missingParentCardIds(listing.cards, new Set());
      const parents = await ui.getWorkboardCardsById(client, missing);
      return { missingParents: missing.length, read: parents.length };
    });
    await scenario(`page.${label}.loadMore x3`, async () => {
      for (let i = 0; i < 3 && listing.nextCursor; i += 1) listing = await ui.listMoreWorkboardCards(client, listing);
      return { loaded: listing.cards.length, nextCursor: listing.nextCursor };
    });
    await scenario(`page.${label}.refresh`, async () => {
      const again = await ui.listWorkboardCards(client, { boardId }, { minCards: listing.cards.length });
      if (again.cards.length < listing.cards.length) problems.push(`${label}: refresh dropped loaded cards`);
      // The browser sees the listing's duration; here the Gateway's own time is the whole of it.
      const intervalMs = ui.workboardRefreshInterval(again, 10_000);
      return { loaded: again.cards.length, refreshMs: again.durationMs, intervalMs, gatewayShare: Number((m.totalMs / (intervalMs + again.durationMs)).toFixed(3)) };
    });
  }

  await scenario("chip.byId", async () => {
    const cards = await ui.getWorkboardCardsById(client, running);
    if (cards.length !== running.length) problems.push(`chip: read ${cards.length} of ${running.length} cards by id`);
    return { ids: running.length, read: cards.length };
  });
  await scenario("chip.unknownSessions", async () => {
    const payload = await client.request("workboard.cards.list", { includeArchived: false, limit: 200 });
    return { read: payload.cards.length, total: payload.page?.total ?? null };
  });

  db.close();
  for (const [name, r] of Object.entries(results)) {
    if (r.gatewayShare > 0.1) problems.push(`${name}: a busy board would keep the Gateway ${Math.round(r.gatewayShare * 100)} % busy`);
    if (name !== "oldUi{}" && r.error) problems.push(`${name}: ${r.error}`);
    if (r.maxMs > 2000) problems.push(`${name}: one request took ${r.maxMs} ms`);
  }
  console.log(JSON.stringify({ boards: boardCounts.slice(0, 6), results, problems }));
}
