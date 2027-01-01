import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { before, capture, patch } from '../lab/patch-worker-cold-start.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cold-start-'));
after(() => rmSync(dir, { recursive: true, force: true }));
cpSync(capture, dir, { recursive: true });
for (const file of Object.keys(before)) {
  const path = join(dir, file);
  const candidate = patch(file, readFileSync(path, 'utf8'));
  assert.throws(() => patch(file, candidate), /Unexpected Worker input/);
  writeFileSync(path, candidate);
}
async function load(path) {
  return { ...await import(pathToFileURL(join(path, 'worker-pool.mjs'))),
    ...await import(pathToFileURL(join(path, 'worker-runtime-lifecycle.mjs'))) };
}
const previous = await load(capture);
const fixed = await load(dir);
const timeout = { code: 'VLAB_WORKER_STARTUP_TIMEOUT' };

// Real child IPC and exit events. Only the parent's deadlines are virtual.
// Slot zero misses readiness, slot one answers pings normally.
function fixture(t, code = fixed, { slow = [0] } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const key = Symbol('cold-start');
  const pools = [];
  const acquire = mode => code.acquireWorkerRuntime(key, () => {
    const pool = new code.WorkerPool({
      minWorkers: 2, maxWorkers: 2, sessionsPerWorker: 1, warmSpareWorkers: 0,
      startupTimeoutMs: 180000, requestStallTimeoutMs: 360000,
      workerPath: join(dir, 'fake-delayed-ready-worker.mjs'), workerEnv: {},
    });
    pools.push(pool);
    const spawn = pool.spawn.bind(pool);
    pool.spawn = slot => {
      pool.workerEnv = slow.includes(slot) ? { VLAB_FAKE_WORKER_READY_DELAY_MS: '600000' } : {};
      return spawn(slot);
    };
    return { pool };
  }, mode);
  const context = {};
  const bind = () => {};
  const service = code.createWorkerRuntimeLifecycle({ acquire, bind });
  const runtime = acquire();
  const start = service.start(context);
  t.after(async () => {
    await Promise.all(pools.map(p => p.close()));
    delete globalThis[key];
  });
  return { key, runtime, pool: runtime.pool, start, slow, pools,
    tick: ms => t.mock.timers.tick(ms),
    stop: () => service.stop(context),
    roll: () => code.rollWorkerRuntime(key, acquire, bind) };
}

const ping = pool => pool.dispatch('agent:test:main', { kind: 'ping' });
async function degraded(t) {
  const f = fixture(t);
  const failed = f.pool.workers.get(0);
  const survivor = await f.pool.workers.get(1).startupPromise;
  const exited = once(failed.child, 'exit');
  f.tick(180000);
  await f.start;
  await exited;
  f.pool.onMessage(failed, { type: 'ready' });
  assert.equal(failed.ready, false);
  assert.equal(f.pool.status().belowMinimum, true);
  assert.equal(f.pool.status().floorRetryDelayMs, 30000);
  assert.equal(f.runtime.serviceOwner.runtime, f.runtime);
  assert.equal((await ping(f.pool)).workerPid, survivor.pid);
  return f;
}

test('captured pool loses the ready sibling, owner and roll after one deadline', async t => {
  const f = fixture(t, previous);
  await f.pool.workers.get(1).startupPromise;
  f.tick(180000);
  await assert.rejects(f.start, timeout);
  assert.equal(f.pool.closing, true);
  assert.equal(f.pool.workers.size, 0);
  assert.equal(f.runtime.serviceOwner, undefined);
  await assert.rejects(f.roll(), /no active worker generation/);
});

test('preserve an in-flight turn and queued session across the sibling deadline, no resend', async t => {
  const f = fixture(t);
  const worker = await f.pool.workers.get(1).startupPromise;
  const exited = once(f.pool.workers.get(0).child, 'exit');
  const held = Promise.withResolvers();
  const receive = f.pool.onMessage.bind(f.pool);
  const sent = [];
  const send = worker.child.send.bind(worker.child);
  worker.child.send = (message, ...rest) => {
    sent.push(message.id);
    return send(message, ...rest);
  };
  f.pool.onMessage = (w, msg) => msg.type === 'response' ? held.resolve(msg) : receive(w, msg);
  f.tick(165000);
  const a = await f.pool.submit('same', { kind: 'ping' });
  const response = await held.promise;
  const b = await f.pool.submit('same', { kind: 'ping' });
  f.tick(15000);
  await f.start;
  await exited;
  assert.deepEqual(sent, [a.requestId]);
  f.pool.onMessage = receive;
  receive(worker, response);
  assert.deepEqual((await Promise.all([a.promise, b.promise])).map(r => r.workerPid), [worker.pid, worker.pid]);
  assert.deepEqual(sent, [a.requestId, b.requestId]);
});

