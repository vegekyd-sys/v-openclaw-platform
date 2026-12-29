import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const r = process.env.VLAB_CANDIDATE_RUNTIME;
const d = r + "/openclaw/dist";
console.log("isolated", process.env.OPENCLAW_STATE_DIR, process.version);
for (const name of [
  "sqlite-runtime",
  "plugin-state-store-runtime",
  "state-paths",
  "agent-runtime",
]) {
  const sdk = await import(d + "/plugin-sdk/" + name + ".js");
  console.log(
    name,
    Object.keys(sdk).filter((k) =>
      /openNodeSqlite|OpenClawAgentDatabase|OpenClawAgentSqlite|createPluginState|resolveStateDir|resolveDefaultAgentId/.test(
        k,
      ),
    ),
  );
}
const proj = r + "/npm/projects/";
for (const p of fs.readdirSync(proj).filter((x) => x.startsWith("openclaw-codex-"))) {
  const dir = proj + p + "/node_modules/@openclaw/codex";
  if (!fs.existsSync(dir + "/dist/index.js")) continue;
  console.log("codex", p, fs.realpathSync(dir), fs.readdirSync(dir));
  for (const rel of [
    "node_modules/openclaw",
    "../../openclaw",
    "../../.bin/codex",
    "../../../node_modules/openclaw",
  ])
    if (fs.existsSync(dir + "/" + rel)) console.log(rel, fs.realpathSync(dir + "/" + rel));
  console.log(
    createHash("sha256")
      .update(fs.readFileSync(dir + "/dist/index.js"))
      .digest("hex"),
  );
}
console.log("openclaw", fs.realpathSync(r + "/openclaw"));
