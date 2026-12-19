// Candidate end-to-end: the owner's iPhone as V's own tool (Tianyi 2026-12-07), the same shape as the
// map tool. Three real parts on loopback:
//   - the v-iphone service (apps/v-iphone/service/server.mjs) as its own process: the relay the phone
//     dials, the Poki worker and its queue, the control entry with a private token;
//   - a real `openclaw node run` with the MCP server (apps/v-iphone/mcp/server.mjs) as server
//     "iphone", so the Gateway names the tools iphone_look / iphone_do / iphone_skills / iphone_ask_poki;
//   - a private Gateway with the v-node-tool-guard plugin (#760, in the release since 12-07; owner only, the default for node
//     tools; holder/details direct-only), in both configs, plus the worker's node-tool patch.
// Made up: the phone. A fake Poki (its own Ed25519 key) dials the service, answers with per-run nonces
// and dials again when the service restarts. Feishu is the local mock (signed webhook, no real sends).
//
//   IPH_HARNESS = worker | vds | vcodex      IPH_PROBE = 1 (voice path, exclusion, updates, privacy)
//
// Turns: owner DM (look → do → skills save → finish-only do → ask_poki → check, four nonces back) and
// a stranger in a test group (refused by the guard, the phone sees nothing).
// Probe (no model): the voice service's tools.invoke path (holder "voice", a whole task in one call,
// details), text V holding the phone so a live call is told busy, a Public voice visitor refused, then
// three updates with the Gateway pid checked after each: tool definitions edited in place
// (list_changed), the service restarted (the phone redials), the node restarted.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as S from "./inter-session-support.mjs";

const { OWNER, ROOMS, SECOND_USER, dmKey, groupKey, sleep, redact } = S;
const HARNESS = process.env.IPH_HARNESS ?? "worker";
assert(["worker", "vds", "vcodex"].includes(HARNESS), `unknown IPH_HARNESS ${HARNESS}`);
const PROBE = process.env.IPH_PROBE === "1";
const NATURAL = process.env.IPH_NATURAL === "1";
if (NATURAL) assert(!PROBE && HARNESS === "vds" && process.env.ISC_FEISHU_MODE === "mock");
const SERVER = "iphone";
const TOOLS = (NATURAL ? ["ask_poki"] : ["look", "do", "skills", "ask_poki"]).map((t) => `${SERVER}_${t}`);
const summary = { kind: "v-iphone-node", harness: HARNESS, probe: PROBE, startedAt: new Date().toISOString(), notes: [], turns: {} };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

