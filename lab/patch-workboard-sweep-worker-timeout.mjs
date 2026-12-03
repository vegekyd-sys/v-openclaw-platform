import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// workboard-sweep-worker-timeout: a failed session-store snapshot worker no longer reads the stores on the Gateway
// main thread, and the Workboard full sweep reads only the rows it can select. See lab/workboard-sweep-worker-timeout.md.
//
// V, 2026-12-03 14:37:3x-14:40:54 CST: the Workboard lifecycle sweep's ten-minute full listing (sessions.list
// lifecycleOnly, no activeMinutes, an in-process call with no ws log line) started its snapshot worker. The host was
// saturated (sar 14:30-14:40: 7 % idle of 16 cores, 17 % iowait, kswapd reclaiming the page cache), the worker had not
// finished reading makaron's 36,690 rows of entry JSON after 120 s, and at 14:39:59.701 the timeout fell back to the
// same read on the main thread ("sessions.list lifecycle snapshot worker failed; reading on the main thread:
// lifecycle snapshot worker timed out after 120000 ms"). The Gateway was silent until 14:40:54.191 (liveness overdue
// 76,004 ms, host timing gap ~76 s): the fallback read held the main thread 55 s.
//
// 1. combined-store-gateway
//    - readDurableLifecycleSnapshot: request.unarchivedOnly reads the durable stores through
//      listSessionEntriesMatchingReadOnly's match.unarchived (below) instead of every row.
//    - readCombinedLifecycleSnapshotInWorker passes opts.unarchivedOnly to the worker (the worker file passes
//      workerData through unchanged); LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS 120 s -> 300 s (the wait costs the Gateway
//      nothing; an ordinary listing already gets 300 s).
//    - loadCombinedSessionStoreForGatewayCore: a snapshot read for other durable targets throws instead of silently
//      reading every store on the main thread.
// 2. sessions-read
//    - the sweep's worker failure (timeout, crash, read error) logs "...; not reading on the main thread: ..." and
//      fails the listing. The Workboard sweep logs "workboard lifecycle sync failed" and, since lastFullSweepAt did
//      not advance, runs the full sweep again a minute later.
//    - readListSnapshotInWorker (ordinary listings) likewise rethrows instead of returning undefined.
//    - a full lifecycle listing (lifecycleRows, no activeMinutes) without `archived` reads only unarchived rows, on
//      the worker and on the main-thread path (OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0) alike.
// 3. v-session-entries-matching: match.unarchived adds every key not in the partial archived index
//    (idx_agent_session_nodes_archived_at: archived_at, session_key WHERE archived_at IS NOT NULL; the other keys come
//    from the primary-key index, so no row is read) plus every row not validated yet (entry_valid = 0). A validated
//    row's archived_at is finiteSqliteNumber(entry.archivedAt), written by bindSessionNode in the same statement as its
//    entry_json; triggers clear entry_valid on any raw write of entry_json, current_session_id or updated_at. Every row
//    left out therefore has entry.archivedAt set, and filterSessionEntries drops it before anything else reads it.
//    Without the index the candidates come from WHERE archived_at IS NULL (same rows, slower).
// Switches: OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED=0 reads every row; OPENCLAW_V_WORKBOARD_FULL_SWEEP_WORKER=0 and
// OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0 still read on the main thread on purpose.
// Source: openclaw-versa versa/port-workboard-sweep-worker-timeout-20261203 @ 6dd5959fbc2 (on 2a8b2869974).

export const MARKER = 'workboard-sweep-worker-timeout';
export const UNARCHIVED_MARKER = 'workboard-sweep-unarchived';
export const ENV = 'OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const COMBINED = 'combined-store-gateway-BwDhjbIt.js';
export const READ = 'sessions-read-C6mAMxyQ.js';
export const MATCHING = 'v-session-entries-matching.mjs';
export const BEFORE = {
  [COMBINED]: 'f229061cc8867982dc0ae9b24847b9bf85780ae7857107ce2e29fe8ceeacce36',
  [READ]: '25d353a318419bc69d3b81a8065c0070c6cf7063a7a1d6faef00461d7cf0174d',
  [MATCHING]: '3e5671e2cec4eb82fe670fc4bc5f3fab82006ecc3e3ee182e7bbc7e146999a88',
};
// Where the repository keeps V's live bytes of each file.
export const V_BYTES_DIR = {
  [COMBINED]: 'lab/release-files/sessions-list-snapshot',
  [READ]: 'lab/release-files/sessions-list-snapshot',
  [MATCHING]: 'lab/release-files/workboard-sweep-bounded',
};

