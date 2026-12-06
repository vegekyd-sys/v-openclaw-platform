import assert from 'node:assert/strict';

// Lifecycle writes still freeze V's Gateway main thread after session-delete-stall-v1 (V 2026-12-04).
//
// V 12/04 12:04:04 (release-20261203-night, session-delete-stall-v1 live): cron-reaper removed one
// expired cron run and held the makaron write transaction 40.8 s (criticalSectionMs 42.6 s,
// liveness overdue 34.4 s, Feishu ingress stalled 44 s); "cron-reaper: pruned 1" followed at
// 12:04:09 in the same trace. The page cache was cold after two whole-database integrity checks
// that morning. 11:17 and 13:37: Feishu /new resets held it 1.0 s and 3.6 s; 12/03 11:03 a Control
// UI sessions.create held it 8.5 s + 7.9 s.
//
// What remained inside the transaction:
//   - deleteSessionTranscriptIndexInTransaction runs DELETE FROM session_transcript_fts WHERE
//     session_id = ?. session_id is UNINDEXED (EXPLAIN QUERY PLAN on V: SCAN ... VIRTUAL TABLE
//     INDEX 0), so the statement reads the whole FTS table: on V 515,811 rows and 784 MB of text,
//     0.45 s with warm pages; a 430 MB FTS table scans in 3.5-7.5 s cold on VLab's disk. It was the
//     only full scan left in the deletion transaction (every other statement and FK action
//     searches an index);
//   - commitProjectedLifecycleMutation counts every session row (readSessionEntryCount reads
//     entry_valid, stored after entry_json) for every lifecycle write that does not pass
//     skipEntryCounts: /new resets, session creation without the narrow read, heartbeat, isolated
//     cron preparation, internal session effects. Only sessions cleanup and registry maintenance
//     report the counts.
//
// lifecycle-stall-v1:
//   - deletions find the removed sessions' FTS rows before the writer lane (one pass for all plans,
//     512 rows per event-loop turn, read-only snapshots, after the index state rows are read) and
//     the transaction deletes them by rowid, plus rows above the scanned range; owner pages and the
//     appended-row read use the FTS content table, because FTS5 walks every row below a rowid bound
//     (paging the virtual table took 208-243 s per deletion on V's rows); it falls back to
//     the session_id delete when a session's index state row changed since the scan;
//   - entry counts are opt-in (includeEntryCounts): sessions cleanup and registry maintenance ask
//     for them, every other lifecycle write reports 0 without reading the store.
// Source: openclaw-versa versa/port-lifecycle-stall-20261204.

export const MARKER = 'lifecycle-stall-v1';

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

function guard(source) {
  assert(!source.includes(MARKER), 'already patched');
}

function patchTranscriptIndex(source) {
  guard(source);
  let out = source;
  out = replaceExactlyOnce(
    out,
    `function deleteSessionTranscriptIndexInTransaction(db, sessionId) {
	deleteFtsRows(db, sessionId);
	deleteActiveEventRows(db, sessionId);`,
    `// ${MARKER}: session_id is UNINDEXED, so deleting by it reads every FTS row (V 2026-12-04: 515k
// rows, 784 MB of text; a cron run deletion held the writer 40.8 s on cold pages). Deletions find
// the rows before the writer and delete them by rowid. Every FTS write for a session also rewrites
// its index state row, so an unchanged row proves the scanned set is complete; rows appended after
// the scan carry higher rowids and are read from the content rows above it.
/** Identity of a session's FTS projection: every FTS write for it rewrites this row. */
function readTranscriptIndexStateFingerprint(db, sessionId) {
	const row = db.prepare("SELECT * FROM session_transcript_index_state WHERE session_id = ?").get(sessionId);
	return row ? JSON.stringify(row) : null;
}
// FTS5 does not seek on a rowid range: \`WHERE rowid > ?\` on session_transcript_fts walks every row
// below the bound (a 512-row page at row 400k took ~100 ms, a full paged pass minutes). Owner reads
// go to the FTS content table, a rowid table that seeks: id is the FTS rowid and c1 the second
// declared column, session_id.
const FTS_OWNER_PAGE_SQL = "SELECT id, c1 AS session_id FROM session_transcript_fts_content WHERE id > ? ORDER BY id LIMIT ?";
const FTS_OWNER_TAIL_SQL = "SELECT id FROM session_transcript_fts_content WHERE id > ? AND c1 = ?";
/** One page of the FTS rows in rowid order, owners only (no text column is returned). */
function readTranscriptFtsOwnerPage(db, afterRowid, limit) {
	return db.prepare(FTS_OWNER_PAGE_SQL).all(afterRowid, limit);
}
function deleteFtsRowsByOwnerScan(db, sessionId, owner) {
	if (readTranscriptIndexStateFingerprint(db, sessionId) !== owner.indexState) return false;
	const deleteRow = db.prepare("DELETE FROM session_transcript_fts WHERE rowid = ? AND session_id = ?");
	for (const rowid of owner.rowids) deleteRow.run(rowid, sessionId);
	const appended = db.prepare(FTS_OWNER_TAIL_SQL).all(owner.scannedThroughRowid, sessionId);
	for (const row of appended) deleteRow.run(row.id, sessionId);
	return true;
}
function deleteSessionTranscriptIndexInTransaction(db, sessionId, ftsOwnerRows) {
	if (!ftsOwnerRows || !deleteFtsRowsByOwnerScan(db, sessionId, ftsOwnerRows)) deleteFtsRows(db, sessionId);
	deleteActiveEventRows(db, sessionId);`,
    'deleteSessionTranscriptIndexInTransaction',
  );
  out = replaceExactlyOnce(
    out,
    `export { deleteSessionTranscriptIndexInTransaction as a,`,
    `export { readTranscriptIndexStateFingerprint, readTranscriptFtsOwnerPage }; // ${MARKER}
export { deleteSessionTranscriptIndexInTransaction as a,`,
    'transcript index exports',
  );
  return out;
}

