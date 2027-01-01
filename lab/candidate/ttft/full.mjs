// Short-lived, numeric-only profiling of the real full-context fallback. This runs with
// the private Gateway stopped. No live database or user transcript is opened.
import { evictSyntheticPages } from "./cold.mjs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { addHistory } from "./history.mjs";

export async function fullProfile(c, key, n, emit) {
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id;
  assert.equal(realpathSync(c.dist), path.join(root, "runtime/openclaw/dist"));
  emit({ seed: addHistory(c, key, n) });
  const file = path.join(c.stateDir, "agents/makaron/agent/openclaw-agent.sqlite");
  const cold = process.env.COLD_HINT === "1";
  assert(!cold || (n <= 87500 && !process.env.FULL_BOUNDARY));
  const db = new DatabaseSync(file, { readOnly: true });
  const { current_session_id: sessionId } = db
    .prepare("SELECT current_session_id FROM session_nodes WHERE session_key=?")
    .get(key);
  const target = { sessionId, agentId: "makaron", sessionKey: key, storePath: file };
  const anchor = db
    .prepare(`SELECT i.seq as rawSeq,i.event_id as entryId,i.parent_id as effectiveParentId,
    a.message_position as activeMessagePosition,w.generation
    FROM transcript_event_identities as i
    JOIN session_transcript_active_events as a ON i.seq=a.event_seq AND a.session_id=i.session_id
    JOIN transcript_rewrite_watermarks as w ON w.session_id=i.session_id
    WHERE i.session_id=? AND i.event_id=?`)
    .get(sessionId, "ttft-" + (n - 2));
  db.close();
  assert(anchor?.entryId);
  const admission = { ...target, ...anchor, role: "user", logicalTurnId: "test-turn" };
  const base = path.join(c.dist, "ttft-control-full.js");
  writeFileSync(
    base,
    readFileSync(
      new URL(
        "../../release-files/context-window-read/session-manager-CNTG_BAJ.js",
        import.meta.url,
      ),
    ),
    { flag: "wx" },
  );
  const control = (await import(base)).t;
  const active = (await import(path.join(c.dist, "session-manager-CNTG_BAJ.js"))).t;
  const prep = DatabaseSync.prototype.prepare;
  let metrics = {};
  DatabaseSync.prototype.prepare = function (query, ...args) {
    const s = prep.call(this, query, ...args);
    if (!/transcript|session_nodes/iu.test(query)) return s;
    const kind = query.includes("navigation_json")
      ? "navigation"
      : query.includes("json_remove")
        ? "project"
        : query.includes("message_position")
          ? "fence"
          : query.includes("boundary_count")
            ? "boundary"
            : query.includes("AS position")
              ? "latest"
              : query.includes("serialized_bytes")
                ? "metadata"
                : query.includes("event_json")
                  ? "payload"
                  : "other";
    const tally = (start, rows = 0) => {
      const item = (metrics[kind] ??= { us: 0, rows: 0 });
      item.us += Math.round((performance.now() - start) * 1000);
      item.rows += rows;
    };
    const iter = s.iterate;
    s.iterate = function* (...params) {
      let start = performance.now();
      for (const row of iter.apply(this, params)) {
        tally(start, 1);
        yield row;
        start = performance.now();
      }
      tally(start);
    };
    const get = s.get;
    s.get = function (...params) {
      const start = performance.now();
      try {
        return get.apply(this, params);
      } finally {
        tally(start, 1);
      }
    };
    return s;
  };
  try {
    for (const [fixture, limits] of [
      ["full", null],
      ["bounded", { maxEvents: 10000, maxBytes: 7840000 }],
    ]) {
      if (cold && fixture === "full") continue;
      let controlResult;
      const sequence = process.env.ORDER === "BAAB" ? "BAABABBA" : "ABBABAAB";
      if (cold) {
        for (const source of [control, active]) {
          const before = source.openModelContext(target, { admission, limits });
          assert(before.buildSessionContext().messages.length > 1);
        }
      }
      for (const arm of cold ? sequence : "ABBA") {
        const residency = cold ? evictSyntheticPages(c) : undefined;
        metrics = {};
        const started = performance.now();
        const m = (arm === "A" ? control : active).openModelContext(target, {
          admission,
          ...(limits ? { limits } : {}),
        });
        const openMs = Math.round(performance.now() - started);
        const ctx = m.buildSessionContext();
        const ms = Math.round(performance.now() - started);
        const messageCount = ctx.messages.length;
        assert(messageCount > 1);
        const result = [m.getHeader(), ctx, m.getLeafId()];
        controlResult ??= result;
        const equal = isDeepStrictEqual(controlResult, result);
        emit({ fixture, arm, openMs, ms, messageCount, equal, metrics, residency });
        assert(equal);
      }
    }
  } finally {
    DatabaseSync.prototype.prepare = prep;
  }
}
