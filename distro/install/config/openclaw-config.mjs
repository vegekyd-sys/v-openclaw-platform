#!/usr/bin/env node
// openclaw.json for an installed V distro (distro/CONTRACT.md section 4).
//
//   node config/openclaw-config.mjs --profile standalone|sandbox --release-dir <dir>
//        [--env-file <install.env>]... [--state-dir <dir>] [--workspace <dir>]
//
// Writes JSON to stdout. Secrets are written only as ${NAME} references that
// OpenClaw resolves from the service environment; this file reads the
// environment only to decide whether an optional provider or channel is set up.
// Based on production V's live config (2026-11-27) and Mirror V's v-config.mjs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROFILES = ['standalone', 'sandbox'];
export const MODEL_PRESETS = ['deepseek', 'vercel'];

/** KEY=VALUE lines; '#' comments; optional surrounding quotes. */
export function parseEnvFile(text) {
  const env = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) env[key] = value;
  }
  return env;
}

const ref = (name) => `\${${name}}`;

// V's DeepSeek models (models.providers.deepseek on V, 2026-11-27).
const deepseekModel = (id, name, input = ['text', 'image']) => ({
  id, name, reasoning: true, input,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 980000, maxTokens: 64000, api: 'openai-completions',
  compat: { supportsUsageInStreaming: true, supportsReasoningEffort: true, maxTokensField: 'max_tokens', thinkingFormat: 'deepseek' },
});

