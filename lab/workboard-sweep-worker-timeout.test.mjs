// workboard-sweep-worker-timeout: offline checks of the release files and of the patched functions (run in isolation
// with stubs, or as SQL on a schema with V's index); V-scale equivalence and timing are in
// lab/candidate/workboard-sweep-worker-timeout-ab.mjs (see lab/workboard-sweep-worker-timeout.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BEFORE, COMBINED, MATCHING, READ, V_BYTES_DIR, build, patchCombinedStore, patchMatching, patchSessionsRead,
} from './patch-workboard-sweep-worker-timeout.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/workboard-sweep-worker-timeout.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const vBytes = (name) => fs.readFileSync(path.join(repo, V_BYTES_DIR[name], name), 'utf8');
const rel = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/workboard-sweep-worker-timeout', name), 'utf8');
function fnText(source, start) {
  const i = source.indexOf(start);
  assert(i >= 0, start);
  let depth = 0;
  for (let j = source.indexOf(') {', i) + 2; j < source.length; j += 1) {
    if (source[j] === '{') depth += 1;
    else if (source[j] === '}' && --depth === 0) return source.slice(i, j + 1);
  }
  throw Error(`unbalanced ${start}`);
}

test('plan replaces V bytes of the three files with reproducible release files', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [COMBINED, READ, MATCHING].map((n) => `openclaw/dist/${n}`));
  // the repository copies used as V's bytes are V's bytes (release/source-map.json and the live hashes, 2026-12-03)
  for (const name of [COMBINED, READ, MATCHING]) assert.equal(sha(vBytes(name)), BEFORE[name]);
  const built = build(vBytes);
  for (const f of plan.files) {
    const name = f.target.split('/').pop();
    assert.equal(f.before, BEFORE[name]);
    const bytes = fs.readFileSync(path.join(repo, f.source), 'utf8');
    assert.equal(bytes, built[name], `${name} is not reproducible from V's bytes`);
    assert.equal(sha(bytes), f.after);
    const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: bytes, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  // the source map has the before bytes of each file
  const map = JSON.parse(fs.readFileSync(path.join(repo, 'release/source-map.json'), 'utf8'));
  for (const [name, hash] of Object.entries(BEFORE)) assert(map.entries.some((e) => e.path === name && e.sha256 === hash), `${name} before bytes are not in the source map`);
});

test('patches refuse drifted or already patched bytes', () => {
  assert.throws(() => patchCombinedStore(''), /drift/u);
  assert.throws(() => patchSessionsRead(''), /drift/u);
  assert.throws(() => patchMatching(''), /drift/u);
  assert.throws(() => patchCombinedStore(rel(COMBINED)), /Already/u);
  assert.throws(() => patchSessionsRead(rel(READ)), /Already/u);
  assert.throws(() => patchMatching(rel(MATCHING)), /Already/u);
});

test('the lifecycle snapshot reads only unarchived rows when asked', () => {
  const src = rel(COMBINED);
  const fields = src.slice(src.indexOf('const LIFECYCLE_SNAPSHOT_ENTRY_FIELDS'), src.indexOf('];', src.indexOf('const LIFECYCLE_SNAPSHOT_ENTRY_FIELDS')) + 2);
  const seen = [];
  const snapshot = new Function('mergeDurableGatewayStores', `${fields}\n${fnText(src, 'function readDurableLifecycleSnapshot(params)')}\nreturn readDurableLifecycleSnapshot;`)(
    (params) => { seen.push(params.match); params.combined['agent:main:a'] = { sessionId: 's', status: 'done', label: 'x' }; });
  assert.deepEqual(snapshot({ cfg: {}, durableTargets: [], unarchivedOnly: true }).entries, [['agent:main:a', { sessionId: 's', status: 'done' }]]);
  snapshot({ cfg: {}, durableTargets: [] });
  snapshot({ cfg: {}, durableTargets: [], allFields: true });
  assert.deepEqual(seen, [{ unarchived: true }, undefined, undefined]);
});

