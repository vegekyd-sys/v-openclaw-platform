// Real VLab history on a private SQLite backup. No Gateway, model, CLI or external service.
// Keep all output except our numeric summaries inside this process.
import { DatabaseSync } from "node:sqlite";
import { realpathSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";

const output = process.stdout.write.bind(process.stdout);
const emit = (stats) => output(JSON.stringify(stats) + "\n");
process.stdout.write = process.stderr.write = () => true;
const id = process.env.VLAB_CANDIDATE_ID;
let db;
let phase = "paths";
let tested = 0;
try {
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id;
  const dist = join(process.env.VLAB_CANDIDATE_RUNTIME, "openclaw/dist");
  const file = join(process.env.OPENCLAW_STATE_DIR, "agents/makaron/agent/openclaw-agent.sqlite");
  assert.equal(realpathSync(dist), join(root, "runtime/openclaw/dist"));
  assert.equal(
    realpathSync(file),
    join(root, "data/state/agents/makaron/agent/openclaw-agent.sqlite"),
  );
  assert.equal(statSync(file).nlink, 1);
  const name = "session-manager-CNTG_BAJ.js";
  const old = readFileSync(
    new URL("../../release-files/context-window-read/" + name, import.meta.url),
  );
  const fingerprint = (bytes) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(
    fingerprint(old),
    "84317e326ad0f19575f7d6cfc5482f2a6f8c5b9f29004411a51ede68e4935edf",
  );
  assert.notEqual(fingerprint(readFileSync(join(dist, name))), fingerprint(old));
  const reference = join(dist, "ttft-reference.js");
  writeFileSync(reference, old, { flag: "wx" });
  phase = "open";
  const readers = { A: (await import(reference)).t, B: (await import(join(dist, name))).t };
  const {
    i: readTail,
    s: activeStats,
    sessionTranscriptActiveBytesAtLeast: atLeast,
  } = await import(join(dist, "session-accessor-K0XuW6ln.js"));
  if (process.env.VERIFY_THRESHOLD === "1") assert.equal(typeof atLeast, "function");
  assert.equal(typeof readTail, "function");
  const original =
    process.env.VERIFY_THRESHOLD === "1"
      ? await (await import("./original-accessor.mjs")).originalAccessor(dist)
      : undefined;
  db = new DatabaseSync(file, { readOnly: true });
  const sessions = db
    .prepare(`
    SELECT n.session_key AS sessionKey, s.session_id AS sessionId, s.active_event_count AS events
    FROM session_nodes n JOIN session_transcript_index_state s ON n.current_session_id=s.session_id
    WHERE s.needs_rebuild=0 AND s.active_event_count>=12 AND s.active_message_count>=4
    AND s.indexed_seq=(SELECT max(seq) FROM transcript_events WHERE session_id=s.session_id)
    ORDER BY s.active_event_count DESC, n.session_key ASC`)
    .all();
  assert(sessions.length >= 3);
  const seen = new Set();
  const distinct = sessions.filter((x) => !seen.has(x.sessionId) && seen.add(x.sessionId));
  const selected = [
    ...new Set([
      ...distinct.slice(0, 10),
      ...Array.from(
        { length: 10 },
        (_, i) => distinct[Math.floor(((i + 1) * distinct.length) / 11)],
      ),
    ]),
  ];
  emit({
    sessions: distinct.length,
    selected: selected.length,
    maxEvents: distinct[0].events,
    bytes: statSync(file).size,
  });
  phase = "admission";
  const fence = db.prepare(`
    SELECT i.seq AS rawSeq, i.event_id AS entryId, i.parent_id AS effectiveParentId,
      a.message_position AS activeMessagePosition, w.generation AS generation
    FROM session_transcript_active_events a
    JOIN transcript_event_identities i ON a.session_id=i.session_id AND a.event_seq=i.seq
    JOIN transcript_events t ON t.session_id=i.session_id AND t.seq=i.seq
    JOIN transcript_rewrite_watermarks w ON w.session_id=i.session_id
    WHERE a.session_id=? AND a.message_position>1 AND i.event_type='message'
      AND json_extract(t.event_json,'$.message.role')='user'
    ORDER BY a.active_position DESC LIMIT 1`);
  let fences = 0;
  for (const [i, { sessionId, sessionKey, events }] of selected.entries()) {
    const target = { storePath: file, agentId: "makaron", sessionKey, sessionId };
    const anchor = fence.get(sessionId);
    const admission = anchor
      ? { ...target, ...anchor, role: "user", logicalTurnId: "snapshot-check" }
      : undefined;
    if (anchor) fences++;
    const cases = [
      ["bounded", { limits: { maxEvents: 10000, maxBytes: 7840000 } }],
      ["small", { limits: { maxEvents: 79, maxBytes: 128000 } }],
    ];
    if (events <= 18000) cases.push(["full", {}]);
    if (events <= 2500) cases.push(["native", {}]);
    if (admission)
      cases.push(["fenced", { admission, limits: { maxEvents: 10000, maxBytes: 7840000 } }]);
    if (admission && events <= 10000) cases.push(["fencedFull", { admission }]);
    if (process.env.VERIFY_THRESHOLD === "1") {
      // Exercise the row and byte boundaries on small, uneven, real histories.
      for (const maxEvents of [1, 2, 255, 256, 257]) {
        cases.push(["window" + maxEvents, { limits: { maxEvents, maxBytes: 1048576 } }]);
      }
      if (admission)
        cases.push(["fencedOdd", { admission, limits: { maxEvents: 513, maxBytes: 131071 } }]);
    }
    for (const [mode, options] of cases) {
      phase = mode;
      const sequence = tested % 2 ? "AB" : "BA";
      const t = { i, mode, events, order: sequence };
      const results = {};
      for (const arm of sequence) {
        const start = performance.now();
        const reader = readers[arm];
        if (mode === "native") {
          results[arm] = reader.readSessionContext(target, (messages, header) => ({
            header,
            context: { messages: [...messages] },
          }));
        } else {
          let facts;
          const m = reader.openModelContext(target, {
            ...options,
            onBoundedRead: (x) => (facts = x),
          });
          results[arm] = {
            header: m.getHeader(),
            entries: m.getEntries(),
            context: m.buildSessionContext(),
            leaf: m.getLeafId(),
            boundaries: m.getBoundaryCount(),
            facts,
          };
        }
        t[arm] = Math.round((performance.now() - start) * 10) / 10;
      }
      const a = results.A;
      const messages = a.context.messages;
      t.messages = messages.length;
      t.toolResults = messages.filter((m) => m.role === "toolResult").length;
      t.boundaries = a.boundaries;
      t.truncated = a.facts?.truncated;
      t.equal = isDeepStrictEqual(a, results.B);
      emit(t);
      assert(t.equal);
      tested++;
    }
    // Read only the slice used by the original fresh/no-flush check. Keep its contents local.
    // This isolates the avoided operation. It does not estimate end-to-end savings.
    phase = "tail";
    const at = performance.now();
    const tail = readTail(target, 512);
    emit({
      tailSample: i,
      events,
      tailRows: tail.length,
      tailMs: Math.round((performance.now() - at) * 10) / 10,
    });
    assert(tail.length <= 512);
    if (process.env.VERIFY_THRESHOLD === "1") {
      phase = "active-size";
      const first = performance.now();
      const before = original.aggregate(target);
      const { sizeBytes } = before;
      const exactMs = Math.round((performance.now() - first) * 10) / 10;
      const start = performance.now();
      const trigger = 2097152;
      assert.equal(atLeast(target, trigger), sizeBytes >= trigger);
      const thresholdMs = Math.round((performance.now() - start) * 10) / 10;
      assert.deepEqual(activeStats(target), before);
      for (const threshold of [1, sizeBytes - 1, sizeBytes, sizeBytes + 1]) {
        assert.equal(atLeast(target, threshold), sizeBytes >= threshold);
      }
      emit({ phase, i, events, cases: 5, equal: true, exactMs, thresholdMs });
    }
  }
  assert(fences > 0);
  emit({ tested, fences, equal: true });
} catch (e) {
  emit({
    phase,
    tested,
    error: e.name,
    code: e.code,
    location: e.stack?.match(/snapshot[.]mjs:[0-9:]+/u)?.[0],
  });
  process.exitCode = 1;
} finally {
  db?.close();
}
