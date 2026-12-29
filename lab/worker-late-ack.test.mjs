import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';

// The pool, native bridge, wire protocol and harness result builder run unmodified.
// Model, AI host, transcript and channel endpoints are fixtures. Never inherit a real
// config, workspace or channel into a child.
const source = process.env.VLAB_CANDIDATE_RUNTIME
  ? join(process.env.VLAB_CANDIDATE_RUNTIME, 'production-worker')
  : fileURLToPath(new URL('../release/captured/lane-yield-20261214.worker/dist', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'worker-ack-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const dir = join(tmp, 'worker');
cpSync(source, dir, { recursive: true });
const hash = (file) =>
  createHash('sha256')
    .update(readFileSync(join(dir, file)))
    .digest('hex');
assert.equal(hash('worker-pool.mjs'), process.env.VLAB_CANDIDATE_RUNTIME && process.env.VLAB_JOINT_POOL_SHA
  ? process.env.VLAB_JOINT_POOL_SHA : '2a82bc5dfb72b1df4746d98ab14c27c766d705e12c1f00b60173a4d5b087049a');
assert.equal(
  hash('native-attempt-bridge.mjs'),
  'a4171b1eeb9163902a0351fc521bbe5698648f43bc669df9327ff635c59894a0',
);
assert.equal(hash('harness-result.mjs'), '0c52961add782e11e30feabc6f7ba852874c4ead671da15cffc1de160a8bcf7b');
const original = join(dir, 'original.mjs');
cpSync(new URL('./release-files/worker-node-plugin-tools/worker.mjs', import.meta.url), original);
assert.equal(hash('original.mjs'), 'b62e8b8d0739f307f601eb45fdda6d5961ce636c0f9ff2096e9d218ef4ecfb38');
if (!process.env.VLAB_CANDIDATE_RUNTIME) {
  cpSync(new URL('./release-files/worker-late-ack/worker.mjs', import.meta.url), join(dir, 'worker.mjs'));
}
assert.equal(hash('worker.mjs'), 'bff93f8fc76004ad4d734f820694b89924c76c4a82a2b31ff06079b9d7edabee');
console.log('Testing worker.mjs', hash('worker.mjs'));
const { WorkerPool } = await import(join(dir, 'worker-pool.mjs'));
const sdk = join(tmp, 'dist/plugin-sdk');
const ai = join(tmp, 'node_modules/@openclaw/ai/dist');
for (const path of [sdk, ai]) mkdirSync(path, { recursive: true });
writeFileSync(
  join(ai, 'index.mjs'),
  `
  export function getAiTransportHost() { return {}; }
  export function configureAiTransportHost() {}
`,
);
writeFileSync(
  join(sdk, 'session-transcript-runtime.js'),
  'exports.readVisibleSessionTranscriptMessageEntries = () => [];',
);
const runtime = join(sdk, 'fixture.mjs');
writeFileSync(
  runtime,
  `
  import { mock } from 'node:test';
  import { once } from 'node:events';
  export const loadConfig = () => ({});
  export const resolveAgentWorkspaceDir = () => process.env.HOME;
  export const resolveAgentDir = resolveAgentWorkspaceDir;
  export const acquireAgentRunPreparedModelRuntime = () => ({ release() {} });
  const listeners = new Set();
  export function onAgentEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  mock.timers.enable({apis: ['setTimeout']});
  process.on('message', msg => {
    if (msg.type === 'advance') mock.timers.tick(msg.ms);
    if (msg.type === 'finish') process.emit('fixture-finish');
    if (msg.type === 'advance' || msg.type === 'barrier') setImmediate(() => process.send({ type: 'synced' }));
  });
  export async function agentCommandFromGatewayIngress(input) {
    const { runId, message, abortSignal } = input;
    const bridge = globalThis[Symbol.for('versa.vlab.native-attempt-91-v1')];
    const native = bridge.prepare(input);
    process.send({ type: 'fixture-execution' });
    if (message !== 'block') {
      for (const fn of listeners) fn({runId, stream:'assistant', data:{text:'preview'}});
    }
    // A native callback behind the global notification has its own failure
    // recorder. The command keeps doing independent work until told to finish.
    if (message === 'twice') {
      for (const fn of listeners) fn({runId, stream:'assistant', data:{text:'second'}});
    }
    if (message === 'sent') {
      const receipt = await bridge.executeMessage({
        runId, sessionId:input.sessionId, agentSessionKey:input.sessionKey
      }, 'test-tool', {text:'final'}, abortSignal);
      if (!receipt.handled || !receipt.result.accepted) throw Error('message was not accepted');
    }
    if (message !== 'global-only') void native.onBlockReply({ text:'block' });
    await once(process, 'fixture-finish', {signal: abortSignal});
    if (message === 'throw') throw Error('fixture command failed');
    process.send({ type: 'fixture-command-end' });
    return {
      payloads: [{ text:'final' }],
      ...(message === 'sent' ? {
        didSendViaMessagingTool: true, didDeliverSourceReplyViaMessageTool: true,
        messagingToolSentTexts: ['final']
      } : {})
    };
  }
`,
);

async function setup(t, workerPath) {
  const pool = new WorkerPool({
    workerPath,
    maxWorkers: 1,
    requestTimeoutMs: 5000,
    startupTimeoutMs: 5000,
    workerEnv: { HOME: tmp, VLAB_OPENCLAW_AGENT_RUNTIME: runtime, OPENCLAW_WORKER_EAGER_PREPARE: '0' },
  });
  t.after(() => pool.close());
  const { child } = await pool.spawn(0);
  const wire = [],
    events = [],
    acknowledgements = [],
    visible = [];
  const send = child.send.bind(child);
  child.send = (msg, ...args) => {
    if (msg.type !== 'stream-event-ack') return send(msg, ...args);
    acknowledgements.push(msg);
    child.emit('ack-held', msg);
    return true;
  };
  child.on('message', (msg) => {
    wire.push(msg);
    child.emit('seen-' + msg.type);
  });
  async function sync(ms = 0) {
    const ready = once(child, 'seen-synced', { signal: AbortSignal.timeout(3000) });
    send(ms ? { type: 'advance', ms } : { type: 'barrier' });
    await ready;
  }
  async function ack(index) {
    while (acknowledgements.length <= index)
      await once(child, 'ack-held', { signal: AbortSignal.timeout(3000) });
    return acknowledgements[index];
  }
  async function run(message = 'normal', reject = false) {
    const { requestId, promise } = await pool.submit(
      'agent:fixture:ack',
      {
        kind: 'agent',
        gatewayMessageTool: true,
        harnessAttempt: true,
        nativeAttempt91: true,
        agentId: 'fixture',
        runId: randomUUID(),
        sessionId: 'ack-test',
        message,
        eventCallbackNames: ['onAgentEvent', 'onBlockReply'],
      },
      {
        onGatewayToolRequest(request) {
          assert.equal(request.kind, 'native-message');
          assert.equal(request.toolCallId, 'test-tool');
          visible.push(request.args.text);
          return { accepted: true };
        },
        onEvent(event) {
          events.push(event.name);
          if (event.name === reject) throw Object.assign(new Error('delivery denied'), { code: 'DENIED' });
        },
      },
    );
    promise.catch(() => {});
    return { requestId, promise };
  }
  return { pool, wire, visible, events, run, send, sync, ack, finish: () => send({ type: 'finish' }) };
}

for (const baseline of [true, false])
  test(
    baseline
      ? 'production baseline ignores the 44s positive ack and throws at native drain'
      : 'the same late ack delivers the next callback and the final result once',
    async (t) => {
      const h = await setup(t, baseline ? original : undefined);
      const { promise } = await h.run();
      const first = await h.ack(0);
      await h.sync(44000);
      assert.deepEqual(h.events, ['onAgentEvent']);
      h.send(first);
      await h.sync();
      h.finish();
      if (baseline) {
        await assert.rejects(promise, { code: 'VLAB_WORKER_STREAM_ACK_TIMEOUT' });
        assert.deepEqual(h.events, ['onAgentEvent']);
        assert.equal(h.wire.filter((e) => e.type === 'fixture-command-end').length, 1);
        return;
      }
      h.send(await h.ack(1));
      const result = await promise;
      assert.deepEqual(h.events, ['onAgentEvent', 'onBlockReply']);
      assert.deepEqual(result.attempt.assistantTexts, ['final']);
      assert.deepEqual(result.payloads, [{ text: 'final' }]);
      // Test sink only. Worker IPC success does not prove channel acceptance.
      h.visible.push(...result.attempt.assistantTexts);
      assert.deepEqual(h.visible, ['final']);
      assert.equal(h.wire.filter((e) => e.type === 'fixture-execution').length, 1);
      assert.equal(h.wire.filter((e) => e.type === 'response').length, 1);
    },
  );

const timeout = { code: 'VLAB_WORKER_STREAM_ACK_TIMEOUT' };
for (const mode of ['normal', 'global-only']) {
  test('no confirmation at command end fails without waiting for another timer: ' + mode, async (t) => {
    const h = await setup(t);
    const { promise } = await h.run(mode);
    const late = await h.ack(0);
    await h.sync(30000);
    h.finish();
    await assert.rejects(promise, timeout);
    h.send(late);
    await h.sync();
    assert.deepEqual(h.events, ['onAgentEvent']);
    assert.equal(h.wire.filter((e) => e.type === 'response').length, 1);
  });
}

test('late Gateway rejection retains its actual error and stops subsequent delivery', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('normal', 'onAgentEvent');
  const nack = await h.ack(0);
  assert.equal(nack.ok, false);
  await h.sync(44000);
  h.send(nack);
  h.send({ ...nack, ok: true });
  h.finish();
  await assert.rejects(promise, { code: 'DENIED', message: 'delivery denied' });
  assert.deepEqual(h.events, ['onAgentEvent']);
});

test('late ack cannot rescue an unconfirmed block reply', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('block');
  const late = await h.ack(0);
  await h.sync(30000);
  h.send(late);
  h.finish();
  await assert.rejects(promise, timeout);
  assert.deepEqual(h.events, ['onBlockReply']);
});

