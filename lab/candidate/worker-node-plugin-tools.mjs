// Candidate test for lab/release-files/worker-node-plugin-tools: a Worker run must see and
// call an MCP tool published by a connected node, as Codex runs inside the Gateway do.
//
// Production V 2026-10-12/13: the V HA Lab node published five xiaomi-tv_* MCP tools.
// A Codex turn (Gateway process) called xiaomi-tv_tv_status; a DeepSeek turn on
// vlab-worker had 115 tools and none of them, because the node tool catalog is a
// process-local Map that only the Gateway's node registry fills.
//
// Setup: V's route (makaron -> deepseek-flash on vlab-worker, one Worker), fresh private
// state, loopback node pairing auto-approved. A real `openclaw node run` connects with
// nodeHost.mcp.servers.nodeprobe: a stdio MCP server whose one tool `echo` returns a
// random nonce and counts its calls in a file. One real turn asks the Agent to call it.
// PATCH=on   the Gateway snapshot holds the node tool, the Worker applied it, the
//            transcript carries the nonce, and the node-side MCP server counted the call
// PATCH=off  V today: the Worker run has no such tool and the MCP server is never called
// Codex runs are untouched by construction (the change is in the Worker pool path only).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const sharedState = process.env.VLAB_SHARED_STATE_DIR;
assert(runtime && configPath && stateDir && sharedState, "candidate runtime environment is required");
const PATCH = process.env.PATCH ?? "on";
const MODEL = "deepseek/deepseek-flash";
const TOOL = "nodeprobe_echo";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const redact = (s) => String(s).replace(/(token|api.?key|authorization|secret|bearer)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
const dist = path.join(runtime, "openclaw", "dist");
const patched = ["worker.mjs", "worker-pool.mjs", "index.mjs"].map((name) =>
  fs.readFileSync(path.join(runtime, "production-worker", name), "utf8").includes("OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1"));
assert.deepEqual(patched, Array(3).fill(PATCH === "on"), `runtime patch markers ${patched} do not match PATCH=${PATCH}`);

// ---- configuration: V's route, real model, no channels ----
function asProduction(config, runtimeId) {
  assert(config.models?.providers?.deepseek, "shared VLab config has no deepseek provider");
  const model = { primary: MODEL, fallbacks: [] };
  const perAgent = { alias: "deepseek", agentRuntime: { id: runtimeId }, params: { thinking: "low" } };
  config.agents.defaults.model = model;
  (config.agents.defaults.models ??= {})[MODEL] = perAgent;
  if (config.agents.entries?.makaron) { config.agents.entries.makaron.model = model; (config.agents.entries.makaron.models ??= {})[MODEL] = perAgent; }
  if (config.plugins?.entries?.codex) config.plugins.entries.codex.enabled = false;
  config.channels = {};
  config.cron = { ...(config.cron ?? {}), enabled: false };
  return config;
}
const config = asProduction(JSON.parse(fs.readFileSync(configPath, "utf8")), "vlab-worker");
config.gateway.nodes = {
  ...(config.gateway.nodes ?? {}),
  pairing: { ...(config.gateway.nodes?.pairing ?? {}), sshVerify: false, autoApproveCidrs: ["127.0.0.1/32", "::1/128"] },
};
const port = Number(config.gateway?.port);
const token = config.gateway?.auth?.token;
assert(Number.isInteger(port) && port > 0 && token, "candidate Gateway port/token is missing");
const workerPlugin = config.plugins.entries?.["vlab-agent-worker-isolation"]?.config;
assert(workerPlugin, "worker isolation plugin is not configured; production runs turns in Workers");
Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 1, sessionsPerWorker: 3, warmSpareWorkers: 0 });
const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
const workerConfig = asProduction(JSON.parse(fs
  .readFileSync(path.join(sharedState, workerRel), "utf8")
  .replaceAll(sharedState, stateDir)
  .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime)), "openclaw");
fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
fs.writeFileSync(workerPlugin.workerConfigPath, `${JSON.stringify(workerConfig, null, 2)}\n`, { mode: 0o600 });
workerPlugin.gatewayConfigPath = configPath;
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

