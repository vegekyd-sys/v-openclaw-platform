// The `map` tool (高德 / Google Maps) — the implementation behind the hot-swap shell (plugin/index.js).
// One tool for text V and voice V, like memory_search: a model calls it in a turn, and the voice
// service calls it straight through the Gateway (`tools.invoke`, no model in between).
//
// The caller's position (`at`, WGS84) is taken only from a direct Gateway call (toolCallId "rpc-…"
// or "http-…", which only an authenticated operator client such as the voice service makes; a
// model's calls carry the provider's or MCP's ids). The parameters the model sees do not include
// it, and a model that sends it anyway is ignored. The position is used for this one lookup and
// kept nowhere: not cached, not logged, not in any error text.
//
// Two forms share this file: the plugin (plugin/, behind the hot-swap shell) and the node MCP
// server (mcp/server.mjs, published by `openclaw node run`; adding or removing it restarts no Gateway).
//
// Never throws: every failure is a result {ok:false, error:<code>}, so the Gateway has nothing to
// log (9.1 tools-invoke logs a thrown tool error's text).
import fs from "node:fs";
import path from "node:path";

import { createAmap, errorCode, MapError, text, validPoint, wgs84ToGcj02, decodeLine, encodeLine, distanceM, navigationLink, detailLink } from "./amap.mjs";
import { createRelayLookup } from "./relay.mjs";
import { createGoogleMaps, mapsKey, isGoogle, googleDetail, googleNavigation } from "./google.mjs";
import { mapLookup } from "./providers.mjs";

export const rev = "0.1.0";
const ACTIONS = new Set(["find", "locate", "route"]);
const MODES = new Set(["walking", "bicycling", "driving", "transit"]);
const PLACE_ID = /^[0-9a-f]{12}$/u;

/** Whether this call came straight through the Gateway (tools.invoke), not from a model. */
export function isDirectInvoke(toolCallId) {
  return typeof toolCallId === "string" && /^(rpc|http)-/u.test(toolCallId);
}

/** Public voice visitors (v-voice lib/public-voice-gateway.mjs) map to these session keys. */
export function isPublicSession(sessionKey) {
  return typeof sessionKey === "string" && /:ou_voicepublic[0-9a-f]|^voice:guest:/u.test(sessionKey);
}

