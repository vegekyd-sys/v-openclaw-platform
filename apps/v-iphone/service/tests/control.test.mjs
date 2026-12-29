// Synthetic: a fake Poki phone (its own Ed25519 key, made-up screens) dials the relay over a real
// WebSocket. This proves the protocol and the operator's rules, not a real iPhone.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateKeyPairSync, sign, randomBytes, randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {createPokiRelay, base32, secretHash, parseConnectorURL} from '../lib/poki-relay.mjs';
import {createPokiWorker, readPokiAnswer, readPokiStatus} from '../lib/worker.mjs';
import {readScreen} from '../lib/screen.mjs';
import {iphoneCall, iphoneOperation} from '../lib/tools.mjs';

function phoneKey() {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const raw = publicKey.export({format: 'der', type: 'spki'}).subarray(12);
  return {raw, privateKey, label: base32(raw)};
}

const screenText = (app, lines = [], extra = '') => `app: ${app}   read: 2026-12-06T12:00:00Z (420 ms)${extra}\n${lines.join('\n')}`;

/** A phone that answers MCP like PokiCore: initialize, then tools/call through `answer`. */
async function dialPhone(port, key, secret, answer, {access, session = 's1'} = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/${key.label}/connect`);
  const calls = [];
  await new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('message', data => {
      const frame = JSON.parse(data.toString());
      if (frame.t === 'challenge') {
        const message = Buffer.concat([Buffer.from(`poki-relay-v1:${key.label}:`), Buffer.from(frame.nonce, 'base64')]);
        ws.send(JSON.stringify({t: 'hello', v: 1, key: key.raw.toString('base64'), sig: sign(null, message, key.privateKey).toString('base64'),
          access: access ?? [secretHash(secret)], app: '0.5.2'}));
      } else if (frame.t === 'ready') resolve();
      else if (frame.t === 'req') {
        const body = JSON.parse(frame.body);
        const reply = result => ws.send(JSON.stringify({t: 'res', id: frame.id, status: result === null ? 202 : 200,
          headers: {'content-type': 'application/json', 'mcp-session-id': session}, body: result === null ? '' : JSON.stringify({jsonrpc: '2.0', id: body.id, result})}));
        if (body.method === 'initialize') reply({protocolVersion: '2025-06-18', capabilities: {tools: {}}});
        else if (body.method === 'notifications/initialized') reply(null);
        else if (body.method === 'tools/call') {
          calls.push(body.params);
          Promise.resolve(answer(body.params)).then(out => {
            if (out === undefined) return;
            // A string is the text alone; {text, image} adds a screenshot as Poki attaches it.
            const content = typeof out === 'string' ? [{type: 'text', text: out}]
              : [{type: 'text', text: out.text}, ...(out.image ? [{type: 'image', data: out.image, mimeType: 'image/jpeg'}] : [])];
            reply({content, isError: false});
          });
        }
      }
    });
    ws.on('close', code => reject(Object.assign(Error('closed'), {code})));
  });
  return {ws, calls};
}

async function harness(t, options = {}) {
  const key = phoneKey(), secret = randomBytes(32).toString('base64url');
  const relay = createPokiRelay({phones: [{label: key.label, secretHash: secretHash(secret)}], ...options});
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => relay.handleUpgrade(req, socket, head));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { relay.close(); server.close(); });
  return {key, secret, relay, port: server.address().port};
}

const model = decisions => {
  const seen = [];
  const complete = async function* ({messages}) { seen.push(messages.at(-1).content); yield JSON.stringify(decisions.shift() ?? {stuck: 'no plan'}); };
  return {complete, seen};
};

test('connector URL keeps only the label and the secret hash', () => {
  const key = phoneKey();
  const parsed = parseConnectorURL(`https://relay.example/v1/${key.label}/${'a'.repeat(43)}/mcp`);
  assert.equal(parsed.label, key.label);
  assert.equal(parsed.secretHash, secretHash('a'.repeat(43)));
  assert.equal(parseConnectorURL('https://relay.example/v1/short/secret/mcp'), null);
});

