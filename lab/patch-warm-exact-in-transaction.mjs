import assert from 'node:assert/strict';

// sessions.create froze V's Gateway main thread for 68 s (V 2026-12-09 19:20:24-19:21:32 CST).
//
// A makaron sessions_spawn(visible) from a Feishu group (sessions.create of a dashboard session) took 91.9 s.
// Inside it, two makaron agent.write transactions held the lock: appendTranscriptEvent (the new
// session's header) 68.1 s, then the lifecycle upsert (runSqliteSessionDeletionTransaction) 10.2 s.
// cpuCoreRatio 0.258 over the 69 s stall: the main thread was mostly waiting on reads, not
// computing (sar, 19:20-19:30: vda 72 MB/s read, 67 % util, iowait 20 %).
//
// Both transactions run sessions.create's commit guard as beforeCommitInTransaction; the guard
// re-checks the session-mutation authorization, i.e. resolveSessionSharingTarget(exactRead "warm")
// for the parent and the new key. mayUseWarmExactSessionLookup refuses the exact read while the
// owner connection is in a transaction, so the lookup lists the whole store instead. Inside a
// transaction withOpenClawAgentDatabaseReadOnly does not reuse the writer: it opens a fresh
// read-only connection, which has no entry cache and sees only committed rows. On V that listing
// is 43,587 session_nodes rows with 4.87 GB of entry_json (skillsSnapshot ~73 KB and
// systemPromptReport ~38 KB a row): 68 s with cold pages, 10 s right after. Every successful
// sessions.create on V since 2026-11-25 took 13-17 s for the same reason.
//
// warm-exact-in-transaction-v1: the warm exact read is also allowed inside this process's write
// transaction. The exact reader goes through the same withOpenClawAgentDatabaseReadOnly, i.e. the
// same fresh connection and the same committed rows, so the guard sees what it saw before; it
// reads the target keys instead of the store. OPENCLAW_V_WARM_EXACT_IN_TRANSACTION=0 restores the
// full scan inside transactions. A cold or closed writer keeps the full scan as before.
// Source: openclaw-versa versa/port-sessions-create-guard-exact-20261210.

export const MARKER = 'warm-exact-in-transaction-v1';

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

function patchSessionUtilsStore(source) {
  assert(!source.includes(MARKER), 'already patched');
  return replaceExactlyOnce(
    source,
    `\t\treturn database?.db.isOpen === true && database.db.isTransaction !== true;
\t} catch { return false; }
}`,
    `\t\tif (database?.db.isOpen !== true) return false;
\t\t// ${MARKER}: inside this process's write transaction (sessions.create runs its session-mutation
\t\t// authorization as beforeCommitInTransaction) both readers go through withOpenClawAgentDatabaseReadOnly,
\t\t// which then opens a fresh read-only connection: the full scan sees the same committed rows as the exact
\t\t// read, but has no entry cache there and lists the whole store (V, 2026-12-09: 43,587 rows, 4.87 GB, a
\t\t// 68 s Gateway freeze). OPENCLAW_V_WARM_EXACT_IN_TRANSACTION=0 restores the full scan inside transactions.
\t\treturn database.db.isTransaction !== true || process.env.OPENCLAW_V_WARM_EXACT_IN_TRANSACTION !== "0";
\t} catch { return false; }
}`,
    'warm exact transaction guard',
  );
}

export const FILES = [
  {
    name: 'session-utils-store-Dlphca2N.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: 'd3380fa54ce03530d4e8ead60e4bfcd82497474950feeca16ae02ed793ac730b',
    patch: patchSessionUtilsStore,
  },
];
