import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import crypto from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  stateDir,
  runtime,
  dist,
  plugin,
  openNodeSqliteDatabase,
  openOpenClawAgentDatabase,
  createBoard,
  addCard,
  stores,
  binding,
  managed,
  bindingStoreKey,
} from "./layout.mjs";
const { GatewayClient } = await import(dist + "/plugin-sdk/gateway-runtime.js");
const token = crypto.randomBytes(24).toString("hex"),
  marker = crypto.randomBytes(6).toString("hex");
const srv = net.createServer();
await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
const port = srv.address().port;
await new Promise((resolve) => srv.close(resolve));
assert.notEqual(port, 24993);
const ref = "deepseek/vds-deepseek-flash";
const agentDir = stateDir + "/agents/main/agent",
  workspace = process.env.OPENCLAW_WORKSPACE_DIR;
fs.mkdirSync(agentDir + "/codex-home", { recursive: true });
fs.writeFileSync(
  agentDir + "/codex-home/config.toml",
  '[model_providers.deepseek]\nname = "DeepSeek"\nbase_url = "https://api.deepseek.com/v1"\nwire_api = "responses"\nenv_key = "DEEPSEEK_API_KEY"\n',
);
const cfg = {
  gateway: { mode: "local", bind: "loopback", port, auth: { mode: "token", token } },
  channels: {},
  cron: { enabled: false },
  browser: { enabled: false },
  agents: {
    defaults: {
      workspace,
      heartbeat: { every: "0m" },
      model: { primary: ref, fallbacks: [] },
      models: {
        [ref]: {
          alias: "vds",
          agentRuntime: { id: "codex" },
          params: { thinking: "high", codexAppServerRuntimeModel: "deepseek-flash" },
        },
      },
    },
    entries: { main: { agentDir, workspace } },
  },
  models: {
    providers: {
      deepseek: {
        baseUrl: "https://api.deepseek.com/v1",
        api: "openai-completions",
        apiKey: "${DEEPSEEK_API_KEY}",
        models: ["deepseek-flash", "vds-deepseek-flash"].map((id) => ({
          id,
          name: id,
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 1000000,
          maxTokens: 384000,
        })),
      },
    },
  },
  plugins: {
    allow: ["codex", "openai", "deepseek"],
    entries: {
      codex: {
        enabled: true,
        config: {
          appServer: {
            mode: "yolo",
            approvalPolicy: "never",
            serviceTier: "priority",
            sandbox: "danger-full-access",
          },
        },
      },
    },
  },
};
fs.writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg));
const { servers } = stores();
servers.register("synthetic", {});
assert(servers.deleteIf("synthetic", () => true));
const state = openNodeSqliteDatabase(stateDir + "/state/openclaw.sqlite");
const board = createBoard();
const now = Date.now();
const index = {
  version: 1,
  migrationVersion: 1,
  generatedAtMs: now,
  hostContractVersion: "2026.9.1",
  compatRegistryVersion: "4d345d546aaf59685f91f3737e1930cd1888fff8da623f20d39178fb64634b2f",
  policyHash: "candidate",
  plugins: [],
  diagnostics: [],
  installRecords: {
    codex: {
      source: "npm",
      spec: "@openclaw/codex@2026.9.1",
      installPath: plugin,
      version: "2026.9.1",
      resolvedName: "@openclaw/codex",
      resolvedVersion: "2026.9.1",
      resolvedSpec: "@openclaw/codex@2026.9.1",
      integrity:
        "sha512-O+HzImle5txYh93pa5CqeFQUA4XHqCpC4bFo7GKrb3WiyPppXtM0JZQ/sVC8E4aeGPGiy3Yx3rI8sl6ceSDH9g==",
    },
  },
};
const ds =
  runtime +
  "/npm/projects/openclaw-deepseek-provider-2481ed984b__openclaw-generation__g-fecb8fee00d5bc28/node_modules/@openclaw/deepseek-provider";
assert.equal(fs.realpathSync(ds), ds);
const { name, version } = JSON.parse(fs.readFileSync(ds + "/package.json"));
index.installRecords.deepseek = {
  source: "npm",
  spec: name + "@" + version,
  installPath: ds,
  version,
  resolvedName: name,
  resolvedVersion: version,
  resolvedSpec: name + "@" + version,
};
state
  .prepare("INSERT OR REPLACE INTO config_machine_state VALUES ('plugins.installedIndex',?,?)")
  .run(JSON.stringify({ revision: now, index }), now);
