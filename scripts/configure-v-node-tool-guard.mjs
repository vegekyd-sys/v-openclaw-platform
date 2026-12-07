#!/usr/bin/env node
// Turn the v-node-tool-guard plugin (apps/v-node-tool-guard/plugin) on or off in BOTH configs
// the Gateway runs with: the main openclaw.json and the Worker's worker-openclaw.json (Worker
// turns execute their tools in the Worker process, so the guard must load there too).
// docs/node-mcp-zero-restart-20261207.md. Same contract as configure-v-meeting-bridge.mjs:
//
//   node configure-v-node-tool-guard.mjs plan             what apply and revert would change; changes nothing
//   node configure-v-node-tool-guard.mjs apply            in each config: plugins.load.paths, plugins.allow,
//                                                         plugins.entries["v-node-tool-guard"] = {enabled:true, config:{owners, policyFile, allNodeTools:true}};
//                                                         and the policy file, if it does not exist yet
//   node configure-v-node-tool-guard.mjs revert           enabled:false, path out of plugins.load.paths, id out of plugins.allow (both configs)
//   node configure-v-node-tool-guard.mjs revert --undo F  the exact bytes apply replaced, both configs
//
// Options: --config FILE  --worker-config FILE  --plugin-dir DIR  --policy-file FILE  --unit NAME|none  --undo-dir DIR
//
// owners are the config's own commands.ownerAllowFrom ("feishu:ou_…", one per channel), so the
// open_id of Tianyi in each Feishu app (V - Makaron, V - Lab) never has to be typed or committed.
// The policy file starts as INITIAL_POLICY (Tianyi, 2026-12-07): v_map is for everyone (group
// members and Public voice visitors too), but only a direct tools.invoke may send the caller's
// position (`at`, `details`; PR #761) - that rule is about privacy, not permission. Every other
// node tool stays owner only (personal devices such as an iPhone rely on it). Later policy edits go
// to that file and need no restart (the guard re-reads it by mtime).
//
// apply and revert refuse while the Gateway runs: a write to plugins.* under a running Gateway
// reloads plugins (and may close the Worker pool: memory config-hot-reload-kills-worker-pool).
// On V they run inside the one restart of the release:
//
//   node scripts/promote-to-v.mjs --release <id> --name <name> --owner <o> --apply      # files only, no restart
//   sudo v-self-restart --reason "node tool guard: activate" --requested-by release \
//     --if-busy abort --idle-timeout 3600 --delay 0 \
//     --while-stopped "/opt/node-v22.23.1/bin/node /opt/v-sentinel/configure-v-node-tool-guard.mjs apply"
//
// v-self-restart passes V_SELF_RESTART_CONFIG and V_SELF_RESTART_WORKER_CONFIG, backs both files
// up, validates them after the command and restores them byte for byte if the start fails.
// Every write here also saves its own undo file in --undo-dir (default /var/backups/v-config).
// Nothing secret is printed: only plugins.load.paths, plugins.allow and this plugin's entry.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PLUGIN_ID = "v-node-tool-guard";
export const TOOL = "configure-v-node-tool-guard";
export const UNDO_DIR = "/var/backups/v-config";
export const WORKER_PLUGIN_ID = "vlab-agent-worker-isolation";
export const INITIAL_POLICY = Object.freeze({
  public: ["v_map"],
  publicVisitors: ["v_map"],
  directOnlyArgs: { v_map: ["at", "details"] },
});

export const HOSTS = Object.freeze({
  // Production V: the Gateway's auto-discovered extensions directory; plugins.allow keeps the
  // plugin off until apply lists it.
  "VM-8-2-ubuntu": Object.freeze({
    config: "/home/openclaw/.openclaw/openclaw.json",
    pluginDir: "/home/openclaw/.openclaw/extensions/v-node-tool-guard",
    policyFile: "/home/openclaw/.openclaw/node-tool-policy.json",
    unit: "openclaw-gateway.service",
  }),
  // Shared VLab: the config its Gateway unit reads (OPENCLAW_CONFIG_PATH); runtime/extensions is
  // not auto-discovered there, only the load path loads it.
  "VM-0-4-ubuntu": Object.freeze({
    config: "/srv/vlab-production-mirror/labs/instances/db91-parity/state/shared-vlab-20260909-v3/openclaw.json",
    pluginDir: "/srv/vlab-production-mirror/labs/instances/db91-parity/runtime/extensions/v-node-tool-guard",
    policyFile: "/srv/vlab-production-mirror/labs/instances/db91-parity/state/node-tool-policy.json",
    unit: "openclaw-vlab-production-mirror-v8.service",
  }),
});

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const norm = (p) => String(p).replace(/\/+$/u, "");
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// ------------------------------------------------------------------ edits

