// Captured post-attach orchestration and Worker registration, pool, child and
// IPC. Only the SDK, plugin host loop and primary backend are local fixtures.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { before, capture, patch } from '../lab/patch-worker-cold-start.mjs';

const dir = mkdtempSync(join(tmpdir(), 'worker-vds-'));
const sdk = join(dir, 'dist', 'plugin-sdk');
const plugin = join(dir, 'worker');
const key = Symbol.for('versa.vlab-agent-worker-isolation.shared-pool-v1');
const ref = 'deepseek/vds-deepseek-flash';
const immediate = () => new Promise(resolve => setImmediate(resolve));
const load = file => import(pathToFileURL(file).href);
const saved = process.env;
process.env = { NODE_TEST_CONTEXT: saved.NODE_TEST_CONTEXT, HOME: dir, TMPDIR: dir, OPENCLAW_STATE_DIR: dir,
  OPENCLAW_WORKER_COMPILE_CACHE: '0', VLAB_WORKER_NODE_PLUGIN_TOOLS: '0',
  VLAB_OPENCLAW_AGENT_RUNTIME: join(sdk, 'agent-runtime.js') };
after(() => { process.env = saved; rmSync(dir, { recursive: true, force: true }); });
mkdirSync(sdk, { recursive: true });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
cpSync(capture, plugin, { recursive: true });
for (const file of Object.keys(before)) {
  const target = join(plugin, file);
  writeFileSync(target, patch(file, readFileSync(target, 'utf8')));
}
for (const name of ['agent-harness-runtime', 'agent-harness-task-runtime', 'session-transcript-runtime']) {
  writeFileSync(join(sdk, name + '.js'), 'export {};');
}
writeFileSync(join(sdk, 'diagnostic-runtime.js'), 'export function onInternalDiagnosticEvent() {}');
writeFileSync(join(sdk, 'agent-runtime.js'), `
  export const loadConfig = () => ({});
  export const agentCommandFromGatewayIngress = () => { throw Error('no model calls'); };
  export const resolveAgentDir = () => process.env.HOME;
  export const resolveAgentWorkspaceDir = resolveAgentDir;
  export const acquireAgentRunPreparedModelRuntime = () => ({ release() {} });
  export const prewarmAgentCommandRuntimes = async () => {
    if (process.env.VLAB_WORKER_CHILD !== '1' || process.env.OPENCLAW_STATE_DIR !== process.env.HOME ||
        !process.env.OPENCLAW_CONFIG_PATH.startsWith(process.env.HOME + '/') ||
        process.env.OPENCLAW_DB91_INTEGRITY_EPOCH) throw new Error('unsafe fixture');
    process.send({type: 'fixture-prewarm'});
    await new Promise(resolve => {
      const wake = m => {
        if (m.type === 'finish-prewarm') { process.off('message', wake); resolve(); }
      };
      process.on('message', wake);
    });
    return { sessionStorePrepared: true };
  };
`);
for (const [file, code] of Object.entries({
  'gateway-caller-context-test': 'function withoutGatewayToolCallerIdentity() {} export { withoutGatewayToolCallerIdentity as o };',
  'gateway-request-scope-test': 'function withPluginRuntimeGatewayContextResolver() {} export { withPluginRuntimeGatewayContextResolver as s };',
  'subagent-announce-test': 'function runSubagentAnnounceFlow() {} export { runSubagentAnnounceFlow };',
  'subagent-announce-origin-test': 'export {};',
  'agent-harness-task-runtime-scope-BNJRhh_H': 'export {};',
  'services-d6sHwM-q': `export async function startPluginServices({registry}) {
    for (const service of registry.services) await service.start(registry.context);
    return {stop: async () => {}};
  }`,
})) writeFileSync(join(dir, 'dist', file + '.js'), code);

const startup = readFileSync(new URL('../release/captured/workboard-sweep-20270101/dist/server-startup-post-attach-BPE6Pv6n.js', import.meta.url), 'utf8');
const body = startup.slice(startup.indexOf('async function publishStartupModelRuntime('),
  startup.indexOf('const defaultGatewayPostAttachRuntimeDeps'));
