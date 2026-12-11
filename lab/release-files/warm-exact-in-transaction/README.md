# warm-exact-in-transaction — sessions.create no longer lists the whole store inside its write transaction

An agent's `sessions_spawn(visible)` froze V's Gateway for 68 s on 2026-12-09. Every successful
`sessions.create` since 2026-11-25 took 13–17 s. The commit guard of `sessions.create` re-checks session
sharing authorization inside the write transaction of the new session's transcript header, and that
check read every makaron session entry (43,587 rows, 4.87 GB of `entry_json`) while holding the agent
database write lock and the Gateway main thread.

## What happened (V, 2026-12-09 CST)

| | |
|---|---|
| call | `sessions.create` on Gateway connection `09d9ad97…`, 19:20:24.3 → 19:21:56.163 (91,857 ms) |
| created | session `73abce10…`, key `agent:makaron:dashboard:3a6bba96…`, `createdVia: "spawn"`, `createdActor: {type: "agent", id: "makaron"}`, parent and `spawnedBy` the Feishu group `oc_d71f3d…`, `created_at` 19:20:24.638 |
| hold 1 | `slow SQLite transaction hold` 68,083 ms, `appendTranscriptEvent` (the new session's header) |
| hold 2 | 10,171 ms at 19:21:56, `runSqliteSessionDeletionTransaction` (the lifecycle upsert, not a deletion) |
| Gateway | liveness overdue ~69 s, `cpuCoreRatio` 0.258 over 69 s: mostly waiting for reads, not computing |
| disk | sar 19:20–19:30: vda 72 MB/s read, 67 % util, 20 % iowait, memory reclaim (the 10 % figure is the 19:10–19:20 bucket) |

It happened again on 2026-12-10, on the process started at 13:04 (release `search-progress-20261210`):

| | |
|---|---|
| call | `sessions.create` 15:15:28.4 → 15:16:28.124 (59,663 ms); the spawning run's `agent.wait` 111,604 ms |
| created | key `agent:makaron:dashboard:93e6bd8a…`, `createdVia: "spawn"`, `createdActor: {type: "agent", id: "makaron"}`, `spawnedBy` Feishu group `oc_78ba43…`, `created_at` 15:15:28.995 |
| hold 1 | 40,154 ms at 15:16:09.150, `agent.write`, caller `session-accessor-K0XuW6ln.js:2197` (`appendTranscriptEvent`), the same frames as on 12-09 |
| hold 2 | 18,877 ms at 15:16:28.090, `runSqliteSessionDeletionTransaction` ← `commitProjectedLifecycleMutation` |
| Gateway | no log lines 15:15:28 → 15:16:09 and 15:16:09 → 15:16:28; health reported a host timing gap of ~50 s |

The caller is the agent tool, not an operator: `sessions_spawn` calls `sessions.create` with the
least-privilege operator scopes for that method (`resolveLeastPrivilegeOperatorScopesForMethod`, no
`operator.admin`). `resolveSessionMutationAuthorization` returns early for `operator.admin` clients; for
every other caller it returns a session-mutation authorization for the parent and the new key.

Both holds are the same code: `sessions.create` passes `commitGuard` as `beforeCommitInTransaction`.
The guard calls `sessionMutationAuthorization.assertCurrent()`, which resolves each authorized target
(the parent group session and the new key) through `resolveSessionSharingTarget` with `exactRead: "warm"`.
`mayUseWarmExactSessionLookup` returned false whenever the agent database was in a transaction, so the
exact key was dropped and the lookup listed the whole store (`listSessionEntriesCore` →
`listSessionEntriesReadOnly`). The header append and the parent lookup themselves are cheap. On 12-09
the pages were cold (68 s); the second hold ran on warm pages (10 s); on other days both are warm
(13–17 s per call, the 11-23 notes saw 6–7.6 s and 6.1 s with a smaller store).

Recurrence (journald, `sessions.create` that succeeded): 11/25 16:39 ×2, 11/25 21:42, 11/26 00:01,
11/30 13:24, 12/02 22:31, 12/03 11:03 — all 13–17 s; 12/09 19:20 — 91.9 s; 12/10 15:15 — 59.7 s (below).
Only creates go through this
guard; the other slow holds in the same days (fenced `readLatestVisibleTranscriptMessage` reads,
`v-session-entries-matching`, `sessions.history.read`, `state.write` audit, `mirror-facts`) are other
code paths and are not changed here. Not related to `sessions_search` (#780).

No configuration controls this; the guard is always on for an authorized create.

## Why reading only the target row is the same answer

`withOpenClawAgentDatabaseReadOnly` never reuses a writer that is inside a transaction: it opens a
fresh read-only connection, with no per-handle entry cache, that sees only committed rows. The full
listing therefore already ignored the transaction's own uncommitted writes. The exact read takes the
same read-only connection, so it returns exactly the row the listing would have found; only the cost
changes. The versa test checks both: no list call inside the transaction, the same result as outside,
and an uncommitted change inside the transaction stays invisible to the guard read.

## Change

| file (V bytes) | change |
|---|---|
| `openclaw/dist/session-utils-store-Dlphca2N.js` (before `d3380fa5…`, after `421bbe87…`) | `mayUseWarmExactSessionLookup` keeps the warm exact read while this process's agent database is in a transaction |

Source: `vegekyd-sys/openclaw-versa` `versa/port-sessions-create-guard-exact-20261210` @ `d4db2d34494`
(on `ffd654e6b17`, V's lineage). The new test fails on the old code (`listSessionEntriesCore` called
once) and passes after.

`OPENCLAW_V_WARM_EXACT_IN_TRANSACTION=0` restores V's behaviour (read per call). Built by
`node lab/build-warm-exact-in-transaction.mjs --base <dir with V's core/dist>`; plan
`lab/warm-exact-in-transaction.plan.json`. Takes effect at the next Gateway start.

## Evidence (vlab91)

Candidate `candidate-74f2ed9f-7a5e-42ed-a72d-2763b453df78` (2026-12-10 15:38–15:53 CST), runtime
`release-20261210-search-progress` (`sessions-create` and `session-sharing` chunks byte-identical to V),
a private Gateway on a V-scale makaron store built for the run (43,587 rows, 4.37 GB of entry JSON,
one row in 58 labelled as on V; nothing copied from V), `sessions.create` over Gateway RPC with
`operator.read,operator.write` (what `sessions_spawn` uses) and a Feishu group parent. Arms alternate
the one file; each arm is a fresh Gateway with one warm-up call. Cold = the database evicted from the
page cache before the call.

| arm | warm: RPC / longest main-thread stall | cold: RPC / longest stall |
|---|---|---|
| A (V's bytes) | 18.9 s / 18.9 s; 18.7 s / 18.7 s | 55.1 s / 55.1 s; 57.0 s / 57.0 s |
| B (this change) | 0.21 s / 0.21 s; 0.21 s / 0.21 s | 8.8 s / 8.8 s; 8.9 s / 8.9 s |

V for comparison: 13–17 s warm, 59.7 s and 91.9 s cold. The created entry is identical in all arms
(same shape hash, `entry_valid` 1, same parent, label and window).

Where the time goes, from the Gateway's file log (`candidate-d0786982-bfc8-4e83-8cf2-98e10f09f023`, cold):

| hold | A | B |
|---|---|---|
| `appendTranscriptEvent` (`session-accessor-K0XuW6ln.js:2197`, the header + commit guard) | 37,073 ms | — |
| `runSqliteSessionDeletionTransaction` ← `commitProjectedLifecycleMutation` | 9,229 ms | — |
| `isSessionCreateLabelInUse` (label uniqueness, before the transaction) | 8,394 ms | 8,526 ms |

The first two are the holds V logged on 12-09 and 12-10. The third is outside this change and comes
from the harness passing a `label`: V logged no `isSessionCreateLabelInUse` hold on 12-09 or 12-10,
so on V the cold cost after this change should be near the warm 0.2 s. With every row labelled
(`candidate-e14b46d4-747d-45a7-a57c-3ff6dab2f0bb`, the fixture's default) the label check alone
was 29–32 s cold and A/B were 19.5 s / 1.1 s warm.

With `operator.admin` scopes (`candidate-7cc5b1c2-b1f9-4465-ace2-7dab9c507dc1`) there is no
authorization, the guard does nothing, and A = B (~1 s warm): the 11-23 session-create-narrow
candidate called the handler without an authorization, which is why it did not see this.

Not covered: real channel traffic around the call, and V's 64.7 GB file with its page-cache state.

## Rollback

Set `OPENCLAW_V_WARM_EXACT_IN_TRANSACTION=0` in the Gateway's environment (a systemd environment
change needs a restart), or restore the file's `before` bytes.
