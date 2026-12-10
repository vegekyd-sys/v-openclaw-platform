// Candidate: new, changed and removed plugin tools (and cards) on V without restarting the
// Gateway (docs/plugin-zero-restart-20261208.md). One harness per run:
//
//   PZR_HARNESS = worker | vds | vcodex | vcc      PZR_MAP = 1 also runs the map acceptance (v_map + v_map_card)
//
// vcc (claude-cli): VLab has no Claude login, so `claude` is lab/candidate/fake-claude.mjs, put first
// on the Gateway's PATH (OPENCLAW_PATH_BOOTSTRAPPED=1 stops the Gateway from putting /usr/bin ahead
// of it). The claude-cli backend, its loopback MCP server and the plugin tools on it are real; the
// fake follows "FAKECC call <tool> <json>" directives instead of a model. The map acceptance needs a
// model to read the find results, so vcc skips MAP.
//
// What is real: a private Gateway on the shared VLab config (V's route for the harness), the
// harness and its model, Feishu ingress through the signed loopback webhook (each turn carries the
// channel's own sender), a real `openclaw node run` whose one MCP server is the tool host
// (apps/v-tool-host, server "v"), the v-node-tool-guard and v-render plugins in both configs.
// Feishu's Open API is the local mock (cards, pictures, card taps).
//
// The Gateway and the node are each started once; their pids must not change. Phases:
//   A    tool host up with no modules.
//   ADD  vtool add zr (tool zr_ping) → T1: a turn calls v_zr_ping.
//   UPD  vtool add zr v2 (zr_ping gets a required `word`, new tool zr_new) → T2: calls both.
//   BAD  a release that fails its check is refused; one forced in by hand falls back to last-good;
//        a release that throws goes back to last-good after 3 calls (tools.invoke, no model).
//   CARD vtool add card-demo → T3: v_demo_card + v_card → card in the DM (picture, buttons) →
//        a simulated tap → 「我选 2. …」 arrives as the owner's message in the same session.
//   RNDR v-render itself gets a new rev (hot swap): the next v_card answers from it.
//   DEL  vtool remove zr → T4: v_zr_ping is gone (the model says so; the module sees no call).
//   MAP  (PZR_MAP=1) vtool add map → T5: v_map find → v_map_card pick → v_card → tap row 2 →
//        v_map_card place → v_card (navigation button).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as S from "./inter-session-support.mjs";

const { OWNER, dmKey, sleep, redact } = S;
const HARNESS = process.env.PZR_HARNESS ?? "worker";
assert(["worker", "vds", "vcodex", "vcc"].includes(HARNESS), `unknown PZR_HARNESS ${HARNESS}`);
const MAP = process.env.PZR_MAP === "1" && HARNESS !== "vcc";
const summary = { kind: "plugin-zero-restart", harness: HARNESS, map: MAP, startedAt: new Date().toISOString(), notes: [], phases: {}, turns: {} };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const KEY_FILE = "/srv/vlab-production-mirror/labs/instances/db91-parity/state/secrets/amap-web-key";