export function ownedKeys(config) {
  const plugins = config?.plugins ?? {};
  return {
    "plugins.load.paths": clone(plugins.load?.paths),
    "plugins.allow": clone(plugins.allow),
    [`plugins.entries.${PLUGIN_ID}`]: clone(plugins.entries?.[PLUGIN_ID]),
  };
}

/** The owners the guard admits: the main config's own owner list, channel-qualified entries only. */
export function ownersOf(mainConfig) {
  const raw = mainConfig?.commands?.ownerAllowFrom;
  const owners = (Array.isArray(raw) ? raw : []).filter((o) => typeof o === "string" && /^[a-z][\w-]*:\S+$/u.test(o.trim())).map((o) => o.trim());
  assert(owners.length > 0, "commands.ownerAllowFrom has no channel:id entry; the guard needs at least one owner");
  return owners;
}

function refuseUnless(config) {
  const plugins = config.plugins ?? {};
  assert(plugins.enabled !== false, "plugins.enabled is false: every plugin is off; this script does not change that");
  assert(!(Array.isArray(plugins.deny) && plugins.deny.includes(PLUGIN_ID)), `plugins.deny lists ${PLUGIN_ID}; remove it there first (deny wins over allow)`);
  for (const key of ["load", "entries"]) {
    assert(plugins[key] === undefined || (plugins[key] && typeof plugins[key] === "object" && !Array.isArray(plugins[key])), `plugins.${key} is not an object`);
  }
  assert(plugins.load?.paths === undefined || Array.isArray(plugins.load.paths), "plugins.load.paths is not an array");
  assert(plugins.allow === undefined || Array.isArray(plugins.allow), "plugins.allow is not an array");
}

/** apply on one config. Idempotent: a second call on its output has no changes. */
export function applyEdits(input, { pluginDir, owners, policyFile }) {
  assert(typeof pluginDir === "string" && path.isAbsolute(pluginDir), "pluginDir must be an absolute path");
  assert(typeof policyFile === "string" && path.isAbsolute(policyFile), "policyFile must be an absolute path");
  assert(Array.isArray(owners) && owners.length > 0, "owners must be a non-empty list");
  const config = clone(input);
  refuseUnless(config);
  const changes = [];
  const plugins = (config.plugins ??= {});
  const load = (plugins.load ??= {});
  const paths = (load.paths ??= []);
  if (!paths.some((p) => norm(p) === norm(pluginDir))) {
    paths.push(pluginDir);
    changes.push({ path: "plugins.load.paths", op: "add", value: pluginDir });
  }
  // An allowlist that exists must name it (9.1: "not in allowlist" = disabled). No allowlist is
  // never created: that would switch off every unlisted plugin.
  if (Array.isArray(plugins.allow) && plugins.allow.length > 0 && !plugins.allow.includes(PLUGIN_ID)) {
    plugins.allow.push(PLUGIN_ID);
    changes.push({ path: "plugins.allow", op: "add", value: PLUGIN_ID });
  }
  const entries = (plugins.entries ??= {});
  const before = entries[PLUGIN_ID];
  const entry = before && typeof before === "object" ? clone(before) : {};
  entry.enabled = true;
  entry.config = { ...(entry.config && typeof entry.config === "object" ? entry.config : {}), owners: [...owners], policyFile, allNodeTools: true };
  if (JSON.stringify(entry) !== JSON.stringify(before)) {
    entries[PLUGIN_ID] = entry;
    changes.push({ path: `plugins.entries.${PLUGIN_ID}`, op: before === undefined ? "add" : "set", value: entry });
  }
  return { config, changes };
}

