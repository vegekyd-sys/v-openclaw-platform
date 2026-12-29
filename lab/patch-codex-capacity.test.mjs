import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "./patch-codex-capacity.mjs";
import { validateFiles, sha } from "./shared/files.mjs";

const dir = "lab/release-files/codex-capacity";
const plan = JSON.parse(fs.readFileSync(dir + "/plan.json"));
const contents = (f) => fs.readFileSync(f.source, "utf8");
test("only two core and four plugin chunks, matching isolated inputs, syntax and package gates", () => {
  const files = plan.files.map((f) => ({
    ...f,
    content: Buffer.from(contents(f)).toString("base64"),
    after: sha(contents(f)),
  }));
  assert.equal(files.length, 6);
  assert.equal(files.filter((f) => f.target.startsWith("openclaw/dist/")).length, 2);
  assert.equal(
    files.filter((f) => f.target.endsWith("/state-retention.js") && f.before === null).length,
    1,
  );
  validateFiles(fs.realpathSync(dir), files);
  for (const f of files) {
    assert.equal(path.basename(f.target), path.basename(f.source));
    execFileSync(process.execPath, ["--check", "--input-type=module"], { input: contents(f) });
  }
  for (const mode of ["test", "live"]) {
    const candidate = JSON.parse(
      execFileSync(process.execPath, ["lab/candidate/codex-capacity/plan.mjs", mode]),
    );
    assert.deepEqual(candidate.files, plan.files);
    assert.equal(candidate.baseRelease, plan.baseRelease);
    assert.equal(candidate.databases, undefined);
  }
});
test("real registration, doctor and all admission paths preserve shared headroom", () => {
  const source = (name) => contents(plan.files.find((f) => path.basename(f.source) === name));
  const main = source("index.js");
  assert.match(main, /api.registerService\(createCodexRetentionService/);
  assert.match(main, /reservePluginEntries: 512/);
  for (const code of [main, source("doctor-contract-api.js")])
    assert.match(code, /reservePluginEntries: 16/);
  const store = source("plugin-state-store-PhQA2Nhh.js");
  assert.equal(store.match(/reservePluginEntries: params.reservePluginEntries/g).length, 3);
  assert.match(store, /noWait: opts\?\.noWait/);
  assert.match(source("openclaw-agent-db-readonly-wb-jdztx.js"), /behavior.noWait \? 0/);
});
test(
  "compile source against pinned captured bytes and compare exact outputs",
  { skip: !process.env.CAPACITY_VERSA || !process.env.CAPACITY_CODEX },
  () => {
    const files = build(process.env.CAPACITY_VERSA, process.env.CAPACITY_CODEX);
    assert.deepEqual(
      files.map(({ content, ...meta }) => meta),
      plan.files,
    );
    for (const f of files) assert.equal(sha(f.content), sha(contents(f)), f.target);
  },
);
