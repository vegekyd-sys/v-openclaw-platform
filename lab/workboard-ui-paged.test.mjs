import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import zlib from "node:zlib";
import { BEFORE, FIXTURES, OUTPUT_DIR, PLAN, hashManifestAssets, mergeManifest, overlayAssets } from "./build-workboard-ui-paged.mjs";
import { MARKER, patchControlUiModuleOverlay } from "./patch-control-ui-module-overlay.mjs";

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sha = (value) => createHash("sha256").update(value).digest("hex");
const read = (rel) => fs.readFileSync(path.join(repo, rel));
const plan = JSON.parse(read(PLAN).toString("utf8"));
const serverBefore = read(`${FIXTURES}/control-ui-DhD7PO_6.js`).toString("utf8");
const serverAfter = read(`${OUTPUT_DIR}/control-ui-DhD7PO_6.js`).toString("utf8");
const vManifest = JSON.parse(read(`${FIXTURES}/asset-manifest.json`).toString("utf8"));
const vAssets = new Set(vManifest.assets.map((asset) => asset.path));
const controlUi = path.join(repo, OUTPUT_DIR, "control-ui");
const { overlay, files } = overlayAssets(controlUi);
const HASHED_NAME = /[A-Za-z0-9_.~-]+-[A-Za-z0-9_-]{8}\.(?:js|css)/g;