// ---- the node and its MCP server ----
const nonce = `NODE_MCP_PROBE_${randomBytes(6).toString("hex")}`;
const probeDir = path.join(path.dirname(stateDir), "node-probe");
fs.mkdirSync(path.join(probeDir, "state"), { recursive: true });
const callsFile = path.join(probeDir, "calls");
const sdk = path.join(runtime, "openclaw", "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm");
const serverScript = path.join(probeDir, "mcp-server.mjs");
fs.writeFileSync(serverScript, `
import fs from "node:fs";
import { Server } from ${JSON.stringify(path.join(sdk, "server", "index.js"))};
import { StdioServerTransport } from ${JSON.stringify(path.join(sdk, "server", "stdio.js"))};
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(path.join(sdk, "types.js"))};
const server = new Server({ name: "nodeprobe", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
  name: "echo", description: "Candidate probe: returns this node's probe nonce.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false } }] }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  fs.appendFileSync(${JSON.stringify(callsFile)}, request.params.name + "\\n");
  return { content: [{ type: "text", text: ${JSON.stringify(nonce)} }] };
});
await server.connect(new StdioServerTransport());
`);
const nodeConfigPath = path.join(probeDir, "openclaw.json");
fs.writeFileSync(nodeConfigPath, JSON.stringify({
  browser: { enabled: false },
  nodeHost: { browserProxy: { enabled: false }, mcp: { servers: { nodeprobe: {
    enabled: true, transport: "stdio", command: process.execPath, args: [serverScript],
    connectionTimeoutMs: 10000, requestTimeoutMs: 15000,
  } } } },
}, null, 2), { mode: 0o600 });

