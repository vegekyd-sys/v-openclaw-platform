// V Worker-only adapter on top of the threshold build. No changes to the native
// attempt bridge, authorization, retry policy, deadlines, or persisted session shape.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { sha } from "./build.mjs";
import { buildThreshold } from "./threshold.mjs";

// These functions have no closure dependencies. The pinned artifact receives the same bodies.
export function vGatewayMemoryOwner(params, job, operation, runId, pending) {
  const { sessionKey, sessionId, agentId, trigger } = params ?? {};
  const ctx = job?.ctx;
  const state = ctx?.flushState;
  const run = ctx?.followupRun?.run;
  const cycle = state?.sessionEntry?.compactionCount ?? 0;
  if (
    ![sessionKey, sessionId, agentId, params?.runId].every(
      (x) => typeof x === "string" && x.length > 0,
    ) ||
    params.abortSignal?.aborted ||
    ctx?.isHeartbeat ||
    job?.key !== sessionKey ||
    ctx?.sessionKey !== sessionKey ||
    run?.sessionId !== sessionId ||
    run?.agentId !== agentId ||
    state?.sessionEntry?.sessionId !== sessionId ||
    state.tokenTriggered !== false ||
    !Number.isSafeInteger(cycle) ||
    cycle < 0 ||
    !Number.isFinite(state.flushThreshold) ||
    state.flushThreshold <= 0 ||
    !Number.isFinite(state.forceFlushTranscriptBytes) ||
    state.forceFlushTranscriptBytes <= 0
  )
    return;
  if (trigger === "user") {
    if (
      job.state !== "waiting-reply" ||
      !operation ||
      operation !== ctx.replyOperation ||
      (operation.sessionId !== undefined && operation.sessionId !== sessionId) ||
      operation.abortSignal?.aborted !== false ||
      operation.result ||
      params.runId !== runId
    )
      return;
  } else if (trigger === "memory") {
    if (
      job.state !== "running" ||
      job.controller?.signal?.aborted !== false ||
      pending?.sessionKey !== sessionKey
    )
      return;
  } else return;
  return {
    sessionKey,
    sessionId,
    agentId,
    runId: params.runId,
    trigger,
    cycle,
    threshold: state.flushThreshold,
    byteLimit: state.forceFlushTranscriptBytes,
  };
}

export function vForwardMemoryOwner(params, hook) {
  if (hook?.v !== 1 || typeof hook.ownerForWorker !== "function") return {};
  try {
    const owner = hook.ownerForWorker(params);
    return owner ? { vGatewayMemoryOwner: owner } : {};
  } catch {
    return {};
  }
}

export function vWorkerFlushOptions(opts, entry, key, agent, heartbeat, bridge) {
  const owner = opts?.vGatewayMemoryOwner;
  if (
    !owner ||
    !["user", "memory"].includes(owner.trigger) ||
    opts.trigger !== owner.trigger ||
    ![key, agent, opts.runId, entry?.sessionId].every(
      (x) => typeof x === "string" && x.length > 0,
    ) ||
    heartbeat ||
    opts.abortSignal?.aborted ||
    typeof bridge?.assertPrepared !== "function" ||
    key !== opts.sessionKey ||
    key !== owner.sessionKey ||
    agent !== opts.agentId ||
    agent !== owner.agentId ||
    entry.sessionId !== opts.sessionId ||
    entry.sessionId !== owner.sessionId ||
    opts.runId !== owner.runId ||
    !Number.isSafeInteger(owner.cycle) ||
    owner.cycle < 0 ||
    (entry.compactionCount ?? 0) !== owner.cycle
  )
    return {};
  // A current native admission is necessary even for a duplicate. This is a read-only
  // assertion on the existing attempt, never a way to admit a second attempt.
  const active = () => {
    if (opts.abortSignal?.aborted) return false;
    try {
      bridge.assertPrepared(owner.runId);
      return true;
    } catch {
      return false;
    }
  };
  if (!active()) return {};
  return {
    deferPreReplyFlushNeedsByteCount: false,
    deferPreReplyFlush(s) {
      if (
        !active() ||
        s?.tokenTriggered !== false ||
        s.sessionEntry?.sessionId !== owner.sessionId ||
        (s.sessionEntry.compactionCount ?? 0) !== owner.cycle ||
        s.flushThreshold !== owner.threshold ||
        s.forceFlushTranscriptBytes !== owner.byteLimit ||
        !Number.isFinite(s.forceFlushTranscriptBytes) ||
        s.forceFlushTranscriptBytes <= 0 ||
        !Number.isFinite(s.flushThreshold) ||
        !Number.isFinite(s.tokenCount) ||
        s.tokenCount <= 0
      )
        return false;
      // Same headroom requirement as resolvePreReplyMemoryFlushDeferral. If the turn
      // has crossed into the compaction window the existing post-run flush stays.
      const margin = Math.max(32768, Math.floor(s.flushThreshold * 0.25));
      return s.tokenCount + margin <= s.flushThreshold;
    },
  };
}