/** revert on one config: enabled:false (config kept), load path out, id out of plugins.allow. */
export function revertEdits(input, { pluginDir }) {
  assert(typeof pluginDir === "string" && path.isAbsolute(pluginDir), "pluginDir must be an absolute path");
  const config = clone(input);
  const changes = [];
  const plugins = (config.plugins ??= {});
  const entries = (plugins.entries ??= {});
  const before = entries[PLUGIN_ID];
  if (!(before && typeof before === "object" && before.enabled === false)) {
    entries[PLUGIN_ID] = { ...(before && typeof before === "object" ? before : {}), enabled: false };
    changes.push({ path: `plugins.entries.${PLUGIN_ID}.enabled`, op: "set", value: false });
  }
  if (Array.isArray(plugins.load?.paths)) {
    const kept = plugins.load.paths.filter((p) => norm(p) !== norm(pluginDir));
    if (kept.length !== plugins.load.paths.length) {
      changes.push({ path: "plugins.load.paths", op: "remove", value: pluginDir });
      plugins.load.paths = kept;
    }
  }
  if (Array.isArray(plugins.allow) && plugins.allow.includes(PLUGIN_ID)) {
    plugins.allow = plugins.allow.filter((id) => id !== PLUGIN_ID);
    changes.push({ path: "plugins.allow", op: "remove", value: PLUGIN_ID });
  }
  return { config, changes };
}

/** The owned keys, before and after, as short text (never the rest of the config). */
export function formatDiff(before, after) {
  const a = ownedKeys(before), b = ownedKeys(after);
  const out = [];
  for (const key of Object.keys(a)) {
    if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue;
    if (Array.isArray(a[key]) || Array.isArray(b[key])) {
      const left = new Set(a[key] ?? []), right = new Set(b[key] ?? []);
      out.push(`${key}:`, ...[...right].filter((x) => !left.has(x)).map((x) => `+ ${x}`), ...[...left].filter((x) => !right.has(x)).map((x) => `- ${x}`));
    } else {
      out.push(`${key}:`, `- ${JSON.stringify(a[key])}`, `+ ${JSON.stringify(b[key])}`);
    }
  }
  return out.join("\n");
}

// ----------------------------------------------------------------- checks

/** Is pluginDir v-node-tool-guard as OpenClaw 9.1 will load it? */
export function checkPluginDir(dir) {
  const problems = [];
  const json = (name) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")); } catch (e) { problems.push(`${name}: ${e.code === "ENOENT" ? "missing" : e.message}`); return null; }
  };
  if (!fs.existsSync(dir)) return { ok: false, version: null, problems: [`${dir} does not exist (promote the release first)`] };
  const manifest = json("openclaw.plugin.json");
  const pkg = json("package.json");
  if (manifest && manifest.id !== PLUGIN_ID) problems.push(`openclaw.plugin.json id is ${JSON.stringify(manifest.id)}, not ${PLUGIN_ID}`);
  const extensions = pkg?.openclaw?.extensions;
  if (pkg && !(Array.isArray(extensions) && extensions.length)) problems.push("package.json has no openclaw.extensions");
  for (const entry of Array.isArray(extensions) ? extensions : []) {
    if (!fs.existsSync(path.join(dir, entry))) problems.push(`entry ${entry} is missing`);
  }
  if (!fs.existsSync(path.join(dir, "core", "policy.js"))) problems.push("core/policy.js is missing");
  return { ok: problems.length === 0, version: pkg?.version ?? null, problems };
}

export function gatewayState(unit, exec = execFileSync) {
  if (unit === "none") return "unchecked";
  return exec("systemctl", ["show", unit, "-p", "ActiveState", "--value"], { encoding: "utf8" }).trim();
}
const stopped = (state) => ["inactive", "failed", "unchecked"].includes(state);

