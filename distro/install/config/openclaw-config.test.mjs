// The config generator writes references, never values, and the two profiles
// differ only where CONTRACT.md section 4 says.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfig, codexHomeToml, parseEnvFile, accessMode, feishuAccess, CLAUDE_CODE_SETTINGS_ENV, devicePairEntry } from './openclaw-config.mjs';

const SECRET_VALUES = {
  DEEPSEEK_API_KEY: 'sk-deepseek-test-value-0001',
  FEISHU_APP_SECRET: 'feishu-secret-test-value-0002',
  GOOGLE_API_KEY: 'google-test-value-0003',
  XAI_API_KEY: 'xai-test-value-0004',
  AI_GATEWAY_API_KEY: 'aigw-test-value-0005',
  OPENCLAW_GATEWAY_TOKEN: 'gateway-token-test-0006',
};
const base = { releaseDir: '/opt/v/current', stateDir: '/home/openclaw/.openclaw', workspace: '/home/openclaw/.openclaw/workspace' };
const make = (env, extra = {}) => createConfig({ profile: 'standalone', ...base, env: { V_OWNER_NAME: '王总', ...SECRET_VALUES, ...env }, codexCommand: '/opt/v/tools/codex/bin/codex', claudeCommand: '/opt/v/tools/claude-code-2.1.280/node_modules/@anthropic-ai/claude-code-linux-x64/claude', ...extra });

test('no secret value ever appears in the output, only ${NAME} references', () => {
  for (const cfg of [make({ FEISHU_APP_ID: 'cli_test', V_OWNER_FEISHU_OPEN_ID: 'ou_test' }), make({ V_MODEL_PRESET: 'vercel' }), make({}, { profile: 'sandbox' })]) {
    const text = JSON.stringify(cfg);
    for (const value of Object.values(SECRET_VALUES)) assert.ok(!text.includes(value), `leaked ${value}`);
    assert.ok(!text.includes('cli_test'), 'app id is a reference too');
  }
  const cfg = make({ FEISHU_APP_ID: 'cli_test' });
  assert.equal(cfg.gateway.auth.token, '${OPENCLAW_GATEWAY_TOKEN}');
  assert.equal(cfg.models.providers.deepseek.apiKey, '${DEEPSEEK_API_KEY}');
  assert.equal(cfg.channels.feishu.appSecret, '${FEISHU_APP_SECRET}');
  assert.equal(cfg.memory.search.remote.apiKey, '${GOOGLE_API_KEY}');
});

test('standalone deepseek is V: /vds Codex first, Worker pool fallback, V model limits, loopback Gateway', () => {
  const cfg = make({});
  assert.deepEqual(cfg.agents.defaults.model, { primary: 'deepseek/vds-deepseek-flash', fallbacks: ['deepseek/deepseek-flash'] });
  assert.equal(cfg.agents.defaults.models['deepseek/vds-deepseek-flash'].agentRuntime.id, 'codex');
  assert.equal(cfg.agents.defaults.models['deepseek/deepseek-flash'].agentRuntime.id, 'vlab-worker');
  const flash = cfg.models.providers.deepseek.models.find((m) => m.id === 'deepseek-flash');
  assert.equal(flash.contextWindow, 980000);
  assert.equal(flash.maxTokens, 64000);
  assert.equal(cfg.gateway.bind, 'loopback');
  assert.equal(cfg.plugins.entries.codex.config.appServer.command, '/opt/v/tools/codex/bin/codex');
  assert.equal(cfg.plugins.entries['vlab-agent-worker-isolation'].config.workerConfigPath, '/home/openclaw/.openclaw/worker-openclaw.json');
  assert.equal(cfg.plugins.entries['v-session-relay'].config.ownerName, '王总');
  assert.ok(cfg.plugins.load.paths.includes('/opt/v/current/plugins/worker'));
  assert.deepEqual(cfg.agents.entries, { makaron: { workspace: base.workspace, identity: { name: 'V' } } });
  assert.equal(cfg.agents.defaults.compaction.provider, 'versa-fast-quality-v1');
  assert.deepEqual(cfg.agents.defaults.compaction.qualityGuard, { enabled: true, maxRetries: 1 });
  assert.equal(cfg.plugins.entries['vlab-agent-worker-isolation'].config.fastCompactionMaxQualityRetries, 1);
  assert.equal(cfg.agents.list, undefined);
  assert.equal(cfg.channels, undefined, 'no Feishu app, no channel');
  assert.deepEqual(cfg.tools.deny, ['portal', 'terminal'], 'portal only mounts ports into the local Control UI; no shared terminal on a customer machine (exec instead)');
  assert.equal(cfg.memory.search.provider, 'gemini');
});

