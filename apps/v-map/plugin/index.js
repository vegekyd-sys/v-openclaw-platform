// V Map: the shell. It registers the `map` tool declared in surface.json once and forwards every
// call to releases/<current>/impl.mjs, so new map code (a new rev) runs without restarting the
// Gateway or its agent workers. Only a change to surface.json, openclaw.plugin.json or this shell
// needs a restart. hotswap-shell.mjs is vendored from platform/plugin-hotswap/ (same bytes).
import path from "node:path";
import { fileURLToPath } from "node:url";

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { createHotswapShell } from "./hotswap-shell.mjs";

export default definePluginEntry(createHotswapShell({
  id: "v-map",
  name: "V Map",
  description: "Amap (高德) for text V and voice V: find places, locate a name, route between two places.",
  pluginRoot: path.dirname(fileURLToPath(import.meta.url)),
}));
