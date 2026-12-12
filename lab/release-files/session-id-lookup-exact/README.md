# session-id-lookup-exact — one billing error froze V's Gateway for 107 s

## Symptom (production V, 2026-12-12 01:22:29–01:24:30 CST)

Feishu: `event loop stalled 107s`; liveness `overdue=85262ms elapsed=115262ms`; every ingress stopped;
the Gateway recovered on its own at 01:24:30 (no restart). `diagnostics/memory` at 01:24:24:
`rss=10.7 GiB heap=9.73 GiB … rssGrowth=8.82 GiB` (heap ~1.7 GiB at 23:17). The Vercel AI Gateway
credit ran out at the same moment.

## Timeline (Gateway file log, `/tmp/openclaw/openclaw-2026-12-12.log`)

| time | event |
|---|---|
| 01:22:34.711 | run `8dbd98cb` (lane `main`, session `internal-session-effects:8dbd98cb…`) calls `vercel-ai-gateway/deepseek/deepseek-v4.1-flash-1017-ultrafast` |
| 01:22:36.025 | `[model-fetch] response … status=402 elapsedMs=1306` |
| 01:22:36.064 | `embedded run agent end` — `failoverReason: billing`, raw `402 AI Gateway requires a positive credit balance…` |
| 01:22:36.311 | `auth profile failure state updated` — key disabled (`disabledReason: billing`, ~5 h) |
| 01:22:36.315 | `embedded run failover decision` — `decision: surface_error`, `fallbackConfigured: false` |
| *(nothing from the Gateway for 105 s; only CLI processes writing `Opening handshake has timed out` to the same file)* | |
| 01:24:21.996 | `lane task error: lane=main durationMs=107613 … returned a billing error` |
| 01:24:22.011 | `model fallback decision … candidate_failed … chain_exhausted` |
| 01:24:31.877 | next run: `Inline API key … temporarily disabled …` after **43 ms** (the key-disabled path is fast) |

So the classification and the key disable took 0.3 s; the 105 s sit between the decision and the
error reaching the lane.

## Cause (V's bytes, `db91-release-v2026.9.1-db91.6/core/dist`)

`embedded-agent-DaSvA-Yk.js`, assistant failover `surface_error`: for reason `billing` or
`rate_limit` with a session key the FailoverError carries `suspend: true`, and before throwing it the
runner calls `suspendForFailure` → `suspendSession` (`session-suspension-CB3NOJMt.js`).
`suspendSessionQueued` resolves the session key from the run's sessionId with
`resolveStoredSessionKeyForSessionId` (`session-CEfQoC2g.js`), which calls
`loadCommandSessionEntries` = `listSessionEntriesReadOnly({ clone: false })`: **every `session_nodes`
row of the agent store, full entry JSON parsed, synchronously**, then
`filter(entry.sessionId === sessionId)`. makaron on V: 45,987 session nodes, 55,351 windows,
67 GB database. That read is the 105 s and the ~8 GiB.

On V the run was a hidden model-run / `internal-session-effects` session, a row the whole-store read
skips anyway: 105 s of main thread to learn there was nothing to suspend.

The same function serves `run-session-target-D4dx7X-Q.js` (resolve-existing by sessionId) and the
embedded runner's agent-scoped sessionId lookup (`embedded-agent-DaSvA-Yk.js:3544`).

## Change (marker `session-id-lookup-exact`)

Source: openclaw-versa `versa/port-billing-suspension-exact-20261212` @ `ea9f019ae1e` (on
`5d8934d6489`). Three new or changed tests in `session.resolve-session-key.test.ts` fail on the old
code; the file passes 24/24 with the change, `session-suspension.test.ts` 10/10.