/** The Worker config path the Worker plugin of the main config names. */
export function workerConfigOf(mainConfig) {
  const p = mainConfig?.plugins?.entries?.[WORKER_PLUGIN_ID]?.config?.workerConfigPath;
  return typeof p === "string" && path.isAbsolute(p) ? p : undefined;
}

// ----------------------------------------------------------------- writes

function readConfig(file) {
  assert.equal(fs.realpathSync(file), file, `${file} is a symlink or not a canonical path`);
  const raw = fs.readFileSync(file);
  return { file, raw, sha: sha256(raw), config: JSON.parse(raw.toString("utf8")), stat: fs.statSync(file) };
}

function writeAtomic(file, bytes, stat) {
  const tmp = `${file}.tmp-${PLUGIN_ID}-${process.pid}`;
  fs.writeFileSync(tmp, bytes, { flag: "wx", mode: stat.mode & 0o777 });
  try {
    fs.chmodSync(tmp, stat.mode & 0o777);
    if (process.getuid?.() === 0) fs.chownSync(tmp, stat.uid, stat.gid);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function saveUndo(undoDir, record) {
  fs.mkdirSync(undoDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/gu, "").replace(/\..*/u, "");
  const file = path.join(undoDir, `${PLUGIN_ID}-${record.mode}-${stamp}-${process.pid}.json`);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 1)}\n`, { flag: "wx", mode: 0o600 });
  return file;
}

const serialize = (config) => Buffer.from(`${JSON.stringify(config, null, 2)}\n`);

/** Run one mode against explicit paths. Returns the report printed by main(). */
export function run({ mode, config: mainFile, workerConfig: workerArg, pluginDir, policyFile, unit, undoDir = UNDO_DIR, undo, host = os.hostname(), exec } = {}) {
  assert(["plan", "apply", "revert"].includes(mode), "mode must be plan|apply|revert");
  assert(mainFile && pluginDir && policyFile && unit, "config, plugin dir, policy file and unit are required");
  const main = readConfig(mainFile);
  const workerFile = workerArg ?? workerConfigOf(main.config);
  assert(workerFile, `no Worker config: pass --worker-config (main config has no plugins.entries.${WORKER_PLUGIN_ID}.config.workerConfigPath)`);
  assert.notEqual(norm(workerFile), norm(mainFile), "Worker config and main config are the same file");
  const files = [main, readConfig(workerFile)];
  const plugin = checkPluginDir(pluginDir);
  const state = gatewayState(unit, exec);
  const policyExists = fs.existsSync(policyFile);
  const report = { mode, host, configs: files.map((f) => f.file), pluginDir, policyFile, policyExists, unit, gatewayState: state, plugin };

  let owners;
  const edit = (which, config) => (which === "apply" ? applyEdits(config, { pluginDir, owners: (owners ??= ownersOf(main.config)), policyFile }) : revertEdits(config, { pluginDir }));

  if (mode === "plan") {
    for (const which of ["apply", "revert"]) {
      try {
        report[which] = files.map((f) => {
          const next = edit(which, f.config);
          return { config: f.file, changes: next.changes.map(({ path: p, op }) => `${op} ${p}`), diff: formatDiff(f.config, next.config) };
        });
        if (which === "apply") report.owners = owners.length;
      } catch (e) {
        report[which] = { refused: e.message };
      }
    }
    if (!plugin.ok && Array.isArray(report.apply)) report.apply = { refused: `plugin directory not usable: ${plugin.problems.join("; ")}` };
    return report;
  }

  let nexts;
  if (mode === "revert" && undo) {
    // Exact bytes back, both configs, only from the state that apply left.
    const record = JSON.parse(fs.readFileSync(undo, "utf8"));
    assert.equal(record.tool, TOOL, `${undo} is not an undo file of this script`);
    assert.equal(record.mode, "apply", `${undo} records a ${record.mode}, not an apply`);
    nexts = files.map((f) => {
      const r = record.files.find((x) => x.config === f.file);
      assert(r, `${undo} has no record for ${f.file}`);
      assert.equal(f.sha, r.shaAfter, `${f.file} changed since that apply; run revert without --undo`);
      const bytes = Buffer.from(r.original, "base64");
      assert.equal(sha256(bytes), r.shaBefore, "undo file is corrupt");
      return { bytes, config: JSON.parse(bytes.toString("utf8")), changes: [{ path: "*", op: "restore", value: r.shaBefore }] };
    });
  } else {
    nexts = files.map((f) => {
      const edited = edit(mode, f.config);
      return { ...edited, bytes: serialize(edited.config) };
    });
  }
  report.changes = files.map((f, i) => ({ config: f.file, changes: nexts[i].changes.map(({ path: p, op }) => `${op} ${p}`) }));
  report.diff = files.map((f, i) => `# ${f.file}\n${formatDiff(f.config, nexts[i].config)}`).join("\n");
  const createPolicy = mode === "apply" && !policyExists;
  if (nexts.every((n) => n.changes.length === 0) && !createPolicy) {
    report.result = mode === "apply" ? "already applied; nothing written" : "already reverted; nothing written";
    return report;
  }
  assert(stopped(state), `${unit} is ${state}; stop it first: run this as v-self-restart --while-stopped (a plugins.* write under a running Gateway reloads plugins and may close the Worker pool)`);
  if (mode === "apply") assert(plugin.ok, `plugin directory not usable, refusing to point the configs at it: ${plugin.problems.join("; ")}`);

  report.undo = saveUndo(undoDir, {
    tool: TOOL, schema: 1, mode: undo ? "revert-exact" : mode, at: new Date().toISOString(), host, pluginDir, policyFile,
    files: files.map((f, i) => ({ config: f.file, shaBefore: f.sha, shaAfter: sha256(nexts[i].bytes), changes: nexts[i].changes,
      owned: { before: ownedKeys(f.config), after: ownedKeys(nexts[i].config) }, original: f.raw.toString("base64") })),
  });
  if (createPolicy) {
    // Same owner and mode as the main config: the Gateway user must read it, nobody else.
    writeAtomic(policyFile, serialize(INITIAL_POLICY), main.stat);
    report.policyCreated = true;
  }
  files.forEach((f, i) => {
    if (nexts[i].changes.length === 0) return;
    writeAtomic(f.file, nexts[i].bytes, f.stat);
    const written = readConfig(f.file);
    assert.equal(written.sha, sha256(nexts[i].bytes), `${f.file} does not hold what was written`);
    if (!undo) assert.equal(edit(mode, written.config).changes.length, 0, `${f.file} did not take the change`);
  });
  report.result = "written";
  report.next = mode === "apply"
    ? "start the Gateway (v-self-restart does); after ready: `v-node-tool-guard: registered role=gateway owners=N policyFile=set` in the log, and role=worker on the first Worker turn"
    : "start the Gateway (v-self-restart does); only after it is ready may the plugin directory be removed";
  return report;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const key = a.slice(2).replace(/-([a-z])/gu, (_, c) => c.toUpperCase());
    const value = argv[i + 1];
    assert(value !== undefined && !value.startsWith("--"), `--${a.slice(2)} needs a value`);
    out[key] = value;
    i += 1;
  }
  return out;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const [mode = "plan"] = args._;
  const defaults = HOSTS[os.hostname()] ?? {};
  const options = {
    mode,
    config: args.config ?? env.V_SELF_RESTART_CONFIG ?? defaults.config,
    workerConfig: args.workerConfig ?? env.V_SELF_RESTART_WORKER_CONFIG,
    pluginDir: args.pluginDir ?? defaults.pluginDir,
    policyFile: args.policyFile ?? defaults.policyFile,
    unit: args.unit ?? env.V_SELF_RESTART_UNIT ?? defaults.unit,
    undoDir: args.undoDir ?? UNDO_DIR,
    undo: args.undo,
  };
  assert(options.config && options.pluginDir && options.policyFile && options.unit,
    `unknown host ${os.hostname()}: pass --config, --plugin-dir, --policy-file and --unit (or --unit none for a Gateway not run by systemd)`);
  assert(!options.undo || mode === "revert", "--undo is for revert");
  const report = run(options);
  console.log(JSON.stringify(report, null, 1));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`${TOOL}: ${e.message}`);
    process.exit(1);
  }
}
