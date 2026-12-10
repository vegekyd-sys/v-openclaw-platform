// sessions-search-one-call: sessions_search sends each agent's visible keys in one sessions.search call.
// Offline checks of the release files; the V-scale behaviour is in lab/candidate/sessions-search-one-call-ab.mjs
// (see lab/release-files/sessions-search-one-call/README.md).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { patchProtocolSchema, patchSessionsSearchTool, patchTranscriptSearch } from './patch-sessions-search-one-call.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const plan = JSON.parse(fs.readFileSync(path.join(repo, 'lab/sessions-search-one-call.plan.json'), 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const TOOLS = 'openclaw-tools-BODVdJQD.js';
const SEARCH = 'session-transcript-search-pRB2YScP.js';
const SRC = 'src-B9mb84px.js';
const read = (name) => fs.readFileSync(path.join(repo, 'lab/release-files/sessions-search-one-call', name), 'utf8');
const between = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
// V's bytes on 2026-12-09 (db91-release-v2026.9.1-db91.6/core/dist), kept in the repo by earlier releases.
const INPUTS = {
  [TOOLS]: 'lab/release-files/sessions-list-listable/openclaw-tools-BODVdJQD.js',
  [SEARCH]: 'lab/release-files/sessions-search-stall/session-transcript-search-pRB2YScP.js',
  [SRC]: 'lab/release-files/unified-session-presentation/core/src-B9mb84px.js',
};

