// cli-progress-card-prompt: offline checks of the release file and of the injected code (run in isolation with stubs).
// The source change and its tests are on openclaw-versa (src/agents/cli-runner/prepare.test.ts, "progress card adoption
// sentence"); the simulated CLI turns are lab/candidate/cli-progress-card-prompt.mjs (see lab/cli-progress-card-prompt.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BEFORE, ENV, MARKER, PREPARE, SENTENCE, V_BYTES_DIR, build, patchPrepare } from './patch-cli-progress-card-prompt.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/cli-progress-card-prompt.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const vBytes = (name) => fs.readFileSync(path.join(repo, V_BYTES_DIR[name], name), 'utf8');
const released = () => fs.readFileSync(path.join(repo, 'lab/release-files/cli-progress-card-prompt', PREPARE), 'utf8');
// V's live embedded-agent bytes (ca29ec59..., mapped to versa a319451cdd5): the original appendProgressCardSystemPrompt.
const EMBEDDED = 'lab/release-files/run-start-phases/embedded-agent-DaSvA-Yk.js';
const EMBEDDED_SHA = 'ca29ec5956491d7656dd296cdcd60b719acf4ca520652d4d69bf389302959769';

function fnText(source, start) {
  const i = source.indexOf(start);
  assert(i >= 0, start);
  let depth = 0;
  for (let j = source.indexOf(') {', i) + 2; j < source.length; j += 1) {
    if (source[j] === '{') depth += 1;
    else if (source[j] === '}' && --depth === 0) return source.slice(i, j + 1);
  }
  throw Error(`unbalanced ${start}`);
}

test('plan replaces V bytes with a reproducible, mapped release file', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [`openclaw/dist/${PREPARE}`]);
  assert.equal(sha(vBytes(PREPARE)), BEFORE[PREPARE], "repository copy is not V's bytes");
  const built = build(vBytes);
  const [f] = plan.files;
  assert.equal(f.before, BEFORE[PREPARE]);
  const bytes = released();
  assert.equal(bytes, built[PREPARE], "release file is not reproducible from V's bytes");
  assert.equal(sha(bytes), f.after);
  assert(bytes.includes(MARKER));
  const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: bytes, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const map = JSON.parse(fs.readFileSync(path.join(repo, 'release/source-map.json'), 'utf8'));
  assert(map.entries.some((e) => e.path === PREPARE && e.sha256 === f.after && /^versa:[0-9a-f]{7,40}$/u.test(e.source)),
    'release bytes are not mapped to a versa commit');
});

