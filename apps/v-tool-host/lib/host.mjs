// The tool host: one MCP server on V's tool node that serves any number of modules, each released
// on its own. Adding, changing or removing a module is a file change under <root> followed by
// `notifications/tools/list_changed`; the node republishes the catalog in well under a second and
// neither the node nor the Gateway restarts (docs/plugin-zero-restart-20261208.md).
//
//   <root>/modules/<name>/releases/<rev>/module.mjs (+ its own files)
//   <root>/modules/<name>/current      "<rev>\n": the module is on; absent: off
//   <root>/modules/<name>/last-good    the last rev that answered a call without an internal failure
//   <root>/generation                  bumped by vtool.mjs after every change (the host also polls)
//   <root>/history.log                 "<iso> <module> <event> <rev> [<reason>]" (never call data)
//   <root>/state/<name>/               the module's own writable state
//
// module.mjs:
//   export async function createModule({ stateDir, env, render, log, now }) {
//     return { tools: [{ name, description, inputSchema }],     // name: [a-z][a-z0-9_]*, ≤ 40
//              call: async (name, args, { signal }) => ({ content, structuredContent? }),
//              selfTest: async () => {},                         // pure checks, no network
//              dispose: async () => {} };
//   }
// render(spec) writes a render request for the Gateway's v_card tool (lib/spool.mjs) and returns
// {ref, putImage(name, bytes, type), failImage(name, reason)}.
//
// Rules:
//   - A rev that fails to import, to create or its selfTest is not used: the module answers from
//     last-good (and `current` is set back to it), or goes off if there is none.
//   - A rev that has not yet answered cleanly and throws FAILURES_BEFORE_ROLLBACK times in a row
//     goes back to last-good the same way.
//   - A tool name another module already serves is refused for the newcomer (the older keeps it).
//   - Calls already running finish on the module instance they started on; the replaced instance
//     is disposed when its last call ends.
//   - The catalog is the union of the active modules' tools. Whenever it changes (names,
//     descriptions or schemas), onListChanged fires once.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { failImage, putImage, sweepSpool, writeRender } from "./spool.mjs";

export const MODULE_NAME = /^[a-z][a-z0-9-]{0,31}$/u;
export const REV = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/u;
export const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/u;
export const FAILURES_BEFORE_ROLLBACK = 3;
export const CALL_TIMEOUT_MS = 120_000;
const POLL_MS = 500;

const readText = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };
export function writeAtomic(file, value, mode = 0o644) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, value, { mode });
  fs.renameSync(tmp, file);
}

/** Paths and small state files for one root. Shared by the host and vtool.mjs. */
export function hostLayout(root) {
  const mod = (name) => path.join(root, "modules", name);
  const rev = (file) => { const r = readText(file); return REV.test(r) ? r : ""; };
  return {
    root,
    mod,
    releaseDir: (name, r) => path.join(mod(name), "releases", r),
    stateDir: (name) => path.join(root, "state", name),
    current: (name) => rev(path.join(mod(name), "current")),
    lastGood: (name) => rev(path.join(mod(name), "last-good")),
    setCurrent: (name, r) => writeAtomic(path.join(mod(name), "current"), `${r}\n`),
    clearCurrent: (name) => fs.rmSync(path.join(mod(name), "current"), { force: true }),
    setLastGood: (name, r) => writeAtomic(path.join(mod(name), "last-good"), `${r}\n`),
    modules: () => { try { return fs.readdirSync(path.join(root, "modules")).filter((n) => MODULE_NAME.test(n)).sort(); } catch { return []; } },
    generationFile: path.join(root, "generation"),
    bump: () => writeAtomic(path.join(root, "generation"), `${Date.now()}-${crypto.randomBytes(3).toString("hex")}\n`),
    note: (name, event, r, reason = "") => {
      try {
        fs.mkdirSync(root, { recursive: true });
        fs.appendFileSync(path.join(root, "history.log"), `${new Date().toISOString()} ${name} ${event} ${r || "-"}${reason ? ` ${String(reason).replace(/\s+/gu, " ").slice(0, 160)}` : ""}\n`, { mode: 0o644 });
      } catch { /* best effort */ }
    },
  };
}

