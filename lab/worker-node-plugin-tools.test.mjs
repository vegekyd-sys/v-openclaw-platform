import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { patchIndex, patchWorker, patchWorkerPool } from './patch-worker-node-plugin-tools.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const base = '../release/captured/v-voice-content-product-20261011.worker/dist/';
const release = './release-files/worker-node-plugin-tools/';

for (const [name, expected, patch] of [
  ['index.mjs', '4f6894daccc12dbf923cfc8d4c5e93b04961cdd16d5071bec2b4cfb51cea753c', patchIndex],
  ['worker.mjs', '8b466a60585f97c5b9230c9afe605a22cf9d206484c3bd680f01262f4757b2ee', patchWorker],
  ['worker-pool.mjs', '197ec4a877a92e1cbbbe97ceadbdb175e32e4438c69791813f34602c6e5250f6', patchWorkerPool],
]) {
  test(`release ${name} is V's bytes plus only the node plugin tool sync`, () => {
    const original = read(base + name);
    assert.equal(sha(original), expected);
    const patched = read(release + name);
    assert.equal(patch(original), patched);
    assert.throws(() => patch(patched), /already patched/);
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
