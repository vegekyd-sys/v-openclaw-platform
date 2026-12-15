# gateway-freeze-20261215 — two daytime Gateway freezes on V

Production V (OpenClaw 9.1 db91.6, Gateway pid 1710295, heap cap 12 GiB) stopped twice on
2026-12-15 while Night Shift ran heavily. All evidence below was read on V read-only (file log
`/tmp/openclaw/openclaw-2026-12-15.log`, `journalctl -u openclaw-gateway`,
`~/.openclaw/logs/gateway-memory/gateway-memory-2026-12-15.jsonl`, `cron_jobs` in
`state/openclaw.sqlite`, the makaron agent store); nothing was profiled on V.

| freeze | stopped | heap at thaw | cause | marker |
|---|---|---|---|---|
| 11:29:31–11:30:57 CST | 85 s (liveness overdue 57 s, elapsed 87 s) | 8.16 GiB | unscoped `workboard.cards.dispatchWithOptions` from the CLI | `workboard-dispatch-bounded` |
| 12:31:04–12:35:27 CST | 240 s (`frozen ~240234ms`) | 11.2 GiB, rss 15.1 GiB | cron auto-disable notice → `extractDeliveryInfo` read the whole makaron store twice | `delivery-lookup-keyed` |

A third change, `health-summary-no-main-thread`, removes a fallback that ran right after the
12:31 thaw (a victim of the freeze, not its cause).

## 12:31 — cron auto-disable notice (proven)

| time | event |
|---|---|
| 12:31:04.788 | cron job `8aa19966` ("report + vqy 同步到奥创 K8s"; `command` job, empty `agent_id`, no `sessionKey`, delivery feishu announce) fails for the 10th time in a row |
| 12:31:04.792 / .811 | `autoDisabled` written (atMs 1797309064730); last Gateway line before the stop |
| ~12:31:04.7 | `health` RPC on conn `7ee3cb5d` starts (completes 12:35:28.171, 263 453 ms) |
| 12:35:27.648 | `host timing gap detected: process was frozen ~240234ms`; `memory pressure` rss 15.1 GiB, heap 11.2 GiB, rssGrowth 11.5 GiB |
| 12:35:27.750 | `health session summary worker unavailable, reading on the main thread` (its 120 s timer fired on thaw) |
| 12:38 | gateway-memory snapshot back to rss 2.8 GB (12:33 snapshot: 13.35 GB) |

