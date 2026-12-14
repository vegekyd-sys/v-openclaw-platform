import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MARKER, patchMonitor } from './patch-feishu-lane-release.mjs';
import { FILES, OUTPUT_DIR, PLAN } from './build-feishu-lane-release.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, PLAN), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const NAME = 'monitor.account-WFdlCDhR.js';
const base = fs.readFileSync(path.join(repo, FILES[0].base, NAME), 'utf8');
const patched = fs.readFileSync(path.join(repo, OUTPUT_DIR, NAME), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Loads createFeishuDurableIngress (and its marker helpers) from a monitor build with the
// channel-ingress monitor stubbed, so the deliver/drain options it builds can be driven directly.
function loadDurableIngress(source) {
  const start = source.indexOf(source.includes(`// ${MARKER}: queued messages stop`) ? `// ${MARKER}: queued messages stop` : 'function createFeishuDurableIngress(options) {');
  const end = source.indexOf('\n}\n', source.indexOf('function createFeishuDurableIngress(options) {')) + 3;
  const body = source.slice(start, end);
  let captured;
  const deps = {
    createChannelIngressMonitor: (options) => {
      captured = options;
      return { admit: async () => {}, start: async () => {}, stop: async () => {}, waitForIdle: async () => {} };
    },
    getFeishuRuntime: () => ({ state: {} }),
    inspectFeishuIngressEnvelope: () => null,
    parseRawEnvelope: (raw) => JSON.parse(raw),
    isRecord$1: (value) => Boolean(value) && typeof value === 'object',
    normalizeNullableString: (value) => (typeof value === 'string' && value.trim() ? value.trim() : null),
    formatErrorMessage: String,
    resolveFeishuIngressNonRetryableFailure: () => undefined,
    FeishuIngressPermanentError: Error,
    FEISHU_INGRESS_PAYLOAD_VERSION: 1,
    FEISHU_INGRESS_POLL_INTERVAL_MS: 500,
    DEFAULT_INGRESS_ADOPTION_STALL_MS: 300000,
    resolveFeishuRuntimeAccount: () => ({ configured: false }),
    createFeishuClient: () => { throw new Error('no client in unit test'); },
  };
  const factory = new Function(...Object.keys(deps), `${body}\nreturn createFeishuDurableIngress;`);
  const createFeishuDurableIngress = factory(...Object.values(deps));
  return (dispatcher, extra = {}) => {
    const ingress = createFeishuDurableIngress({ accountId: 'default', dispatcher, runtime: {}, ...extra });
    return { ingress, options: captured };
  };
}

function fakeLifecycle() {
  const abortController = new AbortController();
  const calls = [];
  return {
    calls,
    abortController,
    lifecycle: {
      abortSignal: abortController.signal,
      onAdopted: async () => { calls.push('adopted'); },
      onDeferred: () => { calls.push('deferred'); },
      onDeferredHeartbeat: () => { calls.push('heartbeat'); },
      onAdoptionFinalizing: () => { calls.push('finalizing'); },
      onAbandoned: async () => { calls.push('abandoned'); },
      onFailed: async () => { calls.push('failed'); },
      onCancelled: async () => { calls.push('cancelled'); },
    },
  };
}

test('plan replaces V bytes and rebuilds byte-identically', () => {
  assert.deepEqual(plan.files, FILES.map((f) => ({ source: `${OUTPUT_DIR}/${f.name}`, target: `${f.target}/${f.name}`, before: f.before })));
  assert.equal(sha(base), FILES[0].before);
  assert.equal(patchMonitor(base), patched);
  assert(patched.includes(MARKER));
  assert.throws(() => patchMonitor(patched), /already applied/u);
  const check = spawnSync(process.execPath, ['--check', path.join(repo, OUTPUT_DIR, NAME)], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

test('V bytes hold the chat lane (the defect); the patch releases it', () => {
  const before = loadDurableIngress(base)({ invoke: async () => ({ kind: 'completed' }) });
  assert.equal(before.options.drain.deferredLaneOccupancy, undefined, 'core default is "hold"');
  const after = loadDurableIngress(patched)({ invoke: async () => ({ kind: 'completed' }) });
  assert.equal(after.options.drain.deferredLaneOccupancy, 'release');
});

test('a buffered message keeps its lane until the reply pipeline queues it, then heartbeats until adoption', async () => {
  let wrapped;
  const load = loadDurableIngress(patched);
  const { ingress, options } = load({
    invoke: async (data) => {
      wrapped = ingress.resolveLifecycle(data);
      return { kind: 'deferred' }; // debounce buffered, no reply admission yet
    },
  }, { adoptionStallTimeoutMs: 3000 });
  const { lifecycle, calls } = fakeLifecycle();
  let settled = false;
  const delivery = options.deliver(JSON.stringify({ event_id: 'evt-1' }), lifecycle, { id: 'evt-1' }).then((r) => { settled = true; return r; });
  await sleep(20);
  assert.equal(settled, false, 'deliver must wait for the handoff, not return on buffering');
  let acked = 0;
  wrapped.registerQueuedAckHandler(() => { acked += 1; });
  assert.equal(wrapped.onDeferred(), undefined, 'onDeferred keeps the queue contract (not false)');
  assert.deepEqual(await delivery, { kind: 'deferred' });
  assert.equal(acked, 1, 'queued receipt fires once');
  await sleep(2200); // heartbeat every adoptionStallTimeoutMs / 3 (min 1 s)
  const beats = calls.filter((c) => c === 'heartbeat').length;
  assert(beats >= 2, `expected heartbeats while queued, got ${beats}`);
  await wrapped.onAdopted();
  const afterAdopt = calls.filter((c) => c === 'heartbeat').length;
  await sleep(1200);
  assert.equal(calls.filter((c) => c === 'heartbeat').length, afterAdopt, 'heartbeat stops at adoption');
  assert.deepEqual(calls.filter((c) => c !== 'heartbeat'), ['deferred', 'adopted']);
});

test('a message adopted directly (no active work) gets no receipt and no heartbeat', async () => {
  let wrapped;
  const { ingress, options } = loadDurableIngress(patched)({
    invoke: async (data) => { wrapped = ingress.resolveLifecycle(data); setTimeout(() => wrapped.onAdopted(), 10); return { kind: 'deferred' }; },
  }, { adoptionStallTimeoutMs: 3000 });
  const { lifecycle, calls } = fakeLifecycle();
  const delivery = options.deliver(JSON.stringify({ event_id: 'evt-2' }), lifecycle, { id: 'evt-2' });
  let acked = 0;
  await sleep(1);
  wrapped.registerQueuedAckHandler(() => { acked += 1; });
  assert.deepEqual(await delivery, { kind: 'deferred' });
  await sleep(1200);
  assert.equal(acked, 0);
  assert.deepEqual(calls, ['adopted']);
});

test('abort before the handoff abandons the claim and stops waiting', async () => {
  const { ingress, options } = loadDurableIngress(patched)({ invoke: async () => ({ kind: 'deferred' }) });
  void ingress;
  const { lifecycle, calls, abortController } = fakeLifecycle();
  const delivery = options.deliver(JSON.stringify({ event_id: 'evt-3' }), lifecycle, { id: 'evt-3' });
  await sleep(10);
  abortController.abort(new Error('stalled'));
  await assert.rejects(delivery, /stalled/u);
  assert.deepEqual(calls, ['abandoned']);
});

test('a queued message that is aborted later is not abandoned (it already sits in the followup queue)', async () => {
  let wrapped;
  const load = loadDurableIngress(patched);
  const { ingress, options } = load({
    invoke: async (data) => {
      wrapped = ingress.resolveLifecycle(data);
      return { kind: 'deferred' };
    },
  });
  const { lifecycle, calls, abortController } = fakeLifecycle();
  const delivery = options.deliver(JSON.stringify({ event_id: 'evt-q' }), lifecycle, { id: 'evt-q' });
  await sleep(10);
  wrapped.onDeferred();
  abortController.abort(new Error('shutdown')); // same tick as the handoff
  assert.deepEqual(await delivery, { kind: 'deferred' });
  assert.deepEqual(calls, ['deferred']);
});

test('heartbeats end with abort, cancel and failure', async () => {
  for (const end of ['abort', 'onCancelled', 'onFailed', 'onAbandoned']) {
    let wrapped;
    const { ingress, options } = loadDurableIngress(patched)({
      invoke: async (data) => { wrapped = ingress.resolveLifecycle(data); wrapped.onDeferred(); return { kind: 'deferred' }; },
    }, { adoptionStallTimeoutMs: 3000 });
    const { lifecycle, calls, abortController } = fakeLifecycle();
    await options.deliver(JSON.stringify({ event_id: `evt-${end}` }), lifecycle, { id: `evt-${end}` });
    if (end === 'abort') abortController.abort(new Error('x'));
    else await wrapped[end](new Error('x'));
    const n = calls.filter((c) => c === 'heartbeat').length;
    await sleep(1200);
    assert.equal(calls.filter((c) => c === 'heartbeat').length, n, `${end} stops the heartbeat`);
  }
});

test('the message handler gives back its dedupe claim on abort and registers the queued receipt', () => {
  const at = patched.indexOf(`// ${MARKER}: a claim the watchdog or shutdown aborts`);
  assert(at > 0);
  const block = patched.slice(at, at + 1400);
  assert.match(block, /abortSignal\.addEventListener\("abort", releaseOnAbort, \{ once: true \}\)/u);
  assert.match(block, /registerQueuedAckHandler\?\.\(/u);
  assert.match(block, /messageId\?\.startsWith\("om_"\)/u);
  // The handler region it extends: the durable path's dedupe claim and debounce entry.
  const handlerStart = patched.lastIndexOf('const claim = await claimUnprocessedFeishuMessage({', at);
  assert(at - handlerStart < 1200, 'patch sits right after the handler claims the message');
});

test('the queued receipt emoji defaults to OnIt and can be switched off', () => {
  const at = patched.indexOf('function vResolveFeishuQueuedAckEmoji()');
  const fn = new Function('process', `${patched.slice(at, patched.indexOf('\n}\n', at) + 2)}\nreturn vResolveFeishuQueuedAckEmoji();`);
  assert.equal(fn({ env: {} }), 'OnIt');
  assert.equal(fn({ env: { OPENCLAW_FEISHU_QUEUED_ACK_EMOJI: 'off' } }), undefined);
  assert.equal(fn({ env: { OPENCLAW_FEISHU_QUEUED_ACK_EMOJI: 'Get' } }), 'Get');
});
