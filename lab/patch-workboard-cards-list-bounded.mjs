import assert from 'node:assert/strict';

// workboard.cards.list never builds a whole-board response (V 2026-12-06).
//
// 2026-12-06 17:59:47 CST a Codex night-shift worker turn (makaron, /vds) ran
// `openclaw gateway call workboard.cards.list --params '{"boardId":"nightshift","status":"running"}'`.
// cards.list ignored `status`: without cardIds it read every card of the board with all eleven child tables
// on the Gateway's main thread (39,858 cards, 242M characters of notes, 590k events, 109k comments) and
// serialized them as one string. The main thread stopped for 49 s (liveness overdue 19 s, Feishu ingress
// stalled 38 s, heap 3.1 -> 3.95 GiB) and the response failed: RangeError: Invalid string length. The CLI
// had given up after 10 s. Since 2026-11-26 the journal shows 40 such reads of 3-37 s, four more of them
// failing the same way on 2026-12-03; most came from one-shot `openclaw gateway call` clients (id=2:...).
//
// workboard-cards-list-bounded-v1 (versa a939d786377):
// - status, agentId and includeArchived filter the listing (validated; a wrong status is an error);
// - without cardIds the matching cards are counted from their sort keys (listCardSortKeys, four columns);
//   up to 500 are returned exactly as the full read returned them, more is an error that names the ways
//   to narrow it, and no card is read. Never a silent cut: callers deduplicate against this list;
// - limit (<= 500, default 200) and cursor page through the listing in list()'s order, adding
//   page {offset, limit, total, nextCursor};
// - cardIds is bounded to 500 ids per request (Night Shift reads in chunks of 200).
// OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED=0 restores the unbounded read (read per call).

export const MARKER = 'workboard-cards-list-bounded-v1';
export const MAX = 500;
export const DEFAULT_PAGE = 200;

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

