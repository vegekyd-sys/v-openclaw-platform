// billing-suspension-stall A/B (lab/release-files/session-id-lookup-exact).
//
// Production V, 2026-12-12 01:22:36-01:24:22 CST: a 402 billing error from the model provider froze the
// Gateway main thread for 107 s and grew its heap by ~8 GiB. The embedded runner's billing / rate-limit
// FailoverError carries suspend: true; suspendSession -> resolveStoredSessionKeyForSessionId read every
// session row of the agent (makaron: 45,987) to turn one sessionId back into a key.
//
// A = the candidate runtime's bytes (checked equal to V's), B = the release file.
// Fixture (private copy, nothing from V): the shared VLab makaron schema and metadata inflated to V's
// session count by lab/candidate/v-scale-session-fixture.mjs. Entries are smaller than V's (~24 KB vs
// ~92 KB) so arm A's whole-store read fits next to the shared VLab instance on a 15 GB host; the stall
// scales with total entry bytes.
//
// Part 1 (direct): a fresh child process calls V's own suspendSession() the way the embedded runner does,
//   for (hidden) a run-owned session id that has no visible row (V's case: a model-run /
//   internal-session-effects run) and (visible) an existing session's id, where the suspension must be
//   written. A 5 ms interval timer measures the longest event-loop gap.
// Part 2 (end to end, BSS_E2E=1): a private Gateway per arm; `openclaw infer model run --gateway` (the
//   command the 2026-12-12 benchmark ran ~134 times) against a loopback provider that answers 402 with
//   Vercel AI Gateway's message, and a control provider that answers 200. A second client calls `health`
//   back to back the whole time; the longest wait is the Gateway's main-thread stall.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const scratch = process.env.VLAB_CANDIDATE_DATA ?? path.dirname(stateDir);
const DIST = path.join(runtime, "openclaw", "dist");
const DB_REL = path.join("agents", "makaron", "agent", "openclaw-agent.sqlite");
const dbPath = path.join(stateDir, DB_REL);
const NAME = "session-CEfQoC2g.js";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const role = process.argv[2] ?? "parent";
for (const [name, dir] of [["TMPDIR", "bss-tmp"], ["XDG_CACHE_HOME", "bss-cache"]]) {
  const target = path.join(scratch, dir);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  process.env[name] = target;
}
const log = (key, value) => console.log(`[${new Date().toISOString()}] ${key}: ${JSON.stringify(value)}`);
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const BILLING = "AI Gateway requires a positive credit balance for all requests (including BYOK requests). Buy AI Gateway Credit at https://vercel.com/example/~/ai-gateway?modal=top-up.";

if (role === "parent") {
  await parent();
  process.exit(0); // the Gateway client's reconnect timer would otherwise keep the process alive
} else await child(JSON.parse(process.argv[3]));

// ---------------------------------------------------------------------------------------------------
async function parent() {
  const plan = JSON.parse(fs.readFileSync("lab/session-id-lookup-exact.plan.json", "utf8"));
  const file = plan.files.find((f) => path.basename(f.target) === NAME);
  const live = fs.readFileSync(path.join(DIST, NAME));
  assert.equal(sha(live), file.before, "candidate runtime session chunk is not V's bytes");
  const release = fs.readFileSync(file.source);
  assert.equal(sha(release), file.after, "release bytes");
  for (const dep of ["v-session-entries-matching.mjs", "session-suspension-CB3NOJMt.js", "embedded-agent-DaSvA-Yk.js"]) {
    log(`runtime.${dep}`, { sha256: sha(fs.readFileSync(path.join(DIST, dep))) });
  }
  const arms = { A: live, B: release };
  const setDist = (bytes) => fs.writeFileSync(path.join(DIST, NAME), bytes);
  process.on("exit", () => setDist(live));

  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  config.channels = {};
  config.cron = { ...(config.cron ?? {}), enabled: false };
  config.session = { ...(config.session ?? {}), maintenance: { mode: "warn", pruneAfter: "14d", maxEntries: 60000, resetArchiveRetention: "14d", maxDiskBytes: "48gb" } };
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

  const t0 = performance.now();
  const { buildVScaleSessionDatabase } = await import("./v-scale-session-fixture.mjs");
  const built = buildVScaleSessionDatabase({
    runtime, srcPath: path.join(sharedState, DB_REL), dstPath: dbPath,
    targetRows: Number(process.env.TARGET_ROWS ?? 46000), targetEntryBytes: Number(process.env.ENTRY_BYTES ?? 24000),
    orphanWindows: 0, buildJournalMode: "DELETE", labelEvery: 58,
  });
  log("fixture", { ...built, ms: Math.round(performance.now() - t0) });

  const results = {};
  const repeat = Number(process.env.BSS_REPEAT ?? 2);
  if (process.env.BSS_DIRECT !== "0") {
    for (let i = 0; i < repeat; i += 1) {
      for (const arm of ["A", "B"]) {
        setDist(arms[arm]);
        for (const kind of ["hidden", "visible"]) {
          const r = run({ mode: "suspend", arm, kind });
          (results[`direct/${arm}/${kind}`] ??= []).push(r);
        }
      }
    }
    // the visible suspension writes the same record in both arms
    const written = new Set(Object.entries(results).filter(([k]) => k.endsWith("/visible")).flatMap(([, runs]) => runs.map((r) => r.writtenSha)));
    log("direct.equivalence", { visibleRecordShapes: [...written] });
    assert.equal(written.size, 1, "the suspension record differs between arms");
    for (const r of [...(results["direct/A/hidden"] ?? []), ...(results["direct/B/hidden"] ?? [])]) assert.equal(r.written, false, "a hidden run must not write a suspension");
    for (const r of [...(results["direct/A/visible"] ?? []), ...(results["direct/B/visible"] ?? [])]) assert.equal(r.first.written && r.second.written, true, "a visible session must be suspended");
  }
  if (process.env.BSS_E2E === "1") {
    for (const arm of (process.env.BSS_E2E_ARMS ?? "A,B").split(",")) {
      setDist(arms[arm]);
      results[`e2e/${arm}`] = await endToEnd(arm);
    }
  }
  setDist(live);
  log("summary", Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Array.isArray(v) ? v.map(({ writtenSha, ...rest }) => rest) : v])));
  fs.rmSync(path.dirname(path.dirname(dbPath)), { recursive: true, force: true });
  log("cleanup", { removed: path.dirname(path.dirname(dbPath)) });
}

