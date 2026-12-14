// Candidate e2e: Feishu chat lane release (lab/patch-feishu-lane-release.mjs) in a real Gateway.
//
// Production V, 2026-12-14: while V ran a long turn in a Feishu group, the chat's next messages waited
// 3-6 minutes at the durable ingress, and a message queued for more than 5 minutes was retried and then
// dropped as "inflight" (lost). This runs V's Feishu plugin (1058bb83…, unpatched or patched) in a
// private Gateway on the candidate config copy against a local fake Feishu (REST + pbbp2 WebSocket, as
// in feishu-ingress-catchup-e2e.mjs): the Lark SDK, durable ingress, dedupe, handler, reply queue
// (V's steer mode, debounce 1000 ms, V's steer env) and a real model turn all run unmodified.
//
// Scenario, in one group chat: L0 asks for a long exec (sleep FT_SLEEP_S); L1 follows 1.5 s later (it lands
// in the run's startup window, the case seen on V); L2..L4 follow 20 s apart while L0 is still running.
// For each message: when the handler received it (V's own [firsttext-e2e.1] receivedAtMs), whether it
// got a reaction receipt, and how many times its token appears in what V sent (0 = lost, >1 = duplicate).
//
// FT_PHASE: baseline (V's bytes) or patched (the release file). FT_SLEEP_S: length of L0's exec, default
// 330 so that L1 stays queued past the 5-minute adoption watchdog. FT_QUEUE_MODE: followup (default, as V's
// Codex turns behave: nothing steered) or steer (V's configured mode; a worker turn takes the steer).
// FT_RUNTIME: worker (default: deepseek-flash in a vlab-worker process) or vds (V's /vds: the codex
// runtime, Codex app-server + DeepSeek Flash; the path the 2026-12-14 customer group was on). vds needs no
// ChatGPT login: it brings the shared VLab's installed codex plugin and a fresh codex-home holding only the
// DeepSeek provider (env_key). No auth.json and no auth_profile_* rows are copied.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { createRequire } from "node:module";
import { patchMonitor } from "../patch-feishu-lane-release.mjs";

const PHASE = process.env.FT_PHASE ?? "patched";
const SLEEP_S = Number(process.env.FT_SLEEP_S ?? 330);
const QUEUE_MODE = process.env.FT_QUEUE_MODE ?? "followup";
const RUNTIME = process.env.FT_RUNTIME ?? "worker";
assert(["worker", "vds"].includes(RUNTIME), `unknown FT_RUNTIME ${RUNTIME}`);
const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
assert(runtime && configPath && stateDir, "candidate runtime environment is required");
const SECRETS = "/srv/vlab-production-mirror/labs/instances/db91-parity/secrets.env";
const BASE_SHA = "1058bb83ce91d1a17d1f0f9ae679fd0babde1c33f17f30998679315bca090030"; // V's live Feishu monitor
const PATCHED_SHA = "7bcef0431a595ff8251437320a38827435f96162a6e5868c38de68fb59895ab9";
const APP_ID = "cli_0000feed0000beef"; // SDK requires cli_ + 16 hex; not a real app
const BOT = "ou_vlane_fake_bot";
const ALICE = "ou_vlane_alice";
const T_START = Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const since = () => `${((Date.now() - T_START) / 1000).toFixed(1)}s`;
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const evidence = { phase: PHASE, runtime: RUNTIME, sleepSeconds: SLEEP_S, queueMode: QUEUE_MODE, steps: [], checks: [] };
const step = (name, data = {}) => { evidence.steps.push({ at: since(), name, ...data }); console.error(`[${since()}] ${name} ${JSON.stringify(data)}`); };
const check = (name, ok, data = {}) => { evidence.checks.push({ name, ok: Boolean(ok), ...data }); if (!ok) console.error(`CHECK FAILED ${name} ${JSON.stringify(data)}`); };

function readSecretsEnv() {
  const env = {};
  for (const line of fs.readFileSync(SECRETS, "utf8").split(/\r?\n/u)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/u);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/gu, "");
  }
  return env;
}

