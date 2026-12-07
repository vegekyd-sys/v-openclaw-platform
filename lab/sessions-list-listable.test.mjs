// sessions-list-listable: offline checks of the release files and of the patched functions (run in isolation with
// stubs, or as SQL on a schema with V's indexes); V-scale equivalence and timing are in
// lab/candidate/sessions-list-listable-ab.mjs (see lab/sessions-list-listable.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BEFORE, COMBINED, ENV, HANDLER, MARKER, MATCHING, PAGE_TIMEOUT_MS, READ, TOOLS, V_BYTES_DIR, build,
  patchCombinedStore, patchMatching, patchMessageHandler, patchSessionsRead, patchTools,
} from './patch-sessions-list-listable.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/sessions-list-listable.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const vBytes = (name) => fs.readFileSync(path.join(repo, V_BYTES_DIR[name], name), 'utf8');
const rel = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/sessions-list-listable', name), 'utf8');
const NAMES = [MATCHING, COMBINED, READ, HANDLER, TOOLS];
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
const withEnv = async (value, fn) => {
  const old = process.env[ENV];
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
  try {
    return await fn();
  } finally {
    if (old === undefined) delete process.env[ENV];
    else process.env[ENV] = old;
  }
};
const tick = () => new Promise((r) => setImmediate(r));

