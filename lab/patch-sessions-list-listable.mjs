import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// sessions-list-listable-v1: an ordinary sessions.list reads only the session rows it can use, concurrent and retried
// listings share one store read, and a listing nobody waits for any more stops before its main-thread work.
// See lab/sessions-list-listable.md.
//
// V, 2026-12-06 22:03:42-22:05:58 CST: four sessions_list tool calls (limit 3, 6, 15, 15; vlab-worker agent turns) each
// sent sessions.list (limit 200, archived false, no agentId). An ordinary listing reads its durable stores on the
// one-shot snapshot worker (#714): every row of every agent store with every list-projection field, makaron's 39,663
// rows of which 28,754 are archived and dropped by the selection anyway. The reads ran one after another per target set;
// the four responses took 72.6, 84.7, 103.6 and 55.3 s. Each caller (a one-shot ws client, 10 s timeout) had given up
// after 10 s ("sessions_list failed: gateway timeout after 10000ms") and the agent retried, so the Gateway kept reading
// for callers that were gone. sar 22:00-22:10: 88 MB/s read from vda (35 MB/s the ten minutes before), kswapd scanning
// 22.8k pages/s. The Gateway log is silent 22:04:34.7-22:04:49.6 (liveness overdue 4.8 s at 22:04:51.9, Feishu ingress
// "event loop stalled 18s") just before the first response was sent at 22:04:54.8.
//
// 1. v-session-entries-matching: match.listable = match.unarchived (every key outside the partial archived index, plus
//    rows not validated yet) plus every row whose spawned_by or parent_session_key column is set. A validated row's
//    parent_session_key is entry.parentSessionKey ?? entry.spawnedBy and its spawned_by is entry.spawnedBy (the canonical
//    key check refuses any row where they differ), so an archived row left out has neither: it is dropped by the
//    selection and can never be a stored child of a selected row (buildStoreChildSessionCandidateIndex reads only those
//    two fields). All candidate keys come from indexes (covering searches on the two lineage indexes); no row is read
//    before the candidate rows themselves.
// 2. combined-store-gateway: readDurableLifecycleSnapshot reads with match.listable when asked (listableOnly);
//    readCombinedLifecycleSnapshotInWorker passes opts.listableOnly to the worker.
// 3. sessions-read
//    - readListSnapshotInWorker: a listing without `archived` (or archived false) reads listableOnly. Requests that
//      arrive while a read runs join one batch that starts when that read ends, so every request still gets a read that
//      started after it arrived, and N concurrent or retried listings cost at most two reads instead of N.
//    - sessions.list takes the request signal. A batch whose callers have all gone (every waiting request aborted)
//      does not start its read; a listing whose callers have all gone after its read skips the main-thread merge and
//      rows. Callers sharing one in-flight listing (respondWithCachedSessionList) count together: the listing stops
//      only when none of them waits any more. It answers UNAVAILABLE and logs one warn line.
// 4. message-handler: sessions.list joins sessions.companion.ask (and the CLI's node.invoke) in cancelling on
//    disconnect, so a ws caller that closed its connection aborts its request's signal. A response to a closed socket
//    reaches nobody; a reconnecting client sends a new request.
// 5. openclaw-tools: the sessions_list tool's sessions.list pages wait up to 60 s instead of the one-shot client's 10 s
//    default, so a slow store read returns to the agent instead of failing the tool call and inviting a retry.
// Switch: OPENCLAW_V_SESSIONS_LIST_LISTABLE=0 restores all five (every row, one read per request, no cancellation,
// the 10 s page timeout). OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0 still reads on the main thread on purpose.

