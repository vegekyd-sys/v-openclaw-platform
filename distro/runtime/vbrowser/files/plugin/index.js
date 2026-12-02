// V Browser Device: the shell. It registers the tools and hooks declared in
// surface.json once and forwards every call to releases/<current>/impl.mjs,
// so new plugin code (a new rev) runs without restarting the Gateway or its
// agent workers. Only a change to surface.json, openclaw.plugin.json or this
// shell needs a restart. See hotswap-shell.mjs (vendored from the platform
// repository, platform/plugin-hotswap/) and docs/plugin-hotswap.md.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createPluginRuntimeStore } from "openclaw/plugin-sdk/runtime-store";

import { createHotswapShell } from "./hotswap-shell.mjs";

export default definePluginEntry(createHotswapShell({
  id: "v-browser-device",
  name: "V Browser Device",
  description: "Binds user-authorized remote Chrome devices to trusted OpenClaw Sessions.",
  pluginRoot: path.dirname(fileURLToPath(import.meta.url)),
  sdk: { createPluginRuntimeStore },
}));
