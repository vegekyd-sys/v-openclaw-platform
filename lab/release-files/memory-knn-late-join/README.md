# v-memory-search-knn-late-join-20261201

`manager-search-knn-NiSMMJUM.js` (V's bytes: versa `3951d3e691b`, `a9bd4092…`, the same file as
`lab/release-files/memory-search-fast`). Rebuild with
`node lab/build-memory-knn-late-join.mjs --base <dir>`; plan `lab/memory-knn-late-join.plan.json`.
Source: openclaw-versa `versa/memory-knn-late-join-20261201` @ `b7d0624182e` (on `3951d3e691b`).

## What V shows (2026-11-17 – 2026-12-01, CST)

From the `details.debug` that every memory_search result carries in the transcripts (492 timed
calls in non-subagent sessions):

| searchWindow (results asked for) | calls | searchMs p50 | p90 |
|---|---|---|---|
| ≤ 5 | 205 | 1.19 s | 2.06 s |
| 6–8 | 160 | 1.51 s | 3.64 s |
| 9–12 | 83 | 2.09 s | 5.10 s |
| > 12 | 24 | 2.47 s | 5.71 s |

/vds asks for 8–20 results and is the slowest harness (p50 1.74 s). The agent database is 55.7 GB
with 25% of it in page cache; `v-memory-vector-pin` keeps only the vec0 pages resident.

## Why

`runVectorKnnQuery` (run in the memory-search KNN child) asks sqlite-vec for k = 8 × limit
neighbours and joins every one of them to `memory_index_chunks` before `ORDER BY dist LIMIT limit`.
`limit` is the hybrid candidate count, 4 × maxResults (× 4 again with an active project), capped at
200, so k reaches 1,600. Each `memory_index_chunks` row stores its 3072-d embedding as JSON
(66 KB), so the join reads up to 1,600 large rows, mostly cold, to keep 200. V's rows all have the
same model and source, so 7 of every 8 rows read are thrown away.

## Change

Rank inside vec0 first (`SELECT v.id, vec_distance_cosine(v.embedding, ?) … MATCH ? AND k = ?`,
the same distance values), sort by distance keeping sqlite-vec's order for ties, then read chunk
rows by primary key in that order until `limit` rows pass the model/source filter. Rows, order
and the widen/fallback logic are unchanged.

## Deploy

No Gateway restart. The Gateway imports only `vectorToBlob` and `isVectorKnnRow` from this
module (unchanged); `runVectorKnnQuery` runs in the KNN child, which is a fresh process per
search. The one pre-spawned spare child already holding the old module serves one more search.

## Candidate

`lab/candidate/memory-search-knn-late-join.plan.json` (receipt candidate-b6b8db51): 32,174 chunks
from the shared VLab index, vec0 rebuilt V-shaped (chunk_size 64, 55% live), 16 real query
vectors, stock and patched children alternating. Hot: equal at k 96/384/1536. Cold (every page
evicted except vec0 and the id index, V's state): k 384 750 → 592 ms p50, k 1536 1324 → 791 ms
p50 (p90 1473 → 852 ms). Rows identical in all 96 comparisons. Full write-up:
`docs/memory-search-slow-20261201.md`.