// ---------------------------------------------------------------- Feishu plugin bytes
const config0 = JSON.parse(fs.readFileSync(configPath, "utf8"));
const feishuDir = config0.plugins.load.paths.find((p) => p.endsWith("/@openclaw/feishu"));
assert(feishuDir?.startsWith(runtime), "must only patch the private candidate runtime");
const monitorFile = path.join(feishuDir, "dist", "monitor.account-WFdlCDhR.js");
const original = fs.readFileSync(monitorFile);
evidence.runtimeMonitorSha = sha256(original);
assert.equal(sha256(original), BASE_SHA, "candidate Feishu monitor must be V's bytes");
if (PHASE === "patched") {
  const patched = patchMonitor(original.toString("utf8"));
  assert.equal(sha256(patched), PATCHED_SHA, "rebuilt patch must equal the release file");
  fs.writeFileSync(monitorFile, patched);
  assert.equal(spawnSync(process.execPath, ["--check", monitorFile]).status, 0);
} else {
  assert.equal(PHASE, "baseline", `unknown FT_PHASE ${PHASE}`);
}
evidence.monitorSha = sha256(fs.readFileSync(monitorFile));
// Candidate-only (as in feishu-dm-approvals.mjs): the private runtime has no official install record
// for the relocated Feishu plugin, so the trusted-runtime gate would refuse its ingress queue. Allow
// exactly the Feishu plugin in this private copy; shared VLab and V are untouched.
{
  const dist = path.join(runtime, "openclaw", "dist");
  const gate = 'if (record?.origin !== "bundled" && record?.trustedOfficialInstall !== true) throw new Error(`${methodName} is only available for trusted plugins';
  const loaderFile = fs.readdirSync(dist).filter((n) => /^loader-[\w-]{8}\.js$/u.test(n)).map((n) => path.join(dist, n)).find((f) => fs.readFileSync(f, "utf8").includes(gate));
  assert(loaderFile, "trusted-runtime gate not found");
  const src = fs.readFileSync(loaderFile, "utf8");
  assert.equal(src.split(gate).length, 2, "trusted-runtime gate anchor");
  fs.writeFileSync(loaderFile, src.replace(gate, gate.replace("record?.trustedOfficialInstall !== true", 'record?.trustedOfficialInstall !== true && pluginId !== "feishu"')));
}
const sdkRequire = createRequire(path.join(feishuDir, "node_modules", "@larksuiteoapi", "node-sdk", "package.json"));
const { WebSocketServer } = sdkRequire("ws");

