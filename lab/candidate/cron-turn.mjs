// Instrument private copies only. Stop at the native boundary before any model or tool can run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
assert(runtime);
// This test needs only private SQLite state, never the mirror's plugins or credentials.
process.env.OPENCLAW_CONFIG_PATH = join(process.cwd(), "cron-turn-config.json");
writeFileSync(process.env.OPENCLAW_CONFIG_PATH, "{}", { flag: "wx" });
const dist = join(runtime, "openclaw/dist");
const worker = join(runtime, "production-worker");
const read = (path, hash) => {
  const source = readFileSync(path, "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"), hash, path);
  return source;
};
const [file] = JSON.parse(readFileSync("lab/cron-turn.plan.json")).files;
const original = read(join(runtime, file.target), file.before);
const candidate = read(file.source, file.after);
const builtin = read(
  join(dist, "builtin-openclaw-zQV8Wwjr.js"),
  "10af16f4f27e7c87115d3d923bc9c6ed01729e27053052a4b78087b73e49348d",
);
const recorderPath = join(dist, "user-turn-transcript-sTfkLnbR.js");
read(recorderPath, "87ce201603ab69460f7b975a81c5afc4cef2f1c0455357cd00d25b1b359e816b");
const ownershipPath = join(worker, "user-turn-ownership.mjs");
read(ownershipPath, "9945de5ba7fbb0619b1a53b3d4530198bcae298f25b73c2a80ca2cef1fb71c94");
const { snapshotPersistedUserTurn, acknowledgeGatewayPersistedUserTurn } = await import(
  ownershipPath
);
const { n: createRecorder } = await import(recorderPath);
const boundaryPath = join(dist, "cron-turn-boundary.js");
writeFileSync(boundaryPath, builtin + "\nexport { prepareEmbeddedAttemptSessionBoundary };\n");
const { prepareEmbeddedAttemptSessionBoundary } = await import(boundaryPath);
const bridgePath = join(worker, "native-attempt-bridge.mjs");
read(bridgePath, "a4171b1eeb9163902a0351fc521bbe5698648f43bc669df9327ff635c59894a0");
const { createNativeAttemptBridge } = await import(bridgePath);
const { _: replaceSessionEntry } = await import(
  join(dist, "session-accessor.sqlite-entry-BlklNPKQ.js")
);
const storePath = join(process.env.OPENCLAW_STATE_DIR, "agents/test/sessions/sessions.json");

async function exercise(source, arm) {
  // Preserve the real executor closure, including the pending-recorder reuse decision.
  const path = join(dist, "cron-turn-" + arm + ".js");
  const stop = "\t\tconst contextEngineLogicalTurnLease =";
  assert.equal(source.split(stop).length, 2);
  writeFileSync(
    path,
    source.replace(stop, "\t\treturn userTurnTranscriptRecorder;\n" + stop) +
      "\nexport { createCronPromptExecutor };\n",
  );
  const { createCronPromptExecutor } = await import(path);
  const identity = {
    runId: arm,
    sessionKey: "agent:test:cron:job:run:" + arm,
    sessionId: arm,
    agentId: "test",
  };
  const sessionEntry = { sessionId: arm, updatedAt: Date.now() };
  await replaceSessionEntry({ sessionKey: identity.sessionKey, storePath }, sessionEntry);
  const executor = createCronPromptExecutor({
    agentId: "test",
    job: {},
    runSessionKey: identity.sessionKey,
    modelFallbacksOverride: [],
    liveSelection: {},
    cronSession: { sessionEntry, storePath },
    lifecycle: { beginAttempt() {} },
    sourceDelivery: { target: {} },
    resolvedDelivery: {},
    cfgWithAgentDefaults: {},
  });
  const prompt = "synthetic prompt";
  const gateway = await executor.runPrompt(prompt);
  assert.equal(snapshotPersistedUserTurn(gateway, identity), undefined);
  const persisted = await gateway.persistApproved({ cwd: process.cwd() });
  assert.ok(persisted?.appended && gateway.getAdmissionReceipt());
  const durable = persisted.message;
  assert.equal(await executor.runPrompt(prompt), gateway);
  const nativePersistedUserTurn = snapshotPersistedUserTurn(gateway, identity);
  const request = { ...identity, nativePersistedUserTurn, suppressPromptPersistence: true };
  const recorder = createRecorder({ input: { text: prompt } });
  recorder.markBlocked();
  const input = { ...identity, userTurnTranscriptRecorder: recorder };
  if (arm === "after") {
    assert.throws(
      () => acknowledgeGatewayPersistedUserTurn({ ...input, runId: "other" }, request),
      /owner mismatch/,
    );
    assert.throws(
      () =>
        acknowledgeGatewayPersistedUserTurn(input, {
          ...request,
          suppressPromptPersistence: false,
        }),
      /ownership/,
    );
    const continuation = await executor.runPrompt("continuation");
    assert.notEqual((await continuation.resolveMessage()).idempotencyKey, durable.idempotencyKey);
  }
  const bridge = createNativeAttemptBridge();
  const unregister = bridge.register(structuredClone(request), new AbortController().signal);
  const attempt = bridge.prepare({ ...input, prompt, trigger: "cron" });
  const transferred = recorder.hasPersisted();
  if (arm === "after") assert.equal(attempt.suppressNextUserMessagePersistence, true);
  const state = { messages: [structuredClone(durable)] };
  const leaf = { type: "message", id: "user", parentId: null, message: durable };
  const metadata = {
    type: "thinking_level_change",
    id: "meta",
    parentId: "user",
    thinkingLevel: "low",
  };
  const writes = [];
  const stopWrite = new Error("stop before projection wait");
  const boundary = prepareEmbeddedAttemptSessionBoundary({
    activeSession: { agent: { state } },
    attempt,
    sessionManager: {
      getLeafEntry: () => metadata,
      getEntry: () => leaf,
      resetLeaf() {},
      getSessionTarget: () => identity,
      getLeafId: () => null,
      getAppendParentId: () => null,
      appendLeafControl() {
        writes.push("leaf");
      },
      appendThinkingLevelChange() {
        writes.push("thinking_level_change");
        throw stopWrite;
      },
    },
  });
  if (arm === "before") {
    await assert.rejects(boundary, stopWrite);
    assert.deepEqual(writes, ["leaf", "thinking_level_change"]);
    assert.equal(transferred, false);
  } else {
    assert.equal((await boundary).orphanRepair, undefined);
    assert.equal(transferred, true);
    assert.deepEqual(writes, []);
    assert.deepEqual(state.messages, []);
    assert.deepEqual(recorder.getPersistedMessage(), durable);
  }
  unregister();
  console.log(JSON.stringify({ arm, transferred, writes, activeCopies: state.messages.length }));
}
await exercise(original, "before");
await exercise(candidate, "after");
