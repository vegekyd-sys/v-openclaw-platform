// The v-iphone service's control entry (../service/lib/backend-entry.mjs): one relay on V, one Poki
// connector; the V tool (../mcp/server.mjs) is a local caller with a private token.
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

// Poki emits a machine-readable heading on the second line of a handoff.
// Task snapshots reuse that line as text. The voice caller reads it aloud and
// the owner's DM adapter prints it verbatim. Decode the heading at the client
// boundary, leaving the status, raw backend tools and user-provided facts alone.
function decodeTaskReply(body) {
  const snapshot = body.result;
  const partial = body.operation === "iphone.delegate" && body.status === "not_done";
  if (body.status !== "ok" && !partial) return body;
  if (!["done", "not_done"].includes(snapshot?.state) || typeof snapshot.text !== "string") return body;
  const prefix = /^(?:answer \((?:action|field|list)\)|details):[ \t]+/u;
  let text = snapshot.text.replace(prefix, "");
  if ((text !== snapshot.text && !text.trim()) || /^answer \((?:action|field|list)\)$/u.test(snapshot.text)) {
    text = snapshot.state === "done" ? "手机已完成操作，未返回具体读数。" : "手机任务未完成。";
  }
  if (text === snapshot.text) return body;
  // A title or progress can accompany a negative verdict even after a write
  // or playback. Preserve that verdict and never imply that a retry is safe.
  if (snapshot.state === "not_done") text = "部分操作可能已生效，请先核对，避免重复执行。" + text;
  return { ...body, result: { ...snapshot, text } };
}

/**
 * endpoint: http://127.0.0.1:<v-iphone port>/internal/iphone-request; tokenFile: the same private file the
 * service reads (read on every call, so rotation needs no restart). fetchImpl for tests.
 */
export function createIphoneClient({ endpoint, tokenFile, timeoutMs = 90_000, fetchImpl = fetch } = {}) {
  const url = new URL(endpoint);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.protocol !== "http:") {
    // The entry refuses anything but loopback; fail early instead of leaking the token elsewhere.
    throw new IphoneEntryError("not_configured", "The iPhone endpoint must be a loopback http:// URL.");
  }
  return {
    async request(operation, args, { signal, holder } = {}) {
      const token = readToken(tokenFile);
      const timeout = AbortSignal.timeout(timeoutMs);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ operation, ...(args === undefined ? {} : { args }), ...(holder ? { holder } : {}) }),
          signal: combined,
        });
      } catch (error) {
        if (signal?.aborted) throw new IphoneEntryError("cancelled", "Cancelled; the phone may already have acted.");
        if (timeout.aborted) throw new IphoneEntryError("unknown", "The phone did not answer in time; the action may have run. Look before repeating it.");
        throw new IphoneEntryError("unreachable", `The v-iphone service is not reachable (${error?.cause?.code ?? error?.message ?? error}).`);
      }
      let body = null;
      try {
        body = await res.json();
      } catch {
        /* not JSON */
      }
      if (res.status === 404) throw new IphoneEntryError("not_configured", "The v-iphone service has no control entry (token not configured there).");
      if (res.status === 401 || res.status === 403) throw new IphoneEntryError("unauthorized", "The v-iphone service refused this host's token.");
      if (res.status === 400) throw new IphoneEntryError("invalid", String(body?.error ?? "Invalid iPhone request"));
      if (!res.ok || !body || typeof body !== "object") throw new IphoneEntryError("failed", `The v-iphone service answered HTTP ${res.status}.`);
      const voiceStatus = holder === "voice" && operation === "iphone.taskStatus";
      return voiceStatus || operation === "iphone.delegate" ? decodeTaskReply(body) : body;
    },
  };
}
