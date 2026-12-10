// Candidate test: a /vcc (claude-cli) turn gets the progress-card adoption sentence in its system prompt
// (cli-progress-card-prompt-v1), only where the embedded attempt would add it, and the live process is kept.
//
// Shared VLab has no Claude (or Google) login, so `claude` is lab/candidate/fake-claude.mjs: it speaks the Agent
// SDK stream-json protocol, keeps every system prompt it receives (FAKE_CLAUDE_PROMPT_DIR: spawn flags and the
// SDK's initialize request) and calls loopback tools on request ("FAKECC call <tool> <json>"). Everything else is
// real: private Gateway on the candidate runtime, the claude-cli harness through the Agent SDK plugin, CLI prepare
// (tool surface, gates, binding hash, live-session reuse), the loopback MCP bridge and progressCard.put.
// It does NOT show whether a real model then keeps the card: that is checked on V (lab/cli-progress-card-prompt.md).
// /neon (antigravity-cli) goes through the same prepare code; no stand-in agy here.
//
// CPP_ARM=baseline  V's bytes: no sentence anywhere, with a paired renderer present; progress_card is still
//                   reachable (the tool was always there).
// CPP_ARM=fixed     patched bytes: the sentence is in the first turn's system prompt of a Feishu DM session,
//                   exactly once; the second turn reuses the same live process; the agent's main session gets none.
//
// Channels and cron are cleared so the private Gateway cannot take events from shared VLab.

import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
assert(runtime && configPath && stateDir, "candidate runtime environment is required");

const arm = process.env.CPP_ARM ?? "fixed";
assert(["baseline", "fixed"].includes(arm));
const model = process.env.CPP_MODEL ?? "anthropic/claude-opus-5-5"; // production /vcc
const SENTENCE = "During multi-step work, keep your progress card current with the progress_card tool; the user follows it instead of reading the transcript.";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const dist = path.join(runtime, "openclaw", "dist");
const scratch = process.env.VLAB_CANDIDATE_DATA ?? stateDir;
for (const dir of ["tmp", "cache"]) fs.mkdirSync(path.join(scratch, dir), { recursive: true, mode: 0o700 });

// ---- the bytes under test ----
const PREPARE = "prepare.runtime-D3AbdIWf.js";
const EXPECTED = {
  baseline: "58b970b347f61ee87fca55f37152818b17630a6bfa1ed042c36256a290fd6f99",
  fixed: "76aaac7c34f2efa46b246e2a9e6a9d3cb80b09f1fd5059905cf0e1a1e5a431ed",
}[arm];
const prepareSha = sha256(fs.readFileSync(path.join(dist, PREPARE)));
assert.equal(prepareSha, EXPECTED, `${arm}: ${PREPARE} is not the expected bytes`);

// ---- the stand-in claude, private to this run ----
const cliBin = path.join(scratch, "fake-claude-bin");
fs.mkdirSync(cliBin, { recursive: true });
const fakeScript = path.resolve("lab/candidate/fake-claude.mjs");
assert(fs.existsSync(fakeScript), "fake claude script missing");
assert(fs.readFileSync(fakeScript, "utf8").includes("FAKE_CLAUDE_PROMPT_DIR"), "fake claude cannot keep prompts");
const fakeLog = path.join(scratch, "fake-claude.jsonl");
const promptDir = path.join(scratch, "fake-claude-prompts");
// The harness may hand the child a filtered environment, so the stand-in's settings live in the wrapper.
fs.writeFileSync(path.join(cliBin, "claude"), [
  "#!/bin/sh",
  `export FAKE_CLAUDE_LOG=${JSON.stringify(fakeLog)} FAKE_CLAUDE_PROMPT_DIR=${JSON.stringify(promptDir)}`,
  `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} "$@"`,
  "",
].join("\n"), { mode: 0o755 });
const baseEnv = {
  ...process.env,
  PATH: `${cliBin}:${process.env.PATH}`,
  DISABLE_AUTOUPDATER: "1",
  TMPDIR: path.join(scratch, "tmp"),
  XDG_CACHE_HOME: path.join(scratch, "cache"),
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1", // as on V (PR #74)
  FAKE_CLAUDE_LOG: fakeLog,
  FAKE_CLAUDE_PROMPT_DIR: promptDir,
};
const version = execFileSync(path.join(cliBin, "claude"), ["--version"], { env: baseEnv, encoding: "utf8" }).trim();

