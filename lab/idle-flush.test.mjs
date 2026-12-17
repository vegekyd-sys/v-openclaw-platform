import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { name, patch } from './patch-idle-flush.mjs';

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const dist = (folder, file) => runtime
  ? readFileSync(join(runtime, 'openclaw/dist', file), 'utf8')
  : read('./release-files/' + folder + '/' + file);
const base = read('./release-files/run-start-phases/' + name);
const bytes = dist('idle-flush', name);
const memory = dist('session-budget-maintenance', 'agent-runner-memory-7VF-zwNt.js');
test('candidate overlay is exactly the patch of the deployed runner, with the deployed flush gate', () => {
  assert.equal(bytes, patch(base));
  assert.equal(createHash('sha256').update(memory).digest('hex'),
    'a7a2a568a8136ef40812e7de0459955ecada364d3541bcabeef81a8862b4014b');
});

function part(src, from, to) {
  const i = src.indexOf(from), j = src.indexOf(to, i);
  assert(i >= 0 && j > i, from);
  return src.slice(i, j);
}

// Exercise the actual accounting, scheduler, guard and cycle decision. Substitute
// the clock, storage, registry, model and delivery. Never invoke a live account.
function world(src = bytes) {
  const key = 'test', target = { sessionId: 's', sessionKey: key, lifecycleRevision: 'r', storePath: 'db' };
  const operation = { key };
  const entry = { ...target, agentHarnessId: 'codex', compactionCount: 3, contextTokens: 258400,
    totalTokens: 188951, memoryFlush: { kind: 'succeeded', compactionCount: 2 } };
  const turn = { cfg: {}, sessionKey: key, storePath: 'db', isHeartbeat: false,
    followupRun: { run: { ...target, model: 'test', runtimePolicySessionKey: 'policy' } },
    activeSessionEntry: entry, activeSessionStore: { [key]: entry }, replyOperation: operation,
    pendingToolTasks: new Set(), sessionCtx: {}, execution: { status: 'ok', resolved: {}, fallback: {},
      result: { meta: {agentMeta: { agentHarnessId: 'codex', contextTokens: 258400 }} },
      compaction: {durable: [{target, count: 1}]} } };
  const timers = new Set(), checks = [], calls = [], clear = [], noop = () => {};
  const env = {};
  let active = operation;
  const sandbox = { AbortController, AbortSignal, process: {env}, crypto: {createHash},
    setTimeout(fn, ms) { const t = {fn, ms}; timers.add(t); return t; },
    clearTimeout: timer => timers.delete(timer),
    replyRunRegistry: {get: () => active}, runAfterReplyOperationClear: (_, callback) => clear.push(callback),
    isGatewayWorkAdmissionClosed: () => false, getGatewayRestartDrainSignal: () => new AbortController().signal,
    runWithGatewayIndependentRootWorkAdmission: fn => fn(), createSubsystemLogger: () => ({info:noop}),
    logVerbose: noop, resolveFastModeState: () => ({enabled:false}), buildReplyUsageState: noop, recordReplyUsageState: noop,
    shouldPreserveUserFacingSessionStateForInputProvenance: () => false, resolveFallbackOriginModel: () => ({}),
    resolveFallbackTransition: () => ({nextState:{}}), incrementCompactionCount: () => entry.compactionCount,
    persistSessionUsageUpdate: noop, consolidateLiveModelSwitchAfterRun: noop, refreshSessionEntryFromStore: () => entry,
    normalizeLowercaseStringOrEmpty: s => s, bytes: 3000000,
    runMemoryFlushIfNeeded: async p => {
      checks.push(p);
      if (!api.due(entry, sandbox.bytes)) return {outcome:'skipped'};
      calls.push(p);
      return sandbox.model(p);
    },
    model: () => {entry.memoryFlush.compactionCount = entry.compactionCount; return {outcome:'completed'};}
  };
  const api = vm.runInNewContext([
    part(src, 'async function accountAgentTurnCompaction(', '/** Applies common accounting'),
    part(src, '//#region memory-flush-defer-v1', '//#endregion memory-flush-defer-v1'),
    part(memory, 'function resolvePositiveTokenCount(', 'function resolveResponsesServerCompactionThreshold('),
    part(memory, 'function resolveMaintenanceGateState(', '//#endregion'),
    'function due(entry, size) { const tokenCountForFlush = entry.totalTokens, flushThreshold = 234400, runtimeId = "codex", shouldForceFlushByTranscriptSize = size >= 2097152;',
    part(memory, 'const memoryFlushTokenTriggered =', 'if (!(memoryFlushTokenTriggered'),
    'return memoryFlushTokenTriggered || (shouldForceFlushByTranscriptSize && !flushedForCurrentCycle); }',
    '({accountAgentTurn, due, resolvePreReplyMemoryFlushDeferral, yieldDeferredMemoryFlush, resolveReplyActiveAfterDeferredFlushYield, deferredMemoryFlushJobs})'
  ].join('\n'), sandbox);
  return {api, entry, turn, env, calls, checks, timers, sandbox,
    account: () => api.accountAgentTurn(turn),
    release() {active = undefined; clear.splice(0).forEach(fn => fn());},
    fire() {assert.equal(timers.size, 1); const [t] = timers; timers.delete(t); assert.equal(t.ms, 120000);
      t.fn(); return api.deferredMemoryFlushJobs.get(key)?.running;},
    due: () => api.due(entry, sandbox.bytes)};
}

