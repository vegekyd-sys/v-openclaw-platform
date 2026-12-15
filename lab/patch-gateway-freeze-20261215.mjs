import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Two daytime Gateway freezes on production V, 2026-12-15 (see
// lab/release-files/gateway-freeze-20261215/README.md):
//   11:29:31-11:30:57 CST, 85 s, heap 8.2 GiB  - an unscoped workboard dispatch of the Night Shift board
//   12:31:04-12:35:27 CST, 240 s, heap 11.2 GiB - an auto-disabled cron job's notice listed the whole
//                                                makaron store twice to find a delivery route
// Three dist files, one marker each:
//
// delivery-lookup-keyed (delivery-info-rRPpTaD0.js): extractDeliveryInfo's lookup falls back to an index
//   of every row of the store when the exact probes find no routable entry, once for the session keys
//   and once for the base keys. The index is only read at the normalized keys and folded legacy
//   aliases asked for, and a row lands at index key X only when its own normalized key (or that key
//   lowercased) is X; the lookup's store view now lists just those rows (key-only pass, then those rows
//   through listSessionEntriesMatchingReadOnly - same parser, projection, internal-session-effects skip,
//   canonical-key check and session_key order). OPENCLAW_V_DELIVERY_LOOKUP_KEYED=0 restores the
//   whole-store read.
// health-summary-no-main-thread (collector-DyqVHdcZ.js): when the health summary Worker fails or times
//   out, health reports no session summary for that probe (the reader's transient-error result) instead
//   of reading every store on the Gateway thread. OPENCLAW_V_HEALTH_SUMMARY_MAIN_THREAD_FALLBACK=1
//   restores the main-thread read.
// workboard-dispatch-bounded (runtime-api-1CCazqtv.js): a dispatch without cardIds on a board of more
//   than 500 cards (counted from the sort keys, no card read) is refused with an error that says to pass
//   cardIds or use workboard.cards.start. OPENCLAW_V_WORKBOARD_DISPATCH_BOUNDED=0 restores it.

export const MARKERS = {
  'delivery-info-rRPpTaD0.js': 'delivery-lookup-keyed',
  'collector-DyqVHdcZ.js': 'health-summary-no-main-thread',
  'runtime-api-1CCazqtv.js': 'workboard-dispatch-bounded',
};
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const count = (source, needle) => source.split(needle).length - 1;
const swap = (marker, pairs) => ({
  marker,
  patch(source) {
    assert(!source.includes(marker), 'already patched');
    for (const [before, , what] of pairs) assert.equal(count(source, before), 1, `Expected exactly one ${what}`);
    return pairs.reduce((text, [before, after]) => text.replace(before, after), source);
  },
  unpatch(source) {
    assert(source.includes(marker), 'not patched');
    for (const [, after, what] of pairs) assert.equal(count(source, after), 1, `Expected exactly one patched ${what}`);
    return pairs.reduce((text, [before, after]) => text.replace(after, before), source);
  },
});

// ---- delivery-info-rRPpTaD0.js (V bytes, stock 9.1 db91.6) ----
const DELIVERY_IMPORT_BEFORE = 'import { n as openSessionEntryReadView } from "./session-accessor.entry-B8arwR7t.js";\n';
const DELIVERY_IMPORT_AFTER = `${DELIVERY_IMPORT_BEFORE}import { listSessionEntriesMatchingReadOnly } from "./v-session-entries-matching.mjs";\n`;

export const DELIVERY_VIEW_BEFORE = 'function loadDeliverySessionEntry(params) {\n';
export const DELIVERY_VIEW_AFTER = `/**
* delivery-lookup-keyed: the store view one delivery lookup reads. findSessionEntryInStore falls
* back to an index of every row when the exact probes find no routable entry, but it only reads
* that index at the normalized keys and folded legacy aliases of the keys it was asked for. A row
* lands at index key X only when its own normalized key, or that key lowercased, is X; so the rows
* whose normalized key (or its lowercase) is one of those keys build the same entries at those
* keys, in the same session_key order. entries() lists just them (one key-only pass, then those
* rows, same parser and projection as the whole-store read) instead of every row of the store.
* V 2026-12-15 12:31: an auto-disabled cron job's notice resolved agent:makaron:main (no delivery
* route) and read 49,175 rows / 5.6 GB twice; the Gateway stopped for 240 s.
* OPENCLAW_V_DELIVERY_LOOKUP_KEYED=0 restores the whole-store read.
*/
function openDeliveryLookupView(storePath, keys) {
\tconst view = openSessionEntryReadView({ storePath });
\tif (process.env.OPENCLAW_V_DELIVERY_LOOKUP_KEYED === "0") return view;
\tconst wanted = /* @__PURE__ */ new Set();
\tfor (const key of keys) {
\t\tconst normalized = normalizeStoreSessionKey(key);
\t\twanted.add(normalized);
\t\tfor (const folded of foldedSessionKeyAliasCandidates(normalized)) wanted.add(folded);
\t}
\tlet rows;
\treturn {
\t\tget: (sessionKey) => view.get(sessionKey),
\t\tentries: () => rows ??= listSessionEntriesMatchingReadOnly({
\t\t\tstorePath,
\t\t\tclone: false
\t\t}, { keyFilter: (rowKey) => {
\t\t\tconst normalized = normalizeStoreSessionKey(rowKey);
\t\t\treturn wanted.has(normalized) || wanted.has(normalizeLowercaseStringOrEmpty(normalized));
\t\t} })
\t};
}
${DELIVERY_VIEW_BEFORE}`;

export const DELIVERY_STORE_BEFORE = '\t\tconst store = openSessionEntryReadView({ storePath });\n';
export const DELIVERY_STORE_AFTER = '\t\tconst store = openDeliveryLookupView(storePath, [...sessionKeys, ...baseKeys]);\n';

// ---- collector-DyqVHdcZ.js (V bytes, health-summary-worker on V) ----
export const HEALTH_CATCH_BEFORE = `\t} catch (error) {
\t\thealthLog.warn(\`health session summary worker unavailable, reading on the main thread: \${formatErrorMessage(error)}\`);
\t\treturn null;
\t}
`;
export const HEALTH_CATCH_AFTER = `\t} catch (error) {
\t\t// health-summary-no-main-thread: the Worker fails or times out when the host is saturated or
\t\t// the Gateway thread itself was stalled (its 120 s timer fires on thaw, ahead of the reply).
\t\t// Reading every store on the Gateway thread then is the worst moment for it; report no session
\t\t// summary for this probe instead (the reader's transient-error result).
\t\t// OPENCLAW_V_HEALTH_SUMMARY_MAIN_THREAD_FALLBACK=1 restores the main-thread read.
\t\tif (process.env.OPENCLAW_V_HEALTH_SUMMARY_MAIN_THREAD_FALLBACK !== "1") {
\t\t\tconst message = formatErrorMessage(error);
\t\t\thealthLog.warn(\`health session summary worker unavailable, reporting no session summary (not reading on the main thread): \${message}\`);
\t\t\tconst unavailable = { error: {
\t\t\t\ttransient: true,
\t\t\t\tname: "HealthSummaryWorkerUnavailable",
\t\t\t\tmessage
\t\t\t} };
\t\t\treturn new Map(requests.map((request) => [vHealthSummaryScopeKey(request.scope), unavailable]));
\t\t}
\t\thealthLog.warn(\`health session summary worker unavailable, reading on the main thread: \${formatErrorMessage(error)}\`);
\t\treturn null;
\t}
`;

// ---- runtime-api-1CCazqtv.js (V bytes, workboard-cards-list-bounded on V) ----
export const DISPATCH_FN_BEFORE = 'function createWorkboardDispatchHandler(params) {\n';
export const DISPATCH_FN_AFTER = `/**
* workboard-dispatch-bounded: a dispatch without cardIds runs store.dispatch over every card of the
* board (store.list, archived cards included) and then lists the board again for its start
* candidates, on the Gateway's main thread. V 2026-12-15 11:29: an agent's
* \`openclaw workboard dispatch --board nightshift --max-starts 5\` (no card ids) stopped the
* Gateway for 85 s and grew its heap to 8.2 GiB. Night Shift always dispatches its own cards by
* id. Above WORKBOARD_CARDS_LIST_MAX cards, counted from the sort keys without reading a card,
* an unscoped dispatch is refused; at or below it, it runs as before.
* OPENCLAW_V_WORKBOARD_DISPATCH_BOUNDED=0 restores the unscoped dispatch.
*/
async function assertUnscopedWorkboardDispatchBounded(store, boardId) {
\tif (process.env.OPENCLAW_V_WORKBOARD_DISPATCH_BOUNDED === "0") return;
\tconst { total } = await store.listRange({
\t\tboardId,
\t\tincludeArchived: true
\t}, 0, 0, WORKBOARD_CARDS_LIST_MAX);
\tif (total > WORKBOARD_CARDS_LIST_MAX) {
\t\tconst board = typeof boardId === "string" && boardId.trim() ? \` on board \${boardId.trim()}\` : "";
\t\tthrow new Error(\`A dispatch without cardIds would examine all \${total} cards\${board} on the Gateway's main thread (more than \${WORKBOARD_CARDS_LIST_MAX}). Pass cardIds with the cards to dispatch, or start one card with workboard.cards.start; Night Shift dispatches its own cards by id.\`);
\t}
}
${DISPATCH_FN_BEFORE}`;

export const DISPATCH_CALL_BEFORE = `\t\t\tconst model = options.directCard && typeof requestParams.model === "string" && requestParams.model.trim() ? requestParams.model.trim() : void 0;
\t\t\tconst result = await dispatchAndStartWorkboardCards({
`;
export const DISPATCH_CALL_AFTER = `\t\t\tconst model = options.directCard && typeof requestParams.model === "string" && requestParams.model.trim() ? requestParams.model.trim() : void 0;
\t\t\tif (!cardId && cardIds === void 0) await assertUnscopedWorkboardDispatchBounded(params.store, typeof boardId === "string" ? boardId : void 0);
\t\t\tconst result = await dispatchAndStartWorkboardCards({
`;

export const FILES = {
  'delivery-info-rRPpTaD0.js': {
    before: '2f018cc4b965886782115d0205083006d45dfbd8a87fd34bcb7887800c5b6c1d',
    ...swap(MARKERS['delivery-info-rRPpTaD0.js'], [
      [DELIVERY_IMPORT_BEFORE, DELIVERY_IMPORT_AFTER, 'session-accessor entry import'],
      [DELIVERY_VIEW_BEFORE, DELIVERY_VIEW_AFTER, 'loadDeliverySessionEntry'],
      [DELIVERY_STORE_BEFORE, DELIVERY_STORE_AFTER, 'delivery store view'],
    ]),
  },
  'collector-DyqVHdcZ.js': {
    before: '376387c50a24a360aab39aa9d6c11eed7897e45a0b23bb0da93a626d3e860644',
    ...swap(MARKERS['collector-DyqVHdcZ.js'], [
      [HEALTH_CATCH_BEFORE, HEALTH_CATCH_AFTER, 'health summary worker catch'],
    ]),
  },
  'runtime-api-1CCazqtv.js': {
    before: 'ec8d7bdca5753442e194826a3f2f274282a8380158aba584d44b3c44466c4190',
    ...swap(MARKERS['runtime-api-1CCazqtv.js'], [
      [DISPATCH_FN_BEFORE, DISPATCH_FN_AFTER, 'createWorkboardDispatchHandler'],
      [DISPATCH_CALL_BEFORE, DISPATCH_CALL_AFTER, 'dispatch call'],
    ]),
  },
};
