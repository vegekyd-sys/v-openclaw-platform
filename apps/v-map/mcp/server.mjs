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
//     everyone, Public voice visitors included). The "city of this session's last lookup" default
//     is off (no session here).
//   - The model gets `content` (a few lines) and `structuredContent` (the same facts as data:
//     places with coordinates, address, distance, hours, phone, navigation link; never the
//     caller's own position). A direct caller that asks with `details: true` gets the full details
//     instead (the voice service; that never reaches a transcript).
//
// Two ways to install:
//   - Fixed: the node runs <dir>/mcp/server.mjs next to <dir>/impl/ (build.mjs --mcp). A change is
//     a new directory and a node restart.
//   - Releases (V_MAP_ROOT): this file stays put and runs the implementation named by
//     <root>/current from <root>/releases/<rev>/. release.mjs stages, checks, switches and rolls
//     back; a switch takes effect on the next call, nothing restarts. A release that fails to
//     load, fails its self-test or keeps failing inside is replaced by <root>/last-good on its own.
//     The tool's name, description and schema are read once at start, so changing those is the one
//     case that needs a node restart (release.mjs says so).
//
// Environment: V_MAP_KEY_FILE (600 file, the Amap Web key), V_MAP_RELAY_URLS (comma-separated),
// V_MAP_RELAY_TIMEOUT_MS (default 4000), V_MAP_TIMEOUT_MS (default 6000), V_MAP_STATE_DIR (the
// place-id file), V_MAP_ROOT (releases mode). Never writes to stdout except protocol frames,
// never writes to stderr.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROTOCOL = "2025-06-18";
export const REV = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/u;
/** Internal failures in a row (not Amap's answers, not timeouts) that send a fresh release back. */
export const FAILURES_BEFORE_ROLLBACK = 3;

