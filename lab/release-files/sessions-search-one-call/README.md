# sessions-search-one-call — one sessions_search was ~200 sessions.search calls

## Symptom (production V, 2026-12-09 02:40–02:46 CST)

Tianyi's Feishu DM stopped answering. The turn ran on antigravity (`agy`, gemini-4-neon-high); it
called OpenClaw tools through the loopback MCP server and spent most of its time in
`sessions_search`. Gateway journal (`[v-antigravity] tool … <seconds>`):

| time (end) | tool | seconds |
|---|---|---|
| 02:41:14 | `mcp_openclaw_sessions_search` | 21.27 |
| 02:42:11 | `mcp_openclaw_sessions_search` | 18.53 |
| 02:42:28 | `mcp_openclaw_sessions_search` | 35.93 |
| 02:43:19 | `mcp_openclaw_sessions_search` | 18.51 |
| 02:45:06 | `mcp_openclaw_sessions_search` | 25.73 |
| (same turns) | `mcp_openclaw_sessions_history` | 0.9–1.5 |

The DM lane was held by the slow turn: later messages waited (`per-chat task exceeded 600000ms cap`,
`Channel ingress claim→adoption stalled … after 300001ms`). The Gateway as a whole did not freeze:
no liveness warning between 02:39 and 02:46 (one `overdue=1172ms` at 02:46:44).

## Evidence

The 02:44:47–02:45:06 search went over WebSocket (one new connection per call), so the Gateway file
log has every request it made:

- 02:44:47.190 and 02:44:48.894: `sessions.list` ×2 (visibility rows, 1.43 s and 1.48 s);
- 02:44:50.106 → 02:45:06.423: **`sessions.search` ×202**, 50–80 ms each on the Gateway, each on a
  fresh connection, 10.5 s of handler time in 16.3 s.

The other four searches left no `res` lines (the tool ran in the Gateway and called it in-process);
their 18–36 s fit the same ~200 calls at ~100 ms with no connection setup.

What the tool does (V's bytes, `openclaw-tools-BODVdJQD.js`): list every visible session (V
`tools.sessions.visibility: all`, makaron 41,971 session nodes), then call `sessions.search` with
`SESSIONS_SEARCH_MAX_SESSION_KEYS = 200` keys at a time. The protocol schema caps `sessionKeys` at
200. Every call (`session-transcript-search-pRB2YScP.js`) runs, synchronously on the Gateway thread:

1. the index dirty check (`SEARCH_INDEX_DIRTY_SQL`, three EXISTS over 50,877 windows): **49 ms** on
   V (read-only `sqlite3`, `ionice -c3`, warm);
2. the FTS query: `MATCH` over the whole agent's index, joined to `session_windows`, filtered by
   `session_key IN (200 keys)`, ranked. Warm: **49 ms** for one 200-key chunk, **58 ms** for the whole
   agent (`GLOB 'agent:makaron:*'`); the first cold run of the whole-agent form took 4.2 s.

So a 200-key call costs about as much as a whole-agent call, and a search paid it ~200 times
(≈ 20 s of SQLite on the Gateway thread, in ~100 ms slices since `sessions-search-stall` added a
macrotask before each call).

## Change (marker `sessions-search-one-call-v1`)

