import fs from "node:fs";

import { createBrokerServer, createPersonLabelResolver } from "./server.js";

// The product's central pairing page (config/product.json). Set
// V_BROWSER_PAIR_PAGE_URL to another https page, or to empty to send bare codes.
const DEFAULT_PAIR_PAGE_URL = "https://vbrowser.tianyi.live/pair";

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function readSecret(name) {
  return fs.readFileSync(required(name), "utf8").trim();
}

function readOptionalFile(name) {
  const file = process.env[name];
  if (!file) {
    return null;
  }
  try {
    const value = fs.readFileSync(file, "utf8").trim();
    return value || null;
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

const slots = (process.env.V_BROWSER_PROFILE_SLOTS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

const broker = createBrokerServer({
  host: process.env.V_BROWSER_BROKER_HOST ?? "127.0.0.1",
  port: Number(process.env.V_BROWSER_BROKER_PORT ?? 23890),
  adminHost: process.env.V_BROWSER_BROKER_ADMIN_HOST ?? "127.0.0.1",
  adminPort: Number(process.env.V_BROWSER_BROKER_ADMIN_PORT ?? 23891),
  adminToken: readSecret("V_BROWSER_BROKER_ADMIN_TOKEN_FILE"),
  upstreamBaseUrl: required("V_BROWSER_UPSTREAM_BASE_URL"),
  upstreamRelayToken: readSecret("V_BROWSER_UPSTREAM_RELAY_TOKEN_FILE"),
  upstreamRelayAuthModuleDir: required("V_BROWSER_OPENCLAW_RELAY_MODULE_DIR"),
  publicBaseUrl:
    process.env.V_BROWSER_PUBLIC_WS_URL ?? readOptionalFile("V_BROWSER_PUBLIC_WS_URL_FILE"),
  publicPathPrefix: process.env.V_BROWSER_PUBLIC_PATH_PREFIX ?? "",
  extensionPackagePath: process.env.V_BROWSER_EXTENSION_PACKAGE_PATH ?? null,
  extensionVersion: process.env.V_BROWSER_EXTENSION_VERSION ?? "0.2.4",
  avatarPath: process.env.V_BROWSER_AVATAR_PATH ?? null,
  previewImagePath: process.env.V_BROWSER_PREVIEW_IMAGE_PATH ?? null,
  statePath: process.env.V_BROWSER_BROKER_STATE_PATH ?? "/srv/vlab-browser/state/broker.json",
  routeAttachTimeoutMs: Number(process.env.V_BROWSER_ROUTE_ATTACH_TIMEOUT_MS ?? 30_000),
  ...(process.env.V_BROWSER_DEVICE_RECONNECT_GRACE_MS
    ? { deviceReconnectGraceMs: Number(process.env.V_BROWSER_DEVICE_RECONNECT_GRACE_MS) }
    : {}),
  // Shown to the user before pairing ("Connect to <name> (<owner>)?").
  identity: {
    agentName: process.env.V_BROWSER_AGENT_NAME ?? null,
    orgLabel: process.env.V_BROWSER_ORG_LABEL ?? null,
    avatarUrl: process.env.V_BROWSER_AGENT_AVATAR_URL ?? null,
  },
  // One-click pairing links point here; an empty value keeps bare pairing codes.
  pairPageUrl: process.env.V_BROWSER_PAIR_PAGE_URL ?? DEFAULT_PAIR_PAGE_URL,
  // Optional directory lookup for "paired for <name>" when the channel gave no
  // name: a local read-only command or URL. Failures fall back silently.
  resolvePersonLabel: createPersonLabelResolver({
    command: process.env.V_BROWSER_PERSON_LABEL_COMMAND ?? null,
    url: process.env.V_BROWSER_PERSON_LABEL_URL ?? null,
    timeoutMs: Number(process.env.V_BROWSER_PERSON_LABEL_TIMEOUT_MS ?? 3_000),
  }),
  // Fair sharing of the profile slots between the people on this deployment.
  ...(process.env.V_BROWSER_MAX_DEVICES_PER_OWNER
    ? { maxDevicesPerOwner: Number(process.env.V_BROWSER_MAX_DEVICES_PER_OWNER) }
    : {}),
  ...(process.env.V_BROWSER_MAX_LEASES_PER_ACTOR
    ? { maxLeasesPerActor: Number(process.env.V_BROWSER_MAX_LEASES_PER_ACTOR) }
    : {}),
  ...(slots.length > 0 ? { slots } : {}),
});

const address = await broker.listen();
console.log(`V Browser Broker public=${address.httpUrl} admin=${address.adminHttpUrl}`);

let closing = false;
async function close(signal) {
  if (closing) {
    return;
  }
  closing = true;
  console.log(`V Browser Broker received ${signal}; closing`);
  await broker.close();
  process.exit(0);
}

process.on("SIGTERM", () => void close("SIGTERM"));
process.on("SIGINT", () => void close("SIGINT"));
