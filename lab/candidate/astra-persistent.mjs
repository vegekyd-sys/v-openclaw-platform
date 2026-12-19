import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as S from './inter-session-support.mjs';
import { patch } from '../release-files/astra-persistent/patch.mjs';

assert.equal(process.env.ISC_FEISHU_MODE, 'mock');
const c = await S.prepareCandidate({ harness: 'vds', plugin: 'absent', workspace: false, maxWorkers: 1 });
c.patchedBridge = false;
const projects = path.join(c.stateDir, 'npm/projects');
const codex = path.join(
  projects,
  fs.readdirSync(projects).find((x) => x.startsWith('openclaw-codex-')),
  'node_modules/@openclaw/codex/dist',
);
const cfg = c.config;
const agent = cfg.agents.entries.makaron;
const ref = 'openai/gpt-6.3-astra';

const home = path.join(agent.agentDir, 'codex-home');
const app = cfg.plugins.entries.codex.config.appServer;
const start = Date.now();
function log(...args) {
  console.log(Date.now() - start, ...args);
}
const view = () => c.fake.list(S.DM_CHAT).map((m) => m.body.content);
const inject = (text) => c.inject({ text, chatType: 'p2p', chatId: S.DM_CHAT });
async function check(text, pattern) {
  const n = view().length;
  await inject(text);
  await S.until(
    () => {
      const cards = view().slice(n);
      if (cards.some((x) => x.includes('⚠️'))) throw Error('error card for ' + text);
      return cards.some((x) => pattern.test(x));
    },
    { intervalMs: 250, timeoutMs: 60000, label: text },
  );
  log('visible', text, pattern.source);
  await S.sleep(750);
}
try {
  assert.equal(agent.models[ref]?.alias ?? cfg.agents.defaults.models[ref]?.alias, 'astra');
  assert.equal((agent.models[ref] ?? cfg.agents.defaults.models[ref]).params.thinking, 'high');
  log('patch', JSON.stringify(patch({ core: c.dist, codex })));
  assert(app.command.includes('0.177.3'));
  log('binary', path.basename(app.command), '0.177.3');
  const fixture = process.env.ASTRA_FIXTURE === '1';
  let profiles;
  if (fixture) {
    const url = await (await import('./astra-fixture.mjs')).mock();
    fs.writeFileSync(
      home + '/config.toml',
      'model_provider = "fixture"\n[model_providers.fixture]\nname="Test"\nbase_url="' +
        url +
        '"\nwire_api="responses"\n',
    );
    profiles = {
      'openai:fixture': {
        provider: 'openai',
        type: 'oauth',
        access: 'fixture-test',
        accountId: 'fixture',
        expires: Date.now() + 7200000,
        refresh: '',
      },
    };
    // No OpenAI account is involved with a loopback provider. Only the
    // synthetic fixture profile uses the unauthenticated local provider.
    const client = path.join(codex, 'shared-client-DxcfF9KX.js');
    const login = 'await params.client.request("account/login/start", loginParams);';
    const clientSource = fs.readFileSync(client, 'utf8');
    assert.equal(clientSource.split(login).length, 2);
    fs.writeFileSync(
      client,
      clientSource.replace(login, 'if (loginParams.accessToken !== "fixture-test") ' + login),
    );
    const file = path.join(codex, 'thread-lifecycle-DAcEJ_Om.js');
    const code = fs.readFileSync(file, 'utf8');
    assert(code.includes('function resolveCodexAppServerModelProvider('));
    fs.writeFileSync(
      file,
      code.replace(
        /function resolveCodexAppServerModelProvider\(params\) \{/,
        '$&\n if(params.modelId === "gpt-6.3-astra" || params.provider==="openai")return "fixture";',
      ),
    );
  } else {
    const input = process.env.ASTRA_TEST_FIFO;
    assert(/^\/dev\/shm\/astra-check-[a-zA-Z0-9]+\/input$/.test(input) && fs.lstatSync(input).isFIFO());
    const access = fs.readFileSync(input, 'utf8').trim();
    assert(access.length > 100);
    profiles = {
      'openai:astra-check': {
        provider: 'openai',
        type: 'oauth',
        access,
        expires: Date.now() + 3600000,
        refresh: '',
      },
    };
    S.addSecret(access);
    log('access-only test');
  }
  const { y: save } = await import(path.join(c.dist, 'store-CZzbMlii.js'));
  save({ version: 1, profiles }, agent.agentDir);
  cfg.auth ??= {};
  cfg.auth.order = { ...cfg.auth.order, openai: Object.keys(profiles) };
  fs.writeFileSync(c.configPath, JSON.stringify(cfg));
  const runFile = path.join(codex, 'run-attempt-D1hJO4fX.js');
  const anchor =
    'const startedTurn = assertCodexTurnStartResponse(await resourceState.client.request("turn/start", turnStartParams, {';
  const src = fs.readFileSync(runFile, 'utf8');
  assert(src.includes(anchor));
  fs.writeFileSync(
    runFile,
    src.replace(
      anchor,
      'console.info("ASTRA_WIRE", turnStartParams.model, turnStartParams.effort, turnStartParams.collaborationMode?.settings?.reasoning_effort);\n' +
        anchor,
    ),
  );
  log(await c.start({ timeoutMs: 90000 }));
  await check('/astrap', /∞ Persistent/);
  await check('/astra', /Astra 6.3 · High/);
  await check('/persistent', /∞ Persistent/);
  await check('/persistent off', /Astra 6.3 · High/);
  await check('/persistent Reply only ONCE_OK, do not use tools.', /ONCE_OK/);
  await check('Reply only HIGH_OK, do not use tools.', /HIGH_OK/);
  await check('/astrap', /∞ Persistent/);
  await check('Use native clock.sleep for 3500 ms then reply only TIMER_OK. No other tools.', /TIMER_OK/);
  await check('/astra', /Astra 6.3 · High/);
  await check('Reply only AGAIN_OK, no tools.', /AGAIN_OK/);
  const wire = () => c.logSince(0, /ASTRA_WIRE/).map((line) => line.split('ASTRA_WIRE ')[1].trim());
  log('wire', wire());
  assert.deepEqual(
    wire(),
    ['persistent', 'high', 'persistent', 'high'].map((level) => 'gpt-6.3-astra ' + level + ' ' + level),
  );
  const waiting = () => c.fake.snapshots.filter((s) => s.message.body.content.includes('等待中')).length;
  log('waiting cards', waiting());
  await check('/persistent', /∞ Persistent/);
  const n = view().length;
  await inject(
    'Use native clock.sleep for 30000 ms then reply only DELAY_OK unless interrupted by new input. No other tools.',
  );
  await S.until(
    () =>
      view()
        .slice(n)
        .some((x) => x.includes('等待中')),
    { timeoutMs: 25000, label: 'visible sleep' },
  );
  await inject('Wake now. Do not wait again. Reply only WAKE_OK.');
  await S.until(
    () =>
      view()
        .slice(n)
        .some((x) => x.includes('WAKE_OK')),
    { timeoutMs: 18000, label: 'wake' },
  );
  assert.equal(wire().length, 5);
  log('steered same turn');
  await S.sleep(1500);
  const prev = view().length;
  await inject('Call native clock.sleep for 30000 ms then reply only CANCEL_OK, no other tools.');
  await S.until(
    () =>
      view()
        .slice(prev)
        .some((x) => x.includes('等待中')),
    { timeoutMs: 25000, label: 'second sleep' },
  );
  await inject('/stop');
  await S.sleep(3500);
  assert(
    !view()
      .slice(prev)
      .some((x) => x.includes('CANCEL_OK')),
  );
  await check('/persistent off', /Astra 6.3 · High/);
  await check('Reply only AFTER_OK. No tools.', /AFTER_OK/);
  log('final wire', wire());
  assert.deepEqual(
    wire().slice(4),
    ['persistent', 'persistent', 'high'].map((level) => 'gpt-6.3-astra ' + level + ' ' + level),
  );
  assert(
    !view()
      .slice(prev)
      .some((x) => x.includes('CANCEL_OK')),
  );
  const rows = fs
    .globSync('sessions/*/*/*/*.jsonl', { cwd: home })
    .flatMap((f) => fs.readFileSync(path.join(home, f), 'utf8').trim().split('\n').map(JSON.parse));
  const interrupted = rows.some((r) => r.type === 'event_msg' && r.payload.type === 'turn_aborted');
  const slept = rows.filter(
    (r) => r.type === 'response_item' && r.payload.namespace === 'clock' && r.payload.name === 'sleep',
  ).length;
  log('native', { interrupted, slept });
  assert(interrupted, 'no turn_aborted for /stop');
  assert(slept >= 3);
  if (fixture) {
    await check('/astrap', /∞ Persistent/);
    await check('/astra62', /gpt-6\.2-astra/);
    await check('/persistent Reply only CROSS_OK.', /CROSS_OK/);
    await check('Reply only BACK_OK.', /BACK_OK/);
    log('cross-model', wire().slice(-2));
    assert.equal(wire().at(-2), 'gpt-6.3-astra persistent persistent');
    assert.equal(wire().at(-1), 'gpt-6.2-astra high high');
  }
} catch (e) {
  log(
    'error',
    S.redact(e.message).slice(-400),
    view()
      .map((x) => S.redact(x).slice(-210))
      .slice(-4),
  );
  log(
    'diag',
    c.logSince(0, /ASTRA_WIRE|lane task error|failover decision|steer queued|attempt failed/i, 10).map(S.redact),
  );
  process.exitCode = 1;
} finally {
  await c.stop();
  await c.fake.close();
}
process.exit(process.exitCode || 0);
