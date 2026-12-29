import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const candidateDir = process.env.VLAB_CANDIDATE_RUNTIME && join(process.env.VLAB_CANDIDATE_RUNTIME, 'production-worker');
const captured = candidateDir || join(root, 'release/captured/release-20261206-db91-bounded.worker/dist');
const dir = mkdtempSync(join(tmpdir(), 'worker-admission-'));
after(() => rmSync(dir, { recursive: true, force: true }));
for (const file of ['late-worker-reply', 'native-harness-data', 'harness-event-contract']) {
  cpSync(join(captured, file + '.mjs'), join(dir, file + '.mjs'));
}
async function load(name) {
  const source = candidateDir && name === 'worker-pending-timeout'
    ? join(candidateDir,'worker-pool.mjs') : join(root, 'lab/release-files', name, 'worker-pool.mjs');
  const out = join(dir, name + '.mjs');
  cpSync(source, out);
  if (name === 'worker-node-plugin-tools') {
    assert.equal(createHash('sha256').update(readFileSync(out)).digest('hex'),
      '2a82bc5dfb72b1df4746d98ab14c27c766d705e12c1f00b60173a4d5b087049a');
  }
  return (await import(pathToFileURL(out).href)).WorkerPool;
}
const Original = await load('worker-node-plugin-tools');
const Candidate = await load('worker-pending-timeout');
const startupError = () => Object.assign(new Error('worker 2 startup timed out'),
  { code: 'VLAB_WORKER_STARTUP_TIMEOUT' });
const settle = (p) => p.then(() => 'ok', (e) => e.code ?? e.message);
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(Type = Candidate) {
  const pool = new Type({ minWorkers: 1, maxWorkers: 2, sessionsPerWorker: 1,
    warmSpareWorkers: 0, requestStallTimeoutMs: 240000, startupTimeoutMs: 180000 });
  const starts = [], sent = [];
  pool.started = true;
  pool.spawn = () => {
    starts.push(Promise.withResolvers());
    return starts.at(-1).promise;
  };
  const worker = { slot: 0, ready: true, retiring: false, active: new Map(),
    queue: [], ownerSessionKeys: new Set(), detachedTaskKeys: new Set(), servedSessionCount: 0,
    child: { send: (msg) => sent.push(msg.sessionKey) } };
  pool.workers.set(0, worker);
  const submit = async (key, request = {}) => {
    const { requestId, promise } = await pool.submit(key, request);
    return { id: requestId, result: settle(promise) };
  };
  const done = (job) => pool.onMessage(worker, { type: 'response', id: job.id, ok: true });
  return { pool, worker, submit, sent, starts, done };
}

for (const Type of [Original, Candidate]) {
  test(Type === Original ? 'original clears every unassigned turn' :
    'timeout preserves late arrivals in order and does not start another child', async t => {
    t.mock.timers.enable({ apis: ['Date','setTimeout'], now: 1000 });
    const { submit, sent, starts, done, pool } = setup(Type);
    const busy = await submit('busy');
    const old = await submit('old');
    t.mock.timers.tick(120000);
    const a = await submit('a');
    const b = await submit('b');
    t.mock.timers.tick(60000);
    starts[0].reject(startupError());
    await flush();
    assert.equal(await old.result, 'VLAB_WORKER_STARTUP_TIMEOUT');
    assert.equal(pool.pending.length, Type === Original ? 0 : 2);
    pool.requestPump();
    assert.equal(starts.length, 1);
    done(busy);
    if (Type === Candidate) {
      assert.deepEqual(sent, ['busy', 'a']);
      done(a);
      done(b);
      assert.deepEqual(sent, ['busy', 'a','b']);
      assert.deepEqual(await Promise.all([a.result,b.result]), ['ok','ok']);
    } else {
      assert.deepEqual(await Promise.all([a.result,b.result]), Array(2).fill('VLAB_WORKER_STARTUP_TIMEOUT'));
      assert.deepEqual(sent, ['busy']);
    }
    assert.equal(await busy.result, 'ok');
  });
}

