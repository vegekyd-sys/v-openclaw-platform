// Candidate test for /neon: Gemini 4 Neon on the Antigravity CLI harness (apps/v-antigravity),
// the way /vcc runs Claude Code.
//
// Runtime: V's dist plus lab/release-files/v-identity-line (the account endpoint rejects
// OpenClaw's default opening sentence with a fake 429, on the agy path too). Config: the shared
// VLab config changed exactly as scripts/gemini-neon-alias.mjs changes V, with VLab's agy
// (AGY_BIN) and its own login (AGY_HOME, Tianyi's account). The plugin is loaded from a copy in
// this candidate's state dir.
//
// Turns through the real reply pipeline (chat.send; alias directive on its own first):
//   /neon: plain x3, memory_search (an OpenClaw tool over MCP; the candidate has no memory index,
//   so the call itself is what is checked), shell (hostname), image
//   attachment, a steer while a 25 s command runs, then a plain turn on the same live process;
//   /deepseek (vlab-worker): plain x3 as the first-text baseline.
// PASS: every /neon turn ends final on antigravity/gemini-4-neon; memory_search ran through MCP;
// the image is named; the steered word is in the same reply as the main answer.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { plan } from "../../scripts/gemini-neon-alias.mjs";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const AGY_BIN = process.env.AGY_BIN ?? "/opt/agy-lab/bin/agy";
const AGY_HOME = process.env.AGY_HOME ?? "/var/lib/agy-lab/home";
const PLAIN_REPEATS = Number(process.env.PLAIN_REPEATS ?? 3);
// Probes that hold a turn longer (a backgrounded command) raise this; chat.send bounds the run by it.
const TURN_TIMEOUT_MS = Number(process.env.TURN_TIMEOUT_MS ?? 300_000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const dist = path.join(runtime, "openclaw", "dist");

// ---- the plugin, as V installs it ----
const pluginDir = path.join(stateDir, "extensions", "v-antigravity");
fs.cpSync(path.resolve("apps/v-antigravity/plugin"), pluginDir, { recursive: true });
{
  const { createHash } = await import("node:crypto");
  const files = fs.readdirSync(pluginDir).sort();
  console.log(JSON.stringify({ plugin: pluginDir, files, runtime: createHash("sha256").update(fs.readFileSync(path.join(pluginDir, "runtime.js"))).digest("hex").slice(0, 16), home: process.env.HOME }));
}

function mergeSet(config, dotted, value) {
  const keys = dotted.split(".");
  let node = config;
  for (const k of keys.slice(0, -1)) node = node[k] ??= {};
  const merge = (a, b) => {
    if (Array.isArray(b) || b === null || typeof b !== "object" || a === null || typeof a !== "object" || Array.isArray(a)) return structuredClone(b);
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
    return out;
  };
  node[keys.at(-1)] = merge(node[keys.at(-1)], value);
}
function configure(config) {
  // Shared VLab now carries V's installed copy (synced plugin sources); the first plugin with an
  // id wins, so drop every other v-antigravity path or the candidate runs V's code, not this one.
  if (Array.isArray(config.plugins?.load?.paths)) config.plugins.load.paths = config.plugins.load.paths.filter((p) => path.basename(String(p).replace(/\/+$/u, "")) !== "v-antigravity");
  // Relative load paths (v-map-cards, 2026-12-08) point into the shared state dir, which a
  // candidate's private state does not have; the Gateway refuses to start on a missing path.
  if (Array.isArray(config.plugins?.load?.paths)) config.plugins.load.paths = config.plugins.load.paths.filter((p) => fs.existsSync(path.resolve(stateDir, String(p))));
  for (const s of plan(config, { pluginDir, agyBin: AGY_BIN, agyHome: AGY_HOME }).sets) mergeSet(config, s.path, s.value);
  config.plugins.entries["v-antigravity"].config.runRoot = path.join(AGY_HOME, `openclaw-runs-${process.pid}`);
  // PLUGIN_CONFIG (JSON): extra plugin settings for this run, e.g. a short background.foregroundToolLimitMs.
  if (process.env.PLUGIN_CONFIG) Object.assign(config.plugins.entries["v-antigravity"].config, JSON.parse(process.env.PLUGIN_CONFIG));
  // MCP_TOOLS: declare only these OpenClaw tools to the model (plugin config mcpTools).
  if (process.env.MCP_TOOLS) config.plugins.entries["v-antigravity"].config.mcpTools = process.env.MCP_TOOLS.split(",").filter(Boolean);
  if (config.plugins?.entries?.codex) config.plugins.entries.codex.enabled = false;
  config.channels = {};
  config.cron = { ...(config.cron ?? {}), enabled: false };
  return config;
}
const config = configure(JSON.parse(fs.readFileSync(configPath, "utf8")));
const port = Number(config.gateway?.port);
const token = config.gateway?.auth?.token;
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");
const workerPlugin = config.plugins.entries?.["vlab-agent-worker-isolation"]?.config;
assert(workerPlugin, "worker isolation plugin is not configured");
Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 1, sessionsPerWorker: 3, warmSpareWorkers: 0 });
const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
const workerConfig = configure(JSON.parse(fs
  .readFileSync(path.join(sharedState, workerRel), "utf8")
  .replaceAll(sharedState, stateDir)
  .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime)));
fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
fs.writeFileSync(workerPlugin.workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
workerPlugin.gatewayConfigPath = configPath;
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

function png(rgb, size = 96) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3).map((_, i) => rgb[i % 3])]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const blue = png([0, 0, 220]).toString("base64");

// ---- private Gateway ----
const env = { ...process.env, OPENCLAW_GATEWAY_PORT: String(port) };
const lines = [];
let gateway, client;
const runs = new Map();
function startGateway() {
  gateway = spawn(process.execPath, ["--max-old-space-size=8192", `${dist}/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [gateway.stdout, gateway.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (chunk) => {
      for (const line of chunk.split(/\r?\n/u).filter(Boolean)) lines.push({ at: Date.now(), line });
      if (lines.length > 80_000) lines.splice(0, lines.length - 80_000);
    });
  }
}
function onEvent(e) {
  const p = e.payload;
  const r = runs.get(p?.runId);
  if (!r) return;
  if (e.event === "agent" && p.stream === "assistant" && typeof p.data?.text === "string" && p.data.text.trim() && !r.firstTextAt) r.firstTextAt = Date.now();
  if (e.event === "agent" && p.stream === "tool") {
    const name = p.data?.name ?? p.data?.toolName ?? p.data?.tool?.name;
    if (name) (r.toolNames ??= new Set()).add(name);
    if ((r.toolRaw ??= []).length < 2) r.toolRaw.push(JSON.stringify(p.data ?? {}).slice(0, 200));
  }
  if (e.event === "chat" && ["final", "error", "aborted"].includes(p.state)) {
    r.terminal = p.state; r.endAt = Date.now();
    if (p.state !== "final") r.error = redact(String(p.errorMessage ?? "").slice(0, 300));
  }
}
async function connectGateway() {
  const { GatewayClient } = await import(`${dist}/plugin-sdk/gateway-runtime.js`);
  const deadline = Date.now() + 900_000;
  let lastError, restarted = false;
  while (Date.now() < deadline) {
    if (gateway.exitCode !== null) {
      if (!restarted && lines.some((l) => /Restart OpenClaw so state migrations run/u.test(l.line))) { restarted = true; startGateway(); continue; }
      throw new Error(`Gateway exited ${gateway.exitCode}\n${redact(lines.slice(-60).map((l) => l.line).join("\n"))}`);
    }
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { client?.stop(); reject(new Error("hello timeout")); }, 5_000);
        client = new GatewayClient({
          url: `ws://127.0.0.1:${port}`, token, deviceIdentity: null, clientName: "cli", mode: "cli",
          scopes: ["operator.admin", "operator.read", "operator.write"], onEvent,
          onHelloOk: () => { clearTimeout(timeout); resolve(); },
          onConnectError: (error) => { clearTimeout(timeout); reject(error); },
        });
        client.start();
      });
      return;
    } catch (error) { lastError = error; client?.stop(); await sleep(1_000); }
  }
  throw lastError ?? new Error("candidate Gateway did not become ready");
}
async function stopGateway() {
  client?.stop();
  if (!gateway || gateway.exitCode !== null) return;
  gateway.kill("SIGTERM");
  for (let i = 0; i < 60 && gateway.exitCode === null; i += 1) await sleep(500);
  if (gateway.exitCode === null) gateway.kill("SIGKILL");
  await sleep(1_000);
}

async function send(sessionKey, message, extra = {}) {
  const runId = randomUUID();
  const r = { sentAt: Date.now() };
  runs.set(runId, r);
  const ack = await client.request("chat.send", { agentId: "makaron", sessionKey, deliver: false, timeoutMs: TURN_TIMEOUT_MS, idempotencyKey: runId, message, ...extra });
  return { runId, r, ack };
}
async function finish(sessionKey, { r }, limitMs = TURN_TIMEOUT_MS + 30_000) {
  const until = Date.now() + limitMs;
  while (!r.terminal && Date.now() < until) await sleep(200);
  const history = await client.request("chat.history", { sessionKey, limit: 8 }).catch(() => null);
  const msgs = history?.messages ?? [];
  const last = [...msgs].reverse().find((m) => m.role === "assistant");
  const text = (Array.isArray(last?.content) ? last.content.filter((b) => b.type === "text").map((b) => b.text).join("") : String(last?.content ?? "")).trim();
  const logs = r.terminal === "final" ? undefined : lines.filter((l) => l.at >= r.sentAt && /error|fail|antigravity|agy|cli/iu.test(l.line)).slice(-20).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).slice(0, 400));
  return {
    terminal: r.terminal ?? "timeout", error: r.error, logs, firstTextMs: r.firstTextAt ? r.firstTextAt - r.sentAt : null,
    totalMs: (r.endAt ?? Date.now()) - r.sentAt, provider: last?.provider, model: last?.model, text: text.slice(0, process.env.PROBES ? 2500 : 200), tools: [...(r.toolNames ?? [])], toolRaw: r.toolRaw,
  };
}
const turn = async (key, message, extra) => finish(key, await send(key, message, extra));

