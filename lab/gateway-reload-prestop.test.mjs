import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { baseline, before, buildReloadCandidate, candidate, file, sha } from "./build-gateway-reload-prestop.mjs";

const old = readFileSync(baseline, "utf8");
const fixed = readFileSync(candidate, "utf8");

test("only the three reload hunks change, retaining the verified 9.1 import graph and config fixes", () => {
  assert.equal(sha(old), before);
  assert.equal(buildReloadCandidate(old, fixed), fixed);
  assert.throws(() => buildReloadCandidate(old + "\n", fixed), /drift/);
  assert.throws(() => buildReloadCandidate(old, old), /patched build/);
  const plan = JSON.parse(readFileSync(new URL("./candidate/gateway-reload-prestop.plan.json", import.meta.url)));
  assert.deepEqual(plan.databases, []);
  assert.deepEqual(plan.command.slice(0, 2), ["/usr/bin/env", "-i"]);
  assert.equal(plan.user, "lab-db91-parity");
  assert.deepEqual(plan.files, [{
    source: "lab/release-files/gateway-reload-prestop/" + file,
    target: "openclaw/dist/" + file,
    before,
  }]);
  const map = JSON.parse(readFileSync(new URL("../release/source-map.json", import.meta.url)));
  for (const digest of [before, sha(fixed)]) {
    const rows = map.entries.filter((row) => row.layer === "core" && row.path === file && row.sha256 === digest);
    assert.equal(rows.length, 1);
    assert.match(rows[0].source, /^versa:[0-9a-f]{7,40}$/);
  }
});

// Run the real compiled tracker, pre-stop, publication, cancellation and restart
// code. Only mock the surrounding services and clock. Keep work active through
// both phases so a redundant drain is visible even after the 300 s timeout.
async function run(source, scenario) {
  let now = 0;
  let cancelled = false;
  const events = [], waits = [], timeouts = [];
  const record = (event) => events.push([now, event]);
  const noop = () => {};
  const start = source.indexOf("//#region src/gateway/config-reload-recovery.ts");
  const end = source.indexOf("//#region src/gateway/config-applied-revision.ts");
  assert(start > 0 && end > start);
  const createHandlers = runInNewContext(source.slice(start, end) + "\ncreateGatewayReloadHandlers", {
    process: { env: {} }, Date: { now: () => now },
    setTimeout(resolve, ms) {
      assert.equal(ms, 500);
      now += ms;
      assert(now <= 600_000, "unexpected third wait");
      if (scenario === "abort-promotion" && now > 300_000) cancelled = true;
      queueMicrotask(resolve);
      return { unref: noop };
    },
    nextGatewayReloadGeneration: () => 1,
    isGatewayReloadGenerationAborted: () => cancelled,
    createReloadCancellationError: () => new Error("cancelled"),
    getActiveGatewayRootWorkCount: () => 1,
    getTotalQueueSize: () => 0, getTotalPendingReplies: () => 0, getActiveEmbeddedRunCount: () => 0,
    getActiveBackgroundExecSessionCount: () => 0, getInspectableActiveTaskRestartBlockers: () => [],
    resolveGatewayRestartDeferralTimeoutMs: () => 300_000,
    getChannelPlugin: () => ({ config: {
      listAccountIds: () => ["removed", "combined", "suppressed"].includes(scenario) ? ["other"] : ["default", "other"],
      resolveAccount() {
        if (["unresolvable", "abort-promotion"].includes(scenario)) throw new Error("stale account");
      },
    } }),
    requireActivePluginChannelRegistry: noop,
    withPluginRuntimeRegistryScope: (_, fn) => fn(), runOutsideGatewayRootWorkAdmission: (fn) => fn(),
    isTruthyEnvValue: Boolean, isRestartEnabled: () => false, setGatewaySigusr1RestartPolicy: noop,
    resolveReloadAgentIds: noop, clearCurrentProviderAuthState: noop, resetDirectoryCache: noop,
    resolveHookClientIpConfig: noop, resolveGatewayLaneConcurrency: noop, applyGatewayLaneConcurrency: noop,
    resolveSkillWorkshopConfig: () => ({ autonomous: { mode: "auto" } }),
    markPreparedModelRuntimeSnapshotsStale: noop, refreshModelRuntimeAfterHotReload: noop,
    rejectPendingPreparedModelRuntimeReplacement: () => record("reject"),
    refreshContextWindowCache: noop, warmCurrentProviderAuthStateOffMainThread: async () => {},
    setRuntimeConfigAppliedHash: noop, formatErrorMessage: String,
  });
  const handlers = createHandlers({
    getState: () => ({}), setState: () => record("commit"),
    logChannels: { info: noop, error: assert.fail },
    logReload: { info: noop, warn: (line) => {
      if (line.includes("deferring until")) waits.push(now);
      if (line.includes("channel reload timeout")) timeouts.push(now);
    } },
    requestRecoveryRestart: assert.fail,
    getChannelAutostartSuppression: () => scenario === "suppressed" && now >= 600_000 ? { reason: "synthetic" } : null,
    pruneInactiveChannelAccountState: noop,
    async reloadPlugins({ beforeReplace, commitRuntime }) {
      const accounts = new Map();
      if (scenario !== "whole") accounts.set("telegram", new Set(["default"]));
      await beforeReplace(new Set(), accounts);
      if (scenario === "cancel") return { cancelled: true };
      await commitRuntime();
      const restartChannels = new Set();
      if (scenario === "upgrade") restartChannels.add("telegram");
      if (scenario === "added" || scenario === "combined") restartChannels.add("extra");
      return { restartChannels, activeChannels: new Set(["feishu", "telegram", "extra"]) };
    },
    async stopChannel(channel, id, options) {
      assert.equal(options.manual, false);
      record("stop " + channel + "/" + (id ?? "*"));
    },
    async startChannel(channel, id, options) {
      assert.equal(options.preserveManualStop, true);
      record("start " + channel + "/" + (id ?? "*"));
      return new Map();
    },
  });
  const reload = handlers.applyHotReload({
    reloadPlugins: true, changedPaths: ["bindings", "channels.feishu.groups.sample", "plugins.entries.fixture.config.agentId"],
    hotReasons: ["channels", "plugins"], noopPaths: ["bindings"],
    restartChannels: new Set(["feishu"]),
    restartChannelAccounts: scenario === "partial" ? new Map([["telegram", new Set(["other"])]]) : new Map(),
  }, {});
  if (["cancel", "abort-promotion"].includes(scenario)) await assert.rejects(reload, /cancelled/);
  else assert.equal(await reload, "applied");
  return { waits, timeouts, events };
}