test('the worker request carries unarchivedOnly, the sweep waits five minutes, a foreign snapshot throws', () => {
  const src = rel(COMBINED);
  const fn = fnText(src, 'function readCombinedLifecycleSnapshotInWorker(cfg, opts = {})');
  assert.match(fn, /\.\.\.opts\.unarchivedOnly === true \? \{ unarchivedOnly: true \} : \{\}/u);
  assert.match(src, /\nconst LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 3e5;\n/u);
  assert.doesNotMatch(src, /LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 12e4/u);
  const load = fnText(src, 'function loadCombinedSessionStoreForGatewayCore(cfg, opts = {})');
  // a snapshot is used whole or the listing fails; the durable stores are read here only without one
  assert.match(load, /if \(durableSnapshot && !isDurableLifecycleSnapshotFor\(durableSnapshot, durableTargets, requestedAgentId\)\) throw new Error\(/u);
  assert.match(load, /if \(durableSnapshot\) \{[\s\S]*?\} else mergeDurableGatewayStores\(/u);
  // the worker file passes workerData through unchanged
  const worker = fs.readFileSync(path.join(repo, 'lab/release-files/workboard-full-sweep/v-session-lifecycle-snapshot-worker.mjs'), 'utf8');
  assert.match(worker, /readDurableLifecycleSnapshot\(workerData\)/u);
});

function listSnapshotReader(readWorker) {
  const src = rel(READ);
  const head = src.slice(src.indexOf('const LIST_SNAPSHOT_WORKER_TIMEOUT_MS'), src.indexOf('async function readListSnapshotInWorker'));
  return new Function('readCombinedLifecycleSnapshotInWorker', 'measureDiagnosticsTimelineSpan', 'formatErrorMessage', 'process',
    `${head}\n${fnText(src, 'async function readListSnapshotInWorker(cfg, request, warn)')}\nreturn readListSnapshotInWorker;`)(
    readWorker, (_name, fn) => fn(), (e) => String(e?.message ?? e), process);
}

test('an ordinary listing fails with its worker instead of reading on the main thread', async () => {
  const warn = [];
  const boom = new Error('lifecycle snapshot worker timed out after 300000 ms');
  await assert.rejects(listSnapshotReader(() => Promise.reject(boom))({}, {}, (m) => warn.push(m)), (error) => error === boom);
  assert.deepEqual(warn, ['sessions.list snapshot worker failed; not reading on the main thread: lifecycle snapshot worker timed out after 300000 ms']);
  assert.deepEqual(await listSnapshotReader(() => Promise.resolve({ id: 1 }))({}, {}, () => {}), { id: 1 });
});

test('sessions-read: the sweep fails with its worker, and its full listing reads only unarchived rows', () => {
  const src = rel(READ);
  // no main-thread read after any snapshot worker failure
  assert.doesNotMatch(src, /; reading on the main thread|as before/u);
  const sweep = src.indexOf('sessions.list lifecycle snapshot worker failed; not reading on the main thread');
  assert(sweep > 0);
  assert.match(src.slice(sweep, sweep + 200), /\n\t\t\t\tthrow error;\n\t\t\t\}/u);
  // the gate: a full lifecycle listing without `archived`, switchable
  assert.match(src, /const lifecycleUnarchivedOnly = lifecycleRows && lifecycleUpdatedSince === void 0 && \(p\.archived === void 0 \|\| p\.archived === false\) && process\.env\.OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED !== "0";/u);
  // used by the worker and by the main-thread store load (OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0)
  assert.match(src, /configuredAgentsOnly,\n\t\t\t\t\t\.\.\.lifecycleUnarchivedOnly \? \{ unarchivedOnly: true \} : \{\}\n\t\t\t\t\}\), \{/u);
  assert.match(src, /\.\.\.lifecycleUpdatedSince !== void 0 \? \{ match: \{ updatedSince: lifecycleUpdatedSince \} \} : lifecycleUnarchivedOnly \? \{ match: \{ unarchived: true \} \} : \{\},/u);
  // the lifecycle-snapshot gate still admits only the sweep's parameters (no `archived`)
  const params = src.slice(src.indexOf('const LIFECYCLE_SNAPSHOT_LIST_PARAMS'), src.indexOf(']);', src.indexOf('const LIFECYCLE_SNAPSHOT_LIST_PARAMS')));
  assert.doesNotMatch(params, /archived/u);
});