/** Checks one module's declared tools; returns a list of problems (empty = fine). */
export function toolProblems(tools) {
  const problems = [];
  if (!Array.isArray(tools) || tools.length === 0) return ["module declares no tools"];
  const seen = new Set();
  for (const t of tools) {
    if (!t || typeof t !== "object") { problems.push("a tool is not an object"); continue; }
    if (!TOOL_NAME.test(String(t.name))) problems.push(`bad tool name ${JSON.stringify(t.name)} (want ${TOOL_NAME})`);
    if (seen.has(t.name)) problems.push(`tool ${t.name} declared twice`);
    seen.add(t.name);
    if (typeof t.description !== "string" || !t.description.trim() || t.description.length > 1024) problems.push(`tool ${t.name}: description must be 1–1024 characters`);
    const s = t.inputSchema;
    if (!s || s.type !== "object" || typeof s.properties !== "object") problems.push(`tool ${t.name}: inputSchema must be an object schema with properties`);
    else if (s.additionalProperties !== false) problems.push(`tool ${t.name}: inputSchema must set additionalProperties: false`);
  }
  return problems;
}

/** Loads one release into a running instance (import → createModule → checks → selfTest). */
export async function loadModule({ dir, name, root, spoolDir, toolPrefix = "", env = {}, log = () => {}, now = Date.now }) {
  const file = path.join(dir, "module.mjs");
  const mod = await import(`${pathToFileURL(file).href}?load=${Date.now()}`);
  if (typeof mod.createModule !== "function") throw new Error("module.mjs exports no createModule");
  const stateDir = path.join(root, "state", name);
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const render = (spec) => {
    if (!spoolDir) throw new Error("no render spool configured (V_RENDER_SPOOL)");
    // The Gateway sees the tool as <server>_<tool>: that is the name the node tool policy uses.
    const ref = writeRender(spoolDir, { ...spec, tool: `${toolPrefix}${spec?.tool ?? ""}` }, { now });
    return {
      ref,
      putImage: (image, bytes, type) => putImage(spoolDir, ref, image, bytes, type),
      failImage: (image, reason) => failImage(spoolDir, ref, image, reason),
    };
  };
  const instance = await mod.createModule({ stateDir, env, render, log: (msg) => log(`${name}: ${msg}`), now });
  const problems = toolProblems(instance?.tools);
  if (problems.length) throw new Error(problems.join("; "));
  if (typeof instance.call !== "function") throw new Error("module has no call()");
  if (typeof instance.selfTest === "function") await instance.selfTest();
  return instance;
}

