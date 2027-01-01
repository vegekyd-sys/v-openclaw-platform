import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function loadMemoryModule(fakes, memoryOut) {
  const names = [];
  const body = [];
  for (const line of memoryOut.split('\n')) {
    if (line.startsWith('import ')) {
      const named = line.match(/^import \{ (.+) \} from "[^"]+";$/);
      const deflt = line.match(/^import (\w+) from "node:\w+";$/);
      if (named) for (const part of named[1].split(', ')) names.push(part.includes(' as ') ? part.split(' as ')[1] : part);
      else if (deflt) names.push(deflt[1]);
      else assert.match(line, /^import "[^"]+";$/);
      continue;
    }
    if (line.startsWith('export {')) {
      body.push('return { runSessionCompactionIfNeeded, runMemoryFlushIfNeeded, hasAlreadyFlushedForCurrentCompaction };');
      continue;
    }
    body.push(line);
  }
  const values = names.map((name) => (name in fakes ? fakes[name] : (...args) => { throw new Error(`unexpected call to ${name}(${JSON.stringify(args).slice(0, 80)})`); }));
  return new Function(...names, body.join('\n'))(...values);
}

function memoryFakes(overrides = {}) {
  const calls = { verbose: [], incrementCompactionCount: [], compact: [], plan: [], updateSessionEntry: [] };
  const plan = { softThresholdTokens: 4000, forceFlushTranscriptBytes: 2097152, reserveTokensFloor: 20000 };
  const fakes = {
    fs, path, crypto,
    createSubsystemLogger: () => ({ info() {}, warn() {}, debug() {} }),
    createLazyImportLoader: () => ({ load: async () => ({
      compactEmbeddedAgentSession: async (...args) => { calls.compact.push(args[0]); return { ok: true, compacted: false, reason: 'below_threshold' }; },
      truncateOversizedToolResultsInMessages: (messages) => ({ messages }),
    }) }),
    normalizeOptionalString: (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined),
    normalizeLowercaseStringOrEmpty: (v) => (typeof v === 'string' ? v.toLowerCase() : ''),
    logVerbose: (m) => calls.verbose.push(m),
    resolveSandboxRuntimeStatus: () => ({ sandboxed: false, workspaceAccess: 'rw' }),
    isIncognitoSessionKey: () => false,
    resolveEffectiveAgentRuntime: () => 'vlab-worker',
    isCliRuntimeAliasForProvider: () => false,
    isCliProvider: () => false,
    resolvePersistedSessionRuntimeId: () => undefined,
    resolveCliBackendConfig: () => undefined,
    resolveContextTokensForModel: () => 1_000_000,
    resolveContextConfigProviderForRuntime: (p) => p.provider,
    resolveMemoryFlushPlan: (p) => { calls.plan.push(p); return p.nowMs ? null : plan; },
    resolveEffectiveCompactionReserveTokens: () => 20000,
    estimateMessagesTokens: (messages) => messages.reduce((n, m) => n + Math.ceil(String(m.content).length / 4), 0),
    resolveFreshSessionTotalTokens: (e) => (e?.totalTokensFresh === true ? e.totalTokens : undefined),
    readSessionTranscriptActiveStats: () => ({ sizeBytes: overrides.transcriptBytes ?? 3_500_000, eventCount: 400 }),
    readRecentSessionTranscriptActiveEvents: () => [],
    selectSessionTranscriptLeafControlledPath: () => undefined,
    deriveContextPromptTokens: () => undefined,
    resolveBootstrapWarningSignaturesSeen: () => [],
    resolveDefaultAgentId: () => 'makaron',
    isUnscopedSessionKeySentinel: () => false,
    resolveAgentIdFromSessionKey: () => 'makaron',
    resolveSessionStorePathForScope: (p) => p.storePath,
    resolveSessionStorePathCore: () => '/store',
    resolveMergedModelProviderConfig: () => undefined,
    resolveMergedModelProviderModels: () => new Map(),
    normalizeProviderId: (v) => String(v).toLowerCase(),
    normalizeStaticProviderModelId: (_p, v) => v,
    resolveModelExtraParamSources: () => ({ defaultParams: {}, modelParams: {} }),
    resolveOpenAIResponsesServerCompactionPlan: () => ({ enabled: false, threshold: undefined }),
    resolveAnthropicServerCompactionPlan: () => ({ enabled: false }),
    parseNonNegativeByteSize: (v) => (typeof v === 'number' ? v : undefined),
    incrementCompactionCount: async (p) => { calls.incrementCompactionCount.push(p); return 1; },
    updateSessionEntry: async (...args) => { calls.updateSessionEntry.push(args); return undefined; },
    isBenignCompactionSkipResult: (r) => !r.compacted,
    ...overrides.fakes,
  };
  return { fakes, calls };
}

const followupRun = (prompt = '帮我看下这个') => ({ prompt, run: { agentId: 'makaron', sessionId: 's1', sessionKey: 'agent:makaron:feishu:dm:u1', provider: 'provider-a', model: 'model-a', workspaceDir: '/ws', config: {} } });
const entry = (over = {}) => ({ sessionId: 's1', totalTokens: 300_000, totalTokensFresh: true, compactionCount: 0, ...over });
const baseParams = (over = {}) => ({ cfg: { agents: { defaults: { compaction: {} } } }, followupRun: followupRun(), promptForEstimate: followupRun().prompt, sessionEntry: entry(), sessionStore: {}, sessionKey: 'agent:makaron:feishu:dm:u1', storePath: '/store', isHeartbeat: false, ...over });

export { baseParams, entry, followupRun, loadMemoryModule, memoryFakes };
