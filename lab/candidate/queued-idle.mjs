// No Gateway, channel, model or shared database. Exercise the runtime's actual
// ingress and reply queues, pausing only the admitted execution callback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const dist = path.join(process.env.VLAB_CANDIDATE_RUNTIME, 'openclaw', 'dist');
const tmp = fs.mkdtempSync(path.join(process.cwd(), 'queued-idle-'));
for (const k of Object.keys(process.env)) if (!['PATH', 'LANG'].includes(k)) delete process.env[k];
Object.assign(process.env, {
  HOME: tmp,
  OPENCLAW_STATE_DIR: tmp,
  OPENCLAW_CONFIG_PATH: path.join(tmp, 'openclaw.json'),
});
fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, '{}');
const load = async (name) => {
  const file = path.join(dist, name);
  console.log(name, createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  return import(file);
};
const { n: enqueue, r: depth } = await load('queue-CsUB-_ct.js');
const { c: schedule } = await load('drain-DGguQ6YB.js');
const { t: makeQueue } = await load('ingress-queue-C7H3VLUf.js');
const { n: makeDrain } = await load('ingress-drain-DnD8A5M1.js');
const { m: registry, F: markStarted, z: afterClear } = await load('reply-run-registry.registry-DWAbDPHN.js');
const { i: visible } = await load('session-active-runs-CAmWpnXM.js');
const { restartHandlers } = await load('restart-4i11OkX0.js');
async function preflight() {
  let reply;
  await restartHandlers['gateway.restart.preflight']({
    respond(ok, data) {
      assert.ok(ok);
      reply = data;
    },
  });
  return reply;
}
async function roots() {
  return (await preflight()).blockers
    .filter((x) => x.kind === 'root-request')
    .map((x) => x.message)
    .join(',');
}

// Use the real preflight result and the chat.history activity projection.
// The transport is a fixture, so the helper cannot reach a Gateway.
const sdk = path.join(tmp, 'dist', 'plugin-sdk');
fs.mkdirSync(sdk, { recursive: true });
fs.writeFileSync(
  path.join(sdk, 'gateway-runtime.js'),
  `
exports.GatewayClient = class {
  constructor(opts){this.opts=opts;}
  start(){this.opts.onHelloOk();}
  async request(method,params){
    const {snapshot,info}=JSON.parse(process.env.FIXTURE);
    if(method==='gateway.restart.preflight') return snapshot;
    if(method==='chat.history' && params.sessionKey===info.key) return {sessionInfo:info};
    throw Error('unexpected RPC');
  }
  stop(){}
};
`,
);
async function probe(key, activity) {
  const info = {
    key,
    hasActiveRun: activity.active,
    status: activity.status ?? (activity.active ? 'running' : 'done'),
  };
  const snapshot = await preflight();
  const stdout = execFileSync(
    process.execPath,
    [
      'scripts/v-self-restart-gateway.mjs',
      '--core',
      tmp,
      '--config',
      process.env.OPENCLAW_CONFIG_PATH,
      '--port',
      '1',
      '--followups',
      '1',
    ],
    {
      input: JSON.stringify([key]),
      encoding: 'utf8',
      timeout: 5000,
      env: { HOME: tmp, FIXTURE: JSON.stringify({ snapshot, info }) },
    },
  );
  return JSON.parse(stdout).activeFollowup;
}
const until = async (fn) => {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await sleep(10);
  }
  assert.fail('timed out: ' + fn);
};
for (const mode of ['hold', 'release']) {
  const queue = makeQueue({ channelId: 'feishu', accountId: mode, stateDir: tmp });
  const calls = [],
    gates = [],
    key = 'agent:fixture:feishu:group:oc_' + mode;
  const active = () =>
    visible({ context: {}, requestedKey: key, canonicalKey: key, agentId: 'fixture', sessionId: mode });
  const first = registry.begin({ sessionKey: key, sessionId: mode, resetTriggered: false });
  const run = async (item) => {
    const op = registry.begin({
      sessionKey: key,
      sessionId: mode,
      turnKind: 'queued_followup',
      resetTriggered: false,
    });
    const gate = Promise.withResolvers();
    gates.push(gate);
    await item.turnAdoptionLifecycle.onAdopted();
    markStarted(op);
    calls.push(item.messageId);
    await gate.promise;
    op.complete();
  };
  const drain = makeDrain({
    queue,
    deferredLaneOccupancy: mode,
    dispatchClaimedEvent: async ({ id }, life) => {
      await Promise.resolve(); // Feishu awaits its dispatcher before deferring.
      assert.ok(
        enqueue(
          key,
          {
            messageId: id,
            prompt: id,
            run: { sessionId: mode, sessionKey: key },
            turnAdoptionLifecycle: life,
          },
          { mode: 'steer', debounceMs: 0, cap: 20, drop: 'summarize' },
          'message-id',
          run,
          false,
        ),
      );
      return { kind: 'deferred' };
    },
  });
  const push = async (id) => {
    await queue.enqueue(id, { text: id }, { laneKey: 'chat:same' });
    return (await drain.drainOnce()).started;
  };
  assert.equal(await push('C'), 1);
  await until(() => depth(key) === 1);
  assert.equal(await push('A'), mode === 'hold' ? 0 : 1);
  await until(() => depth(key) === (mode === 'hold' ? 1 : 2));
  assert.doesNotMatch(await roots(), /session:followup-drain/);
  assert.equal(await probe(key, active()), false);
  afterClear(first, () => schedule(key, run));
  first.complete();
  await until(() => calls.length === 1);
  console.log(mode, calls, await roots(), active());
  assert.equal(active().active, true);
  assert.notEqual(active().status, 'queued');
  assert.match(await roots(), /session:followup-drain/);
  assert.equal(await probe(key, active()), true);
  if (mode === 'hold') assert.equal((await drain.drainOnce()).started, 1);
  assert.equal(await push('B'), mode === 'hold' ? 0 : 1);
  assert.deepEqual(calls, ['C']);
  gates[0].resolve();
  await until(() => calls.length === 2);
  if (mode === 'hold') assert.equal((await drain.drainOnce()).started, 1);
  gates[1].resolve();
  await until(() => calls.length === 3);
  assert.deepEqual(calls, ['C', 'A', 'B']);
  gates[2].resolve();
  await drain.waitForIdle();
  await until(async () => !(await roots()).includes('session:followup-drain'));
  assert.equal(depth(key), 0);
  assert.equal(active().active, false);
  assert.equal(await probe(key, active()), false);
  console.log(mode, calls, 'settled');
  drain.dispose();
}

