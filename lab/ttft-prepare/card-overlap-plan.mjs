// Read the exact 23-file manifest of the combined candidate. This fixture
// changes a single file in G and leaves registration, model and tools alone.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { plan, environment } from "./plan.mjs";
import { buildCardOverlap, original } from "./card-overlap.mjs";
import { sha } from "./build.mjs";

const [version, round] = process.argv.slice(2);
assert(["F", "G"].includes(version) && ["1", "2", "3"].includes(round));
const manifest = new URL("./card-overlap-files.json", import.meta.url);
const files = JSON.parse(readFileSync(manifest, "utf8"));
assert.equal(
  sha(JSON.stringify(files)),
  "f8d9fbddbd10ec11f4f522030509294eff34b80852fdee3cecdfddeeadfa4d87",
);
for (const f of files) assert.equal(sha(readFileSync(f.source)), f.after, f.source);
const runtime = (f) => sha(readFileSync("apps/v-antigravity/plugin/" + f + ".js"));
assert.equal(
  runtime("runtime"),
  "c00a6efec906c916b3b5f99c14cd5b6f9dcf08ff3d0383f0579894cfa7ff2e58",
);
assert.equal(
  runtime("backend"),
  "630cb99e6fedee6abec907f4cdd8e3a9984642365ba876d787f5403aa043d9c6",
);

const scenario = { 1: "short", 2: "qa", 3: "long" }[round];
const args = [scenario, round === "3" ? 4 : 7, 130 + Number(round)];
// Reuse the ordinary fixture support set without installing any other overlay.
const p = plan("neon", "A", ...args);
assert.equal(p.files.length, 0);
p.support.push("lab/ttft-prepare/card-overlap-fixture.mjs");
p.env = {
  ...environment("neon", "C", ...args),
  CARD_APPLY: round === "1" ? "early" : "late",
  CARD_OVERLAP: version,
};
if (version === "G") {
  const f = files.find((x) => x.after === original);
  const patched = buildCardOverlap(readFileSync(f.source, "utf8"));
  mkdirSync("tmp/overlap", { recursive: true });
  f.source = "tmp/overlap/monitor-" + sha(patched) + ".js";
  if (existsSync(f.source)) assert.equal(readFileSync(f.source, "utf8"), patched);
  else writeFileSync(f.source, patched, { flag: "wx" });
}
p.files = files.map(({ source, target, before }) => ({ source, target, before }));
assert.equal(p.files.length, 23);
assert(p.user === "lab-db91-parity" && !p.databases.length && !p.env.ISC_ALLOW_LIVE_FEISHU);
assert.equal(p.env.ISC_FEISHU_MODE, "mock");
console.log(JSON.stringify(p, null, 2));
