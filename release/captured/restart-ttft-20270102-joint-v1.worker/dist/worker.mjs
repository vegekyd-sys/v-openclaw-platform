import { installHeartbeatV2StreamGuard, withHeartbeatV2Scope, heartbeatV2PreModelFailureResult } from './heartbeat-v2-stream-guard.mjs';
// upstream-5xx-fallback-v1: @openclaw/ai is loaded from the configured core (both V's and VLab's layouts), see loadAiTransportHost
import {createVoiceProcessOwner} from './voice-process-owner.mjs';
import { installWorkerDistEsmResolveFastPath } from "./dist-esm-resolve-fast-path.mjs";
import { enableWorkerCompileCache, flushWorkerCompileCache } from "./compile-cache.mjs";
import {Console as FirsttextMetricConsole} from "node:console";
const ocFirsttextMetricConsole = new FirsttextMetricConsole({stdout: process.stdout, stderr: process.stderr, ignoreErrors: true});
// OPENCLAW_FIRSTTEXT_WORKER_PHASES_V1
const ocFirsttextWorkerStages = new Set(["gateway-harness-enter","gateway-preflight-enter","gateway-preflight-end","gateway-submit-return","gateway-callback-enter","gateway-callback-end","gateway-transcript-enter","gateway-transcript-end","gateway-harness-exit","pool-submit-enter","pool-enqueued","pool-spawn","pool-ready","pool-ipc-send","pool-stream-received","pool-callback-enter","pool-callback-end","pool-ack-send","pool-response-received","worker-command-enter","worker-command-end","worker-agent-enter","worker-runtime-loaded","worker-event-runtime-loaded","worker-compaction-runtime-loaded","worker-prepared-runtime-enter","worker-prepared-runtime-end","worker-hooks-end","worker-tail-enter","worker-tail-end","worker-result-build-enter","worker-result-build-end","worker-response-send","worker-response-error","worker-stream-send","worker-ack-done","worker-ack-error","worker-ack-overdue","worker-ack-recovered","worker-native-drain-enter","worker-native-drain-end","worker-final-tail-enter","worker-final-tail-end"]);
const ocFirsttextWorkerCallbacks = new Set(['onAgentEvent','onPartialReply','onReasoningStream','onReasoningEnd','onToolStart','onToolResult','onBlockReply','onAssistantMessageStart','onAssistantMessageEnd','onAgentRunStart','onRunProgress','onAttemptDeadlineChanged','onCompactionStart','onCompactionEnd','onPlanUpdate','onApprovalEvent','onPatchSummary']);
const ocFirsttextWorkerEventCounts = new Map();
function ocFirsttextWorkerMark(stage, runId, fields = {}) {
  try {
    if (process.env.OPENCLAW_FIRSTTEXT_WORKER_PHASES !== '1' || !ocFirsttextWorkerStages.has(stage)) return;
    const validRun = typeof runId === 'string' && (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId) || /^DB91_HI_[0-9]+_[a-z0-9_]+$/.test(runId));
    if (!validRun && !['pool-spawn','pool-ready'].includes(stage)) return;
    if (/callback|stream-received|stream-send|ack-/.test(stage)) {
      let counts = ocFirsttextWorkerEventCounts.get(runId);
      if (!counts) {
        if (ocFirsttextWorkerEventCounts.size >= 256) ocFirsttextWorkerEventCounts.delete(ocFirsttextWorkerEventCounts.keys().next().value);
        counts = {}; ocFirsttextWorkerEventCounts.set(runId,counts);
      }
      counts[stage] = (counts[stage] || 0) + 1;
      if (counts[stage] > 3) return;
    }
    const row = {v:1,stage,pid:process.pid,atMs:Date.now(),monoMs:performance.now()};
    if (validRun) row.runId = runId;
    if (typeof fields.requestId === 'string' && /^request-[0-9]+$/.test(fields.requestId)) row.requestId = fields.requestId;
    if (typeof fields.eventId === 'string' && /^stream-[0-9]+$/.test(fields.eventId)) row.eventId = fields.eventId;
    if (ocFirsttextWorkerCallbacks.has(fields.name)) row.name = fields.name;
    if (Number.isSafeInteger(fields.workerPid) && fields.workerPid > 0) row.workerPid = fields.workerPid;
    if (Number.isSafeInteger(fields.slot) && fields.slot >= 0) row.slot = fields.slot;
    // row contains only validated timing/identity fields; no prompt, tool args or credentials.
    ocFirsttextMetricConsole.error('[firsttext-worker-phases] ' + JSON.stringify(row));
  } catch { /* Observation must not alter runtime control flow. */ }
}

import { performance } from "node:perf_hooks";
import { initializeWorkerNativeHooks } from "./native-hook-runtime.mjs";
import { pathToFileURL } from "node:url";
import { buildHarnessAttemptResult } from "./harness-result.mjs";
import { readFastCompactionStats } from "./fast-compaction-provider.mjs";
import { isBridgedHarnessEventCallback } from "./harness-event-contract.mjs";
import { getSessionHotsetStatus } from "./session-hotset.mjs";
import {
  normalizeWorkerGatewayEvent,
  WORKER_GATEWAY_EVENT_CONTRACT_VERSION,
  WORKER_GATEWAY_EVENT_BRIDGE_SYMBOL,
} from "./worker-gateway-events.mjs";
import { installGatewayOwnedToolProxy } from "./gateway-owned-tool-proxy.mjs";
import { createWorkerNodePluginToolSync } from "./node-plugin-tool-sync.mjs";
import { buildRelayedSkillUsageEvent } from "./skill-usage-telemetry.mjs";
import { createNativeAttemptBridge, NATIVE_ATTEMPT_BRIDGE } from "./native-attempt-bridge.mjs";
import {
  resolveOpenClawAgentCommandRuntimePath,
  resolveOpenClawPreparedModelRuntimePath,
} from "./runtime-path.mjs";

/* OPENCLAW_WORKER_STARTUP_CACHES_V1 */
const workerDistResolveFastPath = installWorkerDistEsmResolveFastPath(configuredAgentRuntimePath());
const workerCompileCache = enableWorkerCompileCache(configuredAgentRuntimePath());
let agentRuntimePromise;
let agentEventRuntimePromise;
let diagnosticRuntimePromise;
let compactionRuntimePromise;
// voice-worker-process-owner-v5
const activeControllers = new Map();
const voiceProcessOwners = new Map();
const activeSteerControllers = new Map();
const skillTelemetryContexts = new Map();
const pendingStreamEventAcks = new Map();
const pendingWorkerGatewayEventAcks = new Map();
const pendingGatewayToolRequests = new Map();
const externalTaskContextsBySessionKey = new Map();
const externalTaskContextsBySessionId = new Map();
const externalTaskContextsByRunId = new Map();
let nextStreamEventId = 1;
let nextGatewayToolRequestId = 1;
const nativeAttemptBridge = createNativeAttemptBridge();
/* OPENCLAW_WORKER_NODE_PLUGIN_TOOLS_V1 */
const nodePluginToolSync = createWorkerNodePluginToolSync({
  agentRuntimePath: configuredAgentRuntimePath(),
});
globalThis[NATIVE_ATTEMPT_BRIDGE] = nativeAttemptBridge;
const configuredHeartbeatMs = Number(
  process.env.VLAB_WORKER_HEARTBEAT_MS ?? 15_000,
);
const heartbeatMs = Number.isFinite(configuredHeartbeatMs)
  ? Math.max(25, configuredHeartbeatMs)
  : 15_000;
