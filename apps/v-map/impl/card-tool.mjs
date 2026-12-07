// `map_card`: sends a map card into the conversation the turn came from. The Gateway-side half of
// the map tool (the lookups are v_map, the node MCP server): only here are the conversation (the
// tool context's channel and delivery target) and the Feishu app credentials known.
// Runs behind the hot-swap shell (plugin `v-map-cards`), so a new rev needs no restart; build.mjs
// --cards copies this file as releases/<rev>/impl.mjs next to cards.mjs, amap.mjs and feishu.mjs.
//
// The places come from the id file v_map writes (V_MAP_STATE_DIR/places.json: Amap's public POI
// facts, no distances); distances, when the model passes them, are its own reading of the v_map
// result. The static map is fetched from Amap with the same Web key, markers only (never the
// caller), then uploaded to Feishu as the bot (cards cannot show outside image URLs).
// Feishu gets the card; any other channel gets {sent:false, text} and the model sends the text.
// Never throws; never logs a place or a person.
import fs from "node:fs";

import { amapFetch } from "./amap.mjs";
import { cardText, feishuCard, KINDS, MAX_PICK, staticMapUrl } from "./cards.mjs";
import { FeishuApi, feishuCredentials, feishuReceiver } from "./feishu.mjs";

const ID = /^[0-9a-f]{12}$/u;
const PICK_TTL_MS = 24 * 3600_000;

