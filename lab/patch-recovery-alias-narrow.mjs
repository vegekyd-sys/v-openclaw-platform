import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// recovery-alias-narrow-v1: restart-recovery alias scans and the shutdown restart marker read only the session rows they
// can select instead of every row in the store. See lab/recovery-alias-narrow.md.
//
// V, 2026-12-07 19:07 and 19:14 CST: after two restarts in a row the Gateway ran out of JS heap (12 GB) and crash-looped.
// Inspector stacks with local variables: commitMainSessionRecovery (main-session-recovery-store) passes no sessionKeys when
// it scans aliases - every admit_recovery, validate_recovery, validate_foreground, release_foreground, cancel/abandon
// reservation, or an explicit scanAliases retry. applySqliteSessionEntryReplacementProjection (session-accessor) then reads
// the whole store (readSessionEntryStore, 40,044 makaron rows) and every row again exactly (readExactSessionEntryRow with
// the participants projection) and clones it, synchronously in the prepare phase of runPreparedSqliteSessionWrite. Every
// row carries its saved skills catalog (41,566 copies, ~5 GB of text), so one scan is ~30 GB of JS heap and ~4 min on the
// Gateway thread. markRestartAbortedMainSessions (shutdown, and server start's markMainSessionsAbortedForRestart) calls
// markRecoveryStore without statuses and reads the whole store the same way.
//
// 1. session-accessor: applySessionEntryReplacements takes aliasCandidates() for a whole-store selection (no sessionKeys,
//    no statuses). Inside the writer lane it reads the candidate keys - the given keys plus every row whose
//    current_session_id is one of the given ids (idx_agent_session_nodes_current_session_id) - and feeds only those to the
//    same readSessionEntryStore call (same parser, session_key order and canonical-key check), so everything after it
//    (missing-row error, no key-set authority, CAS rows, commit) is the whole-store path unchanged. A readable row's
//    entry.sessionId always equals current_session_id: parseSqliteSessionEntryRecord refuses a mismatch.
// 2. main-session-recovery-store: an alias scan passes aliasCandidates = the target key plus the command's session ids
//    (reservation, recovery admission, exact or new owner claim, expectedSessionId). Its update only ever selects the target
//    key or a row matching entry.sessionId against one of those ids, so it sees the same candidates in the same order. The
//    one predicate without a sessionId check (release_foreground's claim lookup) is narrowed to the claim's sessionId, as
//    upstream #167643 (15010bba935) does: a claim row that moved key and also rotated its session id is no longer found
//    and the release falls back to the target key; mainRestartRecovery is a private field cleared when a session rotates.
// 3. main-session-restart-recovery-marking: markRestartAbortedMainSessions passes aliasCandidates = every active run's
//    session key plus every active admission identity in this store's scope (as a key and as a session id), read from
//    collectActiveSessionWorkAdmissions inside the writer lane, synchronously with the plan. The plan marks a row only for
//    an active run with its exact key or an active admission owning its key or entry.sessionId in that scope.
// Switch: OPENCLAW_V_RECOVERY_ALIAS_NARROW=0 reads every row again (both callers).

export const MARKER = 'recovery-alias-narrow-v1';
export const ENV = 'OPENCLAW_V_RECOVERY_ALIAS_NARROW';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const ACCESSOR = 'session-accessor-K0XuW6ln.js';
export const STORE = 'main-session-recovery-store-CPOjGERP.js';
export const MARKING = 'main-session-restart-recovery-marking-UVOGOCs7.js';
export const BEFORE = {
  [ACCESSOR]: '923a9cd7cf3f52264ce2fa9d1bd8c2e18dbb37f51a19ebc9ed94b21f57e6573f',
  [STORE]: '3f1860aff9d215ac4118231917173bd4a06f91c46920ad86cabe7b17c665d40c',
  [MARKING]: 'a243c372b3ca5a63999d28a8397c89acf7fd0769245ac2f410340549ba01d715',
};
// Where the repository keeps V's live bytes of each file (V 2026-12-07 20:2x CST: all three equal BEFORE).
export const V_BYTES_DIR = {
  [ACCESSOR]: 'lab/release-files/lifecycle-stall',
  [STORE]: 'lab/release-files/recovery-alias-narrow-base',
  [MARKING]: 'lab/release-files/recovery-alias-narrow-base',
};

function replaceOnce(source, anchor, replacement, file) {
  const first = source.indexOf(anchor);
  assert.notEqual(first, -1, `${file}: anchor not found: ${anchor.slice(0, 120)}`);
  assert.equal(source.indexOf(anchor, first + 1), -1, `${file}: anchor not unique: ${anchor.slice(0, 120)}`);
  return source.slice(0, first) + replacement + source.slice(first + anchor.length);
}

function assertUnpatched(source, file) {
  assert(!source.includes(MARKER), `${file}: already patched (${MARKER})`);
}

