// Candidate end-to-end: the v-map plugin (apps/v-map, the `map` tool, 高德) on one agent harness
// per run, and (MAP_PROBE=1) the voice service's path: tools.catalog + tools.invoke with `at`.
//
//   MAP_HARNESS = worker | vds | vcc | vcodex      MAP_PROBE = 1 (also run the probe)
//
// Real: a private Gateway on the candidate config, the harness and its model, the plugin through
// its hot-swap shell in the Gateway and in the Worker child (both configs written), Feishu ingress
// (mock platform), Amap itself. The Shanghai relay is the real relay code, run here on loopback
// (plan B: the Shanghai machine is untouched), so Amap is asked from VLab (Singapore) through it.
//
// Turn (text V, no position): find 川菜 near 上海新天地, walk from 上海人民广场 to the second one by
// its id, then find 咖啡 "near me" (must come back missing:location). The reply must carry the
// second place's name and the route line exactly as the tool returned them.
//
// Probe: tools.catalog lists `map`; tools.invoke find/locate/route with a made-up canary position
// (`at`), the same with a model-style toolCallId impossible (RPC only), latency of find (end to end)
// and of a no-lookup call (tools.invoke's own cost); then the canary is searched for in the
// Gateway's output, the file logs, the session database and every file under the candidate's
// state; finally a new rev is published (hot swap) and the next call runs it, same Gateway pid.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import * as S from "./inter-session-support.mjs";

const { dmKey, sleep, redact } = S;
const HARNESS = process.env.MAP_HARNESS ?? "worker";
assert(["worker", "vds", "vcc", "vcodex"].includes(HARNESS), `unknown MAP_HARNESS ${HARNESS}`);
const PROBE = process.env.MAP_PROBE === "1";
const SKIP_TURN = process.env.MAP_SKIP_TURN === "1";
const summary = { kind: "v-map-harnesses", harness: HARNESS, probe: PROBE, startedAt: new Date().toISOString(), notes: [], turns: {} };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const KEY_FILE = "/srv/vlab-production-mirror/labs/instances/db91-parity/state/secrets/amap-web-key";
// A made-up caller position (WGS84) in Shanghai. Its digits are what the privacy check looks for.
const CANARY = { lat: 31.2345671, lng: 121.4567891 };

// ------------------------------------------------------------------ Gateway config (before start)
const runtimeProbe = process.env.VLAB_CANDIDATE_RUNTIME;
const relayPlugin = fs.existsSync(path.join(runtimeProbe, "extensions", "v-session-relay", "index.js"));
const cand = await S.prepareCandidate({ harness: HARNESS === "vcodex" ? "vds" : HARNESS, plugin: PROBE && relayPlugin ? "on" : "absent", workspace: false, maxWorkers: 2 });
cand.patchedBridge = false;
summary.notes.push(...cand.notes);
summary.sessionRelayHook = PROBE && relayPlugin ? "loaded (its before_tool_call sees every call)" : "not loaded";
const runtime = cand.runtime;
const pluginDir = path.join(runtime, "extensions", "v-map");
assert(fs.existsSync(path.join(pluginDir, "index.js")), "map apps/v-map/plugin to extensions/v-map through the plan's files");
fs.writeFileSync(path.join(pluginDir, "current"), "c1\n");
summary.plugin = Object.fromEntries(["index.js", "hotswap-shell.mjs", "surface.json", "releases/c1/impl.mjs", "releases/c1/amap.mjs", "releases/c1/relay.mjs"].map((f) => [f, sha(fs.readFileSync(path.join(pluginDir, f))).slice(0, 16)]));
assert(fs.statSync(KEY_FILE).mode & 0o777, "VLab's Amap key file is missing");

// The relay, on loopback (the Shanghai machine's code; Amap is asked from here).
const { createRelayServer } = await import(pathToFileURL(path.join(pluginDir, "releases", "c1", "relay.mjs")).href);
const relay = createRelayServer();
const relayPort = await S.freePort({ exclude: [cand.port, cand.webhook.port] });
await new Promise((r) => relay.listen(relayPort, "127.0.0.1", r));
const relayUrl = `http://127.0.0.1:${relayPort}`;

