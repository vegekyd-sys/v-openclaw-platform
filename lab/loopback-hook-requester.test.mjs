// lab/release-files/loopback-hook-requester/mcp-http-BL3X6y4w.js: the three edits are in place and
// the inserted requester helper behaves like the versa source (189489fae06).
//   node --test lab/loopback-hook-requester.test.mjs
// It also rebuilds from V's bytes (capture release-20261206-db91-bounded, linked by
// `node scripts/captured-store.mjs link`; LOOPBACK_HOOK_REQUESTER_BASE=<dir> overrides) and
// requires byte equality with the committed release file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BASE_SHA256, FILE, MARKER, patchMcpHttp } from './build-loopback-hook-requester.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const released = fs.readFileSync(path.join(here, 'release-files/loopback-hook-requester', FILE), 'utf8');
const sha = (v) => createHash('sha256').update(v).digest('hex');

test('release file carries the marker, the per-request resolve and the hook field once each', () => {
  assert.equal(released.split(MARKER).length, 2);
  assert.equal(released.split('const hookRequester = resolveMcpLoopbackHookRequester(requestContext, auth);').length, 2);
  assert.equal(released.split('...hookRequester ? { requester: hookRequester } : {},').length, 2);
  // the field sits inside the before_tool_call hookContext, after the turn-source fields
  const ctx = released.slice(released.indexOf('hookContext: {'), released.indexOf('loopDetection: resolveToolLoopDetectionConfig'));
  assert.match(ctx, /turnSourceThreadId: requestContext\.currentThreadTs,\n\t+\.\.\.hookRequester \? \{ requester: hookRequester \} : \{\},\n\t*$/u);
});

function loadHelper() {
  const start = released.indexOf('function resolveMcpLoopbackHookRequester(');
  const end = released.indexOf('function resolveMcpRequestContext(', start);
  const source = released.slice(start, end);
  const normalizeOptionalString = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return new Function('normalizeOptionalString', `${source}; return resolveMcpLoopbackHookRequester;`)(normalizeOptionalString);
}

test('a Gateway-minted grant gives hooks channel, account, sender and the owner bit', () => {
  const resolve = loadHelper();
  const grant = { boundClientGrant: { context: {} } };
  const context = { messageProvider: 'feishu', accountId: 'default', channelContext: { sender: { id: 'ou_owner' } }, senderIsOwner: true };
  assert.deepEqual(resolve(context, grant), { channel: 'feishu', accountId: 'default', senderId: 'ou_owner', senderIsOwner: true });
  assert.deepEqual(resolve({ ...context, channelContext: { sender: { id: 'ou_x' } }, senderIsOwner: false }, grant), { channel: 'feishu', accountId: 'default', senderId: 'ou_x', senderIsOwner: false });
});

test('header-authenticated callers get only the token-proved owner bit (headers cannot claim a sender)', () => {
  const resolve = loadHelper();
  const spoofed = { messageProvider: 'feishu', accountId: 'default', channelContext: { sender: { id: 'ou_owner' } } };
  assert.deepEqual(resolve({ ...spoofed, senderIsOwner: false }, {}), { senderIsOwner: false });
  assert.deepEqual(resolve({ ...spoofed, senderIsOwner: true }, {}), { senderIsOwner: true });
  assert.equal(resolve({}, {}), undefined);
});

test('rebuilding from V bytes reproduces the release file', () => {
  const dir = process.env.LOOPBACK_HOOK_REQUESTER_BASE || path.join(here, '../release/captured/release-20261206-db91-bounded/dist');
  const base = fs.readFileSync(path.join(dir, FILE), 'utf8');
  assert.equal(sha(base), BASE_SHA256);
  assert.equal(sha(patchMcpHttp(base)), sha(released));
});
