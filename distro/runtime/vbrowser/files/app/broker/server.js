import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import WebSocket, { WebSocketServer } from "ws";

import { DeviceCredentialRegistry } from "./core/device-credentials.js";
import { createDeviceDiagnosticsLog } from "./core/device-diagnostics.js";
import { DeviceRegistry, RegistryError } from "./core/device-registry.js";
import { PairingRegistry } from "./core/pairing-registry.js";
import { JsonStateStore } from "./core/state-store.js";
import {
  BROKER_PROTOCOL,
  PROTOCOL_CLOSE_CODE,
  negotiateWithExtension,
  readyProtocol,
} from "./core/device-protocol.js";
import {
  createOpenClawRelayAuthSession,
  loadOpenClawRelayAuthModule,
} from "./openclaw-relay-auth.js";
import { renderVBrowserLanding } from "./public/landing.js";
import { V_BROWSER_PRIVACY_HTML } from "./public/privacy.js";
import { V_BROWSER_CDP_FIXTURE_HTML } from "./public/cdp-fixture.js";

const RELAY_PROTOCOL = "openclaw-extension-relay";
const TOKEN_PREFIX = "openclaw-extension-token.";
const MAX_WS_PAYLOAD = 64 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 10_000;
const UPSTREAM_CONNECT_TIMEOUT_MS = 5_000;
const ROUTE_RECONNECT_COOLDOWN_MS = 500;
const DEFAULT_ROUTE_ATTACH_TIMEOUT_MS = 30_000;
// Chrome MV3 requires activity within its 30-second idle window.
const DEFAULT_EXTENSION_HEARTBEAT_INTERVAL_MS = 20_000;
// A device link that drops while V is using it (a proxy on the user's Mac
// reloading every 30 minutes, a Wi-Fi blip) keeps its leases and routes this
// long for the same device to reconnect. Relay commands wait in an outbox.
const DEFAULT_DEVICE_RECONNECT_GRACE_MS = 20_000;
const MAX_RECONNECT_OUTBOX_FRAMES = 2_000;
const MAX_RECONNECT_OUTBOX_BYTES = 16 * 1024 * 1024;

// The Broker's release version, reported to extensions in `ready` and on the
// admin health endpoint. Deployments ship the app's package.json next to broker/.
function readBrokerVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}

export const BROKER_VERSION = readBrokerVersion();

// Who the extension is about to connect to, as this Broker's operator states
// it: the Agent's display name, an avatar, and the owner or company. It is
// self-reported (anyone running a Broker can claim any name); the trust comes
// from the channel that delivered the pairing link. See the architecture
// contract, "Pairing identity".
function cleanLabel(value, maxLength) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

export function normalizeServerIdentity({ agentName, orgLabel, avatarUrl } = {}) {
  const name = cleanLabel(agentName, 40);
  let avatar = null;
  if (typeof avatarUrl === "string" && avatarUrl.trim()) {
    const raw = avatarUrl.trim();
    // Absolute https, or a path on this Broker's own origin.
    if (/^https:\/\//i.test(raw) || (raw.startsWith("/") && !raw.startsWith("//"))) {
      avatar = raw.slice(0, 500);
    }
  }
  return name ? { name, orgLabel: cleanLabel(orgLabel, 60), avatarUrl: avatar } : null;
}

/** A person's display name as the channel reported it, for "paired for <name>". */
export function cleanPersonLabel(value) {
  return cleanLabel(value, 40);
}

const PERSON_ID = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,159}$/;

/**
 * Optional, operator-configured directory lookup: owner ID (e.g.
 * `feishu:ou_…`) -> display name, for "paired for <name>" when the channel did
 * not hand the plugin a name. Either a local read-only command (argv[1] is the
 * owner ID; first stdout line is the name; no shell) or an http(s) URL (GET
 * `?user=<owner id>`; JSON `{name}` or plain text). Bounded by `timeoutMs`,
 * cached, and every failure resolves to null: it never blocks or fails pairing.
 */