test('cold floor retry is single-flight and capped, recovers both slots and resets', async t => {
  const f = await degraded(t);
  for (const delay of [30000, 60000, 120000, 120000]) {
    assert.equal(f.pool.status().floorRetryDelayMs, delay);
    f.pool.restoreCapacity();
    f.tick(delay - 1);
    assert.equal(f.pool.workers.size, 1);
    f.tick(1);
    const next = f.pool.workers.get(0);
    const exited = once(next.child, 'exit');
    f.tick(180000);
    await exited;
    assert.equal(f.pool.workers.size, 1);
  }
  f.slow.length = 0;
  f.tick(120000);
  await f.pool.workers.get(0).startupPromise;
  assert.equal(f.pool.status().belowMinimum, false);
  assert.equal(f.pool.floorRetryDelayMs, 0);
  assert.equal(f.pool.workers.size, 2);
});

test('private roll still needs the full floor, then a healthy roll can take over', async t => {
  const f = await degraded(t);
  const roll = f.roll();
  await f.pools[1].workers.get(1).startupPromise;
  f.tick(180000);
  await assert.rejects(roll, timeout);
  assert.equal(globalThis[f.key], f.runtime);
  assert.equal(f.pools[1].workers.size, 0);
  assert.equal((await ping(f.pool)).workerPid, f.pool.workers.get(1).pid);
  f.slow.length = 0;
  const replacement = await f.roll();
  assert.equal(replacement.pool.liveReadyCount(), 2);
  assert.equal(replacement.pool.isServingGeneration(), true);
  assert.equal(f.pool.floorRetryTimer, undefined);
  await f.pool.drainedPromise;
});

test('service stop cancels the deferred refill', async t => {
  const f = await degraded(t);
  await f.stop();
  await f.pool.drainedPromise;
  f.tick(300000);
  assert.equal(f.pool.floorRetryTimer, undefined);
  assert.equal(f.pool.workers.size, 0);
});

for (const scenario of ['zero', 'config', 'owner', 'retiring', 'disconnected']) {
  test('fail closed on ' + scenario, async t => {
    const f = fixture(t, fixed, { slow: scenario === 'zero' ? [0, 1] : [0] });
    if (scenario !== 'zero') {
      const w = await f.pool.workers.get(1).startupPromise;
      if (scenario === 'config') f.pool.configCurrent = () => false;
      if (scenario === 'owner') f.runtime.serviceOwner = undefined;
      if (scenario === 'retiring') w.retiring = true;
      if (scenario === 'disconnected') w.child.disconnect();
    }
    f.tick(180000);
    await assert.rejects(f.start, timeout);
    assert.equal(f.pool.closing, true);
    assert.equal(f.pool.workers.size, 0);
  });
}

test('losing the last usable worker during backoff immediately refills capacity', async t => {
  const f = await degraded(t);
  f.slow.length = 0;
  const worker = f.pool.workers.get(1);
  const exited = once(worker.child, 'exit');
  worker.child.disconnect();
  await exited;
  assert.equal(f.pool.floorRetryTimer, undefined);
  await f.pool.workers.get(0).startupPromise;
  // ensureMinimumWorkers starts the next child after async spawn resolves.
  await new Promise(resolve => setImmediate(resolve));
  await f.pool.workers.get(1).startupPromise;
  assert.equal(f.pool.liveReadyCount(), 2);
});

test('a non-timeout startup failure still fails the service', async t => {
  const f = fixture(t);
  await f.pool.workers.get(1).startupPromise;
  f.pool.workers.get(0).rejectStartup(new Error('fixture startup failed'));
  await assert.rejects(f.start, /fixture startup failed/);
  assert.equal(f.runtime.serviceOwner, undefined);
  assert.equal(f.pool.workers.size, 0);
});

test('a stale published runtime cannot revive through a scheduled retry', async t => {
  const f = await degraded(t);
  globalThis[f.key] = {};
  f.tick(30000);
  assert.equal(f.pool.workers.size, 1);
  assert.equal(f.pool.floorRetryTimer, undefined);
});

