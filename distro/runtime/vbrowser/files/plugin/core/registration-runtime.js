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
// The native named runtime store survives those duplicate module registrations.
// Include the configuration domain so separate Gateways/configurations never
// inherit each other's leases. Actor authorization remains per tool invocation.
export function getRegistrationRuntime({ config, logger, scope = {
  configPath: process.env.OPENCLAW_CONFIG_PATH ?? "",
  stateDir: process.env.OPENCLAW_STATE_DIR ?? "",
} }, createPluginRuntimeStore, createBroker = options => new BrokerClient(options)) {
  const signature = createHash("sha256")
    .update(JSON.stringify(canonical({ scope, config }))).digest("hex");
  const store = createPluginRuntimeStore({
    key: `v-browser-device:session-leases:v1:${signature}`,
    errorMessage: "V Browser session lease runtime is not initialized",
  });
  let runtime = store.tryGetRuntime();
  if (!runtime) {
    const broker = createBroker({
      baseUrl: config.brokerUrl ?? "http://127.0.0.1:23891",
      adminTokenFile: config.adminTokenFile,
    });
    runtime = {
      key: signature,
      broker,
      manager: new SessionLeaseManager({
        broker,
        profilePrefix: config.profilePrefix ?? "vbrowser-",
        leaseTtlMs: config.leaseTtlMs ?? 300_000,
        autoAcquireSingleDevice: config.autoAcquireSingleDevice ?? false,
        logger,
      }),
      sessionActors: new SessionActorMemory({ ttlMs: config.sessionActorTtlMs ?? 30 * 60_000 }),
    };
    store.setRuntime(runtime);
  }
  return runtime;
}
