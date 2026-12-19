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
// In parallel, each merchant POI's Dianping mobile page (`https://m.dianping.com/shop/<id>` or
// `/shopshare/<uuid>`) is resolved (cached persistently next to places.json so repeat lookups are
// 0 ms) and verified against the shop's title/location so tapping a row opens Dianping instead of
// Amap. The card does not wait long for either: after `imageWaitMs` it goes immediately, and late
// map images or Dianping links are patched into the same card when they arrive.
// Feishu gets the card; any other channel gets {sent:false, text} and the model sends the text.
// Never throws; never logs a place or a person.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { amapFetch, createAmap, errorCode } from "./amap.mjs";
import { cardText, feishuCard, KINDS, MAX_PICK } from "./cards.mjs";
import { FeishuApi, feishuCredentials, feishuReceiver } from "./feishu.mjs";
import { createRelayLookup } from "./relay.mjs";
import { createGoogleMaps, mapsKey, googleCardImage, isGoogle } from "./google.mjs";

const ID = /^[0-9a-f]{12}$/u;
const PICK_TTL_MS = 24 * 3600_000;
const DP_HIT_TTL_MS = 30 * 86400_000;
const DP_MISS_TTL_MS = 6 * 3600_000;
const DP_CACHE_MAX = 2000;
const DP_MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const NON_MERCHANT_NAME = /(?:地铁站|公交站|火车站|高铁站|停车场|出入口|收费站|服务区|加油站|充电站)$/u;

function readPlaces(file) {
  try { return new Map(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { return new Map(); }
}
function readKey(file) {
  try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; }
}

/** Normalize a Dianping URL (www or m, shop/shopshare/shopinfo) to a no-login mobile shop URL. */
export function dianpingMobileUrl(rawUrl) {
  const m = /dianping\.com\/(?:shop|shopshare|shopinfo)\/([A-Za-z0-9]+)/u.exec(String(rawUrl ?? ""));
  if (!m) return null;
  const sid = m[1];
  if (/^\d{4,16}$/u.test(sid)) return `https://m.dianping.com/shop/${sid}`;
  if (/^[A-Za-z0-9]{12,32}$/u.test(sid)) return `https://m.dianping.com/shopshare/${sid}`;
  return null;
}

const normText = (s) => String(s ?? "").normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function splitPlaceName(name) {
  const raw = String(name ?? "").trim();
  const m = /^(.*?)\s*[（(]([^）)]+)[）)]\s*$/u.exec(raw);
  return m ? { brand: m[1].trim(), branch: m[2].trim() } : { brand: raw, branch: "" };
}

function addressTokens(address) {
  const raw = String(address ?? "");
  const out = new Set();
  for (const m of raw.matchAll(/([\u4e00-\u9fff]{2,8}?)(?:路|街|大道|道|弄|巷|广场|中心|天地|汇|荟|城|大厦|商城|花园|公园|大厦)/gu)) {
    const full = normText(m[0]);
    const stem = normText(m[1]);
    if (full.length >= 2) out.add(full);
    if (stem.length >= 2 && !/^(?:上海|北京|广州|深圳|杭州|成都|南京|苏州|黄浦|静安|徐汇|长宁|浦东|虹口|杨浦|普陀|闵行|朝阳|海淀|西城|东城)$/u.test(stem)) out.add(stem);
  }
  for (const m of raw.matchAll(/[A-Za-z]{3,12}/gu)) out.add(m[0].toLowerCase());
  return [...out];
}

function branchStems(branch) {
  const out = new Set();
  const full = normText(branch);
  if (full.length >= 2) out.add(full);
  const stripped = String(branch ?? "")
    .replace(/^(?:上海|北京|广州|深圳|杭州|成都|南京|苏州)/u, "")
    .replace(/(?:旗舰店|概念店|主题店|精品店|体验店|专卖店|分店|总店|门店|首店|店)$/u, "")
    .replace(/(?:购物中心|商业中心|时尚|广场|中心|大厦|商城|一期|二期|三期|[iIvVxX]+|\d+期)$/gu, "");
  const ns = normText(stripped);
  if (ns.length >= 2) out.add(ns);
  for (const m of String(branch ?? "").matchAll(/[A-Za-z]{3,12}/gu)) out.add(m[0].toLowerCase());
  return [...out];
}

