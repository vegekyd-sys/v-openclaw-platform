// Exercise the verified 9.1 module with the native planner, account lifecycle,
// admission tokens and polling clock. No Gateway, transports, workers or real DBs.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import net from "node:net";
import dgram from "node:dgram";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const home = resolve("../data/synthetic");
const state = home + "/state";
const dist = resolve("../runtime/openclaw/dist");
const epoch = randomUUID();
assert(Object.keys(process.env).every((key) => ["PATH", "PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"].includes(key)));
assert.equal(process.permission.has("fs.read", resolve("../data/state/openclaw.json")), false);
assert.equal(process.permission.has("fs.read", resolve("../environment.json")), false);
assert.equal(process.permission.has("fs.write", dist), false);
assert.equal(process.permission.has("child"), false);
const blocked = [];
function deny() {
  blocked.push("network");
  throw new Error("unexpected network call");
}
globalThis.fetch = net.Socket.prototype.connect = net.Server.prototype.listen = dgram.createSocket = deny;
syncBuiltinESMExports();
Object.assign(process.env, {
  HOME: home, TMPDIR: home + "/tmp", XDG_CONFIG_HOME: home + "/config", XDG_CACHE_HOME: home + "/cache",
  OPENCLAW_HOME: home, OPENCLAW_CONFIG_PATH: state + "/openclaw.json", OPENCLAW_STATE_DIR: state,
  OPENCLAW_WORKSPACE_DIR: home + "/workspace", OPENCLAW_DB91_INTEGRITY_ENABLE: "1",
  OPENCLAW_DB91_INTEGRITY_STATE_ROOT: state, OPENCLAW_DB91_INTEGRITY_EPOCH: epoch,
  OPENCLAW_DB91_INTEGRITY_DIR: state + "/.db91-integrity/" + epoch,
});
for (const path of ["TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "OPENCLAW_WORKSPACE_DIR", "OPENCLAW_DB91_INTEGRITY_DIR"]) {
  mkdirSync(process.env[path], { recursive: true, mode: 0o700 });
}
const cfg = {
  bindings: [], channels: { feishu: { groups: { synthetic: {} } }, telegram: { accounts: { other: {} } } },
  plugins: { entries: { "respeaker-agent-bridge": { config: { agentId: "synthetic" } } } },
};
writeFileSync(process.env.OPENCLAW_CONFIG_PATH, JSON.stringify(cfg), { flag: "wx" });
const db = new DatabaseSync(state + "/synthetic.sqlite");
db.exec("CREATE TABLE lifecycle (scenario TEXT, action TEXT, target TEXT, busy INTEGER)");
const insert = db.prepare("INSERT INTO lifecycle VALUES (?, ?, ?, ?)");

const chunk = (file) => pathToFileURL(dist + "/" + file).href;
const file = "server-reload-handlers-DblQx0j4.js";
const original = readFileSync("lab/release-files/gateway-self-config-realpath/" + file, "utf8");
const fixed = readFileSync(dist + "/" + file, "utf8");
const hash = (source) => createHash("sha256").update(source).digest("hex");
assert.equal(hash(original), "e566fd2554eb041d632c89fd1aa98fc47147eb27493aeb17d18295a50ff37951");
assert.notEqual(hash(original), hash(fixed));
const arms = new Map([[chunk(file) + "?original", original], [chunk(file) + "?fixed", fixed]]);
registerHooks({
  load(url, context, next) {
    // 9.1 normally shares /tmp for DB ownership locks. Keep even those private.
    if (url === chunk("state-database-coordinator-DKD8Uulb.js")) {
      const result = next(url, context);
      const source = Buffer.from(result.source).toString();
      const local = source.replace(' : "/tmp";', " : process.env.TMPDIR;");
      assert.notEqual(local, source);
      return { ...result, source: local };
    }
    if (!arms.has(url)) return next(url, context);
    // Only substitute unrelated model/auth maintenance at the import boundary.
    // Both arms run the same unmodified reload functions in their actual ESM graph.
    let source = arms.get(url);
    for (const name of ["warmCurrentProviderAuthStateOffMainThread", "refreshContextWindowCache",
      "refreshModelRuntimeAfterHotReload", "markPreparedModelRuntimeSnapshotsStale"]) {
      assert(source.includes(" as " + name), name);
      source = source.replace(" as " + name, " as unused_" + name);
      source += "\nconst " + name + " = async () => {};\n";
    }
    return { format: "module", shortCircuit: true, source: source + "\nexport { createGatewayReloadHandlers, buildGatewayReloadPlan };\n" };
  },
});
const { S: getRegistry, k: setRegistry } = await import(chunk("runtime-MupoouIC.js"));
const { T: admit, a: active } = await import(chunk("gateway-work-admission-3tn4Qiws.js"));
const { t: retainCatalog } = await import(chunk("plugin-command-account-start-scope-Dr3w7h_I.js"));
const { createChannelManager } = await import(chunk("server-channels-BnwAug-6.js"));
const channels = ["feishu", "telegram", "extra"];
const noop = () => {};
const summary = [];
// Optional wall-clock reproduction. Run one arm with --hold=original or --hold=fixed
// and a timeout above 610s. The default plan releases each real token before the first poll.
const hold = process.argv[2]?.match(/^--hold=(original|fixed)$/)?.[1];
assert(process.argv.length === 2 || hold);

async function run(arm, scenario, residual) {
  const { createGatewayReloadHandlers, buildGatewayReloadPlan } = await import(chunk(file) + "?" + arm);
  const name = arm + "/" + scenario;
  const running = new Set();
  let replaced = false;
  const registry = () => ({
    ...getRegistry(),
    channels: channels.map((id) => ({
      pluginId: id, source: "synthetic", plugin: {
        id, meta: { id, label: id },
        reload: { configPrefixes: ["channels." + id], accountScopedRestart: id === "telegram" },
        config: {
          listAccountIds: () => id === "telegram"
            ? (replaced && scenario === "removed" ? ["other"] : ["default", "other"])
            : id === "feishu" ? ["default", "manual"] : ["default"],
          resolveAccount: (_, accountId) => ({ accountId, enabled: true }),
          isConfigured: () => true,
        },
        gateway: {
          async startAccount({ accountId, abortSignal }) {
            const key = id + "/" + accountId;
            assert(!running.has(key), "duplicate start: " + key);
            if (id === "telegram" && accountId === "default" && scenario !== "whole") retainCatalog(id);
            running.add(key);
            await new Promise((done) => abortSignal.addEventListener("abort", done, { once: true }));
            running.delete(key);
          },
        },
      },
    })),
  });
  setRegistry(registry());
  const manager = createChannelManager({ getRuntimeConfig: () => cfg, channelRuntimeEnvs: {}, channelLogs: {} });
  await manager.stopChannel("feishu", "manual");
  for (const id of channels) await manager.startChannel(id, undefined, { preserveManualStop: true });
  assert.deepEqual([...running].sort(), ["extra/default", "feishu/default", "telegram/default", "telegram/other"]);
  const catalog = manager.getPluginCommandCatalogAccounts();
  assert.deepEqual(catalog, scenario === "whole" ? new Map() : new Map([["telegram", new Set(["default"])]]));
  const paths = ["bindings", "channels.feishu.groups.synthetic", "plugins.entries.respeaker-agent-bridge.config.agentId"];
  if (scenario === "partial") paths.push("channels.telegram.accounts.other.enabled");
  const plan = buildGatewayReloadPlan(paths, { candidateConfig: cfg });
  assert(plan.reloadPlugins && !plan.restartGateway);
  assert.deepEqual([...plan.restartChannels], ["feishu"]);
  assert.deepEqual(plan.restartChannelAccounts, scenario === "partial" ? new Map([["telegram", new Set(["other"])]]) : new Map());
  const waits = [], stops = [], starts = [], timeouts = [];
  const log = { info: noop, error: assert.fail, warn: (line) => {
    if (line.includes("deferring until")) {
      assert.equal(active(), 1);
      waits.push(line.match(/reload \(([^)]+)\)/)[1]);
      const token = work;
      if (!hold) setTimeout(() => token.release(), 50);
    } else if (line.includes("channel reload timeout")) {
      assert(hold);
      timeouts.push(Number(line.match(/after (\d+)ms/)[1]));
    }
  } };
  const handlers = createGatewayReloadHandlers({
    getState: () => ({}), setState: noop, requestRecoveryRestart: assert.fail,
    logChannels: log, logReload: log, pruneInactiveChannelAccountState: manager.pruneInactiveChannelAccountState,
    async reloadPlugins({ beforeReplace, commitRuntime }) {
      await beforeReplace(new Set(), manager.getPluginCommandCatalogAccounts());
      assert.equal(active(), hold ? 1 : 0);
      assert.deepEqual(stops, scenario === "whole" ? ["feishu/*"] : ["telegram/default", "feishu/*"]);
      assert(!running.has("feishu/default") && running.has("telegram/other"));
      if (scenario === "cancel") return { cancelled: true };
      replaced = true;
      setRegistry(registry());
      await commitRuntime();
      if (!hold) work = admit("synthetic-during-plugin-replacement");
      assert.equal(active(), 1);
      const restartChannels = new Set();
      if (scenario === "added") restartChannels.add("extra");
      if (scenario === "upgrade") restartChannels.add("telegram");
      return { restartChannels, activeChannels: new Set(channels) };
    },
    async stopChannel(id, accountId, options) {
      assert.equal(options.manual, false);
      const target = id + "/" + (accountId ?? "*");
      stops.push(target);
      insert.run(name, "stop", target, active());
      return manager.stopChannel(id, accountId, options);
    },
    async startChannel(id, accountId, options) {
      assert.equal(options.preserveManualStop, true);
      const target = id + "/" + (accountId ?? "*");
      starts.push(target);
      insert.run(name, "start", target, active());
      return manager.startChannel(id, accountId, options);
    },
  });
  assert.equal(active(), 0);
  let work = admit("synthetic-before-reload");
  const started = Date.now();
  try {
    const reload = handlers.applyHotReload(plan, cfg);
    if (scenario === "cancel") await assert.rejects(reload, /cancel/i);
    else assert.equal(await reload, "applied");
    assert.equal(waits.length, residual || arm === "original" ? 2 : 1);
    if (residual) {
      assert.equal(waits[1], residual.split("/")[0]);
      assert.deepEqual(stops.slice(2), [residual]);
    } else assert.equal(stops.length, scenario === "whole" ? 1 : 2);
    assert.equal(timeouts.length, hold ? waits.length : 0);
    assert(timeouts.every((ms) => ms >= 300_000));
    assert.equal(active(), hold || (!residual && arm === "fixed" && replaced) ? 1 : 0);
    const expectedStarts = new Set(stops);
    if (residual === "telegram/*") expectedStarts.delete("telegram/default");
    assert.deepEqual([...starts].sort(), [...expectedStarts].sort());
    assert.equal(manager.isManuallyStopped("feishu", "manual"), true);
    const live = ["extra/default", "feishu/default", "telegram/other"];
    if (scenario !== "removed") live.push("telegram/default");
    assert.deepEqual([...running].sort(), live.sort());
    summary.push({ name, waits, timeouts, stops, starts, activeAfter: active(), ms: Date.now() - started });
  } finally {
    work?.release();
    for (const id of channels) await manager.stopChannel(id, undefined, { manual: false });
    assert.equal(running.size, 0);
    assert.equal(active(), 0);
  }
}

// The real drain poll timer is unref'ed because a running Gateway owns its event loop.
const keepAlive = setInterval(noop, 10_000);
try {
  if (hold) {
    await run(hold, "mixed");
  } else {
    await run("original", "mixed");
    for (const scenario of ["mixed", "whole", "cancel"]) await run("fixed", scenario);
    for (const [scenario, target] of [["partial", "telegram/other"], ["added", "extra/*"],
      ["upgrade", "telegram/*"], ["removed", "telegram/*"]]) await run("fixed", scenario, target);
  }
  const unexpectedStops = db.prepare("SELECT count(*) AS n FROM lifecycle WHERE action='stop' AND busy!=?");
  assert.equal(unexpectedStops.get(hold ? 1 : 0).n, 0);
  assert.deepEqual(blocked, []);
  console.log(JSON.stringify({ before: hash(original), after: hash(fixed), networkCalls: blocked.length, summary }));
} finally {
  clearInterval(keepAlive);
  db.close();
}
