import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { build } from './patch-startup-status-prewarm.mjs';

const chunks = build();
const [store, accessor] = chunks.map(({file}) =>
  readFileSync(new URL('../' + file.source, import.meta.url), 'utf8'));
function section(code, first, stop) {
  const start = code.indexOf('async function ' + first + '(');
  const end = code.indexOf(stop, start);
  assert(start >= 0 && end > start);
  return code.slice(start, end);
}

test('both payloads reproduce from pinned inputs and parse as modules', () => {
  const plan = JSON.parse(readFileSync(new URL('./startup-status-prewarm.plan.json', import.meta.url)));
  assert.deepEqual(plan.files, chunks.map(({file}) => file));
  assert.equal(chunks[0].code, store);
  assert.equal(chunks[1].code, accessor);
  for (const input of [store, accessor]) {
    execFileSync(process.execPath, ['--input-type=module', '--check'], {input});
  }
});

test('only exact running replacements without maintenance skip projection prewarm', async () => {
  const [exact, canonical] = runInNewContext(
    section(accessor, 'applySessionEntryExactReplacements', '//#endregion') +
      '[applySessionEntryExactReplacements, applySessionEntryCanonicalReplacements]', {
      applySqliteSessionEntryReplacementProjection: (_, normalize, warm = true) => ({normalize, warm}),
    });
  const running = {statuses: ['running']};
  const {normalize, warm} = await exact(running);
  assert.equal(warm, false);
  const [row] = normalize([{sessionKey: 'x', entry: {}, previousSessionKeys: ['old']}]);
  assert.equal('previousSessionKeys' in row, false);
  assert.equal((await exact({...running, skipMaintenance: true})).warm, false);
  assert.equal((await canonical(running)).warm, true);
  for (const options of [{}, {statuses: []}, {statuses: ['aborted']},
    {statuses: ['running', 'aborted']}, {...running, skipMaintenance: false}]) {
    assert.equal((await exact(options)).warm, true);
  }
  assert.match(accessor, /runPreparedSqliteSessionWrite\(resolved, prepare, prewarmProjection\)/);
});

test('writer stays exclusive and deletion checks stay intact even with projection prewarm off', async () => {
  const events = [];
  const write = runInNewContext(
    section(store, 'runPreparedSqliteSessionWrite', '/** Prepare owner leases') +
      'runPreparedSqliteSessionWrite', {
      prewarmSessionReferenceIndex: async () => events.push('warm'),
      runExclusiveSqliteSessionWrite: async (_, run) => { events.push('writer'); return run(); },
      withSqliteSessionDeletions: async (_, rows, run) => {
        assert.equal(rows.length, 1);
        events.push('lease');
        return run(() => events.push('validate'));
      },
    });
  const prepare = async () => ({deletedEntries: [], commit: () => events.push('commit')});
  await write({}, prepare, false);
  assert.deepEqual(events.splice(0), ['writer', 'commit']);
  await write({}, prepare);
  assert.deepEqual(events.splice(0), ['warm', 'writer', 'commit']);
  await write({}, async () => ({...await prepare(), deletedEntries: [{}]}), false);
  assert.deepEqual(events, ['writer', 'warm', 'lease', 'writer', 'warm', 'validate', 'commit']);
});
