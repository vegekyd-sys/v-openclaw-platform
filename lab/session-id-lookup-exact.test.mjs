import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FILES, MARKER, sha256 } from './patch-session-id-lookup-exact.mjs';

// session-id-lookup-exact: resolveStoredSessionKeyForSessionId reads only the rows of one session id.
// A provider billing failure suspends the run's session through it; the whole-store read froze V's
// Gateway for 107 s on 2026-12-12. See lab/release-files/session-id-lookup-exact/README.md.
const root = new URL('..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');
const plan = JSON.parse(read('lab/session-id-lookup-exact.plan.json'));
const NAME = 'session-CEfQoC2g.js';
const released = () => read(`lab/release-files/session-id-lookup-exact/${NAME}`);
const removedLines = (original, release) => {
  const releaseLines = new Set(release.split('\n'));
  return original.split('\n').filter((line) => !releaseLines.has(line)).map((line) => line.trim());
};
const fn = (source) => {
  const start = source.indexOf('function resolveStoredSessionKeyForSessionId(opts) {');
  return source.slice(start, source.indexOf('\nfunction resolveSessionKeyForRequestInternal(', start));
};

test('plan pins V bytes before and the release file after', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [`openclaw/dist/${NAME}`]);
  const [file] = plan.files;
  const release = released();
  const original = FILES[NAME].unpatch(release);
  assert.equal(file.source, `lab/release-files/session-id-lookup-exact/${NAME}`);
  assert.equal(file.before, FILES[NAME].before);
  assert.equal(sha256(original), file.before, 'V bytes');
  assert.equal(sha256(release), file.after, 'release bytes');
  assert.equal(FILES[NAME].patch(original), release);
  assert.throws(() => FILES[NAME].patch(release), /already patched/);
  assert.equal(release.split(MARKER).length - 1, 1);
});

test('only the store read changes; selection, ownership checks and the result stay V code', () => {
  const release = released();
  const original = FILES[NAME].unpatch(release);
  assert.deepEqual(removedLines(original, release), ['const sessionEntries = loadCommandSessionEntries({']);
  assert.match(release, /import \{ listSessionEntriesMatchingReadOnly \} from "\.\/v-session-entries-matching\.mjs";/);
  const patched = fn(release);
  assert.match(patched, /const sessionEntries = sessionId && process\.env\.OPENCLAW_V_STORED_SESSION_ID_LOOKUP_EXACT !== "0" \? listSessionEntriesMatchingReadOnly\(\{\n\t\tstorePath,\n\t\tagentId: storeAgentId,\n\t\tclone: false\n\t\}, \{ sessionIds: \[sessionId\] \}\) : loadCommandSessionEntries\(\{/);
  // the old filter still runs on whatever the read returns
  assert.match(patched, /const sessionIdMatches = sessionEntries\.filter\(\(\{ entry \}\) => entry\.sessionId === sessionId\);/);
  assert.equal(fn(original).split('\n').length + 7, patched.split('\n').length);
  // the whole-store reader is still there for the switch and for its other callers
  assert.equal(release.split('loadCommandSessionEntries(').length, original.split('loadCommandSessionEntries(').length);
});

test('the matching reader it imports is the one on V and keys on current_session_id', () => {
  // sessions-list-listable (versa:cb71b6ebf79) is V's live v-session-entries-matching.mjs (009294ec, read 2026-12-12).
  const matching = read('lab/release-files/sessions-list-listable/v-session-entries-matching.mjs');
  assert.equal(sha256(matching), '009294ecad627639a44554e851da8a40126655649e28837f28506a0372e1bf63');
  assert.match(matching, /export \{ listSessionEntriesMatchingReadOnly \};/);
  assert.match(matching, /for \(const chunk of chunks\(sessionIds\)\) collect\(db\.selectFrom\("session_nodes"\)\.select\("session_key"\)\.where\("current_session_id", "in", chunk\)\);/);
  assert.match(matching, /if \(isInternalSessionEffectsKey\(sessionKey\)\) return \[\];/);
  assert.match(matching, /return projection === "list" && scope\.clone !== false \? cloneSessionEntry\(entry\) : entry|entry: projection === "list" && scope\.clone !== false \? cloneSessionEntry\(entry\) : entry/);
});