test('plan replaces V bytes of the five files with reproducible release files', () => {
  assert.deepEqual(plan.files.map((f) => f.target), NAMES.map((n) => `openclaw/dist/${n}`));
  for (const name of NAMES) assert.equal(sha(vBytes(name)), BEFORE[name], `${name}: repository copy is not V's bytes`);
  const built = build(vBytes);
  for (const f of plan.files) {
    const name = f.target.split('/').pop();
    assert.equal(f.before, BEFORE[name]);
    const bytes = fs.readFileSync(path.join(repo, f.source), 'utf8');
    assert.equal(bytes, built[name], `${name} is not reproducible from V's bytes`);
    assert.equal(sha(bytes), f.after);
    assert(bytes.includes(MARKER), `${name} carries no marker`);
    const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: bytes, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  // V's bytes of the four core files are in the source map (the message handler is the npm 2026.9.1 file, unmapped)
  const map = JSON.parse(fs.readFileSync(path.join(repo, 'release/source-map.json'), 'utf8'));
  for (const name of [MATCHING, COMBINED, READ, TOOLS]) assert(map.entries.some((e) => e.path === name && e.sha256 === BEFORE[name]), `${name} before bytes are not in the source map`);
});

test('patches refuse drifted or already patched bytes', () => {
  const patchers = { [MATCHING]: patchMatching, [COMBINED]: patchCombinedStore, [READ]: patchSessionsRead, [HANDLER]: patchMessageHandler, [TOOLS]: patchTools };
  for (const [name, patch] of Object.entries(patchers)) {
    assert.throws(() => patch(''), /anchor not found/u, name);
    assert.throws(() => patch(rel(name)), /already patched/u, name);
  }
  assert.throws(() => build((name) => (name === READ ? `${vBytes(name)}\n` : vBytes(name))), /not V's bytes/u);
});

// ---- 1. matching: the listable candidates, as SQL on session_nodes with V's columns and indexes ----
function schema() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT, entry_json TEXT NOT NULL,
      updated_at INTEGER, archived_at INTEGER, spawned_by TEXT, parent_session_key TEXT,
      entry_valid INTEGER NOT NULL DEFAULT 0 CHECK (entry_valid IN (-1, 0, 1)));
    CREATE INDEX idx_agent_session_nodes_archived_at ON session_nodes(archived_at, session_key) WHERE archived_at IS NOT NULL;
    CREATE INDEX idx_agent_session_nodes_entry_valid_pending ON session_nodes(session_key) WHERE entry_valid = 0;
    CREATE INDEX idx_agent_session_nodes_spawned_by ON session_nodes(spawned_by, session_key);
    CREATE INDEX idx_agent_session_nodes_parent_session_key ON session_nodes(parent_session_key, session_key);
    CREATE TRIGGER session_nodes_entry_valid_after_entry_update AFTER UPDATE OF entry_json ON session_nodes
      BEGIN UPDATE session_nodes SET entry_valid = 0 WHERE session_key = NEW.session_key; END;`);
  const write = db.prepare('INSERT INTO session_nodes (session_key, current_session_id, entry_json, updated_at, archived_at, spawned_by, parent_session_key, entry_valid) VALUES (?, ?, ?, ?, ?, ?, ?, 1)');
  for (let i = 0; i < 60; i += 1) {
    const archivedAt = i % 4 === 0 ? undefined : 1000 + i;
    const parent = i % 7 === 3 ? `agent:main:s${String(i - 3).padStart(2, '0')}` : undefined;
    // a child names its parent in parentSessionKey only (spawnedBy unset) every other time: the column still says so
    const spawnedBy = parent && i % 2 === 0 ? parent : undefined;
    const entry = { sessionId: `sid-${i}`, updatedAt: i, ...(archivedAt ? { archivedAt } : {}), ...(spawnedBy ? { spawnedBy } : {}), ...(parent ? { parentSessionKey: parent } : {}) };
    write.run(`agent:main:s${String(i).padStart(2, '0')}`, `sid-${i}`, JSON.stringify(entry), i, archivedAt ?? null, spawnedBy ?? null, parent ?? null);
  }
  // a raw write to an archived row: unvalidated, so its columns prove nothing and it must be read
  db.prepare("UPDATE session_nodes SET entry_json = json_set(entry_json, '$.subject', 'raw') WHERE session_key = 'agent:main:s01'").run();
  return db;
}

test('the listable candidates are the unarchived ones plus every row with lineage, from indexes only', () => {
  const src = rel(MATCHING);
  assert.match(src, /if \(match\.unarchived === true \|\| match\.listable === true\) \{/u);
  assert.match(src, /if \(match\.listable === true\) \{\n\t\t\t\tcollect\(db\.selectFrom\("session_nodes"\)\.select\("session_key"\)\.where\("spawned_by", "is not", null\)\);\n\t\t\t\tcollect\(db\.selectFrom\("session_nodes"\)\.select\("session_key"\)\.where\("parent_session_key", "is not", null\)\);\n\t\t\t\}/u);
  const db = schema();
  const archived = new Set(db.prepare('SELECT session_key FROM session_nodes INDEXED BY idx_agent_session_nodes_archived_at WHERE archived_at IS NOT NULL').all().map((r) => r.session_key));
  const keys = (sql) => db.prepare(sql).all().map((r) => r.session_key);
  const candidates = new Set([
    ...keys('SELECT session_key FROM session_nodes').filter((k) => !archived.has(k)),
    ...keys('SELECT session_key FROM session_nodes WHERE entry_valid = 0'),
    ...keys('SELECT session_key FROM session_nodes WHERE spawned_by IS NOT NULL'),
    ...keys('SELECT session_key FROM session_nodes WHERE parent_session_key IS NOT NULL'),
  ]);
  // the lineage searches use the lineage indexes (no table rows)
  for (const col of ['spawned_by', 'parent_session_key']) {
    const qp = db.prepare(`EXPLAIN QUERY PLAN SELECT session_key FROM session_nodes WHERE ${col} IS NOT NULL`).all().map((r) => r.detail).join(' ');
    assert.match(qp, new RegExp(`COVERING INDEX idx_agent_session_nodes_${col}`, 'u'), qp);
  }
  // every row left out: archived, validated, no lineage in its entry; so a listing without `archived` drops it and no
  // selected row can name it as a stored child
  const all = db.prepare('SELECT session_key, entry_json, entry_valid FROM session_nodes').all();
  const left = all.filter((r) => !candidates.has(r.session_key));
  assert(left.length > 20 && left.length < all.length);
  for (const r of left) {
    const entry = JSON.parse(r.entry_json);
    assert.equal(r.entry_valid, 1);
    assert(entry.archivedAt !== undefined, r.session_key);
    assert.equal(entry.spawnedBy ?? entry.parentSessionKey, undefined, r.session_key);
  }
  // every archived child with lineage is read; the raw-written row is read
  for (const r of all) {
    const entry = JSON.parse(r.entry_json);
    if (entry.spawnedBy || entry.parentSessionKey) assert(candidates.has(r.session_key), r.session_key);
  }
  assert(candidates.has('agent:main:s01'));
});

// ---- 2. combined store ----
test('the durable snapshot reads listable rows when asked, and the worker request carries listableOnly', () => {
  const src = rel(COMBINED);
  const fields = src.slice(src.indexOf('const LIFECYCLE_SNAPSHOT_ENTRY_FIELDS'), src.indexOf('];', src.indexOf('const LIFECYCLE_SNAPSHOT_ENTRY_FIELDS')) + 2);
  const seen = [];
  const snapshot = new Function('mergeDurableGatewayStores', `${fields}\n${fnText(src, 'function readDurableLifecycleSnapshot(params)')}\nreturn readDurableLifecycleSnapshot;`)(
    (params) => { seen.push(params.match); });
  snapshot({ cfg: {}, durableTargets: [], listableOnly: true, allFields: true });
  snapshot({ cfg: {}, durableTargets: [], unarchivedOnly: true });
  snapshot({ cfg: {}, durableTargets: [], allFields: true });
  assert.deepEqual(seen, [{ listable: true }, { unarchived: true }, undefined]);
  const fn = fnText(src, 'function readCombinedLifecycleSnapshotInWorker(cfg, opts = {})');
  assert.match(fn, /\.\.\.opts\.listableOnly === true \? \{ listableOnly: true \} : \{\}/u);
});

// ---- 3. sessions-read ----
function listSnapshotReader(readWorker) {
  const src = rel(READ);
  const head = src.slice(src.indexOf('const LIST_SNAPSHOT_WORKER_TIMEOUT_MS'), src.indexOf('async function readListSnapshotInWorker'));
  return new Function('readCombinedLifecycleSnapshotInWorker', 'measureDiagnosticsTimelineSpan', 'formatErrorMessage', 'process',
    `${head}\n${fnText(src, 'async function readListSnapshotInWorker(cfg, request, warn, abandoned = () => false)')}\nreturn { readListSnapshotInWorker, SessionsListAbandonedError, listSnapshotQueues };`)(
    readWorker, (_name, fn) => fn(), (e) => String(e?.message ?? e), process);
}
function controlledWorker() {
  const calls = [];
  const readWorker = (_cfg, opts) => new Promise((resolve, reject) => { calls.push({ opts, resolve, reject }); });
  return { calls, readWorker };
}

test('listings that arrive during a read share the next read, which reads listable rows only', () => withEnv(undefined, async () => {
  const { calls, readWorker } = controlledWorker();
  const { readListSnapshotInWorker: read, listSnapshotQueues } = listSnapshotReader(readWorker);
  const first = read({}, { archived: false }, () => {});
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].opts, { agentId: undefined, configuredAgentsOnly: false, allFields: true, listableOnly: true, timeoutMs: 3e5 });
  const rest = [read({}, {}, () => {}), read({}, { archived: false }, () => {}), read({}, {}, () => {})];
  await tick();
  assert.equal(calls.length, 1, 'no second read while the first runs');
  calls[0].resolve({ n: 1 });
  assert.deepEqual(await first, { n: 1 });
  await tick();
  assert.equal(calls.length, 2, 'the three waiting listings share one read');
  calls[1].resolve({ n: 2 });
  assert.deepEqual(await Promise.all(rest), [{ n: 2 }, { n: 2 }, { n: 2 }]);
  assert.equal(listSnapshotQueues.size, 0);
  // archived listings read every row, in their own queue
  const archived = read({}, { archived: true }, () => {});
  const all = read({}, { archived: 'all' }, () => {});
  await tick();
  assert.equal(calls.length, 3, 'archived true and "all" share a queue and a batch');
  assert.equal(calls[2].opts.listableOnly, undefined);
  calls[2].resolve({ n: 3 });
  assert.deepEqual(await Promise.all([archived, all]), [{ n: 3 }, { n: 3 }]);
}));

test('a batch whose callers are all gone does not read; one caller still waiting keeps it', () => withEnv(undefined, async () => {
  const { calls, readWorker } = controlledWorker();
  const { readListSnapshotInWorker: read, SessionsListAbandonedError } = listSnapshotReader(readWorker);
  const warns = [];
  const first = read({}, {}, (m) => warns.push(m));
  await tick();
  const goneA = read({}, {}, (m) => warns.push(m), () => true);
  const goneB = read({}, {}, (m) => warns.push(m), () => true);
  calls[0].resolve({ n: 1 });
  await first;
  await assert.rejects(goneA, (e) => e instanceof SessionsListAbandonedError);
  await assert.rejects(goneB, (e) => e instanceof SessionsListAbandonedError);
  assert.equal(calls.length, 1, 'the abandoned batch did not start a read');
  assert.deepEqual(warns, [], 'abandonment is not a worker failure');
  // mixed batch
  const lead = read({}, {}, () => {});
  await tick();
  const gone = read({}, {}, () => {}, () => true);
  const stays = read({}, {}, () => {}, () => false);
  calls[1].resolve({ n: 2 });
  await lead;
  await tick();
  assert.equal(calls.length, 3);
  calls[2].resolve({ n: 3 });
  assert.deepEqual(await Promise.all([gone, stays]), [{ n: 3 }, { n: 3 }]);
  // a worker failure still fails every listing of the batch with the warn line
  const failing = read({}, {}, (m) => warns.push(m));
  await tick();
  calls[3].reject(new Error('lifecycle snapshot worker timed out after 300000 ms'));
  await assert.rejects(failing, /timed out/u);
  assert.deepEqual(warns, ['sessions.list snapshot worker failed; not reading on the main thread: lifecycle snapshot worker timed out after 300000 ms']);
}));

test('with the switch off every listing reads every row, one read per request, abandoned or not', () => withEnv('0', async () => {
  const { calls, readWorker } = controlledWorker();
  const { readListSnapshotInWorker: read } = listSnapshotReader(readWorker);
  const first = read({}, {}, () => {});
  await tick();
  const others = [read({}, {}, () => {}, () => true), read({}, {}, () => {})];
  calls[0].resolve({ n: 1 });
  await first;
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].opts.listableOnly, undefined);
  calls[1].resolve({ n: 2 });
  await tick();
  assert.equal(calls.length, 3);
  calls[2].resolve({ n: 3 });
  assert.deepEqual(await Promise.all(others), [{ n: 2 }, { n: 3 }]);
  assert(calls.every((c) => c.opts.listableOnly === undefined));
}));

function cachedResponder() {
  const src = rel(READ);
  const head = src.slice(src.indexOf('const LIST_SNAPSHOT_WORKER_TIMEOUT_MS'), src.indexOf('async function readListSnapshotInWorker'));
  const state = { completed: new Map(), inFlight: new Map() };
  return new Function('sessionListWorkKey', 'sessionListState', 'readSessionListFence', 'matchesSessionListFence', 'resolveSessionListExpiration',
    'rememberCompletedSessionList', 'errorShape', 'ErrorCodes', 'process',
    `${head}\n${fnText(src, 'async function respondWithCachedSessionList(params)')}\nreturn { respondWithCachedSessionList, SessionsListAbandonedError };`)(
    (request) => JSON.stringify(request), () => state, () => ({ v: 1 }), () => true, () => null, () => {},
    (code, message) => ({ code, message }), { UNAVAILABLE: 'UNAVAILABLE' }, process);
}

test('callers sharing an in-flight listing count together; an abandoned listing answers UNAVAILABLE', () => withEnv(undefined, async () => {
  const { respondWithCachedSessionList: respond, SessionsListAbandonedError } = cachedResponder();
  const warns = [];
  const context = { logGateway: { warn: (m) => warns.push(m) } };
  let seen;
  let finish;
  const run = (abandoned) => { seen = abandoned; return new Promise((resolve, reject) => { finish = { resolve, reject }; }); };
  const a = new AbortController();
  const b = new AbortController();
  const answers = [];
  const one = respond({ request: { limit: 1 }, context, run, signal: a.signal, respond: (...r) => answers.push(['a', ...r]) });
  await tick();
  const two = respond({ request: { limit: 1 }, context, run: () => assert.fail('joined listing ran again'), signal: b.signal, respond: (...r) => answers.push(['b', ...r]) });
  await tick();
  assert.equal(seen(), false);
  a.abort();
  assert.equal(seen(), false, 'one caller still waits');
  b.abort();
  assert.equal(seen(), true);
  finish.reject(new SessionsListAbandonedError());
  await Promise.all([one, two]);
  const msg = 'sessions.list abandoned: every caller went away before the listing finished';
  assert.deepEqual(answers, [['a', false, undefined, { code: 'UNAVAILABLE', message: msg }], ['b', false, undefined, { code: 'UNAVAILABLE', message: msg }]]);
  assert.deepEqual(warns, [msg, msg]);
  // other errors still throw; a caller without a signal never counts as gone
  const three = respond({ request: { limit: 2 }, context, run: (abandoned) => { seen = abandoned; return Promise.reject(new Error('boom')); }, respond: () => {} });
  await assert.rejects(three, /boom/u);
  assert.equal(seen(), false);
  // switch off: an aborted caller is never gone
  await withEnv('0', async () => {
    const c = new AbortController();
    c.abort();
    await respond({ request: { limit: 3 }, context, run: (abandoned) => { seen = abandoned; return Promise.resolve({ sessions: [] }); }, signal: c.signal, respond: () => {} });
    assert.equal(seen(), false);
  });
}));

test('sessions.list passes its signal, asks the worker with `archived`, and stops before its main-thread rows when abandoned', () => {
  const src = rel(READ);
  assert.match(src, /"sessions\.list": async \(\{ params, respond, client, context, signal \}\) => \{/u);
  assert.match(src, /const run = \(abandoned = \(\) => false\) => measureDiagnosticsTimelineSpan\("gateway\.sessions\.list"/u);
  assert.match(src, /durableSnapshot = await readListSnapshotInWorker\(cfg, \{\n\t\t\t\t\tagentId: p\.agentId,\n\t\t\t\t\tconfiguredAgentsOnly,\n\t\t\t\t\tarchived: p\.archived\n\t\t\t\t\}, \(message\) => context\.logGateway\?\.warn\?\.\(message\), abandoned\);\n\t\t\t\t\/\/ [^\n]*\n\t\t\t\tif \(abandoned\(\)\) throw new SessionsListAbandonedError\(\);/u);
  assert.match(src, /\t\t\trequest: p,\n\t\t\trespond,\n\t\t\trun,\n\t\t\tsignal\n\t\t\}\);/u);
  // one call site: the sharing retries reuse the loaded store or run listVisibleSessions again (same `abandoned`)
  assert.equal((src.match(/readListSnapshotInWorker\(/gu) ?? []).length, 2);
});

// ---- 4. message handler ----
test('a sessions.list request is cancelled when its ws connection closes (switchable)', () => {
  const src = rel(HANDLER);
  const line = src.split('\n').find((l) => l.includes('const requestController = '));
  const cond = line.slice(line.indexOf('= ') + 2, line.lastIndexOf(' ? new AbortController()'));
  const cancels = (method, env, cli = false) => withEnvSync(env, () => new Function('req', 'client', 'GATEWAY_CLIENT_IDS', 'GATEWAY_CLIENT_MODES', 'process', `return Boolean(${cond});`)(
    { method }, { connect: { client: cli ? { id: 'cli', mode: 'cli' } : { id: 'x', mode: 'y' } } }, { CLI: 'cli' }, { CLI: 'cli' }, process));
  assert.equal(cancels('sessions.list'), true);
  assert.equal(cancels('sessions.list', '0'), false);
  assert.equal(cancels('sessions.companion.ask', '0'), true);
  assert.equal(cancels('node.invoke', undefined, true), true);
  assert.equal(cancels('node.invoke'), false);
  assert.equal(cancels('sessions.search'), false);
  assert.match(src, /\.\.\.requestController \? \{ signal: requestController\.signal \} : \{\}/u);
});
function withEnvSync(value, fn) {
  const old = process.env[ENV];
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
  try {
    return fn();
  } finally {
    if (old === undefined) delete process.env[ENV];
    else process.env[ENV] = old;
  }
}

// ---- 5. tool ----
test('the sessions_list tool pages wait 60 s (switchable), other calls keep their timeouts', () => {
  const src = rel(TOOLS);
  assert.equal(PAGE_TIMEOUT_MS, 60_000);
  assert.match(src, /\nconst SESSIONS_LIST_PAGE_TIMEOUT_MS = 60000;\n/u);
  assert.match(src, /const page = await gatewayCall\(\{\n\t\t\t\t\tmethod: "sessions\.list",\n\t\t\t\t\t\.\.\.process\.env\.OPENCLAW_V_SESSIONS_LIST_LISTABLE !== "0" \? \{ timeoutMs: SESSIONS_LIST_PAGE_TIMEOUT_MS \} : \{\},\n\t\t\t\t\tparams: \{/u);
  assert.equal((src.match(/SESSIONS_LIST_PAGE_TIMEOUT_MS/gu) ?? []).length, 2);
  // the only other change to the file is the comment block
  const before = vBytes(TOOLS);
  assert.equal(src.replace(/\/\/ sessions-list-listable-v1:[^\n]*\n\/\/[^\n]*\nconst SESSIONS_LIST_PAGE_TIMEOUT_MS = 60000;\n/u, '').replace(/\t\t\t\t\t\.\.\.process\.env\.OPENCLAW_V_SESSIONS_LIST_LISTABLE !== "0" \? \{ timeoutMs: SESSIONS_LIST_PAGE_TIMEOUT_MS \} : \{\},\n/u, ''), before);
});