function readPlaces(file) {
  try { return new Map(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { return new Map(); }
}
function readKey(file) {
  try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; }
}

// fetchImpl: Feishu (and, in tests, Amap too). imageFetch: Amap's static map; by default the same
// transport as the lookups (amap.mjs), since fetch cannot open a connection to Amap from V.
export async function createImpl({ config = {}, host = {}, store = {}, fetchImpl = globalThis.fetch, imageFetch = fetchImpl === globalThis.fetch ? amapFetch : fetchImpl, now = Date.now } = {}) {
  store.apis ??= new Map(); // appId -> FeishuApi (keeps the tenant token)
  const result = (text, details) => ({ content: [{ type: "text", text }], details });

  // Returns {bytes, png} or {why}: a short reason (no key, no URL) the details carry when the card
  // goes out without its picture.
  async function staticMap(places, numbered) {
    const key = readKey(config.keyFile);
    if (!key) return { why: "no-key" };
    try {
      const res = await imageFetch(staticMapUrl(places, { key, numbered }), { signal: AbortSignal.timeout(config.imageTimeoutMs ?? 6000), accept: "image/*" });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok) return { why: `amap-http-${res.status}` };
      if (!/^image\//u.test(type)) { // Amap answers errors as JSON
        const body = await res.json().catch(() => null);
        return { why: `amap-${String(body?.infocode ?? body?.info ?? type ?? "not-image").replace(/[^\w-]/gu, "").slice(0, 40) || "not-image"}` };
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length > 0 && bytes.length < 5_000_000 ? { bytes, png: type.includes("png") } : { why: `amap-size-${bytes.length}` };
    } catch (error) {
      return { why: error?.name === "TimeoutError" || error?.name === "AbortError" ? "amap-timeout" : `amap-${String(error?.cause?.code ?? error?.code ?? error?.name ?? "fetch-failed").replace(/[^\w-]/gu, "").slice(0, 40)}` };
    }
  }

  return {
    tools: {
      async map_card(ctx, _toolCallId, params = {}) {
        const kind = KINDS.has(params?.kind) ? params.kind : null;
        if (!kind) return result("kind 要是 place 或 pick。", { ok: false, error: "bad-kind" });
        const ids = (Array.isArray(params.ids) ? params.ids : []).map(String).filter((id) => ID.test(id));
        const max = kind === "place" ? 1 : MAX_PICK;
        if (!ids.length || (kind === "pick" && ids.length < 2)) return result(kind === "pick" ? "pick 要 2–6 个 id（v_map 结果里的 id）。" : "place 要 1 个 id（v_map 结果里的 id）。", { ok: false, error: "no-ids" });
        const known = readPlaces(config.placesFile);
        const places = ids.slice(0, max).map((id) => (known.has(id) ? { id, ...known.get(id) } : null));
        const missing = ids.slice(0, max).filter((_, i) => !places[i]);
        if (missing.length) return result(`这些 id 不认识：${missing.join(", ")}。先用 v_map 查，再用结果里的 id。`, { ok: false, error: "unknown-id", missing });
        const metres = (Array.isArray(params.metres) ? params.metres : []).slice(0, max).map((m) => (Number.isFinite(Number(m)) && Number(m) >= 0 ? Math.round(Number(m)) : NaN));
        const title = typeof params.title === "string" ? params.title.trim().slice(0, 40) : "";
        const today = new Date(now()).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
        const text = cardText({ kind, places, metres, today });

        const channel = typeof ctx?.messageChannel === "string" ? ctx.messageChannel.trim() : "";
        const target = typeof ctx?.deliveryContext?.to === "string" ? ctx.deliveryContext.to.trim() : "";
        const receiver = channel === "feishu" ? feishuReceiver(target) : null;
        const creds = receiver ? feishuCredentials(ctx?.config ?? ctx?.runtimeConfig ?? host.config, ctx?.deliveryContext?.accountId) : null;
        if (!receiver || !creds) {
          return result(`这个对话发不了地图卡片（${channel || "没有渠道"}）。把下面的文字发给用户：\n${text}`, { ok: true, sent: false, kind, channel: channel || null, text });
        }
        const started = now();
        try {
          let api = store.apis.get(creds.appId);
          if (!api || api.appSecret !== creds.appSecret || api.host !== creds.host) { api = new FeishuApi({ ...creds, fetchImpl, now }); store.apis.set(creds.appId, api); }
          const image = await staticMap(places, kind === "pick");
          let imageKey = null, imageWhy = image.why ?? null;
          if (image.bytes) { try { imageKey = await api.uploadImage(image.bytes, image.png ? "map.png" : "map.jpg"); } catch (error) { imageWhy = /feishu (\w+ \S+) failed: (\d+)/u.exec(String(error?.message))?.slice(1).join(" ") ?? "upload-failed"; } }
          const card = feishuCard({ kind, places, metres, imageKey, title, today, expiresAt: now() + PICK_TTL_MS, chatType: receiver.receiveIdType === "open_id" ? "p2p" : undefined }); // an oc_ chat can be a DM too: the channel looks it up
          const messageId = await api.sendCard(receiver, card);
          const said = kind === "pick"
            ? `已发目的地卡片（${places.length} 个候选）。不用再逐个列出；用户点「选这家」会发来「我选 N. 名字（id …）」，到时用那个 id 接着办（比如 v_map route）。`
            : `已发地图卡片：${places[0].name}（带导航按钮）。不用再重复地址和链接。`;
          return result(said, { ok: true, sent: true, kind, channel, messageId, image: Boolean(imageKey), ...(imageWhy ? { imageWhy } : {}), ms: now() - started });
        } catch (error) {
          const code = /feishu (\w+ \S+) failed: (\d+)/u.exec(String(error?.message))?.slice(1).join(" ") ?? "send-failed";
          return result(`卡片没发出去（${code}）。把下面的文字发给用户：\n${text}`, { ok: false, sent: false, error: code, text });
        }
      },
    },
    async selfTest() {
      const card = feishuCard({ kind: "pick", places: [{ id: "0123456789ab", name: "甲", lat: 31.2, lng: 121.4 }, { id: "0123456789ac", name: "乙", lat: 31.21, lng: 121.41 }], today: "2026-01-01" });
      if (card.schema !== "2.0" || !JSON.stringify(card).includes("我选 2. 乙（id 0123456789ac）")) throw new Error("pick card is off");
    },
  };
}
