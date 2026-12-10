import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// relay-cron-requester-v1: an isolated cron run's sessions_send reaches the v-session-relay plugin.
//
// V, 2026-12-10: the X @ mention watcher (cron 0bff995a, sessionTarget isolated, run key
// agent:makaron:cron:<job>:run:<run>) opens task rooms with the feishu-task-room-router skill and
// sessions_send(timeoutSeconds=0). The v3 hand-off skipped the plugin for every isolated cron requester,
// so the send fell back to v2: the request was injected into the new group without being posted there
// (provenance inter_session, sourceSessionKey = the cron run) and the result was announced back to the
// cron run, which had already ended (groups oc_13e791b3 and oc_7e0970c2, 12-10).
//
// sessions-spawn-tool: the hand-off no longer skips isolated cron requesters. The plugin
// (apps/v-session-relay, labels.parseCronRunKey + engine._cronOrigin) maps such a run to its job's owner
// chat when the job has one it can reach, and answers "fallback" otherwise; on fallback the v2 code below
// runs exactly as before (it still reads isIsolatedCronRequester), so other cron jobs keep today's
// behaviour. Without the plugin change this file alone changes nothing but one vrelay.send call that
// answers "fallback".
// Source: versa/port-relay-cron-requester-20261210 (src/agents/tools/sessions-send-tool.ts).

export const MARKER = 'relay-cron-requester-v1';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const SESSIONS_SPAWN_TOOL = 'sessions-spawn-tool-1FQMTkIo.js';
export const BEFORE = {
  [SESSIONS_SPAWN_TOOL]: 'ba127bab652e9f4401437816895d90e5471cc3d7bb8387cbf159f3b9e31f5f32',
};
// Where the repository keeps V's live bytes (V 2026-12-10 21:0x CST, db91.6 core dist: equal to BEFORE).
export const V_BYTES_DIR = {
  [SESSIONS_SPAWN_TOOL]: 'lab/release-files/unified-session-presentation/core',
};

export const SKIP_BEFORE =
  '\t\t\t\t\tlet vRelaySkip = !requesterSessionKey || sameSessionA2A || isIsolatedCronRequester || Boolean(expectedSessionId) || resolvedKey.includes(":run:") || isSubagentSessionKey(resolvedKey);\n';
export const SKIP_AFTER =
  `\t\t\t\t\t// ${MARKER}: isolated cron runs reach the plugin too; it answers "fallback" unless the job's owner chat takes the result.\n` +
  '\t\t\t\t\tlet vRelaySkip = !requesterSessionKey || sameSessionA2A || Boolean(expectedSessionId) || resolvedKey.includes(":run:") || isSubagentSessionKey(resolvedKey);\n';

function replaceOnce(source, anchor, replacement, file) {
  const first = source.indexOf(anchor);
  assert.notEqual(first, -1, `${file}: anchor not found: ${anchor.slice(0, 120)}`);
  assert.equal(source.indexOf(anchor, first + 1), -1, `${file}: anchor not unique: ${anchor.slice(0, 120)}`);
  return source.slice(0, first) + replacement + source.slice(first + anchor.length);
}

export function patchSessionsSpawnTool(source) {
  assert(!source.includes(MARKER), `${SESSIONS_SPAWN_TOOL}: already patched (${MARKER})`);
  return replaceOnce(source, SKIP_BEFORE, SKIP_AFTER, SESSIONS_SPAWN_TOOL);
}

/** `read(name)` returns V's bytes of `name`; checks them against BEFORE and returns the patched files. */
export function build(read) {
  const source = read(SESSIONS_SPAWN_TOOL);
  assert.equal(sha256(source), BEFORE[SESSIONS_SPAWN_TOOL], `${SESSIONS_SPAWN_TOOL}: not V's bytes`);
  return { [SESSIONS_SPAWN_TOOL]: patchSessionsSpawnTool(source) };
}
