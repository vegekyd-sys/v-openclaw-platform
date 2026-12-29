#!/usr/bin/env node
// The iPhone tools as a node MCP server (stdio). `openclaw node run` publishes it from
// nodeHost.mcp.servers.iphone, and the Gateway names its tools iphone_look, iphone_do, iphone_skills,
// iphone_control. Tianyi 2026-12-07: the phone is V's tool, used by text V and by the voice service
// (tools.invoke), and updating it never restarts the Gateway (docs/node-mcp-zero-restart-20261207.md).
//
// Thin: every call goes to the v-iphone service (../service/server.mjs) over loopback with the private
// token. Who may call is the Gateway's node tool guard (owner only, the default for node tools; Public
// voice visitors refused). Two arguments are for direct calls only (the guard's directOnlyArgs, so a
// model cannot send them):
//   holder: "voice"  the call is for a live call: control {task} starts the task and answers at once
//                    (working + taskId); {check:true, taskId} polls it (state, approvalWaiting, steps;
//                    no phone call); {cancel:true, taskId} gives the phone back. README "Voice 的接口".
//   details: true    the answer also comes back as MCP structuredContent.
// (taskId and cancel mean something only with holder "voice".)
//
// Updates without a restart: the tool definitions and the client (../core/*.js) are read again when
// their files change, and the node is told with notifications/tools/list_changed (it refreshes in
// about 0.1 s). A change to this file needs a node restart (about 6 s), never a Gateway restart.
//
// Environment: V_IPHONE_ENDPOINT (http://127.0.0.1:<port>/internal/iphone-request),
// V_IPHONE_TOKEN_FILE (600), V_IPHONE_TIMEOUT_MS (default 330000: a voice task is followed up to 5 min).
// Writes nothing but protocol frames to stdout, nothing to stderr, never the arguments or answers.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CORE = [path.join(here, "..", "core"), path.join(here, "core")].find((d) => fs.existsSync(path.join(d, "tools.js")));
const CORE_FILES = ["tools.js", "client.js"];
const PROTOCOL = "2025-06-18";
const PREFIX = "iphone_";
const DIRECT_ONLY = ["holder", "details"];

const stamp = () => CORE_FILES.map((f) => { try { const s = fs.statSync(path.join(CORE, f)); return `${s.mtimeMs}:${s.size}`; } catch { return "-"; } }).join("|");

/** Imports core/*.js fresh (cache-busting URL) so an update takes effect without a restart. */
async function loadCore(version) {
  const q = `?v=${encodeURIComponent(version)}`;
  // client.js first: tools.js no longer imports it, so each is loaded on its own URL.
  const [tools, client] = await Promise.all(["tools.js", "client.js"].map((f) => import(pathToFileURL(path.join(CORE, f)).href + q)));
  return { tools, client, version };
}