const configuredMemoryReportMs = Number(
  process.env.VLAB_WORKER_MEMORY_REPORT_MS ?? 30_000,
);
const memoryReportMs = Number.isFinite(configuredMemoryReportMs)
  ? Math.max(1_000, configuredMemoryReportMs)
  : 30_000;

function memoryReport() {
  const usage = process.memoryUsage();
  return {
    rss: usage.rss,
    heapUsed: usage.heapUsed,
    heapTotal: usage.heapTotal,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers,
  };
}

function gatewayToolError(message) {
  const error = new Error(
    message?.error?.message ?? "Gateway-owned tool request failed",
  );
  error.name = message?.error?.name ?? error.name;
  if (message?.error?.code) error.code = message.error.code;
  return error;
}

async function executeToolInGateway(request) {
  if (typeof process.send !== "function") {
    throw new Error("Gateway-owned tool request requires an IPC channel");
  }
  const requestId = `gateway-tool-${nextGatewayToolRequestId++}`;
  const timeoutMs = Math.max(
    1_000,
    Number(process.env.VLAB_GATEWAY_OWNED_TOOL_TIMEOUT_MS ?? 310_000),
  );
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingGatewayToolRequests.delete(requestId);
      reject(
        Object.assign(
          new Error(`Gateway-owned tool ${requestId} timed out after ${timeoutMs}ms`),
          { code: "VLAB_GATEWAY_TOOL_TIMEOUT" },
        ),
      );
    }, timeoutMs);
    timer.unref?.();
    pendingGatewayToolRequests.set(requestId, { resolve, reject, timer });
    process.send({ type: "gateway-tool-request", requestId, request });
  });
}

const gatewayOwnedToolProxy = installGatewayOwnedToolProxy({
  timeoutMs: Number(
    process.env.VLAB_GATEWAY_OWNED_TOOL_TIMEOUT_MS ?? 310_000,
  ),
  executeInGateway: executeToolInGateway,
});
globalThis[Symbol.for("versa.vlab.external-harness-task-bridge-v1")] = true;
globalThis[Symbol.for("versa.vlab.external-harness-task-record-v1")] =
  (spawn) => {
    const context =
      externalTaskContextsByRunId.get(spawn?.requesterTurnRunId) ??
      externalTaskContextsBySessionKey.get(spawn?.parentSessionKey);
    if (context && spawn?.status === "accepted") {
      context.acceptedSessionSpawns.push(spawn);
    }
  };
globalThis[Symbol.for("versa.vlab.external-harness-task-yield-v1")] =
  ({ sessionId, requesterSessionKey, requesterTurnRunId } = {}) => {
    const context =
      externalTaskContextsByRunId.get(requesterTurnRunId) ??
      externalTaskContextsBySessionId.get(sessionId) ??
      externalTaskContextsBySessionKey.get(requesterSessionKey);
    return (context?.acceptedSessionSpawns.length ?? 0) > 0;
  };
const skillUsageTelemetryStats = {
  observed: 0,
  relayed: 0,
  unmatched: 0,
  failed: 0,
  pending: 0,
  unavailable: false,
};

function publishSkillUsageTelemetryStatus() {
  process.send?.({
    type: "skill-usage-telemetry-status",
    skillUsageTelemetry: { ...skillUsageTelemetryStats },
  });
}

function sendProgress(requestId, request, reason = "worker:active") {
  process.send?.({
    type: "progress",
    id: requestId,
    runId: request.runId,
    sessionId: request.sessionId,
    sessionKey: request.sessionKey,
    reason,
    memory: memoryReport(),
    sessionHotset: getSessionHotsetStatus(),
    gatewayOwnedToolProxy: gatewayOwnedToolProxy.status(),
    skillUsageTelemetry: { ...skillUsageTelemetryStats },
  });
}

const heartbeatTimer = setInterval(() => {
  for (const [requestId, active] of activeControllers) {
    sendProgress(requestId, active.request);
  }
}, heartbeatMs);
heartbeatTimer.unref?.();

// The progress heartbeat above only fires while a request is active, but the
// Gateway decides whether to recycle a Worker precisely when it is idle.
const memoryReportTimer = setInterval(() => {
  process.send?.({ type: "memory-report", memory: memoryReport() });
}, memoryReportMs);
memoryReportTimer.unref?.();

function serializeError(error) {
  // upstream-5xx-fallback-v1: a provider failure keeps its identity (status, provider, model, reason) across IPC
  const failover =
    error && typeof error === "object"
      ? {
          status: Number.isInteger(error.status) ? error.status : undefined,
          provider: typeof error.provider === "string" ? error.provider : undefined,
          model: typeof error.model === "string" ? error.model : undefined,
          failoverReason: error.name === "FailoverError" && typeof error.reason === "string" ? error.reason : undefined,
        }
      : {};
  return {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
    name: error instanceof Error ? error.name : undefined,
    code:
      error && typeof error === "object" && "code" in error
        ? error.code
        : undefined,
    ...failover,
  };
}

function jsonSafe(value) {
  if (value === undefined) {
    return undefined;
  }
  return JSON.parse(JSON.stringify(value));
}

function streamEventError(message) {
  const error = new Error(
    message?.error?.message ?? "Worker stream event delivery failed",
  );
  error.name = message?.error?.name ?? error.name;
  if (message?.error?.code) {
    error.code = message.error.code;
  }
  return error;
}

function workerGatewayEventError(message) {
  const error = new Error(
    message?.error?.message ?? "Worker Gateway event delivery failed",
  );
  error.name = message?.error?.name ?? error.name;
  if (message?.error?.code) error.code = message.error.code;
  return error;
}

