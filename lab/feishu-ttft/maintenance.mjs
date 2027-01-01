import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "./build.mjs";

export const maintenanceInputs = [
  [
    "session-history-eviction-d5aiCsHS.js",
    "2dce5e13809133fec7c135084d1167aba1a44d2cabf0f3c485bf478a7ba2cbee",
    "session-accessor.sqlite-maintenance-candidates",
  ],
  [
    "disk-budget-BzLS0kmH.js",
    "aa6aaf56f629b42588b905607ec5d0372a97c76c7fa58deb7186a4ebfc9665a4",
    "store-maintenance-preserve",
  ],
];

function span(src, a, b) {
  const i = src.indexOf(a),
    j = src.indexOf(b, i + a.length);
  assert(i >= 0 && j > i && src.indexOf(a, i + 1) === -1, "unexpected block " + a);
  return src.slice(i, j);
}

// Reuse only the selected read path from the fork. The deployed archive
// coordinator, cap ordering, transactional boundaries and writes stay intact.
export function maintenancePatch(base, source, owner, id) {
  const [, before] = maintenanceInputs[id];
  assert.equal(digest(base), before);
  const impl = stripTypeScriptTypes(source, { mode: "strip" });
  if (id === 1) {
    const match = span(impl, "function* matchingAdmissionKeys(", "/** Collects every runtime");
    assert(match.includes("yield* store(") && match.includes("activeIds.has(entry.sessionId)"));
    const old = span(
      base,
      "function collectActiveSessionWorkAdmissionKeys(",
      "/** Collects every runtime",
    );
    return base.replace(old, () =>
      match.replace(
        "export function collectActiveSessionWorkAdmissionKeys",
        "function collectActiveSessionWorkAdmissionKeys",
      ),
    );
  }
  const block = span(
    impl,
    "function readSessionMaintenanceRowCount(",
    "export function readSessionMaintenanceCapCandidates(",
  ).replace(
    "export function selectSessionMaintenanceCandidates",
    "function selectSessionMaintenanceCandidates",
  );
  assert(
    block.includes("shouldRunModelRunPrune(") &&
      block.includes("findSessionMaintenanceAdmissionKeys("),
  );
  const originalFns = span(
    base,
    "function collectSqliteSessionMaintenanceBaseKeys(",
    "function readSessionMaintenanceCapCandidates(",
  );
  const call = span(
    stripTypeScriptTypes(owner, { mode: "strip" }),
    "const { entryCount, preserveKeys, runModelRunPrune, store }",
    "const removalReasons",
  );
  assert(call.includes("selectSessionMaintenanceCandidates("));
  const baseline = span(
    base,
    "const entryCount = readSessionEntryCount(database);",
    "const removalReasons",
  );
  return (
    'import { O as parseAgentSessionKey } from "./session-key-CRjxKW0X.js";\n' +
    base.replace(originalFns, () => block).replace(baseline, () => call)
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, fork, out] = process.argv.slice(2);
  assert(root && fork && out);
  mkdirSync(out, { recursive: true });
  const read = (stem) => readFileSync(join(fork, "src/config/sessions", stem + ".ts"), "utf8");
  const owner = read("session-accessor.sqlite-maintenance");
  for (const [id, [file, before, stem]] of maintenanceInputs.entries()) {
    const src = read(stem),
      result = maintenancePatch(
        readFileSync(join(root, "openclaw/dist", file), "utf8"),
        src,
        owner,
        id,
      );
    writeFileSync(join(out, file), result);
    console.log(
      JSON.stringify({
        file,
        before,
        source: digest(src),
        owner: digest(owner),
        after: digest(result),
      }),
    );
  }
}
