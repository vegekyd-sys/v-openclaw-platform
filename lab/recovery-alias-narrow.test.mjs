// recovery-alias-narrow: offline checks of the release files and of the patched functions (run in isolation with
// stubs, or as SQL on a schema with V's indexes). The source change and its tests are on openclaw-versa
// (main-session-recovery-alias-narrow.test.ts); V-scale timing and A/B equivalence are in
// lab/candidate/recovery-alias-narrow-ab.mjs (see lab/recovery-alias-narrow.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ACCESSOR, BEFORE, ENV, MARKER, MARKING, STORE, V_BYTES_DIR, build, patchAccessor, patchMarking, patchStore,
} from './patch-recovery-alias-narrow.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/recovery-alias-narrow.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const vBytes = (name) => fs.readFileSync(path.join(repo, V_BYTES_DIR[name], name), 'utf8');
const rel = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/recovery-alias-narrow', name), 'utf8');
const NAMES = [ACCESSOR, STORE, MARKING];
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

test('plan replaces V bytes of the three files with reproducible release files', () => {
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
  // V's session-accessor bytes are mapped (lifecycle-stall); the store and the marker are the npm 2026.9.1 files
  const map = JSON.parse(fs.readFileSync(path.join(repo, 'release/source-map.json'), 'utf8'));
  assert(map.entries.some((e) => e.path === ACCESSOR && e.sha256 === BEFORE[ACCESSOR]), 'session-accessor before bytes are not in the source map');
  for (const f of plan.files) {
    const name = f.target.split('/').pop();
    assert(map.entries.some((e) => e.path === name && e.sha256 === f.after && /^versa:[0-9a-f]{7,40}$/u.test(e.source)), `${name} release bytes are not mapped to a versa commit`);
  }
});