function modelSetup(preset, env, codex) {
  if (preset === 'deepseek') {
    const models = {
      'deepseek/deepseek-flash': { alias: 'deepseek', agentRuntime: { id: 'vlab-worker' }, params: { thinking: 'high' } },
      ...(codex ? { 'deepseek/vds-deepseek-flash': { alias: 'vds', agentRuntime: { id: 'codex' }, params: { thinking: 'high', codexAppServerRuntimeModel: 'deepseek-flash' } } } : {}),
    };
    return {
      providers: {
        deepseek: {
          baseUrl: 'https://api.deepseek.com/v1', apiKey: ref('DEEPSEEK_API_KEY'), api: 'openai-completions', timeoutSeconds: 90,
          agentRuntime: { id: 'vlab-worker' },
          models: [
            deepseekModel('deepseek-flash', 'DeepSeek V4.1 Flash'),
            ...(codex ? [deepseekModel('vds-deepseek-flash', 'DeepSeek V4.1 Flash (Codex vds alias)')] : []),
          ],
        },
      },
      // As on V: DeepSeek Flash through the Codex harness (/vds), falling back to the Worker pool.
      model: codex ? { primary: 'deepseek/vds-deepseek-flash', fallbacks: ['deepseek/deepseek-flash'] } : { primary: 'deepseek/deepseek-flash' },
      models,
      fastModel: 'deepseek/deepseek-flash',
      // web_search / web_fetch on DeepSeek, as on V: the 'deepseek' provider comes from V's own
      // v-deepseek-web plugin (shipped in vplugins/), not from core; without it the config is invalid.
      pluginIds: ['deepseek', 'v-deepseek-web'],
      webProvider: 'deepseek',
    };
  }
  if (preset === 'vercel') {
    // Vercel AI Gateway (OpenAI-compatible). Worker pool only: the Codex harness
    // talks to DeepSeek's own Responses API.
    const id = env.V_MODEL_ID || 'deepseek/deepseek-v4.1-flash-1017-ultrafast';
    return {
      providers: {
        aigw: {
          baseUrl: 'https://ai-gateway.vercel.sh/v1', apiKey: ref('AI_GATEWAY_API_KEY'), api: 'openai-completions', timeoutSeconds: 90,
          agentRuntime: { id: 'vlab-worker' },
          models: [{
            id, name: `${id} (Vercel AI Gateway)`, reasoning: true, input: ['text', 'image'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 980000, maxTokens: 64000, api: 'openai-completions',
            compat: { supportsUsageInStreaming: true, supportsReasoningEffort: true, maxTokensField: 'max_tokens' },
          }],
        },
      },
      model: { primary: `aigw/${id}` },
      models: { [`aigw/${id}`]: { agentRuntime: { id: 'vlab-worker' }, params: { thinking: 'high' } } },
      fastModel: `aigw/${id}`,
      pluginIds: [],
      webProvider: null,
    };
  }
  throw new Error(`V_MODEL_PRESET must be one of ${MODEL_PRESETS.join(', ')}`);
}

// V's /vcodex (openclaw.json on V, 2026-12-02): GPT-6.2 Sol through the Codex app-server, thinking high.
// The provider has no baseUrl or key: the owner's ChatGPT sign-in (`openclaw models auth login`) is an OpenClaw
// auth profile, and the codex plugin hands its tokens to the app-server without writing them to disk.
// 6.2 is not in the bundled catalogue, so the model row is written out as on V (docs/gpt62-sol-astra-20261118.md).
export const VCODEX_MODEL = 'openai/gpt-6.2-sol';
export function vcodexSetup() {
  return {
    provider: {
      models: [{
        id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', api: 'openai-chatgpt-responses', reasoning: true, input: ['text', 'image'],
        cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, contextWindow: 500000, contextTokens: 272000, maxTokens: 128000,
        compat: { supportsReasoningEffort: true, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      }],
    },
    models: { [VCODEX_MODEL]: { alias: 'vcodex', agentRuntime: { id: 'codex' }, params: { thinking: 'high' } } },
  };
}

// Who may talk to the bot (install.env V_ACCESS). Owner commands (commands.ownerAllowFrom) and the
// owner-only core tools (cron, gateway, computer, ...) stay the owner's in every mode.
export const ACCESS_MODES = ['open', 'owner'];

/** V_ACCESS: open (default, as on V: colleagues may DM it and talk to it in groups) or owner (only the owner). */
export function accessMode(env) {
  const raw = String(env?.V_ACCESS ?? '').trim().toLowerCase();
  if (!raw) return 'open';
  if (!ACCESS_MODES.includes(raw)) throw new Error(`V_ACCESS must be one of ${ACCESS_MODES.join(', ')}`);
  return raw;
}

/**
 * channels.feishu access keys. Both modes need the owner's open_id: without it the first DM pairs
 * (`v-ctl pair`) and groups stay off, so nobody else can become the owner by writing first.
 *  - open: V's own policy (2026-12-01): DMs from anyone (dmPolicy open + allowFrom "*"), every group
 *    and every sender in it without an @ (groupPolicy open + groupAllowFrom "*"); AGENTS.md's group
 *    and "people other than the owner" rules decide when to answer and what never to use for them.
 *  - owner: only the owner, in DMs and in groups. In this plugin groupAllowFrom gates group chat ids
 *    and groupSenderAllowFrom gates senders, so: groups open, senders = the owner.
 */
export function feishuAccess(ownerOpenId, mode = 'open') {
  if (!ownerOpenId) return { dmPolicy: 'pairing', groupPolicy: 'disabled', requireMention: true };
  if (mode === 'owner') return { dmPolicy: 'allowlist', allowFrom: [ownerOpenId], groupPolicy: 'open', groupSenderAllowFrom: [ownerOpenId], requireMention: false };
  return { dmPolicy: 'open', allowFrom: ['*'], groupPolicy: 'open', groupAllowFrom: ['*'], requireMention: false };
}

/**
 * @param {object} o
 * @param {'standalone'|'sandbox'} o.profile
 * @param {string} o.releaseDir   /opt/v/current (stable path, not the versioned one)
 * @param {string} o.stateDir     ~/.openclaw
 * @param {string} o.workspace
 * @param {Record<string,string>} o.env  install.env + secrets.env merged; values are only tested for presence
 * @param {string|null} [o.codexCommand] native codex binary, when the codex CLI is installed
 * @param {string|null} [o.claudeCommand] Claude Code, when the release installed it (/vcc)
 * @param {string} [o.etcDir]     /etc/v (desktop handoff admin token)
 */
/** install.env V_GEMINI_BASE_URL: an https relay for the Gemini API, or null. */
export function geminiRelay(env) {
  const v = String(env?.V_GEMINI_BASE_URL ?? '').trim().replace(/\/+$/, '');
  if (!v) return null;
  if (!/^https:\/\/[^\s/]+(\/\S*)?$/.test(v)) throw new Error('V_GEMINI_BASE_URL must be an https URL');
  return v;
}

/**
 * Two agents behind one Feishu app (install.env V_DUAL_AGENT=1), as Mirror V runs for Meorient
 * (v-for-meorient / v-for-meorient-management, 2026-12-09): the agent that was there stays and becomes
 * the staff agent (same id, workspace, sessions, cron jobs); a management agent is added for the owner
 * and the people listed in V_MANAGEMENT_ALLOW_FROM. Its own DMs and the groups in V_MANAGEMENT_GROUPS
 * route to it (`bindings`, as on V); everything else stays with the staff agent.
 * The staff agent is never root: its exec runs on a local node host as STAFF.user (vctl staff-*),
 * its file tools stay in its workspace. It has /vds and the Worker pool (with exec on a node, Codex's
 * own shell is hidden and Codex gets node_exec), not /vcodex or /vcc: those run on the owner's accounts.
 */
export const MANAGEMENT_ID = 'management';
export const STAFF = Object.freeze({ user: 'v-staff', home: '/home/v-staff', nodeName: 'V staff exec' });
// Tools the staff agent never gets: host and Gateway control, other sessions and agents, the owner's
// devices and desktop, secrets, conversations outside its own, and anything writing global skills.
export const STAFF_DENY = Object.freeze([
  'gateway', 'cron', 'nodes', 'elevated', 'openclaw', 'secrets',
  // sessions_spawn: agentToAgent.allow has to list both agents (requester and target must match), so a
  // staff session could otherwise start a management one.
  'sessions', 'sessions_list', 'sessions_history', 'sessions_search', 'sessions_send', 'sessions_spawn', 'subagents', 'agents_list',
  'conversations_list', 'conversations_send', 'conversations_turn',
  'desktop_handoff_request', 'desktop_handoff_status', 'desktop_handoff_end', 'computer', 'mobile_ui',
  'codex_plugins', 'skill_workshop', 'dashboard', 'terminal', 'portal',
  'file_fetch', 'dir_fetch', 'dir_list', 'file_write',
]);
const idList = (raw, re, name) => {
  const list = String(raw ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const x of list) if (!re.test(x)) throw new Error(`${name}: "${x}" does not look like ${re === OPEN_ID ? 'ou_...' : 'oc_...'}`);
  return [...new Set(list)];
};
const OPEN_ID = /^ou_[0-9a-zA-Z]+$/;
const CHAT_ID = /^oc_[0-9a-zA-Z]+$/;

/** null unless V_DUAL_AGENT=1; then who and which groups the management agent serves. */
export function dualAgent(env, ownerOpenId = '') {
  if (String(env?.V_DUAL_AGENT ?? '').trim() !== '1') return null;
  const people = idList(env.V_MANAGEMENT_ALLOW_FROM, OPEN_ID, 'V_MANAGEMENT_ALLOW_FROM');
  if (ownerOpenId && !people.includes(ownerOpenId)) people.unshift(ownerOpenId);
  return {
    people,
    groups: idList(env.V_MANAGEMENT_GROUPS, CHAT_ID, 'V_MANAGEMENT_GROUPS'),
    name: String(env.V_MANAGEMENT_AGENT_NAME || '').trim() || `${env.V_AGENT_NAME || 'V'} 管理版`,
  };
}

/** The management agent's routes: its people's DMs and its groups on the default Feishu account. */
export function managementBindings(dual) {
  const route = (kind, id, comment) => ({ type: 'route', agentId: MANAGEMENT_ID, comment, match: { channel: 'feishu', accountId: 'default', peer: { kind, id } } });
  return [...dual.people.map((id) => route('direct', id, 'management: DM')), ...dual.groups.map((id) => route('group', id, 'management: group'))];
}

/** install.env V_UNREACHABLE: comma-separated service names preflight could not reach. */
export const unreachableServices = (env) => new Set(String(env?.V_UNREACHABLE ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));

// V's /vcc (openclaw.json on V, 2026-12-02): Claude Opus 5.5 through OpenClaw's claude-cli backend
// (Claude Code, found on PATH as /opt/v/bin/claude), thinking high. No anthropic provider row and no
// contextTokens: with either, Opus 5.5 lost its thinking metadata (docs/experiments/vcc-compact-window.md).
// The sign-in belongs to Claude Code itself (`claude auth login`), not to OpenClaw.
export const VCC_MODEL = 'anthropic/claude-opus-5-5';
export const vccModels = () => ({ [VCC_MODEL]: { alias: 'vcc', agentRuntime: { id: 'claude-cli' }, params: { thinking: 'high' } } });

/**
 * Claude Code's own user settings for the service user (~/.claude/settings.json, env keys merged in),
 * as on V (scripts/configure-v-claude-code-compact-window.mjs, #341): the 900k compaction window.
 * OpenClaw clears this name from the claude process's environment, so a Gateway env line would not
 * reach it; Claude Code reads its settings file itself.
 */
export const CLAUDE_CODE_SETTINGS_ENV = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '900000' };

export function createConfig(o) {
  if (!PROFILES.includes(o.profile)) throw new Error(`profile must be one of ${PROFILES.join(', ')}`);
  const env = o.env ?? {};
  const has = (k) => typeof env[k] === 'string' && env[k].length > 0;
  const preset = env.V_MODEL_PRESET || 'deepseek';
  // The Codex harness carries /vds (DeepSeek preset) and /vcodex (the owner's ChatGPT login).
  const vds = preset === 'deepseek' && !!o.codexCommand;
  // As on V: /vcodex whenever the Codex CLI is there, /vcc whenever Claude Code is.
  const vcodex = !!o.codexCommand;
  const vcc = !!o.claudeCommand;
  const codex = vds || vcodex;
  const m = modelSetup(preset, env, vds);
  // DeepSeek (/vds and the Worker pool) only: /vcodex and /vcc run on the owner's own accounts.
  const ownModels = Object.keys(m.models);
  if (vcodex) {
    const vc = vcodexSetup();
    m.providers.openai = vc.provider;
    Object.assign(m.models, vc.models);
    m.pluginIds = [...m.pluginIds, 'openai'];
  }
  if (vcc) {
    Object.assign(m.models, vccModels());
    m.pluginIds = [...m.pluginIds, 'anthropic'];
  }
  const standalone = o.profile === 'standalone';
  const feishu = standalone && has('FEISHU_APP_ID') && has('FEISHU_APP_SECRET');
  const ownerOpenId = env.V_OWNER_FEISHU_OPEN_ID || '';
  if (ownerOpenId && !/^ou_[0-9a-zA-Z]+$/.test(ownerOpenId)) throw new Error('V_OWNER_FEISHU_OPEN_ID must look like ou_...');
  const access = accessMode(env);
  // Services preflight found unreachable from this machine (install.env V_UNREACHABLE=google,xai):
  // their key, if given, is left unused so V does not keep failing on them.
  const unreachable = unreachableServices(env);
  // V_GEMINI_BASE_URL: a relay for the Gemini API (e.g. https://<relay>/v1beta) on a machine Google
  // does not serve; memory search goes through it even when preflight found google unreachable.
  const geminiBaseUrl = geminiRelay(env);
  const embeddings = has('GOOGLE_API_KEY') && (!unreachable.has('google') || !!geminiBaseUrl);
  const xai = has('XAI_API_KEY') && !unreachable.has('xai');
  const maxWorkers = Math.max(1, Math.min(48, Number(env.V_WORKERS_MAX || 4) || 4));
  const plugin = (p) => path.join(o.releaseDir, p);

  if (xai) {
    m.providers.xai = {
      baseUrl: 'https://api.x.ai/v1', apiKey: ref('XAI_API_KEY'), api: 'openai-responses',
      models: [{ id: 'grok-4.7', name: 'Grok 4.7', reasoning: true, input: ['text', 'image'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 500000, maxTokens: 64000 }],
    };
  }

  const pluginAllow = [
    'vlab-agent-worker-isolation', 'v-session-relay', 'memory-core', ...m.pluginIds,
    ...(codex ? ['codex'] : []), ...(feishu ? ['feishu'] : []), ...(embeddings ? ['google'] : []), ...(xai ? ['xai'] : []),
    'browser', 'document-extract', 'web-readability', 'file-transfer',
    // As on V (openclaw.json, 2026-12-03): the owner's other computers join as OpenClaw nodes
    // (device-pair: join codes and `openclaw connect`), and the computer tool drives a node's screen.
    ...(standalone ? ['device-pair', 'cua-computer'] : []),
  ];
  // Only V's own plugins load by path. Official plugins (feishu, codex, providers) must
  // come from OpenClaw's own npm install: a path-loaded copy has origin "config" and the
  // feishu channel is then refused its ingress queue. The installer lays V's bytes over them.
  const loadPaths = [plugin('plugins/worker'), plugin('plugins/session-relay'), ...(m.webProvider === 'deepseek' ? [plugin('plugins/deepseek-web')] : [])];

  const cfg = {
    gateway: {
      mode: 'local', bind: 'loopback', port: Number(env.V_GATEWAY_PORT || 18789),
      auth: { mode: 'token', token: ref('OPENCLAW_GATEWAY_TOKEN') },
      // V's trustedProxies: cloudflared reaches the Gateway on 127.0.0.1 with X-Forwarded-For. Trusting it
      // attributes those connections to the real client (remote, so a new node always waits for approval);
      // without it the Gateway refuses them (proxy_attribution_required).
      ...(standalone ? { trustedProxies: ['127.0.0.1/32'] } : {}),
      http: { endpoints: { responses: { enabled: true } } },
      // A sandbox never hot-reloads: the Portal rewrites the file and restarts on its own terms,
      // and a reload here closes the Worker pool for good (V, 2026-09-20).
      ...(standalone ? {} : { reload: { mode: 'off' } }),
    },
    models: { mode: 'merge', providers: m.providers },
    agents: {
      defaults: {
        workspace: o.workspace,
        model: m.model,
        models: m.models,
        modelPolicy: { allow: Object.keys(m.models) },
        // Image understanding on DeepSeek Flash (Tianyi, 2026-11-28; V itself uses grok): no extra key needed.
        // xAI, when its key is there, is only the fallback.
        imageModel: { primary: m.fastModel, ...(xai ? { fallbacks: ['xai/grok-4.7'] } : {}) },
        thinkingDefault: 'high',
        typingMode: 'instant',
        reasoningDefault: 'off',
        maxConcurrent: 8,
        // As on V: no heartbeat runs, and heartbeat-delivered system events (a node command's completion
        // receipt) stay internal instead of reaching the owner with OpenClaw's "First heartbeat alert" tip.
        heartbeat: { every: '0m', target: 'none' },
        contextPruning: { mode: 'cache-ttl', ttl: '1m' },
        // V's compaction: the Worker plugin's quality-checked provider, one retry when the summary fails its check.
        compaction: { mode: 'safeguard', keepRecentTokens: 8000, recentTurnsPreserve: 3, midTurnPrecheck: { enabled: true }, timeoutSeconds: 360, model: m.fastModel, notifyUser: true, provider: 'versa-fast-quality-v1', qualityGuard: { enabled: true, maxRetries: 1 } },
        subagents: { maxConcurrent: 8, runTimeoutSeconds: 21600, announceTimeoutMs: 21600000 },
        modelSelectionScope: 'session',
      },
      // 2026.9.1 keys agents by id (agents.list is migrated on every start, with a warning).
      // The id stays makaron: V's Worker plugin falls back to it and a Heartbeat stream guard
      // matches agent:makaron:cron:*. What people see (the Feishu card footer) is identity.name.
      entries: { [o.agentId ?? 'makaron']: { workspace: o.workspace, identity: { name: env.V_AGENT_NAME || 'V' } } },
    },
    memory: {
      search: embeddings
        ? { provider: 'gemini', model: 'gemini-embedding-2-preview', outputDimensionality: 3072, fallback: 'none', sources: ['memory'], remote: { apiKey: ref('GOOGLE_API_KEY'), ...(geminiBaseUrl ? { baseUrl: geminiBaseUrl } : {}) }, store: { fts: { tokenizer: 'trigram' } } }
        : { provider: 'none', fallback: 'none', sources: ['memory'], store: { fts: { tokenizer: 'trigram' } } },
    },
    session: {
      dmScope: 'per-channel-peer',
      maintenance: { mode: 'enforce', pruneAfter: '30d', maxEntries: 2000, maxDiskBytes: '16gb' },
      reset: { mode: 'idle', idleMinutes: 43200 },
    },
    messages: {
      visibleReplies: 'automatic',
      groupChat: { historyLimit: 50, visibleReplies: 'automatic' },
      queue: { mode: 'steer', cap: 20, drop: 'summarize', debounceMsByChannel: { feishu: 1000 } },
    },
    commands: {
      native: 'auto', nativeSkills: 'auto', restart: true,
      ...(feishu && ownerOpenId ? { ownerAllowFrom: [`feishu:${ownerOpenId}`] } : {}),
    },
    tools: {
      profile: 'full',
      // A sandbox has no channel to answer an approval or a detached result on (Mirror V's list).
      // `message` too: with no channel the agent's message tool posts to internal-ui and the
      // image or text is lost (Mirror V, 2026-11-27). Standalone has Feishu and keeps it.
      // portal (core) only mounts a local port into this machine's Control UI Portals: the owner never
      // sees that page, and the agent took it for a shareable link. V does not use it either.
      // terminal: a customer machine has no operator-opened shared terminal; the agent uses exec. A first
      // call to terminal fails and the run is then recorded as failed although it recovered (2026-11-28 02:30, 20:00).
      deny: standalone ? ['portal', 'terminal'] : ['gateway', 'cron', 'ask_user', 'sessions_yield', 'message', 'image_generate', 'video_generate', 'music_generate', 'portal'],
      sessions: { visibility: 'all' },
      web: m.webProvider ? { search: { enabled: true, provider: m.webProvider }, fetch: { provider: m.webProvider } } : { search: { enabled: true } },
      elevated: { enabled: false },
      // One owner's own machine: no approval prompt the channel could not answer.
      // host auto is V's (V leaves tools.exec unset): this machine unless a call names host=node, one of the
      // owner's other computers; a hard 'gateway' refuses host=node and hides Codex's node_exec.
      exec: { host: 'auto', security: 'full', ask: 'off' },
    },
    // As on V: Skill Workshop applies approved proposals itself, but never runs its own review on a
    // timer (autonomous off); with it on, V Clone's reviews failed on over-long skill descriptions.
    skills: { install: { nodeManager: 'npm' }, workshop: { approvalPolicy: 'auto', maxSkillBytes: 100000, autonomous: { mode: 'off' } } },
    plugins: {
      enabled: true,
      allow: pluginAllow,
      load: { paths: loadPaths },
      entries: {
        'memory-core': { enabled: true, config: { dreaming: { enabled: false } } },
        ...Object.fromEntries(m.pluginIds.map((id) => [id, { enabled: true }])),
        ...(embeddings ? { google: { enabled: true } } : {}),
        ...(xai ? { xai: { enabled: true } } : {}),
        ...(feishu ? { feishu: { enabled: true } } : {}),
        ...(standalone ? { 'cua-computer': { enabled: true }, 'device-pair': devicePairEntry(env) } : {}),
        ...(codex ? { codex: { enabled: true, config: { codexPlugins: { enabled: false }, codexDynamicToolsLoading: 'searchable', codexDynamicToolsExclude: ['openclaw'], appServer: { mode: 'yolo', serviceTier: 'priority', approvalPolicy: 'never', sandbox: 'danger-full-access', command: o.codexCommand } } } } : {}),
        'v-session-relay': { enabled: true, config: { workerGuard: true, ...(env.V_OWNER_NAME ? { ownerName: env.V_OWNER_NAME } : {}) } },
        'vlab-agent-worker-isolation': {
          enabled: true,
          config: {
            minWorkers: 1, maxWorkers, sessionsPerWorker: 3,
            idleTimeoutMs: 180000, requestTimeoutMs: 600000, requestStallTimeoutMs: 120000, gatewayOwnedToolTimeoutMs: 310000,
            fastCompactionModel: m.fastModel,
            fastCompactionMaxInputChars: 420000, fastCompactionMaxOutputTokens: 12000, fastCompactionMaxQualityRetries: 1,
            workerConfigPath: path.join(o.stateDir, 'worker-openclaw.json'),
            gatewayConfigPath: path.join(o.stateDir, 'openclaw.json'),
            nativeRequestTimeoutMs: 21600000,
          },
        },
      },
    },
  };
  if (feishu) {
    // V's channels.feishu: one owner, websocket, streaming card, no tool groups; who may write: feishuAccess.
    cfg.channels = {
      feishu: {
        enabled: true, appId: ref('FEISHU_APP_ID'), appSecret: ref('FEISHU_APP_SECRET'),
        domain: env.FEISHU_DOMAIN === 'lark' ? 'lark' : 'feishu', connectionMode: 'websocket',
        ...feishuAccess(ownerOpenId, access),
        streaming: { mode: 'partial', block: { enabled: false } },
        reactionNotifications: 'own', typingIndicator: true, resolveSenderNames: true,
        // As V: take group messages from other bots that @ this bot (A2A). Without it the Gateway logs
        // "dropping bot message … (allowBots=false)" and V's @ never reaches the customer agent (车脉 12-14).
        // Self-authored messages and bot loops stay dropped; owner-only groups still admit only the owner.
        allowBots: true,
        capabilities: ['inlineButtons'], renderMode: 'auto',
        tools: { doc: false, chat: false, wiki: false, drive: false, perm: false, scopes: false, bitable: false },
        actions: { reactions: true },
      },
    };
  }
  const prefix = path.dirname(o.releaseDir);

  // Voice messages become text the way V does it: a CLI media model that calls Volcengine
  // BigASR Flash (install/lib/v-asr-volcengine.mjs). No key, no audio transcription.
  if (has('VOLCENGINE_API_KEY')) {
    cfg.tools.media = {
      audio: { enabled: true, timeoutSeconds: 60, maxBytes: 26214400, maxChars: 8000, language: 'zh', echoTranscript: false },
      models: [{ type: 'cli', command: path.join(prefix, 'node/current/bin/node'), args: [plugin('install/lib/v-asr-volcengine.mjs'), '{{MediaPath}}'], timeoutSeconds: 60, language: 'zh', capabilities: ['audio'] }],
    };
  }

  // Night Shift, only when its service is known: the Gateway's workboard (bundled with core) and
  // V's nightshift-feishu plugin, which turns Feishu review-card clicks into calls to the service.
  if (has('V_NIGHTSHIFT_URL')) {
    let url;
    try { url = new URL(env.V_NIGHTSHIFT_URL); } catch { throw new Error('V_NIGHTSHIFT_URL must be a URL such as http://127.0.0.1:24879'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('V_NIGHTSHIFT_URL must use http or https');
    pluginAllow.push('workboard', 'nightshift-feishu');
    loadPaths.push(plugin('plugins/nightshift-feishu'));
    cfg.plugins.entries.workboard = { enabled: true };
    cfg.plugins.entries['nightshift-feishu'] = { enabled: true, config: { baseUrl: env.V_NIGHTSHIFT_URL } };
  }

  // Desktop takeover and computer use (V's v-desktop-handoff + cua node), only when asked for:
  // headed Chrome on the host display :99, the share-link plugin, and the computer tool.
  if (env.V_DESKTOP === '1') {
    const desktopState = path.join(o.stateDir, 'desktop');
    cfg.desktop = { host: { enabled: true, port: 5900, passwordFile: path.join(desktopState, 'vnc-password.txt') } };
    cfg.browser = {
      defaultProfile: 'openclaw', headless: false, noSandbox: true, tabCleanup: { enabled: true },
      extraArgs: ['--window-position=0,0', '--window-size=1280,760'],
      ssrfPolicy: { allowedHostnames: ['localhost', '127.0.0.1'] },
    };
    pluginAllow.push('v-desktop-handoff');
    if (!pluginAllow.includes('cua-computer')) pluginAllow.push('cua-computer');
    loadPaths.push(plugin('plugins/desktop-handoff'));
    cfg.plugins.entries['cua-computer'] = { enabled: true };
    cfg.plugins.entries['v-desktop-handoff'] = {
      enabled: true, hooks: { allowConversationAccess: true },
      config: {
        adminUrl: 'http://127.0.0.1:23951',
        adminTokenFile: path.join(o.etcDir ?? '/etc/v', 'desktop-handoff', 'admin-token'),
        openclawCommand: path.join(prefix, 'bin', 'openclaw'),
        // A control link is a bearer link: for a customer it goes to the owner's DM only.
        controlAnywhere: false,
        ...(feishu && ownerOpenId ? { controlAnywhereActors: [`feishu:${ownerOpenId}`] } : {}),
      },
    };
  }
  // computer as on V: V's own desktop (V_DESKTOP=1) or a node's screen; the tool shows up only when
  // a connected node can take screenshots and act. Owner-only in core.
  if (standalone || env.V_DESKTOP === '1') cfg.tools.alsoAllow = ['computer'];

  // V Browser (V_BROWSER=1): the owner's own Chrome through the V Browser extension, the same plugins
  // and profiles as V's openclaw.json (the Worker config is derived from this one). Standalone only:
  // it needs a trusted channel sender, which a sandbox does not have.
  if (standalone && env.V_BROWSER === '1') {
    const links = vbrowserLinks(env);
    cfg.browser = cfg.browser ?? {};
    const allowed = new Set(cfg.browser.ssrfPolicy?.allowedHostnames ?? []);
    allowed.add(VBROWSER.cdpHost);
    cfg.browser.ssrfPolicy = { ...(cfg.browser.ssrfPolicy ?? {}), allowedHostnames: [...allowed] };
    cfg.browser.profiles = { ...(cfg.browser.profiles ?? {}), ...vbrowserProfiles(vbrowserSlots(env)) };
    pluginAllow.push('v-browser-device', 'v-browser-fill');
    loadPaths.push(plugin('plugins/v-browser-device'), plugin('plugins/v-browser-fill'));
    cfg.plugins.entries['v-browser-device'] = {
      enabled: true, hooks: { allowConversationAccess: true },
      config: {
        brokerUrl: `http://127.0.0.1:${VBROWSER.adminPort}`,
        adminTokenFile: path.join(o.etcDir ?? '/etc/v', 'vbrowser', 'broker-admin-token'),
        profilePrefix: 'vbrowser-', leaseTtlMs: 300000, pairingTtlMs: 600000,
        // Always set: the plugin's own default is V's install page.
        installUrl: links.installUrl,
        autoAcquireSingleDevice: false,
        // Each channel sender is its own principal (feishu:<open_id>): everyone who can talk to this
        // instance pairs their own Chrome. Aliases only join several identities of one person.
        ...(vbrowserAliases(env) ? { principalAliases: vbrowserAliases(env) } : {}),
        // One-click pairing links through the central page (default); V_BROWSER_PAIR_PAGE_URL= (empty)
        // gives bare codes to paste. The plugin falls back to the Broker's pairingUrl, which is empty too then.
        ...(vbrowserPairPage(env) ? { pairPageUrl: vbrowserPairPage(env) } : {}),
      },
    };
    cfg.plugins.entries['v-browser-fill'] = { enabled: true };
  }

  const dual = dualAgent(env, ownerOpenId);
  if (dual) {
    if (!standalone || !feishu) throw new Error('V_DUAL_AGENT=1 needs the standalone profile and the Feishu app (FEISHU_APP_ID, FEISHU_APP_SECRET)');
    if (!ownerOpenId) throw new Error('V_DUAL_AGENT=1 needs V_OWNER_FEISHU_OPEN_ID');
    const staffId = Object.keys(cfg.agents.entries)[0];
    const staff = cfg.agents.entries[staffId];
    staff.default = true;
    // /vds as on V (Tianyi 2026-12-09): with exec on a node, OpenClaw hides Codex's own shell and Codex gets
    // node_exec only (plugins/codex-harness.md), so its commands land on the staff node too.
    staff.model = m.model;
    staff.modelPolicy = { allow: ownModels };
    // browser: the host's Chrome runs as the Gateway user with the owner's sign-ins (desktop takeover);
    // there is no per-agent profile limit in 2026.9.1, so staff gets it only when asked for.
    const deny = [...STAFF_DENY, ...(env.V_STAFF_BROWSER === '1' ? [] : ['browser'])];
    staff.tools = { exec: { host: 'node', node: STAFF.nodeName, security: 'full', ask: 'off' }, fs: { workspaceOnly: true }, deny };
    cfg.agents.entries[MANAGEMENT_ID] = {
      workspace: o.managementWorkspace ?? path.join(o.stateDir, 'workspace-management'),
      identity: { name: dual.name },
      // One way: the management agent searches the staff agent's memory too; the staff agent has no path to this one.
      memory: { search: { extraPaths: [path.join(o.workspace, 'memory')] } },
    };
    cfg.bindings = managementBindings(dual);
    // Both ids: OpenClaw checks requester and target against the list. The staff side has no session tools.
    cfg.tools.agentToAgent = { enabled: true, allow: [MANAGEMENT_ID, staffId] };
  }
  return cfg;
}

/** The path a Cloudflare tunnel forwards to the Gateway for nodes (the WebSocket and one-time /j/<code> links). */
export const NODES_PATH = '/v-node';

/**
 * device-pair as on V. V's Gateway listens on its LAN; a customer's stays on loopback behind the tunnel,
 * so join links carry the public address: wss://<V_PUBLIC_ORIGIN host>/v-node. Without a public
 * origin, `openclaw devices join-code` says the Gateway is loopback-only, and nothing else changes.
 */
export function devicePairEntry(env) {
  const origin = env?.V_PUBLIC_ORIGIN || '';
  if (!/^https:\/\/[^\s/]+$/.test(origin)) return { enabled: true };
  return { enabled: true, config: { publicUrl: `wss://${new URL(origin).host}${NODES_PATH}` } };
}

/** V Browser's fixed layout (the installer's distro/install/lib/vbrowser.mjs uses the same numbers; a test keeps them equal). */
export const VBROWSER = Object.freeze({ slots: 16, cdpHost: 'v-browser-cdp.localhost', facadePortBase: 24900, brokerPort: 23890, adminPort: 23891, pathPrefix: '/v-browser', pairPageUrl: 'https://vbrowser.tianyi.live/pair' });

/** The central pairing page: the default unless V_BROWSER_PAIR_PAGE_URL is set (empty = off). Same rule as lib/vbrowser.mjs pairPageUrl. */
function vbrowserPairPage(env) {
  const v = env.V_BROWSER_PAIR_PAGE_URL;
  return v === undefined ? VBROWSER.pairPageUrl : String(v).trim();
}

export function vbrowserLinks(env) {
  const origin = env?.V_PUBLIC_ORIGIN || '';
  if (origin) {
    if (!/^https?:\/\/[^\s/]+$/.test(origin)) throw new Error('V_PUBLIC_ORIGIN must be an origin like https://v.example.com (no path)');
    const u = new URL(origin);
    return { public: true, installUrl: `${origin}${VBROWSER.pathPrefix}/`, wsUrl: `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}${VBROWSER.pathPrefix}` };
  }
  return { public: false, installUrl: `http://127.0.0.1:${VBROWSER.brokerPort}${VBROWSER.pathPrefix}/`, wsUrl: `ws://127.0.0.1:${VBROWSER.brokerPort}${VBROWSER.pathPrefix}` };
}

/** V_BROWSER_PRINCIPAL_ALIASES (install.env, optional): JSON {"<channel>:<id>": "<channel>:<id>", ...} for any number of people. */
export function vbrowserAliases(env) {
  const raw = env?.V_BROWSER_PRINCIPAL_ALIASES;
  if (!raw) return null;
  let map;
  try { map = JSON.parse(raw); } catch { throw new Error('V_BROWSER_PRINCIPAL_ALIASES must be a JSON object'); }
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('V_BROWSER_PRINCIPAL_ALIASES must be a JSON object');
  for (const [k, v] of Object.entries(map)) {
    if (!/^[a-z0-9_-]+:[A-Za-z0-9_.@-]+$/.test(k) || typeof v !== 'string' || !/^[a-z0-9_-]+:[A-Za-z0-9_.@-]+$/.test(v)) throw new Error(`V_BROWSER_PRINCIPAL_ALIASES: "${k}" -> "${v}" must both look like <channel>:<id>`);
  }
  return Object.keys(map).length ? map : null;
}

/** V_BROWSER_SLOTS (default 16, 1-48): devices the whole deployment can have connected. */
export function vbrowserSlots(env) {
  const raw = env?.V_BROWSER_SLOTS;
  if (raw === undefined || raw === '') return VBROWSER.slots;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 48) throw new Error('V_BROWSER_SLOTS must be a whole number from 1 to 48');
  return n;
}

export function vbrowserProfiles(slots = VBROWSER.slots) {
  return Object.fromEntries(Array.from({ length: slots }, (_, i) => [
    `vbrowser-${String(i + 1).padStart(2, '0')}`,
    { cdpUrl: `http://vbrowser:\${V_BROWSER_RELAY_TOKEN}@${VBROWSER.cdpHost}:${VBROWSER.facadePortBase + i + 1}`, attachOnly: true },
  ]));
}

/** Codex's own config for the /vds harness (V's codex-home/config.toml, minus V's projects and plugins). */
export function codexHomeToml(workspace) {
  return [
    'approval_policy = "never"',
    'sandbox_mode = "danger-full-access"',
    '',
    `[projects.${JSON.stringify(workspace)}]`,
    'trust_level = "trusted"',
    '',
    '[model_providers.deepseek]',
    'request_max_retries = 1',
    'stream_max_retries = 1',
    'name = "DeepSeek"',
    'base_url = "https://api.deepseek.com/v1"',
    'wire_api = "responses"',
    'env_key = "DEEPSEEK_API_KEY"',
    '',
    '[features]',
    'remote_plugin = false',
    '',
  ].join('\n');
}

function main(argv) {
  const opts = { envFiles: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--profile') { opts.profile = v; i += 1; }
    else if (a === '--release-dir') { opts.releaseDir = v; i += 1; }
    else if (a === '--state-dir') { opts.stateDir = v; i += 1; }
    else if (a === '--workspace') { opts.workspace = v; i += 1; }
    else if (a === '--codex-command') { opts.codexCommand = v; i += 1; }
    else if (a === '--env-file') { opts.envFiles.push(v); i += 1; }
    else if (a === '--codex-home-toml') { opts.codexToml = true; }
    else throw new Error(`unexpected argument ${a}`);
  }
  const env = {};
  for (const f of opts.envFiles) Object.assign(env, parseEnvFile(fs.readFileSync(f, 'utf8')));
  const stateDir = opts.stateDir ?? '/home/openclaw/.openclaw';
  const workspace = opts.workspace ?? path.join(stateDir, 'workspace');
  if (opts.codexToml) { process.stdout.write(codexHomeToml(workspace)); return; }
  if (!opts.releaseDir) throw new Error('--release-dir is required');
  const cfg = createConfig({
    profile: opts.profile ?? 'standalone', releaseDir: opts.releaseDir, stateDir, workspace, env,
    codexCommand: opts.codexCommand || null,
  });
  process.stdout.write(`${JSON.stringify(cfg, null, 2)}\n`);
}

// Compare real paths: installed scripts run through the /opt/v/current symlink.
if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(`openclaw-config: ${err.message}`); process.exit(2); }
}
