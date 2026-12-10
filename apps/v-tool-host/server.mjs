#!/usr/bin/env node
// V tool host: a stdio MCP server for `openclaw node run` (nodeHost.mcp.servers.<server>). It
// serves the tools of every module under V_TOOL_ROOT (lib/host.mjs) and tells the node when the
// catalog changes (`notifications/tools/list_changed`), so modules come, change and go without
// restarting the node or the Gateway. The Gateway names each tool `<server>_<tool>`.
//
// Environment:
//   V_TOOL_ROOT       the modules root (required; vtool.mjs manages it)
//   V_RENDER_SPOOL    the render spool shared with the Gateway's v_card tool (optional)
//   V_TOOL_SERVER     this server's name in nodeHost.mcp.servers (default v): render requests
//                     carry the Gateway's tool name <server>_<tool>
//   V_TOOL_ENV_<X>    passed to modules as env.<X> (keys, URLs, state paths); nothing else is
// Never writes to stdout except protocol frames; diagnostics go to stderr (the node logs them).
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { createToolHost } from "./lib/host.mjs";

const PROTOCOL = "2025-06-18";
export const SERVER_VERSION = "1.0.0";

export function moduleEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("V_TOOL_ENV_")).map(([k, v]) => [k.slice("V_TOOL_ENV_".length), v]));
}

export function createServer({ env = process.env, write, log = (m) => process.stderr.write(`v-tool-host: ${m}\n`), pollMs } = {}) {
  if (!env.V_TOOL_ROOT) throw new Error("V_TOOL_ROOT is not set");
  let initialized = false;
  const host = createToolHost({
    root: env.V_TOOL_ROOT,
    spoolDir: env.V_RENDER_SPOOL || "",
    serverName: env.V_TOOL_SERVER ?? "v",
    env: moduleEnv(env),
    log,
    ...(pollMs ? { pollMs } : {}),
    onListChanged: (catalog) => {
      log(`catalog changed: ${catalog.map((t) => t.name).join(",") || "(empty)"}`);
      if (initialized) write({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    },
  });
  const ready = host.start();

  async function handle(msg) {
    const reply = (result) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } });
    await ready;
    switch (msg.method) {
      case "initialize":
        return reply({ protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL, capabilities: { tools: { listChanged: true } }, serverInfo: { name: "v-tool-host", version: SERVER_VERSION } });
      case "notifications/initialized":
        initialized = true;
        return null;
      case "ping":
        return reply({});
      case "tools/list":
        await host.sync();
        return reply({ tools: host.tools() });
      case "tools/call":
        return reply(await host.call(String(msg.params?.name ?? ""), msg.params?.arguments));
      default:
        if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) return null;
        return fail(-32601, "method not found");
    }
  }
  return { handle, host, ready };
}

export function serve({ input = process.stdin, output = process.stdout, env = process.env } = {}) {
  const write = (frame) => { if (frame) output.write(`${JSON.stringify(frame)}\n`); };
  const server = createServer({ env, write });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
    const done = server.handle(msg).then(write, () => write(msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "internal error" } }));
    pending.add(done);
    done.finally(() => pending.delete(done));
  });
  lines.on("close", () => Promise.allSettled([...pending]).then(() => { server.host.stop(); process.exit(0); }));
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) serve();
