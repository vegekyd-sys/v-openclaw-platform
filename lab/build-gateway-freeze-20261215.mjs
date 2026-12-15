// Build lab/release-files/gateway-freeze-20261215/ from V's bytes
// (db91-release-v2026.9.1-db91.6/core/dist; read from V on 2026-12-15).
//   node lab/build-gateway-freeze-20261215.mjs [<V dist dir>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, sha256 } from './patch-gateway-freeze-20261215.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = [];
for (const [name, file] of Object.entries(FILES)) {
  const source = `lab/release-files/gateway-freeze-20261215/${name}`;
  const target = path.join(repo, source);
  const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : undefined;
  const fromV = process.argv[2] && path.join(process.argv[2], name);
  const original = fromV && fs.existsSync(fromV)
    ? fs.readFileSync(fromV, 'utf8')
    : existing.includes(file.marker) ? file.unpatch(existing) : existing;
  if (sha256(original) !== file.before) throw new Error(`Unexpected ${name} checksum ${sha256(original)}`);
  const patched = file.patch(original);
  fs.writeFileSync(target, patched);
  files.push({ source, target: `openclaw/dist/${name}`, before: file.before, after: sha256(patched) });
}
const plan = { baseRelease: 'REPLACE_AT_STAGE', files };
fs.writeFileSync(path.join(repo, 'lab/gateway-freeze-20261215.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
console.log(JSON.stringify(plan, null, 2));