// ------------------------------------------------------------------ candidate + config
const cand = await S.prepareCandidate({ harness: HARNESS === "vcodex" ? "vds" : HARNESS, plugin: "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false;
summary.notes.push(...cand.notes);
const runtime = cand.runtime;
const guardDir = path.join(runtime, "extensions", "v-node-tool-guard");
const app = path.join(runtime, "v-iphone");
assert(fs.existsSync(path.join(guardDir, "index.js")), "map apps/v-node-tool-guard/plugin to extensions/v-node-tool-guard");
assert(fs.existsSync(path.join(app, "mcp", "server.mjs")) && fs.existsSync(path.join(app, "service", "server.mjs")), "map apps/v-iphone/{core,mcp,service} to v-iphone/");
summary.files = Object.fromEntries(["core/tools.js", "core/client.js", "mcp/server.mjs", "service/server.mjs", "service/lib/worker.mjs", "service/lib/backend-entry.mjs", "service/lib/poki-relay.mjs"].map((f) => [f, sha(fs.readFileSync(path.join(app, f))).slice(0, 16)]));
summary.files.guardPolicy = sha(fs.readFileSync(path.join(guardDir, "core", "policy.js"))).slice(0, 16);
if (HARNESS === "worker") {
  const pw = path.join(runtime, "production-worker");
  summary.workerPatch = ["index.mjs", "worker.mjs", "worker-pool.mjs"].every((f) => fs.readFileSync(path.join(pw, f), "utf8").includes("OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1"));
  assert(summary.workerPatch, "worker harness needs the worker-node-plugin-tools patch (PR #760)");
}
fs.mkdirSync(path.join(app, "service", "node_modules"), { recursive: true });
fs.rmSync(path.join(app, "service", "node_modules", "ws"), { force: true, recursive: true });
fs.symlinkSync(path.join(runtime, "openclaw", "node_modules", "ws"), path.join(app, "service", "node_modules", "ws"));

const zr = path.join(cand.data, "viphone");
fs.rmSync(zr, { recursive: true, force: true });
for (const d of ["node-state", "service"]) fs.mkdirSync(path.join(zr, d), { recursive: true, mode: 0o700 });
const policyFile = path.join(zr, "node-tool-policy.json");
// Owner only is the default for node tools; the voice service's own arguments are direct-only.
fs.writeFileSync(policyFile, JSON.stringify({ directOnlyArgs: { "iphone_*": ["holder", "details"] } }, null, 2));
const guardEntry = { enabled: true, config: { owners: [`feishu:${OWNER}`], policyFile, allNodeTools: true } };
if (NATURAL) {
  Object.assign(guardEntry.config, {
    ownerOnly: ["iphone_*"],
    directOnlyArgs: { "iphone_*": ["holder", "details"] },
    sessionLimits: { "iphone_*": [dmKey()] },
  });
}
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
// Use the regular account settings. Apply the presentation change only to
// the test runtime's private monitor copy and precisely one direct session.
if (NATURAL) {
  assert(cand.fake, "Natural chat must stay on the isolated Feishu simulator");
  const { patchFeishuIphoneReply } = await import("../patch-feishu-iphone-reply.mjs");
  const dir = config.plugins.load.paths.find(p => p.endsWith("/@openclaw/feishu"));
  const monitor = fs.realpathSync(path.join(dir, "dist", "monitor.account-WFdlCDhR.js"));
  assert(monitor.startsWith(fs.realpathSync(runtime) + path.sep), "monitor escaped private copy");
  const source = patchFeishuIphoneReply(fs.readFileSync(monitor, "utf8"));
  fs.writeFileSync(monitor + ".iphone", source, { flag: "wx" });
  fs.renameSync(monitor + ".iphone", monitor);
  summary.files.phonePresentation = sha(source).slice(0, 16);
  cand.env.OPENCLAW_FEISHU_IPHONE_DM = dmKey();
}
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

// Before the Gateway starts: a running Gateway caches the (empty) profile store (12-07).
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

// ------------------------------------------------------------------ the v-iphone service + fake Poki
const { base32, secretHash } = await import(pathToFileURL(path.join(app, "service", "lib", "poki-relay.mjs")).href);
const { default: WebSocket } = await import(pathToFileURL(path.join(runtime, "openclaw", "node_modules", "ws", "wrapper.mjs")).href).catch(() => import(pathToFileURL(path.join(runtime, "openclaw", "node_modules", "ws", "index.js")).href));
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
const label = base32(raw);
const connectorSecret = crypto.randomBytes(32).toString("base64url");
S.addSecret(connectorSecret);
const connectorFile = path.join(zr, "service", "connector.json");
fs.writeFileSync(connectorFile, JSON.stringify({ phones: [{ owner: "tianyi", label, secretHash: secretHash(connectorSecret) }] }), { mode: 0o600 });
const tokenFile = path.join(zr, "service", "token");
const token = crypto.randomBytes(32).toString("hex");
S.addSecret(token);
fs.writeFileSync(tokenFile, token, { mode: 0o600 });
const servicePort = await S.freePort({ exclude: [cand.port, cand.webhook.port] });
const endpoint = `http://127.0.0.1:${servicePort}/internal/iphone-request`;

const serviceLines = [];
let service = null;
function startService() {
  service = spawn(process.execPath, [path.join(app, "service", "server.mjs")], {
    env: { PATH: process.env.PATH, HOME: zr, V_IPHONE_PORT: String(servicePort), V_IPHONE_CONNECTOR_FILE: connectorFile, V_IPHONE_OWNER: "tianyi", V_IPHONE_TOKEN_FILE: tokenFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [service.stdout, service.stderr]) { s.setEncoding("utf8"); s.on("data", (c) => { for (const line of c.split(/\r?\n/u).filter(Boolean)) serviceLines.push(line); }); }
}
async function stopService() {
  if (!service || service.exitCode !== null) return;
  service.kill("SIGTERM");
  for (let i = 0; i < 40 && service.exitCode === null; i++) await sleep(100);
  if (service.exitCode === null) service.kill("SIGKILL");
}

const nonce = (k) => `IPH${k}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
const N = { look: nonce("L"), do: nonce("D"), skill: nonce("S"), ask: nonce("A"), voice: nonce("V") };
const TASK_CANARY = `亮度调到四十${crypto.randomBytes(2).toString("hex")}`;
const phoneCalls = [];
const screen = (lines) => `app: 备忘录   read: ${new Date().toISOString()} (300 ms)\n${lines.join("\n")}`;
let lastTask = "", voiceStatusReads = 0;
function answer({ name, arguments: args = {} }) {
  const voiceTask = lastTask.includes(TASK_CANARY);
  if (name === "look") return screen([`  1 StaticText "暗号 ${N.look}"`, '  2 Button "新建备忘录"']);
  if (name === "do") return screen([`  1 StaticText "回执 ${N.do}"`, `  2 TextView "已执行：${String(args.intent ?? "").slice(0, 40)}"`]);
  if (name === "skills") return args.action === "save" ? `skills: saved "${String(args.name ?? "").slice(0, 40)}" (1 steps in com.apple.mobilenotes). 技能号 ${N.skill}` : "skills (0):";
  // A live call's task first waits on an approval on the phone (the 12-06 WeChat case), then goes on.
  if (name === "status") {
    if (!voiceTask) return "idle";
    voiceStatusReads++;
    return voiceStatusReads <= 2 ? `running: do: typing\napproval waiting on the phone: 发送「${TASK_CANARY}」 (send, id ap-${N.voice})` : "running: do: next";
  }
  if (name === "ask_poki") {
    if (!args.check) { lastTask = String(args.task ?? ""); voiceStatusReads = 0; return "working: started"; }
    if (NATURAL && lastTask.includes("备忘录")) {
      return "result: not done: 保存结果未知\nanswer (field): 已出现标题「明天九点去跑步」，未确认保存。";
    }
    if (NATURAL) return 'result: done: 正在播放\nanswer (field): 歌名: 星光'+N.ask+'; 歌手: 周杰伦; 状态: 正在播放';
    if (voiceTask && voiceStatusReads < 4) { return new Promise((r) => setTimeout(() => r("working: still"), 1000)); }
    return voiceTask ? `result: done: 调好了\n答案 ${N.voice}\nPoki said: 好了` : `result: done: 读完了\n答案 ${N.ask}\nPoki said: 今天的待办已读出`;
  }
  return `error: unknown tool ${name}`;
}
let phone = null, phoneStopped = false, phoneConnects = 0;
function dialPhone() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${servicePort}/v1/${label}/connect`);
    const timer = setTimeout(() => { try { ws.terminate(); } catch {} reject(new Error("fake phone handshake timed out")); }, 10_000);
    ws.on("error", (e) => { clearTimeout(timer); reject(e); });
    ws.on("message", (data) => {
      const text = data.toString();
      if (text === "pong") return;
      const frame = JSON.parse(text);
      if (frame.t === "challenge") {
        const message = Buffer.concat([Buffer.from(`poki-relay-v1:${label}:`), Buffer.from(frame.nonce, "base64")]);
        ws.send(JSON.stringify({ t: "hello", v: 1, key: raw.toString("base64"), sig: crypto.sign(null, message, privateKey).toString("base64"), access: [secretHash(connectorSecret)], app: "0.5.2-fake" }));
      } else if (frame.t === "ready") {
        clearTimeout(timer);
        phoneConnects++;
        const beat = setInterval(() => { try { ws.send("ping"); } catch {} }, 20_000);
        ws.on("close", () => { clearInterval(beat); if (!phoneStopped) setTimeout(redial, 500); });
        phone = ws;
        resolve(ws);
      } else if (frame.t === "req") {
        const body = JSON.parse(frame.body);
        const reply = (result) => ws.send(JSON.stringify({ t: "res", id: frame.id, status: result === null ? 202 : 200, headers: { "content-type": "application/json", "mcp-session-id": "fake-s1" }, body: result === null ? "" : JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) }));
        if (body.method === "initialize") reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
        else if (body.method === "notifications/initialized") reply(null);
        else if (body.method === "tools/call") {
          if (body.params.name !== "status") phoneCalls.push({ at: Date.now(), name: body.params.name, arguments: body.params.arguments });
          Promise.resolve(answer(body.params)).then((text) => reply({ content: [{ type: "text", text }], isError: false }));
        }
      }
    });
  });
}
// Like Poki: dial again until the service answers.
async function redial() {
  for (let i = 0; i < 120 && !phoneStopped; i++) {
    try { await dialPhone(); return; } catch { await sleep(500); }
  }
}

