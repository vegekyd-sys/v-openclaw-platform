import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
export const stateDir = process.env.OPENCLAW_STATE_DIR;
export const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
export const dist = runtime + "/openclaw/dist";
export const plugin =
  runtime +
  "/npm/projects/openclaw-codex-8902d781d4__openclaw-generation__g-b42d646e5561ece2/node_modules/@openclaw/codex";
export const cd = plugin + "/dist";
const base = path.dirname(runtime);
assert.match(base, /\/candidate-tests\/runs\/candidate-[a-f0-9-]+$/);
for (const file of [
  stateDir,
  process.env.OPENCLAW_CONFIG_PATH,
  process.env.HOME,
  process.env.TMPDIR,
  dist,
  cd,
]) {
  assert.equal(fs.realpathSync(file), file);
  assert(file.startsWith(base + "/"));
}
assert.equal(fs.realpathSync(plugin + "/node_modules/openclaw"), runtime + "/openclaw");
assert(
  !Object.keys(process.env).some((k) =>
    /DB91|GATEWAY_TOKEN|VLAB_SHARED|NODE_OPTIONS|FEISHU|TELEGRAM/.test(k),
  ),
);
assert.equal((await import(dist + "/plugin-sdk/state-paths.js")).resolveStateDir(), stateDir);
export const {
  openNodeSqliteDatabase,
  openOpenClawAgentDatabase,
  withOpenClawAgentDatabaseReadOnly,
} = await import(dist + "/plugin-sdk/sqlite-runtime.js");
export const { createPluginStateSyncKeyedStore } = await import(
  dist + "/plugin-sdk/plugin-state-store-runtime.js"
);
export const { createWorkboardSqliteStores, resolveWorkboardSqlitePath } = await import(
  dist + "/sqlite-store-CW8LBlYR.js"
);
export const { retainCodexState } = await import(cd + "/state-retention.js");
export const { r: bindingStoreKey } = await import(cd + "/session-binding-BHuTCRZQ.js");
export const binding = "app-server-thread-bindings",
  managed = "app-server-managed-threads",
  processes = "app-server-processes";
export function stores() {
  const keyed = (namespace, maxEntries, reservePluginEntries) =>
    createPluginStateSyncKeyedStore("codex", {
      namespace,
      maxEntries,
      overflowPolicy: "reject-new",
      reservePluginEntries,
    });
  const bindings = keyed(binding, 50000, 16),
    markers = keyed(managed, 20000, 512),
    servers = keyed(processes, 512);
  return {
    bindings,
    markers,
    servers,
    options: {
      stateDir,
      bindings: () => bindings,
      markers: () => markers,
      roots: () => new Map(),
      stopped: () => false,
    },
  };
}
export function createBoard() {
  const dbPath = resolveWorkboardSqlitePath();
  assert.equal(dbPath, stateDir + "/plugins/workboard/workboard.sqlite");
  createWorkboardSqliteStores({ dbPath }).close();
  return openNodeSqliteDatabase(dbPath);
}
export function addCard(board, id, key, run, when, agentId = "main") {
  board
    .prepare(`INSERT INTO workboard_cards (id,board_id,title,status,priority,position,agent_id,session_key,run_id,execution_status,execution_mode,execution_session_key,execution_run_id,created_at,completed_at,updated_at,execution_updated_at)
 VALUES (?,'nightshift_daily','synthetic','done','normal',1,?,?,?,'review','autonomous',?,?,?,?,?,?)`)
    .run(id, agentId, key, run, key, run, when, when, when, when);
  board
    .prepare(
      `INSERT INTO workboard_card_attempts (id,card_id,ordinal,status,started_at,ended_at,session_key,run_id) VALUES (?,?,0,'succeeded',?,?,?,?)`,
    )
    .run("attempt-" + id, id, when, when, key, run);
}
