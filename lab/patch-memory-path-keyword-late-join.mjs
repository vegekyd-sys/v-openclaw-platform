import assert from 'node:assert/strict';

// memory_search path keyword search reads chunk rows only for the paths it keeps (V 2026-12-01).
//
// searchPathKeyword (extensions/memory-core/manager-runtime.js) joined every path that matched the
// path index to its first chunk before ORDER BY rank LIMIT n. The first-chunk subquery reads all chunk
// rows of the path through idx_memory_index_chunks_path_source to sort them by start_line, then the
// chunk row itself. On V 2,412 of 2,413 memory paths contain "memory", so any query whose keyword
// fallback has the term "memory" read the whole chunk table (48,631 rows carrying 66 KB embedding
// JSON each, agent DB 55.7 GB, ~25% cached). The keyword search is synchronous SQLite on the Gateway
// main thread: the 22:00 "Memory 整理" cron's first query ("Memory Librarian ...") stalled the event
// loop 15-17 s every night, and "Universal Memory 现在默认怎么接入" took 11-13 s.
//
// The patch ranks the matching paths in the path index alone (same ORDER BY rank, path, source; a
// total order since (path, source) is unique there) and reads first chunks in that order until n rows
// are filled, skipping paths without chunks as the inner join did. Rows and order are unchanged.
//
// Source: openclaw-versa versa/memory-keyword-late-join-20261201 @ 282690da6d0 (on versa/port-backlog
// 3951d3e691b, V's memory-core source): extensions/memory-core/src/memory/manager-search.ts; tests
// manager-search.test.ts "searchPathKeyword late chunk reads" (the first fails on the old code).

export const MARKER = 'v-memory-path-keyword-late-join-20261201';

export const BEFORE_JOIN = "\t\tif (!filter.normalizedClause) return params.db.prepare(`SELECT c.id, ${params.pathFtsTable}.path, ${params.pathFtsTable}.source,\\n       c.start_line, c.end_line, c.text,\\n       ${matchQuery ? `bm25(${params.pathFtsTable})` : \"0\"} AS rank\\n  FROM ${params.pathFtsTable}\\n  JOIN memory_index_chunks c ON c.id = (\\n    SELECT candidate.id FROM memory_index_chunks candidate\\n     WHERE candidate.path = ${params.pathFtsTable}.path\\n       AND candidate.source = ${params.pathFtsTable}.source\\n     ORDER BY candidate.start_line, candidate.end_line, candidate.id\\n     LIMIT 1\\n  )\\n WHERE ${matchQuery ? `${params.pathFtsTable} MATCH ?` : \"1=1\"}${filter.candidateClause}${params.sourceFilter.sql}${qualifiedSpecificityClause}\\n ORDER BY rank ASC, ${params.pathFtsTable}.path ASC, ${params.pathFtsTable}.source ASC\\n LIMIT ?`).all(...queryParams, exactPathQuery, resultLimit);\n\t\treturn params.db.prepare(`WITH path_candidates AS MATERIALIZED (\\n  SELECT ${params.pathFtsTable}.path, ${params.pathFtsTable}.source,\\n         ${matchQuery ? `bm25(${params.pathFtsTable})` : \"0\"} AS rank\\n    FROM ${params.pathFtsTable}\\n   WHERE ${matchQuery ? `${params.pathFtsTable} MATCH ?` : \"1=1\"}${filter.candidateClause}${params.sourceFilter.sql}\\n), normalized_paths AS MATERIALIZED (\\n  SELECT path, source, rank FROM path_candidates\\n   WHERE 1=1${filter.normalizedClause}${normalizedSpecificityClause}\\n)\\nSELECT c.id, normalized_paths.path, normalized_paths.source,\\n       c.start_line, c.end_line, c.text, normalized_paths.rank\\n  FROM normalized_paths\\n  JOIN memory_index_chunks c ON c.id = (\\n    SELECT candidate.id FROM memory_index_chunks candidate\\n     WHERE candidate.path = normalized_paths.path\\n       AND candidate.source = normalized_paths.source\\n     ORDER BY candidate.start_line, candidate.end_line, candidate.id\\n     LIMIT 1\\n  )\\n ORDER BY normalized_paths.rank ASC, normalized_paths.path ASC, normalized_paths.source ASC\\n LIMIT ?`).all(...queryParams, ...filter.normalizedParams, exactPathQuery, resultLimit);\n";

