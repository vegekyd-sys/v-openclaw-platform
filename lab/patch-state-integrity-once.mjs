#!/usr/bin/env node
// state-integrity-once-v1: the state database's full integrity_check runs once per physical file and
// Gateway process instead of on every startup open.
//
// V 2026-11-29 11:44 boot profile (/srv/openclaw-data/disk1/restart-profiles/20261129-114416): before
// "loading configuration", runSqliteCheck (PRAGMA integrity_check on openclaw.sqlite) ran six times,
// 18.2 s in all: five withOpenClawStateStartupCheckpointConnection opens (Doctor preflight and the
// startup migration lease each read two checkpoints, plus the lease write) and the runtime handle's
// isOpenClawStateSchemaFastPathEligible. They are seconds apart, in one process, on one file.
//
// After: those two sites call assertStateDatabaseIntegrityOncePerProcess, which keeps the proof by
// path -> dev:ino:birthtime and checks again when the file is replaced; a failed check records
// nothing. The first open still runs the full check. Doctor, schema migration and native bootstrap
// keep calling assertSqliteIntegrity. Upstream does the same with assertStateDatabaseIntegrityOnce
// ("ordinary opens share physical-file proof"). OPENCLAW_V_STATE_INTEGRITY_ONCE=0 checks every open.
//
// Base: state-ownership-live-read-v1's release file (V's bytes plus that patch).
// Source: vegekyd-sys/openclaw-versa versa/port-state-ownership-live-read-20261130 @ 2d337e75514
// (openclaw-state-db-integrity-once.ts, openclaw-state-db-integrity-once.test.ts).
//
//   node lab/patch-state-integrity-once.mjs <dir with the base file> <out dir>
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MARKER = "state-integrity-once-v1";
export const FILES = {
  stateDb: {
    path: "openclaw-state-db-Bh3Bq87y.js",
    before: "a6698da02a33c21164464f128ffeb011f5134ced4c59f2a1000c352b9d327902",
  },
};

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

function replaceOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `expected exactly one ${label}`);
  return source.replace(before, after);
}

export const HELPER = [
  `// ${MARKER}: ordinary state opens share one integrity proof per physical file and process.`,
  "const verifiedStateIntegrity = /* @__PURE__ */ new Map();",
  "function readStateFileIdentity(pathname) {",
  "\ttry {",
  "\t\tconst stat = fs.statSync(pathname, { bigint: true });",
  "\t\treturn `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;",
  "\t} catch {",
  "\t\treturn null;",
  "\t}",
  "}",
  "function assertStateDatabaseIntegrityOncePerProcess(database, pathname) {",
  "\tif (process.env.OPENCLAW_V_STATE_INTEGRITY_ONCE === \"0\") {",
  "\t\tassertSqliteIntegrity(database, pathname);",
  "\t\treturn;",
  "\t}",
  "\tconst identity = readStateFileIdentity(pathname);",
  "\tif (identity !== null && verifiedStateIntegrity.get(pathname) === identity) return;",
  "\tassertSqliteIntegrity(database, pathname);",
  "\tif (identity !== null) verifiedStateIntegrity.set(pathname, identity);",
  "}",
].join("\n");

export function patchStateDb(source) {
  assert(!source.includes(MARKER), "state db chunk already patched");
  let out = replaceOnce(
    source,
    "\t\tif (readSqliteUserVersion(database) !== 15) return false;\n\t\tassertSqliteIntegrity(database, pathname);\n",
    "\t\tif (readSqliteUserVersion(database) !== 15) return false;\n\t\tassertStateDatabaseIntegrityOncePerProcess(database, pathname);\n",
    "fast-path integrity check",
  );
  out = replaceOnce(
    out,
    "\t\t\tconfigureSqlitePreSchemaPragmas(db, { busyTimeoutMs: OPENCLAW_SQLITE_BUSY_TIMEOUT_MS });\n\t\t\tassertSqliteIntegrity(db, pathname);\n\t\t\tif (isUninitializedNativeStartupDatabase(db)) initializeCanonicalSchema(db, pathname, env);\n",
    "\t\t\tconfigureSqlitePreSchemaPragmas(db, { busyTimeoutMs: OPENCLAW_SQLITE_BUSY_TIMEOUT_MS });\n\t\t\tassertStateDatabaseIntegrityOncePerProcess(db, pathname);\n\t\t\tif (isUninitializedNativeStartupDatabase(db)) initializeCanonicalSchema(db, pathname, env);\n",
    "startup checkpoint integrity check",
  );
  out = replaceOnce(
    out,
    "function isOpenClawStateSchemaFastPathEligible(database, pathname) {\n",
    `${HELPER}\nfunction isOpenClawStateSchemaFastPathEligible(database, pathname) {\n`,
    "fast-path function",
  );
  return out;
}

export function buildFromDist(baseDir, outDir) {
  const src = fs.readFileSync(path.join(baseDir, FILES.stateDb.path), "utf8");
  assert.equal(sha256(src), FILES.stateDb.before, `${FILES.stateDb.path} is not the state-ownership-live-read release file`);
  const after = patchStateDb(src);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, FILES.stateDb.path), after);
  return { [FILES.stateDb.path]: { before: FILES.stateDb.before, after: sha256(after) } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [baseDir, outDir] = process.argv.slice(2);
  assert(baseDir && outDir, "usage: patch-state-integrity-once.mjs <base dir> <out dir>");
  console.log(JSON.stringify(buildFromDist(baseDir, outDir), null, 2));
}