export function patchRuntimeApi(source) {
  if (source.includes(MARKER)) throw new Error(`${MARKER} already applied to runtime-api-1CCazqtv.js`);
  let out = replaceExactlyOnce(source,
    `		return cards;
	}
	async listBoards() {`,
    `		return cards;
	}
	/** ${MARKER}: list({ boardId }) under filter, counted from sort keys, only [offset, offset + limit) read whole; more than maxTotal reads no card. */
	async listRange(filter, offset, limit, maxTotal = Number.POSITIVE_INFINITY) {
		const boardId = normalizeBoardId(filter.boardId);
		const keep = (card) => (filter.includeArchived !== false || !card.metadata?.archivedAt) && (!filter.status || card.status === filter.status) && (!filter.agentId || card.agentId === filter.agentId);
		if (typeof this.cardStore?.listCardSortKeys !== "function") {
			const all = (await this.list({ boardId })).filter(keep);
			return {
				cards: all.length > maxTotal ? [] : all.slice(offset, offset + limit),
				total: all.length
			};
		}
		const keys = await this.cardStore.listCardSortKeys({
			boardId,
			status: filter.status,
			agentId: filter.agentId,
			includeArchived: filter.includeArchived !== false
		});
		if (keys.length > maxTotal) return {
			cards: [],
			total: keys.length
		};
		const cards = [];
		for (const key of keys.toSorted(compareCards).slice(offset, offset + limit)) {
			const card = await this.get(key.id);
			if (card && (!boardId || cardBoardId(card) === boardId) && keep(card)) cards.push(card);
		}
		return {
			cards,
			total: keys.length
		};
	}
	async listBoards() {`,
    'WorkboardStore.listPage end');
  out = replaceExactlyOnce(out,
    `async function listWorkboardCards(store, boardId, cardIds, redactCard) {
	const [cards, { boards }] = await Promise.all([store.list({ boardId, cardIds }), store.listBoards()]);
	return {
		cards: cards.map(redactCard),
		boards,
		statuses: WORKBOARD_STATUSES
	};
}`,
    `// ${MARKER}: one response carries at most ${MAX} cards; see versa extensions/workboard/src/gateway-helpers.ts.
const WORKBOARD_CARDS_LIST_MAX = ${MAX};
const WORKBOARD_CARDS_LIST_DEFAULT_PAGE = ${DEFAULT_PAGE};
function readCardsListFilter(options) {
	const { status, agentId, includeArchived } = options;
	if (status !== void 0 && !(typeof status === "string" && WORKBOARD_STATUSES.includes(status))) throw new Error(\`status must be one of \${WORKBOARD_STATUSES.join(", ")}.\`);
	if (agentId !== void 0 && !(typeof agentId === "string" && agentId.trim())) throw new Error("agentId must be a non-empty string.");
	if (includeArchived !== void 0 && typeof includeArchived !== "boolean") throw new Error("includeArchived must be a boolean.");
	return {
		status,
		agentId: agentId?.trim(),
		includeArchived
	};
}
function readCardsListCursor(cursor) {
	if (cursor === void 0) return 0;
	if (typeof cursor === "string" && /^(0|[1-9][0-9]{0,8})$/u.test(cursor)) return Number(cursor);
	throw new Error("cursor must be the nextCursor of an earlier workboard.cards.list page.");
}
async function listWorkboardCards(store, boardId, cardIds, redactCard, options = {}) {
	if (process.env.OPENCLAW_V_WORKBOARD_CARDS_LIST_BOUNDED === "0") {
		const [cards, { boards }] = await Promise.all([store.list({
			boardId,
			cardIds
		}), store.listBoards()]);
		return {
			cards: cards.map(redactCard),
			boards,
			statuses: WORKBOARD_STATUSES
		};
	}
	const filter = readCardsListFilter(options ?? {});
	const limit = readOptionalPositiveInteger(options?.limit, "limit");
	if (limit !== void 0 && limit > WORKBOARD_CARDS_LIST_MAX) throw new Error(\`limit must be at most \${WORKBOARD_CARDS_LIST_MAX}.\`);
	const offset = readCardsListCursor(options?.cursor);
	const paging = options?.limit !== void 0 || options?.cursor !== void 0;
	if (Array.isArray(cardIds)) {
		if (paging) throw new Error("limit and cursor page a board listing; they do not apply to cardIds.");
		const ids = new Set(cardIds.filter((id) => typeof id === "string" && Boolean(id.trim())).map((id) => id.trim()));
		if (ids.size > WORKBOARD_CARDS_LIST_MAX) throw new Error(\`workboard.cards.list reads at most \${WORKBOARD_CARDS_LIST_MAX} cardIds per request (got \${ids.size}); split them into several requests.\`);
		const [cards, { boards }] = await Promise.all([store.list({
			boardId,
			cardIds
		}), store.listBoards()]);
		return {
			cards: cards.filter((card) => (filter.includeArchived !== false || !card.metadata?.archivedAt) && (!filter.status || card.status === filter.status) && (!filter.agentId || card.agentId === filter.agentId)).map(redactCard),
			boards,
			statuses: WORKBOARD_STATUSES
		};
	}
	const pageSize = paging ? limit ?? WORKBOARD_CARDS_LIST_DEFAULT_PAGE : WORKBOARD_CARDS_LIST_MAX;
	const [{ cards, total }, { boards }] = await Promise.all([store.listRange({
		boardId,
		...filter
	}, offset, pageSize, paging ? void 0 : WORKBOARD_CARDS_LIST_MAX), store.listBoards()]);
	if (!paging && total > WORKBOARD_CARDS_LIST_MAX) {
		const board = typeof boardId === "string" && boardId.trim() ? \` on board \${boardId.trim()}\` : "";
		throw new Error(\`workboard.cards.list matches \${total} cards\${board}, more than the \${WORKBOARD_CARDS_LIST_MAX} one response may carry. Narrow it with status or agentId, read known cards with cardIds, or page with limit (at most \${WORKBOARD_CARDS_LIST_MAX}) and cursor.\`);
	}
	const result = {
		cards: cards.map(redactCard),
		boards,
		statuses: WORKBOARD_STATUSES
	};
	if (!paging) return result;
	const next = offset + pageSize;
	return {
		...result,
		page: {
			offset,
			limit: pageSize,
			total,
			...next < total ? { nextCursor: String(next) } : {}
		}
	};
}`,
    'listWorkboardCards');
  out = replaceExactlyOnce(out,
    `		async ({ params: requestParams }) => await listWorkboardCards(store, requestParams.boardId, requestParams.cardIds, redactClaimToken)
`,
    `		async ({ params: requestParams }) => await listWorkboardCards(store, requestParams.boardId, requestParams.cardIds, redactClaimToken, requestParams)
`,
    'workboard.cards.list handler');
  return out;
}

// V's live bytes (workboard-list-page, versa 30fd8f17e5d); the store's listCardSortKeys is already on V.
export const FILES = [
  { name: 'runtime-api-1CCazqtv.js', base: 'lab/release-files/workboard-list-page', target: 'openclaw/dist', before: '5a7bec4f9cd3b3e258cf4b1dc1845ba03e859cb1deae13119cf64b2f335a7663', patch: patchRuntimeApi },
];
