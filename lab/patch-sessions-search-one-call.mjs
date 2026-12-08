import assert from 'node:assert/strict';

// sessions_search took 18-36 s per call on production V (2026-12-09 02:41-02:45 CST, an antigravity
// turn in Tianyi's Feishu DM; see lab/release-files/sessions-search-one-call/README.md). The tool
// lists every visible session (makaron: ~42,000) and then calls sessions.search 200 session keys at a
// time: 202 serial calls per search. Each call re-runs the index dirty check (49 ms on V) and the FTS
// match over the whole agent (~50 ms warm), synchronously on the Gateway thread.
//
// Port of openclaw-versa versa/port-sessions-search-one-call-20261209 (66fbf2a543b, on b6b6a3a8348) onto V's bytes:
// - src (protocol schema): sessions.search accepts up to 50,000 sessionKeys (was 200).
// - session-transcript-search: past 200 keys, the keys are bound as one JSON array
//   (`IN (SELECT value FROM json_each(?))`), clear of SQLite's bound-variable limit.
// - openclaw-tools: sessions_search sends each agent's visible keys in one sessions.search call; when a
//   Gateway rejects the larger call as invalid params it continues 200 keys a call; hits are matched to
//   candidates through a key index instead of a scan of every candidate.
//   OPENCLAW_V_SESSIONS_SEARCH_ONE_CALL=0 keeps 200 keys a call.

export const SESSIONS_SEARCH_ONE_CALL_MARKER = '// sessions-search-one-call-v1';

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

export function patchProtocolSchema(source) {
  assert(!source.includes(SESSIONS_SEARCH_ONE_CALL_MARKER), 'protocol schema already patched');
  return replaceExactlyOnce(source,
    'const SessionsSearchParamsSchema = closedObject({\n\tagentId: Type.Optional(NonEmptyString),\n\tsessionKeys: Type.Optional(Type.Array(NonEmptyString, {\n\t\tminItems: 1,\n\t\tmaxItems: 200\n\t})),',
    `const SessionsSearchParamsSchema = closedObject({\n\tagentId: Type.Optional(NonEmptyString),\n\t${SESSIONS_SEARCH_ONE_CALL_MARKER}: sessions_search sends every visible key of an agent in one call.\n\tsessionKeys: Type.Optional(Type.Array(NonEmptyString, {\n\t\tminItems: 1,\n\t\tmaxItems: 5e4\n\t})),`,
    'sessions.search params schema');
}

export function patchTranscriptSearch(source) {
  assert(!source.includes(SESSIONS_SEARCH_ONE_CALL_MARKER), 'transcript search chunk already patched');
  let out = source;
  out = replaceExactlyOnce(out,
    'const SEARCH_QUERY_MAX_CHARS = 4096;\n',
    `const SEARCH_QUERY_MAX_CHARS = 4096;\n${SESSIONS_SEARCH_ONE_CALL_MARKER}: session keys bound one variable each; larger key sets are bound as one JSON array.\nconst SEARCH_SESSION_KEYS_INLINE_MAX = 200;\n`,
    'query bound constant');
  out = replaceExactlyOnce(out,
    `\t\tconst whereSession = params.sessionKeys === void 0 ? " AND (session_windows.session_key GLOB ? OR session_windows.session_key IN ('global', 'unknown'))" : sessionFilterValues.length > 0 ? \` AND session_windows.session_key IN (\${sessionFilterValues.map(() => "?").join(", ")})\` : "";`,
    `\t\t// A caller may pass every visible key of an agent at once (sessions_search did 200 keys a call, ~200 calls for
\t\t// V's 40,000 sessions, each repeating the dirty check and the whole FTS match).
\t\tconst keysAsJson = sessionFilterValues.length > SEARCH_SESSION_KEYS_INLINE_MAX;
\t\tconst whereSession = params.sessionKeys === void 0 ? " AND (session_windows.session_key GLOB ? OR session_windows.session_key IN ('global', 'unknown'))" : keysAsJson ? " AND session_windows.session_key IN (SELECT value FROM json_each(?))" : sessionFilterValues.length > 0 ? \` AND session_windows.session_key IN (\${sessionFilterValues.map(() => "?").join(", ")})\` : "";`,
    'session key filter');
  out = replaceExactlyOnce(out,
    '\t\tconst values = [\n\t\t\ttoFtsQuery(query),\n\t\t\t...sessionFilterValues,\n\t\t\tlimit + 1\n\t\t];',
    '\t\tconst values = [\n\t\t\ttoFtsQuery(query),\n\t\t\t...keysAsJson ? [JSON.stringify(sessionFilterValues)] : sessionFilterValues,\n\t\t\tlimit + 1\n\t\t];',
    'bound values');
  return out;
}

