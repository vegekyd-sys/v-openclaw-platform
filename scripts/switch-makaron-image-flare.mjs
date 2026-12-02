#!/usr/bin/env node
// One-time config switch for the next Gateway restart (run only while the Gateway is stopped,
// e.g. `v-self-restart --while-stopped`): plugins.* must never be written on a running Gateway.
//
// For each config file given (main openclaw.json and the worker's worker-openclaw.json):
//   - makaron-image: load path  <from-plugin>  ->  <to-plugin>
//                    plugins.entries.makaron-image.config.cliPath -> <cli>
//                    agents.defaults.mediaModels.image.primary     -> makaron-image/<model>
//   - respeaker-agent-bridge: drop its load path and set enabled=false (the directory stays;
//     deleting a configured plugin directory breaks config validation).
//
// Usage:
//   node switch-makaron-image-flare.mjs --from-plugin <dir> --to-plugin <dir> --respeaker <dir> \
//     [--cli <path>] [--model <id>] [--apply] <config.json>...
// Without --apply it prints the plan and writes nothing. With --apply each file is backed up
// next to itself (<file>.before-makaron-flare-<stamp>) and replaced atomically, keeping owner and mode.
import { chmodSync, chownSync, copyFileSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULTS = Object.freeze({
  cli: "/opt/makaron-cli-current/lib/node_modules/makaron-cli/bin/makaron.mjs",
  model: "gpt-image-2.6-flare",
});

/** Returns { config, changes } without touching the input object. */
export function planSwitch(input, { fromPlugin, toPlugin, respeaker, cli = DEFAULTS.cli, model = DEFAULTS.model }) {
  const config = structuredClone(input);
  const changes = [];
  const paths = config?.plugins?.load?.paths;
  if (!Array.isArray(paths)) throw new Error("plugins.load.paths must be an array");

  const fromIndex = paths.indexOf(fromPlugin);
  if (fromIndex >= 0) {
    if (paths.includes(toPlugin)) throw new Error(`both ${fromPlugin} and ${toPlugin} are configured`);
    paths[fromIndex] = toPlugin;
    changes.push(`plugins.load.paths: ${fromPlugin} -> ${toPlugin}`);
  } else if (!paths.includes(toPlugin)) {
    throw new Error(`makaron-image path not found: neither ${fromPlugin} nor ${toPlugin}`);
  }

  const makaron = config.plugins.entries?.["makaron-image"];
  if (!makaron) throw new Error("plugins.entries.makaron-image is missing");
  makaron.config ??= {};
  if (makaron.config.cliPath !== cli) {
    changes.push(`plugins.entries.makaron-image.config.cliPath: ${makaron.config.cliPath ?? "(default)"} -> ${cli}`);
    makaron.config.cliPath = cli;
  }

  const image = config.agents?.defaults?.mediaModels?.image;
  const primary = `makaron-image/${model}`;
  if (image && image.primary !== primary) {
    if (!String(image.primary ?? "").startsWith("makaron-image/")) {
      throw new Error(`mediaModels.image.primary is ${image.primary}, not a makaron-image model; refusing to change it`);
    }
    changes.push(`agents.defaults.mediaModels.image.primary: ${image.primary} -> ${primary}`);
    image.primary = primary;
  }

  const respeakerIndex = paths.indexOf(respeaker);
  if (respeakerIndex >= 0) {
    paths.splice(respeakerIndex, 1);
    changes.push(`plugins.load.paths: removed ${respeaker}`);
  }
  const bridge = config.plugins.entries?.["respeaker-agent-bridge"];
  if (bridge && bridge.enabled !== false) {
    bridge.enabled = false;
    changes.push("plugins.entries.respeaker-agent-bridge.enabled: true -> false");
  }
  return { config, changes };
}

const VALUED = ["--from-plugin", "--to-plugin", "--respeaker", "--cli", "--model"];

export function parseArgs(argv) {
  const get = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const options = {
    fromPlugin: get("--from-plugin"),
    toPlugin: get("--to-plugin"),
    respeaker: get("--respeaker"),
    cli: get("--cli") ?? DEFAULTS.cli,
    model: get("--model") ?? DEFAULTS.model,
  };
  for (const [name, flag] of [["fromPlugin", "--from-plugin"], ["toPlugin", "--to-plugin"], ["respeaker", "--respeaker"], ["cli", "--cli"]]) {
    if (!options[name]) throw new Error(`${flag} is required`);
    if (!isAbsolute(options[name])) throw new Error(`${flag} must be an absolute path`);
  }
  const files = argv.filter((arg, i) => !arg.startsWith("--") && !VALUED.includes(argv[i - 1]));
  if (files.length === 0) throw new Error("no config files given");
  return { options, files, apply: argv.includes("--apply") };
}

function main(argv) {
  const { options, files, apply } = parseArgs(argv);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
  // Plan every file first, so a problem in the second file leaves the first one untouched.
  const plans = files.map((file) => ({ file, ...planSwitch(JSON.parse(readFileSync(file, "utf8")), options) }));
  for (const { file, config, changes } of plans) {
    console.log(`${file}: ${changes.length ? "" : "already switched"}`);
    for (const change of changes) console.log(`  ${change}`);
    if (!apply || changes.length === 0) continue;
    const stat = statSync(file);
    const backup = `${file}.before-makaron-flare-${stamp}`;
    copyFileSync(file, backup);
    const temp = `${file}.tmp-${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: stat.mode & 0o777 });
    try {
      chownSync(temp, stat.uid, stat.gid);
    } catch {
      // Not root: the file already has this user's ownership.
    }
    chmodSync(temp, stat.mode & 0o777);
    renameSync(temp, file);
    console.log(`  written; backup ${backup}`);
  }
  if (!apply) console.log("dry run: nothing written (add --apply while the Gateway is stopped)");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