test('without the codex CLI the Worker pool is primary; without Google, memory search is keyword-only', () => {
  const cfg = make({ GOOGLE_API_KEY: '' }, { codexCommand: null });
  assert.deepEqual(cfg.agents.defaults.model, { primary: 'deepseek/deepseek-flash' });
  assert.ok(!cfg.plugins.allow.includes('codex'));
  assert.equal(cfg.memory.search.provider, 'none');
  assert.equal(cfg.memory.search.store.fts.tokenizer, 'trigram');
});

test('Feishu: owner open_id gives open access and owner commands; without it the first DM pairs', () => {
  const owner = make({ FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'ou_abc123' });
  assert.deepEqual(owner.commands.ownerAllowFrom, ['feishu:ou_abc123']);
  assert.equal(owner.channels.feishu.connectionMode, 'websocket');
  assert.ok(owner.plugins.allow.includes('feishu'));
  assert.deepEqual(owner.plugins.load.paths, ['/opt/v/current/plugins/worker', '/opt/v/current/plugins/session-relay', '/opt/v/current/plugins/deepseek-web'], 'official plugins never load by path (untrusted origin); only V\'s own do');
  assert.ok(owner.plugins.allow.includes('v-deepseek-web'), 'the deepseek web_search provider comes from V\'s plugin');
  assert.equal(owner.tools.web.search.provider, 'deepseek');
  const vercel = make({ V_MODEL_PRESET: 'vercel' });
  assert.ok(!vercel.plugins.load.paths.some((p) => p.endsWith('deepseek-web')));
  // A2A: another bot's @ must reach the agent (车脉 12-14: V's @小顾 was dropped with allowBots=false).
  assert.equal(owner.channels.feishu.allowBots, true);
  const pairing = make({ FEISHU_APP_ID: 'cli_x' });
  assert.equal(pairing.channels.feishu.dmPolicy, 'pairing');
  assert.equal(pairing.channels.feishu.groupPolicy, 'disabled', 'no known owner, no groups');
  assert.equal(pairing.channels.feishu.requireMention, true);
  assert.equal(pairing.commands.ownerAllowFrom, undefined);
  assert.throws(() => make({ FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'not-an-id' }), /ou_/);
});

test('Feishu V_ACCESS=open (default): anyone may DM, every group and sender comes in, owner commands stay the owner\'s', () => {
  const env = { FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'ou_abc123' };
  const open = make(env);
  assert.deepEqual(make({ ...env, V_ACCESS: 'open' }), open, 'unset V_ACCESS means open');
  assert.deepEqual(make({ ...env, V_ACCESS: ' Open ' }).channels.feishu, open.channels.feishu, 'case and spaces do not matter');
  const f = open.channels.feishu;
  // V's own channels.feishu (read 2026-12-01): dmPolicy open + allowFrom "*", groupPolicy open + groupAllowFrom "*", no @.
  assert.equal(f.dmPolicy, 'open');
  assert.deepEqual(f.allowFrom, ['*']);
  assert.equal(f.groupPolicy, 'open');
  assert.deepEqual(f.groupAllowFrom, ['*']);
  assert.equal(f.groupSenderAllowFrom, undefined, 'no sender allowlist: everyone in the group comes in');
  assert.equal(f.requireMention, false);
  assert.deepEqual(open.commands.ownerAllowFrom, ['feishu:ou_abc123'], 'owner commands and owner-only tools stay the owner\'s');
  assert.equal(open.commands.allowFrom, undefined, 'no commands.allowFrom: a colleague gets /new and /reset only');
  assert.equal(open.tools.elevated.enabled, false);
  // V_ACCESS=owner was removed 2026-12-14 (it also shut out other agents' @): a leftover owner reads as open,
  // so the group admits every sender, other bots included, and an update never fails on the old line.
  assert.deepEqual(make({ ...env, V_ACCESS: 'owner' }), open);
  // Without the owner's open_id: pairing, no groups (nobody else can become the owner).
  for (const mode of ['open', 'owner']) {
    const p = make({ FEISHU_APP_ID: 'cli_x', V_ACCESS: mode }).channels.feishu;
    assert.equal(p.dmPolicy, 'pairing');
    assert.equal(p.groupPolicy, 'disabled');
    assert.equal(p.allowFrom, undefined);
  }
  // The desktop control link still goes to the owner only.
  const desk = make({ ...env, V_DESKTOP: '1' });
  assert.equal(desk.plugins.entries['v-desktop-handoff'].config.controlAnywhere, false);
  assert.deepEqual(desk.plugins.entries['v-desktop-handoff'].config.controlAnywhereActors, ['feishu:ou_abc123']);
  // Session per person in DMs.
  assert.equal(open.session.dmScope, 'per-channel-peer');
});

