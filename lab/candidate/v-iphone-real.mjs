// Candidate with Tianyi's real iPhone (12-10): the same three parts as v-iphone-node.mjs (a private
// Gateway with the node tool guard, the v-iphone service, a real `openclaw node run` with server
// "iphone"), but no fake phone. The phone dials a temporary quick tunnel to this candidate's service
// (Tianyi approved it for VLab 12-10; it ends with the run). Feishu is the local mock: nothing is sent
// to a real chat. It stays up and takes commands, so the owner's turns can be driven and timed while
// Tianyi changes things on the phone (Poki versions, the lock screen).
//
// Control directory IPH_CONTROL_DIR (default /tmp/iph-real, 700, the candidate's user):
//   status.json        tunnel URL, phone connected, node tools, Gateway pid (refreshed every 2 s)
//   connector.json     {"phones":[{owner,label,secretHash}]} written by the operator (connector-entry.mjs);
//                      read again on change, so the phone is accepted without a restart
//   cmd-<id>.json      a command; the answer goes to res-<id>.json:
//     {"type":"logs","match":"regex","max":40}  matching lines of the candidate's file logs
//     {"type":"turn","text":"…","timeoutMs":900000,"reset":true}  owner DM turn, timed: the reply and a
//                      timeline of tool calls/results (relative ms), plus the service's per-call timings
//     {"type":"invoke","name":"iphone_look","args":{}}           direct tools.invoke as the owner's session
//     {"type":"model","model":"deepseek/deepseek-flash"}          the owner DM's model
//     {"type":"stop"}
//   timings/           the service's per-call records (status and ms only)
// IPH_MAX_HOURS (default 8) bounds the run.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import * as S from "./inter-session-support.mjs";

const { dmKey, sleep, redact } = S;
const CONTROL = process.env.IPH_CONTROL_DIR || "/tmp/iph-real";
const MAX_MS = Number(process.env.IPH_MAX_HOURS || 8) * 3_600_000;
const HARNESS = process.env.IPH_HARNESS ?? "worker";
const SERVER = "iphone";
const TOOLS = ["look", "do", "skills", "ask_poki"].map((t) => `${SERVER}_${t}`);
const t0Run = Date.now();
const log = [];
const note = (s) => { log.push(`${new Date().toISOString()} ${s}`); if (log.length > 400) log.shift(); };

// A restart keeps the phone the operator already entered (connector.json): the relay address may change,
// the agent does not. Everything else in the control directory is from the last run and goes.
const connectorFile = path.join(CONTROL, "connector.json");
fs.mkdirSync(CONTROL, { recursive: true, mode: 0o700 });
fs.chmodSync(CONTROL, 0o700);
for (const f of fs.readdirSync(CONTROL)) if (f !== "connector.json") fs.rmSync(path.join(CONTROL, f), { recursive: true, force: true });
fs.mkdirSync(path.join(CONTROL, "timings"), { mode: 0o700 });
if (!fs.existsSync(connectorFile)) fs.writeFileSync(connectorFile, JSON.stringify({ phones: [] }), { mode: 0o600 });

