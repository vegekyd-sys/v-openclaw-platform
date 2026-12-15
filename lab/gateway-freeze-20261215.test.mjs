import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FILES, MARKERS, sha256 } from './patch-gateway-freeze-20261215.mjs';

// gateway-freeze-20261215: the three dist changes for V's two Gateway freezes of 2026-12-15
// (85 s at 11:29, 240 s at 12:31). See lab/release-files/gateway-freeze-20261215/README.md.
const root = new URL('..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8');
const plan = JSON.parse(read('lab/gateway-freeze-20261215.plan.json'));
const DIR = 'lab/release-files/gateway-freeze-20261215';
const DELIVERY = 'delivery-info-rRPpTaD0.js';
const COLLECTOR = 'collector-DyqVHdcZ.js';
const WORKBOARD = 'runtime-api-1CCazqtv.js';
const FTS = 'session-transcript-index-9itOio9h.js';
const released = (name) => read(`${DIR}/${name}`);
const removedLines = (original, release) => {
  const releaseLines = new Set(release.split('\n'));
  return original.split('\n').filter((line) => !releaseLines.has(line)).map((line) => line.trim());
};
const slice = (source, from, to) => {
  const start = source.indexOf(from);
  assert.notEqual(start, -1, from);
  const end = source.indexOf(to, start);
  assert.notEqual(end, -1, to);
  return source.slice(start, end);
};
const withEnv = (name, value, fn) => {
  const old = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  const restore = () => {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  };
  let result;
  try {
    result = fn();
  } catch (error) {
    restore();
    throw error;
  }
  if (result && typeof result.then === 'function') return result.finally(restore);
  restore();
  return result;
};

test('plan pins V bytes before and the release files after', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [DELIVERY, COLLECTOR, WORKBOARD, FTS].map((n) => `openclaw/dist/${n}`));
  for (const file of plan.files) {
    const name = file.target.slice('openclaw/dist/'.length);
    const release = released(name);
    const original = FILES[name].unpatch(release);
    assert.equal(file.source, `${DIR}/${name}`);
    assert.equal(file.before, FILES[name].before);
    assert.equal(sha256(original), file.before, `${name} V bytes`);
    assert.equal(sha256(release), file.after, `${name} release bytes`);
    assert.equal(FILES[name].patch(original), release);
    assert.throws(() => FILES[name].patch(release), /already patched/);
    assert.ok(release.includes(MARKERS[name]));
  }
});

test('each file changes only the lines it means to', () => {
  const removed = (name) => removedLines(FILES[name].unpatch(released(name)), released(name));
  assert.deepEqual(removed(DELIVERY), ['const store = openSessionEntryReadView({ storePath });']);
  assert.deepEqual(removed(COLLECTOR), []);
  assert.deepEqual(removed(WORKBOARD), []);
  assert.deepEqual(removed(FTS), [
    'if (!ftsOwnerRows || !deleteFtsRowsByOwnerScan(db, sessionId, ftsOwnerRows)) deleteFtsRows(db, sessionId);',
    'deleteFtsRows(db, sessionId);',
  ]);
  assert.match(released(DELIVERY), /import \{ listSessionEntriesMatchingReadOnly \} from "\.\/v-session-entries-matching\.mjs";/);
});

// ---- delivery-lookup-keyed ------------------------------------------------------------------