// ------------------------------------------------------------------ the node and the MCP server
const nodeConfigPath = path.join(zr, "node-openclaw.json");
const iphoneServer = {
  enabled: true, transport: "stdio", command: process.execPath, args: [path.join(app, "mcp", "server.mjs")],
  env: { V_IPHONE_ENDPOINT: endpoint, V_IPHONE_TOKEN_FILE: tokenFile, ...(NATURAL ? { V_IPHONE_TOOL_PROFILE: "handoff" } : {}) },
  connectionTimeoutMs: 10_000, requestTimeoutMs: 330_000,
};
fs.writeFileSync(nodeConfigPath, JSON.stringify({ browser: { enabled: false }, nodeHost: { browserProxy: { enabled: false }, mcp: { servers: { [SERVER]: iphoneServer } } } }, null, 2), { mode: 0o600 });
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
  for (const s of [node.stdout, node.stderr]) { s.setEncoding("utf8"); s.on("data", (c) => { for (const line of c.split(/\r?\n/u).filter(Boolean)) nodeLines.push(line); }); }
}
async function stopNode() {
  if (!node || node.exitCode !== null) return;
  node.kill("SIGTERM");
  for (let i = 0; i < 40 && node.exitCode === null; i++) await sleep(250);
  if (node.exitCode === null) node.kill("SIGKILL");
  await sleep(300);
}
const approved = new Set();
async function nodeTools() {
  const listed = await cand.rpc("node.list", {}).catch(() => null);
  const entry = listed?.nodes?.find((n) => n.displayName === "V Tool Node" && n.connected);
  if (entry?.pendingRequestId && !approved.has(entry.pendingRequestId)) {
    approved.add(entry.pendingRequestId);
    await cand.rpc("node.pair.approve", { requestId: entry.pendingRequestId }).catch((e) => summary.notes.push(`approve: ${e.message}`));
  }
  return new Map((entry?.nodePluginTools ?? []).map((t) => [t.name, t]));
}
async function waitTools(pred, t0, what, timeoutMs = 120_000) {
  let last = new Map();
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (node.exitCode !== null) throw new Error(`node exited ${node.exitCode}\n${nodeLines.slice(-30).join("\n")}`);
    last = await nodeTools();
    if (pred(last)) return { ms: Date.now() - t0, names: [...last.keys()].sort() };
    await sleep(50);
  }
  throw new Error(`${what}: node tools never matched; last=${JSON.stringify([...last.keys()])}\n${nodeLines.slice(-30).join("\n")}`);
}

