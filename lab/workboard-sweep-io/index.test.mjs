import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const staged = (p) => read("../release-files/workboard-sweep-io/" + p);
const sqlite = "sqlite-store-CH-caj1l.js";
const sha = (code) => createHash("sha256").update(code).digest("hex");
const release = JSON.parse(read("release.json"));
test("all plans pin the exact DB91 before and after files and keep both SQL queries", () => {
  for (const name of ["candidate", "service", "recovery", "compact"]) {
    assert.deepEqual(JSON.parse(read(name + ".json")).files, release.files);
  }
  assert.equal(release.files.length, 3);
  for (const file of release.files) {
    const name = file.target.slice("openclaw/dist/".length);
    assert.equal(file.source, "lab/release-files/workboard-sweep-io/" + name);
    assert.equal(sha(staged(name)), file.after);
    if (file.before)
      assert.equal(sha(read("../release-files/workboard-list-page/" + name)), file.before);
    else assert.equal(name, "workboard-sweep-reader.worker.mjs");
  }
  const old = read("../release-files/workboard-list-page/" + sqlite);
  const dist = staged(sqlite);
  for (const method of ["listLifecycleStates", "listLifecycleSweepLinks"]) {
    const extract = (code) => code.split("async " + method + "()")[1].split("\n\t}")[0];
    assert.equal(
      extract(dist),
      extract(old)
        .replace("return this.db.prepare(", "return readSweepRows(this.db, ")
        .replace(").all().map(", ", "),
    );
  }
});
test("packaged reader keeps a WAL snapshot across batches and rejects writes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "workboard-reader-"));
  const db = new DatabaseSync(join(dir, "db.sqlite"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const worker = "workboard-sweep-reader.worker.mjs";
  writeFileSync(join(dir, worker), staged(worker));
  const src = staged(sqlite).split("import {lookupWorkboardSnapshot}")[0];
  writeFileSync(join(dir, "read.mjs"), src + "\nexport {readSweepRows};");
  const { readSweepRows } = await import(pathToFileURL(join(dir, "read.mjs")));
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE t(id INTEGER PRIMARY KEY); WITH RECURSIVE num(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM num WHERE x<513) INSERT INTO t SELECT x FROM num",
  );
  const rows = await readSweepRows(db, "SELECT id FROM t ORDER BY id", ({ id }) => {
    if (id === 1) db.exec("DELETE FROM t WHERE id>256");
    return id;
  });
  assert.deepEqual(
    rows,
    Array.from({ length: 513 }, (_, i) => i + 1),
  );
  await assert.rejects(
    readSweepRows(db, "DELETE FROM t RETURNING id", (x) => x),
    /readonly/i,
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t").get().n, 256);
});
test("a service stopped during a yield performs no further card work", async () => {
  const code = staged("extensions/workboard/index.js");
  const region = code.slice(
    code.indexOf("async function syncWorkboardLifecycleSessions("),
    code.indexOf("function normalizeSession("),
  );
  let clock = 0,
    active = true,
    visits = 0;
  const sync = Function(
    "performance",
    region + "\nreturn syncWorkboardLifecycleSessions;",
  )({ now: () => clock++ });
  setImmediate(() => {
    active = false;
  });
  const count = await sync({
    sessions: [],
    cards: Array(100).fill({
      get metadata() {
        visits++;
        return { archivedAt: 1 };
      },
    }),
    isCurrent: () => active,
  });
  assert.equal(count, 0);
  assert.equal(active, false);
  assert.equal(visits, 7);
});
