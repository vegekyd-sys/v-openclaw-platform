import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { FILES, MARKER, MAX, DEFAULT_PAGE } from './patch-workboard-cards-list-bounded.mjs';
import { OUTPUT_DIR, PLAN } from './build-workboard-cards-list-bounded.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, PLAN), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const runtime = read(`${OUTPUT_DIR}/runtime-api-1CCazqtv.js`);
// V's live store bytes, which already carry listCardSortKeys (workboard-list-page-v1).
const store = read('lab/release-files/workboard-list-page/sqlite-store-CH-caj1l.js');

function extract(source, head) {
  const start = source.indexOf(head);
  assert(start >= 0, head);
  let depth = 0;
  for (let i = source.indexOf('{', start + head.length - 1); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && (depth -= 1) === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated ${head}`);
}

const helpers = ['function stringValue(', 'function numberValue(', 'function requiredString(', 'function requiredNumber('].map((h) => extract(store, h)).join('\n');
const statuses = 'const WORKBOARD_STATUSES = ["triage", "backlog", "todo", "scheduled", "ready", "running", "review", "blocked", "done"];';
const parseStrict = 'function parseStrictPositiveInteger(value) { return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : void 0; }';
const pieces = [
  extract(runtime, 'function compareCards('),
  extract(runtime, 'function cardBoardId('),
  extract(runtime, 'function readOptionalPositiveInteger('),
  runtime.slice(runtime.indexOf('const WORKBOARD_CARDS_LIST_MAX'), runtime.indexOf('async function listWorkboardCards(')),
  extract(runtime, 'async function listWorkboardCards(store, boardId, cardIds, redactCard, options = {}) {'),
].join('\n');
const sortKeysMethod = extract(store, '\tasync listCardSortKeys(filter = {}) {');
const listMethod = extract(runtime, '\tasync list(options = {}) {');
const listRangeMethod = extract(runtime, '\tasync listRange(filter, offset, limit, maxTotal = Number.POSITIVE_INFINITY) {');

// The release functions on a store whose cards are SQLite rows plus the fields the filters read.
const make = new Function('db', 'cards', 'normalizeBoardId', `
  ${helpers}
  ${statuses}
  ${parseStrict}
  ${pieces}
  class CardStore { constructor(db) { this.db = db; this.entriesCalls = 0; }
    ${sortKeysMethod}
    async entries() { this.entriesCalls += 1; return [...cards.values()].toSorted((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((card) => ({ key: card.id, value: { version: 1, card } })); }
  }
  class Store { constructor() { this.cardStore = new CardStore(db); this.store = this.cardStore; this.reads = 0; }
    async get(id) { this.reads += 1; return cards.get(id); }
    async listBoards() { return { boards: [{ id: "default" }] }; }
    ${listMethod}
    ${listRangeMethod}
  }
  return { store: new Store(), listWorkboardCards };`);

function prng(seed) {
  let state = seed >>> 0;
  return () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

function board(count, seed = 5) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workboard_cards (id TEXT PRIMARY KEY, board_id TEXT, status TEXT, agent_id TEXT, position REAL, created_at INTEGER, archived_at INTEGER, automation_json TEXT)');
  const random = prng(seed);
  const pick = (items) => items[Math.floor(random() * items.length)];
  const cards = new Map();
  const insert = db.prepare('INSERT INTO workboard_cards VALUES (?, ?, ?, ?, ?, ?, ?, NULL)');
  for (let i = 0; i < count; i += 1) {
    const card = {
      id: `c${String(Math.floor(random() * 1e9)).padStart(9, '0')}-${i}`,
      boardId: pick(['default', 'nightshift', 'nightshift', 'other']),
      status: pick(['backlog', 'todo', 'ready', 'running', 'review', 'blocked', 'done']),
      position: pick([1000, 2000, 1500.5]),
      createdAt: 1_800_000_000_000 + Math.floor(random() * 6),
      ...(random() < 0.7 ? { agentId: pick(['makaron', 'ops']) } : {}),
    };
    // cardBoardId reads the board from automation; insertCard writes the same value to board_id.
    card.metadata = {
      ...(card.boardId === 'default' && random() < 0.5 ? {} : { automation: { boardId: card.boardId } }),
      ...(random() < 0.2 ? { archivedAt: 1_800_000_000_100 } : {}),
    };
    cards.set(card.id, card);
    insert.run(card.id, card.boardId, card.status, card.agentId ?? null, card.position, card.createdAt, card.metadata.archivedAt ?? null);
  }
  const normalizeBoardId = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  return make(db, cards, normalizeBoardId);
}
const same = (card) => card;
const ids = (result) => result.cards.map((card) => card.id);
const legacy = async (store, boardId, cardIds) => (await store.list({ boardId, cardIds }));

test('the release is V\'s runtime-api with only this change', () => {
  const base = read(`${FILES[0].base}/${FILES[0].name}`);
  assert.equal(sha(base), plan.files[0].before);
  assert.equal(plan.files[0].target, 'openclaw/dist/runtime-api-1CCazqtv.js');
  assert.equal(FILES[0].patch(base), runtime);
  assert(runtime.includes(MARKER));
  assert.match(runtime, /listWorkboardCards\(store, requestParams\.boardId, requestParams\.cardIds, redactClaimToken, requestParams\)/u);
});

test('answers like the full read when at most the maximum match, without a whole-board read', async () => {
  const { store, listWorkboardCards } = board(300);
  for (const boardId of [undefined, 'nightshift', 'other', 'missing']) {
    const expected = await legacy(store, boardId);
    if (boardId === 'nightshift' || boardId === 'other') assert(expected.length > 30, boardId);
    const before = store.cardStore.entriesCalls;
    const result = await listWorkboardCards(store, boardId, undefined, same);
    assert.deepEqual(ids(result), expected.map((card) => card.id));
    assert.equal(result.page, undefined);
    assert.equal(store.cardStore.entriesCalls, before);
  }
});

test('filters status, agentId and includeArchived like filtering the full read', async () => {
  const { store, listWorkboardCards } = board(300);
  const full = await legacy(store, 'nightshift');
  assert(full.length > 100);
  for (const status of ['ready', 'running', 'done', undefined]) {
    for (const agentId of ['makaron', 'nobody', undefined]) {
      for (const includeArchived of [true, false, undefined]) {
        const result = await listWorkboardCards(store, 'nightshift', undefined, same, { status, agentId, includeArchived });
        const expected = full.filter((card) => (includeArchived !== false || !card.metadata?.archivedAt) && (!status || card.status === status) && (!agentId || card.agentId === agentId));
        assert.deepEqual(ids(result), expected.map((card) => card.id), JSON.stringify({ status, agentId, includeArchived }));
      }
    }
  }
});

test('refuses a listing larger than the maximum without reading a card (the 2026-12-06 request)', async () => {
  const { store, listWorkboardCards } = board(MAX * 3);
  await assert.rejects(listWorkboardCards(store, 'nightshift', undefined, same), /matches \d+ cards on board nightshift, more than the 500 one response may carry/u);
  await assert.rejects(listWorkboardCards(store, undefined, undefined, same), /matches 1500 cards, more than the 500/u);
  assert.equal(store.reads, 0);
  assert.equal(store.cardStore.entriesCalls, 0);
  const running = await listWorkboardCards(store, 'nightshift', undefined, same, { status: 'running' });
  assert(running.cards.length > 0 && running.cards.every((card) => card.status === 'running' && card.boardId === 'nightshift'));
  assert.equal(store.cardStore.entriesCalls, 0);
});

test('pages through every card in the full read\'s order', async () => {
  const { store, listWorkboardCards } = board(MAX + 77);
  const full = await legacy(store);
  const seen = [];
  let cursor;
  do {
    const result = await listWorkboardCards(store, undefined, undefined, same, { limit: 120, ...(cursor ? { cursor } : {}) });
    assert(result.cards.length <= 120);
    assert.equal(result.page.total, full.length);
    seen.push(...ids(result));
    cursor = result.page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, full.map((card) => card.id));
  const first = await listWorkboardCards(store, undefined, undefined, same, { cursor: '0' });
  assert.deepEqual(first.page, { offset: 0, limit: DEFAULT_PAGE, total: full.length, nextCursor: String(DEFAULT_PAGE) });
});

test('bounds cardIds and rejects malformed options', async () => {
  const { store, listWorkboardCards } = board(40);
  const [first] = await legacy(store);
  assert.deepEqual(ids(await listWorkboardCards(store, undefined, [first.id, 'missing'], same)), [first.id]);
  assert.deepEqual(ids(await listWorkboardCards(store, 'nightshift', Array.from({ length: 200 }, (_, i) => `x${i}`), same)), []);
  await assert.rejects(listWorkboardCards(store, undefined, Array.from({ length: MAX + 1 }, (_, i) => `x${i}`), same), /at most 500 cardIds per request \(got 501\)/u);
  await assert.rejects(listWorkboardCards(store, undefined, [first.id], same, { limit: 5 }), /do not apply to cardIds/u);
  await assert.rejects(listWorkboardCards(store, undefined, undefined, same, { status: 'Running' }), /status must be one of/u);
  await assert.rejects(listWorkboardCards(store, undefined, undefined, same, { limit: 501 }), /limit must be at most 500/u);
  await assert.rejects(listWorkboardCards(store, undefined, undefined, same, { limit: '5' }), /limit must be a positive integer/u);
  await assert.rejects(listWorkboardCards(store, undefined, undefined, same, { cursor: 'abc' }), /cursor must be/u);
  await assert.rejects(listWorkboardCards(store, undefined, undefined, same, { includeArchived: 'yes' }), /includeArchived must be a boolean/u);
});

test('OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED=0 restores the unbounded read', async (t) => {
  const { store, listWorkboardCards } = board(MAX + 10);
  process.env.OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED = '0';
  t.after(() => { delete process.env.OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED; });
  const result = await listWorkboardCards(store, undefined, undefined, same, { status: 'running' });
  assert.equal(result.cards.length, MAX + 10);
  assert.equal(store.cardStore.entriesCalls, 1);
});