const tmp = fs.mkdtempSync("/tmp/quota-");
const env = {
  ...process.env,
  TMPDIR: tmp,
  OPENCLAW_GATEWAY_PORT: String(port),
  OPENCLAW_NO_RESPAWN: "1",
  OPENCLAW_DISABLE_BONJOUR: "1",
  npm_config_offline: "true",
};
let gateway, client;
const log = [];
async function start(retry = true) {
  const from = log.length;
  gateway = spawn(process.execPath, [dist + "/index.js", "gateway", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [gateway.stdout, gateway.stderr])
    stream.on("data", (b) => {
      log.push(b.toString());
      if (log.length > 400) log.shift();
    });
  const deadline = Date.now() + 65000;
  while (Date.now() < deadline) {
    if (gateway.exitCode !== null || gateway.signalCode) {
      if (retry && log.slice(from).join("").includes("migration inputs changed"))
        return start(false);
      throw Error("Gateway exited " + gateway.exitCode);
    }
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("hello timeout")), 4000);
        client = new GatewayClient({
          url: "ws://127.0.0.1:" + port,
          token,
          deviceIdentity: null,
          clientName: "cli",
          mode: "cli",
          scopes: ["operator.admin", "operator.read", "operator.write"],
          onHelloOk: () => {
            clearTimeout(timer);
            resolve();
          },
          onConnectError: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        client.start();
      });
      console.log("private Gateway ready", port);
      return;
    } catch {
      client.stop();
      await sleep(1000);
    }
  }
  throw Error("Gateway timeout");
}
async function stop() {
  client?.stop();
  if (gateway && gateway.exitCode === null && !gateway.signalCode) {
    const exited = new Promise((resolve) => gateway.once("exit", resolve));
    gateway.kill("SIGTERM");
    await exited;
  }
}
const id = "reopen",
  sessionKey = "agent:main:subagent:workboard-nightshift_daily-" + id;
const key = bindingStoreKey({ kind: "session", agentId: "main", sessionKey, sessionId: "unused" });
const get = () =>
  JSON.parse(
    state
      .prepare(
        "SELECT value_json FROM plugin_state_entries WHERE plugin_id='codex' AND namespace=? AND entry_key=?",
      )
      .get(binding, key)?.value_json ?? "null",
  );
const count = () =>
  state.prepare("SELECT count(*) n FROM plugin_state_entries WHERE plugin_id='codex'").get().n;
