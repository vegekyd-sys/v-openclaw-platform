// Candidate test: a /vcc (claude-cli) turn that ends with sessions_yield must not send its yield status
// ("Turn yielded.") to the chat as the reply (cli-yield-echo).
//
// V 2026-12-14 10:41:48 CST, Feishu group oc_78ba435b: Opus 5.5 spawned a subagent, called
// sessions_yield, and then wrote "Turn yielded." as its last message; the CLI runner delivered it as the
// reply. The embedded runner aborts at the yield, so only runtimes whose turn continues after the tool
// result (claude-cli) can do this.
//
// Shared VLab has no Claude login, so `claude` is lab/candidate/fake-claude.mjs: it calls the loopback tools
// the prompt names ("FAKECC call <tool> <json>") over the Gateway's MCP loopback, as Claude Code does, and
// then writes the final text the prompt names ("FAKECC final <text>"), as the model did. Everything else is
// real: private Gateway on the candidate runtime, chat.send (the dispatch path channels use), the claude-cli
// harness through the Agent SDK plugin, the loopback capture that records the yield, sessions_spawn of a real
// child run (also on the stand-in) and buildCliRunResult.
//
// Three turns per arm, each on its own session:
//   echo   sessions_spawn + sessions_yield, then "Turn yielded."            (the V incident)
//   wait   sessions_spawn + sessions_yield, then a real waiting reply        (V 2026-11-15, 2026-12-01)
//   plain  no tools, a normal reply                                          (every other turn)
// CYE_ARM=baseline  V's bytes: the echo turn's chat final carries "Turn yielded.".
// CYE_ARM=fixed     patched bytes: the echo turn ends silent (no "Turn yielded." in any chat event);
//                   wait and plain are delivered unchanged in both arms.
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

const arm = process.env.CYE_ARM ?? "fixed";
assert(["baseline", "fixed"].includes(arm));
const model = process.env.CYE_MODEL ?? "anthropic/claude-opus-5-5"; // production /vcc

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const dist = path.join(runtime, "openclaw", "dist");
const scratch = process.env.VLAB_CANDIDATE_DATA ?? stateDir;
for (const dir of ["tmp", "cache"]) fs.mkdirSync(path.join(scratch, dir), { recursive: true, mode: 0o700 });

// ---- the bytes under test ----
const EXPECTED = {
  baseline: {
    "execute.runtime-DRmvah87.js": "2cb9b0e9ba7706db85dd322a3b98e48740cfbe68c2db283a0046778ef6b419d5",
    "cli-runner-CQZaLUVE.js": "014de572e871b386877edb5c12f2d6fe1d12e021e30a3766c2da5e9adb0e550b",
  },
  fixed: {
    "execute.runtime-DRmvah87.js": "cc425ab521d1771125cf666a13c2d1d72299a6a7a3224dafe9deb95f0c55f553",
    "cli-runner-CQZaLUVE.js": "bb6aa754711e2cd408310296611437044e36461cc4777eab93081614a130295c",
  },
}[arm];
const bytes = {};
for (const [name, want] of Object.entries(EXPECTED)) {
  bytes[name] = sha256(fs.readFileSync(path.join(dist, name)));
  assert.equal(bytes[name], want, `${arm}: ${name} is not the expected bytes`);
}

// ---- the stand-in claude, private to this run ----
const cliBin = path.join(scratch, "fake-claude-bin");
fs.mkdirSync(cliBin, { recursive: true });
const fakeScript = path.resolve("lab/candidate/fake-claude.mjs");
assert(fs.readFileSync(fakeScript, "utf8").includes("FAKECC final"), "fake claude cannot write a chosen final text");
const fakeLog = path.join(scratch, "fake-claude.jsonl");
fs.writeFileSync(path.join(cliBin, "claude"), [
  "#!/bin/sh",
  `export FAKE_CLAUDE_LOG=${JSON.stringify(fakeLog)}`,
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

const events = [];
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
          onEvent: (event) => { if (event?.event === "chat" || event?.event === "agent") events.push({ at: Date.now(), event: event.event, payload: event.payload }); },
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
const messageText = (message) => {
  if (!message) return "";
  if (typeof message === "string") return message;
  const content = message.content ?? message.text;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === "string" ? b : b?.text ?? "")).join("");
  return "";
};

const YIELD_MESSAGE = "等子会话返回结果，再回复用户。";
const WAIT_REPLY = "我起了一个临时子会话，结果回来我再告诉你。";
const PLAIN_REPLY = "这是一条正常的最终回复。";
const SCENARIOS = {
  echo: { yields: true, final: "Turn yielded." },
  wait: { yields: true, final: WAIT_REPLY },
  plain: { yields: false, final: PLAIN_REPLY },
};