test('individual wait limits, cancellation, repeated timeout and fresh demand', async t => {
  t.mock.timers.enable({ apis: ['Date','setTimeout'], now: 1000 });
  const { pool, starts, submit, sent, done } = setup();
  const busy = await submit('busy');
  const short = await submit('short', { requestTimeoutMs: 5000 });
  const other = await submit('other');
  const cancelled = await submit('cancel');
  starts[0].reject(startupError());
  await flush();
  assert.equal(pool.cancel(cancelled.id).state, 'pending');
  assert.equal(await cancelled.result, 'VLAB_WORKER_CANCELLED');
  t.mock.timers.tick(5000);
  assert.equal(await short.result, 'VLAB_WORKER_STARTUP_TIMEOUT');
  const fresh = await submit('fresh');
  assert.equal(starts.length, 2);
  starts[1].reject(startupError());
  await flush();
  t.mock.timers.tick(25000);
  assert.equal(await other.result, 'VLAB_WORKER_STARTUP_TIMEOUT');
  done(busy);
  done(fresh);
  assert.equal(await fresh.result, 'ok');
  assert.deepEqual(sent, ['busy','fresh']);
});

test('deadline survives adoption and is checked even before a delayed timer fires', async t => {
  t.mock.timers.enable({ apis: ['Date','setTimeout'], now: 1000 });
  const a = setup(), b = setup();
  const first = await a.submit('first'), second = await b.submit('second');
  const waiting = await a.submit('waiting');
  a.starts[0].reject(startupError());
  await flush();
  t.mock.timers.tick(20000);
  a.pool.successor = b.pool;
  a.pool.handOff(a.pool.pending.splice(0));
  assert.equal(a.pool.capacityTimer, undefined);
  assert.equal(b.pool.pending.length, 1);
  t.mock.timers.setTime(32000);
  b.done(second);
  a.done(first);
  assert.equal(await waiting.result, 'VLAB_WORKER_STARTUP_TIMEOUT');
  assert.deepEqual(b.sent, ['second']);
});

test('no ready worker or a non-timeout failure remains terminal', async () => {
  for (const live of [true,false]) {
    const { submit, worker, starts, done, pool } = setup();
    const busy = await submit('busy'), wait = await submit('wait');
    worker.ready = live;
    starts[0].reject(live ? new Error('fork failed') : startupError());
    await flush();
    assert.equal(await wait.result, live ? 'fork failed' : 'VLAB_WORKER_STARTUP_TIMEOUT');
    assert.equal(pool.pending.length, 0);
    done(busy);
  }
});

test('real child startup timeout, queued cancel and exactly one send per admitted turn',
  { timeout: 12000 }, async t => {
    const pool = new Candidate({
      workerPath: join(captured,'fake-delayed-ready-worker.mjs'),
      minWorkers: 1, maxWorkers: 2, sessionsPerWorker: 1,
      warmSpareWorkers: 0, startupTimeoutMs: 5000, workerEnv: {},
    });
    t.after(() => pool.close());
    await pool.start();
    const original = pool.workers.get(0);
    // Hold the existing process's first completion at the IPC boundary until
    // the failed child exits. No reliance on a specific scheduler interleave.
    const onMessage = pool.onMessage.bind(pool);
    const held = Promise.withResolvers();
    pool.onMessage = (worker, message) => {
      if (worker === original && message.type === 'response') held.resolve(message);
      else onMessage(worker, message);
    };
    const sent = [];
    const send = original.child.send.bind(original.child);
    original.child.send = (msg, ...rest) => {
      sent.push(msg.id);
      return send(msg, ...rest);
    };
    const active = await pool.submit('active', { kind: 'ping' });
    const response = await held.promise;
    pool.startupTimeoutMs = 500;
    pool.workerEnv = { VLAB_FAKE_WORKER_READY_DELAY_MS: '5000' };
    const first = await pool.submit('first', { kind: 'ping' });
    const result = settle(first.promise);
    const failed = pool.workers.get(1);
    const exited = new Promise(resolve => failed.child.once('exit', resolve));
    // Enqueue synchronously just before the timeout handler sees rejection.
    const handler = pool.handleDemandFailure.bind(pool);
    let late, cancel;
    pool.handleDemandFailure = (error) => {
      late = pool.submit('late', { kind: 'ping' });
      cancel = pool.submit('cancel', { kind: 'ping' });
      handler(error);
      pool.onMessage(failed, { type: 'ready' });
    };
    await exited;
    assert.equal(failed.ready, false);
    assert.equal(await result, 'VLAB_WORKER_STARTUP_TIMEOUT');
    const pending = await late, cancelled = await cancel;
    assert.equal(pool.cancel(cancelled.requestId).state, 'pending');
    await assert.rejects(cancelled.promise, { code: 'VLAB_WORKER_CANCELLED' });
    assert.equal(pool.workers.size, 1);
    pool.onMessage = onMessage;
    pool.onMessage(original, response);
    assert.equal((await active.promise).workerPid, original.pid);
    assert.equal((await pending.promise).workerPid, original.pid);
    assert.deepEqual(sent, [active.requestId, pending.requestId]);
    assert.equal(pool.pending.length, 0);
  });

