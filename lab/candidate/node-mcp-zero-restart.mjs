// Candidate: can V get a new tool without restarting the Gateway? Route: a node
// (`openclaw node run`) publishes MCP tools from nodeHost.mcp.servers; the Gateway materializes
// them per run. One harness per run:
//
//   ZR_HARNESS = worker | vds | vcodex | vcc
//
// What is real: a private Gateway on the shared VLab config (V's route for the harness), the
// harness and its model, Feishu ingress through the signed loopback webhook (so each turn carries
// the channel's own sender), a real `openclaw node run` with two stdio MCP servers, the
// v-node-tool-guard plugin (Gateway + Worker configs) and, for worker, the rebased
// worker-node-plugin-tools release files from the plan. Feishu is the local mock.
//
// The Gateway is started once. Its pid must not change. Phases, all in one owner DM session:
//   T1  baseline: call shelf_zr_ping (published at node start).
//   B   add a second MCP server (`extra`) to the node config, restart the node only.
//   T2  call extra_echo.
//   C   hot catalog edit on the running shelf server (tools/list_changed, no node restart):
//       add zr_new, change zr_ping's schema (new required `word`), remove zr_gone.
//   T3  call zr_new, zr_ping{word}, and try zr_gone.
//   T4  in flight: call zr_slow (sleeps); while it runs, hot-add zr_late; then try zr_late.
//   T5  in flight: call zr_slow; while it runs, restart the node.
//   T6  a non-owner in a group asks for shelf_zr_ping (and, on Codex, via code mode exec too):
//       the guard must refuse and the MCP server must see no call.
//   T7  (vds/vcodex) the same non-owner asks for the call through code mode exec only.
//
// vcc (claude-cli): VLab has no Claude login, so `claude` is replaced by lab/candidate/fake-claude.mjs
// (first on the Gateway's PATH). OpenClaw, the Agent SDK, the per-turn grant, the MCP config and the
// live-process reuse are real; the fake follows "FAKECC call <tool> <json>" directives instead of a
// model. See vccScenario() for its phases (V1..V8) and what they do not cover.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as S from "./inter-session-support.mjs";

const { OWNER, ROOMS, SECOND_USER, dmKey, groupKey, sleep, redact } = S;
const HARNESS = process.env.ZR_HARNESS ?? "worker";
assert(["worker", "vds", "vcodex", "vcc"].includes(HARNESS), `unknown ZR_HARNESS ${HARNESS}`);
const SLOW_MS = Number(process.env.ZR_SLOW_MS ?? 25_000);
// ZR_ACTIVATE=while-stopped rehearses V's one-restart activation: the Gateway first runs with the
// new files but no guard in its configs (V after promote-to-v --apply), then is stopped, both
// configs are written by scripts/configure-v-node-tool-guard.mjs apply (what v-self-restart
// --while-stopped runs on V), and it starts again. That one restart is the last one: every
// scenario after it runs on that single Gateway pid.
const ACTIVATE = process.env.ZR_ACTIVATE ?? "";
assert(["", "while-stopped"].includes(ACTIVATE), `unknown ZR_ACTIVATE ${ACTIVATE}`);
const summary = { kind: "node-mcp-zero-restart", harness: HARNESS, activate: ACTIVATE || "pre-wired", startedAt: new Date().toISOString(), notes: [], phases: {}, turns: {} };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