// CONTEXT_SWITCH_PROBE: does /neon see what other models did in the same OpenClaw session
// (history.js)? Direct-chat shaped sessions (explicit keys: no Feishu group window). With
// FAKE_AGY=1 agy is a stand-in ACP server that records every prompt it receives and answers
// NEON_SAW[<codes found in the prompt>], so no Google quota is spent and the check is exact;
// without it the real agy answers. Other turns run on /deepseek (vlab-worker).
//   resumed: /neon turn, /deepseek remembers CTX-<A>, back to /neon -> the prompt carries the
//            /deepseek turns after /neon's last reply (not /neon's own), log mode=resumed found=yes
//   fresh:   /deepseek remembers CTX-<B> in a new session, first /neon -> the tail, mode=fresh
//   group-like skip and failures are unit-tested (tests/v-antigravity.test.mjs).
if (process.env.CONTEXT_SWITCH_PROBE) {
  const entry = config.plugins.entries["v-antigravity"].config;
  const promptLog = path.join(stateDir, "fake-agy-prompts.jsonl");
  if (process.env.FAKE_AGY) {
    const fake = path.join(stateDir, "fake-agy.cjs");
    fs.writeFileSync(fake, `#!${process.execPath}
const fs = require("node:fs");
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let sid;
require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  const reply = (result) => out({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } });
  if (m.method === "session/new") { sid = "fake-" + process.pid + "-" + Date.now(); return reply({ sessionId: sid, models: { currentModelId: "x" } }); }
  if (m.method === "session/resume") { sid = m.params.sessionId; return reply({ models: { currentModelId: "x" } }); }
  if (m.method === "session/set_model") return reply({});
  if (m.method !== "session/prompt") return;
  const text = m.params.prompt.map((p) => p.text ?? "").join("");
  fs.appendFileSync(${JSON.stringify(promptLog)}, JSON.stringify({ at: Date.now(), sid, text }) + "\\n");
  const codes = [...new Set(text.match(/CTX-[A-Z0-9]+/g) ?? [])];
  const u = (update) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update } });
  u({ sessionUpdate: "usage_update", used: 0, size: 1048576 });
  u({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "NEON_SAW[" + codes.join(",") + "]" } });
  u({ sessionUpdate: "usage_update", used: 50, size: 1048576 });
  reply({ stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } });
});
`, { mode: 0o755 });
    entry.agyBin = fake;
  }
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  const prompts = () => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const catchUpLines = (from) => lines.filter((l) => l.at >= from && /history catch-up|process start: |cli exec: provider=antigravity/u.test(l.line)).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).replace(/^.*?(\[v-antigravity\]|cli exec:)/u, "$1").slice(0, 260));
  const out = {};
  const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
  try {
    startGateway();
    await connectGateway();
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline && !lines.some((l) => l.line.includes("[worker-runtime-prewarm.3]"))) await sleep(500);
    // resumed
    const k1 = `agent:makaron:explicit:neon-ctx-a-${Date.now()}`;
    const t0 = Date.now();
    const r = (out.resumed = {});
    await turn(k1, "/neon");
    r.neon1 = await turn(k1, `（平台自动化测试）记住暗号 CTX-N${tag}，只回复 OK`);
    await turn(k1, "/deepseek");
    r.ds = await turn(k1, `（平台自动化测试）记住暗号 CTX-A${tag}，只回复 OK`);
    await turn(k1, "/neon");
    const mark = Date.now();
    r.neon2 = await turn(k1, "（平台自动化测试）刚才在 deepseek 那边记住的暗号是什么？只回复暗号");
    r.prompt = prompts().filter((p) => p.at >= mark).map((p) => p.text).at(-1) ?? null;
    r.log = catchUpLines(t0);
    // fresh
    const k2 = `agent:makaron:explicit:neon-ctx-b-${Date.now()}`;
    const t1 = Date.now();
    const f = (out.fresh = {});
    await turn(k2, "/deepseek");
    f.ds = await turn(k2, `（平台自动化测试）记住暗号 CTX-B${tag}，只回复 OK`);
    await turn(k2, "/neon");
    const mark2 = Date.now();
    f.neon = await turn(k2, "（平台自动化测试）刚才记住的暗号是什么？只回复暗号");
    f.prompt = prompts().filter((p) => p.at >= mark2).map((p) => p.text).at(-1) ?? null;
    f.log = catchUpLines(t1);
    console.log(JSON.stringify({ contextSwitch: out }, null, 1));
    for (const t of [r.neon1, r.neon2, f.neon]) assert.equal(`${t.terminal} ${t.provider}/${t.model}`, "final antigravity-cli/gemini-4-neon", JSON.stringify(t));
    for (const t of [r.ds, f.ds]) assert.equal(t.terminal, "final", JSON.stringify(t));
    if (process.env.FAKE_AGY) {
      assert.match(r.prompt, /^<openclaw_conversation_catchup>\nThese turns/u, "resumed: catch-up first");
      assert(r.prompt.includes(`CTX-A${tag}`) && !r.prompt.includes(`CTX-N${tag}`), "resumed: the /deepseek turn, not /neon's own");
      assert.match(r.neon2.text, new RegExp(`CTX-A${tag}`, "u"));
      assert.match(f.prompt, /^<openclaw_conversation_catchup>\nThis conversation started before/u, "fresh: the tail");
      assert(f.prompt.includes(`CTX-B${tag}`));
    } else {
      assert.match(r.neon2.text, new RegExp(`CTX-A${tag}`, "u"), "real agy answers the /deepseek code after switching back");
      assert.match(f.neon.text, new RegExp(`CTX-B${tag}`, "u"), "real agy answers the code from before its conversation existed");
    }
    assert(r.log.some((l) => /history catch-up: mode=resumed window=12 found=yes messages=[1-9]/u.test(l)), `resumed log: ${JSON.stringify(r.log)}`);
    assert(f.log.some((l) => /history catch-up: mode=fresh window=60 found=yes messages=[1-9]/u.test(l)), `fresh log: ${JSON.stringify(f.log)}`);
    console.log("PASS /neon sees other models' turns after a switch");
  } finally {
    await stopGateway();
    fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
  }
  process.exit(0);
}

