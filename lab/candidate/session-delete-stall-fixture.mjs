// Build a private makaron database from a V slice (session-delete-stall, 2026-12-03).
//
// Inputs (produced on V by a single read-only sqlite3 transaction, streamed straight to VLab):
//   SCHEMA_JSON  sqlite_master rows of V's makaron store (type, name, tbl_name, sql), rowid order
//   SLICE_ZST    zstd SQL: `.mode insert` rows of session_nodes, session_windows, conversations,
//                participants, deliveries, index state, the session_transcript_fts shadow tables
//                (verbatim, so the FTS index has V's segment layout), and transcript rows of the
//                cron run windows only
// Output: DST, a WAL database with V's schema (user_version, triggers, FTS5, vec tables created
// empty through the runtime's sqlite-vec), V's session rows and V's transcript index.
//
//   META_SQL     `.mode insert` rows of schema_meta (the DB91 preflight checks its owner row) and
//                sqlite_stat1 (V's planner statistics)
//
// node session-delete-stall-fixture.mjs SCHEMA_JSON SLICE_ZST DST RUNTIME USER_VERSION META_SQL
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [schemaPath, slicePath, dst, runtime, userVersion, metaPath] = process.argv.slice(2);
assert(schemaPath && slicePath && dst && runtime && userVersion && metaPath, "usage: SCHEMA_JSON SLICE_ZST DST RUNTIME USER_VERSION META_SQL");
assert(!fs.existsSync(dst), `${dst} exists`);
const master = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const vec = path.join(runtime, "openclaw", "node_modules", "sqlite-vec-linux-x64", "vec0.so");
const virtual = master.filter((m) => m.type === "table" && /^CREATE VIRTUAL TABLE/iu.test(m.sql)).map((m) => m.name);
const shadowOf = (name) => virtual.find((v) => name.startsWith(`${v}_`));

fs.mkdirSync(path.dirname(dst), { recursive: true });
const db = new DatabaseSync(dst, { allowExtension: true });
db.loadExtension(vec);
db.exec("PRAGMA page_size = 4096; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA foreign_keys = OFF;");
// Tables (virtual ones create their own shadow tables), then indexes; triggers after the data.
for (const m of master.filter((m) => m.type === "table" && !m.name.startsWith("sqlite_") && !shadowOf(m.name))) db.exec(m.sql);
for (const m of master.filter((m) => m.type === "index" && !shadowOf(m.tbl_name))) db.exec(m.sql);
// The slice carries the FTS shadow rows verbatim; drop what CREATE VIRTUAL TABLE seeded.
for (const t of ["data", "idx", "content", "docsize", "config"]) db.exec(`DELETE FROM session_transcript_fts_${t}`);
db.close();

const load = spawnSync("bash", ["-o", "pipefail", "-c", `{ echo ".dbconfig defensive off"; echo "PRAGMA synchronous = OFF; BEGIN;"; zstd -dc "$1"; echo "COMMIT;"; } | sqlite3 -bail "$2"`, "load", slicePath, dst], { encoding: "utf8", maxBuffer: 64 << 20 });
assert.equal(load.status, 0, `load failed: ${load.stderr.slice(0, 2000)}`);

const out = new DatabaseSync(dst, { allowExtension: true });
out.loadExtension(vec);
for (const m of master.filter((m) => m.type === "trigger" && !shadowOf(m.tbl_name))) out.exec(m.sql);
for (const m of master.filter((m) => m.type === "view")) out.exec(m.sql);
out.exec("PRAGMA analysis_limit = 1; ANALYZE schema_meta; DELETE FROM sqlite_stat1;");
out.exec(`BEGIN; ${fs.readFileSync(metaPath, "utf8")} COMMIT;`);
out.exec(`PRAGMA user_version = ${Number(userVersion)}`);
out.exec("PRAGMA journal_mode = WAL");
// V's copied FTS5 inverted index fails quick_check ("malformed inverted index"), and the DB91
// preflight then refuses the database. Rebuild the index from V's content rows: same rows, fresh
// segment layout. (On V the FTS delete scan measured 0.5-0.9 s read-only.)
const rebuild = spawnSync("sqlite3", ["-bail", dst, ".dbconfig defensive off", "INSERT INTO session_transcript_fts(session_transcript_fts) VALUES('rebuild');"], { encoding: "utf8" });
assert.equal(rebuild.status, 0, `fts rebuild failed: ${rebuild.stderr}`);
const counts = Object.fromEntries(["session_nodes", "session_windows", "session_transcript_fts_content", "session_transcript_fts_data", "transcript_events"].map((t) => [t, out.prepare(`SELECT count(*) AS n FROM ${t}`).get().n]));
const entryBytes = out.prepare("SELECT sum(octet_length(entry_json)) AS n FROM session_nodes").get().n;
const fk = out.prepare("PRAGMA foreign_key_check").all().length;
const ftsOk = (() => { try { out.exec("INSERT INTO session_transcript_fts(session_transcript_fts, rank) VALUES ('integrity-check', 0)"); return true; } catch (e) { return String(e.message); } })();
out.exec("PRAGMA wal_checkpoint(TRUNCATE)");
out.close();
console.log(JSON.stringify({ dst, bytes: fs.statSync(dst).size, counts, entryBytes, foreignKeyViolations: fk, ftsIntegrity: ftsOk }));
