import assert from "node:assert/strict";
import {
  createGatewayNodePluginToolSnapshot,
  createWorkerNodePluginToolSync,
  resolveNodePluginToolSnapshotContract,
} from "./node-plugin-tool-sync.mjs";
import { WorkerPool } from "./worker-pool.mjs";

// Mirrors the native node-plugin-tool-snapshot module: a per-process Map plus
// a version counter bumped on every change.
function fakeNativeSnapshot() {
  const toolsByNodeId = new Map();
  let version = 0;
  return {
    toolsByNodeId,
    calls: [],
    replaceConnectedNodePluginTools(params) {
      this.calls.push(["replace", params.nodeId]);
      toolsByNodeId.set(params.nodeId, params.tools.map((entry) => ({
        nodeId: params.nodeId,
        displayName: params.displayName,
        platform: params.platform,
        remoteIp: params.remoteIp,
        descriptor: entry.descriptor,
        registered: entry.registered,
      })));
      version += 1;
    },
    removeConnectedNodePluginTools(nodeId) {
      this.calls.push(["remove", nodeId]);
      if (toolsByNodeId.delete(nodeId)) version += 1;
    },
    listConnectedNodePluginTools() {
      return [...toolsByNodeId.values()].flat();
    },
    getConnectedNodePluginToolsVersion() {
      return version;
    },
  };
}

const tvStatus = {
  pluginId: "node-mcp",
  name: "xiaomi-tv_tv_status",
  description: "Read TV state",
  parameters: { type: "object", properties: {} },
  command: "mcp.tools.call.v1",
  mcp: { server: "xiaomi-tv", tool: "tv_status" },
};
const tvPlay = { ...tvStatus, name: "xiaomi-tv_tv_play", mcp: { server: "xiaomi-tv", tool: "tv_play" } };

// The contract resolves semantic export names, never minifier letters.
{
  const contract = resolveNodePluginToolSnapshotContract({
    agentRuntimePath: "/dist/plugin-sdk/agent-runtime.js",
    readDirectory: () => ["node-plugin-tool-snapshot-Cr53lo0G.js", "node-registry-DbI-1zaD.js"],
    readFile: () =>
      "export { removeConnectedNodePluginTools as a, normalizeNodePluginToolDescriptors as i, getConnectedNodePluginToolsVersion as n, replaceConnectedNodePluginTools as o, listConnectedNodePluginTools as r, createRegisteredNodePluginToolDescriptorMap as t };",
  });
  assert.equal(contract.path, "/dist/node-plugin-tool-snapshot-Cr53lo0G.js");
  assert.deepEqual(contract.bindings, {
    listConnectedNodePluginTools: "r",
    getConnectedNodePluginToolsVersion: "n",
    replaceConnectedNodePluginTools: "o",
    removeConnectedNodePluginTools: "a",
  });
}

// A build without the native module disables the bridge instead of breaking
// plugin registration.
{
  const snapshot = createGatewayNodePluginToolSnapshot({ agentRuntimePath: "/nonexistent/dist/plugin-sdk/agent-runtime.js" });
  await snapshot.ready;
  assert.equal(snapshot.read(undefined), undefined);
  assert.equal(snapshot.status().status, "unavailable");
}