function patchLifecycleState(source) {
  guard(source);
  let out = source;
  out = replaceExactlyOnce(
    out,
    `import { a as deleteSessionTranscriptIndexInTransaction } from "./session-transcript-index-9itOio9h.js";`,
    `import { a as deleteSessionTranscriptIndexInTransaction, readTranscriptFtsOwnerPage, readTranscriptIndexStateFingerprint } from "./session-transcript-index-9itOio9h.js"; // ${MARKER}`,
    'transcript index import',
  );
  out = replaceExactlyOnce(
    out,
    `		if (deleteSqliteSessionStateRows(database, plan.sessionId)) onDeleted?.();`,
    `		if (deleteSqliteSessionStateRows(database, plan.sessionId, plan.transcriptFtsOwnerRows)) onDeleted?.(); // ${MARKER}`,
    'plan deletion',
  );
  out = replaceExactlyOnce(
    out,
    `function deleteSqliteSessionStateRows(database, sessionId) {
	const db = getSessionKysely(database.db);
	deleteSessionTranscriptIndexInTransaction(database.db, sessionId);`,
    `function deleteSqliteSessionStateRows(database, sessionId, ftsOwnerRows) {
	const db = getSessionKysely(database.db);
	deleteSessionTranscriptIndexInTransaction(database.db, sessionId, ftsOwnerRows);`,
    'deleteSqliteSessionStateRows',
  );
  out = replaceExactlyOnce(
    out,
    `// lifecycle-cleanup-bounded-v1: the marker scan reads every historical transcript (V: 4,692 windows,`,
    `// ${MARKER}: deleting a session's FTS rows by session_id reads the whole FTS table (UNINDEXED
// column; V 515k rows, 784 MB of text, 40.8 s cold inside the writer on 2026-12-04). Deletions find
// the rows first, before the writer lane: one pass for all plans, a page per event-loop turn, on
// read-only snapshots. The index state is read before the pass; the transaction deletes by rowid
// only while that row is unchanged and otherwise falls back to the scan.
const TRANSCRIPT_FTS_OWNER_SCAN_PAGE_ROWS = 512;
async function attachTranscriptFtsOwnerRows(databaseOptions, plans) {
	const owners = /* @__PURE__ */ new Map();
	const states = withOpenClawAgentDatabaseReadOnly((database) => new Map(uniqueStrings(plans.map((plan) => plan.sessionId)).map((sessionId) => [sessionId, readTranscriptIndexStateFingerprint(database.db, sessionId)])), databaseOptions);
	if (!states.found || states.value.size === 0) return [...plans];
	for (const [sessionId, indexState] of states.value) owners.set(sessionId, {
		indexState,
		rowids: [],
		scannedThroughRowid: 0
	});
	let after = 0;
	while (true) {
		await new Promise((resolve) => {
			setImmediate(resolve);
		});
		const page = withOpenClawAgentDatabaseReadOnly((database) => readTranscriptFtsOwnerPage(database.db, after, TRANSCRIPT_FTS_OWNER_SCAN_PAGE_ROWS), databaseOptions);
		if (!page.found) return [...plans];
		for (const row of page.value) {
			if (row.session_id !== null) owners.get(row.session_id)?.rowids.push(row.id);
			after = row.id;
		}
		if (page.value.length < TRANSCRIPT_FTS_OWNER_SCAN_PAGE_ROWS) break;
	}
	for (const owner of owners.values()) owner.scannedThroughRowid = after;
	return plans.map((plan) => {
		const transcriptFtsOwnerRows = owners.get(plan.sessionId);
		return transcriptFtsOwnerRows ? Object.assign({}, plan, { transcriptFtsOwnerRows }) : plan;
	});
}
// lifecycle-cleanup-bounded-v1: the marker scan reads every historical transcript (V: 4,692 windows,`,
    'owner scan',
  );
  out = replaceExactlyOnce(
    out,
    `export { readMarkedOrphanLifecycleSessionIds as w,`,
    `export { attachTranscriptFtsOwnerRows }; // ${MARKER}
export { readMarkedOrphanLifecycleSessionIds as w,`,
    'lifecycle state exports',
  );
  return out;
}

