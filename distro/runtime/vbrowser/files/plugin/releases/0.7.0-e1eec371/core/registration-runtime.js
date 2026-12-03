import { createHash } from "node:crypto";
import { BrokerClient } from "./broker-client.js";
import { SessionLeaseManager } from "./session-lease-manager.js";
import { SessionActorMemory } from "./session-actor-memory.js";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

// OpenClaw 9.1 can use full-registration tools with discovery-registration hooks.
// The native named runtime store survives those duplicate module registrations
// and, since the plugin is hot-swappable, implementation swaps too. It keeps
// state only (Sessions' leases, remembered actors) as plain Maps; each
// implementation builds its own broker client and manager around them, so a
// new rev runs its own code on the same leases. The configuration domain is in
// the key so separate Gateways/configurations never inherit each other's leases.
// Actor authorization remains per tool invocation.
export function getRegistrationRuntime({ config, logger, scope = {
  configPath: process.env.OPENCLAW_CONFIG_PATH ?? "",
  stateDir: process.env.OPENCLAW_STATE_DIR ?? "",
} }, createPluginRuntimeStore, createBroker = options => new BrokerClient(options)) {
  const signature = createHash("sha256")
    .update(JSON.stringify(canonical({ scope, config }))).digest("hex");
  const store = createPluginRuntimeStore({
    key: `v-browser-device:session-leases:v2:${signature}`,
    errorMessage: "V Browser session lease runtime is not initialized",
  });
  let state = store.tryGetRuntime();
  if (!state) {
    state = { key: signature, sessions: new Map(), actorEntries: new Map() };
    store.setRuntime(state);
  }
  if (state.manager) {
    // Handed in whole (tests): use it as it is.
    state.sessionActors ??= new SessionActorMemory({ ttlMs: config.sessionActorTtlMs ?? 30 * 60_000 });
    return state;
  }
  const broker = createBroker({
    baseUrl: config.brokerUrl ?? "http://127.0.0.1:23891",
    adminTokenFile: config.adminTokenFile,
  });
  return {
    key: signature,
    broker,
    manager: new SessionLeaseManager({
      broker,
      profilePrefix: config.profilePrefix ?? "vbrowser-",
      leaseTtlMs: config.leaseTtlMs ?? 300_000,
      autoAcquireSingleDevice: config.autoAcquireSingleDevice ?? false,
      logger,
      sessions: state.sessions,
    }),
    sessionActors: new SessionActorMemory({ ttlMs: config.sessionActorTtlMs ?? 30 * 60_000, entries: state.actorEntries }),
  };
}
