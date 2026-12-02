// scripts/vlab-v-browser-parity.sh release modes: the config switch must change
// exactly the one plugins.load.paths string (as V's switch-plugin does), keep
// every other byte, owner and mode, and refuse anything ambiguous.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const script = path.join(import.meta.dirname, "..", "scripts", "vlab-v-browser-parity.sh");
const source = fs.readFileSync(script, "utf8");
// The helper functions only (between PLUGIN_RE= and release_dirs()), no case/top level.
const helpers = source.slice(source.indexOf("PLUGIN_RE="), source.indexOf("release_dirs() {"));
const run = (fn, ...args) =>
  spawnSync("bash", ["-c", `set -euo pipefail\n${helpers}\n${fn} "$@"`, "x", ...args], { encoding: "utf8" });

const OLD = "/srv/x/opt/v-browser/releases/0.4.7/openclaw-plugin";
const NEW = "/srv/x/opt/v-browser/releases/0.5.0-20261201/openclaw-plugin";
function config(dir, name, paths) {
  const file = path.join(dir, name);
  // Hand-formatted on purpose: a JSON re-dump would change these bytes.
  fs.writeFileSync(file, `{\n  "plugins": { "load": { "paths": ${JSON.stringify(paths)} },\n    "entries": {"v-browser-device": {"enabled": true}} },\n  "x":   1\n}\n`, { mode: 0o640 });
  return file;
}

test("bash syntax", () => {
  execFileSync("bash", ["-n", script]);
});

test("release-plugin switch: one string changes, nothing else", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vbr-"));
  const file = config(dir, "openclaw.json", ["/opt/a", OLD]);
  const before = fs.readFileSync(file, "utf8");
  assert.equal(run("plugin_in", file).stdout.trim(), OLD);
  const r = run("switch_plugin_path", file, OLD, NEW);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(file, "utf8"), before.replace(JSON.stringify(OLD), JSON.stringify(NEW)));
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.equal(run("plugin_in", file).stdout.trim(), NEW);
  // Running it again finds nothing to switch.
  assert.notEqual(run("switch_plugin_path", file, OLD, NEW).status, 0);
});

test("release-plugin switch refuses a missing, doubled or already-present path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vbr-"));
  for (const paths of [["/opt/a"], [OLD, OLD], [OLD, NEW]]) {
    const file = config(dir, `c-${paths.length}-${paths.at(-1).length}.json`, paths);
    const before = fs.readFileSync(file, "utf8");
    assert.notEqual(run("switch_plugin_path", file, OLD, NEW).status, 0, JSON.stringify(paths));
    assert.equal(fs.readFileSync(file, "utf8"), before, "file untouched on refusal");
  }
  // Two V Browser plugins loaded: plugin_in will not guess.
  assert.notEqual(run("plugin_in", config(dir, "two.json", [OLD, NEW])).status, 0);
});

test("release modes never write the in-place Broker app (VLab's Broker was synced there)", () => {
  const release = source.slice(source.indexOf('case "$MODE" in\n  release-status)'), source.indexOf('if [ "$MODE" = undo ]'));
  // Copies out of it (node_modules) are fine; nothing is installed, moved or removed into it.
  for (const line of release.split("\n").filter((l) => l.includes("BROKER_APP_NOW"))) {
    assert.match(line, /cp -a "\$BROKER_APP_NOW\/node_modules"|grep -q "\$BROKER_APP_NOW|Broker back on \$BROKER_APP_NOW/u, line);
  }
});