export function createPersonLabelResolver({ command = null, url = null, timeoutMs = 3_000, cacheMs = 10 * 60_000, now = Date.now } = {}) {
  const commandPath = typeof command === "string" && command.trim() ? command.trim() : null;
  let lookupUrl = null;
  if (typeof url === "string" && url.trim()) {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new TypeError("person label URL must be http(s)");
    }
    lookupUrl = parsed;
  }
  if (commandPath && !commandPath.startsWith("/")) {
    throw new TypeError("person label command must be an absolute path");
  }
  if (!commandPath && !lookupUrl) {
    return null;
  }
  const cache = new Map();
  const viaCommand = (ownerUserId) =>
    new Promise((resolve) => {
      execFile(
        commandPath,
        [ownerUserId],
        { timeout: timeoutMs, maxBuffer: 16 * 1024, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/" } },
        (error, stdout) => resolve(error ? null : String(stdout).split(/\r?\n/, 1)[0]),
      );
    });
  const viaUrl = async (ownerUserId) => {
    const request = new URL(lookupUrl);
    request.searchParams.set("user", ownerUserId);
    const response = await fetch(request, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    if (!response.ok) return null;
    const text = (await response.text()).slice(0, 16 * 1024);
    try {
      const body = JSON.parse(text);
      return typeof body === "string" ? body : typeof body?.name === "string" ? body.name : null;
    } catch {
      return text.split(/\r?\n/, 1)[0];
    }
  };
  return async (ownerUserId) => {
    if (typeof ownerUserId !== "string" || !PERSON_ID.test(ownerUserId)) return null;
    const cached = cache.get(ownerUserId);
    if (cached && cached.expiresAt > now()) return cached.label;
    let label = null;
    try {
      label = cleanPersonLabel(commandPath ? await viaCommand(ownerUserId) : await viaUrl(ownerUserId));
    } catch {
      label = null;
    }
    if (label) cache.set(ownerUserId, { label, expiresAt: now() + cacheMs });
    return label;
  };
}

/** The one-click link: a fixed static page that hands the code to the extension. */
export function buildPairingLink(pairPageUrl, pairingString) {
  if (typeof pairPageUrl !== "string" || !/^https:\/\//i.test(pairPageUrl.trim())) {
    return null;
  }
  const page = new URL(pairPageUrl.trim());
  // The code rides in the fragment only: browsers never send it to the page's host.
  page.hash = `pair=${encodeURIComponent(pairingString)}`;
  return page.href;
}

function parseToken(request) {
  const protocols = String(request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((value) => value.trim());
  return protocols.find((value) => value.startsWith(TOKEN_PREFIX))?.slice(TOKEN_PREFIX.length) ?? "";
}

function json(response, statusCode, value) {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function html(response, statusCode, body) {
  response.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "public, max-age=300",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function fixtureHtml(response, body) {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "content-security-policy": "default-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; worker-src blob:; frame-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function fixtureDownload(response) {
  const body = Buffer.from("V Browser fixture\n", "utf8");
  response.writeHead(200, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": body.length,
    "content-disposition": 'attachment; filename="v-browser-fixture.txt"',
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function zip(response, body, filename, sha256) {
  response.writeHead(200, {
    "content-type": "application/zip",
    "content-length": body.length,
    "content-disposition": `attachment; filename="${filename}"`,
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "x-v-browser-sha256": sha256,
  });
  response.end(body);
}

function jpeg(response, body) {
  response.writeHead(200, {
    "content-type": "image/jpeg",
    "content-length": body.length,
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function png(response, body) {
  response.writeHead(200, {
    "content-type": "image/png",
    "content-length": body.length,
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) {
      throw new RegistryError("request_too_large", "request body exceeds 64 KiB");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RegistryError("invalid_json", "request body must be valid JSON");
  }
}

function statusForError(error) {
  switch (error?.code) {
    case "access_denied":
      return 403;
    case "device_busy":
    case "tab_busy":
    case "stale_fencing_token":
      return 409;
    case "device_offline":
    case "lease_not_found":
      return 410;
    case "capacity_exhausted":
    case "route_unavailable":
      return 503;
    case "owner_device_limit":
    case "actor_lease_limit":
      return 429;
    case "request_too_large":
      return 413;
    case "invalid_json":
    case "invalid_device":
    case "invalid_grant":
    case "invalid_lease":
      return 400;
    default:
      return 500;
  }
}

function addProfile(urlString, profile) {
  const url = new URL(urlString);
  url.searchParams.set("profile", profile);
  return url.toString();
}

function isBlankTargetUrl(value) {
  return value === "" || value === "about:blank";
}

function buildNewTabBootstrapUrl(publicBaseUrl, boundAddress, pathPrefix) {
  const base = publicBaseUrl ?? boundAddress?.wsUrl;
  if (!base) {
    throw new Error("public Broker URL is unavailable for Browser new-tab bootstrap");
  }
  const url = new URL(base);
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  url.pathname = `${pathPrefix}/new-tab` || "/new-tab";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function publicTab(tab) {
  return {
    tabId: tab.tabId,
    title: typeof tab.title === "string" ? tab.title : "",
    url: typeof tab.url === "string" ? tab.url : "",
    active: tab.active === true,
  };
}

function resolveRouteTabId(link, requestedTabId) {
  const tabs = Array.isArray(link?.latestHello?.tabs) ? link.latestHello.tabs : [];
  // Without an explicit tab, prefer one no other Session is driving.
  const busy = new Set([...(link?.routes?.values() ?? [])].flatMap((route) => [...route.tabIds]));
  const free = tabs.filter((tab) => !busy.has(tab.tabId));
  const selected = Number.isInteger(requestedTabId)
    ? tabs.find((tab) => tab.tabId === requestedTabId)
    : free.find((tab) => tab.active === true) ?? free[0] ?? tabs.find((tab) => tab.active === true) ?? tabs[0];
  if (!selected) {
    throw new RegistryError(
      "invalid_lease",
      Number.isInteger(requestedTabId)
        ? "requested browser tab is not currently authorized"
        : "device has no currently authorized browser tab",
    );
  }
  return selected.tabId;
}

function filterRouteMessage(message, tabIds) {
  if (message?.type === "hello" && Array.isArray(message.tabs)) {
    return {
      type: "hello",
      userAgent: typeof message.userAgent === "string" && message.userAgent
        ? message.userAgent
        : "V Browser Broker",
      browserVersion: typeof message.browserVersion === "string" && message.browserVersion
        ? message.browserVersion
        : "Chrome/unknown",
      extensionVersion: typeof message.extensionVersion === "string" && message.extensionVersion
        ? message.extensionVersion
        : "unknown",
      tabs: message.tabs.filter((tab) => tabIds?.has(tab.tabId)).map(publicTab),
    };
  }
  if (message?.type === "tabs" && Array.isArray(message.tabs)) {
    return {
      type: "tabs",
      tabs: message.tabs.filter((tab) => tabIds?.has(tab.tabId)).map(publicTab),
    };
  }
  return message;
}

const SESSION_GROUP_COLORS = ["blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey"];

/** The tab group a Session's own new tabs go into: named by the agent's task when given, colour stable per Session. */
export function sessionTabGroup(taskId, groupTitle) {
  const digest = crypto.createHash("sha256").update(String(taskId ?? "")).digest();
  return {
    title: `V · ${groupTitle || digest.toString("hex").slice(0, 4)}`,
    color: SESSION_GROUP_COLORS[digest[4] % SESSION_GROUP_COLORS.length],
  };
}

function transportCommandKey(deviceId, seq) {
  return `${deviceId}:${seq}`;
}

function normalizePublicPathPrefix(value) {
  if (!value || value === "/") {
    return "";
  }
  const prefixed = String(value).startsWith("/") ? String(value) : `/${value}`;
  return prefixed.replace(/\/+$/, "");
}

function configureHttpServer(server) {
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function closeServer(server) {
  if (!server.listening) {
    return Promise.resolve();
  }
  return new Promise((resolve) => server.close(() => resolve()));
}

export function createBrokerServer({
  host = "127.0.0.1",
  port = 23890,
  adminHost = "127.0.0.1",
  adminPort = 23891,
  adminToken,
  slots = Array.from({ length: 16 }, (_, index) => `vbrowser-${String(index + 1).padStart(2, "0")}`),
  upstreamBaseUrl,
  upstreamRelayToken,
  upstreamRelayAuthModuleDir = null,
  publicBaseUrl = null,
  publicPathPrefix = "",
  extensionPackagePath = null,
  extensionVersion = "0.2.4",
  avatarPath = null,
  previewImagePath = null,
  statePath = null,
  routeAttachTimeoutMs = DEFAULT_ROUTE_ATTACH_TIMEOUT_MS,
  extensionHeartbeatIntervalMs = DEFAULT_EXTENSION_HEARTBEAT_INTERVAL_MS,
  deviceReconnectGraceMs = DEFAULT_DEVICE_RECONNECT_GRACE_MS,
  // Overridable only so tests can stand in for a future Broker.
  deviceProtocol = BROKER_PROTOCOL,
  identity = null,
  pairPageUrl = null,
  maxDevicesPerOwner = undefined,
  maxLeasesPerActor = undefined,
  // Optional async owner ID -> display name (createPersonLabelResolver).
  resolvePersonLabel = null,
  onTransportDiagnostic = null,
  logger = console,
} = {}) {
  if (!adminToken || !upstreamBaseUrl || !upstreamRelayToken) {
    throw new TypeError("adminToken, upstreamBaseUrl, and upstreamRelayToken are required");
  }
  if (!Number.isFinite(routeAttachTimeoutMs) || routeAttachTimeoutMs <= 0) {
    throw new TypeError("routeAttachTimeoutMs must be a positive finite number");
  }
  const diagnose = (sample) => {
    // Opt-in, metadata-only instrumentation for private reproduction. Never
    // expose payloads, URLs, credentials, or allow diagnostics to break routing.
    try { onTransportDiagnostic?.(sample); } catch {}
    // While the device diagnostics flag is on, slow commands and send backlog are logged.
    try { deviceDiagnosticsLog.recordTransport(sample); } catch {}
  };

  const pairingRegistry = new PairingRegistry();
  const credentialRegistry = new DeviceCredentialRegistry();
  const deviceRegistry = new DeviceRegistry({
    slots,
    ...(maxDevicesPerOwner !== undefined ? { maxDevicesPerOwner } : {}),
    ...(maxLeasesPerActor !== undefined ? { maxLeasesPerActor } : {}),
  });
  const stateStore = statePath ? new JsonStateStore(statePath) : null;
  const deviceDiagnosticsLog = createDeviceDiagnosticsLog({ stateDir: statePath ? path.dirname(statePath) : null });
  const extensionWss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD,
    // Native Playwright injects hundreds of KB before its first snapshot. On
    // a slow device link that single frame also stalls later CDP commands.
    // Bound compression work and discard per-connection dictionaries.
    perMessageDeflate: {
      clientNoContextTakeover: true,
      serverNoContextTakeover: true,
      concurrencyLimit: 4,
      threshold: 1024,
      zlibDeflateOptions: { level: 3, memLevel: 7 },
    },
  });
  const deviceLinks = new Map();
  const allSockets = new Set();
  const transportCounters = {
    upstreamFrames: 0,
    upstreamAttachFrames: 0,
    brokerAttachFrames: 0,
    bootstrapTabRewrites: 0,
    extensionFrames: 0,
    extensionResultFrames: 0,
    extensionErrorFrames: 0,
    discardedResponseFrames: 0,
  };
  const pendingTransportCommands = new Map();
  const extensionErrorMessages = new Map();
  let brokerCommandSequence = -1;
  let extensionCommandSequence = 1;
  const audit = [];
  const pathPrefix = normalizePublicPathPrefix(publicPathPrefix);
  const extensionPackage = extensionPackagePath ? fs.readFileSync(extensionPackagePath) : null;
  const avatar = avatarPath ? fs.readFileSync(avatarPath) : null;
  const previewImage = previewImagePath ? fs.readFileSync(previewImagePath) : null;
  const extensionSha256 = extensionPackage ? crypto.createHash("sha256").update(extensionPackage).digest("hex") : null;
  const extensionFilename = `v-browser-extension-${extensionVersion}.zip`;
  const publicHealthPaths = new Set(["/health", `${pathPrefix}/health`]);
  const privacyPaths = new Set(["/privacy", `${pathPrefix}/privacy`]);
  const fixturePaths = new Set(["/cdp-fixture", `${pathPrefix}/cdp-fixture`]);
  const fixtureDownloadPaths = new Set(["/cdp-fixture-download", `${pathPrefix}/cdp-fixture-download`]);
  const newTabPaths = new Set(["/new-tab", `${pathPrefix}/new-tab`]);
  const landingPaths = new Set(["/", pathPrefix || "/", `${pathPrefix}/`]);
  const downloadPaths = new Set(["/download", `${pathPrefix}/download`]);
  const avatarPaths = new Set(["/assets/v-avatar.jpg", `${pathPrefix}/assets/v-avatar.jpg`]);
  const previewImagePaths = new Set(["/assets/v-browser-hero-v2.png", `${pathPrefix}/assets/v-browser-hero-v2.png`]);
  const extensionPaths = new Set(["/v1/extension", `${pathPrefix}/v1/extension`]);
  const identityPaths = new Set(["/v1/identity", `${pathPrefix}/v1/identity`]);
  const serverIdentity = normalizeServerIdentity(identity ?? {});

  let boundAddress = null;
  let persistChain = Promise.resolve();

  const recordAudit = (type, fields = {}) => {
    audit.push({ auditId: `audit_${crypto.randomUUID()}`, type, at: Date.now(), ...fields });
    if (audit.length > 1_000) {
      audit.splice(0, audit.length - 1_000);
    }
  };

  const persist = () => {
    if (!stateStore) {
      return Promise.resolve();
    }
    persistChain = persistChain.then(() =>
      stateStore.save({
        version: 1,
        pairings: pairingRegistry.exportRecords(),
        credentials: credentialRegistry.exportRecords(),
        registry: deviceRegistry.exportState(),
        audit,
      }),
    );
    return persistChain;
  };

  // One device link carries several control routes at once: one per lease,
  // each bound to its own tab(s), its own browser profile slot and its own
  // upstream relay connection. Extension frames are routed back by command
  // ownership (responses) or by tab (events); tab lists are filtered per route.
  const routeOwningTab = (link, tabId) =>
    [...link.routes.values()].find((route) => route.tabIds.has(tabId)) ?? null;

  const settleRouteReadiness = (link, route, readiness, error = null) => {
    if (!readiness || readiness.settled || route.readiness !== readiness) {
      return false;
    }
    readiness.settled = true;
    if (readiness.timer) {
      clearTimeout(readiness.timer);
      readiness.timer = null;
    }
    route.readiness = null;
    if (readiness.commandKey) {
      pendingTransportCommands.delete(readiness.commandKey);
      route.pendingKeys.delete(readiness.commandKey);
    }
    if (error) {
      readiness.reject(error);
    } else {
      readiness.resolve();
    }
    return true;
  };

  const deactivateRoute = (deviceId, leaseId, reason) => {
    const link = deviceLinks.get(deviceId);
    const route = link?.routes.get(leaseId);
    if (!route) {
      return;
    }
    if (route.expiryTimer) {
      clearTimeout(route.expiryTimer);
      route.expiryTimer = null;
    }
    if (route.readiness) {
      settleRouteReadiness(
        link,
        route,
        route.readiness,
        new RegistryError(
          "route_unavailable",
          `browser tab attach was interrupted: ${reason}`,
        ),
      );
    }
    for (const key of route.pendingKeys) {
      pendingTransportCommands.delete(key);
    }
    route.pendingKeys.clear();
    link.routes.delete(leaseId);
    const readyAt = Date.now() + ROUTE_RECONNECT_COOLDOWN_MS;
    for (const tabId of route.tabIds) {
      link.tabReadyAt.set(tabId, readyAt);
    }
    const upstream = route.upstream;
    if (upstream?.readyState === WebSocket.OPEN || upstream?.readyState === WebSocket.CONNECTING) {
      upstream.terminate();
    }
    if (route.tabIds.size && link.extension.readyState === WebSocket.OPEN) {
      // A cooldown cannot prove Chrome has finished detaching. Keep these tabs
      // closed to the next lease until every one has acknowledged its detach.
      const cleanup = { pending: new Set(), tabIds: new Set(route.tabIds), settled: false, timer: null };
      cleanup.promise = new Promise((resolve, reject) => {
        cleanup.finish = (error) => {
          if (cleanup.settled) return;
          cleanup.settled = true;
          clearTimeout(cleanup.timer);
          cleanup.error = error ?? null;
          if (error) {
            reject(error);
          } else {
            link.cleanups.delete(cleanup);
            resolve();
          }
        };
      });
      void cleanup.promise.catch(() => {});
      link.cleanups.add(cleanup);
      cleanup.timer = setTimeout(() => cleanup.finish(new RegistryError(
        "route_unavailable", "previous browser tab detach was not acknowledged; reconnect the device before retrying",
      )), routeAttachTimeoutMs);
      cleanup.timer.unref?.();
      for (const tabId of route.tabIds) {
        const seq = brokerCommandSequence--;
        cleanup.pending.add(seq);
        link.extension.send(JSON.stringify({ type: "detach", seq, tabId }));
      }
    }
  };

  const deactivateRoutes = (deviceId, reason, predicate = () => true) => {
    const link = deviceLinks.get(deviceId);
    for (const [leaseId, route] of [...(link?.routes ?? [])]) {
      if (predicate(route)) {
        deactivateRoute(deviceId, leaseId, reason);
      }
    }
  };

  const finishCleanups = (link, error) => {
    for (const cleanup of [...(link?.cleanups ?? [])]) {
      cleanup.finish(error);
    }
  };

  // The device link itself is gone: end its routes and leases.
  const disconnectLink = (deviceId, link) => {
    if (link.graceTimer) {
      clearTimeout(link.graceTimer);
      link.graceTimer = null;
    }
    link.awaitingReconnect = false;
    link.outbox = [];
    deactivateRoutes(deviceId, "device disconnected");
    finishCleanups(link, new RegistryError("route_unavailable", "device disconnected during cleanup"));
    if (deviceLinks.get(deviceId) === link) deviceLinks.delete(deviceId);
    deviceRegistry.disconnectDevice({ deviceId, connectionId: link.connectionId });
    recordAudit("device_disconnected", { deviceId });
    void persist().catch((error) => {
      logger.error?.("V Browser Broker state persistence failed", { message: error.message });
    });
  };

  // Commands the dropped socket never answered fail now instead of at the relay's
  // deadline. They are not resent: a click or a form submit must not run twice.
  const failUnansweredCommands = (deviceId, link, message) => {
    const prefix = `${deviceId}:`;
    for (const [key, command] of [...pendingTransportCommands]) {
      if (!key.startsWith(prefix) || command.sentOnReconnect) continue;
      const route = link.routes.get(command.leaseId);
      if (route?.readiness && route.readiness.commandKey === key) {
        settleRouteReadiness(link, route, route.readiness, new RegistryError("route_unavailable", `browser tab attach was interrupted: ${message}`));
        continue;
      }
      pendingTransportCommands.delete(key);
      route?.pendingKeys.delete(key);
      if (command.upstream?.readyState === WebSocket.OPEN && typeof command.originalSeq === "number") {
        command.upstream.send(JSON.stringify({ type: "error", seq: command.originalSeq, message }));
      }
    }
  };

  const queueForReconnect = (link, deviceId, data, isBinary) => {
    const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.length ?? 0;
    if (link.outbox.length >= MAX_RECONNECT_OUTBOX_FRAMES || link.outboxBytes + bytes > MAX_RECONNECT_OUTBOX_BYTES) {
      return false;
    }
    link.outbox.push({ data, isBinary });
    link.outboxBytes += bytes;
    // Answered on the new socket; never failed as "unanswered" by the drop that queued it.
    try {
      const seq = JSON.parse(String(data))?.seq;
      const command = typeof seq === "number" ? pendingTransportCommands.get(transportCommandKey(deviceId, seq)) : null;
      if (command) command.sentOnReconnect = true;
    } catch {
      // Binary frames carry no command.
    }
    return true;
  };

  const dropReconnectingLink = (deviceId, link, reason) => {
    if (!link.awaitingReconnect || deviceLinks.get(deviceId) !== link) return;
    logger.warn?.("V Browser device did not resume its routes", { deviceId, reason });
    disconnectLink(deviceId, link);
  };

  // The socket closed while V holds leases on this device: keep them briefly.
  const beginReconnectGrace = (deviceId, link) => {
    failUnansweredCommands(deviceId, link, "device connection dropped before the command was answered");
    finishCleanups(link, new RegistryError("route_unavailable", "device disconnected during cleanup"));
    link.awaitingReconnect = true;
    link.outbox = [];
    link.outboxBytes = 0;
    link.lostAt = Date.now();
    link.graceTimer = setTimeout(() => dropReconnectingLink(deviceId, link, "reconnect grace expired"), deviceReconnectGraceMs);
    link.graceTimer.unref?.();
    recordAudit("device_link_lost", { deviceId, activeRoutes: link.routes.size });
  };

  // The same device is back: its routes continue on the new socket.
  const resumeLink = (deviceId, link, { extension, connectionId, hello, protocol }) => {
    const previous = link.extension;
    if (link.graceTimer) {
      clearTimeout(link.graceTimer);
      link.graceTimer = null;
    }
    if (previous !== extension && previous.readyState !== WebSocket.CLOSED) {
      failUnansweredCommands(deviceId, link, "device connection was replaced before the command was answered");
      finishCleanups(link, new RegistryError("route_unavailable", "device connection was replaced during cleanup"));
    }
    const outbox = link.outbox ?? [];
    const gapMs = link.lostAt ? Date.now() - link.lostAt : 0;
    Object.assign(link, {
      extension, connectionId, latestHello: hello, lastExtensionFrameAt: Date.now(), protocol,
      awaitingReconnect: false, outbox: [], outboxBytes: 0, lostAt: null,
    });
    for (const command of pendingTransportCommands.values()) {
      if (command.sentOnReconnect) delete command.sentOnReconnect;
    }
    for (const frame of outbox) extension.send(frame.data, { binary: frame.isBinary });
    // Tell each relay which of its tabs the device still lists.
    for (const route of link.routes.values()) {
      if (route.upstream?.readyState === WebSocket.OPEN && Array.isArray(hello.tabs)) {
        route.upstream.send(JSON.stringify(filterRouteMessage({ type: "tabs", tabs: hello.tabs }, route.tabIds)));
      }
    }
    if (previous !== extension && previous.readyState === WebSocket.OPEN) {
      previous.close(4001, "device reconnected");
    }
    recordAudit("device_link_resumed", { deviceId, activeRoutes: link.routes.size, gapMs, replayedFrames: outbox.length });
  };

  const scheduleRouteExpiry = (lease) => {
    const route = deviceLinks.get(lease.deviceId)?.routes.get(lease.leaseId);
    if (!route) {
      return;
    }
    if (route.expiryTimer) {
      clearTimeout(route.expiryTimer);
    }
    route.expiryTimer = setTimeout(
      () => expireRoute(lease.deviceId, lease.leaseId, "lease expired"),
      Math.max(1, lease.expiresAt - Date.now()),
    );
    route.expiryTimer.unref?.();
  };

  const expireRoute = (deviceId, leaseId, reason) => {
    if (!deviceLinks.get(deviceId)?.routes.has(leaseId)) {
      return;
    }
    const lease = deviceRegistry.invalidateLease(leaseId);
    deactivateRoute(deviceId, leaseId, reason);
    if (lease) {
      recordAudit("lease_route_closed", {
        actorUserId: lease.actorUserId,
        deviceId,
        leaseId,
        reason,
      });
      void persist().catch((error) => {
        logger.error?.("V Browser Broker state persistence failed", { message: error.message });
      });
    }
  };

  const activateRoute = async (lease) => {
    const link = deviceLinks.get(lease.deviceId);
    if (!link || link.extension.readyState !== WebSocket.OPEN) {
      throw new RegistryError("device_offline", "device disconnected before control route activation");
    }
    if (routeOwningTab(link, lease.tabId)) {
      throw new RegistryError("tab_busy", "this browser tab is already controlled by another Session");
    }
    for (const cleanup of [...link.cleanups]) {
      if (cleanup.tabIds.has(lease.tabId)) await cleanup.promise;
    }
    const reconnectDelayMs = Math.max(0, (link.tabReadyAt.get(lease.tabId) ?? 0) - Date.now());
    if (reconnectDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, reconnectDelayMs));
    }
    if (
      deviceLinks.get(lease.deviceId) !== link ||
      link.extension.readyState !== WebSocket.OPEN ||
      routeOwningTab(link, lease.tabId)
    ) {
      throw new RegistryError("tab_busy", "browser tab control changed during reconnect cleanup");
    }

    const upstreamUrl = addProfile(upstreamBaseUrl, lease.profile);
    const officialAuthModule = upstreamRelayAuthModuleDir
      ? await loadOpenClawRelayAuthModule(upstreamRelayAuthModuleDir)
      : null;
    const officialAuth = officialAuthModule
      ? await createOpenClawRelayAuthSession({
          relayUrl: upstreamUrl,
          token: upstreamRelayToken,
          authModule: officialAuthModule,
        })
      : null;
    const upstream = new WebSocket(
      upstreamUrl,
      officialAuth
        ? [officialAuth.protocol]
        : [RELAY_PROTOCOL, `${TOKEN_PREFIX}${upstreamRelayToken}`],
      { origin: "chrome-extension://v-browser-broker", maxPayload: MAX_WS_PAYLOAD },
    );
    allSockets.add(upstream);
    let readinessResolve;
    let readinessReject;
    const routeReadiness = {
      leaseId: lease.leaseId,
      tabId: lease.tabId,
      attachSeq: brokerCommandSequence--,
      commandKey: null,
      settled: false,
      timer: null,
      promise: new Promise((resolve, reject) => {
        readinessResolve = resolve;
        readinessReject = reject;
      }),
      resolve: () => readinessResolve(),
      reject: (error) => readinessReject(error),
    };
    // Route teardown can race the upstream `open` handshake. Keep the promise
    // rejection observed until activateRoute reaches its explicit await.
    void routeReadiness.promise.catch(() => {});
    const route = {
      leaseId: lease.leaseId,
      upstream,
      tabIds: new Set([lease.tabId]),
      readiness: routeReadiness,
      pendingKeys: new Set(),
      expiryTimer: null,
    };
    link.routes.set(lease.leaseId, route);
    const routeIsCurrent = () => link.routes.get(lease.leaseId) === route;

    // The Gateway can emit its first attach/CDP frame as soon as the WebSocket
    // handshake completes. Arm transport listeners before awaiting `open`, or
    // a fast local Gateway can beat the Broker and leave the route with zero
    // visible tabs even though the extension is connected.
    let markUpstreamReady = () => {};
    let rejectUpstreamReady = () => {};
    const forwardUpstreamFrame = (data, isBinary) => {
      if (routeIsCurrent() && (link.extension.readyState === WebSocket.OPEN || link.awaitingReconnect)) {
        transportCounters.upstreamFrames += 1;
        let forwardedData = data;
        if (!isBinary) {
          try {
            let message = JSON.parse(String(data));
            if (message?.type === "attach") {
              transportCounters.upstreamAttachFrames += 1;
            }
            if (message?.type === "detach" || message?.type === "closeTab") {
              logger.warn?.("V Browser relay asked to release a tab", { deviceId: lease.deviceId, type: message.type, tabId: message.tabId });
            }
            if (Number.isInteger(message?.tabId) && !route.tabIds.has(message.tabId)) {
              // Sessions sharing one Chrome never reach each other's tabs.
              if (typeof message.seq === "number" && upstream.readyState === WebSocket.OPEN) {
                upstream.send(JSON.stringify({
                  type: "error",
                  seq: message.seq,
                  message: `tab ${message.tabId} is not controlled by this Session`,
                }));
              }
              return;
            }
            if (message?.type === "createTab" && isBlankTargetUrl(message.url)) {
              message = {
                ...message,
                url: buildNewTabBootstrapUrl(publicBaseUrl, boundAddress, pathPrefix),
              };
              forwardedData = JSON.stringify(message);
              transportCounters.bootstrapTabRewrites += 1;
            }
            if (message?.type === "createTab") {
              const current = deviceRegistry.getLease(lease.leaseId) ?? lease;
              message = { ...message, group: sessionTabGroup(lease.taskId, current.groupTitle) };
              forwardedData = JSON.stringify(message);
            }
            if (typeof message?.seq === "number") {
              // Gateway bridges have independent counters, and an old command
              // may complete after release. Never reuse their IDs on a device
              // socket: only the originating lease may receive the response.
              const originalSeq = message.seq;
              const seq = extensionCommandSequence++;
              const key = transportCommandKey(lease.deviceId, seq);
              const command = {
                originalSeq,
                startedAt: performance.now(),
                requestBytes: data.length,
                upstream,
                leaseId: lease.leaseId,
                kind: message.type === "cdp" && typeof message.method === "string"
                  ? `cdp:${message.method}`
                  : String(message.type ?? "unknown"),
                type: String(message.type ?? "unknown"),
                ...(Number.isInteger(message.tabId) ? { tabId: message.tabId } : {}),
              };
              pendingTransportCommands.set(key, command);
              route.pendingKeys.add(key);
              message = { ...message, seq };
              forwardedData = JSON.stringify(message);
              diagnose({ stage: "command-send", deviceId: lease.deviceId, seq, kind: command.kind,
                requestBytes: command.requestBytes, bufferedBytes: link.extension.bufferedAmount,
                compression: link.extension.extensions.includes("permessage-deflate") });
            }
          } catch {
            // The extension relay validates malformed frames.
          }
        }
        if (link.extension.readyState === WebSocket.OPEN) {
          link.extension.send(forwardedData, { binary: isBinary });
        } else if (!queueForReconnect(link, lease.deviceId, forwardedData, isBinary)) {
          dropReconnectingLink(lease.deviceId, link, "device reconnect outbox overflowed");
        }
      }
    };
    let upstreamMessageChain = Promise.resolve();
    upstream.on("message", (data, isBinary) => {
      upstreamMessageChain = upstreamMessageChain
        .then(async () => {
          if (officialAuth && !officialAuth.authenticated) {
            if (isBinary) {
              throw new Error("OpenClaw relay sent binary authentication data");
            }
            const phase = await officialAuth.onMessage(String(data), (frame) => upstream.send(frame));
            if (phase === "authenticated") {
              markUpstreamReady();
            }
            if (phase !== "application") {
              return;
            }
          }
          forwardUpstreamFrame(data, isBinary);
        })
        .catch((error) => {
          rejectUpstreamReady(error);
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.close(1008, "OpenClaw relay authentication failed");
          }
        });
    });
    upstream.on("error", (error) => {
      logger.warn?.("V Browser upstream connection failed", {
        deviceId: lease.deviceId,
        message: error.message,
      });
    });
    upstream.on("close", (code, reason) => {
      logger.warn?.("V Browser upstream connection closed", {
        deviceId: lease.deviceId,
        code,
        reason: String(reason),
      });
      allSockets.delete(upstream);
      if (routeIsCurrent()) {
        expireRoute(lease.deviceId, lease.leaseId, "browser gateway disconnected");
      }
    });

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("browser gateway connection timed out")), UPSTREAM_CONNECT_TIMEOUT_MS);
      markUpstreamReady = () => {
        clearTimeout(timeout);
        upstream.off("error", onError);
        upstream.off("close", onClose);
        resolve();
      };
      rejectUpstreamReady = (error) => {
        clearTimeout(timeout);
        upstream.off("open", onOpen);
        upstream.off("error", onError);
        upstream.off("close", onClose);
        reject(error);
      };
      const onOpen = () => {
        if (officialAuth) {
          if (upstream.protocol !== officialAuth.protocol) {
            rejectUpstreamReady(new Error("browser gateway did not negotiate Browser Relay Authentication v2"));
            return;
          }
          try {
            officialAuth.onOpen((frame) => upstream.send(frame));
          } catch (error) {
            rejectUpstreamReady(error);
          }
          return;
        }
        markUpstreamReady();
      };
      const onError = (error) => {
        rejectUpstreamReady(error);
      };
      const onClose = () => {
        rejectUpstreamReady(new Error("browser gateway closed during authentication"));
      };
      upstream.once("open", onOpen);
      upstream.once("error", onError);
      upstream.once("close", onClose);
    }).catch((error) => {
      allSockets.delete(upstream);
      if (routeIsCurrent()) {
        deactivateRoute(lease.deviceId, lease.leaseId, "browser gateway handshake failed");
      }
      upstream.terminate();
      throw new RegistryError("route_unavailable", `browser gateway unavailable: ${error.message}`);
    });

    if (!routeIsCurrent()) {
      upstream.close(1000, "control route superseded");
      throw new RegistryError("route_unavailable", "control route was superseded");
    }

    if (!routeReadiness.settled) {
      routeReadiness.timer = setTimeout(() => {
        settleRouteReadiness(
          link,
          route,
          routeReadiness,
          new RegistryError("route_unavailable", "browser tab attach timed out"),
        );
      }, routeAttachTimeoutMs);
      routeReadiness.timer.unref?.();
    }
    upstream.send(JSON.stringify(filterRouteMessage(link.latestHello, route.tabIds)));
    routeReadiness.commandKey = transportCommandKey(lease.deviceId, routeReadiness.attachSeq);
    pendingTransportCommands.set(routeReadiness.commandKey, { kind: "attach", type: "attach", tabId: lease.tabId, leaseId: lease.leaseId });
    route.pendingKeys.add(routeReadiness.commandKey);
    transportCounters.brokerAttachFrames += 1;
    link.extension.send(JSON.stringify({
      type: "attach",
      seq: routeReadiness.attachSeq,
      tabId: lease.tabId,
    }));
    try {
      await routeReadiness.promise;
    } catch (error) {
      if (routeIsCurrent()) {
        deactivateRoute(lease.deviceId, lease.leaseId, "browser tab attach failed");
      }
      throw error?.code === "route_unavailable"
        ? error
        : new RegistryError("route_unavailable", `browser tab attach failed: ${error.message}`);
    }
    if (!routeIsCurrent()) {
      throw new RegistryError("route_unavailable", "control route was superseded during browser tab attach");
    }
    const activeLease = deviceRegistry.getLease(lease.leaseId);
    if (!activeLease) {
      deactivateRoute(lease.deviceId, lease.leaseId, "control lease expired during browser tab attach");
      throw new RegistryError("route_unavailable", "control lease expired during browser tab attach");
    }
    const renewedLease = deviceRegistry.renewLease({
      actorUserId: activeLease.actorUserId,
      leaseId: activeLease.leaseId,
      fencingToken: activeLease.fencingToken,
      ttlMs: Math.max(1_000, lease.expiresAt - lease.createdAt),
    });
    Object.assign(lease, renewedLease);
    scheduleRouteExpiry(renewedLease);
  };

  const adminServer = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.headers.authorization !== `Bearer ${adminToken}`) {
      json(response, 401, { error: "unauthorized" });
      return;
    }

    try {
      if (request.method === "GET" && url.pathname === "/health") {
        json(response, 200, {
          ok: true,
          status: "live",
          brokerVersion: BROKER_VERSION,
          deviceProtocol: { version: deviceProtocol.version, minVersion: deviceProtocol.minVersion },
          devices: deviceLinks.size,
          activeRoutes: [...deviceLinks.values()].reduce((count, link) => count + link.routes.size, 0),
          // Devices whose socket dropped while leased, waiting to resume.
          reconnectingDevices: [...deviceLinks.values()].filter((link) => link.awaitingReconnect).length,
          deviceTabCounts: Object.fromEntries(
            [...deviceLinks.entries()].map(([deviceId, link]) => [
              deviceId,
              Array.isArray(link.latestHello?.tabs) ? link.latestHello.tabs.length : 0,
            ]),
          ),
          transport: { ...transportCounters },
          pendingCommands: Object.fromEntries(
            [...pendingTransportCommands.values()].reduce((counts, command) => {
              counts.set(command.kind, (counts.get(command.kind) ?? 0) + 1);
              return counts;
            }, new Map()),
          ),
          pendingDetaches: [...deviceLinks.values()].reduce((count, link) =>
            count + [...link.cleanups].reduce((sum, cleanup) => sum + cleanup.pending.size, 0), 0),
          failedCleanups: [...deviceLinks.values()].reduce((count, link) =>
            count + [...link.cleanups].filter((cleanup) => cleanup.error).length, 0),
          extensionFrameAgeMs: Object.fromEntries([...deviceLinks.entries()].map(([id, link]) => [id, Date.now() - link.lastExtensionFrameAt])),
          // Which devices still run a pre-negotiation (legacy) extension.
          deviceProtocols: Object.fromEntries([...deviceLinks.entries()].map(([id, link]) => [id, link.protocol])),
          extensionErrors: Object.fromEntries(extensionErrorMessages),
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/pairings") {
        const body = await readJson(request);
        const requesterLabel = cleanPersonLabel(body.requesterLabel);
        const issued = pairingRegistry.issue({
          ownerUserId: body.ownerUserId,
          expiresInMs: body.expiresInMs,
          requesterLabel,
        });
        if (!requesterLabel && typeof resolvePersonLabel === "function") {
          // Never in the pairing's path: the code is returned now and the name,
          // if the directory has one, lands before the user opens the link.
          void Promise.resolve()
            .then(() => resolvePersonLabel(body.ownerUserId))
            .then((label) => {
              if (pairingRegistry.setRequesterLabel(issued.token, cleanPersonLabel(label))) {
                return persist();
              }
              return undefined;
            })
            .catch(() => {});
        }
        recordAudit("pairing_issued", { ownerUserId: body.ownerUserId, expiresAt: issued.expiresAt });
        await persist();
        const base = publicBaseUrl ?? boundAddress?.wsUrl;
        if (!base) {
          throw new Error("broker is not listening");
        }
        const pairingString = `${base.replace(/\/$/, "")}/v1/extension#${issued.token}`;
        const pairingUrl = buildPairingLink(pairPageUrl, pairingString);
        json(response, 201, {
          pairingString,
          ...(pairingUrl ? { pairingUrl } : {}),
          expiresAt: issued.expiresAt,
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/v1/devices") {
        json(response, 200, {
          devices: deviceRegistry.listDevices({ actorUserId: url.searchParams.get("actorUserId") ?? "" }),
        });
        return;
      }
      const deviceTabsMatch = /^\/v1\/devices\/([^/]+)\/tabs$/.exec(url.pathname);
      if (request.method === "GET" && deviceTabsMatch) {
        const actorUserId = url.searchParams.get("actorUserId") ?? "";
        const deviceId = decodeURIComponent(deviceTabsMatch[1]);
        const visible = deviceRegistry
          .listDevices({ actorUserId })
          .find((device) => device.deviceId === deviceId);
        if (!visible) {
          throw new RegistryError("access_denied", "actor cannot access this device");
        }
        const link = deviceLinks.get(deviceId);
        if (!link || link.extension.readyState !== WebSocket.OPEN) {
          throw new RegistryError("device_offline", "device is offline");
        }
        json(response, 200, {
          deviceId,
          tabs: (Array.isArray(link.latestHello?.tabs) ? link.latestHello.tabs : []).map(publicTab),
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/v1/audit") {
        const deviceId = url.searchParams.get("deviceId");
        json(response, 200, { events: audit.filter((event) => !deviceId || event.deviceId === deviceId) });
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/grants") {
        const body = await readJson(request);
        const grant = deviceRegistry.grantAccess({
          ownerUserId: body.ownerUserId,
          granteeUserId: body.granteeUserId,
          deviceId: body.deviceId,
          expiresAt: Date.now() + Math.min(Math.max(1_000, body.expiresInMs ?? 15 * 60_000), 24 * 60 * 60_000),
        });
        recordAudit("grant_created", {
          ownerUserId: body.ownerUserId,
          granteeUserId: body.granteeUserId,
          deviceId: body.deviceId,
          grantId: grant.grantId,
          expiresAt: grant.expiresAt,
        });
        await persist();
        json(response, 201, grant);
        return;
      }
      if (request.method === "POST" && url.pathname === "/v1/leases") {
        const body = await readJson(request);
        const visible = deviceRegistry
          .listDevices({ actorUserId: body.actorUserId })
          .find((device) => device.deviceId === body.deviceId);
        if (!visible) {
          throw new RegistryError("access_denied", "actor cannot access this device");
        }
        const link = deviceLinks.get(body.deviceId);
        const tabId = resolveRouteTabId(link, body.tabId);
        const lease = deviceRegistry.acquireLease({
          actorUserId: body.actorUserId,
          deviceId: body.deviceId,
          taskId: body.taskId,
          tabId,
          groupTitle: body.groupTitle,
          ttlMs: body.ttlMs,
        });
        try {
          await activateRoute(lease);
        } catch (error) {
          deviceRegistry.invalidateLease(lease.leaseId);
          throw error;
        }
        recordAudit("lease_acquired", {
          actorUserId: body.actorUserId,
          deviceId: body.deviceId,
          taskId: body.taskId,
          leaseId: lease.leaseId,
          fencingToken: lease.fencingToken,
          expiresAt: lease.expiresAt,
        });
        await persist();
        json(response, 201, lease);
        return;
      }
      const renewLeaseMatch = /^\/v1\/leases\/([^/]+)\/renew$/.exec(url.pathname);
      if (request.method === "POST" && renewLeaseMatch) {
        const body = await readJson(request);
        const leaseId = decodeURIComponent(renewLeaseMatch[1]);
        try {
          const lease = deviceRegistry.renewLease({
            actorUserId: body.actorUserId,
            leaseId,
            fencingToken: body.fencingToken,
            groupTitle: body.groupTitle,
            ttlMs: body.ttlMs,
          });
          scheduleRouteExpiry(lease);
          recordAudit("lease_renewed", {
            actorUserId: lease.actorUserId,
            deviceId: lease.deviceId,
            leaseId,
            fencingToken: lease.fencingToken,
            expiresAt: lease.expiresAt,
          });
          await persist();
          json(response, 200, lease);
        } catch (error) {
          if (error?.code === "lease_not_found" || error?.code === "access_denied") {
            const existing = deviceRegistry.getLease(leaseId);
            if (existing) {
              deactivateRoute(existing.deviceId, leaseId, "control lease renewal denied");
            } else {
              for (const [deviceId, link] of deviceLinks) {
                if (link.routes.has(leaseId)) {
                  deactivateRoute(deviceId, leaseId, "control lease renewal denied");
                  break;
                }
              }
            }
          }
          throw error;
        }
        return;
      }
      const grantMatch = /^\/v1\/grants\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && grantMatch) {
        const body = await readJson(request);
        const grantId = decodeURIComponent(grantMatch[1]);
        const grant = deviceRegistry.getGrant(grantId);
        const granteeLeaseIds = new Set(grant
          ? deviceRegistry.activeLeasesForDevice(grant.deviceId)
            .filter((lease) => lease.actorUserId === grant.granteeUserId)
            .map((lease) => lease.leaseId)
          : []);
        const revoked = deviceRegistry.revokeGrant({ ownerUserId: body.ownerUserId, grantId });
        if (revoked) {
          deactivateRoutes(grant.deviceId, "access grant revoked", (route) => granteeLeaseIds.has(route.leaseId));
          recordAudit("grant_revoked", { ownerUserId: body.ownerUserId, deviceId: grant.deviceId, grantId });
          await persist();
        }
        json(response, revoked ? 200 : 404, { revoked });
        return;
      }
      const deviceMatch = /^\/v1\/devices\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && deviceMatch) {
        const body = await readJson(request);
        const deviceId = decodeURIComponent(deviceMatch[1]);
        const removed = deviceRegistry.removeDevice({ ownerUserId: body.ownerUserId, deviceId });
        if (removed) {
          deactivateRoutes(deviceId, "device authorization revoked");
          credentialRegistry.revoke({ ownerUserId: body.ownerUserId, deviceId });
          deviceLinks.get(deviceId)?.extension.close(4002, "device authorization revoked");
          recordAudit("device_revoked", { ownerUserId: body.ownerUserId, deviceId });
          await persist();
        }
        json(response, removed ? 200 : 404, { removed });
        return;
      }
      const leaseMatch = /^\/v1\/leases\/([^/]+)$/.exec(url.pathname);
      if (request.method === "DELETE" && leaseMatch) {
        const body = await readJson(request);
        const leaseId = decodeURIComponent(leaseMatch[1]);
        const lease = deviceRegistry.getLease(leaseId);
        const released = deviceRegistry.releaseLease({ actorUserId: body.actorUserId, leaseId });
        if (released) {
          deactivateRoute(lease.deviceId, leaseId, "control lease released");
          recordAudit("lease_released", { actorUserId: body.actorUserId, deviceId: lease.deviceId, leaseId });
          await persist();
        }
        json(response, released ? 200 : 404, { released });
        return;
      }
      json(response, 404, { error: "not_found" });
    } catch (error) {
      logger.warn?.("V Browser Broker request failed", {
        code: error?.code ?? "internal_error",
        message: error instanceof Error ? error.message : String(error),
      });
      json(response, statusForError(error), {
        error: error?.code ?? "internal_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const publicServer = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && publicHealthPaths.has(url.pathname)) {
      json(response, 200, { ok: true, status: "live" });
      return;
    }
    if ((request.method === "GET" || request.method === "OPTIONS") && identityPaths.has(url.pathname)) {
      // Public and read-only: no token, consumes nothing, readable by the
      // extension (CORS) before the user confirms a pairing. `?pairing=` takes
      // the SHA-256 of a pairing code (never the code) and answers whom that
      // code was issued to, so a forwarded link reads as someone else's.
      const pending = pairingRegistry.peek(url.searchParams.get("pairing") ?? "");
      const body = JSON.stringify({
        identity: serverIdentity,
        pairing: pending ? { issuedTo: pending.requesterLabel, expiresAt: pending.expiresAt } : null,
        protocol: { name: deviceProtocol.name, version: deviceProtocol.version, minVersion: deviceProtocol.minVersion },
      });
      response.writeHead(request.method === "OPTIONS" ? 204 : 200, {
        "content-type": "application/json; charset=utf-8",
        ...(request.method === "OPTIONS" ? {} : { "content-length": Buffer.byteLength(body) }),
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET",
        "x-content-type-options": "nosniff",
      });
      response.end(request.method === "OPTIONS" ? undefined : body);
      return;
    }
    if (request.method === "GET" && privacyPaths.has(url.pathname)) {
      html(response, 200, V_BROWSER_PRIVACY_HTML);
      return;
    }
    if (request.method === "GET" && fixturePaths.has(url.pathname)) {
      fixtureHtml(response, V_BROWSER_CDP_FIXTURE_HTML);
      return;
    }
    if (request.method === "GET" && fixtureDownloadPaths.has(url.pathname)) {
      fixtureDownload(response);
      return;
    }
    if (request.method === "GET" && newTabPaths.has(url.pathname)) {
      html(response, 200, "<!doctype html><meta charset=\"utf-8\"><title>V Browser New Tab</title>");
      return;
    }
    if (request.method === "GET" && landingPaths.has(url.pathname)) {
      html(
        response,
        200,
        renderVBrowserLanding({
          extensionVersion,
          extensionBytes: extensionPackage?.length ?? 0,
          extensionSha256,
          downloadPath: `${pathPrefix}/download` || "/download",
          privacyPath: `${pathPrefix}/privacy` || "/privacy",
          avatarPath: `${pathPrefix}/assets/v-avatar.jpg` || "/assets/v-avatar.jpg",
          previewImagePath: `${pathPrefix}/assets/v-browser-hero-v2.png` || "/assets/v-browser-hero-v2.png",
          downloadAvailable: Boolean(extensionPackage),
        }),
      );
      return;
    }
    if (request.method === "GET" && avatarPaths.has(url.pathname)) {
      if (!avatar) {
        json(response, 404, { error: "avatar_unavailable" });
        return;
      }
      jpeg(response, avatar);
      return;
    }
    if (request.method === "GET" && previewImagePaths.has(url.pathname)) {
      if (!previewImage) {
        json(response, 404, { error: "preview_image_unavailable" });
        return;
      }
      png(response, previewImage);
      return;
    }
    if (request.method === "GET" && downloadPaths.has(url.pathname)) {
      if (!extensionPackage) {
        json(response, 404, { error: "extension_package_unavailable" });
        return;
      }
      zip(response, extensionPackage, extensionFilename, extensionSha256);
      return;
    }
    json(response, 404, { error: "not_found" });
  });
  configureHttpServer(publicServer);
  configureHttpServer(adminServer);

  publicServer.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (!extensionPaths.has(url.pathname)) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    extensionWss.handleUpgrade(request, socket, head, (ws) => extensionWss.emit("connection", ws, request));
  });

  extensionWss.on("connection", (extension, request) => {
    allSockets.add(extension);
    const presentedToken = parseToken(request);
    const connectionId = `connection_${crypto.randomUUID()}`;
    let deviceId = null;
    let authenticated = false;
    let heartbeatTimer = null;
    const helloTimer = setTimeout(() => {
      if (!authenticated) {
        extension.close(1008, "device hello timed out");
      }
    }, HELLO_TIMEOUT_MS);
    helloTimer.unref?.();

    const closeWithPolicyError = (message) => {
      clearTimeout(helloTimer);
      if (!authenticated) {
        const reason = String(message);
        const code =
          reason === "invalid or expired device credential"
            ? "invalid_credential"
            : reason === "device is registered to another owner"
              ? "owner_mismatch"
              : reason === "no browser profile slot is available"
                ? "capacity_exhausted"
                : reason === "device limit reached for this person"
                  ? "owner_device_limit"
                  : "invalid_hello";
        recordAudit("device_auth_rejected", {
          ...(deviceId ? { deviceId } : {}),
          reason: code,
        });
        // Metadata only, so a rejected pairing shows up in the journal too.
        logger.warn?.("V Browser device rejected", { deviceId: deviceId ? deviceId.slice(0, 8) : null, reason: code });
        void persist().catch((error) => {
          logger.error?.("V Browser Broker state persistence failed", { message: error.message });
        });
      }
      if (extension.readyState === WebSocket.OPEN) {
        extension.close(1008, message.slice(0, 120));
      } else {
        extension.terminate();
      }
    };

    const closeWithProtocolMismatch = (negotiated) => {
      clearTimeout(helloTimer);
      recordAudit("device_protocol_rejected", {
        ...(deviceId ? { deviceId } : {}),
        extensionProtocolVersion: negotiated.extensionProtocol.version,
        extensionMinProtocolVersion: negotiated.extensionProtocol.minVersion,
        reason: negotiated.reason === "peer_too_old" ? "extension_too_old" : "broker_too_old",
      });
      void persist().catch((error) => {
        logger.error?.("V Browser Broker state persistence failed", { message: error.message });
      });
      if (extension.readyState === WebSocket.OPEN) {
        extension.close(PROTOCOL_CLOSE_CODE, negotiated.closeReason);
      } else {
        extension.terminate();
      }
    };

    extension.on("message", (data, isBinary) => {
      if (authenticated) {
        const link = deviceLinks.get(deviceId);
        if (!link || link.extension !== extension) {
          closeWithPolicyError("device connection is no longer current");
          return;
        }
        link.lastExtensionFrameAt = Date.now();
        let parsedMessage = null;
        if (!isBinary) {
          try {
            const message = JSON.parse(String(data));
            parsedMessage = message;
            transportCounters.extensionFrames += 1;
            if (message?.type === "result") {
              transportCounters.extensionResultFrames += 1;
            } else if (message?.type === "error") {
              transportCounters.extensionErrorFrames += 1;
              const normalized = String(message.message ?? "unknown")
                .replace(/https?:\/\/\S+/g, "<url>")
                .slice(0, 160);
              extensionErrorMessages.set(
                normalized,
                (extensionErrorMessages.get(normalized) ?? 0) + 1,
              );
            }
            if (message?.type === "detached") {
              // Metadata only: which tab Chrome detached, and Chrome's reason.
              logger.warn?.("V Browser tab debugger detached", {
                deviceId,
                tabId: message.tabId,
                reason: String(message.reason ?? "unknown").slice(0, 60),
              });
            }
            if (message?.type === "hello") {
              link.latestHello = message;
            } else if (message?.type === "tabs" && Array.isArray(message.tabs)) {
              link.latestHello = { ...link.latestHello, tabs: message.tabs };
              const listed = new Set(message.tabs.map((tab) => tab.tabId));
              for (const route of link.routes.values()) {
                const missing = [...route.tabIds].filter((tabId) => !listed.has(tabId));
                if (missing.length) logger.warn?.("V Browser tab sync omitted a leased tab", { deviceId, missing });
              }
            }
          } catch {
            // The upstream relay validates the full protocol once a lease activates it.
          }
        }
        if (parsedMessage?.type === "diag") {
          // Device diagnostics stay here; the relay protocol has no such frame.
          deviceDiagnosticsLog.record(deviceId, parsedMessage);
          return;
        }
        const isResponse = parsedMessage?.type === "result" || parsedMessage?.type === "error";
        const cleanup = isResponse ? [...link.cleanups].find((candidate) => candidate.pending.has(parsedMessage.seq)) : null;
        if (cleanup) {
          cleanup.pending.delete(parsedMessage.seq);
          if (parsedMessage.type === "error") {
            cleanup.finish(new RegistryError("route_unavailable", "previous browser tab detach failed; reconnect the device before retrying"));
          } else if (!cleanup.pending.size) {
            cleanup.finish();
          }
          return;
        }
        const commandKey = parsedMessage && typeof parsedMessage.seq === "number"
          ? transportCommandKey(deviceId, parsedMessage.seq)
          : null;
        const pendingCommand = commandKey ? pendingTransportCommands.get(commandKey) : null;
        if (isResponse && !pendingCommand) {
          transportCounters.discardedResponseFrames += 1;
          return;
        }
        if (isResponse && pendingCommand?.startedAt !== undefined) {
          diagnose({ stage: "command-result", deviceId, seq: parsedMessage.seq, kind: pendingCommand.kind,
            elapsedMs: Math.round(performance.now() - pendingCommand.startedAt),
            requestBytes: pendingCommand.requestBytes, responseBytes: data.length,
            error: parsedMessage.type === "error" });
        }
        const commandRoute = pendingCommand ? link.routes.get(pendingCommand.leaseId) ?? null : null;
        if (
          parsedMessage?.type === "result" &&
          pendingCommand?.type === "createTab" &&
          Number.isInteger(parsedMessage.result?.tabId)
        ) {
          commandRoute?.tabIds.add(parsedMessage.result.tabId);
        } else if (
          parsedMessage?.type === "result" &&
          pendingCommand?.type === "closeTab" &&
          Number.isInteger(pendingCommand.tabId)
        ) {
          commandRoute?.tabIds.delete(pendingCommand.tabId);
        }
        const readinessRoute = isResponse && !isBinary
          ? [...link.routes.values()].find((route) => route.readiness && route.readiness.attachSeq === parsedMessage.seq) ?? null
          : null;
        if (!readinessRoute) {
          // Responses go to the route that sent the command; tab events to the
          // route that owns the tab; everything else (tab lists, pongs) to all.
          const recipients = isResponse
            ? (commandRoute && pendingCommand.upstream === commandRoute.upstream ? [commandRoute] : [])
            : Number.isInteger(parsedMessage?.tabId)
              ? [...link.routes.values()].filter((route) => route.tabIds.has(parsedMessage.tabId))
              : [...link.routes.values()];
          for (const route of recipients) {
            if (route.upstream?.readyState !== WebSocket.OPEN) continue;
            if (!isBinary && parsedMessage) {
              const response = isResponse ? { ...parsedMessage, seq: pendingCommand.originalSeq } : parsedMessage;
              route.upstream.send(JSON.stringify(filterRouteMessage(response, route.tabIds)));
            } else {
              route.upstream.send(data, { binary: isBinary });
            }
          }
        } else {
          const readiness = readinessRoute.readiness;
          if (
            parsedMessage.type === "result" &&
            typeof parsedMessage.result?.targetId === "string" &&
            parsedMessage.result.targetId
          ) {
            settleRouteReadiness(link, readinessRoute, readiness);
          } else if (parsedMessage.type === "error") {
            const normalized = String(parsedMessage.message ?? "unknown")
              .replace(/https?:\/\/\S+/g, "<url>")
              .slice(0, 160);
            settleRouteReadiness(
              link,
              readinessRoute,
              readiness,
              new RegistryError(
                "route_unavailable",
                `browser tab attach failed: ${normalized}`,
              ),
            );
          }
        }
        if (commandKey) {
          pendingTransportCommands.delete(commandKey);
          commandRoute?.pendingKeys.delete(commandKey);
        }
        return;
      }

      let hello;
      try {
        hello = JSON.parse(String(data));
      } catch {
        closeWithPolicyError("first message must be a valid hello");
        return;
      }
      if (isBinary || hello?.type !== "hello" || typeof hello.deviceId !== "string" || !hello.deviceId) {
        closeWithPolicyError("first message must include a device hello");
        return;
      }
      deviceId = hello.deviceId;

      // Agree on the device protocol before touching credentials, so a
      // mismatched extension never burns a single-use pairing code. Legacy
      // extensions send no `protocol` and are version 1.
      const negotiated = negotiateWithExtension(hello, deviceProtocol);
      if (!negotiated.compatible) {
        closeWithProtocolMismatch(negotiated);
        return;
      }

      // A pairing code is used up only once the device is certain to be
      // admitted: check first (changes nothing), then consume, then admit,
      // all in this one synchronous step, so a code can never be used twice
      // and a rejected hello leaves it valid for the user's next try.
      const enrollment = pairingRegistry.lookup(presentedToken);
      const credential = enrollment
        ? { ownerUserId: enrollment.ownerUserId, ownerLabel: enrollment.requesterLabel, firstConnection: true }
        : credentialRegistry.authenticate({ token: presentedToken, deviceId });
      if (!credential) {
        closeWithPolicyError("invalid or expired device credential");
        return;
      }

      if (enrollment) {
        let plan;
        try {
          plan = deviceRegistry.planEnrollment({ ownerUserId: credential.ownerUserId, deviceId });
        } catch (error) {
          closeWithPolicyError(error instanceof Error ? error.message : String(error));
          return;
        }
        if (!pairingRegistry.consume(presentedToken)) {
          closeWithPolicyError("invalid or expired device credential");
          return;
        }
        for (const staleDeviceId of plan.evictDeviceIds) {
          const stale = deviceRegistry.describeDevice(staleDeviceId);
          deactivateRoutes(staleDeviceId, "device replaced by a newer pairing");
          deviceRegistry.removeDevice({ ownerUserId: credential.ownerUserId, deviceId: staleDeviceId });
          credentialRegistry.revoke({ ownerUserId: credential.ownerUserId, deviceId: staleDeviceId });
          deviceLinks.get(staleDeviceId)?.extension.close(4002, "device authorization revoked");
          recordAudit("device_evicted", {
            ownerUserId: credential.ownerUserId,
            deviceId: staleDeviceId,
            replacedBy: deviceId,
            lastSeenAt: stale?.lastSeenAt ?? null,
            reason: "owner_device_limit",
          });
        }
        void persist().catch((error) => {
          logger.error?.("V Browser Broker state persistence failed", { message: error.message });
        });
        const prior = deviceLinks.get(deviceId);
        if (prior && prior.extension !== extension) {
          deactivateRoutes(deviceId, "device ownership transferred");
          finishCleanups(prior, new RegistryError("route_unavailable", "device ownership changed during cleanup"));
          deviceLinks.delete(deviceId);
          prior.extension.close(4003, "device ownership transferred");
        }
        let transfer;
        try {
          transfer = deviceRegistry.transferDeviceOwnership({
            deviceId,
            ownerUserId: credential.ownerUserId,
          });
        } catch (error) {
          closeWithPolicyError(error instanceof Error ? error.message : String(error));
          return;
        }
        if (transfer.transferred) {
          recordAudit("device_reassigned", {
            deviceId,
            previousOwnerUserId: transfer.previousOwnerUserId,
            ownerUserId: credential.ownerUserId,
          });
        }
      }

      let device;
      try {
        device = deviceRegistry.connectDevice({
          ownerUserId: credential.ownerUserId,
          deviceId,
          connectionId,
          label: hello.deviceLabel,
          consentScope: hello.consentScope,
          ownerLabel: credential.ownerLabel ?? null,
        });
      } catch (error) {
        closeWithPolicyError(error instanceof Error ? error.message : String(error));
        return;
      }

      const prior = deviceLinks.get(deviceId);
      const linkProtocol = {
        version: negotiated.version,
        legacy: negotiated.legacyExtension,
        capabilities: negotiated.capabilities,
        extensionVersion: typeof hello.extensionVersion === "string" ? hello.extensionVersion.slice(0, 40) : "unknown",
      };
      const resumes = Boolean(prior && prior.extension !== extension && prior.routes.size > 0 && deviceReconnectGraceMs > 0);
      if (resumes) {
        resumeLink(deviceId, prior, { extension, connectionId, hello, protocol: linkProtocol });
      } else if (prior && prior.extension !== extension) {
        if (prior.graceTimer) clearTimeout(prior.graceTimer);
        deactivateRoutes(deviceId, "device reconnected");
        finishCleanups(prior, new RegistryError("route_unavailable", "device connection was replaced during cleanup"));
        prior.extension.close(4001, "device reconnected");
      }
      if (!resumes) deviceLinks.set(deviceId, {
        extension,
        connectionId,
        latestHello: hello,
        lastExtensionFrameAt: Date.now(),
        routes: new Map(),
        cleanups: new Set(),
        tabReadyAt: new Map(),
        protocol: linkProtocol,
        awaitingReconnect: false,
        graceTimer: null,
        outbox: [],
        outboxBytes: 0,
        lostAt: null,
      });
      authenticated = true;
      clearTimeout(helloTimer);
      heartbeatTimer = setInterval(() => {
        if (extension.readyState === WebSocket.OPEN) {
          const current = deviceLinks.get(deviceId);
          if (current?.extension === extension && Date.now() - current.lastExtensionFrameAt >= extensionHeartbeatIntervalMs * 3) {
            recordAudit("device_heartbeat_timeout", { deviceId });
            extension.terminate();
            return;
          }
          extension.send(JSON.stringify({ type: "ping" }));
        }
      }, extensionHeartbeatIntervalMs);
      heartbeatTimer.unref?.();
      if (!deviceRegistry.ownerLabelFor(deviceId) && typeof resolvePersonLabel === "function") {
        // Devices paired before a name was known pick one up for next time.
        const ownerForLabel = credential.ownerUserId;
        void Promise.resolve()
          .then(() => resolvePersonLabel(ownerForLabel))
          .then((label) => {
            if (deviceRegistry.setOwnerLabel(deviceId, ownerForLabel, cleanPersonLabel(label))) return persist();
            return undefined;
          })
          .catch(() => {});
      }
      recordAudit("device_connected", {
        ownerUserId: credential.ownerUserId,
        deviceId,
        profile: device.profile,
        consentScope: device.consentScope,
        protocolVersion: negotiated.version,
        legacyExtension: negotiated.legacyExtension,
      });

      if (credential.firstConnection) {
        const issued = credentialRegistry.issue({ ownerUserId: credential.ownerUserId, deviceId });
        extension.send(JSON.stringify({ type: "paired", token: issued.token }));
      }
      // Legacy extensions ignore these fields; new ones negotiate from them.
      extension.send(JSON.stringify({
        type: "ready",
        protocol: readyProtocol(deviceProtocol),
        broker: { version: BROKER_VERSION },
        ...(serverIdentity ? { identity: serverIdentity } : {}),
        // Whose requests this browser answers ("paired for"), as recorded at pairing.
        ...(deviceRegistry.ownerLabelFor(deviceId) ? { pairedFor: deviceRegistry.ownerLabelFor(deviceId) } : {}),
      }));
      void persist().catch((error) => {
        logger.error?.("V Browser Broker state persistence failed", { message: error.message });
      });
    });

    extension.on("close", () => {
      clearTimeout(helloTimer);
      clearInterval(heartbeatTimer);
      allSockets.delete(extension);
      const link = deviceId ? deviceLinks.get(deviceId) : null;
      if (link?.extension === extension && !link.awaitingReconnect) {
        if (link.routes.size > 0 && deviceReconnectGraceMs > 0) {
          beginReconnectGrace(deviceId, link);
        } else {
          disconnectLink(deviceId, link);
        }
      }
    });
  });

  return {
    pairingRegistry,
    credentialRegistry,
    deviceRegistry,
    async listen() {
      if (boundAddress) {
        return boundAddress;
      }
      if (stateStore) {
        const state = await stateStore.load();
        if (state) {
          pairingRegistry.importRecords(state.pairings);
          credentialRegistry.importRecords(state.credentials);
          deviceRegistry.importState(state.registry);
          for (const event of state.audit ?? []) {
            if (event && typeof event.type === "string" && Number.isFinite(event.at)) {
              audit.push(event);
            }
          }
          if (audit.length > 1_000) {
            audit.splice(0, audit.length - 1_000);
          }
        }
      }
      await listen(publicServer, port, host);
      try {
        await listen(adminServer, adminPort, adminHost);
      } catch (error) {
        await closeServer(publicServer);
        throw error;
      }
      const publicAddress = publicServer.address();
      const adminAddress = adminServer.address();
      const actualHost = host === "0.0.0.0" ? "127.0.0.1" : host;
      const actualAdminHost = adminHost === "0.0.0.0" ? "127.0.0.1" : adminHost;
      boundAddress = {
        host,
        port: publicAddress.port,
        httpUrl: `http://${actualHost}:${publicAddress.port}`,
        wsUrl: `ws://${actualHost}:${publicAddress.port}`,
        adminHost,
        adminPort: adminAddress.port,
        adminHttpUrl: `http://${actualAdminHost}:${adminAddress.port}`,
      };
      return boundAddress;
    },
    async close() {
      for (const deviceId of deviceLinks.keys()) {
        deactivateRoutes(deviceId, "broker shutting down");
        finishCleanups(deviceLinks.get(deviceId), new RegistryError("route_unavailable", "broker shut down during cleanup"));
      }
      for (const socket of allSockets) {
        socket.terminate();
      }
      allSockets.clear();
      deviceLinks.clear();
      await persistChain;
      await Promise.all([closeServer(publicServer), closeServer(adminServer)]);
      boundAddress = null;
    },
  };
}
