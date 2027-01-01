import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { input, patch } from './build-flush-stats.mjs';
import { baseParams, entry, loadMemoryModule, memoryFakes } from './memory-flush-test-helpers.mjs';

const baseline = readFileSync(input, 'utf8');
const candidate = patch(baseline);
const marked = { compactionCount: 2, memoryFlush: { kind: 'succeeded', compactionCount: 2 } };

async function run(bytes, session, stats, extra = {}) {
  const calls = { stats: 0, tail: 0, hook: 0 };
  const { fakes } = memoryFakes({ fakes: {
    readSessionTranscriptActiveStats() { calls.stats++; return stats(); },
    readRecentSessionTranscriptActiveEvents() { calls.tail++; return []; },
  } });
  const result = await loadMemoryModule(fakes, bytes).runMemoryFlushIfNeeded(baseParams({
    sessionEntry: entry(session),
    deferPreReplyFlush: async () => { calls.hook++; return true; },
    ...extra,
  }));
  return { ...calls, outcome: result.outcome, reason: result.skipReason };
}

test('reject drift and double application', () => {
  assert.throws(() => patch(baseline + ' '), /Unexpected/);
  assert.throws(() => patch(candidate), /Unexpected/);
});

test('already flushed: eliminate the aggregate, keep the bounded taint read and deferred result', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE events(event_json TEXT);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 20000)
    INSERT INTO events SELECT json_object('id', i, 'data', hex(zeroblob(80))) FROM n`);
  const query = db.prepare('SELECT count(*) AS eventCount, sum(octet_length(event_json)) AS sizeBytes FROM events');
  for (const memoryFlushDeferred of [false, true]) {
    const before = await run(baseline, marked, () => query.get(), { memoryFlushDeferred });
    assert.deepEqual(before, { stats: 1, tail: 1, hook: 0, outcome: 'skipped', reason: memoryFlushDeferred ? 'already-flushed' : undefined });
    assert.deepEqual(await run(candidate, marked, () => query.get(), { memoryFlushDeferred }), { ...before, stats: 0 });
  }
});

test('unmarked and next-cycle entries still defer a large transcript', async () => {
  for (const session of [{}, { ...marked, compactionCount: 3 }]) {
    for (const bytes of [baseline, candidate]) {
      assert.deepEqual(await run(bytes, session, () => ({ sizeBytes: 3_500_000 })), {
        stats: 1, tail: 1, hook: 1, outcome: 'deferred', reason: undefined,
      });
    }
  }
});

test('usage refresh can replace the entry, so it retains the size check', async () => {
  for (const session of [{ ...marked, totalTokensFresh: false }, { ...marked, totalTokens: 990_000 }]) {
    const result = await run(candidate, session, () => ({ sizeBytes: 3_500_000 }));
    assert.deepEqual(result, { stats: 1, tail: 1, hook: 0, outcome: 'skipped', reason: undefined });
  }
});
