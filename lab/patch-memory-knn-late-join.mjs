import assert from 'node:assert/strict';

// memory_search KNN reads chunk rows only for the candidates it keeps (V 2026-12-01).
//
// runVectorKnnQuery (manager-search-knn-NiSMMJUM.js, run by the memory-search KNN child) asked
// sqlite-vec for k = 8 x limit neighbours and joined all of them to memory_index_chunks before
// ORDER BY dist LIMIT limit. Each chunk row stores its 3072-d embedding as JSON (66 KB), so a
// search with limit 192 (searchWindow 12 with an active project) read 1,536 large rows to keep 192.
// On V the agent database is 55.7 GB with 25% in page cache; v-memory-vector-pin keeps only the
// vec0 pages resident, so those row reads are mostly cold. 14 days of V transcripts: searchMs p50
// 1.19 s at searchWindow <= 5, 2.09 s at 9-12, 2.47 s above 12.
//
// The patch ranks inside vec0 (same vec_distance_cosine values), sorts by distance keeping
// sqlite-vec's order for ties, and reads chunk rows in that order until `limit` rows pass the
// model/source filter. Rows and their order match the joined query.
//
// Source: openclaw-versa versa/memory-knn-late-join-20261201 @ b7d0624182e (on versa/port-backlog
// 3951d3e691b, V's memory-core source): extensions/memory-core/src/memory/manager-search-knn.ts;
// tests manager-search.test.ts "runVectorKnnQuery late chunk reads".

export const MARKER = 'v-memory-search-knn-late-join-20261201';

export const BEFORE = "\tconst runVectorQuery = (candidateLimit) => {\n\t\treturn db.prepare(`SELECT c.id, c.path, c.start_line, c.end_line, c.text,\n       c.source,\n       vec_distance_cosine(v.embedding, ?) AS dist\n  FROM ${request.vectorTable} v\\n  JOIN memory_index_chunks c ON c.id = v.id\\n WHERE v.embedding MATCH ? AND k = ? AND ${vectorModelFilter}${request.sourceFilter.sql}\\n ORDER BY dist ASC\\n LIMIT ?`).all(qBlob, qBlob, candidateLimit, ...request.providerModels, ...request.sourceFilter.params, request.limit).map((row) => {\n\t\t\tif (!isVectorKnnRow(row)) throw new Error(\"memory vector KNN query returned an invalid row\");\n\t\t\trow.text = truncateUtf16Safe(row.text, request.snippetMaxChars);\n\t\t\treturn row;\n\t\t});\n\t};\n";

export const AFTER = "\t// v-memory-search-knn-late-join-20261201: rank the k nearest vectors inside vec0 first, then read\n\t// memory_index_chunks rows in distance order only until `limit` rows pass the model/source filter.\n\t// Joining all k = 8 x limit candidates read every candidate's chunk row (each carries its embedding\n\t// as JSON, 66 KB at 3072 dimensions) to keep `limit` of them; on a large agent database most of those\n\t// reads miss the page cache even when the vec0 pages are resident.\n\tconst nearestStatement = db.prepare(`SELECT v.id AS id, vec_distance_cosine(v.embedding, ?) AS dist\\n  FROM ${request.vectorTable} v\\n WHERE v.embedding MATCH ? AND k = ?`);\n\tconst chunkStatement = db.prepare(`SELECT c.id, c.path, c.start_line, c.end_line, c.text,\\n       c.source\\n  FROM memory_index_chunks c\\n WHERE c.id = ? AND ${vectorModelFilter}${request.sourceFilter.sql}`);\n\tconst runVectorQuery = (candidateLimit) => {\n\t\tconst nearest = nearestStatement.all(qBlob, qBlob, candidateLimit).map((hit, order) => ({\n\t\t\tid: Reflect.get(hit, \"id\"),\n\t\t\tdist: Reflect.get(hit, \"dist\"),\n\t\t\torder\n\t\t}));\n\t\tnearest.sort((left, right) => Number(left.dist) - Number(right.dist) || left.order - right.order);\n\t\tconst rows = [];\n\t\tfor (const hit of nearest) {\n\t\t\tif (rows.length >= request.limit) break;\n\t\t\tif (typeof hit.id !== \"string\" || typeof hit.dist !== \"number\") continue;\n\t\t\tconst chunk = chunkStatement.get(hit.id, ...request.providerModels, ...request.sourceFilter.params);\n\t\t\tif (!chunk) continue;\n\t\t\tconst row = Object.assign(chunk, { dist: hit.dist });\n\t\t\tif (!isVectorKnnRow(row)) throw new Error(\"memory vector KNN query returned an invalid row\");\n\t\t\trow.text = truncateUtf16Safe(row.text, request.snippetMaxChars);\n\t\t\trows.push(row);\n\t\t}\n\t\treturn rows;\n\t};\n";

export function patchMemoryKnnLateJoin(source) {
  if (source.includes(MARKER)) throw new Error(`${MARKER} already applied`);
  assert.equal(source.split(BEFORE).length, 2, 'Expected exactly one joined KNN query');
  return source.replace(BEFORE, AFTER);
}

export const FILES = [{
  name: 'manager-search-knn-NiSMMJUM.js',
  base: 'core/dist',
  target: 'openclaw/dist',
  // V 2026-12-01 (sessions-list-20261201): versa:3951d3e691b, same bytes as lab/release-files/memory-search-fast.
  before: 'a9bd409237a06339ca6f7f947ad175e48897541f976aaa8d16021f0806ca204e',
  patch: patchMemoryKnnLateJoin,
}];