async function sendWorkerGatewayEvent(rawEvent) {
  if (typeof process.send !== "function") {
    throw new Error("Worker Gateway event requires an IPC channel");
  }
  const event = normalizeWorkerGatewayEvent(rawEvent);
  const timeoutMs = Math.max(
    1_000,
    Number(process.env.VLAB_WORKER_GATEWAY_EVENT_TIMEOUT_MS ?? 600_000),
  );
  const maxAttempts = Math.max(
    1,
    Number(process.env.VLAB_WORKER_GATEWAY_EVENT_MAX_ATTEMPTS ?? 3),
  );
  const existing = pendingWorkerGatewayEventAcks.get(event.eventId);
  if (existing) return await existing.promise;

  let resolvePending;
  let rejectPending;
  const promise = new Promise((resolve, reject) => {
    resolvePending = resolve;
    rejectPending = reject;
  });
  const pending = {
    promise,
    resolve: resolvePending,
    reject: rejectPending,
    timer: undefined,
    attempts: 0,
  };
  pendingWorkerGatewayEventAcks.set(event.eventId, pending);

  const sendAttempt = () => {
    pending.attempts += 1;
    process.send(
      { type: "worker-gateway-event", event },
      (error) => {
        if (error && pendingWorkerGatewayEventAcks.has(event.eventId)) {
          clearTimeout(pending.timer);
          pendingWorkerGatewayEventAcks.delete(event.eventId);
          pending.reject(error);
        }
      },
    );
    pending.timer = setTimeout(() => {
      if (!pendingWorkerGatewayEventAcks.has(event.eventId)) return;
      if (pending.attempts < maxAttempts) {
        sendAttempt();
        return;
      }
      pendingWorkerGatewayEventAcks.delete(event.eventId);
      const error = new Error(
        `Worker Gateway event ${event.eventId} was not acknowledged after ${maxAttempts} attempts`,
      );
      error.code = "VLAB_WORKER_GATEWAY_EVENT_ACK_TIMEOUT";
      pending.reject(error);
    }, timeoutMs);
    pending.timer.unref?.();
  };
  sendAttempt();
  return await promise;
}

async function loadDiagnosticRuntime() {
  if (!diagnosticRuntimePromise) {
    const runtimePath =
      process.env.VLAB_OPENCLAW_DIAGNOSTIC_RUNTIME ??
      new URL(
        "./diagnostic-runtime.js",
        pathToFileURL(configuredAgentRuntimePath()),
      );
    diagnosticRuntimePromise = import(
      runtimePath instanceof URL
        ? runtimePath.href
        : pathToFileURL(runtimePath).href,
    );
  }
  return await diagnosticRuntimePromise;
}

async function installSkillUsageTelemetry() {
  const runtime = await loadDiagnosticRuntime();
  if (typeof runtime.onInternalDiagnosticEvent !== "function") {
    throw new Error("OpenClaw internal diagnostic subscription is unavailable");
  }
  return runtime.onInternalDiagnosticEvent((event, metadata) => {
    if (event?.type !== "skill.used" || metadata?.trusted !== true) return;
    skillUsageTelemetryStats.observed += 1;
    let relayedEvent;
    try {
      const context = skillTelemetryContexts.get(event.runId);
      relayedEvent = buildRelayedSkillUsageEvent({
        contractVersion: WORKER_GATEWAY_EVENT_CONTRACT_VERSION,
        event,
        request: context?.request,
        skillTelemetryIndex: context?.skillTelemetryIndex,
      });
    } catch {
      skillUsageTelemetryStats.failed += 1;
      publishSkillUsageTelemetryStatus();
      return;
    }
    if (!relayedEvent) {
      skillUsageTelemetryStats.unmatched += 1;
      publishSkillUsageTelemetryStatus();
      return;
    }
    skillUsageTelemetryStats.pending += 1;
    publishSkillUsageTelemetryStatus();
    void sendWorkerGatewayEvent(relayedEvent)
      .then(() => {
        skillUsageTelemetryStats.relayed += 1;
      })
      .catch(() => {
        skillUsageTelemetryStats.failed += 1;
      })
      .finally(() => {
        skillUsageTelemetryStats.pending = Math.max(
          0,
          skillUsageTelemetryStats.pending - 1,
        );
        publishSkillUsageTelemetryStatus();
      });
  });
}

globalThis[WORKER_GATEWAY_EVENT_BRIDGE_SYMBOL] = sendWorkerGatewayEvent;

