import { w as resolveStateDir } from "./paths-Dx1CjxA5.js";
import { c as getAgentEventLifecycleGeneration } from "./agent-events-Con5xUCM.js";
import { f as listAgentRunsForSession } from "./agent-run-registry-D84MDeZl.js";
import { i as collectActiveSessionWorkAdmissions, m as isSessionWorkAdmissionTargetActive } from "./session-lifecycle-admission-siUq03Jk.js";
import { Lt as applySessionEntryReplacements } from "./session-accessor-K0XuW6ln.js";
import { n as listActiveEmbeddedRunSessionIds, r as listActiveEmbeddedRunSessionKeys } from "./active-run-projections-rkNbMELs.js";
import { d as hasCurrentProcessOwner, f as mainSessionRecoveryLog, h as resolveRestartRecoveryStorePaths, i as isMainRestartRecoveryCandidate, m as normalizeStringSet, o as normalizeMainSessionRecoveryRunFences, p as normalizeFiniteTimestamp, r as isMainRestartRecoveryAggregateTerminalOnly, s as transitionMainSessionRecovery, u as discoverRestartRecoveryStorePaths } from "./main-session-recovery-state-DPbN9ZVO.js";
import { randomUUID } from "node:crypto";
//#region src/agents/main-session-recovery/main-session-restart-recovery-marking.ts
async function markRecoveryStore(params) {
	return await applySessionEntryReplacements({
		storePath: params.storePath,
		aliasCandidates: params.aliasCandidates,
		statuses: params.statuses,
		requireWriteSuccess: true,
		update: (entries) => {
			const replacements = [];
			const counts = {
				marked: 0,
				skipped: 0
			};
			for (const { sessionKey, entry } of entries) {
				const plan = params.plan(entry, sessionKey);
				if (!plan) continue;
				if (!isMainRestartRecoveryCandidate(entry, sessionKey)) {
					counts.skipped++;
					continue;
				}
				if (plan.action === "retire_terminal") {
					transitionMainSessionRecovery(entry, {
						kind: "observe",
						cycleId: randomUUID(),
						lifecycleGeneration: getAgentEventLifecycleGeneration(),
						sessionKey
					});
					replacements.push({
						sessionKey,
						entry
					});
					counts.skipped++;
					continue;
				}
				if (plan.replaceRuns) entry.restartRecoveryRuns = plan.runs;
				if (plan.forceRestartSafeTools) entry.restartRecoveryForceSafeTools = true;
				transitionMainSessionRecovery(entry, {
					kind: "mark_interrupted",
					cycleId: randomUUID(),
					now: Date.now(),
					...plan
				});
				replacements.push({
					sessionKey,
					entry
				});
				counts.marked++;
			}
			return {
				result: counts,
				replacements
			};
		}
	});
}
async function markRestartAbortedMainSessions(params) {
	const activeRuns = [...params.activeRuns];
	const currentLifecycleGeneration = getAgentEventLifecycleGeneration();
	const result = {
		marked: 0,
		skipped: 0
	};
	const activeAdmissions = collectActiveSessionWorkAdmissions();
	if (activeRuns.length === 0 && activeAdmissions.size === 0) return result;
	const storePaths = /* @__PURE__ */ new Set();
	const stateDir = params.stateDir ?? resolveStateDir(process.env);
	const configs = [params.cfg, ...params.additionalCfgs ?? []].filter(Boolean);
	for (const cfg of configs.length > 0 ? configs : [void 0]) try {
		for (const storePath of await discoverRestartRecoveryStorePaths({
			cfg,
			stateDir
		})) storePaths.add(storePath);
	} catch (err) {
		if (!cfg) throw err;
		mainSessionRecoveryLog.warn(`failed to resolve configured session stores for restart marker: ${String(err)}`);
	}
	for (const storePath of activeAdmissions.keys()) storePaths.add(storePath);
	for (const storePath of storePaths) {
		const storeResult = await markRecoveryStore({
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
				const matchingActiveRuns = activeRuns.filter((run) => run.sessionKey === sessionKey && run.sessionId === entry.sessionId && (entry.status === "running" || run.observedAt === void 0 || normalizeFiniteTimestamp(entry.updatedAt) === void 0 || entry.updatedAt < run.observedAt && run.lifecycleGeneration !== currentLifecycleGeneration) && params.isActiveRun?.(run) !== false);
				const matchedActiveAdmission = isSessionWorkAdmissionTargetActive({
					scope: storePath,
					sessionKey,
					sessionId: entry.sessionId
				});
				if (matchingActiveRuns.length === 0 && !matchedActiveAdmission) return;
				const wasRunning = entry.status === "running";
				const runs = normalizeMainSessionRecoveryRunFences([
					...(entry.restartRecoveryRuns ?? []).filter((run) => run.lifecycleGeneration === currentLifecycleGeneration),
					...listAgentRunsForSession({
						sessionKey,
						sessionId: entry.sessionId
					}),
					...matchingActiveRuns.map(({ runId, lifecycleGeneration }) => ({
						runId,
						lifecycleGeneration
					}))
				]);
				return {
					action: "mark",
					forceRestartSafeTools: matchedActiveAdmission,
					replaceRuns: true,
					resetRuntime: !wasRunning,
					runs
				};
			}
		});
		result.marked += storeResult.marked;
		result.skipped += storeResult.skipped;
	}
	if (result.marked > 0) mainSessionRecoveryLog.warn(`marked ${result.marked} interrupted main session(s) for restart recovery${params.reason ? ` (${params.reason})` : ""}`);
	return result;
}
async function markStartupOrphanedMainSessionsForRecovery(params) {
	const result = {
		marked: 0,
		skipped: 0
	};
	const providedActiveSessionIds = params.activeSessionIds === void 0 ? void 0 : normalizeStringSet(params.activeSessionIds);
	const providedActiveSessionKeys = params.activeSessionKeys === void 0 ? void 0 : normalizeStringSet(params.activeSessionKeys);
	const updatedBeforeMs = normalizeFiniteTimestamp(params.updatedBeforeMs);
	const resolveActiveSessionIds = () => providedActiveSessionIds ?? normalizeStringSet(listActiveEmbeddedRunSessionIds());
	const resolveActiveSessionKeys = () => providedActiveSessionKeys ?? normalizeStringSet(listActiveEmbeddedRunSessionKeys());
	const storePaths = (await resolveRestartRecoveryStorePaths(params)).filter((storePath) => !params.startupCheckedStorePaths?.has(storePath));
	for (const storePath of storePaths) {
		const storeResult = await markRecoveryStore({
			storePath,
			statuses: ["running"],
			plan: (entry, sessionKey) => {
				if (entry.status !== "running" || entry.abortedLastRun === true) return;
				const updatedAt = normalizeFiniteTimestamp(entry.updatedAt);
				if (updatedBeforeMs !== void 0 && updatedAt !== void 0 && updatedAt > updatedBeforeMs) return;
				if (hasCurrentProcessOwner({
					activeSessionIds: resolveActiveSessionIds(),
					activeSessionKeys: resolveActiveSessionKeys(),
					entry,
					sessionKey
				})) return;
				return isMainRestartRecoveryAggregateTerminalOnly(entry) ? { action: "retire_terminal" } : { action: "mark" };
			}
		});
		result.marked += storeResult.marked;
		result.skipped += storeResult.skipped;
	}
	storePaths.forEach((storePath) => params.startupCheckedStorePaths?.add(storePath));
	if (result.marked > 0) mainSessionRecoveryLog.warn(`marked ${result.marked} startup-orphaned main session(s) for restart recovery`);
	return result;
}
//#endregion
export { markStartupOrphanedMainSessionsForRecovery as n, markRestartAbortedMainSessions as t };