// First-token A/B (AB_FIRSTTEXT=1): for each arm in AB_ARMS (all = every OpenClaw tool declared,
// none = no OpenClaw tools, or a comma list after "only:" via AB_ONLY; agy=<path> = every tool, that
// agy binary, so two CLI versions can alternate), restart the Gateway with that
// plugin config, open a new /neon session and run one cold + AB_HOT hot short questions. Reports the
// client-side first text and the runtime's own turn timing line for each turn.
const SHORT = ["用一句话介绍一下你自己", "简单解释一下什么是向量数据库", "帮我把这句话翻译成英文：今天的会议改到下午三点",
  "给我三个提高专注力的小建议", "1 到 100 的和是多少？说一下思路", "用两句话总结一下番茄工作法",
  "推荐一个适合周末的短途出行方式，说明理由", "写一句适合朋友圈的中秋祝福"];
// FIRSTTEXT_LAB: where /neon's first text goes. Per arm (LAB_ARMS, a thinking level each), one
// session: a cold turn (new conversation, new agy process), hot turns on the same process, then a
// turn after the process was reclaimed (plugin idleTimeoutMs = LAB_IDLE_MS) to see whether the
// model's prompt cache survives a new process, optionally one more after LAB_LONG_GAP_MS.
// Each turn reports the plugin's own timing line (agy start, model first text, input/cache/think).
if (process.env.FIRSTTEXT_LAB) {
  const QUESTIONS = ["用三句话解释为什么 SQLite 要开 WAL。", "用三句话说说 HTTP/2 和 HTTP/1.1 的主要区别。", "用三句话解释 TCP 慢启动。", "用三句话说明什么是幂等。", "用三句话解释 CAP 定理。", "用三句话解释 B 树为什么适合数据库索引。", "用三句话解释为什么重试要做指数退避。", "用三句话解释什么是背压。"]
    .map((q) => `（平台测试，不要调用任何工具）${q}`);
  const arms = (process.env.LAB_ARMS ?? "high,low").split(",");
  const idleMs = Number(process.env.LAB_IDLE_MS ?? 60_000);
  const longGapMs = Number(process.env.LAB_LONG_GAP_MS ?? 0);
  const entry = config.plugins.entries["v-antigravity"].config;
  entry.idleTimeoutMs = idleMs;
  if (process.env.LAB_PLUGIN_CONFIG) Object.assign(entry, JSON.parse(process.env.LAB_PLUGIN_CONFIG));
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  const out = {};
  try {
    startGateway();
    await connectGateway();
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline && !lines.some((l) => l.line.includes("[worker-runtime-prewarm.3]"))) await sleep(500);
    let q = 0;
    for (const arm of arms) {
      const key = `agent:makaron:explicit:neon-lab-${arm}-${Date.now()}`;
      await turn(key, "/neon");
      if (arm !== "default") await turn(key, `/think ${arm}`);
      const rows = [];
      const run = async (phase) => {
        const mark = lines.length;
        const r = await turn(key, QUESTIONS[q++ % QUESTIONS.length]);
        await sleep(300);
        const fresh = lines.slice(mark).map((l) => l.line);
        const timing = fresh.find((l) => l.includes("[v-antigravity] turn timing"));
        const start = fresh.find((l) => l.includes("[v-antigravity] process start"));
        const tools = fresh.filter((l) => l.includes("[v-antigravity] tool ") && !l.includes("tool declarations")).map((l) => l.replace(/^.*\[v-antigravity\] /u, "").slice(0, 80));
        rows.push({ phase, ok: r.terminal === "final" && Boolean(r.text), firstTextMs: r.firstTextMs, totalMs: r.totalMs, model: start?.replace(/^.*model=/u, ""), timing: timing?.replace(/^.*turn timing: /u, ""), tools, text: r.text.slice(0, 160), error: r.error });
        console.log(JSON.stringify({ arm, ...rows.at(-1) }));
      };
      // LAB_SEQUENCE: [[waitMs, phase, prompt?], ...] instead of the fixed cold/hot/new-process steps.
      if (process.env.LAB_SEQUENCE) {
        for (const [wait, phase, prompt] of JSON.parse(process.env.LAB_SEQUENCE)) {
          await sleep(wait);
          if (prompt) QUESTIONS.splice(q % QUESTIONS.length, 0, prompt);
          await run(phase);
        }
        out[arm] = rows;
        continue;
      }
      await run("cold");
      for (let i = 0; i < 2; i += 1) { await sleep(20_000); await run("hot"); }
      await sleep(idleMs + 30_000);
      await run("new-process");
      await sleep(20_000); await run("hot-after-new");
      if (longGapMs) { await sleep(longGapMs); await run(`after-${Math.round(longGapMs / 60_000)}min`); }
      out[arm] = rows;
    }
  } finally {
    console.log(JSON.stringify({ lab: out }));
    await stopGateway();
    fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
  }
  process.exit(0);
}