test('V_ACCESS: only open; a leftover owner reads as open; a typo fails the configure even without Feishu', () => {
  assert.equal(accessMode({}), 'open');
  assert.equal(accessMode({ V_ACCESS: '' }), 'open');
  assert.equal(accessMode({ V_ACCESS: 'OWNER' }), 'open');
  for (const bad of ['all', 'staff', 'allowlist', 'pairing']) assert.throws(() => make({ V_ACCESS: bad }), /V_ACCESS must be one of open/);
  assert.deepEqual(feishuAccess(''), { dmPolicy: 'pairing', groupPolicy: 'disabled', requireMention: true });
});

test('sandbox profile: no channel even with a Feishu app, sandbox-only tool denies, same runtime', () => {
  const s = make({ FEISHU_APP_ID: 'cli_x' }, { profile: 'sandbox' });
  const a = make({ FEISHU_APP_ID: 'cli_x' });
  assert.equal(s.channels, undefined);
  assert.ok(!s.plugins.allow.includes('feishu'));
  for (const tool of ['gateway', 'cron', 'ask_user', 'sessions_yield', 'message', 'portal']) assert.ok(s.tools.deny.includes(tool), tool);
  assert.ok(!a.tools.deny.includes('message'), 'standalone keeps message: it has the Feishu channel');
  assert.deepEqual(s.gateway.reload, { mode: 'off' }, 'a sandbox never hot-reloads');
  assert.equal(a.gateway.reload, undefined, 'standalone keeps OpenClaw\'s default reload');
  assert.deepEqual(s.agents.defaults.model, a.agents.defaults.model);
  assert.deepEqual(s.plugins.entries['vlab-agent-worker-isolation'], a.plugins.entries['vlab-agent-worker-isolation']);
  assert.throws(() => make({}, { profile: 'cloud' }), /profile must be one of/);
});

