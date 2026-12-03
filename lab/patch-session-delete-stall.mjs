import assert from 'node:assert/strict';

// cron-reaper deletions freeze V's Gateway main thread for 33-48 s (V 2026-12-03).
//
// V 12/03 08:36 and 12:04: cron-reaper removed one expired cron run session (83-272 KB of zstd
// archive) and held the makaron write transaction 33.4 s / 48.6 s; the main thread froze ~51 s,
// liveness overdue 50.7 s, DingTalk reconnected. 02:50 / 03:03: two more lifecycle writes held it
// 8-9 s. PR #611 (reference index) was live; the second deletion of the day was the slowest.
//
// session_nodes stores entry_json (V: 36k rows, 3.9 GB, ~107 KB each) before entry_valid and
// updated_at. Reading any column after entry_json walks the row's whole overflow chain, i.e. the
// whole column again for a table scan. A candidate on V's own rows and V's dist (private Gateway,
// codex harness registered, lab/candidate/session-delete-stall-trace.mjs) measured the walks:
//   - the reference index's fingerprint pass selects updated_at: 0.25-0.42 s with warm pages,
//     13.6 s inside the deletion transaction while a second connection rewrote entries (V's workers);
//   - commitProjectedLifecycleMutation counts the store (readSessionEntryCount selects entry_valid):
//     9.0 s inside the transaction with the file evicted from the page cache; the sweep never reads
//     the count. The 02:50/03:03 holds are this count on lifecycle writes without deleted entries;
//   - on a cold index the projection reloaded every node's metadata synchronously before the
//     writer lane: 6.2-6.8 s of json_remove + parse, one 7.7-8.4 s main-thread turn, even though the
//     index is prewarmed later for the commit.
// V's hold is roughly the number of such walks in the transaction times 9-14 s.
//
// session-delete-stall-v1:
//   - the fingerprint pass reads rowid, session_key, current_session_id and the header-only
//     octet_length(entry_json) from the table, and updated_at from idx_agent_session_nodes_updated_at
//     (covering); without that index it falls back to the old statement;
//   - runPreparedSqliteSessionWrite prewarms (a page per event-loop turn) before the projection lane
//     and again inside the commit lane right before the transaction, so the transaction re-reads only
//     rows changed in between; the prewarm waits out a transaction on its connection instead of
//     abandoning the reload to the next synchronous refresh;
//   - cron-reaper passes skipEntryCounts (both lifecycle calls) and removes at most 8 expired runs
//     per sweep, oldest first;
//   - prewarm pages are 500 rows (a cold 2,000-row page read 0.76 s) and the updated_at index read
//     gets its own turn.
// Source: openclaw-versa versa/port-session-delete-stall-20261203.

export const MARKER = 'session-delete-stall-v1';

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

function guard(source) {
  assert(!source.includes(MARKER), 'already patched');
}

