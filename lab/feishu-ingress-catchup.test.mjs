import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { CATCHUP_MODULE, MARKER, patchFeishuMonitor } from './patch-feishu-ingress-catchup.mjs';

const read = (url) => fs.readFileSync(new URL(url, import.meta.url), 'utf8');
// Base: the Feishu monitor on V and shared VLab (31238429… = feishu-empty-card-discard).
const base = read('./release-files/feishu-empty-card-discard/monitor.account-WFdlCDhR.js');
const patched = read('./release-files/feishu-ingress-catchup/monitor.account-WFdlCDhR.js');

const shipped = read('./release-files/feishu-restart-gap/monitor.account-WFdlCDhR.js');
const combined = read('./release-files/feishu-receipt-recheck/monitor.account-WFdlCDhR.js');
const phone = read('./release-files/feishu-phone-control/monitor.account-WFdlCDhR.js');
const ready = read('./release-files/feishu-ready-gap/monitor.account-WFdlCDhR.js');
const BOT = 'ou_bot';
// objects built inside the vm context have that realm's prototypes
const plain = (v) => JSON.parse(JSON.stringify(v));
const T0 = 1_792_000_000_000;

test('release file is V\'s Feishu monitor plus only this patch', () => {
  assert.equal(patchFeishuMonitor(base), patched);
  assert.throws(() => patchFeishuMonitor(patched), /already patched/);
  assert(patched.includes(CATCHUP_MODULE));
  // every lifecycle hook and the wiring landed once
  assert.equal(patched.split('vFeishuIngressCatchups.get(accountId)?.connectionDown()').length, 4);
  assert.equal(patched.split('vFeishuIngressCatchups.get(accountId)?.connectionUp()').length, 2);
  assert.equal(patched.split('vIngressCatchup?.start();').length, 2);
  assert.equal(patched.split('vIngressCatchup?.stop();').length, 2);
});

test('planned restart changes only the catch-up module on the owner-grant-1224 monitor', () => {
  const previous = read('./release-files/owner-grant-1224/monitor.account-WFdlCDhR.js');
  const sha = text => createHash('sha256').update(text).digest('hex');
  assert.equal(sha(previous), 'e59c83c165a3a363ad08a8db101a9ecfdf9da2e1be688b67e2923d9b5633ec3d');
  assert.ok(combined.includes('event.message.message_type === "merge_forward" ? { ForwardedFromType: "merge_forward" }'));
  const rest = (source, marker) => {
    const start = source.indexOf(marker);
    const end = source.indexOf('// v-feishu-inter-session-bridge-v1');
    assert(start >= 0 && end > start);
    return [sha(source.slice(0, start)), sha(source.slice(end))];
  };
  assert.deepEqual(rest(previous, '// v-feishu-ingress-catchup-v1'), rest(combined, '// v-feishu-restart-gap-v1'));
  assert.equal(sha(shipped), '9e3ef844912b47e5b5bcb2b89b2ef790ebf877be9d4c9733928999358f5fd63c');
  assert.deepEqual(rest(shipped, '// v-feishu-restart-gap-v1'), rest(combined, '// v-feishu-restart-gap-v1'));
  assert.equal(sha(phone), '4fbf250f73d0f11da6452ec90fc57d749f9b0cbc0f3b60897fb6822d3f149b46');
  assert.deepEqual(rest(phone, '// v-feishu-restart-gap-v1'), rest(ready, '// v-feishu-restart-gap-v1'));
  const candidate = JSON.parse(read('../release/source-map.json')).entries.find(row =>
    row.layer === 'feishu' && row.path === 'dist/monitor.account-WFdlCDhR.js' && row.sha256 === sha(ready));
  assert.match(candidate.source, /^versa:[a-f0-9]{40}$/);
  const mapped = JSON.parse(read('../release/source-map.json')).entries.find(row =>
    row.layer === 'feishu' && row.path === 'dist/monitor.account-WFdlCDhR.js' && row.sha256 === sha(combined));
  assert.match(mapped.source, /^versa:[a-f0-9]{40}$/);
});