test('one late notification per request, bounded even while the command is still running', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run();
  const first = await h.ack(0);
  await h.sync(30000);
  await h.sync(30000);
  h.send(first);
  h.finish();
  await assert.rejects(promise, timeout);
  assert.deepEqual(h.events, ['onAgentEvent']);
});

test('a second overdue event cannot renew the budget', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('twice');
  const first = await h.ack(0);
  await h.sync(31000);
  h.send(first);
  const second = await h.ack(1);
  await h.sync(31000);
  h.send(second);
  h.finish();
  await assert.rejects(promise, timeout);
  assert.deepEqual(h.events, ['onAgentEvent', 'onAgentEvent']);
});

test('wrong identities and duplicate acks cannot release a callback or replay tool work', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('sent');
  const first = await h.ack(0);
  await h.sync(31000);
  h.send({ ...first, requestId: 'other' });
  h.send({ ...first, eventId: 'other' });
  await h.sync();
  assert.deepEqual(h.events, ['onAgentEvent']);
  h.send(first);
  const block = await h.ack(1);
  h.send(first);
  h.finish();
  await h.sync();
  assert.equal(
    h.wire.some((e) => e.type === 'response'),
    false,
  );
  h.send(block);
  const { attempt } = await promise;
  assert.equal(attempt.didSendViaMessagingTool, true);
  assert.equal(attempt.didDeliverSourceReplyViaMessageTool, true);
  assert.deepEqual(attempt.messagingToolSentTexts, ['final']);
  assert.equal(h.wire.filter((e) => e.type === 'gateway-tool-request').length, 1);
  assert.deepEqual(h.visible, ['final']);
  assert.deepEqual(h.events, ['onAgentEvent', 'onBlockReply']);
});