test('a phone with the right key and connector is accepted and answers tools/call', async t => {
  const h = await harness(t);
  const phone = await dialPhone(h.port, h.key, h.secret, () => screenText('Calculator'));
  t.after(() => phone.ws.close());
  assert.equal(h.relay.connected(h.key.label), true);
  const result = await h.relay.callTool(h.key.label, 'look', {picture: false});
  assert.equal(readScreen(result).app, 'Calculator');
  assert.equal(readScreen(result).readMs, 420);
});

test('a phone whose connector list lacks V is refused', async t => {
  const h = await harness(t);
  await assert.rejects(dialPhone(h.port, h.key, h.secret, () => '', {access: [secretHash('someone else')]}), error => error.code === 4401);
  assert.equal(h.relay.connected(h.key.label), false);
});

test('a key that does not match the label is refused', async t => {
  const h = await harness(t);
  const stranger = phoneKey();
  await assert.rejects(dialPhone(h.port, {...stranger, label: h.key.label}, h.secret, () => ''), error => error.code === 4401);
});

test('sockets that never say hello are bounded; the owner phone still gets in once they go', async t => {
  const h = await harness(t, {maxWaiting: 2});
  const silent = [];
  const closes = [];
  for (let i = 0; i < 3; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/v1/${h.key.label}/connect`);
    silent.push(ws);
    closes.push(new Promise(resolve => ws.on('close', code => resolve(code))));
    // The first two get a challenge; the third is closed before one is sent.
    await Promise.race([new Promise(resolve => ws.on('message', resolve)), closes[i]]);
  }
  const third = await Promise.race([closes[2], new Promise(r => setTimeout(() => r('open'), 1000))]);
  assert.equal(third, 4429, 'the third waiting socket is refused');
  for (const ws of silent) ws.terminate();
  await Promise.all(closes.slice(0, 2));
  const phone = await dialPhone(h.port, h.key, h.secret, () => screenText('示例音乐'));
  t.after(() => phone.ws.close());
  assert.equal(h.relay.connected(h.key.label), true);
});

test('the private config can hold the hash alone, and must be private', async t => {
  const {mkdtemp, writeFile, chmod} = await import('node:fs/promises');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {readIphoneConfig} = await import('../lib/tools.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'iphone-config-'));
  const key = phoneKey(), file = join(dir, 'phones.json');
  await writeFile(file, JSON.stringify({phones: [{owner: 'owner-fixture', label: key.label, secretHash: secretHash('fixture-secret')}]}), {mode: 0o600});
  assert.deepEqual(readIphoneConfig(file).phones, [{owner: 'owner-fixture', label: key.label, secretHash: secretHash('fixture-secret')}]);
  await chmod(file, 0o644);
  assert.throws(() => readIphoneConfig(file), /private/u);
});

test('a captured hello cannot be replayed: the secret hash alone gets nobody in', async t => {
  const h = await harness(t);
  // A real phone connects once; an eavesdropper keeps its hello (key, signature, access hashes).
  let captured;
  {
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/v1/${h.key.label}/connect`);
    await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('message', data => {
        const frame = JSON.parse(data.toString());
        if (frame.t === 'challenge') {
          const message = Buffer.concat([Buffer.from(`poki-relay-v1:${h.key.label}:`), Buffer.from(frame.nonce, 'base64')]);
          captured = {t: 'hello', v: 1, key: h.key.raw.toString('base64'), sig: sign(null, message, h.key.privateKey).toString('base64'), access: [secretHash(h.secret)], app: '0.5.2'};
          ws.send(JSON.stringify(captured));
        } else if (frame.t === 'ready') resolve();
      });
    });
    ws.close();
  }
  // Replaying it on a new connection answers a different nonce, so the signature no longer verifies.
  const replay = new WebSocket(`ws://127.0.0.1:${h.port}/v1/${h.key.label}/connect`);
  const code = await new Promise(resolve => {
    replay.on('message', data => { if (JSON.parse(data.toString()).t === 'challenge') replay.send(JSON.stringify(captured)); });
    replay.on('close', resolve);
  });
  assert.equal(code, 4401);
  // Nor does the hash with any other key: the label pins the phone's public key.
  const stranger = phoneKey();
  await assert.rejects(dialPhone(h.port, {...stranger, label: h.key.label}, h.secret, () => ''), error => error.code === 4401);
  assert.equal(h.relay.connected(h.key.label), false);
});