// The matching reader's unarchived candidates, run as SQL on session_nodes with V's columns, index and triggers.
function schema() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT, entry_json TEXT NOT NULL,
      updated_at INTEGER, archived_at INTEGER, entry_valid INTEGER NOT NULL DEFAULT 0 CHECK (entry_valid IN (-1, 0, 1)));
    CREATE INDEX idx_agent_session_nodes_archived_at ON session_nodes(archived_at, session_key) WHERE archived_at IS NOT NULL;
    CREATE INDEX idx_agent_session_nodes_entry_valid_pending ON session_nodes(session_key) WHERE entry_valid = 0;
    CREATE TRIGGER session_nodes_entry_valid_after_entry_update AFTER UPDATE OF entry_json ON session_nodes
      BEGIN UPDATE session_nodes SET entry_valid = 0 WHERE session_key = NEW.session_key; END;`);
  const write = db.prepare('INSERT INTO session_nodes (session_key, current_session_id, entry_json, updated_at, archived_at, entry_valid) VALUES (?, ?, ?, ?, ?, 1)');
  for (let i = 0; i < 40; i += 1) {
    const archivedAt = i % 4 === 0 ? undefined : 1000 + i;
    write.run(`agent:main:s${String(i).padStart(2, '0')}`, `sid-${i}`, JSON.stringify({ sessionId: `sid-${i}`, updatedAt: i, ...(archivedAt ? { archivedAt } : {}), blob: 'x'.repeat(9000) }), i, archivedAt ?? null);
  }
  // a raw write to an archived row: unvalidated, so its column proves nothing and it must be read
  db.prepare("UPDATE session_nodes SET entry_json = json_set(entry_json, '$.subject', 'raw') WHERE session_key = 'agent:main:s01'").run();
  return db;
}

test('the unarchived candidates are every unarchived or unvalidated row, read from indexes only', () => {
  const src = rel(MATCHING);
  const archivedSql = 'SELECT session_key FROM session_nodes INDEXED BY idx_agent_session_nodes_archived_at WHERE archived_at IS NOT NULL';
  assert(src.includes('SELECT session_key FROM session_nodes INDEXED BY ${ARCHIVED_AT_INDEX} WHERE archived_at IS NOT NULL'));
  assert(src.includes('const ARCHIVED_AT_INDEX = "idx_agent_session_nodes_archived_at";'));
  const db = schema();
  const archived = new Set(db.prepare(archivedSql).all().map((r) => r.session_key));
  const candidates = new Set([
    ...db.prepare('SELECT session_key FROM session_nodes').all().map((r) => r.session_key).filter((k) => !archived.has(k)),
    ...db.prepare('SELECT session_key FROM session_nodes WHERE entry_valid = 0').all().map((r) => r.session_key),
  ]);
  // every row a selection without archived entries keeps (entry.archivedAt undefined) is a candidate, and every row
  // left out is a validated row whose entry is archived
  for (const row of db.prepare('SELECT session_key, entry_json, entry_valid FROM session_nodes').all()) {
    const entry = JSON.parse(row.entry_json);
    if (entry.archivedAt === undefined) assert(candidates.has(row.session_key), row.session_key);
    if (!candidates.has(row.session_key)) assert(row.entry_valid === 1 && entry.archivedAt !== undefined, row.session_key);
  }
  assert(candidates.has('agent:main:s01'));
  assert.equal(candidates.size, 11);
  // no statement reads a table row (entry_json and every column after it live in the row's overflow pages)
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join('; ');
  assert.match(plan(archivedSql), /USING COVERING INDEX idx_agent_session_nodes_archived_at/u);
  assert.match(plan('SELECT session_key FROM session_nodes'), /USING COVERING INDEX sqlite_autoindex_session_nodes_1/u);
  assert.match(plan('SELECT session_key FROM session_nodes WHERE entry_valid = 0'), /USING COVERING INDEX idx_agent_session_nodes_entry_valid_pending/u);
  db.close();
});

test('the matching reader adds the unarchived block after the window block, with a fallback without the index', () => {
  const src = rel(MATCHING);
  const block = src.slice(src.indexOf('if (match.unarchived === true) {'), src.indexOf('if (typeof match.keyFilter === "function")'));
  assert.match(block, /\.get\(ARCHIVED_AT_INDEX\) !== void 0\)/u);
  assert.match(block, /if \(!archived\.has\(row\.session_key\)\) candidates\.add\(row\.session_key\);/u);
  assert.match(block, /\} else collect\(db\.selectFrom\("session_nodes"\)\.select\("session_key"\)\.where\("archived_at", "is", null\)\);/u);
  assert.match(block, /collect\(db\.selectFrom\("session_nodes"\)\.select\("session_key"\)\.where\("entry_valid", "=", 0\)\);/u);
  // the rows are then read exactly as every other match reads them (unchanged code below the candidates)
  assert.equal(src.slice(src.indexOf('const keys = [...candidates].sort(byStoredKey);')), vBytes(MATCHING).slice(vBytes(MATCHING).indexOf('const keys = [...candidates].sort(byStoredKey);')));
});