test('cancel while overdue retires the owner, a late ack cannot complete the next turn', async (t) => {
  const h = await setup(t);
  const first = await h.run();
  const stale = await h.ack(0);
  await h.sync(44000);
  assert.equal(h.pool.cancel(first.requestId).state, 'active');
  await assert.rejects(first.promise, { name: 'AbortError' });
  const next = await h.run();
  const current = await h.ack(1);
  h.send(stale);
  await h.sync();
  assert.deepEqual(h.events, ['onAgentEvent', 'onAgentEvent']);
  h.send(current);
  h.send(await h.ack(2));
  h.finish();
  assert.deepEqual((await next.promise).attempt.assistantTexts, ['final']);
  assert.deepEqual(h.events, ['onAgentEvent', 'onAgentEvent', 'onBlockReply']);
});

test('a recovered notification cannot hide a failed block or replay an accepted tool call', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('sent', 'onBlockReply');
  const first = await h.ack(0);
  await h.sync(44000);
  h.send(first);
  const block = await h.ack(1);
  assert.equal(block.ok, false);
  h.send(block);
  h.finish();
  await assert.rejects(promise, { code: 'DENIED' });
  assert.deepEqual(h.visible, ['final']);
  assert.equal(h.wire.filter((e) => e.type === 'fixture-execution').length, 1);
});

test('command already draining gets no extra time even for a global notification', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('global-only');
  const first = await h.ack(0);
  h.finish();
  await h.sync();
  assert.equal(
    h.wire.some((e) => e.type === 'fixture-command-end'),
    true,
  );
  await h.sync(30000);
  h.send(first);
  await assert.rejects(promise, timeout);
});

test('a timely global ack keeps the ordinary post-command tail working', async (t) => {
  const h = await setup(t);
  const { promise } = await h.run('global-only');
  const first = await h.ack(0);
  h.finish();
  await h.sync(29000);
  h.send(first);
  assert.deepEqual((await promise).attempt.assistantTexts, ['final']);
});

test('command failure while notification is overdue cannot be turned into success by late ack',async t=>{
  const h=await setup(t);
  const {promise}=await h.run('throw');
  const late=await h.ack(0);
  await h.sync(44000);
  h.finish();
  await assert.rejects(promise,/fixture command failed/);
  h.send(late);
  await h.sync();
  assert.equal(h.wire.filter(e=>e.type==='response').length,1);
  assert.deepEqual(h.visible,[]);
});