// ------------------------------------------------------------------ what the model reads
const km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);
const minutes = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} 小时 ${Math.round((s % 3600) / 60)} 分钟` : `${Math.max(1, Math.round(s / 60))} 分钟`);
const MODE_WORD = { walking: "步行", bicycling: "骑车", driving: "开车", transit: "公交/地铁" };

function placeLine(place, i) {
  const bits = [place.name];
  if (Number.isFinite(place.metres)) bits.push(km(place.metres));
  if (place.rating) bits.push(`${place.rating.value} 分${place.rating.count ? `（${place.rating.count} 条）` : ""}`);
  if (place.price) bits.push(place.price);
  if (place.hours) bits.push(`${isGoogle(place) && !/\d/u.test(place.hours.span) ? "" : "今天 "}${place.hours.span}${!/[0-9]/u.test(place.hours.span) ? "" : place.hours.open === true ? "（营业中）" : place.hours.open === false ? "（现在不营业）" : ""}`);
  bits.push(`id ${place.id}`);
  return `${i + 1}. ${bits.join(" · ")}`;
}

// What to do with the places, at the end of the text the model reads. Tool descriptions are fixed
// until a restart (and in Codex a changed one rebuilds every thread), so the rule lives here.
const CARD_HINT_PICK = "【回复】推荐 2 家及以上：先 map_card kind=pick（ids 按推荐顺序），文字只补一两句、不再逐条列；只推荐一家用 kind=place。";
const CARD_HINT_PLACE = "【回复】给用户看这个地方：先 map_card kind=place，文字不重复地址和链接。";

export function cardHint(action, d) {
  if (!d?.ok || !Array.isArray(d.places) || !d.places.length || action === "route") return null;
  if (action === "locate" || d.places.length === 1) return CARD_HINT_PLACE;
  return CARD_HINT_PICK;
}

export function contentFor(action, d, { hint = true } = {}) {
  const text = contentText(action, d);
  const tip = hint ? cardHint(action, d) : null;
  return tip ? `${text}\n${tip}` : text;
}

function contentText(action, d) {
  if (!d.ok) return `地图没查到（${d.error}）。不要编地名或数字。`;
  if (d.missing === "location") return "不知道用户现在在哪：请用户说一个地名（带城市），再查。";
  const provider = d.source === "google" ? "Google Maps" : "高德";
  if (d.from === "unknown") return `${provider} 没找到${d.unknown ? `「${d.unknown}」` : "这个地名"}。请补充城市或换个说法。`;
  if (action === "route") {
    const r = d.route;
    if (!r) return `${provider} 没有找到这两地之间的路线。`;
    if (r.linkOnly) return `${provider} 没有返回${MODE_WORD[r.mode]}时间和路线，请直接打开地图查看，不要估算。\n${MODE_WORD[r.mode]}导航：${r.open}`;
    const lines = [`${MODE_WORD[r.mode] ?? r.mode} ${km(r.metres)}，约 ${minutes(r.seconds)}：${r.from.name} → ${r.to.name}${r.asked ? `（${r.alternateOpen ? "暂未查到" : "没有"}${MODE_WORD[r.asked]}路线，改为${MODE_WORD[r.mode]}）` : ""}`];
    r.steps.slice(0, 6).forEach((s, i) => lines.push(`${i + 1}. ${s.text}`));
    if (r.steps.length > 6) lines.push(`…共 ${r.steps.length} 步`);
    lines.push(`${provider}导航：${r.open}`);
    if (r.caution) lines.push(`请向用户提示：${r.caution}`);
    if (r.alternateOpen) lines.push(`地图未返回${MODE_WORD[r.asked]}时间，可直接查看：${r.alternateOpen}`);
    return lines.join("\n");
  }
  if (!d.places.length) return `${d.anchor ? `${d.anchor}附近` : "附近"}没有找到。`;
  if (action === "locate") {
    const p = d.places[0];
    return `${isGoogle(p) ? "Google Maps · " : ""}${p.name}${p.city ? `（${p.city}）` : ""}${p.address ? `：${p.address}` : ""} · id ${p.id}`;
  }
  const head = `${d.from === "here" ? "用户附近" : `${d.anchor}附近`}（${provider}，${d.places.length} 家，距离从${d.from === "here" ? "用户" : d.anchor}算）：`;
  return [head, ...d.places.slice(0, 8).map(placeLine)].join("\n");
}

// ------------------------------------------------------------------ what the model can use as data
/**
 * The facts of a result as data for the model (MCP structuredContent): every place with its
 * coordinates (GCJ-02 for Amap, WGS84 for Google), address, distance, rating, price, today's hours, phone,
 * picture and a navigation link; a route's ends, length, time, steps and link. Never the caller's
 * own position: no `center` when the search was around the caller, no coordinates for a route end
 * that is the caller, no route line (it starts at the caller).
 */
export function dataFor(action, d) {
  if (!d.ok) return { ok: false, error: d.error };
  const out = { ok: true, action: ACTIONS.has(action) ? action : undefined, source: d.source ?? "amap", datum: d.datum ?? "gcj02", from: d.from };
  if (d.missing) out.missing = d.missing;
  if (d.unknown) out.unknown = d.unknown;
  if (d.anchor) out.anchor = d.anchor;
  if (d.city) out.city = d.city;
  if (d.center && d.from !== "here") out.center = { lat: d.center.lat, lng: d.center.lng };
  const keep = ["id", "name", "lat", "lng", "address", "metres", "rating", "price", "hours", "phone", "kinds", "picture", "city"];
  out.places = (d.places ?? []).slice(0, 10).map((place) => {
    const p = {};
    for (const k of keep) if (place[k] !== undefined) p[k] = place[k];
    p.navigate = isGoogle(place) ? googleNavigation({ to: place }) : navigationLink({ to: place });
    const detail = isGoogle(place) ? googleDetail(place) : detailLink(place);
    if (detail) p.detail = detail;
    if (place.attributions) p.attributions = place.attributions;
    return p;
  });
  if (d.route) {
    const r = d.route;
    const end = (e) => (e.lat === undefined || e.name === "你的位置" ? { name: e.name, here: true } : { name: e.name, lat: e.lat, lng: e.lng, ...(e.id ? { id: e.id } : {}) });
    const fromHere = d.from === "here";
    out.route = {
      mode: r.mode, ...(r.asked ? { asked: r.asked } : {}),
      ...(r.linkOnly ? { linkOnly: true } : { metres: r.metres, seconds: r.seconds }),
      ...(r.alternateOpen ? { alternateOpen: r.alternateOpen } : {}), ...(r.caution ? { caution: r.caution } : {}),
      from: fromHere ? { name: r.from.name, here: true } : end(r.from), to: end(r.to),
      steps: (r.steps ?? []).slice(0, 12).map((s) => s.text), navigate: r.open,
    };
  } else if (action === "route") out.route = null;
  return out;
}

// ------------------------------------------------------------------ the implementation
export async function createImpl({ config = {}, store, paths = {}, now = Date.now, lookupFactory, googleFetch } = {}) {
  store.places ??= new Map(); // place id -> {name, lat, lng, city, citycode} (public POIs only)
  store.cities ??= new Map(); // sessionKey -> the city its last lookup was about
  const cacheFile = paths.stateDir ? path.join(paths.stateDir, "places.json") : null;

  // The key: read from a 600 file named in the plugin config; never logged, never in a result.
  const readKey = () => {
    if (!config.keyFile) return "";
    try {
      const stat = fs.statSync(config.keyFile);
      if (store.keyStamp !== `${stat.ino}:${stat.mtimeMs}`) {
        store.key = fs.readFileSync(config.keyFile, "utf8").trim();
        store.keyStamp = `${stat.ino}:${stat.mtimeMs}`;
        store.lookup = null;
      }
      return store.key;
    } catch {
      return "";
    }
  };
  const lookup = () => {
    const key = readKey();
    if (!key) return null;
    store.lookup ??= lookupFactory
      ? lookupFactory(key)
      : createRelayLookup({ key, urls: config.relayUrls ?? [], timeoutMs: config.relayTimeoutMs ?? 4000, direct: createAmap({ key, timeoutMs: config.timeoutMs ?? 6000 }) });
    return store.lookup;
  };

  // Place ids from earlier finds, so "去第二家" needs no second lookup. Workers are separate
  // processes, so the ids are also kept in a small file: Amap's public POI facts only (name,
  // coordinates, address, rating, price, today's hours, phone, picture). The map cards
  // (cards/impl.mjs, map_card) read the same file. Never a distance: distances from "near me"
  // searches would place the caller. For Google only the exempt place ID
  // crosses processes. Card and route consumers fetch current facts by ID.
  const today = () => new Date(now()).toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const loadPlaceIds = () => {
    if (!cacheFile) return;
    try {
      for (const [k, v] of JSON.parse(fs.readFileSync(cacheFile, "utf8"))) {
        if (PLACE_ID.test(k) && !store.places.has(k)) store.places.set(k, v);
      }
    } catch { /* none yet */ }
  };
  const rememberPlaces = (places) => {
    // A new node can receive a search before a route or a card from a
    // previous call. Preserve the earlier IDs on its first write too.
    if (!store.places.size && places.length) loadPlaceIds();
    for (const p of places) {
      const kept = store.places.get(p.id) ?? {};
      store.places.delete(p.id);
      store.places.set(p.id, isGoogle(p) ? { googlePlaceId: p.googlePlaceId } : {
        ...kept, name: p.name, lat: p.lat, lng: p.lng, ...(p.poi ? { poi: p.poi } : {}),
        ...(p.city ? { city: p.city } : {}), ...(p.citycode ? { citycode: p.citycode } : {}),
        ...(p.address ? { address: p.address } : {}), ...(p.rating ? { rating: p.rating } : {}), ...(p.price ? { price: p.price } : {}),
        ...(p.hours ? { hours: { span: p.hours.span, day: today() } } : {}), ...(p.phone ? { phone: p.phone } : {}),
        ...(p.picture ? { picture: p.picture } : {}), ...(p.kinds ? { kinds: p.kinds } : {}),
      });
    }
    while (store.places.size > 1000) store.places.delete(store.places.keys().next().value);
    if (!cacheFile || !places.length) return;
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...store.places].slice(-1000)), { mode: 0o600 });
      fs.renameSync(tmp, cacheFile);
    } catch { /* a cache */ }
  };
  const placeById = (id) => {
    if (store.places.has(id)) return store.places.get(id);
    loadPlaceIds();
    return store.places.get(id) ?? null;
  };
  const rememberCity = (sessionKey, city) => {
    if (!sessionKey || !city) return;
    store.cities.delete(sessionKey);
    store.cities.set(sessionKey, city);
    while (store.cities.size > 500) store.cities.delete(store.cities.keys().next().value);
  };

  async function run(ctx, toolCallId, params = {}, signal) {
    const action = ACTIONS.has(params.action) ? params.action : null;
    if (!action) throw new MapError("bad-action");
    if (isPublicSession(ctx?.sessionKey) && config.allowPublic === false) throw new MapError("not-available");
    const amap = lookup();
    const key = mapsKey(config);
    if (!amap && !key) throw new MapError("not-configured");
    const google = key ? createGoogleMaps({ key, fetchImpl: googleFetch, now, timeoutMs: config.timeoutMs }) : null;
    const look = args => mapLookup(action, args, { amap, google });
    // The caller's own position: only from a direct Gateway call, never from a model. As a node MCP
    // server the toolCallId never arrives; there the Gateway's guard (v-node-tool-guard
    // directOnlyArgs) refuses any non-direct call that carries `at`, so `at` arriving is the proof.
    const here = config.atFromArgs === true || isDirectInvoke(toolCallId) ? validPoint(params.at) : null;
    const region = text(params.region, 20) || store.cities.get(ctx?.sessionKey) || "";
    let result;
    if (action === "find") {
      if (!here && !text(params.near, 60)) {
        if (!text(params.query, 40)) throw new MapError("no-query");
        return { ok: true, source: "amap", datum: "gcj02", from: "none", places: [], missing: "location", via: null };
      }
      result = await look({ query: params.query, near: params.near, here, region, signal });
    } else if (action === "locate") {
      result = await look({ name: params.name, region, signal });
    } else {
      const end = (value, fallbackHere) => {
        const v = text(value, 60);
        if (!v) return fallbackHere ? { here: fallbackHere } : null;
        if (PLACE_ID.test(v)) {
          const p = placeById(v);
          if (!p) throw new MapError("unknown-id");
          if (isGoogle(p)) return { point: { googlePlaceId: p.googlePlaceId } };
          return { point: { name: p.name, lat: p.lat, lng: p.lng, ...(p.city ? { city: p.city } : {}), ...(p.citycode ? { citycode: p.citycode } : {}) } };
        }
        return { name: v };
      };
      const from = end(params.from, here);
      const to = end(params.to, null);
      if (!to) throw new MapError("no-destination");
      if (!from) return { ok: true, source: "amap", datum: "gcj02", from: "none", places: [], missing: "location", via: null };
      result = await look({ from, to, mode: MODES.has(params.mode) ? params.mode : "", region, signal });
    }
    const { found, via } = result;
    rememberPlaces([...(found.places ?? []), ...[found.route?.to, found.route?.from].filter((p) => p?.id)]);
    rememberCity(ctx?.sessionKey, found.city);
    return { ...found, via };
  }

  return {
    tools: {
      async map(ctx, toolCallId, params, signal) {
        const started = now();
        let details;
        try {
          details = await run(ctx, toolCallId, params && typeof params === "object" ? params : {}, signal);
        } catch (error) {
          const code = errorCode(error);
          details = { ok: false, ...(code.startsWith("google-") ? { source: "google" } : {}), error: code };
        }
        details.ms = now() - started;
        // A direct caller asking for details (voice) has no cards to send.
        const text = contentFor(params?.action, details, { hint: params?.details !== true });
        return { content: [{ type: "text", text }], details, data: dataFor(params?.action, details) };
      },
    },
    async selfTest() {
      const p = wgs84ToGcj02({ lat: 31.2304, lng: 121.4737 });
      if (!(distanceM(p, { lat: 31.2304, lng: 121.4737 }) > 300 && distanceM(p, { lat: 31.2304, lng: 121.4737 }) < 800)) throw new Error("gcj02 conversion is off");
      const line = [{ lat: 31.22882, lng: 121.47516 }, { lat: 31.21934, lng: 121.47403 }];
      if (JSON.stringify(decodeLine(encodeLine(line))) !== JSON.stringify(line)) throw new Error("line codec is off");
    },
  };
}
