// V Browser device protocol negotiation (Broker side).
//
// Mirrors extension/modules/device-protocol.js; the extension package ships
// without the Broker, so each side carries its own copy of these few rules and
// tests/device-protocol-parity.test.mjs keeps them identical. The contract is in
// docs/v-browser-architecture-contract.md ("Device protocol versions").

export const DEVICE_PROTOCOL_NAME = "v-browser-device";
export const LEGACY_PROTOCOL_VERSION = 1;

// Optional hints this Broker may put on frames it sends to the extension.
export const BROKER_CAPABILITIES = Object.freeze([
  "createTab.background",
  "createTab.group",
]);

export const BROKER_PROTOCOL = Object.freeze({
  name: DEVICE_PROTOCOL_NAME,
  version: 1,
  minVersion: 1,
  capabilities: BROKER_CAPABILITIES,
});

export const PROTOCOL_CLOSE_CODE = 4406;
export const CLOSE_REASON_EXTENSION_TOO_OLD = "device protocol unsupported: extension too old";
export const CLOSE_REASON_SERVER_TOO_OLD = "device protocol unsupported: server too old";

const MAX_CAPABILITIES = 64;
const MAX_CAPABILITY_LENGTH = 64;

function positiveInteger(value) {
  return Number.isInteger(value) && value > 0 && value < 1_000_000 ? value : null;
}

export function readPeerProtocol(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { legacy: true, version: LEGACY_PROTOCOL_VERSION, minVersion: LEGACY_PROTOCOL_VERSION, capabilities: [] };
  }
  const version = positiveInteger(raw.version) ?? LEGACY_PROTOCOL_VERSION;
  const minVersion = Math.min(positiveInteger(raw.minVersion) ?? LEGACY_PROTOCOL_VERSION, version);
  const capabilities = Array.isArray(raw.capabilities)
    ? [...new Set(raw.capabilities
      .filter((value) => typeof value === "string" && value && value.length <= MAX_CAPABILITY_LENGTH))]
      .slice(0, MAX_CAPABILITIES)
    : [];
  return { legacy: false, version, minVersion, capabilities };
}

export function negotiateProtocol(local, peer) {
  const version = Math.min(local.version, peer.version);
  const capabilities = local.capabilities.filter((name) => peer.capabilities.includes(name));
  if (version < local.minVersion) {
    return { compatible: false, version, capabilities, reason: "peer_too_old" };
  }
  if (version < peer.minVersion) {
    return { compatible: false, version, capabilities, reason: "local_too_old" };
  }
  return { compatible: true, version, capabilities, reason: null };
}

/** The Broker's view of an extension `hello`. Legacy extensions omit `protocol`. */
export function negotiateWithExtension(hello, local = BROKER_PROTOCOL) {
  const peer = readPeerProtocol(hello?.protocol);
  const result = negotiateProtocol(local, peer);
  return {
    ...result,
    legacyExtension: peer.legacy,
    extensionProtocol: { version: peer.version, minVersion: peer.minVersion },
    closeReason: result.compatible
      ? null
      : result.reason === "peer_too_old"
        ? CLOSE_REASON_EXTENSION_TOO_OLD
        : CLOSE_REASON_SERVER_TOO_OLD,
  };
}

/** The `protocol` object the Broker sends in its `ready`. */
export function readyProtocol(local = BROKER_PROTOCOL) {
  return {
    name: local.name,
    version: local.version,
    minVersion: local.minVersion,
    capabilities: [...local.capabilities],
  };
}
