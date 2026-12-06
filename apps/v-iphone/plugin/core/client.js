// The Voice service's backend entry for the owner's iPhone (v-voice lib/iphone/backend-entry.mjs):
// one relay on V, one Poki connector; this plugin is a local caller with a private token.
import fs from "node:fs";

export class IphoneEntryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function readToken(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new IphoneEntryError("not_configured", "The iPhone backend token file is missing on this host.");
  }
  if (stat.mode & 0o077) {
    throw new IphoneEntryError("not_configured", "The iPhone backend token file must be private (chmod 600).");
  }
  const token = fs.readFileSync(file, "utf8").trim();
  if (token.length < 32) {
    throw new IphoneEntryError("not_configured", "The iPhone backend token is not set.");
  }
  return token;
}

/**
 * endpoint: http://127.0.0.1:<voice port>/internal/iphone-request; tokenFile: the same private file the
 * Voice service reads (read on every call, so rotation needs no restart). fetchImpl for tests.
 */
export function createIphoneClient({ endpoint, tokenFile, timeoutMs = 90_000, fetchImpl = fetch } = {}) {
  const url = new URL(endpoint);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.protocol !== "http:") {
    // The entry refuses anything but loopback; fail early instead of leaking the token elsewhere.
    throw new IphoneEntryError("not_configured", "The iPhone endpoint must be a loopback http:// URL.");
  }
  return {
    async request(operation, args, { signal } = {}) {
      const token = readToken(tokenFile);
      const timeout = AbortSignal.timeout(timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(args === undefined ? { operation } : { operation, args }),
          signal: combined,
        });
      } catch (error) {
        if (signal?.aborted) throw new IphoneEntryError("cancelled", "Cancelled; the phone may already have acted.");
        if (timeout.aborted) throw new IphoneEntryError("unknown", "The phone did not answer in time; the action may have run. Look before repeating it.");
        throw new IphoneEntryError("unreachable", `The Voice service's iPhone entry is not reachable (${error?.cause?.code ?? error?.message ?? error}).`);
      }
      let body = null;
      try {
        body = await res.json();
      } catch {
        /* not JSON */
      }
      if (res.status === 404) throw new IphoneEntryError("not_configured", "The Voice service has no iPhone backend entry (token not configured there).");
      if (res.status === 401 || res.status === 403) throw new IphoneEntryError("unauthorized", "The Voice service refused this host's iPhone token.");
      if (res.status === 400) throw new IphoneEntryError("invalid", String(body?.error ?? "Invalid iPhone request"));
      if (!res.ok || !body || typeof body !== "object") throw new IphoneEntryError("failed", `The Voice service answered HTTP ${res.status}.`);
      return body;
    },
  };
}
