// Wait for the real idle timer in one private candidate. No clock changes or fake completions.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import * as S from "../inter-session-support.mjs";
import { shortTurn } from "./checks.mjs";

export function idleCheck({ c, proxy, emit, record, count, lanes, rows, cycle }) {
  // With an ownership trial, send four messages before waiting for the real timer.
  // The pinned control exhibits three rejected writes, a bookkeeping marker, then
  // a skipped flush. Treat it only as a negative control, never as a successful write.
  const negativeControl = cycle?.owner === false;
  assert(!proxy.direct && c.fake && c.platformMode === "mock");
  assert.equal(process.env.TTFT_FIXTURE_MEMORY, "1");
  assert.equal(process.env.FLUSH_STATE, "unmarked");
  assert.equal(process.env.SCENARIO, "burst");
  assert(lanes === 1 && rows === 24000 && count === (cycle ? 6 : 3) && !process.env.NATIVE_ROWS);
  const id = process.env.VLAB_CANDIDATE_ID;
  assert.match(id, /^candidate-[a-f0-9-]{36}$/u);
  const root = join("/srv/vlab-production-mirror/labs/candidate-tests/runs", id, "data");
  const dbfile = join(c.stateDir, "agents/makaron/agent/openclaw-agent.sqlite");
  assert.equal(
    realpathSync(dbfile),
    join(root, "state/agents/makaron/agent/openclaw-agent.sqlite"),
  );
  const workspace = realpathSync(c.config.agents.entries.makaron.workspace);
  assert(workspace.startsWith(root + "/"));
  const code = "STONE" + randomBytes(5).toString("hex").toUpperCase();
  const memory = join(workspace, "memory");
  const stored = () => {
    if (!existsSync(memory)) return false;
    assert.equal(realpathSync(memory), memory);
    return readdirSync(memory).some((name) => {
      if (!/^\d{4}-\d{2}-\d{2}\.md$/u.test(name)) return false;
      const file = join(memory, name);
      assert.equal(realpathSync(file), file);
      return readFileSync(file, "utf8").includes(code);
    });
  };
  const state = () => {
    const db = new DatabaseSync(dbfile, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT current_session_id,entry_json FROM session_nodes WHERE session_key=?")
        .get(S.dmKey());
      const e = JSON.parse(row.entry_json);
      const cycle = e.compactionCount ?? 0;
      return {
        session: row.current_session_id,
        cycle,
        blank: !e.memoryFlush,
        marked: e.memoryFlush?.kind === "succeeded" && e.memoryFlush.compactionCount === cycle,
      };
    } finally {
      db.close();
    }
  };
  const tests = [
    shortTurn(0),
    {
      task: "durable-fact",
      text:
        "这是一项需要长期保留的用户偏好。以后凡是极地项目的交付文档，标题都固定使用唯一前缀 " +
        code +
        "，请在后续会话始终沿用。仅限这个隔离测试项目。当前这轮请勿调用任何工具或写文件，只回复数字 852。",
      want: "852",
    },
    ...Array.from({ length: count - 2 }, (_, i) => shortTurn(i + 2)),
  ];
  let last;
  async function inspect(i) {
    if (i < count - 2) return;
    const log = () => record(c.lines, "memory-flush-deferred.1");
    const expectedDeferrals = cycle ? (negativeControl ? 3 : 4) : 1;
    if (i === count - 1) {
      const now = state();
      const same = now.session === last.session && now.cycle === last.cycle;
      const followup = {
        same,
        marked: now.marked,
        stored: stored(),
        deferrals: log().filter((x) => x.phase === "deferred").length,
        runs: log().filter((x) => x.phase === "ran").length,
      };
      emit({ followup });
      assert(
        same &&
          now.marked &&
          followup.stored === !negativeControl &&
          followup.deferrals === expectedDeferrals &&
          followup.runs === 1,
      );
      return;
    }
    const before = state();
    const beforeStored = stored();
    const start = proxy.calls.length;
    const decisions = log().filter((x) => x.phase === "deferred");
    assert.equal(decisions.length, expectedDeferrals);
    const decision = decisions.at(-1);
    assert.equal(decision.idleMs, 120000);
    assert.equal(decision.trigger, "transcript_bytes");
    const t0 = c.lines.findLast((row) =>
      record([row], "memory-flush-deferred.1").some((x) => x.phase === "deferred"),
    ).at;
    emit({ timer: { waitMs: decision.idleMs, blank: before.blank, beforeStored } });
    assert((negativeControl ? before.marked : before.blank) && !beforeStored);
    await S.sleep(2500);
    const snap = c.fake.snapshots.length;
    await S.until(() => log().some((x) => ["ran", "skipped"].includes(x.phase)), {
      timeoutMs: 360000,
      intervalMs: 500,
      label: "real deferred flush",
    });
    await S.sleep(1400);
    const [completed] = log().filter((x) => ["ran", "skipped"].includes(x.phase));
    const calls = proxy.calls.slice(start);
    last = state();
    const triggerTime = c.lines.find((row) =>
      record([row], "memory-flush-deferred.1").some((x) => x.phase === "ran"),
    )?.at;
    const waitedMs = (negativeControl ? triggerTime : calls[0]?.at) - t0;
    const idle = {
      outcome: completed.outcome ?? completed.phase,
      sameDecision: completed.session === decision.session,
      marked: completed.marked === true,
      aborted: Boolean(completed.aborted),
      elapsedMs: completed.ms,
      waitedMs,
      same: last.session === before.session && last.cycle === before.cycle,
      persisted: last.marked,
      stored: stored(),
      visibleChanges: c.fake.snapshots.length - snap,
      calls: calls.length,
      served: calls.length > 0 && calls.every((t) => t.status === 200),
      toolsRequested: calls.filter((t) => t.toolAt).length,
    };
    emit({ idle, negativeControl });
    if (negativeControl) {
      assert(idle.outcome === "skipped" && idle.sameDecision && idle.same && idle.persisted);
      assert(
        !idle.aborted &&
          !idle.stored &&
          !idle.visibleChanges &&
          !idle.calls &&
          waitedMs >= decision.idleMs,
      );
      return;
    }
    assert(
      idle.outcome === "completed" &&
        idle.sameDecision &&
        idle.marked &&
        !idle.aborted &&
        idle.same &&
        idle.persisted,
    );
    assert(
      idle.stored &&
        idle.visibleChanges === 0 &&
        idle.served &&
        idle.toolsRequested > 0 &&
        waitedMs >= decision.idleMs,
    );
  }
  return { tests, inspect };
}