assert.match(body, /await startPluginServices/);
writeFileSync(join(dir, 'dist', 'startup.mjs'), `
  const hasConfiguredInternalHooks = () => false, hasGatewayStartupInternalHookListeners = () => false,
    shouldSkipStartupModelPrewarm = () => false, isTruthyEnvValue = Boolean,
    measureStartup = (_, name, run) => run(), withPluginRuntimeRegistryScope = (_, run) => run(),
    loadMainSessionRestartRecoveryMarkingModule = () => ({markStartupOrphanedMainSessionsForRecovery(){}}),
    loadGetReplyFromConfigRuntime = () => ({prewarmConfigDrivenReplyRuntime(){}}),
    createDeferredCore = () => Promise.withResolvers();
  ${body}
  export {startGatewaySidecars};
`);
const { startGatewaySidecars } = await load(join(dir, 'dist', 'startup.mjs'));
// Exercise the captured selector's forced-plugin branch. The configured
// runtime policy and the Codex endpoint are fixtures, with no auth or network.
const selection = readFileSync(new URL('../release/captured/workboard-sweep-20270101/dist/selection-BC0YSSFq.js', import.meta.url), 'utf8');
writeFileSync(join(dir, 'dist', 'select.mjs'), `
  export function select(harnesses, config) {
    const listPluginAgentHarnesses = () => harnesses;
    const resolveAgentHarnessAvailabilityDecision = p => ({
      policy: {runtime: p.config.agents.defaults.models[p.provider + '/' + p.modelId].agentRuntime.id}
    });
    const createOpenClawAgentHarness = () => ({id:'openclaw'});
    const isBuiltInOpenClawAgentHarness = h => h.id === 'openclaw';
    const resolveAgentHarnessOwnerPluginId = h => h.pluginId;
    ${selection.slice(selection.indexOf('function selectAgentHarnessDecision('), selection.indexOf('async function runAgentHarnessAttempt('))}
    ${selection.slice(selection.indexOf('function listHarnessCandidates('), selection.indexOf('function logAgentHarnessSelection('))}
    const [provider, modelId] = config.agents.defaults.model.primary.split('/');
    return selectAgentHarnessDecision({provider, modelId, config});
  }
`);
const {select} = await load(join(dir, 'dist', 'select.mjs'));
const { default: candidate } = await load(join(plugin, 'index.mjs'));
const { default: original } = await load(join(capture, 'index.mjs'));
const { awaitWorkerRuntime } = await load(join(plugin, 'worker-runtime-lifecycle.mjs'));

