#!/usr/bin/env node
// Assemble the installable v-render plugin directory (hot-swap shell + releases/<rev>/ + current):
//
//   node apps/v-render/build.mjs <outDir>            the whole plugin (first install)
//   node apps/v-render/build.mjs <outDir> --release  only releases/<rev>/ under <outDir>
//                                                    (a hot update: copy it next to the installed
//                                                    releases/, then replace `current`)
//
// rev = <package version>-<first 8 hex of the implementation's sha256>. Prints {rev, files}.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SHELL = ["index.js", "hotswap-shell.mjs", "surface.json", "openclaw.plugin.json", "package.json"];
const IMPL = { "render-tool.mjs": "impl.mjs", "spool.mjs": "spool.mjs", "feishu.mjs": "feishu.mjs" };

export function renderRev() {
  const hash = crypto.createHash("sha256");
  for (const f of Object.keys(IMPL)) hash.update(`${f}\0`).update(fs.readFileSync(path.join(here, "impl", f)));
  hash.update("surface.json\0").update(fs.readFileSync(path.join(here, "plugin", "surface.json")));
  const { version } = JSON.parse(fs.readFileSync(path.join(here, "plugin", "package.json"), "utf8"));
  return `${version}-${hash.digest("hex").slice(0, 8)}`;
}

export function buildRelease(releasesDir) {
  const rev = renderRev();
  const dir = path.join(releasesDir, rev);
  fs.mkdirSync(dir, { recursive: true });
  for (const [from, to] of Object.entries(IMPL)) fs.copyFileSync(path.join(here, "impl", from), path.join(dir, to));
  fs.copyFileSync(path.join(here, "plugin", "surface.json"), path.join(dir, "surface.json"));
  return { rev, dir };
}

export function build(outDir, { releaseOnly = false } = {}) {
  if (releaseOnly) {
    const { rev, dir } = buildRelease(outDir);
    return { rev, files: fs.readdirSync(dir).map((f) => path.relative(outDir, path.join(dir, f))) };
  }
  const files = [];
  for (const f of SHELL) { fs.mkdirSync(outDir, { recursive: true }); fs.copyFileSync(path.join(here, "plugin", f), path.join(outDir, f)); files.push(f); }
  const { rev, dir } = buildRelease(path.join(outDir, "releases"));
  for (const f of fs.readdirSync(dir)) files.push(path.relative(outDir, path.join(dir, f)));
  const tmp = path.join(outDir, ".current.tmp");
  fs.writeFileSync(tmp, `${rev}\n`);
  fs.renameSync(tmp, path.join(outDir, "current"));
  files.push("current");
  return { rev, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: build.mjs <outDir> [--release]"); process.exit(2); }
  console.log(JSON.stringify(build(path.resolve(out), { releaseOnly: process.argv.includes("--release") })));
}