// ---- private config: no channels, no cron, production /vcc entry ----
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const port = Number(config.gateway?.port);
const token = config.gateway?.auth?.token;
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");
config.channels = {};
config.cron = { ...(config.cron ?? {}), enabled: false };
const workerPlugin = config.plugins.entries?.["vlab-agent-worker-isolation"]?.config;
if (workerPlugin) {
  Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 1, warmSpareWorkers: 0 });
  const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
  assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
  const workerConfig = fs
    .readFileSync(path.join(process.env.VLAB_SHARED_STATE_DIR, workerRel), "utf8")
    .replaceAll(process.env.VLAB_SHARED_STATE_DIR, stateDir)
    .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime);
  fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
  fs.writeFileSync(workerPlugin.workerConfigPath, workerConfig, { mode: 0o600 });
  workerPlugin.gatewayConfigPath = configPath;
}
// Plugins loaded from the state dir (e.g. v-map-cards) are relocated with it but not copied: load the shared copy.
if (Array.isArray(config.plugins?.load?.paths)) {
  config.plugins.load.paths = config.plugins.load.paths.flatMap((p) => {
    if (typeof p !== "string" || fs.existsSync(p) || !p.startsWith(`${stateDir}/`)) return [p];
    const shared = path.join(process.env.VLAB_SHARED_STATE_DIR, path.relative(stateDir, p));
    return fs.existsSync(shared) ? [shared] : [];
  });
}
config.agents.entries.makaron.models ??= {};
config.agents.entries.makaron.models[model] = { params: { thinking: "high" }, agentRuntime: { id: "claude-cli" } };
const allow = config.agents.defaults.modelPolicy?.allow;
if (Array.isArray(allow) && !allow.includes(model)) allow.push(model);
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
const sharedNpm = path.join(process.env.VLAB_SHARED_STATE_DIR, "npm");
if (!fs.existsSync(path.join(stateDir, "npm"))) {
  assert.equal(spawnSync("cp", ["-a", "--reflink=auto", sharedNpm, path.join(stateDir, "npm")]).status, 0, "copy managed npm plugins");
}

const env = { ...baseEnv, OPENCLAW_GATEWAY_PORT: String(port), OPENCLAW_PATH_BOOTSTRAPPED: "1", npm_config_cache: path.join(scratch, "cache", "npm") };

// ---- the renderer gate, read the way prepare reads it (same chunk, this state dir) ----
// Shared VLab has no paired card renderer (V has: Control UI / apps). Both arms seed one in this run's private
// state - a "web" platform record without tokens, so nothing can connect as it - written with the dist's own
// pairing store after the Gateway created its state database and before the first turn reads the gate.
const pairing = await import(`${dist}/device-pairing-WbMm3LtM.js`);
const pairedRendererBefore = await pairing.a(stateDir);
async function seedRenderer() {
  if (pairedRendererBefore) return false;
  const now = Date.now();
  await pairing.b(stateDir, async (paired) => {
    paired["cpp-candidate-renderer"] = {
      deviceId: "cpp-candidate-renderer", publicKey: "cpp-candidate-renderer-no-key", displayName: "candidate renderer",
      platform: "web", clientId: "openclaw-control-ui", clientMode: "webchat", role: "operator", roles: ["operator"],
      scopes: [], approvedScopes: [], tokens: {}, createdAtMs: now, approvedAtMs: now,
    };
    return { persist: true, value: undefined };
  });
  pairing.o();
  return true;
}

const lines = [];
let gateway;
let gatewayStarts = 0;
function startGateway() {
  gatewayStarts += 1;
  gateway = spawn(process.execPath, ["--max-old-space-size=4096", `${dist}/index.js`, "gateway", "--port", String(port)], {
    env, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [gateway.stdout, gateway.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (chunk) => {
      for (const line of chunk.split(/\r?\n/u).filter(Boolean)) lines.push({ at: Date.now(), line });
      if (lines.length > 40_000) lines.splice(0, lines.length - 40_000);
    });
  }
}

let client;
async function connectGateway() {
  const { GatewayClient } = await import(`${dist}/plugin-sdk/gateway-runtime.js`);
  const deadline = Date.now() + 900_000;
  let lastError;
  while (Date.now() < deadline) {
    if (gateway.exitCode !== null) {
      if (gatewayStarts === 1 && lines.some((l) => /Restart OpenClaw so state migrations run/u.test(l.line))) {
        startGateway();
        continue;
      }
      throw new Error(`Gateway exited ${gateway.exitCode}\n${redact(lines.slice(-60).map((l) => l.line).join("\n"))}`);
    }
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { client?.stop(); reject(new Error("hello timeout")); }, 5_000);
        client = new GatewayClient({
          url: `ws://127.0.0.1:${port}`, token, deviceIdentity: null, clientName: "cli", mode: "cli",
          scopes: ["operator.admin", "operator.read", "operator.write"],
          onHelloOk: () => { clearTimeout(timeout); resolve(); },
          onConnectError: (error) => { clearTimeout(timeout); reject(error); },
        });
        client.start();
      });
      return;
    } catch (error) {
      lastError = error;
      client?.stop();
      await sleep(1_000);
    }
  }
  throw lastError ?? new Error("candidate Gateway did not become ready");
}

const readFake = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const PLAN = { plan: [{ step: "读需求", status: "completed" }, { step: "改代码", status: "in_progress" }, { step: "跑测试", status: "pending" }] };