// Run the real catch-up module against a fake clock, fake timers, a fake Feishu message list and
// a dedupe store with the real store's claim/commit/forget/hasRecent semantics.
function harness({ env = {}, listed = {}, failInvoke = false, store = new Map(), restart } = {}) {
  const clock = { now: T0 };
  const timers = [];
  let interval = null;
  const invoked = [];
  const forwarded = [];
  const lists = [];
  let scopeChecks = 0;
  const logs = [];
  const context = {
    process: { env },
    Date, Math, Number, String, Boolean, Array, Map, Set, Promise, Error, JSON, isFinite,
    console,
    setTimeout: (fn, ms) => { const t = { fn, at: clock.now + ms, unref() {} }; timers.push(t); return t; },
    clearTimeout: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn) => { interval = fn; return { unref() {} }; },
    clearInterval: () => { interval = null; },
    isRecord$1: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
    parseRawEnvelope: (raw) => JSON.parse(raw),
    decryptEnvelope: (envelope) => envelope,
    normalizeNullableString: (v) => (typeof v === 'string' && v.trim() ? v.trim() : null),
    botOpenIds: new Map([['default', BOT]]),
    resolveFeishuMessageDedupeKey: (event) => `text:${event.message.message_id}:${event.message.content}`,
    hasProcessedFeishuMessage: async (key) => store.has(key),
    finalizeFeishuMessageProcessing: async ({ messageId }) => { store.set(messageId, true); return true; },
    forgetProcessedFeishuMessage: async (key) => store.delete(key),
    createFeishuClient: () => { throw new Error('tests pass listMessages'); },
  };
  let moduleText = CATCHUP_MODULE;
  if (restart) {
    const monitor = restart.monitor ?? ready;
    moduleText = monitor.slice(monitor.indexOf('// v-feishu-restart-gap-v1'),
      monitor.indexOf('// v-feishu-inter-session-bridge-v1'));
    Object.assign(context, {
      isRecord: context.isRecord$1,
      fs: { readFileSync: restart.receipt },
      getFeishuRuntime: () => ({
        state: { openKeyedStore: () => ({ entries: () => restart.rows }) },
        config: { current: () => ({}) },
        channel: { commands: { shouldComputeCommandAuthorized: () => false } },
      }),
      resolveFeishuRuntimeAccount: () => ({
        accountId: 'default', appId: 'cli_x', enabled: true, configured: true, config: { dmPolicy: 'open' },
      }),
      resolveFeishuDmIngressAccess: () => ({ ingress: { admission: 'dispatch' } }),
      createFeishuClient: () => ({ application: { scope: { list: () => {
        scopeChecks++;
        return { code: 0, data: { scopes: [{ grant_status: 1, scope_type: 'tenant', scope_name: 'im:message.p2p_msg' }] } };
      } } } }),
    });
  }
  vm.createContext(context);
  vm.runInContext(`${moduleText}\nthis.create = createVFeishuIngressCatchup; this.registry = vFeishuIngressCatchups;`, context);
  const catchup = context.create({
    account: { appId: 'cli_x' },
    accountId: 'default',
    runtime: { log: (m) => logs.push(m), error: (m) => logs.push(`ERR ${m}`) },
    invoke: async (envelope) => {
      if (failInvoke) throw new Error('ingress is stopped');
      invoked.push(envelope);
    },
    listMessages: async (params) => {
      lists.push(params);
      await restart?.duringList?.();
      const items = (listed[params.container_id] ?? []).filter((item) => {
        const s = Math.floor(Number(item.create_time) / 1000);
        return s >= Number(params.start_time) && s <= Number(params.end_time);
      });
      return { code: 0, data: { items, has_more: false } };
    },
    now: restart?.now ?? (() => clock.now),
  });
  const push = catchup.wrapInvoke(async (data) => { forwarded.push(data.header.event_id); });
  const fire = async (ms) => {
    clock.now += ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= clock.now).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      await due.fn();
    }
    await new Promise((r) => setImmediate(r));
  };
  return { catchup, push, fire, clock, invoked, forwarded, lists, logs, store, get scopeChecks() { return scopeChecks; }, tick: () => interval?.(), registry: context.registry };
}

