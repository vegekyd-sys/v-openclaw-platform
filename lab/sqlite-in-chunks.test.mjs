import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BEFORE, CHUNK, FILE, MARKER, build, patchTranscriptState, sha256 } from './patch-sqlite-in-chunks.mjs';

const BASE = `lab/release-files/workboard-full-sweep/${FILE}`;
const OUT = `lab/release-files/sqlite-in-chunks/${FILE}`;
const PLAN = 'lab/sqlite-in-chunks.plan.json';
const SQLITE_MAX_VARIABLE_NUMBER = 32766;

test('release file is the patch of V live bytes and the plan matches', () => {
  const base = fs.readFileSync(BASE, 'utf8');
  assert.equal(sha256(base), BEFORE);
  const built = build(() => base)[FILE];
  assert.equal(fs.readFileSync(OUT, 'utf8'), built);
  const plan = JSON.parse(fs.readFileSync(PLAN, 'utf8'));
  assert.deepEqual(plan.files, [{ source: OUT, target: `openclaw/dist/${FILE}`, before: BEFORE, after: sha256(built) }]);
  assert.ok(built.includes(MARKER));
  assert.throws(() => patchTranscriptState(built), /Already patched/);
  assert.throws(() => patchTranscriptState(base.replace('if (sessionKeys) query = query.where("session_key", "in", sessionKeys);', '')), /anchor drift/);
});

// Pull a top-level function's source out of the bundle (balanced braces).
function extract(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw Error(`unbalanced ${name}`);
}

// A query builder over in-memory rows that binds parameters the way SQLite does: one per IN value, and it
// refuses a statement with more than SQLITE_MAX_VARIABLE_NUMBER of them.
function fakeDb(tables) {
  const statements = [];
  const builder = (table, filters = [], order = []) => ({
    selectAll: () => builder(table, filters, order),
    where: (column, op, values) => builder(table, [...filters, { column, op, values }], order),
    orderBy: (column) => builder(table, filters, [...order, column]),
    run() {
      const bound = filters.reduce((sum, filter) => sum + filter.values.length, 0);
      statements.push(bound);
      if (bound > SQLITE_MAX_VARIABLE_NUMBER) throw Error('too many SQL variables');
      let rows = tables[table].filter((row) => filters.every((f) => f.values.includes(row[f.column])));
      if (order.length) rows = rows.toSorted((a, b) => { for (const c of order) { if (a[c] < b[c]) return -1; if (a[c] > b[c]) return 1; } return 0; });
      return { rows };
    },
  });
  const kysely = { selectFrom: (table) => builder(table) };
  return { kysely, statements };
}

function load(source, fake) {
  const body = [
    extract(source, 'participantRecordsBySessionKey'),
    source.includes('function readParticipantRowsInto(') ? extract(source, 'readParticipantRowsInto') : '',
    extract(source, 'readSessionEntriesByStatus'),
  ].join('\n');
  return new Function('tableExists', 'getSessionKysely', 'getNodeSqliteKysely', 'executeSqliteQuerySync', 'readParticipantIdentity', 'parseSessionEntryJson',
    `${body}\nreturn { participantRecordsBySessionKey, readSessionEntriesByStatus };`)(
    () => true, () => fake.kysely, () => fake.kysely, (_db, query) => query.run(),
    (namespace, actor) => `${namespace}:${actor}`, (row) => JSON.parse(row.entry_json));
}

function fixture(keyCount) {
  const keys = Array.from({ length: keyCount }, (_, i) => `agent:main:k-${String(i).padStart(6, '0')}`);
  const participants = [];
  for (const [i, key] of keys.entries()) if (i % 997 === 0) {
    participants.push({ session_key: key, identity_namespace: 'profile', actor_id: `b-${i}`, contribution_count: 1, first_prompted_at: 20, last_prompted_at: 20 });
    participants.push({ session_key: key, identity_namespace: 'profile', actor_id: `a-${i}`, contribution_count: 2, first_prompted_at: 10, last_prompted_at: 30 });
  }
  const nodes = keys.filter((_, i) => i % 1013 === 0).map((key, i) => ({ session_key: key, status: i % 2 ? 'running' : 'done', entry_json: JSON.stringify({ sessionId: key }) }));
  return { keys, tables: { session_participants: participants, session_nodes: nodes } };
}

test('V live bytes fail past 32,766 keys; the patch reads every key in 500-key statements with the same result', () => {
  const base = fs.readFileSync(BASE, 'utf8');
  const patched = fs.readFileSync(OUT, 'utf8');
  const { keys, tables } = fixture(33_665);

  const before = load(base, fakeDb(tables));
  assert.throws(() => before.participantRecordsBySessionKey({}, keys), /too many SQL variables/);
  assert.throws(() => before.readSessionEntriesByStatus({ db: {} }, ['running'], keys), /too many SQL variables/);

  const fake = fakeDb(tables);
  const after = load(patched, fake);
  const records = after.participantRecordsBySessionKey({}, [...keys, ...keys.slice(0, 10)]);
  assert.ok(Math.max(...fake.statements) <= CHUNK);
  // Same result as the unpatched code on a store small enough for one statement, key by key.
  const small = fixture(2_000);
  const reference = load(base, fakeDb(small.tables)).participantRecordsBySessionKey({}, small.keys);
  const chunked = load(patched, fakeDb(small.tables)).participantRecordsBySessionKey({}, small.keys);
  assert.deepEqual([...chunked].toSorted(), [...reference].toSorted());
  assert.equal(records.size, tables.session_participants.length / 2);
  assert.deepEqual(records.get(keys[0]).map((p) => p.identity), ['profile:a-0', 'profile:b-0']);
  // No key list reads the whole table as before.
  assert.equal(after.participantRecordsBySessionKey({}).size, records.size);

  const running = after.readSessionEntriesByStatus({ db: {} }, ['running'], keys);
  assert.deepEqual(running.map((r) => r.sessionKey), tables.session_nodes.filter((n) => n.status === 'running').map((n) => n.session_key).toSorted());
  const refRunning = load(base, fakeDb(small.tables)).readSessionEntriesByStatus({ db: {} }, ['running', 'done'], small.keys);
  assert.deepEqual(load(patched, fakeDb(small.tables)).readSessionEntriesByStatus({ db: {} }, ['running', 'done'], small.keys), refRunning);
  assert.equal(after.readSessionEntriesByStatus({ db: {} }, ['running']).length, running.length);
});