test('the connector file is read again: a phone added after start gets in, a removed one is dropped', async t => {
  const {mkdtempSync, writeFileSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {createIphoneService} = await import('../server.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'iphone-reload-')), file = join(directory, 'connector.json');
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  writeFileSync(file, JSON.stringify({phones: []}), {mode: 0o600});
  let clock = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + clock;
  t.after(() => { Date.now = realNow; });
  const quiet = {info() {}, warn() {}};
  const iphone = createIphoneService({V_IPHONE_CONNECTOR_FILE: file, V_IPHONE_OWNER: 'owner-fixture'}, {log: quiet});
  assert.equal(iphone.operator.configured(), false);
  const server = iphone.server;
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => iphone.close());
  const port = server.address().port, key = phoneKey(), secret = randomBytes(32).toString('base64url');

  await assert.rejects(dialPhone(port, key, secret, () => screenText('Calculator')), /404/u);
  assert.equal(iphone.relay.handles(`/v1/${key.label}/connect`), false, 'closed: no phone in the file, the path is not taken');
  writeFileSync(file, JSON.stringify({phones: [{owner: 'owner-fixture', label: key.label, secretHash: secretHash(secret)}]}), {mode: 0o600});
  clock += 1500;
  const phone = await dialPhone(port, key, secret, () => screenText('Calculator'));
  t.after(() => phone.ws.close());
  assert.equal(iphone.operator.configured(), true);
  assert.equal(iphone.operator.connected(), true);
  assert.equal(iphone.relay.handles(`/v1/${key.label}/connect`), true);

  writeFileSync(file, JSON.stringify({phones: []}), {mode: 0o600});
  clock += 1500;
  assert.equal(iphone.relay.handles(`/v1/${key.label}/connect`), false, 'removal closes the relay at the next dial');
  assert.equal(iphone.operator.connected(), false);
  assert.deepEqual(iphone.relay.labels(), []);

  // Two phones in the file; one removed: that one is refused at its next dial, the other still gets in.
  const other = phoneKey(), otherSecret = randomBytes(32).toString('base64url');
  const both = [{owner: 'owner-fixture', label: key.label, secretHash: secretHash(secret)}, {owner: 'someone', label: other.label, secretHash: secretHash(otherSecret)}];
  writeFileSync(file, JSON.stringify({phones: both}), {mode: 0o600});
  clock += 1500;
  const again = await dialPhone(port, key, secret, () => screenText('Calculator'));
  t.after(() => again.ws.close());
  writeFileSync(file, JSON.stringify({phones: both.slice(1)}), {mode: 0o600});
  clock += 1500;
  await assert.rejects(dialPhone(port, key, secret, () => screenText('Calculator')), /404/u);
  assert.equal(iphone.relay.connected(key.label), false, 'its live link is dropped too');
  const kept = await dialPhone(port, other, otherSecret, () => screenText('Calculator'));
  t.after(() => kept.ws.close());

  assert.throws(() => createIphoneService({}), /V_IPHONE_CONNECTOR_FILE/u);
});

// A made-up "screenshot": random bytes standing in for a JPEG; only its passage is checked.

// Poki's hand-off answers, in the shape AskPoki.swift / ChatModel.runDelegated give them.
const WORKING = 'working: Poki is still on the task. Call ask_poki with {"check": true} in a minute for the result.';
const finished = (summary, {answer, said = '好的。', done = true} = {}) =>
  [`result: ${done ? 'done' : 'not done'}: ${summary}`, ...(answer ? [answer] : []), `Poki said: ${said}`].join('\n');

test('a task goes to Poki whole; a long one is followed with check until its result, which comes back as it is', async t => {
  const h = await harness(t);
  let checks = 0;
  const phone = await dialPhone(h.port, h.key, h.secret, params => {
    if (params.name !== 'ask_poki') return 'unexpected';
    if (params.arguments.task) return WORKING;
    return ++checks < 2 ? WORKING : finished('在示例音乐里放了示例歌');
  });
  t.after(() => phone.ws.close());
  const records = [], stages = [];
  const worker = createPokiWorker({relay: h.relay, label: h.key.label, record: e => records.push(e)});
  const outcome = await worker.run(...iphoneCall('iphone_task', {task: '在示例音乐里放一首示例歌'}), {onStage: s => stages.push(s)});
  assert.deepEqual([outcome.status, outcome.result], ['done', '在示例音乐里放了示例歌']);
  assert.deepEqual(phone.calls.map(c => c.arguments), [{task: '在示例音乐里放一首示例歌'}, {check: true}, {check: true}]);
  assert.deepEqual(stages, ['手机：已交给手机执行']);
  assert.deepEqual([records[0].status, records[0].timing.pokiCalls, records[0].timing.waits], ['done', 3, 2]);
  assert.ok(!JSON.stringify(records).includes('示例歌'), 'neither the task nor the answer is recorded');
});

// Poki's status while its agent works (Core.swift status()): the step under way and an approval.
const STATUS = {
  idle: 'runner: running\nrelay: ready',
  tap: 'runner: running\nrelay: ready\nrunning: do: tap 3',
  type: 'runner: running\nrelay: ready\nrunning: do: type "示例草稿"',
  approval: 'runner: running\nrelay: ready\napproval waiting on the phone: 发送示例消息 (send, id a1)\nrunning: do: tap 7',
};

test('while Poki works its status is followed: each step and an approval are stages, nothing of either is passed on or recorded', async t => {
  const h = await harness(t);
  const script = ['idle', 'tap', 'tap', 'type', 'approval', 'approval', 'tap'];
  let reads = 0, release;
  const finishedNow = new Promise(resolve => { release = resolve; });
  const phone = await dialPhone(h.port, h.key, h.secret, params => {
    if (params.name === 'status') { const text = STATUS[script[Math.min(reads, script.length - 1)]]; if (++reads === script.length) release(); return text; }
    if (params.arguments.task) return WORKING;
    return finishedNow.then(() => finished('给示例好友发了消息'));
  });
  t.after(() => phone.ws.close());
  const records = [], stages = [];
  const worker = createPokiWorker({relay: h.relay, label: h.key.label, record: e => records.push(e), statusEveryMs: 10});
  const outcome = await worker.run('task', {task: '给示例好友发一条示例消息'}, {onStage: (stage, {detail} = {}) => stages.push([stage, detail])});
  assert.equal(outcome.status, 'done');
  const handed = '手机：已交给手机执行', approval = '手机：有一步在等你在手机上确认，确认后才能继续', settled = '手机：那一步的确认已经处理了';
  // Steps count within a stage; only the approval and its end are new stages.
  assert.deepEqual(stages.slice(0, 5), [[handed, undefined], [handed, '已做 1 步'], [handed, '已做 2 步'], [approval, '已做 3 步'], [settled, '已做 4 步']]);
  assert.deepEqual([...new Set(stages.map(([stage]) => stage))], [handed, approval, settled], 'three states, however many steps');
  assert.ok(!stages.flat().some(s => /示例/u.test(s ?? '')), 'what a step or the approval is for stays on the phone');
  const timing = records[0].timing;
  assert.ok(timing.statusReads >= script.length && timing.steps >= 4 && timing.approvals === 1 && timing.firstStepMs > 0 && timing.approvalWaitMs >= 0, JSON.stringify(timing));
  assert.ok(!/示例|tap \d|do: /u.test(JSON.stringify(records)), 'no step or approval content is recorded');
});

test("Poki's status is read by its structure", () => {
  assert.deepEqual(readPokiStatus(STATUS.approval), {running: 'do: tap 7', approval: {summary: '发送示例消息', id: 'a1'}});
  assert.deepEqual(readPokiStatus(STATUS.idle), {running: null, approval: null});
});

test("Poki's answer is read by its structure: the answer line first, a task not done says why", () => {
  assert.deepEqual(readPokiAnswer(finished('读了屏幕', {answer: '页面上是示例川菜馆，4.8 分'})).say, '页面上是示例川菜馆，4.8 分');
  const notDone = readPokiAnswer(finished('没找到示例好友', {done: false}) + '\nerror: 联系人不存在');
  assert.deepEqual([notDone.state, notDone.say], ['not_done', '没找到示例好友 联系人不存在']);
  assert.equal(readPokiAnswer('Poki said: 屏幕上是设置页').state, 'answered');
  assert.equal(readPokiAnswer(WORKING).state, 'working');
});

test('a phone whose Poki agent is off says how to turn it on; busy and offline are said at once', async t => {
  const h = await harness(t);
  const offline = createPokiWorker({relay: h.relay, label: h.key.label});
  assert.equal((await offline.run('task', {task: '打开示例相册'})).status, 'offline');
  let reply = 'unknown tool ask_poki; the tools are look, do, status';
  const phone = await dialPhone(h.port, h.key, h.secret, () => reply);
  t.after(() => phone.ws.close());
  const worker = createPokiWorker({relay: h.relay, label: h.key.label});
  // Poki marks an unknown tool isError: true, which the fake phone above does not.
  const off = await createPokiWorker({relay: {...h.relay, connected: () => true, callTool: async () => ({content: [{type: 'text', text: reply}], isError: true})}, label: h.key.label}).run('task', {task: '打开示例相册'});
  assert.equal(off.status, 'unavailable');
  assert.match(off.message, /V Voice.*控制这台 iPhone/u);
  assert.doesNotMatch(off.message, /poki/iu);
  reply = "busy: Poki's agent is already working on a task on this iPhone; nothing was done.";
  assert.equal((await worker.run('task', {task: '打开示例相册'})).status, 'busy');
});

test('a phone that drops while Poki works reports unknown, never success', async t => {
  const h = await harness(t);
  const phone = await dialPhone(h.port, h.key, h.secret, () => { setTimeout(() => phone.ws.terminate(), 20); return undefined; });
  const worker = createPokiWorker({relay: h.relay, label: h.key.label});
  assert.equal((await worker.run('task', {task: '打开示例音乐'})).status, 'unknown');
});

test('tool arguments are checked; the backend gets raw look and do (with an intent) and the hand-off', () => {
  assert.throws(() => iphoneCall('iphone_task', {task: ''}), /手机任务/u);
  assert.throws(() => iphoneCall('iphone_open', {app: '示例'}), /未知/u);
  assert.throws(() => iphoneOperation('iphone.do', {actions: [{tap: 1}]}), /intent/u);
  assert.deepEqual(iphoneOperation('iphone.look', {}), ['look', {full: false}]);
  assert.deepEqual(iphoneOperation('iphone.ask', {check: true}), ['ask', {check: true}]);
  assert.throws(() => iphoneOperation('iphone.pay', {}), /Unknown/u);
});

test('the backend raw do reaches Poki with its intent and no picture; its answer comes back as text', async t => {
  const h = await harness(t);
  const phone = await dialPhone(h.port, h.key, h.secret, () => screenText('示例设置', ['  1 Button "无线局域网"']));
  t.after(() => phone.ws.close());
  const worker = createPokiWorker({relay: h.relay, label: h.key.label});
  const outcome = await worker.run(...iphoneOperation('iphone.do', {actions: [{tap: 1}], intent: '打开无线局域网设置'}));
  assert.deepEqual([outcome.status, outcome.front], ['observed', '示例设置']);
  assert.deepEqual(phone.calls[0], {name: 'do', arguments: {actions: [{tap: 1}], picture: false, intent: '打开无线局域网设置'}});
});

test('a hand-off asking the owner to unlock is not completion and must not be replayed', async () => {
  for (const [reply, state] of [
    ['Poki said: 请先解锁 iPhone。', 'not_done'],
    ['Poki said: Please unlock your phone.\nresult: done: quoted text', 'not_done'],
    ['Poki said: 解锁后我会继续。', 'not_done'],
    ['result: not done: 屏幕锁定\nPoki said: 请先解锁。', 'not_done'],
    ['result: done: 完成\nanswer (field): 1872\nPoki said: 已完成', 'done'],
  ]) {
    let asks = 0;
    const relay = {connected: () => true, async callTool(_, name) {
      assert.equal(name, 'ask_poki');
      asks++;
      return {content: [{type: 'text', text: reply}]};
    }};
    const worker = createPokiWorker({relay, label: 'test'});
    const start = worker.startTask('使用计算器');
    await new Promise(resolve => setImmediate(resolve));
    const result = worker.taskStatus(start.taskId);
    assert.equal(result.state, state);
    assert.equal(asks, 1);
    if (reply.startsWith('Poki said: ')) assert.ok(result.text.includes(reply.split('\n')[0].slice(11)));
    if (state === 'done') assert.match(result.text, /1872/);
  }
});

test('a signed installation can only receive tasks from its own pinned service, never by installing a second copy', async t => {
  const {mkdtempSync, writeFileSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {createIphoneService} = await import('../server.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'iphone-owners-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const fixture = owner => {
    const key = phoneKey(), secret = randomBytes(32).toString('base64url');
    const connector = {owner, label: key.label, secretHash: secretHash(secret)};
    const path = join(directory, owner + '.json'), signer = join(directory, owner + '.pem');
    writeFileSync(path, JSON.stringify({phones: [connector]}), {mode: 0o600});
    writeFileSync(signer, generateKeyPairSync('ed25519').privateKey.export({format: 'pem', type: 'pkcs8'}), {mode: 0o600});
    const env = {V_IPHONE_CONNECTOR_FILE: path, V_IPHONE_OWNER_REQUEST_KEY: signer, V_IPHONE_OWNER: owner};
    return {key, secret, env, connector};
  };
  const a = fixture('alpha'), b = fixture('beta');
  const serve = async device => {
    const service = createIphoneService(device.env, {log: {info() {}, warn() {}}});
    await new Promise(r => service.server.listen(0, '127.0.0.1', r));
    t.after(() => service.close());
    return {...service, port: service.server.address().port};
  };
  const call = (server, task) => server.operator.run('task', {task}, {});
  const connect = (server, device) => dialPhone(server.port, device.key, device.secret,
    () => finished(device.connector.owner), {session: randomUUID()});
  const primary = await serve(a);
  await assert.rejects(connect(primary, b), /404/u);
  assert.equal((await call(primary, 'offline')).status, 'offline');
  const owner = await connect(primary, a);
  t.after(() => owner.ws.close());
  // The identical second client, even with its own login, cannot displace the first.
  await assert.rejects(connect(primary, b), /404/u);
  const one = await call(primary, 'first');
  assert.deepEqual([one.status, one.result], ['done', 'alpha']);
  assert.deepEqual(owner.calls.map(c => c.arguments.task), ['first']);
  assert.ok(owner.calls[0].arguments.personalV.signature);

  // Separate provisioning is required. Neither dispatcher accepts a receiver selector.
  const secondary = await serve(b);
  await assert.rejects(connect(secondary, a), /404/u);
  const other = await connect(secondary, b);
  t.after(() => other.ws.close());
  const [left, right] = await Promise.all([call(primary, 'alpha only'), call(secondary, 'beta only')]);
  assert.deepEqual([left.result, right.result], ['alpha', 'beta']);
  assert.deepEqual(owner.calls.map(c => c.arguments.task), ['first', 'alpha only']);
  assert.deepEqual(other.calls.map(c => c.arguments.task), ['beta only']);
  assert.ok(other.calls[0].arguments.personalV.signature);
  const mixed = join(directory, 'mixed.json');
  writeFileSync(mixed, JSON.stringify({phones: [a.connector, b.connector]}), {mode: 0o600});
  assert.throws(() => createIphoneService({...a.env, V_IPHONE_CONNECTOR_FILE: mixed}), /one owner/u);
});