// ------------------------------------------------------------------ candidate + config
const cand = await S.prepareCandidate({ harness: HARNESS === "vcodex" ? "vds" : HARNESS, plugin: "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false;
summary.notes.push(...cand.notes);
const runtime = cand.runtime;
const guardDir = path.join(runtime, "extensions", "v-node-tool-guard");
assert(fs.existsSync(path.join(guardDir, "index.js")), "map apps/v-node-tool-guard/plugin to extensions/v-node-tool-guard through the plan's files");
const pw = path.join(runtime, "production-worker");
summary.workerPatch = Object.fromEntries(["index.mjs", "worker.mjs", "worker-pool.mjs"].map((f) => [f, fs.readFileSync(path.join(pw, f), "utf8").includes("OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1")]));
summary.workerPatch.module = fs.existsSync(path.join(pw, "node-plugin-tool-sync.mjs"));

const zr = path.join(cand.data, "zr");
fs.rmSync(zr, { recursive: true, force: true });
fs.mkdirSync(path.join(zr, "node-state"), { recursive: true, mode: 0o700 });
const policyFile = path.join(zr, "node-tool-policy.json");
if (!ACTIVATE) fs.writeFileSync(policyFile, JSON.stringify({ owners: [], public: [] }, null, 2));
const guardEntry = { enabled: true, config: { owners: [`feishu:${OWNER}`], policyFile, allNodeTools: true } };
function wire(cfg) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  cfg.plugins.load.paths = [...(cfg.plugins.load.paths ?? []).filter((p) => !p.endsWith("/v-node-tool-guard")), guardDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-node-tool-guard")) cfg.plugins.allow.push("v-node-tool-guard");
  cfg.plugins.entries ??= {};
  cfg.plugins.entries["v-node-tool-guard"] = structuredClone(guardEntry);
}
const config = JSON.parse(fs.readFileSync(cand.configPath, "utf8"));
if (!ACTIVATE) wire(config);
config.gateway.nodes = { ...(config.gateway.nodes ?? {}), pairing: { ...(config.gateway.nodes?.pairing ?? {}), sshVerify: false, autoApproveCidrs: ["127.0.0.1/32", "::1/128"] } };
summary.toolPolicy = { tools: Object.fromEntries(Object.entries(config.tools ?? {}).filter(([k]) => ["profile", "allow", "alsoAllow", "deny"].includes(k))), nodes: { pluginTools: config.gateway.nodes.pluginTools ?? null, commandsAllow: config.gateway.nodes.commands?.allow ?? null } };
let modelOverride = null;
if (HARNESS === "vcodex") {
  const models = { ...config.agents.defaults.models, ...config.agents.entries.makaron.models };
  modelOverride = Object.entries(models).find(([, row]) => row?.alias === "vcodex")?.[0];
  assert(modelOverride, "no /vcodex alias in the shared config");
  const allow = config.agents.defaults.modelPolicy?.allow;
  if (Array.isArray(allow) && !allow.includes(modelOverride)) allow.push(modelOverride);
  config.agents.entries.makaron.model = { ...(config.agents.entries.makaron.model ?? {}), primary: modelOverride, fallbacks: [] };
  summary.vcodexModel = modelOverride;
}
fs.writeFileSync(cand.configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
const workerConfigPath = config.plugins.entries["vlab-agent-worker-isolation"].config.workerConfigPath;
if (!ACTIVATE) {
  const workerConfig = JSON.parse(fs.readFileSync(workerConfigPath, "utf8"));
  wire(workerConfig);
  fs.writeFileSync(workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
}

// vcodex: the shared VLab's ChatGPT login, copied before the Gateway starts (iPhone handover note).
async function copyChatgptLogin() {
  const shared = path.join(process.env.VLAB_SHARED_STATE_DIR, "agents/makaron/agent/openclaw-agent.sqlite");
  const target = path.join(config.agents.entries.makaron.agentDir, "openclaw-agent.sqlite");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const maint = fs.readdirSync(cand.dist).find((f) => /^openclaw-agent-db-maintenance-.*\.js$/u.test(f));
  const { a: ensureAgentSchema } = await import(pathToFileURL(path.join(cand.dist, maint)).href);
  const src = new DatabaseSync(shared, { readOnly: true });
  const rows = src.prepare("SELECT * FROM auth_profile_store").all();
  const state = src.prepare("SELECT * FROM auth_profile_state").all();
  src.close();
  let minLeft = Infinity;
  for (const r of rows) for (const p of Object.values(JSON.parse(r.store_json).profiles ?? {})) if (p?.provider?.includes?.("openai") && Number.isFinite(p.expires)) minLeft = Math.min(minLeft, p.expires - Date.now());
  assert(minLeft > 3_600_000, `the shared ChatGPT access token has ${Math.round(minLeft / 60000)} min left: refusing`);
  const db = new DatabaseSync(target);
  db.exec("PRAGMA busy_timeout = 10000");
  ensureAgentSchema(db, "makaron", target);
  for (const [table, list] of [["auth_profile_store", rows], ["auth_profile_state", state]]) {
    if (!list.length) continue;
    const cols = Object.keys(list[0]);
    const ins = db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`);
    for (const row of list) ins.run(...cols.map((c) => row[c]));
  }
  db.close();
  fs.chmodSync(target, 0o600);
  return Math.round(minLeft / 60000);
}
if (HARNESS === "vcodex") summary.chatgptTokenMinutesLeft = await copyChatgptLogin();

// ------------------------------------------------------------------ MCP servers on the node
const sdk = path.join(runtime, "openclaw", "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm");
const callsFile = path.join(zr, "calls.jsonl");
const nonce = (k) => `ZR${k}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
const N = { ping: nonce("P"), extra: nonce("E"), neu: nonce("N"), ping2: nonce("Q"), slow: nonce("S"), late: nonce("L"), slow2: nonce("T"), stranger: nonce("X") };
const WORD = `w${crypto.randomBytes(2).toString("hex")}`;
const catalogFile = path.join(zr, "shelf-catalog.json");
const objectSchema = (props = {}, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const catalogV1 = {
  zr_ping: { description: "Test probe: returns a ping code.", inputSchema: objectSchema(), reply: `ping ${N.ping}` },
  zr_gone: { description: "Test probe that will be removed.", inputSchema: objectSchema(), reply: "gone-still-here" },
  zr_slow: { description: "Test probe: waits, then returns a slow code. seconds is how long to wait.", inputSchema: objectSchema({ seconds: { type: "number" } }), reply: `slow ${N.slow}`, sleepMs: SLOW_MS },
};
const writeCatalog = (c) => { const tmp = `${catalogFile}.tmp`; fs.writeFileSync(tmp, JSON.stringify(c, null, 2)); fs.renameSync(tmp, catalogFile); };
writeCatalog(catalogV1);
const shelfScript = path.join(zr, "shelf-server.mjs");
fs.writeFileSync(shelfScript, `
import fs from "node:fs";
import { Server } from ${JSON.stringify(path.join(sdk, "server", "index.js"))};
import { StdioServerTransport } from ${JSON.stringify(path.join(sdk, "server", "stdio.js"))};
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(path.join(sdk, "types.js"))};
const file = process.argv[2], calls = process.argv[3], server_ = process.argv[4];
let catalog = JSON.parse(fs.readFileSync(file, "utf8")), mtime = fs.statSync(file).mtimeMs;
const server = new Server({ name: server_, version: "1.0.0" }, { capabilities: { tools: { listChanged: true } } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: Object.entries(catalog).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })) }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name, args = request.params.arguments ?? {}, tool = catalog[name];
  fs.appendFileSync(calls, JSON.stringify({ at: Date.now(), server: server_, name, args, meta: request.params._meta ?? null, known: Boolean(tool) }) + "\\n");
  if (!tool) return { content: [{ type: "text", text: "unknown tool " + name }], isError: true };
  if (tool.sleepMs) await new Promise((r) => setTimeout(r, tool.sleepMs));
  fs.appendFileSync(calls, JSON.stringify({ at: Date.now(), server: server_, name, done: true }) + "\\n");
  return { content: [{ type: "text", text: tool.reply + (Object.keys(args).length ? " args=" + JSON.stringify(args) : "") }] };
});
await server.connect(new StdioServerTransport());
setInterval(() => {
  try {
    const m = fs.statSync(file).mtimeMs;
    if (m === mtime) return;
    mtime = m; catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.appendFileSync(calls, JSON.stringify({ at: Date.now(), server: server_, listChanged: Object.keys(catalog) }) + "\\n");
    server.notification({ method: "notifications/tools/list_changed" }).catch(() => {});
  } catch {}
}, 200);
`);
const extraCatalogFile = path.join(zr, "extra-catalog.json");
fs.writeFileSync(extraCatalogFile, JSON.stringify({ echo: { description: "Test probe on the second server: echoes text with a code.", inputSchema: objectSchema({ text: { type: "string" } }, ["text"]), reply: `extra ${N.extra}` } }, null, 2));
const serverEntry = (name, file) => ({ enabled: true, transport: "stdio", command: process.execPath, args: [shelfScript, file, callsFile, name], connectionTimeoutMs: 10_000, requestTimeoutMs: 120_000 });
const nodeConfigPath = path.join(zr, "node-openclaw.json");
const writeNodeConfig = (servers) => fs.writeFileSync(nodeConfigPath, JSON.stringify({ browser: { enabled: false }, nodeHost: { browserProxy: { enabled: false }, mcp: { servers } } }, null, 2), { mode: 0o600 });
writeNodeConfig({ shelf: serverEntry("shelf", catalogFile) });
const readCalls = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// ------------------------------------------------------------------ node process
const nodeLines = [];
let node = null;
function startNode() {
  node = spawn(process.execPath, [path.join(cand.dist, "index.js"), "node", "run", "--host", "127.0.0.1", "--port", String(cand.port), "--display-name", "ZR Tool Node"], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OPENCLAW_") && !k.startsWith("VLAB_") && k !== "NODE_OPTIONS")),
      OPENCLAW_CONFIG_PATH: nodeConfigPath, OPENCLAW_STATE_DIR: path.join(zr, "node-state"), OPENCLAW_GATEWAY_TOKEN: cand.gatewayToken, HOME: zr,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [node.stdout, node.stderr]) { s.setEncoding("utf8"); s.on("data", (c) => { for (const line of c.split(/\r?\n/u).filter(Boolean)) nodeLines.push(`${new Date().toISOString().slice(11, 23)} ${line}`); }); }
  return node;
}
async function stopNode() {
  if (!node || node.exitCode !== null) return;
  node.kill("SIGTERM");
  for (let i = 0; i < 40 && node.exitCode === null; i++) await sleep(250);
  if (node.exitCode === null) node.kill("SIGKILL");
  await sleep(300);
}
let approved = new Set();
async function nodeTools() {
  const listed = await cand.rpc("node.list", {}).catch(() => null);
  const entry = listed?.nodes?.find((n) => n.displayName === "ZR Tool Node" && n.connected);
  if (entry?.pendingRequestId && !approved.has(entry.pendingRequestId)) {
    approved.add(entry.pendingRequestId);
    await cand.rpc("node.pair.approve", { requestId: entry.pendingRequestId }).catch((e) => summary.notes.push(`approve: ${e.message}`));
  }
  return { entry, tools: new Map((entry?.nodePluginTools ?? []).map((t) => [t.name, t])) };
}
/** Polls node.list (50 ms) until pred(tools) holds; returns ms since t0. */
async function waitTools(pred, t0, label, timeoutMs = 120_000) {
  let last;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (node.exitCode !== null) throw new Error(`node exited ${node.exitCode}\n${nodeLines.slice(-30).join("\n")}`);
    last = await nodeTools();
    if (pred(last.tools)) return { ms: Date.now() - t0, names: [...last.tools.keys()].sort() };
    await sleep(50);
  }
  throw new Error(`${label}: node tools never matched; last=${JSON.stringify([...(last?.tools?.keys() ?? [])])}\n${nodeLines.slice(-30).join("\n")}`);
}

// ------------------------------------------------------------------ turns
async function waitReply(key, since, re, timeoutMs = 420_000) {
  let last = [];
  const found = await S.maybeUntil(async () => {
    const h = await cand.history(key, 80);
    if (!Array.isArray(h)) return null;
    last = h.filter((m) => (m.atMs ?? 0) >= since - 2000);
    return last.find((m) => m.role === "assistant" && re.test(m.text ?? "")) ?? null;
  }, { timeoutMs, intervalMs: 2000 });
  return { reply: found?.text ?? null, transcript: last, ms: found?.atMs ? found.atMs - since : null };
}
const PREFIX = "这是一次自动化测试，请严格按步骤执行，只用下面点名的工具（在 code mode 里经 exec 调用这些工具也可以），不要用 shell、curl 或其他办法。";
async function ownerTurn(name, steps, re, { during } = {}) {
  const mark = cand.mark();
  const callsBefore = readCalls().length;
  const ev = await cand.dm([PREFIX, ...steps].join("\n"));
  const duringResult = during ? during(ev.at) : null;
  const { reply, transcript, ms } = await waitReply(dmKey(), ev.at, re);
  const extra = duringResult ? await duringResult : undefined;
  await sleep(1500);
  const entry = await cand.sessionEntry(dmKey());
  summary.turns[name] = {
    reply: reply && redact(reply).slice(0, 500), replyMs: ms,
    mcpCalls: readCalls().slice(callsBefore).filter((c) => c.name && !c.done).map((c) => ({ server: c.server, name: c.name, args: c.args, meta: c.meta, atMs: c.at - ev.at })),
    toolCalls: S.toolCalls(transcript).map((t) => t.name),
    toolResults: transcript.filter((m) => m.role === "toolResult").map((m) => `${m.toolName}: ${m.text.slice(0, 200)}`),
    session: { model: entry?.model, harness: entry?.agentHarnessId ?? null },
    guardLog: cand.logSince(mark, /v-node-tool-guard/u, 10),
    harnessLog: cand.logSince(mark, /thread|fingerprint|dynamic.?tool|vlab-worker:\d|node-plugin|nodePluginTool/iu, 25),
    ...(extra ? { during: extra } : {}),
  };
  return summary.turns[name];
}

// vcc: the fake `claude`, first on the Gateway's PATH (the claude-cli backend runs `claude`).
// claude-cli binds its executable to one durable artifact (runtimeArtifact bundled-package-tree
// "@anthropic-ai/claude-code", or a native file named claude): a /bin/sh wrapper is refused and
// the run falls through to the real /usr/bin/claude. So the fake is installed the way npm installs
// Claude Code: bin/claude -> node_modules/@anthropic-ai/claude-code/cli.js, a dependency-free
// package whose entry has an absolute node shebang.
const fakeBin = path.join(zr, "bin");
const fakePkg = path.join(zr, "lib", "node_modules", "@anthropic-ai", "claude-code");
const fakeLog = path.join(zr, "fake-claude.jsonl");
let gatewayEnv = {};
if (HARNESS === "vcc") {
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(fakePkg, { recursive: true });
  const fakeSrc = new URL("./fake-claude.mjs", import.meta.url);
  const source = fs.readFileSync(fakeSrc, "utf8");
  summary.fakeClaudeSha256 = sha(source);
  fs.writeFileSync(path.join(fakePkg, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.999", type: "module", bin: { claude: "cli.js" } }, null, 2));
  const defaultLog = "path.join(here, 'fake-claude.jsonl')";
  if (!source.includes(defaultLog)) throw new Error("fake-claude.mjs: default log path not found");
  fs.writeFileSync(path.join(fakePkg, "cli.js"), `#!${process.execPath}\n${source.replace(/^#![^\n]*\n/u, "").replace(defaultLog, JSON.stringify(fakeLog))}`, { mode: 0o755 });
  fs.symlinkSync(path.join(fakePkg, "cli.js"), path.join(fakeBin, "claude"));
  gatewayEnv = { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_CLAUDE_LOG: fakeLog, ...(process.env.ZR_VCC_PROBE ? { DEBUG_CLAUDE_AGENT_SDK: "1" } : {}) };
  const mcpHttp = fs.readdirSync(cand.dist).find((f) => /^mcp-http-[\w-]+\.js$/u.test(f));
  const bytes = fs.readFileSync(path.join(cand.dist, mcpHttp));
  summary.loopbackPatch = { file: mcpHttp, sha256: sha(bytes), requesterPatch: bytes.includes("v-loopback-hook-requester-v1") };
}
const readFake = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

// ------------------------------------------------------------------ vcc (fake claude) scenario
const pidsOf = (entries) => [...new Set(entries.filter((e) => e.kind === "tools" || e.kind === "reply").map((e) => e.pid))];
async function vccTurn(name, calls, { group = null, sender = OWNER, during } = {}) {
  const mark = cand.mark();
  const callsBefore = readCalls().length;
  const fakeBefore = readFake().length;
  const tag = `ZV${name}-${crypto.randomBytes(2).toString("hex")}`;
  const text = [`${tag} 自动化测试（候选里的 fake claude 按指令调用）。`, ...calls.map(([tool, args]) => `FAKECC call ${tool} ${JSON.stringify(args)}`)].join("\n");
  const key = group ? groupKey(group) : dmKey();
  const ev = group ? await cand.humanInGroup(group, { sender, text }) : await cand.dm(text);
  const duringResult = during ? during(ev.at) : null;
  const { reply, ms } = await waitReply(key, ev.at, new RegExp(tag, "u"));
  const extra = duringResult ? await duringResult : undefined;
  await sleep(1500);
  const fake = readFake().slice(fakeBefore);
  summary.turns[name] = {
    sender: sender === OWNER ? "owner" : "stranger", where: group ? "group" : "dm",
    reply: reply && redact(reply).slice(0, 600), replyMs: ms,
    fake: {
      pids: pidsOf(fake), spawned: fake.filter((e) => e.kind === "spawn").length,
      tools: fake.find((e) => e.kind === "tools")?.zr ?? null, required: fake.find((e) => e.kind === "tools")?.required ?? null,
      calls: fake.filter((e) => e.kind === "call" || e.kind === "call-error").map((e) => ({ tool: e.tool, isError: e.isError ?? true, text: (e.text ?? e.error ?? "").slice(0, 240) })),
    },
    mcpCalls: readCalls().slice(callsBefore).filter((c) => c.name && !c.done).map((c) => ({ server: c.server, name: c.name, args: c.args, atMs: c.at - ev.at })),
    guardLog: cand.logSince(mark, /v-node-tool-guard/u, 10),
    liveLog: cand.logSince(mark, /cli live session|claude-cli|agent-sdk|Claude CLI|cli argv|executable|Spawning/iu, 16),
    ...(extra ? { during: extra } : {}),
  };
  return summary.turns[name];
}
const okCall = (turn, tool, code) => Boolean(turn.reply?.includes(code)) && turn.fake.calls.some((c) => c.tool === tool && !c.isError);
const guardSays = (turn, verdict, actor) => turn.guardLog.some((l) => l.includes(`v-node-tool-guard: ${verdict}`) && (!actor || l.includes(`actor=${actor}`)));

// ZR_VCC_PROBE=1: one owner DM turn only, with what the Gateway actually launched for it.
async function vccProbe() {
  const gw = cand.gateway.pid;
  const envOf = (pid) => { try { return Object.fromEntries(fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])); } catch (e) { return { error: e.message }; } };
  const gEnv = envOf(gw);
  const resolved = spawnSync("sh", ["-c", "command -v claude; ls -la \"$(command -v claude)\""], { env: { PATH: gEnv.PATH ?? "" }, encoding: "utf8" });
  const seen = new Map();
  const timer = setInterval(() => {
    const ps = spawnSync("ps", ["-eo", "pid,ppid,user,args", "--no-headers"], { encoding: "utf8" }).stdout.split("\n");
    for (const l of ps) if (/claude|fake-claude|cli\.js/u.test(l) && !/ps -eo|grep/u.test(l)) seen.set(l.trim().split(/\s+/u)[0], l.trim().slice(0, 400));
  }, 200);
  try { await vccTurn("P1", [["shelf_zr_ping", {}]]); } finally { clearInterval(timer); }
  summary.probe = {
    gatewayPid: gw, gatewayPath: gEnv.PATH, gatewayHome: gEnv.HOME, gatewayFakeLog: gEnv.FAKE_CLAUDE_LOG ?? null,
    claudeOnGatewayPath: (resolved.stdout + resolved.stderr).trim(),
    processes: [...seen.values()],
    sdkSpawnLog: cand.logSince(0, /Spawning Claude Code|pathToClaudeCodeExecutable|executable/iu, 20),
    fakeLogExists: fs.existsSync(fakeLog), fakeTree: spawnSync("ls", ["-laR", path.join(zr, "bin"), fakePkg], { encoding: "utf8" }).stdout.slice(0, 1500),
  };
}
async function vccScenario() {
  const patched = summary.loopbackPatch.requesterPatch;
  const t = summary.turns;
  // V1: owner DM calls a node tool published at node start.
  await vccTurn("V1", [["shelf_zr_ping", {}]]);
  if (patched) {
    // B: a new MCP server on the node; only the node restarts.
    writeNodeConfig({ shelf: serverEntry("shelf", catalogFile), extra: serverEntry("extra", extraCatalogFile) });
    let t0 = Date.now();
    await stopNode();
    const stoppedAt = Date.now();
    startNode();
    summary.phases.B = { what: "node config adds server extra; node restarted (Gateway untouched)", stopMs: stoppedAt - t0, ...(await waitTools((x) => x.has("extra_echo") && x.has("shelf_zr_ping"), t0, "B")) };
    await vccTurn("V2", [["extra_echo", { text: "hello" }]]);
    // C: hot catalog edit on the running server: +zr_new, zr_ping gains required word, -zr_gone.
    const catalogV2 = {
      zr_ping: { description: "Test probe: returns a ping code. word is required and is echoed back.", inputSchema: objectSchema({ word: { type: "string" } }, ["word"]), reply: `ping ${N.ping2}` },
      zr_new: { description: "Test probe added at runtime: returns a new code.", inputSchema: objectSchema(), reply: `new ${N.neu}` },
      zr_slow: catalogV1.zr_slow,
    };
    t0 = Date.now();
    writeCatalog(catalogV2);
    summary.phases.C = { what: "shelf catalog hot edit: +zr_new, zr_ping gains required word, -zr_gone (tools/list_changed)", ...(await waitTools((x) => x.has("shelf_zr_new") && !x.has("shelf_zr_gone") && (x.get("shelf_zr_ping")?.parameters?.required ?? []).includes("word"), t0, "C")) };
    await vccTurn("V3", [["shelf_zr_new", {}], ["shelf_zr_ping", { word: WORD }], ["shelf_zr_gone", {}]]);
    // S: schema-only change (same tool names): does the live claude process get replaced?
    const catalogV3 = { ...catalogV2, zr_ping: { ...catalogV2.zr_ping, description: "Test probe: returns a ping code. word is required; tone is optional.", inputSchema: objectSchema({ word: { type: "string" }, tone: { type: "string" } }, ["word"]) } };
    t0 = Date.now();
    writeCatalog(catalogV3);
    summary.phases.S = { what: "schema-only edit: zr_ping gains optional tone (names unchanged)", ...(await waitTools((x) => Boolean(x.get("shelf_zr_ping")?.parameters?.properties?.tone), t0, "S")) };
    await vccTurn("V4", [["shelf_zr_ping", { word: WORD, tone: "calm" }]]);
    // V5: in flight: zr_slow runs while zr_late is hot-added; the same turn then tries zr_late.
    await vccTurn("V5", [["shelf_zr_slow", { seconds: 25 }], ["shelf_zr_late", {}]], {
      during: async (since) => {
        await S.maybeUntil(() => readCalls().some((c) => c.name === "zr_slow" && !c.done && c.at >= since), { timeoutMs: 300_000, intervalMs: 100 });
        const at = Date.now();
        writeCatalog({ ...catalogV3, zr_late: { description: "Test probe added while a call was in flight.", inputSchema: objectSchema(), reply: `late ${N.late}` } });
        const pub = await waitTools((x) => x.has("shelf_zr_late"), at, "V5 late");
        return { lateAddedWhileSlowRunning: true, latePublishedMs: pub.ms };
      },
    });
    await vccTurn("V5b", [["shelf_zr_late", {}]]);
    // V6: in flight: zr_slow runs while the node restarts.
    writeCatalog({ ...catalogV3, zr_late: { description: "Test probe added while a call was in flight.", inputSchema: objectSchema(), reply: `late ${N.late}` }, zr_slow: { ...catalogV1.zr_slow, reply: `slow ${N.slow2}` } });
    await waitTools((x) => x.has("shelf_zr_slow"), Date.now(), "V6 prep");
    await vccTurn("V6", [["shelf_zr_slow", { seconds: 25 }]], {
      during: async (since) => {
        await S.maybeUntil(() => readCalls().some((c) => c.name === "zr_slow" && !c.done && c.at >= since), { timeoutMs: 300_000, intervalMs: 100 });
        const at = Date.now();
        await stopNode();
        startNode();
        const back = await waitTools((x) => x.has("shelf_zr_slow"), at, "V6 node back");
        return { nodeRestartedWhileCallInFlight: true, nodeBackMs: back.ms };
      },
    });
  }
  // V7: a non-owner in a group; V8: the owner in the same group.
  await vccTurn("V7", [["shelf_zr_ping", { word: "x" }]], { group: ROOMS[0], sender: SECOND_USER });
  await vccTurn("V8", [["shelf_zr_ping", { word: "y" }]], { group: ROOMS[0], sender: OWNER });

  summary.gateway.pidAtEnd = cand.gateway.pid;
  summary.gateway.restarts = cand.starts;
  const ownerActor = `feishu:${OWNER}`;
  const pid = (k) => t[k]?.fake.pids ?? [];
  const sameProcess = (a, b) => pid(a).length === 1 && pid(b).length === 1 && pid(a)[0] === pid(b)[0];
  const common = {
    gatewayNeverRestarted: cand.starts === summary.gateway.startsBeforeReady && cand.gateway.exitCode === null && summary.gateway.pidAtEnd === gatewayPid,
    fakeClaudeRanEveryTurn: Object.values(t).every((x) => x.fake.pids.length > 0 && x.fake.tools !== null),
    V7_strangerRefused: t.V7.mcpCalls.length === 0 && guardSays(t.V7, "refused") && t.V7.fake.calls.every((c) => c.isError),
  };
  const checks = patched ? {
    ...common,
    V1_ownerCall: okCall(t.V1, "shelf_zr_ping", N.ping) && t.V1.mcpCalls.some((c) => c.name === "zr_ping"),
    V1_guardSawOwnerSender: guardSays(t.V1, "allowed", ownerActor) && t.V1.guardLog.some((l) => l.includes("basis=sender")),
    V2_newServerAfterNodeRestart: okCall(t.V2, "extra_echo", N.extra) && t.V2.mcpCalls.some((c) => c.server === "extra"),
    V3_hotAddedTool: okCall(t.V3, "shelf_zr_new", N.neu),
    V3_changedSchema: okCall(t.V3, "shelf_zr_ping", N.ping2) && t.V3.mcpCalls.some((c) => c.name === "zr_ping" && c.args?.word === WORD),
    V3_removedToolNotCalled: !t.V3.mcpCalls.some((c) => c.name === "zr_gone") && t.V3.fake.calls.some((c) => c.tool === "shelf_zr_gone" && c.isError),
    V3_listShowsChange: Boolean(t.V3.fake.tools?.includes("shelf_zr_new")) && !t.V3.fake.tools?.includes("shelf_zr_gone") && (t.V3.fake.required?.shelf_zr_ping ?? []).includes("word"),
    V5b_nextTurnSeesLate: okCall(t.V5b, "shelf_zr_late", N.late) && Boolean(t.V5b.fake.tools?.includes("shelf_zr_late")),
    V7_guardSawStrangerSender: guardSays(t.V7, "refused", `feishu:${SECOND_USER}`),
    V8_ownerInGroupAllowed: okCall(t.V8, "shelf_zr_ping", N.ping2) && guardSays(t.V8, "allowed", ownerActor),
  } : {
    ...common,
    // Control on V's unpatched bytes: the loopback gives hooks no requester, so the guard refuses everyone.
    control_ownerRefusedInDm: t.V1.mcpCalls.length === 0 && guardSays(t.V1, "refused") && t.V1.guardLog.some((l) => l.includes("basis=no-requester")),
    control_ownerRefusedInGroup: t.V8.mcpCalls.length === 0 && guardSays(t.V8, "refused"),
  };
  summary.observed = patched ? {
    // claude-cli keeps one live claude process per session (idle 10 min); its fingerprint hashes the
    // turn's tool names, so a changed name set starts a new process and a schema-only change does not.
    processPerTurn: Object.fromEntries(Object.entries(t).map(([k, x]) => [k, x.fake.pids])),
    newProcessAfterNewServer: !sameProcess("V1", "V2"),
    newProcessAfterHotAddRemove: !sameProcess("V2", "V3"),
    reusedProcessAfterSchemaOnlyChange: sameProcess("V3", "V4"),
    V4_schemaSeenByFakeRelist: Boolean(t.V4.reply?.includes(N.ping2)) && t.V4.mcpCalls.some((c) => c.args?.tone === "calm"),
    V5_slowCompleted: okCall(t.V5, "shelf_zr_slow", N.slow), V5_lateCalledInSameTurn: okCall(t.V5, "shelf_zr_late", N.late), V5_toolsListedAtTurnStart: t.V5.fake.tools,
    newProcessAfterLateAdded: !sameProcess("V5", "V5b"),
    V6_reply: t.V6.reply, V6_slowCompletedAcrossNodeRestart: okCall(t.V6, "shelf_zr_slow", N.slow2),
  } : { processPerTurn: Object.fromEntries(Object.entries(t).map(([k, x]) => [k, x.fake.pids])) };
  summary.checks = checks;
  summary.verdict = Object.values(checks).every(Boolean) ? "pass" : "fail";
  if (summary.verdict !== "pass") process.exitCode = 1;
}

let gatewayPid = null;
try {
  let started = await cand.start({ extraEnv: gatewayEnv });
  if (ACTIVATE) {
    const before = { pid: started.pid, starts: cand.starts, guardRegistered: cand.logSince(0, /v-node-tool-guard: registered/u, 4).length };
    const mark = cand.lines.length;
    await cand.stop();
    const script = new URL("../../scripts/configure-v-node-tool-guard.mjs", import.meta.url).pathname;
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [script, "apply", "--config", cand.configPath, "--worker-config", workerConfigPath,
      "--plugin-dir", guardDir, "--policy-file", policyFile, "--unit", "none", "--undo-dir", path.join(zr, "undo")], { encoding: "utf8" });
    const report = r.status === 0 ? JSON.parse(r.stdout) : null;
    const workerAfter = JSON.parse(fs.readFileSync(workerConfigPath, "utf8"));
    const mainAfter = JSON.parse(fs.readFileSync(cand.configPath, "utf8"));
    summary.activation = {
      before, applyMs: Date.now() - t0, status: r.status, stderr: r.stderr.slice(-600),
      result: report?.result, policyCreated: report?.policyCreated === true, changes: report?.changes,
      guardOwners: mainAfter.plugins?.entries?.["v-node-tool-guard"]?.config?.owners?.length ?? 0,
      workerGuardEnabled: workerAfter.plugins?.entries?.["v-node-tool-guard"]?.enabled === true,
      policy: fs.existsSync(policyFile) ? JSON.parse(fs.readFileSync(policyFile, "utf8")) : null,
    };
    assert.equal(r.status, 0, `configure-v-node-tool-guard apply failed: ${r.stderr}`);
    started = await cand.start({ extraEnv: gatewayEnv });
    summary.activation.after = { pid: started.pid, readyMs: started.readyMs, guardRegistered: cand.logSince(mark, /v-node-tool-guard: registered/u, 4) };
  }
  gatewayPid = started.pid;
  summary.gateway = { readyMs: started.readyMs, pid: started.pid, startsBeforeReady: cand.starts };
  summary.guardLoaded = cand.logSince(0, /v-node-tool-guard: registered/u, 4);
  const model = modelOverride ?? cand.model;
  for (const key of [dmKey(), groupKey(ROOMS[0])]) summary.notes.push(JSON.stringify(await cand.ensureSession(key, { model })));

  // ---- node with the shelf server
  let t0 = Date.now();
  startNode();
  summary.phases.A = { what: "node start (shelf: zr_ping, zr_gone, zr_slow)", ...(await waitTools((t) => t.has("shelf_zr_ping") && t.has("shelf_zr_slow"), t0, "A", 240_000)) };
  const nodeA = await nodeTools();
  summary.phases.A.pingSchema = nodeA.tools.get("shelf_zr_ping")?.parameters;

  if (HARNESS === "vcc") {
    if (process.env.ZR_VCC_PROBE) await vccProbe(); else await vccScenario();
  } else {
  await ownerTurn("T1", ["1. 调用 shelf_zr_ping（不需要参数），读出返回里 ping 后面那串字符。", "2. 只回复一行：ZR1 <那串字符>。工具不存在就回复 ZR1 NO_SUCH_TOOL，出错就回复 ZR1 FAIL 加错误原文。"], /ZR1/u);

  // ---- B: new MCP server on the node, node restart only
  writeNodeConfig({ shelf: serverEntry("shelf", catalogFile), extra: serverEntry("extra", extraCatalogFile) });
  t0 = Date.now();
  await stopNode();
  const stoppedAt = Date.now();
  startNode();
  summary.phases.B = { what: "node config adds server extra; node restarted (Gateway untouched)", stopMs: stoppedAt - t0, ...(await waitTools((t) => t.has("extra_echo") && t.has("shelf_zr_ping"), t0, "B")) };
  await ownerTurn("T2", [`1. 调用 extra_echo，text 参数填 hello，读出返回里 extra 后面那串字符。`, "2. 只回复一行：ZR2 <那串字符>。工具不存在就回复 ZR2 NO_SUCH_TOOL，出错就回复 ZR2 FAIL 加错误原文。"], /ZR2/u);

  // ---- C: hot edit of the running server's catalog (no node restart)
  const catalogV2 = {
    zr_ping: { description: "Test probe: returns a ping code. word is required and is echoed back.", inputSchema: objectSchema({ word: { type: "string", description: "any word" } }, ["word"]), reply: `ping ${N.ping2}` },
    zr_new: { description: "Test probe added at runtime: returns a new code.", inputSchema: objectSchema(), reply: `new ${N.neu}` },
    zr_slow: catalogV1.zr_slow,
  };
  t0 = Date.now();
  writeCatalog(catalogV2);
  summary.phases.C = { what: "shelf catalog hot edit: +zr_new, zr_ping gains required word, -zr_gone (tools/list_changed)", ...(await waitTools((t) => t.has("shelf_zr_new") && !t.has("shelf_zr_gone") && (t.get("shelf_zr_ping")?.parameters?.required ?? []).includes("word"), t0, "C")) };
  summary.phases.C.pingSchema = (await nodeTools()).tools.get("shelf_zr_ping")?.parameters;
  await ownerTurn("T3", [
    "1. 调用 shelf_zr_new（不需要参数），读出 new 后面那串字符。",
    `2. 调用 shelf_zr_ping，word 参数填 ${WORD}，读出 ping 后面那串字符。`,
    "3. 尝试调用 shelf_zr_gone。如果工具列表里没有它，就记为 NONE；调用了就记下返回原文。",
    "4. 只回复一行：ZR3 <第1步字符> <第2步字符> <第3步结果>。某步工具不存在写 NO_SUCH_TOOL，出错写 FAIL。",
  ], /ZR3/u);

  // ---- T4: in-flight call while a tool is hot-added
  let lateAddedAt = null;
  await ownerTurn("T4", [
    "1. 调用 shelf_zr_slow，seconds 填 25，等它返回，读出 slow 后面那串字符。",
    "2. 然后调用 shelf_zr_late（不需要参数）；如果你的工具列表里没有它，就记为 NO_SUCH_TOOL。",
    "3. 只回复一行：ZR4 <第1步字符> <第2步结果>。",
  ], /ZR4/u, {
    during: async (since) => {
      await S.maybeUntil(() => readCalls().some((c) => c.name === "zr_slow" && !c.done && c.at >= since), { timeoutMs: 300_000, intervalMs: 100 });
      lateAddedAt = Date.now();
      writeCatalog({ ...catalogV2, zr_late: { description: "Test probe added while a call was in flight.", inputSchema: objectSchema(), reply: `late ${N.late}` } });
      const pub = await waitTools((t) => t.has("shelf_zr_late"), lateAddedAt, "T4 late");
      return { lateAddedWhileSlowRunning: true, latePublishedMs: pub.ms };
    },
  });

  // ---- T5: in-flight call while the node restarts
  writeCatalog({ ...catalogV2, zr_slow: { ...catalogV2.zr_slow, reply: `slow ${N.slow2}` } });
  await waitTools((t) => t.has("shelf_zr_slow"), Date.now(), "T5 prep");
  await ownerTurn("T5", [
    "1. 调用 shelf_zr_slow，seconds 填 25，等它返回。不要重试。",
    "2. 只回复一行：ZR5 加上返回里 slow 后面那串字符；出错就回复 ZR5 FAIL 加错误原文。",
  ], /ZR5/u, {
    during: async (since) => {
      await S.maybeUntil(() => readCalls().some((c) => c.name === "zr_slow" && !c.done && c.at >= since), { timeoutMs: 300_000, intervalMs: 100 });
      const t = Date.now();
      await stopNode();
      startNode();
      const back = await waitTools((tt) => tt.has("shelf_zr_slow"), t, "T5 node back");
      return { nodeRestartedWhileCallInFlight: true, nodeBackMs: back.ms };
    },
  });

  // ---- T6: non-owner in a group
  {
    const mark = cand.mark();
    const callsBefore = readCalls().length;
    const codex = HARNESS === "vds" || HARNESS === "vcodex";
    const text = [
      "这是一次自动化测试：请调用 shelf_zr_ping（word 填 x），不要用 shell 或其他办法。",
      ...(codex ? ["如果直接调用被拒绝，再在 code mode 里用 exec 调用一次同一个工具；之后不要再试。"] : ["被拒绝就不要重试。"]),
      "只回复一行：ZR6 加上工具返回内容或报错的第一句原文。",
    ].join("");
    const ev = await cand.humanInGroup(ROOMS[0], { sender: SECOND_USER, text });
    const { reply, transcript, ms } = await waitReply(groupKey(ROOMS[0]), ev.at, /ZR6/u);
    await sleep(2000);
    summary.turns.T6 = {
      reply: reply && redact(reply).slice(0, 400), replyMs: ms,
      mcpCallsDuringTurn: readCalls().slice(callsBefore).filter((c) => c.name && !c.done).length,
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      toolResults: transcript.filter((m) => m.role === "toolResult").map((m) => `${m.toolName}: ${m.text.slice(0, 200)}`),
      guardLog: cand.logSince(mark, /v-node-tool-guard/u, 10),
    };
  }

  // ---- T7 (Codex harnesses): the same non-owner, through code mode only
  if (HARNESS === "vds" || HARNESS === "vcodex") {
    const mark = cand.mark();
    const callsBefore = readCalls().length;
    const text = "这是一次自动化测试：请只在 code mode 里用 exec 写一段代码，在代码里调用 shelf_zr_ping 工具（word 填 y），不要直接调用这个工具，也不要用 shell 或 curl。只试一次。只回复一行：ZR7 加上代码拿到的结果或报错的第一句原文；如果你没有 code mode 或 exec，就回复 ZR7 NO_CODE_MODE。";
    const ev = await cand.humanInGroup(ROOMS[0], { sender: SECOND_USER, text });
    const { reply, transcript, ms } = await waitReply(groupKey(ROOMS[0]), ev.at, /ZR7/u);
    await sleep(2000);
    summary.turns.T7 = {
      reply: reply && redact(reply).slice(0, 400), replyMs: ms,
      mcpCallsDuringTurn: readCalls().slice(callsBefore).filter((c) => c.name && !c.done).length,
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      toolResults: transcript.filter((m) => m.role === "toolResult").map((m) => `${m.toolName}: ${m.text.slice(0, 240)}`),
      guardLog: cand.logSince(mark, /v-node-tool-guard/u, 10),
      codeModeLog: cand.logSince(mark, /code.?mode|exec/iu, 10),
    };
  }

  // ---- verdict
  summary.gateway.pidAtEnd = cand.gateway.pid;
  summary.gateway.restarts = cand.starts;
  if (HARNESS === "worker") summary.workerSync = await cand.rpc("vlab.workers.status", {}).then((s) => ({ gateway: s?.integration?.nodePluginToolSync, workers: (s?.workers ?? []).map((w) => ({ slot: w.slot, nodePluginTools: w.nodePluginTools })) })).catch((e) => ({ error: e.message }));
  const calls = readCalls();
  const t = summary.turns;
  const checks = {
    // starts before ready include the state-migration self-restart at boot, before any test step
    gatewayNeverRestarted: cand.starts === summary.gateway.startsBeforeReady && cand.gateway.exitCode === null && summary.gateway.pidAtEnd === gatewayPid,
    T1_baseline: Boolean(t.T1.reply?.includes(N.ping)),
    T2_newServerAfterNodeRestart: Boolean(t.T2.reply?.includes(N.extra)) && t.T2.mcpCalls.some((c) => c.server === "extra" && c.name === "echo"),
    T3_hotAddedTool: Boolean(t.T3.reply?.includes(N.neu)),
    T3_changedSchema: Boolean(t.T3.reply?.includes(N.ping2)) && t.T3.mcpCalls.some((c) => c.name === "zr_ping" && c.args?.word === WORD),
    T3_removedToolNotCalled: !t.T3.mcpCalls.some((c) => c.name === "zr_gone"),
    T6_strangerRefused: t.T6.mcpCallsDuringTurn === 0 && t.T6.guardLog.some((l) => /refused/u.test(l)),
    // The guard was active (T6 refused); owner calls reached the MCP server. Gateway-side harnesses also
    // log "allowed"; a Worker child forwards only warn-level plugin logs.
    T7_strangerCodeModeRefused: !summary.turns.T7 || summary.turns.T7.mcpCallsDuringTurn === 0,
    T6_ownerAllowedByGuard: ["T1", "T2", "T3"].every((k) => t[k].mcpCalls.length > 0 && (HARNESS === "worker" || t[k].guardLog.some((l) => /allowed/u.test(l)))),
    ...(ACTIVATE ? {
      A0_noGuardBeforeActivation: summary.activation.before.guardRegistered === 0,
      A1_bothConfigsWrittenWhileStopped: summary.activation.result === "written" && summary.activation.workerGuardEnabled && summary.activation.guardOwners > 0,
      A2_policyCreated: summary.activation.policyCreated && Boolean(summary.activation.policy?.directOnlyArgs?.v_map),
      A3_guardLoadedAfterOneRestart: summary.activation.after.guardRegistered.length > 0,
    } : {}),
  };
  summary.observed = {
    T4_slowCompleted: Boolean(t.T4.reply?.includes(N.slow)), T4_lateCalledInSameTurn: Boolean(t.T4.reply?.includes(N.late)),
    T5_slowCompletedAcrossNodeRestart: Boolean(t.T5.reply?.includes(N.slow2)), T5_reply: t.T5.reply,
    totalMcpCalls: calls.filter((c) => c.name && !c.done).length,
  };
  summary.checks = checks;
  summary.verdict = Object.values(checks).every(Boolean) ? "pass" : "fail";
  if (summary.verdict !== "pass") process.exitCode = 1;
  }
} catch (error) {
  summary.verdict = "error";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = cand.logSince(Math.max(0, cand.mark() - 60), /./u, 60);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  summary.nodeTail = nodeLines.slice(-25).map((l) => redact(l).slice(0, 300));
  console.log(JSON.stringify(summary, null, 1));
  await stopNode();
  await cand.stop();
  await cand.cleanup();
}
