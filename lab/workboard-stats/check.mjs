import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const root = process.env.OPENCLAW_STATE_DIR;
const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
assert(root && runtime && root === process.env.HOME && !process.env.VLAB_SHARED_STATE_DIR);
assert.deepEqual(JSON.parse(readFileSync(process.env.OPENCLAW_CONFIG_PATH)), {});
const dist = join(runtime, "openclaw/dist");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const plan = JSON.parse(readFileSync("lab/workboard-stats/release.json"));
const modules = [];
for (const { target, before, after } of plan.files) {
  const file = target.split("/").at(-1);
  const path = join(runtime, target);
  assert.equal(hash(readFileSync(path)), after);
  const base = readFileSync(
    "lab/release-files/" +
      (file.startsWith("runtime-") ? "gateway-freeze-20261215" : "workboard-sweep-io") +
      "/" +
      file,
  );
  assert.equal(hash(base), before);
  if (file.endsWith(".js")) {
    const old = join(dist, "before-" + file);
    writeFileSync(old, base, { flag: "wx" });
    modules.push([old, path]);
  }
}
const [api, sqlite] = modules;
const { r: OldStore } = await import(api[0]);
const { r: Store } = await import(api[1]);
const { t: openOld } = await import(sqlite[0]);
const { t: open, n: dbPath } = await import(sqlite[1]);
const file = dbPath();
assert.equal(file, join(root, "plugins/workboard/workboard.sqlite"));
const capacity = statfsSync(root);
assert(capacity.bsize * capacity.bavail > 2 * 1024 ** 3);
const plugin = join(dist, "extensions/workboard/index.js");
assert.equal(
  hash(readFileSync(plugin)),
  "68664f86622a1f8de5fb6b2c93e0cc0e7d8baec82808dbe9d33fb961d5342d28",
);
const noop = () => {};
let factory, rpc;
(await import(plugin)).default.register({
  runtime: { gateway: {}, sandbox: {}, worktrees: {} },
  session: { controls: { registerControlUiDescriptor: noop } },
  registerCommand: noop,
  registerService: noop,
  registerCli: noop,
  on: noop,
  registerTool(fn) {
    factory = fn;
  },
  registerGatewayMethod(name, handler, opts) {
    if (name === "workboard.cards.stats") {
      assert.equal(opts.scope, "operator.read");
      rpc = handler;
    }
  },
});
const tool = (context) => factory(context).find((t) => t.name === "workboard_stats");
await assert.rejects(tool({ sandboxed: true }).execute("test", {}), /no allowed roots/);
const db = new DatabaseSync(file);
const orig = openOld({ dbPath: file }),
  next = open({ dbPath: file });
const before = new OldStore(orig.cards),
  after = new Store(next.cards);
const now = 20000;
const statuses = [
  "triage",
  "backlog",
  "todo",
  "scheduled",
  "ready",
  "running",
  "review",
  "blocked",
  "done",
];
const add = db.prepare(`INSERT INTO workboard_cards
 (id, board_id, title, notes, status, priority, position, created_at, updated_at, agent_id, automation_json, archived_at)
 VALUES (?, ?, 'synthetic', ?, ?, 'normal', ?, 1, ?, ?, ?, ?)`);
const event = db.prepare(
  "INSERT INTO workboard_card_events (id, card_id, ordinal, kind, at) VALUES (?, ?, ?, 'created', 1)",
);
function insert(i, board, notes) {
  const id = "c" + i;
  add.run(
    id,
    board,
    notes,
    statuses[i % 9],
    i,
    i === 4 ? 0 : i + 1,
    [null, "", "constructor", "__proto__", "a", "b", "a"][i % 7],
    board === "default" ? null : JSON.stringify({ boardId: board }),
    [null, 0, 2, -1, 0][i % 5],
  );
  for (let k = 0; k < 4; k++) event.run(id + "-" + k, id, k);
}
const small = 90;
db.exec("BEGIN");
for (let i = 0; i < small; i++) insert(i, ["default", "tiny", "all", "ops"][i % 4], "fixture");
db.exec("COMMIT");
const cases = [
  {},
  ...[" ", "all", "default", "tiny", " OPS ", "missing"].map((boardId) => ({ boardId })),
  { cardIds: [] },
  { boardId: "tiny", cardIds: [" c1 ", "c1", "c2"] },
];
for (const input of cases)
  assert.deepEqual(await after.stats(input, now), await before.stats(input, now));
await assert.rejects(after.stats({ boardId: "bad board" }), /board id/);
const smallResult = await before.stats({ boardId: "tiny" }, now);
const n = 8000,
  notes = "x".repeat(16384);
db.exec("BEGIN");
for (let i = small; i < n + small; i++) insert(i, "large", notes);
db.exec("COMMIT");
let entries = 0;
const realEntries = next.cards.entries.bind(next.cards);
next.cards.entries = async () => {
  entries++;
  return realEntries();
};
async function timed(name, fn) {
  global.gc();
  let last = performance.now(),
    max = 0,
    ticks = 0;
  function tick() {
    const t = performance.now();
    max = Math.max(max, t - last);
    last = t;
    ticks++;
  }
  const timer = setInterval(tick, 5);
  const start = performance.now();
  const value = await fn();
  const ms = performance.now() - start;
  const during = ticks;
  await delay(12);
  clearInterval(timer);
  const report = {
    name,
    ms: Math.round(ms),
    maxGapMs: Math.round(max),
    during,
    total: value.total,
  };
  console.log(JSON.stringify(report));
  return { value, report };
}
const tiny = { boardId: "tiny" };
const oldTiny = await timed("old-tiny", () => before.stats(tiny, now));
const newTiny = await timed("new-tiny", () => after.stats(tiny, now));
assert.deepEqual(oldTiny.value, smallResult);
assert.deepEqual(newTiny.value, oldTiny.value);
const oldAll = await timed("old-all", () => before.stats({}, now));
const newAll = await timed("new-all", () => after.stats({}, now));
assert.deepEqual(newAll.value, oldAll.value);
assert.equal(newAll.value.total, small + n);
assert.equal(entries, 0);
for (const [a, b] of [
  [oldTiny, newTiny],
  [oldAll, newAll],
]) {
  assert.equal(a.report.during, 0);
  assert(b.report.during > 0 && b.report.maxGapMs < a.report.maxGapMs);
}
const entry = tool({});
const result = await timed(
  "registered-tool",
  async () => (await entry.execute("test", {})).details,
);
assert.equal(result.value.total, n + small);
let answer;
await rpc({
  params: tiny,
  respond(ok, payload) {
    assert(ok);
    answer = payload;
  },
});
assert.equal(answer.total, smallResult.total);
assert.deepEqual(answer.byStatus, smallResult.byStatus);
assert.equal((await next.cards.listLifecycleSweepLinks()).length, small + n);
db.exec("ALTER TABLE workboard_card_events RENAME TO unavailable_events");
await assert.rejects(before.stats(tiny, now), /workboard_card_events/);
assert.deepEqual(await after.stats(tiny, now), smallResult);
db.exec("ALTER TABLE workboard_cards RENAME TO unavailable_cards");
await assert.rejects(after.stats({}, now), /workboard_cards/);
assert.equal(entries, 0);
db.close();
orig.close();
next.close();
console.log(
  JSON.stringify({
    passed: true,
    smallCases: cases.length,
    largeCards: n,
    notesBytes: n * notes.length,
    events: 4 * (n + small),
    entries,
    tool: true,
    readScope: true,
    restrictedDenied: true,
    sweep: true,
  }),
);
