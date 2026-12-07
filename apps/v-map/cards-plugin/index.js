// V Map Cards: the shell. It registers the `map_card` tool declared in surface.json once and
// forwards every call to releases/<current>/impl.mjs (apps/v-map/impl/card-tool.mjs), so new card
// code (a new rev) runs without restarting the Gateway or its agent workers. Only a change to
// surface.json, openclaw.plugin.json or this shell needs a restart. hotswap-shell.mjs is vendored
// from platform/plugin-hotswap/ (same bytes).
import path from "node:path";
import { fileURLToPath } from "node:url";

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { createHotswapShell } from "./hotswap-shell.mjs";

export default definePluginEntry(createHotswapShell({
  id: "v-map-cards",
  name: "V Map Cards",
  description: "Map cards for the v_map tool: one place with a map and navigation, or several to pick from.",
  pluginRoot: path.dirname(fileURLToPath(import.meta.url)),
}));
