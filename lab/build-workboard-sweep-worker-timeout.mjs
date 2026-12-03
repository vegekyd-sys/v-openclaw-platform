// Builds lab/release-files/workboard-sweep-worker-timeout from V's bytes (V_BYTES_DIR: the release directories whose
// files equal V's live bytes of these three files) and writes lab/workboard-sweep-worker-timeout.plan.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEFORE, V_BYTES_DIR, build, sha256 } from './patch-workboard-sweep-worker-timeout.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'lab/release-files/workboard-sweep-worker-timeout';
const after = build((name) => fs.readFileSync(path.join(root, V_BYTES_DIR[name], name), 'utf8'));
fs.mkdirSync(path.join(root, OUT), { recursive: true });
const files = [];
for (const [name, bytes] of Object.entries(after)) {
  fs.writeFileSync(path.join(root, OUT, name), bytes);
  files.push({ source: `${OUT}/${name}`, target: `openclaw/dist/${name}`, before: BEFORE[name], after: sha256(bytes) });
}
const plan = { files };
fs.writeFileSync(path.join(root, 'lab/workboard-sweep-worker-timeout.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
console.log(JSON.stringify(plan, null, 2));