function run(args) {
  const r = spawnSync(process.execPath, ["--experimental-async-context-frame", "--expose-gc", "--max-old-space-size=12288", process.argv[1], "child", JSON.stringify(args)], { encoding: "utf8", env: process.env, maxBuffer: 64 * 1024 * 1024 });
  const result = `${r.stdout}`.split("\n").filter((l) => l.startsWith("RESULT ")).map((l) => JSON.parse(l.slice(7))).at(-1);
  if (r.status !== 0 || !result) {
    console.log(r.stdout.slice(-4000)); console.log(r.stderr.slice(-8000));
    throw new Error(`child ${JSON.stringify(args)} exited ${r.status}`);
  }
  log(`${args.mode}.${args.arm}.${args.kind}`, { ...result, writtenSha: undefined });
  return result;
}

// ---------------------------------------------------------------------------------------------------
async function child(args) {
  process.env.OPENCLAW_STATE_DIR = stateDir;
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const { o: suspendSession } = await import(path.join(DIST, "session-suspension-CB3NOJMt.js"));
  const pick = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    let sessionId; let sessionKey;
    if (args.kind === "visible") {
      // an ordinary visible session without a suspension (each call picks a fresh one)
      const row = db.prepare("SELECT session_key, current_session_id FROM session_nodes WHERE session_key LIKE 'agent:makaron:%' AND session_key NOT LIKE '%internal-session-effects%' AND current_session_id IS NOT NULL AND entry_valid = 1 AND entry_json NOT LIKE '%quotaSuspension%' ORDER BY random() LIMIT 1").get();
      sessionId = row.current_session_id; sessionKey = row.session_key;
    } else sessionId = `model-run-${randomUUID()}`;
    db.close();
    return { sessionId, sessionKey };
  };
  const once = async () => {
    const { sessionId, sessionKey } = pick();
    let last = performance.now(); let max = 0; const gaps = [];
    const timer = setInterval(() => { const now = performance.now(); const gap = now - last; last = now; if (gap > max) max = gap; if (gap > 100) gaps.push(Math.round(gap)); }, 5);
    const rss0 = process.resourceUsage().maxRSS;
    const heap0 = process.memoryUsage().heapUsed;
    const t = performance.now();
    await suspendSession({ cfg: config, sessionId, agentId: "makaron", reason: "manual", failedProvider: "vercel-ai-gateway", failedModel: "deepseek/deepseek-v4.1-flash-1017-ultrafast" });
    const totalMs = Math.round(performance.now() - t);
    clearInterval(timer);
    const now = performance.now(); if (now - last > max) max = now - last;
    let written = false; let writtenSha = null;
    const after = new DatabaseSync(dbPath, { readOnly: true });
    if (sessionKey) {
      const entry = JSON.parse(after.prepare("SELECT entry_json FROM session_nodes WHERE session_key = ?").get(sessionKey).entry_json);
      written = Boolean(entry.quotaSuspension);
      const { suspendedAt, expectedResumeBy, ...shape } = entry.quotaSuspension ?? {};
      writtenSha = sha(JSON.stringify({ shape, ttlMs: expectedResumeBy - suspendedAt })).slice(0, 16);
    } else written = after.prepare("SELECT count(*) AS n FROM session_nodes WHERE current_session_id = ?").get(sessionId).n > 0;
    after.close();
    return { totalMs, maxBlockMs: Math.round(max), maxRssGrowthMb: Math.round((process.resourceUsage().maxRSS - rss0) / 1024), heapAfterMb: Math.round((process.memoryUsage().heapUsed - heap0) / 1048576), written, writtenSha };
  };
  // first: a fresh process (includes one-time proofs a long-running Gateway already holds); second: steady state
  const first = await once();
  globalThis.gc?.();
  const second = await once();
  console.log(`RESULT ${JSON.stringify({ first, second, written: first.written || second.written, writtenSha: second.writtenSha })}`);
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------
// Part 2: a private Gateway, `openclaw infer model run --gateway`, a provider that answers 402.
async function endToEnd(arm) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
      const billing = /^bill/u.test(String(req.headers["x-bss-mode"] ?? "")) || /\/bill\//u.test(req.url ?? "");
      requests.push({ at: Date.now(), url: req.url, model: body.model, billing });
      if (billing) { res.writeHead(402, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: BILLING, type: "insufficient_funds" } })); return; }
      const chunk = (delta, finish) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(chunk({ role: "assistant", content: "{\"kind\":\"discuss\",\"title\":\"ok\",\"lines\":[]}" }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const standin = server.address().port;

  // configuration: the candidate's own config with loopback providers on the embedded runtime
  const base = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const armState = path.join(scratch, `e2e-${arm}`);
  fs.rmSync(armState, { recursive: true, force: true });
  fs.mkdirSync(armState, { recursive: true });
  // share the fixture database: the arms never run at the same time
  let port = Number(base.gateway?.port) + 60;
  const free = (p) => new Promise((resolve) => { const s = net.createServer(); s.once("error", () => resolve(false)); s.listen(p, "127.0.0.1", () => s.close(() => resolve(true))); });
  while (!(await free(port))) port += 7;
  const token = base.gateway?.auth?.token;
  const config = structuredClone(base);
  config.gateway = { ...(config.gateway ?? {}), port };
  const model = { id: "flash", name: "stand-in flash", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000000, maxTokens: 8000, api: "openai-completions", compat: { supportsUsageInStreaming: true, maxTokensField: "max_tokens" } };
  const providers = config.models.providers;
  const refs = [];
  for (const kind of ["ok", "bill1", "bill2", "bill3"]) {
    const id = `bss-${arm.toLowerCase()}-${kind}`;
    providers[id] = { baseUrl: `http://127.0.0.1:${standin}/${kind.startsWith("bill") ? "bill" : "ok"}/v1`, apiKey: `sk-bss-${arm}-${kind}-${Date.now()}`, api: "openai-completions", agentRuntime: { id: "openclaw" }, models: [model] };
    refs.push(`${id}/flash`);
  }
  const allow = config.agents?.defaults?.modelPolicy?.allow;
  if (Array.isArray(allow)) for (const ref of refs) if (!allow.includes(ref)) allow.push(ref);
  config.agents.defaults.models = { ...(config.agents.defaults.models ?? {}), ...Object.fromEntries(refs.map((ref) => [ref, { agentRuntime: { id: "openclaw" } }])) };
  if (Array.isArray(config.plugins?.load?.paths)) {
    const kept = config.plugins.load.paths.filter((p) => fs.existsSync(p));
    log(`e2e.${arm}.pluginPathsDropped`, config.plugins.load.paths.filter((p) => !kept.includes(p)));
    config.plugins.load.paths = kept;
  }
  // the stand-in providers run on the embedded runtime; codex would try an npm install at startup
  if (config.plugins?.entries?.codex) config.plugins.entries.codex.enabled = false;
  const worker = config.plugins?.entries?.["vlab-agent-worker-isolation"]?.config;
  if (worker) Object.assign(worker, { minWorkers: 1, maxWorkers: 1, warmSpareWorkers: 0 });
  const armConfig = path.join(armState, "openclaw.json");
  fs.writeFileSync(armConfig, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

  const env = { ...process.env, OPENCLAW_CONFIG_PATH: armConfig, OPENCLAW_STATE_DIR: stateDir, OPENCLAW_GATEWAY_PORT: String(port), TMPDIR: path.join(armState, "tmp"), XDG_CACHE_HOME: path.join(armState, "cache"), npm_config_cache: path.join(armState, "cache", "npm") };
  fs.mkdirSync(env.TMPDIR, { recursive: true }); fs.mkdirSync(env.XDG_CACHE_HOME, { recursive: true });
  delete env.VLAB_OPENCLAW_AGENT_RUNTIME;
  const lines = [];
  const proc = spawn(process.execPath, ["--max-old-space-size=12288", path.join(DIST, "index.js"), "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [proc.stdout, proc.stderr]) { s.setEncoding("utf8"); s.on("data", (c) => { for (const l of c.split(/\r?\n/u).filter(Boolean)) lines.push({ at: Date.now(), line: l }); if (lines.length > 40000) lines.splice(0, lines.length - 40000); }); }
  const { GatewayClient } = await import(path.join(DIST, "plugin-sdk", "gateway-runtime.js"));
  const connect = async () => {
    const deadline = Date.now() + 900_000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) throw new Error(`Gateway ${arm} exited ${proc.exitCode}\n${redact(lines.slice(-40).map((l) => l.line).join("\n"))}`);
      try {
        return await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => { client.stop(); reject(new Error("hello timeout")); }, 5_000);
          const client = new GatewayClient({ url: `ws://127.0.0.1:${port}`, token, deviceIdentity: null, clientName: "cli", mode: "cli", scopes: ["operator.admin", "operator.read", "operator.write"],
            onHelloOk: () => { clearTimeout(timeout); resolve(client); }, onConnectError: (e) => { clearTimeout(timeout); reject(e); } });
          client.start();
        });
      } catch { await sleep(1000); }
    }
    throw new Error(`Gateway ${arm} not ready`);
  };
  const t0 = Date.now();
  const client = await connect();
  const readyMs = Date.now() - t0;
  await sleep(Number(process.env.BSS_SETTLE_MS ?? 30_000));
  const pid = proc.pid;
  const rssMb = () => { try { return Math.round(Number(/VmRSS:\s+(\d+)/u.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024); } catch { return null; } };
  const hwmMb = () => { try { return Math.round(Number(/VmHWM:\s+(\d+)/u.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024); } catch { return null; } };

  // health probe: back-to-back requests; the longest wait is the main-thread stall
  let probing = true; const probe = { n: 0, maxMs: 0, over1s: [] };
  const prober = (async () => { while (probing) { const s = performance.now(); try { await client.request("health", {}, { timeoutMs: 600_000 }); } catch {} const d = performance.now() - s; probe.n += 1; if (d > probe.maxMs) probe.maxMs = d; if (d > 1000) probe.over1s.push(Math.round(d)); await sleep(100); } })();
  // asynchronous on purpose: the health prober in this process must keep running while the CLI waits
  const infer = (ref) => new Promise((resolve) => {
    const s = Date.now();
    const child = spawn(process.execPath, [path.join(DIST, "index.js"), "infer", "model", "run", "--gateway", "--model", ref, "--thinking", "off", "--json", "--prompt", "你是 V，在电话里讲清楚一件事。只输出 JSON。"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    for (const st of [child.stdout, child.stderr]) { st.setEncoding("utf8"); st.on("data", (c) => { out += c; }); }
    const kill = setTimeout(() => child.kill("SIGKILL"), 600_000);
    child.on("close", (code) => { clearTimeout(kill); resolve({ ref, exit: code, ms: Date.now() - s, billing: /billing|credit|insufficient/iu.test(out), tail: redact(out.trim().split("\n").slice(-2).join(" | ")).slice(0, 300) }); });
  });
  const turns = [];
  const measure = async (ref) => {
    probe.maxMs = 0; probe.over1s = [];
    const rss0 = rssMb();
    const t = await infer(ref);
    await sleep(3000); // the suspension write is queued behind the thrown error
    turns.push({ ...t, healthMaxMs: Math.round(probe.maxMs), healthOver1s: probe.over1s, rssBeforeMb: rss0, rssAfterMb: rssMb(), rssPeakMb: hwmMb() });
    log(`e2e.${arm}.turn`, turns.at(-1));
  };
  await measure(refs[0]); // control: 200
  for (const ref of refs.slice(1)) await measure(ref); // 402, each on a fresh provider key
  probing = false; await prober;
  const stallLines = lines.filter((l) => /liveness heartbeat delayed|lane task error|session-suspension|failed to persist quota/u.test(l.line)).map((l) => redact(l.line).slice(0, 300));
  client.stop(); proc.kill("SIGTERM");
  for (let i = 0; i < 30 && proc.exitCode === null; i += 1) await sleep(1000);
  if (proc.exitCode === null) proc.kill("SIGKILL");
  server.close();
  fs.rmSync(armState, { recursive: true, force: true });
  return { readyMs, turns, providerRequests: requests.length, stallLines: stallLines.slice(-20) };
}
