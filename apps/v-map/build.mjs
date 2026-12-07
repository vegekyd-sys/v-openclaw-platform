#!/usr/bin/env node
// Assemble the installable plugin directory (docs/plugin-hotswap-plan-20261202.md §3.1):
//
//   node apps/v-map/build.mjs <outDir>            plugin shell + releases/<rev>/ + current
//   node apps/v-map/build.mjs <outDir> --relay    the Shanghai relay (relay/server.mjs + impl/)
//   node apps/v-map/build.mjs <outDir> --mcp      the node MCP server (mcp/server.mjs + impl/)
//
// rev = <package version>-<first 8 hex of the implementation's sha256>, so the same code is the
// same rev wherever it is built. Prints {rev, files} as JSON.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const IMPL = ["impl.mjs", "amap.mjs", "relay.mjs"];
const SHELL = ["index.js", "hotswap-shell.mjs", "surface.json", "openclaw.plugin.json", "package.json"];

export function implRev() {
  const hash = crypto.createHash("sha256");
  for (const f of IMPL) hash.update(`${f}\0`).update(fs.readFileSync(path.join(here, "impl", f)));
  hash.update("surface.json\0").update(fs.readFileSync(path.join(here, "plugin", "surface.json")));
  const { version } = JSON.parse(fs.readFileSync(path.join(here, "plugin", "package.json"), "utf8"));
  return `${version}-${hash.digest("hex").slice(0, 8)}`;
}

export function build(outDir, { relay = false, mcp = false } = {}) {
  const files = [];
  const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); files.push(path.relative(outDir, to)); };
  if (mcp) {
    // A versioned directory per rev; the node config's args name it, so a change is: build the new
    // rev, point the config at it, restart the node (not the Gateway). Rollback is the same.
    for (const f of IMPL) copy(path.join(here, "impl", f), path.join(outDir, "impl", f));
    copy(path.join(here, "mcp", "server.mjs"), path.join(outDir, "mcp", "server.mjs"));
    copy(path.join(here, "plugin", "surface.json"), path.join(outDir, "mcp", "surface.json"));
    const hash = crypto.createHash("sha256").update(implRev()).update(fs.readFileSync(path.join(here, "mcp", "server.mjs")));
    return { rev: `${implRev().split("-")[0]}-mcp-${hash.digest("hex").slice(0, 8)}`, files };
  }
  if (relay) {
    for (const f of ["amap.mjs", "relay.mjs"]) copy(path.join(here, "impl", f), path.join(outDir, "impl", f));
    copy(path.join(here, "relay", "server.mjs"), path.join(outDir, "relay", "server.mjs"));
    // The Shanghai unit runs <current>/lab/realtime-direct-tools/amap-relay-server.mjs (the v-voice
    // layout); this one line keeps that path, so the swap and its rollback are only `current`.
    const shim = path.join(outDir, "lab", "realtime-direct-tools", "amap-relay-server.mjs");
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, "// v-voice's path for the relay entry; the relay is apps/v-map (v-openclaw-platform).\nimport \"../../relay/server.mjs\";\n");
    files.push(path.relative(outDir, shim));
    return { rev: implRev(), files };
  }
  const rev = implRev();
  for (const f of SHELL) copy(path.join(here, "plugin", f), path.join(outDir, f));
  for (const f of IMPL) copy(path.join(here, "impl", f), path.join(outDir, "releases", rev, f));
  copy(path.join(here, "plugin", "surface.json"), path.join(outDir, "releases", rev, "surface.json"));
  const tmp = path.join(outDir, ".current.tmp");
  fs.writeFileSync(tmp, `${rev}\n`);
  fs.renameSync(tmp, path.join(outDir, "current"));
  files.push("current");
  return { rev, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: build.mjs <outDir> [--relay | --mcp]"); process.exit(2); }
  console.log(JSON.stringify(build(path.resolve(out), { relay: process.argv.includes("--relay"), mcp: process.argv.includes("--mcp") })));
}
