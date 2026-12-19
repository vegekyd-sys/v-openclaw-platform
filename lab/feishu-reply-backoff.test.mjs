import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(join(repo, path), 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
const [file] = JSON.parse(read('lab/feishu-reply-backoff.plan.json')).files;
const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const baseline = (dir, name) => runtime
  ? readFileSync(join(runtime, dirname(file.target), name), 'utf8')
  : read('lab/release-files/' + dir + '/' + name);
const before = baseline('feishu-lane-release', basename(file.target));
const api = baseline('feishu-card-open', 'reply-delivery-result-CEFTDA3f.js');
const after = read(file.source);

function section(text, start, end) {
  const i = text.indexOf(start);
  const j = text.indexOf(end, i + start.length);
  assert(i >= 0 && j > i, start);
  return text.slice(i, j);
}

test('pin both runtime inputs, source map and send.ts predicate', () => {
  assert.equal(sha(before), file.before);
  assert.equal(sha(api), 'de5f35242ea4322d69284965a13f348acd2756bff84090615c0c4a45cf1a61c6');
  const row = JSON.parse(read('release/source-map.json')).entries.find(e =>
    e.layer === 'feishu' && e.path === 'dist/' + basename(file.target) && e.sha256 === sha(after));
  assert.match(row.source, /^versa:[a-f0-9]{40}$/);
  const predicate = section(api, 'function isWithdrawnReplyError(', '/** Send a direct message');
  assert(after.includes(predicate.replaceAll('WITHDRAWN_REPLY_ERROR_CODES', 'V_INTER_SESSION_WITHDRAWN_CODES')));
  assert(after.includes('Owned task card is awaiting retry; refusing duplicate static fallback'));
});

// Run the actual 9.1 session, request wrapper, account map and dispatcher start closure.
// Fake the SDK and CardKit only at the transport boundary. No Gateway or credentials.
function scenario(source, fail) {
  const calls = [], errors = [];
  let now = 1000;
  const message = {
    reply: async ({ path, data }) => {
      calls.push([path.message_id, JSON.parse(data.content).data.card_id, data.uuid]);
      if (path.message_id === 'om_old') return fail();
      return { code: 0, data: { message_id: 'om_sent' } };
    },
    create: async () => { calls.push(['unexpected-create']); throw Error('unexpected create'); },
  };
  const noop = () => {};
  const deps = {
    Date: { now: () => now }, STREAMING_UPDATE_THROTTLE_MS: 160, VFEISHU_CARD_PRECREATE_ENABLED: false,
    isRecord: v => v !== null && typeof v === 'object', readStringValue: v => typeof v === 'string' ? v : '',
    retryAsync: fn => fn(), resolveApiBase: () => 'https://fake.invalid', getToken: () => 'fake',
    getFeishuUserAgent: noop, resolveAllowedHostnames: noop, cardImageLinks: text => text,
    fetchWithSsrFGuard: async () => ({ response: { ok: true }, release: noop }),
    readFeishuJsonResponse: async () => ({ code: 0, data: { card_id: 'card_new' } }),
    resolveConfiguredHttpTimeoutMs: noop, createFeishuClient: () => ({ im: { message } }),
    vFirsttextMark: noop, resolveCardHeader: noop, vTakePrecreatedCard: noop, resolveCardNote: noop,
    responsePrefixContextProvider: noop, resolveReceiveIdType: () => 'chat_id', vTaskStatusAttach: noop,
    agentId: 'test', rootId: undefined, identity: {}, sendTarget: 'oc_fake', effectiveReplyInThread: false, streamingEnabled: true,
    errors,
  };
  const start = source.includes('let unavailableStreamingReply;') ? 'let unavailableStreamingReply;' : 'const startStreaming =';
  const make = new Function(...Object.keys(deps), [
    section(api, 'const FEISHU_SEND_RATE_LIMIT_CODES', '//#endregion'),
    section(api, 'function formatFeishuApiError(', 'function readDocsLinkUrl('),
    section(source, 'const V_INTER_SESSION_WITHDRAWN_CODES', '\n'),
    section(source, 'const streamingStartBackoffUntilByAccount', '//#endregion'),
    section(source, 'function resolveStreamingCardSendMode(', '//#endregion'),
    section(source, 'var FeishuStreamingSession = class {', '\n};\n') + '\n};',
    section(source, 'const STREAMING_START_FAILURE_BACKOFF_MS', 'function normalizeEpochMs('),
    `return (sendReplyToMessageId, accountId = 'one') => {
       const account = { accountId, appId: 'fake', appSecret: 'fake' };
       const params = { runtime: { error: e => errors.push(e) } };
       if (sendReplyToMessageId === 'om_old') params.boundTaskPresentation = {
         uuid: 'stable', state: { stream: { cardId: 'card_old' } },
       };
       let streaming = null, streamingStartPromise = null, streamingGeneration = 0, activeStreamingGeneration;
       ${section(source, start, 'const vAskUnregister =')}
       return async () => {
         startStreaming();
         await streamingStartPromise;
         return streaming?.state?.messageId;
       };
     }`,
  ].join('\n'));
  return { dispatch: make(...Object.values(deps)), calls, errors, advance: ms => { now += ms; } };
}

const withdrawn = () => { throw { response: { status: 400, data: { code: 230011 } } }; };
test('before: a withdrawn recovered card blocks a different reply on the same account', async () => {
  const s = scenario(before, withdrawn);
  await s.dispatch('om_old')();
  await s.dispatch('om_new')();
  assert.match(s.errors[0], /fallback for 60s/);
  assert.deepEqual(s.calls, [['om_old', 'card_old', 'stable']]);
});

for (const [label, fail] of [
  ['HTTP 400 / 230011', withdrawn],
  ['SDK / 231003', () => { throw Object.assign(Error('rejected'), { code: 231003 }); }],
  ['fulfilled / 230011', () => ({ code: 230011 })],
  ['fulfilled / 231003', () => ({ code: 231003 })],
]) {
  test(label + ': one original reply, no retarget, immediate fresh stream', async () => {
    const s = scenario(after, fail);
    const old = s.dispatch('om_old');
    await old();
    await old();
    assert.match(s.errors[0], /target unavailable/);
    assert.equal(await s.dispatch('om_new')(), 'om_sent');
    assert.deepEqual(s.calls, [['om_old', 'card_old', 'stable'], ['om_new', 'card_new', undefined]]);
  });
}

for (const [label, fail] of [
  ['network', () => { throw Error('ECONNRESET'); }],
  ['permission', () => ({ code: 99991672, msg: 'withdrawn 230011' })],
  ['unrelated card failure', () => ({ code: 200750 })],
  ['text only', () => { throw Error('message not found 231003'); }],
]) {
  test(label + ': retain exactly 60 seconds of account backoff', async () => {
    const s = scenario(after, fail);
    await s.dispatch('om_old')();
    assert.equal(await s.dispatch('om_other', 'two')(), 'om_sent');
    s.advance(59999);
    assert.equal(await s.dispatch('om_new')(), undefined);
    s.advance(1);
    assert.equal(await s.dispatch('om_new')(), 'om_sent');
    assert.deepEqual(s.calls.map(c => c[0]), ['om_old', 'om_other', 'om_new']);
  });
}
