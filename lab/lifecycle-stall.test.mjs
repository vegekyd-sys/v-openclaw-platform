// lifecycle-stall: lifecycle writes no longer read a whole table inside the makaron write
// transaction: deletions remove a session's FTS rows by rowid found before the writer, and only
// callers that report entry counts count the store. Offline checks of the release files; the
// V-data behaviour is in lab/candidate/lifecycle-stall-trace.mjs (see
// lab/release-files/lifecycle-stall/README.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MARKER } from './patch-lifecycle-stall.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/lifecycle-stall.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const INDEX = 'session-transcript-index-9itOio9h.js';
const STATE = 'session-accessor.sqlite-lifecycle-state-CrB_K2kA.js';
const ACCESSOR = 'session-accessor-K0XuW6ln.js';
const CLEANUP = 'cleanup-service-CHVXsp6n.js';
const SESSIONS = 'sessions-eI69vxPt.js';
const read = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/lifecycle-stall', name), 'utf8');
const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert(from >= 0, `missing ${start}`);
  return source.slice(from, source.indexOf(end, from));
};

test('plan replaces the V bytes (db91.6 with session-delete-stall-v1) of five dist chunks', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [INDEX, STATE, ACCESSOR, CLEANUP, SESSIONS].map((name) => `openclaw/dist/${name}`));
  assert.deepEqual(plan.files.map((f) => f.before), [
    '7d14a3c07c3b78a216ce85d764444dce364990a342c77f1dd0230c9ea0025328',
    'c06721d55b53d7fb2d6ba25a02b2b1a81faa326420e12f4c368942b9947ffe4b',
    '64b40f9cd7366e00f03ed726ec4f6eea92fc21f08921c214451497804773821a',
    '60bc0044a24db17edf235979333713c9bbece93a28e7ffd84fd2531d6149dafd',
    '857f9ba9c282d29f4f20534942356edd9c48f7b953e5a88127b2f769665318b3',
  ]);
  for (const file of plan.files) {
    const bytes = fs.readFileSync(path.join(repo, file.source));
    assert.equal(sha(bytes), file.after, file.source);
    const r = spawnSync(process.execPath, ['--check', path.join(repo, file.source)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${file.source}: ${r.stderr}`);
    assert(bytes.toString('utf8').includes(MARKER), `${file.source} carries ${MARKER}`);
  }
});

test('the deletion transaction deletes FTS rows by rowid and scans only as a fallback', () => {
  const index = read(INDEX);
  const del = between(index, 'function deleteSessionTranscriptIndexInTransaction(db, sessionId, ftsOwnerRows) {', '\n}\n');
  assert.match(del, /if \(!ftsOwnerRows \|\| !deleteFtsRowsByOwnerScan\(db, sessionId, ftsOwnerRows\)\) deleteFtsRows\(db, sessionId\);/u);
  const keyed = between(index, 'function deleteFtsRowsByOwnerScan(db, sessionId, owner) {', '\n}\n');
  // the scanned set is trusted only while the session's index state row is unchanged
  assert.match(keyed, /if \(readTranscriptIndexStateFingerprint\(db, sessionId\) !== owner\.indexState\) return false;/u);
  assert.match(keyed, /DELETE FROM session_transcript_fts WHERE rowid = \? AND session_id = \?/u);
  // rows appended after the scan come from the content table, which seeks (FTS5 walks every row
  // below a rowid bound on the virtual table)
  assert.match(keyed, /db\.prepare\(FTS_OWNER_TAIL_SQL\)\.all\(owner\.scannedThroughRowid, sessionId\)/u);
  assert.match(index, /const FTS_OWNER_TAIL_SQL = "SELECT id FROM session_transcript_fts_content WHERE id > \? AND c1 = \?";/u);
  assert.match(index, /const FTS_OWNER_PAGE_SQL = "SELECT id, c1 AS session_id FROM session_transcript_fts_content WHERE id > \? ORDER BY id LIMIT \?";/u);
  assert.doesNotMatch(index, /FROM session_transcript_fts WHERE rowid >/u);
  assert.doesNotMatch(keyed, /deleteFtsRows\(/u);
  assert.match(index, /export \{ readTranscriptIndexStateFingerprint, readTranscriptFtsOwnerPage \};/u);
});

test('deletions find the FTS rows before the writer, a page per event-loop turn', () => {
  const state = read(STATE);
  const scan = between(state, 'async function attachTranscriptFtsOwnerRows(databaseOptions, plans) {', '\n}\n');
  assert.match(state, /const TRANSCRIPT_FTS_OWNER_SCAN_PAGE_ROWS = 512;/u);
  const states = scan.indexOf('readTranscriptIndexStateFingerprint(database.db, sessionId)');
  const loop = scan.indexOf('while (true) {');
  assert(states > 0 && loop > states, 'index state rows are read before the scan');
  assert.match(scan, /while \(true\) \{\n\t\tawait new Promise\(\(resolve\) => \{\n\t\t\tsetImmediate\(resolve\);/u);
  assert.match(scan, /withOpenClawAgentDatabaseReadOnly\(\(database\) => readTranscriptFtsOwnerPage\(database\.db, after, TRANSCRIPT_FTS_OWNER_SCAN_PAGE_ROWS\), databaseOptions\)/u);
  assert.match(state, /if \(deleteSqliteSessionStateRows\(database, plan\.sessionId, plan\.transcriptFtsOwnerRows\)\) onDeleted\?\.\(\);/u);
  assert.match(state, /deleteSessionTranscriptIndexInTransaction\(database\.db, sessionId, ftsOwnerRows\);/u);
  assert.match(state, /export \{ attachTranscriptFtsOwnerRows \};/u);

  const accessor = read(ACCESSOR);
  const before = between(accessor, '...projected.deletePlans.length > 0 ? { beforeCommit: async () => {', '} } : {},');
  const materialize = before.indexOf('await materializeSessionStateDeletePlans(projected.deletePlans);');
  const attach = before.indexOf('await attachTranscriptFtsOwnerRows(toDatabaseOptions(resolved), materializedRemovalPlans);');
  assert(materialize > 0 && attach > materialize, 'the owner scan runs after materialization, before the commit lane');
  assert.match(before, /captureArtifactCleanupError\(error\);\n\t\t\t\t\treturn;/u);
});

test('only sessions cleanup and registry maintenance count the store', () => {
  const accessor = read(ACCESSOR);
  assert.match(accessor, /const countEntries = projected\.runOwnedInternalRemovalsOnly !== true && params\.includeEntryCounts === true;/u);
  assert.doesNotMatch(accessor, /params\.skipEntryCounts !== true/u);
  assert.match(between(read(CLEANUP), 'const lifecycleResult = await applySessionEntryLifecycleMutation({', '});'), /includeEntryCounts: true,/u);
  assert.match(between(read(SESSIONS), 'const mutation = await applySessionEntryLifecycleMutation({', '});'), /includeEntryCounts: true/u);
});