// ---------------------------------------------------------------- pbbp2 frames (Lark SDK WS protocol)
function varint(n) {
  const out = [];
  let v = BigInt(n);
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
const field = (no, wire, body) => Buffer.concat([varint((no << 3) | wire), body]);
const lenField = (no, buf) => field(no, 2, Buffer.concat([varint(buf.length), buf]));
function encodeFrame(f) {
  const parts = [field(1, 0, varint(f.SeqID ?? 0)), field(2, 0, varint(f.LogID ?? 0)), field(3, 0, varint(f.service ?? 1)), field(4, 0, varint(f.method ?? 0))];
  for (const h of f.headers ?? []) parts.push(lenField(5, Buffer.concat([lenField(1, Buffer.from(h.key)), lenField(2, Buffer.from(h.value))])));
  if (f.payload) parts.push(lenField(8, Buffer.from(f.payload)));
  return Buffer.concat(parts);
}
function readFields(buf) {
  const fields = [];
  let i = 0;
  const readVarint = () => { let r = 0n, s = 0n; for (;;) { const b = buf[i++]; r |= BigInt(b & 0x7f) << s; s += 7n; if (!(b & 0x80)) return r; } };
  while (i < buf.length) {
    const tag = Number(readVarint());
    const no = tag >> 3, wire = tag & 7;
    if (wire === 0) fields.push([no, readVarint()]);
    else if (wire === 2) { const len = Number(readVarint()); fields.push([no, buf.subarray(i, i + len)]); i += len; }
    else throw new Error(`unsupported wire type ${wire}`);
  }
  return fields;
}
function decodeFrame(buf) {
  const f = { headers: [] };
  for (const [no, v] of readFields(buf)) {
    if (no === 4) f.method = Number(v);
    else if (no === 5) { const h = {}; for (const [hn, hv] of readFields(v)) h[hn === 1 ? "key" : "value"] = hv.toString(); f.headers.push(h); }
    else if (no === 8) f.payload = Buffer.from(v);
  }
  f.h = Object.fromEntries(f.headers.map((h) => [h.key, h.value]));
  return f;
}

// ---------------------------------------------------------------- fake Feishu
const fake = {
  history: new Map(), // chatId -> [list item]
  replies: [], // { to, at, msgType }
  reactions: [],
  posts: [], // every non-GET request: { at, method, p, body }
  lists: [], // { at, chat, page, items }
  acks: new Map(), // frame message_id -> { code, at }
  pushes: [],
  unknown: new Map(),
  sockets: new Set(),
  connections: 0,
  refusing: false,
  listLatencyMs: Number(process.env.FT_LIST_LATENCY_MS ?? 80),
  seq: 0,
};
const json = (res, body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
// The plugin only accepts an https:// custom domain: a throwaway self-signed certificate for 127.0.0.1,
// trusted by the private Gateway through NODE_EXTRA_CA_CERTS only.
const tlsDir = path.join(process.env.VLAB_CANDIDATE_DATA ?? stateDir, "fake-feishu-tls");
fs.mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
const certFile = path.join(tlsDir, "cert.pem");
const keyFile = path.join(tlsDir, "key.pem");
const openssl = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", keyFile, "-out", certFile], { encoding: "utf8" });
assert.equal(openssl.status, 0, `openssl failed: ${openssl.stderr}`);
const server = https.createServer({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }, async (req, res) => {
  const url = new URL(req.url, "http://fake");
  let body = "";
  for await (const chunk of req) body += chunk;
  const p = url.pathname;
  if (req.method !== "GET") fake.posts.push({ at: Date.now(), method: req.method, p, body });
  let m;
  if (p.endsWith("/tenant_access_token/internal") || p.endsWith("/app_access_token/internal")) return json(res, { code: 0, msg: "ok", tenant_access_token: "t-fake", app_access_token: "a-fake", expire: 7200 });
  if (p === "/callback/ws/endpoint") {
    const port = server.address().port;
    return json(res, { code: 0, msg: "ok", data: { URL: `wss://127.0.0.1:${port}/ws?fpid=1&device_id=fake-device&service_id=1`, ClientConfig: { PingInterval: 120, ReconnectCount: -1, ReconnectInterval: 2, ReconnectNonce: 0 } } });
  }
  if (p === "/open-apis/bot/v3/info") return json(res, { code: 0, msg: "ok", bot: { open_id: BOT, app_name: "V", activate_status: 2 } });
  if (p === "/open-apis/im/v1/messages" && req.method === "GET") {
    const chat = url.searchParams.get("container_id");
    const start = Number(url.searchParams.get("start_time")) * 1000;
    const end = Number(url.searchParams.get("end_time")) * 1000 + 999;
    const size = Number(url.searchParams.get("page_size") ?? 20);
    const offset = Number(url.searchParams.get("page_token") || 0);
    const all = (fake.history.get(chat) ?? []).filter((it) => Number(it.create_time) >= start && Number(it.create_time) <= end).sort((a, b) => Number(a.create_time) - Number(b.create_time));
    const items = all.slice(offset, offset + size);
    fake.lists.push({ at: Date.now(), chat, page: offset / size, items: items.length });
    if (fake.listLatencyMs) await sleep(fake.listLatencyMs);
    const hasMore = offset + size < all.length;
    return json(res, { code: 0, msg: "success", data: { items, has_more: hasMore, ...(hasMore ? { page_token: String(offset + size) } : {}) } });
  }
  if ((m = p.match(/^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/u))) {
    let msgType;
    try { msgType = JSON.parse(body).msg_type; } catch {}
    fake.replies.push({ to: m[1], at: Date.now(), msgType });
    return json(res, { code: 0, msg: "ok", data: { message_id: `om_reply_${fake.replies.length}`, chat_id: "oc_x", create_time: String(Date.now()) } });
  }
  if ((m = p.match(/^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions/u))) {
    if (req.method === "POST") {
      let emoji;
      try { emoji = JSON.parse(body).reaction_type?.emoji_type; } catch {}
      fake.reactions.push({ to: m[1], at: Date.now(), emoji });
    }
    return json(res, { code: 0, msg: "ok", data: { reaction_id: `r_${fake.reactions.length}` } });
  }
  if (p === "/open-apis/im/v1/messages" && req.method === "POST") {
    let parsed = {};
    try { parsed = JSON.parse(body); } catch {}
    fake.replies.push({ to: `create:${parsed.receive_id}`, at: Date.now(), msgType: parsed.msg_type });
    return json(res, { code: 0, msg: "ok", data: { message_id: `om_create_${fake.replies.length}` } });
  }
  if ((m = p.match(/^\/open-apis\/im\/v1\/chats\/([^/]+)$/u))) return json(res, { code: 0, msg: "ok", data: { chat_id: m[1], name: "test", chat_mode: "group", chat_type: "private", owner_id: ALICE } });
  if (p.startsWith("/open-apis/contact/v3/users/")) return json(res, { code: 0, msg: "ok", data: { user: { name: "Alice", open_id: ALICE } } });
  if (p.startsWith("/open-apis/cardkit/v1/cards") && req.method === "POST" && /\/cards$/u.test(p)) return json(res, { code: 0, msg: "ok", data: { card_id: `card_${randomUUID()}` } });
  const key = `${req.method} ${p.replace(/o[mc]_[A-Za-z0-9_-]+/gu, ":id")}`;
  fake.unknown.set(key, (fake.unknown.get(key) ?? 0) + 1);
  return json(res, { code: 0, msg: "ok", data: {} });
});
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  if (fake.refusing) { socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n"); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => {
    fake.connections += 1;
    fake.sockets.add(ws);
    ws.on("close", () => fake.sockets.delete(ws));
    ws.on("message", (data) => {
      const f = decodeFrame(Buffer.from(data));
      if (f.method === 0 && f.h.type === "ping") {
        ws.send(encodeFrame({ method: 0, service: 1, headers: [{ key: "type", value: "pong" }], payload: Buffer.from(JSON.stringify({ PingInterval: 120, ReconnectCount: -1, ReconnectInterval: 2, ReconnectNonce: 0 })) }));
        return;
      }
      if (f.method === 1 && f.h.message_id) {
        let code;
        try { code = JSON.parse(f.payload.toString()).code; } catch {}
        fake.acks.set(f.h.message_id, { code, at: Date.now() });
      }
    });
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const FAKE_URL = `https://127.0.0.1:${server.address().port}`;

// A message exists in the chat history (what im/v1/messages returns); push() also delivers it.
const messages = new Map();
function addMessage({ id, chat, chatType, text, mentionBot = false, sender = "user", at = Date.now() }) {
  const content = JSON.stringify({ text: mentionBot ? `@_user_1 ${text}` : text });
  const msg = { id, chat, chatType, content, mentionBot, sender, at, eventId: `ev_${randomUUID().replaceAll("-", "")}` };
  messages.set(id, msg);
  const item = {
    message_id: id, msg_type: "text", create_time: String(at), update_time: String(at), deleted: false, updated: false, chat_id: chat,
    sender: sender === "user" ? { id: ALICE, id_type: "open_id", sender_type: "user", tenant_key: "tk_fake" } : { id: "cli_other_app", id_type: "app_id", sender_type: "app", tenant_key: "tk_fake" },
    body: { content },
    ...(mentionBot ? { mentions: [{ key: "@_user_1", id: BOT, id_type: "open_id", name: "V", tenant_key: "tk_fake" }] } : {}),
  };
  if (!fake.history.has(chat)) fake.history.set(chat, []);
  fake.history.get(chat).push(item);
  return msg;
}
function push(msg) {
  const envelope = {
    schema: "2.0",
    header: { event_id: msg.eventId, token: "", create_time: String(msg.at), event_type: "im.message.receive_v1", tenant_key: "tk_fake", app_id: APP_ID },
    event: {
      sender: { sender_id: { open_id: ALICE, union_id: "on_vcatchup_alice", user_id: "u_alice" }, sender_type: msg.sender, tenant_key: "tk_fake" },
      message: {
        message_id: msg.id, chat_id: msg.chat, chat_type: msg.chatType, message_type: "text", content: msg.content, create_time: String(msg.at),
        ...(msg.mentionBot ? { mentions: [{ key: "@_user_1", id: { open_id: BOT, union_id: "on_vbot", user_id: null }, name: "V", tenant_key: "tk_fake" }] } : {}),
      },
    },
  };
  const frameId = `frame_${++fake.seq}`;
  let sent = 0;
  for (const ws of fake.sockets) {
    if (ws.readyState !== 1) continue;
    ws.send(encodeFrame({ SeqID: fake.seq, LogID: fake.seq, service: 1, method: 1, headers: [{ key: "type", value: "event" }, { key: "message_id", value: frameId }, { key: "sum", value: "1" }, { key: "seq", value: "0" }, { key: "trace_id", value: randomUUID() }], payload: Buffer.from(JSON.stringify(envelope)) }));
    sent += 1;
  }
  fake.pushes.push({ id: msg.id, frameId, at: Date.now(), sent });
  return frameId;
}
function cutSocket(refuse) {
  fake.refusing = refuse;
  for (const ws of fake.sockets) ws.terminate();
}
// V's own [firsttext-e2e.1] record: one per inbound message the Feishu dispatcher handled (with its
// reply). Replies in p2p are created in the chat, so per-message counts come from the Gateway side.
const repliesTo = (id) => lines.filter((l) => l.includes("[firsttext-e2e.1]") && l.includes(`"inboundMessageId":"${id}"`)).length;
const reactionsTo = (id) => fake.reactions.filter((r) => r.to === id).length;

// ---------------------------------------------------------------- config: one fake Feishu app, nothing else outbound
const secrets = readSecretsEnv();
assert(secrets.DEEPSEEK_API_KEY, "DEEPSEEK_API_KEY missing from shared secrets.env");
const config = JSON.parse(JSON.stringify(config0));
const port = Number(config.gateway?.port);
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");
const { appId: _a, appSecret: _s, ...feishuShape } = config.channels.feishu;
config.channels = {
  feishu: {
    ...feishuShape, enabled: true, appId: APP_ID, appSecret: "fake-secret-not-a-credential", domain: FAKE_URL, connectionMode: "websocket",
    requireMention: false, dmPolicy: "open", groupPolicy: "open", allowFrom: ["*"], groupAllowFrom: ["*"],
    resolveSenderNames: false,
  },
};
config.cron = { ...(config.cron ?? {}), enabled: false };
// V's reply queue (openclaw.json .messages.queue on V, 2026-12-14) and V's Feishu steer env (Gateway unit).
// FT_QUEUE_MODE=followup (default) reproduces what V's transcripts show for Codex turns: nothing is steered,
// each queued message runs as its own followup. steer is V's configured mode (a worker turn accepts steers).
config.messages = { ...(config.messages ?? {}), queue: { mode: QUEUE_MODE, cap: 20, drop: "summarize", debounceMsByChannel: { feishu: 1000 } } };
if (config.tools?.web?.search) delete config.tools.web.search; // its provider plugin is not loaded here
const keep = new Set(["feishu", "deepseek", "codex", "moonshot", "vlab-agent-worker-isolation"]); // codex/moonshot: referenced by model config; doctor reinstalls them otherwise
config.plugins.entries = Object.fromEntries(Object.entries(config.plugins.entries ?? {}).filter(([id]) => keep.has(id)));
if (Array.isArray(config.plugins.allow)) config.plugins.allow = config.plugins.allow.filter((id) => keep.has(id));
config.plugins.load.paths = config.plugins.load.paths.filter((p) => p.endsWith("/@openclaw/feishu") || p.includes("deepseek-provider") || p.includes("moonshot-provider") || p.endsWith("/production-worker"));
// Turns run in vlab-worker processes as on V; the Worker reads its own config file (relocated here).
const workerPlugin = config.plugins.entries["vlab-agent-worker-isolation"]?.config;
if (workerPlugin) {
  Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 2, warmSpareWorkers: 0 });
  const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
  assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
  const workerConfig = JSON.parse(fs.readFileSync(path.join(process.env.VLAB_SHARED_STATE_DIR, workerRel), "utf8")
    .replaceAll(process.env.VLAB_SHARED_STATE_DIR, stateDir)
    .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime));
  workerConfig.channels = {}; // the Worker never opens channels; keep real credentials out of it too
  if (workerConfig.cron) workerConfig.cron.enabled = false;
  fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
  fs.writeFileSync(workerPlugin.workerConfigPath, JSON.stringify(workerConfig, null, 2), { mode: 0o600 });
  workerPlugin.gatewayConfigPath = configPath;
}
config.bindings = [{ agentId: "makaron", match: { channel: "feishu" } }];
const MODEL = RUNTIME === "vds" ? "deepseek/vds-deepseek-flash" : "deepseek/deepseek-flash";
if (config.agents.entries.makaron?.model) config.agents.entries.makaron.model = { primary: MODEL, fallbacks: [] };
if (RUNTIME === "vds") {
  // /vds = deepseek/vds-deepseek-flash with agentRuntime codex (shared VLab config, as V). The codex plugin is a
  // managed npm install in the shared state; the Gateway recovers its install record from state/npm/projects.
  const sharedState = process.env.VLAB_SHARED_STATE_DIR;
  const vds = config.agents.entries.makaron.models?.[MODEL] ?? config.agents.defaults?.models?.[MODEL];
  assert.equal(vds?.agentRuntime?.id, "codex", "shared config must map /vds to the codex runtime");
  const projects = path.join(sharedState, "npm", "projects");
  const codexProject = fs.readdirSync(projects).find((n) => n.startsWith("openclaw-codex-"));
  assert(codexProject, "shared VLab has no installed codex plugin");
  fs.mkdirSync(path.join(stateDir, "npm", "projects"), { recursive: true });
  const cp = spawnSync("cp", ["-a", "--reflink=auto", path.join(projects, codexProject), path.join(stateDir, "npm", "projects", codexProject)]);
  assert.equal(cp.status, 0, `copying the codex plugin failed: ${cp.stderr}`);
  // codex-home (homeScope agent): only the DeepSeek provider block of the shared config.toml.
  const sharedToml = fs.readFileSync(path.join(sharedState, "agents", "makaron", "agent", "codex-home", "config.toml"), "utf8");
  const providerBlock = sharedToml.match(/^\[model_providers\.deepseek\][\s\S]*?(?=^\[|(?![\s\S]))/mu)?.[0];
  assert(providerBlock?.includes('env_key = "DEEPSEEK_API_KEY"'), "shared codex-home has no env_key DeepSeek provider");
  const codexHome = path.join(stateDir, "agents", "makaron", "agent", "codex-home");
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(codexHome, "config.toml"), providerBlock, { mode: 0o600 });
  evidence.vds = { model: MODEL, agentRuntime: vds.agentRuntime.id, codexProject, codexHomeFiles: fs.readdirSync(codexHome) };
}
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
evidence.config = { channels: Object.keys(config.channels), plugins: Object.keys(config.plugins.entries), requireMention: config.channels.feishu.requireMention, domain: "fake (127.0.0.1)" };

