// Build lab/release-files/worker-node-plugin-tools/ from the production-worker bytes that
// shared VLab and V run. The 2026-12-07 rebase is on the 11-08 bytes (the 11-04 capture
// release/captured/v2026.9.1-db91.6-luna-fallback-takeover-20261104.worker plus
// pi-settled-tool-handoff-v1), which have no capture directory in this repository, so the
// base is read from a directory given on the command line and checked by hash:
//
//   node lab/build-worker-node-plugin-tools.mjs --base <dir holding index.mjs worker.mjs worker-pool.mjs>
//
// Before shipping, re-read V's live production-worker bytes: if any hash differs, rebuild on
// those bytes (memory release-artifact-rebase-trap). node-plugin-tool-sync.mjs is a new file,
// the same module as the Worker dev line.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { patchIndex, patchWorker, patchWorkerPool } from './patch-worker-node-plugin-tools.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(dir);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const at = process.argv.indexOf('--base');
if (at < 0 || !process.argv[at + 1]) throw new Error('usage: --base <production-worker dir>');
const base = path.resolve(process.argv[at + 1]);
const out = 'lab/release-files/worker-node-plugin-tools';
const inputs = [
  ['index.mjs', '9619b65fd37f0c9a0c4c7f35079fa6f7128e64dff69af2523f45c8db67e2f532', patchIndex],
  ['worker.mjs', 'f90826ecacbb3bf51a7c0e0899f3e2abacf567632f8d92519c6c72da62ff25b1', patchWorker],
  ['worker-pool.mjs', 'dcfc36ff49d104a3b2fe00cc534f3bb9629a873473d29b44d3edd3b5fcd96350', patchWorkerPool],
];
fs.mkdirSync(path.join(repo, out), { recursive: true });
const manifest = [];
for (const [name, expected, patch] of inputs) {
  const original = fs.readFileSync(path.join(base, name), 'utf8');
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