const pushed = (id, chatId, chatType, at, mentions = []) => ({
  schema: '2.0',
  header: { event_id: `ev-${id}`, event_type: 'im.message.receive_v1' },
  event: {
    sender: { sender_id: { open_id: 'ou_user' }, sender_type: 'user' },
    message: { message_id: id, chat_id: chatId, chat_type: chatType, message_type: 'text', create_time: String(at), content: '{"text":"hi"}', mentions: mentions.map((open_id) => ({ key: '@_user_1', id: { open_id }, name: 'V' })) },
  },
});
const item = (id, chatId, at, { sender = 'user', mentions = [], type = 'text' } = {}) => ({
  message_id: id, chat_id: chatId, create_time: String(at), msg_type: type, body: { content: '{"text":"hi"}' },
  sender: { id: sender === 'user' ? 'ou_user' : 'cli_other', id_type: sender === 'user' ? 'open_id' : 'app_id', sender_type: sender, tenant_key: 'tk' },
  mentions: mentions.map((id) => ({ key: '@_user_1', id, id_type: 'open_id', name: 'V' })),
});

test('Dec 24 timing on the combined monitor: only the earlier timestamp fits, no replay on a race or missing receipt', async () => {
  // Synthetic eligible DM data isolates the time boundary, without assuming
  // either real message was eligible or had a warm chat row.
  const at = time => Date.parse(`2026-12-24T${time}+08:00`);
  const invocation = 'c'.repeat(32);
  const stopped = at('22:23:57.000'), connecting = at('22:28:14.047');
  const earlier = at('22:24:53.660'), later = at('22:27:56.877');
  const receipt = JSON.stringify({ invocation, stopped, connecting });
  const eligible = (id, when) => ({ ...item(id, 'oc_dm', when), updated: false, deleted: false });
  for (const mode of ['normal', 'newer push during list', 'missing', 'wrong invocation']) {
    const restart = {
      receipt: () => {
        if (mode === 'missing') throw new Error('ENOENT');
        return mode === 'wrong invocation' ? receipt.replace(invocation, 'd'.repeat(32)) : receipt;
      },
      rows: [{ key: 'default:cli_x:ou_bot:oc_dm', value: {
        chatType: 'p2p', chatId: 'oc_dm', peer: 'ou_user', at: stopped - 5000,
      } }],
    };
    const h = harness({ env: { INVOCATION_ID: invocation }, restart,
      listed: { oc_dm: [eligible('om_early', earlier), eligible('om_edge', later)] } });
    if (mode === 'newer push during list') {
      restart.duringList = () => h.push(pushed('om_new', 'oc_dm', 'p2p', connecting + 5000));
    }
    h.clock.now = connecting + 1047;
    h.catchup.connectionUp();
    await h.fire(60000);
    h.catchup.stop();
    assert.deepEqual(h.logs.filter(l => l.startsWith('ERR')), [], mode);
    assert.deepEqual(h.invoked.map(e => e.event.message.message_id), mode === 'normal' ? ['om_early'] : [], mode);
    if (mode === 'missing' || mode === 'wrong invocation') {
      assert.equal(h.lists.length, 0, mode);
    } else {
      assert.equal(h.lists.length, 1, mode);
      assert.equal(h.lists[0].start_time, String(Math.floor((stopped + 5000) / 1000)));
      assert.equal(h.lists[0].end_time, String(Math.ceil((connecting - 60000) / 1000)));
    }
  }
});

