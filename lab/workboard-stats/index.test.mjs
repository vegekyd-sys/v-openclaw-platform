import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const { files } = JSON.parse(read("release.json"));
const sql = read("../../" + files[1].source);
const method = sql.slice(
  sql.indexOf("    statsQueue ="),
  sql.indexOf("\tasync listBoardAggregates()"),
);
test("DB91 candidate pins the three inputs, output hashes and source mappings", () => {
  const plan = JSON.parse(read("candidate.json"));
  assert.deepEqual(plan.databases, []);
  assert.deepEqual(plan.files, files);
  assert.equal(files.length, 3);
  const entries = JSON.parse(read("../../release/source-map.json")).entries;
  for (const { source, target, before, after } of files) {
    const name = target.split("/").at(-1);
    assert.equal(source, "lab/release-files/workboard-stats/" + name);
    assert.equal(sha(read("../../" + source)), after);
    const base = name.startsWith("runtime-") ? "gateway-freeze-20261215" : "workboard-sweep-io";
    assert.equal(sha(read("../release-files/" + base + "/" + name)), before);
    assert.match(
      entries.find((e) => e.layer === "core" && e.path === name && e.sha256 === after)?.source ??
        "",
      /^versa:[a-f0-9]{40}$/,
    );
  }
});
test("packaged statistics require only five columns and run off-thread even with sweep disabled", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "workboard-stats-"));
  const db = new DatabaseSync(join(dir, "test.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`CREATE TABLE workboard_cards(board_id TEXT, status TEXT, agent_id TEXT, archived_at INTEGER, updated_at INTEGER) STRICT;
 INSERT INTO workboard_cards VALUES ('ops','ready','a',5,1),('ops','ready','a',0,12),('ops','ready','a',NULL,10),('default','done','',NULL,42);
 WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<600)
 INSERT INTO workboard_cards SELECT 'large','ready','agent'||i,NULL,i FROM seq;`);
  const helper = sql.slice(0, sql.indexOf("import {lookupWorkboardSnapshot}"));
  const decoders = sql.slice(
    sql.indexOf("function stringValue("),
    sql.indexOf("function optional("),
  );
  const worker = "workboard-sweep-reader.worker.mjs";
  writeFileSync(join(dir, worker), read("../../" + files[2].source));
  const path = join(dir, "stats.mjs");
  writeFileSync(
    path,
    helper + decoders + "\nexport class Cards { constructor(db){this.db=db;}\n" + method + "\n}",
  );
  const { Cards } = await import(pathToFileURL(path));
  const cards = new Cards(db);
  const prepare = t.mock.method(db, "prepare");
  const previous = process.env.OPENCLAW_V_WORKBOARD_SWEEP_READER;
  process.env.OPENCLAW_V_WORKBOARD_SWEEP_READER = "0";
  try {
    const results = await Promise.all(
      ["ops", "default", "large", undefined, "' OR 1=1 --"].map((id) =>
        cards.listStatsAggregates(id),
      ),
    );
    assert.deepEqual(results[0], [
      { status: "ready", agentId: "a", archived: 1, total: 3, updatedAt: 12, oldestReadyAt: 10 },
    ]);
    assert.equal(results[1][0].agentId, undefined);
    assert.equal(results[2].length, 600);
    assert.equal(results[3].length, 602);
    assert.deepEqual(results[4], []);
    assert.equal(prepare.mock.callCount(), 0);
  } finally {
    if (previous === undefined) delete process.env.OPENCLAW_V_WORKBOARD_SWEEP_READER;
    else process.env.OPENCLAW_V_WORKBOARD_SWEEP_READER = previous;
  }
});
test("overlapping stats calls serialize per store and a failure releases the queue", async () => {
  const calls = [];
  const Cards = Function(
    "readWorkboardRows",
    "return class {" + method + "}",
  )(async (_db, _sql, _decode, args) => {
    const gate = Promise.withResolvers();
    calls.push({ args, gate });
    return gate.promise;
  });
  const cards = new Cards();
  const first = cards.listStatsAggregates("ops");
  const second = cards.listStatsAggregates("default");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  calls[0].gate.reject(Error("read failed"));
  await assert.rejects(first, /read failed/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls[1].args, ["default"]);
  calls[1].gate.resolve([]);
  assert.deepEqual(await second, []);
});
