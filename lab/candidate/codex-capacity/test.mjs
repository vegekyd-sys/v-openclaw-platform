import fs from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  stateDir,
  cd,
  dist,
  openNodeSqliteDatabase,
  openOpenClawAgentDatabase,
  withOpenClawAgentDatabaseReadOnly,
  createBoard,
  addCard,
  stores,
  binding,
  managed,
  processes,
  bindingStoreKey,
  retainCodexState,
} from "./layout.mjs";
const sha = (...items) => createHash("sha256").update(items.join("\0")).digest("hex");
const now = Date.now(),
  old = now - 9 * 86400000;
const { bindings, markers, servers, options } = stores();
servers.register("p0", {});
const state = openNodeSqliteDatabase(stateDir + "/state/openclaw.sqlite");
const agent = openOpenClawAgentDatabase({ agentId: "main" }).db;
const board = createBoard();
const seed = state.prepare("INSERT INTO plugin_state_entries VALUES ('codex',?,?,?,?,NULL)");
function add(id, change = {}) {
  const sk = "agent:main:subagent:workboard-nightshift_daily-" + id,
    run = "workboard:" + id + ":" + old,
    sid = "session-" + id;
  const key = bindingStoreKey({ kind: "session", agentId: "main", sessionKey: sk, sessionId: sid });
  const value = {
    version: 1,
    state: "active",
    binding: {
      threadId: "tid-" + id,
      cwd: process.cwd(),
      model: "deepseek-flash",
      modelProvider: "deepseek",
      rolloutPath: process.cwd() + "/test",
      historyCoveredThrough: new Date(old).toISOString(),
      clientId: "offline",
      authProfileId: "test",
      appServerRuntimeFingerprint: "test",
      dynamicToolsContainDeferred: false,
      dynamicToolsFingerprint: "test",
      nativeHookRelayGeneration: "test",
      pluginAppPolicyContext: { fingerprint: "test", apps: {}, pluginAppIds: {} },
      pluginAppsFingerprint: "test",
      pluginAppsInputFingerprint: "test",
      webSearchThreadConfigFingerprint: "test",
    },
    sessionId: sid,
    ...change,
  };
  seed.run(binding, key, JSON.stringify(value), old);
  addCard(board, id, sk, run, old);
  const entry = {
    sessionId: sid,
    status: "done",
    updatedAt: old,
    lastRunId: run,
    activeWriterRunId: run,
  };
  agent
    .prepare(
      "INSERT INTO session_nodes(session_key,current_session_id,entry_json,updated_at,status) VALUES (?,?,?,?,'done')",
    )
    .run(sk, sid, JSON.stringify(entry), old);
  agent.prepare("UPDATE session_nodes SET entry_valid=1 WHERE session_key=?").run(sk);
  agent
    .prepare(
      "INSERT INTO session_windows(session_id,session_key,created_at,updated_at,status) VALUES (?,?,?,?,'done')",
    )
    .run(sid, sk, old, old);
  for (const [i, role] of ["user", "assistant"].entries()) {
    agent
      .prepare("INSERT INTO transcript_events VALUES (?,?,?,?)")
      .run(
        sid,
        i + 1,
        JSON.stringify({
          id: String(i + 1),
          type: "message",
          message: { role, content: "fixture" },
        }),
        old,
      );
    agent
      .prepare("INSERT INTO session_transcript_active_events VALUES (?,?,?,?,1)")
      .run(sid, i, i + 1, i);
  }
  agent
    .prepare("INSERT INTO session_transcript_index_state VALUES (?,2,'2',0,2,2,?)")
    .run(sid, old);
  return { key, run, sk, sid, value };
}
const cursor = { card: 0, markerTime: 0, markerKey: "" };
const tick = () => retainCodexState(options, cursor, now);
const logs = [];
const count = () =>
  state.prepare("SELECT count(*) n FROM plugin_state_entries WHERE plugin_id='codex'").get().n;
