#!/usr/bin/env node
// state-ownership-live-read-v1: Gateway startup reads state ownership from the live database instead
// of copying the whole state database first.
//
// V 2026-11-29 11:44 restart (boot profile /srv/openclaw-data/disk1/restart-profiles/20261129-114416):
// the main thread sat idle twice for about 11 s, at +1.3 s (runDoctorConfigPreflight) and +32.4 s
// (prepareGatewayServerBootstrap, trace phase state.ownership). Both waits are
// assertOpenClawStateWriteAllowedAtPath -> prepareSqliteReadOnlyLocation: a child process makes an
// online SQLite backup of the whole state database (openclaw.sqlite is 1.5 GB on V, 74 % of it free
// pages after the 2026-11-30 cleanup; a backup copies them all) into a temp directory, the parent
// reads one row of config_machine_state from the copy and deletes it. The next startup step
// (withOpenClawStateStartupCheckpointConnection -> runWithOpenClawStateWriteAccess) opens the live
// database under the state coordinator and checks the same row anyway.
//
// After: when the caller allows sidecar recovery (both Gateway startup callers do) and the family is
// live (no -journal; no -wal, or -wal together with -shm), the check goes through
// runWithOpenClawStateWriteAccess, the path OPENCLAW_SUPERVISOR_MODE=external already uses: it takes
// the coordinator, reads ownership from the live database and still refuses an externally owned
// one. A rollback journal or a WAL without its SHM index (crash residue, whose open would recover
// before ownership is known) keeps the private copy. OPENCLAW_V_STATE_OWNERSHIP_LIVE_READ=0 restores
// the copy everywhere. Upstream #190918 (e68dfaf78a5) made the same call: private admission only for
// a hot rollback journal; normal startup reads live SQLite.
//
// Source: vegekyd-sys/openclaw-versa versa/port-state-ownership-live-read-20261130 @ db6ac25e74e
// (canInspectLiveStateFamily, openclaw-state-ownership-live-read.test.ts).
//
//   node lab/patch-state-ownership-live-read.mjs <dist dir with V's bytes> <out dir>
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MARKER = "state-ownership-live-read-v1";
export const FILES = {
  stateDb: {
    path: "openclaw-state-db-Bh3Bq87y.js",
    before: "0e366560308f226295f31ff4ecbedfbd9e700a9432b2a1935febc238a4d102db",
  },
};

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

function replaceOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `expected exactly one ${label}`);
  return source.replace(before, after);
}

export const HELPER = [
  `// ${MARKER}: a live family answers ownership under the coordinator; crash residue keeps the private copy.`,
  "function canInspectLiveStateFamily(databasePath, env) {",
  "\tif (env.OPENCLAW_V_STATE_OWNERSHIP_LIVE_READ === \"0\") return false;",
  "\tif (existsSync(`${databasePath}-journal`)) return false;",
  "\treturn !existsSync(`${databasePath}-wal`) || existsSync(`${databasePath}-shm`);",
  "}",
].join("\n");

export function patchStateDb(source) {
  assert(!source.includes(MARKER), "state db chunk already patched");
  let out = replaceOnce(
    source,
    "/** Check write admission; callers may defer orphan-sidecar recovery until mutation is certain. */\nasync function assertOpenClawStateWriteAllowedAtPath(options) {\n",
    `${HELPER}\n/** Check write admission; callers may defer orphan-sidecar recovery until mutation is certain. */\nasync function assertOpenClawStateWriteAllowedAtPath(options) {\n`,
    "assertOpenClawStateWriteAllowedAtPath",
  );
  out = replaceOnce(
    out,
    "\tif (recoverOrphanedSidecars && isGatewayExternallySupervised(env)) {\n\t\trunWithOpenClawStateWriteAccess({\n\t\t\t...options,\n\t\t\tdatabasePath\n\t\t}, \"shared state write admission\", () => void 0);\n\t\treturn;\n\t}\n\tconst prepared = await prepareSqliteReadOnlyLocation(databasePath);\n",
    "\tif (recoverOrphanedSidecars && (isGatewayExternallySupervised(env) || canInspectLiveStateFamily(databasePath, env))) {\n\t\trunWithOpenClawStateWriteAccess({\n\t\t\t...options,\n\t\t\tdatabasePath\n\t\t}, \"shared state write admission\", () => void 0);\n\t\treturn;\n\t}\n\tconst prepared = await prepareSqliteReadOnlyLocation(databasePath);\n",
    "external-supervisor branch",
  );
  return out;
}

export function buildFromDist(distDir, outDir) {
  const src = fs.readFileSync(path.join(distDir, FILES.stateDb.path), "utf8");
  assert.equal(sha256(src), FILES.stateDb.before, `${FILES.stateDb.path} is not V's current bytes`);
  const after = patchStateDb(src);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, FILES.stateDb.path), after);
  return { [FILES.stateDb.path]: { before: FILES.stateDb.before, after: sha256(after) } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [distDir, outDir] = process.argv.slice(2);
  assert(distDir && outDir, "usage: patch-state-ownership-live-read.mjs <dist dir> <out dir>");
  console.log(JSON.stringify(buildFromDist(distDir, outDir), null, 2));
}
