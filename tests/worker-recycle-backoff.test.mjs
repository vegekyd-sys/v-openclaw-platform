import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const candidate = process.env.VLAB_CANDIDATE_RUNTIME;
const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = candidate ? join(candidate, 'production-worker')
  : join(root, 'release/captured/worker-start-isolation-20270101.worker/dist');
const dir = mkdtempSync(join(tmpdir(), 'worker-recycle-'));
after(() => rmSync(dir, { recursive: true, force: true }));
for (const file of ['harness-event-contract.mjs', 'late-worker-reply.mjs', 'native-harness-data.mjs', 'fake-delayed-ready-worker.mjs']) {
  copyFileSync(join(runtime, file), join(dir, file));
}
async function load(name, file = join(root, 'lab/release-files', name, 'worker-pool.mjs')) {
  const path = join(dir, name + '.mjs');
  copyFileSync(file, path);
  return (await import(path)).WorkerPool;
}
const before = await load('worker-start-isolation');
const afterFix = await load('worker-recycle-backoff', candidate ? join(runtime, 'worker-pool.mjs') : undefined);

// Real IPC, exit and startup callbacks. Only the parent clock is virtual.
async function fixture(t, Pool = afterFix) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const pool = new Pool({
    minWorkers: 2, maxWorkers: 3, warmSpareWorkers: 0, sessionsPerWorker: 1,
    startupTimeoutMs: 180000, requestStallTimeoutMs: 360000,
    workerPath: join(dir, 'fake-delayed-ready-worker.mjs'), workerEnv: {},
  });
  pool.isServingGeneration = () => !pool.closing;
  t.after(() => pool.close());
  await pool.start();
  clearInterval(pool.reapTimer);
  const tick = ms => t.mock.timers.tick(ms);
  tick(43200000);
  const sweep = () => pool.recycleOverGrownWorker();
  const fail = async () => {
    pool.workerEnv = { VLAB_FAKE_WORKER_READY_DELAY_MS: '600000' };
    const result = sweep();
    const child = pool.workers.get(2).child;
    const exit = once(child, 'exit');
    tick(180000);
    await assert.rejects(result, { code: 'VLAB_WORKER_STARTUP_TIMEOUT' });
    await exit;
    pool.workerEnv = {};
    assert.equal(pool.liveReadyCount(), 2);
    assert.equal(pool.status().recyclingSlot, null);
    assert.equal(pool.status().floorRetryDelayMs, 0);
    assert.equal(pool.status().recycledWorkerCount, 0);
  };
  return { pool, tick, sweep, fail };
}

test('control: deployed pool immediately forks again after a failed lifetime replacement', async t => {
  const { pool, sweep, fail } = await fixture(t, before);
  await fail();
  await sweep();
  assert.equal(pool.status().recycledWorkerCount, 1);
});

test('repeat timeouts cool down from failure, preserve both residents and reset after success', async t => {
  const { pool, tick, sweep, fail } = await fixture(t);
  const residents = [...pool.workers.values()];
  for (const delay of [60000, 120000, 240000, 480000, 600000, 600000]) {
    await fail();
    tick(delay - 1);
    await sweep();
    assert.deepEqual([...pool.workers.values()].map(w => w.pid), residents.map(w => w.pid));
    assert.equal(pool.status().recycleRetryInMs, 1);
    tick(1);
  }
  await sweep();
  assert.equal(pool.status().recycledWorkerCount, 1);
  assert.equal(pool.status().recycleRetryInMs, 0);
  assert.equal(pool.recycleRetryDelayMs, 0);
});

test('a failed replacement does not block real dispatch or recovery of a lost resident', async t => {
  const { pool, fail } = await fixture(t);
  await fail();
  const [a, b] = pool.workers.values();
  const { workerPid } = await pool.dispatch('agent:test:main', { kind: 'ping' });
  assert.ok([a.pid, b.pid].includes(workerPid));
  const exit = once(a.child, 'exit');
  a.child.kill('SIGTERM');
  await exit;
  const replacement = pool.workers.get(a.slot);
  assert.notEqual(replacement.pid, a.pid);
  await replacement.startupPromise;
  assert.equal(pool.liveReadyCount(), 2);
  assert.equal(pool.status().recycleRetryInMs, 60000);
});

test('a warm spare can cover retirement without another optional fork during backoff', async t => {
  const { pool, sweep, fail } = await fixture(t);
  await fail();
  const spare = await pool.spawn(2);
  await sweep();
  assert.equal(pool.status().recycledWorkerCount, 1);
  assert.equal(pool.liveReadyCount(), 2);
  assert.equal(pool.workers.get(2), spare);
});

test('configuration changes and shutdown retain their own handling', async t => {
  const { pool, sweep } = await fixture(t);
  pool.configCurrent = () => false;
  await assert.rejects(sweep(), { code: 'WORKER_CONFIG_CHANGED' });
  assert.equal(pool.status().recycleRetryInMs, 0);
  pool.configCurrent = () => true;
  await pool.close();
  await sweep();
  assert.equal(pool.workers.size, 0);
});