function replaceOnce(source, anchor, replacement, file) {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw Error(`${file}: anchor drift (${parts.length - 1}): ${anchor.slice(0, 80)}`);
  return parts[0] + replacement + parts[1];
}

export function patchCombinedStore(source) {
  if (source.includes(MARKER)) throw Error(`${COMBINED}: Already patched`);
  let s = source;
  s = replaceOnce(s, `		requestedAgentId: params.requestedAgentId,
		projection: "list"
	});
	const entries = [];`, `		requestedAgentId: params.requestedAgentId,
		projection: "list",
		// ${UNARCHIVED_MARKER}: only the rows a listing without \`archived\` can select.
		...params.unarchivedOnly === true ? { match: { unarchived: true } } : {}
	});
	const entries = [];`, COMBINED);
  s = replaceOnce(s, `const LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 12e4;`, `// ${MARKER}: V 2026-12-03 14:37-14:40 CST (16 cores 93 % busy, 17 % iowait, page cache under reclaim) the full
// sweep's worker had not finished its read after two minutes. The wait costs the Gateway nothing (the worker reads,
// the main thread serves), so the sweep gets the five minutes an ordinary listing gets.
const LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS = 3e5;`, COMBINED);
  s = replaceOnce(s, `			...opts.allFields === true ? { allFields: true } : {}
		} });`, `			...opts.allFields === true ? { allFields: true } : {},
			...opts.unarchivedOnly === true ? { unarchivedOnly: true } : {}
		} });`, COMBINED);
  s = replaceOnce(s, `	const durableSnapshot = opts.durableSnapshot && isDurableLifecycleSnapshotFor(opts.durableSnapshot, durableTargets, requestedAgentId) ? opts.durableSnapshot : void 0;
`, `	const durableSnapshot = opts.durableSnapshot;
	// ${MARKER}: a snapshot read for other stores (the agent database registry changed while the worker read) fails
	// the listing instead of reading every store here on the main thread.
	if (durableSnapshot && !isDurableLifecycleSnapshotFor(durableSnapshot, durableTargets, requestedAgentId)) throw new Error("session store snapshot was read for other session stores; not reading them on the main thread");
`, COMBINED);
  return s;
}

export function patchSessionsRead(source) {
  if (source.includes(MARKER)) throw Error(`${READ}: Already patched`);
  let s = source;
  s = replaceOnce(s, `// configuredAgentsOnly); a cold read on V can exceed the sweep's two minutes, so five. Any failure reads on the
// main thread, as before. OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0 always does.`, `// configuredAgentsOnly); a cold read on V can exceed the sweep's two minutes, so five. ${MARKER}: a failure fails
// the listing. OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0 always reads on the main thread.`, READ);
  s = replaceOnce(s, `	try {
		return await read;
	} catch (error) {
		warn(\`sessions.list snapshot worker failed; reading on the main thread: \${formatErrorMessage(error)}\`);
		return;
	} finally {`, `	try {
		return await read;
	} catch (error) {
		// ${MARKER}: a failed worker fails the listing; the main-thread read is what the worker keeps off the Gateway.
		warn(\`sessions.list snapshot worker failed; not reading on the main thread: \${formatErrorMessage(error)}\`);
		throw error;
	} finally {`, READ);
  s = replaceOnce(s, `			const lifecycleUpdatedSince = lifecycleRows && typeof p.activeMinutes === "number" && Number.isFinite(p.activeMinutes) ? Date.now() - (Math.max(1, Math.floor(p.activeMinutes)) + 1) * 6e4 : void 0;
`, `			const lifecycleUpdatedSince = lifecycleRows && typeof p.activeMinutes === "number" && Number.isFinite(p.activeMinutes) ? Date.now() - (Math.max(1, Math.floor(p.activeMinutes)) + 1) * 6e4 : void 0;
			// ${UNARCHIVED_MARKER}: a full lifecycle listing without \`archived\` drops every archived entry, and its rows read
			// nothing of the entries it drops (V 2026-12-03: 27,106 of 36,690 makaron rows archived), so its durable stores
			// read only unarchived rows and rows not validated yet. OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED=0 reads every row.
			const lifecycleUnarchivedOnly = lifecycleRows && lifecycleUpdatedSince === void 0 && (p.archived === void 0 || p.archived === false) && process.env.OPENCLAW_V_WORKBOARD_SWEEP_UNARCHIVED !== "0";
`, READ);
  s = replaceOnce(s, `				durableSnapshot = await measureDiagnosticsTimelineSpan("gateway.sessions.list.lifecycle_snapshot", () => readCombinedLifecycleSnapshotInWorker(cfg, {
					agentId: p.agentId,
					configuredAgentsOnly
				}), {`, `				durableSnapshot = await measureDiagnosticsTimelineSpan("gateway.sessions.list.lifecycle_snapshot", () => readCombinedLifecycleSnapshotInWorker(cfg, {
					agentId: p.agentId,
					configuredAgentsOnly,
					...lifecycleUnarchivedOnly ? { unarchivedOnly: true } : {}
				}), {`, READ);
  s = replaceOnce(s, `			} catch (error) {
				context.logGateway?.warn?.(\`sessions.list lifecycle snapshot worker failed; reading on the main thread: \${formatErrorMessage(error)}\`);
			}`, `			} catch (error) {
				// ${MARKER}: V 2026-12-03 14:39:59 CST the worker timed out under load and this fallback read every store
				// on the main thread for 55 s (liveness overdue 76 s). A failed worker now fails the listing; the Workboard
				// sweep logs it and runs the full sweep again a minute later.
				context.logGateway?.warn?.(\`sessions.list lifecycle snapshot worker failed; not reading on the main thread: \${formatErrorMessage(error)}\`);
				throw error;
			}`, READ);
  s = replaceOnce(s, `					...lifecycleUpdatedSince !== void 0 ? { match: { updatedSince: lifecycleUpdatedSince } } : {},`,
    `					...lifecycleUpdatedSince !== void 0 ? { match: { updatedSince: lifecycleUpdatedSince } } : lifecycleUnarchivedOnly ? { match: { unarchived: true } } : {},`, READ);
  return s;
}