export function patchSessionsSearchTool(source) {
  assert(!source.includes(SESSIONS_SEARCH_ONE_CALL_MARKER), 'tools chunk already patched');
  let out = source;
  out = replaceExactlyOnce(out,
    'const SESSIONS_SEARCH_MAX_SESSION_KEYS = 200;\n',
    `${SESSIONS_SEARCH_ONE_CALL_MARKER}: sessions.search takes up to 50,000 keys, so a search sends each agent's visible keys in
// one call (200 keys a call was ~200 serial calls per search on V, 18-36 s). A Gateway that still caps sessionKeys at 200
// rejects the larger call as invalid params; the search then continues 200 keys a call.
// OPENCLAW_V_SESSIONS_SEARCH_ONE_CALL=0 keeps 200 keys a call.
const SESSIONS_SEARCH_MAX_SESSION_KEYS = 5e4;
const SESSIONS_SEARCH_LEGACY_SESSION_KEYS = 200;
`,
    'session keys per call');
  out = replaceExactlyOnce(out,
    `function matchSearchHitCandidate(params) {
	for (const candidate of params.candidates) {
		const visibilityKey = resolveHitVisibilityKey({
			candidateAgentId: params.agentId,
			candidateKey: candidate.key,
			hitKey: params.hitKey
		});
		if (visibilityKey === candidate.key) return {
			candidate,
			visibilityKey
		};
	}
}`,
    `function indexSearchCandidates(candidates) {
	const firstByKey = /* @__PURE__ */ new Map();
	const unscoped = [];
	candidates.forEach((candidate, position) => {
		if (!firstByKey.has(candidate.key)) firstByKey.set(candidate.key, position);
		if (!parseAgentSessionKey(candidate.key)) unscoped.push(position);
	});
	return {
		candidates,
		firstByKey,
		unscoped
	};
}
// The first candidate, in call order, whose key the hit resolves to. resolveHitVisibilityKey keeps a candidate's key only
// when the hit key equals it or the candidate key is unscoped, so an exact lookup plus the unscoped candidates before it
// give the same answer as checking every candidate (a call now carries up to 50,000 of them).
function matchSearchHitCandidate(params) {
	const { candidates, firstByKey, unscoped } = params.index;
	const exact = firstByKey.get(params.hitKey);
	for (const position of unscoped) {
		if (exact !== void 0 && position >= exact) break;
		const candidate = candidates[position];
		if (!candidate) continue;
		const visibilityKey = resolveHitVisibilityKey({
			candidateAgentId: params.agentId,
			candidateKey: candidate.key,
			hitKey: params.hitKey
		});
		if (visibilityKey === candidate.key) return {
			candidate,
			visibilityKey
		};
	}
	const candidate = exact === void 0 ? void 0 : candidates[exact];
	return candidate ? {
		candidate,
		visibilityKey: params.hitKey
	} : void 0;
}`,
    'hit candidate matching');
  out = replaceExactlyOnce(out,
    `			for (const [agentId, candidates] of [...sessionsByAgent].toSorted(([left], [right]) => left.localeCompare(right))) for (let offset = 0; offset < candidates.length; offset += SESSIONS_SEARCH_MAX_SESSION_KEYS) {
				const chunk = candidates.slice(offset, offset + SESSIONS_SEARCH_MAX_SESSION_KEYS);`,
    `			let keysPerCall = process.env.OPENCLAW_V_SESSIONS_SEARCH_ONE_CALL === "0" ? SESSIONS_SEARCH_LEGACY_SESSION_KEYS : SESSIONS_SEARCH_MAX_SESSION_KEYS;
			for (const [agentId, candidates] of [...sessionsByAgent].toSorted(([left], [right]) => left.localeCompare(right))) for (let offset = 0; offset < candidates.length; offset += keysPerCall) {
				const chunk = candidates.slice(offset, offset + keysPerCall);`,
    'search chunk loop');
  out = replaceExactlyOnce(out,
    `				await yieldBeforeGatewayCall();
				const result = scopedCandidate?.expectedSessionId ? await runWithScopedSessionAccess({
					cfg,
					agentId,
					expectedSessionId: scopedCandidate.expectedSessionId,
					targetSessionKey: scopedCandidate.key,
					run: runSearch
				}) : await runSearch();
`,
    `				await yieldBeforeGatewayCall();
				let result;
				try {
					result = scopedCandidate?.expectedSessionId ? await runWithScopedSessionAccess({
						cfg,
						agentId,
						expectedSessionId: scopedCandidate.expectedSessionId,
						targetSessionKey: scopedCandidate.key,
						run: runSearch
					}) : await runSearch();
				} catch (error) {
					// A Gateway from before sessions-search-one-call caps sessionKeys at 200.
					if (chunk.length <= SESSIONS_SEARCH_LEGACY_SESSION_KEYS || !/invalid sessions\\.search params/iu.test(String(error?.message ?? error))) throw error;
					keysPerCall = SESSIONS_SEARCH_LEGACY_SESSION_KEYS;
					offset -= keysPerCall;
					continue;
				}
				const chunkIndex = indexSearchCandidates(chunk);
`,
    'search call with legacy fallback');
  out = replaceExactlyOnce(out,
    `					const candidateMatch = matchSearchHitCandidate({
						agentId,
						candidates: chunk,
						hitKey: hit.sessionKey
					});`,
    `					const candidateMatch = matchSearchHitCandidate({
						agentId,
						index: chunkIndex,
						hitKey: hit.sessionKey
					});`,
    'hit matching call');
  return out;
}
