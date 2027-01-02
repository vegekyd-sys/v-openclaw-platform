import { O as parseAgentSessionKey } from "./session-key-CRjxKW0X.js";
import { i as resolveGlobalSingleton, r as resolveGlobalSet } from "./global-singleton-Dc_stLtU.js";
import { l as normalizeOptionalString } from "./string-coerce-CIXf7egm.js";
import { y as uniqueStrings } from "./string-normalization-DiSb4JeN.js";
import { a as getChildLogger } from "./logger-Dj_CBJHF.js";
import { t as createSubsystemLogger } from "./subsystem-bfHYmnCE.js";
import { o as tryAcquireExclusiveSqliteCoordinator, p as runWithSqliteBusyTimeout } from "./node-sqlite-CL-d6drd.js";
import { withAgentDatabaseProcessLeaseSync } from "./agent-db-process-coordinator.mjs";
import { a as iterateSqliteQuerySync, n as executeSqliteQuerySync } from "./kysely-sync-DKYGT267.js";
import { n as registerListener, t as notifyListeners } from "./listeners-BogSNJ-R.js";
import { r as resolveOpenClawAgentSqlitePath, t as isIncognitoOpenClawAgentSqlitePath } from "./openclaw-agent-db.paths-DYna80bS.js";
import { g as openOpenClawAgentDatabase, y as runOpenClawAgentWriteTransaction } from "./openclaw-agent-db-CUTe8BX6.js";
import { n as withOpenClawAgentDatabaseReadOnly } from "./openclaw-agent-db-readonly-wb-jdztx.js";
import { I as runSqliteSessionDeletionTransaction, L as withSqliteSessionDeletions, f as readSessionEntryCount, h as readSessionEntryStore, x as collectSessionStateIdsForEntry, y as writeSessionEntry } from "./session-accessor.sqlite-entry-store-VfW3gyuj.js";
import { u as runQueuedStoreWrite } from "./store-writer-state-_Y6b9Vjm.js";
import { a as normalizeStoreSessionKey } from "./store-entry-CMuTqREZ.js";
import { c as resolveSqliteScope, i as getSessionKysely, m as toDatabaseOptions, p as runExclusiveSqliteSessionWrite, t as cloneSessionEntry, u as resolveSqliteTranscriptArchiveDirectory } from "./session-accessor.sqlite-scope-BwPKGcgm.js";
import { A as sessionEntryMetadataJson, E as parseSessionEntryJson } from "./session-accessor.sqlite-transcript-state-Cz9g7S9v.js";
import { h as runExclusiveSessionLifecycleMutation, i as collectActiveSessionWorkAdmissions } from "./session-lifecycle-admission-siUq03Jk.js";
import { r as materializeSessionStateDeletePlans } from "./session-accessor.sqlite-archive-CuBPV-IT.js";
import { a as partitionUnchangedPlannedLifecycleArtifactEntries, c as planSessionStateDeleteIfUnreferenced, f as readSessionGenerationIdsForKeys, g as emitArchivedTranscriptUpdates, h as publishSessionStateArchives, i as deletePlannedLifecycleArtifactEntries, n as collectProjectedReferencedSessionIds, r as deleteMaterializedSessionStatePlans, u as readReferencedSessionIds } from "./session-accessor.sqlite-lifecycle-state-CrB_K2kA.js";
import { S as shouldRunSessionEntryMaintenance, _ as pruneStaleModelRunEntries, b as shouldPreserveMaintenanceEntry, d as archiveStaleDashboardEntries, f as capEntryCount, g as pruneStaleEntries, h as normalizeResolvedMaintenanceConfigInput, i as pruneSessionTranscriptArchivesToHighWater, l as collectSessionMaintenancePreserveKeysForStore, m as isRecentSessionMaintenanceEntry, n as hasRetainedSessionTranscriptArchives, r as measureSessionPhysicalDiskUsage, remeasureSessionPhysicalDiskUsageAfterRemoval, s as resolveMaintenanceConfig, x as shouldRunModelRunPrune } from "./disk-budget-BzLS0kmH.js";
import fs from "node:fs";
import path from "node:path";
import { sql } from "kysely";
//#region src/sessions/session-lifecycle-events.ts
/** Session lifecycle event broadcast to observers when a session is created or linked. */
const SESSION_LIFECYCLE_LISTENERS = resolveGlobalSet(Symbol.for("openclaw.sessionLifecycleEventListeners"), "close-and-restart");
const SESSION_IDENTITY_MUTATION_LISTENERS = resolveGlobalSet(Symbol.for("openclaw.sessionIdentityMutationListeners"), "close-and-restart");
const SESSION_IDENTITY_MUTATION_STATE = resolveGlobalSingleton(Symbol.for("openclaw.sessionIdentityMutationState"), () => ({ version: 0 }));
const SESSION_LIFECYCLE_STATE = resolveGlobalSingleton(Symbol.for("openclaw.sessionLifecycleState"), () => ({ version: 0 }));
function readSessionLifecycleVersion() {
	return SESSION_LIFECYCLE_STATE.version;
}
/** Registers a session lifecycle listener. */
function onSessionLifecycleEvent(listener) {
	return registerListener(SESSION_LIFECYCLE_LISTENERS, listener);
}
/** Emits a best-effort session lifecycle event to all listeners. */
function emitSessionLifecycleEvent(event) {
	SESSION_LIFECYCLE_STATE.version += 1;
	notifyListeners(SESSION_LIFECYCLE_LISTENERS, event);
}
function onSessionIdentityMutation(listener) {
	return registerListener(SESSION_IDENTITY_MUTATION_LISTENERS, listener);
}
/** Monotonic fence for projections that consume session identities across owner boundaries. */
function readSessionIdentityMutationVersion() {
	return SESSION_IDENTITY_MUTATION_STATE.version;
}
function emitSessionIdentityMutation(mutation) {
	SESSION_IDENTITY_MUTATION_STATE.version += 1;
	notifyListeners(SESSION_IDENTITY_MUTATION_LISTENERS, mutation);
}
//#endregion
//#region src/config/sessions/session-accessor.sqlite-identity.ts
function toSessionIdentityTarget(entry, sessionKeys) {
	const sessionId = normalizeOptionalString(entry?.sessionId);
	return {
		...sessionId ? { sessionId } : {},
		sessionKeys
	};
}
function emitCommittedSessionEntryRemoval(sessionKey, entry) {
	emitSessionIdentityMutation({
		kind: "delete",
		previous: toSessionIdentityTarget(entry, [sessionKey])
	});
}
function emitCommittedSessionEntryRemovals(removals) {
	const emittedKeys = /* @__PURE__ */ new Set();
	for (const removal of removals) {
		if (emittedKeys.has(removal.sessionKey)) continue;
		emittedKeys.add(removal.sessionKey);
		emitCommittedSessionEntryRemoval(removal.sessionKey, removal.expectedEntry);
	}
}
function emitCommittedSessionEntryChange(params) {
	const previous = toSessionIdentityTarget(params.previousEntry, [params.previousKey]);
	const current = toSessionIdentityTarget(params.currentEntry, [params.currentKey]);
	const moved = params.previousKey !== params.currentKey;
	if (!moved && previous.sessionId === current.sessionId) return;
	emitSessionIdentityMutation({
		kind: moved ? "move" : "replace",
		previous,
		current
	});
}
function emitCommittedSessionIdentityDiff(previous, current) {
	const currentKeysBySessionId = /* @__PURE__ */ new Map();
	for (const [sessionKey, entry] of current) {
		const sessionId = normalizeOptionalString(entry.sessionId);
		if (sessionId) currentKeysBySessionId.set(sessionId, [...currentKeysBySessionId.get(sessionId) ?? [], sessionKey]);
	}
	const movedKeysByCurrentKey = /* @__PURE__ */ new Map();
	const handledPreviousKeys = /* @__PURE__ */ new Set();
	const handledCurrentKeys = /* @__PURE__ */ new Set();
	for (const [sessionKey, entry] of previous) {
		if (current.has(sessionKey)) continue;
		const sessionId = normalizeOptionalString(entry.sessionId);
		const currentKeys = sessionId ? currentKeysBySessionId.get(sessionId) : void 0;
		if (currentKeys?.length !== 1) continue;
		const [currentKey] = currentKeys;
		if (!currentKey) continue;
		movedKeysByCurrentKey.set(currentKey, [...movedKeysByCurrentKey.get(currentKey) ?? [], sessionKey]);
		handledPreviousKeys.add(sessionKey);
		handledCurrentKeys.add(currentKey);
	}
	for (const [currentKey, previousKeys] of movedKeysByCurrentKey) {
		const currentEntry = current.get(currentKey);
		if (currentEntry) emitSessionIdentityMutation({
			kind: "move",
			previous: toSessionIdentityTarget(currentEntry, previousKeys),
			current: toSessionIdentityTarget(currentEntry, [currentKey])
		});
	}
	for (const [sessionKey, previousEntry] of previous) {
		const currentEntry = current.get(sessionKey);
		if (currentEntry) {
			handledCurrentKeys.add(sessionKey);
			emitCommittedSessionEntryChange({
				currentEntry,
				currentKey: sessionKey,
				previousEntry,
				previousKey: sessionKey
			});
		} else if (!handledPreviousKeys.has(sessionKey)) emitCommittedSessionEntryRemoval(sessionKey, previousEntry);
	}
	for (const [sessionKey, currentEntry] of current) {
		if (handledCurrentKeys.has(sessionKey)) continue;
		emitSessionIdentityMutation({
			kind: "create",
			previous: { sessionKeys: [] },
			current: toSessionIdentityTarget(currentEntry, [sessionKey])
		});
	}
}
function emitCommittedLifecycleIdentityMutations(params) {
	const removedKeys = new Set(params.removedSessionKeys);
	const previous = new Map(params.projected.removals.filter((removal) => removedKeys.has(removal.sessionKey)).map((removal) => [removal.sessionKey, removal.expectedEntry]));
	const current = /* @__PURE__ */ new Map();
	for (const upsert of params.projected.upsertedEntries) {
		if (!current.has(upsert.sessionKey) && upsert.expectedEntry) previous.set(upsert.sessionKey, upsert.expectedEntry);
		current.set(upsert.sessionKey, upsert.entry);
	}
	emitCommittedSessionIdentityDiff(previous, current);
}
//#endregion
//#region src/config/sessions/session-accessor.sqlite-maintenance-candidates.ts
function readSessionMaintenanceRowCount(database                       )         {
  const db = getSessionKysely(database.db);
  const { rows } = executeSqliteQuerySync(
    database.db,
    db.selectFrom("session_nodes").select(({ fn }) => fn.countAll        ().as("count")),
  );
  return rows[0]?.count ?? readSessionEntryCount(database);
}