// Run V's own findSessionEntryInStore / buildFreshestSessionEntryIndex and the new view, out of the
// release file, against a store double. The helpers V imports are replaced by small stand-ins with
// the same shape (case-folded legacy aliases, routable = channel + to).
function loadDeliveryLookup() {
  const source = slice(released(DELIVERY), 'function findSessionEntryInStore(store, keys) {', 'function loadDeliverySessionEntry(params) {');
  const calls = { whole: 0, matching: 0 };
  let rows = [];
  const byKey = () => new Map(rows.map((row) => [row.sessionKey, row.entry]));
  const deps = {
    normalizeStoreSessionKey: (key) => key.trim().replace(/^agent:[^:]+/i, (m) => m.toLowerCase()),
    foldedSessionKeyAliasCandidates: (key) => (key.toLowerCase() === key ? [] : [key.toLowerCase()]),
    requiresFoldedSessionKeyAliasProof: (key) => key.includes(':proof:'),
    isConfirmedLowercasedLegacyAlias: (entry, normalized) => entry?.aliasOf === normalized,
    hasMismatchedCaseSensitiveDeliveryProof: (entry, normalized) => entry?.proofFor !== undefined && entry.proofFor !== normalized,
    hasDeliveryTargetFields: (ctx) => Boolean(ctx?.channel && ctx?.to),
    deliveryContextFromSession: (entry) => entry?.deliveryContext,
    normalizeLowercaseStringOrEmpty: (value) => (typeof value === 'string' ? value.toLowerCase() : ''),
    openSessionEntryReadView: () => ({
      get: (key) => byKey().get(key),
      entries: () => {
        calls.whole += 1;
        return rows;
      },
    }),
    listSessionEntriesMatchingReadOnly: (scope, match) => {
      calls.matching += 1;
      assert.equal(scope.clone, false);
      assert.deepEqual(Object.keys(match), ['keyFilter']);
      return rows.filter((row) => match.keyFilter(row.sessionKey));
    },
  };
  const make = new Function(...Object.keys(deps), `${source}\nreturn { findSessionEntryInStore, openDeliveryLookupView };`);
  return { ...make(...Object.values(deps)), calls, setRows: (next) => { rows = next; } };
}

test('the keyed view finds the same entry as the whole store, without reading the whole store', () => {
  const lookup = loadDeliveryLookup();
  let seed = 7;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const names = ['agent:makaron:main', 'agent:makaron:feishu:group:oc_A', 'agent:makaron:proof:Peer', 'agent:main:main', 'agent:makaron:cron:x'];
  const variants = (key) => [key, key.toUpperCase(), key.replace('agent:makaron', 'agent:Makaron'), ` ${key} `, key.toLowerCase()];
  let compared = 0;
  for (let round = 0; round < 400; round += 1) {
    const rows = new Map();
    for (let i = 0; i < 12; i += 1) {
      const sessionKey = variants(names[rand(names.length)])[rand(5)];
      const entry = { updatedAt: rand(50) };
      if (rand(2)) entry.deliveryContext = { channel: 'feishu', to: `chat-${i}` };
      if (rand(4) === 0) entry.aliasOf = names[rand(names.length)];
      if (rand(6) === 0) entry.proofFor = names[rand(names.length)];
      rows.set(sessionKey, entry);
    }
    lookup.setRows([...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([sessionKey, entry]) => ({ sessionKey, entry })));
    const keys = [variants(names[rand(names.length)])[rand(5)], names[rand(names.length)]];
    const whole = withEnv('OPENCLAW_V_DELIVERY_LOOKUP_KEYED', '0', () => lookup.openDeliveryLookupView('/store', keys));
    const keyed = withEnv('OPENCLAW_V_DELIVERY_LOOKUP_KEYED', undefined, () => lookup.openDeliveryLookupView('/store', keys));
    const before = { ...lookup.calls };
    const expected = lookup.findSessionEntryInStore(whole, keys);
    const wholeReads = lookup.calls.whole - before.whole;
    const actual = lookup.findSessionEntryInStore(keyed, keys);
    assert.equal(actual, expected, `round ${round} keys ${JSON.stringify(keys)}`);
    assert.equal(lookup.calls.whole - before.whole, wholeReads, 'the keyed view never reads the whole store');
    compared += 1;
  }
  assert.equal(compared, 400);
});