// The child has the captured worker.mjs, with only a synthetic Agent SDK.
// A synchronous command prewarm can outlast the cooperative prepare timeout.
// This demonstrates the mechanism without making a claim about a live stack.
test('captured child prepare budget does not preempt synchronous command preparation',
  { timeout: 10000 }, async t => {
    const sdk = join(dir, 'synthetic-runtime.mjs');
    writeFileSync(sdk, `
      export const loadConfig = () => ({});
      export const agentCommandFromGatewayIngress = () => { throw Error('no turn expected'); };
      export const resolveAgentDir = () => process.env.HOME;
      export const resolveAgentWorkspaceDir = resolveAgentDir;
      export const acquireAgentRunPreparedModelRuntime = () => ({ release() {} });
      export function prewarmAgentCommandRuntimes() {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1250);
        return { sessionStorePrepared: true };
      }
    `);
    const pool = new previous.WorkerPool({
      minWorkers: 1, maxWorkers: 1, startupTimeoutMs: 8000,
      workerPath: join(dir, 'worker.mjs'),
      workerEnv: { HOME: dir, TMPDIR: dir, VLAB_OPENCLAW_AGENT_RUNTIME: sdk,
        OPENCLAW_WORKER_COMPILE_CACHE: '0', OPENCLAW_WORKER_EAGER_PREPARE_TIMEOUT_MS: '1000' },
    });
    t.after(() => pool.close());
    let prewarm;
    const receive = pool.onMessage.bind(pool);
    pool.onMessage = (w, msg) => {
      if (msg.type === 'ready') prewarm = msg.runtimePrewarm;
      receive(w, msg);
    };
    await pool.start();
    assert.equal(prewarm.status, 'ready');
    assert.equal(prewarm.sessionStorePrepared, true);
    assert.ok(prewarm.ms >= 1200);
  });

test('idle sweep cannot retire the survivor or bypass refill backoff through recycling', async t => {
  const f = await degraded(t);
  const survivor = f.pool.workers.get(1);
  f.pool.maxWorkers = 3;
  f.pool.idleTimeoutMs = 0;
  f.pool.recycleMinAgeMs = 0;
  f.pool.recycleMaxSessions = 1;
  assert.equal(f.pool.isFullyIdle(survivor, Date.now()), true);
  assert.ok(f.pool.recycleReason(survivor, Date.now()));
  const recycling = f.pool.recycleOverGrownWorker();
  assert.equal(f.pool.workers.size, 1);
  await recycling;
  f.slow.push(2);
  const cold = [0, 2].map(slot => f.pool.spawn(slot).catch(() => {}));
  assert.equal(f.pool.workers.size, 3);
  f.pool.reapIdleWorkers();
  assert.equal(survivor.retiring, false);
  await f.pool.recycleOverGrownWorker();
  assert.equal(survivor.retiring, false);
  assert.equal((await ping(f.pool)).workerPid, survivor.pid);
  await f.pool.close();
  await Promise.all(cold);
});

test('a ready floor plus a starting child cannot lose a resident to recycling', async t => {
  const f = fixture(t, fixed, { slow: [2] });
  await f.start;
  await ping(f.pool);
  f.pool.maxWorkers = 3;
  f.pool.idleTimeoutMs = 0;
  f.pool.recycleMinAgeMs = 0;
  f.pool.recycleMaxSessions = 1;
  const cold = f.pool.spawn(2).catch(() => {});
  await f.pool.recycleOverGrownWorker();
  assert.equal(f.pool.liveReadyCount(), 2);
  assert.equal(f.pool.recycledWorkerCount, 0);
  f.pool.reapIdleWorkers();
  assert.equal(f.pool.liveReadyCount(), 2);
  await f.pool.close();
  await cold;
});

test('captured idle sweep counts an unready spare towards the two-resident minimum', async t => {
  const f = fixture(t, previous, { slow: [2] });
  await f.start;
  f.pool.maxWorkers = 3;
  f.pool.idleTimeoutMs = 0;
  const cold = f.pool.spawn(2).catch(() => {});
  assert.equal(f.pool.workers.get(2).ready, false);
  f.pool.reapIdleWorkers();
  assert.equal(f.pool.retiringWorkerCount(), 1);
  assert.equal([...f.pool.workers.values()].filter(w => w.ready && !w.retiring).length, 1);
  await f.pool.close();
  await cold;
});
