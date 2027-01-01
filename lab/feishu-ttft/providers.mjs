import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { digest } from "./build.mjs";

export const providerInputs = [
  [
    "registry-lifecycle-yJcZYGGM.js",
    "b6defc0931dd56bda1b7a2aea24f9534f8be6dd9554563d3650623185874ac95",
    "plugins/loader-cache-state",
  ],
  [
    "providers.runtime-hWZm6XxB.js",
    "3f747968d3700f2bdfce5051ef3be7856d82d845e86f3c2bc65a65af26e2f091",
    "plugins/providers.runtime",
  ],
  [
    "plugin-auto-enable-CKnydTHu.js",
    "70f3ffccd5f719fd629e324635a1405c88fdf1a427d8e9b784562dffd2204c16",
    "config/plugin-auto-enable.shared",
  ],
];
const slice = (text, a, b) => {
  const i = text.indexOf(a),
    j = text.indexOf(b, i + a.length);
  assert(i >= 0 && j > i && text.indexOf(a, i + a.length) === -1, "source drift " + a);
  return text.slice(i, j).trim();
};
function replace(text, needle, value) {
  assert.equal(text.split(needle).length, 2, "unexpected occurrence count " + needle);
  return text.replace(needle, () => value);
}
export function providerPatch(base, source, id) {
  const [, sha] = providerInputs[id];
  assert.equal(digest(base), sha);
  const src = stripTypeScriptTypes(source, { mode: "strip" });
  if (id === 0) {
    const method = slice(src, "hasLoadsInFlight()", "isLoadInFlight(");
    assert(method.includes("return this.#inFlightLoads.size !== 0;"));
    const needle = "isLoadInFlight(cacheKey) {";
    return replace(base, needle, method + "\n\t" + needle);
  }
  if (id === 1) {
    const cond = slice(
      src,
      'if (params.mode !== "setup" && !pluginLoaderCacheState.hasLoadsInFlight()',
      "const base =",
    );
    const anchor =
      "function isPluginProvidersLoadInFlight(params) {\n\tconst { env, workspaceDir, snapshot } = resolveProviderMetadataLookup(params);";
    return (
      'import { u as pluginLoaderCacheState } from "./registry-lifecycle-yJcZYGGM.js";\n' +
      replace(base, anchor, anchor + "\n\t" + cond)
    );
  }
  const fn = slice(src, "function isPluginExplicitlyDisabled(", "function isPluginDenied(");
  const cache = slice(src, "const channelIds = new Map", "for (const entry of params.candidates)");
  assert(
    fn.includes("normalizeChatChannelId(pluginId)") && cache.includes("channel === undefined"),
  );
  const orig = slice(base, "function isPluginExplicitlyDisabled(", "function isPluginDenied(");
  const start = "const preferOverCache = /* @__PURE__ */ new Map();";
  let out = replace(base, orig, fn);
  out = replace(out, start, start + "\n\t" + cache);
  out = replace(
    out,
    "isPluginExplicitlyDisabled(next, entry.pluginId)",
    "isDisabled(next, entry.pluginId)",
  );
  return replace(
    out,
    "\t\t\tisPluginExplicitlyDisabled,",
    "\t\t\tisPluginExplicitlyDisabled: isDisabled,",
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, fork, out] = process.argv.slice(2);
  assert(root && fork && out);
  mkdirSync(out, { recursive: true });
  for (const [id, [file, before, ts]] of providerInputs.entries()) {
    const base = readFileSync(join(root, "openclaw/dist", file), "utf8"),
      source = readFileSync(join(fork, "src", ts + ".ts"), "utf8");
    const result = providerPatch(base, source, id);
    writeFileSync(join(out, file), result);
    console.log(JSON.stringify({ file, before, source: digest(source), after: digest(result) }));
  }
}