function patchSessionAccessor(source) {
  guard(source);
  let out = source;
  out = replaceExactlyOnce(
    out,
    `t as assertPlannedLifecycleArtifactEntriesUnchanged } from "./session-accessor.sqlite-lifecycle-state-CrB_K2kA.js";`,
    `t as assertPlannedLifecycleArtifactEntriesUnchanged, attachTranscriptFtsOwnerRows } from "./session-accessor.sqlite-lifecycle-state-CrB_K2kA.js"; // ${MARKER}`,
    'lifecycle state import',
  );
  out = replaceExactlyOnce(
    out,
    `			...projected.deletePlans.length > 0 ? { beforeCommit: async () => {
				try {
					materializedRemovalPlans = await materializeSessionStateDeletePlans(projected.deletePlans);
				} catch (error) {
					removalArchiveMaterializationFailed = true;
					captureArtifactCleanupError(error);
				}
			} } : {},`,
    `			...projected.deletePlans.length > 0 ? { beforeCommit: async () => {
				try {
					materializedRemovalPlans = await materializeSessionStateDeletePlans(projected.deletePlans);
				} catch (error) {
					removalArchiveMaterializationFailed = true;
					captureArtifactCleanupError(error);
					return;
				}
				// ${MARKER}: find each removed session's FTS rows outside the writer; the transaction
				// then deletes them by rowid instead of reading the whole FTS table.
				try {
					materializedRemovalPlans = await attachTranscriptFtsOwnerRows(toDatabaseOptions(resolved), materializedRemovalPlans);
				} catch {}
			} } : {},`,
    'beforeCommit',
  );
  out = replaceExactlyOnce(
    out,
    `		const countEntries = projected.runOwnedInternalRemovalsOnly !== true && params.skipEntryCounts !== true; // session-create-narrow-v1`,
    `		// ${MARKER}: each count parses every session row inside this write transaction (V 12/04: a /new
		// reset held the writer 3.6 s, 12/03 a session create 7.9 s). Only callers that report the counts
		// (sessions cleanup, registry maintenance) ask for them.
		const countEntries = projected.runOwnedInternalRemovalsOnly !== true && params.includeEntryCounts === true;`,
    'countEntries',
  );
  return out;
}

function patchCleanupService(source) {
  guard(source);
  return replaceExactlyOnce(
    source,
    `				removals,
				activeSessionKey: opts.activeKey,
				maintenanceOverride: {`,
    `				removals,
				activeSessionKey: opts.activeKey,
				includeEntryCounts: true, // ${MARKER}: the cleanup summary reports before/after counts
				maintenanceOverride: {`,
    'cleanup lifecycle call',
  );
}

function patchSessions(source) {
  guard(source);
  return replaceExactlyOnce(
    source,
    `			removals,
			skipMaintenance: true
		});
		return {
			afterCount: mutation.afterCount,`,
    `			removals,
			skipMaintenance: true,
			includeEntryCounts: true // ${MARKER}: registry maintenance reports afterCount
		});
		return {
			afterCount: mutation.afterCount,`,
    'registry maintenance lifecycle call',
  );
}

export const FILES = [
  {
    name: 'session-transcript-index-9itOio9h.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: '7d14a3c07c3b78a216ce85d764444dce364990a342c77f1dd0230c9ea0025328',
    patch: patchTranscriptIndex,
  },
  {
    name: 'session-accessor.sqlite-lifecycle-state-CrB_K2kA.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: 'c06721d55b53d7fb2d6ba25a02b2b1a81faa326420e12f4c368942b9947ffe4b',
    patch: patchLifecycleState,
  },
  {
    name: 'session-accessor-K0XuW6ln.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: '64b40f9cd7366e00f03ed726ec4f6eea92fc21f08921c214451497804773821a',
    patch: patchSessionAccessor,
  },
  {
    name: 'cleanup-service-CHVXsp6n.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: '60bc0044a24db17edf235979333713c9bbece93a28e7ffd84fd2531d6149dafd',
    patch: patchCleanupService,
  },
  {
    name: 'sessions-eI69vxPt.js',
    base: 'core/dist',
    target: 'openclaw/dist',
    before: '857f9ba9c282d29f4f20534942356edd9c48f7b953e5a88127b2f769665318b3',
    patch: patchSessions,
  },
];
