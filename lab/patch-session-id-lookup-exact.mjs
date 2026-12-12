import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// A provider billing / rate-limit failure froze production V's Gateway main thread for 107 s
// (2026-12-12 01:22:36-01:24:22 CST; see lab/release-files/session-id-lookup-exact/README.md).
//
// The embedded runner throws FailoverError with suspend: true for reason billing / rate_limit, and
// calls suspendSession() first. suspendSessionQueued -> resolveStoredSessionKeyForSessionId turns the
// run's sessionId back into a key with loadCommandSessionEntries = listSessionEntriesReadOnly: every
// session_nodes row of the agent's store, full entry JSON parsed, synchronously on the main thread,
// only to keep the rows whose entry.sessionId equals one id. makaron on V: 45,987 session nodes; the
// read took ~105 s and grew the heap from ~1.7 to 9.7 GiB. On V the run was a hidden
// internal-session-effects / model-run session, which the whole-store read skips anyway: 105 s to
// learn there is nothing to suspend.
//
// resolveStoredSessionKeyForSessionId now reads only the rows whose current_session_id column equals
// the id, through listSessionEntriesMatchingReadOnly (sessions-search-exact-read, on V since
// 2026-10-25): candidate keys from the indexed current_session_id column, then those rows with the
// whole-store read's own columns, parser and participant projection, internal-session-effects rows
// skipped, the canonical-key check, rows in session_key order. The writer projects current_session_id
// from entry.sessionId (bindSessionNode), so every row the old filter kept is a candidate. Everything
// after the read is V's code. The same function serves run-session-target (resolve-existing by
// sessionId) and the embedded runner's agent-scoped sessionId lookup, which now read one row too.
// OPENCLAW_V_STORED_SESSION_ID_LOOKUP_EXACT=0 restores the whole-store read.

export const MARKER = 'session-id-lookup-exact';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const count = (source, needle) => source.split(needle).length - 1;
const swap = (pairs) => ({
  patch(source) {
    assert(!source.includes(MARKER), 'already patched');
    for (const [before, , what] of pairs) assert.equal(count(source, before), 1, `Expected exactly one ${what}`);
    return pairs.reduce((text, [before, after]) => text.replace(before, after), source);
  },
  unpatch(source) {
    assert(source.includes(MARKER), 'not patched');
    for (const [, after, what] of pairs) assert.equal(count(source, after), 1, `Expected exactly one patched ${what}`);
    return pairs.reduce((text, [before, after]) => text.replace(after, before), source);
  },
});

// ---- session-CEfQoC2g.js (V bytes, stock 9.1 db91.6) ----
const IMPORT_BEFORE = 'import { O as isInternalSessionEffectsKey, a as listSessionEntriesReadOnly, u as loadExactSessionEntryReadOnly } from "./session-accessor.sqlite-entry-BlklNPKQ.js";\n';
const IMPORT_AFTER = `${IMPORT_BEFORE}import { listSessionEntriesMatchingReadOnly } from "./v-session-entries-matching.mjs";\n`;

export const LOOKUP_BEFORE = `\tconst storePath = resolveSessionStorePathCore(opts.cfg.session?.store, { agentId: storeAgentId });
\tconst sessionEntries = loadCommandSessionEntries({
\t\tstorePath,
\t\tagentId: storeAgentId
\t});
\tif (!sessionId) return {
`;
export const LOOKUP_AFTER = `\tconst storePath = resolveSessionStorePathCore(opts.cfg.session?.store, { agentId: storeAgentId });
\t// ${MARKER}: read only the rows whose current session id is this id (indexed), not the whole
\t// store. A billing / rate-limit failure suspends the run's session through this lookup; the
\t// whole-store read held V's Gateway main thread for 107 s on 2026-12-12 (45,987 rows).
\tconst sessionEntries = sessionId && process.env.OPENCLAW_V_STORED_SESSION_ID_LOOKUP_EXACT !== "0" ? listSessionEntriesMatchingReadOnly({
\t\tstorePath,
\t\tagentId: storeAgentId,
\t\tclone: false
\t}, { sessionIds: [sessionId] }) : loadCommandSessionEntries({
\t\tstorePath,
\t\tagentId: storeAgentId
\t});
\tif (!sessionId) return {
`;

export const FILES = {
  'session-CEfQoC2g.js': {
    before: 'a7ff4af458da7f61f657770dedf500e166e19bbeff5acd3ae57d51e60aaa4c7a',
    ...swap([
      [IMPORT_BEFORE, IMPORT_AFTER, 'session-accessor entry import'],
      [LOOKUP_BEFORE, LOOKUP_AFTER, 'whole-store sessionId lookup'],
    ]),
  },
};
