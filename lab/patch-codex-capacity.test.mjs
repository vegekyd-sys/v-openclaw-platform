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
// CI has the two captured manifests and the packaged bytes, but no private
// fork checkout. Pin every byte verified in the joint Candidate. When the
// checkout is supplied, additionally verify the output of the source build.
test("every DB91.6 input and published chunk matches the isolated release", () => {
  const expected = {
    "plugin-state-store-PhQA2Nhh.js":
      "ef8fdcfca77a9efc02afe66a923ccd651fa3c924079c27277004e8cd6d6076f3",
    "openclaw-agent-db-readonly-wb-jdztx.js":
      "2fa1612ee13571e2939756f92224a692d67edc806f1f3c0c260a5e1b8bddd94c",
    "doctor-contract-api.js": "b1401a4d6905c3a4325dacfd72db875ec24ab1499fd2b6253f84b157557b5110",
    "session-catalog-yyvTWFOw.js":
      "8e6229f64af765fbcc26d0298207a7f1cc83a0af0204c1ce2ef058b06a987f0e",
    "index.js": "980fa9b82a617f6a0b92342264d78206836283f17656b00a1e322a5464f935a4",
    "state-retention.js": "2ddc4e746abdef242783019191131d3e550e21806466e01fd6345f423bec3edb",
  };
  assert.deepEqual(
    Object.fromEntries(plan.files.map((f) => [path.basename(f.target), sha(contents(f))])),
    expected,
  );
  const oldCodex = JSON.parse(
    fs.readFileSync("release/captured/voice-session-model-20261226.codex/manifest.json"),
  ).files;
  for (const f of plan.files) {
    const name = path.basename(f.target);
    if (f.target.startsWith("npm/")) {
      const before = oldCodex.find((item) => item.path === "./dist/" + name);
      assert.equal(before?.sha256 ?? null, f.before, name);
    } else {
      const base = name.startsWith("plugin-state-")
        ? "lab/fixtures/worker-loop-native-baseline"
        : dir + "/before";
      assert.equal(sha(fs.readFileSync(base + "/" + name)), f.before, name);
    }
  }
});
if (process.env.CAPACITY_VERSA || process.env.CAPACITY_CODEX) {
  test("rebuild from the local fork against pinned captured inputs", () => {
    const files = build(process.env.CAPACITY_VERSA, process.env.CAPACITY_CODEX);
    assert.deepEqual(
      files.map(({ content, ...meta }) => meta),
      plan.files,
    );
    for (const f of files) assert.equal(sha(f.content), sha(contents(f)), f.target);
  });
}