test('the keyed view reads matching rows at most once per lookup and reads none when exact probes route', () => {
  const lookup = loadDeliveryLookup();
  const routed = { updatedAt: 2, deliveryContext: { channel: 'feishu', to: 'oc_1' } };
  lookup.setRows([
    { sessionKey: 'agent:makaron:feishu:group:oc_1', entry: routed },
    { sessionKey: 'agent:makaron:main', entry: { updatedAt: 9, deliveryContext: { kind: 'none' } } },
  ]);
  const keys = ['agent:makaron:main', 'agent:makaron:feishu:group:oc_1'];
  const view = lookup.openDeliveryLookupView('/store', keys);
  assert.equal(lookup.findSessionEntryInStore(view, ['agent:makaron:feishu:group:oc_1']), routed);
  assert.deepEqual(lookup.calls, { whole: 0, matching: 0 });
  // agent:makaron:main has no route (V 2026-12-15 12:31): the fallback index is built, from matching rows only
  assert.equal(lookup.findSessionEntryInStore(view, ['agent:makaron:main']).updatedAt, 9);
  assert.equal(lookup.findSessionEntryInStore(view, ['agent:makaron:main']).updatedAt, 9);
  assert.deepEqual(lookup.calls, { whole: 0, matching: 1 });
});

test('loadDeliverySessionEntry builds the view from both key lists; the rest is V code', () => {
  const release = released(DELIVERY);
  const original = FILES[DELIVERY].unpatch(release);
  const load = slice(release, 'function loadDeliverySessionEntry(params) {', '//#endregion');
  assert.match(load, /\t\tconst store = openDeliveryLookupView\(storePath, \[\.\.\.sessionKeys, \.\.\.baseKeys\]\);\n\t\tconst entry = findSessionEntryInStore\(store, sessionKeys\);\n\t\tconst baseEntry = findSessionEntryInStore\(store, baseKeys\);/);
  assert.equal(
    slice(original, 'function findSessionEntryInStore(store, keys) {', 'function loadDeliverySessionEntry(params) {'),
    slice(release, 'function findSessionEntryInStore(store, keys) {', '/**\n* delivery-lookup-keyed'),
  );
  // the names the new code uses are V's imports in this chunk
  for (const name of ['normalizeStoreSessionKey', 'foldedSessionKeyAliasCandidates', 'normalizeLowercaseStringOrEmpty', 'openSessionEntryReadView']) {
    assert.match(original, new RegExp(`import \\{[^}]* as ${name}[ ,}]`), name);
  }
});