function patchEntryStore(source) {
  guard(source);
  let out = source;
  out = replaceExactlyOnce(
    out,
    `const SESSION_REFERENCE_FINGERPRINT_COLUMNS = "rowid AS r, session_key AS k, current_session_id AS c, updated_at AS u, octet_length(entry_json) AS n";
`,
    `const SESSION_REFERENCE_FINGERPRINT_COLUMNS = "rowid AS r, session_key AS k, current_session_id AS c, updated_at AS u, octet_length(entry_json) AS n";
// ${MARKER}: updated_at is stored after entry_json; selecting it from the table walks every row's
// overflow chain (3.9 GB on V). Columns stored before entry_json, plus its header-only byte length;
// updated_at comes from the covering index.
const SESSION_REFERENCE_FINGERPRINT_LEADING_COLUMNS = "rowid AS r, session_key AS k, current_session_id AS c, octet_length(entry_json) AS n";
const SESSION_REFERENCE_UPDATED_AT_INDEX = "idx_agent_session_nodes_updated_at";
/** Turns a prewarm waits for a transaction on its connection before giving up. */
const SESSION_REFERENCE_PREWARM_TRANSACTION_WAIT_TURNS = 2e3;
/** Never equals a stored fingerprint's updated_at, so the row is re-read. */
const SESSION_REFERENCE_NOT_INDEXED = "not-indexed";
`,
    'fingerprint columns',
  );
  out = replaceExactlyOnce(
    out,
    `const SESSION_REFERENCE_PREWARM_PAGE_ROWS = 2e3;
`,
    `// ${MARKER}: a cold page of 2,000 rows read 0.76 s on V's rows; 500 keeps each prewarm turn short.
const SESSION_REFERENCE_PREWARM_PAGE_ROWS = 500;
`,
    'prewarm page rows',
  );
  out = replaceExactlyOnce(
    out,
    `function readSessionReferencePragmaNumber(db, pragma) {`,
    `/** rowid -> updated_at from the covering index, or undefined when this store lacks it. */
function readSessionReferenceUpdatedAtByRowid(db) {
	if (!db.prepare(\`SELECT 1 AS ok FROM main.sqlite_master WHERE type = 'index' AND name = '\${SESSION_REFERENCE_UPDATED_AT_INDEX}' AND tbl_name = 'session_nodes'\`).get()) return;
	const updatedAt = /* @__PURE__ */ new Map();
	for (const row of db.prepare(\`SELECT rowid AS r, updated_at AS u FROM main.session_nodes INDEXED BY \${SESSION_REFERENCE_UPDATED_AT_INDEX}\`).iterate()) updatedAt.set(row.r, row.u);
	return updatedAt;
}
/**
* Fingerprint rows without touching a column stored after entry_json. A row the index does not
* know (inserted between the two reads outside a transaction) gets an impossible updated_at, so it
* is re-read; the caller's data_version, taken before both reads, makes the next refresh look again.
*/
function* readSessionReferenceFingerprintRows(db, updatedAt, page) {
	if (!updatedAt) {
		yield* page ? db.prepare(\`SELECT \${SESSION_REFERENCE_FINGERPRINT_COLUMNS} FROM main.session_nodes WHERE rowid > ? ORDER BY rowid LIMIT \${page.limit}\`).all(page.after) : db.prepare(\`SELECT \${SESSION_REFERENCE_FINGERPRINT_COLUMNS} FROM main.session_nodes\`).iterate();
		return;
	}
	const rows = page ? db.prepare(\`SELECT \${SESSION_REFERENCE_FINGERPRINT_LEADING_COLUMNS} FROM main.session_nodes WHERE rowid > ? ORDER BY rowid LIMIT \${page.limit}\`).all(page.after) : db.prepare(\`SELECT \${SESSION_REFERENCE_FINGERPRINT_LEADING_COLUMNS} FROM main.session_nodes\`).iterate();
	for (const row of rows) yield {
		...row,
		u: updatedAt.has(row.r) ? updatedAt.get(row.r) ?? null : SESSION_REFERENCE_NOT_INDEXED
	};
}
function readSessionReferencePragmaNumber(db, pragma) {`,
    'pragma reader',
  );
  out = replaceExactlyOnce(
    out,
    'for (const key of collectStaleSessionReferenceKeys(index, db.prepare(`SELECT ${SESSION_REFERENCE_FINGERPRINT_COLUMNS} FROM main.session_nodes`).iterate(), seen)) stale.add(key);',
    'for (const key of collectStaleSessionReferenceKeys(index, readSessionReferenceFingerprintRows(db, readSessionReferenceUpdatedAtByRowid(db)), seen)) stale.add(key);',
    'refresh fingerprint pass',
  );
  out = replaceExactlyOnce(
    out,
    `		const opened = open();
		if (!opened || opened.db.isTransaction) return;
		let db = opened.db;
		const index = ensureSessionReferenceIndex(db);`,
    `		let opened = open();
		for (let turn = 0; opened?.db.isTransaction && turn < SESSION_REFERENCE_PREWARM_TRANSACTION_WAIT_TURNS; turn += 1) {
			await yieldSessionReferencePrewarm();
			opened = open();
		}
		if (!opened || opened.db.isTransaction) return;
		let db = opened.db;
		const index = ensureSessionReferenceIndex(db);`,
    'prewarm entry',
  );
  out = replaceExactlyOnce(
    out,
    `		const usable = () => {
			const current = open();
			if (!current) return false;
			db = current.db;
			return !db.isTransaction && sessionReferenceIndexes.get(db) === index;
		};
		const seen = /* @__PURE__ */ new Set();
		const stale = [];
		let after = -1;
		for (;;) {
			const rows = db.prepare(\`SELECT \${SESSION_REFERENCE_FINGERPRINT_COLUMNS} FROM main.session_nodes WHERE rowid > ? ORDER BY rowid LIMIT \${SESSION_REFERENCE_PREWARM_PAGE_ROWS}\`).all(after);`,
    `		// ${MARKER}: a transaction on the shared connection only pauses the prewarm.
		const usable = async () => {
			for (let turn = 0; turn <= SESSION_REFERENCE_PREWARM_TRANSACTION_WAIT_TURNS; turn += 1) {
				const current = open();
				if (!current) return false;
				db = current.db;
				if (sessionReferenceIndexes.get(db) !== index) return false;
				if (!db.isTransaction) return true;
				await yieldSessionReferencePrewarm();
			}
			return false;
		};
		const seen = /* @__PURE__ */ new Set();
		const stale = [];
		let after = -1;
		const updatedAt = readSessionReferenceUpdatedAtByRowid(db);
		await yieldSessionReferencePrewarm();
		if (!await usable()) return;
		for (;;) {
			const rows = [...readSessionReferenceFingerprintRows(db, updatedAt, {
				after,
				limit: SESSION_REFERENCE_PREWARM_PAGE_ROWS
			})];`,
    'prewarm usable and page',
  );
  out = replaceExactlyOnce(
    out,
    `			await yieldSessionReferencePrewarm();
			if (!usable()) return;
		}
		dropMissingSessionReferenceRows(index, seen);`,
    `			await yieldSessionReferencePrewarm();
			if (!await usable()) return;
		}
		dropMissingSessionReferenceRows(index, seen);`,
    'prewarm fingerprint yield',
  );
  out = replaceExactlyOnce(
    out,
    `			if (start > 0) {
				await yieldSessionReferencePrewarm();
				if (!usable()) return;
			}`,
    `			if (start > 0) {
				await yieldSessionReferencePrewarm();
				if (!await usable()) return;
			}`,
    'prewarm load yield',
  );
  out = replaceExactlyOnce(
    out,
    `		if (!usable()) return;
		index.uncertain.clear();
		sealSessionReferenceEpoch(db, index, dataVersion, false);`,
    `		if (!await usable()) return;
		index.uncertain.clear();
		sealSessionReferenceEpoch(db, index, dataVersion, false);`,
    'prewarm seal',
  );
  out = replaceExactlyOnce(
    out,
    `async function runPreparedSqliteSessionWrite(scope, prepare) {
	const prepared = await runExclusiveSqliteSessionWrite(scope, async () => {`,
    `async function runPreparedSqliteSessionWrite(scope, prepare) {
	const openScope = () => openOpenClawAgentDatabase(toDatabaseOptions(scope));
	// ${MARKER}: projection resolves references synchronously; on a cold index that reloaded every
	// node's metadata (7-8 s on V) in one main-thread turn. Bring the index current a page per turn first.
	await prewarmSessionReferenceIndex(openScope);
	const prepared = await runExclusiveSqliteSessionWrite(scope, async () => {`,
    'prepared write entry',
  );
  out = replaceExactlyOnce(
    out,
    `	await prewarmSessionReferenceIndex(() => openOpenClawAgentDatabase(toDatabaseOptions(scope)));
	const result = await withSqliteSessionDeletions(scope, write.deletedEntries, async (assertCurrent) => {
		await write.beforeCommit?.();
		return await runExclusiveSqliteSessionWrite(scope, async () => {
			assertCurrent();`,
    `	await prewarmSessionReferenceIndex(openScope);
	const result = await withSqliteSessionDeletions(scope, write.deletedEntries, async (assertCurrent) => {
		await write.beforeCommit?.();
		return await runExclusiveSqliteSessionWrite(scope, async () => {
			// Owner preparation and archive materialization await in between; validate again in the
			// lane so the transaction re-reads only rows changed since (no await separates the two).
			await prewarmSessionReferenceIndex(openScope);
			assertCurrent();`,
    'prepared write commit lane',
  );
  return out;
}

