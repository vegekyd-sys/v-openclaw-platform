import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// These are synthetic session entries, never a snapshot of chat history.
// The caller first completes a normal warmup turn in a blank private Gateway.
export function fixturePath(c) {
  const id = process.env.VLAB_CANDIDATE_ID;
  assert(id && /^[a-zA-Z0-9_-]+$/.test(id));
  const root = "/srv/vlab-production-mirror/labs/candidate-tests/runs/" + id;
  assert.equal(c.platformMode, "mock");
  assert.equal(c.stateDir, join(root, "data/state"));
  assert.equal(c.dist, join(root, "runtime/openclaw/dist"));
  assert.equal(process.env.ISC_FEISHU_MODE, "mock");
  const p = join(c.stateDir, "agents/makaron/agent/openclaw-agent.sqlite");
  assert.equal(realpathSync(p), p);
  assert.equal(statSync(p).nlink, 1);
  return p;
}

export async function seed(c) {
  const p = fixturePath(c);
  const { y: writeSessionEntry } = await import(
    join(c.dist, "session-accessor.sqlite-entry-store-VfW3gyuj.js")
  );
  const { y: writeTransaction } = await import(join(c.dist, "openclaw-agent-db-CUTe8BX6.js"));
  return writeTransaction(
    (scope) => {
      assert.equal(scope.path, p);
      const { db } = scope;
      const count = db.prepare("SELECT count(*) AS n FROM session_nodes").get().n;
      assert(count > 0 && count < 16, "expected a clean synthetic Gateway");

      const now = Date.now(),
        old = now - 35 * 86400000;
      const text = "x".repeat(32768);
      for (let i = 0; i < 3795; i++) {
        const archived = i < 3475;
        const updatedAt = old + i;
        const sessionId = randomUUID();
        const entry = {
          sessionId,
          createdAt: updatedAt - 500,
          updatedAt,
          chatType: "group",
          ...(archived ? { archivedAt: now - 3600000 } : {}),
          skillsSnapshot: { prompt: text, skills: [], version: 1 },
        };
        writeSessionEntry(scope, "agent:makaron:bench:group:load-" + i, entry);
      }
      const { n, archived, bytes } = db
        .prepare(
          "SELECT count(*) AS n,count(archived_at) AS archived,sum(octet_length(entry_json)) AS bytes FROM session_nodes WHERE session_key LIKE 'agent:makaron:bench:group:load-%'",
        )
        .get();
      assert.equal(n, 3795);
      assert.equal(archived, 3475);
      assert(bytes > n * 32000);
      return { n, archived, bytes };
    },
    { agentId: "makaron", path: p, env: c.env },
  );
}

// Only evict the sterile fixture's own file cache. Keep Gateway, model
// connection and coordinator timers intact and never drop global caches.
export function cool(c) {
  const p = fixturePath(c);
  const db = new DatabaseSync(p);
  try {
    const n = db
      .prepare(
        "SELECT count(*) AS n FROM session_nodes WHERE session_key LIKE 'agent:makaron:bench:group:load-%'",
      )
      .get().n;
    assert.equal(n, 3795);
    const check = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    assert.equal(check.busy, 0);
    assert.equal(check.log, check.checkpointed);
  } finally {
    db.close();
  }
  const res = spawnSync("python3", [
    "-c",
    'import os,sys; f=open(sys.argv[1],"rb"); assert os.stat(f.fileno()).st_nlink==1 and "/candidate-tests/runs/" in f.name; os.posix_fadvise(f.fileno(),0,0,os.POSIX_FADV_DONTNEED)',
    p,
  ]);
  assert.equal(res.status, 0);
}