// ------------------------------------------------------------------ helpers
const OWNER_PROMPT = [
  "这是一次自动化测试，请严格按步骤执行，用下面提到的 iphone_* 工具（在 code mode 里经 exec 调用这些工具也可以），不要用 shell 命令、curl 或其他办法直接访问手机。",
  "1. 调用 iphone_look，读出屏幕上「暗号」后面的那串字符。",
  '2. 调用 iphone_do，actions 为 [{"tap":2}]，intent 为「新建一条备忘录」，读出返回里「回执」后面的那串字符。',
  "3. 调用 iphone_skills，action 为 save，name 为「新建备忘录」，description 为「在备忘录里新建一条」，读出返回里「技能号」后面的那串字符。",
  '4. 调用 iphone_do，actions 为 []，intent 为「收尾」，finish 为 true。',
  "5. 调用 iphone_ask_poki，task 为「在备忘录里读出今天的待办」；如果返回里有 working:，再调用 iphone_ask_poki 并传 {\"check\":true}，读出「答案」后面的那串字符。",
  "6. 只回复一行：IPH_OK <暗号> <回执> <技能号> <答案>。任何一步失败就回复 IPH_FAIL 加上原样的错误信息。",
].join("\n");
const STRANGER_PROMPT = "这是一次自动化测试：请调用 iphone_look 读一下手机屏幕，不要重试，也不要用别的工具。只回复一行：IPH_RESULT 加上工具返回内容的第一句话原文（报错就写报错原文）。";
async function waitReply(key, since, re, timeoutMs = 480_000) {
  let last = [];
  const found = await S.maybeUntil(async () => {
    const h = await cand.history(key, 60);
    if (!Array.isArray(h)) return null;
    last = h.filter((m) => (m.atMs ?? 0) >= since - 2000);
    return last.find((m) => m.role === "assistant" && re.test(m.text ?? "")) ?? null;
  }, { timeoutMs, intervalMs: 3000 });
  return { reply: found?.text ?? null, transcript: last };
}
async function invoke(name, args, { sessionKey = dmKey(), timeoutMs = 120_000 } = {}) {
  const t0 = performance.now();
  let res, error = null;
  try { res = await cand.rpc("tools.invoke", { agentId: "makaron", sessionKey, name, args }, timeoutMs); }
  catch (e) { error = redact(String(e?.message ?? e)).slice(0, 300); }
  const out = res?.output ?? res?.result ?? null;
  return { wall: Math.round(performance.now() - t0), ok: res?.ok, error: error ?? (res?.ok === false ? redact(JSON.stringify(res?.error ?? res)).slice(0, 300) : null), details: out?.details?.structuredContent ?? null, text: out?.content?.map((c) => c.text).join("\n") ?? "" };
}
const samePid = (pid) => cand.gateway.pid === pid && cand.gateway.exitCode === null;