const root = process.cwd() + "/codex-home/sessions";
fs.mkdirSync(root, { recursive: true });
const sourceHomeId = sha("openclaw:codex-session-catalog-home:v1", process.cwd() + "/codex-home");
options.roots = () => new Map([[sourceHomeId, root]]);
function mark(id, originator = "openclaw", threadId = id) {
  const key = "sha256:" + sha("openclaw:codex-managed-thread:v1", sourceHomeId, id);
  const rolloutPath = root + "/" + id + ".jsonl";
  fs.writeFileSync(
    rolloutPath,
    JSON.stringify({ type: "session_meta", payload: { id: threadId, originator } }) + "\n",
  );
  seed.run(
    managed,
    key,
    JSON.stringify({ version: 1, kind: "managed-thread", sourceHomeId, threadId: id, rolloutPath }),
    old - 1,
  );
  return key;
}
const good = mark("ok"),
  foreign = mark("foreign", "desktop"),
  wrong = mark("wrong", "openclaw", "other");
const protect = [
  add("fence", { state: "cleared", retired: true, binding: undefined }),
  add("leased", { lease: { token: "tok", expiresAt: now + 1000 } }),
  add("generation", { sessionId: "other" }),
  add("unknown", { version: 2 }),
  add("restricted", {
    binding: { threadId: "reserved", cwd: "/", nativeToolPolicyRestricted: true },
  }),
  add("young"),
  add("retry"),
  add("task"),
  add("blocked"),
  add("mismatch"),
  add("index"),
  add("invalidtime", { binding: { threadId: "invalid", cwd: "/", historyCoveredThrough: old } }),
];
board.prepare("UPDATE workboard_cards SET completed_at=? WHERE id='young'").run(now);
board.exec(
  "UPDATE workboard_cards SET status='blocked' WHERE id='blocked';UPDATE workboard_cards SET session_key='agent:main:main' WHERE id='mismatch'",
);
agent
  .prepare("UPDATE session_transcript_index_state SET needs_rebuild=1 WHERE session_id=?")
  .run(protect[10].sid);
state
  .prepare("INSERT INTO subagent_runs VALUES ('retry',?,NULL,'parent',?,'{}')")
  .run(protect[6].sk, now);
state
  .prepare(
    "INSERT INTO task_runs(task_id,runtime,owner_key,scope_kind,child_session_key,task,status,delivery_status,notify_policy,created_at,ended_at,cleanup_after) VALUES ('task','subagent','owner','session',?,'synthetic','succeeded','not_applicable','silent',?,?,?)",
  )
  .run(protect[7].sk, old, now - 3 * 86400000, now + 4 * 86400000);
