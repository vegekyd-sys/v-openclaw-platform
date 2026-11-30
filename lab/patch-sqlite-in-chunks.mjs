import { createHash } from 'node:crypto';

// sqlite-in-chunks: session reads bind at most 500 session keys per `IN (...)` statement.
// See lab/sqlite-in-chunks.md.
//
// V, 2026-11-30 16:51 CST: makaron's session_nodes passed 32,766 rows (33,665 on 12-01), SQLite's
// SQLITE_MAX_VARIABLE_NUMBER. loadSessionEntrySnapshot (every full-store read: sessions.list, the Workboard
// lifecycle sync, its snapshot worker and #714's list snapshot worker) ends in
// projectSqliteSessionParticipantsBatch -> participantRecordsBySessionKey, which bound every session key of the
// store in one `session_participants.session_key IN (...)`: "too many SQL variables". Since then the Workboard
// lifecycle sync failed every ~73 s (459 times by 12-01 02:23), its snapshot worker failed first and the
// main-thread fallback failed the same way, and ordinary sessions.list calls returned UNAVAILABLE.
//
// 1. participantRecordsBySessionKey: dedupes the keys and reads session_participants 500 keys per statement
//    (each key lands in one chunk, so its rows keep the single-query order; callers read records by key).
// 2. readSessionEntriesByStatus: the same 500-key chunks; its result is sorted by session key afterwards.
// Source: openclaw-versa versa/port-sqlite-in-chunks-20261201 (on 2a8b2869974).

export const MARKER = 'sqlite-in-chunks-v1';
export const FILE = 'session-accessor.sqlite-transcript-state-Cz9g7S9v.js';
export const BEFORE = '42478a61582fa3749538dfd64fb16f3c1888ec95661467559398a37d0b28dbff';
export const CHUNK = 500;
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function replaceOnce(source, anchor, replacement) {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw Error(`${FILE}: anchor drift (${parts.length - 1}): ${anchor.slice(0, 80)}`);
  return parts[0] + replacement + parts[1];
}

const PARTICIPANTS_BEFORE = `function participantRecordsBySessionKey(database, sessionKeys) {
	const records = /* @__PURE__ */ new Map();
	if (!tableExists(database, "session_participants") || sessionKeys?.length === 0) return records;
	let query = getSessionKysely(database).selectFrom("session_participants").selectAll();
	if (sessionKeys) query = query.where("session_key", "in", sessionKeys);
	for (const row of executeSqliteQuerySync(database, query.orderBy("session_key").orderBy("first_prompted_at").orderBy("actor_id").orderBy("identity_namespace")).rows) {`;

const PARTICIPANTS_AFTER = `// ${MARKER}: at most ${CHUNK} session keys per statement; SQLite rejects more than 32,766 bound parameters and a
// full-store snapshot passes every key of the store (V: 33,665 on 2026-12-01).
function participantRecordsBySessionKey(database, sessionKeys) {
	const records = /* @__PURE__ */ new Map();
	if (!tableExists(database, "session_participants") || sessionKeys?.length === 0) return records;
	if (!sessionKeys) {
		readParticipantRowsInto(database, records);
		return records;
	}
	const keys = [...new Set(sessionKeys)];
	for (let index = 0; index < keys.length; index += ${CHUNK}) readParticipantRowsInto(database, records, keys.slice(index, index + ${CHUNK}));
	return records;
}
function readParticipantRowsInto(database, records, sessionKeys) {
	let query = getSessionKysely(database).selectFrom("session_participants").selectAll();
	if (sessionKeys) query = query.where("session_key", "in", sessionKeys);
	for (const row of executeSqliteQuerySync(database, query.orderBy("session_key").orderBy("first_prompted_at").orderBy("actor_id").orderBy("identity_namespace")).rows) {`;

const STATUS_BEFORE = `	let query = getNodeSqliteKysely(database.db).selectFrom("session_nodes").selectAll().where("status", "in", selectedStatuses);
	if (selectedSessionKeys) query = query.where("session_key", "in", selectedSessionKeys);
	return executeSqliteQuerySync(database.db, query).rows.flatMap((row) => {`;

const STATUS_AFTER = `	const baseQuery = getNodeSqliteKysely(database.db).selectFrom("session_nodes").selectAll().where("status", "in", selectedStatuses);
	// ${MARKER}: at most ${CHUNK} session keys per statement; the result is sorted by key below.
	let rows;
	if (selectedSessionKeys) {
		rows = [];
		for (let index = 0; index < selectedSessionKeys.length; index += ${CHUNK}) for (const row of executeSqliteQuerySync(database.db, baseQuery.where("session_key", "in", selectedSessionKeys.slice(index, index + ${CHUNK}))).rows) rows.push(row);
	} else rows = executeSqliteQuerySync(database.db, baseQuery).rows;
	return rows.flatMap((row) => {`;

export function patchTranscriptState(source) {
  if (source.includes(MARKER)) throw Error(`${FILE}: Already patched`);
  let s = replaceOnce(source, PARTICIPANTS_BEFORE, PARTICIPANTS_AFTER);
  // The loop body and the closing `return records;\n}` of the original function now belong to
  // readParticipantRowsInto; it returns nothing, so drop the trailing return.
  s = replaceOnce(s, `		records.set(row.session_key, participants);
	}
	return records;
}
function withProjectedParticipants(`, `		records.set(row.session_key, participants);
	}
}
function withProjectedParticipants(`);
  return replaceOnce(s, STATUS_BEFORE, STATUS_AFTER);
}

export function build(read) {
  const before = read(FILE);
  if (sha256(before) !== BEFORE) throw Error(`${FILE}: base is not V's live bytes`);
  return { [FILE]: patchTranscriptState(before) };
}