function fixture(t, { implementation = candidate, runtime = 'codex', primary = ref, main = ref, override, disabled } = {}) {
  const config = { channels: {}, cron: {enabled: false}, browser: {enabled: false},
    agents: { defaults: { model: { primary }, models: { [ref]: { agentRuntime: {id: runtime} } } },
      entries: { makaron: {model: main} } } };
  if (override) config.agents.entries.makaron.models = { [ref]: {agentRuntime: {id: override}} };
  if (disabled) config.plugins = {entries: {codex: {enabled: false}}};
  const gatewayConfigPath = join(dir, 'gateway.json');
  const workerConfigPath = join(dir, 'worker.json');
  writeFileSync(gatewayConfigPath, JSON.stringify(config));
  const methods = new Map(), context = {}, events = [];
  let service, reply;
  const harnesses = [{id:'codex', pluginId:'codex', runAttempt: async text => 'local:' + text}];
  const logger = { info() {}, warn: msg => events.push(msg) };
  const api = { config, logger, registerCompactionProvider() {}, registerRealtimeVoiceProvider() {},
    on() {}, registerAgentHarness(h) { harnesses.push(h); }, registerService(s) { service = s; },
    registerGatewayMethod(id, handler) { methods.set(id, handler); },
    pluginConfig: { gatewayConfigPath, workerConfigPath, minWorkers: 2, maxWorkers: 2, warmSpareWorkers: 0 } };
  implementation.register(api);
  const live = () => globalThis[key];
  const status = () => new Promise((resolve, reject) => {
    methods.get('vlab.workers.status')({respond: (ok, result) => ok ? resolve(result) : reject(result)}).catch(reject);
  });
  const stop = () => service.stop(context);
  t.after(async () => { await stop(); if (live()) await live().pool.close(); delete globalThis[key]; });
  const start = () => service.start(context);
  const boot = async (prewarm = () => events.push('primary')) => {
    const result = await startGatewaySidecars({ cfg: config, log: logger,
      pluginRegistry: { context, services: [service, {start() {
        events.push('next service');
        reply = async text => {
          const decision = select(harnesses, config);
          assert.ok(decision.candidates.some(c => c.id === 'vlab-worker'));
          assert.equal(decision.selectedReason, 'forced_plugin');
          assert.equal(decision.selectedHarnessId, 'codex');
          return decision.harness.runAttempt(text);
        };
      }}] },
      prewarmPrimaryModel: prewarm, startChannels: async () => events.push('channels'),
      shouldCreatePostReadySidecars: () => false });
    assert.ok(result.pluginServices);
    events.push('sidecars returned');
  };
  return { boot, reply: text => reply(text), start, live, stop, events, status, context, api };
}
function release(pool) {
  for (const w of pool.workers.values()) w.child.send({type: 'finish-prewarm'});
}
function observePrewarm(pool) {
  const receive = pool.onMessage.bind(pool);
  const both = Promise.withResolvers();
  const seen = new Set();
  pool.onMessage = (w, message) => {
    if (message.type === 'fixture-prewarm') {
      seen.add(w.slot);
      if (seen.size === 2) both.resolve();
    } else receive(w, message);
  };
  return both.promise;
}

test('VDS startup completes while both captured children are blocked in prewarm', {timeout: 10000}, async t => {
  const f = fixture(t);
  const {pool} = f.live();
  const waiting = observePrewarm(pool);
  await f.boot();
  assert.deepEqual(f.events, ['primary', 'channels', 'next service', 'sidecars returned']);
  await waiting;
  const status = await f.status();
  assert.equal(status.startupMode, 'background-vds');
  assert.equal(status.startupPhase, 'warming');
  assert.equal(status.workers.filter(w => w.ready).length, 0);
  assert.equal(await f.reply('ping'), 'local:ping');
  assert.equal((await f.status()).pending, 0);
  await f.start();
  assert.equal(pool.workers.size, 2);
  release(pool);
  await f.live().serviceOwner.startPromise;
  assert.equal((await f.status()).startupPhase, 'ready');
  assert.equal((await pool.dispatch('agent:test', {kind: 'ping'})).kind, 'ping');
});

for (const [label, options] of Object.entries({
  captured: { implementation: original }, 'non-VDS': {primary:'other/model'},
  'disabled Codex': {disabled:true}, 'per-agent Worker runtime': {override:'vlab-worker'},
  'VDS through Worker': {runtime:'vlab-worker'}, 'main override': {main:'other/model'},
})) {
  test(label + ' retains blocking readiness', {timeout: 10000}, async t => {
    const f = fixture(t, options);
    const {pool} = f.live();
    const waiting = observePrewarm(pool);
    const boot = f.boot();
    await waiting;
    assert.deepEqual(f.events, ['primary', 'channels']);
    release(pool);
    await boot;
    assert.equal(f.events.at(-1), 'sidecars returned');
    assert.equal((await f.status()).startupMode, undefined);
  });
}

test('a failed primary startup still gates services and starts no children', async t => {
  const f = fixture(t);
  await assert.rejects(f.boot(() => {throw Error('fixture primary failed');}), /primary failed/);
  assert.equal(f.live().pool.workers.size, 0);
  assert.deepEqual(f.events, []);
});