const eligible = Array.from({ length: 48 }, (_, i) => add("ok" + i));
const fill = (ns, n) =>
  state
    .prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<?)
 INSERT INTO plugin_state_entries SELECT 'codex',?,'keep-'||i,'{}',?,NULL FROM seq`)
    .run(n, ns, old);
fill(binding, 29997 - protect.length - eligible.length);
fill(managed, 19997);
fill(processes, 2);
assert.equal(count(), 50000);
assert.throws(() => servers.register("next", {}), /limit/);
assert.throws(() => bindings.update("next", () => eligible[0].value), /reserved/);
console.log("confirmed initial rejection, 29997 + 20000 + 3");
for (let i = 0; i < 70 && count() !== 49951; i++) {
  const result = await tick();
  logs.push(result);
  assert.equal(result.errors, 0, JSON.stringify(result));
}
console.log("reconciliation", count(), logs.length, logs.at(0));
assert.equal(count(), 49951);
assert(!markers.lookup(good));
assert(markers.lookup(wrong));
assert(markers.lookup(foreign));
assert.throws(() => markers.register("new", markers.lookup(wrong)), /reserved/);
servers.register("next", {});
bindings.update("next", () => eligible[0].value);
for (let i = 0; i < 12; i++) {
  const wave = Array.from({ length: 16 }, (_, j) => add("wave" + i + "_" + j));
  for (let j = 0; j < 32 && count() !== 49953; j++) await tick();
  assert.equal(count(), 49953);
  assert(wave.every((c) => !bindings.lookup(c.key)));
}
for (const c of protect)
  assert.deepEqual(bindings.lookup(c.key), JSON.parse(JSON.stringify(c.value)));
assert.equal(
  agent.prepare("SELECT count(*) n FROM transcript_events").get().n,
  (48 + 12 * 16 + protect.length) * 2,
);
console.log("12 waves +192/-192. protected", protect.length, "rows", count());
state.exec("DELETE FROM task_runs WHERE task_id='task'");
cursor.card = 0;
for (let i = 0; i < 8 && bindings.lookup(protect[7].key); i++) await tick();
assert(!bindings.lookup(protect[7].key));
// Replay only the aggregate cohort sizes, never production keys or transcripts.
const retainTask = state.prepare(
  "INSERT INTO task_runs(task_id,runtime,owner_key,scope_kind,child_session_key,task,status,delivery_status,notify_policy,created_at,ended_at,cleanup_after) VALUES (?,'subagent','owner','session',?,'synthetic','succeeded','not_applicable','silent',?,?,?)",
);
assert.equal(
  state
    .prepare(
      "DELETE FROM plugin_state_entries WHERE plugin_id='codex' AND namespace=? AND entry_key GLOB 'keep-[1-9][0-9]'",
    )
    .run(binding).changes,
  90,
);
const groups = [];
const start = board.prepare("SELECT max(rowid) n FROM workboard_cards").get().n;
for (const days of [0, 3, 8, 16, 21]) {
  const rows = [];
  for (let i = 0; i < 16; i++) {
    const id = "cohort" + days + "_" + i;
    const row = add(id);
    const stamp = now - days * 86400000;
    rows.push(row);
    state
      .prepare(
        "UPDATE plugin_state_entries SET created_at=? WHERE entry_key=? AND plugin_id='codex' AND namespace=?",
      )
      .run(stamp, row.key, binding);
    if (days < 7) retainTask.run(id, row.sk, stamp, stamp, stamp + 7 * 86400000);
    if (!days)
      state
        .prepare("INSERT INTO subagent_runs VALUES (?,?,NULL,'parent',?,'{}')")
        .run(id, row.sk, now);
    if (days === 21 && i === 15)
      board.prepare("UPDATE workboard_cards SET status='blocked' WHERE id=?").run(id);
  }
  groups.push(rows);
}
cursor.card = start;
const sizes = () => groups.map((rows) => rows.filter((x) => bindings.lookup(x.key)).length);
for (let i = 0; i < 40 && sizes().reduce((x, y) => x + y) > 33; i++) await tick();
assert.deepEqual(sizes(), [16, 16, 0, 0, 1]);
console.log("synthetic cohorts 0d,3d,8d,16d,21d remaining out of 16", sizes(), "released 47/80");
const lock = add("lock");
cursor.card = board.prepare("SELECT max(rowid) n FROM workboard_cards").get().n - 1;
state.exec("BEGIN IMMEDIATE");
try {
  const t = Date.now();
  const r = await tick();
  assert.equal(r.errors, 1);
  assert(Date.now() - t < 1000);
} finally {
  state.exec("ROLLBACK");
}
assert(bindings.lookup(lock.key));
const dir = stateDir + "/agents/busy/agent";
fs.mkdirSync(dir, { recursive: true });
const busy = openNodeSqliteDatabase(dir + "/openclaw-agent.sqlite");
busy.exec("CREATE TABLE locked(x); BEGIN EXCLUSIVE");
try {
  const t = Date.now();
  assert.throws(
    () => withOpenClawAgentDatabaseReadOnly(() => false, { agentId: "busy" }, { noWait: true }),
    /locked|busy/i,
  );
  assert(Date.now() - t < 1000);
  console.log("agent busy lock defer ms", Date.now() - t);
} finally {
  busy.exec("ROLLBACK");
  busy.close();
}
const unchanged = bindings.lookup(lock.key);
cursor.card--;
options.bindings = () => ({
  deleteIf(key, pred, opts) {
    bindings.update(key, (current) => ({ ...current, sessionId: "newer" }));
    return bindings.deleteIf(key, pred, opts);
  },
});
await tick();
assert.equal(bindings.lookup(lock.key).sessionId, "newer");
assert(unchanged.sessionId !== bindings.lookup(lock.key).sessionId);
console.log(
  "generation race protected, zero-wait, terminal task veto and subsequent retirement verified",
);
board.close();
state.close();