// ------------------------------------------------------------------ candidate + config
const cand = await S.prepareCandidate({ harness: HARNESS === "vcodex" ? "vds" : HARNESS, plugin: "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false;
summary.notes.push(...cand.notes);
const runtime = cand.runtime;
const guardDir = path.join(runtime, "extensions", "v-node-tool-guard");
const src = path.join(runtime, "pzr-src"); // the mapped sources (apps/v-tool-host, apps/v-render, apps/v-map)
for (const f of ["v-tool-host/server.mjs", "v-tool-host/vtool.mjs", "v-tool-host/lib/host.mjs", "v-tool-host/lib/spool.mjs", "v-render/build.mjs", "v-render/plugin/index.js", "v-render/impl/render-tool.mjs"]) assert(fs.existsSync(path.join(src, f)), `map apps/${f} to pzr-src/${f}`);
assert(fs.existsSync(path.join(guardDir, "index.js")), "map apps/v-node-tool-guard/plugin to extensions/v-node-tool-guard");
summary.files = Object.fromEntries(["v-tool-host/server.mjs", "v-tool-host/vtool.mjs", "v-tool-host/lib/host.mjs", "v-tool-host/lib/spool.mjs", "v-render/impl/render-tool.mjs", "v-render/impl/feishu.mjs"].map((f) => [f, sha(fs.readFileSync(path.join(src, f))).slice(0, 16)]));
if (HARNESS === "worker") {
  const pw = path.join(runtime, "production-worker");
  summary.workerPatch = ["index.mjs", "worker.mjs", "worker-pool.mjs"].every((f) => fs.readFileSync(path.join(pw, f), "utf8").includes("OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1"));
  assert(summary.workerPatch, "worker harness needs the worker-node-plugin-tools patch (PR #760)");
}

const zr = path.join(cand.data, "pzr");
fs.rmSync(zr, { recursive: true, force: true });
for (const d of ["node-state", "tool-root", "spool", "modules-src"]) fs.mkdirSync(path.join(zr, d), { recursive: true, mode: 0o700 });

// vcc: the fake `claude`, installed the way npm installs the real one (bin/claude -> the package's cli.js).
const fakeLog = path.join(zr, "fake-claude.jsonl");
let gatewayEnv = {};
if (HARNESS === "vcc") {
  const fakeBin = path.join(zr, "bin");
  const fakePkg = path.join(zr, "lib", "node_modules", "@anthropic-ai", "claude-code");
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(fakePkg, { recursive: true });
  const source = fs.readFileSync(new URL("./fake-claude.mjs", import.meta.url), "utf8");
  summary.fakeClaudeSha256 = sha(source);
  fs.writeFileSync(path.join(fakePkg, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: "2.1.999", type: "module", bin: { claude: "cli.js" } }, null, 2));
  const defaultLog = "path.join(here, 'fake-claude.jsonl')";
  assert(source.includes(defaultLog), "fake-claude.mjs: default log path not found");
  fs.writeFileSync(path.join(fakePkg, "cli.js"), `#!${process.execPath}\n${source.replace(/^#![^\n]*\n/u, "").replace(defaultLog, JSON.stringify(fakeLog))}`, { mode: 0o755 });
  fs.symlinkSync(path.join(fakePkg, "cli.js"), path.join(fakeBin, "claude"));
  gatewayEnv = { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_CLAUDE_LOG: fakeLog, OPENCLAW_PATH_BOOTSTRAPPED: "1" };
}
const readFake = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const toolRoot = path.join(zr, "tool-root");
const spool = path.join(zr, "spool");
const policyFile = path.join(zr, "node-tool-policy.json");
fs.writeFileSync(policyFile, JSON.stringify({ public: ["v_map", "v_map_card"], publicVisitors: ["v_map"], directOnlyArgs: { v_map: ["at", "details"] } }, null, 2));

// v-render: built from the mapped sources into extensions/ (shell + releases/<rev>/ + current).
const renderDir = path.join(runtime, "extensions", "v-render");
fs.rmSync(renderDir, { recursive: true, force: true });
const renderBuild = await import(pathToFileURL(path.join(src, "v-render", "build.mjs")).href);
summary.renderRev = renderBuild.build(renderDir).rev;
const entries = {
  "v-node-tool-guard": { dir: guardDir, entry: { enabled: true, config: { owners: [`feishu:${OWNER}`], policyFile, allNodeTools: true } } },
  "v-render": { dir: renderDir, entry: { enabled: true, config: { spoolDir: spool, policyFile } } },
};
function wire(cfg) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  cfg.plugins.entries ??= {};
  for (const [id, { dir, entry }] of Object.entries(entries)) {
    cfg.plugins.load.paths = [...(cfg.plugins.load.paths ?? []).filter((p) => !p.endsWith(`/${id}`)), dir];
    if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes(id)) cfg.plugins.allow.push(id);
    cfg.plugins.entries[id] = structuredClone(entry);
  }
}
const config = JSON.parse(fs.readFileSync(cand.configPath, "utf8"));
wire(config);
config.gateway.nodes = { ...(config.gateway.nodes ?? {}), pairing: { ...(config.gateway.nodes?.pairing ?? {}), sshVerify: false, autoApproveCidrs: ["127.0.0.1/32", "::1/128"] } };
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
const workerConfig = JSON.parse(fs.readFileSync(workerConfigPath, "utf8"));
wire(workerConfig);
fs.writeFileSync(workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });

async function copyChatgptLogin() {
  const shared = path.join(process.env.VLAB_SHARED_STATE_DIR, "agents/makaron/agent/openclaw-agent.sqlite");
  const target = path.join(config.agents.entries.makaron.agentDir, "openclaw-agent.sqlite");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const maint = fs.readdirSync(cand.dist).find((f) => /^openclaw-agent-db-maintenance-.*\.js$/u.test(f));
  const { a: ensureAgentSchema } = await import(pathToFileURL(path.join(cand.dist, maint)).href);
  const srcDb = new DatabaseSync(shared, { readOnly: true });
  const rows = srcDb.prepare("SELECT * FROM auth_profile_store").all();
  const state = srcDb.prepare("SELECT * FROM auth_profile_state").all();
  srcDb.close();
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

// ------------------------------------------------------------------ the relay for the map (loopback)
let relay = null;
const relayUrls = [];
if (MAP) {
  const { createRelayServer } = await import(pathToFileURL(path.join(src, "v-map", "impl", "relay.mjs")).href);
  relay = createRelayServer();
  const port = await S.freePort({ exclude: [cand.port, cand.webhook.port] });
  await new Promise((r) => relay.listen(port, "127.0.0.1", r));
  relayUrls.push(`http://127.0.0.1:${port}`);
}

// ------------------------------------------------------------------ the node: one MCP server, the tool host
const nodeConfigPath = path.join(zr, "node-openclaw.json");
const hostServer = {
  enabled: true, transport: "stdio", command: process.execPath, args: [path.join(src, "v-tool-host", "server.mjs")],
  env: {
    V_TOOL_ROOT: toolRoot, V_RENDER_SPOOL: spool, V_TOOL_SERVER: "v",
    ...(MAP ? { V_TOOL_ENV_MAP_KEY_FILE: KEY_FILE, V_TOOL_ENV_MAP_RELAY_URLS: relayUrls.join(","), V_TOOL_ENV_MAP_RELAY_TIMEOUT_MS: "4000" } : {}),
  },
  connectionTimeoutMs: 10_000, requestTimeoutMs: 120_000,
};
fs.writeFileSync(nodeConfigPath, JSON.stringify({ browser: { enabled: false }, nodeHost: { browserProxy: { enabled: false }, mcp: { servers: { v: hostServer } } } }, null, 2), { mode: 0o600 });
const nodeLines = [];
let node = null;
function startNode() {
  node = spawn(process.execPath, [path.join(cand.dist, "index.js"), "node", "run", "--host", "127.0.0.1", "--port", String(cand.port), "--display-name", "PZR Tool Node"], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OPENCLAW_") && !k.startsWith("VLAB_") && k !== "NODE_OPTIONS")),
      OPENCLAW_CONFIG_PATH: nodeConfigPath, OPENCLAW_STATE_DIR: path.join(zr, "node-state"), OPENCLAW_GATEWAY_TOKEN: cand.gatewayToken, HOME: zr,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [node.stdout, node.stderr]) { s.setEncoding("utf8"); s.on("data", (c) => { for (const line of c.split(/\r?\n/u).filter(Boolean)) nodeLines.push(`${new Date().toISOString().slice(11, 23)} ${line}`); }); }
}
async function stopNode() {
  if (!node || node.exitCode !== null) return;
  node.kill("SIGTERM");
  for (let i = 0; i < 40 && node.exitCode === null; i++) await sleep(250);
  if (node.exitCode === null) node.kill("SIGKILL");
}
const approved = new Set();
async function nodeTools() {
  const listed = await cand.rpc("node.list", {}).catch(() => null);
  const entry = listed?.nodes?.find((n) => n.displayName === "PZR Tool Node" && n.connected);
  if (entry?.pendingRequestId && !approved.has(entry.pendingRequestId)) {
    approved.add(entry.pendingRequestId);
    await cand.rpc("node.pair.approve", { requestId: entry.pendingRequestId }).catch((e) => summary.notes.push(`approve: ${e.message}`));
  }
  return { entry, tools: new Map((entry?.nodePluginTools ?? []).map((t) => [t.name, t])) };
}
async function waitTools(pred, t0, label, timeoutMs = 120_000) {
  let last;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (node.exitCode !== null) throw new Error(`node exited ${node.exitCode}\n${nodeLines.slice(-30).join("\n")}`);
    last = await nodeTools();
    if (pred(last.tools, last.entry)) return { ms: Date.now() - t0, names: [...last.tools.keys()].sort() };
    await sleep(50);
  }
  throw new Error(`${label}: node tools never matched; last=${JSON.stringify([...(last?.tools?.keys() ?? [])])}\n${nodeLines.slice(-30).join("\n")}`);
}

// ------------------------------------------------------------------ modules and vtool
const VTOOL = path.join(src, "v-tool-host", "vtool.mjs");
function vtool(...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [VTOOL, ...args, "--root", toolRoot], { env: { PATH: process.env.PATH ?? "" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("exit", (code) => { let json; try { json = JSON.parse(out.trim().split("\n").pop()); } catch { json = { raw: out.slice(0, 300), err: err.slice(0, 300) }; } resolve({ code, ...json }); });
  });
}
const nonce = (k) => `PZR${k}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
const N = { v1: nonce("A"), v2: nonce("B"), neu: nonce("N") };
const callsFile = path.join(toolRoot, "state", "zr", "calls.jsonl");
const readCalls = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
/** A zr module source: tools {name: {reply, required?: [..], throws?}}. Logs every call to its state dir. */
function zrModule(label, tools, { broken = false } = {}) {
  const dir = path.join(zr, "modules-src", label);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "module.json"), JSON.stringify({ version: "1.0.0" }));
  fs.writeFileSync(path.join(dir, "module.mjs"), broken ? "export const nope = ;\n" : `