test('Dec 26: only a confirmed, current receipt can start one pass, even after the first check', async () => {
  const at = time => Date.parse(`2026-12-26T${time}+08:00`);
  const stopped = at('21:26:30.315'), connecting = at('21:31:04.622'), up = at('21:31:06.192');
  const invocation = 'a'.repeat(32);
  const late = at('21:32:22.655');
  for (const [mode, published, expected] of [
    ['early', up + 45000, 1], ['late', late, 1], ['replaces old', late, 1],
    ['no receipt', Infinity, 0], ['wrong instance', Infinity, 0], ['expired', connecting + 120001, 0],
    ['stop during wait', late, 0], ['stop during lookup', late, 0],
  ]) {
    const reads = [];
    const restart = {
      receipt: () => {
        reads.push(h.clock.now);
        if (h.clock.now >= published) return JSON.stringify({ invocation, stopped, connecting });
        if (mode === 'replaces old' || mode === 'wrong instance') {
          return JSON.stringify({ invocation: 'b'.repeat(32), stopped, connecting });
        }
        throw new Error('ENOENT');
      },
      get rows() {
        if (mode === 'stop during lookup') h.catchup.stop();
        return [{ key: 'default:cli_x:ou_bot:oc_dm', value: {
          chatType: 'p2p', chatId: 'oc_dm', peer: 'ou_user', at: stopped - 5000,
        } }];
      },
    };
    const dm = { ...item('om_synthetic', 'oc_dm', stopped + 10000), updated: false, deleted: false };
    const h = harness({ env: { INVOCATION_ID: invocation }, restart, listed: { oc_dm: [dm] } });
    h.clock.now = up;
    h.catchup.connectionUp();
    await h.fire(60000);
    assert.deepEqual(reads, [up + 60000], mode);
    assert.equal(h.scopeChecks, mode === 'early' ? 1 : 0, mode);
    if (mode === 'stop during wait') h.catchup.stop();
    h.catchup.connectionUp();
    for (let i = 0; i < 65; i++) await h.fire(1000);
    for (let i = 0; i < 100; i++) await h.fire(5000);
    const count = reads.length;
    await h.fire(180000);
    assert.equal(reads.length, count, mode);
    assert.ok(reads.filter(t => t <= up + 120000).length <= 61, mode);
    assert.ok(count <= 157 && reads.at(-1) <= up + 600000, mode);
    assert.equal(h.scopeChecks, expected, mode);
    assert.equal(h.lists.length, expected, mode);
    assert.equal(h.invoked.length, expected, mode);
    if (expected) {
      assert.equal(h.lists[0].start_time, String(Math.floor((stopped + 5000) / 1000)));
      assert.equal(h.lists[0].end_time, String(Math.ceil((connecting - 60000) / 1000)));
      assert.equal(reads.filter(t => t >= published).length, 1, mode);
    }
    h.catchup.stop();
  }
});

test('a delayed check uses the original connecting time and a frozen clock cannot extend retries', async () => {
  const invocation = 'a'.repeat(32);
  for (const age of [120000, 120001]) {
    const restart = {
      receipt: () => JSON.stringify({ invocation, stopped: T0 - 210000, connecting: T0 }),
      rows: [],
    };
    const h = harness({ env: { INVOCATION_ID: invocation }, restart });
    h.clock.now = T0 + 1570;
    h.catchup.connectionUp();
    await h.fire(age - 1570);
    await h.fire(5000);
    assert.equal(h.logs.filter(l => l.includes('planned restart')).length, age === 120000 ? 1 : 0);
    h.catchup.stop();
  }
  let reads = 0;
  const restart = { now: () => T0, receipt: () => { reads++; throw new Error('ENOENT'); } };
  const h = harness({ env: { INVOCATION_ID: invocation }, restart });
  h.catchup.connectionUp();
  await h.fire(60000);
  for (let i = 0; i < 60; i++) await h.fire(1000);
  assert.equal(reads, 61);
  for (let i = 0; i < 110; i++) await h.fire(5000);
  assert.equal(reads, 157);
  assert.equal(h.scopeChecks, 0);
  assert.equal(h.lists.length, 0);
  h.catchup.stop();
});