test('a draining pool hands waiting work to the successor once, cancellation follows it', async () => {
  const a = setup(), b = setup();
  const busy = await a.submit('active'), next = await b.submit('next');
  const keep = await a.submit('keep'), cancel = await a.submit('cancel');
  a.starts[0].reject(startupError());
  await flush();
  const drain = a.pool.beginDrain(b.pool);
  assert.equal(a.pool.cancel(cancel.id).state, 'pending');
  assert.equal(await cancel.result, 'VLAB_WORKER_CANCELLED');
  b.done(next);
  b.done(keep);
  assert.equal(await keep.result, 'ok');
  assert.deepEqual(b.sent, ['next','keep']);
  assert.deepEqual(a.sent, ['active']);
  a.worker.child.kill = () => {};
  a.done(busy);
  a.pool.onExit(a.worker, 0, null);
  await drain;
  assert.equal(a.pool.capacityTimer, undefined);
  assert.equal(b.pool.capacityTimer, undefined);
});

test('a startup failure must not reject a transcript held by the predecessor', async () => {
  const { pool, done, submit, starts, sent } = setup();
  pool.predecessor = { holdsSessionOwner: (key) => key === 'owned' };
  const busy = await submit('busy');
  const owned = await submit('owned'), waiting = await submit('waiting');
  starts[0].reject(startupError());
  await flush();
  assert.equal(pool.pending[0].capacityWait, undefined);
  done(busy);
  done(waiting);
  assert.deepEqual(sent, ['busy','waiting']);
  pool.predecessor = null;
  pool.requestPump();
  done(owned);
  assert.equal(await owned.result, 'ok');
  assert.deepEqual(sent, ['busy','waiting','owned']);
});

test('two occupied slots, nine arrivals and one slot released just before grace ends', async t => {
  t.mock.timers.enable({ apis: ['Date','setTimeout'], now: 1000 });
  const { pool, worker, submit, starts, done, sent } = setup();
  pool.maxWorkers = 3;
  pool.workers.set(1, { ...worker, slot: 1, active: new Map(), queue: [],
    ownerSessionKeys: new Set(), detachedTaskKeys: new Set() });
  const busy = await submit('busy');
  const other = await submit('other');
  const jobs = [];
  for (let i = 0; i < 9; ++i) jobs.push(await submit('pending-' + i));
  starts[0].reject(startupError());
  await flush();
  t.mock.timers.tick(29000);
  done(busy);
  assert.deepEqual(sent, ['busy','other','pending-0']);
  t.mock.timers.tick(1000);
  done(jobs[0]);
  pool.onMessage(pool.workers.get(1), { type: 'response', id: other.id, ok: true });
  assert.deepEqual(await Promise.all(jobs.map(j => j.result)),
    ['ok', ...Array(8).fill('VLAB_WORKER_STARTUP_TIMEOUT')]);
  assert.equal(starts.length, 1);
  assert.equal(sent.length, 3);
  assert.equal(pool.pending.length, 0);
});

