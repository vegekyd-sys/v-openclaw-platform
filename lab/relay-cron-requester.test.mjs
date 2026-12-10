// relay-cron-requester: offline checks of the release file. The source change and its tests are on openclaw-versa
// (src/agents/tools/sessions-send-tool.relay.test.ts: "hands an isolated cron run's send to vrelay.send", "keeps the
// cron v2 send when the plugin answers fallback"); the plugin side is apps/v-session-relay/plugin/tests/origin.test.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BEFORE, MARKER, SESSIONS_SPAWN_TOOL, SKIP_AFTER, SKIP_BEFORE, V_BYTES_DIR, build, patchSessionsSpawnTool } from './patch-relay-cron-requester.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/relay-cron-requester.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const vBytes = (name) => fs.readFileSync(path.join(repo, V_BYTES_DIR[name], name), 'utf8');
const released = () => fs.readFileSync(path.join(repo, 'lab/release-files/relay-cron-requester', SESSIONS_SPAWN_TOOL), 'utf8');

test('plan replaces V bytes with a reproducible, mapped release file', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [`openclaw/dist/${SESSIONS_SPAWN_TOOL}`]);
  assert.equal(sha(vBytes(SESSIONS_SPAWN_TOOL)), BEFORE[SESSIONS_SPAWN_TOOL], "repository copy is not V's bytes");
  const [f] = plan.files;
  assert.equal(f.before, BEFORE[SESSIONS_SPAWN_TOOL]);
  const bytes = released();
  assert.equal(bytes, build(vBytes)[SESSIONS_SPAWN_TOOL], "release file is not reproducible from V's bytes");
  assert.equal(sha(bytes), f.after);
  const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: bytes, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const map = JSON.parse(fs.readFileSync(path.join(repo, 'release/source-map.json'), 'utf8'));
  assert(map.entries.some((e) => e.path === SESSIONS_SPAWN_TOOL && e.sha256 === f.after && /^versa:[0-9a-f]{7,40}$/u.test(e.source)),
    'release bytes are not mapped to a versa commit');
});

test('patch refuses drifted or already patched bytes', () => {
  assert.throws(() => patchSessionsSpawnTool(released()), /already patched/u);
  assert.throws(() => build(() => `${vBytes(SESSIONS_SPAWN_TOOL)}\n`), /not V's bytes/u);
  assert.throws(() => patchSessionsSpawnTool(vBytes(SESSIONS_SPAWN_TOOL).replace(SKIP_BEFORE, '')), /anchor not found/u);
});

test('only the hand-off skip changes: isolated cron runs reach vrelay.send, the v2 cron path is untouched', () => {
  const before = vBytes(SESSIONS_SPAWN_TOOL);
  const after = released();
  const a = before.split('\n');
  const b = after.split('\n');
  assert.equal(b.length, a.length + 1);
  const i = a.findIndex((line, n) => line !== b[n]);
  assert.equal(`${a[i]}\n`, SKIP_BEFORE);
  assert.deepEqual(b.slice(i, i + 2).map((l) => `${l}\n`).join(''), SKIP_AFTER);
  assert.deepEqual(a.slice(i + 1), b.slice(i + 2), 'everything after the skip line is unchanged');
  assert(b[i].includes(MARKER));
  // Still skipped: no requester, self-sends, exact-incarnation sends, run-scoped and sub-agent targets.
  for (const kept of ['!requesterSessionKey', 'sameSessionA2A', 'Boolean(expectedSessionId)', 'resolvedKey.includes(":run:")', 'isSubagentSessionKey(resolvedKey)']) {
    assert(b[i + 1].includes(kept), kept);
  }
  assert(!b[i + 1].includes('isIsolatedCronRequester'));
  // The v2 code after a "fallback" answer still treats a cron requester as before.
  const uses = (s) => s.split('isIsolatedCronRequester').length - 1;
  assert.equal(uses(after), uses(before) - 1);
  assert(after.includes('const fallbackA2ASessionKey = timeoutSeconds === 0 && isIsolatedCronRequester ? resolveCronRunScopedFallbackSessionKey(displayKey) : void 0;'));
  assert(after.includes('maxPingPongTurns: isIsolatedCronRequester ? 0 : maxPingPongTurns,'));
});
