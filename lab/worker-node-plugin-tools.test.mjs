import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { patchIndex, patchWorker, patchWorkerPool } from './patch-worker-node-plugin-tools.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const sha = (value) => createHash('sha256').update(value).digest('hex');
// release = V's production-worker bytes + only this patch. The base is V's capture
// release-20261206-db91-bounded.worker (linked by `node scripts/captured-store.mjs link`);
// WORKER_NODE_PLUGIN_TOOLS_BASE points at another directory holding the same three files.
const base = process.env.WORKER_NODE_PLUGIN_TOOLS_BASE
  || new URL('../release/captured/release-20261206-db91-bounded.worker/dist', import.meta.url).pathname;
const release = './release-files/worker-node-plugin-tools/';

for (const [name, expected, patch] of [
  ['index.mjs', '9619b65fd37f0c9a0c4c7f35079fa6f7128e64dff69af2523f45c8db67e2f532', patchIndex],
  ['worker.mjs', 'f90826ecacbb3bf51a7c0e0899f3e2abacf567632f8d92519c6c72da62ff25b1', patchWorker],
  ['worker-pool.mjs', 'dcfc36ff49d104a3b2fe00cc534f3bb9629a873473d29b44d3edd3b5fcd96350', patchWorkerPool],
]) {
  test(`release ${name} is patched exactly once`, () => {
    const patched = read(release + name);
    assert.equal(patched.split('/* OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1 */').length, 2);
    assert.throws(() => patch(patched), /already patched/);
  });
  test(`release ${name} is the production bytes plus only the node plugin tool sync`, () => {
    const original = fs.readFileSync(`${base}/${name}`, 'utf8');
    assert.equal(sha(original), expected);
    assert.equal(patch(original), read(release + name));
  });
}

test('release module is the Worker dev line module', () => {
  assert.equal(read(release + 'node-plugin-tool-sync.mjs'), read('../experiments/agent-worker-isolation-v1/node-plugin-tool-sync.mjs'));
});

test('Worker applies the snapshot before the run builds tools', () => {
  const worker = read(release + 'worker.mjs');
  const runAgent = worker.indexOf('async function runAgent(message, abortSignal) {');
  const apply = worker.indexOf('await nodePluginToolSync.apply(message.nodePluginTools);');
  assert(runAgent > 0 && apply > runAgent);
  assert(apply < worker.indexOf('agentCommandFromGatewayIngress', runAgent));
});

test('pool attaches node tools at the send that already knows the Worker', () => {
  const pool = read(release + 'worker-pool.mjs');
  assert.equal(pool.split('worker.child.send(this.attachNodePluginTools(worker, {').length, 2);
  const dev = read('../experiments/agent-worker-isolation-v1/worker-pool.mjs');
  const method = (source) => source.slice(source.indexOf('  attachNodePluginTools(worker, message) {'), source.indexOf('  releaseSessionOwner(worker, sessionOwnerKey) {'));
  assert.equal(method(pool), method(dev));
});
