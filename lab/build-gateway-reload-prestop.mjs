// node lab/build-gateway-reload-prestop.mjs /path/to/openclaw-versa/dist/server-reload-handlers-*.js
// Use tsdown's exact code. Keep every import (including lazy Gmail chunks) and the
// source-only config cache fix from the verified 9.1 runtime.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const file = "server-reload-handlers-DblQx0j4.js";
export const before = "e566fd2554eb041d632c89fd1aa98fc47147eb27493aeb17d18295a50ff37951";
export const baseline = new URL("./release-files/gateway-self-config-realpath/" + file, import.meta.url);
export const candidate = new URL("./release-files/gateway-reload-prestop/" + file, import.meta.url);
export const sha = (source) => createHash("sha256").update(source).digest("hex");

function span(source, left, right) {
  const offset = source.indexOf(left);
  assert(offset >= 0 && offset === source.lastIndexOf(left), "unexpected anchor: " + left);
  const start = offset + left.length;
  const end = source.indexOf(right, start);
  assert(end >= start && end === source.lastIndexOf(right), "unexpected end: " + right);
  return { start, end, body: source.slice(start, end) };
}

export function buildReloadCandidate(source, compiled) {
  assert.equal(sha(source), before, "reload handler drift: rebase on verified runtime bytes");
  for (const [left, right] of [
    ["accountsStoppedBeforePluginReload.get(channel)?.has(accountId) === true;\n", "\tconst accountFailures = [];"],
    ["} else pluginReloadAborted = true;\n\t\t\t}\n\t\t}\n", "\t\ttry {\n\t\t\tawait commitRuntime();"],
    ["\n\t\t\taccountsStoppedBeforePluginReload,\n", "\t\t\tshouldSkipChannelRestart,\n"],
  ]) {
    const target = span(source, left, right);
    const { body } = span(compiled, left, right);
    assert.notEqual(body, target.body, "expected a patched build");
    assert.doesNotMatch(body, /\bimport\s*\(/u, "do not transplant chunk references");
    source = source.slice(0, target.start) + body + source.slice(target.end);
  }
  return source;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length, 3, "pass one compiled server-reload-handlers chunk");
  const result = buildReloadCandidate(readFileSync(baseline, "utf8"), readFileSync(process.argv[2], "utf8"));
  mkdirSync(new URL(".", candidate), { recursive: true });
  writeFileSync(candidate, result);
  console.log(file, sha(result));
}