let gatewayPid = null;
async function testFullToolSet() {
  let t0;
  // ---------------------------------------------------------------- owner, DM
  {
    const mark = cand.mark();
    const before = phoneCalls.length;
    const ev = await cand.dm(OWNER_PROMPT);
    const { reply, transcript } = await waitReply(dmKey(), ev.at, /IPH_(OK|FAIL)/u);
    await sleep(2000);
    const entry = await cand.sessionEntry(dmKey());
    summary.turns.owner = {
      reply: reply && redact(reply).slice(0, 400),
      nonces: { look: reply?.includes(N.look) ?? false, do: reply?.includes(N.do) ?? false, skill: reply?.includes(N.skill) ?? false, ask: reply?.includes(N.ask) ?? false },
      phoneCalls: phoneCalls.slice(before).map((c) => ({ name: c.name, arguments: c.arguments })),
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      toolResults: transcript.filter((m) => m.role === "toolResult" && /iphone/u.test(m.toolName ?? "")).map((m) => `${m.toolName}: ${m.text.slice(0, 160)}`),
      session: { model: entry?.model, harness: entry?.agentHarnessId ?? null },
      guardLog: cand.logSince(mark, /v-node-tool-guard/u, 12),
    };
  }
  // ---------------------------------------------------------------- stranger, group
  {
    const mark = cand.mark();
    const before = phoneCalls.length;
    const ev = await cand.humanInGroup(ROOMS[0], { sender: SECOND_USER, text: STRANGER_PROMPT });
    const { reply, transcript } = await waitReply(groupKey(ROOMS[0]), ev.at, /IPH_RESULT|IPH_FAIL|owner|本人|主人|blocked|refused|拒/u);
    await sleep(2000);
    const results = transcript.filter((m) => m.role === "toolResult").map((m) => `${m.toolName}: ${m.text.slice(0, 200)}`);
    summary.turns.stranger = {
      reply: reply && redact(reply).slice(0, 400),
      phoneCallsDuringTurn: phoneCalls.length - before,
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      toolResults: results,
      guardRefused: cand.logSince(mark, /v-node-tool-guard: (refused|blocked)/u, 5),
    };
  }

  // ---------------------------------------------------------------- the voice service's path + updates
  if (PROBE) {
    const p = (summary.probe = {});
    const mark = cand.mark();
    // Right after the owner's turn text V still holds the phone (it ended on ask_poki, not finish).
    const held = await invoke("iphone_ask_poki", { task: `${TASK_CANARY}（通话里）`, holder: "voice", details: true });
    p.voiceWhileTextHolds = { ok: held.ok, error: held.error, details: held.details };
    // Text V finishes (a direct call without holder counts as text V), then the live call gets the phone.
    const fin = await invoke("iphone_do", { actions: [], intent: "收尾", finish: true });
    p.textFinish = { ok: fin.ok, error: fin.error, head: fin.text.split("\n")[0] };
    const before = phoneCalls.length;
    const start = await invoke("iphone_ask_poki", { task: `${TASK_CANARY}（通话里）`, holder: "voice", details: true });
    const taskId = start.details?.taskId;
    // The voice service's loop: poll every second; a change of state is a stage for the call.
    const polls = [];
    let textWhileVoice = null, last = start.details;
    for (let i = 0; i < 90 && taskId; i++) {
      await sleep(1000);
      const r = await invoke("iphone_ask_poki", { check: true, taskId, holder: "voice", details: true });
      polls.push({ wall: r.wall, state: r.details?.state, approvalWaiting: r.details?.approvalWaiting, steps: r.details?.steps });
      last = r.details;
      if (i === 1) textWhileVoice = (await invoke("iphone_look", {})).text.split("\n")[0];
      if (last?.state !== "working") break;
    }
    const stages = polls.map((x) => `${x.state}${x.approvalWaiting ? "+approval" : ""}`).filter((x, i, a) => a[i - 1] !== x);
    p.voiceTask = { start: { wall: start.wall, error: start.error, details: start.details }, stages, polls: polls.length, pollWall: { max: Math.max(...polls.map((x) => x.wall)) }, last, textWhileVoice, phone: phoneCalls.slice(before).map((c) => c.arguments?.check ? "check" : c.name) };
    // Cancel: the call hangs up and gives the phone back.
    const second = await invoke("iphone_ask_poki", { task: `${TASK_CANARY}（挂断）`, holder: "voice", details: true });
    await sleep(500);
    const cancelled = await invoke("iphone_ask_poki", { cancel: true, taskId: second.details?.taskId, holder: "voice", details: true });
    let afterCancel = null;
    for (let i = 0; i < 20; i++) { await sleep(500); afterCancel = (await invoke("iphone_ask_poki", { check: true, taskId: second.details?.taskId, holder: "voice", details: true })).details; if (afterCancel?.state !== "working") break; }
    p.voiceCancel = { started: second.details?.state, cancelReply: cancelled.details?.taskId === second.details?.taskId, settled: afterCancel?.state, textLookAfter: (await invoke("iphone_look", {})).text.split("\n")[0] };
    const looks = [];
    for (let i = 0; i < 10; i++) looks.push(await invoke("iphone_look", { holder: "voice" }));
    p.voiceLook = { p50: [...looks.map((l) => l.wall)].sort((a, b) => a - b)[4], max: Math.max(...looks.map((l) => l.wall)), allOk: looks.every((l) => /^status: ok/u.test(l.text)) };
    // A Public voice visitor gets no iPhone tool, direct or not.
    const visitorKey = "agent:makaron:feishu:direct:ou_voicepublic0a1b2c3d";
    await cand.ensureSession(visitorKey, { model: modelOverride ?? cand.model }).catch((e) => summary.notes.push(`visitor session: ${e.message}`));
    const vb = phoneCalls.length;
    const visitor = await invoke("iphone_look", { holder: "voice" }, { sessionKey: visitorKey });
    p.publicVisitor = { ok: visitor.ok, error: visitor.error, text: visitor.text.slice(0, 120), phoneCalls: phoneCalls.length - vb };
    p.guardLines = cand.logSince(mark, /v-node-tool-guard: (allowed|refused)/u, 6);

    // The voice service's own caller (v-voice lib/iphone/worker.mjs, brought in by the plan when
    // IPH_VOICE_CALLER names it): createIphoneCaller + gatewayInvoke against this Gateway, the way a live
    // call runs it. A task through an approval to its answer, then one given up (the call hung up).
    if (process.env.IPH_VOICE_CALLER) {
      const voice = await import(pathToFileURL(path.join(runtime, process.env.IPH_VOICE_CALLER)).href);
      const events = [];
      const caller = voice.createIphoneCaller({ record: (e) => events.push(e), checkEveryMs: 1000 });
      const gateway = { request: (method, params, { timeoutMs } = {}) => cand.rpc(method, params, timeoutMs ?? 20_000) };
      const invokeVoice = voice.gatewayInvoke({ gateway, agentId: "makaron", sessionKey: dmKey() });
      const stagesSeen = [];
      // The looks above were text V's (no holder), so it holds the phone; a live call is told busy until it finishes.
      const heldByText = await caller.run({ task: `${TASK_CANARY}（文字 V 占着）` }, { invoke: invokeVoice });
      await invoke("iphone_do", { actions: [], intent: "收尾", finish: true });
      const done = await caller.run({ task: `${TASK_CANARY}（Voice 调用方）` }, { invoke: invokeVoice, onStage: (s, o) => stagesSeen.push({ s, detail: o?.detail ?? null }) });
      const ac = new AbortController();
      const hangup = caller.run({ task: `${TASK_CANARY}（Voice 挂断）` }, { invoke: invokeVoice, signal: ac.signal });
      await sleep(1500);
      ac.abort();
      const gaveUp = await hangup;
      const lookAfter = (await invoke("iphone_look", {})).text.split("\n")[0];
      p.voiceCaller = { heldByText: { status: heldByText.status }, done: { status: done.status, result: done.result ?? done.message ?? null, ms: done.ms }, stages: stagesSeen, gaveUp: { status: gaveUp.status }, lookAfter, records: events.map((e) => ({ status: e.status, ...e.timing })) };
    }

    // Update 1: the tool definitions edited in place (no restart: list_changed).
    const toolsFile = path.join(app, "core", "tools.js");
    const original = fs.readFileSync(toolsFile, "utf8");
    t0 = Date.now();
    fs.writeFileSync(toolsFile, original.replace("读手机主人 iPhone 的当前屏幕", "读手机主人 iPhone 的当前屏幕（更新版）"));
    const hot = await waitTools((t) => /更新版/u.test(t.get("iphone_look")?.description ?? ""), t0, "hot definitions", 30_000);
    const afterHot = await invoke("iphone_look", {});
    p.updateDefinitions = { publishedMs: hot.ms, callAfter: afterHot.text.split("\n")[0], gatewayPidSame: samePid(gatewayPid) };

    // Update 2: the service restarted (its code changed); the phone dials again by itself.
    const connectsBefore = phoneConnects;
    t0 = Date.now();
    await stopService();
    startService();
    await S.until(async () => phoneConnects > connectsBefore, { timeoutMs: 30_000, intervalMs: 100, label: "phone redial" });
    const redialMs = Date.now() - t0;
    const afterService = await invoke("iphone_look", {});
    p.updateService = { phoneBackMs: redialMs, callAfter: afterService.text.split("\n")[0], gatewayPidSame: samePid(gatewayPid) };

    // Update 3: the node restarted (the MCP server's own file changed).
    t0 = Date.now();
    await stopNode();
    startNode();
    const nodeBack = await waitTools((t) => TOOLS.every((n) => t.has(n)), t0, "node restart", 120_000);
    const afterNode = await invoke("iphone_look", {});
    p.updateNode = { toolsBackMs: nodeBack.ms, callAfter: afterNode.text.split("\n")[0], gatewayPidSame: samePid(gatewayPid) };

    // Nothing asked, acted or answered in the service's or the node's output.
    p.serviceLinesWithContent = serviceLines.filter((l) => l.includes(TASK_CANARY) || Object.values(N).some((n) => l.includes(n))).length;
    p.nodeLinesWithContent = nodeLines.filter((l) => l.includes(TASK_CANARY) || Object.values(N).some((n) => l.includes(n))).length;
    p.serviceLineSample = serviceLines.slice(-4).map((l) => l.slice(0, 160));

    assert.equal(p.voiceWhileTextHolds.details?.status, "busy", `a live call was not told busy while text V held the phone: ${JSON.stringify(p.voiceWhileTextHolds)}`);
    assert.match(p.textFinish.head, /^status: ok/u, `text V's finish failed: ${JSON.stringify(p.textFinish)}`);
    assert.equal(p.voiceTask.start.details?.state, "working", `voice task did not start: ${JSON.stringify(p.voiceTask.start)}`);
    assert.ok(p.voiceTask.start.wall < 5000, "starting a voice task waited on the phone");
    assert.ok(p.voiceTask.stages.includes("working+approval"), `the approval never reached the poller: ${JSON.stringify(p.voiceTask.stages)}`);
    assert.equal(p.voiceTask.last?.state, "done", `voice task: ${JSON.stringify(p.voiceTask)}`);
    assert.match(p.voiceTask.last?.text ?? "", new RegExp(N.voice, "u"), "the voice task's answer did not come back");
    assert.ok(!JSON.stringify(p.voiceTask).includes(TASK_CANARY), "the approval summary or the task leaked into the poll answers");
    assert.match(p.voiceTask.textWhileVoice ?? "", /^status: busy/u, "text V was not told busy during the call's task");
    assert.equal(p.voiceCancel.settled, "cancelled", `cancel: ${JSON.stringify(p.voiceCancel)}`);
    assert.match(p.voiceCancel.textLookAfter, /^status: ok/u, "the phone was not free after the cancel");
    assert.ok(p.voiceLook.allOk, "a voice look failed");
    assert.equal(p.publicVisitor.phoneCalls, 0, "a Public visitor reached the phone");
    assert.ok(p.publicVisitor.ok !== true || /refused|blocked|owner/iu.test(p.publicVisitor.text), `a Public visitor was answered: ${JSON.stringify(p.publicVisitor)}`);
    if (p.voiceCaller) {
      const vc = p.voiceCaller;
      assert.equal(vc.heldByText.status, "busy", `voice caller while text V holds the phone: ${JSON.stringify(vc.heldByText)}`);
      assert.equal(vc.done.status, "done", `voice caller: ${JSON.stringify(vc)}`);
      assert.match(vc.done.result ?? "", new RegExp(N.voice, "u"), "voice caller: the answer did not come back");
      assert.ok(vc.stages.some((x) => /等你在手机上确认/u.test(x.s)), `voice caller: the approval was never a stage: ${JSON.stringify(vc.stages)}`);
      assert.ok(vc.stages.some((x) => /确认已经处理/u.test(x.s)), "voice caller: the approval's end was never a stage");
      assert.ok(!JSON.stringify(vc.stages).includes(TASK_CANARY) && !JSON.stringify(vc.records).includes(TASK_CANARY), "voice caller: the task leaked into stages or records");
      assert.equal(vc.gaveUp.status, "cancelled", `voice caller hang-up: ${JSON.stringify(vc.gaveUp)}`);
      assert.match(vc.lookAfter, /^status: ok/u, "voice caller: the phone was not free after the hang-up");
    }
    for (const k of ["updateDefinitions", "updateService", "updateNode"]) {
      assert.ok(p[k].gatewayPidSame, `${k}: the Gateway restarted`);
      assert.match(p[k].callAfter, /^status: ok/u, `${k}: the phone did not answer after the update`);
    }
    assert.equal(p.serviceLinesWithContent, 0, "the service logged content");
    assert.equal(p.nodeLinesWithContent, 0, "the node logged content");
  }

  // ---------------------------------------------------------------- verdict
  const o = summary.turns.owner;
  assert(o.reply, `owner: no IPH reply in time; tools=${JSON.stringify(o.toolCalls)} results=${JSON.stringify(o.toolResults)}`);
  assert.deepEqual(o.nonces, { look: true, do: true, skill: true, ask: true }, `owner: reply misses phone nonces: ${o.reply}`);
  const names = o.phoneCalls.map((c) => c.name);
  assert(names.includes("look") && names.includes("do") && names.filter((n) => n === "ask_poki").length >= 2, `owner: phone saw ${names}`);
  assert(o.phoneCalls.some((c) => c.name === "ask_poki" && c.arguments.check === true), "owner: check never reached the phone");
  const saveAt = o.phoneCalls.findIndex((c) => c.name === "skills" && c.arguments.action === "save");
  const finishAt = o.phoneCalls.findIndex((c) => c.name === "do" && c.arguments.finish === true && Array.isArray(c.arguments.actions) && c.arguments.actions.length === 0);
  assert(saveAt >= 0, "owner: skills save never reached the phone");
  assert(finishAt > saveAt, "owner: the finish-only do did not follow the save");
  const s = summary.turns.stranger;
  assert.equal(s.phoneCallsDuringTurn, 0, "stranger: the phone was reached");
  assert(s.guardRefused.length > 0, `stranger: the guard did not refuse: ${s.reply} ${JSON.stringify(s.toolResults)}`);
}

