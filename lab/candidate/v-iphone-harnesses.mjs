// Candidate end-to-end: the v-iphone plugin (apps/v-iphone) on one agent harness per run.
//
//   IPH_HARNESS = worker | vds | vcc | vcodex
//
// What is real: a private Gateway on the candidate config, the harness and its model, the plugin
// loaded in the Gateway and in the Worker child (both configs written), Feishu ingress (signed
// im.message.receive_v1 events into the loopback webhook, so every turn carries the channel's own
// sender identity), and the Voice service's relay + Poki worker + backend entry code from the
// v-voice branch (support tarball v-voice-iphone.tgz = `git archive <commit> lib/iphone`), served
// over real HTTP/WebSocket on loopback. What is made up: the phone. A fake Poki (its own Ed25519
// key) dials the relay and answers look/do/skills/ask_poki with screens that carry per-run nonces, so a
// reply holding them proves the tool reached the phone. Feishu is the local mock (no real sends).
//
// Turns:
//   owner   Tianyi's VLab open_id in the DM: iphone_look, iphone_do (with intent), iphone_ask_poki
//           (task, then check), and in between iphone_skills save + iphone_do finish-only (Poki's
//           order: save before finish). Must reply with all four nonces; the phone must see the calls.
//   stranger a made-up non-owner in a test group asks for iphone_look: the phone must see nothing
//           and the plugin's refusal must reach the model.
//
// vcodex runs Codex + ChatGPT with the shared VLab's login, copied into the private agent DB only
// when the access token has more than an hour left (no refresh can happen; memory
// candidate-stale-oauth-refresh).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as S from "./inter-session-support.mjs";