// worker-stream-lifecycle-v1
async function sendStreamEvent(
  state,
  requestId,
  request,
  name,
  args,
  abortSignal,
) {
  if (!isBridgedHarnessEventCallback(name)) {
    throw new Error(`unsupported Worker stream callback: ${name}`);
  }
  if (typeof process.send !== "function") {
    throw new Error("Worker stream callback requires an IPC channel");
  }
  if (abortSignal.aborted) throw abortSignal.reason ?? new Error("Worker stream cancelled");
  const eventId = `stream-${nextStreamEventId}`;
  nextStreamEventId += 1;
  await new Promise((resolve, reject) => {
    const finish = (error) => {
      const pending = pendingStreamEventAcks.get(eventId);
      if (!pending) {
        return;
      }
      const overdue = state.expireOverdue === expire;
      if (overdue) state.expireOverdue = undefined;
      const stage = error ? "worker-ack-error" : overdue ? "worker-ack-recovered" : "worker-ack-done";
      ocFirsttextWorkerMark(stage, request.runId, {requestId,eventId,name});
      pendingStreamEventAcks.delete(eventId);
      clearTimeout(timer);
      abortSignal.removeEventListener("abort", onAbort);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const onAbort = () => {
      finish(
        abortSignal.reason ??
          Object.assign(new Error("Worker stream event was cancelled"), {
            name: "AbortError",
          }),
      );
    };
    const configuredTimeout = Number(process.env.VLAB_WORKER_STREAM_ACK_TIMEOUT_MS ?? 30000);
    const timeoutMs = Number.isFinite(configuredTimeout) ? Math.max(100, Math.min(60000, configuredTimeout)) : 30000;
    const expire = () => finish(Object.assign(new Error("Worker stream acknowledgement timed out"), {
      code: "VLAB_WORKER_STREAM_ACK_TIMEOUT",
    }));
    let timer = setTimeout(() => {
      // Only the global Agent event listener runs independently of the native
      // command. Keep the original IPC owner and serial tail intact. Never
      // advance on uncertainty or retry a potentially visible callback.
      if (name !== "onAgentEvent" || !state.allowLateAgentAck) return expire();
      state.allowLateAgentAck = false;
      state.expireOverdue = expire;
      ocFirsttextWorkerMark("worker-ack-overdue", request.runId, {requestId,eventId,name});
      // End at command completion, or after at most one more ACK budget per
      // request if the command itself is awaiting a callback behind this one.
      timer = setTimeout(expire, timeoutMs);
    }, timeoutMs);
    pendingStreamEventAcks.set(eventId, {
      requestId,
      resolve: () => finish(),
      reject: (error) => finish(error),
    });
    abortSignal.addEventListener("abort", onAbort, { once: true });
    ocFirsttextWorkerMark("worker-stream-send", request.runId, {requestId,eventId,name});
    process.send(
      {
        type: "stream-event",
        id: requestId,
        eventId,
        runId: request.runId,
        sessionId: request.sessionId,
        sessionKey: request.sessionKey,
        name,
        args: jsonSafe(args),
      },
      (error) => {
        if (error) {
          finish(error);
        }
      },
    );
  });
}

function queueStreamEvent(
  state,
  requestId,
  request,
  name,
  args,
  abortSignal,
) {
  const delivery = state.tail.then(() => {
    if (state.failure) throw state.failure;
    if (state.closed) throw Object.assign(new Error("Worker stream request has ended"), {code: "VLAB_WORKER_STREAM_REQUEST_ENDED"});
    return sendStreamEvent(
      state,
      requestId,
      request,
      name,
      args,
      abortSignal,
    );
  });
  state.tail = delivery.catch((error) => {
    state.failure ??= error;
  });
  return delivery;
}

function buildStreamCallbacks(
  requestId,
  request,
  abortSignal,
  state,
  globallyBridgedNames,
) {
  const callbackNames = Array.isArray(request.eventCallbackNames)
    ? request.eventCallbackNames
    : [];
  return Object.fromEntries(
    callbackNames
      .filter(
        (name) =>
          isBridgedHarnessEventCallback(name) &&
          !globallyBridgedNames.has(name),
      )
      .map((name) => [
        name,
        (...args) =>
          queueStreamEvent(
            state,
            requestId,
            request,
            name,
            args,
            abortSignal,
          ),
      ]),
  );
}

let aiTransportHostPromise;
function loadAiTransportHost() {
  // <core>/dist/plugin-sdk/agent-runtime.js -> <core>/node_modules/@openclaw/ai/dist/index.mjs
  aiTransportHostPromise ??= import(new URL("../../node_modules/@openclaw/ai/dist/index.mjs", pathToFileURL(configuredAgentRuntimePath())).href);
  return aiTransportHostPromise;
}

function configuredAgentRuntimePath() {
  return (
    process.env.VLAB_OPENCLAW_AGENT_RUNTIME ??
    "/opt/vlab/current/node_modules/openclaw/dist/plugin-sdk/agent-runtime.js"
  );
}

async function loadAgentRuntime() {
  if (!agentRuntimePromise) {
    agentRuntimePromise = import(
      pathToFileURL(configuredAgentRuntimePath()).href
    );
  }
  return await agentRuntimePromise;
}

async function loadCompactionRuntime() {
  if (!compactionRuntimePromise) {
    compactionRuntimePromise = (async () => {
      const agentRuntime = await loadAgentRuntime();
      if (
        typeof agentRuntime.loadConfig === "function" &&
        typeof agentRuntime.agentCommandFromGatewayIngress === "function" &&
        typeof agentRuntime.acquireAgentRunPreparedModelRuntime === "function"
      ) {
        return {
          configRuntime: agentRuntime,
          commandRuntime: agentRuntime,
          preparedRuntime: agentRuntime,
        };
      }
      const agentRuntimePath = configuredAgentRuntimePath();
      const [
        configRuntime,
        commandRuntime,
        preparedRuntime,
      ] = await Promise.all([
          import(
            new URL("./config-runtime.js", pathToFileURL(agentRuntimePath)).href
          ),
          import(
            pathToFileURL(
              resolveOpenClawAgentCommandRuntimePath({ agentRuntimePath }),
            ).href
          ),
          import(
            pathToFileURL(
              resolveOpenClawPreparedModelRuntimePath({ agentRuntimePath }),
            ).href
          ),
        ]);
      if (typeof configRuntime.loadConfig !== "function") {
        throw new Error("OpenClaw config runtime is unavailable");
      }
      if (typeof commandRuntime.agentCommandFromGatewayIngress !== "function") {
        throw new Error("OpenClaw Gateway Agent command runtime is unavailable");
      }
      if (
        typeof preparedRuntime.acquireAgentRunPreparedModelRuntime !== "function"
      ) {
        throw new Error("OpenClaw prepared model runtime is unavailable");
      }
      return {
        configRuntime,
        commandRuntime,
        preparedRuntime,
      };
    })();
  }
  return await compactionRuntimePromise;
}

async function loadAgentEventRuntime() {
  if (!agentEventRuntimePromise) {
    agentEventRuntimePromise = (async () => {
      const agentRuntime = await loadAgentRuntime();
      if (typeof agentRuntime.onAgentEvent === "function") {
        return agentRuntime;
      }
      const runtimePath =
        process.env.VLAB_OPENCLAW_AGENT_EVENT_RUNTIME ??
        new URL(
          "./agent-harness-runtime.js",
          pathToFileURL(configuredAgentRuntimePath()),
        );
      try {
        return await import(
          runtimePath instanceof URL
            ? runtimePath.href
            : pathToFileURL(runtimePath).href
        );
      } catch {
        return {};
      }
    })();
  }
  return await agentEventRuntimePromise;
}

function runCpu(durationMs) {
  const wallStartedAt = performance.now();
  const cpuStartedAt = process.cpuUsage();
  let accumulator = 0;
  while (performance.now() - wallStartedAt < durationMs) {
    accumulator += Math.sqrt((accumulator % 10_000) + 1);
  }
  const wallMs = performance.now() - wallStartedAt;
  const cpu = process.cpuUsage(cpuStartedAt);
  return {
    kind: "cpu",
    wallMs,
    cpuUserMs: cpu.user / 1_000,
    cpuSystemMs: cpu.system / 1_000,
    accumulator,
  };
}

async function runHold(durationMs, abortSignal) {
  const startedAt = performance.now();
  await new Promise((resolve, reject) => {
    const finish = () => {
      abortSignal.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = setTimeout(finish, durationMs);
    const onAbort = () => {
      clearTimeout(timer);
      abortSignal.removeEventListener("abort", onAbort);
      reject(abortSignal.reason ?? new Error("worker request was cancelled"));
    };
    if (abortSignal.aborted) {
      onAbort();
      return;
    }
    abortSignal.addEventListener("abort", onAbort, { once: true });
  });
  return {
    kind: "hold",
    wallMs: performance.now() - startedAt,
  };
}

async function runAgent(message, abortSignal) {
  ocFirsttextWorkerMark("worker-agent-enter", message.runId);
  const attemptStartedAt = Date.now();
  if (runtimePrewarm.status === "deferred-to-normal-turn" &&
      (runtimePrewarm.errorCategory === "abort" || runtimePrewarm.errorCategory === "contention")) {
    abortSignal.throwIfAborted();
    const state = await import(new URL("../openclaw-state-db-Bh3Bq87y.js", pathToFileURL(configuredAgentRuntimePath())).href);
    const opened = await state.prepareDeferredWorkerState(abortSignal);
    if (opened) {
      process.stderr.write("[worker-state-open] " + JSON.stringify({ pid: process.pid, ...opened }) + "\n");
    }
    abortSignal.throwIfAborted();
  }
  const agentRuntime = await loadAgentRuntime();
  // Must land before agentCommand builds this run's tool list.
  await nodePluginToolSync.apply(message.nodePluginTools);
  const startedAt = performance.now();
  ocFirsttextWorkerMark("worker-runtime-loaded", message.runId);
  const eventRuntime = await loadAgentEventRuntime();
  ocFirsttextWorkerMark("worker-event-runtime-loaded", message.runId);
  const requestedEventNames = new Set(
    Array.isArray(message.eventCallbackNames)
      ? message.eventCallbackNames
      : [],
  );
  const globallyBridgedNames = new Set();
  const streamState = {
    tail: Promise.resolve(),
    failure: undefined,
    closed: false,
  };
  const unregisterNativeAttempt = message.nativeAttempt91 === true
    ? nativeAttemptBridge.register(message, abortSignal, (deadline) => {
        if (!requestedEventNames.has("onAttemptDeadlineChanged")) return;
        void queueStreamEvent(streamState, message.id, message,
          "onAttemptDeadlineChanged", [deadline], abortSignal).catch(() => {});
      }, executeToolInGateway, () => buildStreamCallbacks(
        message.id, message, abortSignal, streamState, globallyBridgedNames))
    : () => {};
  const voiceOwner = /^voice-[a-f0-9-]{36}-[a-f0-9-]{36}$/.test(message.runId ?? '') ? createVoiceProcessOwner({
    runId:message.runId,sessionKey:message.sessionKey,nativeRegistryRemote:false,recoverRegistry:true,attempts:100,
    joinExecScope:async runId=>{const m=await import(new URL('../bash-process-registry-BIq3VUFD.js',pathToFileURL(configuredAgentRuntimePath())).href);if(typeof m.S!=='function')throw Error('Native exec lifecycle unavailable');await m.S(runId);},
    loadProcessTool:async()=>{const m=await import(new URL('../bash-tools-DiAfkLAC.js',pathToFileURL(configuredAgentRuntimePath())).href);if(typeof m.t!=='function')throw Error('Native process tool unavailable');return m.t({scopeKey:message.runId});}
  }) : null;
  if(voiceOwner)voiceProcessOwners.set(message.runId,{owner:voiceOwner,requestId:message.id,sessionKey:message.sessionKey});
  let unsubscribeAgentEvents = () => {};
  if (typeof eventRuntime.onAgentEvent === "function") {
    globallyBridgedNames.add("onAgentEvent");
    globallyBridgedNames.add("onPartialReply");
    unsubscribeAgentEvents = eventRuntime.onAgentEvent((event) => {
      voiceOwner?.observe(event);
      if (event?.runId !== message.runId) {
        return;
      }
      if (requestedEventNames.has("onAgentEvent")) {
        void queueStreamEvent(
          streamState,
          message.id,
          message,
          "onAgentEvent",
          [
            {
              stream: event.stream,
              data: event.data,
              sessionKey: event.sessionKey,
            },
          ],
          abortSignal,
        );
      }
      if (
        event.stream === "assistant" &&
        requestedEventNames.has("onPartialReply") &&
        typeof event.data?.text === "string"
      ) {
        void queueStreamEvent(
          streamState,
          message.id,
          message,
          "onPartialReply",
          [event.data],
          abortSignal,
        );
      }
    });
  }
  let result;
  try {
    const {
      configRuntime,
      commandRuntime,
      preparedRuntime,
    } = await loadCompactionRuntime();
    ocFirsttextWorkerMark("worker-compaction-runtime-loaded", message.runId);
    const { configureAiTransportHost, getAiTransportHost } = await loadAiTransportHost();
    installHeartbeatV2StreamGuard(getAiTransportHost, configureAiTransportHost);
    const config = configRuntime.loadConfig();
    const agentId = message.agentId ?? "makaron";
    const workspaceDir = agentRuntime.resolveAgentWorkspaceDir(config, agentId);
    ocFirsttextWorkerMark("worker-prepared-runtime-enter", message.runId);
    const preparedRuntimeLease =
      await preparedRuntime.acquireAgentRunPreparedModelRuntime(
        {
          config,
          agentId,
          agentDir: agentRuntime.resolveAgentDir(config, agentId),
          allowGatewaySubagentBinding: true,
          workspaceDir,
        },
        {
          abortSignal,
          catalogMode: "static",
        },
      );
    try {
      ocFirsttextWorkerMark("worker-prepared-runtime-end", message.runId);
      await initializeWorkerNativeHooks({
        pluginGeneration: preparedRuntimeLease.pluginGeneration,
        agentRuntimePath: configuredAgentRuntimePath(),
      });
      ocFirsttextWorkerMark("worker-hooks-end", message.runId);
      const externalTaskContext = { acceptedSessionSpawns: [] };
      externalTaskContextsBySessionKey.set(
        message.sessionKey,
        externalTaskContext,
      );
      externalTaskContextsBySessionId.set(
        message.sessionId,
        externalTaskContext,
      );
      externalTaskContextsByRunId.set(message.runId, externalTaskContext);
      try {
        streamState.allowLateAgentAck = message.nativeAttempt91 === true && globallyBridgedNames.has("onAgentEvent");
        ocFirsttextWorkerMark("worker-command-enter", message.runId);
        result = await withHeartbeatV2Scope(message, () => nativeAttemptBridge.withPluginGeneration(preparedRuntimeLease.pluginGeneration, () => commandRuntime.agentCommandFromGatewayIngress({
      message: message.message,
      transcriptMessage: message.transcriptMessage ?? message.message,
      images: message.images,
      imageOrder: message.imageOrder,
      clientTools: message.clientTools,
      agentId: message.agentId ?? "makaron",
      sessionId: message.sessionId,
      sessionKey: message.sessionKey,
    // The embedded runner also has a global execution lane. If omitted, every
    // session in this process shares "main" and is silently serialized.
    // A canonical session key gives different sessions independent lanes while
    // repeated turns for one session remain serialized.
    lane: message.lane ?? message.sessionKey,
    runId: message.runId,
    deliver: false,
    json: true,
    timeout: String(message.timeoutSeconds ?? 300),
    messageChannel: message.messageChannel ?? "webchat",
    messageProvider: message.messageProvider,
    channel: message.channel ?? message.messageChannel ?? "webchat",
    accountId: message.accountId,
    to: message.to,
    replyTo: message.replyTo,
    replyChannel: message.replyChannel,
    replyAccountId: message.replyAccountId,
    threadId: message.threadId,
    runContext: message.runContext,
    toolsAllow: message.toolsAllow,
    thinking: message.thinking,
    extraSystemPrompt: message.extraSystemPrompt,
    sourceReplyDeliveryMode: message.sourceReplyDeliveryMode,
    senderIsOwner: message.senderIsOwner,
    modelRun: message.modelRun ?? false,
    ...(message.agentCommandOptions ?? {}),
    allowModelOverride: true,
      ...(message.nativeAttempt91 === true ? {} : buildStreamCallbacks(
        message.id,
        message,
        abortSignal,
        streamState,
        globallyBridgedNames,
      )),
    // This process is a persistent, concurrent Agent runtime, not a one-shot
    // local CLI. Per-turn one-shot teardown can wait on process-global MCP/CLI
    // resources after the assistant has already finished, holding the parent
    // Session lane for minutes. Process retirement owns final resource cleanup.
    cleanupBundleMcpOnRunEnd: false,
    cleanupCliLiveSessionOnRunEnd: false,
    oneShotCliRun: false,
    // The worker owns the user line unless the Gateway recorder had already
    // persisted it before dispatch. After the run, the Gateway acknowledges
    // the exact worker-written message so its fallback cannot append a copy.
    suppressPromptPersistence: message.suppressPromptPersistence === true,
    skipInitialSessionTouch: true,
    // The trusted Gateway Harness has already admitted the visible turn and
    // owns its native recovery lease. A second cross-process claim is invalid
    // in 9.1. Do not serialize or transfer that process-local lease.
    mainRestartRecoveryAdmitted: message.harnessAttempt === true,
    allowGatewaySubagentBinding: true,
      abortSignal,
      }, undefined, undefined, {}, {
        config,
        pluginGeneration: preparedRuntimeLease.pluginGeneration,
      })));
      streamState.allowLateAgentAck = false;
      streamState.expireOverdue?.();
      ocFirsttextWorkerMark("worker-command-end", message.runId);
      if (message.nativeAttempt91 === true) {
        ocFirsttextWorkerMark("worker-native-drain-enter", message.runId);
        try { await nativeAttemptBridge.drainCallbacks?.(message.runId); } finally { ocFirsttextWorkerMark("worker-native-drain-end", message.runId); }
        nativeAttemptBridge.assertPrepared(message.runId);
      }
      } finally {
        if (
          externalTaskContextsBySessionKey.get(message.sessionKey) ===
          externalTaskContext
        ) {
          externalTaskContextsBySessionKey.delete(message.sessionKey);
        }
        if (
          externalTaskContextsBySessionId.get(message.sessionId) ===
          externalTaskContext
        ) {
          externalTaskContextsBySessionId.delete(message.sessionId);
        }
        if (
          externalTaskContextsByRunId.get(message.runId) ===
          externalTaskContext
        ) {
          externalTaskContextsByRunId.delete(message.runId);
        }
      }
      result.acceptedSessionSpawns = [
        ...(result.acceptedSessionSpawns ?? []),
        ...externalTaskContext.acceptedSessionSpawns,
      ];
    } finally {
      preparedRuntimeLease.release();
    }
    ocFirsttextWorkerMark("worker-tail-enter", message.runId);
    try { await streamState.tail; } finally { ocFirsttextWorkerMark("worker-tail-end", message.runId); }
    if (streamState.failure) {
      throw streamState.failure;
    }
  } catch (error) {
    const preModelFailure = heartbeatV2PreModelFailureResult(error, message);
    if (preModelFailure && !abortSignal.aborted) return preModelFailure;
    throw error;
  } finally {
    streamState.closed = true;
    for (const pending of pendingStreamEventAcks.values()) {
      if (pending.requestId === message.id) pending.reject(Object.assign(
        new Error("Worker stream request has ended"), {code: "VLAB_WORKER_STREAM_REQUEST_ENDED"}));
    }
    // state.tail observes every delivery rejection, including fire-and-forget callbacks.
    ocFirsttextWorkerMark("worker-final-tail-enter", message.runId);
    try { await streamState.tail; } finally { ocFirsttextWorkerMark("worker-final-tail-end", message.runId); }
    voiceOwner?.markSettled();
    unsubscribeAgentEvents();
    if(voiceOwner&&!voiceOwner.snapshot().cleaning&&voiceOwner.snapshot().processes.length===0&&voiceOwner.snapshot().pending.length===0)voiceProcessOwners.delete(message.runId);
    unregisterNativeAttempt();
  }
  if (abortSignal.aborted) {
    throw abortSignal.reason ?? new Error("worker Agent request was cancelled");
  }
  const agentMeta = result.meta?.agentMeta ?? result.meta ?? {};
  const response = {
    kind: "agent",
    elapsedMs: performance.now() - startedAt,
    payloads: jsonSafe(result.payloads ?? []),
    didSendViaMessagingTool: result.didSendViaMessagingTool === true,
    didDeliverSourceReplyViaMessageTool:
      result.didDeliverSourceReplyViaMessageTool === true,
    didSendDeterministicApprovalPrompt:
      result.didSendDeterministicApprovalPrompt === true,
    messagingToolSentTexts: jsonSafe(result.messagingToolSentTexts ?? []),
    messagingToolSentMediaUrls: jsonSafe(
      result.messagingToolSentMediaUrls ?? [],
    ),
    messagingToolSentTargets: jsonSafe(result.messagingToolSentTargets ?? []),
    messagingToolSourceReplyPayloads: jsonSafe(
      result.messagingToolSourceReplyPayloads ?? [],
    ),
    acceptedSessionSpawns: jsonSafe(result.acceptedSessionSpawns ?? []),
    heartbeatToolResponse: jsonSafe(result.heartbeatToolResponse ?? null),
    meta: jsonSafe({
      provider: agentMeta.provider,
      model: agentMeta.model,
      agentId: message.agentId ?? "makaron",
      sessionId: agentMeta.sessionId,
      sessionFile: agentMeta.sessionFile,
      usage: agentMeta.usage,
      aborted: result.meta?.aborted === true,
      systemPromptReport: result.meta?.systemPromptReport,
      finalPromptText: result.meta?.finalPromptText,
      compactionCount: agentMeta.compactionCount,
      compactionTokensAfter: agentMeta.compactionTokensAfter,
      fastCompaction: readFastCompactionStats(),
    }),
  };
  if (message.harnessAttempt === true) {
    ocFirsttextWorkerMark("worker-result-build-enter", message.runId);
    response.attempt = jsonSafe(await buildHarnessAttemptResult(result,
      message.nativeAttempt91 === true ? { attemptStartedAt, transcriptTarget: {
        agentId: message.agentId ?? "makaron",
        sessionKey: message.sessionKey,
        sessionId: agentMeta.sessionId ?? message.sessionId,
      } } : {}));
    ocFirsttextWorkerMark("worker-result-build-end", message.runId);
  }
  return response;
}

process.on("message", async (message) => {
  if (message?.type === "permission-change" && message.requestId && message.controlId) {
    const active = activeControllers.get(message.requestId);
    try {
      if (!active || active.controller.signal.aborted) throw new Error("Worker request is not active");
      const applied = await nativeAttemptBridge.applyPermission(active.request.runId, message.mode);
      process.send?.({ type: "permission-change-ack", requestId: message.requestId,
        controlId: message.controlId, ok: true, applied });
    } catch (error) {
      process.send?.({ type: "permission-change-ack", requestId: message.requestId,
        controlId: message.controlId, ok: false, error: serializeError(error) });
    }
    return;
  }
  if (message?.type === "gateway-tool-response" && message.requestId) {
    const pending = pendingGatewayToolRequests.get(message.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingGatewayToolRequests.delete(message.requestId);
    if (message.ok === true) pending.resolve(message.result);
    else pending.reject(gatewayToolError(message));
    return;
  }
  if (message?.type === "worker-gateway-event-ack" && message.eventId) {
    const pending = pendingWorkerGatewayEventAcks.get(message.eventId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingWorkerGatewayEventAcks.delete(message.eventId);
    if (message.ok === true) pending.resolve(message.result);
    else pending.reject(workerGatewayEventError(message));
    return;
  }
  if (message?.type === "stream-event-ack" && message.eventId) {
    const pending = pendingStreamEventAcks.get(message.eventId);
    if (!pending || pending.requestId !== message.requestId) {
      return;
    }
    if (message.ok === true) {
      pending.resolve();
    } else {
      pending.reject(streamEventError(message));
    }
    return;
  }
  if(message?.type==='voice-process-cancel'&&message.requestId&&message.controlId){
    const active=activeControllers.get(message.requestId),binding=voiceProcessOwners.get(message.runId),owner=binding?.owner;
    try{
      if(!owner||binding.requestId!==message.requestId||binding.sessionKey!==message.sessionKey||active&&(active.request.runId!==message.runId||active.request.sessionKey!==message.sessionKey))throw Error('Voice Worker ownership changed');
      if(!active&&!owner.snapshot().settled)throw Error('Voice Worker model exit is unconfirmed');
      active?.controller.abort(Object.assign(new Error('Voice task cancelled'),{name:'AbortError'}));
      const result=await owner.cancel();voiceProcessOwners.delete(message.runId);
      process.send?.({type:'voice-process-cancel-ack',controlId:message.controlId,requestId:message.requestId,ok:true,result});
    }catch(error){process.send?.({type:'voice-process-cancel-ack',controlId:message.controlId,requestId:message.requestId,ok:false,error:serializeError(error)});}
    return;
  }
  if (message?.type === "cancel" && message.requestId) {
    const active = activeControllers.get(message.requestId);
    const controller = active?.controller;
    if (controller && !controller.signal.aborted) {
      const error = new Error(`worker request ${message.requestId} was cancelled`);
      error.name = "AbortError";
      controller.abort(error);
    }
    return;
  }
  if (message?.type === "steer-cancel") {
    const pending = activeSteerControllers.get(message.steerId);
    if (pending?.requestId === message.requestId) pending.controller.abort();
    return;
  }
  if (message?.type === "steer" && message.requestId && message.steerId) {
    const active = activeControllers.get(message.requestId);
    try {
      if (!active) {
        throw Object.assign(new Error("worker Agent request is not active"), {
          code: "VLAB_WORKER_STEER_NOT_ACTIVE",
        });
      }
      if (active.request.nativeAttempt91 === true) {
        const controller = new AbortController();
        activeSteerControllers.set(message.steerId, {requestId:message.requestId,controller});
        const emit = data => process.send?.({requestId:message.requestId,steerId:message.steerId,...data});
        const result = await nativeAttemptBridge.steer(active.request.runId, message.text, {
          ...message.options,
          abortSignal: AbortSignal.any([active.controller.signal, controller.signal]),
          onQueueAccepted: accepted => emit({type:'steer-accepted',accepted}),
          ...(message.preparedMessage ? {userTurnTranscriptRecorder:{
            resolveMessage: async () => message.preparedMessage,
            markRuntimePersisted: (persisted,receipt) => emit({type:'steer-persisted',message:persisted,receipt}),
          }} : {}),
        });
        emit({type:'steer-ack',ok:true,result});
        return;
      }
      if (message.options?.waitForTranscriptCommit === true) {
        throw Object.assign(
          new Error("worker Steer does not support transcript-commit waiting"),
          { code: "VLAB_WORKER_STEER_COMMIT_WAIT_UNSUPPORTED" },
        );
      }
      const eventRuntime = await loadAgentEventRuntime();
      if (typeof eventRuntime.queueAgentHarnessMessage !== "function") {
        throw Object.assign(
          new Error("OpenClaw Agent Harness Steer runtime is unavailable"),
          { code: "VLAB_WORKER_STEER_RUNTIME_UNAVAILABLE" },
        );
      }
      const accepted = eventRuntime.queueAgentHarnessMessage(
        active.request.sessionId,
        message.text,
        {
          steeringMode: message.options?.steeringMode ?? "all",
          sourceReplyDeliveryMode:
            message.options?.sourceReplyDeliveryMode,
        },
      );
      if (accepted !== true) {
        throw Object.assign(new Error("active Worker run rejected Steer"), {
          code: "VLAB_WORKER_STEER_REJECTED",
        });
      }
      process.send?.({
        type: "steer-ack",
        requestId: message.requestId,
        steerId: message.steerId,
        ok: true,
      });
    } catch (error) {
      process.send?.({
        type: "steer-ack",
        requestId: message.requestId,
        steerId: message.steerId,
        ok: false,
        error: serializeError(error),
      });
    } finally {
      activeSteerControllers.delete(message.steerId);
    }
    return;
  }
  if (!message?.id) {
    return;
  }
  const controller = new AbortController();
  activeControllers.set(message.id, { controller, request: message });
  if (message.kind === "agent" && message.runId) {
    skillTelemetryContexts.set(message.runId, {
      request: message,
      skillTelemetryIndex: Array.isArray(message.skillTelemetryIndex)
        ? message.skillTelemetryIndex
        : [],
    });
  }
  sendProgress(message.id, message, "worker:started");
  try {
    let result;
    if (message.kind === "ping") {
      result = { kind: "ping", at: Date.now() };
    } else if (message.kind === "cpu") {
      const durationMs = Number(message.durationMs);
      if (!Number.isFinite(durationMs) || durationMs < 1 || durationMs > 60_000) {
        throw new Error("durationMs must be between 1 and 60000");
      }
      result = runCpu(durationMs);
    } else if (message.kind === "hold") {
      const durationMs = Number(message.durationMs);
      if (
        !Number.isFinite(durationMs) ||
        durationMs < 1 ||
        durationMs > 172_800_000
      ) {
        throw new Error("durationMs must be between 1 and 172800000");
      }
      result = await runHold(durationMs, controller.signal);
    } else if (message.kind === "agent") {
      result = await runAgent(message, controller.signal);
    } else {
      throw new Error(`unsupported worker request kind: ${String(message.kind)}`);
    }
    ocFirsttextWorkerMark("worker-response-send", message.runId, {requestId:message.id});
    process.send?.({
      type: "response",
      id: message.id,
      ok: true,
      result,
      sessionHotset: getSessionHotsetStatus(),
      gatewayOwnedToolProxy: gatewayOwnedToolProxy.status(),
      nodePluginTools: nodePluginToolSync.status(),
      skillUsageTelemetry: { ...skillUsageTelemetryStats },
    });
  } catch (error) {
    ocFirsttextWorkerMark("worker-response-error", message.runId, {requestId:message.id});
    // pi-settled-tool-handoff-v1: the run handed its settled transcript to the fallback model; tell the Gateway
    const vSettledHandoffState = globalThis[Symbol.for("openclaw.v.settledToolHandoff")] ??= { pending: new Map(), continuing: new Map(), continuations: new Map() };
    const vSettledHandoff = typeof message.runId === "string" && vSettledHandoffState.pending.delete(message.runId);
    process.send?.({
      type: "response",
      id: message.id,
      ok: false,
      error: { ...serializeError(error), ...(vSettledHandoff ? { vSettledContinuation: true } : {}) },
      sessionHotset: getSessionHotsetStatus(),
      gatewayOwnedToolProxy: gatewayOwnedToolProxy.status(),
      nodePluginTools: nodePluginToolSync.status(),
      skillUsageTelemetry: { ...skillUsageTelemetryStats },
    });
  } finally {
    activeControllers.delete(message.id);
    if (message.kind === "agent" && message.runId) {
      const retained = skillTelemetryContexts.get(message.runId);
      const timer = setTimeout(() => {
        if (skillTelemetryContexts.get(message.runId) === retained) {
          skillTelemetryContexts.delete(message.runId);
        }
      }, 30_000);
      timer.unref?.();
    }
  }
});

if (process.env.VLAB_REQUIRE_OPENCLAW_AGENT_RUNTIME === "1") {
  await loadAgentRuntime();
}
if (process.env.VLAB_REQUIRE_SKILL_USAGE_TELEMETRY === "1") {
  await installSkillUsageTelemetry();
} else {
  skillUsageTelemetryStats.unavailable = true;
}

// Prepare the first turn before reporting ready (worker-prewarm-v). A resident Worker is
// otherwise only a booted process and its first turn pays the prepared model runtime and
// the Agent command imports. Preparation only: no session, transcript, model or tool.
let runtimePrewarm = { status: "disabled" };
if (process.env.OPENCLAW_WORKER_EAGER_PREPARE !== "0") {
  const configuredTimeoutMs = Number(process.env.OPENCLAW_WORKER_EAGER_PREPARE_TIMEOUT_MS ?? 60_000);
  const timeoutMs = Number.isFinite(configuredTimeoutMs)
    ? Math.min(180_000, Math.max(1_000, configuredTimeoutMs))
    : 60_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const started = performance.now();
  /* OPENCLAW_WORKER_PREWARM_CONTENTION_RETRY_V1 */
  const configuredRetries = Number(process.env.OPENCLAW_WORKER_EAGER_PREPARE_RETRIES ?? 2);
  const maxAttempts = 1 + (Number.isFinite(configuredRetries) ? Math.min(5, Math.max(0, Math.trunc(configuredRetries))) : 2);
  for (let attempt = 1; ; attempt += 1) {
  let lease;
  let retry = false;
  try {
    const agentRuntime = await loadAgentRuntime();
    const { configRuntime, commandRuntime, preparedRuntime } = await loadCompactionRuntime();
    const config = configRuntime.loadConfig();
    const agentId = process.env.OPENCLAW_WORKER_EAGER_PREPARE_AGENT || "makaron";
    const workspaceDir = agentRuntime.resolveAgentWorkspaceDir(config, agentId);
    lease = await preparedRuntime.acquireAgentRunPreparedModelRuntime(
      {
        config,
        agentId,
        agentDir: agentRuntime.resolveAgentDir(config, agentId),
        allowGatewaySubagentBinding: true,
        workspaceDir,
      },
      { abortSignal: controller.signal, catalogMode: "static" },
    );
    const preparedMs = Math.round(performance.now() - started);
    const command = typeof commandRuntime.prewarmAgentCommandRuntimes === "function"
      ? await commandRuntime.prewarmAgentCommandRuntimes({
        config,
        agentId,
        pluginMetadataSnapshot: lease?.pluginGeneration?.pluginMetadataSnapshot,
      })
      : undefined;
    runtimePrewarm = {
      status: "ready",
      ms: Math.round(performance.now() - started),
      preparedMs,
      commandModules: command ? "loaded" : "unavailable",
      sessionStorePrepared: command?.sessionStorePrepared === true,
      skillSnapshotPrepared: command?.skillSnapshotPrepared === true,
      ...(command?.skillSnapshotError ? { skillSnapshotError: command.skillSnapshotError } : {}),
      ...(attempt > 1 ? { attempts: attempt } : {}),
      ...(command?.sessionKeysPrepared !== undefined ? { sessionKeysPrepared: command.sessionKeysPrepared, sessionKeysMs: command.sessionKeysMs } : {}),
      ...(command?.sessionKeysError ? { sessionKeysError: command.sessionKeysError } : {}),
      ...(command?.firstTurnModules ? { firstTurnModules: command.firstTurnModules } : {}),
      ...(command?.secretsPrepared !== undefined ? { secretsPrepared: command.secretsPrepared } : {}),
    };
  } catch (error) {
    const contention = error?.name === "StateDatabaseCoordinatorContentionError" || /another OpenClaw process owns /u.test(String(error?.message ?? ""));
    if (contention && attempt < maxAttempts && !controller.signal.aborted) {
      retry = true;
    } else {
      runtimePrewarm = {
        status: "deferred-to-normal-turn",
        errorCategory: error?.name === "AbortError" || controller.signal.aborted ? "abort" : contention ? "contention" : "other",
        error: String(error?.message ?? error).slice(0, 200),
        ms: Math.round(performance.now() - started),
        ...(attempt > 1 ? { attempts: attempt } : {}),
      };
    }
  } finally {
    try { lease?.release(); } catch {}
  }
  if (!retry) break;
  await new Promise((resolve) => setTimeout(resolve, 250 + Math.floor(Math.random() * 750)));
  }
  clearTimeout(timer);
  process.stderr.write(`[worker-runtime-prewarm.3] ${JSON.stringify({ pid: process.pid, ...runtimePrewarm, distResolveFastPath: workerDistResolveFastPath !== null, compileCache: workerCompileCache.status })}\n`);
}

setTimeout(() => flushWorkerCompileCache(), 1_000).unref?.();
process.send?.({
  type: "ready",
  gatewayOwnedToolProxy: gatewayOwnedToolProxy.status(),
  pid: process.pid,
  memory: memoryReport(),
  sessionHotset: getSessionHotsetStatus(),
  skillUsageTelemetry: { ...skillUsageTelemetryStats },
  runtimePrewarm,
});