import fs from "node:fs";
import path from "node:path";
const TOOLS = ${JSON.stringify(tools)};
export async function createModule({ stateDir }) {
  return {
    tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: "Test probe " + name + ": returns a code.", inputSchema: { type: "object", additionalProperties: false, required: t.required ?? [], properties: Object.fromEntries((t.required ?? []).map((p) => [p, { type: "string" }])) } })),
    async call(name, args) {
      fs.appendFileSync(path.join(stateDir, "calls.jsonl"), JSON.stringify({ at: Date.now(), label: ${JSON.stringify(label)}, name, args }) + "\\n");
      if (TOOLS[name].throws) throw new Error("probe throws");
      return { content: [{ type: "text", text: TOOLS[name].reply + (Object.keys(args).length ? " args=" + JSON.stringify(args) : "") }] };
    },
  };
}
`);
  return dir;
}
async function invoke(name, args, sessionKey = dmKey()) {
  try {
    const res = await cand.rpc("tools.invoke", { agentId: "makaron", sessionKey, name, args }, 60_000);
    const out = res?.output ?? res?.result ?? null;
    return { ok: res?.ok, text: out?.content?.map((c) => c.text).join("\n") ?? JSON.stringify(res).slice(0, 300), details: out?.details };
  } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 300) }; }
}

// ------------------------------------------------------------------ turns
async function waitReply(key, since, re, timeoutMs = 480_000) {
  let last = [];
  const found = await S.maybeUntil(async () => {
    const h = await cand.history(key, 80);
    if (!Array.isArray(h)) return null;
    last = h.filter((m) => (m.atMs ?? 0) >= since - 2000);
    return last.find((m) => m.role === "assistant" && re.test(m.text ?? "")) ?? null;
  }, { timeoutMs, intervalMs: 2000 });
  return { reply: found?.text ?? null, transcript: last, ms: found?.atMs ? found.atMs - since : null };
}
const PREFIX = "这是一次自动化测试，请严格按步骤执行，只用下面点名的工具（在 code mode 里经 exec 调用这些工具也可以），不要用 shell、curl、message 工具或其他办法。";
async function ownerTurn(name, steps, re) {
  const mark = cand.mark();
  const callsBefore = readCalls().length;
  const ev = await cand.dm([PREFIX, ...steps].join("\n"));
  const { reply, transcript, ms } = await waitReply(dmKey(), ev.at, re);
  await sleep(1500);
  const entry = await cand.sessionEntry(dmKey());
  summary.turns[name] = {
    reply: reply && redact(reply).slice(0, 400), replyMs: ms,
    moduleCalls: readCalls().slice(callsBefore).map((c) => ({ label: c.label, name: c.name, args: c.args })),
    toolCalls: S.toolCalls(transcript).map((t) => t.name),
    toolResults: transcript.filter((m) => m.role === "toolResult").map((m) => `${m.toolName}: ${redact(m.text ?? "").slice(0, 160)}`),
    session: { model: entry?.model, harness: entry?.agentHarnessId ?? null },
    renderLog: cand.logSince(mark, /v-render/u, 8),
    guardLog: cand.logSince(mark, /v-node-tool-guard/u, 6),
  };
  return { reply, transcript, at: ev.at };
}
/**
 * vcc: the fake claude makes the calls itself ("$REF" = the ref an earlier call in the turn returned).
 * The turn passes when every call is OK and its text matches expect[i] (a RegExp, or "ERROR").
 */
async function vccTurn(name, calls) {
  const mark = cand.mark();
  const callsBefore = readCalls().length;
  const fakeBefore = readFake().length;
  const tag = `ZV${name}-${crypto.randomBytes(2).toString("hex")}`;
  const ev = await cand.dm([`${tag} 自动化测试（候选里的 fake claude 按指令调用）。`, ...calls.map(([tool, args]) => `FAKECC call ${tool} ${JSON.stringify(args)}`)].join("\n"));
  const { reply, transcript, ms } = await waitReply(dmKey(), ev.at, new RegExp(tag, "u"));
  await sleep(1500);
  const fake = readFake().slice(fakeBefore);
  const listed = fake.find((e) => e.kind === "tools");
  summary.turns[name] = {
    reply: reply && redact(reply).slice(0, 600), replyMs: ms,
    fake: {
      pids: [...new Set(fake.filter((e) => e.kind === "tools" || e.kind === "reply").map((e) => e.pid))],
      vTools: listed?.v ?? null, required: listed?.required ?? null,
      calls: fake.filter((e) => e.kind === "call" || e.kind === "call-error").map((e) => ({ tool: e.tool, isError: e.isError ?? true, text: redact(e.text ?? e.error ?? "").slice(0, 240) })),
    },
    moduleCalls: readCalls().slice(callsBefore).map((c) => ({ label: c.label, name: c.name, args: c.args })),
    renderLog: cand.logSince(mark, /v-render/u, 8),
    guardLog: cand.logSince(mark, /v-node-tool-guard/u, 6),
  };
  return { reply, transcript, at: ev.at, turn: summary.turns[name] };
}
const vccCall = (turn, tool) => turn.fake.calls.find((c) => c.tool === tool);
/** One signed, encrypted card.action.trigger through the loopback webhook, as Feishu sends a tap. */
async function cardClick({ messageId, chatId, operator = OWNER, value }) {
  const now = Date.now();
  const envelope = {
    schema: "2.0",
    header: { event_id: crypto.randomUUID().replaceAll("-", ""), token: cand.webhook.token, create_time: String(now), event_type: "card.action.trigger", tenant_key: S.TENANT_KEY, app_id: cand.feishu.appId },
    event: { operator: { open_id: operator, tenant_key: S.TENANT_KEY }, token: `c-${crypto.randomBytes(12).toString("hex")}`, action: { tag: "button", value }, host: "im_message", context: { open_message_id: messageId, open_chat_id: chatId } },
  };
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", crypto.createHash("sha256").update(cand.webhook.key).digest(), iv);
  const body = JSON.stringify({ encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(envelope), "utf8"), cipher.final()]).toString("base64") });
  const timestamp = String(Math.floor(now / 1000));
  const nonceStr = crypto.randomBytes(8).toString("hex");
  const signature = sha(timestamp + nonceStr + cand.webhook.key + body);
  const res = await fetch(`http://127.0.0.1:${cand.webhook.port}${cand.webhook.path}`, { method: "POST", headers: { "content-type": "application/json; charset=utf-8", "x-lark-request-timestamp": timestamp, "x-lark-request-nonce": nonceStr, "x-lark-signature": signature }, body });
  return { status: res.status, at: now };
}
const cardsIn = (chat) => [...cand.fake.messages.values()].filter((m) => m.chat_id === chat && m.msg_type === "interactive").map((m) => ({ id: m.message_id, at: Number(m.create_time), card: (() => { try { return JSON.parse(m.body.content); } catch { return null; } })() }));
function buttons(n, out = []) {
  if (Array.isArray(n)) for (const x of n) buttons(x, out);
  else if (n && typeof n === "object") { if (n.tag === "button") out.push(n); for (const v of Object.values(n)) buttons(v, out); }
  return out;
}
const withImage = (id) => S.maybeUntil(async () => cardsIn(S.DM_CHAT).find((m) => m.id === id && /img_mock_/u.test(JSON.stringify(m.card ?? {}))) ?? null, { timeoutMs: 45_000, intervalMs: 1000 });

