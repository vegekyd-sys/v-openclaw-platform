// Node-hosted plugin/MCP tools (for example a Home Assistant node's
// xiaomi-tv_* tools) live in a process-local Map that only the Gateway's
// node registry fills. Worker processes import the same native module but
// never receive node connections, so without this bridge their runs build
// no node tools at all while Codex runs inside the Gateway do.
//
// The Gateway reads its in-memory snapshot when it dispatches an agent
// request; the worker writes it into its own copy of the native Map before
// the run builds tools. Execution stays native: the materialized tool calls
// Gateway node.invoke. Unchanged versions carry no descriptors and the
// worker skips them, so the steady-state cost is one integer per request.
//
// Self-contained on purpose: production Worker bytes predate the shared
// native-contract helpers in runtime-path.mjs.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

export const NODE_PLUGIN_TOOL_SNAPSHOT_EXPORTS = Object.freeze([
  "listConnectedNodePluginTools",
  "getConnectedNodePluginToolsVersion",
  "replaceConnectedNodePluginTools",
  "removeConnectedNodePluginTools",
]);

// Resolve semantic export names, never minifier letters.
function exportBindings(source, names) {
  const exports = [...source.matchAll(/export\s*\{([^}]+)\}\s*;?/gs)]
    .flatMap((match) => match[1].split(",").map((value) => value.trim()))
    .map((value) => /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(value))
    .filter(Boolean);
  return Object.fromEntries(names.map((name) => {
    const matches = exports.filter((entry) => entry[1] === name);
    if (matches.length !== 1) throw new Error(`Native export ${name} must resolve exactly once`);
    return [name, matches[0][2] ?? name];
  }));
}

export function resolveNodePluginToolSnapshotContract(options = {}) {
  if (!options.agentRuntimePath) throw new Error("agentRuntimePath is required");
  const dist = dirname(dirname(options.agentRuntimePath));
  const readDirectory = options.readDirectory ?? readdirSync;
  const readFile = options.readFile ?? ((file) => readFileSync(file, "utf8"));
  const candidates = readDirectory(dist)
    .filter((name) => /^node-plugin-tool-snapshot-[\w-]+\.m?js$/.test(name))
    .flatMap((name) => {
      try {
        return [{ path: join(dist, name), bindings: exportBindings(readFile(join(dist, name)), NODE_PLUGIN_TOOL_SNAPSHOT_EXPORTS) }];
      } catch {
        return [];
      }
    });
  if (candidates.length !== 1) throw new Error(`Native node plugin tool snapshot must resolve uniquely; found ${candidates.length}`);
  return candidates[0];
}

async function loadNativeContract(contract, importer = (href) => import(href)) {
  const runtime = await importer(pathToFileURL(contract.path).href);
  return Object.fromEntries(Object.entries(contract.bindings).map(([name, binding]) => {
    if (typeof runtime[binding] !== "function") throw new Error(`Native export ${name} is not a function`);
    return [name, runtime[binding]];
  }));
}

// Async so a missing or renamed native module rejects instead of throwing
// synchronously into plugin registration.
async function loadSnapshotRuntime(options) {
  if (options.runtime) return options.runtime;
  return await loadNativeContract(
    resolveNodePluginToolSnapshotContract({ agentRuntimePath: options.agentRuntimePath }),
    options.importer,
  );
}

function toWireEntry(entry) {
  return {
    nodeId: entry.nodeId,
    displayName: entry.displayName,
    platform: entry.platform,
    remoteIp: entry.remoteIp,
    descriptor: entry.descriptor,
    registered: entry.registered === true,
  };
}

// Gateway side. `read(knownVersion)` is synchronous once the native module
// is loaded; before that (or if this OpenClaw build has no such module) it
// returns undefined and dispatch proceeds exactly as before.
export function createGatewayNodePluginToolSnapshot(options = {}) {
  const stats = { status: "loading", reads: 0, sentDescriptors: 0, version: undefined, tools: 0, error: undefined };
  let runtime;
  let cached = { version: undefined, tools: [] };
  const ready = loadSnapshotRuntime(options).then(
    (loaded) => {
      runtime = loaded;
      stats.status = "ready";
    },
    (error) => {
      stats.status = "unavailable";
      stats.error = error instanceof Error ? error.message : String(error);
    },
  );
  return {
    ready,
    read(knownVersion) {
      if (!runtime) return undefined;
      const version = runtime.getConnectedNodePluginToolsVersion();
      if (cached.version !== version) {
        cached = { version, tools: runtime.listConnectedNodePluginTools().map(toWireEntry) };
        stats.version = version;
        stats.tools = cached.tools.length;
      }
      stats.reads += 1;
      if (knownVersion === version) return { version };
      stats.sentDescriptors += 1;
      return { version, tools: cached.tools };
    },
    status: () => ({ ...stats }),
  };
}

