// Builds lab/release-files/recovery-alias-narrow from V's bytes (V_BYTES_DIR: the repository copies equal to V's live
// bytes of these three files) and writes lab/recovery-alias-narrow.plan.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEFORE, V_BYTES_DIR, build, sha256 } from './patch-recovery-alias-narrow.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'lab/release-files/recovery-alias-narrow';
const after = build((name) => fs.readFileSync(path.join(root, V_BYTES_DIR[name], name), 'utf8'));
fs.mkdirSync(path.join(root, OUT), { recursive: true });
const files = [];
for (const [name, bytes] of Object.entries(after)) {
  fs.writeFileSync(path.join(root, OUT, name), bytes);
  files.push({ source: `${OUT}/${name}`, target: `openclaw/dist/${name}`, before: BEFORE[name], after: sha256(bytes) });
}
const plan = { files };
fs.writeFileSync(path.join(root, 'lab/recovery-alias-narrow.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
console.log(JSON.stringify(plan, null, 2));
