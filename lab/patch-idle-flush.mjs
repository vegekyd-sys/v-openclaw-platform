import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const name = 'agent-runner.runtime-CAdsMsQt.js';
export const before = '94b1522e19098deddd841ce1816b8ce63e45e50c38cddf5b40615aa976d2f0ab';
export function patch(source) {
  assert.equal(createHash('sha256').update(source).digest('hex'), before);
  function after(anchor, text) {
    assert.equal(source.split(anchor).length, 2, anchor);
    source = source.replace(anchor, anchor + text);
  }
  after('if (compactionCount !== void 0 && sessionKey) activeSessionEntry = activeSessionStore?.[sessionKey] ?? activeSessionEntry;', `
	// idle-flush-1217: only a persisted compaction of this successful Codex turn.
	if (compactionCount !== void 0 && sessionKey && execution.status === "ok" && !isHeartbeat && !fallbackExhausted && !preserveUserFacingSessionState && storePath && operation && authorize?.() && latestCompaction?.target.sessionKey === sessionKey && latestCompaction.target.storePath === storePath && latestCompaction.target.sessionId === followupRun.run.sessionId && runResult.meta?.agentMeta?.agentHarnessId === "codex") {
		schedulePostCompactionMemoryFlush({
			cfg, followupRun, defaultModel, sessionKey, storePath, replyOperation: operation,
			runtimePolicySessionKey: followupRun.run.runtimePolicySessionKey,
			isHeartbeat, sessionCtx, resolvedVerboseLevel
		}, compactionCount, latestCompaction.target.lifecycleRevision);
	}`);
  after('//#region memory-flush-defer-v1', `
function schedulePostCompactionMemoryFlush(ctx, count, lifecycleRevision) {
	const pending = deferredMemoryFlushJobs.get(ctx.sessionKey);
	if (!isPreReplyMemoryFlushDeferralEnabled() || (pending && !pending.ctx.afterCompaction)) return;
	const afterCompaction = { sessionId: ctx.followupRun.run.sessionId, count, lifecycleRevision };
	scheduleDeferredMemoryFlush({ ...ctx, afterCompaction }, resolveDeferredMemoryFlushIdleMs());
}`);
  after('if (!sessionEntry?.sessionId) return "no-session";', `
	const cycle = ctx.afterCompaction;
	if (cycle && (sessionEntry.sessionId !== cycle.sessionId || sessionEntry.lifecycleRevision !== cycle.lifecycleRevision || sessionEntry.compactionCount !== cycle.count || sessionEntry.agentHarnessId !== "codex")) return "stale-cycle";`);
  return source;
}