export const AFTER_JOIN = "\t\t// v-memory-path-keyword-late-join-20261201: rank the matching paths in the path index alone, then\n\t\t// read each path's first chunk in rank order only until resultLimit rows are filled. Joining every\n\t\t// matching path to its first chunk before ORDER BY ... LIMIT read the whole chunk table when a common\n\t\t// word (\"memory\") matched nearly every path, synchronously on the Gateway thread. (path, source) is\n\t\t// unique per path-index row, so the order is total and the rows are unchanged.\n\t\tconst ranked = !filter.normalizedClause ? params.db.prepare(`SELECT ${params.pathFtsTable}.path AS path, ${params.pathFtsTable}.source AS source,\\n       ${matchQuery ? `bm25(${params.pathFtsTable})` : \"0\"} AS rank\\n  FROM ${params.pathFtsTable}\\n WHERE ${matchQuery ? `${params.pathFtsTable} MATCH ?` : \"1=1\"}${filter.candidateClause}${params.sourceFilter.sql}${qualifiedSpecificityClause}\\n ORDER BY rank ASC, ${params.pathFtsTable}.path ASC, ${params.pathFtsTable}.source ASC`).all(...queryParams, exactPathQuery) : params.db.prepare(`WITH path_candidates AS MATERIALIZED (\\n  SELECT ${params.pathFtsTable}.path, ${params.pathFtsTable}.source,\\n         ${matchQuery ? `bm25(${params.pathFtsTable})` : \"0\"} AS rank\\n    FROM ${params.pathFtsTable}\\n   WHERE ${matchQuery ? `${params.pathFtsTable} MATCH ?` : \"1=1\"}${filter.candidateClause}${params.sourceFilter.sql}\\n), normalized_paths AS MATERIALIZED (\\n  SELECT path, source, rank FROM path_candidates\\n   WHERE 1=1${filter.normalizedClause}${normalizedSpecificityClause}\\n)\\nSELECT path, source, rank FROM normalized_paths\\n ORDER BY rank ASC, path ASC, source ASC`).all(...queryParams, ...filter.normalizedParams, exactPathQuery);\n\t\tconst rows = [];\n\t\tfor (const candidate of ranked) {\n\t\t\tif (rows.length >= resultLimit) break;\n\t\t\tconst chunk = readFirstPathChunk.get(candidate.path, candidate.source);\n\t\t\tif (!chunk) continue;\n\t\t\trows.push({\n\t\t\t\tid: chunk.id,\n\t\t\t\tpath: candidate.path,\n\t\t\t\tsource: candidate.source,\n\t\t\t\tstart_line: chunk.start_line,\n\t\t\t\tend_line: chunk.end_line,\n\t\t\t\ttext: chunk.text,\n\t\t\t\trank: candidate.rank\n\t\t\t});\n\t\t}\n\t\treturn rows;\n";

export const BEFORE_ANCHOR = "\tconst loadFilteredLexicalRows = (matchQuery, terms, specificity, resultLimit) => {\n";

export const AFTER_ANCHOR = "\tconst readFirstPathChunk = params.db.prepare(`SELECT c.id, c.start_line, c.end_line, c.text\\n  FROM memory_index_chunks c\\n WHERE c.id = (\\n    SELECT candidate.id FROM memory_index_chunks candidate\\n     WHERE candidate.path = ?\\n       AND candidate.source = ?\\n     ORDER BY candidate.start_line, candidate.end_line, candidate.id\\n     LIMIT 1\\n  )`);\n\tconst loadFilteredLexicalRows = (matchQuery, terms, specificity, resultLimit) => {\n";

export function patchMemoryPathKeywordLateJoin(source) {
  if (source.includes(MARKER)) throw new Error(`${MARKER} already applied`);
  assert.equal(source.split(BEFORE_JOIN).length, 2, 'Expected exactly one joined path keyword query pair');
  assert.equal(source.split(BEFORE_ANCHOR).length, 2, 'Expected exactly one loadFilteredLexicalRows');
  return source.replace(BEFORE_JOIN, () => AFTER_JOIN).replace(BEFORE_ANCHOR, () => AFTER_ANCHOR);
}

export const FILES = [{
  name: 'extensions/memory-core/manager-runtime.js',
  base: 'core/dist',
  target: 'openclaw/dist',
  // V 2026-12-01 (sqlite-chunks-20261201), same bytes as the shared VLab runtime.
  before: '9781253523f64e0690f69b5d160243376be35a8defc7cc3b5e6ee09de2b7b0b0',
  patch: patchMemoryPathKeywordLateJoin,
}];