function collectSqliteSessionMaintenanceBaseKeys(
  database                       ,
  activeSessionKeys                  ,
)           {
  const db = getSessionKysely(database.db);
  const keys           = [];
  const seen = new Set        ();
  for (const activeSessionKey of activeSessionKeys) {
    let currentKey = normalizeStoreSessionKey(activeSessionKey);
    while (currentKey && !seen.has(currentKey)) {
      seen.add(currentKey);
      keys.push(currentKey);
      const parent = executeSqliteQuerySync(
        database.db,
        db
          .selectFrom("session_nodes")
          .select("parent_session_key")
          .where("session_key", "=", currentKey),
      ).rows[0]?.parent_session_key;
      currentKey = normalizeStoreSessionKey(parent ?? "");
    }
  }
  return keys;
}

const KEY_BATCH_SIZE = 256;

// The admission owner calls this only when there are active identities.
// Match persisted spellings on the key index. The session-id index also
// protects unrelated aliases of a running session, including archived ones.
function* findSessionMaintenanceAdmissionKeys(
  database                       ,
  activeIds                     ,
  normalizedKeys                     ,
)                           {
  const db = getSessionKysely(database.db);
  for (const { session_key } of iterateSqliteQuerySync(
    database.db,
    db.selectFrom("session_nodes").select("session_key"),
  )) {
    if (normalizedKeys.has(normalizeStoreSessionKey(session_key))) {
      yield session_key;
    }
  }
  const ids = [...activeIds];
  for (let i = 0; i < ids.length; i += KEY_BATCH_SIZE) {
    for (const { session_key } of iterateSqliteQuerySync(
      database.db,
      db
        .selectFrom("session_nodes")
        .select("session_key")
        .where("current_session_id", "in", ids.slice(i, i + KEY_BATCH_SIZE)),
    )) {
      yield session_key;
    }
  }
}

function readSessionMaintenanceAgeCandidates(params   
                                  
                              
                                    
 )                               {
  if (params.minimumAgeMs == null || params.minimumAgeMs <= 0) {
    return {};
  }
  const db = getSessionKysely(params.database.db);
  const store                               = {};
  // session_key is a non-null primary key. Subtract archived keys using
  // existing indexes before reading any variable-length entry payloads.
  const archived = db
    .selectFrom("session_nodes")
    .select("session_key")
    .where("archived_at", "is not", null);
  const candidates = db
    .selectFrom("session_nodes")
    .select("session_key")
    .where("updated_at", "<", Date.now() - params.minimumAgeMs)
    .where("session_key", "not in", archived)
    .orderBy("updated_at", "asc");
  const keys           = [];
  for (const { session_key: key } of iterateSqliteQuerySync(params.database.db, candidates)) {
    // Dashboard archival has separate eligibility rules. Every other key
    // protected without consulting its entry is already safe to skip.
    if (params.preserveKeys.has(key)) {
      continue;
    }
    if (
      !parseAgentSessionKey(key)?.rest.startsWith("dashboard:") &&
      shouldPreserveMaintenanceEntry({ key, entry: undefined })
    ) {
      continue;
    }
    keys.push(key);
  }
  for (let i = 0; i < keys.length; i += KEY_BATCH_SIZE) {
    const batch = keys.slice(i, i + KEY_BATCH_SIZE);
    const entries = new Map                      ();
    for (const row of iterateSqliteQuerySync(
      params.database.db,
      db
        .selectFrom("session_nodes")
        .select([sessionEntryMetadataJson, "current_session_id", "session_key", "updated_at"])
        .where("session_key", "in", batch),
    )) {
      const entry = parseSessionEntryJson(row);
      if (entry) {
        entries.set(row.session_key, entry);
      }
    }
    // IN does not preserve input order. Keep the original age order for
    // both the maintenance plan and the subsequent archive callbacks.
    for (const key of batch) {
      const entry = entries.get(key);
      if (entry) {
        store[key] = entry;
      }
    }
  }
  return store;
}

function selectSessionMaintenanceCandidates(
  database                       ,
  maintenance                                  ,
  params   
                              
                                          
                               
                      
   ,
) {
  // An invalid or retained row can only lower the true count. If even this
  // bound cannot trigger pressure cleanup, pruning can only lower it further.
  const rowCount = readSessionMaintenanceRowCount(database);
  const entryCount = shouldRunModelRunPrune({
    maintenance,
    entryCount: rowCount,
    force: params.forceMaintenance,
  })
    ? readSessionEntryCount(database)
    : rowCount;
  const activeSessionKeys = uniqueStrings([
    params.activeSessionKey ?? "",
    ...(params.activeSessionKeys ?? []),
  ]);
  const preserveKeys =
    collectSessionMaintenancePreserveKeysForStore({
      storePath: params.storePath,
      store: (ids, keys) => findSessionMaintenanceAdmissionKeys(database, ids, keys),
      baseKeys: collectSqliteSessionMaintenanceBaseKeys(database, activeSessionKeys),
    }) ?? new Set        ();
  const runModelRunPrune = shouldRunModelRunPrune({
    maintenance,
    entryCount,
    force: params.forceMaintenance,
  });
  const candidateAges = [
    maintenance.pruneAfterMs,
    maintenance.archiveDashboardAfterMs,
    runModelRunPrune ? maintenance.modelRunPruneAfterMs : null,
  ].filter((age)                => age != null && age > 0);
  const store = readSessionMaintenanceAgeCandidates({
    database,
    preserveKeys,
    minimumAgeMs: candidateAges.length > 0 ? Math.min(...candidateAges) : null,
  });
  return { entryCount, preserveKeys, runModelRunPrune, store };
}

