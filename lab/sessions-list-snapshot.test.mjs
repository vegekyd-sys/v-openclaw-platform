// sessions-list-snapshot-worker: an ordinary sessions.list reads its durable session stores on the lifecycle
// snapshot worker. Offline checks of the release files and of the two patched functions (run in isolation with
// stubs); equivalence and timing on a V-scale store are in lab/candidate/sessions-list-search-ab.mjs
// (see lab/sessions-list-snapshot.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BEFORE, COMBINED, READ, build, patchCombinedStore, patchSessionsRead } from './patch-sessions-list-snapshot.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/sessions-list-snapshot.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const vBytes = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/workboard-full-sweep', name), 'utf8');
const rel = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/sessions-list-snapshot', name), 'utf8');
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

test('plan replaces V bytes of the two chunks with reproducible release files', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [COMBINED, READ].map((n) => `openclaw/dist/${n}`));
  for (const f of plan.files) assert.equal(f.before, BEFORE[f.target.split('/').pop()]);
  const built = build(vBytes);
  for (const f of plan.files) {
    const name = f.target.split('/').pop();
    const bytes = fs.readFileSync(path.join(repo, f.source), 'utf8');
    assert.equal(bytes, built[name], `${name} is not reproducible from V's bytes`);
    assert.equal(sha(bytes), f.after);
    const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: bytes, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(bytes, /sessions-list-snapshot-worker/u);
  }
});

test('patches refuse drifted or already patched bytes', () => {
  assert.throws(() => patchCombinedStore(''), /drift/u);
  assert.throws(() => patchSessionsRead(''), /drift/u);
  assert.throws(() => patchCombinedStore(rel(COMBINED)), /Already/u);
  assert.throws(() => patchSessionsRead(rel(READ)), /Already/u);
});

test('the snapshot keeps every field only when asked, and the sweep keeps its lifecycle fields', () => {
  const src = rel(COMBINED);
  const fields = src.slice(src.indexOf('const LIFECYCLE_SNAPSHOT_ENTRY_FIELDS'), src.indexOf('];', src.indexOf('const LIFECYCLE_SNAPSHOT_ENTRY_FIELDS')) + 2);
  const make = new Function('mergeDurableGatewayStores', `${fields}\n${fnText(src, 'function readDurableLifecycleSnapshot(params)')}\nreturn readDurableLifecycleSnapshot;`);
  const entry = { sessionId: 's', updatedAt: 1, status: 'done', label: 'x', subject: '车脉', displayName: 'd', modelProvider: 'deepseek' };
  const snapshot = make(({ combined, agentIdBySessionKey, projection }) => {
    assert.equal(projection, 'list');
    combined['agent:main:a'] = entry;
    agentIdBySessionKey.set('agent:main:a', 'main');
  });
  const all = snapshot({ cfg: {}, durableTargets: [], allFields: true });
  assert.equal(all.entries[0][1], entry);
  assert.deepEqual(all.agentIds, [['agent:main:a', 'main']]);
  assert.deepEqual(snapshot({ cfg: {}, durableTargets: [] }).entries[0][1], { sessionId: 's', updatedAt: 1, status: 'done' });
});

