// v-iphone: the owner's iPhone for the backend V, through Poki and the Voice service's relay
// (v-voice lib/iphone/backend-entry.mjs). Tools: iphone_look, iphone_do (intent required),
// iphone_ask_poki ({task} or {check:true}). Owner only, decided from the channel sender.
// Registers in the Gateway and in Worker children alike: the Worker runs the turn's tools, so this
// plugin must be in both openclaw.json and worker-openclaw.json.
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { registerIphoneTools } from "./core/tools.js";

export default definePluginEntry({
  id: "v-iphone",
  name: "V iPhone",
  description: "The owner's iPhone through Poki: look, act with an intent, or hand a whole task to Poki's own agent. Owner only.",
  register(api) {
    registerIphoneTools(api, api.pluginConfig ?? {});
  },
});