function readSessionMaintenanceCapCandidates(params) {
	const db = getSessionKysely(params.database.db);
	const store = {};
	let eligible = 0;
	for (const row of iterateSqliteQuerySync(params.database.db, db.selectFrom("session_nodes").select([
		sessionEntryMetadataJson,
		"current_session_id",
		"session_key",
		"updated_at"
	]).orderBy("updated_at", "asc").orderBy("session_key", "asc"))) {
		if (params.excludedKeys.has(row.session_key)) continue;
		const entry = parseSessionEntryJson(row);
		if (!entry) continue;
		store[row.session_key] = entry;
		if (!shouldPreserveMaintenanceEntry({
			key: row.session_key,
			entry,
			preserveKeys: params.preserveKeys,
			preserveRecentMs: params.preserveRecentMs
		})) {
			eligible += 1;
			if (eligible >= params.overflow) break;
		}
	}
	return store;
}
//#endregion
//#region src/config/sessions/session-accessor.sqlite-maintenance.ts
const MAX_SESSION_MAINTENANCE_BATCH_ENTRIES = 64;
const MAX_SESSION_MAINTENANCE_BATCH_ARCHIVE_BYTES = 67108864;
const SESSION_TRANSCRIPT_BYTE_QUERY_BATCH = MAX_SESSION_MAINTENANCE_BATCH_ENTRIES;
const SESSION_PLANNER_ANALYSIS_MIN_DELETED_ENTRIES = MAX_SESSION_MAINTENANCE_BATCH_ENTRIES;
const SESSION_PLANNER_ANALYSIS_LIMIT = 1e3;
const plannerMaintenanceByStore = /* @__PURE__ */ new Map();
/** Coalesce bounded planner-statistics refreshes behind the per-store writer lane. */
async function refreshSqliteSessionPlannerStatisticsBestEffort(scope, deletedEntries, options = {}) {
	const isCurrent = options.isCurrent ?? (() => true);
	if (deletedEntries < SESSION_PLANNER_ANALYSIS_MIN_DELETED_ENTRIES || !isCurrent()) return;
	const storePath = resolveOpenClawAgentSqlitePath(toDatabaseOptions(scope));
	const active = plannerMaintenanceByStore.get(storePath);
	if (active) {
		await active;
		return;
	}
	const completion = runExclusiveSqliteSessionWrite(scope, async () => {
		if (!isCurrent()) return;
		runOpenClawAgentWriteTransaction((database) => runWithSqliteBusyTimeout(database.db, 0, () => {
			const row = database.db.prepare("PRAGMA analysis_limit").get();
			const previousLimit = Number(row?.analysis_limit ?? 0);
			try {
				database.db.exec(`PRAGMA analysis_limit = ${SESSION_PLANNER_ANALYSIS_LIMIT}; ANALYZE main;`);
			} finally {
				database.db.exec(`PRAGMA analysis_limit = ${previousLimit};`);
			}
		}), toDatabaseOptions(scope), { operationLabel: "sessions.planner.analyze" });
	}).catch((error) => {
		getChildLogger({ subsystem: "session-sqlite" }).warn("SQLite session planner-statistics refresh failed", {
			agentId: scope.agentId,
			error,
			path: storePath
		});
	}).finally(() => {
		plannerMaintenanceByStore.delete(storePath);
	});
	plannerMaintenanceByStore.set(storePath, completion);
	await completion;
}
function buildSessionMaintenanceBatches(params) {
	const parent = params.entryRemovals.map((_, index) => index);
	const find = (index) => {
		let root = index;
		while (parent[root] !== root) root = parent[root] ?? root;
		let current = index;
		while (parent[current] !== current) {
			const next = parent[current] ?? root;
			parent[current] = root;
			current = next;
		}
		return root;
	};
	const union = (left, right) => {
		const leftRoot = find(left);
		const rightRoot = find(right);
		if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
	};
	const removalIndexesBySessionId = /* @__PURE__ */ new Map();
	const removalIndexBySessionKey = /* @__PURE__ */ new Map();
	const addRemovalIndex = (sessionId, index) => {
		const indexes = removalIndexesBySessionId.get(sessionId) ?? [];
		if (indexes.includes(index)) return;
		if (indexes.length > 0) union(indexes[0] ?? index, index);
		indexes.push(index);
		removalIndexesBySessionId.set(sessionId, indexes);
	};
	for (const [index, removal] of params.entryRemovals.entries()) {
		if (!removal.expectedEntry) continue;
		removalIndexBySessionKey.set(removal.sessionKey, index);
		for (const sessionId of collectSessionStateIdsForEntry(removal.expectedEntry)) addRemovalIndex(sessionId, index);
	}
	for (const plan of params.stateDeletePlans) {
		const ownerIndex = plan.snapshot.sessionKey ? removalIndexBySessionKey.get(plan.snapshot.sessionKey) : void 0;
		if (ownerIndex !== void 0) addRemovalIndex(plan.sessionId, ownerIndex);
	}
	const groupsByRoot = /* @__PURE__ */ new Map();
	for (const [index, removal] of params.entryRemovals.entries()) {
		const root = find(index);
		const group = groupsByRoot.get(root) ?? {
			archiveBytes: 0,
			entryRemovals: [],
			order: index,
			stateDeletePlans: [],
			workItems: 0
		};
		group.entryRemovals.push(removal);
		group.order = Math.min(group.order, index);
		groupsByRoot.set(root, group);
	}
	const plansBySessionId = /* @__PURE__ */ new Map();
	for (const plan of params.stateDeletePlans) {
		const plans = plansBySessionId.get(plan.sessionId) ?? [];
		plans.push(plan);
		plansBySessionId.set(plan.sessionId, plans);
	}
	const standaloneGroups = [];
	let standaloneOrder = params.entryRemovals.length;
	for (const [sessionId, plans] of plansBySessionId) {
		const removalIndex = removalIndexesBySessionId.get(sessionId)?.[0];
		const removalGroup = removalIndex === void 0 ? void 0 : groupsByRoot.get(find(removalIndex));
		const group = removalGroup ?? {
			archiveBytes: 0,
			entryRemovals: [],
			order: standaloneOrder++,
			stateDeletePlans: [],
			workItems: 0
		};
		group.stateDeletePlans.push(...plans);
		if (plans.some((plan) => plan.archiveTranscript)) group.archiveBytes += params.archiveBytesBySessionId.get(sessionId) ?? 0;
		if (!removalGroup) standaloneGroups.push(group);
	}
	const groups = [...groupsByRoot.values(), ...standaloneGroups].map((group) => {
		group.workItems = Math.max(group.entryRemovals.length, new Set(group.stateDeletePlans.map((plan) => plan.sessionId)).size);
		return group;
	}).toSorted((left, right) => left.order - right.order);
	const batches = [];
	let batch = {
		archiveBytes: 0,
		entryRemovals: [],
		stateDeletePlans: [],
		workItems: 0
	};
	const flush = () => {
		if (batch.workItems === 0) return;
		batches.push(batch);
		batch = {
			archiveBytes: 0,
			entryRemovals: [],
			stateDeletePlans: [],
			workItems: 0
		};
	};
	for (const group of groups) {
		const exceedsEntryLimit = batch.workItems > 0 && batch.workItems + group.workItems > MAX_SESSION_MAINTENANCE_BATCH_ENTRIES;
		const exceedsByteLimit = batch.workItems > 0 && batch.archiveBytes + group.archiveBytes > MAX_SESSION_MAINTENANCE_BATCH_ARCHIVE_BYTES;
		if (exceedsEntryLimit || exceedsByteLimit) flush();
		batch.archiveBytes += group.archiveBytes;
		batch.entryRemovals.push(...group.entryRemovals);
		batch.stateDeletePlans.push(...group.stateDeletePlans);
		batch.workItems += group.workItems;
	}
	flush();
	return batches;
}
async function readSessionTranscriptJsonlBytes(scope, sessionIds, isCurrent) {
	const bytesBySessionId = /* @__PURE__ */ new Map();
	for (let offset = 0; offset < sessionIds.length; offset += SESSION_TRANSCRIPT_BYTE_QUERY_BATCH) {
		const batch = sessionIds.slice(offset, offset + SESSION_TRANSCRIPT_BYTE_QUERY_BATCH);
		await new Promise((resolve) => {
			setImmediate(resolve);
		});
		if (!isCurrent()) return bytesBySessionId;
		const opened = withOpenClawAgentDatabaseReadOnly((database) => {
			const db = getSessionKysely(database.db);
			return executeSqliteQuerySync(database.db, db.selectFrom("transcript_events").select(["session_id", sql`SUM(OCTET_LENGTH(event_json) + 1)`.as("jsonl_bytes")]).where("session_id", "in", batch).groupBy("session_id")).rows;
		}, toDatabaseOptions(scope));
		if (!opened.found) throw new Error(`Cannot size SQLite session transcripts: ${opened.reason.replaceAll("-", " ")}`);
		for (const row of opened.value) bytesBySessionId.set(row.session_id, Number(row.jsonl_bytes));
	}
	return bytesBySessionId;
}
function applySessionEntryMaintenance(database, params) {
	if (params.skipMaintenance) return {
		entryRemovals: [],
		stateDeletePlans: [],
		archived: 0,
		modelRunPruned: 0,
		pruned: 0,
		capped: 0
	};
	const maintenance = params.maintenanceConfig ? normalizeResolvedMaintenanceConfigInput(params.maintenanceConfig) : resolveMaintenanceConfig();
	if (maintenance.mode === "warn") return {
		entryRemovals: [],
		stateDeletePlans: [],
		archived: 0,
		modelRunPruned: 0,
		pruned: 0,
		capped: 0
	};
	const { entryCount, preserveKeys, runModelRunPrune, store } = selectSessionMaintenanceCandidates(
    database,
    maintenance,
    params,
  );
  const removalReasons = /* @__PURE__ */ new Map();
	const rememberRemoval = (maintenanceReason) => ({ key }) => {
		removalReasons.set(key, maintenanceReason);
	};
	let remainingEntryCount = entryCount;
	let modelRunPruned = 0;
	if (runModelRunPrune) {
		modelRunPruned = pruneStaleModelRunEntries(store, maintenance.modelRunPruneAfterMs, {
			log: false,
			onPruned: rememberRemoval("model-run-pruned"),
			preserveKeys,
			preserveRecentMs: maintenance.preserveRecentMs
		});
		remainingEntryCount -= modelRunPruned;
	}
	const archivedKeys = /* @__PURE__ */ new Set();
	const archived = archiveStaleDashboardEntries(store, maintenance.archiveDashboardAfterMs, {
		log: false,
		onArchived: ({ key }) => {
			archivedKeys.add(key);
		},
		preserveKeys
	});
	const pruned = pruneStaleEntries(store, maintenance.pruneAfterMs, {
		log: false,
		onPruned: rememberRemoval("pruned"),
		preserveKeys,
		preserveRecentMs: maintenance.preserveRecentMs
	});
	remainingEntryCount -= pruned;
	let capped = 0;
	if (shouldRunSessionEntryMaintenance({
		entryCount: remainingEntryCount,
		maxEntries: maintenance.maxEntries,
		force: params.forceMaintenance
	})) {
		const overflow = Math.max(0, remainingEntryCount - maintenance.maxEntries);
		if (overflow > 0) {
			const capStore = readSessionMaintenanceCapCandidates({
				database,
				excludedKeys: new Set(removalReasons.keys()),
				overflow,
				preserveKeys,
				preserveRecentMs: maintenance.preserveRecentMs
			});
			for (const key of archivedKeys) {
				const archivedEntry = store[key];
				if (archivedEntry && capStore[key]) capStore[key] = archivedEntry;
			}
			capped = capEntryCount(capStore, Object.keys(capStore).length - overflow, {
				log: false,
				onCapped: rememberRemoval("capped"),
				preserveKeys,
				preserveRecentMs: maintenance.preserveRecentMs
			});
		}
	}
	const selectedKeys = uniqueStrings([...archivedKeys, ...removalReasons.keys()]);
	const selectedEntryRows = readSessionEntryStore(database, { sessionKeys: selectedKeys });
	const selectedEntries = params.planOnly === true ? Object.fromEntries(Object.entries(selectedEntryRows).map(([key, entry]) => [key, cloneSessionEntry(entry)])) : selectedEntryRows;
	const plannedEntryArchives = [];
	const archivedWorktrees = [];
	for (const key of archivedKeys) {
		const entry = selectedEntries[key];
		const planned = store[key];
		if (!entry || !planned?.archivedAt) continue;
		const expectedEntry = params.planOnly === true ? cloneSessionEntry(entry) : void 0;
		entry.archivedAt = planned.archivedAt;
		if (params.planOnly === true) plannedEntryArchives.push({sessionKey: key, expectedEntry, entry: cloneSessionEntry(entry)});
		else writeSessionEntry(database, key, entry);
		if (entry.worktree) archivedWorktrees.push({
			entry: cloneSessionEntry(entry),
			sessionKey: key,
			storePath: params.storePath
		});
	}
	const removals = [...removalReasons].flatMap(([sessionKey, maintenanceReason]) => {
		const expectedEntry = selectedEntries[sessionKey];
		return expectedEntry ? [{
			expectedEntry,
			maintenanceReason,
			sessionKey
		}] : [];
	});
	if (removals.length === 0) return {
		...params.planOnly === true ? { plannedEntryArchives } : {},
		...archivedWorktrees.length ? { archivedWorktrees } : {},
		entryRemovals: [],
		stateDeletePlans: [],
		archived,
		modelRunPruned: 0,
		pruned: 0,
		capped: 0
	};
	const removedSessionIds = /* @__PURE__ */ new Set();
	for (const removal of removals) for (const sessionId of collectSessionStateIdsForEntry(removal.expectedEntry)) removedSessionIds.add(sessionId);
	for (const sessionId of readSessionGenerationIdsForKeys(database, removals.map((removal) => removal.sessionKey))) removedSessionIds.add(sessionId);
	const referencedSessionIds = collectProjectedReferencedSessionIds({
		database,
		excludedSessionKeys: removals.map((removal) => removal.sessionKey),
		projectedStore: {}
	});
	const deletePlans = [];
	for (const sessionId of removedSessionIds) {
		const plan = planSessionStateDeleteIfUnreferenced({
			archiveTranscript: true,
			archiveDirectory: params.archiveDirectory,
			database,
			referencedSessionIds,
			sessionId
		});
		if (plan) deletePlans.push(plan);
	}
	return {
		...params.planOnly === true ? { plannedEntryArchives } : {},
		...archivedWorktrees.length ? { archivedWorktrees } : {},
		entryRemovals: removals,
		stateDeletePlans: deletePlans,
		archived,
		modelRunPruned,
		pruned,
		capped
	};
}
/** Finalizes maintenance after its caller releases the per-store writer lane. */
async function finalizeSessionEntryMaintenancePlansAfterWriterReleaseBestEffort(scope, plans, options = {}) {
	const isCurrent = options.isCurrent ?? (() => true);
	const committedCounts = {
		archived: plans.reduce((count, plan) => count + plan.archived, 0),
		modelRunPruned: 0,
		pruned: 0,
		capped: 0
	};
	const emptyResult = () => ({
		archivedTranscripts: [],
		...committedCounts
	});
	if (!isCurrent()) return emptyResult();
	const archivedWorktrees = plans.flatMap((plan) => plan.archivedWorktrees ?? []);
	if (archivedWorktrees.length) {
		const { cleanUpAutomaticallyArchivedWorktrees } = await import("./session-worktree-lifecycle-CFTDZDMU.js");
		if (!isCurrent()) return emptyResult();
		await cleanUpAutomaticallyArchivedWorktrees(scope, archivedWorktrees);
	}
	const entryRemovals = plans.flatMap((plan) => plan.entryRemovals);
	const stateDeletePlans = plans.flatMap((plan) => plan.stateDeletePlans);
	const warn = (message, error, warnedStateDeletePlans) => {
		getChildLogger({ subsystem: "session-sqlite" }).warn(message, {
			agentId: scope.agentId,
			error,
			path: scope.path,
			sessionIds: uniqueStrings(warnedStateDeletePlans.map((plan) => plan.sessionId))
		});
	};
	if (!isCurrent()) return emptyResult();
	if (entryRemovals.length === 0 && stateDeletePlans.length === 0) {
		await refreshSqliteSessionPlannerStatisticsBestEffort(scope, options.deletedEntriesBeforeMaintenance ?? 0, { isCurrent });
		return emptyResult();
	}
	let archiveBytesBySessionId;
	try {
		archiveBytesBySessionId = await readSessionTranscriptJsonlBytes(scope, stateDeletePlans.filter((plan) => plan.archiveTranscript).map((plan) => plan.sessionId), isCurrent);
	} catch (error) {
		warn("SQLite session maintenance archive sizing failed", error, stateDeletePlans);
		await refreshSqliteSessionPlannerStatisticsBestEffort(scope, options.deletedEntriesBeforeMaintenance ?? 0, { isCurrent });
		return emptyResult();
	}
	if (!isCurrent()) return emptyResult();
	const publishedTranscripts = [];
	let deletedEntries = options.deletedEntriesBeforeMaintenance ?? 0;
	for (const batch of buildSessionMaintenanceBatches({
		archiveBytesBySessionId,
		entryRemovals,
		stateDeletePlans
	})) {
		if (!isCurrent()) break;
		let archivedTranscripts;
		let changedEntryRemovals = [];
		let committedEntryRemovals = batch.entryRemovals;
		try {
			const materializedPlans = await materializeSessionStateDeletePlans(batch.stateDeletePlans);
			if (!isCurrent()) break;
			archivedTranscripts = await withSqliteSessionDeletions(scope, batch.entryRemovals.flatMap(({ expectedEntry: entry, sessionKey }) => entry ? [{
				entry,
				sessionKey
			}] : []), async () => await runExclusiveSqliteSessionWrite(scope, async () => {
				if (!isCurrent()) return [];
				let committed = [];
				runSqliteSessionDeletionTransaction((database) => {
					const partition = partitionUnchangedPlannedLifecycleArtifactEntries(database, batch.entryRemovals);
					changedEntryRemovals = partition.changed;
					committedEntryRemovals = partition.unchanged;
					committed = deleteMaterializedSessionStatePlans(database, materializedPlans, void 0, new Set(committedEntryRemovals.map((removal) => removal.sessionKey)));
					deletePlannedLifecycleArtifactEntries(database, committedEntryRemovals);
				}, toDatabaseOptions(scope));
				return committed;
			}));
		} catch (error) {
			warn("SQLite session maintenance cleanup failed", error, batch.stateDeletePlans);
			break;
		}
		if (!isCurrent()) break;
		if (changedEntryRemovals.length > 0) getChildLogger({ subsystem: "session-sqlite" }).warn("SQLite session maintenance skipped changed entries", {
			agentId: scope.agentId,
			path: scope.path,
			sessionKeys: changedEntryRemovals.map((removal) => removal.sessionKey)
		});
		deletedEntries += batch.workItems - (batch.entryRemovals.length - committedEntryRemovals.length);
		emitCommittedSessionEntryRemovals(committedEntryRemovals);
		for (const removal of committedEntryRemovals) if (removal.maintenanceReason === "model-run-pruned") committedCounts.modelRunPruned += 1;
		else if (removal.maintenanceReason === "pruned") committedCounts.pruned += 1;
		else if (removal.maintenanceReason === "capped") committedCounts.capped += 1;
		try {
			publishedTranscripts.push(...await publishSessionStateArchives(scope, archivedTranscripts));
		} catch (error) {
			warn("SQLite session maintenance archive publication failed", error, batch.stateDeletePlans);
		}
	}
	if (isCurrent()) await refreshSqliteSessionPlannerStatisticsBestEffort(scope, deletedEntries, { isCurrent });
	return {
		archivedTranscripts: publishedTranscripts,
		...committedCounts
	};
}
//#endregion
//#region src/config/sessions/session-history-eviction.ts
function createPhysicalBudgetResult(params) {
	const totalBytesAfter = params.totalBytesAfter ?? params.totalBytesBefore;
	return {
		totalBytesBefore: params.totalBytesBefore,
		totalBytesAfter,
		removedFiles: params.removedFiles ?? 0,
		removedEntries: params.removedEntries ?? 0,
		freedBytes: Math.max(0, params.totalBytesBefore - totalBytesAfter),
		maxBytes: params.maxBytes,
		highWaterBytes: params.highWaterBytes,
		overBudget: params.totalBytesBefore > params.maxBytes
	};
}
/** Reports the same physical total enforce mode compares, without projecting logical row bytes. */
async function inspectSqliteSessionHistoryDiskBudget(params) {
	const { highWaterBytes, maxDiskBytes } = params.maintenance;
	if (maxDiskBytes == null || highWaterBytes == null) return {
		diskBudget: null,
		wouldMutate: false
	};
	const diskBudget = createPhysicalBudgetResult({
		totalBytesBefore: (await measureSessionPhysicalDiskUsage(params.storePath)).totalBytes,
		maxBytes: maxDiskBytes,
		highWaterBytes
	});
	if (!diskBudget.overBudget || params.mode !== "enforce") return {
		diskBudget,
		wouldMutate: false
	};
	const resolved = resolveSqliteScope({
		...params.agentId ? { agentId: params.agentId } : {},
		sessionKey: "",
		storePath: params.storePath
	});
	const databaseOptions = toDatabaseOptions(resolved);
	if (hasCanonicalSessionTranscriptArchives(databaseOptions) || await hasRetainedSessionTranscriptArchives(params.storePath)) return {
		diskBudget,
		wouldMutate: true
	};
	return {
		diskBudget,
		wouldMutate: readHistoricalSessionIds({
			databaseOptions,
			preserveRecentMs: params.maintenance.preserveRecentMs,
			storePath: params.storePath
		}).length > 0
	};
}
function collectProtectedHistoricalSessionIds(params) {
	const protectedSessionIds = readReferencedSessionIds(params.database);
	for (const sessionId of collectAdmissionProtectedSessionIds(params)) protectedSessionIds.add(sessionId);
	return protectedSessionIds;
}
function collectRecentSessionHistoryIds(params) {
	if (params.preserveRecentMs == null) return /* @__PURE__ */ new Set();
	const db = getSessionKysely(params.database.db);
	const rows = executeSqliteQuerySync(params.database.db, db.selectFrom("session_windows").innerJoin("session_nodes", "session_nodes.session_key", "session_windows.session_key").select([
		"session_nodes.current_session_id",
		"session_nodes.entry_json",
		"session_nodes.session_key",
		"session_nodes.updated_at",
		"session_windows.session_id"
	])).rows;
	return new Set(rows.flatMap((row) => {
		const entry = parseSessionEntryJson(row);
		return entry && isRecentSessionMaintenanceEntry({
			key: row.session_key,
			entry,
			preserveRecentMs: params.preserveRecentMs
		}) ? [row.session_id] : [];
	}));
}
function isRecentHistoricalSessionId(params) {
	if (params.preserveRecentMs == null) return false;
	const db = getSessionKysely(params.database.db);
	const row = executeSqliteQuerySync(params.database.db, db.selectFrom("session_windows").innerJoin("session_nodes", "session_nodes.session_key", "session_windows.session_key").select([
		"session_nodes.current_session_id",
		"session_nodes.entry_json",
		"session_nodes.session_key",
		"session_nodes.updated_at"
	]).where("session_windows.session_id", "=", params.sessionId)).rows[0];
	if (!row) return false;
	const entry = parseSessionEntryJson(row);
	return Boolean(entry && isRecentSessionMaintenanceEntry({
		key: row.session_key,
		entry,
		preserveRecentMs: params.preserveRecentMs
	}));
}
function collectCandidateProtectedHistoricalSessionIds(params) {
	const protectedSessionIds = collectProtectedHistoricalSessionIds(params);
	if (isRecentHistoricalSessionId(params)) protectedSessionIds.add(params.sessionId);
	return protectedSessionIds;
}
const ADMITTED_KEY_QUERY_CHUNK = 500;
/** Session ids owned by in-flight work admissions, without live-reference protection. */
function collectAdmissionProtectedSessionIds(params) {
	const protectedSessionIds = /* @__PURE__ */ new Set();
	const admissionIdentities = collectActiveSessionWorkAdmissions().get(params.storePath) ?? /* @__PURE__ */ new Set();
	if (admissionIdentities.size === 0) return protectedSessionIds;
	for (const identity of admissionIdentities) protectedSessionIds.add(identity);
	const normalizedAdmissionKeys = new Set([...admissionIdentities].map((identity) => normalizeStoreSessionKey(identity)));
	const db = getSessionKysely(params.database.db);
	// session-delete-admission-exact-read-v1: match admitted keys on the key index alone, then read entries for those rows only.
	const admittedStoredKeys = executeSqliteQuerySync(params.database.db, db.selectFrom("session_nodes").select("session_key")).rows.flatMap((row) => normalizedAdmissionKeys.has(normalizeStoreSessionKey(row.session_key)) ? [row.session_key] : []);
	const keyChunks = [];
	for (let start = 0; start < admittedStoredKeys.length; start += ADMITTED_KEY_QUERY_CHUNK) keyChunks.push(admittedStoredKeys.slice(start, start + ADMITTED_KEY_QUERY_CHUNK));
	const rows = keyChunks.flatMap((keys) => executeSqliteQuerySync(params.database.db, db.selectFrom("session_nodes").select([
		"entry_json",
		"current_session_id",
		"session_key"
	]).where("session_key", "in", keys)).rows);
	for (const row of rows) {
		protectedSessionIds.add(row.current_session_id);
		const entry = parseSessionEntryJson(row);
		if (entry) for (const sessionId of collectSessionStateIdsForEntry(entry)) protectedSessionIds.add(sessionId);
	}
	const generationRows = executeSqliteQuerySync(params.database.db, db.selectFrom("session_windows").select(["session_id", "session_key"])).rows;
	for (const row of generationRows) if (normalizedAdmissionKeys.has(normalizeStoreSessionKey(row.session_key))) protectedSessionIds.add(row.session_id);
	return protectedSessionIds;
}
function readHistoricalSessionIds(params) {
	const database = openOpenClawAgentDatabase(params.databaseOptions);
	const scope = {
		...params,
		database
	};
	const protectedSessionIds = collectProtectedHistoricalSessionIds(scope);
	for (const sessionId of collectRecentSessionHistoryIds(scope)) protectedSessionIds.add(sessionId);
	const db = getSessionKysely(database.db);
	return executeSqliteQuerySync(database.db, db.selectFrom("session_windows").select("session_id").orderBy("updated_at", "asc").orderBy("session_id", "asc")).rows.flatMap((row) => protectedSessionIds.has(row.session_id) ? [] : [row.session_id]);
}
function reclaimSqliteFreePages(databaseOptions) {
	const database = openOpenClawAgentDatabase(databaseOptions);
	const runMaintenance = () => {
		database.walMaintenance.checkpoint();
		const row = database.db.prepare("PRAGMA freelist_count").get();
		const freePages = Number(row?.freelist_count ?? 0);
		if (Number.isSafeInteger(freePages) && freePages > 0) database.db.exec(`PRAGMA incremental_vacuum(${freePages});`);
		database.walMaintenance.checkpoint();
	};
	if (isIncognitoOpenClawAgentSqlitePath(database.path, { agentId: databaseOptions.agentId, env: databaseOptions.env })) return runMaintenance();
	return withAgentDatabaseProcessLeaseSync({
		acquire: tryAcquireExclusiveSqliteCoordinator,
		databasePath: database.path,
		fn: runMaintenance,
		maxWaitMs: 5e3,
		onReleaseError: (error) => getChildLogger({ subsystem: "session-sqlite" }).warn("SQLite free-page coordinator release failed", { error, path: database.path })
	});
}
function hasCanonicalSessionTranscriptArchives(databaseOptions) {
	const database = openOpenClawAgentDatabase(databaseOptions);
	const db = getSessionKysely(database.db);
	if (!executeSqliteQuerySync(database.db, db.selectFrom("sqlite_schema").select("name").where("type", "=", "table").where("name", "=", "session_transcript_archives")).rows[0]) return false;
	return executeSqliteQuerySync(database.db, db.selectFrom("session_transcript_archives").select("session_id").where("published_at", "is not", null).limit(1)).rows.length > 0;
}
function readUnpublishedSessionTranscriptArchiveNames(databaseOptions) {
	const database = openOpenClawAgentDatabase(databaseOptions);
	const db = getSessionKysely(database.db);
	if (!executeSqliteQuerySync(database.db, db.selectFrom("sqlite_schema").select("name").where("type", "=", "table").where("name", "=", "session_transcript_archives")).rows[0]) return /* @__PURE__ */ new Set();
	return new Set(executeSqliteQuerySync(database.db, db.selectFrom("session_transcript_archives").select("archive_name").where("published_at", "is", null)).rows.map((row) => row.archive_name));
}
// [disk-budget-stall-v1] Backport of upstream #170913/#171211 semantics onto 9.1:
// archive pruning measures outside the session writer queue, and each deletion
// batch plus each page-reclamation unit takes its own writer admission with a
// yield in between. 9.1 held the writer for the whole sweep and rescanned the
// sessions directory after every single archive, which on V (31k files, 33 GB)
// blocked every session write for 30+ minutes (2026-10-15 21:11-21:40).
const CANONICAL_ARCHIVE_PRUNE_BATCH = 16;
const yieldDiskBudgetTurn = () => new Promise((resolve) => setImmediate(resolve));
const runDirectDiskBudgetUnit = async (fn) => await fn();
async function pruneCanonicalSessionTranscriptArchivesToHighWater(params) {
	const runWriter = params.runWriter ?? runDirectDiskBudgetUnit;
	let usage = params.usage ?? await measureSessionPhysicalDiskUsage(params.storePath);
	let removedFiles = 0;
	while (usage.totalBytes > params.highWaterBytes) {
		const batch = await runWriter(async () => {
			const database = openOpenClawAgentDatabase(params.databaseOptions);
			const db = getSessionKysely(database.db);
			const rows = executeSqliteQuerySync(database.db, db.selectFrom("session_transcript_archives").select([
				"archive_name",
				"generation",
				"session_id"
			]).where("published_at", "is not", null).orderBy("created_at", "asc").orderBy("session_id", "asc").orderBy("generation", "asc").limit(CANONICAL_ARCHIVE_PRUNE_BATCH)).rows;
			const removedRows = [];
			let removed = 0;
			let removedBytes = 0;
			let stop = rows.length === 0;
			let estimatedBytes = usage.totalBytes;
			for (const row of rows) {
				if (estimatedBytes <= params.highWaterBytes) break;
				const archivePath = path.resolve(params.archiveDirectory, row.archive_name);
				if (path.dirname(archivePath) !== path.resolve(params.archiveDirectory) || path.basename(archivePath) !== row.archive_name) throw new Error(`Invalid canonical session archive name for ${row.session_id}`);
				const size = (await fs.promises.stat(archivePath).catch(() => null))?.size ?? 0;
				try {
					await fs.promises.rm(archivePath);
					removed += 1;
				} catch (error) {
					if (error.code !== "ENOENT") {
						stop = true;
						break;
					}
				}
				removedRows.push(row);
				removedBytes += size;
				estimatedBytes -= size;
			}
			if (removedRows.length > 0) runOpenClawAgentWriteTransaction((transactionDb) => {
				const transactionKysely = getSessionKysely(transactionDb.db);
				for (const row of removedRows) executeSqliteQuerySync(transactionDb.db, transactionKysely.deleteFrom("session_transcript_archives").where("session_id", "=", row.session_id).where("generation", "=", row.generation));
			}, params.databaseOptions);
			return {
				removed,
				removedBytes,
				rowsRemoved: removedRows.length,
				stop
			};
		});
		removedFiles += batch.removed;
		if (batch.rowsRemoved > 0) {
			await yieldDiskBudgetTurn();
			await runWriter(async () => reclaimSqliteFreePages(params.databaseOptions));
		}
		await yieldDiskBudgetTurn();
		// Deleted rows also free pages; the restat after reclamation counts them.
		if (batch.rowsRemoved > 0) usage = await remeasureSessionPhysicalDiskUsageAfterRemoval(params.storePath, usage, batch.removedBytes);
		if (batch.stop || batch.rowsRemoved === 0) break;
	}
	return {
		removedFiles,
		usage
	};
}
async function pruneAllSessionTranscriptArchivesToHighWater(params) {
	let canonical = {
		removedFiles: 0,
		usage: params.usage ?? await measureSessionPhysicalDiskUsage(params.storePath)
	};
	if (canonical.usage.totalBytes <= params.highWaterBytes) return canonical;
	if (hasCanonicalSessionTranscriptArchives(params.databaseOptions)) canonical = await pruneCanonicalSessionTranscriptArchivesToHighWater({
		...params,
		usage: canonical.usage
	});
	if (canonical.usage.totalBytes <= params.highWaterBytes) return canonical;
	const legacy = await pruneSessionTranscriptArchivesToHighWater({
		excludeNames: readUnpublishedSessionTranscriptArchiveNames(params.databaseOptions),
		highWaterBytes: params.highWaterBytes,
		runWriter: params.runWriter,
		storePath: params.storePath,
		usage: canonical.usage
	});
	return {
		removedFiles: canonical.removedFiles + legacy.removedFiles,
		usage: legacy.usage
	};
}
const log = createSubsystemLogger("sessions/history-eviction");
const PHYSICAL_BUDGET_CHECK_INTERVAL_MS = 18e5;
// [disk-budget-stall-v1] Upstream session-history-budget-state.ts: delete/reset
// requests coalesce to at most one forced check per minute per store, and a pass
// that exhausts eligible history while still over budget backs off for 30 minutes
// with one warning until the pressure clears or the budget changes.
const FORCED_PHYSICAL_BUDGET_CHECK_INTERVAL_MS = 6e4;
const EXHAUSTED_PHYSICAL_BUDGET_BACKOFF_MS = 18e5;
const budgetKickStateByStore = /* @__PURE__ */ new Map();
/** Fire-and-forget budget pass from the ordinary entry-write maintenance seam. */
function kickSessionHistoryDiskBudgetMaintenance(params) {
	if (params.agentId && isIncognitoOpenClawAgentSqlitePath(params.storePath, { agentId: params.agentId })) return;
	const maintenance = params.maintenanceConfig ?? resolveMaintenanceConfig();
	if (maintenance.mode !== "enforce" || maintenance.maxDiskBytes == null || maintenance.highWaterBytes == null) return;
	const now = params.now ?? Date.now();
	const state = budgetKickStateByStore.get(params.storePath) ?? {
		lastCheckAt: 0,
		lastForcedCheckAt: 0,
		running: false,
		pendingForce: false,
		forcedTimer: null,
		exhaustedUntil: 0,
		exhaustedBudgetKey: null
	};
	budgetKickStateByStore.set(params.storePath, state);
	const budgetKey = `${maintenance.maxDiskBytes}:${maintenance.highWaterBytes}`;
	if (state.exhaustedUntil > now && state.exhaustedBudgetKey === budgetKey) return;
	if (state.running) {
		state.pendingForce = state.pendingForce || params.force === true;
		return;
	}
	if (params.force) {
		const forcedWaitMs = state.lastForcedCheckAt + FORCED_PHYSICAL_BUDGET_CHECK_INTERVAL_MS - now;
		if (forcedWaitMs > 0) {
			if (!state.forcedTimer) {
				state.forcedTimer = setTimeout(() => {
					state.forcedTimer = null;
					kickSessionHistoryDiskBudgetMaintenance({
						...params,
						now: void 0,
						force: true
					});
				}, forcedWaitMs);
				state.forcedTimer.unref?.();
			}
			return;
		}
		state.lastForcedCheckAt = now;
	} else if (now - state.lastCheckAt < PHYSICAL_BUDGET_CHECK_INTERVAL_MS) return;
	state.lastCheckAt = now;
	state.running = true;
	enforceSqliteSessionHistoryDiskBudget({
		...params.agentId ? { agentId: params.agentId } : {},
		storePath: params.storePath,
		mode: maintenance.mode,
		maintenance
	}).then((result) => {
		if (!result) return;
		if (result.removedFiles > 0 || result.removedEntries > 0) log.info("session history disk-budget pass", {
			storePath: params.storePath,
			totalBytesBefore: result.totalBytesBefore,
			totalBytesAfter: result.totalBytesAfter,
			removedFiles: result.removedFiles,
			removedEntries: result.removedEntries,
			maxBytes: result.maxBytes,
			highWaterBytes: result.highWaterBytes,
			elapsedMs: Date.now() - now
		});
		if (result.overBudget && result.totalBytesAfter > result.maxBytes) {
			const firstWarning = state.exhaustedBudgetKey !== budgetKey || state.exhaustedUntil === 0;
			state.exhaustedUntil = Date.now() + EXHAUSTED_PHYSICAL_BUDGET_BACKOFF_MS;
			state.exhaustedBudgetKey = budgetKey;
			state.pendingForce = false;
			if (firstWarning) log.warn("session history disk budget exhausted; automatic checks back off for 30 minutes. Conversation history is kept; raise session.maintenance.maxDiskBytes or move old sessions to cold storage.", {
				storePath: params.storePath,
				totalBytesAfter: result.totalBytesAfter,
				maxBytes: result.maxBytes,
				highWaterBytes: result.highWaterBytes
			});
		} else if (result.totalBytesAfter <= result.maxBytes) {
			state.exhaustedUntil = 0;
			state.exhaustedBudgetKey = null;
		}
	}).catch((error) => {
		log.warn("session history disk-budget sweep failed; retrying on next kick", {
			error,
			storePath: params.storePath
		});
	}).finally(() => {
		state.running = false;
		if (state.pendingForce) {
			state.pendingForce = false;
			kickSessionHistoryDiskBudgetMaintenance({
				...params,
				force: true
			});
		}
	});
}
const SESSION_HISTORY_MAINTENANCE_QUEUES = /* @__PURE__ */ new Map();
/** Extracts historical sessions durably before reclaiming their SQLite rows. */
async function enforceSqliteSessionHistoryDiskBudget(params) {
	return await runQueuedStoreWrite({
		queues: SESSION_HISTORY_MAINTENANCE_QUEUES,
		storePath: params.storePath,
		label: "enforceSqliteSessionHistoryDiskBudget",
		fn: async () => await enforceSessionHistoryMaintenanceSerialized(params)
	});
}
async function enforceSessionHistoryMaintenanceSerialized(params) {
	const { highWaterBytes, maxDiskBytes } = params.maintenance;
	if (maxDiskBytes == null || highWaterBytes == null) return null;
	const initialUsage = await measureSessionPhysicalDiskUsage(params.storePath);
	if (initialUsage.totalBytes <= maxDiskBytes || params.mode === "warn") return createPhysicalBudgetResult({
		totalBytesBefore: initialUsage.totalBytes,
		maxBytes: maxDiskBytes,
		highWaterBytes
	});
	const resolved = resolveSqliteScope({
		...params.agentId ? { agentId: params.agentId } : {},
		sessionKey: "",
		storePath: params.storePath
	});
	const databaseOptions = toDatabaseOptions(resolved);
	const archiveDirectory = resolveSqliteTranscriptArchiveDirectory(resolved);
	const runWriter = async (fn) => await runExclusiveSqliteSessionWrite(resolved, fn);
	await runWriter(async () => reclaimSqliteFreePages(databaseOptions));
	await yieldDiskBudgetTurn();
	let usage = await measureSessionPhysicalDiskUsage(params.storePath);
	let removedEntries = 0;
	let removedFiles = 0;
	if (usage.totalBytes > highWaterBytes) {
		const archiveSweep = await pruneAllSessionTranscriptArchivesToHighWater({
			archiveDirectory,
			databaseOptions,
			highWaterBytes,
			runWriter,
			storePath: params.storePath,
			usage
		});
		removedFiles = archiveSweep.removedFiles;
		usage = archiveSweep.usage;
	}
	// [disk-budget-stall-v1] V keeps conversation history: the disk budget only prunes
	// archives of sessions that were already deleted or reset. When those are gone and
	// the store is still over budget, the pass stops; the caller warns and backs off.
	// OPENCLAW_SESSION_BUDGET_EVICT_HISTORY=1 restores upstream's history eviction.
	const candidates = process.env.OPENCLAW_SESSION_BUDGET_EVICT_HISTORY === "1" ? readHistoricalSessionIds({
		databaseOptions,
		preserveRecentMs: params.maintenance.preserveRecentMs,
		storePath: params.storePath
	}) : [];
	for (const sessionId of candidates) {
		if (usage.totalBytes <= highWaterBytes) break;
		const eviction = await runExclusiveSessionLifecycleMutation({
			scope: params.storePath,
			identities: [sessionId],
			run: async () => {
				const plan = await runExclusiveSqliteSessionWrite(resolved, async () => {
					const database = openOpenClawAgentDatabase(databaseOptions);
					const protectedBeforeArchive = collectCandidateProtectedHistoricalSessionIds({
						database,
						preserveRecentMs: params.maintenance.preserveRecentMs,
						sessionId,
						storePath: params.storePath
					});
					return planSessionStateDeleteIfUnreferenced({
						archiveDirectory,
						archiveTranscript: true,
						database,
						reason: "deleted",
						referencedSessionIds: protectedBeforeArchive,
						sessionId
					});
				});
				if (!plan) return null;
				const materialized = await materializeSessionStateDeletePlans([plan]);
				const committedArchives = await runExclusiveSqliteSessionWrite(resolved, async () => {
					let deleted = false;
					let archivedTranscripts = [];
					runOpenClawAgentWriteTransaction((transactionDb) => {
						const protectedAtDelete = collectCandidateProtectedHistoricalSessionIds({
							database: transactionDb,
							preserveRecentMs: params.maintenance.preserveRecentMs,
							sessionId,
							storePath: params.storePath
						});
						archivedTranscripts = deleteMaterializedSessionStatePlans(transactionDb, materialized, protectedAtDelete);
						const db = getSessionKysely(transactionDb.db);
						deleted = executeSqliteQuerySync(transactionDb.db, db.selectFrom("session_windows").select("session_id").where("session_id", "=", sessionId)).rows.length === 0;
					}, databaseOptions);
					if (!deleted) return null;
					try {
						reclaimSqliteFreePages(databaseOptions);
					} catch {}
					return archivedTranscripts;
				});
				if (!committedArchives) return null;
				return { archivedTranscripts: committedArchives };
			}
		});
		if (!eviction) continue;
		const publishedArchives = await publishSessionStateArchives(resolved, eviction.archivedTranscripts);
		removedEntries += 1;
		emitArchivedTranscriptUpdates(publishedArchives);
		await yieldDiskBudgetTurn();
		usage = await measureSessionPhysicalDiskUsage(params.storePath);
		if (usage.totalBytes > highWaterBytes) {
			const repruned = await pruneAllSessionTranscriptArchivesToHighWater({
				archiveDirectory,
				databaseOptions,
				highWaterBytes,
				runWriter,
				storePath: params.storePath,
				usage
			});
			removedFiles += repruned.removedFiles;
			usage = repruned.usage;
		}
	}
	if (usage.totalBytes > highWaterBytes) {
		const finalPrune = await pruneAllSessionTranscriptArchivesToHighWater({
			archiveDirectory,
			databaseOptions,
			highWaterBytes,
			runWriter,
			storePath: params.storePath,
			usage
		});
		removedFiles += finalPrune.removedFiles;
		usage = finalPrune.usage;
	}
	if (removedEntries > 0) {
		await refreshSqliteSessionPlannerStatisticsBestEffort(resolved, removedEntries);
		usage = await measureSessionPhysicalDiskUsage(params.storePath);
	} else if (removedFiles > 0) usage = await measureSessionPhysicalDiskUsage(params.storePath);
	return createPhysicalBudgetResult({
		totalBytesBefore: initialUsage.totalBytes,
		totalBytesAfter: usage.totalBytes,
		removedEntries,
		removedFiles,
		maxBytes: maxDiskBytes,
		highWaterBytes
	});
}
//#endregion
export { applySessionEntryMaintenance as a, emitCommittedLifecycleIdentityMutations as c, emitSessionIdentityMutation as d, emitSessionLifecycleEvent as f, readSessionLifecycleVersion as g, readSessionIdentityMutationVersion as h, kickSessionHistoryDiskBudgetMaintenance as i, emitCommittedSessionEntryRemovals as l, onSessionLifecycleEvent as m, enforceSqliteSessionHistoryDiskBudget as n, finalizeSessionEntryMaintenancePlansAfterWriterReleaseBestEffort as o, onSessionIdentityMutation as p, inspectSqliteSessionHistoryDiskBudget as r, refreshSqliteSessionPlannerStatisticsBestEffort as s, collectAdmissionProtectedSessionIds as t, emitCommittedSessionIdentityDiff as u };

// Automatic planning is read-only. Revalidate exact entry snapshots at commit.
export function commitPlannedSessionMaintenanceArchives(database, plan) {
  const pending = plan.plannedEntryArchives ?? [];
  const {unchanged} = partitionUnchangedPlannedLifecycleArtifactEntries(database, pending);
  const committedKeys = new Set(unchanged.map(item => item.sessionKey));
  for (const item of unchanged) writeSessionEntry(database, item.sessionKey, item.entry);
  const {plannedEntryArchives, ...committed} = plan;
  return {...committed, archived: unchanged.length,
    ...(plan.archivedWorktrees ? {archivedWorktrees: plan.archivedWorktrees.filter(item => committedKeys.has(item.sessionKey))} : {})};
}
