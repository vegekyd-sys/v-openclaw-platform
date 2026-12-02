import assert from "node:assert/strict";
import test from "node:test";

import { parseArgs, planSwitch } from "./switch-makaron-image-flare.mjs";

const OLD = "/home/openclaw/makaron-openclaw/.openclaw-local/workspace/plugins/makaron-image";
const NEW = "/opt/makaron-image/releases/0.2.0/plugin";
const RESPEAKER = "/home/openclaw/makaron-openclaw/.openclaw-local/workspace/work/v-ha-xiaoai/openclaw-plugin-respeaker-bridge";
const OPTIONS = { fromPlugin: OLD, toPlugin: NEW, respeaker: RESPEAKER };

const config = () => ({
  agents: { defaults: { mediaModels: { image: { primary: "makaron-image/gpt-image-2" } } } },
  plugins: {
    load: { paths: [OLD, "/opt/x/worker", RESPEAKER, "/opt/v-desktop-handoff/plugin"] },
    entries: {
      "makaron-image": { enabled: true, config: { cliPath: "/opt/makaron-cli-0.13.0/lib/node_modules/makaron-cli/bin/makaron.mjs", workspace: "/w" } },
      "respeaker-agent-bridge": { enabled: true, config: { agentId: "makaron" } },
      other: { enabled: true, config: { apiKey: "${OTHER_KEY}" } },
    },
  },
});

test("switches makaron-image and turns respeaker off, keeping everything else", () => {
  const input = config();
  const { config: out, changes } = planSwitch(input, OPTIONS);
  assert.deepEqual(out.plugins.load.paths, [NEW, "/opt/x/worker", "/opt/v-desktop-handoff/plugin"]);
  assert.equal(out.plugins.entries["makaron-image"].config.cliPath, "/opt/makaron-cli-current/lib/node_modules/makaron-cli/bin/makaron.mjs");
  assert.equal(out.plugins.entries["makaron-image"].config.workspace, "/w");
  assert.equal(out.agents.defaults.mediaModels.image.primary, "makaron-image/gpt-image-2.6-flare");
  assert.equal(out.plugins.entries["respeaker-agent-bridge"].enabled, false);
  assert.deepEqual(out.plugins.entries["respeaker-agent-bridge"].config, { agentId: "makaron" });
  assert.equal(out.plugins.entries.other.config.apiKey, "${OTHER_KEY}");
  assert.equal(changes.length, 5);
  assert.equal(input.plugins.load.paths[0], OLD, "input is not modified");
});

test("running it twice changes nothing the second time", () => {
  const once = planSwitch(config(), OPTIONS).config;
  assert.deepEqual(planSwitch(once, OPTIONS).changes, []);
});

test("a config without mediaModels (worker) still switches the plugin", () => {
  const input = config();
  delete input.agents;
  const { config: out, changes } = planSwitch(input, OPTIONS);
  assert.equal(out.plugins.load.paths[0], NEW);
  assert.equal(changes.length, 4);
});

test("refuses unexpected states", () => {
  const missing = config();
  missing.plugins.load.paths = ["/opt/x/worker"];
  assert.throws(() => planSwitch(missing, OPTIONS), /makaron-image path not found/);

  const both = config();
  both.plugins.load.paths.push(NEW);
  assert.throws(() => planSwitch(both, OPTIONS), /both/);

  const foreign = config();
  foreign.agents.defaults.mediaModels.image.primary = "openai/gpt-image-2";
  assert.throws(() => planSwitch(foreign, OPTIONS), /not a makaron-image model/);
});

test("arguments", () => {
  const parsed = parseArgs(["--from-plugin", OLD, "--to-plugin", NEW, "--respeaker", RESPEAKER, "/a.json", "/b.json"]);
  assert.deepEqual(parsed.files, ["/a.json", "/b.json"]);
  assert.equal(parsed.apply, false);
  assert.equal(parsed.options.model, "gpt-image-2.6-flare");
  assert.throws(() => parseArgs(["--from-plugin", "rel", "--to-plugin", NEW, "--respeaker", RESPEAKER, "/a.json"]), /absolute/);
});