// Plugins in the Worker child (v-node-tool-guard) cannot reach api.runtime.nodes there, so the
// names of the node tools this Worker materializes are published on a process global.
export const NODE_PLUGIN_TOOL_NAMES_KEY = Symbol.for("openclaw.v.nodePluginToolNames");
function publishNodePluginToolNames(tools, version) {
  const names = new Set();
  for (const entry of tools) if (typeof entry?.descriptor?.name === "string") names.add(entry.descriptor.name.toLowerCase());
  globalThis[NODE_PLUGIN_TOOL_NAMES_KEY] = Object.freeze({ version, names });
}

// Worker side. Applies a snapshot only when its version differs from the last
// applied one; a version-only snapshot is a no-op. Nodes absent from a full
// snapshot are removed so disconnected nodes do not leave stale tools.
export function createWorkerNodePluginToolSync(options = {}) {
  const stats = { status: "idle", applied: 0, skipped: 0, version: undefined, nodes: 0, tools: 0, lastApplyMs: undefined, error: undefined };
  let appliedVersion;
  let appliedNodeIds = new Set();
  let runtimePromise;
  const loadRuntime = () => {
    runtimePromise ??= loadSnapshotRuntime(options);
    return runtimePromise;
  };
  // Requests on one worker can overlap. A version-only request must not build
  // tools while an earlier full snapshot is still loading the native module.
  let tail = Promise.resolve(false);
  const applyInOrder = async (snapshot) => {
    if (!snapshot || typeof snapshot !== "object" || !Number.isInteger(snapshot.version)) return false;
    if (snapshot.version === appliedVersion || !Array.isArray(snapshot.tools)) {
      stats.skipped += 1;
      return false;
    }
    // Nothing to add and nothing to remove: record the version without
    // loading the native module at all.
    if (snapshot.tools.length === 0 && appliedNodeIds.size === 0) {
      appliedVersion = snapshot.version;
      publishNodePluginToolNames([], snapshot.version);
      stats.version = snapshot.version;
      return false;
    }
    let runtime;
    try {
      runtime = await loadRuntime();
    } catch (error) {
      stats.status = "unavailable";
      stats.error = error instanceof Error ? error.message : String(error);
      return false;
    }
    const startedAt = performance.now();
    const byNode = new Map();
    for (const entry of snapshot.tools) {
      const nodeId = typeof entry?.nodeId === "string" ? entry.nodeId : "";
      if (!nodeId || !entry.descriptor || typeof entry.descriptor !== "object") continue;
      let node = byNode.get(nodeId);
      if (!node) {
        node = {
          nodeId,
          displayName: entry.displayName,
          platform: entry.platform,
          remoteIp: entry.remoteIp,
          tools: [],
        };
        byNode.set(nodeId, node);
      }
      node.tools.push({ descriptor: entry.descriptor, registered: entry.registered === true });
    }
    for (const nodeId of appliedNodeIds) {
      if (!byNode.has(nodeId)) runtime.removeConnectedNodePluginTools(nodeId);
    }
    for (const node of byNode.values()) runtime.replaceConnectedNodePluginTools(node);
    appliedNodeIds = new Set(byNode.keys());
    appliedVersion = snapshot.version;
    publishNodePluginToolNames(snapshot.tools, snapshot.version);
    stats.status = "applied";
    stats.applied += 1;
    stats.version = snapshot.version;
    stats.nodes = byNode.size;
    stats.tools = snapshot.tools.length;
    stats.lastApplyMs = Math.round((performance.now() - startedAt) * 1000) / 1000;
    stats.error = undefined;
    return true;
  };
  return {
    apply(snapshot) {
      tail = tail.then(() => applyInOrder(snapshot), () => applyInOrder(snapshot));
      return tail;
    },
    status: () => ({ ...stats }),
  };
}
