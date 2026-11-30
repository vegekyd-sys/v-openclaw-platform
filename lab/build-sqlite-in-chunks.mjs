// Builds lab/release-files/sqlite-in-chunks from V's live bytes (lab/release-files/workboard-full-sweep holds them)
// and writes lab/sqlite-in-chunks.plan.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEFORE, FILE, build, sha256 } from './patch-sqlite-in-chunks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'lab/release-files/workboard-full-sweep';
const OUT = 'lab/release-files/sqlite-in-chunks';
const after = build((name) => fs.readFileSync(path.join(root, SRC, name), 'utf8'));
fs.mkdirSync(path.join(root, OUT), { recursive: true });
fs.writeFileSync(path.join(root, OUT, FILE), after[FILE]);
const plan = {
  baseRelease: 'sessions-list-20261201',
  files: [{ source: `${OUT}/${FILE}`, target: `openclaw/dist/${FILE}`, before: BEFORE, after: sha256(after[FILE]) }],
};
fs.writeFileSync(path.join(root, 'lab/sqlite-in-chunks.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
console.log(JSON.stringify(plan, null, 2));