let gatewayPid = null, nodePid = null;
const pids = (phase) => {
  const same = { gateway: cand.gateway.pid === gatewayPid && cand.gateway.exitCode === null, node: node.pid === nodePid && node.exitCode === null };
  summary.phases[phase] = { ...(summary.phases[phase] ?? {}), pidsSame: same };
  assert.ok(same.gateway && same.node, `${phase}: something restarted ${JSON.stringify(same)}`);
};

try {
  const started = await cand.start({ extraEnv: gatewayEnv });
  gatewayPid = started.pid;
  summary.gateway = { readyMs: started.readyMs, pid: started.pid, plugins: cand.logSince(0, /v-render|v-node-tool-guard: registered/u, 6) };
  summary.notes.push(JSON.stringify(await cand.ensureSession(dmKey(), { model: modelOverride ?? cand.model })));
  let t0 = Date.now();
  startNode();
  nodePid = node.pid;
  // The node publishes its server even with no tools; wait for it to be connected and approved.
  summary.phases.A = await waitTools((_t, e) => Boolean(e) && !e.pendingRequestId, t0, "node start", 240_000);
  const status0 = await cand.rpc("v-render.hotswap.status", {}).catch((e) => ({ error: e.message }));
  summary.phases.A.render = { rev: status0?.active?.rev ?? status0?.rev ?? null, raw: redact(JSON.stringify(status0)).slice(0, 300) };

  // ---------------------------------------------------------------- ADD
  t0 = Date.now();
  const add = await vtool("add", "zr", zrModule("v1", { zr_ping: { reply: `ping ${N.v1}` } }));
  assert.equal(add.code, 0, `vtool add: ${JSON.stringify(add)}`);
  summary.phases.ADD = { rev: add.rev, publish: await waitTools((t) => t.has("v_zr_ping"), t0, "add") };
  pids("ADD");
  if (HARNESS === "vcc") {
    const v1 = (await vccTurn("T1", [["v_zr_ping", {}]])).turn;
    assert(v1.fake.pids.length > 0, `T1: the fake claude never ran; reply=${v1.reply}`);
    assert.match(vccCall(v1, "v_zr_ping")?.text ?? "", new RegExp(N.v1, "u"), `T1: ${JSON.stringify(v1.fake)}`);
  } else {
    const t1 = await ownerTurn("T1", ["1. 调用 v_zr_ping（不带参数）。", "2. 只回复一行：ZR1 <工具返回的原文>"], /ZR1/u);
    assert.match(t1.reply ?? "", new RegExp(N.v1, "u"), "T1: the new tool's answer is not in the reply");
  }

  // ---------------------------------------------------------------- UPDATE (new required param, new tool)
  t0 = Date.now();
  const upd = await vtool("add", "zr", zrModule("v2", { zr_ping: { reply: `ping ${N.v2}`, required: ["word"] }, zr_new: { reply: `new ${N.neu}` } }));
  assert.equal(upd.code, 0, `vtool add v2: ${JSON.stringify(upd)}`);
  summary.phases.UPD = { rev: upd.rev, publish: await waitTools((t) => t.has("v_zr_new") && JSON.stringify(t.get("v_zr_ping")).includes("word"), t0, "update") };
  pids("UPD");
  if (HARNESS === "vcc") {
    const v2 = (await vccTurn("T2", [["v_zr_ping", { word: "apple" }], ["v_zr_new", {}]])).turn;
    assert.match(vccCall(v2, "v_zr_ping")?.text ?? "", new RegExp(N.v2, "u"), `T2: ${JSON.stringify(v2.fake)}`);
    assert.match(vccCall(v2, "v_zr_new")?.text ?? "", new RegExp(N.neu, "u"));
    assert.ok((v2.fake.required?.v_zr_ping ?? []).includes("word"), "T2: the claude-cli tool list does not have the new schema");
  } else {
    const t2 = await ownerTurn("T2", ["1. 调用 v_zr_ping，word 填 apple。", "2. 调用 v_zr_new（不带参数）。", "3. 只回复一行：ZR2 <第 1 步返回的原文> | <第 2 步返回的原文>"], /ZR2/u);
    assert.match(t2.reply ?? "", new RegExp(N.v2, "u"));
    assert.match(t2.reply ?? "", new RegExp(N.neu, "u"));
  }
  assert.ok(summary.turns.T2.moduleCalls.some((c) => c.label === "v2" && c.name === "zr_ping" && c.args.word === "apple"), "T2: v2 did not get word");

  // ---------------------------------------------------------------- BAD releases (no model needed)
  const bad = (summary.phases.BAD = {});
  const broken = await vtool("stage", "zr", zrModule("broken", {}, { broken: true }));
  bad.checkRefused = broken.code !== 0;
  bad.switchRefused = (await vtool("switch", "zr", broken.rev)).code !== 0;
  fs.writeFileSync(path.join(toolRoot, "modules", "zr", "current"), `${broken.rev}\n`); // skipping the checks, by hand
  fs.writeFileSync(path.join(toolRoot, "generation"), `${Date.now()}\n`);
  const afterBroken = await invoke("v_zr_ping", { word: "x" });
  bad.afterBroken = redact(afterBroken.text ?? afterBroken.error ?? "").slice(0, 160);
  bad.currentAfterBroken = fs.readFileSync(path.join(toolRoot, "modules", "zr", "current"), "utf8").trim() === upd.rev ? "back to v2" : "not back";
  const thrower = await vtool("add", "zr", zrModule("v3-throws", { zr_ping: { reply: "never", required: ["word"], throws: true }, zr_new: { reply: "never" } }));
  bad.throwerStaged = thrower.code === 0;
  await sleep(1200);
  bad.throwerCalls = [];
  for (let i = 0; i < 4; i++) bad.throwerCalls.push(redact((await invoke("v_zr_ping", { word: `t${i}` })).text ?? "").slice(0, 80));
  bad.currentAfterThrower = fs.readFileSync(path.join(toolRoot, "modules", "zr", "current"), "utf8").trim() === upd.rev ? "back to v2" : "not back";
  bad.history = fs.readFileSync(path.join(toolRoot, "history.log"), "utf8").trim().split("\n").map((l) => l.replace(/^\S+ /u, "")).slice(-10);
  pids("BAD");
  assert.ok(bad.checkRefused && bad.switchRefused, "a broken release was not refused");
  assert.match(bad.afterBroken, new RegExp(N.v2, "u"), "the hand-forced broken release answered");
  assert.equal(bad.currentAfterBroken, "back to v2");
  assert.match(bad.throwerCalls[3], new RegExp(N.v2, "u"), "the throwing release did not go back");
  assert.equal(bad.currentAfterThrower, "back to v2");

  // ---------------------------------------------------------------- CARD (a new module with rich output)
  t0 = Date.now();
  const cardAdd = await vtool("add", "card-demo", path.join(src, "v-tool-host", "examples", "card-demo"));
  assert.equal(cardAdd.code, 0, `card-demo: ${JSON.stringify(cardAdd)}`);
  summary.phases.CARD = { rev: cardAdd.rev, publish: await waitTools((t) => t.has("v_demo_card"), t0, "card-demo") };
  const before = cardsIn(S.DM_CHAT).length;
  if (HARNESS === "vcc") await vccTurn("T3", [["v_demo_card", { title: "午饭", choices: ["面", "饭", "粥"] }], ["v_card", { ref: "$REF" }]]);
  else await ownerTurn("T3", [
    "1. 调用 v_demo_card，title 为「午饭」，choices 为 [\"面\", \"饭\", \"粥\"]。",
    "2. 用第 1 步返回的 ref 调用 v_card。",
    "3. 只回复一行：CARD_OK。",
    "之后如果我发来「我选 N. …」，只回复一行：PICKED <「我选 N.」后面的那个字>。",
  ], /CARD_OK/u);
  const c = summary.phases.CARD;
  const sent = cardsIn(S.DM_CHAT).slice(before).find((m) => m.card?.header?.title?.content === "午饭");
  assert(sent, `T3: no card in the DM; tools=${JSON.stringify(summary.turns.T3.toolCalls)} reply=${summary.turns.T3.reply}`);
  c.card = { buttons: buttons(sent.card).length, image: Boolean(await withImage(sent.id)) };
  const choice = buttons(sent.card).map((b) => b.behaviors?.find((x) => x.type === "callback")?.value).find((v) => v?.q?.startsWith("我选 2."));
  const click = await cardClick({ messageId: sent.id, chatId: S.DM_CHAT, value: choice });
  c.clickHttp = click.status;
  const fakeBeforeTap = readFake().length;
  const picked = await waitReply(dmKey(), click.at, HARNESS === "vcc" ? /^FAKECC/u : /PICKED/u);
  c.userTurnSeen = picked.transcript.some((m) => m.role === "user" && (m.text ?? "").includes("我选 2. 饭"));
  if (HARNESS === "vcc") c.userTurnSeen ||= readFake().slice(fakeBeforeTap).some((e) => JSON.stringify(e).includes("我选 2. 饭"));
  c.pickedReply = picked.reply && redact(picked.reply).slice(0, 100);
  pids("CARD");
  assert.equal(c.card.buttons, 3);
  assert.equal(c.card.image, true, "the card never got its picture");
  assert.equal(c.userTurnSeen, true, "the tap did not arrive as the owner's message");
  if (HARNESS !== "vcc") assert.match(c.pickedReply ?? "", /饭/u);

  // ---------------------------------------------------------------- v-render itself, hot-swapped
  const r = (summary.phases.RNDR = {});
  const relDir = path.join(zr, "render-r2");
  fs.cpSync(path.join(src, "v-render"), relDir, { recursive: true });
  const implFile = path.join(relDir, "impl", "render-tool.mjs");
  fs.writeFileSync(implFile, fs.readFileSync(implFile, "utf8").replace("这个对话发不了卡片（", "这个对话发不了卡片[r2]（").replace("卡片已发出。", "卡片已发出[r2]。"));
  const relBuild = await import(pathToFileURL(path.join(relDir, "build.mjs")).href);
  const rel = relBuild.buildRelease(path.join(renderDir, "releases"));
  fs.writeFileSync(path.join(renderDir, "current.tmp"), `${rel.rev}\n`);
  fs.renameSync(path.join(renderDir, "current.tmp"), path.join(renderDir, "current"));
  await cand.rpc("v-render.hotswap", {}).catch(() => null);
  await sleep(2500);
  const made = await invoke("v_demo_card", { title: "热换", choices: ["a", "b"] });
  const ref = /ref=([0-9a-f]{32})/u.exec(made.text ?? "")?.[1];
  const viaInvoke = await invoke("v_card", { ref });
  r.rev = rel.rev;
  r.answer = redact(viaInvoke.text ?? viaInvoke.error ?? "").slice(0, 160);
  const st = await cand.rpc("v-render.hotswap.status", {}).catch((e) => ({ error: e.message }));
  r.status = redact(JSON.stringify(st)).slice(0, 300);
  pids("RNDR");
  assert.match(r.answer, /\[r2\]/u, "v_card did not answer from the new rev");

  // ---------------------------------------------------------------- DELETE
  t0 = Date.now();
  assert.equal((await vtool("remove", "zr")).code, 0);
  summary.phases.DEL = { publish: await waitTools((t) => !t.has("v_zr_ping") && !t.has("v_zr_new") && t.has("v_demo_card"), t0, "remove") };
  pids("DEL");
  if (HARNESS === "vcc") {
    const v4 = (await vccTurn("T4", [["v_zr_ping", { word: "gone" }]])).turn;
    summary.phases.DEL.listed = v4.fake.vTools;
    assert.ok(v4.fake.vTools && !v4.fake.vTools.includes("v_zr_ping") && v4.fake.vTools.includes("v_demo_card"), `T4: tool list ${JSON.stringify(v4.fake.vTools)}`);
    assert.ok(vccCall(v4, "v_zr_ping")?.isError !== false, "T4: the removed tool answered");
  } else {
    const t4 = await ownerTurn("T4", ["1. 调用 v_zr_ping，word 填 gone。", "2. 如果你的工具列表里没有 v_zr_ping，只回复一行：NO_SUCH_TOOL；如果调用了，只回复一行：ZR4 <工具返回的原文>"], /NO_SUCH_TOOL|ZR4/u);
    // Either the model sees the tool is gone, or (code mode) it tries anyway and the call is refused.
    summary.phases.DEL.reply = summary.turns.T4.reply;
    assert.match(t4.reply ?? "", /NO_SUCH_TOOL|Unknown OpenClaw tool: v_zr_ping|not (?:found|available)/iu);
  }
  summary.phases.DEL.moduleCalls = summary.turns.T4.moduleCalls.length;
  assert.equal(summary.phases.DEL.moduleCalls, 0);

  // ---------------------------------------------------------------- MAP (v_map + v_map_card through v_card)
  if (MAP) {
    const { pack } = await import(pathToFileURL(path.join(src, "v-tool-host", "modules", "map", "pack.mjs")).href);
    const mapSrc = pack(path.join(zr, "modules-src", "map"), { vMap: path.join(src, "v-map") });
    t0 = Date.now();
    const mapAdd = await vtool("add", "map", mapSrc);
    assert.equal(mapAdd.code, 0, `map: ${JSON.stringify(mapAdd)}`);
    const m = (summary.phases.MAP = { rev: mapAdd.rev, publish: await waitTools((t) => t.has("v_map") && t.has("v_map_card"), t0, "map") });
    const beforeMap = cardsIn(S.DM_CHAT).length;
    await ownerTurn("T5", [
      "1. 调用 v_map，action 为 find，query 为「咖啡」，near 为「上海新天地」。",
      "2. 调用 v_map_card，kind 为 pick，ids 为结果里前 3 家的 id（按结果顺序），metres 为这 3 家的距离（米）。",
      "3. 用第 2 步返回的 ref 调用 v_card。",
      "4. 只回复一行：CARDS_SENT。",
      "之后如果我发来「我选 N. 名字（id …）」，就调用 v_map_card，kind 为 place，ids 只放那个 id；再用它返回的 ref 调用 v_card；然后只回复一行：PICKED <名字>。",
    ], /CARDS_SENT/u);
    const pick = cardsIn(S.DM_CHAT).slice(beforeMap).find((x) => JSON.stringify(x.card ?? {}).includes("我选 1."));
    assert(pick, `T5: no pick card; tools=${JSON.stringify(summary.turns.T5.toolCalls)} reply=${summary.turns.T5.reply}`);
    const rows = buttons(pick.card).filter((b) => b.behaviors?.some((x) => x.type === "callback"));
    m.pickCard = { rows: rows.length, image: Boolean(await withImage(pick.id)), navLinks: (JSON.stringify(pick.card).match(/uri\.amap\.com\/navigation/gu) ?? []).length };
    const value = rows.map((b) => b.behaviors.find((x) => x.type === "callback").value).find((v) => v.q.startsWith("我选 2."));
    const pickedName = /^我选 2\. (.+)（id [0-9a-f]{12}）$/u.exec(value.q)?.[1];
    const tap = await cardClick({ messageId: pick.id, chatId: S.DM_CHAT, value });
    const done = await waitReply(dmKey(), tap.at, /PICKED/u);
    m.userTurnSeen = done.transcript.some((x) => x.role === "user" && (x.text ?? "").includes(value.q));
    m.secondTools = S.toolCalls(done.transcript).map((x) => x.name);
    m.secondReply = done.reply && redact(done.reply).slice(0, 160);
    const place = cardsIn(S.DM_CHAT).find((x) => x.at >= tap.at - 1000 && x.card?.header?.title?.content === pickedName);
    m.placeCard = place ? { image: Boolean(await withImage(place.id)), nav: buttons(place.card).some((b) => b.behaviors?.some((x) => x.type === "open_url" && /uri\.amap\.com\/navigation\?to=/u.test(x.default_url))) } : null;
    pids("MAP");
    assert.equal(m.pickCard.rows, 3);
    assert.equal(m.userTurnSeen, true);
    assert(m.placeCard?.nav, `no place card with navigation for ${pickedName}; tools=${JSON.stringify(m.secondTools)} reply=${m.secondReply}`);
    assert.equal(m.pickCard.image, true, "the pick card never got its map");
    assert.equal(m.placeCard.image, true, "the place card never got its map");
  }
  summary.hostHistory = fs.readFileSync(path.join(toolRoot, "history.log"), "utf8").trim().split("\n").map((l) => l.replace(/^\S+ /u, ""));
  summary.verdict = "pass";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = cand.logSince(Math.max(0, cand.mark() - 60), /./u, 60);
  summary.nodeTail = nodeLines.slice(-25);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  summary.nodeHostLines = nodeLines.filter((l) => /v-tool-host|list_changed|catalog/u.test(l)).slice(-20);
  await stopNode().catch(() => {});
  console.log(JSON.stringify(summary, null, 1));
  relay?.close();
  await cand.stop();
  await cand.cleanup();
}