// Only the opt-in private candidate can share its *own* loopback RPC with a
// separate voice process. Never reuse the token from a reference deployment.
const personal = Boolean(process.env.IPH_OWNER_REQUEST_KEY);
const voiceConfig = "voice-gateway.private.json";
if (personal) {
  const conf = process.env.OPENCLAW_CONFIG_PATH;
  assert(process.env.VLAB_CANDIDATE_RUNTIME && process.env.IPH_CONTROL_DIR && conf);
  const c = JSON.parse(fs.readFileSync(conf, "utf8"));
  assert(Number.isInteger(c.gateway?.port) && c.gateway.port > 0);
  c.gateway.auth = { mode: "token", token: crypto.randomBytes(32).toString("hex") };
  fs.writeFileSync(conf, JSON.stringify(c), { mode: 0o600 });
}
const cand = await S.prepareCandidate({ harness: HARNESS, plugin: "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false;
const runtime = cand.runtime;
const guardDir = path.join(runtime, "extensions", "v-node-tool-guard");
const app = path.join(runtime, "v-iphone");
assert(fs.existsSync(path.join(guardDir, "index.js")), "the guard is in the release (#760)");
assert(fs.existsSync(path.join(app, "mcp", "server.mjs")) && fs.existsSync(path.join(app, "service", "server.mjs")), "map apps/v-iphone/{core,mcp,service} to v-iphone/");
fs.mkdirSync(path.join(app, "service", "node_modules"), { recursive: true });
fs.rmSync(path.join(app, "service", "node_modules", "ws"), { force: true, recursive: true });
fs.symlinkSync(path.join(runtime, "openclaw", "node_modules", "ws"), path.join(app, "service", "node_modules", "ws"));

const zr = path.join(cand.data, "viphone");
fs.rmSync(zr, { recursive: true, force: true });
for (const d of ["node-state", "service", "tunnel"]) fs.mkdirSync(path.join(zr, d), { recursive: true, mode: 0o700 });
const policyFile = path.join(zr, "node-tool-policy.json");
fs.writeFileSync(policyFile, JSON.stringify({ directOnlyArgs: { "iphone_*": ["holder", "details"] } }, null, 2));
const guardEntry = { enabled: true, config: { owners: [`feishu:${S.OWNER}`], policyFile, allNodeTools: true } };
function wire(cfg) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  cfg.plugins.load.paths = [...(cfg.plugins.load.paths ?? []).filter((p) => !p.endsWith("/v-node-tool-guard")), guardDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-node-tool-guard")) cfg.plugins.allow.push("v-node-tool-guard");
  cfg.plugins.entries ??= {};
  cfg.plugins.entries["v-node-tool-guard"] = structuredClone(guardEntry);
}
const config = JSON.parse(fs.readFileSync(cand.configPath, "utf8"));
wire(config);
config.gateway.nodes = { ...(config.gateway.nodes ?? {}), pairing: { ...(config.gateway.nodes?.pairing ?? {}), sshVerify: false, autoApproveCidrs: ["127.0.0.1/32", "::1/128"] } };
fs.writeFileSync(cand.configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
const workerConfigPath = config.plugins.entries["vlab-agent-worker-isolation"]?.config?.workerConfigPath;
if (workerConfigPath) {
  const workerConfig = JSON.parse(fs.readFileSync(workerConfigPath, "utf8"));
  wire(workerConfig);
  fs.writeFileSync(workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
}

// ------------------------------------------------------------------ service, tunnel, node
const tokenFile = path.join(zr, "service", "token");
const token = crypto.randomBytes(32).toString("hex");
S.addSecret(token);
fs.writeFileSync(tokenFile, token, { mode: 0o600 });
const servicePort = await S.freePort({ exclude: [cand.port, cand.webhook.port] });
const endpoint = `http://127.0.0.1:${servicePort}/internal/iphone-request`;
const serviceLines = [];
let phone = { connected: false, app: null, since: null };
let service = null;
function startService() {
  service = spawn(process.execPath, [path.join(app, "service", "server.mjs")], {
    env: { PATH: process.env.PATH, HOME: zr, V_IPHONE_PORT: String(servicePort), V_IPHONE_CONNECTOR_FILE: connectorFile, V_IPHONE_OWNER: "tianyi", V_IPHONE_OWNER_REQUEST_KEY: process.env.IPH_OWNER_REQUEST_KEY, V_IPHONE_TOKEN_FILE: tokenFile, V_IPHONE_LOG_DIR: path.join(CONTROL, "timings") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [service.stdout, service.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (c) => {
      for (const line of c.split(/\r?\n/u).filter(Boolean)) {
        serviceLines.push({ at: Date.now(), line });
        try { const j = JSON.parse(line); if (j.type === "iphone.relay") { phone = { connected: j.connected, app: j.app ?? phone.app, since: Date.now(), reason: j.reason ?? null }; note(`phone ${j.connected ? "connected" : "disconnected"} ${j.app ?? ""} ${j.reason ?? ""}`); } } catch { /* not JSON */ }
      }
      if (serviceLines.length > 2000) serviceLines.splice(0, 1000);
    });
  }
  service.on("exit", (code) => note(`service exited ${code}`));
}

let tunnelUrl = null;
let tunnel = null;
function startTunnel() {
  tunnel = spawn(process.env.IPH_CLOUDFLARED || "/usr/local/bin/cloudflared", ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${servicePort}`], {
    env: { PATH: process.env.PATH, HOME: path.join(zr, "tunnel") }, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [tunnel.stdout, tunnel.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (c) => { const m = c.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/u); if (m && !tunnelUrl) { tunnelUrl = m[0]; note(`tunnel ${tunnelUrl}`); } });
  }
  tunnel.on("exit", (code) => { note(`tunnel exited ${code}`); });
}

const nodeConfigPath = path.join(zr, "node-openclaw.json");
fs.writeFileSync(nodeConfigPath, JSON.stringify({ browser: { enabled: false }, nodeHost: { browserProxy: { enabled: false }, mcp: { servers: { [SERVER]: {
  enabled: true, transport: "stdio", command: process.execPath, args: [path.join(app, "mcp", "server.mjs")],
  env: { V_IPHONE_ENDPOINT: endpoint, V_IPHONE_TOKEN_FILE: tokenFile }, connectionTimeoutMs: 10_000, requestTimeoutMs: 330_000,
} } } } }, null, 2), { mode: 0o600 });
const nodeLines = [];
let node = null;
function startNode() {
  node = spawn(process.execPath, [path.join(cand.dist, "index.js"), "node", "run", "--host", "127.0.0.1", "--port", String(cand.port), "--display-name", "V Tool Node"], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OPENCLAW_") && !k.startsWith("VLAB_") && k !== "NODE_OPTIONS")),
      OPENCLAW_CONFIG_PATH: nodeConfigPath, OPENCLAW_STATE_DIR: path.join(zr, "node-state"), OPENCLAW_GATEWAY_TOKEN: cand.gatewayToken, HOME: zr,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [node.stdout, node.stderr]) { s.setEncoding("utf8"); s.on("data", (c) => { for (const line of c.split(/\r?\n/u).filter(Boolean)) nodeLines.push(line); if (nodeLines.length > 400) nodeLines.splice(0, 200); }); }
}
const approved = new Set();
let toolsSeen = [];
async function nodeTools() {
  const listed = await cand.rpc("node.list", {}).catch(() => null);
  const entry = listed?.nodes?.find((n) => n.displayName === "V Tool Node" && n.connected);
  if (entry?.pendingRequestId && !approved.has(entry.pendingRequestId)) {
    approved.add(entry.pendingRequestId);
    await cand.rpc("node.pair.approve", { requestId: entry.pendingRequestId }).catch((e) => note(`approve: ${e.message}`));
  }
  toolsSeen = (entry?.nodePluginTools ?? []).map((t) => t.name).sort();
  return toolsSeen;
}

// ------------------------------------------------------------------ commands
let model = cand.model;
const writeJson = (file, value) => fs.writeFileSync(path.join(CONTROL, file), `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 });
function status() {
  writeJson("status.json", {
    at: new Date().toISOString(), upMinutes: Math.round((Date.now() - t0Run) / 60000), tunnel: tunnelUrl, servicePort,
    phone, gateway: { pid: cand.gateway?.pid ?? null, alive: cand.gateway ? cand.gateway.exitCode === null : false }, model,
    node: { alive: node ? node.exitCode === null : false, tools: toolsSeen }, log: log.slice(-30),
  });
}
const short = (v, n = 240) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > n ? `${s.slice(0, n)}…` : s; };

async function invoke(name, args) {
  const t = performance.now();
  try {
    const res = await cand.rpc("tools.invoke", { agentId: "makaron", sessionKey: dmKey(), name, args }, 360_000);
    const out = res?.output ?? res?.result ?? null;
    return { wallMs: Math.round(performance.now() - t), ok: res?.ok, text: out?.content?.map((c) => c.text).join("\n") ?? "", details: out?.details?.structuredContent ?? null, error: res?.ok === false ? res?.error ?? res : null };
  } catch (e) { return { wallMs: Math.round(performance.now() - t), error: redact(String(e?.message ?? e)).slice(0, 400) }; }
}

async function turn({ text, timeoutMs = 900_000, reset = true }) {
  if (reset) {
    // Not sessions.reset: on 9.1 in VLab it leaves a transcript without a session header, and every later
    // turn then fails with "Persisted legacy session transcripts require doctor/import migration".
    const r = await cand.rpc("sessions.delete", { key: dmKey(), agentId: "makaron", deleteTranscript: true }).then(() => "fresh session", (e) => `delete failed: ${redact(e.message).slice(0, 160)}`);
    note(r);
    await cand.ensureSession(dmKey(), { model });
  }
  const serviceMark = serviceLines.length;
  const ev = await cand.dm(text);
  const since = ev.at;
  let last = [];
  let done = null;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const h = await cand.history(dmKey(), 200);
    if (Array.isArray(h)) {
      last = h.filter((m) => (m.atMs ?? 0) >= since - 2000);
      // The turn is over when the newest message is the assistant's text with no tool call after it, and
      // nothing new has come for 20 s (a turn can say something, then keep going).
      const tail = last.at(-1);
      if (tail?.role === "assistant" && tail.text && !(tail.tools ?? []).length && Date.now() - (tail.atMs ?? 0) > 20_000) { done = tail; break; }
    }
    await sleep(3000);
  }
  const timeline = last.map((m) => ({
    t: Math.round(((m.atMs ?? since) - since) / 100) / 10,
    role: m.role,
    ...(m.tools?.length ? { calls: m.tools.map((x) => `${x.name} ${short(x.arguments ?? x.args ?? "", 300)}`) } : {}),
    ...(m.role === "toolResult" ? { tool: m.toolName, result: short(m.text, 300) } : {}),
    ...(m.role === "assistant" && m.text ? { text: short(m.text, 600) } : {}),
  }));
  const phoneCalls = serviceLines.slice(serviceMark).map((x) => { try { const j = JSON.parse(x.line); return j.type === "iphone.task" ? { t: Math.round((x.at - since) / 100) / 10, task: j.task, status: j.status, ms: j.totalMs, pokiCalls: j.pokiCalls, waits: j.waits } : null; } catch { return null; } }).filter(Boolean);
  const entry = await cand.sessionEntry(dmKey()).catch(() => null);
  return { finished: Boolean(done), totalS: done ? Math.round(((done.atMs ?? Date.now()) - since) / 100) / 10 : null, reply: done?.text ?? null, model: entry?.model ?? null, harness: entry?.agentHarnessId ?? null, phoneCalls, timeline };
}

async function handle(cmd) {
  if (cmd.type === "turn") return turn(cmd);
  if (cmd.type === "invoke") return invoke(cmd.name, cmd.args ?? {});
  if (cmd.type === "model") { model = cmd.model; return cand.ensureSession(dmKey(), { model }); }
  if (cmd.type === "logs") return { lines: cand.fileLogGrep(new RegExp(cmd.match || "error|fail", "iu"), cmd.max ?? 40) };
  if (cmd.type === "stop") return { stopping: true };
  return { error: `unknown command ${cmd.type}` };
}

// ------------------------------------------------------------------ run
const summary = { kind: "v-iphone-real", harness: HARNESS, startedAt: new Date(t0Run).toISOString() };
let stopping = false;
try {
  startService();
  await S.until(async () => serviceLines.some((l) => l.line.includes("iphone.listen")), { timeoutMs: 15_000, intervalMs: 100, label: "v-iphone service listening" });
  startTunnel();
  await S.until(async () => tunnelUrl, { timeoutMs: 60_000, intervalMs: 250, label: "quick tunnel URL" });
  status();
  const started = await cand.start();
  summary.gateway = { readyMs: started.readyMs, pid: started.pid };
  await cand.ensureSession(dmKey(), { model });
  startNode();
  await S.until(async () => TOOLS.every((n) => toolsSeen.includes(n)) || (await nodeTools(), TOOLS.every((n) => toolsSeen.includes(n))), { timeoutMs: 240_000, intervalMs: 200, label: "node tools" });
  if (personal) writeJson(voiceConfig, {
    gateway: { port: cand.port, auth: { mode: "token", token: cand.gatewayToken } },
    channels: { feishu: { enabled: false } },
    ownerSession: dmKey(),
  });
  note("ready");
  let lastStatus = 0;
  while (!stopping && Date.now() - t0Run < MAX_MS) {
    if (Date.now() - lastStatus > 2000) { if (node.exitCode !== null) { note(`node exited ${node.exitCode}; restarting`); startNode(); } await nodeTools(); status(); lastStatus = Date.now(); }
    const cmds = fs.readdirSync(CONTROL).filter((f) => /^cmd-[\w.-]+\.json$/u.test(f)).sort();
    for (const f of cmds) {
      const id = f.slice(4, -5);
      let cmd;
      try { cmd = JSON.parse(fs.readFileSync(path.join(CONTROL, f), "utf8")); } catch (e) { writeJson(`res-${id}.json`, { error: `bad command: ${e.message}` }); fs.rmSync(path.join(CONTROL, f)); continue; }
      fs.rmSync(path.join(CONTROL, f));
      note(`command ${id} ${cmd.type}`);
      writeJson(`res-${id}.json`, { running: true, startedAt: new Date().toISOString() });
      status();
      const startedAt = new Date().toISOString();
      const result = await handle(cmd).catch((e) => ({ error: redact(String(e?.stack ?? e)).slice(0, 1500) }));
      writeJson(`res-${id}.json`, { startedAt, finishedAt: new Date().toISOString(), result });
      if (cmd.type === "stop") stopping = true;
    }
    await sleep(500);
  }
  summary.verdict = "stopped";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.nodeTail = nodeLines.slice(-20);
  summary.serviceTail = serviceLines.slice(-10).map((x) => x.line);
  process.exitCode = 1;
} finally {
  if (personal) fs.rmSync(path.join(CONTROL, voiceConfig), { force: true });
  summary.log = log.slice(-60);
  try { status(); } catch { /* gone */ }
  for (const p of [node, tunnel, service]) { try { p?.kill("SIGTERM"); } catch { /* gone */ } }
  await sleep(1500);
  console.log(JSON.stringify(summary, null, 1));
  await cand.stop();
  await cand.cleanup();
}
