#!/usr/bin/env node
// Assemble the installable plugin directory (docs/plugin-hotswap-plan-20261202.md §3.1):
//
//   node apps/v-map/build.mjs <outDir>            plugin shell + releases/<rev>/ + current
//   node apps/v-map/build.mjs <outDir> --relay    the Shanghai relay (relay/server.mjs + impl/)
//   node apps/v-map/build.mjs <outDir> --mcp      the node MCP server (mcp/server.mjs, release.mjs + impl/)
//   node apps/v-map/build.mjs <outDir> --cards    the map_card plugin (cards-plugin shell + releases/<rev>/)
//   node apps/v-map/build.mjs <outDir> --map-root the map node's release root (V_MAP_ROOT): releases/<rev>/
//                                                 exactly as mcp/release.mjs stage makes it, + current
//
// --cards and --map-root are what scripts/self-rev-release.mjs runs to turn a dev commit into
// release files for vlab.mjs package / promote-to-v (selfRev in scripts/lib/runtime-components.mjs).
//
// rev = <package version>-<first 8 hex of the implementation's sha256>, so the same code is the
// same rev wherever it is built. Prints {rev, files} as JSON.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const IMPL = ["impl.mjs", "amap.mjs", "relay.mjs", "google.mjs", "mainland.mjs", "providers.mjs"];
const SHELL = ["index.js", "hotswap-shell.mjs", "surface.json", "openclaw.plugin.json", "package.json"];
// The map_card release: card-tool.mjs becomes the shell's impl.mjs; its imports sit next to it.
const CARDS = { "card-tool.mjs": "impl.mjs", "cards.mjs": "cards.mjs", "google.mjs": "google.mjs", "amap.mjs": "amap.mjs", "feishu.mjs": "feishu.mjs", "relay.mjs": "relay.mjs" };

export function cardsRev() {
  const hash = crypto.createHash("sha256");
  for (const f of Object.keys(CARDS)) hash.update(`${f}\0`).update(fs.readFileSync(path.join(here, "impl", f)));
  hash.update("surface.json\0").update(fs.readFileSync(path.join(here, "cards-plugin", "surface.json")));
  const { version } = JSON.parse(fs.readFileSync(path.join(here, "cards-plugin", "package.json"), "utf8"));
  return `${version}-${hash.digest("hex").slice(0, 8)}`;
}

/** releases/<rev>/ of the map_card plugin (no `current`): what V stages for itself. */
export function buildCardsRelease(releasesDir) {
  const rev = cardsRev();
  const dir = path.join(releasesDir, rev);
  fs.mkdirSync(dir, { recursive: true });
  for (const [from, to] of Object.entries(CARDS)) fs.copyFileSync(path.join(here, "impl", from), path.join(dir, to));
  fs.copyFileSync(path.join(here, "cards-plugin", "surface.json"), path.join(dir, "surface.json"));
  return { rev, dir };
}

export function implRev() {
  const hash = crypto.createHash("sha256");
  for (const f of IMPL) hash.update(`${f}\0`).update(fs.readFileSync(path.join(here, "impl", f)));
  hash.update("surface.json\0").update(fs.readFileSync(path.join(here, "plugin", "surface.json")));
  const { version } = JSON.parse(fs.readFileSync(path.join(here, "plugin", "package.json"), "utf8"));
  return `${version}-${hash.digest("hex").slice(0, 8)}`;
}

/** The map node's release root: releases/<rev>/ (mcp/release.mjs stage, byte for byte) + current. */
export async function buildMapRoot(outDir) {
  const { stage } = await import("./mcp/release.mjs");
  const { rev, dir } = stage(here, outDir);
  // stage notes itself in history.log: V's own state, not part of a release.
  fs.rmSync(path.join(outDir, "history.log"), { force: true });
  const tmp = path.join(outDir, ".current.tmp");
  fs.writeFileSync(tmp, `${rev}\n`);
  fs.renameSync(tmp, path.join(outDir, "current"));
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(path.relative(outDir, p)); } };
  walk(dir);
  files.push("current");
  return { rev, files: files.sort() };
}

export function build(outDir, { relay = false, mcp = false, cards = false } = {}) {
  const files = [];
  const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); files.push(path.relative(outDir, to)); };
  if (cards) {
    for (const f of SHELL) copy(path.join(here, "cards-plugin", f), path.join(outDir, f));
    const { rev, dir } = buildCardsRelease(path.join(outDir, "releases"));
    for (const f of fs.readdirSync(dir)) files.push(path.relative(outDir, path.join(dir, f)));
    const tmp = path.join(outDir, ".current.tmp");
    fs.writeFileSync(tmp, `${rev}\n`);
    fs.renameSync(tmp, path.join(outDir, "current"));
    files.push("current");
    return { rev, files };
  }
  if (mcp) {
    // A versioned directory per rev; the node config's args name it, so a change is: build the new
    // rev, point the config at it, restart the node (not the Gateway). Rollback is the same.
    for (const f of [...IMPL, "cards.mjs"]) copy(path.join(here, "impl", f), path.join(outDir, "impl", f));
    copy(path.join(here, "mcp", "server.mjs"), path.join(outDir, "mcp", "server.mjs"));
    copy(path.join(here, "mcp", "release.mjs"), path.join(outDir, "mcp", "release.mjs"));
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
  if (!out) { console.error("usage: build.mjs <outDir> [--relay | --mcp | --cards | --map-root]"); process.exit(2); }
  if (process.argv.includes("--map-root")) console.log(JSON.stringify(await buildMapRoot(path.resolve(out))));
  else console.log(JSON.stringify(build(path.resolve(out), { relay: process.argv.includes("--relay"), mcp: process.argv.includes("--mcp"), cards: process.argv.includes("--cards") })));
}
