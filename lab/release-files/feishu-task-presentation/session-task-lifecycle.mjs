// Execution ownership is independent of whether a channel presentation exists.
const relay = () => globalThis[Symbol.for('openclaw.v.sessionRelay.host')]?.engine;
export async function finishSessionTaskRun(runId, result, failure) {
  if (!runId) return;
  const status = failure || result?.meta?.error ? 'error' : result?.meta?.aborted ? 'aborted' : 'ok';
  await relay()?.finishExternalRun(runId, status);
}
export function watchSessionTaskContinuation(runId, options) {
  return relay()?.watchRequesterRun(runId, options) ?? null;
}

// Only the admitted parent can inherit the Feishu selection. Keep this at
// the consult boundary, before model/runtime dispatch and independent of cards.
// The SDK has already checked the session lifecycle and model lock here.
const voiceSources = new Set(['voice-product-task', 'talk-realtime-consult', 'talk-realtime-relay-consult']);
const loadModelSdk = () => import('./plugin-sdk/model-session-runtime.js');

function boundVoiceRuntime(params, loadSdk) {
  const { agentRuntime, sessionKey, cfg } = params;
  if (!agentRuntime || !voiceSources.has(params.runIdPrefix) || params.provider || params.model) return agentRuntime;
  const match = /^agent:([^:]+):feishu:(?:group:oc_|(?:direct|dm):ou_)[A-Za-z0-9]+$/u.exec(sessionKey);
  // Public calls have a synthetic storage key and no Feishu binding.
  if (!match || sessionKey.includes(':direct:ou_voicepublic')) return agentRuntime;
  const agentId = params.agentId ?? match[1];
  if (match[1] !== agentId || (params.voiceActor && params.voiceActor.sessionKey !== sessionKey)) {
    throw new Error('Voice task session does not match admission');
  }

  let selection;
  const runtime = Object.create(agentRuntime);
  Object.defineProperty(runtime, 'runEmbeddedAgent', { value: async run => {
    const target = run.sessionTarget;
    if (run.sessionKey !== sessionKey && target?.sessionKey !== sessionKey) return agentRuntime.runEmbeddedAgent(run);
    if (run.sessionKey !== sessionKey || target?.sessionKey !== sessionKey || target.agentId !== agentId ||
        run.agentId !== agentId || !target.storePath || !run.sessionId || target.sessionId !== run.sessionId ||
        (selection && (selection.sessionId !== run.sessionId || selection.storePath !== target.storePath))) {
      throw new Error('Voice task target changed after admission');
    }
    const { storePath, sessionId } = target;
    const modelSdk = await loadSdk();
    run.abortSignal?.throwIfAborted();
    const entry = agentRuntime.session.getSessionEntry({ agentId, sessionKey, storePath, readConsistency: 'latest' });
    if (entry?.sessionId !== sessionId || modelSdk.isModelSelectionLocked(entry)) throw new Error('Voice task session no longer available');
    if (!selection) {
      // With an agent ID the SDK resolves a cleared selection to that
      // agent's default, ignoring the previous run's model and provider.
      const { provider, model } = modelSdk.resolveSessionModelRef(cfg, entry, agentId);
      const options = { provider, model };
      if (entry.thinkingLevel) options.thinkLevel = entry.thinkingLevel;
      if (typeof entry.fastMode === 'boolean' || entry.fastMode === 'auto') options.fastMode = entry.fastMode;
      if (entry.agentRuntimeOverride) options.agentHarnessRuntimeOverride = entry.agentRuntimeOverride;
      selection = { storePath, sessionId, options };
    }
    return agentRuntime.runEmbeddedAgent({ ...run, ...selection.options });
  } });
  return runtime;
}

export async function executeSessionTaskConsult(params, execute, loadSdk = loadModelSdk) {
  const agentRuntime = boundVoiceRuntime(params, loadSdk);
  let runId, sessionId;
  const result = await execute({ ...params, agentRuntime, onRunStarted: info => { runId = info.runId; sessionId = info.sessionId; return params.onRunStarted?.(info); } });
  // Native owners already preserve cancellation, steering and subagent lineage.
  if (result?.provenance?.ownerRunId || !runId) return result;
  const continuation = watchSessionTaskContinuation(runId, { sessionKey: params.sessionKey, sessionId, signal: params.abortSignal,
    onRunStarted: info => params.onResumeRunStarted?.(info) });
  if (!continuation) return result;
  const final = await continuation.promise;
  const text = final.payloads.filter(p => !p.isReasoning && !p.isCommentary && !p.isError).map(p => p.text ?? '').join('\n\n').trim();
  if (!text) throw Error('Session task continuation returned no visible final');
  return { text, provenance: { runId: final.runId, ownerRunId: runId, source: 'canonical_final', role: 'parent' } };
}
