// Generate a Candidate plan directly from the bytes in the release plan.
import assert from "node:assert/strict";
import fs from "node:fs";
const dir = "lab/candidate/codex-capacity";
const mode = process.argv[2];
assert(["inspect", "test", "live"].includes(mode));
const release = JSON.parse(fs.readFileSync("lab/release-files/codex-capacity/plan.json"));
console.log(
  JSON.stringify(
    {
      ...release,
      support: ["run", "layout", mode].map((m) => dir + "/" + m + ".mjs"),
      command: ["/opt/vlab/node-v22.23.1-linux-x64/bin/node", dir + "/run.mjs", mode],
      user: "lab-db91-parity",
      timeoutSeconds: 390,
    },
    null,
    2,
  ),
);