// A completed ingress event (admission, not turn completion) is not recovered.
// Simulate process loss after two other claims were acquired, before adoption.
const queue = makeQueue({ channelId: 'feishu', accountId: 'crash', stateDir: tmp });
const old = makeDrain({
  queue,
  deferredLaneOccupancy: 'release',
  dispatchClaimedEvent: async ({ id }, life) => {
    if (id === 'C') {
      await life.onAdopted();
      return;
    }
    return { kind: 'deferred' };
  },
});
for (const id of ['C', 'A', 'B']) {
  await queue.enqueue(id, { text: id }, { laneKey: 'chat:crash' });
  assert.equal((await old.drainOnce()).started, 1);
  await until(async () => (await queue.listClaims()).length === ['C', 'A', 'B'].indexOf(id));
}
assert.deepEqual((await queue.listClaims()).map((c) => c.id).sort(), ['A', 'B']);
const seen = [];
const fresh = makeDrain({
  queue,
  dispatchClaimedEvent: async ({ id }, life) => {
    seen.push(id);
    await life.onAdopted();
  },
});
assert.equal((await fresh.drainOnce()).started, 0);
old.dispose(); // detaches the owner; leaves claims on disk
for (const id of ['A', 'B']) {
  assert.equal((await fresh.drainOnce()).started, 1);
  await fresh.waitForIdle();
  assert.equal(seen.at(-1), id);
}
assert.deepEqual(seen, ['A', 'B']);
assert.equal((await fresh.drainOnce()).started, 0);
fresh.dispose();
console.log('recovered once', seen);

// A different PID can also disappear without dispose(). Stop only a synthetic
// child with private SQLite claims, with no cleanup or shutdown handler.
const child = `
  const {t:makeQueue} = await import(process.argv[1]);
  const {n:makeDrain} = await import(process.argv[2]);
  const queue=makeQueue({channelId:'feishu', accountId:'lost', stateDir:process.env.OPENCLAW_STATE_DIR});
  const drain=makeDrain({queue,deferredLaneOccupancy:'release',dispatchClaimedEvent:async({id}, life)=>{
    if(id==='C') {await life.onAdopted(); return;}
    return {kind:'deferred'};
  }});
  for(const id of ['C','A','B']) {
    await queue.enqueue(id,{text:id},{laneKey:'chat:lost'});
    if ((await drain.drainOnce()).started!==1) throw Error('failed to dispatch');
    if(id==='C') await drain.waitForIdle();
    await new Promise(resolve=>setImmediate(resolve));
  }
  if ((await queue.listClaims()).length!==2) throw Error('claims missing');
  process.exit(0);
`;
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '-e',
    child,
    path.join(dist, 'ingress-queue-C7H3VLUf.js'),
    path.join(dist, 'ingress-drain-DnD8A5M1.js'),
  ],
  { timeout: 15000 },
);
const lost = makeQueue({ channelId: 'feishu', accountId: 'lost', stateDir: tmp });
assert.deepEqual((await lost.listClaims()).map((c) => c.id).sort(), ['A', 'B']);
const recovered = [];
const takeover = makeDrain({
  queue: lost,
  dispatchClaimedEvent: async ({ id }, life) => {
    recovered.push(id);
    await life.onAdopted();
  },
});
for (let i = 0; i < 2; i++) {
  assert.equal((await takeover.drainOnce()).started, 1);
  await takeover.waitForIdle();
}
assert.deepEqual(recovered, ['A', 'B']);
assert.equal((await takeover.drainOnce()).started, 0);
takeover.dispose();
console.log('dead PID recovered once', recovered);
