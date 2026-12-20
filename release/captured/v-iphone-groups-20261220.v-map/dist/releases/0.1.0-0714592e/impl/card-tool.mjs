// `map_card`: sends a map card into the conversation the turn came from. The Gateway-side half of
// the map tool (the lookups are v_map, the node MCP server): only here are the conversation (the
// tool context's channel and delivery target) and the Feishu app credentials known.
// Runs behind the hot-swap shell (plugin `v-map-cards`), so a new rev needs no restart; build.mjs
// --cards copies this file as releases/<rev>/impl.mjs next to cards.mjs, amap.mjs and feishu.mjs.
//
// The places come from the id file v_map writes (V_MAP_STATE_DIR/places.json: Amap's public POI
// facts, no distances); distances, when the model passes them, are its own reading of the v_map
// result. The static map is fetched from Amap with the same Web key, markers only (never the
// caller): through the Shanghai relay first (as the lookups are; from V the picture alone took
// 6-60 s), then from V. It is uploaded to Feishu as the bot (cards cannot show outside image URLs).
// The card does not wait long for it: after `imageWaitMs` it goes without, and the picture is
// patched into the same card when it arrives.
// Feishu gets the card; any other channel gets {sent:false, text} and the model sends the text.
// Never throws; never logs a place or a person.
import fs from "node:fs";

import { amapFetch, createAmap, errorCode } from "./amap.mjs";
import { cardText, feishuCard, KINDS, MAX_PICK } from "./cards.mjs";
import { FeishuApi, feishuCredentials, feishuReceiver } from "./feishu.mjs";
import { createRelayLookup } from "./relay.mjs";

const ID = /^[0-9a-f]{12}$/u;
const PICK_TTL_MS = 24 * 3600_000;

function readPlaces(file) {
  try { return new Map(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { return new Map(); }
}
function readKey(file) {
  try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; }
}

// fetchImpl: Feishu (and, in tests, Amap too). imageFetch: Amap's static map from V; by default the
// lookups' transport (amap.mjs), since fetch cannot open a connection to Amap from V. relayPost: the
// relay client's transport (tests).
export async function createImpl({ config = {}, host = {}, store = {}, fetchImpl = globalThis.fetch, imageFetch = fetchImpl === globalThis.fetch ? amapFetch : fetchImpl, relayPost, now = Date.now } = {}) {
  store.apis ??= new Map(); // appId -> FeishuApi (keeps the tenant token)
  const result = (text, details) => ({ content: [{ type: "text", text }], details });

  store.pending ??= new Set(); // pictures still on their way (tests wait on these)
  const relayUrls = (Array.isArray(config.relayUrls) ? config.relayUrls : String(config.relayUrls ?? "").split(",")).map((u) => String(u).trim()).filter(Boolean);

  // {bytes, type, via} or {why}: a short reason (no key, no URL) the details carry.
  async function staticMap(places, numbered) {
    const key = readKey(config.keyFile);
    if (!key) return { why: "no-key" };
    const source = createRelayLookup({ urls: relayUrls, key, timeoutMs: config.relayImageTimeoutMs ?? 8000, direct: createAmap({ key, fetchImpl: imageFetch, timeoutMs: config.imageTimeoutMs ?? 30000 }), ...(relayPost ? { postImpl: relayPost } : {}) });
    try {
      const { found, via } = await source.staticMap({ places: places.map(({ lat, lng }) => ({ lat, lng })), numbered });
      return { ...found, via };
    } catch (error) {
      return { why: errorCode(error) };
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
        const started = now(), expiresAt = now() + PICK_TTL_MS;
        try {
          let api = store.apis.get(creds.appId);
          if (!api || api.appSecret !== creds.appSecret || api.host !== creds.host) { api = new FeishuApi({ ...creds, fetchImpl, now }); store.apis.set(creds.appId, api); }
          const build = (imageKey) => feishuCard({ kind, places, metres, imageKey, title, today, expiresAt, chatType: receiver.receiveIdType === "open_id" ? "p2p" : undefined }); // an oc_ chat can be a DM too: the channel looks it up
          // The picture: fetched and uploaded while the card waits up to imageWaitMs for it.
          const picture = staticMap(places, kind === "pick").then(async (img) => {
            if (!img.bytes) return img;
            try { return { key: await api.uploadImage(img.bytes, img.type === "image/png" ? "map.png" : "map.jpg"), via: img.via }; }
            catch (error) { return { why: /feishu (\w+ \S+) failed: (\d+)/u.exec(String(error?.message))?.slice(1).join(" ") ?? "upload-failed" }; }
          });
          let timer;
          const early = await Promise.race([picture, new Promise((resolve) => { timer = setTimeout(resolve, config.imageWaitMs ?? 2500, null); })]);
          clearTimeout(timer);
          const messageId = await api.sendCard(receiver, build(early?.key ?? null));
          let image = Boolean(early?.key), imageWhy = early?.why ?? null;
          if (!early) {
            image = "later"; // patched into the card when it arrives
            const patch = picture.then((late) => (late.key ? api.patchCard(messageId, build(late.key)) : null)).catch(() => null);
            store.pending.add(patch);
            patch.finally(() => store.pending.delete(patch));
          }
          const said = kind === "pick"
            ? `已发目的地卡片（${places.length} 个候选）。不用再逐个列出；用户点「选这家」会发来「我选 N. 名字（id …）」，到时先用 map_card（kind=place，ids=[那个 id]）发那一家的地图卡片，再接着办（比如 v_map route）。`
            : `已发地图卡片：${places[0].name}（带导航按钮）。不用再重复地址和链接。`;
          return result(said, { ok: true, sent: true, kind, channel, messageId, image, ...(early?.via ? { imageVia: early.via } : {}), ...(imageWhy ? { imageWhy } : {}), ms: now() - started });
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