test('baseline leaves next turn blocked, patched runner checks at idle without moving the safety boundary', async () => {
  for (const src of [base, bytes]) {
    const w = world(src);
    await w.account();
    assert.equal(w.timers.size, 0);
    w.release();
    assert(w.due());
    const guard = tokenCount => w.api.resolvePreReplyMemoryFlushDeferral({
      enabled:true, hasSession:true, tokenCount, flushThreshold:234400, probe:{willCompact:false}});
    assert.equal(guard(175800).defer, true);
    assert.equal(guard(175801).reason, 'near-compaction');
    assert.equal(guard(188951).headroom, 58600);
    if (src === base) {assert.equal(w.timers.size, 0); continue;}
    await w.fire();
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].runtimePolicySessionKey, 'policy');
    assert.equal(w.calls[0].memoryFlushDeferred, true);
    assert.equal(w.due(), false);
  }
});
test('stale session, lifecycle, cycle and harness cannot receive the old check', async () => {
  for (const change of [{sessionId:'new'}, {lifecycleRevision:'new'}, {compactionCount:4}, {agentHarnessId:'worker'}]) {
    const w = world(); await w.account(); w.release(); Object.assign(w.entry, change);
    await w.fire(); assert.equal(w.checks.length, 0);
  }
});
test('disabled, non-durable, failed, heartbeat and non-Codex paths stay untouched', async () => {
  for (const change of [w => w.env.OPENCLAW_DEFER_PRE_REPLY_MEMORY_FLUSH = '0',
    w => w.turn.execution.compaction.durable = [], w => w.turn.execution.status = 'failed',
    w => w.turn.isHeartbeat = true, w => w.turn.execution.result.meta.agentMeta.agentHarnessId = 'worker']) {
    const w = world(); change(w); await w.account(); w.release(); assert.equal(w.timers.size, 0);
  }
});
test('rechecks eligibility at idle, never forces a run', async () => {
  for (const change of [w => w.entry.memoryFlush.compactionCount = 3, w => w.sandbox.bytes = 1000]) {
    const w = world(); await w.account(); w.release(); change(w); await w.fire();
    assert.equal(w.checks.length, 1); assert.equal(w.calls.length, 0);
  }
});
test('new steer turn aborts idle work and still owes the synchronous check', async () => {
  const w = world(); await w.account(); w.release();
  w.sandbox.model = p => new Promise(resolve => p.abortSignal.addEventListener('abort', () => resolve({outcome:'aborted'})));
  const running = w.fire();
  assert.equal(w.calls.length, 1);
  assert.equal(w.api.yieldDeferredMemoryFlush('test', 'inbound-turn'), true);
  assert.equal(w.api.resolveReplyActiveAfterDeferredFlushYield({sessionKey:'test', isActive:true}), false);
  await running;
  assert(w.calls[0].abortSignal.aborted);
  assert(w.due());
});

test('steer without a live injection target preserves one queued followup behind the reply', async () => {
  // VLab may omit the production queue setting. Pin it in the synthetic dispatch.
  const owner = {key:'test'}, replyOperationRunState = {};
  const events = [], noop = () => {};
  const steer = vm.runInNewContext(part(bytes, 'async function runActiveReplySteer(', '//#endregion') +
    '\nrunActiveReplySteer', {
    replyRunRegistry: {get: () => owner, resolveCurrentMessageInjectionTarget: () => undefined},
    parkSteerCandidate(key, run, queue) {
      assert.equal(queue.mode, 'steer');
      return {admit: async () => 'ready', fallback: () => events.push('followup')};
    },
    scheduleFollowupDrainAfterReplyOperationClear({operation}) {
      assert.equal(operation, owner);
      events.push('drain-on-clear');
    },
    logVerbose: noop
  });
  await steer({queueKey:'test', sessionKey:'test', followupRun:{run:{sessionId:'s'}},
    resolvedQueue:{mode:'steer'}, replyOperationRunState,
    releaseAdmissionTicket: () => events.push('release'), typing:{cleanup:noop}, touchActiveSessionEntry:noop});
  assert.deepEqual(events, ['drain-on-clear', 'release', 'followup']);
  assert.equal(replyOperationRunState.admission.mode, 'followup');
});

test('two compacting turns before idle coalesce onto the newer cycle', async () => {
  const w = world();
  await w.account();
  w.entry.compactionCount++;
  await w.account();
  w.release();
  await w.fire();
  assert.equal(w.calls.length, 1);
  assert.equal(w.entry.memoryFlush.compactionCount, 4);
});