async function failColdBoot(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const f = fixture(t);
  await f.start();
  const old = f.live();
  const owner = old.serviceOwner;
  const waiting = observePrewarm(old.pool);
  await waiting;
  t.mock.timers.tick(180000);
  await immediate();
  assert.ok(old.pool.closePromise);
  await old.pool.closePromise;
  await immediate();
  assert.equal(old.pool.workers.size, 0);
  assert.equal(owner.retryDelayMs, 30000);
  assert.equal((await f.status()).startupPhase, 'retrying');
  await assert.rejects(awaitWorkerRuntime(key, old), /no active service generation/);
  return { ...f, old, owner };
}

test('zero ready slots recover under the same owner after bounded backoff', {timeout: 10000}, async t => {
  const f = await failColdBoot(t);
  // A metadata-only registration cannot steal the retry while the pool is closed.
  candidate.register({...f.api, registerService() {}, registerGatewayMethod() {}});
  t.mock.timers.tick(29999);
  assert.equal(f.live(), f.old);
  t.mock.timers.tick(1);
  await immediate();
  const fresh = f.live();
  assert.notEqual(fresh, f.old);
  assert.equal(fresh.serviceOwner, f.owner);
  assert.equal(f.old.serviceOwner, undefined);
  await observePrewarm(fresh.pool);
  release(fresh.pool);
  await f.owner.startPromise;
  assert.equal((await f.status()).startupPhase, 'ready');
  assert.equal((await awaitWorkerRuntime(key, f.old)).pool, fresh.pool);
  assert.equal((await fresh.pool.dispatch('agent:test', {kind:'ping'})).kind, 'ping');
});

test('stop cancels a pending background retry without waiting for its timer', {timeout: 10000}, async t => {
  const f = await failColdBoot(t);
  await f.stop();
  t.mock.timers.tick(300000);
  await immediate();
  assert.equal(f.live(), f.old);
  assert.equal(f.old.serviceOwner, undefined);
  assert.equal(f.old.pool.workers.size, 0);
});

test('stop before deferred fork never launches a child', async t => {
  const f = fixture(t);
  let forks = 0;
  const pool = f.live().pool;
  const spawn = pool.spawn.bind(pool);
  pool.spawn = slot => { forks++; return spawn(slot); };
  await f.start();
  await f.stop();
  await immediate();
  assert.equal(forks, 0);
});

test('config roll cannot replace a starting generation, and shutdown does not replay work',
  {timeout: 10000}, async t => {
    const f = fixture(t);
    const pool = f.live().pool;
    const waiting = observePrewarm(pool);
    await f.start();
    await waiting;
    const {rollWorkerRuntime} = await load(join(plugin, 'worker-runtime-lifecycle.mjs'));
    await assert.rejects(rollWorkerRuntime(key, () => assert.fail('unexpected roll'), () => {}),
      /still starting/);
    const survivor = pool.workers.get(1);
    survivor.child.send({type:'finish-prewarm'});
    await survivor.startupPromise;
    const job = await pool.submit('agent:test', {kind:'hold', durationMs:120});
    const done = job.promise;
    await f.stop();
    assert.equal((await done).workerPid, survivor.pid);
    await pool.drainedPromise;
    assert.equal(pool.workers.size, 0);
    assert.equal(f.live().serviceOwner, undefined);
  });

test('a superseded retry cannot replace or stop a newer service', {timeout: 10000}, async t => {
  const first = await failColdBoot(t);
  const next = fixture(t);
  await next.start();
  await immediate();
  const successor = next.live().serviceOwner;
  assert.notEqual(successor, first.owner);
  await first.stop();
  t.mock.timers.tick(30000);
  await immediate();
  const fresh = next.live();
  assert.notEqual(fresh, first.old);
  assert.equal(fresh.serviceOwner, successor);
  await observePrewarm(fresh.pool);
  release(fresh.pool);
  await successor.startPromise;
  assert.equal((await next.status()).startupPhase, 'ready');
  t.mock.timers.tick(120000);
  await immediate();
  assert.equal(next.live(), fresh);
  assert.equal(fresh.pool.workers.size, 2);
});
