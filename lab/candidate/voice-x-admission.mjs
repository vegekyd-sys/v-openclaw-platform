// Disposable real Gateway. Uses only the runner's code tree, never its account, workspace or settings.
// The built-in proxy always refuses plaintext with 502 after authentication (407 for expired runs).
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const { VLAB_CANDIDATE_DATA: data, VLAB_CANDIDATE_RUNTIME: runtime, VLAB_CANDIDATE_ID: id, ARM: arm } = process.env;
assert.match(id, /^candidate-[0-9a-f-]{36}$/u);
assert.equal(realpathSync(data), '/srv/vlab-production-mirror/labs/candidate-tests/runs/' + id + '/data');
assert.equal(realpathSync(runtime), join(dirname(data), 'runtime'));
assert.notEqual(process.getuid(), 0);
assert.ok(['baseline', 'fixed'].includes(arm));
const dist = join(runtime, 'openclaw/dist');
const home = join(data, 'voice-x');
const state = join(home, 'state');
const workspace = join(home, 'workspace');
const agentId = 'makaron';
const configPath = join(state, 'openclaw.json');
const agentDir = join(state, 'agents', agentId, 'agent');
mkdirSync(home, { mode: 0o700 });
for (const dir of [agentDir, workspace, join(home, 'tmp')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
process.chdir(home);
const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
assert.notEqual(port, 24993);
const token = randomBytes(32).toString('hex');
const config = {
  gateway: { mode: 'local', bind: 'loopback', port, auth: { mode: 'token', token } },
  secrets: { egressProxy: { enabled: true, allowedHosts: ['probe.invalid'] } },
  channels: {}, cron: { enabled: false }, plugins: { enabled: false }, browser: { enabled: false },
  discovery: { mdns: { mode: 'off' } },
  update: { checkOnStart: false },
  agents: {
    defaults: { workspace, skipBootstrap: true, heartbeat: { every: '0m' } },
    entries: { [agentId]: { agentDir, workspace } },
  },
  tools: { profile: 'full', exec: { host: 'gateway', mode: 'full' } },
};
writeFileSync(configPath, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
const env = {
  HOME: home, TMPDIR: join(home, 'tmp'), PATH: dirname(process.execPath) + ':/usr/bin:/bin', LANG: 'C.UTF-8',
  OPENCLAW_NO_RESPAWN: '1', OPENCLAW_DISABLE_BONJOUR: '1', OPENCLAW_NO_AUTO_UPDATE: '1',
  OPENCLAW_SKIP_CHANNELS: '1', OPENCLAW_SKIP_CRON: '1', OPENCLAW_HOME: home,
  OPENCLAW_STATE_DIR: state, OPENCLAW_WORKSPACE_DIR: workspace, OPENCLAW_CONFIG_PATH: configPath,
  OPENCLAW_GATEWAY_PORT: String(port),
};
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, env);
const { GatewayClient } = await import(join(dist, 'plugin-sdk/gateway-runtime.js'));
const direct = ['voice-direct-tools', 'tool-events', 'voice-feishu-actor-v1'];
const caps = [...direct, 'voice-workspace-exec-v1'];
const clients = [];
let gateway, recent = '';
const missingAdmission = 'Secret egress proxy requires an admitted agent run instance';
function start() {
  recent = '';
  const observer = arm === 'fixed' ? ['--import', new URL('./voice-x-admission-observe.mjs', import.meta.url).href] : [];
  gateway = spawn(process.execPath, [...observer, join(dist, 'index.js'), 'gateway', '--port', String(port)],
    { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [gateway.stdout, gateway.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', text => { recent = (recent + text).slice(-48_000); });
  }
}
async function connect(capabilities, owner = true) {
  const deadline = Date.now() + 150_000;
  let migrated = false;
  while (Date.now() < deadline) {
    if (gateway.exitCode !== null || gateway.signalCode) {
      if (!migrated && recent.includes('Restart OpenClaw so state migrations run')) {
        migrated = true;
        start();
        continue;
      }
      throw Error('Isolated Gateway exited before connect');
    }
    const client = await new Promise(resolve => {
      const timer = setTimeout(fail, 4000);
      const c = new GatewayClient({
        url: 'ws://127.0.0.1:' + port, token, deviceIdentity: null, clientName: 'cli', mode: 'cli',
        scopes: ['operator.read', 'operator.write', ...(owner ? ['operator.admin'] : [])], caps: capabilities,
        onHelloOk: () => { clearTimeout(timer); resolve(c); },
        onConnectError: fail,
      });
      function fail() { clearTimeout(timer); c.stop(); resolve(null); }
      c.start();
    });
    if (client) { clients.push(client); return client; }
    await sleep(500);
  }
  throw Error('No handshake on disposable Gateway');
}
const invoke = (client, sessionKey, name, args) => client.request('tools.invoke',
  { agentId, sessionKey, name, args, idempotencyKey: randomUUID() }, { timeoutMs: 20_000 });
const exec = (client, key, command, options = {}) => invoke(client, key, 'exec', { command, ...options });
const text = result => result.output?.content?.map(c => c.text).join('') ?? '';
const details = result => result.output?.details ?? {};
const marker = file => join(workspace, file);
async function deny(label, client, key, requireProxy = false) {
  recent = '';
  const response = await exec(client, key, 'printf denied > ' + label).catch(err => {
    if (err.code !== 'INVALID_REQUEST' && err.code !== 'FORBIDDEN') throw err;
    return { ok: false, error: { code: err.code } };
  });
  assert.equal(response.ok, false, label + ': unexpected exec success');
  assert.equal(existsSync(marker(label)), false);
  if (requireProxy) {
    assert.equal(response.error?.code, 'internal_error');
    for (let i = 0; i < 30 && !recent.includes(missingAdmission); i++) await sleep(50);
    assert.ok(recent.includes(missingAdmission), 'did not reproduce missing admission');
  }
  return response.error?.code;
}

try {
  start();
  const owner = await connect(caps);
  const created = await owner.request('sessions.create', { agentId, key: 'agent:makaron:explicit:voice-x-' + randomUUID() });
  assert.ok(created.ok && created.sessionId && created.key && !created.runStarted);
  const key = created.key;
  const catalog = await owner.request('tools.effective', { agentId, sessionKey: key });
  for (const name of ['exec', 'process', 'read']) assert.ok(catalog.groups.some(g => g.tools.some(t => t.id === name)), name + ' missing');
  const proof = { arm, proxy: true, privateSession: true, noModelTurn: true };
  if (arm === 'baseline') {
    proof.missingAdmission = await deny('unpatched', owner, key, true);
  } else {
    proof.noNewCapability = await deny('no-cap', await connect(direct), key, true);
    proof.noAdmin = await deny('not-owner', await connect(caps, false), key);
    proof.unbound = await deny('not-bound', owner, 'agent:makaron:explicit:voice-x-' + randomUUID());
    const front = await exec(owner, key, 'printf front > front.txt && printf foreground-ok');
    assert.equal(front.ok, true);
    assert.equal(details(front).status, 'completed');
    assert.equal(details(front).exitCode, 0);
    assert.match(text(front), /foreground-ok/u);
    assert.equal(readFileSync(marker('front.txt'), 'utf8'), 'front');
    proof.foreground = true;
    // A synthetic proxy handshake stays inside loopback; no saved secrets or external endpoint.
    writeFileSync(marker('voice-x-proof.py'), [
      'from urllib.request import urlopen',
      'from urllib.error import HTTPError',
      'from os import environ',
      'environ["http_proxy"] = environ["HTTP_PROXY"]',
      'environ["no_proxy"] = ""',
      'try: urlopen("http://probe.invalid/health", timeout=3)',
      'except HTTPError as error:',
      '    assert error.code == 502, error.code',
      '    print("admitted-while-running")',
      'else: raise SystemExit(1)',
    ].join('\n'), { flag: 'wx', mode: 0o600 });
    const long = await exec(owner, key, 'sleep 1 && python3 voice-x-proof.py && printf once >> background.txt', { background: true });
    assert.equal(long.ok, true);
    assert.equal(details(long).status, 'running');
    const sessionId = details(long).sessionId;
    assert.ok(sessionId);
    let poll;
    for (let i = 0; i < 5; i++) {
      poll = await invoke(owner, key, 'process', { action: 'poll', sessionId, timeout: 2000 });
      assert.equal(poll.ok, true);
      if (details(poll).status !== 'running') break;
      await sleep(250);
    }
    assert.equal(details(poll).status, 'completed');
    const output = details(poll).aggregated ?? text(poll);
    const failure = output.match(/(?:AssertionError: [0-9]+|[A-Za-z]+Error: [A-Za-z_ ]+|KeyError: 'HTTP_PROXY')/u)?.[0];
    assert.equal(details(poll).exitCode, 0, failure ?? 'background proof failed');
    assert.match(details(poll).aggregated ?? text(poll), /admitted-while-running/u);
    const receipt = await invoke(owner, key, 'read', { path: 'background.txt' });
    assert.equal(receipt.ok, true);
    assert.match(text(receipt), /once/u);
    assert.equal(readFileSync(marker('background.txt'), 'utf8'), 'once');
    const observed = JSON.parse(readFileSync(join(state, 'background.json'), 'utf8'));
    assert.deepEqual(observed, { id: sessionId, notify: false });
    proof.noBackgroundWake = true;
    proof.background = proof.poll = proof.authorityWhileRunning = proof.workspaceReadback = true;
  }
  console.log(JSON.stringify(proof));
} catch (err) {
  console.error(recent.replaceAll(token, '[private]').split('\n').filter(line => /error|fail|invalid|refused|egress/iu.test(line)).slice(-12).join('\n').slice(-2000));
  throw err;
} finally {
  for (const client of clients) client.stop();
  if (gateway && gateway.exitCode === null && !gateway.signalCode) {
    const stopped = once(gateway, 'close');
    gateway.kill('SIGTERM');
    await Promise.race([stopped, sleep(20_000, null, { ref: false })]);
    if (gateway.exitCode === null && !gateway.signalCode) gateway.kill('SIGKILL');
    await stopped;
  }
}
