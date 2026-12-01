import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AFTER, BEFORE, FILES, MARKER, patchMemoryKnnLateJoin } from './patch-memory-knn-late-join.mjs';
import { OUTPUT_DIR, PLAN } from './build-memory-knn-late-join.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, PLAN), 'utf8'));
const outPath = path.join(repo, OUTPUT_DIR, 'manager-search-knn-NiSMMJUM.js');
const out = fs.readFileSync(outPath, 'utf8');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const unpatch = (source) => source.replace(AFTER, BEFORE);

test('plan replaces manager-search-knn-NiSMMJUM.js by V bytes and rebuilds byte-identically', () => {
  assert.deepEqual(plan.files, [{
    source: `${OUTPUT_DIR}/manager-search-knn-NiSMMJUM.js`,
    target: 'openclaw/dist/manager-search-knn-NiSMMJUM.js',
    before: FILES[0].before,
  }]);
  const base = unpatch(out);
  assert.equal(sha(base), FILES[0].before);
  assert.equal(patchMemoryKnnLateJoin(base), out);
  assert(out.includes(MARKER));
  assert.throws(() => patchMemoryKnnLateJoin(out), /already applied/u);
  const r = spawnSync(process.execPath, ['--check', outPath], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

// Load the stock and patched modules next to a stub of their one import, and run both against the
// same in-memory model of the two tables: vec0 KNN (L2 order, as sqlite-vec's MATCH) and the chunk
// rows. The real sqlite-vec equivalence test is in openclaw-versa manager-search.test.ts.
async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-knn-late-join-'));
  fs.writeFileSync(path.join(dir, 'utf16-slice-D_ngcYKd.js'), 'export const r = (text, max) => text.slice(0, max);\n');
  fs.writeFileSync(path.join(dir, 'stock.js'), unpatch(out));
  fs.writeFileSync(path.join(dir, 'patched.js'), out);
  const mod = async (name) => (await import(pathToFileURL(path.join(dir, name)).href)).n;
  return { dir, stock: await mod('stock.js'), patched: await mod('patched.js') };
}

function fakeDb(chunks, reads) {
  const l2 = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
  const cosine = (a, b) => 1 - a.reduce((s, x, i) => s + x * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
  const vec = (blob) => Array.from(new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4));
  const knn = (q, k) => chunks.map((c) => ({ c, l2: l2(c.vector, q) })).sort((a, b) => a.l2 - b.l2).slice(0, k)
    .map(({ c }) => ({ c, dist: cosine(c.vector, q) }));
  const passes = (c, models, sources) => models.includes(c.model) && (sources.length === 0 || sources.includes(c.source));
  const row = (c, dist) => ({ id: c.id, path: c.path, start_line: 1, end_line: 2, text: c.text, source: c.source, dist });
  const split = (sql, params) => {
    const models = sql.includes('c.model IN') ? sql.match(/c\.model IN \(([?, ]+)\)/u)[1].split(',').length : 1;
    return { models: params.slice(0, models), sources: params.slice(models) };
  };
  return {
    prepare(sql) {
      if (sql.includes('JOIN memory_index_chunks c')) return { all: (q, _q, k, ...rest) => {
        const limit = rest.pop();
        const { models, sources } = split(sql, rest);
        const joined = knn(vec(q), k).filter(({ c }) => { reads.push(c.id); return passes(c, models, sources); });
        return joined.sort((a, b) => a.dist - b.dist).slice(0, limit).map(({ c, dist }) => row(c, dist));
      } };
      if (sql.includes('MATCH ? AND k = ?')) return { all: (q, _q, k) => knn(vec(q), k).map(({ c, dist }) => ({ id: c.id, dist })) };
      if (sql.includes('WHERE c.id = ?')) return { get: (id, ...rest) => {
        reads.push(id);
        const { models, sources } = split(sql, rest);
        const c = chunks.find((x) => x.id === id);
        return c && passes(c, models, sources) ? row(c, undefined) : undefined;
      } };
      if (sql.startsWith('SELECT COUNT(*) AS count FROM memory_index_chunks c')) return { get: (...params) => {
        const { models, sources } = split(sql, params);
        return { count: chunks.filter((c) => passes(c, models, sources)).length };
      } };
      if (sql.startsWith('SELECT COUNT(*) AS count FROM')) return { get: () => ({ count: chunks.length }) };
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
}

test('stock and patched return the same rows; patched reads only the rows it keeps', async () => {
  const { dir, stock, patched } = await loadModules();
  try {
    const chunks = Array.from({ length: 300 }, (_, i) => {
      const angle = Math.floor(i / 2) / 50; // pairs share a vector: equal distances
      return {
        id: `c${i}`,
        path: `memory/${i}.md`,
        text: `text ${i}`,
        model: i % 9 === 0 ? 'other-model' : 'target-model',
        source: i % 7 === 0 ? 'sessions' : 'memory',
        vector: [Math.cos(angle), Math.sin(angle), 0.1],
      };
    });
    for (const limit of [1, 12, 48]) {
      for (const queryVec of [[1, 0, 0.1], [0, 1, 0.1], [-0.7, 0.7, 0.1]]) {
        const request = {
          vectorTable: 'memory_index_chunks_vec',
          providerModels: ['target-model'],
          queryVec,
          limit,
          snippetMaxChars: 700,
          sourceFilter: { sql: ' AND c.source IN (?)', params: ['memory'] },
        };
        const stockReads = [];
        const patchedReads = [];
        const a = stock(fakeDb(chunks, stockReads), request);
        const b = patched(fakeDb(chunks, patchedReads), request);
        assert.deepEqual(b, a);
        assert.equal(a.rows.length, limit);
        assert.equal(stockReads.length, Math.min(limit * 8, chunks.length));
        // limit kept rows plus the ones the model/source filter rejected on the way.
        assert(patchedReads.length < limit * 2 + 2, `${patchedReads.length} reads for limit ${limit}`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
