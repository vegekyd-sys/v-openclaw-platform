import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const monitor =
  "npm/projects/openclaw-feishu-dc69f44688__openclaw-generation__g-f7df18f5e5ab9a05/node_modules/@openclaw/feishu/dist/monitor.account-WFdlCDhR.js";
export const baseline = "4fbf250f73d0f11da6452ec90fc57d749f9b0cbc0f3b60897fb6822d3f149b46";
export const digest = (data) => createHash("sha256").update(data).digest("hex");
function once(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, "candidate anchor drift: " + anchor.slice(0, 65));
  return source.replace(anchor, () => replacement);
}
function part(source, from, to) {
  const i = source.indexOf(from),
    j = source.indexOf(to, i + from.length);
  assert(i >= 0 && j > i && source.indexOf(from, i + 1) === -1, "source boundary drift: " + from);
  return source.slice(i, j);
}

// The fork's TypeScript is the source of the batch protocol. Keep the deployed
// ask-user, task, iPhone, precreation and image handling on top of that code.
export function buildBatch(base, source, api) {
  assert.equal(digest(base), baseline, "recheck the active Feishu build");
  const impl = stripTypeScriptTypes(source, { mode: "strip" });
  const responseApi = part(
    stripTypeScriptTypes(api, { mode: "strip" }),
    "export class CardKitRejection",
    "export async function getToken(",
  ).replaceAll("export ", "");
  const method = part(impl, "async tryBatchClose(", "async closeWithResult(")
    .trim()
    .replaceAll("startCardPhase(", "ocCardPhaseStart(")
    .replaceAll("FEISHU_HTTP_TIMEOUT_MS", "3e4");
  assert(method.includes("batch_update") && method.includes("partial_update_setting"));
  const close = part(impl, "async closeWithResult(", "// A failed final rewrite");
  const fast = part(close + "// end", "const batchOutcome =", "// end").trim();
  const safe = once(
    fast,
    "finalText !== undefined",
    "options?.batchFinal && finalText !== undefined",
  );
  const check = "  async closeWithResult(finalText, options) {";
  const before = "\t\tlet visibleContentSent = Boolean(this.state.sentText.trim());";
  const call = "streamingToClose.closeWithResult(text, { note: finalNote })";
  let out = once(base, check, "  " + method + "\n" + check);
  const oldApi = part(
    out,
    "async function assertSuccessfulCardKitResponse(",
    "async function getToken(",
  );
  out = once(out, oldApi, responseApi);
  const replaceStart = "async replaceCardContent(text, onError) {";
  const deployedWrite = part(out, replaceStart, "clearFlushTimer() {");
  const guardedWrite = once(
    once(
      once(deployedWrite, "await getToken(this.creds,", "await getCardWriteToken(this.creds,"),
      "await release();",
      'await release().catch(() => this.log?.("CardKit body cleanup failed"));',
    ),
    "onError?.(error);",
    'onError?.(error ?? new Error("CardKit body acknowledgement failed"));',
  );
  out = once(out, deployedWrite, guardedWrite);
  out = once(out, before, "\t\t" + safe + "\n" + before);
  out = once(
    out,
    call,
    `streamingToClose.closeWithResult(text, {
                note: finalNote,
                batchFinal: !vFinalDelivery && !params.boundTaskPresentation &&
                  !streamingToClose.vAskAttached && !vModelCardShownCount &&
                  !vTaskLine?.inserted && !vTaskLine?.lineActive && !vTaskLine?.writtenLine
              })`,
  );
  // The deployed card also normalizes image links and always replaces its
  // element. Preserve that path, adapting only the acknowledgement contract.
  out = once(
    out,
    "const acceptedText = this.state.sentText;",
    part(impl, "const bodyUncertain =", "this.state.sequence += 1;").trim(),
  );
  out = once(
    out,
    "summary: { content: truncateSummary(acceptedText) }",
    "...(acceptedText !== undefined ? { summary: { content: truncateSummary(acceptedText) } } : {})",
  );
  out = once(
    out,
    "...visibleContentSent ? { content: finalState.sentText } : {}",
    "...(visibleContentSent && acceptedText !== undefined ? { content: acceptedText } : {})",
  );
  return out;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, fork, dest] = process.argv.slice(2);
  assert(root && fork && dest, "build.mjs <runtime root> <fork root> <output file>");
  const raw = readFileSync(join(root, monitor), "utf8");
  const src = readFileSync(join(fork, "extensions/feishu/src/streaming-card.ts"), "utf8");
  const api = readFileSync(join(fork, "extensions/feishu/src/streaming-card-api.ts"), "utf8");
  const result = buildBatch(raw, src, api);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, result);
  console.log(
    JSON.stringify({
      before: baseline,
      source: digest(src),
      api: digest(api),
      after: digest(result),
    }),
  );
}