// End to end through the pool: descriptors only when the worker's version is
// stale, version-only otherwise, and the worker mirrors adds and removals.
{
  const gatewayNative = fakeNativeSnapshot();
  const gateway = createGatewayNodePluginToolSnapshot({ runtime: gatewayNative });
  await gateway.ready;
  const pool = new WorkerPool({ nodePluginToolSnapshot: gateway });
  const workerHandle = {};
  const workerNative = fakeNativeSnapshot();
  const worker = createWorkerNodePluginToolSync({ runtime: workerNative });
  const dispatch = async () => {
    const message = pool.attachNodePluginTools(workerHandle, { id: "r", kind: "agent" });
    await worker.apply(message.nodePluginTools);
    return message.nodePluginTools;
  };

  // No nodes yet: version 0 with an empty list, worker does not touch native.
  assert.deepEqual(await dispatch(), { version: 0, tools: [] });
  assert.deepEqual(workerNative.calls, []);
  assert.deepEqual(await dispatch(), { version: 0 });

  gatewayNative.replaceConnectedNodePluginTools({
    nodeId: "ha-lab", displayName: "V HA Lab", platform: "linux", remoteIp: "100.64.0.9",
    tools: [{ descriptor: tvStatus, registered: false }, { descriptor: tvPlay, registered: false }],
  });
  const full = await dispatch();
  assert.equal(full.tools.length, 2);
  assert.deepEqual(
    workerNative.listConnectedNodePluginTools().map((entry) => [entry.nodeId, entry.displayName, entry.descriptor.name]),
    [["ha-lab", "V HA Lab", "xiaomi-tv_tv_status"], ["ha-lab", "V HA Lab", "xiaomi-tv_tv_play"]],
  );
  // Plugins in the Worker child read the node tool names from the process global.
  assert.deepEqual([...globalThis[Symbol.for("openclaw.v.nodePluginToolNames")].names].sort(), ["xiaomi-tv_tv_play", "xiaomi-tv_tv_status"]);
  const callsAfterFull = workerNative.calls.length;
  assert.deepEqual(await dispatch(), { version: full.version });
  assert.equal(workerNative.calls.length, callsAfterFull, "unchanged version must not rewrite worker state");

  // A second worker process has never seen any version and gets descriptors.
  const other = pool.attachNodePluginTools({}, { id: "r2", kind: "agent" });
  assert.equal(other.nodePluginTools.tools.length, 2);

  // Node disconnects: the worker removes its tools.
  gatewayNative.removeConnectedNodePluginTools("ha-lab");
  assert.deepEqual(await dispatch(), { version: full.version + 1, tools: [] });
  assert.deepEqual(workerNative.listConnectedNodePluginTools(), []);
  assert.deepEqual(workerNative.calls.at(-1), ["remove", "ha-lab"]);
  assert.equal(globalThis[Symbol.for("openclaw.v.nodePluginToolNames")].names.size, 0);

  // Non-agent requests never carry the field.
  assert.equal(pool.attachNodePluginTools(workerHandle, { id: "p", kind: "ping" }).nodePluginTools, undefined);
  assert.equal(gateway.status().sentDescriptors, 4);
}

// Overlapping requests: a version-only request must wait for an earlier full
// snapshot whose native module is still loading.
{
  let releaseLoad;
  const workerNative = fakeNativeSnapshot();
  const slow = createWorkerNodePluginToolSync({
    runtime: new Promise((resolve) => { releaseLoad = () => resolve(workerNative); }),
  });
  const first = slow.apply({ version: 3, tools: [{ nodeId: "ha-lab", descriptor: tvStatus }] });
  let secondDone = false;
  const second = slow.apply({ version: 3 }).then(() => { secondDone = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondDone, false);
  releaseLoad();
  assert.equal(await first, true);
  await second;
  assert.equal(workerNative.listConnectedNodePluginTools().length, 1);
  assert.equal(slow.status().skipped, 1);
}

// Measured steady-state cost: version-only dispatch through pool + worker.
{
  const gatewayNative = fakeNativeSnapshot();
  gatewayNative.replaceConnectedNodePluginTools({
    nodeId: "ha-lab", tools: [{ descriptor: tvStatus }, { descriptor: tvPlay }],
  });
  const gateway = createGatewayNodePluginToolSnapshot({ runtime: gatewayNative });
  await gateway.ready;
  const pool = new WorkerPool({ nodePluginToolSnapshot: gateway });
  const worker = createWorkerNodePluginToolSync({ runtime: fakeNativeSnapshot() });
  const handle = {};
  await worker.apply(pool.attachNodePluginTools(handle, { kind: "agent" }).nodePluginTools);
  const iterations = 10_000;
  const startedAt = performance.now();
  for (let index = 0; index < iterations; index += 1) {
    await worker.apply(pool.attachNodePluginTools(handle, { kind: "agent" }).nodePluginTools);
  }
  const perCallUs = ((performance.now() - startedAt) * 1000) / iterations;
  assert.ok(perCallUs < 50, `steady-state node tool sync took ${perCallUs.toFixed(2)}us per run`);
  console.log(`node-plugin-tool-sync steady state: ${perCallUs.toFixed(2)}us per run`);
}

console.log("node-plugin-tool-sync tests passed");
