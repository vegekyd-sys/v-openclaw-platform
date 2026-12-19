// Candidate end-to-end for the map cards and V's own release path (apps/v-map):
//   - the node MCP server in releases mode (V_MAP_ROOT): release.mjs stage → switch (live probe
//     through the relay) → the next call answers from the new release, nothing restarts; rollback;
//     a broken release written by hand goes back to last-good on its own.
//   - the map_card plugin (Gateway side, hot-swap) with a real model turn on Feishu (mock):
//     v_map find → map_card pick (static map uploaded, 3 tappable rows) → a simulated tap
//     of row 2's 「打车过去」 (signed card.action.trigger) arrives as 「帮我打车去 <名字>（<地址>）…」 in
//     the same session → V sends that place's card (打电话 / 打车过去 / 导航). No ride is booked: the
//     prompt keeps V off any ride tool.
//   MAP_HARNESS = worker | vds | vcodex     MAP_SKIP_TURN = 1 (release path only)
//   MAP_TRIGGER = 1: instead, does V send cards unprompted? The same natural questions (no word
//     「卡片」) with v_map's card hint off, then (release switch, nothing restarts) on; each in a fresh session.
//   MAP_WORLD = 1 with V_MAP_GOOGLE_KEY_FILE: Japan GPS, exact place, route, live model → mock Feishu
//   MAP_RELAY_URLS = Shanghai tunnels (else a relay here)
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as S from "./inter-session-support.mjs";

const { OWNER, dmKey, sleep, redact } = S;
const HARNESS = process.env.MAP_HARNESS ?? "worker";
assert(["worker", "vds", "vcodex"].includes(HARNESS), `unknown MAP_HARNESS ${HARNESS}`);
const PROBE = process.env.MAP_PROBE === "1";
const WORLD = process.env.MAP_WORLD === "1";
const SKIP_TURN = process.env.MAP_SKIP_TURN === "1";
const TRIGGER = process.env.MAP_TRIGGER === "1";
const TRIGGER_QUICK = process.env.MAP_TRIGGER_QUICK === "1"; // the hint release only, the five multi-place questions
const SERVER = "v";
const TOOL = `${SERVER}_map`;
const summary = { kind: "v-map-cards", harness: HARNESS, probe: PROBE, tool: TOOL, startedAt: new Date().toISOString(), notes: [], turns: {} };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const KEY_FILE = process.env.MAP_AMAP_KEY_FILE || "/srv/vlab-production-mirror/labs/instances/db91-parity/state/secrets/amap-web-key";
const CANARY = { lat: 31.2345671, lng: 121.4567891 };