export function patchMatching(source) {
  if (source.includes(UNARCHIVED_MARKER)) throw Error(`${MATCHING}: Already patched`);
  let s = source;
  s = replaceOnce(s, `// (entry_valid = 0; -1 rows do not parse and are never listed), for sessions.list activeMinutes.
`, `// (entry_valid = 0; -1 rows do not parse and are never listed), for sessions.list activeMinutes.
//
// ${UNARCHIVED_MARKER}: match.unarchived adds every row whose archived_at column is NULL and every row not validated
// yet, for a full lifecycle listing without \`archived\`. A validated row's archived_at is
// finiteSqliteNumber(entry.archivedAt), written by bindSessionNode in the same statement as its entry_json (triggers
// clear entry_valid on raw writes of entry_json, current_session_id or updated_at), so every row it leaves out has
// entry.archivedAt set. The keys come from the partial archived index and the primary-key index: no row is read.
`, MATCHING);
  s = replaceOnce(s, `const CHUNK = 400;
`, `const CHUNK = 400;
// ${UNARCHIVED_MARKER}: archived_at, session_key WHERE archived_at IS NOT NULL.
const ARCHIVED_AT_INDEX = "idx_agent_session_nodes_archived_at";
`, MATCHING);
  s = replaceOnce(s, `			if (typeof match.keyFilter === "function") for (const row`, `			if (match.unarchived === true) {
				if (database.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session_nodes' AND name = ?").get(ARCHIVED_AT_INDEX) !== void 0) {
					const archived = new Set(database.db.prepare(\`SELECT session_key FROM session_nodes INDEXED BY \${ARCHIVED_AT_INDEX} WHERE archived_at IS NOT NULL\`).all().map((row) => row.session_key));
					for (const row of executeSqliteQuerySync(database.db, db.selectFrom("session_nodes").select("session_key")).rows) if (!archived.has(row.session_key)) candidates.add(row.session_key);
				} else collect(db.selectFrom("session_nodes").select("session_key").where("archived_at", "is", null));
				collect(db.selectFrom("session_nodes").select("session_key").where("entry_valid", "=", 0));
			}
			if (typeof match.keyFilter === "function") for (const row`, MATCHING);
  return s;
}

export function build(read) {
  const before = { [COMBINED]: read(COMBINED), [READ]: read(READ), [MATCHING]: read(MATCHING) };
  for (const [name, bytes] of Object.entries(before)) assert.equal(sha256(bytes), BEFORE[name], `${name} is not V's bytes`);
  return {
    [COMBINED]: patchCombinedStore(before[COMBINED]),
    [READ]: patchSessionsRead(before[READ]),
    [MATCHING]: patchMatching(before[MATCHING]),
  };
}