const readText = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };
function writeAtomic(file, value) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${value}\n`, { mode: 0o644 });
  fs.renameSync(tmp, file);
}

/** The releases under a root: releases/<rev>/, current, last-good, history.log. */
export function releaseLayout(root) {
  const dir = (rev) => path.join(root, "releases", rev);
  return {
    root,
    dir,
    current: () => { const rev = readText(path.join(root, "current")); return REV.test(rev) ? rev : ""; },
    lastGood: () => { const rev = readText(path.join(root, "last-good")); return REV.test(rev) ? rev : ""; },
    setCurrent: (rev) => writeAtomic(path.join(root, "current"), rev),
    setLastGood: (rev) => writeAtomic(path.join(root, "last-good"), rev),
    // One line per event, never request data: "<iso> <event> <rev> [<reason>]".
    note: (event, rev, reason = "") => {
      try { fs.appendFileSync(path.join(root, "history.log"), `${new Date().toISOString()} ${event} ${rev}${reason ? ` ${reason}` : ""}\n`, { mode: 0o644 }); } catch { /* best effort */ }
    },
  };
}

export function surfaceFrom(dir) {
  const file = [path.join(dir, "surface.json"), path.join(dir, "mcp", "surface.json"), path.join(dir, "plugin", "surface.json")].find((f) => fs.existsSync(f));
  return JSON.parse(fs.readFileSync(file, "utf8")).tools[0];
}

export async function createMapMcp({ env = process.env, lookupFactory, implDir } = {}) {
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const config = {
    keyFile: env.V_MAP_KEY_FILE || "",
    relayUrls: String(env.V_MAP_RELAY_URLS || "").split(",").map((u) => u.trim()).filter(Boolean),
    relayTimeoutMs: num(env.V_MAP_RELAY_TIMEOUT_MS, 4000),
    timeoutMs: num(env.V_MAP_TIMEOUT_MS, 6000),
    atFromArgs: true,
  };
  const paths = env.V_MAP_STATE_DIR ? { stateDir: env.V_MAP_STATE_DIR } : {};
  const store = {}; // shared by every release: place ids survive a switch
  const layout = env.V_MAP_ROOT ? releaseLayout(env.V_MAP_ROOT) : null;
  const fixedDir = implDir ?? path.join(here, "..");

  async function load(dir) {
    const mod = await import(pathToFileURL(path.join(dir, "impl", "impl.mjs")).href);
    const impl = await mod.createImpl({ config, store, paths, ...(lookupFactory ? { lookupFactory } : {}) });
    await impl.selfTest();
    return impl;
  }

  // ---------------------------------------------------------------- which implementation answers
  let loaded = null; // {rev, impl, failures, proven}
  async function active() {
    if (!layout) {
      loaded ??= { rev: "fixed", impl: await load(fixedDir), failures: 0, proven: true };
      return loaded;
    }
    const rev = layout.current();
    if (loaded && loaded.rev === rev) return loaded;
    if (!rev) {
      if (layout.lastGood()) return rollBack("(none)", "no-current");
      throw new Error("no current release");
    }
    try {
      loaded = { rev, impl: await load(layout.dir(rev)), failures: 0, proven: rev === layout.lastGood() };
      if (loaded.proven) return loaded;
      layout.note("loaded", rev);
      return loaded;
    } catch {
      return rollBack(rev, "load-failed");
    }
  }
  async function rollBack(rev, reason) {
    const good = layout.lastGood();
    layout.note("rollback", rev, `${reason} -> ${good || "nothing"}`);
    if (!good || good === rev) { loaded = null; throw new Error(`release ${rev} ${reason}, no other release`); }
    layout.setCurrent(good);
    loaded = { rev: good, impl: await load(layout.dir(good)), failures: 0, proven: true };
    return loaded;
  }

  let calls = 0;
  async function invoke(run, params) {
    try {
      return await run.impl.tools.map({}, `node-${++calls}`, params);
    } catch {
      return { content: [{ type: "text", text: "地图没查到（internal）。不要编地名或数字。" }], details: { ok: false, source: "amap", error: "internal" } };
    }
  }
  // A fresh release earns last-good with its first answer that is not an internal failure; one
  // that fails inside FAILURES_BEFORE_ROLLBACK times in a row goes back to last-good, which then
  // answers the same call.
  async function judge(run, out, params) {
    const internal = out?.details?.ok === false && out.details.error === "internal";
    if (!internal) {
      run.failures = 0;
      if (!run.proven) { run.proven = true; layout.setLastGood(run.rev); layout.note("proven", run.rev); }
      return out;
    }
    run.failures += 1;
    if (run.proven || run.failures < FAILURES_BEFORE_ROLLBACK) return out;
    return invoke(await rollBack(run.rev, "internal-failures"), params);
  }

  async function call(args) {
    const params = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    const run = await active();
    let out = await invoke(run, params);
    if (layout) out = await judge(run, out, params);
    const structured = params.details === true ? out.details : out.data;
    return { content: out.content, ...(structured ? { structuredContent: structured } : {}) };
  }

  const surface = surfaceFrom(layout ? layout.dir(layout.current() || layout.lastGood()) : fixedDir);

  /** One JSON-RPC message in; the reply (or null for a notification). */
  async function handle(msg) {
    const reply = (result) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => (msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize":
        return reply({ protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "v-map", version: "0.2.0" } });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: [{ name: surface.name, description: surface.description, inputSchema: surface.parameters }] });
      case "tools/call":
        if (msg.params?.name !== surface.name) return reply({ content: [{ type: "text", text: `没有这个工具：${String(msg.params?.name).slice(0, 40)}` }], isError: true });
        try {
          return reply(await call(msg.params?.arguments));
        } catch {
          return reply({ content: [{ type: "text", text: "地图暂时不可用（internal）。不要编地名或数字。" }], isError: true });
        }
      default:
        if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) return null;
        return fail(-32601, "method not found");
    }
  }
  return { handle, call, active, surface };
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