test('plan replaces V 9.1-db91.6 bytes of the three chunks with the release files', () => {
  assert.deepEqual(plan.files.map((f) => f.target), [TOOLS, SEARCH, SRC].map((name) => `openclaw/dist/${name}`));
  assert.deepEqual(plan.files.map((f) => f.before), [
    '080bd75736d883b07fabb493a2b42c876c76b9648038077d20d3dda443b567c5',
    '649662cda15babe4753f0fedce0dc640a5279a9313b7164dd109325915efe509',
    'b082258bca1169829a2079a133b60e78c865876b3ede2455a07a29894a942727',
  ]);
  for (const file of plan.files) {
    const name = path.basename(file.target);
    const input = fs.readFileSync(path.join(repo, INPUTS[name]), 'utf8');
    assert.equal(sha(input), file.before, `input bytes of ${name}`);
    const bytes = fs.readFileSync(path.join(repo, file.source));
    assert.equal(sha(bytes), file.after, file.source);
    const patch = { [TOOLS]: patchSessionsSearchTool, [SEARCH]: patchTranscriptSearch, [SRC]: patchProtocolSchema }[name];
    assert.equal(patch(input), bytes.toString('utf8'), `${name} is the patch of V's bytes`);
    assert.throws(() => patch(bytes.toString('utf8')), /already patched/u);
    const r = spawnSync(process.execPath, ['--check', path.join(repo, file.source)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${file.source}: ${r.stderr}`);
    assert.match(bytes.toString('utf8'), /sessions-search-one-call-v1/u);
  }
});

test('sessions.search accepts 50,000 session keys', () => {
  const schema = between(read(SRC), 'const SessionsSearchParamsSchema = closedObject({', '});');
  assert.match(schema, /sessionKeys: Type\.Optional\(Type\.Array\(NonEmptyString, \{\n\t\tminItems: 1,\n\t\tmaxItems: 5e4\n\t\}\)\),/u);
  assert.doesNotMatch(schema, /maxItems: 200/u);
});

test('sessions_search sends one call per agent and falls back to 200 keys on an old Gateway', () => {
  const tools = read(TOOLS);
  assert.match(tools, /const SESSIONS_SEARCH_MAX_SESSION_KEYS = 5e4;\nconst SESSIONS_SEARCH_LEGACY_SESSION_KEYS = 200;/u);
  const body = between(tools, 'name: "sessions_search",', '\n//#endregion');
  assert.match(body, /let keysPerCall = process\.env\.OPENCLAW_V_SESSIONS_SEARCH_ONE_CALL === "0" \? SESSIONS_SEARCH_LEGACY_SESSION_KEYS : SESSIONS_SEARCH_MAX_SESSION_KEYS;/u);
  assert.match(body, /offset \+= keysPerCall\) \{\n\t\t\t\tconst chunk = candidates\.slice\(offset, offset \+ keysPerCall\);/u);
  assert.match(body, /if \(chunk\.length <= SESSIONS_SEARCH_LEGACY_SESSION_KEYS \|\| !\/invalid sessions\\\.search params\/iu\.test/u);
  assert.match(body, /keysPerCall = SESSIONS_SEARCH_LEGACY_SESSION_KEYS;\n\t\t\t\t\toffset -= keysPerCall;\n\t\t\t\t\tcontinue;/u);
  assert.match(body, /index: chunkIndex,/u);
  assert.doesNotMatch(body, /candidates: chunk,\n\t\t\t\t\t\thitKey/u);
  // the yield before every Gateway call (sessions-search-stall) is still there
  assert.match(body, /await yieldBeforeGatewayCall\(\);\n\t\t\t\tlet result;/u);
});

test('hit matching through the key index picks the same candidate as checking every candidate', async () => {
  // Load the two matching functions from the release bytes with stand-ins for their imports.
  const tools = read(TOOLS);
  const resolve = between(tools, 'function resolveHitVisibilityKey(params) {', '\nfunction indexSearchCandidates');
  const index = between(tools, 'function indexSearchCandidates(candidates) {', '\nfunction createSessionsSearchTool');
  const parseAgentSessionKey = (key) => {
    const m = /^agent:([^:]+):(.+)$/u.exec(key);
    return m ? { agentId: m[1], rest: m[2] } : null;
  };
  const agentSessionKeysMatchByRequestKey = (hitKey, candidateKey) => parseAgentSessionKey(hitKey)?.rest === candidateKey;
  // eslint-disable-next-line no-new-func
  const fns = new Function('parseAgentSessionKey', 'agentSessionKeysMatchByRequestKey', `${resolve}\n${index}\nreturn { resolveHitVisibilityKey, indexSearchCandidates, matchSearchHitCandidate };`)(parseAgentSessionKey, agentSessionKeysMatchByRequestKey);
  const linear = (candidates, hitKey) => {
    for (const candidate of candidates) {
      const visibilityKey = fns.resolveHitVisibilityKey({ candidateAgentId: 'main', candidateKey: candidate.key, hitKey });
      if (visibilityKey === candidate.key) return { candidate, visibilityKey };
    }
    return undefined;
  };
  const candidates = ['agent:main:a', 'main', 'agent:main:main', 'b', 'agent:main:b', 'agent:main:a', 'global', 'agent:other:x']
    .map((key, i) => ({ key, i }));
  const indexed = fns.indexSearchCandidates(candidates);
  for (const hitKey of ['agent:main:a', 'agent:main:main', 'agent:main:b', 'b', 'main', 'global', 'agent:other:x', 'agent:main:zzz', 'zzz']) {
    assert.deepEqual(fns.matchSearchHitCandidate({ agentId: 'main', index: indexed, hitKey }), linear(candidates, hitKey), hitKey);
  }
});

test('more than 200 keys are bound as one JSON array, past SQLite\'s bound-variable limit', () => {
  const search = read(SEARCH);
  assert.match(search, /const SEARCH_SESSION_KEYS_INLINE_MAX = 200;/u);
  const body = between(search, 'function searchSessionTranscripts(params) {', '\n//#endregion');
  assert.match(body, /const keysAsJson = sessionFilterValues\.length > SEARCH_SESSION_KEYS_INLINE_MAX;/u);
  assert.match(body, /keysAsJson \? " AND session_windows\.session_key IN \(SELECT value FROM json_each\(\?\)\)"/u);
  assert.match(body, /\.\.\.keysAsJson \? \[JSON\.stringify\(sessionFilterValues\)\] : sessionFilterValues,/u);
  // The statement shape on this Node's SQLite, with 40,000 keys (the old inline form fails past 32,766).
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE session_windows (session_id TEXT PRIMARY KEY, session_key TEXT);
    CREATE TABLE session_transcript_index_state (session_id TEXT PRIMARY KEY, needs_rebuild INTEGER);
    CREATE VIRTUAL TABLE session_transcript_fts USING fts5(text, session_id UNINDEXED, message_id UNINDEXED, role UNINDEXED, timestamp UNINDEXED);`);
  db.prepare('INSERT INTO session_windows VALUES (?, ?)').run('s1', 'agent:main:one');
  db.prepare('INSERT INTO session_windows VALUES (?, ?)').run('s2', 'agent:main:two');
  db.prepare('INSERT INTO session_transcript_fts VALUES (?, ?, ?, ?, ?)').run('needle text', 's1', 'm1', 'user', 1);
  db.prepare('INSERT INTO session_transcript_fts VALUES (?, ?, ?, ?, ?)').run('needle text', 's2', 'm2', 'user', 2);
  const keys = [...Array.from({ length: 40_000 }, (_, i) => `agent:main:filler-${i}`), 'agent:main:two'];
  const rows = db.prepare(`SELECT session_windows.session_key AS session_key FROM session_transcript_fts
    JOIN session_windows ON session_windows.session_id = session_transcript_fts.session_id
    WHERE session_transcript_fts MATCH ? AND session_windows.session_key IN (SELECT value FROM json_each(?))
      AND session_transcript_fts.session_id NOT IN (SELECT session_id FROM session_transcript_index_state WHERE needs_rebuild != 0)
    ORDER BY bm25(session_transcript_fts) ASC LIMIT ?`).all('"needle"', JSON.stringify(keys), 26);
  assert.deepEqual(rows.map((r) => r.session_key), ['agent:main:two']);
  assert.throws(() => db.prepare(`SELECT 1 FROM session_windows WHERE session_key IN (${keys.map(() => '?').join(', ')})`).all(...keys), /too many SQL variables/u);
  db.close();
});