// MAP_RELAY_URLS: the real Shanghai relay through tunnels on this machine (comma-separated);
// otherwise the relay code on loopback here.
const relayUrls = process.env.MAP_RELAY_URLS ? process.env.MAP_RELAY_URLS.split(",").map((u) => u.trim()).filter(Boolean) : [relayUrl, relayUrl];
summary.relay = process.env.MAP_RELAY_URLS ? `shanghai (${relayUrls.length} tunnels)` : "loopback on VLab";
const pluginEntry = { enabled: true, config: { keyFile: KEY_FILE, relayUrls, relayTimeoutMs: 4000 } };
function wire(cfg) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  cfg.plugins.load.paths = [...(cfg.plugins.load.paths ?? []).filter((p) => !p.endsWith("/v-map")), pluginDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-map")) cfg.plugins.allow.push("v-map");
  cfg.plugins.entries ??= {};
  cfg.plugins.entries["v-map"] = structuredClone(pluginEntry);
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
summary.configWired = { main: Boolean(JSON.parse(fs.readFileSync(cand.configPath, "utf8")).plugins.entries["v-map"]), worker: Boolean(JSON.parse(fs.readFileSync(workerConfigPath, "utf8")).plugins.entries["v-map"]) };

// ------------------------------------------------------------------ vcodex login (shared VLab, read only)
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

// ------------------------------------------------------------------ helpers
const PROMPT = [
  "这是一次自动化测试，请严格按步骤执行，只用 map 工具（在 code mode 里经 exec 调用这个工具也可以），不要用 shell、curl、网页搜索或其他办法。",
  "1. 调用 map，action 为 find，query 为「川菜」，near 为「上海新天地」。",
  "2. 取结果里的第二家，调用 map，action 为 route，from 为「上海人民广场」，to 为第二家的 id，mode 为 walking。",
  "3. 调用 map，action 为 find，query 为「咖啡」，不填 near（表示「我附近」）。这一步预期会说不知道用户在哪，这是正常结果，不算失败。",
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
const runtimeOf = (mark) => {
  const lines = cand.logSince(mark, /vlab-worker|codex|claude-cli|harness|runtime/iu, 400).join("\n");
  return /\[vlab-worker:\d+\]/u.test(lines) ? "vlab-worker" : /claude-cli/u.test(lines) ? "claude-cli" : /codex/iu.test(lines) ? "codex" : null;
};
const pct = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };
const stats = (values) => ({ n: values.length, p50: pct(values, 0.5), p90: pct(values, 0.9), max: values.length ? Math.max(...values) : null });

async function invoke(args, { toolCallKey } = {}) {
  const t0 = performance.now();
  const res = await cand.rpc("tools.invoke", { agentId: "makaron", sessionKey: dmKey(), name: "map", args, ...(toolCallKey ? { idempotencyKey: toolCallKey } : {}) }, 60_000);
  const wall = Math.round(performance.now() - t0);
  const details = res?.output?.details ?? {};
  return { wall, details, text: res?.output?.content?.[0]?.text ?? "", ok: res?.ok };
}

/** The canary's digits as they could be written: WGS84 and GCJ-02, 5 and 6 decimals. */
async function canaryNeedles() {
  const { wgs84ToGcj02 } = await import(pathToFileURL(path.join(pluginDir, "releases", "c1", "amap.mjs")).href);
  const g = wgs84ToGcj02(CANARY);
  const set = new Set();
  for (const p of [CANARY, g]) for (const d of [5, 6]) { set.add(p.lat.toFixed(d)); set.add(p.lng.toFixed(d)); }
  // the truncated form JSON would carry (e.g. 31.234567 from 31.2345671)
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

try {
  const started = await cand.start();
  summary.gatewayReadyMs = started.readyMs;
  summary.gatewayPid = started.pid;
  const model = vcodexModel ?? cand.model;
  summary.notes.push(JSON.stringify(await cand.ensureSession(dmKey(), { model })));

  // ---------------------------------------------------------------- a real model turn
  if (!SKIP_TURN) {
    const mark = cand.mark();
    const ev = await cand.dm(PROMPT);
    const { reply, transcript } = await waitReply(dmKey(), ev.at, /MAP_(OK|FAIL)/u);
    await sleep(1500);
    const mapResults = transcript.filter((m) => m.role === "toolResult" && /(^|__)map$/u.test(m.toolName ?? ""));
    const entry = await cand.sessionEntry(dmKey());
    const firstFind = mapResults.find((m) => /附近（高德/u.test(m.text ?? ""))?.text ?? "";
    const second = /^2\. ([^·\n]+?) ·/mu.exec(firstFind)?.[1]?.trim() ?? null;
    // Models may issue the steps in any order (or in parallel): pick each result by its content.
    const routeResult = mapResults.find((m) => /^(步行|骑车|开车|公交\/地铁) /u.test(m.text ?? ""));
    const missingResult = mapResults.find((m) => /不知道用户现在在哪/u.test(m.text ?? ""));
    const routeHead = (routeResult?.text ?? "").split("\n")[0].split("：")[0];
    summary.turns.text = {
      reply: reply && redact(reply).slice(0, 500),
      toolCalls: S.toolCalls(transcript).map((t) => t.name),
      mapResults: mapResults.map((m) => m.text.split("\n").slice(0, 3).join(" | ").slice(0, 300)),
      secondPlace: second, routeHead,
      session: { model: entry?.model, provider: entry?.modelProvider, harness: entry?.agentHarnessId ?? null },
      runtimeFromLog: runtimeOf(mark),
      gatewayMapLog: cand.logSince(mark, /v-map|\bmap\b.*(fail|error)/iu, 20),
    };
    const t = summary.turns.text;
    try {
    assert(reply && /MAP_OK/u.test(reply), `no MAP_OK reply: ${reply} results=${JSON.stringify(t.mapResults)}`);
    assert(mapResults.length >= 3, `expected 3 map results, got ${mapResults.length}`);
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
    const entry = (catalog.groups ?? []).flatMap((g) => (g.tools ?? []).map((tool) => ({ ...tool, group: g.id ?? g.label }))).find((tool) => tool.id === "map");
    p.catalog = entry ? { id: entry.id, group: entry.group, source: entry.source, pluginId: entry.pluginId, descriptionChars: [...String(entry.description ?? "")].length } : null;
    assert(entry, "tools.catalog does not list map");

    const mark = cand.mark();
    const needles = await canaryNeedles();
    // warm the relay's connection to Amap (the first request opens it)
    await invoke({ action: "find", query: "咖啡", at: CANARY });
    const words = ["咖啡", "川菜", "便利店", "火锅", "面包", "书店", "药店", "超市", "奶茶", "日料"];
    const finds = [];
    for (let i = 0; i < 20; i++) { finds.push(await invoke({ action: "find", query: words[i % words.length], at: CANARY })); await sleep(300); }
    p.findWithAt = { ...stats(finds.map((f) => f.wall)), tool: stats(finds.map((f) => f.details.ms)), via: [...new Set(finds.map((f) => f.details.via))], from: [...new Set(finds.map((f) => f.details.from))], places: stats(finds.map((f) => f.details.places?.length ?? 0)), errors: finds.filter((f) => !f.details.ok).map((f) => f.details.error) };
    p.invokeOverheadOnFind = stats(finds.map((f) => f.wall - f.details.ms));
    // tools.invoke's own cost: a call that needs no lookup
    const empty = [];
    for (let i = 0; i < 20; i++) empty.push(await invoke({ action: "find", query: "咖啡" }));
    p.noLookupCall = { ...stats(empty.map((f) => f.wall)), tool: stats(empty.map((f) => f.details.ms)), missing: [...new Set(empty.map((f) => f.details.missing))] };
    // locate and route from the caller to the second place of the last find
    const target = finds.at(-1).details.places?.[1];
    const route = await invoke({ action: "route", to: target?.id, at: CANARY });
    p.routeHereToId = { wall: route.wall, ok: route.details.ok, mode: route.details.route?.mode, metres: route.details.route?.metres, linkHasCaller: needles.some((n) => String(route.details.route?.open).includes(n)), firstLine: route.text.split("\n")[0] };
    const locate = await invoke({ action: "locate", name: "上海外滩" });
    p.locate = { wall: locate.wall, ok: locate.details.ok, name: locate.details.places?.[0]?.name };
    // failure path: an unknown id must come back as a result, never a thrown error the Gateway logs
    const unknown = await invoke({ action: "route", to: "0123456789ab", at: CANARY });
    p.errorPath = { ok: unknown.details.ok, error: unknown.details.error, text: unknown.text };
    assert.equal(unknown.details.error, "unknown-id");
    assert.equal(p.findWithAt.from.join(), "here", "find with `at` did not use the caller's position");
    assert.ok(p.findWithAt.errors.length === 0, `find errors: ${p.findWithAt.errors}`);

    // ------------------------------------------------------------ does the position stay off disk?
    await sleep(3000);
    p.gatewayRpcLines = cand.logSince(mark, /tools\.invoke/u, 6);
    p.gatewayLinesWithCanary = cand.lines.slice(mark).filter((l) => needles.some((n) => l.line.includes(n))).length;
    p.toolExecutionFailedLines = cand.logSince(mark, /tool execution failed/u, 5);
    p.fileLogHits = cand.fileLogGrep(new RegExp(needles.map((n) => n.replace(/\./gu, "\\.")).join("|"), "u"), 5);
    const roots = [cand.stateDir, cand.data, cand.shortTmp, path.join("/tmp", `openclaw-${process.getuid()}`)];
    p.filesWithCanary = grepTree(roots, needles);
    // the session database: rows of the DM session written since the probe began
    const dbHits = [];
    for (const f of spawnSync("find", [cand.stateDir, "-name", "*.sqlite*", "-type", "f"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) {
      const r = spawnSync("grep", ["-caF", ...needles.flatMap((n) => ["-e", n]), f], { encoding: "utf8" });
      if (Number(r.stdout.trim()) > 0) dbHits.push(f);
    }
    p.sqliteWithCanary = dbHits;
    p.sqliteFilesChecked = spawnSync("find", [cand.stateDir, "-name", "*.sqlite*", "-type", "f"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).length;
    p.needles = needles.length;
    assert.equal(p.gatewayLinesWithCanary, 0, "the canary is in the Gateway's output");
    assert.deepEqual(p.fileLogHits, [], "the canary is in a file log");
    assert.deepEqual(p.filesWithCanary, [], "the canary is in a file");
    assert.deepEqual(p.toolExecutionFailedLines, []);

    // ------------------------------------------------------------ hot swap: new code, no restart
    const c2 = path.join(pluginDir, "releases", "c2");
    fs.mkdirSync(c2, { recursive: true });
    for (const f of ["amap.mjs", "relay.mjs", "surface.json"]) fs.copyFileSync(path.join(pluginDir, "releases", "c1", f), path.join(c2, f));
    fs.writeFileSync(path.join(c2, "impl.mjs"), fs.readFileSync(path.join(pluginDir, "releases", "c1", "impl.mjs"), "utf8").replace("不知道用户现在在哪：", "不知道用户现在在哪（c2）："));
    fs.writeFileSync(path.join(pluginDir, ".current.tmp"), "c2\n");
    fs.renameSync(path.join(pluginDir, ".current.tmp"), path.join(pluginDir, "current"));
    const after = await invoke({ action: "find", query: "咖啡" });
    const status = await cand.rpc("v-map.hotswap.status", {});
    p.hotswap = { text: after.text.slice(0, 40), statusRev: status?.rev, gatewayPidSame: cand.gateway.pid === summary.gatewayPid && cand.gateway.exitCode === null, history: (status?.history ?? []).map((h) => `${h.event}:${h.from ?? ""}->${h.to ?? h.rev ?? ""}`) };
    assert.match(after.text, /（c2）/u, "the new rev did not run");
    assert.equal(status?.rev, "c2");
  }
  if (summary.turns.text?.verdict === "fail") throw new Error(`text turn: ${summary.turns.text.error}`);
  summary.verdict = "pass";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = cand.logSince(Math.max(0, cand.mark() - 80), /./u, 80);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(summary, null, 1));
  relay.close();
  await cand.stop();
  await cand.cleanup();
}
