// Candidate end-to-end: the map tool as a node MCP server (apps/v-map/mcp/server.mjs) on a real
// `openclaw node run`, behind the v-node-tool-guard plugin (PR #760 plus the direct-invoke rules
// on claude/node-guard-direct-invoke). Needs a tree with both; see apps/v-map/README.md.
//
//   MAP_HARNESS = worker | vds | vcodex     MAP_PROBE = 1 (voice path + privacy + on/off)
//   MAP_SKIP_TURN = 1 (probe only)          MAP_RELAY_URLS = Shanghai tunnels (else relay here)
//
// Probe (the voice service's path, no model):
//   - tools.catalog (includePlugins) — does it list the node tool? node.list — its real name.
//   - tools.invoke "v_map" with `at` (a made-up canary position) and details:true, 20 times;
//     a no-lookup call 20 times (tools.invoke + node + MCP cost); route to an id; locate.
//   - a Public voice visitor's session: answered (Tianyi 2026-12-07: the map is for everyone).
//   - the canary is searched for in the Gateway's output and file logs, the node's output, the
//     node's state, every file under the candidate's state/data/tmp and every SQLite file.
//   - off and on without a Gateway restart: the node's config drops the server, the node restarts,
//     v_map disappears and tools.invoke says not found; back on, it answers; Gateway pid unchanged.
// Turn (text V, owner DM through signed Feishu ingress): the same three steps as the plugin form.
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
const SKIP_TURN = process.env.MAP_SKIP_TURN === "1";
const SERVER = "v";
const TOOL = `${SERVER}_map`;
const summary = { kind: "v-map-node", harness: HARNESS, probe: PROBE, tool: TOOL, startedAt: new Date().toISOString(), notes: [], turns: {} };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const KEY_FILE = "/srv/vlab-production-mirror/labs/instances/db91-parity/state/secrets/amap-web-key";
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
summary.files = Object.fromEntries(["mcp/server.mjs", "impl/impl.mjs", "impl/amap.mjs", "impl/relay.mjs"].map((f) => [f, sha(fs.readFileSync(path.join(mapDir, f))).slice(0, 16)]));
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

// ------------------------------------------------------------------ the node and its MCP server
const nodeConfigPath = path.join(zr, "node-openclaw.json");
const mapServer = {
  enabled: true, transport: "stdio", command: process.execPath, args: [path.join(mapDir, "mcp", "server.mjs")],
  env: { V_MAP_KEY_FILE: KEY_FILE, V_MAP_RELAY_URLS: relayUrls.join(","), V_MAP_RELAY_TIMEOUT_MS: "4000", V_MAP_STATE_DIR: path.join(zr, "map-state") },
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
async function canaryNeedles() {
  const { wgs84ToGcj02 } = await import(pathToFileURL(path.join(mapDir, "impl", "amap.mjs")).href);
  const g = wgs84ToGcj02(CANARY);
  const set = new Set();
  for (const p of [CANARY, g]) for (const d of [5, 6]) { set.add(p.lat.toFixed(d)); set.add(p.lng.toFixed(d)); }
  set.add(String(CANARY.lat).slice(0, 9)); set.add(String(CANARY.lng).slice(0, 10));
  return [...set];
}
function grepTree(roots, needles) {
  const hits = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const r = spawnSync("grep", ["-rlaF", ...needles.flatMap((n) => ["-e", n]), root], { encoding: "utf8", maxBuffer: 64 << 20 });
    for (const f of r.stdout.split("\n").filter(Boolean)) hits.push(f);
  }
  return [...new Set(hits)];
}