export function createToolHost({ root, spoolDir = "", serverName = "v", env = {}, log = () => {}, now = Date.now, onListChanged = () => {}, pollMs = POLL_MS } = {}) {
  const layout = hostLayout(root);
  fs.mkdirSync(path.join(root, "modules"), { recursive: true });
  /** name -> {rev, instance, proven, failures, inflight, retired} */
  const active = new Map();
  const failedRevs = new Map(); // name -> rev that failed to load (not retried until current changes)
  let catalog = []; // [{name, description, inputSchema, module}]
  let digest = "";
  let generation = null;
  let refreshing = null;

  function retire(entry) {
    entry.retired = true;
    if (entry.inflight === 0) Promise.resolve(entry.instance.dispose?.()).catch(() => {});
  }

  async function loadInto(name, rev, { proven }) {
    const instance = await loadModule({ dir: layout.releaseDir(name, rev), name, root, spoolDir, toolPrefix: serverName ? `${serverName}_` : "", env, log, now });
    const old = active.get(name);
    active.set(name, { rev, instance, proven, failures: 0, inflight: 0, retired: false });
    if (old) retire(old);
  }

  async function fallBack(name, rev, reason) {
    const good = layout.lastGood(name);
    layout.note(name, "rollback", rev, `${reason} -> ${good || "off"}`);
    log(`${name}: rev ${rev} ${reason}; ${good ? `back to ${good}` : "module off"}`);
    if (!good || good === rev) {
      const old = active.get(name);
      active.delete(name);
      if (old) retire(old);
      return;
    }
    layout.setCurrent(name, good);
    try {
      await loadInto(name, good, { proven: true });
    } catch (error) {
      layout.note(name, "rollback-failed", good, error?.message);
      const old = active.get(name);
      active.delete(name);
      if (old) retire(old);
    }
  }

  async function refreshNow() {
    generation = readText(layout.generationFile);
    const names = layout.modules();
    for (const [name, entry] of active) {
      if (!names.includes(name) || !layout.current(name)) {
        active.delete(name);
        retire(entry);
        layout.note(name, "off", entry.rev);
        log(`${name}: off`);
      }
    }
    for (const name of names) {
      const rev = layout.current(name);
      if (!rev) continue;
      if (active.get(name)?.rev === rev) continue;
      if (failedRevs.get(name) === rev) continue;
      try {
        await loadInto(name, rev, { proven: rev === layout.lastGood(name) });
        failedRevs.delete(name);
        layout.note(name, "loaded", rev);
        log(`${name}: loaded ${rev}`);
      } catch (error) {
        failedRevs.set(name, rev);
        await fallBack(name, rev, `load-failed: ${error?.message ?? error}`);
      }
    }
    // The catalog: modules in name order; a tool name already taken is refused for the later module.
    const next = [];
    const owner = new Map();
    for (const [name, entry] of [...active].sort(([a], [b]) => a.localeCompare(b))) {
      for (const t of entry.instance.tools) {
        if (owner.has(t.name)) {
          log(`${name}: tool ${t.name} refused, ${owner.get(t.name)} already serves it`);
          continue;
        }
        owner.set(t.name, name);
        next.push({ name: t.name, description: t.description, inputSchema: t.inputSchema, module: name });
      }
    }
    catalog = next;
    const d = crypto.createHash("sha256").update(JSON.stringify(next)).digest("hex");
    if (d !== digest) {
      const first = digest === "";
      digest = d;
      if (!first) onListChanged(catalog);
    }
    return catalog;
  }

  /** Re-reads the root (serialized: one refresh at a time). */
  function refresh() {
    refreshing ??= refreshNow().finally(() => { refreshing = null; });
    return refreshing;
  }

  /** Cheap check on every request: only refreshes when something under the root changed. */
  async function sync() {
    const g = readText(layout.generationFile);
    const currents = layout.modules().map((n) => `${n}=${layout.current(n)}`).join(",");
    if (g !== generation || currents !== sync.last) {
      sync.last = currents;
      await refresh();
    }
  }

  async function call(toolName, args, { signal } = {}) {
    await sync();
    const tool = catalog.find((t) => t.name === toolName);
    if (!tool) return { content: [{ type: "text", text: `没有这个工具：${String(toolName).slice(0, 40)}` }], isError: true };
    const entry = active.get(tool.module);
    entry.inflight++;
    let timer;
    try {
      const out = await Promise.race([
        Promise.resolve(entry.instance.call(toolName, args && typeof args === "object" && !Array.isArray(args) ? args : {}, { signal })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), CALL_TIMEOUT_MS); }),
      ]);
      entry.failures = 0;
      if (!entry.proven && !entry.retired) {
        entry.proven = true;
        layout.setLastGood(tool.module, entry.rev);
        layout.note(tool.module, "proven", entry.rev);
      }
      if (!out || !Array.isArray(out.content)) return { content: [{ type: "text", text: "工具没有返回内容。" }], isError: true };
      return { content: out.content, ...(out.structuredContent ? { structuredContent: out.structuredContent } : {}), ...(out.isError ? { isError: true } : {}) };
    } catch (error) {
      entry.failures++;
      const reason = error?.message === "timeout" ? "timeout" : "internal";
      if (!entry.proven && !entry.retired && entry.failures >= FAILURES_BEFORE_ROLLBACK) {
        await fallBack(tool.module, entry.rev, `${FAILURES_BEFORE_ROLLBACK} failures in a row`);
        await refresh();
      }
      return { content: [{ type: "text", text: `工具出错（${reason}）。不要编造结果。` }], isError: true };
    } finally {
      clearTimeout(timer);
      entry.inflight--;
      if (entry.retired && entry.inflight === 0) Promise.resolve(entry.instance.dispose?.()).catch(() => {});
    }
  }

  let timer = null;
  function start() {
    if (spoolDir) try { sweepSpool(spoolDir); } catch { /* best effort */ }
    timer = setInterval(() => { sync().catch((e) => log(`refresh failed: ${e?.message}`)); }, pollMs);
    timer.unref?.();
    return refresh();
  }
  function stop() { clearInterval(timer); }

  return {
    start, stop, refresh, sync, call,
    tools: () => catalog.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    status: () => Object.fromEntries([...active].map(([n, e]) => [n, { rev: e.rev, proven: e.proven, tools: e.instance.tools.map((t) => t.name) }])),
  };
}