// ---------------------------------------------------------------- Gateway, with an event-loop delay sampler
const scratch = process.env.VLAB_CANDIDATE_DATA ?? stateDir;
const tmpDir = path.join(scratch, "tmp");
const cacheDir = path.join(scratch, "cache");
for (const d of [tmpDir, cacheDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
const eldFile = path.join(scratch, "eld.jsonl");
const eldPreload = path.join(scratch, "eld-preload.mjs");
fs.writeFileSync(eldPreload, `import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import fs from "node:fs";
if (process.argv.includes("gateway")) {
  const h = monitorEventLoopDelay({ resolution: 10 }); h.enable();
  let elu = performance.eventLoopUtilization();
  const t = setInterval(() => {
    const next = performance.eventLoopUtilization(); const d = performance.eventLoopUtilization(next, elu); elu = next;
    fs.appendFileSync(${JSON.stringify(eldFile)}, JSON.stringify({ t: Date.now(), pid: process.pid, max: h.max / 1e6, p99: h.percentile(99) / 1e6, mean: h.mean / 1e6, elu: d.utilization }) + "\\n");
    h.reset();
  }, 1000); t.unref();
}
`);
const env = {
  ...process.env, DEEPSEEK_API_KEY: secrets.DEEPSEEK_API_KEY, OPENCLAW_GATEWAY_PORT: String(port),
  VLAB_FEISHU_STEER_ENABLED: "1", VLAB_FEISHU_STEER_CHAT_IDS: "*",
  TMPDIR: tmpDir, XDG_CACHE_HOME: cacheDir, npm_config_cache: path.join(cacheDir, "npm"),
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${eldPreload}`.trim(), NODE_EXTRA_CA_CERTS: certFile,
};
const lines = [];
const NOISE = /^\[(bundle-prep-observer|prompt-prep-observer[.\d]*|firsttext-worker-phases|firsttext-metrics)\]/u;
let gateway;
function startGateway() {
  gateway = spawn(process.execPath, ["--max-old-space-size=4096", `${runtime}/openclaw/dist/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [gateway.stdout, gateway.stderr]) {
    s.setEncoding("utf8");
    let carry = ""; // a chunk can end mid-line; keep the tail for the next chunk
    s.on("data", (chunk) => {
      const parts = (carry + chunk).split(/\r?\n/u);
      carry = parts.pop() ?? "";
      const now = Date.now();
      for (const raw of parts) {
        const l = raw.replace(/\x1b\[[0-9;]*m/gu, ""); // Gateway output is colored
        if (!l || NOISE.test(l)) continue;
        lines.push(`${now} ${l}`);
      }
      if (lines.length > 200000) lines.splice(0, lines.length - 200000);
    });
  }
}
async function stopGateway() {
  if (!gateway || gateway.exitCode !== null) return;
  gateway.kill("SIGTERM");
  await Promise.race([new Promise((r) => gateway.once("exit", r)), sleep(30_000)]);
  if (gateway.exitCode === null) { gateway.kill("SIGKILL"); await new Promise((r) => gateway.once("exit", r)); }
}
async function waitFor(what, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (gateway.exitCode !== null) throw new Error(`Gateway exited ${gateway.exitCode} while waiting for ${what}\n${redact(lines.slice(-60).join("\n"))}`);
    if (predicate()) return true;
    await sleep(250);
  }
  return false;
}
const logMatches = (re) => lines.filter((l) => re.test(l));
async function bootGateway(label) {
  const before = fake.connections;
  const t0 = Date.now();
  startGateway();
  let ok;
  try {
    ok = await waitFor("Feishu WebSocket", () => fake.connections > before && fake.sockets.size > 0, 180_000);
  } catch (err) {
    // first start on a fresh candidate state can stop once after doctor's convergence; start again
    if (!logMatches(/migration inputs changed during startup convergence/u).length) throw err;
    step("Gateway asked for a restart after startup convergence");
    startGateway();
    ok = await waitFor("Feishu WebSocket", () => fake.connections > before && fake.sockets.size > 0, 180_000);
  }
  assert(ok, `Gateway did not open the Feishu WebSocket (${label})\n${redact(lines.slice(-60).join("\n"))}`);
  await sleep(3000);
  step(`gateway up (${label})`, { ms: Date.now() - t0, pid: gateway.pid });
}
// The agent turn finishes with a reply to the user's message (POST …/messages/:id/reply).
async function waitReplies(ids, timeoutMs = 150_000) {
  return await waitFor(`replies to ${ids}`, () => ids.every((id) => repliesTo(id) >= 1), timeoutMs);
}
const visible = (id) => lines.filter((l) => l.includes("[firsttext-e2e.1]") && l.includes(`"inboundMessageId":"${id}"`) && l.includes('"visibleAtMs":')).length;
const ask = (token) => `只回复四个字和编号，不要调用任何工具：收到 ${token}`;

// ---------------------------------------------------------------- scenario
const GROUP = "oc_vlane_group_all_messages";
const firsttext = (id) => lines.filter((l) => l.includes("[firsttext-e2e.1]") && l.includes(`"inboundMessageId":"${id}"`)).map((l) => { try { return JSON.parse(l.slice(l.indexOf("[firsttext-e2e.1]") + 18)); } catch { return null; } }).filter(Boolean);
// How often V's outbound traffic (replies, created messages, card writes) carries the token.
const tokenHits = (token) => fake.posts.filter((r) => !/reactions/u.test(r.p) && r.body.includes(token)).length;
const replyPosts = (token) => fake.posts.filter((r) => /\/messages(\/[^/]+\/reply)?$/u.test(r.p) && r.method === "POST" && r.body.includes(token)).length;

const feishuLog = () => logMatches(/feishu\[|firsttext-e2e|dispatch complete|ingress/u).map((l) => redact(l.slice(14)).slice(0, 300));
// Handler receipt per message: V's [firsttext-e2e.1] receivedAtMs, else the k-th "received message … in <chat>" line.
function receivedAt(id, order) {
  const ft = firsttext(id)[0]?.receivedAtMs;
  if (ft) return { at: ft, from: "firsttext" };
  const recv = lines.filter((l) => l.includes(`received message from ${ALICE} in ${GROUP}`));
  const line = recv[order];
  return line ? { at: Number(line.slice(0, 13)), from: "received-line" } : null;
}
async function warmUp() {
  const w = addMessage({ id: "om_lane_w1", chat: GROUP, chatType: "group", text: ask("W1") });
  push(w);
  const ok = await waitFor("warm-up reply", () => tokenHits("W1") > 0, 180_000);
  await sleep(5000);
  step("warm-up", { ok, hits: tokenHits("W1"), firsttext: firsttext("om_lane_w1").length, feishuLog: feishuLog().slice(-12) });
  assert(ok, `warm-up turn did not reply\n${redact(lines.slice(-80).join("\n"))}`);
  await sleep(5000);
}

async function scenarioLane() {
  await warmUp();
  const plan = [
    { id: "om_lane_l0", token: "L0", delayMs: 0, text: RUNTIME === "vds"
      ? `请在 shell 里执行这条命令：sleep ${SLEEP_S}; echo L0-done 。一直等到它输出 L0-done 为止（命令没结束就继续等，不要中途回复、不要做别的事），结束后只回复：完成 L0`
      : `请用 exec 工具在前台执行这条命令：sleep ${SLEEP_S}; echo L0-done 。把 timeout 设为 ${SLEEP_S + 120} 秒，不要后台运行，不要轮询，命令结束后只回复：完成 L0` },
    { id: "om_lane_l1", token: "L1", delayMs: 1500, text: ask("L1") },
    { id: "om_lane_l2", token: "L2", delayMs: 20_000, text: ask("L2") },
    { id: "om_lane_l3", token: "L3", delayMs: 20_000, text: ask("L3") },
    { id: "om_lane_l4", token: "L4", delayMs: 20_000, text: ask("L4") },
  ];
  const sent = {};
  for (const m of plan) {
    await sleep(m.delayMs);
    const msg = addMessage({ id: m.id, chat: GROUP, chatType: "group", text: m.text });
    push(msg);
    sent[m.id] = msg.at;
    step(`sent ${m.token}`);
  }
  const done = await waitFor("every message answered", () => plan.every((m) => tokenHits(m.token) > 0), (SLEEP_S + 240) * 1000);
  await sleep(15_000); // late duplicates, retries
  const rows = plan.map((m, k) => {
    const ft = firsttext(m.id);
    const recv = receivedAt(m.id, k + 1); // +1: the warm-up message came first
    const receivedAt_ = recv?.at ?? null;
    const reactions = fake.reactions.filter((r) => r.to === m.id);
    return {
      id: m.id, token: m.token,
      receivedAfterSec: receivedAt_ ? Math.round((receivedAt_ - sent[m.id]) / 100) / 10 : null,
      receivedFrom: recv?.from ?? null,
      firsttextRecords: ft.length,
      finalCounts: ft.map((r) => r.finalCount),
      reactions: reactions.map((r) => ({ emoji: r.emoji ?? null, afterSec: Math.round((r.at - sent[m.id]) / 100) / 10 })),
      tokenHits: tokenHits(m.token), replyPosts: replyPosts(m.token),
    };
  });
  evidence.messages = rows;
  evidence.done = done;
  step("result", { done, rows });
  const queued = rows.filter((r) => r.token !== "L0");
  const laneLog = logMatches(/queued behind active work|dropping (inflight|processed|tombstoned)|adoption stalled|keeping for retry|handler.?timeout|steer/iu).slice(0, 60).map((l) => redact(l.slice(14)).slice(0, 400));
  evidence.laneLog = laneLog;
  const lostOrDropped = logMatches(/dropping inflight/u).length;
  evidence.inflightDrops = lostOrDropped;
  check("L0 ran a long turn (its reply came after the sleep)", (() => { const at = fake.posts.find((r) => r.body.includes("完成 L0"))?.at; return at && at - sent.om_lane_l0 >= SLEEP_S * 1000 * 0.9; })());
  if (PHASE === "patched") {
    check("L2..L4 received within 10 s while L0 runs", rows.filter((r) => ["L2", "L3", "L4"].includes(r.token)).every((r) => r.receivedAfterSec !== null && r.receivedAfterSec <= 10), { rows: queued.map((r) => [r.token, r.receivedAfterSec]) });
    check("every queued message got a visible OnIt receipt or was steered into the running turn", queued.every((r) => r.reactions.some((x) => x.emoji === "OnIt") || r.tokenHits > 0 && r.receivedAfterSec <= 10), { rows: queued.map((r) => [r.token, r.reactions]) });
    check("no message lost (each token answered)", rows.every((r) => r.tokenHits > 0), { rows: rows.map((r) => [r.token, r.tokenHits]) });
    check("no inflight drop", lostOrDropped === 0, { lostOrDropped });
    check("no duplicate reply posts", rows.every((r) => r.replyPosts <= 1), { rows: rows.map((r) => [r.token, r.replyPosts]) });
  } else {
    check("baseline observed (no assertion on behaviour)", true);
  }
}

// ---------------------------------------------------------------- run
let failure;
try {
  await bootGateway("first start");
  await scenarioLane();
} catch (err) {
  failure = redact(err?.stack ?? err);
} finally {
  await stopGateway().catch(() => {});
  server.close();
}
evidence.unknownFeishuCalls = Object.fromEntries(fake.unknown);
evidence.reactionsAll = fake.reactions.map((r) => ({ to: r.to, emoji: r.emoji ?? null, at: Math.round((r.at - T_START) / 1000) }));
evidence.feishuLog = feishuLog().filter((l) => !/card-phase/u.test(l)).slice(-60);
// What V sent: path and the start of each body (replies, cards, approvals), to see what each turn did.
evidence.outbound = fake.posts.filter((r) => !/reactions/u.test(r.p)).map((r) => ({ at: Math.round((r.at - T_START) / 100) / 10, method: r.method, p: r.p.replace(/card_[\w-]+/gu, "card"), body: r.body.slice(0, 400) }));
evidence.toolLog = logMatches(/exec|approval|tool/iu).filter((l) => !/card-phase/u.test(l)).slice(0, 40).map((l) => redact(l.slice(14)).slice(0, 300));
evidence.errorsLog = logMatches(/feishu.*(error|failed)/iu).slice(-15).map((l) => redact(l.slice(14)).slice(0, 400));
evidence.turnErrorLog = logMatches(/outcome=error|FailoverError|No API key|api key|401|403|rate limit|model.*(error|failed)|embedded.*(error|failed)/iu).filter((l) => !/card-phase/u.test(l)).slice(0, 12).map((l) => redact(l.slice(14)).slice(0, 600));
if (RUNTIME === "vds") {
  // Proof the turns ran on Codex: rollouts in the candidate codex-home with model_provider deepseek.
  const sessionsDir = path.join(stateDir, "agents", "makaron", "agent", "codex-home", "sessions");
  const rollouts = [];
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/^rollout-.*\.jsonl$/u.test(e.name)) rollouts.push(f); } };
  walk(sessionsDir);
  evidence.vds.rollouts = rollouts.map((f) => {
    const recs = fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const meta = recs.find((r) => r.type === "session_meta")?.payload ?? {};
    const models = [...new Set(recs.filter((r) => r.type === "turn_context").map((r) => r.payload?.model))];
    const calls = recs.filter((r) => r.type === "response_item" && /call$/u.test(r.payload?.type ?? "")).map((r) => r.payload?.name ?? r.payload?.type);
    return { file: path.basename(f), modelProvider: meta.model_provider ?? null, models, turns: recs.filter((r) => r.type === "turn_context").length, calls: calls.slice(0, 20) };
  });
  evidence.vds.harnessLog = logMatches(/codex|harness/iu).filter((l) => !/card-phase/u.test(l)).slice(0, 25).map((l) => redact(l.slice(14)).slice(0, 300));
  check("turns ran on the codex runtime with DeepSeek (rollouts with model_provider deepseek)", evidence.vds.rollouts.some((r) => r.modelProvider === "deepseek"), { rollouts: evidence.vds.rollouts.length });
}
evidence.failure = failure ?? null;
evidence.ok = !failure && evidence.checks.length > 0 && evidence.checks.every((c) => c.ok);
console.log(JSON.stringify(evidence, null, 1));
// A second copy outside the run directory (removed after the run), so the result survives a dropped ssh session.
try {
  const dir = "/var/tmp/feishu-lane-release";
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, `${new Date(T_START).toISOString().replace(/[:.]/gu, "-")}-${RUNTIME}-${PHASE}-${SLEEP_S}s.json`), JSON.stringify(evidence, null, 1), { mode: 0o600 });
} catch {}
process.exitCode = evidence.ok ? 0 : 1;