async function chatTurn(name) {
  const scenario = SCENARIOS[name];
  const sessionKey = `agent:makaron:feishu:group:oc_cye_${arm}_${name}_${Date.now()}`;
  const tag = `ZVcye-${arm}-${name}-${crypto.randomBytes(2).toString("hex")}`;
  const directives = scenario.yields ? [
    `FAKECC call sessions_spawn ${JSON.stringify({ task: `${tag} 子会话：只回复 done。`, model, label: `cye-${name}` })}`,
    `FAKECC call sessions_yield ${JSON.stringify({ message: YIELD_MESSAGE })}`,
  ] : [];
  const message = [`${tag} 自动化测试（候选里的 fake claude 按指令调用）。`, ...directives, `FAKECC final ${scenario.final}`].join("\n");
  const fakeBefore = readFake().length;
  const started = Date.now();
  // the session runs on the production /vcc model (claude-cli), as `/vcc` would set it
  const patched = await client.request("sessions.patch", { key: sessionKey, model });
  assert(patched, `${name}: sessions.patch returned nothing`);
  const sent = await client.request("chat.send", {
    agentId: "makaron", sessionKey, message, deliver: false, timeoutMs: 600000,
    idempotencyKey: `cli-yield-echo-${arm}-${name}-${Date.now()}`,
  });
  const runId = sent?.runId;
  assert(runId, `${name}: chat.send returned no runId: ${JSON.stringify(sent).slice(0, 200)}`);
  const waited = await client.request("agent.wait", { runId, timeoutMs: 600000 }, { timeoutMs: 620000 });
  await sleep(3_000); // let the final chat event and the delivery settle
  const runEvents = events.filter((e) => e.at >= started && e.payload?.runId === runId);
  const chat = runEvents.filter((e) => e.event === "chat").map((e) => ({ state: e.payload.state, text: messageText(e.payload.message).slice(0, 200) }));
  const fake = readFake().slice(fakeBefore);
  const calls = fake.filter((e) => (e.kind === "call" || e.kind === "call-error") && e.turn === fake.find((x) => x.kind === "final-override" && x.report.includes(tag))?.turn)
    .map((e) => ({ tool: e.tool, isError: e.isError === true || Boolean(e.error), text: String(e.text ?? e.error ?? "").slice(0, 200) }));
  const log = lines.filter((l) => l.at >= started);
  const cliTurn = log.map((l) => l.line).find((l) => /cli turn: provider=claude-cli/u.test(l)) ?? null;
  const visible = chat.filter((c) => c.text).map((c) => c.text);
  return {
    name, sessionKey, runId, status: waited?.status, secs: Math.round((Date.now() - started) / 1000),
    calls, chat, visible, cliTurn: cliTurn ? cliTurn.slice(cliTurn.indexOf("cli turn")) : null,
    sawYieldStatus: visible.some((t) => /turn yielded/iu.test(t)),
    sawFinal: visible.some((t) => t.includes(scenario.final)),
  };
}

startGateway();
try {
  await connectGateway();
  const echo = await chatTurn("echo");
  const wait = await chatTurn("wait");
  const plain = await chatTurn("plain");
  const summary = { arm, claude: version, model, bytes, turns: [echo, wait, plain] };
  console.log(JSON.stringify(summary, null, 1));

  for (const t of [echo, wait, plain]) assert.equal(t.status, "ok", `${t.name}: run did not finish ok`);
  // the yield really happened: the spawn was accepted and sessions_yield returned status yielded
  for (const t of [echo, wait]) {
    assert.deepEqual(t.calls.map((c) => c.tool), ["sessions_spawn", "sessions_yield"], `${t.name}: tool calls ${JSON.stringify(t.calls)}`);
    assert(t.calls.every((c) => !c.isError), `${t.name}: a tool call failed: ${JSON.stringify(t.calls)}`);
    assert.match(t.calls[1].text, /"status": ?"yielded"/u, `${t.name}: sessions_yield did not yield: ${t.calls[1].text}`);
  }
  // a real waiting reply after the yield, and a normal turn, are delivered in both arms
  assert(wait.sawFinal, `wait: the waiting reply was not delivered: ${JSON.stringify(wait.chat)}`);
  assert(plain.sawFinal, `plain: the normal reply was not delivered: ${JSON.stringify(plain.chat)}`);
  if (arm === "baseline") {
    assert(echo.sawYieldStatus, `baseline: "Turn yielded." was not delivered (failure path not hit): ${JSON.stringify(echo.chat)}`);
  } else {
    assert.equal(echo.sawYieldStatus, false, `fixed: "Turn yielded." still reached the chat: ${JSON.stringify(echo.chat)}`);
  }
  console.log(`cli-yield-echo ${arm}: ok`);
} catch (error) {
  console.error(redact(lines.slice(-80).map((l) => l.line).join("\n")));
  throw error;
} finally {
  client?.stop();
  gateway.kill("SIGTERM");
  await sleep(3_000);
  if (gateway.exitCode === null) gateway.kill("SIGKILL");
}