test('patches refuse drifted or already patched bytes', () => {
  const patchers = { [ACCESSOR]: patchAccessor, [STORE]: patchStore, [MARKING]: patchMarking };
  for (const [name, patch] of Object.entries(patchers)) {
    assert.throws(() => patch(''), /anchor not found/u, name);
    assert.throws(() => patch(rel(name)), /already patched/u, name);
  }
  assert.throws(() => build((name) => (name === STORE ? `${vBytes(name)}\n` : vBytes(name))), /not V's bytes/u);
});

// ---- 1. session-accessor: the candidate keys, as SQL on session_nodes with V's index ----
function schema() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT NOT NULL, entry_json TEXT NOT NULL);
    CREATE INDEX idx_agent_session_nodes_current_session_id ON session_nodes(current_session_id);`);
  const write = db.prepare('INSERT INTO session_nodes (session_key, current_session_id, entry_json) VALUES (?, ?, ?)');
  for (let i = 0; i < 1500; i += 1) write.run(`agent:main:s${String(i).padStart(4, '0')}`, `sid-${i}`, JSON.stringify({ sessionId: `sid-${i}` }));
  // two keys of one session (a moved key whose old row is still there)
  write.run('agent:main:moved', 'sid-7', JSON.stringify({ sessionId: 'sid-7' }));
  return db;
}

function candidateReader(db) {
  const src = rel(ACCESSOR);
  const queries = [];
  // the dist's query builder, reduced to the one query the helper builds; executed as SQL on the schema above
  const getSessionKysely = () => ({
    selectFrom: (table) => ({
      select: (column) => ({
        where: (field, op, values) => {
          assert.deepEqual([table, column, field, op], ['session_nodes', 'session_key', 'current_session_id', 'in']);
          queries.push(values.length);
          return { sql: `SELECT session_key FROM session_nodes WHERE current_session_id IN (${values.map(() => '?').join(',')})`, values };
        },
      }),
    }),
  });
  const executeSqliteQuerySync = (handle, query) => ({ rows: handle.prepare(query.sql).all(...query.values) });
  const uniqueStrings = (values) => [...new Set(values)];
  const head = src.slice(src.indexOf('const ALIAS_CANDIDATE_ID_CHUNK'), src.indexOf('function readAliasCandidateSessionKeys'));
  const read = new Function('getSessionKysely', 'executeSqliteQuerySync', 'uniqueStrings', `${head}\n${fnText(src, 'function readAliasCandidateSessionKeys(database, candidates)')}\nreturn { readAliasCandidateSessionKeys, aliasCandidateNarrowingEnabled };`)(
    getSessionKysely, executeSqliteQuerySync, uniqueStrings);
  return { ...read, queries, database: { db } };
}

test('alias candidates are the given keys plus every row of the given session ids, from the current_session_id index', () => {
  const db = schema();
  const { readAliasCandidateSessionKeys, queries, database } = candidateReader(db);
  const keys = readAliasCandidateSessionKeys(database, { sessionKeys: ['agent:main:target', '', 'agent:main:target'], sessionIds: ['sid-7', 'sid-12', 'sid-7', '', 'sid-missing'] });
  assert.deepEqual(keys.toSorted(), ['agent:main:moved', 'agent:main:s0007', 'agent:main:s0012', 'agent:main:target']);
  assert.deepEqual(queries, [3]);
  const qp = db.prepare('EXPLAIN QUERY PLAN SELECT session_key FROM session_nodes WHERE current_session_id IN (?, ?)').all().map((r) => r.detail).join(' ');
  assert.match(qp, /USING INDEX idx_agent_session_nodes_current_session_id/u, qp);
  // ids are looked up in chunks of 500 bound parameters
  const many = Array.from({ length: 1200 }, (_, i) => `sid-${i}`);
  queries.length = 0;
  assert.equal(readAliasCandidateSessionKeys(database, { sessionKeys: [], sessionIds: many }).length, 1201);
  assert.deepEqual(queries, [500, 500, 200]);
  // no ids: no query
  queries.length = 0;
  assert.deepEqual(readAliasCandidateSessionKeys(database, { sessionKeys: ['agent:main:x'], sessionIds: [] }), ['agent:main:x']);
  assert.deepEqual(queries, []);
});

test('only a whole-store selection with aliasCandidates is narrowed; the switch restores the whole read', async () => {
  const src = rel(ACCESSOR);
  const selection = ' : Object.keys(readSessionEntryStore(database, params.aliasCandidates && aliasCandidateNarrowingEnabled() ? { sessionKeys: readAliasCandidateSessionKeys(database, params.aliasCandidates()) } : {})).map((sessionKey) => ({ sessionKey }));';
  assert.equal(src.split(selection).length, 2);
  // the narrowed read is the whole-store branch only: explicit sessionKeys and statuses keep their own reads
  const fn = fnText(src, 'async function applySqliteSessionEntryReplacementProjection(params, normalize)');
  assert(fn.includes(selection), 'the whole-store selection moved out of the replacement projection');
  assert.equal(vBytes(ACCESSOR).split(' : Object.keys(readSessionEntryStore(database)).map((sessionKey) => ({ sessionKey }));').length, 2);
  // options pass through unchanged: applySessionEntryReplacements forwards params to the projection
  assert.match(src, /async function applySessionEntryReplacements\(params\) \{/u);
  const { aliasCandidateNarrowingEnabled } = candidateReader(schema());
  assert.equal(await withEnv(undefined, () => aliasCandidateNarrowingEnabled()), true);
  assert.equal(await withEnv('1', () => aliasCandidateNarrowingEnabled()), true);
  assert.equal(await withEnv('0', () => aliasCandidateNarrowingEnabled()), false);
});

// ---- 2. recovery store: which selection each command asks for ----
function commitWithStubs() {
  const src = rel(STORE);
  const calls = [];
  const applySessionEntryReplacements = async (params) => {
    calls.push(params);
    return { transition: { kind: 'no_change' } };
  };
  const commit = new Function('applySessionEntryReplacements', 'getAgentEventLifecycleGeneration', 'transitionMainSessionRecovery', 'matchesReservation', 'currentGenerationRequiredBy',
    `${fnText(src, 'async function commitMainSessionRecovery(params)')}\nreturn commitMainSessionRecovery;`)(
    applySessionEntryReplacements, () => 'gen', () => ({ kind: 'no_change' }), () => false, () => undefined);
  return { commit, calls };
}

test('an alias scan reads the target key plus the command session ids; keyed commands keep their key', async () => {
  const { commit, calls } = commitWithStubs();
  const target = { sessionKey: 'agent:main:t', storePath: '/s' };
  const claim = { cycleId: 'c', lifecycleGeneration: 'gen', claimId: 'k', sessionId: 'claim-sid', sessionKey: 'agent:main:t' };
  const reservation = { sessionId: 'res-sid', cycleId: 'c', lifecycleGeneration: 'gen', runId: 'r', attempt: 1 };
  const cases = [
    [{ command: { kind: 'release_foreground', claim }, target }, ['claim-sid']],
    [{ command: { kind: 'validate_foreground', claim }, target }, ['claim-sid']],
    [{ command: { kind: 'admit_recovery', sessionId: 'adm-sid', runId: 'r', lifecycleGeneration: 'gen' }, target }, ['adm-sid']],
    [{ command: { kind: 'validate_recovery', sessionId: 'adm-sid', runId: 'r', lifecycleGeneration: 'gen' }, target }, ['adm-sid']],
    [{ command: { kind: 'cancel_reservation', reservation }, target }, ['res-sid']],
    [{ command: { kind: 'abandon_reservation', reservation }, target }, ['res-sid']],
    [{ command: { kind: 'inspect', lifecycleGeneration: 'gen', sessionKey: 'agent:main:t' }, scanAliases: true, expectedSessionId: 'exp-sid', target }, ['exp-sid']],
    [{ command: { kind: 'claim_foreground', sessionId: 'own-sid', sessionKey: 'agent:main:t', cycleId: 'c', claimId: 'k', lifecycleGeneration: 'gen' }, scanAliases: true, target }, ['own-sid']],
  ];
  for (const [params, ids] of cases) {
    calls.length = 0;
    await commit(params);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].sessionKeys, undefined, params.command.kind);
    assert.deepEqual(calls[0].aliasCandidates(), { sessionKeys: ['agent:main:t'], sessionIds: ids }, params.command.kind);
  }
  for (const params of [
    { command: { kind: 'inspect', lifecycleGeneration: 'gen', sessionKey: 'agent:main:t' }, expectedSessionId: 'exp-sid', target },
    { command: { kind: 'claim_foreground', sessionId: 'own-sid', sessionKey: 'agent:main:t', cycleId: 'c', claimId: 'k', lifecycleGeneration: 'gen' }, target },
    { command: { kind: 'prepare_attempt' }, target },
  ]) {
    calls.length = 0;
    await commit(params);
    assert.deepEqual(calls[0].sessionKeys, ['agent:main:t'], params.command.kind);
    assert.equal(calls[0].aliasCandidates, undefined, params.command.kind);
  }
});

// ---- 3. the shutdown restart marker ----
test('the restart marker narrows to active runs and this scope\'s admissions, read when the store is read', () => {
  const src = rel(MARKING);
  assert.match(fnText(src, 'async function markRecoveryStore(params)'), /storePath: params\.storePath,\n\t\taliasCandidates: params\.aliasCandidates,\n\t\tstatuses: params\.statuses,/u);
  const fn = fnText(src, 'async function markRestartAbortedMainSessions(params)');
  const lambda = /aliasCandidates: \(\) => \{\n\t+const admitted = \[\.\.\.collectActiveSessionWorkAdmissions\(\)\.get\(storePath\.trim\(\)\) \?\? \[\]\];\n\t+return \{\n\t+sessionKeys: \[\.\.\.activeRuns\.map\(\(run\) => run\.sessionKey\), \.\.\.admitted\],\n\t+sessionIds: admitted\n\t+\};\n\t+\},/u;
  assert.match(fn, lambda);
  // run the lambda as the dist builds it: a scope's admission identities are keys and ids; other scopes are ignored
  const body = /aliasCandidates: (\(\) => \{[\s\S]*?\n\t+\}),\n/u.exec(fn)[1];
  const activeRuns = [{ sessionKey: 'agent:main:a' }, { sessionKey: 'agent:main:b' }];
  const admissions = new Map([['/s/one', new Set(['sid-x', 'agent:main:y'])], ['/s/two', new Set(['sid-other'])]]);
  const make = new Function('activeRuns', 'storePath', 'collectActiveSessionWorkAdmissions', `return ${body};`);
  assert.deepEqual(make(activeRuns, ' /s/one ', () => admissions)(), { sessionKeys: ['agent:main:a', 'agent:main:b', 'sid-x', 'agent:main:y'], sessionIds: ['sid-x', 'agent:main:y'] });
  assert.deepEqual(make([], '/s/three', () => admissions)(), { sessionKeys: [], sessionIds: [] });
  // the startup orphan marker keeps its own statuses read (no aliasCandidates)
  assert(!fnText(src, 'async function markStartupOrphanedMainSessionsForRecovery(params)').includes('aliasCandidates'));
});
