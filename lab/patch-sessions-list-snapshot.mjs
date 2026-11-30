import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// sessions-list-snapshot-worker: an ordinary sessions.list reads its session stores on a worker thread.
// See lab/sessions-list-snapshot.md.
//
// V, 2026-11-30 16:06:41: a /vcc session's sessions_list tool call ({search:"康浩源", activeMinutes:20000, limit:8};
// the tool sends sessions.list limit 200) took 108,087 ms and held the Gateway main thread (heartbeat overdue
// 78,926 ms): every Feishu chat and session on V stopped. An ordinary sessions.list (list projection, neither
// the Workboard lifecycle listing nor a promoted-column visibility listing) loads every row of the makaron store
// on the main thread (V: 32,706 rows, 3.3 GB of entry JSON through SQLite json_remove, then JSON.parse); the search
// itself is a cheap filter over the loaded entries. VLab at V's size: 7.0 s, 6.4 s of it the store load (warm);
// V's page cache rarely holds that table, so V pays the cold read.
//
// 1. combined-store-gateway: readDurableLifecycleSnapshot keeps the whole merged entry when the request says
//    allFields; readCombinedLifecycleSnapshotInWorker takes opts.allFields (no state database path, so the
//    worker reads no persisted subagent runs and the rows keep reading the in-process registry) and
//    opts.timeoutMs. The worker file is unchanged: it passes workerData through.
// 2. sessions-read: when no lifecycle snapshot was read, an ordinary listing (not lifecycleRows, not
//    visibilityColumns, no excluded keys) awaits readListSnapshotInWorker: one worker at a time per
//    (agentId, configuredAgentsOnly), five-minute timeout, any failure logs one warning and reads on the
//    main thread as before. loadCombinedSessionStoreForGatewayCore takes the snapshot exactly as it takes the
//    sweep's (same durable targets check); incognito stores, the configured-agent filter, selection and rows
//    are unchanged.
// OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0 restores the main-thread read.
// Source: openclaw-versa versa/port-sessions-list-snapshot-worker-20261130 @ 2a8b2869974 (on 1d013cb6c39).

export const MARKER = 'sessions-list-snapshot-worker';
export const ENV = 'OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const COMBINED = 'combined-store-gateway-BwDhjbIt.js';
export const READ = 'sessions-read-C6mAMxyQ.js';
export const BEFORE = {
  [COMBINED]: 'a2c37612e90669ee979eae0b55c0e44d5679a1af6a295cfc566dd2a4f80cfc9e',
  [READ]: '153342c9b727b2f8727a2208f54048b55e81905583f22c6372d86f1af6e0f2e8',
};

function replaceOnce(source, anchor, replacement, file) {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw Error(`${file}: anchor drift (${parts.length - 1}): ${anchor.slice(0, 80)}`);
  return parts[0] + replacement + parts[1];
}

export function patchCombinedStore(source) {
  if (source.includes(MARKER)) throw Error(`${COMBINED}: Already patched`);
  let s = source;
  s = replaceOnce(s, `	const entries = [];
	for (const [key, entry] of Object.entries(combined)) {
		const kept = {};`, `	const entries = [];
	for (const [key, entry] of Object.entries(combined)) {
		// ${MARKER}: an ordinary listing keeps every list-projection field of the merged entry.
		if (params.allFields === true) {
			entries.push([key, entry]);
			continue;
		}
		const kept = {};`, COMBINED);
  s = replaceOnce(s, `	let stateDatabasePath;
	try {
		stateDatabasePath = openOpenClawStateDatabase().path;
	} catch {}`, `	let stateDatabasePath;
	// ${MARKER}: an ordinary listing (allFields) reads no persisted subagent runs; its rows keep reading the
	// in-process registry.
	const timeoutMs = opts.timeoutMs ?? LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS;
	if (opts.allFields !== true) try {
		stateDatabasePath = openOpenClawStateDatabase().path;
	} catch {}`, COMBINED);
  s = replaceOnce(s, `			canonicalValidatedPaths: listCanonicalSessionKeyValidatedPaths(),
			...typeof stateDatabasePath === "string" && stateDatabasePath ? { stateDatabasePath } : {}
		} });`, `			canonicalValidatedPaths: listCanonicalSessionKeyValidatedPaths(),
			...typeof stateDatabasePath === "string" && stateDatabasePath ? { stateDatabasePath } : {},
			...opts.allFields === true ? { allFields: true } : {}
		} });`, COMBINED);
  s = replaceOnce(s, "timer = setTimeout(() => finish(new Error(`lifecycle snapshot worker timed out after ${LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS} ms`)), LIFECYCLE_SNAPSHOT_WORKER_TIMEOUT_MS);",
    "timer = setTimeout(() => finish(new Error(`lifecycle snapshot worker timed out after ${timeoutMs} ms`)), timeoutMs);", COMBINED);
  return s;
}

export function patchSessionsRead(source) {
  if (source.includes(MARKER)) throw Error(`${READ}: Already patched`);
  let s = source;
  s = replaceOnce(s, `const sessionReadHandlers = {
	"sessions.search": async`, `// ${MARKER}: an ordinary sessions.list (list projection; not the Workboard lifecycle listing, not a promoted-column
// visibility listing) decoded every row's entry JSON on the Gateway main thread (V 2026-11-30: one sessions_list
// call with a search, 108 s). Its durable stores are read and merged on the lifecycle snapshot worker with every
// list-projection field; selection and rows run here unchanged. One worker at a time per (agentId,
// configuredAgentsOnly); a cold read on V can exceed the sweep's two minutes, so five. Any failure reads on the
// main thread, as before. OPENCLAW_V_SESSIONS_LIST_SNAPSHOT_WORKER=0 always does.
const LIST_SNAPSHOT_WORKER_TIMEOUT_MS = 3e5;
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
		warn(\`sessions.list snapshot worker failed; reading on the main thread: \${formatErrorMessage(error)}\`);
		return;
	} finally {
		if (listSnapshotQueues.get(queueKey) === read) listSnapshotQueues.delete(queueKey);
	}
}
const sessionReadHandlers = {
	"sessions.search": async`, READ);
  s = replaceOnce(s, `				context.logGateway?.warn?.(\`sessions.list lifecycle snapshot worker failed; reading on the main thread: \${formatErrorMessage(error)}\`);
			}
			if (!loaded) loaded = {`, `				context.logGateway?.warn?.(\`sessions.list lifecycle snapshot worker failed; reading on the main thread: \${formatErrorMessage(error)}\`);
			}
			// ${MARKER}: an ordinary listing reads its durable stores (every list-projection field) on a worker too.
			if (!loaded && !durableSnapshot && !lifecycleRows && !visibilityColumns && !options.excludedKeys?.size) durableSnapshot = await readListSnapshotInWorker(cfg, {
				agentId: p.agentId,
				configuredAgentsOnly
			}, (message) => context.logGateway?.warn?.(message));
			if (!loaded) loaded = {`, READ);
  return s;
}

export function build(read) {
  const before = { [COMBINED]: read(COMBINED), [READ]: read(READ) };
  for (const [name, bytes] of Object.entries(before)) assert.equal(sha256(bytes), BEFORE[name], `${name} is not V's bytes`);
  return { [COMBINED]: patchCombinedStore(before[COMBINED]), [READ]: patchSessionsRead(before[READ]) };
}
