// Build lab/release-files/sessions-search-one-call/ from V's bytes (2026-12-09, db91-release-v2026.9.1-db91.6).
// Each input is the file V runs today (sha256 checked against /opt/openclaw-experiments/db91-release-v2026.9.1-db91.6/core/dist
// on 2026-12-09 02:50 CST): openclaw-tools from sessions-list-listable (#762), session-transcript-search from
// sessions-search-stall (#608), src from unified-session-presentation.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { patchProtocolSchema, patchSessionsSearchTool, patchTranscriptSearch } from './patch-sessions-search-one-call.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, 'release-files/sessions-search-one-call');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const FILES = [
  { name: 'openclaw-tools-BODVdJQD.js', input: 'release-files/sessions-list-listable/openclaw-tools-BODVdJQD.js', before: '080bd75736d883b07fabb493a2b42c876c76b9648038077d20d3dda443b567c5', patch: patchSessionsSearchTool },
  { name: 'session-transcript-search-pRB2YScP.js', input: 'release-files/sessions-search-stall/session-transcript-search-pRB2YScP.js', before: '649662cda15babe4753f0fedce0dc640a5279a9313b7164dd109325915efe509', patch: patchTranscriptSearch },
  { name: 'src-B9mb84px.js', input: 'release-files/unified-session-presentation/core/src-B9mb84px.js', before: 'b082258bca1169829a2079a133b60e78c865876b3ede2455a07a29894a942727', patch: patchProtocolSchema },
];
const plan = { baseRelease: 'REPLACE_AT_STAGE', files: [] };
fs.mkdirSync(out, { recursive: true });
for (const file of FILES) {
  const original = fs.readFileSync(path.join(dir, file.input), 'utf8');
  if (sha(original) !== file.before) throw new Error(`Unexpected input checksum for ${file.name}`);
  const patched = file.patch(original);
  fs.writeFileSync(path.join(out, file.name), patched);
  plan.files.push({ source: `lab/release-files/sessions-search-one-call/${file.name}`, target: `openclaw/dist/${file.name}`, before: file.before, after: sha(patched) });
}
fs.writeFileSync(path.join(dir, 'sessions-search-one-call.plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
console.log(JSON.stringify(plan, null, 2));
