// Bootstrap imports only Node builtins. Never load runtime code in the runner's inherited environment.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fs.realpathSync(path.resolve(".."));
assert.match(root, /\/candidate-tests\/runs\/[^/]+$/);
assert.equal(process.cwd(), path.join(root, "inputs"));
const runtime = path.join(root, "runtime");
assert.equal(fs.realpathSync(process.env.VLAB_CANDIDATE_RUNTIME), runtime);
const home = fs.mkdtempSync(path.join(root, "data", "quota-"));
const state = path.join(home, "state");
for (const d of ["state", "tmp", "workspace", "cache"])
  fs.mkdirSync(path.join(home, d), { mode: 0o700 });
const env = {
  PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
  HOME: home,
  TMPDIR: path.join(home, "tmp"),
  XDG_CACHE_HOME: path.join(home, "cache"),
  OPENCLAW_STATE_DIR: state,
  OPENCLAW_CONFIG_PATH: path.join(state, "openclaw.json"),
  OPENCLAW_HOME: home,
  OPENCLAW_WORKSPACE_DIR: path.join(home, "workspace"),
  VLAB_CANDIDATE_RUNTIME: runtime,
};
fs.writeFileSync(
  env.OPENCLAW_CONFIG_PATH,
  JSON.stringify({
    gateway: { mode: "local" },
    cron: { enabled: false },
    channels: {},
    plugins: { enabled: false },
  }),
  { mode: 0o600 },
);
const mode = process.argv[2];
assert(["inspect", "test", "live"].includes(mode));
if (mode === "live") {
  const key = fs
    .readFileSync("/srv/vlab-production-mirror/labs/instances/db91-parity/secrets.env", "utf8")
    .match(/^(?:export )?DEEPSEEK_API_KEY=(.+)$/m)?.[1]
    .trim()
    .replace(/^["']|["']$/g, "");
  assert(key, "require VLab DeepSeek key");
  env.DEEPSEEK_API_KEY = key;
}
const result = spawnSync(
  process.execPath,
  [path.join(path.dirname(fileURLToPath(import.meta.url)), mode + ".mjs")],
  { env, cwd: home, stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
