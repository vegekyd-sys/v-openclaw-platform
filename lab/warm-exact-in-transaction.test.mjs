// warm-exact-in-transaction: sessions.create's commit guard no longer lists the whole session store
// inside its write transaction. Offline checks of the release file; the V-scale behaviour is in
// lab/candidate/warm-exact-in-transaction.mjs (see lab/release-files/warm-exact-in-transaction/README.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { FILES, MARKER } from './patch-warm-exact-in-transaction.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/warm-exact-in-transaction.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const NAME = 'session-utils-store-Dlphca2N.js';
const release = fs.readFileSync(path.join(repo, 'lab/release-files/warm-exact-in-transaction', NAME), 'utf8');
// V's bytes before this change (the session-create-narrow release file, d3380fa5...)
const vBytes = fs.readFileSync(path.join(repo, 'lab/release-files/session-create-narrow', NAME), 'utf8');

test('plan replaces the V 9.1-db91.6 bytes of session-utils-store', () => {
  assert.deepEqual(plan.files.map((f) => [f.target, f.before]), [[`openclaw/dist/${NAME}`, 'd3380fa54ce03530d4e8ead60e4bfcd82497474950feeca16ae02ed793ac730b']]);
  assert.equal(sha(vBytes), plan.files[0].before);
  assert.equal(sha(release), plan.files[0].after);
  assert.equal(FILES[0].patch(vBytes), release, 'release file is the patch applied to V bytes');
  const r = spawnSync(process.execPath, ['--check', path.join(repo, plan.files[0].source)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert(release.includes(MARKER));
});

test('only the warm-exact transaction guard changes', () => {
  const strip = (s) => s.split('\n').filter((l) => !l.includes('mayUseWarmExactSessionLookup') && !/^\t\t(return database|if \(database|\/\/)/u.test(l)).join('\n');
  assert.equal(strip(release), strip(vBytes));
});

function makeLoader(source, opened, env) {
  const helper = source.match(/function mayUseWarmExactSessionLookup\([^\n]+\) \{[\s\S]*?\n\}/u)?.[0];
  const loader = source.match(/function loadGatewaySessionLookupStore\([^\n]+\) \{[\s\S]*?\n\}(?=\nfunction loadGatewaySessionLookupStoreUncached)/u)?.[0];
  assert(helper && loader);
  const proc = { env };
  return new Function('getOpenClawAgentDatabaseIfOpen', 'resolveSqliteScope', 'toDatabaseOptions', 'loadGatewaySessionLookupStoreUncached', 'process', `${helper}\n${loader}\nreturn loadGatewaySessionLookupStore;`)(
    opened, (s) => s, (s) => s, (_path, _clone, _agent, options) => (options.exactKeys ? 'exact' : 'full'), proc);
}
const states = { missing: undefined, closed: { db: { isOpen: false, isTransaction: false } }, warm: { db: { isOpen: true, isTransaction: false } }, transaction: { db: { isOpen: true, isTransaction: true } } };
const options = { exactKeys: ['agent:makaron:dashboard:k'], warmExact: true, projection: 'list' };

for (const [state, db] of Object.entries(states)) {
  test(`warm exact selection: ${state}`, () => {
    const expected = { missing: 'full', closed: 'full', warm: 'exact', transaction: 'exact' }[state];
    const before = { missing: 'full', closed: 'full', warm: 'exact', transaction: 'full' }[state];
    assert.equal(makeLoader(release, () => db, {})('/store', false, 'makaron', { ...options }), expected);
    assert.equal(makeLoader(vBytes, () => db, {})('/store', false, 'makaron', { ...options }), before, 'V bytes behaved this way');
  });
}

test('OPENCLAW_V_WARM_EXACT_IN_TRANSACTION=0 restores the full scan inside a transaction only', () => {
  const env = { OPENCLAW_V_WARM_EXACT_IN_TRANSACTION: '0' };
  assert.equal(makeLoader(release, () => states.transaction, env)('/store', false, 'makaron', { ...options }), 'full');
  assert.equal(makeLoader(release, () => states.warm, env)('/store', false, 'makaron', { ...options }), 'exact');
});

test('an owner lookup error keeps the full scan; callers without warmExact never consult the guard', () => {
  assert.equal(makeLoader(release, () => { throw new Error('owner mismatch'); }, {})('/store', false, 'makaron', { ...options }), 'full');
  assert.equal(makeLoader(release, () => assert.fail('guard consulted'), {})('/store', false, 'makaron', { exactKeys: ['k'] }), 'exact');
});
