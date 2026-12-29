import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SLOT_SUPERSET_SQL } from '../patch-workboard-dispatch-slots.mjs';
import { INDEX_SQL } from '../patch-workboard-hotpath-index.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read('../release-files/workboard-list-page/sqlite-store-CH-caj1l.js');
const add = read('add.sql');
const rollback = read('rollback.sql');
const name = 'workboard_cards_owner_slots_v1';
const list = `SELECT * FROM workboard_cards WHERE ${SLOT_SUPERSET_SQL} ORDER BY created_at ASC, id ASC`;
const claim = `SELECT * FROM workboard_cards WHERE id <> ? AND ${SLOT_SUPERSET_SQL}`;

// Exercise the released store, supplying only the external functions on our path.
// Schema bootstrap, host connection policy and the logger are outside the test.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-slots-'));
  const path = join(dir, 'synthetic.sqlite');
  const db = new DatabaseSync(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const timing = {};
  function timed(key, fn) {
    const start = performance.now();
    try { return fn(); } finally { timing[key] = +(performance.now() - start).toFixed(3); }
  }
  function transaction(conn, fn) {
    timed('begin', () => conn.exec('BEGIN IMMEDIATE'));
    try {
      const result = timed('hold', fn);
      timed('commit', () => conn.exec('COMMIT'));
      return result;
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }
  const load = new Function('runSqliteImmediateTransactionSync', 'isRecord', 'isFutureDateTimestampMs',
    source.slice(source.indexOf('const POSITION_STEP'), source.indexOf('var WorkboardSqliteBoardStore')) +
    '\nreturn { schema: WORKBOARD_SCHEMA_SQL, Store: WorkboardSqliteCardStore };');
  const { schema, Store } = load(transaction, x => x != null && typeof x === 'object',
    (v, { nowMs }) => Number.isFinite(v) && v > nowMs);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  db.exec(schema);
  assert.ok(source.includes(JSON.stringify(INDEX_SQL)));
  db.exec(INDEX_SQL);
  const store = new Store({
    exec: sql => db.exec(sql),
    prepare(sql) {
      const stmt = db.prepare(sql);
      if (sql !== list && sql !== claim) return stmt;
      return { all: (...args) => timed(sql === list ? 'listSQL' : 'claimSQL', () => stmt.all(...args)) };
    },
  });
  const insert = db.prepare(`INSERT INTO workboard_cards
    (id, board_id, title, priority, position, created_at, updated_at, status, archived_at,
     execution_status, claim_json, agent_id, notes)
    VALUES (?, 'default', 't', 'normal', 1, ?, 1, ?, ?, ?, ?, 'a', ?)`);
  const seed = (id, status, archived = null, exec = null, token = null, notes = null, at = 1) =>
    insert.run(id, at, status, archived, exec, token, notes);
  const next = { version: 1, card: { id: 'target', title: 't', priority: 'normal', position: 1,
    status: 'running', agentId: 'a', createdAt: 1, updatedAt: 2, labels: [] } };
  const take = () => store.claimIfOwnerAvailable('target', next, 1, 'a', 100);
  return { db, store, seed, take, timing, path };
}

test('same candidate rows, order, membership changes and plans with the two existing indexes', t => {
  const { db, seed } = fixture(t);
  assert.ok(source.includes(list) && source.includes(claim));
  assert.ok(add.replace(/\s+/g, ' ').includes('WHERE ' + SLOT_SUPERSET_SQL + ';'));
  let n = 0;
  for (const state of ['ready', 'running', 'done', 'blocked'])
    for (const archived of [null, 0, 4])
      for (const exec of [null, 'running', 'done'])
        for (const token of [null, '{}', '{"expiresAt":200}'])
          seed('c' + n++, state, archived, exec, token, null, n % 7);
  seed('target', 'running');
  const plans = () => [list, claim].map(q =>
    db.prepare('EXPLAIN QUERY PLAN ' + q).all(...(q === list ? [] : ['target'])).map(x => x.detail).join(' '));
  const rows = () => [db.prepare(list).all(), db.prepare(claim).all('target').map(x => x.id).sort()];
  const before = rows();
  assert.ok(before[0].length > 1 && before[0].length === before[1].length + 1);
  const original = plans();
  assert.match(original[0], /lifecycle_link_idx/);
  assert.equal(original[1], 'SCAN workboard_cards');
  db.exec(add);
  assert.throws(() => db.exec(add), /already exists/);
  for (const plan of plans()) {
    assert.ok(plan.includes(name), plan);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
  }
  assert.deepEqual(rows(), before);
  db.exec("UPDATE workboard_cards SET archived_at=10 WHERE id='target'");
  assert.ok(!rows()[0].some(x => x.id === 'target'));
  db.exec("UPDATE workboard_cards SET archived_at=0 WHERE id='target'");
  assert.deepEqual(rows()[0].map(x => x.id), before[0].map(x => x.id));
  db.exec(rollback);
  assert.deepEqual(plans(), original);
});

test('owner cap, competing writer, stale update and successful claim', async t => {
  const { db, seed, path, take, store } = fixture(t);
  seed('target', 'ready');
  for (let i = 0; i < 36; ++i) seed('busy' + i, 'running');
  assert.equal(await take(), 'owner_busy');
  db.exec(add);
  assert.equal(await take(), 'owner_busy');
  const other = new DatabaseSync(path);
  try {
    other.exec("BEGIN IMMEDIATE; UPDATE workboard_cards SET status='done' WHERE id='busy0'");
    await assert.rejects(take(), /locked/);
    other.exec('COMMIT');
  } finally { other.close(); }
  assert.equal(await take(), 'updated');
  assert.equal(await take(), 'conflict');
  assert.equal((await store.listOwnerSlotCandidates()).length, 36);
});

test('synthetic history through list and claim before, during and after migration', async t => {
  const benchmark = process.env.BENCH_OWNER_INDEX === '1';
  const history = benchmark ? 60000 : 600;
  const { db, store, seed, take, timing } = fixture(t);
  db.exec('BEGIN');
  const notes = 'n'.repeat(5600);
  for (let i = 0; i < history; i++) seed('c' + i, i % (history / 30) ? 'done' : 'running', null, null, null, notes, i);
  seed('target', 'ready');
  db.exec('COMMIT');
  for (const stage of ['baseline', 'indexed', 'reverted']) {
    const start = performance.now();
    if (stage !== 'baseline') db.exec(stage === 'indexed' ? add : rollback);
    if (benchmark) t.diagnostic(JSON.stringify({ stage, ddlMs: +(performance.now() - start).toFixed(2) }));
    for (let i = 0; i < (benchmark ? 5 : 1); i++) {
      db.exec("UPDATE workboard_cards SET status='ready', updated_at=1 WHERE id='target'");
      const then = performance.now();
      assert.equal((await store.listOwnerSlotCandidates()).length, 30);
      assert.equal(await take(), 'updated');
      if (benchmark) t.diagnostic(JSON.stringify({ stage, ...timing, total: +(performance.now() - then).toFixed(3) }));
    }
  }
});

test('recent context uses bounded lookup, excludes the current card and keeps fifth-place ties', async t => {
  const { db, seed, store } = fixture(t);
  const method = source.slice(source.indexOf('async listRecentDoneCardsForAgent('), source.indexOf('async listOwnerSlotCandidates('));
  const queries = Array.from(method.matchAll(/prepare\("([^"]+)"\)/g), m => m[1]);
  assert.equal(queries.length, 3);
  const plans = () => queries.map(q => db.prepare('EXPLAIN QUERY PLAN ' + q)
    .all('default', 'a', 'x', ...(q.endsWith('?') && !q.endsWith('<> ?') ? [4] : []))
    .map(x => x.detail).join(' '));
  for (let i = 0; i < 10; i++) {
    seed('c' + i, 'done', i === 4 ? 3 : null);
    db.prepare('UPDATE workboard_cards SET updated_at=? WHERE id=?').run(Math.max(1, 6-i), 'c' + i);
  }
  seed('x', 'done');
  seed('busy', 'running');
  seed('other', 'done');
  db.exec("UPDATE workboard_cards SET updated_at=100 WHERE id IN ('x','busy','other'); UPDATE workboard_cards SET agent_id='b' WHERE id='other'");
  const recent = async (agent='a') => (await store.listRecentDoneCardsForAgent('default', agent, 'x', 5)).map(c => c.id).sort();
  const old = plans();
  const expected = await recent();
  assert.deepEqual(expected, ['c0','c1','c2','c3','c4']);
  db.exec(add);
  for (const plan of plans()) {
    assert.match(plan, /workboard_cards_recent_done_v1/);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
  }
  assert.deepEqual(await recent(), expected);
  assert.deepEqual(await recent('b'), ['other']);
  db.exec("UPDATE workboard_cards SET updated_at=2 WHERE id='c5'");
  assert.deepEqual(await recent(), [...expected, 'c5']);
  db.exec("UPDATE workboard_cards SET status='done' WHERE id='busy'");
  assert.deepEqual(await recent(), ['busy','c0','c1','c2','c3']);
  db.exec(rollback);
  assert.deepEqual(plans(), old);
  assert.deepEqual(await recent(), ['busy','c0','c1','c2','c3']);
});

test('one transaction rejects competing writes, expired budget, partial installation and foreign indexes', t => {
  const { path, db, seed } = fixture(t);
  seed('one', 'running');
  execFileSync('python3', ['-B', '-c', `
import sqlite3, sys
import migrate as m
db = sqlite3.connect(sys.argv[1])
other = sqlite3.connect(sys.argv[1])
expected = m.definitions(db)
def refused(fn):
    try:
        fn()
    except (RuntimeError, sqlite3.OperationalError):
        assert not db.in_transaction
        return
    raise AssertionError('expected migration rejection')
other.execute('BEGIN IMMEDIATE')
refused(lambda: m.migrate(db, 'apply', expected))
other.rollback()
refused(lambda: m.migrate(db, 'apply', expected, budget=0))
assert m.definitions(other) == expected
db.execute(m.ADD[0])
refused(lambda: m.migrate(db, 'apply', expected))
db.execute(m.DROP[0])
m.migrate(db, 'apply', expected)
refused(lambda: m.migrate(db, 'apply', expected))
db.execute(m.DROP[0])
db.execute('CREATE INDEX '+m.NAMES[0]+' ON workboard_cards(position)')
refused(lambda: m.migrate(db, 'rollback', expected))
assert 'position' in m.definitions(other)[m.NAMES[0]]
db.execute(m.DROP[0])
db.execute(m.ADD[0])
m.migrate(db, 'rollback', expected)
assert m.definitions(other) == expected
`, path], { cwd: new URL('.', import.meta.url) });
  assert.equal(db.prepare('SELECT status FROM workboard_cards').get().status, 'running');
});