function once(text, from, to) {
  assert.equal(text.split(from).length, 2, "unexpected ownership anchor: " + from.slice(0, 60));
  return text.replace(from, () => to);
}
function gateway(text) {
  const anchor = "__vRunHead().bind(params.opts?.vRunHead, runId); // V run-start-phases-v1";
  const symbol = 'globalThis[Symbol.for("openclaw.v.deferredMemoryFlush")] = {';
  text = once(
    text,
    anchor,
    anchor +
      "\n\tif (params.replyOperation && !params.isHeartbeat && deferredMemoryFlushJobs.get(params.sessionKey)?.ctx?.replyOperation === params.replyOperation) vDeferredRunOwners.set(params.replyOperation, runId);",
  );
  return once(
    text,
    symbol,
    vGatewayMemoryOwner.toString() +
      "\nconst vDeferredRunOwners = new WeakMap();\n" +
      symbol +
      `
  ownerForWorker(params) {
    if(!isPreReplyMemoryFlushDeferralEnabled() || !params?.sessionKey) return;
    const op = replyRunRegistry.get(params.sessionKey);
    return vGatewayMemoryOwner(params,deferredMemoryFlushJobs.get(params.sessionKey), op,
      vDeferredRunOwners.get(op),globalThis[Symbol.for("openclaw.memoryFlushDefer.deferredRuns.v1")]?.get(params.runId));
  },`,
  );
}

function forward(text) {
  const anchor = "export function buildForwardedHarnessOptions(params) {";
  // Keep the original public allowlist intact. Only a live local job supplies the internal field.
  return once(
    text,
    anchor,
    vForwardMemoryOwner.toString() +
      "\n" +
      anchor +
      `
  const forwarded = vOriginalForwardedHarnessOptions(params);
  const extra = vForwardMemoryOwner(params, globalThis[Symbol.for("openclaw.v.deferredMemoryFlush")]);
  return Object.assign(forwarded,extra);
}
function vOriginalForwardedHarnessOptions(params) {`,
  );
}

function worker(text) {
  const anchor = "async function finalizeEmbeddedAgentCommand(params) {";
  const start =
    'sessionEntry = (await runMemoryFlushIfNeeded({\n\t\t\t\tcfg,\n\t\t\t\tfollowupRun,\n\t\t\t\tpromptForEstimate: "",';
  text = once(text, anchor, vWorkerFlushOptions.toString() + "\n" + anchor);
  return once(
    text,
    start,
    start +
      `
        ...vWorkerFlushOptions(params.opts, sessionEntry, sessionKey, sessionAgentId,
          isHeartbeatLifecycleRun || sessionReboundDuringRun, globalThis[Symbol.for("versa.vlab.native-attempt-91-v1")]),`,
  );
}

const root = fileURLToPath(new URL("../../", import.meta.url));
export function buildOwner(outputRoot = root) {
  const dir = "tmp/ttft/owner-build";
  mkdirSync(join(outputRoot, dir), { recursive: true });
  function emitFile(source, target, before, patch, sourceRoot = root) {
    const text = readFileSync(join(sourceRoot, source), "utf8");
    assert.equal(sha(text), before);
    const output = patch(text);
    const next = dir + "/" + target.split("/").at(-1);
    writeFileSync(join(outputRoot, next), output);
    return { source: next, target, before, after: sha(output) };
  }
  const files = buildThreshold(outputRoot).map((f) =>
    f.target.includes("/agent-runner.runtime-")
      ? { ...emitFile(f.source, f.target, f.after, gateway, outputRoot), before: f.before }
      : f,
  );
  assert.equal(files.filter((f) => f.source.startsWith(dir + "/")).length, 1);
  files.push(
    emitFile(
      "lab/release-files/unified-session-presentation/core/agent-command-DPfawBbr.js",
      "openclaw/dist/agent-command-DPfawBbr.js",
      "a7811ac05c817e98de881195e18407af3e485b2b8b242ed3465064ba72c680d1",
      worker,
    ),
  );
  files.push(
    emitFile(
      "lab/release-files/model-switch-thinking/harness-event-contract.mjs",
      "production-worker/harness-event-contract.mjs",
      "02457ef22d9849a619797390733b8c8a015bc2c52045251eb442636603013bf3",
      forward,
    ),
  );
  return files;
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify({ files: buildOwner() }, null, 2));