// ------------------------------------------------------------------ candidate + config
const cand = await S.prepareCandidate({ harness: HARNESS === "vcodex" ? "vds" : HARNESS, plugin: "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false;
summary.notes.push(...cand.notes);
const runtime = cand.runtime;
const guardDir = path.join(runtime, "extensions", "v-node-tool-guard");
const mapDir = path.join(runtime, "v-map-mcp");
assert(fs.existsSync(path.join(guardDir, "index.js")), "map apps/v-node-tool-guard/plugin to extensions/v-node-tool-guard");
assert(fs.existsSync(path.join(mapDir, "mcp", "server.mjs")), "map apps/v-map/{impl,mcp} to v-map-mcp/");
assert(fs.readFileSync(path.join(guardDir, "core", "policy.js"), "utf8").includes("directOnlyArgs"), "the guard lacks the direct-invoke rules (claude/node-guard-direct-invoke)");
for (const f of ["mcp/release.mjs", "impl/cards.mjs", "impl/card-tool.mjs", "impl/feishu.mjs", "cards-plugin/index.js", "cards-plugin/hotswap-shell.mjs", "build.mjs", "plugin/surface.json"]) assert(fs.existsSync(path.join(mapDir, f)), `map apps/v-map/${f} to v-map-mcp/${f}`);
summary.files = Object.fromEntries(["mcp/server.mjs", "mcp/release.mjs", "impl/impl.mjs", "impl/cards.mjs", "impl/card-tool.mjs"].map((f) => [f, sha(fs.readFileSync(path.join(mapDir, f))).slice(0, 16)]));
summary.files.guardPolicy = sha(fs.readFileSync(path.join(guardDir, "core", "policy.js"))).slice(0, 16);
if (HARNESS === "worker") {
  const pw = path.join(runtime, "production-worker");
  summary.workerPatch = ["index.mjs", "worker.mjs", "worker-pool.mjs"].every((f) => fs.readFileSync(path.join(pw, f), "utf8").includes("OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1"));
  assert(summary.workerPatch, "worker harness needs the worker-node-plugin-tools patch (PR #760)");
}
assert(fs.statSync(KEY_FILE).mode & 0o777, "VLab's Amap key file is missing");

const zr = path.join(cand.data, "vmap");
fs.rmSync(zr, { recursive: true, force: true });
fs.mkdirSync(path.join(zr, "node-state"), { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(zr, "map-state"), { recursive: true, mode: 0o700 });
const policyFile = path.join(zr, "node-tool-policy.json");
// Tianyi 2026-12-07: the map is for everyone (group members, Public voice visitors); the one rule
// kept is that only a direct tools.invoke call may carry the position.
fs.writeFileSync(policyFile, JSON.stringify({ public: [TOOL], publicVisitors: [TOOL], directOnlyArgs: { [TOOL]: ["at", "details"] } }, null, 2));
const guardEntry = { enabled: true, config: { owners: [`feishu:${OWNER}`], policyFile, allNodeTools: true } };
// The map_card plugin, built here from the mapped sources (shell + releases/<rev>/ + current).
const cardsDir = path.join(runtime, "extensions", "v-map-cards");
fs.rmSync(cardsDir, { recursive: true, force: true });
const { build: buildMap } = await import(pathToFileURL(path.join(mapDir, "build.mjs")).href);
summary.cardsBuild = buildMap(cardsDir, { cards: true }).rev;
const cardsEntry = { enabled: true, config: { placesFile: path.join(zr, "map-state", "places.json"), keyFile: KEY_FILE } };
function wire(cfg) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  cfg.plugins.load.paths = [...(cfg.plugins.load.paths ?? []).filter((p) => !p.endsWith("/v-node-tool-guard")), guardDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-node-tool-guard")) cfg.plugins.allow.push("v-node-tool-guard");
  cfg.plugins.entries ??= {};
  cfg.plugins.entries["v-node-tool-guard"] = structuredClone(guardEntry);
  cfg.plugins.load.paths = [...cfg.plugins.load.paths.filter((p) => !p.endsWith("/v-map-cards")), cardsDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-map-cards")) cfg.plugins.allow.push("v-map-cards");
  cfg.plugins.entries["v-map-cards"] = structuredClone(cardsEntry);
}
// ------------------------------------------------------------------ the relay (when no tunnels)
let relay = null;
let relayUrls = (process.env.MAP_RELAY_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
if (!relayUrls.length) {
  const { createRelayServer } = await import(pathToFileURL(path.join(mapDir, "impl", "relay.mjs")).href);
  relay = createRelayServer();
  const port = await S.freePort({ exclude: [cand.port, cand.webhook.port] });
  await new Promise((r) => relay.listen(port, "127.0.0.1", r));
  relayUrls = [`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`];
}
summary.relay = process.env.MAP_RELAY_URLS ? `shanghai (${relayUrls.length} tunnels)` : "loopback on VLab";

// The cards fetch their picture through the same relay (the Shanghai one on V).
cardsEntry.config.relayUrls = relayUrls;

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

// ------------------------------------------------------------------ the node and its MCP server
const nodeConfigPath = path.join(zr, "node-openclaw.json");
// Releases mode: server.mjs stays put and answers from <root>/releases/<current>/ (V's own path).
const mapRoot = path.join(zr, "map-root");
const mapServer = {
  enabled: true, transport: "stdio", command: process.execPath, args: [path.join(mapDir, "mcp", "server.mjs")],
  env: { ...(WORLD ? { V_MAP_GOOGLE_KEY_FILE: process.env.V_MAP_GOOGLE_KEY_FILE } : {}), V_MAP_KEY_FILE: KEY_FILE, V_MAP_RELAY_URLS: relayUrls.join(","), V_MAP_RELAY_TIMEOUT_MS: "4000", V_MAP_STATE_DIR: path.join(zr, "map-state"), V_MAP_ROOT: mapRoot },
  connectionTimeoutMs: 10_000, requestTimeoutMs: 60_000,
};
const writeNodeConfig = (servers) => fs.writeFileSync(nodeConfigPath, JSON.stringify({ browser: { enabled: false }, nodeHost: { browserProxy: { enabled: false }, mcp: { servers } } }, null, 2), { mode: 0o600 });
writeNodeConfig({ [SERVER]: mapServer });
summary.nodeServerConfig = { [SERVER]: { ...mapServer, command: "<node>", args: ["<dir>/mcp/server.mjs"], env: Object.fromEntries(Object.keys(mapServer.env).map((k) => [k, "…"])) } };

const nodeLines = [];
let node = null;
function startNode() {
  node = spawn(process.execPath, [path.join(cand.dist, "index.js"), "node", "run", "--host", "127.0.0.1", "--port", String(cand.port), "--display-name", "V Map Node"], {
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
  const entry = listed?.nodes?.find((n) => n.displayName === "V Map Node" && n.connected);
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
    if (pred(last.tools)) return { ms: Date.now() - t0, names: [...last.tools.keys()].sort() };
    await sleep(50);
  }
  throw new Error(`${label}: node tools never matched; last=${JSON.stringify([...(last?.tools?.keys() ?? [])])}\n${nodeLines.slice(-30).join("\n")}`);
}

// ------------------------------------------------------------------ helpers
const PROMPT = [
  `这是一次自动化测试，请严格按步骤执行，只用 ${TOOL} 工具（在 code mode 里经 exec 调用这个工具也可以），不要用 shell、curl、网页搜索或其他办法。`,
  `1. 调用 ${TOOL}，action 为 find，query 为「川菜」，near 为「上海新天地」。`,
  `2. 取结果里的第二家，调用 ${TOOL}，action 为 route，from 为「上海人民广场」，to 为第二家的 id，mode 为 walking。`,
  `3. 调用 ${TOOL}，action 为 find，query 为「咖啡」，不填 near（表示「我附近」）。这一步预期会说不知道用户在哪，这是正常结果，不算失败。`,
  "4. 只回复一行：MAP_OK <第二家的名字> | <第 2 步返回的第一行里冒号前面的那段原文> | <第 3 步返回的原文>。只有工具返回「地图没查到」时才回复 MAP_FAIL 加上工具返回的原文。",
].join("\n");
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
const pct = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };
const stats = (values) => ({ n: values.length, p50: pct(values, 0.5), p90: pct(values, 0.9), max: values.length ? Math.max(...values) : null });
async function invoke(args, { sessionKey = dmKey(), name = TOOL } = {}) {
  const t0 = performance.now();
  let res, error = null;
  try { res = await cand.rpc("tools.invoke", { agentId: "makaron", sessionKey, name, args }, 60_000); }
  catch (e) { error = String(e?.message ?? e).slice(0, 300); }
  const wall = Math.round(performance.now() - t0);
  const out = res?.output ?? res?.result ?? null;
  const details = out?.details?.structuredContent ?? {};
  return { wall, details, outKeys: out ? Object.keys(out) : [], detailKeys: out?.details ? Object.keys(out.details) : [], text: out?.content?.map((c) => c.text).join("\n") ?? "", ok: res?.ok, error, raw: res };
}

// ------------------------------------------------------------------ helpers for this run
const RELEASE = path.join(mapDir, "mcp", "release.mjs");
// Async: the loopback relay runs in this process and must keep answering during the live probe.
function release(...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RELEASE, ...args], { env: { PATH: process.env.PATH ?? "", HOME: zr }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      let out = null;
      try { out = JSON.parse(stdout); } catch { out = { raw: redact(stdout).slice(0, 400), err: redact(stderr).slice(0, 400) }; }
      resolve({ code, out });
    });
  });
}
/** A copy of the mapped sources with impl.mjs edited (a new rev). */
function variantSource(edit) {
  const dir = fs.mkdtempSync(path.join(zr, "src-"));
  for (const d of ["impl", "plugin"]) fs.cpSync(path.join(mapDir, d), path.join(dir, d), { recursive: true });
  const f = path.join(dir, "impl", "impl.mjs");
  fs.writeFileSync(f, edit(fs.readFileSync(f, "utf8")));
  return dir;
}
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
  const nonce = crypto.randomBytes(8).toString("hex");
  const signature = sha(timestamp + nonce + cand.webhook.key + body);
  const res = await fetch(`http://127.0.0.1:${cand.webhook.port}${cand.webhook.path}`, { method: "POST", headers: { "content-type": "application/json; charset=utf-8", "x-lark-request-timestamp": timestamp, "x-lark-request-nonce": nonce, "x-lark-signature": signature }, body });
  return { status: res.status, body: (await res.text()).slice(0, 200), at: now };
}
const cardsIn = (chat) => [...cand.fake.messages.values()].filter((m) => m.chat_id === chat && m.msg_type === "interactive").map((m) => ({ id: m.message_id, at: Number(m.create_time), card: (() => { try { return JSON.parse(m.body.content); } catch { return null; } })() }));
function buttons(node, out = []) {
  if (Array.isArray(node)) for (const x of node) buttons(x, out);
  else if (node && typeof node === "object") { if (node.tag === "button") out.push(node); for (const v of Object.values(node)) buttons(v, out); }
  return out;
}
async function worldRun() {
  assert.equal(process.env.ISC_FEISHU_MODE, "mock");
  assert.ok(process.env.V_MAP_GOOGLE_KEY_FILE, "provide a server-only key file");
  const at = { lat: 35.6812996, lng: 139.7670658 }; // public landmark, Tokyo Station
  const check = async (args, source = "google") => {
    const res = await invoke(args);
    assert.equal(res.details?.source, source, `${args.action} ${res.error || res.details?.error || res.text.slice(0, 100)}`);
    assert.equal(res.details?.ok, true);
    return res.details;
  };
  const gps = await check({ action: "find", at, query: "拉面", details: true });
  assert.ok(gps.datum === "wgs84" && gps.from === "here" && gps.places.length >= 2);
  assert.deepEqual(gps.center, at);
  const place = gps.places[1];
  const route = await check({ action: "route", at, to: place.id, mode: "walking", details: true });
  assert.ok(route.route?.seconds && route.route?.line);
  const link = new URL(route.route.open);
  assert.equal(link.searchParams.get("destination_place_id"), place.googlePlaceId);
  assert.equal(link.searchParams.has("origin"), false);
  const tokyo = await check({ action: "find", query: "咖啡", near: "东京站" });
  assert.ok(tokyo.places.every(p => p.detail?.includes("query_place_id=")));
  const osaka = await check({ action: "find", at: { lat: 34.6684, lng: 135.5016 }, query: "便利店", details: true });
  assert.ok(osaka.places.length > 0);
  const cn = await check({ action: "find", near: "上海新天地", query: "咖啡", details: true }, "amap");
  assert.ok(cn.datum === "gcj02" && cn.places.length);
  const rows = JSON.parse(fs.readFileSync(cardsEntry.config.placesFile, "utf8")).filter(([, p]) => p.googlePlaceId);
  assert.ok(rows.length > 0 && rows.every(([, p]) => Object.keys(p).length === 1));
  const report = summary.world = { tokyo: gps.places.length, walking: route.route.seconds, osaka: osaka.places.length,
    named: tokyo.places.length, mainland: cn.places.length, googleIdsOnly: true };
  if (SKIP_TURN) return;
  const before = new Set(cardsIn(S.DM_CHAT).map(m => m.id));
  const ev = await cand.dm("日本东京站附近有哪些拉面店？明天中午想去吃，推荐三家让我选。");
  const end = await waitTurnEnd(dmKey(), ev.at, 180_000);
  report.tools = S.toolCalls(end.transcript).map(t => t.name);
  report.replyChars = end.reply?.length ?? 0;
  const pick = await S.maybeUntil(async () => cardsIn(S.DM_CHAT).find(m => !before.has(m.id) && /query_place_id=/u.test(JSON.stringify(m.card)) && /img_mock_/u.test(JSON.stringify(m.card))), { timeoutMs: 18_000, intervalMs: 1000 });
  assert.ok(pick, `no Google Maps card with image, tools=${report.tools.join(",")}`);
  const card = JSON.stringify(pick.card);
  const ids = [...card.matchAll(/query_place_id=([\w-]+)/gu)].map(m => m[1]);
  const destinations = [...card.matchAll(/destination_place_id=([\w-]+)/gu)].map(m => m[1]);
  assert.ok(ids.length >= 2);
  assert.deepEqual(ids, destinations);
  assert.match(card, /Google Maps 详情/u);
  assert.doesNotMatch(card, /OLD_CARD|打车过去|高德|amap\.com|dianping|AIza/u);
  report.visibleGoogleCard = { rows: ids.length, sameDestinations: true, image: true };
}