Source: openclaw-versa `versa/port-sessions-search-one-call-20261209` @ `66fbf2a543b` (on
`b6b6a3a8348`, the source of V's current `openclaw-tools`). Four new or changed tests fail on the old
code (tool: V-sized set in one call, fallback on a 200-key Gateway, in-process yield; transcript
search: 40,000 keys past SQLite's variable limit).

- `src-B9mb84px.js` (protocol schema): `sessions.search` accepts up to 50,000 `sessionKeys` (was 200).
- `session-transcript-search-pRB2YScP.js`: past 200 keys, the keys are bound as one JSON array,
  `session_key IN (SELECT value FROM json_each(?))`, so the statement never nears SQLite's 32,766
  bound-variable limit. Up to 200 keys the statement is unchanged.
- `openclaw-tools-BODVdJQD.js`: `sessions_search` sends each agent's visible keys in one call. When
  a Gateway rejects the larger call as `invalid sessions.search params` (a Gateway without this
  change), the search continues 200 keys a call. Hits are matched to candidates through a key index
  (exact key, then only the unscoped candidates before it) — the same first match as the old scan of
  every candidate, without 40,000 × hits comparisons.
- `OPENCLAW_V_SESSIONS_SEARCH_ONE_CALL=0` keeps 200 keys a call (read per search; no restart needed to
  flip it, but the variable lives in the Gateway's environment).

Results: the top `limit` hits over the union of 200-key chunks are the top hits of one call over all
keys (each chunk returned its own top 25; `limit` ≤ 25), so the tool output is the same; the
candidate below checks it by hash.

Build: `node lab/build-sessions-search-one-call.mjs` (inputs: V's bytes, kept in the repo by
`sessions-list-listable`, `sessions-search-stall` and `unified-session-presentation`). Plan:
`lab/sessions-search-one-call.plan.json`. Offline test: `lab/sessions-search-one-call.test.mjs`.
Deploy: replace the three dist files and restart the Gateway once.

## Candidate (VLab)

Receipt `candidate-dc8cd17a-a477-4aa5-aba3-2b5ba672f798` (2026-12-09 CST, base release
`release-20261207-node-mcp-recovery`, run on this branch's uncommitted tree whose three outputs are
the hashes in the plan; shared Gateway untouched, pid 2503197 before and after).
`lab/candidate/sessions-search-one-call-ab.mjs` builds a V-sized makaron agent in a private state
dir (42,000 sessions, 51,008 windows, 306,048 indexed transcript events, 4.2 GB DB), runs
`sessions_search` through the real tool and a real Gateway, and deletes the agent afterwards. Arms:
**A** = V's three files, **B** = this release, **BtoolAgw** = this release's tool against V's Gateway
files (the fallback path).

| arm / cache / query | total | `sessions.search` calls | `sessions.search` time | `sessions.list` ×2 |
|---|---|---|---|---|
| A warm `needleqx` (526 sessions match) | 29.7 / 29.8 s | 210 | 11.5 s | 17.3 s |
| **B** warm `needleqx` | **19.3 / 18.9 s** | **1** | **0.73 s** | 17.4 s |
| A warm `rareqz` (6 hits) | 29.1 s | 210 | 10.9 s | 17.5 s |
| **B** warm `rareqz` | **19.0 s** | **1** | **0.71 s** | 17.5 s |
| A warm no match | 29.1 s | 210 | 10.4 s | 17.9 s |
| **B** warm no match | **19.1 s** | **1** | **0.71 s** | 17.6 s |
| A cold `needleqx` | 73.3 / 72.9 s | 210 | 12.6 s | 59.7 s |
| **B** cold `needleqx` | **62.4 / 62.6 s** | **1** | **1.7 s** | 59.8 s |
| BtoolAgw warm `needleqx` | 29.9 s | 211 (1 rejected + 210) | 11.5 s | 17.5 s |
| BtoolAgw warm `rareqz` | 29.3 s | 211 | 10.9 s | 17.5 s |

- Same results: for every query, all arms return the same output hash (`needleqx` 4df0ab77…,
  truncated at 25; `rareqz` 676d2d67…; no match 4f53cda1…).
- The search phase drops from 210 calls / 10.4–12.6 s to one call / 0.7 s warm, 1.7 s cold.
- The fallback works: against a Gateway that caps `sessionKeys` at 200, the first call is rejected
  and the search finishes at 200 keys a call with the same results and A's timing.
- The fixture's visibility listings are much slower than V's (8.7 s each warm here, 1.4–1.5 s on V
  at 02:44; the fixture's session entries average 85 KB) and the longest single block (~9 s) is a
  listing in both arms. This change does not touch them. On V, expected after the change: two
  listings ≈ 3 s + one search call (V's whole-agent FTS query: 58 ms warm in SQLite) — about 3–4 s
  per `sessions_search` instead of 18–36 s.

## Not changed

- The two visibility listings (`sessions.list visibilityRowsOnly`, 1.4–1.5 s each on V at 02:44)
  are now most of a search's time.
- A sessions_search from a tool host without an in-process Gateway still opens one WebSocket per
  Gateway call; it now makes three calls instead of ~200.
- The `sessions_list` calls in the same turn (6–19 s) are a separate path (`sessions-list-listable`,
  on V since 12/07).