function patchCronService(source) {
  guard(source);
  let out = source;
  out = replaceExactlyOnce(
    out,
    `const MIN_SWEEP_INTERVAL_MS = 3e5;
`,
    `const MIN_SWEEP_INTERVAL_MS = 3e5;
/** ${MARKER}: expired runs removed per sweep (one agent-store write transaction); the rest wait a sweep. */
const MAX_REMOVALS_PER_SWEEP = 8;
`,
    'sweep interval',
  );
  out = replaceExactlyOnce(
    out,
    `		removals: [{
			sessionKey,
			archiveRemovedTranscript: true,
			expectedEntry: existing
		}]
	})).removedEntries > 0;`,
    `		removals: [{
			sessionKey,
			archiveRemovedTranscript: true,
			expectedEntry: existing
		}],
		skipEntryCounts: true
	})).removedEntries > 0;`,
    'base session removal',
  );
  out = replaceExactlyOnce(
    out,
    `		if (removals.length > 0) {
			const archiveRetentionMs = resolveMaintenanceConfig().resetArchiveRetentionMs;`,
    `		// One sweep is one write transaction on the agent store: the oldest MAX_REMOVALS_PER_SWEEP now.
		removals.sort((left, right) => (left.expectedUpdatedAt ?? 0) - (right.expectedUpdatedAt ?? 0));
		removals.splice(MAX_REMOVALS_PER_SWEEP);
		if (removals.length > 0) {
			const archiveRetentionMs = resolveMaintenanceConfig().resetArchiveRetentionMs;`,
    'sweep cap',
  );
  out = replaceExactlyOnce(
    out,
    `				captureArtifactCleanupError: true
			});
			pruned = result.removedEntries;`,
    `				captureArtifactCleanupError: true,
				skipEntryCounts: true
			});
			pruned = result.removedEntries;`,
    'sweep counts',
  );
  return out;
}

export const FILES = [
  {
    name: 'session-accessor.sqlite-entry-store-VfW3gyuj.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: '6aa9f48818633ba024354e5bf1c838dd37e0690916cb6ae5dade5ce064c45ffd',
    patch: patchEntryStore,
  },
  {
    name: 'service-CzmmKrEg.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: 'b9b76fc08f123317d43aba5071e2545408bfd937eb636d8b12aded07c55ebe90',
    patch: patchCronService,
  },
];
