// Candidate test: makaron-image 0.2.0 on the real 9.1 runtime, without a Gateway.
//
// `openclaw infer image generate|edit --local` loads the configured plugins in-process and calls
// the image generation provider, the same provider the agent's image_generate tool uses. The
// makaron CLI is replaced by a fake that records its argv (after the script path) and writes a 1x1 PNG, so the test proves
// what the plugin asks makaron-cli for (model, input image) without spending Makaron credits:
//   1. default model (mediaModels.image.primary = makaron-image/gpt-image-2.6-flare) -> --image-model gpt-image-2.6-flare
//   2. --model makaron-image/gpt-image-2 (older configs) -> still Flare
//   3. --model makaron-image/seedream-5.5 -> seedream-5.5
//   4. edit with an input image -> --image <file>
//   5. the CLI failing (e.g. no credits) -> the command fails and shows the CLI's message
// The plugin is loaded from a copy of apps/makaron-image/plugin, with the SDK import resolved by
// the 9.1 loader (the old plugin imported it from /opt/openclaw-2026.7.1).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
assert(runtime && configPath, "run inside vlab.mjs candidate");
const dist = path.join(runtime, "openclaw", "dist");

function findRepoFile(rel) {
  for (const base of [process.cwd(), path.dirname(new URL(import.meta.url).pathname), path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..")]) {
    const file = path.join(base, rel);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(`support file not found: ${rel}`);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "mkimg-"));
const pluginDir = path.join(work, "makaron-image");
for (const rel of ["index.js", "openclaw.plugin.json", "package.json", "core/model.js"]) {
  const target = path.join(pluginDir, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(findRepoFile(path.join("apps/makaron-image/plugin", rel)), target);
}

const calls = path.join(work, "calls.jsonl");
const fakeCli = path.join(work, "fake-makaron.mjs");
const PNG_1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
fs.writeFileSync(fakeCli, `import fs from "node:fs";
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv, cwd: process.cwd() }) + "\\n");
if (argv.at(-1).includes("FAILME")) { process.stderr.write("MCP tool failed: Insufficient credits. Need 6, have 0.\\n"); process.exit(1); }
const out = "makaron-output-" + Date.now() + ".png";
fs.writeFileSync(out, Buffer.from(${JSON.stringify(PNG_1x1)}, "base64"));
console.log(out);
`);

const workspace = path.join(work, "ws");
fs.mkdirSync(workspace, { recursive: true });
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
config.plugins ??= {};
config.plugins.load ??= {};
config.plugins.load.paths = [...(config.plugins.load.paths ?? []).filter((p) => !/makaron-image|respeaker/u.test(p)), pluginDir];
config.plugins.entries ??= {};
config.plugins.entries["makaron-image"] = { enabled: true, config: { command: process.execPath, cliPath: fakeCli, workspace } };
if (config.plugins.entries["respeaker-agent-bridge"]) config.plugins.entries["respeaker-agent-bridge"].enabled = false;
config.agents ??= {};
config.agents.defaults ??= {};
config.agents.defaults.mediaModels = { ...(config.agents.defaults.mediaModels ?? {}), image: { primary: "makaron-image/gpt-image-2.6-flare" } };
config.cron = { ...(config.cron ?? {}), enabled: false };
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

// The plugin only checks that a Makaron login exists; the fake CLI never uses it.
const env = { ...process.env, MAKARON_API_KEY: "candidate-fake", TMPDIR: work, XDG_CACHE_HOME: path.join(work, "cache") };
const readCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const summary = { pluginDir, runs: [] };

function infer(name, args) {
  const before = readCalls().length;
  const started = Date.now();
  const result = spawnSync(process.execPath, [path.join(dist, "index.js"), "infer", "image", ...args, ...LOCAL, ...JSON_FLAG], { env, encoding: "utf8", timeout: 240_000 });
  const newCalls = readCalls().slice(before);
  const run = { name, status: result.status, ms: Date.now() - started, argv: newCalls.map((c) => c.argv.slice(0, -1)), stdoutTail: result.stdout.slice(-600), stderrTail: result.stderr.slice(-600) };
  summary.runs.push(run);
  console.log(`--- ${name}: exit ${result.status} in ${run.ms} ms; cli argv: ${JSON.stringify(run.argv)}`);
  return { ...run, stdout: result.stdout, stderr: result.stderr };
}

const genHelp = spawnSync(process.execPath, [path.join(dist, "index.js"), "infer", "image", "generate", "--help"], { env, encoding: "utf8" }).stdout;
console.log(genHelp);
// Run in-process when the CLI offers a switch for it; otherwise it runs locally by default.
const LOCAL = /--local\b/u.test(genHelp) ? ["--local"] : [];
const JSON_FLAG = /--json\b/u.test(genHelp) ? ["--json"] : [];

const out = (n) => path.join(work, `out-${n}.png`);
try {
  const r1 = infer("default model", ["generate", "--prompt", "a red apple on a white table", "--output", out(1)]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.deepEqual(r1.argv, [["edit", "--image-model", "gpt-image-2.6-flare"]]);
  assert(fs.existsSync(out(1)) || /out-1/u.test(r1.stdout), "image written");

  const r2 = infer("legacy gpt-image-2", ["generate", "--model", "makaron-image/gpt-image-2", "--prompt", "a blue cup", "--output", out(2)]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.argv[0][2], "gpt-image-2.6-flare");

  const r3 = infer("seedream-5.5", ["generate", "--model", "makaron-image/seedream-5.5", "--prompt", "a green leaf", "--output", out(3)]);
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal(r3.argv[0][2], "seedream-5.5");

  const input = path.join(work, "input.png");
  fs.writeFileSync(input, Buffer.from(PNG_1x1, "base64"));
  const r4 = infer("edit with input image", ["edit", "--file", input, "--prompt", "make it warmer", "--output", out(4)]);
  if (/unknown command|error: unknown/iu.test(r4.stderr)) {
    summary.editSkipped = "this 9.1 CLI has no `infer image edit`";
  } else {
    assert.equal(r4.status, 0, r4.stderr);
    assert.equal(r4.argv[0][2], "gpt-image-2.6-flare");
    assert.equal(r4.argv[0][3], "--image");
  }

  const r5 = infer("cli failure", ["generate", "--prompt", "FAILME", "--output", out(5)]);
  assert.notEqual(r5.status, 0, "a failing CLI must fail the request");
  assert.match(`${r5.stdout}\n${r5.stderr}`, /Insufficient credits/u);

  summary.ok = true;
} finally {
  console.log(JSON.stringify(summary, null, 2));
  fs.rmSync(work, { recursive: true, force: true });
}