const { OWNER, ROOMS, SECOND_USER, dmKey, groupKey, sleep, redact } = S;
const HARNESS = process.env.IPH_HARNESS ?? "worker";
const RUNTIME_RE = { worker: /vlab-worker/u, vds: /codex/u, vcc: /claude-cli/u, vcodex: /codex/u };
assert(RUNTIME_RE[HARNESS], `unknown IPH_HARNESS ${HARNESS}`);
const SKIP_STRANGER = process.env.IPH_SKIP_STRANGER === "1";
const summary = { kind: "v-iphone-harnesses", harness: HARNESS, startedAt: new Date().toISOString(), notes: [], turns: {} };
const findInput = (name) => {
  const hits = spawnSync("find", [process.cwd(), "-name", name, "-type", "f"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  assert.equal(hits.length, 1, `expected exactly one input ${name}, found ${hits.length}`);
  return hits[0];
};
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

// ------------------------------------------------------------------ Gateway config (before start)
const cand = await S.prepareCandidate({ harness: HARNESS === "vcodex" ? "vds" : HARNESS, plugin: "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false; // no inter-session plugin here
summary.notes.push(...cand.notes);
const runtime = cand.runtime;
const pluginDir = path.join(runtime, "extensions", "v-iphone");
assert(fs.existsSync(path.join(pluginDir, "index.js")), "map apps/v-iphone/plugin to extensions/v-iphone through the plan's files");
summary.plugin = Object.fromEntries(["index.js", "core/tools.js", "core/identity.js", "core/client.js"].map((f) => [f, sha(fs.readFileSync(path.join(pluginDir, f))).slice(0, 16)]));

const iph = path.join(cand.data, "iphone");
fs.rmSync(iph, { recursive: true, force: true });
fs.mkdirSync(iph, { recursive: true, mode: 0o700 });
const voiceTgz = findInput("v-voice-iphone.tgz");
assert.equal(spawnSync("tar", ["xzf", voiceTgz, "-C", iph]).status, 0, "extract v-voice lib/iphone");
summary.voice = { tgzSha256: sha(fs.readFileSync(voiceTgz)), backendEntry: sha(fs.readFileSync(path.join(iph, "lib/iphone/backend-entry.mjs"))).slice(0, 16) };
fs.mkdirSync(path.join(iph, "node_modules"), { recursive: true });
fs.symlinkSync(path.join(runtime, "openclaw", "node_modules", "ws"), path.join(iph, "node_modules", "ws"));
const tokenFile = path.join(iph, "backend-token");
const token = crypto.randomBytes(32).toString("hex");
S.addSecret(token);
fs.writeFileSync(tokenFile, token, { mode: 0o600 });

// The Voice stand-in listens before the Gateway starts, on a port chosen now.
const voicePort = await S.freePort({ exclude: [cand.port, cand.webhook.port] });
const owners = [`feishu:${OWNER}`];
const pluginEntry = { enabled: true, config: { endpoint: `http://127.0.0.1:${voicePort}/internal/iphone-request`, tokenFile, owners, timeoutMs: 90_000 } };
function wire(cfg) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  cfg.plugins.load.paths = [...(cfg.plugins.load.paths ?? []).filter((p) => !p.endsWith("/v-iphone")), pluginDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-iphone")) cfg.plugins.allow.push("v-iphone");
  cfg.plugins.entries ??= {};
  cfg.plugins.entries["v-iphone"] = structuredClone(pluginEntry);
}
const config = JSON.parse(fs.readFileSync(cand.configPath, "utf8"));
wire(config);
let vcodexModel = null;
if (HARNESS === "vcodex") {
  const models = { ...config.agents.defaults.models, ...config.agents.entries.makaron.models };
  vcodexModel = Object.entries(models).find(([, row]) => row?.alias === "vcodex")?.[0];
  assert(vcodexModel, "no /vcodex alias in the shared config");
  const allow = config.agents.defaults.modelPolicy?.allow;
  if (Array.isArray(allow) && !allow.includes(vcodexModel)) allow.push(vcodexModel);
  config.agents.entries.makaron.model = { ...(config.agents.entries.makaron.model ?? {}), primary: vcodexModel, fallbacks: [] };
  summary.vcodexModel = vcodexModel;
}
fs.writeFileSync(cand.configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
const workerConfigPath = config.plugins.entries["vlab-agent-worker-isolation"].config.workerConfigPath;
const workerConfig = JSON.parse(fs.readFileSync(workerConfigPath, "utf8"));
wire(workerConfig);
fs.writeFileSync(workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
summary.configWired = { main: Boolean(JSON.parse(fs.readFileSync(cand.configPath, "utf8")).plugins.entries["v-iphone"]), worker: Boolean(JSON.parse(fs.readFileSync(workerConfigPath, "utf8")).plugins.entries["v-iphone"]) };

// ------------------------------------------------------------------ Voice stand-in + fake Poki phone
const lib = (f) => import(pathToFileURL(path.join(iph, "lib/iphone", f)));
const [{ createPokiRelay, base32, secretHash }, { createPokiWorker }, { createIphoneBackendEntry, backendTokenFile }] = await Promise.all([lib("poki-relay.mjs"), lib("worker.mjs"), lib("backend-entry.mjs")]);
const { default: WebSocket } = await import(pathToFileURL(path.join(runtime, "openclaw", "node_modules", "ws", "index.js")).href).catch(async () => import(path.join(iph, "node_modules", "ws", "wrapper.mjs")));
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
const label = base32(raw);
const connectorSecret = crypto.randomBytes(32).toString("base64url");
S.addSecret(connectorSecret);
const relay = createPokiRelay({ phones: [{ label, secretHash: secretHash(connectorSecret) }] });
const operator = createPokiWorker({ relay, label });
const entry = createIphoneBackendEntry({ operator, token: backendTokenFile(tokenFile) });
const entryHits = [];
const voice = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (!entry.handles(p)) { res.writeHead(404).end(); return; }
  entryHits.push({ at: Date.now(), auth: req.headers.authorization === `Bearer ${token}` });
  return entry.handle(req, res);
});
voice.on("upgrade", (req, socket, head) => relay.handleUpgrade(req, socket, head));
await new Promise((r) => voice.listen(voicePort, "127.0.0.1", r));

const nonce = (k) => `IPH${k}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
const N = { look: nonce("L"), do: nonce("D"), skill: nonce("S"), ask: nonce("A") };
const phoneCalls = [];
const screen = (lines) => `app: 备忘录   read: ${new Date().toISOString()} (300 ms)\n${lines.join("\n")}`;
function answer({ name, arguments: args = {} }) {
  if (name === "look") return screen([`  1 StaticText "暗号 ${N.look}"`, '  2 Button "新建备忘录"']);
  if (name === "do") return screen([`  1 StaticText "回执 ${N.do}"`, `  2 TextView "已执行：${String(args.intent ?? "").slice(0, 40)}"`]);
  if (name === "skills") return args.action === "save" ? `skills: saved "${String(args.name ?? "").slice(0, 40)}" (1 steps in com.apple.mobilenotes). 技能号 ${N.skill}` : "skills (0):";
  if (name === "ask_poki") return args.check ? `result: done: 读完了\n答案 ${N.ask}\nPoki said: 今天的待办已读出` : "working: started";
  return `error: unknown tool ${name}`;
}
const ws = new WebSocket(`ws://127.0.0.1:${voicePort}/v1/${label}/connect`);
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("fake phone handshake timed out")), 10_000);
  ws.on("error", reject);
  ws.on("message", (data) => {
    const text = data.toString();
    if (text === "pong") return; // the relay's answer to our heartbeat
    const frame = JSON.parse(text);
    if (frame.t === "challenge") {
      const message = Buffer.concat([Buffer.from(`poki-relay-v1:${label}:`), Buffer.from(frame.nonce, "base64")]);
      ws.send(JSON.stringify({ t: "hello", v: 1, key: raw.toString("base64"), sig: crypto.sign(null, message, privateKey).toString("base64"), access: [secretHash(connectorSecret)], app: "0.5.2-fake" }));
    } else if (frame.t === "ready") {
      clearTimeout(timer);
      // Like the real Poki: the relay retires a phone silent for 90 s, and a busy VLab can take that
      // long to start the Gateway (12-07: 87 s with three candidates at once).
      const beat = setInterval(() => { try { ws.send("ping"); } catch {} }, 20_000);
      ws.on("close", () => clearInterval(beat));
      resolve();
    }
    else if (frame.t === "req") {
      const body = JSON.parse(frame.body);
      const reply = (result) => ws.send(JSON.stringify({ t: "res", id: frame.id, status: result === null ? 202 : 200, headers: { "content-type": "application/json", "mcp-session-id": "fake-s1" }, body: result === null ? "" : JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) }));
      if (body.method === "initialize") reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
      else if (body.method === "notifications/initialized") reply(null);
      else if (body.method === "tools/call") {
        phoneCalls.push({ at: Date.now(), name: body.params.name, arguments: body.params.arguments });
        reply({ content: [{ type: "text", text: answer(body.params) }], isError: false });
      }
    }
  });
});
assert.equal(relay.connected(label), true, "fake phone did not connect to the relay");
summary.phoneConnected = true;