if (process.env.AB_FIRSTTEXT) {
  const arms = (process.env.AB_ARMS ?? "all,none").split(",");
  const hot = Number(process.env.AB_HOT ?? 6);
  const out = {};
  try {
    for (const arm of arms) {
      const entry = config.plugins.entries["v-antigravity"].config;
      entry.agyBin = arm.startsWith("agy=") ? arm.slice(4) : AGY_BIN;
      if (arm === "all" || arm.startsWith("agy=")) delete entry.mcpTools; else if (arm === "none") entry.mcpTools = []; else entry.mcpTools = (process.env.AB_ONLY ?? "").split(",").filter(Boolean);
      fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
      const from = lines.length;
      startGateway();
      await connectGateway();
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline && !lines.slice(from).some((l) => l.line.includes("[worker-runtime-prewarm.3]"))) await sleep(500);
      const key = `agent:makaron:explicit:neon-ab-${arm.replace(/[^a-z0-9.]+/giu, "-")}-${Date.now()}`;
      await turn(key, "/neon");
      const rows = [];
      for (let i = 0; i <= hot; i += 1) {
        const mark = lines.length;
        const r = await turn(key, SHORT[i % SHORT.length]);
        await sleep(300);
        const timing = lines.slice(mark).map((l) => l.line).find((l) => l.includes("[v-antigravity] turn timing"));
        rows.push({ phase: i === 0 ? "cold" : "hot", terminal: r.terminal, provider: `${r.provider}/${r.model}`, firstTextMs: r.firstTextMs, totalMs: r.totalMs, ok: r.terminal === "final" && Boolean(r.text), timing: timing?.replace(/^.*turn timing: /u, "") });
      }
      const mcp = lines.slice(from).map((l) => l.line).find((l) => l.includes("[v-antigravity] mcp server"));
      const armKey = out[arm] ? `${arm}#${Object.keys(out).filter((k) => k.split("#")[0] === arm).length + 1}` : arm;
      out[armKey] = { mcp: mcp?.replace(/^.*\[v-antigravity\] /u, "").slice(0, 600), rows };
      console.log(JSON.stringify({ arm: armKey, ...out[armKey] }));
      await stopGateway();
      client?.stop();
    }
  } finally {
    console.log(JSON.stringify({ ab: out }));
    await stopGateway();
    fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
  }
  process.exit(0);
}