test('the worker request: no state database for an ordinary listing, its own timeout', () => {
  const src = rel(COMBINED);
  const fn = fnText(src, 'function readCombinedLifecycleSnapshotInWorker(cfg, opts = {})');
  assert.match(fn, /if \(opts\.allFields !== true\) try \{\n\t\tstateDatabasePath = openOpenClawStateDatabase\(\)\.path;/u);
  assert.match(fn, /\.\.\.opts\.allFields === true \? \{ allFields: true \} : \{\}/u);
  assert.match(fn, /setTimeout\(\(\) => finish\(new Error\(`lifecycle snapshot worker timed out after \$\{timeoutMs\} ms`\)\), timeoutMs\)/u);
  assert.match(fn, /const timeoutMs = opts\.timeoutMs \?\? LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS;/u);
  // the worker file passes workerData through unchanged
  const worker = fs.readFileSync(path.join(repo, 'lab/release-files/workboard-full-sweep/v-session-lifecycle-snapshot-worker.mjs'), 'utf8');
  assert.match(worker, /readDurableLifecycleSnapshot\(workerData\)/u);
  assert.match(worker, /readPersistedSubagentRuns\(workerData\.stateDatabasePath\)/u);
});

function listSnapshotReader(readWorker) {
  const src = rel(READ);
  const head = src.slice(src.indexOf('const LIST_SNAPSHOT_WORKER_TIMEOUT_MS'), src.indexOf('async function readListSnapshotInWorker'));
  return new Function('readCombinedLifecycleSnapshotInWorker', 'measureDiagnosticsTimelineSpan', 'formatErrorMessage', 'process',
    `${head}\n${fnText(src, 'async function readListSnapshotInWorker(cfg, request, warn)')}\nreturn readListSnapshotInWorker;`)(
    readWorker, (_name, fn) => fn(), (e) => String(e?.message ?? e), process);
}

test('one worker at a time per target set, failures fall back, the switch turns it off', async () => {
  const started = []; let running = 0; let maxRunning = 0; const release = [];
  const reader = listSnapshotReader((cfg, opts) => {
    started.push(opts); running += 1; maxRunning = Math.max(maxRunning, running);
    return new Promise((resolve, reject) => release.push((v, e) => { running -= 1; e ? reject(e) : resolve(v); }));
  });
  const warn = [];
  const a = reader({}, { agentId: undefined, configuredAgentsOnly: false }, (m) => warn.push(m));
  const b = reader({}, { agentId: undefined, configuredAgentsOnly: false }, (m) => warn.push(m));
  const other = reader({}, { agentId: 'v-codex' }, (m) => warn.push(m));
  await new Promise((r) => setImmediate(r));
  assert.equal(started.length, 2, 'the second listing of the same targets waits; another target set does not');
  release.shift()({ id: 1 }); assert.deepEqual(await a, { id: 1 });
  await new Promise((r) => setImmediate(r));
  assert.equal(started.length, 3);
  release.shift()(undefined, new Error('boom')); release.shift()({ id: 3 });
  assert.equal(await other, undefined);
  assert.deepEqual(await b, { id: 3 });
  assert.equal(maxRunning, 2);
  assert.deepEqual(started.map((o) => [o.allFields, o.timeoutMs, o.configuredAgentsOnly]), [[true, 3e5, false], [true, 3e5, false], [true, 3e5, false]]);
  assert.deepEqual(warn, ['sessions.list snapshot worker failed; reading on the main thread: boom']);
  const saved = process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER;
  process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER = '0';
  try {
    let called = false;
    assert.equal(await listSnapshotReader(() => { called = true; })({}, {}, () => {}), undefined);
    assert.equal(called, false);
  } finally {
    if (saved === undefined) delete process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER; else process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER = saved;
  }
});

test('only an ordinary listing takes the worker, after the sweep and before the store load', () => {
  const src = rel(READ);
  const sweep = src.indexOf('sessions.list lifecycle snapshot worker failed; reading on the main thread');
  const gate = src.indexOf('if (!loaded && !durableSnapshot && !lifecycleRows && !visibilityColumns && !options.excludedKeys?.size) durableSnapshot = await readListSnapshotInWorker(cfg, {');
  const load = src.indexOf('if (!loaded) loaded = {');
  assert(sweep > 0 && gate > sweep && load > gate, 'gate order');
  assert.equal(src.split('readListSnapshotInWorker(cfg, {').length, 2);
  // the store load takes whatever snapshot was read, for the same durable targets only (unchanged)
  assert.match(src.slice(load, load + 900), /\.\.\.durableSnapshot \? \{ durableSnapshot \} : \{\}/u);
  assert.match(rel(COMBINED), /const durableSnapshot = opts\.durableSnapshot && isDurableLifecycleSnapshotFor\(opts\.durableSnapshot, durableTargets, requestedAgentId\)/u);
});
