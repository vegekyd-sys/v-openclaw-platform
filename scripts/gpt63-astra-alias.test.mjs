import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, verify, revert, ROW } from './gpt63-astra-alias.mjs';

const ROW62 = { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', api: 'openai-chatgpt-responses' };

// Shape of production V on 2026-12-12 (Gateway file; the Worker file differs
// only in runtime ids, which the migration copies rather than rewrites).
function v(runtime = 'vlab-worker') {
  return {
    models: { providers: { openai: { models: [{ id: 'gpt-6.1-terra' }, { id: 'gpt-6-luna' }, { id: 'gpt-6.2-sol' }, ROW62] } } },
    plugins: { entries: { codex: { config: { appServer: { mode: 'yolo', sandbox: 'danger-full-access', command: '/opt/codex-0.169.1-v/codex' } } } } },
    agents: {
      defaults: {
        modelPolicy: { allow: ['openai/*'] },
        models: {
          'openai/gpt-6-astra': { alias: 'astra60', params: { thinking: 'low' }, agentRuntime: { id: runtime } },
          'openai/gpt-6.2-astra': { params: { thinking: 'high' }, agentRuntime: { id: runtime }, alias: 'astra' },
          'openai/gpt-6.2-sol': { alias: 'vcodex', params: { thinking: 'high' }, agentRuntime: { id: 'codex' } },
          'deepseek/vds-deepseek-flash': { alias: 'vds', agentRuntime: { id: 'codex' } },
          'openai/gpt-6.1-terra': { alias: 'terra', params: { thinking: 'high' }, agentRuntime: { id: 'codex' } },
        },
      },
      entries: Object.fromEntries(['makaron', 'v-codex', 'hy-codex'].map((id) => [id, { models: {
        'openai/gpt-6-astra': { alias: 'astra60', params: { thinking: 'high' }, agentRuntime: { id: 'codex' } },
        'openai/gpt-6.2-astra': { params: { thinking: 'high' }, agentRuntime: { id: 'codex' }, alias: 'astra' },
      } }]).concat([['dealclaw', { models: { 'azure-openai/gpt-5.6-sol': {} } }]])),
    },
  };
}

// Mimics `openclaw config set --merge`: objects merge deeply, arrays replace.
function applySets(config, sets) {
  const merge = (t, s) => {
    if (Array.isArray(s) || typeof s !== 'object' || s === null) return s;
    const out = t && typeof t === 'object' && !Array.isArray(t) ? t : {};
    for (const k of Object.keys(s)) out[k] = merge(out[k], s[k]);
    return out;
  };
  for (const { path, value } of sets) {
    const keys = path.split('.');
    const last = keys.pop();
    let o = config;
    for (const k of keys) o = o[k];
    o[last] = merge(o[last], value);
  }
  return config;
}

test('moves /astra to 6.3 on Codex in every scope, keeps thinking; 6.2 keeps its runtime as /astra62', () => {
  for (const runtime of ['vlab-worker', 'openclaw']) {
    const c = v(runtime);
    const codex = '/opt/codex-0.177.3-v/codex';
    applySets(c, plan(c, { codexCommand: codex }).sets);
    assert.deepEqual(verify(c, { codexCommand: codex }).problems, []);
    assert.deepEqual(c.agents.defaults.models['openai/gpt-6.3-astra'], { params: { thinking: 'high' }, agentRuntime: { id: 'codex' }, alias: 'astra' });
    assert.deepEqual(c.agents.defaults.models['openai/gpt-6.2-astra'], { params: { thinking: 'high' }, agentRuntime: { id: runtime }, alias: 'astra62' });
    for (const id of ['makaron', 'v-codex', 'hy-codex']) {
      const m = c.agents.entries[id].models;
      assert.deepEqual(m['openai/gpt-6.3-astra'], { params: { thinking: 'high' }, agentRuntime: { id: 'codex' }, alias: 'astra' });
      assert.equal(m['openai/gpt-6.2-astra'].alias, 'astra62');
      assert.equal(m['openai/gpt-6-astra'].alias, 'astra60', 'older fallback untouched');
    }
    assert.equal(c.agents.entries.dealclaw.models['openai/gpt-6.3-astra'], undefined, 'scopes without /astra untouched');
    assert.equal(c.agents.defaults.models['openai/gpt-6.2-sol'].alias, 'vcodex');
    assert.equal(c.agents.defaults.models['deepseek/vds-deepseek-flash'].alias, 'vds');
    assert.equal(c.agents.defaults.models['openai/gpt-6.1-terra'].alias, 'terra');
    assert.deepEqual(c.models.providers.openai.models.map((m) => m.id), ['gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.3-astra']);
    assert.deepEqual(c.models.providers.openai.models[3], ROW62, 'existing rows kept as they are');
    assert.equal(c.plugins.entries.codex.config.appServer.mode, 'yolo', 'appServer merge keeps other keys');
    assert.equal(c.plugins.entries.codex.config.appServer.command, codex);
  }
});

test('a config migrated before the Codex decision is moved onto Codex', () => {
  const c = v();
  applySets(c, plan(c).sets);
  c.agents.defaults.models['openai/gpt-6.3-astra'].agentRuntime.id = 'vlab-worker';
  assert.match(verify(c).problems.join('\n'), /defaults\.models: openai\/gpt-6\.3-astra runtime is vlab-worker/);
  applySets(c, plan(c).sets);
  assert.deepEqual(verify(c).problems, []);
  assert.equal(c.agents.defaults.models['openai/gpt-6.2-astra'].agentRuntime.id, 'vlab-worker');
});

test('second run is a no-op', () => {
  const c = v();
  applySets(c, plan(c, { codexCommand: '/x/codex' }).sets);
  assert.deepEqual(plan(c, { codexCommand: '/x/codex' }).sets, []);
});

test('config-only plan leaves the Codex command alone (worker channel needs no client upgrade)', () => {
  const c = v();
  const { sets } = plan(c);
  assert.ok(sets.every((s) => !s.path.startsWith('plugins.')));
  applySets(c, sets);
  assert.equal(c.plugins.entries.codex.config.appServer.command, '/opt/codex-0.169.1-v/codex');
  assert.deepEqual(verify(c).problems, []);
});

test('refuses when /astra points somewhere unexpected or /astra62 is taken', () => {
  const odd = v();
  odd.agents.entries.makaron.models['openai/gpt-6.2-astra'].alias = 'x';
  odd.agents.entries.makaron.models['openai/gpt-6-astra'].alias = 'ASTRA';
  assert.throws(() => plan(odd), /makaron\.models: \/astra points at openai\/gpt-6-astra/);
  const taken = v();
  taken.agents.defaults.models['openai/gpt-5.6-sol'] = { alias: 'astra62' };
  assert.throws(() => plan(taken), /alias astra62 already used/);
});

test('verify catches a scope that was missed', () => {
  const c = v();
  applySets(c, plan(c).sets);
  c.agents.entries['hy-codex'].models['openai/gpt-6.3-astra'].alias = 'nope';
  c.agents.entries['hy-codex'].models['openai/gpt-6.2-astra'].alias = 'astra';
  assert.match(verify(c).problems.join('\n'), /hy-codex\.models: \/astra -> openai\/gpt-6\.2-astra/);
});

test('provider row declares the subscription route and the efforts Codex lists', () => {
  assert.equal(ROW.api, 'openai-chatgpt-responses');
  assert.deepEqual(ROW.compat.supportedReasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('revert hands /astra back to 6.2', () => {
  const c = v();
  applySets(c, plan(c).sets);
  applySets(c, revert(c).sets);
  for (const m of [c.agents.defaults.models, c.agents.entries.makaron.models]) {
    assert.equal(m['openai/gpt-6.2-astra'].alias, 'astra');
    assert.equal(m['openai/gpt-6.3-astra'].alias, 'astra63');
  }
});
