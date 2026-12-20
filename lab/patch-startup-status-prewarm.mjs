// Rebuild from the two shipped chunks. Fail on drift or an ambiguous edit.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const sha = text => createHash('sha256').update(text).digest('hex');
const unique = (text, before, after) => {
  assert.equal(text.split(before).length, 2, before);
  return text.replace(before, () => after);
};
const inputs = [
  ['session-delete-stall', 'session-accessor.sqlite-entry-store-VfW3gyuj.js', 'd989625c727dedd7ab59adbb8cf1a4a54adffd4f12234259c38253e6d0a6d98a'],
  ['recovery-alias-narrow', 'session-accessor-K0XuW6ln.js', '1e8c641dea0e3df52b5f340131ca86e9c96c3abab88af2154e2787ee604f5d87'],
];
export function build() {
  return inputs.map(([folder, name, before], index) => {
    let code = readFileSync(new URL('./release-files/' + folder + '/' + name, import.meta.url), 'utf8');
    assert.equal(sha(code), before);
    if (index === 0) {
      code = unique(code, 'function runPreparedSqliteSessionWrite(scope, prepare) {',
        'function runPreparedSqliteSessionWrite(scope, prepare, prewarmProjection = true) {');
      code = unique(code, 'await prewarmSessionReferenceIndex(openScope);\n\tconst prepared =',
        'if (prewarmProjection) await prewarmSessionReferenceIndex(openScope);\n\tconst prepared =');
    } else {
      code = unique(code, 'function applySqliteSessionEntryReplacementProjection(params, normalize) {',
        'function applySqliteSessionEntryReplacementProjection(params, normalize, prewarmProjection = true) {');
      const start = code.indexOf('function applySqliteSessionEntryReplacementProjection(');
      const end = code.indexOf('async function applySessionEntryExactReplacements(', start);
      assert(start > 0 && end > start);
      let projection = code.slice(start, end);
      projection = unique(projection, 'const preparedWrite = await runPreparedSqliteSessionWrite(resolved, async () => {', 'const prepare = async () => {');
      projection = unique(projection, '\n\t});\n\tconst committed = preparedWrite.result;',
        '\n\t};\n\tconst preparedWrite = await runPreparedSqliteSessionWrite(resolved, prepare, prewarmProjection);\n\tconst committed = preparedWrite.result;');
      code = code.slice(0, start) + projection + code.slice(end);
      code = unique(code, '})));\n}\n/** Internal alias-aware owner;',
        '})), params.statuses?.length !== 1 || params.statuses[0] !== "running" || params.skipMaintenance === false);\n}\n/** Internal alias-aware owner;');
    }
    return { code, file: {source: 'lab/release-files/startup-status-prewarm/' + name,
      target: 'openclaw/dist/' + name, before, after: sha(code)} };
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const chunks = build();
  mkdirSync('lab/release-files/startup-status-prewarm', {recursive: true});
  for (const {code, file} of chunks) writeFileSync(file.source, code);
  writeFileSync('lab/startup-status-prewarm.plan.json', JSON.stringify({files: chunks.map(c => c.file)}, null, 2) + '\n');
}