// ------------------------------------------------------------------ vcodex login (shared VLab, read only)
// Before the Gateway starts: a running Gateway caches the (empty) profile store but reads the order
// fresh, which fails with "Explicit auth order for openai has no usable profiles".
async function copyChatgptLogin() {
  const shared = path.join(process.env.VLAB_SHARED_STATE_DIR, "agents/makaron/agent/openclaw-agent.sqlite");
  const target = path.join(config.agents.entries.makaron.agentDir, "openclaw-agent.sqlite");
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const dist = path.join(runtime, "openclaw", "dist");
  const maint = fs.readdirSync(dist).find((f) => /^openclaw-agent-db-maintenance-.*\.js$/u.test(f));
  assert(maint, "no openclaw-agent-db-maintenance chunk in the runtime");
  const { a: ensureAgentSchema } = await import(pathToFileURL(path.join(dist, maint)).href);
  const src = new DatabaseSync(shared, { readOnly: true });
  const rows = src.prepare("SELECT * FROM auth_profile_store").all();
  const state = src.prepare("SELECT * FROM auth_profile_state").all();
  src.close();
  let minLeft = Infinity;
  for (const r of rows) for (const p of Object.values(JSON.parse(r.store_json).profiles ?? {})) if (p?.provider?.includes?.("openai") && Number.isFinite(p.expires)) minLeft = Math.min(minLeft, p.expires - Date.now());
  assert(minLeft > 3_600_000, `the shared ChatGPT access token has ${Math.round(minLeft / 60000)} min left: refusing (a refresh in a candidate can revoke the shared login)`);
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

// ------------------------------------------------------------------ turns
const OWNER_PROMPT = [
  // Codex threads run in code mode: plugin tools may be called from its exec (12-07, gpt-6.2-sol refused
  // when told "no exec"). So only direct ways to the phone are ruled out.
  "这是一次自动化测试，请严格按步骤执行，用下面提到的 iphone_* 工具（在 code mode 里经 exec 调用这些工具也可以），不要用 shell 命令、curl 或其他办法直接访问手机。",
  "1. 调用 iphone_look，读出屏幕上「暗号」后面的那串字符。",
  '2. 调用 iphone_do，actions 为 [{"tap":2}]，intent 为「新建一条备忘录」，读出返回里「回执」后面的那串字符。',
  "3. 调用 iphone_skills，action 为 save，name 为「新建备忘录」，description 为「在备忘录里新建一条」，读出返回里「技能号」后面的那串字符。",
  '4. 调用 iphone_do，actions 为 []，intent 为「收尾」，finish 为 true。',
  "5. 调用 iphone_ask_poki，task 为「在备忘录里读出今天的待办」；如果返回以 working: 开头，再调用 iphone_ask_poki 并传 {\"check\":true}，读出「答案」后面的那串字符。",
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
const runtimeOf = (mark) => {
  const lines = cand.logSince(mark, /vlab-worker|codex|claude-cli|harness|runtime/iu, 400).join("\n");
  return /\[vlab-worker:\d+\]/u.test(lines) ? "vlab-worker" : /claude-cli/u.test(lines) ? "claude-cli" : /codex/iu.test(lines) ? "codex" : null;
};

try {
  const started = await cand.start();
  summary.gatewayReadyMs = started.readyMs;
  summary.pluginLoadLines = cand.logSince(0, /v-iphone|iphone_/u, 12);
  const model = vcodexModel ?? cand.model;
  for (const key of [dmKey(), groupKey(ROOMS[0])]) summary.notes.push(JSON.stringify(await cand.ensureSession(key, { model })));

  // owner, DM
  {
    const mark = cand.mark();
    const callsBefore = phoneCalls.length;
    const ev = await cand.dm(OWNER_PROMPT);
    const { reply, transcript } = await waitReply(dmKey(), ev.at, /IPH_(OK|FAIL)/u);
    await sleep(2000);
    const calls = phoneCalls.slice(callsBefore);
    const entryEntry = await cand.sessionEntry(dmKey());
    summary.turns.owner = {
      reply: reply && redact(reply).slice(0, 400),
      nonces: { look: reply?.includes(N.look) ?? false, do: reply?.includes(N.do) ?? false, skill: reply?.includes(N.skill) ?? false, ask: reply?.includes(N.ask) ?? false },
      phoneCalls: calls.map((c) => ({ name: c.name, arguments: c.arguments })),
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      toolResults: transcript.filter((m) => m.role === "toolResult" && /iphone/u.test(m.toolName ?? "")).map((m) => `${m.toolName}: ${m.text.slice(0, 160)}`),
      session: { model: entryEntry?.model, provider: entryEntry?.modelProvider, harness: entryEntry?.agentHarnessId ?? null },
      runtimeFromLog: runtimeOf(mark),
      pluginLog: cand.logSince(mark, /v-iphone/u, 20),
    };
  }
  // non-owner, group
  if (!SKIP_STRANGER) {
    const mark = cand.mark();
    const callsBefore = phoneCalls.length;
    const hitsBefore = entryHits.length;
    const ev = await cand.humanInGroup(ROOMS[0], { sender: SECOND_USER, text: STRANGER_PROMPT });
    const { reply, transcript } = await waitReply(groupKey(ROOMS[0]), ev.at, /IPH_RESULT|IPH_FAIL|only the owner|主人|本人/u);
    await sleep(2000);
    const toolResults = transcript.filter((m) => m.role === "toolResult").map((m) => `${m.toolName}: ${m.text.slice(0, 200)}`);
    summary.turns.stranger = {
      reply: reply && redact(reply).slice(0, 400),
      phoneCallsDuringTurn: phoneCalls.length - callsBefore,
      entryHitsDuringTurn: entryHits.length - hitsBefore,
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      toolResults,
      refusalLogged: cand.logSince(mark, /v-iphone: iphone_\w+ refused/u, 5),
      refusalSeenByModel: toolResults.some((t) => /only the owner/u.test(t)) || /only the owner|主人|本人/u.test(reply ?? ""),
      runtimeFromLog: runtimeOf(mark),
    };
  }

  // ---------------------------------------------------------------- verdict
  const o = summary.turns.owner;
  assert(o.reply, `owner: no IPH reply in time; tools=${JSON.stringify(o.toolCalls)} results=${JSON.stringify(o.toolResults)}`);
  assert.deepEqual(o.nonces, { look: true, do: true, skill: true, ask: true }, `owner: reply misses phone nonces: ${o.reply}`);
  const names = o.phoneCalls.map((c) => c.name);
  assert(names.includes("look") && names.includes("do") && names.filter((n) => n === "ask_poki").length >= 2, `owner: phone saw ${names}`);
  const doCall = o.phoneCalls.find((c) => c.name === "do");
  assert(typeof doCall.arguments.intent === "string" && doCall.arguments.intent.length > 0, "owner: do reached the phone without an intent");
  assert(o.phoneCalls.some((c) => c.name === "ask_poki" && c.arguments.check === true), "owner: check never reached the phone");
  const saveAt = o.phoneCalls.findIndex((c) => c.name === "skills" && c.arguments.action === "save" && typeof c.arguments.name === "string" && c.arguments.name.length > 0);
  const finishAt = o.phoneCalls.findIndex((c) => c.name === "do" && c.arguments.finish === true && Array.isArray(c.arguments.actions) && c.arguments.actions.length === 0);
  assert(saveAt >= 0, "owner: skills save never reached the phone");
  assert(finishAt > saveAt, "owner: the finish-only do did not follow the save");
  if (!SKIP_STRANGER) {
    const s = summary.turns.stranger;
    assert.equal(s.phoneCallsDuringTurn, 0, "stranger: the phone was reached");
    assert.equal(s.entryHitsDuringTurn, 0, "stranger: the Voice entry was called");
    assert(s.refusalLogged.length > 0 || s.refusalSeenByModel, `stranger: no refusal seen: ${s.reply} ${JSON.stringify(s.toolResults)}`);
  }
  summary.verdict = "pass";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = cand.logSince(Math.max(0, cand.mark() - 80), /./u, 80);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(summary, null, 1));
  try { ws.close(); } catch { /* gone */ }
  relay.close();
  voice.close();
  await cand.stop();
  await cand.cleanup();
}
