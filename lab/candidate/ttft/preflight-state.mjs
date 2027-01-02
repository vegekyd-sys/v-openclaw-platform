import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { addHistory } from "./history.mjs";
import { evictSyntheticPages } from "./cold.mjs";
import {
  baseParams,
  entry,
  loadMemoryModule,
  memoryFakes,
} from "../../memory-flush-test-helpers.mjs";
const sha = (s) => createHash("sha256").update(s).digest("hex");
export async function fullProfile(c, key, n, emit) {
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id;
  assert.equal(realpathSync(c.dist), join(root, "runtime/openclaw/dist"));
  assert.equal(realpathSync(c.stateDir), join(root, "data/state"));
  assert(c.fake && c.platformMode === "mock" && process.env.SCENARIO === "full");
  assert.equal(
    sha(readFileSync(join(c.dist, "globals-Dl0PaL2u.js"))),
    "42531c86b603b48fc5d72651214e6e55276c20fd66cd02338ee679c7e03aaa38",
  );
  const fixture = addHistory(c, key, n);
  emit({ seed: { rows: n, bytes: fixture.bytes } });
  const file = join(c.stateDir, "agents/makaron/agent/openclaw-agent.sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const { current_session_id: sessionId } = db
    .prepare("SELECT current_session_id FROM session_nodes WHERE session_key=?")
    .get(key);
  db.close();
  const target = { agentId: "makaron", sessionId, sessionKey: key, storePath: file };
  const name = "agent-runner-memory-7VF-zwNt.js";
  const source = {
    A: readFileSync(new URL("../../release-files/flush-stats/" + name, import.meta.url), "utf8"),
    B: readFileSync(join(c.dist, name), "utf8"),
  };
  assert.equal(sha(source.A), "b1b929b080325d6dd36e196b0249da0333942ebdad996ec65333bcfdd09abe10");
  assert.equal(sha(source.B), "8c3bb7399cd626f94758d776909e5982c4e2199af5ffe5bbbb537d271f447e12");
  const original = await (await import("./original-accessor.mjs")).originalAccessor(c.dist);
  const {
    i: tail,
    s: aggregate,
    sessionTranscriptActiveBytesAtLeast: atLeast,
  } = await import(join(c.dist, "session-accessor-K0XuW6ln.js"));
  assert.equal(typeof tail, "function");
  assert.equal(typeof aggregate, "function");
  assert.equal(typeof atLeast, "function");
  const before = original.aggregate(target);
  assert.deepEqual(aggregate(target), before);
  const { sizeBytes: total, eventCount } = before;
  assert(eventCount >= n);
  assert(total >= fixture.bytes - 8);
  for (const threshold of [1, 2097152, total - 1, total, total + 1]) {
    assert.equal(atLeast(target, threshold), total >= threshold);
  }
  emit({ phase: "exact", equal: true, cases: 5, events: eventCount, bytes: total });
  const cache = {};
  let counts;
  const { fakes } = memoryFakes({
    fakes: {
      resolveEffectiveAgentRuntime: () => "vlab-worker",
      resolveFreshSessionTotalTokens: (e) =>
        e?.totalTokensFresh === true && e?.totalTokensVersion === 1 ? e.totalTokens : undefined,
      shouldLogVerbose: () => false,
      sessionTranscriptActiveBytesAtLeast(_, threshold) {
        const start = performance.now();
        const ok = atLeast(target, threshold);
        counts.statsMs = +(performance.now() - start).toFixed(2);
        counts.threshold = threshold;
        counts.reached = ok;
        return ok;
      },
      readSessionTranscriptActiveStats() {
        const start = performance.now();
        const value = original.aggregate(target);
        counts.statsMs = +(performance.now() - start).toFixed(2);
        counts.stats = value.eventCount;
        counts.bytes = value.sizeBytes;
        return value;
      },
      readRecentSessionTranscriptActiveEvents(_, limit) {
        assert.equal(limit, 512);
        const start = performance.now();
        const value = (counts.arm === "A" ? original.tail : tail)(target, limit);
        counts.tailMs = +(performance.now() - start).toFixed(2);
        counts.tail = value.length;
        return value;
      },
    },
  });
  for (const arm of ["A", "B"]) cache[arm] = loadMemoryModule(fakes, source[arm]);
  const cycle = { compactionCount: 4, memoryFlush: { kind: "succeeded", compactionCount: 4 } };
  for (const [mode, session] of [
    ["marked", cycle],
    ["unmarked", { compactionCount: 4 }],
    ["stale", { ...cycle, totalTokensFresh: false }],
  ]) {
    let reference;
    for (const [i, arm] of Array.from(
      "AB" + (process.env.ORDER === "BAAB" ? "BAABABBA" : "ABBABAAB"),
    ).entries()) {
      const hooks = [];
      const params = baseParams({
        sessionEntry: entry({
          totalTokensVersion: 1,
          totalTokens: 372000,
          totalTokensFresh: true,
          contextTokens: 1000000,
          ...session,
        }),
        memoryFlushDeferred: true,
        deferPreReplyFlushNeedsByteCount: false,
        deferPreReplyFlush: async ({
          sessionEntry,
          tokenCount,
          flushThreshold,
          tokenTriggered,
        }) => {
          hooks.push({ sessionEntry, tokenCount, flushThreshold, tokenTriggered });
          return true;
        },
      });
      params.followupRun.run.senderIsOwner = true;
      const resident = i > 1 && process.env.COLD_HINT === "1" ? evictSyntheticPages(c) : undefined;
      counts = { arm, tail: 0, stats: 0, tailMs: 0, statsMs: 0 };
      const t = performance.now(),
        result = await cache[arm].runMemoryFlushIfNeeded(params);
      const elapsed = +(performance.now() - t).toFixed(2);
      reference ??= { result, hooks };
      assert.deepEqual({ result, hooks }, reference);
      assert.equal(counts.tail, arm === "B" && mode === "marked" ? 0 : 512);
      if (mode === "marked") {
        assert.equal(counts.stats, 0);
        assert.equal(counts.threshold, undefined);
      } else if (arm === "A") {
        assert.equal(counts.stats, eventCount);
        assert.equal(counts.bytes, total);
      } else {
        assert.equal(counts.stats, 0);
        assert.equal(counts.threshold, 2097152);
        assert.equal(counts.reached, true);
      }
      assert.equal(result.outcome, mode === "unmarked" ? "deferred" : "skipped");
      emit({
        phase: "memory",
        i,
        mode,
        arm,
        outcome: result.outcome,
        equal: true,
        elapsed,
        counts,
        resident,
      });
    }
  }
}
