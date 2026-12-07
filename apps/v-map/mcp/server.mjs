#!/usr/bin/env node
// The `map` tool as a node MCP server (stdio): `openclaw node run` publishes it from
// nodeHost.mcp.servers.<server>, and the Gateway names it `<server>_map` (server "v" → "v_map").
// Adding, changing or removing it restarts the node, never the Gateway
// (docs/node-mcp-zero-restart-20261207.md).
//
// Same implementation as the plugin form (../impl/impl.mjs: Amap lookups, the Shanghai relay with
// direct fallback, the name cache, the key file). What differs here:
//   - The node passes only the tool's arguments, not the toolCallId or the session. So:
//     `at` (the caller's position, WGS84) is taken from the arguments, and the Gateway's guard
//     (v-node-tool-guard, directOnlyArgs) refuses any call that carries it unless it came straight
//     through tools.invoke. Who may call it at all is the guard's policy too (Tianyi 2026-12-07:
//     everyone, Public voice visitors included). The "city of this
//     session's last lookup" default is off (no session here).
//   - The model reads `content` only. The structured details (places, route line) go back as
//     MCP structuredContent only when the caller asks with `details: true`, because OpenClaw
//     puts structuredContent in front of the model as JSON. `details` is direct-only too.
//
// Environment: V_MAP_KEY_FILE (600 file, the Amap Web key), V_MAP_RELAY_URLS (comma-separated),
// V_MAP_RELAY_TIMEOUT_MS (default 4000), V_MAP_TIMEOUT_MS (default 6000), V_MAP_STATE_DIR (the
// place-id file). Never writes to stdout except protocol frames, never writes to stderr.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { createImpl } from "../impl/impl.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SURFACE = [path.join(here, "surface.json"), path.join(here, "..", "plugin", "surface.json")].find((f) => fs.existsSync(f));
const surface = JSON.parse(fs.readFileSync(SURFACE, "utf8")).tools[0];
const PROTOCOL = "2025-06-18";

export async function createMapMcp({ env = process.env, lookupFactory } = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const config = {
    keyFile: env.V_MAP_KEY_FILE || "",
    relayUrls: String(env.V_MAP_RELAY_URLS || "").split(",").map((u) => u.trim()).filter(Boolean),
    relayTimeoutMs: num(env.V_MAP_RELAY_TIMEOUT_MS, 4000),
    timeoutMs: num(env.V_MAP_TIMEOUT_MS, 6000),
    atFromArgs: true,
  };
  const impl = await createImpl({ config, store: {}, paths: env.V_MAP_STATE_DIR ? { stateDir: env.V_MAP_STATE_DIR } : {}, ...(lookupFactory ? { lookupFactory } : {}) });
  let calls = 0;

  async function call(args) {
    const params = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    const wantDetails = params.details === true;
    const { content, details } = await impl.tools.map({}, `node-${++calls}`, params);
    return { content, ...(wantDetails ? { structuredContent: details } : {}) };
  }

  /** One JSON-RPC message in; the reply (or null for a notification). */
  async function handle(msg) {
    const reply = (result) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize":
        return reply({ protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "v-map", version: "0.1.0" } });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: [{ name: surface.name, description: surface.description, inputSchema: surface.parameters }] });
      case "tools/call":
        if (msg.params?.name !== surface.name) return reply({ content: [{ type: "text", text: `没有这个工具：${String(msg.params?.name).slice(0, 40)}` }], isError: true });
        return reply(await call(msg.params?.arguments));
      default:
        if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) return null;
        return fail(-32601, "method not found");
    }
  }
  return { handle, call, selfTest: impl.selfTest };
}

export async function serve({ input = process.stdin, output = process.stdout, env = process.env } = {}) {
  const mcp = await createMapMcp({ env });
  const write = (frame) => { if (frame) output.write(`${JSON.stringify(frame)}\n`); };
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); return; }
    // Calls run concurrently; each reply carries its own id.
    const done = mcp.handle(msg).then(write, () => write(msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "internal error" } }));
    pending.add(done);
    done.finally(() => pending.delete(done));
  });
  lines.on("close", () => Promise.allSettled([...pending]).then(() => process.exit(0)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Nothing on stderr, ever: the node host may keep it.
  process.on("uncaughtException", () => process.exit(1));
  process.on("unhandledRejection", () => process.exit(1));
  await serve();
}
