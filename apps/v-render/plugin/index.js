// V Render: the shell. It registers the `v_card` tool declared in surface.json once and forwards
// every call to releases/<current>/impl.mjs (apps/v-render/impl/render-tool.mjs), so new code is a
// new rev without a Gateway restart. Only surface.json, openclaw.plugin.json or this shell need a
// restart, and they are meant never to change: every new card or picture is made by a node tool
// (apps/v-tool-host) and handed over through the render spool. hotswap-shell.mjs is vendored from
// platform/plugin-hotswap/ (same bytes).
import path from "node:path";
import { fileURLToPath } from "node:url";

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { createHotswapShell } from "./hotswap-shell.mjs";

export default definePluginEntry(createHotswapShell({
  id: "v-render",
  name: "V Render",
  description: "Sends cards that node tools prepared (render refs) into the conversation the turn came from.",
  pluginRoot: path.dirname(fileURLToPath(import.meta.url)),
}));