export function patchAccessor(source) {
  assertUnpatched(source, ACCESSOR);
  let out = replaceOnce(source, `//#region src/config/sessions/session-accessor.sqlite-replacement-projection.ts
async function applySqliteSessionEntryReplacementProjection(params, normalize) {`,
    `//#region src/config/sessions/session-accessor.sqlite-replacement-projection.ts
// recovery-alias-narrow-v1: aliasCandidates() narrows a whole-store selection (no sessionKeys, no statuses) to these keys
// plus every row whose current_session_id is one of these ids (idx_agent_session_nodes_current_session_id). A readable
// row's entry.sessionId always equals current_session_id (the row parser refuses a mismatch), so a caller whose update only
// selects rows by session key or entry.sessionId sees the same rows, in the same session_key order, as a whole-store read.
// Evaluated inside the writer lane, synchronously with the row reads and the update callback.
// OPENCLAW_V_RECOVERY_ALIAS_NARROW=0 reads every row again.
const ALIAS_CANDIDATE_ID_CHUNK = 500;
function aliasCandidateNarrowingEnabled() {
	return process.env.OPENCLAW_V_RECOVERY_ALIAS_NARROW !== "0";
}
function readAliasCandidateSessionKeys(database, candidates) {
	const keys = new Set(candidates.sessionKeys.filter(Boolean));
	const sessionIds = uniqueStrings(candidates.sessionIds.filter(Boolean));
	for (let index = 0; index < sessionIds.length; index += ALIAS_CANDIDATE_ID_CHUNK) {
		const chunk = sessionIds.slice(index, index + ALIAS_CANDIDATE_ID_CHUNK);
		for (const row of executeSqliteQuerySync(database.db, getSessionKysely(database.db).selectFrom("session_nodes").select("session_key").where("current_session_id", "in", chunk)).rows) keys.add(row.session_key);
	}
	return [...keys];
}
async function applySqliteSessionEntryReplacementProjection(params, normalize) {`, ACCESSOR);
  out = replaceOnce(out,
    ` : Object.keys(readSessionEntryStore(database)).map((sessionKey) => ({ sessionKey }));
		const expectedRows = /* @__PURE__ */ new Map();`,
    ` : Object.keys(readSessionEntryStore(database, params.aliasCandidates && aliasCandidateNarrowingEnabled() ? { sessionKeys: readAliasCandidateSessionKeys(database, params.aliasCandidates()) } : {})).map((sessionKey) => ({ sessionKey }));
		const expectedRows = /* @__PURE__ */ new Map();`, ACCESSOR);
  return out;
}

export function patchStore(source) {
  assertUnpatched(source, STORE);
  return replaceOnce(source, `	const scansAliases = Boolean(params.scanAliases || reservationCleanup || recoveryAdmission || exactOwnerClaim);
	return await applySessionEntryReplacements({
		requireWriteSuccess: params.requireWriteSuccess,
		...scansAliases ? {} : { sessionKeys: [params.target.sessionKey] },`,
    `	const scansAliases = Boolean(params.scanAliases || reservationCleanup || recoveryAdmission || exactOwnerClaim);
	// recovery-alias-narrow-v1: an alias scan only ever selects the target key or a row whose entry.sessionId is one of
	// these ids, so it reads just those rows instead of every session in the store (V 2026-12-07: 40,044 rows, ~30 GB of
	// JS heap and ~4 min per scan).
	const aliasSessionIds = [
		reservationCleanup?.sessionId,
		recoveryAdmission?.sessionId,
		exactOwnerClaim?.sessionId,
		ownerClaim?.sessionId,
		params.expectedSessionId
	].filter((sessionId) => Boolean(sessionId));
	return await applySessionEntryReplacements({
		requireWriteSuccess: params.requireWriteSuccess,
		...scansAliases ? { aliasCandidates: () => ({
			sessionKeys: [params.target.sessionKey],
			sessionIds: aliasSessionIds
		}) } : { sessionKeys: [params.target.sessionKey] },`, STORE);
}

export function patchMarking(source) {
  assertUnpatched(source, MARKING);
  let out = replaceOnce(source, `	return await applySessionEntryReplacements({
		storePath: params.storePath,
		statuses: params.statuses,`, `	return await applySessionEntryReplacements({
		storePath: params.storePath,
		aliasCandidates: params.aliasCandidates,
		statuses: params.statuses,`, MARKING);
  out = replaceOnce(out, `		const storeResult = await markRecoveryStore({
			storePath,
			plan: (entry, sessionKey) => {
				const matchingActiveRuns =`, `		const storeResult = await markRecoveryStore({
			storePath,
			// recovery-alias-narrow-v1: the plan marks a row only for an active run with its exact key, or an active
			// admission owning its key or entry.sessionId in this scope. Read just those rows; the admissions are read
			// inside the writer lane, synchronously with the plan, so no admission can start in between.
			aliasCandidates: () => {
				const admitted = [...collectActiveSessionWorkAdmissions().get(storePath.trim()) ?? []];
				return {
					sessionKeys: [...activeRuns.map((run) => run.sessionKey), ...admitted],
					sessionIds: admitted
				};
			},
			plan: (entry, sessionKey) => {
				const matchingActiveRuns =`, MARKING);
  return out;
}

export function build(read) {
  const out = {};
  const patchers = { [ACCESSOR]: patchAccessor, [STORE]: patchStore, [MARKING]: patchMarking };
  for (const [name, patch] of Object.entries(patchers)) {
    const before = read(name);
    assert.equal(sha256(before), BEFORE[name], `${name}: not V's bytes`);
    out[name] = patch(before);
  }
  return out;
}
