// session-delete-stall: cron-reaper deletions no longer walk every session_nodes row's entry_json
// overflow chain inside their write transaction, nor reload a cold reference index in one
// main-thread turn. Offline checks of the release files; the V-data behaviour is in
// lab/candidate/session-delete-stall-trace.mjs (see lab/release-files/session-delete-stall/README.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MARKER } from './patch-session-delete-stall.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/session-delete-stall.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const ENTRY = 'session-accessor.sqlite-entry-store-VfW3gyuj.js';
const SERVICE = 'service-CzmmKrEg.js';
const read = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/session-delete-stall', name), 'utf8');
const between = (source, start, end) => {
  const from = source.indexOf(start);
  assert(from >= 0, `missing ${start}`);
  return source.slice(from, source.indexOf(end, from));
};

test('plan replaces the V 9.1-db91.6 bytes of the entry-store and cron service chunks', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [ENTRY, SERVICE].map((name) => `openclaw/dist/${name}`));
  assert.deepEqual(plan.files.map((f) => f.before), [
    '6aa9f48818633ba024354e5bf1c838dd37e0690916cb6ae5dade5ce064c45ffd',
    'b9b76fc08f123317d43aba5071e2545408bfd937eb636d8b12aded07c55ebe90',
  ]);
  for (const file of plan.files) {
    const bytes = fs.readFileSync(path.join(repo, file.source));
    assert.equal(sha(bytes), file.after, file.source);
    const r = spawnSync(process.execPath, ['--check', path.join(repo, file.source)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${file.source}: ${r.stderr}`);
    assert(bytes.toString('utf8').includes(MARKER), `${file.source} carries ${MARKER}`);
  }
});

test('the fingerprint pass reads no session_nodes column stored after entry_json', () => {
  const entry = read(ENTRY);
  assert.match(entry, /const SESSION_REFERENCE_FINGERPRINT_LEADING_COLUMNS = "rowid AS r, session_key AS k, current_session_id AS c, octet_length\(entry_json\) AS n";/u);
  assert.match(entry, /SELECT rowid AS r, updated_at AS u FROM main\.session_nodes INDEXED BY \$\{SESSION_REFERENCE_UPDATED_AT_INDEX\}/u);
  const refresh = between(entry, 'function refreshSessionReferenceIndexSync(database) {', '\nconst yieldSessionReferencePrewarm');
  assert.match(refresh, /collectStaleSessionReferenceKeys\(index, readSessionReferenceFingerprintRows\(db, readSessionReferenceUpdatedAtByRowid\(db\)\), seen\)/u);
  assert.doesNotMatch(refresh, /SESSION_REFERENCE_FINGERPRINT_COLUMNS/u, 'no table statement selecting updated_at');
  const prewarm = between(entry, 'async function prewarmSessionReferenceIndex(open) {', '\n/** Session ids referenced');
  assert.match(prewarm, /readSessionReferenceFingerprintRows\(db, updatedAt, \{/u);
  assert.doesNotMatch(prewarm, /SESSION_REFERENCE_FINGERPRINT_COLUMNS/u);
  // the table statement with updated_at survives only for stores without the covering index
  const rows = between(entry, 'function* readSessionReferenceFingerprintRows(db, updatedAt, page) {', '\nfunction readSessionReferencePragmaNumber');
  assert.match(rows, /if \(!updatedAt\) \{\n\t\tyield\* page \? db\.prepare\(`SELECT \$\{SESSION_REFERENCE_FINGERPRINT_COLUMNS\}/u);
  assert.match(rows, /u: updatedAt\.has\(row\.r\) \? updatedAt\.get\(row\.r\) \?\? null : SESSION_REFERENCE_NOT_INDEXED/u);
});

test('the prewarm waits out a transaction on its connection instead of giving up', () => {
  const prewarm = between(read(ENTRY), 'async function prewarmSessionReferenceIndex(open) {', '\n/** Session ids referenced');
  assert.match(prewarm, /for \(let turn = 0; opened\?\.db\.isTransaction && turn < SESSION_REFERENCE_PREWARM_TRANSACTION_WAIT_TURNS; turn \+= 1\) \{\n\t\t\tawait yieldSessionReferencePrewarm\(\);/u);
  assert.match(prewarm, /const usable = async \(\) => \{/u);
  assert.equal(prewarm.match(/if \(!await usable\(\)\) return;/gu)?.length, 4);
  assert.match(read(ENTRY), /const SESSION_REFERENCE_PREWARM_PAGE_ROWS = 500;/u);
  assert.doesNotMatch(prewarm, /if \(!usable\(\)\) return;/u);
});

test('deletions bring the index current before the projection lane and inside the commit lane', () => {
  const prepared = between(read(ENTRY), 'async function runPreparedSqliteSessionWrite(scope, prepare) {', '\n/** Prepare owner leases');
  const first = prepared.indexOf('await prewarmSessionReferenceIndex(openScope);');
  const projectionLane = prepared.indexOf('const prepared = await runExclusiveSqliteSessionWrite(scope, async () => {');
  assert(first > 0 && projectionLane > first, 'prewarm precedes the projection lane');
  const commitLane = prepared.indexOf('return await runExclusiveSqliteSessionWrite(scope, async () => {');
  const inLane = prepared.indexOf('await prewarmSessionReferenceIndex(openScope);', commitLane);
  const commit = prepared.indexOf('return await write.commit();', commitLane);
  assert(commitLane > 0 && inLane > commitLane && commit > inLane, 'prewarm runs in the commit lane right before the transaction');
  assert.doesNotMatch(prepared.slice(inLane, commit), /await (?!prewarmSessionReferenceIndex)/u, 'no other await between the prewarm and the transaction');
});

test('cron-reaper removes at most eight expired runs per sweep and never counts the store', () => {
  const service = read(SERVICE);
  assert.match(service, /const MAX_REMOVALS_PER_SWEEP = 8;/u);
  const sweep = between(service, 'async function sweepCronRunSessions(params) {', '\n}\n');
  const sortAt = sweep.indexOf('removals.sort((left, right) => (left.expectedUpdatedAt ?? 0) - (right.expectedUpdatedAt ?? 0));');
  const capAt = sweep.indexOf('removals.splice(MAX_REMOVALS_PER_SWEEP);');
  const applyAt = sweep.indexOf('await applySessionEntryLifecycleMutation({');
  assert(sortAt > 0 && capAt > sortAt && applyAt > capAt, 'oldest first, capped before the mutation');
  assert.match(sweep, /captureArtifactCleanupError: true,\n\t\t\t\tskipEntryCounts: true\n\t\t\t\}\);/u);
  const base = between(service, 'async function removeCronJobBaseSession(params) {', '\n}\n');
  assert.match(base, /\}\],\n\t\tskipEntryCounts: true\n\t\}\)\)\.removedEntries > 0;/u);
});
