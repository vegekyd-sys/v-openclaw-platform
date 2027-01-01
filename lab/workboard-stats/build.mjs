// Run from platform root with Node 24.1.0 and the openclaw-versa worktree path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
const src = (name) => readFileSync(join(process.argv[2], "extensions/workboard/src", name), "utf8");
const hash = (input) => createHash("sha256").update(input).digest("hex");
const out = "lab/release-files/workboard-stats";
const dir = "lab/workboard-stats";
const files = [];
const support = [dir + "/check.mjs", dir + "/release.json"];
mkdirSync(out, { recursive: true });
function change(input, anchor, replacement) {
  assert.equal(input.split(anchor).length, 2, anchor);
  return input.replace(anchor, () => replacement);
}
function patch(base, file, before, transform) {
  const path = "lab/release-files/" + base + "/" + file;
  const old = readFileSync(path, "utf8");
  assert.equal(hash(old), before);
  const bytes = transform(old);
  const source = out + "/" + file;
  writeFileSync(source, bytes);
  files.push({ source, target: "openclaw/dist/" + file, before, after: hash(bytes) });
  support.push(path);
}
const strip = (ts) => stripTypeScriptTypes(ts, { mode: "transform" }).trim();
function method(file, name) {
  const text = src(file);
  const start = text.indexOf(
    name === "listStatsAggregates" ? "  private statsQueue =" : "  async " + name + "(",
  );
  const end = text.indexOf("\n  }", start);
  assert(start > 0 && end > start);
  return strip("class Methods {\n" + text.slice(start, end + 4) + "\n}")
    .split("\n")
    .slice(1, -1)
    .join("\n");
}
patch(
  "gateway-freeze-20261215",
  "runtime-api-1CCazqtv.js",
  "e70990038bbbde23803025a3353ebcaa1ea9ec08d43c72958f724a3e93e50d49",
  (old) => {
    const anchor = "listBoardAggregates: async () => await store.listBoardAggregates(),";
    const tracker = src("store-change-tracker.ts").split(anchor)[1].split("\n    };")[0].trim();
    assert(tracker.startsWith("...(store.listStatsAggregates"));
    const start = old.indexOf("\tasync stats(");
    const end = old.indexOf("\n\tasync get(id)", start);
    assert(start > 0 && end > start);
    return change(
      change(old, anchor, anchor + "\n" + tracker),
      old.slice(start, end),
      method("store-core.ts", "stats"),
    );
  },
);
patch(
  "workboard-sweep-io",
  "sqlite-store-CH-caj1l.js",
  "57211f874e6e7bf698d251012550fdcdf41137074cbc0cb59a3e6d7a93e1eece",
  (old) => {
    const helper = strip(src("workboard-sweep-reader.ts")).replaceAll(
      "export async function",
      "async function",
    );
    const anchor = "\tasync listBoardAggregates()";
    const start = old.indexOf("import {lookupWorkboardSnapshot}");
    assert(start > 0);
    return (
      helper +
      "\n\n" +
      change(
        old.slice(start),
        anchor,
        method("sqlite-store.ts", "listStatsAggregates") + "\n" + anchor,
      )
    );
  },
);
const worker = "workboard-sweep-reader.worker.mjs";
patch(
  "workboard-sweep-io",
  worker,
  "116270c42a49600f95d5c453803d783396102a6fbe6010adca82c4b272dec20a",
  () => src(worker),
);
const save = (name, plan) =>
  writeFileSync(dir + "/" + name + ".json", JSON.stringify(plan, null, 2) + "\n");
save("release", { files });
save("candidate", {
  support,
  databases: [],
  user: "lab-db91-parity",
  timeoutSeconds: 180,
  command: [
    "/bin/sh",
    "-ec",
    'private=$(mktemp -d "$VLAB_CANDIDATE_DATA/stats.XXXXXX"); echo "{}" > "$private/openclaw.json"; exec env -i HOME="$private" OPENCLAW_STATE_DIR="$private" OPENCLAW_CONFIG_PATH="$private/openclaw.json" VLAB_CANDIDATE_RUNTIME="$VLAB_CANDIDATE_RUNTIME" /opt/vlab/node-v22.23.1-linux-x64/bin/node --expose-gc lab/workboard-stats/check.mjs',
  ],
  files,
});