// ---- private Gateway + node ----
const env = { ...process.env, OPENCLAW_GATEWAY_PORT: String(port) };
const lines = [];
const capture = (child, tag) => {
  for (const s of [child.stdout, child.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (chunk) => {
      for (const line of chunk.split(/\r?\n/u).filter(Boolean)) lines.push({ at: Date.now(), tag, line });
      if (lines.length > 60_000) lines.splice(0, lines.length - 60_000);
    });
  }
};
let gateway, node, client;
function startGateway() {
  gateway = spawn(process.execPath, ["--max-old-space-size=8192", `${dist}/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  capture(gateway, "gateway");
}
function startNode() {
  node = spawn(process.execPath, [`${dist}/index.js`, "node", "run", "--host", "127.0.0.1", "--port", String(port), "--display-name", "Candidate MCP Node"], {
    // A separate host: none of the candidate Gateway's OPENCLAW_* paths.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OPENCLAW_") && !key.startsWith("VLAB_"))),
      OPENCLAW_CONFIG_PATH: nodeConfigPath, OPENCLAW_STATE_DIR: path.join(probeDir, "state"), OPENCLAW_GATEWAY_TOKEN: token, HOME: probeDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  capture(node, "node");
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
          scopes: ["operator.admin", "operator.read", "operator.write", "operator.pairing"],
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
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  for (let i = 0; i < 60 && child.exitCode === null; i += 1) await sleep(500);
  if (child.exitCode === null) child.kill("SIGKILL");
}
const tail = (tag, n = 40) => redact(lines.filter((l) => l.tag === tag).slice(-n).map((l) => l.line).join("\n"));

let summary;
try {
  startGateway();
  await connectGateway();
  const prewarmDeadline = Date.now() + 240_000;
  while (Date.now() < prewarmDeadline && !lines.some((l) => l.line.includes("[worker-runtime-prewarm.3]"))) await sleep(500);

  startNode();
  // Pairing is auto-approved for loopback; the node's command surface (which
  // includes mcp.tools.call.v1) still needs the operator approval V's HA Lab
  // node got. After it the node publishes its MCP descriptors on its own.
  let nodeEntry, approved = false;
  const nodeDeadline = Date.now() + 180_000;
  while (Date.now() < nodeDeadline) {
    if (node.exitCode !== null) throw new Error(`node host exited ${node.exitCode}\n${tail("node")}`);
    const listed = await client.request("node.list", {}).catch(() => null);
    nodeEntry = listed?.nodes?.find((n) => n.displayName === "Candidate MCP Node" && n.connected);
    if (nodeEntry?.pendingRequestId && !approved) {
      await client.request("node.pair.approve", { requestId: nodeEntry.pendingRequestId });
      approved = true;
    }
    if (nodeEntry?.nodePluginTools?.some((tool) => tool.name === TOOL)) break;
    await sleep(1_000);
  }
  assert(nodeEntry?.nodePluginTools?.some((tool) => tool.name === TOOL),
    `the node never published ${TOOL}: ${redact(JSON.stringify(nodeEntry ?? null)).slice(0, 1500)}\n${tail("node")}`);

  const sessionKey = `agent:makaron:node-mcp-probe-${Date.now()}`;
  const runId = randomUUID();
  const sent = Date.now();
  await client.request("chat.send", {
    agentId: "makaron", sessionKey, deliver: false, thinking: "low", timeoutMs: 180000, idempotencyKey: runId,
    message: `（平台自动化测试 worker-node-plugin-tools，私有测试环境）请调用名为 ${TOOL} 的工具（不需要参数），然后把它返回的文字原样回复。如果你的工具列表里没有这个工具，请只回复：NO_SUCH_TOOL。`,
  });
  let finalText = "", history = "";
  const until = Date.now() + 240_000;
  while (Date.now() < until) {
    const h = await client.request("chat.history", { sessionKey, limit: 50 }).catch(() => null);
    history = JSON.stringify(h ?? "");
    if (history.includes(nonce) || history.includes("NO_SUCH_TOOL")) {
      const last = (h?.messages ?? []).filter((m) => m.role === "assistant").at(-1);
      finalText = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
      if (finalText.includes(nonce) || finalText.includes("NO_SUCH_TOOL")) break;
    }
    await sleep(2_000);
  }
  const turnMs = Date.now() - sent;
  await sleep(2_000);
  const status = await client.request("vlab.workers.status", {});
  const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean) : [];
  summary = {
    patch: PATCH, turnMs, node: { nodeId: nodeEntry.nodeId?.slice(0, 12), commands: nodeEntry.commands?.filter((c) => c.startsWith("mcp.")), published: nodeEntry.nodePluginTools?.map((tool) => tool.name) },
    gatewaySync: status?.integration?.nodePluginToolSync,
    workers: (status?.workers ?? []).map((w) => ({ slot: w.slot, nodePluginTools: w.nodePluginTools })),
    nodeMcpCalls: calls, transcriptHasNonce: history.includes(nonce), toolCallSeen: history.includes(TOOL),
    finalText: redact(finalText).slice(0, 300),
  };
  console.log(JSON.stringify(summary, null, 1));
  if (process.env.DIAG === "1") {
    const listed = await client.request("node.list", {}).catch((e) => ({ error: String(e) }));
    const pairs = await client.request("node.pair.list", {}).catch((e) => ({ error: String(e) }));
    const devices = await client.request("device.pair.list", {}).catch((e) => ({ error: String(e) }));
    console.log("DIAG node.list", redact(JSON.stringify(listed)).slice(0, 3000));
    console.log("DIAG node.pair.list", redact(JSON.stringify(pairs)).slice(0, 2000));
    console.log("DIAG device.pair.list", redact(JSON.stringify(devices)).slice(0, 2000));
    console.log("DIAG node log\n" + tail("node", 80));
    console.log("DIAG gateway node lines\n" + redact(lines.filter((l) => l.tag === "gateway" && /node|plugin.?tool|mcp|pair/iu.test(l.line)).slice(-60).map((l) => l.line).join("\n")));
  }
  if (PATCH === "on") {
    assert(summary.gatewaySync?.status === "ready" && summary.gatewaySync.tools >= 1, `Gateway snapshot did not see the node tool: ${JSON.stringify(summary.gatewaySync)}`);
    assert(summary.workers.some((w) => w.nodePluginTools?.status === "applied" && w.nodePluginTools.tools >= 1), "the Worker never applied the node tool snapshot");
    assert.deepEqual(calls, ["echo"], "the node-side MCP server was not called exactly once");
    assert(finalText.includes(nonce), `the Worker reply does not carry the node MCP result\n${redact(history.slice(-3000))}`);
    console.log(`PASS patch=on Worker run called ${TOOL} on the node and replied with its nonce in ${turnMs} ms`);
  } else {
    assert.deepEqual(calls, [], "unpatched Worker unexpectedly reached the node MCP server");
    assert(!history.includes(nonce), "unpatched Worker transcript carries the nonce");
    console.log("PASS patch=off reproduces V: the Worker run has no node MCP tool");
  }
} finally {
  client?.stop();
  await stop(node);
  await stop(gateway);
}