const CARD_PROMPT = [
  "这是一次自动化测试，请严格按步骤执行，只用 v_map 和 map_card 两个工具（code mode 里经 exec 调用也可以），不要用 shell、网页搜索或 message 工具。",
  "1. 调用 v_map，action 为 find，query 为「咖啡」，near 为「上海新天地」。",
  "2. 调用 map_card，kind 为 pick，ids 为结果里前 3 家的 id（按结果顺序），metres 为这 3 家的距离（米）。",
  "3. 只回复一行：CARDS_SENT。",
  "之后如果我发来「帮我打车去 名字（地址）…」：这是测试，不要叫车，不要用任何打车、滴滴或别的工具，只调用 map_card，kind 为 place，ids 只放那一家的 id（第 1 步结果里的），然后只回复一行：RIDE <名字>。",
].join("\n");

// ------------------------------------------------------------------ MAP_TRIGGER: unprompted cards
// Natural questions, none says 「卡片」: how often does V send map_card on its own?
const QUESTIONS = [
  { q: "上海新天地附近有什么好吃的川菜？推荐几家", want: "pick" },
  { q: "静安寺附近想找个安静点的咖啡馆坐坐，有推荐吗", want: "pick" },
  { q: "徐家汇附近有没有适合带小孩吃饭的地方", want: "pick" },
  { q: "外滩附近找个人均两百左右的西餐厅", want: "pick" },
  { q: "五角场那边有什么好吃的日料", want: "pick" },
  { q: "上海博物馆在哪", want: "place" },
  { q: "从人民广场走到新天地要多久", want: "none" },
];
const rideButtons = (card) => buttons(card).filter((b) => b.text?.content === "打车过去" && b.behaviors?.some((x) => x.type === "callback"));
const cardKind = (card) => (rideButtons(card).length >= 2 ? "pick" : "place");
// The turn is over when the last message is the assistant's text and nothing changed for 9 s.
async function waitTurnEnd(key, since, timeoutMs = 300_000) {
  let last = [], prev = "", still = 0;
  const done = await S.maybeUntil(async () => {
    const h = await cand.history(key, 60);
    if (!Array.isArray(h)) return null;
    last = h.filter((m) => (m.atMs ?? 0) >= since - 2000);
    const sig = JSON.stringify(last.map((m) => [m.role, (m.text ?? "").length, (m.tools ?? []).length]));
    still = sig === prev ? still + 1 : 0;
    prev = sig;
    const tail = last.at(-1);
    return tail?.role === "assistant" && (tail.text ?? "").trim() && !(tail.tools ?? []).length && still >= 3 ? tail : null;
  }, { timeoutMs, intervalMs: 3000 });
  return { reply: done?.text ?? null, transcript: last };
}
async function askFresh(question) {
  const key = dmKey();
  const reset = await cand.rpc("sessions.reset", { key, reason: "new" }).then(() => true, (e) => S.redact(e?.message ?? e).slice(0, 120));
  await cand.ensureSession(key, { model: modelOverride ?? cand.model });
  const before = new Set(cardsIn(S.DM_CHAT).map((m) => m.id));
  const ev = await cand.dm(question.q);
  const end = await waitTurnEnd(key, ev.at);
  await sleep(3000); // a card sent at the very end
  const cards = cardsIn(S.DM_CHAT).filter((m) => !before.has(m.id)).map((m) => cardKind(m.card));
  const reply = end.reply ?? "";
  const tools = S.toolCalls(end.transcript).map((x) => x.name);
  const got = cards.includes("pick") ? "pick" : cards.includes("place") ? "place" : "none";
  return {
    q: question.q, want: question.want, got, cards, tools, reset: reset === true ? undefined : reset,
    replyChars: reply.length, listLines: reply.split("\n").filter((l) => /^\s*(\d+[.、)]|[-•*])\s*\S/u.test(l)).length,
    reply: redact(reply).slice(0, 300), ms: Date.now() - ev.at, timedOut: end.reply === null,
  };
}
async function triggerRun() {
  const t = (summary.trigger = { questions: QUESTIONS.length, variants: {} });
  // Variant "before": the same release with the hint switched off (what V runs today).
  const asked = TRIGGER_QUICK ? QUESTIONS.filter((q) => q.want === "pick") : QUESTIONS;
  const off = await release("stage", variantSource((src) => src.replace("const tip = hint ? cardHint(action, d) : null;", "const tip = null;")), "--root", mapRoot);
  assert.equal(off.code, 0, `stage hint-off: ${JSON.stringify(off.out)}`);
  const pidG = cand.gateway.pid, pidN = node.pid;
  // Variant "after": the first release (this branch, hint on), switched back to the same way V would.
  const variants = [["before", off.out.rev], ["after", summary.release.stage.rev]].filter(([name]) => !TRIGGER_QUICK || name === "after");
  for (const [name, rev] of variants) {
    const sw = await release("switch", rev, "--root", mapRoot, "--node-config", nodeConfigPath);
    assert.equal(sw.code, 0, `switch ${name}: ${JSON.stringify(sw.out)}`);
    const probe = await invoke({ action: "find", query: "咖啡", near: "上海新天地" });
    const hinted = /map_card/u.test(probe.text);
    assert.equal(hinted, name === "after", `${name}: the release in use ${hinted ? "has" : "lacks"} the hint`);
    const rows = [];
    for (const q of asked) rows.push(await askFresh(q));
    const multi = rows.filter((r) => r.want === "pick");
    t.variants[name] = {
      rev: fs.readFileSync(path.join(mapRoot, "current"), "utf8").trim(),
      pickRate: `${multi.filter((r) => r.got === "pick").length}/${multi.length}`,
      anyCardRate: `${multi.filter((r) => r.got !== "none").length}/${multi.length}`,
      placeOk: rows.find((r) => r.want === "place")?.got === "place",
      routeNoCard: rows.find((r) => r.want === "none")?.got === "none",
      listLinesWhenPick: rows.filter((r) => r.got === "pick").map((r) => r.listLines),
      rows,
    };
  }
  t.gatewayPidSame = cand.gateway.pid === pidG && cand.gateway.exitCode === null;
  t.nodePidSame = node.pid === pidN && node.exitCode === null;
  assert.ok(t.gatewayPidSame && t.nodePidSame, "something restarted");
}