function extract(source, head) {
  const start = source.indexOf(head);
  assert(start >= 0, head);
  let depth = 0;
  for (let i = source.indexOf("{", start + head.length - 1); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && (depth -= 1) === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated ${head}`);
}

/** The document-preparing functions of a server module, evaluated with the real fs and path. */
function documentFunctions(source) {
  const constants = source
    .split("\n")
    .filter((line) => /^const CONTROL_UI_(MODULE_OVERLAY|OVERLAY_)/.test(line))
    .join("\n");
  const names = ["function escapeHtmlAttribute(", "function injectControlUiRtcImportMap("];
  if (source.includes(MARKER)) names.push("function readControlUiModuleOverlay(", "function injectControlUiImportMap(");
  const code = `${constants}\n${names.map((head) => extract(source, head)).join("\n")}\n({ ${names.map((head) => head.slice(9, -1)).join(", ")} })`;
  return vm.runInNewContext(code, { fs, path, JSON, Object, Array });
}

const indexHtml = '<!doctype html><html><head>\n    <link rel="stylesheet" href="/assets/control-ui-core-CscVRZ8l.css">\n    <script type="module" src="/assets/index-CjmhJEYB.js"></script>\n  </head><body></body></html>\n';

test("the plan replaces V's server module and manifest and adds only new files", () => {
  assert.equal(sha(serverBefore), BEFORE.server);
  assert.equal(sha(read(`${FIXTURES}/asset-manifest.json`)), BEFORE.manifest);
  const targets = plan.files.map((file) => file.target);
  assert.equal(new Set(targets).size, targets.length);
  assert.deepEqual(plan.files.slice(0, 2).map((file) => file.before), [BEFORE.server, BEFORE.manifest]);
  for (const file of plan.files.slice(2)) {
    assert.equal(file.before, null, file.target);
    const rel = file.target.replace("openclaw/dist/control-ui/", "");
    assert(!vAssets.has(rel), `${rel} would replace a file V serves`);
    assert(fs.existsSync(path.join(repo, file.source)), file.source);
  }
  assert.equal(plan.files.length, 3 + files.length);
});

test("the server patch rebuilds byte for byte and is the only change to V's module", () => {
  assert.equal(patchControlUiModuleOverlay(serverBefore), serverAfter);
  assert.throws(() => patchControlUiModuleOverlay(serverAfter), /already applied/);
  assert.equal(serverAfter.split(MARKER).length, 2);
});

test("without an overlay the document is what V serves today", () => {
  const before = documentFunctions(serverBefore);
  const after = documentFunctions(serverAfter);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "wbui-"));
  try {
    for (const basePath of ["", "/openclaw"]) {
      const today = before.injectControlUiRtcImportMap(indexHtml, basePath);
      assert.equal(after.injectControlUiRtcImportMap(indexHtml, basePath, after.readControlUiModuleOverlay(empty)), today);
      assert.equal(after.injectControlUiRtcImportMap(indexHtml, basePath), today);
    }
    for (const bad of [
      "{",
      JSON.stringify({ version: 2, imports: {} }),
      JSON.stringify({ version: 1, imports: { "../x.js": "assets/y-Ab12Cd34.js" } }),
      JSON.stringify({ version: 1, imports: { "assets/x-Ab12Cd34.js": "https://evil.example/y.js" } }),
      JSON.stringify({ version: 1, styles: ['assets/x.css"><script>alert(1)</script>'] }),
      JSON.stringify({ version: 1, imports: [] }),
    ]) {
      fs.writeFileSync(path.join(empty, "module-overlay.json"), bad);
      assert.equal(after.readControlUiModuleOverlay(empty), null, bad);
    }
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("with the overlay the document maps the changed modules and links the changed stylesheet last", () => {
  const after = documentFunctions(serverAfter);
  const parsed = after.readControlUiModuleOverlay(controlUi);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), { imports: overlay.imports, styles: overlay.styles });
  const html = after.injectControlUiRtcImportMap(indexHtml, "", parsed);
  const map = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]);
  assert.equal(html.split("importmap").length, 2, "one import map");
  assert.equal(map.imports["/assets/control-ui-boot-chat-DWTSrxxk.js"], "/assets/control-ui-boot-chat-DWTSrxxk-rtc-v4.js");
  for (const [from, to] of Object.entries(overlay.imports)) assert.equal(map.imports[`/${from}`], `/${to}`);
  assert.equal(Object.keys(map.imports).length, 1 + Object.keys(overlay.imports).length);
  assert(html.indexOf("<script type=\"importmap\">") < html.indexOf("<script type=\"module\""));
  const link = `<link rel="stylesheet" href="/${overlay.styles[0]}">`;
  assert(html.indexOf("control-ui-core-CscVRZ8l.css") < html.indexOf(link) && html.indexOf(link) < html.indexOf("</head>"));
  const page = overlay.imports["assets/workboard-DS9iU6S7.js"];
  assert(after.injectControlUiRtcImportMap(indexHtml, "/openclaw", parsed).includes(`"/openclaw/assets/workboard-DS9iU6S7.js":"/openclaw/${page}"`));
});

test("every overlay module resolves against V's assets and the overlay", () => {
  const written = new Set(overlay.written);
  for (const [from, to] of Object.entries(overlay.imports)) {
    assert(vAssets.has(from), `${from} is not an asset V serves`);
    assert(written.has(to), `${to} is not written`);
    assert(!from.endsWith("control-ui-boot-chat-DWTSrxxk.js"), "the RTC chat bundle is redirected already");
  }
  for (const style of overlay.styles) assert(written.has(style), style);
  for (const asset of overlay.written) {
    assert(!vAssets.has(asset), `${asset} collides with an asset V serves`);
    const text = fs.readFileSync(path.join(controlUi, asset), "utf8");
    assert(!text.includes("sourceMappingURL"), `${asset} points at a source map V does not have`);
    for (const ref of new Set(text.match(HASHED_NAME) ?? [])) {
      assert(vAssets.has(`assets/${ref}`) || written.has(`assets/${ref}`), `${asset} refers to ${ref}, which neither V nor the overlay has`);
      assert(!Object.hasOwn(overlay.imports, `assets/${ref}`) || ref.endsWith(".js"), ref);
    }
  }
});

test("compressed copies match their modules and the manifest lists every overlay file", () => {
  for (const asset of overlay.written) {
    const bytes = fs.readFileSync(path.join(controlUi, asset));
    assert.deepEqual(zlib.brotliDecompressSync(fs.readFileSync(path.join(controlUi, `${asset}.br`))), bytes, `${asset}.br`);
    assert.deepEqual(zlib.gunzipSync(fs.readFileSync(path.join(controlUi, `${asset}.gz`))), bytes, `${asset}.gz`);
  }
  const manifestText = fs.readFileSync(path.join(controlUi, "asset-manifest.json"), "utf8");
  assert.equal(manifestText, mergeManifest(read(`${FIXTURES}/asset-manifest.json`).toString("utf8"), files));
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.generation, hashManifestAssets(manifest.assets));
  assert.equal(manifest.assets.length, vManifest.assets.length + files.length);
  for (const asset of vManifest.assets) assert(manifest.assets.some((entry) => JSON.stringify(entry) === JSON.stringify(asset)), asset.path);
});

test("the overlay carries the paged listing and no longer lists a whole board", () => {
  const read = (asset) => fs.readFileSync(path.join(controlUi, asset), "utf8");
  const replacing = (official) => read(overlay.imports[`assets/${official}`]);
  const listing = read(overlay.written.find((asset) => asset.startsWith("assets/card-listing-")));
  assert.match(listing, /workboard\.cards\.list/);
  assert.match(listing, /nextCursor/);
  assert.match(listing, /cardIds/);
  // The page, widget and chip modules ask through the listing module, never with bare `{}`.
  for (const official of ["workboard-DS9iU6S7.js", "workboard-widget-D5TLkEu3.js", "workboard-card-chip.runtime-BngVrVcH.js", "mutations-C6ETBPB6.js"]) {
    assert.doesNotMatch(replacing(official), /`workboard\.cards\.list`,\{\}/, official);
  }
  assert.match(replacing("control-ui-core-CdoBGPoe.js"), /listingLoadMore:`Load more`/);
  assert.match(read(overlay.styles[0]), /\.workboard-listing-more/);
});