async function turn(name, sessionKey, calls = []) {
  const tag = `ZVcpp-${arm}-${name}-${crypto.randomBytes(2).toString("hex")}`;
  const message = [`${tag} 自动化测试（候选里的 fake claude 按指令调用）。`, ...calls.map(([tool, args]) => `FAKECC call ${tool} ${JSON.stringify(args)}`)].join("\n");
  const before = readFake().length;
  const started = Date.now();
  const child = spawn(process.execPath, [
    `${dist}/index.js`, "agent", "--agent", "makaron", "--session-key", sessionKey,
    "--model", model, "--message", message, "--json", "--timeout", "600",
  ], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (c) => { stdout += c; });
  child.stderr.on("data", (c) => { stderr += c; });
  const exit = await new Promise((resolve) => child.on("close", resolve));
  let meta;
  try { meta = JSON.parse(stdout.slice(stdout.indexOf("{"))); } catch {}
  const agentMeta = meta?.result?.meta?.agentMeta ?? meta?.meta?.agentMeta ?? meta?.agentMeta;
  const reply = String(meta?.result?.payloads?.map((p) => p.text).join("\n") ?? meta?.payloads?.map((p) => p.text).join("\n") ?? "");
  const fake = readFake().slice(before);
  const replyEntry = fake.find((e) => e.kind === "reply" && e.reply.includes(tag));
  const pid = replyEntry?.pid;
  // prompts this process received: at spawn and in the SDK initialize (only when the process is new)
  const prompts = readFake().filter((e) => e.kind === "prompt" && e.pid === pid).map((e) => {
    const text = fs.readFileSync(e.file, "utf8");
    return { source: e.source, chars: e.chars, sentence: text.split(SENTENCE).length - 1, sha256: sha256(text).slice(0, 16) };
  });
  const tools = fake.find((e) => e.kind === "tools" && e.pid === pid);
  return {
    name, sessionKey, exit, secs: Math.round((Date.now() - started) / 1000),
    ran: agentMeta ? { provider: agentMeta.provider, model: agentMeta.model } : null,
    pid, spawnedThisTurn: fake.some((e) => e.kind === "spawn" && e.pid === pid),
    offersProgressCard: tools ? tools.names?.includes("progress_card") ?? null : null,
    toolCount: tools?.count ?? null,
    calls: fake.filter((e) => e.kind === "call" || e.kind === "call-error").map((e) => ({ tool: e.tool, isError: e.isError, error: e.error, text: String(e.text ?? "").slice(0, 160) })),
    prompts,
    replyTagged: reply.includes(tag),
    stderr: exit === 0 ? undefined : redact(stderr).slice(-800),
  };
}

startGateway();
try {
  await connectGateway();
  const seeded = await seedRenderer();
  const pairedRenderer = await pairing.a(stateDir);
  const dm = `agent:makaron:feishu:direct:ou_cpp_${arm}_${Date.now()}`;
  const first = await turn("dm1", dm, [["progress_card", PLAN]]);
  const second = await turn("dm2", dm, [["progress_card", { plan: PLAN.plan.map((s) => ({ ...s, status: "completed" })) }]]);
  const main = await turn("main", "agent:makaron:main");
  const summary = { arm, claude: version, model, prepareSha, pairedRendererBefore, seeded, pairedRenderer, turns: [first, second, main] };
  console.log(JSON.stringify(summary, null, 1));

  for (const t of [first, second, main]) {
    assert.equal(t.exit, 0, `${t.name}: openclaw agent failed`);
    assert(t.replyTagged, `${t.name}: reply was not the stand-in's`);
    assert(t.pid, `${t.name}: no stand-in process answered`);
  }
  // the stand-in saw the prompt it was given
  assert(first.spawnedThisTurn && first.prompts.length > 0, `first turn delivered no system prompt to the stand-in: ${JSON.stringify(first.prompts)}`);
  assert(main.prompts.length > 0, "main-session turn delivered no system prompt");
  // progress_card is reachable over the loopback in both arms (the tool surface is unchanged)
  for (const t of [first, second]) {
    assert.equal(t.offersProgressCard, true, `${t.name}: the loopback does not list progress_card`);
    assert.deepEqual(t.calls.map((c) => [c.tool, c.isError === true || Boolean(c.error)]), [["progress_card", false]], `${t.name}: progress_card call failed: ${JSON.stringify(t.calls)}`);
  }
  assert(pairedRenderer, "no paired card renderer after seeding: the gate would decline in both arms");
  const count = (t) => t.prompts.reduce((n, p) => n + p.sentence, 0);
  assert.equal(count(main), 0, "the agent's main session got the sentence");
  if (arm === "baseline") {
    assert.equal(count(first), 0, "baseline already carries the sentence");
  } else {
    assert.equal(count(first), 1, `the sentence is not in the DM session's system prompt exactly once: ${JSON.stringify(first.prompts)}`);
  }
  // the binding is not disturbed: the second turn runs in the same live process
  assert.equal(second.pid, first.pid, "the second turn did not reuse the live claude process");
  assert.equal(second.spawnedThisTurn, false, "a new claude process was spawned for the second turn");
} catch (error) {
  console.error(redact(lines.slice(-80).map((l) => l.line).join("\n")));
  throw error;
} finally {
  client?.stop();
  gateway.kill("SIGTERM");
  await sleep(3_000);
  if (gateway.exitCode === null) gateway.kill("SIGKILL");
}
