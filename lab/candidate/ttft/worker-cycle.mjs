// Observe the real persisted marker between consecutive Worker turns. Select
// expectations using the installed private harness, never from the observed result.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { realpathSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as S from "../inter-session-support.mjs";

export function workerCycle({ c, emit, lanes, rows, count }) {
  assert(c.fake && c.platformMode === "mock");
  assert.equal(process.env.ARM, "worker");
  assert.equal(process.env.TTFT_FIXTURE_MEMORY, "1");
  assert(["marked", "unmarked"].includes(process.env.FLUSH_STATE));
  const marked = process.env.FLUSH_STATE === "marked";
  const idle = process.env.TTFT_IDLE === "1";
  assert(lanes === 1 && rows === 24000 && count === (idle ? 6 : 9));
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = join("/srv/vlab-production-mirror/labs/candidate-tests/runs", id);
  const harness = join(root, "runtime/production-worker/harness-event-contract.mjs");
  assert.equal(realpathSync(harness), harness);
  const owner = readFileSync(harness, "utf8").includes("function vForwardMemoryOwner(");
  const dbfile = join(c.stateDir, "agents/makaron/agent/openclaw-agent.sqlite");
  assert.equal(
    realpathSync(dbfile),
    join(root, "data/state/agents/makaron/agent/openclaw-agent.sqlite"),
  );
  let session, cycle;
  function inspect(i) {
    const db = new DatabaseSync(dbfile, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT current_session_id,entry_json FROM session_nodes WHERE session_key=?")
        .get(S.dmKey());
      const entry = JSON.parse(row.entry_json);
      session ??= row.current_session_id;
      cycle ??= entry.compactionCount ?? 0;
      const same =
        session === row.current_session_id &&
        (entry.sessionId === undefined || session === entry.sessionId) &&
        (entry.compactionCount ?? 0) === cycle;
      const m = entry.memoryFlush;
      const kind = m?.kind ?? "blank";
      const attempts = m?.failureCount ?? 0;
      const exhausted = !owner && !marked && i >= 3;
      const afterIdle = idle && i === count - 1;
      const expected =
        i === 0
          ? "blank"
          : marked || afterIdle || exhausted
            ? "succeeded"
            : owner
              ? "blank"
              : "failed";
      emit({ workerState: { i, same, owner, cycle, kind, attempts, expected, afterIdle } });
      assert(
        same &&
          (!m ||
            m.compactionCount === cycle ||
            (m.kind === "failed" && m.compactionCount === undefined)),
      );
      assert.equal(kind, expected, "Unexpected state after Worker reply");
      assert.equal(attempts, expected === "failed" ? i : 0, "unexpected retry counter");
    } finally {
      db.close();
    }
  }
  return {
    owner,
    inspect,
    deferred(i) {
      return i > 0 && !marked && (owner || i <= 3) && !(idle && i === count - 1) ? 1 : 0;
    },
  };
}
