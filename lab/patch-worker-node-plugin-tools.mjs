import assert from 'node:assert/strict';

// Node-hosted plugin/MCP tools for Worker runs (worker-node-plugin-tools), on top of V's
// production-worker/{index,worker,worker-pool}.mjs (the bytes V runs as of 2026-10-13,
// captured in release/captured/v-voice-content-product-20261011.worker).
//
// A node's plugin/MCP tools (production V 2026-10-12: the V HA Lab node's xiaomi-tv_*
// MCP tools) are kept in a process-local Map that only the Gateway's node registry fills.
// Codex runs inside the Gateway and saw them; a Worker run's tool list (115 tools) had
// none, because no node ever connects to a Worker process. The Gateway now hands its
// snapshot to the Worker with each agent request (descriptors only when that Worker has
// not seen the current version), and the Worker writes it into its own copy of the same
// native Map before the run builds tools. Execution stays the native node.invoke.
// VLAB_WORKER_NODE_PLUGIN_TOOLS=0 turns it off.

export const MARKER = '/* OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1 */';

function replaceExactlyOnce(source, before, after, label) {
  assert.equal(source.split(before).length, 2, `Expected exactly one ${label}`);
  return source.replace(before, after);
}

function replaceAll(source, before, after, count, label) {
  assert.equal(source.split(before).length, count + 1, `Expected ${count} ${label}`);
  return source.split(before).join(after);
}

export function patchIndex(source) {
  assert.equal(source.includes(MARKER), false, 'already patched');
  let out = replaceExactlyOnce(
    source,
    `import { runWithSessionRolloverRetry } from "./session-rollover-retry.mjs";
`,
    `import { runWithSessionRolloverRetry } from "./session-rollover-retry.mjs";
import { createGatewayNodePluginToolSnapshot } from "./node-plugin-tool-sync.mjs";
`,
    'session rollover import',
  );
  out = replaceExactlyOnce(
    out,
    `    const openClawAgentRuntimePath = resolveOpenClawAgentRuntimePath();
`,
    `    const openClawAgentRuntimePath = resolveOpenClawAgentRuntimePath();
    ${MARKER}
    // Node-hosted tools exist only in this process; Workers get them per run.
    const nodePluginToolSnapshot =
      process.env.VLAB_WORKER_NODE_PLUGIN_TOOLS === "0"
        ? undefined
        : createGatewayNodePluginToolSnapshot({
            agentRuntimePath: openClawAgentRuntimePath,
          });
`,
    'agent runtime path',
  );
  out = replaceExactlyOnce(
    out,
    `      warmSpareWorkers,
      workerEnv,
      async onProgress(progress, nativeLaneProgressBridge) {`,
    `      warmSpareWorkers,
      workerEnv,
      nodePluginToolSnapshot,
      async onProgress(progress, nativeLaneProgressBridge) {`,
    'pool options',
  );
  out = replaceExactlyOnce(
    out,
    `            longRunProgressBridge: true,
`,
    `            nodePluginToolSync: nodePluginToolSnapshot?.status() ?? { status: "disabled" },
            longRunProgressBridge: true,
`,
    'status integration',
  );
  return out;
}

export function patchWorkerPool(source) {
  assert.equal(source.includes(MARKER), false, 'already patched');
  let out = replaceExactlyOnce(
    source,
    `    this.workerPath = options.workerPath ?? DEFAULT_WORKER_PATH;
`,
    `    this.workerPath = options.workerPath ?? DEFAULT_WORKER_PATH;
    ${MARKER}
    this.nodePluginToolSnapshot = options.nodePluginToolSnapshot;
`,
    'worker path option',
  );
  out = replaceExactlyOnce(
    out,
    `      worker.child.send({
        id: job.id,
        sessionKey: job.sessionKey,
        ...job.request,
      });
`,
    `      worker.child.send(this.attachNodePluginTools(worker, {
        id: job.id,
        sessionKey: job.sessionKey,
        ...job.request,
      }));
`,
    'request send',
  );
  out = replaceExactlyOnce(
    out,
    `  releaseSessionOwner(worker, sessionOwnerKey) {`,
    `  // Descriptors travel only when this worker has not seen the Gateway's
  // current node tool version; otherwise the request carries the version alone.
  attachNodePluginTools(worker, message) {
    if (message.kind !== "agent" || !this.nodePluginToolSnapshot) return message;
    let snapshot;
    try {
      snapshot = this.nodePluginToolSnapshot.read(worker.nodePluginToolsVersion);
    } catch {
      return message;
    }
    if (!snapshot) return message;
    if (snapshot.tools) worker.nodePluginToolsVersion = snapshot.version;
    message.nodePluginTools = snapshot;
    return message;
  }

  releaseSessionOwner(worker, sessionOwnerKey) {`,
    'release session owner',
  );
  out = replaceExactlyOnce(
    out,
    `      gatewayOwnedToolProxy: undefined,
`,
    `      gatewayOwnedToolProxy: undefined,
      nodePluginTools: undefined,
`,
    'worker handle',
  );
  out = replaceExactlyOnce(
    out,
    `    if (message?.gatewayOwnedToolProxy) {
`,
    `    if (message?.nodePluginTools) {
      worker.nodePluginTools = message.nodePluginTools;
    }
    if (message?.gatewayOwnedToolProxy) {
`,
    'worker message status',
  );
  out = replaceExactlyOnce(
    out,
    `          gatewayOwnedToolProxy: worker.gatewayOwnedToolProxy,
`,
    `          gatewayOwnedToolProxy: worker.gatewayOwnedToolProxy,
          nodePluginTools: worker.nodePluginTools,
`,
    'pool status',
  );
  return out;
}

export function patchWorker(source) {
  assert.equal(source.includes(MARKER), false, 'already patched');
  let out = replaceExactlyOnce(
    source,
    `import { installGatewayOwnedToolProxy } from "./gateway-owned-tool-proxy.mjs";
`,
    `import { installGatewayOwnedToolProxy } from "./gateway-owned-tool-proxy.mjs";
import { createWorkerNodePluginToolSync } from "./node-plugin-tool-sync.mjs";
`,
    'gateway-owned tool proxy import',
  );
  out = replaceExactlyOnce(
    out,
    `const nativeAttemptBridge = createNativeAttemptBridge();
`,
    `const nativeAttemptBridge = createNativeAttemptBridge();
${MARKER}
const nodePluginToolSync = createWorkerNodePluginToolSync({
  agentRuntimePath: configuredAgentRuntimePath(),
});
`,
    'native attempt bridge',
  );
  out = replaceExactlyOnce(
    out,
    `  const attemptStartedAt = Date.now();
  const agentRuntime = await loadAgentRuntime();
`,
    `  const attemptStartedAt = Date.now();
  const agentRuntime = await loadAgentRuntime();
  // Must land before agentCommand builds this run's tool list.
  await nodePluginToolSync.apply(message.nodePluginTools);
`,
    'run agent start',
  );
  out = replaceAll(
    out,
    `      gatewayOwnedToolProxy: gatewayOwnedToolProxy.status(),
      skillUsageTelemetry: { ...skillUsageTelemetryStats },
    });`,
    `      gatewayOwnedToolProxy: gatewayOwnedToolProxy.status(),
      nodePluginTools: nodePluginToolSync.status(),
      skillUsageTelemetry: { ...skillUsageTelemetryStats },
    });`,
    2,
    'response status',
  );
  return out;
}
