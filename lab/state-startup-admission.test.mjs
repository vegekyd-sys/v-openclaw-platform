import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import * as liveRead from "./patch-state-ownership-live-read.mjs";
import * as integrityOnce from "./patch-state-integrity-once.mjs";

const repo = path.resolve(import.meta.dirname, "..");
// V's current bytes of this chunk (unchanged since big-session-reads-20261008).
const V_DIST = path.join(repo, "release/captured/v2026.9.1-db91.6-big-session-reads-20261008/dist");
const LIVE_RELEASE = path.join(repo, "lab/release-files/state-ownership-live-read");
const ONCE_RELEASE = path.join(repo, "lab/release-files/state-integrity-once");
const FILE = "openclaw-state-db-Bh3Bq87y.js";
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const original = fs.readFileSync(path.join(V_DIST, FILE), "utf8");
const tmp = (prefix) => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));

test("both release files are reproducible from V's bytes, in order", () => {
  assert.equal(sha256(original), liveRead.FILES.stateDb.before);
  const liveOut = tmp("state-live-");
  const live = liveRead.buildFromDist(V_DIST, liveOut);
  const liveReleased = fs.readFileSync(path.join(LIVE_RELEASE, FILE), "utf8");
  assert.equal(liveReleased, fs.readFileSync(path.join(liveOut, FILE), "utf8"));
  assert.equal(sha256(liveReleased), live[FILE].after);
  assert.equal(integrityOnce.FILES.stateDb.before, live[FILE].after);
  const onceOut = tmp("state-once-");
  const once = integrityOnce.buildFromDist(LIVE_RELEASE, onceOut);
  const onceReleased = fs.readFileSync(path.join(ONCE_RELEASE, FILE), "utf8");
  assert.equal(onceReleased, fs.readFileSync(path.join(onceOut, FILE), "utf8"));
  assert.equal(sha256(onceReleased), once[FILE].after);
  assert(onceReleased.includes(liveRead.MARKER) && onceReleased.includes(integrityOnce.MARKER));
});

test("live read changes one condition; integrity-once swaps exactly two call sites", () => {
  const live = liveRead.patchStateDb(original);
  assert.throws(() => liveRead.patchStateDb(live), /already patched/u);
  const liveLines = new Set(live.split("\n"));
  const removed = original.split("\n").filter((line) => !liveLines.has(line));
  assert.deepEqual(removed, ["\tif (recoverOrphanedSidecars && isGatewayExternallySupervised(env)) {"]);
  const once = integrityOnce.patchStateDb(live);
  const count = (s, x) => s.split(x).length - 1;
  // two call sites move to the helper; the helper itself calls assertSqliteIntegrity twice
  assert.equal(count(live, "assertSqliteIntegrity(") - 2 + 2, count(once, "assertSqliteIntegrity("));
  assert.equal(count(once, "assertStateDatabaseIntegrityOncePerProcess(db, pathname)"), 1);
  assert.equal(count(once, "assertStateDatabaseIntegrityOncePerProcess(database, pathname)"), 2); // definition guard + fast path
  // Doctor/migration/native-bootstrap sites keep the uncached check
  assert(once.includes("if (rebuiltIndexNames.size === 0) assertSqliteIntegrity(db, pathname);"));
  assert(once.includes("if (userVersion !== 15) assertSqliteIntegrity(database, pathname);"));
});

test("live family decides between the coordinator read and the private copy", () => {
  const context = vm.createContext({ existsSync: fs.existsSync });
  vm.runInContext(`${liveRead.HELPER}\nthis.f = canInspectLiveStateFamily;`, context);
  const dir = tmp("state-family-");
  const db = path.join(dir, "openclaw.sqlite");
  fs.writeFileSync(db, "");
  const env = {};
  assert.equal(context.f(db, env), true, "closed database");
  fs.writeFileSync(`${db}-wal`, "");
  assert.equal(context.f(db, env), false, "WAL without SHM is crash residue");
  fs.writeFileSync(`${db}-shm`, "");
  assert.equal(context.f(db, env), true, "live WAL family");
  assert.equal(context.f(db, { OPENCLAW_V_STATE_OWNERSHIP_LIVE_READ: "0" }), false, "switch off");
  fs.writeFileSync(`${db}-journal`, "");
  assert.equal(context.f(db, env), false, "rollback journal");
});

test("integrity proof is kept per physical file and dropped on replacement", () => {
  const calls = [];
  const context = vm.createContext({ fs, process: { env: {} }, assertSqliteIntegrity: (_db, p) => { calls.push(p); if (p.endsWith("bad")) throw new Error("corrupt"); }, Map });
  vm.runInContext(`${integrityOnce.HELPER}\nthis.check = assertStateDatabaseIntegrityOncePerProcess;`, context);
  const dir = tmp("state-integrity-");
  const db = path.join(dir, "openclaw.sqlite");
  fs.writeFileSync(db, "a");
  for (let i = 0; i < 6; i += 1) context.check({}, db);
  assert.equal(calls.length, 1, "six startup opens, one check");
  fs.writeFileSync(`${db}.new`, "b");
  fs.renameSync(`${db}.new`, db);
  context.check({}, db);
  assert.equal(calls.length, 2, "a replaced file is checked again");
  const bad = path.join(dir, "bad");
  fs.writeFileSync(bad, "c");
  assert.throws(() => context.check({}, bad), /corrupt/u);
  assert.throws(() => context.check({}, bad), /corrupt/u);
  assert.equal(calls.length, 4, "a failed check records nothing");
  context.process.env.OPENCLAW_V_STATE_INTEGRITY_ONCE = "0";
  context.check({}, db);
  context.check({}, db);
  assert.equal(calls.length, 6, "switch off checks every open");
});
