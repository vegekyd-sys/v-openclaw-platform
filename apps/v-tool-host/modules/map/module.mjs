// The map as a tool-host module: `map` (Amap lookups; the Gateway calls it v_map) and `map_card`
// (v_map_card: a place card or a pick card, handed to the Gateway's v_card through the render
// spool). Same lookups, cards and texts as apps/v-map (impl.mjs, cards.mjs); what changes is only
// where the card is sent from: map_card prepares it and v_card sends it, so the map needs no
// Gateway plugin of its own and comes, changes and goes without a Gateway restart.
//
// pack.mjs assembles a release directory: this file + surface.json + apps/v-map/impl/{impl,amap,
// relay,cards}.mjs under impl/. Environment (through the tool host, V_TOOL_ENV_<X>):
// MAP_KEY_FILE (600, the Amap Web key), MAP_RELAY_URLS (comma separated), MAP_RELAY_TIMEOUT_MS,
// MAP_TIMEOUT_MS, MAP_IMAGE_TIMEOUT_MS. State (places.json, Amap's public POI facts) lives in the
// module's state dir.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAmap } from "./impl/amap.mjs";
import { cardText, feishuCard, KINDS, MAX_PICK } from "./impl/cards.mjs";
import { createImpl } from "./impl/impl.mjs";
import { createRelayLookup } from "./impl/relay.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ID = /^[0-9a-f]{12}$/u;
const PICK_TTL_MS = 24 * 3600_000;
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

export async function createModule({ stateDir, env = {}, render, now = Date.now }) {
  const surface = JSON.parse(fs.readFileSync(path.join(here, "surface.json"), "utf8"));
  const config = {
    keyFile: env.MAP_KEY_FILE || "",
    relayUrls: String(env.MAP_RELAY_URLS || "").split(",").map((u) => u.trim()).filter(Boolean),
    relayTimeoutMs: num(env.MAP_RELAY_TIMEOUT_MS, 4000),
    timeoutMs: num(env.MAP_TIMEOUT_MS, 6000),
    atFromArgs: true,
  };
  const store = {};
  const impl = await createImpl({ config, store, paths: { stateDir } });
  const placesFile = path.join(stateDir, "places.json");
  const readPlaces = () => { try { return new Map(JSON.parse(fs.readFileSync(placesFile, "utf8"))); } catch { return new Map(); } };
  const readKey = () => { try { return fs.readFileSync(config.keyFile, "utf8").trim(); } catch { return ""; } };
  let calls = 0;

  // The static map, through the relay first (as the lookups are), then from here. Never throws.
  async function picture(r, places, numbered) {
    const key = readKey();
    if (!key) return r.failImage("map", "no-key");
    const source = createRelayLookup({ urls: config.relayUrls, key, timeoutMs: num(env.MAP_RELAY_IMAGE_TIMEOUT_MS, 8000), direct: createAmap({ key, timeoutMs: num(env.MAP_IMAGE_TIMEOUT_MS, 30000) }) });
    try {
      const { found } = await source.staticMap({ places: places.map(({ lat, lng }) => ({ lat, lng })), numbered });
      if (found?.bytes?.length) r.putImage("map", Buffer.from(found.bytes), found.type === "image/png" ? "image/png" : "image/jpeg");
      else r.failImage("map", "no-picture");
    } catch (error) {
      r.failImage("map", String(error?.code ?? error?.name ?? "failed"));
    }
  }

  async function mapCard(args) {
    const kind = KINDS.has(args?.kind) ? args.kind : null;
    if (!kind) return { content: [{ type: "text", text: "kind 要是 place 或 pick。" }] };
    const max = kind === "place" ? 1 : MAX_PICK;
    const ids = (Array.isArray(args.ids) ? args.ids : []).map(String).filter((id) => ID.test(id)).slice(0, max);
    if (!ids.length || (kind === "pick" && ids.length < 2)) return { content: [{ type: "text", text: kind === "pick" ? "pick 要 2–6 个 id（v_map 结果里的 id）。" : "place 要 1 个 id（v_map 结果里的 id）。" }] };
    const known = readPlaces();
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length) return { content: [{ type: "text", text: `这些 id 不认识：${missing.join(", ")}。先用 v_map 查，再用结果里的 id。` }] };
    const places = ids.map((id) => ({ id, ...known.get(id) }));
    const metres = (Array.isArray(args.metres) ? args.metres : []).slice(0, max).map((m) => (Number.isFinite(Number(m)) && Number(m) >= 0 ? Math.round(Number(m)) : NaN));
    const title = typeof args.title === "string" ? args.title.trim().slice(0, 40) : "";
    const today = new Date(now()).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
    const r = render({
      tool: "map_card",
      text: cardText({ kind, places, metres, today }),
      feishu: feishuCard({ kind, places, metres, imageKey: "@v-image:map", title, today, expiresAt: now() + PICK_TTL_MS }),
      images: ["map"],
    });
    picture(r, places, kind === "pick"); // the card waits up to a few seconds for it, then patches it in
    const next = kind === "pick"
      ? "用户点「选这家」会发来「我选 N. 名字（id …）」，到时用那个 id 接着办。"
      : "不用再重复地址和链接。";
    return { content: [{ type: "text", text: `卡片已准备好：调用 v_card，ref=${r.ref}。${next}` }] };
  }

  return {
    tools: [
      { name: "map", description: surface.map.description, inputSchema: surface.map.parameters },
      { name: "map_card", description: surface.map_card.description, inputSchema: surface.map_card.parameters },
    ],
    async call(name, args) {
      if (name === "map_card") return mapCard(args);
      const params = args && typeof args === "object" ? args : {};
      const out = await impl.tools.map({}, `host-${++calls}`, params);
      const structured = params.details === true ? out.details : out.data;
      return { content: out.content, ...(structured ? { structuredContent: structured } : {}) };
    },
    async selfTest() {
      await impl.selfTest?.();
      const card = feishuCard({ kind: "pick", places: [{ id: "0123456789ab", name: "甲", lat: 31.2, lng: 121.4 }, { id: "0123456789ac", name: "乙", lat: 31.21, lng: 121.41 }], imageKey: "@v-image:map", today: "2026-01-01" });
      const json = JSON.stringify(card);
      if (!json.includes("@v-image:map") || !json.includes("我选 2. 乙（id 0123456789ac）")) throw new Error("pick card is off");
    },
  };
}