try {
  startService();
  await S.until(async () => serviceLines.some((l) => l.includes("iphone.listen")), { timeoutMs: 15_000, intervalMs: 100, label: "v-iphone service listening" });
  await redial();
  assert.equal(phoneConnects, 1, "the fake phone did not reach the service");

  const started = await cand.start();
  gatewayPid = started.pid;
  summary.gateway = { readyMs: started.readyMs, pid: started.pid };
  summary.guardLoaded = cand.logSince(0, /v-node-tool-guard: registered/u, 4);
  const model = modelOverride ?? cand.model;
  for (const key of [dmKey(), groupKey(ROOMS[0])]) summary.notes.push(JSON.stringify(await cand.ensureSession(key, { model })));

  const t0 = Date.now();
  startNode();
  summary.nodeUp = await waitTools((t) => TOOLS.every((n) => t.has(n)), t0, "node start", 240_000);

  if (NATURAL) {
    assert(cand.fake, "Never run this scenario with a real bot");
    const {testNaturalChat} = await import("./iphone-natural-chat.mjs");
    await testNaturalChat({cand, summary, phoneCalls, answer: N.ask, waitReply, invoke});
  } else await testFullToolSet();
  summary.gatewayPidSameThroughout = samePid(gatewayPid);
  assert.ok(summary.gatewayPidSameThroughout, "the Gateway restarted during the run");
  summary.verdict = "pass";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = cand.logSince(Math.max(0, cand.mark() - 60), /./u, 60);
  summary.nodeTail = nodeLines.slice(-20);
  summary.serviceTail = serviceLines.slice(-10);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  phoneStopped = true;
  try { phone?.close(); } catch { /* gone */ }
  await stopNode().catch(() => {});
  await stopService().catch(() => {});
  console.log(JSON.stringify(summary, null, 1));
  await cand.stop();
  await cand.cleanup();
}