test('after a reconnect, a message Feishu never pushed is pulled once and its re-push is dropped', async () => {
  const h = harness({ listed: { oc_dm: [item('m1', 'oc_dm', T0 + 1_000), item('m2', 'oc_dm', T0 + 90_000)] } });
  h.catchup.start();
  assert.equal(h.registry.get('default'), h.catchup);
  await h.push(pushed('m1', 'oc_dm', 'p2p', T0 + 1_000));
  assert.deepEqual(h.forwarded, ['ev-m1']);

  h.clock.now = T0 + 60_000;
  h.catchup.connectionDown();
  h.catchup.connectionDown(); // a second "down" keeps the first start of the gap
  h.clock.now = T0 + 120_000;
  h.catchup.connectionUp();
  assert.equal(h.invoked.length, 0, 'waits for buffered pushes first');
  await h.fire(5_000);

  assert.equal(h.lists.length, 1);
  assert.equal(h.lists[0].start_time, String(Math.floor((T0 + 0) / 1000)), 'window opens a margin before the gap');
  assert.equal(h.invoked.length, 1);
  const ev = h.invoked[0];
  assert.equal(ev.header.event_id, 'v-catchup-m2');
  assert.equal(ev.header.event_type, 'im.message.receive_v1');
  assert.deepEqual(plain(ev.event.sender.sender_id), { open_id: 'ou_user' });
  assert.equal(ev.event.message.chat_type, 'p2p');
  assert.equal(ev.event.message.message_type, 'text');
  assert.equal(ev.event.message.content, '{"text":"hi"}');
  assert(h.store.has('v-catchup:m2'));
  assert(h.logs.some((l) => /listed 2, injected 1, already received 1, errors 0/.test(l)), h.logs.join('\n'));

  // Feishu's re-push of m2, minutes later: acknowledged without reaching the ingress
  h.clock.now = T0 + 700_000;
  await h.push(pushed('m2', 'oc_dm', 'p2p', T0 + 90_000));
  assert.deepEqual(h.forwarded, ['ev-m1']);

  // the follow-up pass a minute later finds nothing new
  await h.fire(60_000);
  assert.equal(h.lists.length, 2);
  assert.equal(h.invoked.length, 1);
  h.catchup.stop();
  assert.equal(h.registry.get('default'), undefined);
});

test('a re-push after a restart is dropped by the persistent marker; on-time pushes skip the lookup', async () => {
  const store = new Map([['v-catchup:m9', true]]);
  const h = harness({ store });
  let lookups = 0;
  const has = store.has.bind(store);
  store.has = (k) => { lookups += 1; return has(k); };
  h.clock.now = T0 + 3_600_000;
  await h.push(pushed('m9', 'oc_g', 'group', T0, [BOT]));
  assert.deepEqual(h.forwarded, []);
  await h.push(pushed('m10', 'oc_g', 'group', h.clock.now - 2_000, [BOT]));
  assert.deepEqual(h.forwarded, ['ev-m10']);
  assert.equal(lookups, 1);
});

test('groups: only bot mentions unless the chat gets every message; never apps, deleted or system', async () => {
  const at = T0 + 30_000;
  const h = harness({ listed: {
    oc_g: [item('a', 'oc_g', at), item('b', 'oc_g', at, { mentions: [BOT] }), item('c', 'oc_g', at, { sender: 'app', mentions: [BOT] }),
      { ...item('d', 'oc_g', at, { mentions: [BOT] }), deleted: true }, item('e', 'oc_g', at, { type: 'system', mentions: [BOT] })],
    oc_all: [item('f', 'oc_all', at), item('g', 'oc_all', at, { mentions: ['ou_someone'] })],
  } });
  h.catchup.start();
  await h.push(pushed('p1', 'oc_g', 'group', T0, [BOT]));
  await h.push(pushed('p2', 'oc_all', 'group', T0, [BOT]));
  await h.push(pushed('p3', 'oc_all', 'group', T0)); // a non-mention push: Feishu sends this chat everything
  h.clock.now = T0 + 20_000;
  h.catchup.connectionDown();
  h.clock.now = T0 + 40_000;
  h.catchup.connectionUp();
  await h.fire(5_000);
  assert.deepEqual(h.invoked.map((e) => e.event.message.message_id).sort(), ['b', 'f', 'g']);
  const b = h.invoked.find((e) => e.event.message.message_id === 'b');
  assert.deepEqual(plain(b.event.message.mentions), [{ key: '@_user_1', id: { open_id: BOT }, name: 'V' }]);
  h.catchup.stop();
});

