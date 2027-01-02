// Exercise the actual memory-flush gate with deterministic dependencies. No provider is called.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { artifact, patches } from "./build.mjs";
import { thresholdPatches } from "./threshold.mjs";
import { baseParams, entry, loadMemoryModule, memoryFakes } from "../memory-flush-test-helpers.mjs";
export const memory = artifact(patches.find((x) => x.file.startsWith("agent-runner-memory")));
export const thresholdMemory = artifact(thresholdPatches[1]);
const user = { message: { role: "user" } };
const safe = { message: { role: "assistant" } };
export async function run(
  bytes,
  {
    route,
    runtime = "vlab-worker",
    session = {},
    owner = true,
    size = 1000,
    events = [user, safe],
    defer = true,
    heartbeat = false,
    verbose = false,
    hookNeedsBytes = true,
  },
) {
  const counts = { tail: 0, stats: 0, threshold: 0 },
    hooks = [];
  const { fakes } = memoryFakes({
    fakes: {
      resolveEffectiveAgentRuntime: () => runtime,
      resolveFreshSessionTotalTokens: (e) =>
        e?.totalTokensFresh === true && e?.totalTokensVersion === 1 ? e.totalTokens : undefined,
      shouldLogVerbose: () => verbose,
      sessionTranscriptActiveBytesAtLeast(_scope, threshold) {
        counts.threshold++;
        if (size === "fail") throw Error("unavailable");
        return size >= threshold;
      },
      readSessionTranscriptActiveStats() {
        counts.stats++;
        if (size === "fail") throw Error("unavailable");
        return { sizeBytes: size, eventCount: 700 };
      },
      readRecentSessionTranscriptActiveEvents(_scope, limit) {
        counts.tail++;
        if (events === "fail") throw Error("unavailable");
        assert.equal(limit, 512);
        return events;
      },
    },
  });
  // Stop at exactly the same point on each build, after the defer gate and before the flush agent.
  const anchor = 'params.replyOperation?.setPhase("memory_flushing");';
  const flag = bytes.match(/initialTurnTainted: ([^,\n]+),/u)?.[1];
  assert(flag);
  assert.equal(bytes.split(anchor).length, 2);
  const output = bytes.replace(
    anchor,
    'return {outcome:"run",taint: (' + flag + "),sessionEntry:activeSessionEntry};",
  );
  const params = baseParams({
    sessionEntry: session === null ? undefined : entry({ totalTokensVersion: 1, ...session }),
    memoryFlushDeferred: true,
    isHeartbeat: heartbeat,
    deferPreReplyFlushNeedsByteCount: hookNeedsBytes,
    deferPreReplyFlush: async (hook) => {
      const { sessionEntry, tokenCount, flushThreshold, tokenTriggered } = hook;
      hooks.push(
        hookNeedsBytes ? hook : { sessionEntry, tokenCount, flushThreshold, tokenTriggered },
      );
      return defer;
    },
  });
  params.followupRun.run.senderIsOwner = owner;
  if (route) {
    const [provider, ...parts] = route.id.split("/");
    Object.assign(params.followupRun.run, {
      provider,
      model: parts.join("/"),
      thinkLevel: route.effort ?? undefined,
    });
  }
  const result = await loadMemoryModule(fakes, output).runMemoryFlushIfNeeded(params);
  return { counts, proof: { result, hooks } };
}

export async function compareRoutes(routes) {
  const result = {
    entries: routes.length,
    wildcards: 0,
    concrete: 0,
    comparisons: 0,
    tailsAvoided: 0,
    fastComparisons: 0,
    thresholdChecks: 0,
    runtimes: {},
  };
  for (const [id, , runtime, effort] of routes) {
    assert(typeof id === "string" && id.includes("/"));
    if (id.includes("*")) {
      result.wildcards++;
      continue;
    }
    result.concrete++;
    result.runtimes[runtime ?? "unspecified"] =
      (result.runtimes[runtime ?? "unspecified"] ?? 0) + 1;
    for (const session of [
      null,
      {},
      { incognito: true },
      { totalTokensVersion: 0 },
      { totalTokensFresh: false },
      { totalTokens: 974000 },
      { totalTokens: 990000 },
      { compactionCount: 2, memoryFlush: { kind: "succeeded", compactionCount: 2 } },
      {
        contextTokens: 258400,
        compactionCount: 3,
        memoryFlush: { kind: "succeeded", compactionCount: 2 },
      },
    ]) {
      for (const size of [0, 2097151, 2097152, 3500000, "fail"]) {
        for (const defer of [false, true]) {
          const p = { session, runtime, route: { id, effort }, size, defer };
          const a = await run(memory.input, p),
            b = await run(memory.output, p);
          assert.deepEqual(a.proof, b.proof);
          assert.equal(b.counts.stats, a.counts.stats);
          assert(b.counts.tail <= a.counts.tail);
          result.tailsAvoided += a.counts.tail - b.counts.tail;
          result.comparisons++;
          const q = { ...p, hookNeedsBytes: false };
          const a2 = await run(memory.input, q);
          const b2 = await run(thresholdMemory.output, q);
          assert.deepEqual(a2.proof, b2.proof);
          assert.equal(b2.counts.stats + b2.counts.threshold, a2.counts.stats);
          assert.equal(b2.counts.tail, b.counts.tail);
          result.thresholdChecks += b2.counts.threshold;
          result.fastComparisons++;
        }
      }
    }
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { models } = JSON.parse(readFileSync(0, "utf8"));
  assert(Array.isArray(models) && models.length);
  console.log(JSON.stringify(await compareRoutes(models)));
}
