// Insert the slice loop from the reviewed TypeScript, keeping DB91's import aliases.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const name = "task-registry-B4-CJZk7.js";
const source = "lab/release-files/task-page-slices/" + name;
const hash = (s) => createHash("sha256").update(s).digest("hex");
const base = readFileSync("lab/release-files/registry-lazy-first-turn/" + name, "utf8");
const before = hash(base);
assert.equal(before, "7d1871ccd23f833d37e4f2e4ab3d1abfdfb72423c87246ff0f470348f3a40bf0");
const ts = readFileSync(join(process.argv[2], "src/tasks/task-registry-query.ts"), "utf8");
const slice = ts.match(/^    let scannedCount = 0;[^]*?(?=^      matchingCount \+= 1;)/m)?.[0];
assert(slice?.includes("sliceHasCandidate"));
const code = base.replace(
  /^\t\tlet scannedCount = 0;[^]*?(?=^\t\t\tmatchingCount \+= 1;)/m,
  slice
    .replace("await yieldToEventLoop()", "await setImmediate()")
    .replace(/^(?:  )+/gm, (s) => "\t".repeat(s.length / 2)),
);
assert.notEqual(code, base);
mkdirSync("lab/release-files/task-page-slices", { recursive: true });
writeFileSync(source, code);
const files = [{ source, target: "openclaw/dist/" + name, before, after: hash(code) }];
writeFileSync("lab/task-page-slices/release.json", JSON.stringify({ files }, null, 2) + "\n");