const pre = [[300_000, "stop telegram/default"], [300_000, "stop feishu/*"]];
test("busy mixed reload loses only the redundant wait, whole channel alone remains unchanged", async () => {
  for (const source of [old, fixed]) {
    const ready = source === fixed ? 300_000 : 600_000;
    assert.deepEqual(await run(source, "mixed"), {
      waits: source === fixed ? [0] : [0, 300_000],
      timeouts: source === fixed ? [300_000] : [300_000, 600_000],
      events: [...pre, [300_000, "commit"], [ready, "start telegram/default"], [ready, "start feishu/*"]],
    });
    assert.deepEqual(await run(source, "whole"), {
      waits: [0], timeouts: [300_000],
      events: [[300_000, "stop feishu/*"], [300_000, "commit"], [300_000, "start feishu/*"]],
    });
  }
});

for (const [scenario, target] of [
  ["partial", "telegram/other"], ["added", "extra/*"], ["upgrade", "telegram/*"],
  ["removed", "telegram/*"], ["unresolvable", "telegram/*"],
]) {
  test("busy " + scenario + " target is still protected before its stop", async () => {
    const result = await run(fixed, scenario);
    assert.deepEqual(result.waits, [0, 300_000]);
    assert.deepEqual(result.timeouts, [300_000, 600_000]);
    assert.deepEqual(result.events.slice(0, 3), [...pre, [300_000, "commit"]]);
    assert.deepEqual(result.events.filter(([, action]) => action.endsWith(" " + target)), [
      [600_000, "stop " + target], [600_000, "start " + target],
    ]);
    assert(result.events.some(([at, action]) => at === 600_000 && action === "start feishu/*"));
  });
}

test("a cancelled replacement rolls back, a lifecycle abort during promotion leaves monitors down", async () => {
  assert.deepEqual((await run(fixed, "cancel")).events,
    [...pre, [300_000, "start telegram/default"], [300_000, "start feishu/*"]]);
  assert.deepEqual((await run(fixed, "abort-promotion")).events,
    [...pre, [300_000, "commit"], [300_500, "reject"]]);
});

test("a dynamic channel and a late account promotion share one global recheck", async () => {
  const result = await run(fixed, "combined");
  assert.deepEqual(result.waits, [0, 300_000]);
  assert.deepEqual(result.timeouts, [300_000, 600_000]);
  assert.deepEqual(result.events.filter(([, action]) => action.startsWith("stop ")), [
    ...pre, [600_000, "stop extra/*"], [600_000, "stop telegram/*"],
  ]);
});

test("autostart suppression activated during a late promotion still prevents all starts", async () => {
  const result = await run(fixed, "suppressed");
  assert.deepEqual(result.waits, [0, 300_000]);
  assert.deepEqual(result.events, [...pre, [300_000, "commit"], [600_000, "stop telegram/*"]]);
});