export const MARKER = 'sessions-list-listable-v1';
export const ENV = 'OPENCLAW_V_SESSIONS_LIST_LISTABLE';
export const PAGE_TIMEOUT_MS = 60_000;
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const COMBINED = 'combined-store-gateway-BwDhjbIt.js';
export const READ = 'sessions-read-C6mAMxyQ.js';
export const MATCHING = 'v-session-entries-matching.mjs';
export const HANDLER = 'message-handler-D549zpG2.js';
export const TOOLS = 'openclaw-tools-BODVdJQD.js';
export const BEFORE = {
  [COMBINED]: '06cedb0d7252769fe900ec79f9fd99cfd0ed8187c7d663ea75d7f5228f4b4446',
  [READ]: '496c3f4c64f00333309b13972022c31ee58fc381ea71fa43daa223de7136ef74',
  [MATCHING]: '6deffe6234e9356db4510281c4b8291b932c22e53b86183eccb291d185ac3813',
  [HANDLER]: '27239f8d02de3b47bc3a7fb20a87ef46931f3c23ca08864f72242df8438280d4',
  [TOOLS]: '693e19be271d3993b541599296cbc24f57250c0c2ed487c1228cdabc52341e08',
};
// Where the repository keeps V's live bytes of each file (V 2026-12-07: all five equal BEFORE).
export const V_BYTES_DIR = {
  [COMBINED]: 'lab/release-files/workboard-sweep-worker-timeout',
  [READ]: 'lab/release-files/workboard-sweep-worker-timeout',
  [MATCHING]: 'lab/release-files/workboard-sweep-worker-timeout',
  [HANDLER]: 'lab/release-files/sessions-list-listable-base',
  [TOOLS]: 'lab/release-files/sessions-search-stall',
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

export function patchMatching(source) {
  assertUnpatched(source, MATCHING);
  let out = replaceOnce(source, `// workboard-sweep-unarchived: match.unarchived adds every row whose archived_at column is NULL and every row not validated`,
    `// sessions-list-listable-v1: match.listable is match.unarchived plus every row whose spawned_by or parent_session_key column is
// set (covering searches on idx_agent_session_nodes_spawned_by / _parent_session_key). A validated row's parent_session_key is
// entry.parentSessionKey ?? entry.spawnedBy and its spawned_by is entry.spawnedBy (the canonical key check refuses rows where they
// differ), so every archived row it leaves out has neither: a listing without \`archived\` drops it, and it cannot be a stored
// child of a selected row (buildStoreChildSessionCandidateIndex reads only spawnedBy and parentSessionKey).
//
// workboard-sweep-unarchived: match.unarchived adds every row whose archived_at column is NULL and every row not validated`, MATCHING);
  out = replaceOnce(out, `			if (match.unarchived === true) {`, `			if (match.unarchived === true || match.listable === true) {`, MATCHING);
  out = replaceOnce(out, `			if (typeof match.keyFilter === "function") for (const row of executeSqliteQuerySync(database.db, db.selectFrom("session_nodes").select("session_key")).rows) {`,
    `			// sessions-list-listable-v1: the rows a selected row's stored children can come from.
			if (match.listable === true) {
				collect(db.selectFrom("session_nodes").select("session_key").where("spawned_by", "is not", null));
				collect(db.selectFrom("session_nodes").select("session_key").where("parent_session_key", "is not", null));
			}
			if (typeof match.keyFilter === "function") for (const row of executeSqliteQuerySync(database.db, db.selectFrom("session_nodes").select("session_key")).rows) {`, MATCHING);
  return out;
}

export function patchCombinedStore(source) {
  assertUnpatched(source, COMBINED);
  let out = replaceOnce(source, `		...params.unarchivedOnly === true ? { match: { unarchived: true } } : {}`,
    `		...params.unarchivedOnly === true ? { match: { unarchived: true } } : params.listableOnly === true ? { match: { listable: true } } : {}`, COMBINED);
  out = replaceOnce(out, `			...opts.unarchivedOnly === true ? { unarchivedOnly: true } : {}`,
    `			...opts.unarchivedOnly === true ? { unarchivedOnly: true } : {},
			// sessions-list-listable-v1: an ordinary listing without \`archived\` reads only the rows it can use.
			...opts.listableOnly === true ? { listableOnly: true } : {}`, COMBINED);
  return out;
}

const OLD_LIST_SNAPSHOT = `const LIST_SNAPSHOT_WORKER_TIMEOUT_MS = 3e5;
const listSnapshotQueues = /* @__PURE__ */ new Map();
async function readListSnapshotInWorker(cfg, request, warn) {
	if (process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER === "0") return;
	const opts = {
		agentId: request.agentId,
		configuredAgentsOnly: request.configuredAgentsOnly === true
	};
	const queueKey = JSON.stringify([opts.agentId ?? null, opts.configuredAgentsOnly]);
	const previous = listSnapshotQueues.get(queueKey) ?? Promise.resolve();
	const read = previous.catch(() => void 0).then(() => measureDiagnosticsTimelineSpan("gateway.sessions.list.list_snapshot", () => readCombinedLifecycleSnapshotInWorker(cfg, {
		...opts,
		allFields: true,
		timeoutMs: LIST_SNAPSHOT_WORKER_TIMEOUT_MS
	}), {
		config: cfg,
		phase: "sessions.list"
	}));
	listSnapshotQueues.set(queueKey, read);
	try {
		return await read;
	} catch (error) {
		// workboard-sweep-worker-timeout: a failed worker fails the listing; the main-thread read is what the worker keeps off the Gateway.
		warn(\`sessions.list snapshot worker failed; not reading on the main thread: \${formatErrorMessage(error)}\`);
		throw error;
	} finally {
		if (listSnapshotQueues.get(queueKey) === read) listSnapshotQueues.delete(queueKey);
	}
}`;

const NEW_LIST_SNAPSHOT = `const LIST_SNAPSHOT_WORKER_TIMEOUT_MS = 3e5;
// sessions-list-listable-v1: V 2026-12-06 22:03:42-22:05:58 CST four sessions_list tool calls (limit 3-15) each waited for
// a whole-store snapshot (39,663 makaron rows, 28,754 archived), the reads queued one after another: 72.6, 84.7, 103.6
// and 55.3 s, every caller gone after its 10 s timeout. A listing without \`archived\` now reads only the rows it can use
// (match.listable); requests that arrive while a read runs share the next read, which starts after all of them arrived;
// a batch whose callers have all gone does not start. OPENCLAW_V_SESSIONS_LIST_LISTABLE=0: every row, one read per request.
const listSnapshotQueues = /* @__PURE__ */ new Map();
class SessionsListAbandonedError extends Error {
	constructor() {
		super("sessions.list abandoned: every caller went away before the listing finished");
		this.name = "SessionsListAbandonedError";
	}
}
function sessionsListListableEnabled() {
	return process.env.OPENCLAW_V_SESSIONS_LIST_LISTABLE !== "0";
}
async function readListSnapshotInWorker(cfg, request, warn, abandoned = () => false) {
	if (process.env.OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER === "0") return;
	const opts = {
		agentId: request.agentId,
		configuredAgentsOnly: request.configuredAgentsOnly === true
	};
	const shared = sessionsListListableEnabled();
	const listableOnly = shared && (request.archived === void 0 || request.archived === false);
	const queueKey = JSON.stringify([opts.agentId ?? null, opts.configuredAgentsOnly, listableOnly]);
	let queue = listSnapshotQueues.get(queueKey);
	if (!queue) {
		queue = { tail: void 0, next: void 0 };
		listSnapshotQueues.set(queueKey, queue);
	}
	let batch = shared ? queue.next : void 0;
	if (batch) batch.waiters.add(abandoned);
	else {
		const created = { waiters: new Set([abandoned]) };
		const previous = queue.tail ?? Promise.resolve();
		created.read = previous.catch(() => void 0).then(() => {
			if (queue.next === created) queue.next = void 0;
			if (shared && [...created.waiters].every((gone) => gone())) throw new SessionsListAbandonedError();
			return measureDiagnosticsTimelineSpan("gateway.sessions.list.list_snapshot", () => readCombinedLifecycleSnapshotInWorker(cfg, {
				...opts,
				allFields: true,
				...listableOnly ? { listableOnly: true } : {},
				timeoutMs: LIST_SNAPSHOT_WORKER_TIMEOUT_MS
			}), {
				config: cfg,
				phase: "sessions.list"
			});
		});
		if (shared) queue.next = created;
		queue.tail = created.read;
		batch = created;
	}
	try {
		return await batch.read;
	} catch (error) {
		if (error instanceof SessionsListAbandonedError) throw error;
		// workboard-sweep-worker-timeout: a failed worker fails the listing; the main-thread read is what the worker keeps off the Gateway.
		warn(\`sessions.list snapshot worker failed; not reading on the main thread: \${formatErrorMessage(error)}\`);
		throw error;
	} finally {
		if (queue.tail === batch.read && queue.next === void 0 && listSnapshotQueues.get(queueKey) === queue) listSnapshotQueues.delete(queueKey);
	}
}`;

export function patchSessionsRead(source) {
  assertUnpatched(source, READ);
  let out = replaceOnce(source, OLD_LIST_SNAPSHOT, NEW_LIST_SNAPSHOT, READ);
  // respondWithCachedSessionList: callers sharing one in-flight listing count together.
  out = replaceOnce(out, `	const pending = state.inFlight.get(workKey);
	if (pending && matchesSessionListFence(pending, fence)) {
		params.respond(true, await pending.promise, void 0);
		return;
	}
	const promise = Promise.resolve().then(params.run).then((result) => {`,
  `	// sessions-list-listable-v1: a caller is gone once its request signal aborted (the ws connection closed); a listing stops
	// before its main-thread work only when every caller sharing it is gone.
	const gone = sessionsListListableEnabled() ? () => params.signal?.aborted === true : () => false;
	const respondShared = async (promise) => {
		try {
			params.respond(true, await promise, void 0);
		} catch (error) {
			if (!(error instanceof SessionsListAbandonedError)) throw error;
			params.context.logGateway?.warn?.(error.message);
			params.respond(false, void 0, errorShape(ErrorCodes.UNAVAILABLE, error.message));
		}
	};
	const pending = state.inFlight.get(workKey);
	if (pending && matchesSessionListFence(pending, fence)) {
		pending.waiters.add(gone);
		await respondShared(pending.promise);
		return;
	}
	const waiters = new Set([gone]);
	const abandoned = () => [...waiters].every((isGone) => isGone());
	const promise = Promise.resolve().then(() => params.run(abandoned)).then((result) => {`, READ);
  out = replaceOnce(out, `	const operation = {
		...fence,
		promise
	};
	state.inFlight.set(workKey, operation);
	try {
		params.respond(true, await promise, void 0);
	} finally {`, `	const operation = {
		...fence,
		promise,
		waiters
	};
	state.inFlight.set(workKey, operation);
	try {
		await respondShared(promise);
	} finally {`, READ);
  out = replaceOnce(out, `	"sessions.list": async ({ params, respond, client, context }) => {`,
    `	"sessions.list": async ({ params, respond, client, context, signal }) => {`, READ);
  out = replaceOnce(out, `		const run = () => measureDiagnosticsTimelineSpan("gateway.sessions.list", async function listVisibleSessions(options = {}) {`,
    `		const run = (abandoned = () => false) => measureDiagnosticsTimelineSpan("gateway.sessions.list", async function listVisibleSessions(options = {}) {`, READ);
  out = replaceOnce(out, `			if (!loaded && !durableSnapshot && !lifecycleRows && !visibilityColumns && !options.excludedKeys?.size) durableSnapshot = await readListSnapshotInWorker(cfg, {
				agentId: p.agentId,
				configuredAgentsOnly
			}, (message) => context.logGateway?.warn?.(message));`,
  `			if (!loaded && !durableSnapshot && !lifecycleRows && !visibilityColumns && !options.excludedKeys?.size) {
				durableSnapshot = await readListSnapshotInWorker(cfg, {
					agentId: p.agentId,
					configuredAgentsOnly,
					archived: p.archived
				}, (message) => context.logGateway?.warn?.(message), abandoned);
				// sessions-list-listable-v1: nobody waits for this listing any more; skip the main-thread merge and rows.
				if (abandoned()) throw new SessionsListAbandonedError();
			}`, READ);
  out = replaceOnce(out, `			request: p,
			respond,
			run
		});`, `			request: p,
			respond,
			run,
			signal
		});`, READ);
  return out;
}

export function patchMessageHandler(source) {
  assertUnpatched(source, HANDLER);
  return replaceOnce(source, `			const requestController = req.method === "sessions.companion.ask" || req.method === "node.invoke"`,
    `			// sessions-list-listable-v1: a listing for a closed connection reaches nobody; its signal lets sessions.list stop.
			const requestController = req.method === "sessions.companion.ask" || req.method === "sessions.list" && process.env.OPENCLAW_V_SESSIONS_LIST_LISTABLE !== "0" || req.method === "node.invoke"`, HANDLER);
}

export function patchTools(source) {
  assertUnpatched(source, TOOLS);
  let out = replaceOnce(source, `const SESSIONS_LIST_TRANSCRIPT_FIELD_ROWS = 100;`, `const SESSIONS_LIST_TRANSCRIPT_FIELD_ROWS = 100;
// sessions-list-listable-v1: a sessions.list page reads the session stores on the Gateway's snapshot worker, which can take
// longer than the one-shot client's 10 s default on a loaded host; failing the tool then only invites a retry that reads again.
const SESSIONS_LIST_PAGE_TIMEOUT_MS = ${PAGE_TIMEOUT_MS};`, TOOLS);
  out = replaceOnce(out, `			for (let pageIndex = 0; sessions.length < outputLimit; pageIndex += 1) {
				const page = await gatewayCall({
					method: "sessions.list",
					params: {`, `			for (let pageIndex = 0; sessions.length < outputLimit; pageIndex += 1) {
				const page = await gatewayCall({
					method: "sessions.list",
					...process.env.OPENCLAW_V_SESSIONS_LIST_LISTABLE !== "0" ? { timeoutMs: SESSIONS_LIST_PAGE_TIMEOUT_MS } : {},
					params: {`, TOOLS);
  return out;
}

export function build(read) {
  const out = {};
  const patchers = {
    [MATCHING]: patchMatching,
    [COMBINED]: patchCombinedStore,
    [READ]: patchSessionsRead,
    [HANDLER]: patchMessageHandler,
    [TOOLS]: patchTools,
  };
  for (const [name, patch] of Object.entries(patchers)) {
    const before = read(name);
    assert.equal(sha256(before), BEFORE[name], `${name}: not V's bytes`);
    out[name] = patch(before);
  }
  return out;
}