Code path (V's bytes): `jobs-scheduling-BcxEr6o2.js` — `MAX_CONSECUTIVE_RUN_FAILURES = 10` →
`autoDisableCronJob` → `enqueueCronNotification(state, job, text, "auto-disabled")`; with no
`sessionKey` the agent is `job.agentId ?? default agent` (makaron) →
`server-cron-DOco4KZj.js` `resolveOriginDeliveryContext` → `resolveCronTarget`
(`agent:makaron:main`) → `delivery-context-0ofuwS0X.js` → `extractDeliveryInfo`
(`delivery-info-rRPpTaD0.js`). makaron's main row has `delivery {"kind":"none"}`: no routable
exact row, so `findSessionEntryInStore` builds `buildFreshestSessionEntryIndex(store)` over
`store.entries()` = `listSessionEntriesReadOnly`, every row with full entry JSON — once for the
session keys and once more for the base keys. makaron on V: **49,175 rows, 5.6 GB of entry_json**.

Failures 1–9 only back off, which is why the same job failing at 06:31–10:30 froze nothing.
Second sample of the same path: the 星擎 cron `a1109808` (also `command`, no agent) was
auto-disabled 2026-12-06 11:06:19; the journal shows `host timing gap … ~81124ms` at 11:07:49,
heap 8.87 GiB. `cron_jobs` on V: 324 jobs, 126 enabled, 68 without an agent, 233 without a
session key — any of them that fails ten times in a row takes this path.

### Change — `delivery-lookup-keyed` (`delivery-info-rRPpTaD0.js`)

Source: openclaw-versa `versa/port-gateway-freeze-20261215` @ `45563334608` (on `ea9f019ae1e`).
`delivery-info.test.ts` runs every existing case on both reads (keyed and whole-store) plus two
new tests; 50/50 pass, the new test fails on the old code.

The fallback index is only read at the normalized keys (and folded legacy aliases) the lookup
asked for, and a row lands at index key X only when its own normalized key, or that key
lowercased, is X. The lookup's store view now lists just those rows: a key-only pass, then those
rows through `listSessionEntriesMatchingReadOnly` (`v-session-entries-matching.mjs`, on V since
2026-10-25, `keyFilter`), with the same parser, projection, internal-session-effects skip,
canonical-key check and session_key order. Exact probes, the index and the choice of entry are
V's code. `OPENCLAW_V_DELIVERY_LOOKUP_KEYED=0` restores the whole-store read.

### V-scale A/B (VLab candidate, `lab/candidate/delivery-lookup-stall-ab.plan.json`)

`vlab.mjs candidate`, receipt `candidate-45cfdac7-750b-4380-bc9a-34f72e712e19`, runtime
`lane-yield-20261214` (delivery-info chunk checked equal to V's bytes, matching reader `009294ec`).
Fixture: the shared VLab makaron store inflated to 49,175 rows / 1,623 MB of entry JSON (V: 5.6 GB);
its `agent:makaron:main` has `delivery.kind = none` like V's. A fresh process per case calls V's own
`extractDeliveryInfo`; longest event-loop gap measured with a 5 ms timer.

| case | A (V bytes) cold / warm | B (release) cold / warm | result |
|---|---|---|---|
| `agent:makaron:main` (no route, V's case) | **25.9 s** / 23.5 s, heap +4.1 GB | **0.19 s** / 0.19 s, heap +14 MB | identical `{}` |
| key with no row | 22.9 s / 22.2 s, heap +4.1 GB | 0.19 s / 0.18 s | identical `{}` |
| routed group key | 0.07 s / 0.01 s | 0.03 s / 0.01 s | identical route |
| thread of a routed key (thread row missing) | 11.8 s / 11.1 s, heap +2.0 GB | 0.74 s / 0.30 s | identical route + threadId |

At V's 5.6 GB the whole-store read is about 3.5× the fixture's, i.e. ~14 GB of heap against a
12 GiB cap: the 240 s on V is that read plus GC thrash near the cap.

## 11:29 — unscoped workboard dispatch (proven)

`workboard.cards.dispatchWithOptions 103355ms conn=3c1c7f0d…1fe2 id=2:c5f056d1…` completed at
11:31:14.806, so it started at ~11:29:31.45; the last Gateway line before the stop is 11:29:30.612;
thaw at 11:30:56.938 with heap 8.16 GiB. `id=2:` is a one-shot CLI client: an agent ran
`openclaw workboard dispatch --board nightshift --max-starts 5 --json`. The CLI never sends card
ids; Night Shift's engine always does (`v-nightshift`
`packages/nightshift-core/src/workboard-gateway-adapter.mjs:273`). Without card ids
`store.dispatch({boardId})` calls `this.list({boardId})` over every card of the board, archived
included, and `runWorkboardDispatch` lists again. The cron job's 9th failure (11:31:03) came after
this freeze and is unrelated to it.

### Change — `workboard-dispatch-bounded` (`runtime-api-1CCazqtv.js`)

Source: openclaw-versa `versa/port-workboard-dispatch-bounded-20261215` @ `db06d38cc86` (on
`9c4920ab867`, V's #755 bytes). `gateway.dispatch-bounded.test.ts` 3 tests (the refusal fails on the
old code); workboard suite 31 files / 393 tests pass.

Before a dispatch without `cardIds` (and not a single-card start) the handler counts the board from
the card sort keys (`listRange(…, 0, 0, 500)`, no card read); above `WORKBOARD_CARDS_LIST_MAX`
(500) it answers with an error that says to pass `cardIds` or use `workboard.cards.start`. Scoped
dispatches, single-card starts and boards of at most 500 cards run as before.
`OPENCLAW_V_WORKBOARD_DISPATCH_BOUNDED=0` restores the unscoped dispatch.

## Health summary fallback

### Change — `health-summary-no-main-thread` (`collector-DyqVHdcZ.js`)

Source: openclaw-versa `versa/port-gateway-freeze-20261215` @ `504ba21800d`.
`health-session-summary-prefetch.test.ts` 4 tests (2 fail on the old code).

When the health session-summary Worker fails or times out (120 s), health used to read every agent
store on the Gateway thread. At 12:35:27 that read took ~0.4 s (warm cache), but a cold read of
the makaron store is the same kind of whole-store read as above. A failed Worker now yields the
reader's transient-error result for every store (no session summary in that probe), as a transient
SQLite failure already does. `OPENCLAW_V_HEALTH_SUMMARY_MAIN_THREAD_FALLBACK=1` restores the
main-thread read.

## 13:43 — 60.5 s write-transaction hold (located, cause inside not proven; no change here)

Reported by the monitor session: `host timing gap … ~64264ms` at 13:44:29.020, liveness
`overdue=64264ms elapsed=94264ms`; no `memory pressure` line, rss ~3.0 GB afterwards.

- Last Gateway line before the stop: 13:43:20.417 (`tools.invoke`).
- 13:44:23.015, Gateway pid 1710295: `slow SQLite transaction hold` — makaron, `operation: agent.write`,
  `async: false`, **`elapsedMs: 60562`**, first caller `session-accessor-K0XuW6ln.js:2115:3`
  (V sha `1e8c641d…`) = `replaceTranscriptEvents`' `runOpenClawAgentWriteTransaction`. It started
  ~13:43:22.45. A *hold*, not a lock wait: lock waits on V log separately (`busyTimeoutMs: 5000`,
  `step: begin`), and none is logged here.
- The only async caller of `replaceTranscriptEvents` in V's dist is
  `prepareInternalSessionEffectsSession` (`internal-session-effects-C8FWqbuL.js:53`, the header of a
  hidden run-owned session). The next run to start was internal-session-effects run `abfdc85b`
  (openrouter `deepseek-v4.1-flash-1214`): startup stages logged 13:44:31 with `totalMs=7959`, i.e.
  it started at ~13:44:23.0, the moment the hold ended. 13:42:41 a CLI client (`id=2:`) had started
  an `agent` run on the same model that failed on `Thinking level "high"`.
- It is the only Gateway write hold over 5 s on 12-14/12-15; the next internal-session prep
  (run `7f6d3bf2`, 13:46) was fast.

VLab candidate `lab/candidate/internal-session-prep-cost.plan.json` (receipt
`candidate-73e576c9-…`, 49,175 rows / 1.6 GB, V's own `prepareInternalSessionEffectsSession`):

| | first call in a process | second call |
|---|---|---|
| lean canonical scan (default) | **7.2 s** blocked, heap +14 MB | 86 ms |
| `OPENCLAW_CANONICAL_SCAN_LEAN=0` | 10.7 s, heap +56 MB | 71 ms |

The first call pays `ensureTranscriptSessionRoot` → `assertCanonicalSqliteSessionKeysCurrent` →
a canonical-key scan of every session row (mostly SQLite-side JSON work: little JS heap, which
matches V's missing memory-pressure line); at V's 5.6 GB, uncached on a 70 GB database, 60 s is in
range. **Not proven**: a Gateway that has been up since 12-14 22:0x keeps that proof per path
(`validatedDatabasePaths`), and only `setCanonicalSqliteSessionMainKey` clears it, so why it would
be cold at 13:43 is unexplained; a WAL checkpoint at commit is the other candidate (no checkpoint
line at 13:43). Pinning it needs a main-thread profile on V (Tianyi's call) or a repeat with more
logging.

### Update 16:30 — it happened again at 15:45 (frozen ~51 s)

- 15:46:17.590, Gateway pid 1710295: `slow SQLite transaction hold`, makaron `agent.write`,
  **`elapsedMs: 59628`**, the same caller `session-accessor-K0XuW6ln.js:2115`; `host timing gap … ~51383ms`
  at 15:46:21.65. The next run was internal-session-effects run `5d8862d6` (deepseek `vds-deepseek-flash`).
- `:2115` holds on 12-15: 60562, 2895, 1526, 1533, 59628 ms. So the step is not slow only the first time
  after a restart, and the "cold canonical-key cache" reading is now weaker: a cache that is warm at 13:46
  (1.5 s) has nothing that should clear it before 15:45. Two holds of ~60 s (60.6 / 59.6) also hint at a
  wait with a fixed bound, not at work that scales with data. Still unproven.
- Armed probe on V (Tianyi approved a profile, 2026-12-15): `lab/gateway-freeze-probe-20261215.mjs`
  attaches to the Gateway's existing `--inspect=127.0.0.1:9229` (no SIGUSR1: it restarts the Gateway here),
  keeps a 50 ms CPU profile (rotated every 4 h), samples the main thread's `/proc` state each second, and
  on the next hold or stop >= 15 s writes profile + `/proc` ring and exits (48 h at most). Started 16:25 CST;
  starting the profile cost one 1.3 s liveness overdue.

## 13:43 / 15:45 / 16:48 — root cause: whole-table FTS delete for a brand-new session (fixed: 4th file)

Profile captured on V at 16:48:40-16:49:40 (`lab/gateway-freeze-probe-20261215.mjs`, Tianyi approved):
1203 of 1400 samples (50 ms) sit in one stack:
`prepareInternalSessionEffectsSession -> replaceTranscriptEvents -> replaceSqliteTranscriptEventsInTransaction
-> deleteSessionTranscriptIndexInTransaction -> deleteFtsRows`, i.e.
`DELETE FROM session_transcript_fts WHERE session_id = ?`. `session_id` is `UNINDEXED` in the FTS5 table,
so the statement reads the whole FTS content table, for a session that was created a moment earlier and
owns no FTS row. The `/proc` ring shows the main thread in state D on `pread64` (syscall 17) for the
whole hold, ~2 % CPU, 25-43 MB/s of disk reads (~2 GB in 59 s): the duration is the table size over
the disk's throughput on a cold page cache, not a timeout; 13:46's prep took 1.5 s because 13:43 had
just pulled the pages into the cache.

Trigger: `openclaw infer model run --model deepseek/vds-deepseek-flash ...` (sessionId `model-run-<uuid>`,
`modelRun: true` -> internal session effects). It is the reply-brief format-repair step of DealClaw's
marketing inbound job, which was being tuned on 12-15 (Feishu DM `ou_221f6e81...`). The model name it
passes is rejected by DeepSeek (`400 ... supported API model names are deepseek-flash, deepseek-v4-pro`), so
every call also falls back to `openai/gpt-6-luna`.

Fix (marker `fts-delete-unindexed-session`, versa `f5c52d07124`): FTS rows are written only with the
session's index state row and dropped with it, so a session with neither an index state row nor active
event rows owns none: the index delete and the rebuild skip the FTS delete there (two session_id-keyed
lookups). `OPENCLAW_V_FTS_DELETE_UNINDEXED_SKIP=0` restores it.

VLab A/B `lab/candidate/fts-delete-unindexed-ab.plan.json` (receipt `candidate-b3ef966b-...`, 5,000 sessions,
300,000 FTS rows / 401 MB text, V's own `prepareInternalSessionEffectsSession`, fresh processes, B A B A):

| | 2nd call in a process (canonical proof cached, as in the Gateway) | bytes read |
|---|---|---|
| A, V bytes | 307 / 312 ms | 588 MB (the FTS table) |
| B, release | 65 / 70 ms | 0 MB |

The 1st call in a fresh process costs ~9 s in both arms (canonical-key proof of the store, 4.1-4.7 GB read):
that is the earlier 7.2 s measurement, and it is not what V's Gateway pays (its proof is cached).

## Not explained here

- Slow dispatches *with* card ids on Night Shift's own connection (26 s, 44 s, 11 s earlier that
  day): not investigated.
- Why cron `8aa19966` fails every hour (its command), and whether other callers of
  `extractDeliveryInfo` hit the fallback on V (any key with no routable row does).

Files: `lab/gateway-freeze-20261215.plan.json`. A Gateway restart is needed for the new bytes.