export async function createIphoneMcp({ env = process.env, clientFactory = null, notify = () => {}, watchMs = 1000 } = {}) {
  // A personal chat agent only needs to hand over a whole task. No raw screen,
  // gesture or skill tools in this profile, even for tools/call by name.
  const profile = env.V_IPHONE_TOOL_PROFILE ?? "full";
  if (!["full", "handoff"].includes(profile)) throw Error("Unknown V_IPHONE_TOOL_PROFILE");
  const handoff = profile === "handoff";
  let core = await loadCore(stamp());
  let client = null;
  const config = { endpoint: env.V_IPHONE_ENDPOINT || "", tokenFile: env.V_IPHONE_TOKEN_FILE || "", timeoutMs: Number(env.V_IPHONE_TIMEOUT_MS) > 0 ? Number(env.V_IPHONE_TIMEOUT_MS) : 330_000 };
  const getClient = () => (client ??= clientFactory ? clientFactory(core) : core.client.createIphoneClient(config));

  async function reloadIfChanged() {
    const next = stamp();
    if (next === core.version) return false;
    try { core = await loadCore(next); } catch { return false; }
    client = null;
    notify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    return true;
  }
  const timer = watchMs > 0 ? setInterval(() => void reloadIfChanged(), watchMs) : null;
  timer?.unref?.();

  const names = () => handoff ? ["iphone_control"] : core.tools.TOOL_NAMES;
  const toolList = () => names().map((name) => {
    const def = handoff ? core.tools.HANDOFF_TOOL : core.tools.TOOL_DEFINITIONS[name];
    return { name: name.slice(PREFIX.length), title: def.label, description: def.description, inputSchema: def.parameters };
  });

  async function call(name, args) {
    // One advertised tool. An old descriptor already cached on the node
    // can finish in flight under the same profile and argument checks.
    const full = name === "ask_poki" ? "iphone_control" : `${PREFIX}${name}`;
    const params = args && typeof args === "object" && !Array.isArray(args) ? { ...args } : {};
    const holder = params.holder === "voice" ? "voice" : null;
    const wantDetails = params.details === true;
    for (const k of DIRECT_ONLY) delete params[k];
    if (!names().includes(full)) return { content: [{ type: "text", text: `没有这个工具：${String(name).slice(0, 40)}` }], isError: true };
    let operation, opArgs;
    try {
      if (handoff && !holder) {
        if (Object.keys(params).some(key => key !== "task")) throw Error("Expected only a single phone task.");
        [, opArgs] = core.tools.operationFor(full, params);
        operation = "iphone.delegate";
      } else {
        [operation, opArgs] = core.tools.operationFor(full, holder ? { ...params, holder } : params);
      }
    } catch (error) {
      return { content: [{ type: "text", text: String(error?.message ?? error) }], isError: true };
    }
    let body;
    try {
      body = await getClient().request(operation, opArgs, holder ? { holder } : {});
    } catch (error) {
      if (!(error instanceof core.client.IphoneEntryError)) return { content: [{ type: "text", text: "status: failed\nThe iPhone tool failed." }], isError: true };
      body = { operation, status: error.code, result: { message: error.message } };
    }
    const text = core.tools.formatAnswer(body);
    const out = { content: [{ type: "text", text }] };
    if (wantDetails) {
      const r = body?.result ?? {};
      const status = body?.status ?? "failed";
      const text = core.tools.resultText(body);
      const ms = Number.isFinite(r.ms) ? r.ms : null;
      // A live call's task (iphone.task / taskStatus / taskCancel): the fields the voice service polls.
      out.structuredContent = operation.startsWith("iphone.task")
        ? { status, ...(Number.isSafeInteger(r.revision) ? { revision: r.revision } : {}), taskId: r.taskId ?? null, state: r.state ?? status, approvalWaiting: r.approvalWaiting === true, approvalId: r.approvalId ?? null, steps: Number.isFinite(r.steps) ? r.steps : 0, ms, text }
        : { status, front: r.front ?? null, ms, state: r.status ?? null, text };
    }
    return out;
  }

  /** One JSON-RPC message in; the reply (or null for a notification). */
  async function handle(msg) {
    const reply = (result) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize":
        return reply({ protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL, capabilities: { tools: { listChanged: true } }, serverInfo: { name: "v-iphone", version: "0.2.0" } });
      case "ping":
        return reply({});
      case "tools/list":
        await reloadIfChanged();
        return reply({ tools: toolList() });
      case "tools/call":
        return reply(await call(msg.params?.name, msg.params?.arguments));
      default:
        if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) return null;
        return fail(-32601, "method not found");
    }
  }
  return { handle, call, reloadIfChanged, toolList, close: () => timer && clearInterval(timer) };
}

export async function serve({ input = process.stdin, output = process.stdout, env = process.env } = {}) {
  const write = (frame) => { if (frame) output.write(`${JSON.stringify(frame)}\n`); };
  const mcp = await createIphoneMcp({ env, notify: write });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
    // Calls run concurrently (the service queues them); each reply carries its own id.
    const done = mcp.handle(msg).then(write, () => write(msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "internal error" } }));
    pending.add(done);
    done.finally(() => pending.delete(done));
  });
  lines.on("close", () => { mcp.close(); Promise.allSettled([...pending]).then(() => process.exit(0)); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Nothing on stderr, ever: the node host may keep it.
  process.on("uncaughtException", () => process.exit(1));
  process.on("unhandledRejection", () => process.exit(1));
  await serve();
}