test('patch refuses drifted or already patched bytes', () => {
  assert.throws(() => patchPrepare(released()), /already patched/u);
  assert.throws(() => build(() => `${vBytes(PREPARE)}\n`), /not V's bytes/u);
  assert.throws(() => patchPrepare(vBytes(PREPARE).replace('extraSystemPrompt,\n\t\t\tsourceReplyDeliveryMode', 'x')), /anchor not found/u);
});

test('imports use the export names V\'s embedded-agent already imports these helpers by', () => {
  const embedded = fs.readFileSync(path.join(repo, EMBEDDED), 'utf8');
  assert.equal(sha(embedded), EMBEDDED_SHA);
  const bytes = released();
  for (const [binding, chunk] of [
    ['c as shouldIncludeProgressCardToolForOpenClawTools', './openclaw-tools-BODVdJQD.js'],
    ['n as canonicalizeMainSessionAlias', './main-session-TZQkcBLs.js'],
    ['r as resolveAgentMainSessionKey', './main-session-TZQkcBLs.js'],
    ['n as resolveUtilityModelRefForAgent', './utility-model-DITM0_NG.js'],
    ['a as hasPairedCardRenderer', './device-pairing-WbMm3LtM.js'],
  ]) {
    const line = (source) => source.split('\n').find((l) => l.startsWith('import ') && l.includes(binding) && l.endsWith(`from "${chunk}";`));
    assert(line(embedded), `embedded-agent does not import ${binding} from ${chunk}`);
    assert(line(bytes), `release file does not import ${binding} from ${chunk}`);
  }
  // each binding name is imported once in the release file
  for (const name of ['shouldIncludeProgressCardToolForOpenClawTools', 'canonicalizeMainSessionAlias', 'resolveAgentMainSessionKey', 'resolveUtilityModelRefForAgent', 'hasPairedCardRenderer']) {
    assert.equal(bytes.split(` as ${name}`).length, 2, name);
  }
});

test('the injected gate is the embedded attempt\'s function, byte for byte apart from one name', () => {
  const embedded = fs.readFileSync(path.join(repo, EMBEDDED), 'utf8');
  const bytes = released();
  assert(embedded.includes(`const PROGRESS_CARD_SYSTEM_PROMPT = ${JSON.stringify(SENTENCE)};`));
  assert(bytes.includes(`const PROGRESS_CARD_SYSTEM_PROMPT = ${JSON.stringify(SENTENCE)};`));
  assert.equal(
    fnText(bytes, 'async function appendProgressCardSystemPrompt(params) {').replace('isAgentMainSessionForProgressCard(params)', 'isAgentMainSession(params)'),
    fnText(embedded, 'async function appendProgressCardSystemPrompt(params) {'),
  );
  assert.equal(
    fnText(bytes, 'function isAgentMainSessionForProgressCard(params) {').replace('isAgentMainSessionForProgressCard', 'isAgentMainSession'),
    fnText(embedded, 'function isAgentMainSession(params) {'),
  );
});

function loadInjected(stubs) {
  const bytes = released();
  const fns = [
    `const PROGRESS_CARD_SYSTEM_PROMPT = ${JSON.stringify(SENTENCE)};`,
    fnText(bytes, 'function isAgentMainSessionForProgressCard(params) {'),
    fnText(bytes, 'async function appendProgressCardSystemPrompt(params) {'),
  ].join('\n');
  const start = bytes.indexOf('\t\tconst progressCardOffered =');
  const end = bytes.indexOf('}) ?? extraSystemPrompt;', start) + '}) ?? extraSystemPrompt;'.length;
  assert(start > 0 && end > start);
  const site = bytes.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function('stubs', `
    const { shouldIncludeProgressCardToolForOpenClawTools, canonicalizeMainSessionAlias, resolveAgentMainSessionKey,
      resolveUtilityModelRefForAgent, hasPairedCardRenderer, normalizeToolPolicyName } = stubs;
    ${fns}
    const prepareDeps = { appendProgressCardSystemPrompt };
    return async ({ skipsTurnPreparation = false, promptTools, extraSystemPrompt = "", params, sessionAgentId = "makaron",
      effectiveAuthProfileId, modelId = "claude-opus-5-5", modelProvider = "anthropic", runtimeToolsAllowPolicy }) => {
      ${site}
      return systemPromptExtra;
    };
  `)(stubs);
}

function stubs(overrides = {}) {
  const calls = [];
  return {
    calls,
    shouldIncludeProgressCardToolForOpenClawTools: (p) => { calls.push(['policy', p]); return overrides.policy ?? true; },
    canonicalizeMainSessionAlias: ({ sessionKey }) => sessionKey,
    resolveAgentMainSessionKey: ({ agentId }) => `agent:${agentId}:main`,
    resolveUtilityModelRefForAgent: () => overrides.utility ?? 'deepseek/deepseek-flash',
    hasPairedCardRenderer: async () => overrides.renderer ?? true,
    normalizeToolPolicyName: (name) => String(name).trim().toLowerCase(),
  };
}

const feishu = { config: {}, sessionKey: 'agent:makaron:feishu:direct:ou_x' };
const tools = (...names) => names.map((name) => ({ name }));

test('adds the sentence after the caller\'s extra prompt when the run offers progress_card', async () => {
  const s = stubs();
  const run = loadInjected(s);
  const old = process.env[ENV];
  delete process.env[ENV];
  try {
    assert.equal(await run({ promptTools: tools('message', 'progress_card'), extraSystemPrompt: 'Group rules', params: feishu, runtimeToolsAllowPolicy: undefined }),
      `Group rules\n\n${SENTENCE}`);
    assert.equal(await run({ promptTools: tools('progress_card'), params: feishu }), SENTENCE);
    const [, policy] = s.calls.find(([k]) => k === 'policy');
    assert.deepEqual(policy, { agentId: 'makaron', agentSessionKey: feishu.sessionKey, config: {}, modelId: 'claude-opus-5-5', modelProvider: 'anthropic', runtimeToolAllowlist: undefined });
  } finally {
    if (old !== undefined) process.env[ENV] = old;
  }
});

test('leaves the prompt alone without the tool, for side questions, behind any gate, or with the switch off', async () => {
  const base = { promptTools: tools('progress_card'), extraSystemPrompt: 'Group rules', params: feishu };
  const old = process.env[ENV];
  delete process.env[ENV];
  try {
    assert.equal(await loadInjected(stubs())({ ...base, promptTools: tools('message') }), 'Group rules');
    assert.equal(await loadInjected(stubs())({ ...base, skipsTurnPreparation: true }), 'Group rules');
    assert.equal(await loadInjected(stubs({ policy: false }))(base), 'Group rules');
    assert.equal(await loadInjected(stubs({ renderer: false }))(base), 'Group rules');
    assert.equal(await loadInjected(stubs())({ ...base, params: { config: {}, sessionKey: 'agent:makaron:main' } }), 'Group rules');
    assert.equal(await loadInjected(stubs({ utility: 'anthropic/claude-opus-5-5' }))(base), 'Group rules');
    process.env[ENV] = '0';
    assert.equal(await loadInjected(stubs())(base), 'Group rules');
  } finally {
    if (old === undefined) delete process.env[ENV];
    else process.env[ENV] = old;
  }
});

test('the binding hash input is untouched: extraSystemPromptHash is still computed from the caller\'s extra prompt', () => {
  const bytes = released();
  const hashAt = bytes.indexOf('const baseExtraSystemPromptHash');
  const siteAt = bytes.indexOf('const systemPromptExtra');
  assert(hashAt > 0 && siteAt > hashAt, 'the hash is computed before the sentence is added');
  assert.equal(bytes.slice(hashAt, siteAt).includes('systemPromptExtra'), false);
  assert.equal(bytes.split('systemPromptExtra').length - 1, 2, 'declared once, used only by buildCliAgentSystemPrompt');
  assert(bytes.indexOf('const extraSystemPromptHash') < siteAt, 'the tool-bound binding hash is also computed before');
});