/** Verify that a fetched Dianping page <title> matches the Amap place (brand + branch/location). */
export function matchesDianpingTitle(place, title) {
  const rawTitle = String(title ?? "");
  const m = /【([^】]+)】/u.exec(rawTitle);
  if (!m) return false;
  const dpShop = m[1];
  const { brand: dpBrandRaw } = splitPlaceName(dpShop);
  const { brand: brandRaw, branch: branchRaw } = splitPlaceName(place?.name);
  const nb = normText(brandRaw);
  const nd = normText(dpShop);
  const ndb = normText(dpBrandRaw);
  if (!nb || !nd) return false;

  // Prevent short CJK substring false matches like 「赫咖啡」 inside 「蘭赫咖啡」.
  const isShortCjk = /^[\u4e00-\u9fff]{1,3}$/u.test(nb);
  if (isShortCjk) {
    const idx = ndb.indexOf(nb);
    if (idx > 0 && /[\u4e00-\u9fff]/u.test(ndb[idx - 1])) return false;
  }

  let brandOk = nd.includes(nb) || (ndb.length >= 2 && nb.includes(ndb));
  if (!brandOk) {
    const asciiWords = [...brandRaw.toLowerCase().matchAll(/[a-z]{3,}/gu)].map((x) => x[0]).filter((w) => !["the", "and", "cafe", "coffee", "bar", "shop", "store"].includes(w));
    const cjkChars = [...nb].filter((ch) => /[\u4e00-\u9fff]/u.test(ch));
    const asciiHit = asciiWords.length > 0 && asciiWords.some((w) => nd.includes(w));
    const cjkHit = cjkChars.length >= 2 && cjkChars.filter((ch) => nd.includes(ch)).length / cjkChars.length >= 0.6;
    brandOk = asciiHit || cjkHit;
  }
  if (!brandOk) return false;

  const nt = normText(rawTitle);
  const addrToks = addressTokens(place?.address);
  if (branchRaw) {
    const stems = branchStems(branchRaw);
    const branchHit = stems.some((s) => nt.includes(s));
    const addrHit = addrToks.some((t) => nt.includes(t));
    return branchHit || addrHit;
  }
  // No branch in Amap name: require address/area token match, or exact single-branch name match.
  if (addrToks.some((t) => nt.includes(t))) return true;
  return !/[（(]/u.test(dpShop) && ndb === nb;
}

/** Build the Google Search prompt for one place (compact, high hit rate on site:dianping.com/shop). */
export function dianpingSearchQuery(place) {
  const { brand, branch } = splitPlaceName(place?.name);
  const city = String(place?.city ?? "").replace(/市$/u, "").trim();
  const cleanBranch = city && branch.startsWith(city) ? branch.slice(city.length).trim() : branch;
  const cleanName = [brand, cleanBranch].filter(Boolean).join(" ").replace(/[&%]+/gu, " ").replace(/\s+/gu, " ").trim();
  let hint = "";
  if (!cleanBranch && place?.address) {
    const m = /([\u4e00-\u9fff]{2,6}(?:路|街|广场|天地|中心|大厦|商城|汇|荟))/u.exec(String(place.address));
    if (m) hint = m[1];
  }
  return `Search site:dianping.com/shop for "${cleanName}" ${[hint, city].filter(Boolean).join(" ")} and report its exact Dianping shop listing.`;
}

function readGoogleApiKey(config, store, allowEnvFallback) {
  if (typeof config.googleApiKey === "string" && config.googleApiKey.trim()) return config.googleApiKey.trim();
  if (config.googleApiKeyFile) return readKey(config.googleApiKeyFile);
  if (!allowEnvFallback) return "";
  if (typeof process.env.GOOGLE_API_KEY === "string" && process.env.GOOGLE_API_KEY.trim()) return process.env.GOOGLE_API_KEY.trim();
  const envFile = path.join(os.homedir(), ".openclaw", ".env");
  try {
    const stat = fs.statSync(envFile);
    const stamp = `${stat.ino}:${stat.mtimeMs}`;
    if (store.googleKeyStamp !== stamp) {
      store.googleKeyStamp = stamp;
      store.googleKey = "";
      for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
        const m = /^\s*(?:export\s+)?GOOGLE_API_KEY\s*=\s*(.*?)\s*$/u.exec(line);
        if (m) { store.googleKey = m[1].replace(/^(['"])(.*)\1$/u, "$2").trim(); break; }
      }
    }
    return store.googleKey || "";
  } catch {
    return "";
  }
}

function loadDianpingCache(file, store) {
  store.dianpingCache ??= new Map();
  if (!file) return store.dianpingCache;
  try {
    const stat = fs.statSync(file);
    const stamp = `${stat.ino}:${stat.mtimeMs}`;
    if (store.dianpingCacheStamp !== stamp) {
      store.dianpingCacheStamp = stamp;
      const entries = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(entries)) {
        for (const [k, v] of entries) {
          if (typeof k === "string" && v && typeof v === "object" && Number.isFinite(v.ts)) store.dianpingCache.set(k, v);
        }
      }
    }
  } catch { /* cache file may not exist yet */ }
  return store.dianpingCache;
}

function saveDianpingCache(file, cache) {
  if (!file) return;
  try {
    while (cache.size > DP_CACHE_MAX) cache.delete(cache.keys().next().value);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...cache].slice(-DP_CACHE_MAX)), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { /* best-effort cache */ }
}

// fetchImpl: Feishu (and, in tests, Amap & Dianping too). imageFetch: Amap's static map from V; by default the
// lookups' transport (amap.mjs), since fetch cannot open a connection to Amap from V. relayPost: the
// relay client's transport (tests).
export async function createImpl({ config = {}, host = {}, store = {}, fetchImpl = globalThis.fetch, imageFetch = fetchImpl === globalThis.fetch ? amapFetch : fetchImpl, relayPost, now = Date.now } = {}) {
  store.apis ??= new Map(); // appId -> FeishuApi (keeps the tenant token)
  store.pending ??= new Set(); // pictures & Dianping lookups still on their way (tests wait on these)
  store.dianpingInFlight ??= new Map(); // cacheKey -> Promise<string | null>
  const result = (text, details) => ({ content: [{ type: "text", text }], details });
  const allowEnvFallback = fetchImpl === globalThis.fetch;
  const dianpingCacheFile = config.dianpingCacheFile ?? (config.placesFile ? path.join(path.dirname(config.placesFile), "dianping-cache.json") : "");
  const relayUrls = (Array.isArray(config.relayUrls) ? config.relayUrls : String(config.relayUrls ?? "").split(",")).map((u) => String(u).trim()).filter(Boolean);

  // {bytes, type, via} or {why}: a short reason (no key, no URL) the details carry.
  async function staticMap(places, numbered) {
    if (places.some(isGoogle)) {
      if (!places.every(isGoogle)) return { why: "mixed-maps" };
      try { return await googleCardImage(places, { key: mapsKey(config), fetchImpl, timeoutMs: config.imageTimeoutMs }); }
      catch (error) { return { why: errorCode(error) }; }
    }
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

  async function resolveRedirect(uri, timeoutMs) {
    const direct = dianpingMobileUrl(uri);
    if (direct) return direct;
    try {
      const r = await fetchImpl(uri, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      const loc = r.headers?.get?.("location") || "";
      return dianpingMobileUrl(loc);
    } catch {
      return null;
    }
  }

  async function readHtmlHead(r, limit = 65536) {
    if (!r.body?.getReader) return (await r.text()).slice(0, limit);
    const reader = r.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let out = "";
    try {
      while (out.length < limit) {
        const { done, value } = await reader.read();
        if (done) break;
        out += decoder.decode(value, { stream: true });
        if (/<\/title>/iu.test(out)) break;
      }
    } catch { /* Dianping mobile H5 occasionally closes early after sending <head> */ }
    finally { reader.cancel().catch(() => null); }
    return out;
  }

  async function verifyDianpingCandidate(place, mobileUrl, timeoutMs) {
    try {
      const r = await fetchImpl(mobileUrl, { method: "GET", headers: { "user-agent": DP_MOBILE_UA }, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return null;
      const finalUrl = String(r.url || mobileUrl);
      if (/mlogin\.dianping\.com|\/error\//u.test(finalUrl)) return null;
      const html = await readHtmlHead(r);
      const tm = /<title[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
      if (!tm) return null;
      return matchesDianpingTitle(place, tm[1]) ? mobileUrl : null;
    } catch {
      return null;
    }
  }

  async function lookupDianpingOne(place, apiKey) {
    const model = config.dianpingSearchModel || "gemini-3.1-flash-lite";
    const lookupTimeoutMs = config.dianpingLookupTimeoutMs ?? 5500;
    const verifyTimeoutMs = config.dianpingVerifyTimeoutMs ?? 3000;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const r = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text: dianpingSearchQuery(place) }] }],
          tools: [{ google_search: {} }],
          generationConfig: { maxOutputTokens: 128, temperature: 0 },
        }),
        signal: AbortSignal.timeout(lookupTimeoutMs),
      });
      if (!r.ok) return null;
      const data = await r.json();
      const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const rawUris = chunks
        .map((c) => c?.web)
        .filter((w) => w?.uri && /dianping/iu.test(`${w.title ?? ""} ${w.uri}`))
        .map((w) => w.uri)
        .slice(0, 4);
      if (!rawUris.length) return null;
      const mobileCandidates = [...new Set((await Promise.all(rawUris.map((u) => resolveRedirect(u, verifyTimeoutMs)))).filter(Boolean))].slice(0, 3);
      if (!mobileCandidates.length) return null;
      const verified = await Promise.all(mobileCandidates.map((u) => verifyDianpingCandidate(place, u, verifyTimeoutMs)));
      return verified.find(Boolean) ?? null;
    } catch {
      return null;
    }
  }

  function resolveDianpingForPlaces(places) {
    const cache = loadDianpingCache(dianpingCacheFile, store);
    const urls = new Map(); // place.id -> verified Dianping mobile URL
    const ts = now();
    let cachedHits = 0;
    const toFetch = [];
    for (const p of places) {
      if (isGoogle(p) || !p.poi || NON_MERCHANT_NAME.test(String(p.name ?? ""))) continue;
      const ckey = p.poi;
      const entry = cache.get(ckey);
      if (entry) {
        const ttl = entry.url ? DP_HIT_TTL_MS : DP_MISS_TTL_MS;
        if (ts - entry.ts < ttl) {
          if (entry.url) { urls.set(p.id, entry.url); cachedHits++; }
          continue;
        }
      }
      toFetch.push(p);
    }
    const apiKey = toFetch.length && config.dianpingEnabled !== false ? readGoogleApiKey(config, store, allowEnvFallback) : "";
    if (!apiKey || !toFetch.length) {
      return { urls, cachedHits, pending: false, done: Promise.resolve(urls) };
    }
    const done = Promise.all(toFetch.map(async (p) => {
      const ckey = p.poi;
      let task = store.dianpingInFlight.get(ckey);
      if (!task) {
        task = lookupDianpingOne(p, apiKey).then((found) => {
          cache.delete(ckey);
          cache.set(ckey, { url: found, ts: now() });
          saveDianpingCache(dianpingCacheFile, cache);
          return found;
        }).finally(() => store.dianpingInFlight.delete(ckey));
        store.dianpingInFlight.set(ckey, task);
      }
      const found = await task;
      if (found) urls.set(p.id, found);
    })).then(() => urls);
    return { urls, cachedHits, pending: true, done };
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
        const saved = ids.slice(0, max).map((id) => (known.has(id) ? { id, ...known.get(id) } : null));
        const missing = ids.slice(0, max).filter((_, i) => !saved[i]);
        if (missing.length) return result(`这些 id 不认识：${missing.join(", ")}。先用 v_map 查，再用结果里的 id。`, { ok: false, error: "unknown-id", missing });
        // Only Google place IDs are shared. Refresh the requested rows in
        // parallel, in selection order. Even if Places is down, the exact
        // ID still opens the right Google Maps page and directions.
        const google = saved.some(isGoogle) ? createGoogleMaps({ key: mapsKey(config), fetchImpl, now }) : null;
        const places = await Promise.all(saved.map(async (p, index) => {
          if (!isGoogle(p)) return p;
          const fresh = await google.details(p.googlePlaceId).catch(() => null);
          return fresh ?? { id: p.id, googlePlaceId: p.googlePlaceId, name: `地点 ${index + 1}（详情暂不可用）` };
        }));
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
          const dp = resolveDianpingForPlaces(places);
          const build = (imageKey, dpUrls = dp.urls) => {
            const enriched = places.map((p) => (dpUrls.has(p.id) ? { ...p, dianpingUrl: dpUrls.get(p.id) } : p));
            return feishuCard({ kind, places: enriched, metres, imageKey, title, today, expiresAt, chatType: receiver.receiveIdType === "open_id" ? "p2p" : undefined }); // an oc_ chat can be a DM too: the channel looks it up
          };
          // The picture and Dianping links run in parallel, bounded by imageWaitMs before first send.
          let picDone = false, picResult = null;
          const picture = staticMap(places, kind === "pick").then(async (img) => {
            if (!img.bytes) return img;
            try { return { key: await api.uploadImage(img.bytes, img.type === "image/png" ? "map.png" : "map.jpg"), via: img.via }; }
            catch (error) { return { why: /feishu (\w+ \S+) failed: (\d+)/u.exec(String(error?.message))?.slice(1).join(" ") ?? "upload-failed" }; }
          }).then((res) => { picDone = true; picResult = res; return res; });
          let dpDone = !dp.pending;
          const dpFinished = dp.done.then((urls) => { dpDone = true; return urls; });
          let timer;
          await Promise.race([
            Promise.all([picture, dpFinished]),
            new Promise((resolve) => { timer = setTimeout(resolve, config.imageWaitMs ?? 2500, null); }),
          ]);
          clearTimeout(timer);
          const sentImageKey = picResult?.key ?? null;
          const sentDpSnapshot = new Map(dp.urls);
          const messageId = await api.sendCard(receiver, build(sentImageKey, sentDpSnapshot));
          let image = picDone ? Boolean(sentImageKey) : "later";
          const imageWhy = picDone ? (picResult?.why ?? null) : null;
          if (!picDone || !dpDone) {
            let lastKey = sentImageKey;
            let lastDpCount = sentDpSnapshot.size;
            const patchIfChanged = () => {
              const curKey = picResult?.key ?? null;
              const curDpCount = dp.urls.size;
              if (curKey === lastKey && curDpCount === lastDpCount) return null;
              lastKey = curKey;
              lastDpCount = curDpCount;
              return api.patchCard(messageId, build(curKey, new Map(dp.urls))).catch(() => null);
            };
            const bgTasks = [];
            if (!picDone) bgTasks.push(picture.then(() => patchIfChanged()));
            if (!dpDone) bgTasks.push(dpFinished.then(() => patchIfChanged()));
            const patch = Promise.all(bgTasks).catch(() => null);
            store.pending.add(patch);
            patch.finally(() => store.pending.delete(patch));
          }
          const said = google
            ? `已发地图卡片（${places.length} 个地点），境外地点可点开 Google Maps 详情和导航。不要重复地址或链接。`
            : kind === "pick"
            ? `已发目的地卡片（${places.length} 个候选，每家带地址、打电话、打车过去、导航）。不用再逐个列出。用户点「打车过去」会发来「帮我打车去 名字（地址），先报价…」，按那句话用滴滴打车办。`
            : `已发地图卡片：${places[0].name}（带地址、打电话、打车过去、导航）。不用再重复地址、电话和链接。`;
          return result(said, {
            ok: true, sent: true, kind, channel, messageId, image,
            ...(picResult?.via ? { imageVia: picResult.via } : {}),
            ...(imageWhy ? { imageWhy } : {}),
            ...(google ? { google: { total: saved.filter(isGoogle).length, loaded: places.filter(p => isGoogle(p) && p.detail).length } } : {}),
            ...(places.every(isGoogle) ? {} : { dianping: { matched: sentDpSnapshot.size, total: places.filter(p => !isGoogle(p)).length, cached: dp.cachedHits, pending: !dpDone } }),
            ms: now() - started,
          });
        } catch (error) {
          const code = /feishu (\w+ \S+) failed: (\d+)/u.exec(String(error?.message))?.slice(1).join(" ") ?? "send-failed";
          return result(`卡片没发出去（${code}）。把下面的文字发给用户：\n${text}`, { ok: false, sent: false, error: code, text });
        }
      },
    },
    async selfTest() {
      const card = feishuCard({ kind: "pick", places: [{ id: "0123456789ab", name: "甲", lat: 31.2, lng: 121.4 }, { id: "0123456789ac", name: "乙", lat: 31.21, lng: 121.41, address: "某路 1 号" }], today: "2026-01-01" });
      if (card.schema !== "2.0" || !JSON.stringify(card).includes("帮我打车去 乙（某路 1 号）")) throw new Error("pick card is off");
    },
  };
}
