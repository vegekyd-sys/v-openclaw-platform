# v-memory-path-keyword-late-join-20261201

`extensions/memory-core/manager-runtime.js` (V's bytes `97812535…`, release sqlite-chunks-20261201;
same bytes in the shared VLab runtime). Rebuild with
`node lab/build-memory-path-keyword-late-join.mjs --base <dir>`; plan
`lab/memory-path-keyword-late-join.plan.json`. Source: openclaw-versa
`versa/memory-keyword-late-join-20261201` @ `282690da6d0` (on `3951d3e691b`).

## Why

memory_search's keyword retrieval is synchronous SQLite on the Gateway main thread.
`searchPathKeyword` joined every path matching the path index to its first chunk before
`ORDER BY rank LIMIT n`; the first-chunk subquery reads all chunk rows of the path (index is
`(path, source)` only) to sort by start_line. On V 2,412 of 2,413 memory paths contain "memory", so
a query whose keyword fallback has the term "memory" read all 48,631 chunk rows (66 KB embedding
JSON each, agent DB 55.7 GB, ~25% cached). Every night the 22:00 "Memory 整理" cron's first query
("Memory Librarian …") held the event loop 15–17 s (11-21, 11-26, 11-28, 11-30 in journald; 9.5–22 s
searchMs on 12 nights since 11-14). Details: `docs/gateway-2200-stall-20261201.md`.

## Change

Rank matching paths in the path index alone (same `ORDER BY rank, path, source`; total order since
`(path, source)` is unique there), then read each path's first chunk in that order until n rows are
filled; paths without chunks are skipped as the inner join skipped them. Both lexical partitions
and the Unicode-normalized variant. Rows and order unchanged.

## Deploy

The Gateway process (and vlab-worker processes) load this module at start: needs a Gateway restart
(`v-self-restart`) and a worker roll.

## Candidate

`lab/candidate/memory-keyword-stall.plan.json` (MODE=ab, receipt candidate-803d9fd1): 32,174 chunks
copied from the shared VLab index (rowids spread to V's density), stock and patched runtime alternating
in fresh processes, seeded coverage sample. Queries containing "memory", cold: 10.9–11.7 s → 2.6–3.5 s
(path search 8.4–8.9 s → 0.14–0.38 s); hot 332–601 → 310–521 ms. Other queries unchanged. Results
(ids and scores) identical in all 108 runs.