test('an event-loop stall opens a pull over the stalled time', async () => {
  const h = harness({ listed: { oc_dm: [item('s1', 'oc_dm', T0 + 30_000)] } });
  h.catchup.start();
  await h.push(pushed('s0', 'oc_dm', 'p2p', T0));
  h.clock.now = T0 + 10_000; h.tick();
  h.clock.now = T0 + 11_000; h.tick();
  assert.equal(h.lists.length, 0, 'a normal tick does nothing');
  h.clock.now = T0 + 70_000; h.tick(); // 59 s with no tick: GC freeze
  await h.fire(5_000);
  assert.equal(h.lists.length, 1);
  assert.equal(h.lists[0].start_time, String(Math.floor((T0 + 11_000 - 60_000) / 1000)));
  assert.deepEqual(h.invoked.map((e) => e.event.message.message_id), ['s1']);
  assert(h.logs.some((l) => /event loop stalled 59s/.test(l)));
  h.catchup.stop();
});

test('a failed injection leaves the message to Feishu\'s re-push', async () => {
  const h = harness({ failInvoke: true, listed: { oc_dm: [item('x1', 'oc_dm', T0 + 30_000)] } });
  h.catchup.start();
  await h.push(pushed('x0', 'oc_dm', 'p2p', T0));
  h.catchup.connectionDown();
  h.clock.now = T0 + 40_000;
  h.catchup.connectionUp();
  await h.fire(5_000);
  assert.equal(h.store.has('v-catchup:x1'), false);
  assert(h.logs.some((l) => /errors 1/.test(l)));
  h.clock.now = T0 + 600_000;
  await h.push(pushed('x1', 'oc_dm', 'p2p', T0 + 30_000));
  assert.deepEqual(h.forwarded, ['ev-x0', 'ev-x1']);
  h.catchup.stop();
});

test('nothing happens on the first connect or when the chat list is empty', async () => {
  const h = harness();
  h.catchup.start();
  h.catchup.connectionUp();
  await h.fire(10_000);
  assert.equal(h.lists.length, 0);
  h.catchup.connectionDown();
  h.clock.now += 30_000;
  h.catchup.connectionUp();
  await h.fire(5_000);
  assert.equal(h.lists.length, 0);
  assert(h.logs.some((l) => /chats 0, listed 0, injected 0/.test(l)));
  h.catchup.stop();
});

test('OPENCLAW_FEISHU_INGRESS_CATCHUP=0 and webhook mode leave the dispatcher untouched', () => {
  assert(patched.includes('const VFEISHU_INGRESS_CATCHUP_ENABLED = process.env.OPENCLAW_FEISHU_INGRESS_CATCHUP !== "0";'));
  assert(patched.includes('durableIngress && connectionMode !== "webhook" && VFEISHU_INGRESS_CATCHUP_ENABLED ? createVFeishuIngressCatchup'));
  assert(patched.includes(`// ${MARKER}`));
});