async function turn(message, expected) {
  const run = "workboard:" + id + ":" + Date.now();
  await client.request(
    "chat.send",
    { agentId: "main", sessionKey, message, deliver: false, idempotencyKey: run, timeoutMs: 80000 },
    { timeoutMs: 30000 },
  );
  for (let i = 0; i < 66; i++) {
    if (log.slice(-18).join("").includes("Embedded agent failed before reply"))
      throw Error("provider failed");
    await sleep(1000);
    const h = await client.request("chat.history", { agentId: "main", sessionKey, limit: 8 });
    const last = (h?.messages ?? []).filter((m) => m.role === "assistant").at(-1);
    const c = last?.content;
    const text = Array.isArray(c)
      ? c
          .filter((x) => x.type === "text")
          .map((x) => x.text)
          .join("")
      : String(c ?? "");
    if (text.includes(expected) && get()?.binding?.threadId) {
      const value = get();
      console.log(
        "live binding",
        value.state,
        value.binding.modelProvider,
        value.binding.model,
        Object.keys(value.binding).join(","),
      );
      assert.equal(value.binding.modelProvider, "deepseek");
      assert.equal(value.binding.model, "deepseek-flash");
      return { value, run };
    }
  }
  throw Error("no matching response/binding. rows=" + count());
}
try {
  console.log("isolated", stateDir, plugin);
  await start();
  const { value, run } = await turn(
    "No tools. Remember the code " + marker + ". Reply only SAVED.",
    "SAVED",
  );
  await stop();
  const old = Date.now() - 9 * 86400000,
    sid = value.sessionId;
  const agent = openOpenClawAgentDatabase({ agentId: "main" }).db;
  const entry = JSON.parse(
    agent.prepare("SELECT entry_json FROM session_nodes WHERE session_key=?").get(sessionKey)
      .entry_json,
  );
  assert.equal(entry.sessionId, sid);
  console.log(
    "session status",
    entry.status,
    entry.lastRunId === run,
    "index",
    agent
      .prepare(
        "SELECT needs_rebuild,active_message_count FROM session_transcript_index_state WHERE session_id=?",
      )
      .get(sid),
  );
  // Large board: current binding is well beyond the pre-Codex prefix.
  board.exec(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<69652)
 INSERT INTO workboard_cards(rowid,id,board_id,title,status,priority,position,created_at,updated_at)
 SELECT i,'pre-'||i,'nightshift_daily','synthetic','done','normal',1,1,1 FROM seq WHERE i<>52240`);
  addCard(board, id, sessionKey, run, old);
  board.prepare("UPDATE workboard_cards SET rowid=52240 WHERE id=?").run(id);
  Object.assign(entry, { status: "done", updatedAt: old, lastRunId: run, activeWriterRunId: run });
  agent
    .prepare(
      "UPDATE session_nodes SET status='done',entry_json=?,updated_at=?,last_activity_at=? WHERE session_key=?",
    )
    .run(JSON.stringify(entry), old, old, sessionKey);
  agent
    .prepare(
      "UPDATE session_windows SET status='done',updated_at=?,transcript_updated_at=? WHERE session_id=?",
    )
    .run(old, old, sid);
  state
    .prepare(
      "UPDATE plugin_state_entries SET created_at=? WHERE plugin_id='codex' AND namespace=? AND entry_key=?",
    )
    .run(old, binding, key);
  // Fill this private database only after the first Gateway has exited.
  // Keep the native VDS binding and rollout intact. Only verified metadata can free space.
  const home = agentDir + "/codex-home";
  const hash = (...v) => crypto.createHash("sha256").update(v.join("\0")).digest("hex");
  const sourceHomeId = hash("openclaw:codex-session-catalog-home:v1", home);
  const seed = state.prepare("INSERT INTO plugin_state_entries VALUES('codex',?,?,?,?,NULL)");
  fs.mkdirSync(home + "/sessions", { recursive: true });
  for (let i = 0; i < 32; i++) {
    const threadId = crypto.randomUUID();
    const rolloutPath = home + "/sessions/" + threadId + ".jsonl";
    fs.writeFileSync(
      rolloutPath,
      JSON.stringify({ type: "session_meta", payload: { id: threadId, originator: "openclaw" } }) +
        "\n",
    );
    seed.run(
      managed,
      "sha256:" + hash("openclaw:codex-managed-thread:v1", sourceHomeId, threadId),
      JSON.stringify({ version: 1, kind: "managed-thread", sourceHomeId, threadId, rolloutPath }),
      old - 123,
    );
  }
  const missing =
    20000 -
    state
      .prepare(
        "SELECT count(*) n FROM plugin_state_entries WHERE plugin_id='codex' AND namespace=?",
      )
      .get(managed).n;
  const fill = (ns, n, val) =>
    state
      .prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<?)
 INSERT INTO plugin_state_entries SELECT 'codex',?,'protected-'||i,?,?,NULL FROM seq`)
      .run(n, ns, JSON.stringify(val), now);
  fill(managed, missing, { version: 1, kind: "managed-thread", sourceHomeId, threadId: "missing" });
  fill(binding, 50000 - count(), {
    version: 1,
    state: "cleared",
    retired: true,
    sessionId: "guard",
  });
  assert.equal(count(), 50000);
  console.log("full before auto recovery", count());
  await start();
  for (let i = 0; i < 56 && (get() || count() > 49978); i++) await sleep(1000);
  console.log("after recovery", count());
  assert(count() <= 49978, "marker service failed");
  assert(!get(), "automatic retirement missing");
  console.log("automatic release of real binding verified");
  const next = await turn(
    "No tools. Reply with just the code I asked you to remember earlier.",
    marker,
  );
  assert.notEqual(next.value.binding.threadId, value.binding.threadId);
  assert.equal(next.value.sessionId, sid);
  console.log("fresh VDS thread, same session, exact private challenge recovered");
} catch (e) {
  console.error(
    (String(e.stack) + "\n" + log.join("").slice(-4500))
      .replaceAll(token, "[token]")
      .replaceAll(process.env.DEEPSEEK_API_KEY, "[key]")
      .replaceAll(marker, "[challenge]"),
  );
  process.exitCode = 1;
} finally {
  await stop();
  state.close();
  board.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