let gatewayPid = null;
try {
  const started = await cand.start();
  gatewayPid = started.pid;
  summary.gateway = { readyMs: started.readyMs, pid: started.pid };
  summary.guardLoaded = cand.logSince(0, /v-node-tool-guard: registered/u, 4);
  summary.notes.push(JSON.stringify(await cand.ensureSession(dmKey(), { model: modelOverride ?? cand.model })));

  let t0 = Date.now();
  startNode();
  summary.nodeUp = await waitTools((t) => t.has(TOOL), t0, "node start", 240_000);
  const desc = (await nodeTools()).tools.get(TOOL);
  summary.descriptor = { name: desc?.name, params: Object.keys(desc?.parameters?.properties ?? {}), descriptionChars: [...String(desc?.description ?? "")].length };

  // ---------------------------------------------------------------- a real model turn (owner DM)
  if (!SKIP_TURN) {
    const mark = cand.mark();
    const ev = await cand.dm(PROMPT);
    const { reply, transcript } = await waitReply(dmKey(), ev.at, /MAP_(OK|FAIL)/u);
    await sleep(1500);
    const results = transcript.filter((m) => m.role === "toolResult" && new RegExp(`(^|__)${TOOL}$`, "u").test(m.toolName ?? ""));
    const entry = await cand.sessionEntry(dmKey());
    const firstFind = results.find((m) => /附近（高德/u.test(m.text ?? ""))?.text ?? "";
    const second = /^2\. ([^·\n]+?) ·/mu.exec(firstFind)?.[1]?.trim() ?? null;
    const routeResult = results.find((m) => /^(步行|骑车|开车|公交\/地铁) /u.test(m.text ?? ""));
    const missingResult = results.find((m) => /不知道用户现在在哪/u.test(m.text ?? ""));
    const routeHead = (routeResult?.text ?? "").split("\n")[0].split("：")[0];
    const t = (summary.turns.text = {
      reply: reply && redact(reply).slice(0, 500),
      toolCalls: S.toolCalls(transcript).map((c) => c.name),
      results: results.map((m) => m.text.split("\n").slice(0, 2).join(" | ").slice(0, 200)),
      secondPlace: second, routeHead,
      session: { model: entry?.model, harness: entry?.agentHarnessId ?? null },
      guardLog: cand.logSince(mark, /v-node-tool-guard/u, 8),
    });
    try {
      assert(reply && /MAP_OK/u.test(reply), `no MAP_OK reply: ${reply} results=${JSON.stringify(t.results)}`);
      assert(results.length >= 3, `expected 3 ${TOOL} results, got ${results.length}`);
      assert(second && reply.includes(second), `reply lacks the second place ${second}`);
      assert(routeHead && reply.includes(routeHead), `reply lacks the route line ${routeHead}`);
      assert(missingResult, "find near me without a position did not say missing location");
      t.verdict = "pass";
    } catch (error) {
      t.verdict = "fail";
      t.error = redact(String(error?.message ?? error)).slice(0, 600);
    }
  }

  // ---------------------------------------------------------------- the voice service's path
  if (PROBE) {
    const p = (summary.probe = {});
    const catalog = await cand.rpc("tools.catalog", { agentId: "makaron", includePlugins: true });
    const ids = (catalog.groups ?? []).flatMap((g) => (g.tools ?? []).map((tool) => tool.id));
    p.catalogListsNodeTool = ids.includes(TOOL);
    p.catalogToolCount = ids.length;

    const mark = cand.mark();
    const nodeMark = nodeLines.length;
    const needles = await canaryNeedles();
    const first = await invoke({ action: "find", query: "咖啡", at: CANARY, details: true });
    p.firstCall = { ok: first.ok, error: first.error, outKeys: first.outKeys, detailKeys: first.detailKeys, from: first.details.from, via: first.details.via, places: first.details.places?.length ?? 0, textHead: first.text.slice(0, 160) };
    assert.equal(first.ok, true, `tools.invoke ${TOOL} failed: ${first.error ?? JSON.stringify(first.raw)?.slice(0, 400)}`);
    const words = ["咖啡", "川菜", "便利店", "火锅", "面包", "书店", "药店", "超市", "奶茶", "日料"];
    const finds = [];
    for (let i = 0; i < 20; i++) { finds.push(await invoke({ action: "find", query: words[i % words.length], at: CANARY, details: true })); await sleep(300); }
    p.findWithAt = { ...stats(finds.map((f) => f.wall)), tool: stats(finds.map((f) => f.details.ms ?? 0)), via: [...new Set(finds.map((f) => f.details.via))], from: [...new Set(finds.map((f) => f.details.from))], places: stats(finds.map((f) => f.details.places?.length ?? 0)), errors: finds.filter((f) => !f.details.ok).map((f) => f.details.error ?? f.error) };
    p.invokeOverheadOnFind = stats(finds.map((f) => f.wall - (f.details.ms ?? 0)));
    const empty = [];
    for (let i = 0; i < 20; i++) empty.push(await invoke({ action: "find", query: "咖啡", details: true }));
    p.noLookupCall = { ...stats(empty.map((f) => f.wall)), tool: stats(empty.map((f) => f.details.ms ?? 0)), missing: [...new Set(empty.map((f) => f.details.missing))] };
    const noDetails = await invoke({ action: "find", query: "咖啡", at: CANARY });
    p.withoutDetailsFlag = { structured: Object.keys(noDetails.details).length > 0, textHead: noDetails.text.slice(0, 60) };
    const target = finds.at(-1).details.places?.[1];
    const route = await invoke({ action: "route", to: target?.id, at: CANARY, details: true });
    p.routeHereToId = { wall: route.wall, ok: route.details.ok, mode: route.details.route?.mode, metres: route.details.route?.metres, linkHasCaller: needles.some((n) => String(route.details.route?.open).includes(n)), firstLine: route.text.split("\n")[0] };
    const locate = await invoke({ action: "locate", name: "上海外滩", details: true });
    p.locate = { wall: locate.wall, ok: locate.details.ok, name: locate.details.places?.[0]?.name };
    const unknown = await invoke({ action: "route", to: "0123456789ab", at: CANARY, details: true });
    p.errorPath = { ok: unknown.details.ok, error: unknown.details.error };
    // Public voice visitor: answered, with their own position (direct call).
    const visitorKey = "agent:makaron:feishu:direct:ou_voicepublic0a1b2c3d";
    await cand.ensureSession(visitorKey, { model: modelOverride ?? cand.model }).catch((e) => summary.notes.push(`visitor session: ${e.message}`));
    const visitor = await invoke({ action: "find", query: "咖啡", at: CANARY, details: true }, { sessionKey: visitorKey });
    p.publicVisitor = { ok: visitor.ok, error: visitor.error, from: visitor.details?.from, places: visitor.details?.places?.length, guard: cand.logSince(mark, /v-node-tool-guard: (refused|allowed)/u, 3) };
    p.guardAllowedLines = cand.logSince(mark, /v-node-tool-guard: allowed/u, 2);

    // ------------------------------------------------------------ does the position stay off disk?
    await sleep(3000);
    p.gatewayRpcLines = cand.logSince(mark, /tools\.invoke|node\.invoke/u, 6);
    p.gatewayLinesWithCanary = cand.lines.slice(mark).filter((l) => needles.some((n) => l.line.includes(n))).length;
    p.toolExecutionFailedLines = cand.logSince(mark, /tool execution failed/u, 5);
    p.fileLogHits = cand.fileLogGrep(new RegExp(needles.map((n) => n.replace(/\./gu, "\\.")).join("|"), "u"), 5);
    p.nodeLinesSinceProbe = nodeLines.length - nodeMark;
    p.nodeLinesWithCanary = nodeLines.slice(nodeMark).filter((l) => needles.some((n) => l.includes(n))).length;
    p.nodeLineSample = nodeLines.slice(nodeMark, nodeMark + 6).map((l) => l.slice(0, 160));
    const roots = [cand.stateDir, cand.data, cand.shortTmp, path.join("/tmp", `openclaw-${process.getuid()}`)];
    p.filesWithCanary = grepTree(roots, needles);
    const sqlite = spawnSync("find", [cand.stateDir, cand.data, "-name", "*.sqlite*", "-type", "f"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    p.sqliteWithCanary = sqlite.filter((f) => Number(spawnSync("grep", ["-caF", ...needles.flatMap((n) => ["-e", n]), f], { encoding: "utf8" }).stdout.trim()) > 0);
    p.sqliteFilesChecked = sqlite.length;
    p.needles = needles.length;

    // ------------------------------------------------------------ off and on, no Gateway restart
    t0 = Date.now();
    await stopNode();
    writeNodeConfig({});
    startNode();
    const offWait = await waitTools((tools) => tools.size === 0 && !tools.has(TOOL), t0, "off", 120_000).catch((e) => ({ error: e.message.slice(0, 200) }));
    await sleep(500);
    const whenOff = await invoke({ action: "find", query: "咖啡", near: "上海外滩", details: true });
    t0 = Date.now();
    await stopNode();
    writeNodeConfig({ [SERVER]: mapServer });
    startNode();
    const onWait = await waitTools((tools) => tools.has(TOOL), t0, "on", 120_000);
    const whenOn = await invoke({ action: "find", query: "咖啡", near: "上海外滩", details: true });
    p.offOn = {
      offMs: offWait.ms ?? null, offError: offWait.error ?? null, invokeWhenOff: whenOff.ok === true ? "answered" : (whenOff.error ?? "refused").slice(0, 160),
      onMs: onWait.ms, invokeWhenOn: whenOn.details.ok === true ? `ok ${whenOn.details.places?.length} places` : whenOn.error,
      gatewayPidSame: cand.gateway.pid === gatewayPid && cand.gateway.exitCode === null,
    };

    assert.equal(p.findWithAt.from.join(), "here", "find with `at` did not use the caller's position");
    assert.ok(p.findWithAt.errors.length === 0, `find errors: ${p.findWithAt.errors}`);
    assert.equal(p.errorPath.error, "unknown-id");
    assert.equal(p.withoutDetailsFlag.structured, false, "structuredContent without details:true");
    assert.equal(p.publicVisitor.from, "here", `a Public visitor did not get the tool: ${p.publicVisitor.error}`);
    assert.equal(p.gatewayLinesWithCanary, 0, "the canary is in the Gateway's output");
    assert.equal(p.nodeLinesWithCanary, 0, "the canary is in the node's output");
    assert.deepEqual(p.fileLogHits, [], "the canary is in a file log");
    assert.deepEqual(p.filesWithCanary, [], "the canary is in a file");
    assert.deepEqual(p.sqliteWithCanary, [], "the canary is in a SQLite file");
    assert.deepEqual(p.toolExecutionFailedLines, []);
    assert.notEqual(p.offOn.invokeWhenOff, "answered", "the tool still answered with its server removed");
    assert.ok(p.offOn.gatewayPidSame, "the Gateway restarted");
  }
  if (summary.turns.text?.verdict === "fail") throw new Error(`text turn: ${summary.turns.text.error}`);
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