test('Jan 1: the same closed interval remains eligible once after a slow successful start', async () => {
  for (const [delay, downtime] of [[78033, 274307], [121323, 497512], [308707, 210000]]) {
    for (const monitor of [phone, ready]) {
      const invocation = 'a'.repeat(32);
      const connecting = T0;
      const stopped = connecting - downtime;
      const issuedAt = connecting + delay;
      const restart = {
        monitor,
        receipt: () => {
          if (h.clock.now < issuedAt) throw new Error('ENOENT');
          return JSON.stringify({ invocation, stopped, connecting, issuedAt });
        },
        rows: [{ key: 'default:cli_x:ou_bot:oc_dm', value: {
          chatType: 'p2p', chatId: 'oc_dm', peer: 'ou_user', at: stopped - 5000,
        } }],
      };
      const dm = { ...item('om_synthetic', 'oc_dm', stopped + 10000), updated: false, deleted: false };
      const h = harness({ env: { INVOCATION_ID: invocation }, restart, listed: { oc_dm: [dm, dm] } });
      h.clock.now += 1570;
      h.catchup.connectionUp();
      await h.fire(60000);
      while (h.clock.now + 1000 < issuedAt) await h.fire(1000);
      assert.equal(h.scopeChecks, 0);
      h.catchup.connectionUp();
      for (let i = 0; i < 15; i++) await h.fire(1000);
      await h.fire(600000);
      h.catchup.stop();
      const expected = monitor === phone && delay > 120000 ? 0 : 1;
      assert.equal(h.scopeChecks, expected);
      assert.equal(h.lists.length, expected);
      assert.equal(h.invoked.length, expected);
      if (expected) {
        assert.equal(h.lists[0].start_time, String(Math.floor((stopped + 5000) / 1000)));
        assert.equal(h.lists[0].end_time, String(Math.ceil((connecting - 60000) / 1000)));
      }
    }
  }
});

test('a stale, malformed or replaced receipt cannot trigger late external work', async () => {
  const invocation = 'a'.repeat(32);
  const stopped = T0 - 497512;
  const issuedAt = T0 + 308707;
  for (const [mode, fields, at, lists, injections] of [
    ['last fresh ms', { issuedAt }, issuedAt + 120000, 1, 1],
    ['stalled timer', { issuedAt }, issuedAt + 120001, 0, 0],
    ['stalled history', { issuedAt }, issuedAt + 120000, 1, 0],
    ['stalled receipt read', { issuedAt }, issuedAt + 120000, 0, 0],
    ['stalled store', { issuedAt }, issuedAt + 120000, 0, 0],
    ['legacy', {}, T0 + 120001, 0, 0],
    ['future', { issuedAt }, issuedAt - 1, 0, 0],
    ['bad type', { issuedAt: String(issuedAt) }, issuedAt, 0, 0],
    ['before connecting', { issuedAt: T0 - 1 }, T0 + 60000, 0, 0],
    ['wrong generation', { issuedAt, invocation: 'f'.repeat(32) }, issuedAt, 0, 0],
    ['changed during list', { issuedAt }, issuedAt, 1, 0],
    ['outside startup', { issuedAt: T0 + 599999 }, T0 + 600001, 0, 0],
    ['oversize gap', { issuedAt, stopped: T0 - 600001 }, issuedAt, 0, 0],
    ['no interior', { issuedAt, stopped: T0 - 65000 }, issuedAt, 0, 0],
  ]) {
    const env = { INVOCATION_ID: invocation };
    const restart = {
      receipt() {
        if (mode === 'stalled receipt read') h.clock.now++;
        return JSON.stringify({ invocation, stopped, connecting: T0, ...fields });
      },
      get rows() {
        if (mode === 'stalled store') h.clock.now++;
        return [{ key: 'default:cli_x:ou_bot:oc_dm', value: {
          chatType: 'p2p', chatId: 'oc_dm', peer: 'ou_user', at: stopped - 5000,
        } }];
      },
      duringList() {
        if (mode === 'stalled history') h.clock.now++;
        if (mode === 'changed during list') env.INVOCATION_ID = 'd'.repeat(32);
      },
    };
    const dm = { ...item('om_late', 'oc_dm', stopped + 10000), updated: false, deleted: false };
    const h = harness({ env, restart, listed: { oc_dm: [dm] } });
    h.catchup.connectionUp();
    await h.fire(at - T0);
    await h.fire(5000);
    assert.equal(h.scopeChecks, lists, mode);
    assert.equal(h.lists.length, lists, mode);
    assert.equal(h.invoked.length, injections, mode);
    h.catchup.stop();
  }
});
