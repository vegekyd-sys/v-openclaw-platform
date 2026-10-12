// Build lab/release-files/worker-node-plugin-tools/ from V's production-worker bytes
// (release/captured/v-voice-content-product-20261011.worker, what V runs as of 2026-10-13).
// node-plugin-tool-sync.mjs is a new file, the same module as the Worker dev line.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { patchIndex, patchWorker, patchWorkerPool } from './patch-worker-node-plugin-tools.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(dir);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const base = 'release/captured/v-voice-content-product-20261011.worker/dist';
const out = 'lab/release-files/worker-node-plugin-tools';
const inputs = [
  ['index.mjs', '4f6894daccc12dbf923cfc8d4c5e93b04961cdd16d5071bec2b4cfb51cea753c', patchIndex],
  ['worker.mjs', '8b466a60585f97c5b9230c9afe605a22cf9d206484c3bd680f01262f4757b2ee', patchWorker],
  ['worker-pool.mjs', '197ec4a877a92e1cbbbe97ceadbdb175e32e4438c69791813f34602c6e5250f6', patchWorkerPool],
];
fs.mkdirSync(path.join(repo, out), { recursive: true });
const manifest = [];
for (const [name, expected, patch] of inputs) {
  const original = fs.readFileSync(path.join(repo, base, name), 'utf8');
  const before = sha(original);
  if (before !== expected) throw new Error(`Unexpected input checksum for ${name}: ${before}`);
  const patched = patch(original);
  fs.writeFileSync(path.join(repo, out, name), patched);
  manifest.push({ source: `${out}/${name}`, target: `production-worker/${name}`, before, after: sha(patched) });
}
const module = fs.readFileSync(path.join(repo, 'experiments/agent-worker-isolation-v1/node-plugin-tool-sync.mjs'));
fs.writeFileSync(path.join(repo, out, 'node-plugin-tool-sync.mjs'), module);
manifest.push({ source: `${out}/node-plugin-tool-sync.mjs`, target: 'production-worker/node-plugin-tool-sync.mjs', before: null, after: sha(module) });
console.log(JSON.stringify(manifest, null, 2));
