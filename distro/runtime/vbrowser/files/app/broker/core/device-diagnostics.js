import fs from "node:fs";
import path from "node:path";

// Device diagnostics frames ({type: "diag"}, extension 0.3.2+) never reach the relay.
// While `<state dir>/vbrowser-device-diag.enabled` exists they are appended,
// sanitized, to `<state dir>/vbrowser-device-diag/<UTC date>.jsonl`.
const NUMBERS = ["totalMs", "queuedMs", "chromeMs", "buffered", "lagMs", "eventsPerSecond", "eventBytesPerSecond"];
const METHOD = /^[A-Za-z]{1,40}\.[A-Za-z]{1,60}$/;

export function sanitizeDeviceDiagnostic(message) {
  if (message?.kind !== "slow-command" && message?.kind !== "health") return null;
  const out = { kind: message.kind };
  if (message.kind === "slow-command") {
    out.method = METHOD.test(String(message.method)) ? message.method : "unknown";
    out.child = message.child === true;
    out.ok = message.ok === true;
  }
  for (const key of NUMBERS) {
    if (Number.isFinite(message[key])) out[key] = Math.max(0, Math.round(message[key]));
  }
  return out;
}

const COMMAND = /^[A-Za-z]{1,30}(?::[A-Za-z]{1,40}\.[A-Za-z]{1,60})?$/;

// The Broker's own transport samples (server.js diagnose): the Broker <-> device leg.
export function sanitizeTransportSample(sample) {
  const command = COMMAND.test(String(sample?.kind)) ? sample.kind : "unknown";
  if (sample?.stage === "command-result" && sample.elapsedMs >= 2_000) {
    return { kind: "broker-slow-command", command, elapsedMs: Math.round(sample.elapsedMs), requestBytes: sample.requestBytes, responseBytes: sample.responseBytes, error: sample.error === true };
  }
  if (sample?.stage === "command-send" && (sample.bufferedBytes >= 65_536 || sample.requestBytes >= 32_768)) {
    return { kind: "broker-send", command, requestBytes: sample.requestBytes, bufferedBytes: sample.bufferedBytes };
  }
  return null;
}

export function createDeviceDiagnosticsLog({ stateDir, now = () => Date.now() }) {
  const flag = stateDir ? path.join(stateDir, "vbrowser-device-diag.enabled") : null;
  const dir = stateDir ? path.join(stateDir, "vbrowser-device-diag") : null;
  let enabled = false;
  let checkedAt = -Infinity;
  const isOn = (at) => {
    if (!flag) return false;
    if (at - checkedAt > 3_000) {
      checkedAt = at;
      try { enabled = fs.existsSync(flag); } catch { enabled = false; }
    }
    return enabled;
  };
  const write = (at, deviceId, clean) => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        path.join(dir, `${new Date(at).toISOString().slice(0, 10)}.jsonl`),
        `${JSON.stringify({ t: at, device: String(deviceId ?? "").slice(0, 8), ...clean })}\n`,
      );
      return true;
    } catch {
      return false;
    }
  };
  return {
    recordTransport(sample) {
      const at = now();
      if (!isOn(at)) return false;
      const clean = sanitizeTransportSample(sample);
      return clean ? write(at, sample.deviceId, clean) : false;
    },
    record(deviceId, message) {
      if (!flag) return false;
      const at = now();
      if (!isOn(at)) return false;
      const clean = sanitizeDeviceDiagnostic(message);
      if (!clean) return false;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(
          path.join(dir, `${new Date(at).toISOString().slice(0, 10)}.jsonl`),
          `${JSON.stringify({ t: at, device: String(deviceId).slice(0, 8), ...clean })}\n`,
        );
      } catch {
        return false;
      }
      return true;
    },
  };
}