test('vercel preset runs DeepSeek through the Worker pool only', () => {
  const cfg = make({ V_MODEL_PRESET: 'vercel' });
  assert.equal(cfg.models.providers.deepseek, undefined);
  assert.equal(cfg.models.providers.aigw.apiKey, '${AI_GATEWAY_API_KEY}');
  assert.match(cfg.agents.defaults.model.primary, /^aigw\//);
  assert.equal(cfg.agents.defaults.models['deepseek/vds-deepseek-flash'], undefined, 'no /vds without DeepSeek');
  assert.ok(cfg.plugins.allow.includes('codex'), 'the Codex harness still carries /vcodex');
  assert.throws(() => make({ V_MODEL_PRESET: 'other' }), /V_MODEL_PRESET/);
});

test('/vcodex as on V: GPT-6.2 Sol on the Codex harness, the owner\'s own ChatGPT sign-in, priority tier; no /ds-pro or /v', () => {
  const cfg = make({});
  assert.deepEqual(cfg.agents.defaults.models['openai/gpt-6.2-sol'], { alias: 'vcodex', agentRuntime: { id: 'codex' }, params: { thinking: 'high' } });
  const openai = cfg.models.providers.openai;
  assert.deepEqual(Object.keys(openai), ['models'], 'no baseUrl or key: the sign-in is an OpenClaw auth profile');
  const sol = openai.models.find((m) => m.id === 'gpt-6.2-sol');
  assert.equal(sol.api, 'openai-chatgpt-responses');
  assert.equal(sol.contextTokens, 272000);
  assert.ok(cfg.plugins.allow.includes('openai'));
  assert.deepEqual(cfg.plugins.entries.openai, { enabled: true });
  assert.ok(cfg.agents.defaults.modelPolicy.allow.includes('openai/gpt-6.2-sol'));
  assert.equal(cfg.plugins.entries.codex.config.appServer.serviceTier, 'priority');
  assert.equal(make({}, { codexCommand: null }).models.providers.openai, undefined, 'no codex CLI, no /vcodex');
  for (const c of [cfg, make({ V_MODEL_PRESET: 'vercel' })]) {
    const aliases = Object.values(c.agents.defaults.models).map((m) => m.alias);
    assert.ok(!aliases.includes('ds-pro') && !aliases.includes('v'), `aliases: ${aliases}`);
    assert.equal(c.agents.defaults.models['deepseek/deepseek-v4-pro'], undefined);
  }
});

test('codex home toml trusts the workspace and reads the DeepSeek key by name', () => {
  const toml = codexHomeToml('/home/openclaw/.openclaw/workspace');
  assert.match(toml, /\[projects\."\/home\/openclaw\/\.openclaw\/workspace"\]/);
  assert.match(toml, /env_key = "DEEPSEEK_API_KEY"/);
  assert.ok(!/sk-/.test(toml));
});

test('env file parser: comments, export, quotes', () => {
  assert.deepEqual(parseEnvFile('# x\nexport A=1\nB="two words"\nC=\'3\'\nbad line\n'), { A: '1', B: 'two words', C: '3' });
});

test('voice transcription only with a Volcengine key: a CLI media model, as on V', () => {
  assert.equal(make({}).tools.media, undefined);
  const cfg = make({ VOLCENGINE_API_KEY: 'volc-test-value' });
  assert.ok(!JSON.stringify(cfg).includes('volc-test-value'));
  assert.equal(cfg.tools.media.audio.enabled, true);
  assert.deepEqual(cfg.tools.media.models[0], { type: 'cli', command: '/opt/v/node/current/bin/node', args: ['/opt/v/current/install/lib/v-asr-volcengine.mjs', '{{MediaPath}}'], timeoutSeconds: 60, language: 'zh', capabilities: ['audio'] });
});

test('desktop only with V_DESKTOP=1: host display, headed Chrome, takeover plugin, computer tool; control links go to the owner only', () => {
  const off = make({ FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'ou_abc' });
  assert.equal(off.desktop, undefined);
  assert.equal(off.browser, undefined);
  assert.ok(!off.plugins.allow.includes('v-desktop-handoff'));
  assert.ok(off.plugins.allow.includes('cua-computer'), 'on in standalone as on V: a node\'s screen');
  const on = make({ FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'ou_abc', V_DESKTOP: '1' });
  assert.deepEqual(on.desktop.host, { enabled: true, port: 5900, passwordFile: '/home/openclaw/.openclaw/desktop/vnc-password.txt' });
  assert.equal(on.browser.headless, false);
  assert.equal(on.browser.defaultProfile, 'openclaw');
  assert.equal(on.browser.profiles, undefined, 'the built-in managed profile must not be declared');
  for (const id of ['v-desktop-handoff', 'cua-computer']) assert.ok(on.plugins.allow.includes(id), id);
  assert.ok(on.plugins.load.paths.includes('/opt/v/current/plugins/desktop-handoff'));
  assert.deepEqual(on.tools.alsoAllow, ['computer']);
  const h = on.plugins.entries['v-desktop-handoff'].config;
  assert.equal(h.controlAnywhere, false);
  assert.deepEqual(h.controlAnywhereActors, ['feishu:ou_abc']);
  assert.equal(h.openclawCommand, '/opt/v/bin/openclaw');
  assert.equal(h.adminTokenFile, '/etc/v/desktop-handoff/admin-token');
});

test('Feishu app scope import file: the console\'s batch-import format, both identities, covers line B\'s user list', async () => {
  const fs = await import('node:fs');
  const file = JSON.parse(fs.readFileSync(new URL('../feishu-app-scopes.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(file), ['scopes']);
  assert.deepEqual(Object.keys(file.scopes).sort(), ['tenant', 'user']);
  for (const id of ['tenant', 'user']) {
    const list = file.scopes[id];
    assert.deepEqual([...list].sort(), list, `${id} sorted`);
    assert.equal(new Set(list).size, list.length, `${id} has no duplicates`);
    for (const s of list) assert.match(s, /^[a-z0-9_.:-]+$/, s);
    for (const s of ['bitable:app', 'sheets:spreadsheet']) assert.ok(list.includes(s), `${id} ${s}`);
  }
  // What the channel itself needs from the bot: receive DMs and group @s, send, react, read files.
  for (const s of ['im:message.p2p_msg:readonly', 'im:message.group_at_msg:readonly', 'im:message:send_as_bot', 'im:message.reactions:write_only', 'im:resource']) assert.ok(file.scopes.tenant.includes(s), s);
  const bList = new URL('../../workspace/feishu-user-scopes.txt', import.meta.url);
  if (fs.existsSync(bList)) {
    const want = fs.readFileSync(bList, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    // auth:user.id:read comes with every OAuth login; the console refuses it in an import (the whole import then stalls).
    const oauthDefault = ['auth:user.id:read'];
    for (const s of oauthDefault) assert.ok(!file.scopes.user.includes(s), `${s} must not be in the import`);
    assert.deepEqual(want.filter((s) => !file.scopes.user.includes(s) && !oauthDefault.includes(s)), [], 'every user scope V was granted is in the import');
  }
});

test('Night Shift only with V_NIGHTSHIFT_URL: workboard and nightshift-feishu pointed at the service', () => {
  const off = make({});
  assert.ok(!off.plugins.allow.includes('nightshift-feishu') && !off.plugins.allow.includes('workboard'));
  assert.equal(off.plugins.entries['nightshift-feishu'], undefined);
  const on = make({ V_NIGHTSHIFT_URL: 'http://127.0.0.1:24879' });
  for (const id of ['workboard', 'nightshift-feishu']) assert.ok(on.plugins.allow.includes(id), id);
  assert.ok(on.plugins.load.paths.includes('/opt/v/current/plugins/nightshift-feishu'));
  assert.deepEqual(on.plugins.entries['nightshift-feishu'], { enabled: true, config: { baseUrl: 'http://127.0.0.1:24879' } });
  assert.throws(() => make({ V_NIGHTSHIFT_URL: 'ftp://x' }), /http or https/);
});

test('image understanding is DeepSeek Flash by default; xAI only as a fallback when its key exists', () => {
  assert.deepEqual(make({ XAI_API_KEY: '' }).agents.defaults.imageModel, { primary: 'deepseek/deepseek-flash' });
  assert.deepEqual(make({}).agents.defaults.imageModel, { primary: 'deepseek/deepseek-flash', fallbacks: ['xai/grok-4.7'] });
  const flash = make({}).models.providers.deepseek.models.find((m) => m.id === 'deepseek-flash');
  assert.deepEqual(flash.input, ['text', 'image']);
  assert.match(make({ V_MODEL_PRESET: 'vercel', XAI_API_KEY: '' }).agents.defaults.imageModel.primary, /^aigw\//);
});

test('Skill Workshop as on V: auto-applied proposals, no autonomous review', () => {
  assert.deepEqual(make({}).skills.workshop, { approvalPolicy: 'auto', maxSkillBytes: 100000, autonomous: { mode: 'off' } });
});

test('V_UNREACHABLE: a key for a service preflight could not reach is left unused', () => {
  const on = make({});
  assert.equal(on.memory.search.provider, 'gemini');
  assert.ok(on.models.providers.xai);
  const off = make({ V_UNREACHABLE: 'google, XAI' });
  assert.equal(off.memory.search.provider, 'none');
  assert.ok(!off.models.providers.xai);
  assert.ok(!JSON.stringify(off).includes('GOOGLE_API_KEY'));
});

test('V Browser only with V_BROWSER=1 (standalone): V\'s two plugins, 16 attach-only profiles through the facade, install page from V_PUBLIC_ORIGIN', async () => {
  const off = make({ FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'ou_abc' });
  assert.ok(!off.plugins.allow.includes('v-browser-device'));
  assert.equal(off.plugins.entries['v-browser-device'], undefined);
  const on = make({ FEISHU_APP_ID: 'cli_x', V_OWNER_FEISHU_OPEN_ID: 'ou_abc', V_BROWSER: '1', V_PUBLIC_ORIGIN: 'https://v.example.com' });
  for (const id of ['v-browser-device', 'v-browser-fill', 'browser']) assert.ok(on.plugins.allow.includes(id), id);
  for (const p of ['/opt/v/current/plugins/v-browser-device', '/opt/v/current/plugins/v-browser-fill']) assert.ok(on.plugins.load.paths.includes(p), p);
  const d = on.plugins.entries['v-browser-device'];
  assert.deepEqual(d.hooks, { allowConversationAccess: true });
  assert.deepEqual(d.config, { brokerUrl: 'http://127.0.0.1:23891', adminTokenFile: '/etc/v/vbrowser/broker-admin-token', profilePrefix: 'vbrowser-', leaseTtlMs: 300000, pairingTtlMs: 600000, installUrl: 'https://v.example.com/v-browser/', autoAcquireSingleDevice: false, pairPageUrl: 'https://vbrowser.tianyi.live/pair' });
  assert.equal(Object.keys(on.browser.profiles).length, 16);
  assert.deepEqual(on.browser.profiles['vbrowser-01'], { cdpUrl: 'http://vbrowser:${V_BROWSER_RELAY_TOKEN}@v-browser-cdp.localhost:24901', attachOnly: true });
  assert.deepEqual(on.browser.profiles['vbrowser-16'].cdpUrl, 'http://vbrowser:${V_BROWSER_RELAY_TOKEN}@v-browser-cdp.localhost:24916');
  assert.deepEqual(on.browser.ssrfPolicy.allowedHostnames, ['v-browser-cdp.localhost']);
  assert.equal(on.browser.defaultProfile, undefined, 'without the desktop the default profile stays OpenClaw\'s');
  // With the desktop: its headed Chrome stays the default, the facade name joins its allow-list.
  const both = make({ V_BROWSER: '1', V_DESKTOP: '1' });
  assert.equal(both.browser.defaultProfile, 'openclaw');
  assert.deepEqual(both.browser.ssrfPolicy.allowedHostnames, ['localhost', '127.0.0.1', 'v-browser-cdp.localhost']);
  assert.equal(both.plugins.entries['v-browser-device'].config.installUrl, 'http://127.0.0.1:23890/v-browser/', 'no public origin: this machine only');
  // A sandbox has no trusted channel sender, so no V Browser there.
  const sandbox = make({ V_BROWSER: '1' }, { profile: 'sandbox' });
  assert.ok(!sandbox.plugins.allow.includes('v-browser-device'));
  const { vbrowserLinks, VBROWSER } = await import('./openclaw-config.mjs');
  assert.deepEqual(vbrowserLinks({ V_PUBLIC_ORIGIN: 'https://v.example.com' }), { public: true, installUrl: 'https://v.example.com/v-browser/', wsUrl: 'wss://v.example.com/v-browser' });
  assert.deepEqual(vbrowserLinks({}), { public: false, installUrl: 'http://127.0.0.1:23890/v-browser/', wsUrl: 'ws://127.0.0.1:23890/v-browser' });
  assert.throws(() => vbrowserLinks({ V_PUBLIC_ORIGIN: 'https://v.example.com/x' }), /no path/);
  // Every sender is their own principal; aliases (any number of people) only when given.
  assert.equal(on.plugins.entries['v-browser-device'].config.principalAliases, undefined);
  const aliased = make({ V_BROWSER: '1', V_BROWSER_PRINCIPAL_ALIASES: JSON.stringify({ 'feishu:ou_a': 'feishu:ou_b', 'feishu:ou_c': 'feishu:ou_d' }) });
  assert.deepEqual(aliased.plugins.entries['v-browser-device'].config.principalAliases, { 'feishu:ou_a': 'feishu:ou_b', 'feishu:ou_c': 'feishu:ou_d' });
  assert.throws(() => make({ V_BROWSER: '1', V_BROWSER_PRINCIPAL_ALIASES: '["x"]' }), /JSON object/);
  assert.throws(() => make({ V_BROWSER: '1', V_BROWSER_PRINCIPAL_ALIASES: '{"ou_a":"feishu:ou_b"}' }), /<channel>:<id>/);
  // More slots for a bigger company; the central pairing page by default, empty turns it off.
  const big = make({ V_BROWSER: '1', V_BROWSER_SLOTS: '32' });
  assert.equal(Object.keys(big.browser.profiles).length, 32);
  assert.equal(big.browser.profiles['vbrowser-32'].cdpUrl, 'http://vbrowser:${V_BROWSER_RELAY_TOKEN}@v-browser-cdp.localhost:24932');
  assert.throws(() => make({ V_BROWSER: '1', V_BROWSER_SLOTS: '64' }), /1 to 48/);
  assert.equal(on.plugins.entries['v-browser-device'].config.pairPageUrl, 'https://vbrowser.tianyi.live/pair');
  assert.equal(make({ V_BROWSER: '1', V_BROWSER_PAIR_PAGE_URL: '' }).plugins.entries['v-browser-device'].config.pairPageUrl, undefined);
  assert.equal(make({ V_BROWSER: '1', V_BROWSER_PAIR_PAGE_URL: 'https://pair.example.org/pair' }).plugins.entries['v-browser-device'].config.pairPageUrl, 'https://pair.example.org/pair');
  // The installer's layout (lib/vbrowser.mjs) uses the same numbers.
  const { VB } = await import('../lib/vbrowser.mjs');
  for (const k of ['slots', 'cdpHost', 'facadePortBase', 'brokerPort', 'adminPort', 'pathPrefix', 'pairPageUrl']) assert.equal(VBROWSER[k], VB[k], k);
});

test('/vcc as on V: Claude Opus 5.5 on the claude-cli backend, anthropic plugin, no provider row; 900k compaction in Claude Code\'s settings', () => {
  const cfg = make({});
  assert.deepEqual(cfg.agents.defaults.models['anthropic/claude-opus-5-5'], { alias: 'vcc', agentRuntime: { id: 'claude-cli' }, params: { thinking: 'high' } });
  assert.equal(cfg.models.providers.anthropic, undefined, 'a provider row (or contextTokens) cost Opus 5.5 its thinking metadata on V');
  assert.ok(cfg.plugins.allow.includes('anthropic'));
  assert.deepEqual(cfg.plugins.entries.anthropic, { enabled: true });
  assert.ok(cfg.agents.defaults.modelPolicy.allow.includes('anthropic/claude-opus-5-5'));
  assert.deepEqual(CLAUDE_CODE_SETTINGS_ENV, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '900000' });
  assert.deepEqual(cfg.agents.defaults.heartbeat, { every: '0m', target: 'none' }, 'V\'s heartbeat: off, and nothing delivered to the owner');
  assert.equal(make({}, { claudeCommand: null }).agents.defaults.models['anthropic/claude-opus-5-5'], undefined, 'no Claude Code, no /vcc');
  assert.deepEqual(make({}).agents.defaults.model, { primary: 'deepseek/vds-deepseek-flash', fallbacks: ['deepseek/deepseek-flash'] }, 'the default model stays /vds');
});

test('nodes as on V (openclaw.json 2026-12-03): exec host auto, device-pair, cua-computer and computer, loopback trusted as the proxy', () => {
  const cfg = make({});
  assert.deepEqual(cfg.tools.exec, { host: 'auto', security: 'full', ask: 'off' }, 'a hard gateway refused host=node and hid node_exec');
  for (const id of ['device-pair', 'cua-computer', 'file-transfer']) assert.ok(cfg.plugins.allow.includes(id), id);
  assert.deepEqual(cfg.plugins.entries['cua-computer'], { enabled: true });
  assert.deepEqual(cfg.plugins.entries['device-pair'], { enabled: true }, 'no public origin: join codes say loopback-only');
  assert.deepEqual(cfg.tools.alsoAllow, ['computer']);
  assert.deepEqual(cfg.gateway.trustedProxies, ['127.0.0.1/32']);
  assert.equal(cfg.gateway.bind, 'loopback', 'the tunnel reaches it locally');
  assert.equal(cfg.gateway.nodes, undefined, 'V sets no gateway.nodes browser or pairing policy');
  const pub = make({ V_PUBLIC_ORIGIN: 'https://v.example.com' });
  assert.deepEqual(pub.plugins.entries['device-pair'], { enabled: true, config: { publicUrl: 'wss://v.example.com/v-node' } });
  assert.deepEqual(devicePairEntry({ V_PUBLIC_ORIGIN: 'http://v.example.com' }), { enabled: true }, 'plain http is no wss address');
  const both = make({ V_DESKTOP: '1' });
  assert.equal(both.plugins.allow.filter((x) => x === 'cua-computer').length, 1);
  assert.deepEqual(both.tools.alsoAllow, ['computer']);
  const sandbox = createConfig({ profile: 'sandbox', ...base, env: { ...SECRET_VALUES, V_PUBLIC_ORIGIN: 'https://v.example.com' } });
  assert.equal(sandbox.plugins.allow.includes('device-pair'), false);
  assert.equal(sandbox.gateway.trustedProxies, undefined);
  assert.equal(sandbox.tools.alsoAllow, undefined);
});

test('V_GEMINI_BASE_URL: memory search goes through the relay, even where Google itself is unreachable (车脉)', () => {
  const relay = 'https://gproxy.example.com/relay-path/v1beta';
  const cfg = make({ V_UNREACHABLE: 'google', V_GEMINI_BASE_URL: relay + '/' });
  assert.equal(cfg.memory.search.provider, 'gemini');
  assert.equal(cfg.memory.search.remote.baseUrl, relay);
  assert.equal(cfg.memory.search.remote.apiKey, '${GOOGLE_API_KEY}');
  assert.equal(make({ V_UNREACHABLE: 'google' }).memory.search.provider, 'none');
  assert.equal(make({}).memory.search.remote.baseUrl, undefined);
  assert.throws(() => make({ V_GEMINI_BASE_URL: 'http://plain.example.com/v1beta' }), /https/);
});

// 车脉 2026-12-09: one Feishu app, two agents (as Mirror V for Meorient). Off unless V_DUAL_AGENT=1.
const DUAL = { FEISHU_APP_ID: 'cli_test', V_OWNER_FEISHU_OPEN_ID: 'ou_owner1', V_AGENT_NAME: '小顾', V_DUAL_AGENT: '1', V_MANAGEMENT_AGENT_NAME: '超级小顾', V_MANAGEMENT_ALLOW_FROM: 'ou_boss2, ou_boss3', V_MANAGEMENT_GROUPS: 'oc_board1' };

test('without V_DUAL_AGENT the config has one agent and no bindings, as before', () => {
  const cfg = make({ FEISHU_APP_ID: 'cli_test', V_OWNER_FEISHU_OPEN_ID: 'ou_owner1', V_MANAGEMENT_ALLOW_FROM: 'ou_boss2' });
  assert.deepEqual(Object.keys(cfg.agents.entries), ['makaron']);
  assert.equal(cfg.bindings, undefined);
  assert.equal(cfg.tools.agentToAgent, undefined);
  assert.equal(cfg.agents.entries.makaron.tools, undefined);
});

test('dual agent: the existing agent stays (same id and workspace) and is the default; management is added', () => {
  const cfg = make(DUAL);
  assert.deepEqual(Object.keys(cfg.agents.entries), ['makaron', 'management']);
  const staff = cfg.agents.entries.makaron;
  assert.equal(staff.default, true);
  assert.equal(staff.workspace, '/home/openclaw/.openclaw/workspace');
  assert.equal(staff.identity.name, '小顾');
  const mgmt = cfg.agents.entries.management;
  assert.equal(mgmt.identity.name, '超级小顾');
  assert.equal(mgmt.workspace, '/home/openclaw/.openclaw/workspace-management');
  assert.equal(mgmt.tools, undefined, 'management keeps the defaults: host exec, sudo, every model');
});

test('dual agent: staff exec runs on the local non-root node, files stay in its workspace, DeepSeek only (/vds, Worker)', () => {
  const staff = make(DUAL).agents.entries.makaron;
  assert.deepEqual(staff.tools.exec, { host: 'node', node: 'V staff exec', security: 'full', ask: 'off' });
  assert.deepEqual(staff.tools.fs, { workspaceOnly: true });
  assert.deepEqual(staff.model, { primary: 'deepseek/vds-deepseek-flash', fallbacks: ['deepseek/deepseek-flash'] });
  assert.deepEqual(staff.modelPolicy.allow.sort(), ['deepseek/deepseek-flash', 'deepseek/vds-deepseek-flash']);
  assert.ok(!staff.modelPolicy.allow.some((x) => /openai|anthropic/.test(x)), 'no /vcodex, no /vcc');
  for (const t of ['gateway', 'cron', 'openclaw', 'secrets', 'sessions_list', 'sessions_history', 'sessions_send', 'conversations_send', 'skill_workshop', 'desktop_handoff_request', 'computer', 'file_fetch', 'browser']) assert.ok(staff.tools.deny.includes(t), t);
  assert.ok(!make({ ...DUAL, V_STAFF_BROWSER: '1' }).agents.entries.makaron.tools.deny.includes('browser'));
});

test('dual agent: management sees staff memory and sessions, never the other way', () => {
  const cfg = make(DUAL);
  assert.deepEqual(cfg.agents.entries.management.memory.search.extraPaths, ['/home/openclaw/.openclaw/workspace/memory']);
  assert.equal(cfg.agents.entries.makaron.memory, undefined);
  assert.deepEqual(cfg.tools.agentToAgent, { enabled: true, allow: ['management', 'makaron'] });
  for (const t of ['sessions_list', 'sessions_history', 'sessions_search', 'sessions_send', 'sessions_spawn', 'subagents']) assert.ok(cfg.agents.entries.makaron.tools.deny.includes(t), t);
  assert.equal(cfg.tools.sessions.visibility, 'all');
});

test('dual agent: owner and listed people DM management, listed groups go to management, the rest to staff', () => {
  const b = make(DUAL).bindings;
  const by = (kind) => b.filter((x) => x.match.peer.kind === kind).map((x) => x.match.peer.id);
  assert.deepEqual(by('direct'), ['ou_owner1', 'ou_boss2', 'ou_boss3']);
  assert.deepEqual(by('group'), ['oc_board1']);
  for (const x of b) { assert.equal(x.agentId, 'management'); assert.equal(x.match.channel, 'feishu'); assert.equal(x.match.accountId, 'default'); }
});

test('dual agent: bad ids and missing Feishu or owner are refused', () => {
  assert.throws(() => make({ ...DUAL, V_MANAGEMENT_ALLOW_FROM: 'Sun Zong' }), /V_MANAGEMENT_ALLOW_FROM/);
  assert.throws(() => make({ ...DUAL, V_MANAGEMENT_GROUPS: 'ou_notagroup' }), /V_MANAGEMENT_GROUPS/);
  assert.throws(() => make({ ...DUAL, FEISHU_APP_ID: '' }), /V_DUAL_AGENT/);
  assert.throws(() => make({ ...DUAL, V_OWNER_FEISHU_OPEN_ID: '' }), /V_OWNER_FEISHU_OPEN_ID/);
  assert.throws(() => make(DUAL, { profile: 'sandbox' }), /V_DUAL_AGENT/);
});

test('upgrade retains explicit concurrency and safe same-preset fallback, not provider settings', async () => {
  const { retainRuntimeChoices } = await import('../lib/vctl.mjs');
  const cfg = make({});
  const d = cfg.agents.defaults;
  const astra = 'openai/gpt-6.3-astra';
  const prior = { maxConcurrent: 45, subagents: { maxConcurrent: 45 },
    model: { primary: d.model.primary, fallbacks: [astra] } };
  const live = { agents: { defaults: prior }, models: { providers: { openai: { baseUrl: 'https://invalid.example' } } } };
  retainRuntimeChoices(cfg, live);
  retainRuntimeChoices(cfg, live);
  assert.equal(d.maxConcurrent, 45);
  assert.equal(d.subagents.maxConcurrent, 45);
  assert.deepEqual(d.model.fallbacks, [astra]);
  assert.equal(d.models[astra].agentRuntime.id, 'codex');
  assert.equal(cfg.models.providers.openai.baseUrl, undefined);
  assert.equal(cfg.models.providers.openai.models.filter(m => m.id === astra.slice(7)).length, 1);
  assert.ok(d.modelPolicy.allow.includes(astra));
  for (const changes of [{primary:'other/model'}, {fallbacks:['unknown/model',astra]}]) {
    const fresh = make({});
    const saved = structuredClone(fresh);
    retainRuntimeChoices(fresh, {agents:{defaults:{maxConcurrent:-2,model:{...prior.model,...changes}}}});
    assert.deepEqual(fresh, saved);
  }
  const fresh = make({});
  prior.model.fallbacks = [];
  retainRuntimeChoices(fresh, live);
  assert.deepEqual(fresh.agents.defaults.model.fallbacks, []);
});
