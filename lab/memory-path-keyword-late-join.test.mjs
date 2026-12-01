import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AFTER_ANCHOR, AFTER_JOIN, BEFORE_ANCHOR, BEFORE_JOIN, FILES, MARKER, patchMemoryPathKeywordLateJoin,
} from './patch-memory-path-keyword-late-join.mjs';
import { OUTPUT_DIR, PLAN } from './build-memory-path-keyword-late-join.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, PLAN), 'utf8'));
const name = 'extensions/memory-core/manager-runtime.js';
const outPath = path.join(repo, OUTPUT_DIR, name);
const out = fs.readFileSync(outPath, 'utf8');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const unpatch = (source) => source.replace(AFTER_JOIN, () => BEFORE_JOIN).replace(AFTER_ANCHOR, () => BEFORE_ANCHOR);

test('plan replaces memory-core manager-runtime.js by V bytes and rebuilds byte-identically', () => {
  assert.deepEqual(plan.files, [{
    source: `${OUTPUT_DIR}/${name}`,
    target: `openclaw/dist/${name}`,
    before: FILES[0].before,
  }]);
  const base = unpatch(out);
  assert.equal(sha(base), FILES[0].before);
  assert.equal(patchMemoryPathKeywordLateJoin(base), out);
  assert(out.includes(MARKER));
  assert.throws(() => patchMemoryPathKeywordLateJoin(out), /already applied/u);
  const r = spawnSync(process.execPath, ['--check', outPath], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('no path keyword query joins matching paths to chunks before its LIMIT', () => {
  const pathSearch = out.slice(out.indexOf('async function searchPathKeyword('), out.indexOf('//#region extensions/memory-core/src/memory/manager-keyword-retrieval.ts'));
  assert(pathSearch.length > 1000);
  // The exact-path lookup still joins, but only paths whose name equals the query.
  const lexical = pathSearch.slice(pathSearch.indexOf('const loadFilteredLexicalRows'));
  assert.doesNotMatch(lexical.slice(0, lexical.indexOf('const loadLexicalRows')), /JOIN memory_index_chunks/u);
  assert.match(pathSearch, /readFirstPathChunk\.get\(candidate\.path, candidate\.source\)/u);
  assert.match(pathSearch, /if \(rows\.length >= resultLimit\) break;/u);
});