const results = { neon: {}, deepseek: {}, identityPatched: null };
try {
  results.identityPatched = fs.readFileSync(path.join(dist, "system-prompt-params-B645JcX8.js"), "utf8").includes("v-identity-line-v1");
  startGateway();
  await connectGateway();
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline && !lines.some((l) => l.line.includes("[worker-runtime-prewarm.3]"))) await sleep(500);
  results.pluginLoaded = lines.some((l) => /v-antigravity/u.test(l.line));
  const stamp = Date.now();

  const n = results.neon;
  const nk = `agent:makaron:explicit:neon-agy-${stamp}`;
  n.directive = await turn(nk, "/neon");
  // PROBES (JSON list of prompts): run them on this /neon session and report what each did,
  // with the plugin's tool lines and any MCP/tool errors in the Gateway log.
  // TOOLS_DUMP: after the probes, read the MCP config the plugin wrote for agy (live process,
  // so it is still there), list OpenClaw's tools the way agy does, and report each tool's
  // JSON Schema keywords; the bearer never leaves this process.
  const dumpTools = async () => {
    const root = path.join(AGY_HOME, `openclaw-runs-${process.pid}`);
    const dir = fs.readdirSync(root).find((d) => d.startsWith("session-") && fs.existsSync(path.join(root, d, ".agents", "mcp_config.json")));
    if (!dir) return { error: "no live mcp_config.json" };
    const server = JSON.parse(fs.readFileSync(path.join(root, dir, ".agents", "mcp_config.json"), "utf8")).mcpServers.openclaw;
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...(server.headers ?? {}) };
    const rpc = async (body, sid) => {
      const res = await fetch(server.serverUrl, { method: "POST", headers: { ...headers, ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify(body) });
      const text = await res.text();
      const json = text.trim().startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "{}");
      return { json, sid: res.headers.get("mcp-session-id") ?? sid };
    };
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "probe", version: "1" } } });
    await fetch(server.serverUrl, { method: "POST", headers: { ...headers, ...(init.sid ? { "mcp-session-id": init.sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }).then((r) => r.text());
    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, init.sid);
    const tools = list.json?.result?.tools ?? [];
    const keywords = (node, acc = new Set(), at = "") => {
      if (Array.isArray(node)) { node.forEach((x) => keywords(x, acc, at)); return acc; }
      if (!node || typeof node !== "object") return acc;
      for (const [k, v] of Object.entries(node)) {
        if (at !== "properties") acc.add(Array.isArray(v) && k === "type" ? "type[]" : k);
        keywords(v, acc, k);
      }
      return acc;
    };
    fs.writeFileSync(path.join(process.cwd(), "tools-list.json"), JSON.stringify(tools));
    return tools.map((t) => ({ name: t.name, bytes: JSON.stringify(t.inputSchema ?? {}).length, kw: [...keywords(t.inputSchema ?? {})].sort().join(",") }));
  };
  if (process.env.TOOLS_DUMP) {
    n.warm = await turn(nk, "（平台自动化测试）只回复：OK");
    console.log(JSON.stringify({ tools: await dumpTools().catch((e) => ({ error: String(e?.message ?? e) })) }));
    const full = JSON.parse(fs.readFileSync(path.join(process.cwd(), "tools-list.json"), "utf8"));
    for (const name of (process.env.TOOLS_DUMP_FULL ?? "").split(",").filter(Boolean)) console.log(JSON.stringify({ schema: name, tool: full.find((t) => t.name === name) }));
  }
  if (process.env.PROBES) {
    n.probes = [];
    for (const prompt of JSON.parse(process.env.PROBES)) {
      const at = Date.now();
      const t = await turn(nk, prompt, undefined);
      t.prompt = prompt.slice(0, 60);
      t.log = lines.filter((l) => l.at >= at && /v-antigravity|mcp|secret|question|ask.?user|error|plugin|stalled session|stuck session|stale takeover|lane task/iu.test(l.line)).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).slice(0, 300)).slice(-Number(process.env.PROBE_LOG_LINES ?? 25));
      try {
        const root = path.join(AGY_HOME, `openclaw-runs-${process.pid}`);
        const dir = fs.readdirSync(root).find((d) => d.startsWith("session-"));
        const agents = path.join(root, dir, ".agents");
        const cfg = JSON.parse(fs.readFileSync(path.join(agents, "mcp_config.json"), "utf8"));
        t.agyMcp = Object.fromEntries(Object.entries(cfg.mcpServers).map(([k, v]) => [k, v.serverUrl]));
        t.manuals = fs.existsSync(path.join(agents, "tool-manuals")) ? fs.readdirSync(path.join(agents, "tool-manuals")).length : 0;
        t.promptHasManualNote = /\[manual: FILE\]/u.test(fs.readFileSync(path.join(agents, "agents", "v.md"), "utf8"));
      } catch (error) { t.agyMcp = String(error?.message ?? error); }
      t.registered = [...new Set(lines.filter((l) => /\[v-antigravity\] (registered|tool declarations)/u.test(l.line)).map((l) => l.line.replace(/\x1b\[[0-9;]*m/gu, "").slice(0, 300)))];
      n.probes.push(t);
      console.log(JSON.stringify({ probe: t }, null, 1));
    }
    await stopGateway();
    fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
    process.exit(0);
  }
  // STEER_PROBE: the 2026-12-10 case on V. The main request is answered quickly; a steer sent
  // while it runs asks for work that takes longer than the plugin's steer follow-on timeout
  // (120 s). Pass: one final reply with both MAIN-DONE and STEER_DONE, the steered command's
  // output in it, and the same agy process serving the next turn.
  if (process.env.STEER_PROBE) {
    const at = Date.now();
    const main = await send(nk, "（平台自动化测试）运行命令 `sleep 20 && echo MAIN_OUT`，结束后只回复：MAIN-DONE");
    await sleep(Number(process.env.STEER_AFTER_MS ?? 8_000));
    let steerAck;
    const steerText = "（平台自动化测试，追加要求）主任务回复之后，再用 run_command 运行 `sleep 150 && echo STEER_WORK_DONE`。它会转到后台：转到后台后用 command_status 等它结束，拿到输出后，最后一行回复：STEER_DONE <命令输出>";
    try { steerAck = (await send(nk, steerText, { queueMode: "steer" })).ack; } catch (error) { steerAck = { error: String(error?.message ?? error) }; }
    n.steer = { ...(await finish(nk, main)), steerAck: steerAck && JSON.stringify(steerAck).slice(0, 300) };
    const history = await client.request("chat.history", { sessionKey: nk, limit: 6 }).catch(() => null);
    n.steer.history = (history?.messages ?? []).slice(-4).map((m) => ({ role: m.role, text: (Array.isArray(m.content) ? m.content.filter((b) => b.type === "text").map((b) => b.text).join("") : String(m.content ?? "")).slice(0, 600) }));
    n.steerLogs = lines.filter((l) => l.at >= at && /steer|v-antigravity\] (turn|process|tool)|stuck|stalled|stale takeover|cli turn/iu.test(l.line)).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).slice(0, 260)).slice(-40);
    n.after = await turn(nk, "（平台自动化测试）只回复：AFTER_OK");
    n.processStarts = lines.filter((l) => /\[v-antigravity\] process start/u.test(l.line)).length;
    console.log(JSON.stringify({ steerProbe: n }, null, 1));
    const whole = n.steer.history.filter((m) => m.role === "assistant").map((m) => m.text).join("\n");
    assert.equal(n.steer.terminal, "final", `steer turn ended ${n.steer.terminal}`);
    assert(/MAIN-DONE/u.test(whole), `main answer missing: ${whole}`);
    assert(/STEER_DONE\s+STEER_WORK_DONE/u.test(whole), `steered work missing: ${whole}`);
    assert(/AFTER_OK/u.test(n.after.text), `after reply: ${n.after.text}`);
    assert.equal(n.processStarts, 1, "agy was not restarted by the steer");
    console.log("PASS steer probe");
    await stopGateway();
    fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
    process.exit(0);
  }
  // MIDSTEER_PROBE: the steer must reach the model while the main task is still running, the
  // way /vcc and /vcodex take it at the next step. The main request waits for a 30 s command;
  // a steer 10 s in asks for `echo STEERED` right away. Pass: `echo STEERED` starts before the
  // 30 s command ends, one final reply has MAIN-DONE and KIWI, the same agy process goes on.
  if (process.env.MIDSTEER_PROBE) {
    const at = Date.now();
    const main = await send(nk, "（平台自动化测试）用 run_command 运行 `sleep 30 && echo PHASE1`（WaitMsBeforeAsync 设为 60000，等它结束），然后运行 `echo PHASE2`，最后只回复：MAIN-DONE");
    await sleep(Number(process.env.STEER_AFTER_MS ?? 10_000));
    const steerAt = Date.now();
    let steerAck;
    try { steerAck = (await send(nk, "（平台自动化测试，追加要求）现在就用 run_command 运行 `echo STEERED`，不用等前一条命令结束；最终回复末尾加上单词 KIWI", { queueMode: "steer" })).ack; } catch (error) { steerAck = { error: String(error?.message ?? error) }; }
    n.midsteer = { ...(await finish(nk, main)), steerAck: steerAck && JSON.stringify(steerAck).slice(0, 300) };
    const history = await client.request("chat.history", { sessionKey: nk, limit: 6 }).catch(() => null);
    const whole = (history?.messages ?? []).slice(-3).filter((m) => m.role === "assistant").map((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === "text").map((b) => b.text).join("") : String(m.content ?? ""))).join("\n");
    const traced = lines.filter((l) => l.at >= at && /\[v-antigravity\] (trace|steer|turn|process|tool )/u.test(l.line)).map((l) => ({ s: Math.round((l.at - at) / 100) / 10, line: redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).replace(/^.*\[v-antigravity\] /u, "").slice(0, 200) }));
    const firstAt = (re) => traced.find((t) => re.test(t.line))?.s;
    n.midsteer.timeline = {
      steerSent: Math.round((steerAt - at) / 100) / 10,
      steeredStarted: firstAt(/trace tool_call .*echo STEERED/u),
      mainCommandEnded: firstAt(/trace tool_call_update .*completed .*sleep 30/u),
      firstResponseAfterSteer: traced.find((t) => t.s * 1000 >= steerAt - at && /trace (usage_update|tool_call )/u.test(t.line))?.s,
    };
    n.midsteer.log = traced.slice(-40);
    n.after = await turn(nk, "（平台自动化测试）只回复：AFTER_OK");
    n.processStarts = lines.filter((l) => /\[v-antigravity\] process start/u.test(l.line)).length;
    console.log(JSON.stringify({ midsteerProbe: n }, null, 1));
    const tl = n.midsteer.timeline;
    assert.equal(n.midsteer.terminal, "final", `steer turn ended ${n.midsteer.terminal}`);
    assert(/MAIN-DONE/u.test(whole) && /KIWI/u.test(whole), `reply: ${whole}`);
    assert(tl.steeredStarted !== undefined && tl.mainCommandEnded !== undefined && tl.steeredStarted < tl.mainCommandEnded, `the steer was not acted on while the main command ran: ${JSON.stringify(tl)}`);
    assert(/AFTER_OK/u.test(n.after.text), `after reply: ${n.after.text}`);
    assert.equal(n.processStarts, 1, "agy was not restarted by the steer");
    console.log("PASS mid-task steer probe");
    await stopGateway();
    fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
    process.exit(0);
  }
  n.plain = [];
  for (let i = 0; i < PLAIN_REPEATS; i += 1) n.plain.push(await turn(nk, `（平台自动化测试）只回复这一串，不要别的：PLAIN_OK_${i}`));
  const memStart = Date.now();
  n.memory = await turn(nk, "（平台自动化测试）请调用 OpenClaw 的 memory_search 工具搜索「Makaron」，然后只回复：MEM=<命中条数>");
  n.memory.mcpLogs = lines.filter((l) => l.at >= memStart && /mcp|memory_search|memory-search|loopback|v-antigravity\] tool/iu.test(l.line)).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).slice(0, 220)).slice(-10);
  if (process.env.PROBE_ONLY) {
    n.processStarts = lines.filter((l) => /v-antigravity\]|live session start|cli exec:/u.test(l.line)).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).slice(0, 260));
    console.log(JSON.stringify({ probe: n }, null, 1));
    process.exit(0);
  }
  n.shell = await turn(nk, "（平台自动化测试）运行命令 `hostname`，然后只回复：HOST=<命令输出>");
  n.image = await turn(nk, "（平台自动化测试）附件这张图整体是什么颜色？只回答一个中文颜色词。", {
    attachments: [{ type: "image", mimeType: "image/png", fileName: "neon-blue.png", content: blue }],
  });
  // steer: a 25 s command, then a steered message 10 s in, on the same session
  const main = await send(nk, "（平台自动化测试）运行命令 `sleep 25`，结束后只回复：MAIN-DONE");
  await sleep(10_000);
  let steerAck;
  try { steerAck = (await send(nk, "STEER：请在最终回复末尾加上单词 KIWI", { queueMode: "steer" })).ack; } catch (error) { steerAck = { error: String(error?.message ?? error) }; }
  n.steer = { ...(await finish(nk, main)), steerAck: steerAck && JSON.stringify(steerAck).slice(0, 300) };
  n.steerLogs = lines.filter((l) => l.at >= main.r.sentAt && /steer|inject|antigravity/iu.test(l.line)).map((l) => redact(l.line.replace(/\x1b\[[0-9;]*m/gu, "")).slice(0, 240)).slice(-15);
  n.after = await turn(nk, "（平台自动化测试）只回复：AFTER_OK");
  console.log(JSON.stringify({ neon: n }, null, 1));

  const d = results.deepseek;
  const dk = `agent:makaron:explicit:neon-agy-ds-${stamp}`;
  d.directive = await turn(dk, "/deepseek");
  d.plain = [];
  for (let i = 0; i < PLAIN_REPEATS; i += 1) d.plain.push(await turn(dk, `（平台自动化测试）只回复这一串，不要别的：PLAIN_OK_${i}`));

  for (const t of [...n.plain, n.memory, n.shell, n.image, n.steer, n.after]) {
    assert.equal(t.terminal, "final", `neon turn ended ${t.terminal}: ${t.error} ${JSON.stringify(t.logs ?? [])}`);
    assert.equal(`${t.provider}/${t.model}`, "antigravity-cli/gemini-4-neon", "neon turn served by the Antigravity CLI");
  }
  assert(n.plain.every((t, i) => t.text.includes(`PLAIN_OK_${i}`)), "plain replies");
  // VLab's candidate has no memory index, so the tool answers "index metadata is missing";
  // what is checked here is that the call went through OpenClaw's MCP.
  assert(n.memory.mcpLogs.some((l) => /tool mcp_openclaw_memory_search/u.test(l)), `memory_search never reached OpenClaw's MCP: ${JSON.stringify(n.memory.mcpLogs)}`);
  assert(/HOST=\S+/u.test(n.shell.text), `shell reply: ${n.shell.text}`);
  assert(/蓝/u.test(n.image.text), `image reply: ${n.image.text}`);
  assert(/MAIN-DONE/u.test(n.steer.text) && /KIWI/u.test(n.steer.text), `steer reply: ${n.steer.text}`);
  assert(/AFTER_OK/u.test(n.after.text), `after reply: ${n.after.text}`);
  console.log("PASS /neon on the Antigravity CLI harness");
} finally {
  console.log(JSON.stringify({ summary: results }));
  await stopGateway();
  fs.rmSync(path.join(AGY_HOME, `openclaw-runs-${process.pid}`), { recursive: true, force: true });
}