let gatewayPid = null;
try {
  // ---------------------------------------------------------------- V's release path: first release
  // Start WORLD with a mainland-only description and a distinct card
  // implementation. Change both under the same live candidate Gateway.
  let initial = mapDir;
  if (WORLD) {
    initial = variantSource(s => s);
    const surfaceFile = path.join(initial, "plugin", "surface.json");
    const surface = JSON.parse(fs.readFileSync(surfaceFile, "utf8"));
    surface.tools[0].description = "高德地图（中国大陆）。find / locate / route";
    fs.writeFileSync(surfaceFile, JSON.stringify(surface));
    fs.cpSync(path.join(mapDir, "cards-plugin"), path.join(initial, "cards-plugin"), { recursive: true });
    const file = path.join(initial, "impl", "cards.mjs");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll("Google Maps 详情", "OLD_CARD"));
    const cards = await release("cards", "stage", initial, "--cards-root", cardsDir);
    assert.equal(cards.code, 0);
    assert.notEqual(cards.out.rev, summary.cardsBuild);
    assert.equal((await release("cards", "switch", cards.out.rev, "--cards-root", cardsDir)).code, 0);
  }
  const first = await release("stage", initial, "--root", mapRoot);
  assert.equal(first.code, 0, `stage: ${JSON.stringify(first.out)}`);
  const revA = first.out.rev;
  const sw = await release("switch", revA, "--root", mapRoot, "--node-config", nodeConfigPath);
  summary.release = { stage: { rev: revA, check: first.out.check }, switch: { ok: sw.out.ok, live: sw.out.live } };
  assert.equal(sw.code, 0, `switch: ${JSON.stringify(sw.out)}`);

  const started = await cand.start();
  gatewayPid = started.pid;
  summary.gateway = { readyMs: started.readyMs, pid: started.pid };
  summary.cardsLoaded = cand.logSince(0, /v-map-cards/u, 4);
  summary.notes.push(JSON.stringify(await cand.ensureSession(dmKey(), { model: modelOverride ?? cand.model })));
  let t0 = Date.now();
  startNode();
  summary.nodeUp = await waitTools((t) => t.has(TOOL), t0, "node start", 240_000);
  const catalog = await cand.rpc("tools.catalog", { agentId: "makaron", includePlugins: true });
  summary.catalogHasMapCard = (catalog.groups ?? []).some((g) => (g.tools ?? []).some((tool) => tool.id === "map_card"));

  if (WORLD) {
    const pid = node.pid;
    const stage = await release("stage", mapDir, "--root", mapRoot);
    assert.equal(stage.code, 0);
    const cards = await release("cards", "switch", summary.cardsBuild, "--cards-root", cardsDir);
    assert.equal(cards.code, 0);
    const changed = await release("switch", stage.out.rev, "--root", mapRoot, "--node-config", nodeConfigPath);
    assert.equal(changed.code, 0);
    assert.equal(changed.out.needsNodeRestart, true);
    const before = (await nodeTools()).tools.get(TOOL);
    assert.doesNotMatch(before.description, /Google/u);
    // The implementation is already live. Only the new description needs
    // the map node to reconnect. Nothing here touches the shared instance.
    const probe = await invoke({ action: "locate", name: "京都駅", details: true });
    assert.equal(probe.details.source, "google");
    assert.equal(probe.details.ok, true);
    assert.equal(node.pid, pid);
    await stopNode();
    startNode();
    const ready = await waitTools(t => /Google Maps/u.test(t.get(TOOL)?.description), Date.now(), "map description");
    await worldRun();
    summary.world.switch = { descriptionReloaded: true, cardChanged: cards.out.from !== cards.out.rev,
      mapNodeChanged: pid !== node.pid, nodeReadyMs: ready.ms, gatewayPidSame: cand.gateway.pid === gatewayPid && cand.gateway.exitCode === null };
    assert.ok(summary.world.switch.gatewayPidSame && summary.world.switch.cardChanged && summary.world.switch.mapNodeChanged);
  } else if (TRIGGER) await triggerRun();
  else {
    // ---------------------------------------------------------------- self-update under a live node
    const u = (summary.selfUpdate = {});
    const nodePid = node.pid;
    // VLab asks Amap from Singapore (loopback relay): an evening timeout is the link, not the release; ask again.
    u.lookupTimeouts = 0;
    const ask = async () => {
      for (let i = 0; ; i++) {
        const r = await invoke({ action: "find", query: "咖啡", near: "上海新天地" });
        if (i >= 2 || !/地图没查到（timeout）/u.test(r.text ?? "")) return r;
        u.lookupTimeouts++;
      }
    };
    // OpenClaw puts the structuredContent JSON in front of the text: take the summary line by content.
    const head = (r) => r.text.split("\n").find((l) => /附近（高德/u.test(l)) ?? r.text.slice(0, 120);
    const a1 = await ask();
    u.before = head(a1);
    assert.match(u.before, /家，距离从/u, `first answer: ${a1.error ?? a1.text.slice(0, 200)}`);
    assert.ok(a1.details?.places?.[0]?.navigate, "the model's data has no navigation link");
    u.dataSample = Object.keys(a1.details.places[0]);
    const srcB = variantSource((s) => s.replace("家，距离从", "处，距离从"));
    const stB = await release("stage", srcB, "--root", mapRoot);
    assert.equal(stB.code, 0, `stage B: ${JSON.stringify(stB.out)}`);
    const swB = await release("switch", stB.out.rev, "--root", mapRoot, "--node-config", nodeConfigPath);
    u.switchB = { ok: swB.out.ok, live: swB.out.live, needsNodeRestart: swB.out.needsNodeRestart };
    assert.equal(swB.code, 0, `switch B: ${JSON.stringify(swB.out)}`);
    const a2 = await ask();
    u.afterSwitch = head(a2);
    assert.match(u.afterSwitch, /处，距离从/u, "the switch did not take effect on the next call");
    const rb = await release("rollback", revA, "--root", mapRoot);
    const a3 = await ask();
    u.afterRollback = head(a3);
    assert.match(u.afterRollback, /家，距离从/u, "rollback did not take effect");
    // a broken release put in place by hand (skipping the checks): the server goes back on its own
    const stC = await release("stage", variantSource((s) => `${s}\nthis is not javascript(\n`), "--root", mapRoot);
    u.brokenRefusedByCheck = stC.code !== 0;
    fs.writeFileSync(path.join(mapRoot, "current"), `${stC.out.rev}\n`);
    const a4 = await ask();
    u.afterBroken = head(a4);
    u.currentAfterBroken = fs.readFileSync(path.join(mapRoot, "current"), "utf8").trim() === revA ? "back to A" : "not back";
    u.history = fs.readFileSync(path.join(mapRoot, "history.log"), "utf8").trim().split("\n").map((l) => l.replace(/^\S+ /u, "")).slice(-8);
    u.nodePidSame = node.pid === nodePid && node.exitCode === null;
    u.gatewayPidSame = cand.gateway.pid === gatewayPid && cand.gateway.exitCode === null;
    assert.match(u.afterBroken, /家，距离从/u, "the broken release answered");
    assert.equal(u.currentAfterBroken, "back to A");
    assert.ok(u.nodePidSame && u.gatewayPidSame, "something restarted");

    // ---------------------------------------------------------------- the cards, with a real model
    // The static map from this host, the same request map_card makes (status, type, size, time; no key, no URL).
    {
      const { staticMapUrl } = await import(pathToFileURL(path.join(mapDir, "impl", "cards.mjs")).href);
      const { amapFetch } = await import(pathToFileURL(path.join(mapDir, "impl", "amap.mjs")).href);
      const key = fs.readFileSync(KEY_FILE, "utf8").trim();
      const places = [{ lat: 31.2196, lng: 121.4759 }, { lat: 31.2215, lng: 121.4768 }];
      const t = Date.now();
      try {
        const res = await amapFetch(staticMapUrl(places, { key, numbered: true }), { signal: AbortSignal.timeout(20_000), accept: "image/*" });
        const type = res.headers.get("content-type") ?? "";
        const body = /^image\//u.test(type) ? { bytes: (await res.arrayBuffer()).byteLength } : { info: (await res.json().catch(() => ({})))?.infocode ?? null };
        summary.staticMapProbe = { status: res.status, type, ...body, ms: Date.now() - t };
      } catch (e) { summary.staticMapProbe = { error: e?.name === "TimeoutError" ? "timeout" : String(e?.cause?.code ?? e?.code ?? e?.name), ms: Date.now() - t }; }
    }

    if (!SKIP_TURN) {
      const c = (summary.cards = {});
      const mark = cand.mark();
      const before = cardsIn(S.DM_CHAT).length;
      const ev = await cand.dm(CARD_PROMPT);
      const sent = await waitReply(dmKey(), ev.at, /CARDS_SENT/u);
      c.firstReply = sent.reply && redact(sent.reply).slice(0, 200);
      c.firstTools = S.toolCalls(sent.transcript).map((x) => x.name);
      const pick = cardsIn(S.DM_CHAT).slice(before).find((m) => cardKind(m.card) === "pick");
      assert(pick, `no pick card in the DM; tools=${JSON.stringify(c.firstTools)} reply=${c.firstReply} log=${JSON.stringify(cand.logSince(mark, /map_card|v-map-cards/u, 6))}`);
      // The picture may come after the card (patched into it): wait for it a while.
      const withMap = (id) => S.maybeUntil(async () => cardsIn(S.DM_CHAT).find((m) => m.id === id && /img_mock_/u.test(JSON.stringify(m.card ?? {}))) ?? null, { timeoutMs: 45_000, intervalMs: 1000 });
      const pickMapAt = Date.now();
      const pickWithMap = await withMap(pick.id);
      c.pickMapWaitMs = pickWithMap ? Date.now() - pickMapAt : null;
      const pickButtons = rideButtons(pick.card);
      const pickText = JSON.stringify(pick.card);
      c.pickCard = { title: pick.card.header?.title?.content, rows: pickButtons.length, image: Boolean(pickWithMap), navLinks: (pickText.match(/uri\.amap\.com\/navigation/gu) ?? []).length, callLinks: (pickText.match(/"default_url":"tel:\/\/[\d+-]+"/gu) ?? []).length, distances: /\d+ m|\d+(\.\d)? km/u.test(pickText), oldPick: /选这家|我选/u.test(pickText) };
      assert.equal(c.pickCard.rows, 3, "the pick card has no 3 「打车过去」 buttons");
      assert.equal(c.pickCard.navLinks, 3, "the pick card has no 3 navigation buttons");
      assert.equal(c.pickCard.oldPick, false, "the old 「选这家」 is still there");
      const value = pickButtons[1].behaviors.find((x) => x.type === "callback").value;
      c.tapped = redact(value.q);
      const pickedName = /\*\*2\. (.+?)\*\*/u.exec(pick.card.body.elements.map((e) => e.elements?.[0]?.content ?? e.content ?? "").join("\n"))?.[1];
      assert(pickedName && value.q.startsWith(`帮我打车去 ${pickedName}（`) && value.q.endsWith("先报价，我确认了再叫"), `row 2's ride text is off: ${c.tapped}`);
      const click = await cardClick({ messageId: pick.id, chatId: S.DM_CHAT, value });
      c.clickHttp = click.status;
      const picked = await waitReply(dmKey(), click.at, /RIDE/u);
      c.secondReply = picked.reply && redact(picked.reply).slice(0, 200);
      c.userTurnSeen = picked.transcript.some((m) => m.role === "user" && (m.text ?? "").includes(value.q));
      c.secondTools = S.toolCalls(picked.transcript).map((x) => x.name);
      const place = cardsIn(S.DM_CHAT).find((m) => m.at >= click.at - 1000 && m.card?.header?.title?.content === pickedName);
      const placeWithMap = place ? await withMap(place.id) : null;
      c.placeCard = place ? { title: place.card.header.title.content, image: Boolean(placeWithMap), buttons: buttons(place.card).map((b) => b.text?.content), nav: buttons(place.card).some((b) => b.behaviors?.some((x) => x.type === "open_url" && /uri\.amap\.com\/navigation\?to=/u.test(x.default_url))) } : null;
      c.imageWhy = [...new Set([...JSON.stringify([sent.transcript, picked.transcript]).matchAll(/imageWhy\\?"\s*:\s*\\?"([\w -]+)/gu)].map((m) => m[1]))];
      c.images = [...(cand.fake.images ?? new Map()).values()].map((i) => i.bytes);
      c.session = (await cand.sessionEntry(dmKey()))?.agentHarnessId ?? null;
      const idFile = fs.readFileSync(path.join(zr, "map-state", "places.json"), "utf8");
      c.placesFileHasDistances = /"metres"/u.test(idFile);
      assert.equal(c.userTurnSeen, true, "the tap did not arrive as the user's message");
      assert(c.placeCard?.nav, `no place card with navigation for ${pickedName}; tools=${JSON.stringify(c.secondTools)} reply=${c.secondReply}`);
      assert(c.secondReply?.includes(pickedName), "V did not carry on with the picked place");
      assert.equal(c.placesFileHasDistances, false);
      assert.equal(c.pickCard.image, true, "the pick card never got its map");
      assert.equal(c.placeCard.image, true, "the place card never got its map");
    }
  }
  summary.verdict = "pass";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = cand.logSince(Math.max(0, cand.mark() - 60), /./u, 60);
  summary.nodeTail = nodeLines.slice(-20);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  await stopNode().catch(() => {});
  console.log(JSON.stringify(summary, null, 1));
  relay?.close();
  await cand.stop();
  await cand.cleanup();
}
