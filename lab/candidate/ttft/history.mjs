// Inflate only our newly created private test DM, after its first successful turn.
// The native Codex thread is already live. Backdated events keep the continuation cutoff real.
import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export function addHistory(c, key, n) {
  assert(c.fake && c.platformMode === "mock");
  assert.match(process.env.VLAB_CANDIDATE_ID, /^candidate-[a-f0-9-]{36}$/u);
  const root =
    "/srv/vlab-production-mirror/labs/candidate-tests/runs/" +
    process.env.VLAB_CANDIDATE_ID +
    "/data";
  const file = join(c.stateDir, "agents/makaron/agent/openclaw-agent.sqlite");
  assert.equal(realpathSync(file), join(root, "state/agents/makaron/agent/openclaw-agent.sqlite"));
  assert(Number.isSafeInteger(n) && n > 0 && n <= 100000);
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=60000; BEGIN IMMEDIATE");
    const a = db
      .prepare("SELECT current_session_id,entry_json FROM session_nodes WHERE session_key=?")
      .get(key);
    const id = a.current_session_id;
    const s = db.prepare("SELECT * FROM session_transcript_index_state WHERE session_id=?").get(id);
    const tail = db
      .prepare("SELECT max(seq) AS last FROM transcript_events WHERE session_id=?")
      .get(id);
    assert(s && !s.needs_rebuild && s.indexed_seq === tail.last && tail.last < 100);
    const ins = db.prepare(
      "INSERT INTO transcript_events(session_id,seq,event_json,created_at) VALUES (?,?,?,?)",
    );
    const ix = db.prepare(
      "INSERT INTO transcript_event_identities(session_id,event_id,seq,event_type,parent_id,created_at) VALUES (?,?,?,?,?,?)",
    );
    const active = db.prepare(
      "INSERT INTO session_transcript_active_events(session_id,active_position,event_seq,message_position,context_eligible) VALUES(?,?,?,?,1)",
    );
    let parent = s.leaf_event_id;
    const digest = createHash("sha256");
    let bytes = 0,
      messages = 0;
    const boundary = process.env.FULL_BOUNDARY;
    if (boundary)
      assert(
        process.env.SCENARIO === "full" && ["compaction", "reset"].includes(boundary) && n > 300,
      );
    for (let i = 0; i < n; i++) {
      const seq = s.indexed_seq + i + 1;
      const eid = "ttft-" + i;
      const time = Date.UTC(2026, 11, 1) + i;
      const msg = {
        role: i % 2 ? "assistant" : "user",
        content: [{ type: "text", text: i % 2 ? "已确认。" : "确认编号 " + i }],
        timestamp: time,
      };
      const cut = boundary && i === Math.floor(n / 2);
      const obj = cut
        ? {
            type: boundary,
            id: eid,
            parentId: parent,
            timestamp: new Date(time).toISOString(),
            summary: "合成数据前半段",
            tokensBefore: 12000,
            firstKeptEntryId: "ttft-" + (i - 50),
          }
        : {
            type: "message",
            id: eid,
            parentId: parent,
            timestamp: new Date(time).toISOString(),
            message: msg,
            fixture: "x".repeat(i % 3 === 0 ? 13500 : 1000),
          };
      const json = JSON.stringify(obj);
      digest.update(json.replace(String(s.leaf_event_id), "ORIGINAL"));
      bytes += Buffer.byteLength(json);
      ins.run(id, seq, json, time);
      ix.run(id, eid, seq, obj.type, parent, time);
      active.run(
        id,
        s.active_event_count + i,
        seq,
        cut ? null : s.active_message_count + messages++,
      );
      parent = eid;
    }
    db.prepare(
      "UPDATE session_transcript_index_state SET indexed_seq=indexed_seq+?,leaf_event_id=?,active_event_count=active_event_count+?,active_message_count=active_message_count+? WHERE session_id=?",
    ).run(n, parent, n, messages, id);
    const entry = JSON.parse(a.entry_json);
    const fresh = [entry.totalTokensFresh, entry.totalTokensVersion, entry.totalTokens];
    const compactions = entry.compactionCount ?? 0;
    if (process.env.FLUSH_STATE === "unmarked") {
      assert.equal(process.env.SCENARIO, "burst");
      delete entry.memoryFlush;
    } else entry.memoryFlush = { kind: "succeeded", compactionCount: compactions };
    entry.totalTokensFresh = true;
    entry.totalTokensVersion = 1;
    entry.totalTokens ||= 32000;
    db.prepare(
      "UPDATE session_nodes SET entry_json=? WHERE session_key=? AND current_session_id=?",
    ).run(JSON.stringify(entry), key, id);
    db.exec("COMMIT");
    for (const table of ["session_transcript_active_events", "transcript_event_identities"]) {
      assert.equal(db.prepare("PRAGMA foreign_key_check(" + table + ")").all().length, 0);
    }
    return { rows: n, bytes, messages, boundary, seed: digest.digest("hex"), fresh, compactions };
  } finally {
    db.close();
  }
}
