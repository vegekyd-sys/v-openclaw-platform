import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { PLUGIN_DIST } from "./patch-codex-process-inspection-budget.mjs";

export const folder = "lab/release-files/codex-retention-roster";
export const baseline = "lab/release-files/codex-capacity/index.js";
export const before = "980fa9b82a617f6a0b92342264d78206836283f17656b00a1e322a5464f935a4";
export const signature = "function createCodexRetentionService(";
export const plan = {
  baseRelease: "phone-worker-db91-1229-v1",
  files: [{ target: PLUGIN_DIST + "/index.js", source: folder + "/index.js", before }],
};

// Only the final, previously appended background service changes.
export function build(versa) {
  const old = fs.readFileSync(baseline, "utf8");
  assert.equal(createHash("sha256").update(old).digest("hex"), before);
  const source = fs.readFileSync(
    path.join(versa, "extensions/codex/src/app-server/state-retention-service.ts"),
    "utf8",
  );
  const compiled = stripTypeScriptTypes(source, { mode: "transform" }).trim();
  assert.equal(old.split(signature).length, 2);
  assert.equal(compiled.split(signature).length, 2);
  const service = compiled.slice(compiled.indexOf(signature));
  assert.equal(service.indexOf("\n}"), service.length - 2);
  assert.equal(service.split("../session-catalog-homes.js").length, 2);
  return (
    old.slice(0, old.indexOf(signature)) +
    service.replace("../session-catalog-homes.js", "./session-catalog-yyvTWFOw.js") +
    "\n"
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert(process.argv[2], "Pass the tested openclaw-versa checkout");
  const output = build(process.argv[2]);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(plan.files[0].source, output);
  fs.writeFileSync(folder + "/plan.json", JSON.stringify(plan, null, 2) + "\n");
}
