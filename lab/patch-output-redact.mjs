import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export const name = "redact-Df68iObN.js";
export const before = "6b7568235802054e23885faefc400b98bfe686703e5c83a49c4eb151f2501099";
export const hash = data => createHash("sha256").update(data).digest("hex");

// Start once per maximal run. The two character classes are disjoint, so the
// first splice run followed by a key character is the only one we need to test.
// Do NOT split on newline: it is a control character and can hide a key.
export function patch(source) {
  const lines = source.split("\n");
  const i = lines.findIndex(s => s.includes('String.raw`%[0-9A-Fa-f]{2}[A-Za-z0-9_%.-]*='));
  assert(i > 0 && lines[i+1].includes("FORM_BODY_KEY_INVISIBLE_CHARS"));
  const k = '[A-Za-z0-9_%.-]';
  const s = '[${FORM_BODY_KEY_INVISIBLE_CHARS}+]';
  const run = '[A-Za-z0-9_%.\\-${FORM_BODY_KEY_INVISIBLE_CHARS}+]';
  const format = (j, pattern) => lines[j].split("`")[0] + "`" + pattern + lines[j].slice(lines[j].lastIndexOf("`"));
  lines[i] = format(i, `(?<!${k})(?=${k}*%[0-9A-Fa-f]{2})${k}*=`);
  lines[i+1] = format(i+1, `(?<!${run})${k}*${s}+${k}${run}*=`);
  return lines.join("\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  const source = readFileSync(input, "utf8");
  assert.equal(hash(source), before);
  writeFileSync(output, patch(source), {flag:"wx"});
}
