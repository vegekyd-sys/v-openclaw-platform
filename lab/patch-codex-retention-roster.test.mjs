import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { sha, validateFiles } from "./shared/files.mjs";
import fs from "node:fs";
import { test } from "node:test";
import { baseline, before, folder, plan, signature } from "./patch-codex-retention-roster.mjs";

const old = fs.readFileSync(baseline, "utf8");
const next = fs.readFileSync(plan.files[0].source, "utf8");

test("only the registered background service changes in the installed Codex plugin", () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(folder + "/plan.json", "utf8")), plan);
  assert.equal(sha(old), before);
  assert.equal(plan.files.length, 1);
  validateFiles(fs.realpathSync(folder), [
    { ...plan.files[0], content: Buffer.from(next).toString("base64"), after: sha(next) },
  ]);
  const [prefix, previous] = old.split(signature);
  assert.ok(previous.includes("resolveDefaultAgentId(ctx.config)"));
  assert.equal(next.split(signature).length, 2);
  assert.equal(next.split(signature)[0], prefix);
  assert.equal(sha(next), "c27d988167f2bcbe4f0df7251b55ad234a270359de333d0b15a8913723b778c9");
  execFileSync(process.execPath, ["--check", "--input-type=module"], { input: next });
});
test("use configured owners and the existing capped stdio discovery without implicit agent selection", () => {
  const service = next.split(signature)[1];
  assert.doesNotMatch(service, /resolveDefaultAgentId/);
  assert.match(service, /listAgentIds\(ctx.config\)/);
  assert.match(service, /resolveCodexCatalogHomes\(\{/);
  assert.match(service, /if \(home.localSessionsRoot\)/);
  assert.match(service, /roots.set\(home.sourceHomeId, home.localSessionsRoot\)/);
  assert.match(service, /transport === "stdio"\) \{\s*break;/);
  assert.match(service, /return roots;/);
});