`resolveStoredSessionKeyForSessionId` reads only the rows whose indexed `current_session_id` equals
the id, through `listSessionEntriesMatchingReadOnly` (`v-session-entries-matching.mjs`, on V since
2026-10-25, V's live copy is `lab/release-files/sessions-list-listable/`): same columns, parser,
participant projection, internal-session-effects skip and canonical-key check as the whole-store
read. The writer projects `current_session_id` from `entry.sessionId` (`bindSessionNode`), so every
row the old filter kept is a candidate; the filter and everything after it is V's code.
`OPENCLAW_V_STORED_SESSION_ID_LOOKUP_EXACT=0` restores the whole-store read.

Files: `session-CEfQoC2g.js` only (`lab/session-id-lookup-exact.plan.json`). Hot path: a Gateway
restart is needed for the new bytes (the chunk is loaded at startup).

## Candidate evidence (VLab, `lab/candidate/billing-suspension-stall-ab.mjs`)

Fixture: makaron store scaled to V's row count, 46,000 session nodes, 3,040 MB entry JSON (avg 68 KB),
3.4 GB database (`ENTRY_BYTES` is scaled down from V's 67 GB: VLab has 15 GB RAM). Arm A = V's
`session-CEfQoC2g.js` (sha `a7ff4af4…`), arm B = this release (`3db19e39…`). Same runtime otherwise
(`v-session-entries-matching.mjs` = V's `009294ec…`).

### End to end (receipt `candidate-0be31950-86e5-4d0d-bbb2-fc4dca50b3d2`)

A private Gateway per arm on the fixture, loopback providers on the embedded runtime: one answers 200,
three answer `402` with Vercel's message (a fresh provider key each, as a new dead key). The turn is
`openclaw infer model run --gateway` — the same hidden model-run path V's benchmark used at 01:22.
A `health` RPC is sent back to back during each turn; its longest wait is the main-thread stall.

| arm | turn | CLI | Gateway `lane task error` | longest `health` wait | liveness | Gateway RSS |
|---|---|---|---|---|---|---|
| A | 200 (control) | 12.5 s | — | 1.1 s | — | 0.87 → 1.17 GB |
| A | 402 #1 | **71.4 s** | **durationMs=53147** | **53.6 s** (+16.2 s) | `overdue=27128ms elapsed=57128ms` | 1.17 → **5.75 GB** (peak 6.0) |
| A | 402 #2, #3 | 126 s / 46 s, CLI could not complete against the Gateway (no billing answer; one never reached the provider) | — | — | — | → 6.98 GB |
| B | 200 (control) | 13.2 s | — | 0.95 s | — | 0.69 → 1.08 GB |
| B | 402 #1 | **2.7 s** | **durationMs=230** | **0.76 s** | none | 1.08 → 1.27 GB |
| B | 402 #2 | 3.2 s | durationMs=242 | 0.67 s | none | 1.27 → 1.27 GB |
| B | 402 #3 | 3.1 s | durationMs=272 | 0.63 s | none | 1.27 → 1.24 GB |

B: every 402 comes back to the caller as the billing error in ~0.25 s inside the Gateway; the main
thread answers `health` as it does for a 200 turn. A reproduces V's incident (a lane error tens of
seconds after the 402, liveness overdue, +4.6 GB).

### suspendSession directly (receipt `candidate-745e2ae7-dc14-4ef9-9b11-6a281462027e`)

V's `suspendSession` called twice in one process (first = cold process, second = steady state):

| arm | session | first | second | heap/RSS growth |
|---|---|---|---|---|
| A | hidden model-run | 42.1 s | 66.0 s | +4.9 GB |
| A | visible | 116.9 s | 66.6 s | +5.0 GB |
| B | hidden model-run | 23.8 s | **2 ms** | +0–20 MB |
| B | visible | 15.0 s | **68 ms** | +14–38 MB |

The suspension record written for a visible session is identical in both arms (shape hash
`756eee037fc45648`); a hidden model-run writes none in either arm. B's first call is the per-process
canonical-key proof of the store (`assertCanonicalSqliteSessionKeysCurrent`), which a running
Gateway has already done at startup; the end-to-end run confirms it is not paid per error.

## Not explained by this change

The 00:49–00:52 stalls on V (37 s, 18 s, 3.7 s overdue) had no billing error. The 37 s one is a
63,212 ms `agent.write` transaction hold at `session-accessor-K0XuW6ln.js:2115`
(`replaceTranscriptEvents`) while the first benchmark `infer` created its hidden
internal-session-effects session; what the write did for 63 s is not established without a profile.