test('batch adoption checks each admission even if a previous IPC crosses the deadline', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const a = setup(), b = setup();
  b.pool.sessionsPerWorker = 2;
  const busy = await a.submit('busy'), first = await a.submit('one'), last = await a.submit('two');
  a.starts[0].reject(startupError());
  await flush();
  t.mock.timers.setTime(30995);
  b.worker.child.send = msg => { b.sent.push(msg.sessionKey); t.mock.timers.setTime(31005); };
  a.pool.successor = b.pool;
  a.pool.handOff(a.pool.pending.splice(0));
  assert.deepEqual(b.sent, ['one']);
  assert.equal(await last.result,'VLAB_WORKER_STARTUP_TIMEOUT');
  b.done(first);
  a.done(busy);
});

test('a second turn for the same transcript cannot start after its grace expires', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const {submit,starts,done,sent,pool} = setup();
  const busy = await submit('busy'), one = await submit('same'), two = await submit('same');
  starts[0].reject(startupError());
  await flush();
  t.mock.timers.tick(29000);
  done(busy);
  t.mock.timers.tick(1000);
  done(one);
  assert.deepEqual(sent,['busy','same']);
  assert.equal(await two.result,'VLAB_WORKER_STARTUP_TIMEOUT');
  assert.equal(pool.sessionOwners.size,0);
});

test('old pool does not fork from changed config and still serves on its live slot',async()=>{
  const {pool,submit,done,sent,starts}=setup();
  const busy=await submit('busy');
  pool.configCurrent=()=>false;
  const waiting=await submit('wait');
  assert.equal(starts.length,0);
  done(busy);
  done(waiting);
  assert.deepEqual(sent,['busy','wait']);
  assert.equal(await waiting.result,'ok');
});

test('child whose configuration changed during startup is never admitted',async t=>{
  let current=true;
  const pool=new Candidate({workerPath:join(captured,'fake-delayed-ready-worker.mjs'),
    workerEnv:{VLAB_FAKE_WORKER_READY_DELAY_MS:'100'},minWorkers:1,maxWorkers:1,
    configCurrent:()=>current, startupTimeoutMs:5000});
  t.after(()=>pool.close());
  const boot=pool.start();
  current=false;
  await assert.rejects(boot,/config changed during startup/);
  assert.equal(pool.workers.size,0);
});

test('expiration behind an admitted turn cannot release its transcript to another generation',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const a=setup(), b=setup();
  const busy=await a.submit('busy'), first=await a.submit('same'), next=await a.submit('same');
  const expired=await a.submit('same',{requestTimeoutMs:5000});
  a.starts[0].reject(startupError());
  await flush();
  a.done(busy);
  t.mock.timers.setTime(7000);
  a.done(first);
  assert.equal(a.pool.holdsSessionOwner('same'),true);
  b.pool.predecessor=a.pool;
  const later=await b.submit('same');
  assert.equal(b.sent.length,0);
  assert.equal(await expired.result,'VLAB_WORKER_STARTUP_TIMEOUT');
  a.done(next);
  b.pool.requestPump();
  assert.deepEqual(b.sent,['same']);
  b.done(later);
});

test('an empty pool wakes after a config rollback without a new submission',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const {pool,worker,submit,done,sent}=setup();
  pool.workers.clear();
  let changed=true;
  pool.configCurrent=()=>!changed;
  pool.spawn=async()=>{pool.workers.set(0,worker);return worker;};
  const job=await submit('one');
  assert.equal(sent.length,0);
  changed=false;
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(sent,['one']);
  done(job);
});

test('separately imported pool modules cannot reuse progress IDs',async()=>{
  const url=pathToFileURL(join(dir,'worker-pending-timeout.mjs')).href;
  const a=setup((await import(url+'?one')).WorkerPool);
  const b=setup((await import(url+'?two')).WorkerPool);
  const one=await a.submit('a'),two=await b.submit('b');
  assert.notEqual(one.id,two.id);
  a.done(one);b.done(two);
});

test('configuration wait cannot leave an unserved request hanging indefinitely',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const {pool,submit}=setup();
  pool.workers.clear();
  pool.configCurrent=()=>false;
  const job=await submit('one',{requestTimeoutMs:3000});
  t.mock.timers.tick(3000);
  assert.match(await job.result,/configuration has not settled/);
  await pool.close();
  assert.equal(pool.pending.length,0);
});
