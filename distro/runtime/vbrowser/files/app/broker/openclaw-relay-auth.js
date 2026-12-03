import path from "node:path";
import { pathToFileURL } from "node:url";

const moduleCache = new Map();

/** Load OpenClaw's own Browser Relay Authentication v2 implementation. */
export async function loadOpenClawRelayAuthModule(moduleDir) {
  const normalized = path.resolve(String(moduleDir ?? ""));
  if (!moduleDir || normalized === path.parse(normalized).root) {
    throw new Error("OpenClaw browser relay module directory is required");
  }
  let pending = moduleCache.get(normalized);
  if (!pending) {
    const moduleUrl = pathToFileURL(path.join(normalized, "relay-auth-v2.js")).href;
    pending = import(moduleUrl);
    moduleCache.set(normalized, pending);
  }
  let loaded;
  try {
    loaded = await pending;
  } catch (error) {
    moduleCache.delete(normalized);
    throw error;
  }
  if (
    typeof loaded.createExtensionRelayAuthClient !== "function" ||
    typeof loaded.parseRelayAuthJson !== "function" ||
    loaded.EXTENSION_RELAY_V2_PROTOCOL !== "openclaw-extension-relay.v2"
  ) {
    moduleCache.delete(normalized);
    throw new Error("OpenClaw Browser Relay Authentication v2 module contract is unavailable");
  }
  return loaded;
}

/** Thin Node/WebSocket adapter around the official OpenClaw auth state machine. */
export async function createOpenClawRelayAuthSession({ relayUrl, token, authModule }) {
  if (
    !authModule ||
    typeof authModule.createExtensionRelayAuthClient !== "function" ||
    typeof authModule.parseRelayAuthJson !== "function" ||
    authModule.EXTENSION_RELAY_V2_PROTOCOL !== "openclaw-extension-relay.v2"
  ) {
    throw new Error("invalid OpenClaw Browser Relay Authentication v2 module");
  }
  const client = await authModule.createExtensionRelayAuthClient({ relayUrl, token });
  let authenticated = false;
  return {
    protocol: authModule.EXTENSION_RELAY_V2_PROTOCOL,
    get authenticated() {
      return authenticated;
    },
    onOpen(send) {
      send(JSON.stringify(client.start()));
    },
    async onMessage(raw, send) {
      if (authenticated) {
        return "application";
      }
      const message = authModule.parseRelayAuthJson(String(raw));
      if (!message) {
        throw new Error("OpenClaw relay sent malformed authentication JSON");
      }
      if (message.type === "auth.challenge") {
        send(JSON.stringify(await client.acceptChallenge(message)));
        return "authenticating";
      }
      if (message.type !== "auth.ok") {
        throw new Error("OpenClaw relay authentication frame is out of sequence");
      }
      await client.acceptOk(message);
      authenticated = true;
      return "authenticated";
    },
  };
}
