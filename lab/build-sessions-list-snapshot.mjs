// Builds lab/release-files/sessions-list-snapshot from V's bytes (lab/release-files/workboard-full-sweep, which
// equals V's live bytes of these two files) and writes lab/sessions-list-snapshot.plan.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEFORE, build, sha256 } from './patch-sessions-list-snapshot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'lab/release-files/workboard-full-sweep';
const OUT = 'lab/release-files/sessions-list-snapshot';
const after = build((name) => fs.readFileSync(path.join(root, SRC, name), 'utf8'));
fs.mkdirSync(path.join(root, OUT), { recursive: true });
const files = [];
for (const [name, bytes] of Object.entries(after)) {
  fs.writeFileSync(path.join(root, OUT, name), bytes);
  files.push({ source: `${OUT}/${name}`, target: `openclaw/dist/${name}`, before: BEFORE[name], after: sha256(bytes) });
}
const plan = { baseRelease: 'plugin-retention-20261129', files };
fs.writeFileSync(path.join(root, 'lab/sessions-list-snapshot.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
console.log(JSON.stringify(plan, null, 2));