test('the matching reader on V supports keyFilter with the whole-store read\'s scope', () => {
  // sessions-list-listable (versa:cb71b6ebf79) is V's live v-session-entries-matching.mjs (009294ec, read 2026-12-12).
  const matching = read('lab/release-files/sessions-list-listable/v-session-entries-matching.mjs');
  assert.equal(sha256(matching), '009294ecad627639a44554e851da8a40126655649e28837f28506a0372e1bf63');
  assert.match(matching, /if \(typeof match\.keyFilter === "function"\) for \(const row of executeSqliteQuerySync\(database\.db, db\.selectFrom\("session_nodes"\)\.select\("session_key"\)\)\.rows\) \{\n\t\t\t\tif \(match\.keyFilter\(row\.session_key\)\) candidates\.add\(row\.session_key\);/);
  assert.match(matching, /const keys = \[\.\.\.candidates\]\.sort\(byStoredKey\);/);
  assert.match(matching, /if \(isInternalSessionEffectsKey\(sessionKey\)\) return \[\];/);
});

// ---- health-summary-no-main-thread -----------------------------------------------------------

function loadPrefetch(workerResult) {
  const source = slice(released(COLLECTOR), 'async function prefetchHealthSessionSummaries(agentIds, targets) {', 'async function createHealthSessionStoreReader(');
  const warnings = [];
  const deps = {
    resolveSqliteTargetFromSessionStorePath: (storePath) => ({ path: `${storePath}.sqlite` }),
    HEALTH_RECENT_SESSION_LIMIT: 5,
    readHealthSummariesInWorker: async (requests) => workerResult(requests),
    vHealthSummaryScopeKey: (scope) => `${scope.agentId ?? ''}\0${scope.storePath}`,
    healthLog: { warn: (line) => warnings.push(line) },
    formatErrorMessage: (error) => String(error?.message ?? error),
  };
  const make = new Function(...Object.keys(deps), `${source}\nreturn prefetchHealthSessionSummaries;`);
  return { prefetch: make(...Object.values(deps)), warnings };
}

test('a failed health Worker reports a transient error per store instead of a main-thread read', async () => {
  const targets = [{ agentId: 'makaron', storePath: '/s/makaron' }, { agentId: 'main', storePath: '/s/main' }];
  const { prefetch, warnings } = loadPrefetch(() => {
    throw new Error('health session summary worker timed out after 120000ms');
  });
  const result = await prefetch(['makaron', 'main'], targets);
  assert.ok(result instanceof Map);
  assert.deepEqual([...result.keys()], ['makaron\0/s/makaron', 'main\0/s/main']);
  for (const value of result.values()) assert.deepEqual(value, { error: { transient: true, name: 'HealthSummaryWorkerUnavailable', message: 'health session summary worker timed out after 120000ms' } });
  assert.deepEqual(warnings, ['health session summary worker unavailable, reporting no session summary (not reading on the main thread): health session summary worker timed out after 120000ms']);

  const fallback = loadPrefetch(() => {
    throw new Error('boom');
  });
  assert.equal(await withEnv('OPENCLAW_V_HEALTH_SUMMARY_MAIN_THREAD_FALLBACK', '1', () => fallback.prefetch(['makaron'], targets)), null);
  assert.deepEqual(fallback.warnings, ['health session summary worker unavailable, reading on the main thread: boom']);

  const ok = loadPrefetch((requests) => requests.map(() => ({ summary: { count: 1 } })));
  assert.deepEqual([...(await ok.prefetch(['makaron'], targets)).values()], [{ summary: { count: 1 } }, { summary: { count: 1 } }]);
});

test('the health reader turns a transient error into an empty summary without reading the store', () => {
  const reader = slice(released(COLLECTOR), 'async function createHealthSessionStoreReader(', '//#endregion');
  assert.match(reader, /const result = prefetched\?\.get\(vHealthSummaryScopeKey\(scope\)\);\n\t\tif \(result\?\.summary\) return result\.summary;\n\t\tif \(result\?\.error\) \{\n\t\t\tif \(!result\.error\.transient\) throw/);
  assert.match(reader, /\t\t\treturn \{\n\t\t\t\tcount: 0,\n\t\t\t\trecent: \[\],\n\t\t\t\tbyAgent: \/\* @__PURE__ \*\/ new Map\(\)\n\t\t\t\};\n\t\t\}\n\t\ttry \{\n\t\t\treturn readSessionStoreSummaryReadOnly\(scope, options\);/);
});

// ---- workboard-dispatch-bounded --------------------------------------------------------------

function loadDispatchBound() {
  const source = slice(released(WORKBOARD), 'async function assertUnscopedWorkboardDispatchBounded(store, boardId) {', 'function createWorkboardDispatchHandler(params) {');
  return new Function('WORKBOARD_CARDS_LIST_MAX', `${source}\nreturn assertUnscopedWorkboardDispatchBounded;`)(500);
}

test('an unscoped dispatch above 500 cards is refused from a count; at or below 500 it runs', async () => {
  const assertBounded = loadDispatchBound();
  const calls = [];
  const store = (total) => ({
    listRange: async (...args) => {
      calls.push(args);
      return { cards: [], total };
    },
  });
  await assert.rejects(assertBounded(store(6001), 'nightshift'), {
    message: "A dispatch without cardIds would examine all 6001 cards on board nightshift on the Gateway's main thread (more than 500). Pass cardIds with the cards to dispatch, or start one card with workboard.cards.start; Night Shift dispatches its own cards by id.",
  });
  assert.deepEqual(calls.at(-1), [{ boardId: 'nightshift', includeArchived: true }, 0, 0, 500]);
  await assert.rejects(assertBounded(store(501), undefined), /would examine all 501 cards on the Gateway's main thread/);
  await assertBounded(store(500), 'nightshift');
  await withEnv('OPENCLAW_V_WORKBOARD_DISPATCH_BOUNDED', '0', () => assertBounded(store(6001), 'nightshift'));
  assert.equal(calls.length, 3, 'the switch skips the count');
});

test('the bound runs only for unscoped dispatches, inside the handler\'s error response', () => {
  const release = released(WORKBOARD);
  const handler = slice(release, 'function createWorkboardDispatchHandler(params) {', '//#endregion');
  const guard = '\t\t\tif (!cardId && cardIds === void 0) await assertUnscopedWorkboardDispatchBounded(params.store, typeof boardId === "string" ? boardId : void 0);\n';
  assert.equal(handler.split(guard).length - 1, 1);
  const at = handler.indexOf(guard);
  assert.ok(at > handler.indexOf('\t\ttry {\n') && at < handler.indexOf('const result = await dispatchAndStartWorkboardCards({'));
  assert.ok(at > handler.indexOf('const cardIds = '));
  assert.match(handler, /\t\t\} catch \(error\) \{\n\t\t\trespondError\(respond, error\);/);
  // listRange with maxTotal answers from the sort keys without reading a card
  const listRange = slice(release, '\tasync listRange(filter, offset, limit, maxTotal = Number.POSITIVE_INFINITY) {', '\tasync listBoards() {');
  assert.match(listRange, /if \(keys\.length > maxTotal\) return \{\n\t\t\tcards: \[\],\n\t\t\ttotal: keys\.length\n\t\t\};/);
  assert.match(release, /^const WORKBOARD_CARDS_LIST_MAX = 500;$/m);
});

// ---- fts-delete-unindexed-session -----------------------------------------------------------

test('fts-delete-unindexed-session: every whole-table FTS delete is behind the index-state check', () => {
  const release = released(FTS);
  // deleteFtsRows is defined once and called only behind vSessionMayOwnTranscriptFtsRows.
  const calls = release.split('\n').filter((line) => line.includes('deleteFtsRows(db, sessionId)') && !line.startsWith('function '));
  assert.equal(calls.length, 2);
  for (const line of calls) assert.match(line, /vSessionMayOwnTranscriptFtsRows\(db, sessionId\)\) deleteFtsRows\(db, sessionId\);$/);
  // The owner scan of lifecycle-stall still runs first, and the check is keyed on session_id only.
  assert.match(release, /if \(\(!ftsOwnerRows \|\| !deleteFtsRowsByOwnerScan\(db, sessionId, ftsOwnerRows\)\) && vSessionMayOwnTranscriptFtsRows\(db, sessionId\)\) deleteFtsRows\(db, sessionId\);/);
  const helper = slice(release, 'function vSessionMayOwnTranscriptFtsRows(db, sessionId) {', 'function deleteSessionTranscriptIndexInTransaction(');
  assert.match(helper, /selectFrom\("session_transcript_index_state"\)\.select\("session_id"\)\.where\("session_id", "=", sessionId\)/);
  assert.match(helper, /selectFrom\("session_transcript_active_events"\)\.select\("session_id"\)\.where\("session_id", "=", sessionId\)\.limit\(1\)/);
  assert.match(helper, /OPENCLAW_V_FTS_DELETE_UNINDEXED_SKIP === "0"\) return true;/);
});

test('fts-delete-unindexed-session: the check runs V helpers with the right answers', () => {
  const source = slice(released(FTS), 'function vSessionMayOwnTranscriptFtsRows(db, sessionId) {', 'function deleteSessionTranscriptIndexInTransaction(');
  const tables = { session_transcript_index_state: new Set(), session_transcript_active_events: new Set() };
  const getIndexKysely = () => ({
    selectFrom: (table) => {
      const q = { table, where: (_c, _op, id) => ({ ...q, id, limit: () => ({ ...q, id }) }) };
      q.select = () => q;
      return q;
    },
  });
  const executeSqliteQueryTakeFirstSync = (_db, q) => (tables[q.table].has(q.id) ? { session_id: q.id } : undefined);
  const check = new Function('getIndexKysely', 'executeSqliteQueryTakeFirstSync', `${source}\nreturn vSessionMayOwnTranscriptFtsRows;`)(getIndexKysely, executeSqliteQueryTakeFirstSync);
  assert.equal(check({}, 'fresh'), false);
  tables.session_transcript_index_state.add('indexed');
  assert.equal(check({}, 'indexed'), true);
  tables.session_transcript_active_events.add('active-only');
  assert.equal(check({}, 'active-only'), true);
  withEnv('OPENCLAW_V_FTS_DELETE_UNINDEXED_SKIP', '0', () => assert.equal(check({}, 'fresh'), true));
});
