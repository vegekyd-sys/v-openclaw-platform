// Build lab/release-files/workboard-ui-paged/ from V's bytes and a versa module overlay.
//
//   node lab/build-workboard-ui-paged.mjs                      rebuild the server module, manifest and plan
//   node lab/build-workboard-ui-paged.mjs --from <control-ui>  also take the overlay modules from a versa build
//
// Two parts (see lab/workboard-ui-paged.md):
// - control-ui-DhD7PO_6.js: V's live Control UI server module (lab/fixtures/control-ui-module-overlay,
//   sha256 22d45d69..., checked on V 2026-12-06) + control-ui-module-overlay-v1.
// - control-ui/: the changed Control UI modules, module-overlay.json and V's asset-manifest.json
//   (63fdae94..., the same fixture directory) with the overlay's files added. `--from` takes the modules and
//   module-overlay.json from a dist/control-ui that openclaw-versa built and overlaid:
//     official 2026.9.1 Control UI + versa/overlay-control-ui-assets.mjs (byte-identical to V), then
//     node versa/overlay-control-ui-modules.mjs --patched <pnpm ui:build of versa's ui/> <that dir>
//   Without `--from` the committed modules are used as they are.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { patchControlUiModuleOverlay } from "./patch-control-ui-module-overlay.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(dir);
const sha = (value) => createHash("sha256").update(value).digest("hex");

export const FIXTURES = "lab/fixtures/control-ui-module-overlay";
export const OUTPUT_DIR = "lab/release-files/workboard-ui-paged";
export const PLAN = "lab/workboard-ui-paged.plan.json";
export const BEFORE = {
  server: "22d45d6970a05a3bd57ad123803c6977a49d04f5746415d6e756948e768afe52",
  manifest: "63fdae94b4f1f6b036430bcb161a02a926e7c9bd42bd280f988a507099d56837",
};

export function hashManifestAssets(assets) {
  const hash = createHash("sha256");
  for (const asset of assets) {
    hash.update(asset.path);
    hash.update("\0");
    hash.update(String(asset.size));
    hash.update("\0");
    hash.update(asset.sha256);
    hash.update("\n");
  }
  return hash.digest("hex");
}

/** V's manifest with the overlay files added, in the Control UI build's format. */
export function mergeManifest(manifestText, files) {
  const manifest = JSON.parse(manifestText);
  if (manifest.version !== 1 || manifest.generation !== hashManifestAssets(manifest.assets)) {
    throw new Error("V's asset manifest is not a consistent version 1 manifest");
  }
  const paths = new Set(files.map((file) => file.path));
  const assets = [
    ...manifest.assets.filter((asset) => !paths.has(asset.path)),
    ...files.map((file) => ({ path: file.path, sha256: sha(file.bytes), size: file.bytes.length })),
  ].toSorted((left, right) => left.path.localeCompare(right.path, "en"));
  return `${JSON.stringify({ version: 1, generation: hashManifestAssets(assets), assets })}\n`;
}

const readFixture = (name, want) => {
  const bytes = fs.readFileSync(path.join(repo, FIXTURES, name));
  if (sha(bytes) !== want) throw new Error(`Unexpected ${name} checksum ${sha(bytes)} (V bytes changed; refetch)`);
  return bytes;
};

/** The overlay's assets: every module module-overlay.json lists as written, with its .br and .gz. */
export function overlayAssets(controlUiDir) {
  const overlay = JSON.parse(fs.readFileSync(path.join(controlUiDir, "module-overlay.json"), "utf8"));
  const files = [];
  for (const written of overlay.written) {
    for (const suffix of ["", ".br", ".gz"]) {
      files.push({ path: `${written}${suffix}`, bytes: fs.readFileSync(path.join(controlUiDir, `${written}${suffix}`)) });
    }
  }
  return { overlay, files };
}

export function build({ from } = {}) {
  const out = path.join(repo, OUTPUT_DIR);
  const controlUiOut = path.join(out, "control-ui");
  if (from) {
    const { files } = overlayAssets(from);
    fs.rmSync(controlUiOut, { recursive: true, force: true });
    fs.mkdirSync(path.join(controlUiOut, "assets"), { recursive: true });
    for (const file of files) fs.writeFileSync(path.join(controlUiOut, file.path), file.bytes);
    fs.copyFileSync(path.join(from, "module-overlay.json"), path.join(controlUiOut, "module-overlay.json"));
  }
  const { files } = overlayAssets(controlUiOut);
  const manifest = mergeManifest(readFixture("asset-manifest.json", BEFORE.manifest).toString("utf8"), files);
  if (from && fs.readFileSync(path.join(from, "asset-manifest.json"), "utf8") !== manifest) {
    throw new Error("the versa build's asset-manifest.json differs from V's manifest plus the overlay");
  }
  fs.writeFileSync(path.join(controlUiOut, "asset-manifest.json"), manifest);
  const server = patchControlUiModuleOverlay(readFixture("control-ui-DhD7PO_6.js", BEFORE.server).toString("utf8"));
  fs.writeFileSync(path.join(out, "control-ui-DhD7PO_6.js"), server);

  const plan = {
    baseRelease: "REPLACE_AT_STAGE",
    files: [
      { source: `${OUTPUT_DIR}/control-ui-DhD7PO_6.js`, target: "openclaw/dist/control-ui-DhD7PO_6.js", before: BEFORE.server },
      { source: `${OUTPUT_DIR}/control-ui/asset-manifest.json`, target: "openclaw/dist/control-ui/asset-manifest.json", before: BEFORE.manifest },
      { source: `${OUTPUT_DIR}/control-ui/module-overlay.json`, target: "openclaw/dist/control-ui/module-overlay.json", before: null },
      ...files.map((file) => ({ source: `${OUTPUT_DIR}/control-ui/${file.path}`, target: `openclaw/dist/control-ui/${file.path}`, before: null })),
    ],
  };
  fs.writeFileSync(path.join(repo, PLAN), `${JSON.stringify(plan, null, 2)}\n`);
  return { server: sha(server), manifest: sha(manifest), files: files.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf("--from");
  console.log(JSON.stringify(build({ from: at > 0 ? path.resolve(process.argv[at + 1]) : undefined }), null, 2));
}
