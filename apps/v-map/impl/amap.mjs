// Amap (高德, Web service API) for the `map` tool: find places around a point or a named place,
// locate a name, and route between two places. Pure lookups: no OpenClaw imports, no logging, no
// files. The same module runs in the plugin (direct fallback from V) and on the Shanghai relay.
//
// Coordinates: Amap answers in GCJ-02. A caller's own position arrives as WGS84 (`here`) and is
// converted first; every coordinate this module returns is GCJ-02 (`datum: "gcj02"`).
//
// Ported from v-voice lab/realtime-direct-tools/amap.mjs (PR #356): same place fields, same
// anchor cache and the same 3 km / 15 km search, plus locate and route.
import { createHash } from "node:crypto";
import { Agent, request } from "node:https";

// ------------------------------------------------------------------ WGS84 -> GCJ-02
const A = 6378245, EE = 0.006693421622965943;
// (The published rough box, as v-voice has it: the relay's /search must answer exactly as before.)
const outOfChina = ({ lat, lng }) => lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
function shift(x, y) {
  const lat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x)) + (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3
    + (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3 + (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  const lng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x)) + (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3
    + (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3 + (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
  return { lat, lng };
}
/** A WGS84 position (a phone's) as Amap draws it; outside China the two are the same. */
export function wgs84ToGcj02(point) {
  if (outOfChina(point)) return { lat: point.lat, lng: point.lng };
  const d = shift(point.lng - 105, point.lat - 35), rad = point.lat / 180 * Math.PI, magic = 1 - EE * Math.sin(rad) ** 2, root = Math.sqrt(magic);
  return { lat: point.lat + d.lat * 180 / (A * (1 - EE) / (magic * root) * Math.PI), lng: point.lng + d.lng * 180 / (A / root * Math.cos(rad) * Math.PI) };
}

/** A position the tool accepts: finite, on the globe. */
export function validPoint(value) {
  const lat = Number(value?.lat), lng = Number(value?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

export function distanceM(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

// ------------------------------------------------------------------ small text helpers
export const text = (value, limit) => typeof value === "string" ? Array.from(value.replace(/\s+/gu, " ").trim()).slice(0, limit).join("") : "";
const lngLat = (value) => { const [lng, lat] = String(value ?? "").split(",").map(Number); return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null; };
const at6 = (point) => `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`;
/** The place id every surface shares: 12 hex of Amap's POI id, the same for the same POI each time. */
export const placeId = (poiId) => createHash("sha256").update(String(poiId)).digest("hex").slice(0, 12);
const sameName = (a, b) => { const x = a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), y = b.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""); return x && y && (x.includes(y) || y.includes(x)); };
function distinctPlaces(places) {
  const kept = [];
  for (const place of places) if (!kept.some((other) => { const apart = distanceM(other, place); return apart < 8 || (apart < 40 && sameName(other.name, place.name)); })) kept.push(place);
  return kept;
}

// "10:00-14:30 17:00-21:30" -> today's span, and whether it is open now (Asia/Shanghai).
export function hoursToday(value, now) {
  const slots = [...String(value ?? "").matchAll(/(\d{1,2}:\d{2})\s*[-–~至]\s*(\d{1,2}:\d{2})/gu)].map(([, opens, closes]) => ({ opens, closes: closes === "24:00" ? "00:00" : closes }));
  if (!slots.length) return null;
  const span = slots.map((slot) => `${slot.opens}–${slot.closes}`).join(", ");
  const clock = new Date(now).toLocaleTimeString("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false });
  const minutes = (hm) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };
  const t = minutes(clock);
  const open = slots.some((slot) => { const from = minutes(slot.opens), to = minutes(slot.closes); return to > from ? t >= from && t < to : t >= from || t < to; });
  return { span, open };
}

// Amap's own POI id (public; e.g. B0KKH77Q1R): the key to its detail page.
const POI_ID = /^[A-Z0-9]{6,20}$/u;
/** Amap's page for one store (photos, reviews, hours; opens the Amap app on a phone that has it), or null. */
export const detailLink = (place) => (POI_ID.test(String(place?.poi ?? "")) ? `https://uri.amap.com/poidetail?poiid=${place.poi}&callnative=1` : null);

/** One Amap POI as every surface sees it: facts only, each from Amap. */
export function placeFromAmap(poi, { now = Date.now() } = {}) {
  const point = lngLat(poi?.location), name = text(poi?.name, 60);
  if (!point || !name) return null;
  const business = poi.business ?? {}, rating = Number(business.rating), cost = Number(business.cost);
  const phone = text(String(business.tel ?? "").split(/[;；]/u)[0], 24).replace(/[^\d+()\- ]/gu, "");
  const picture = (Array.isArray(poi.photos) ? poi.photos : []).map((photo) => String(photo?.url ?? "").replace(/^http:\/\//u, "https://")).find((url) => /^https:\/\//u.test(url) && url.length < 1200) ?? "";
  const hours = hoursToday(business.opentime_today, now);
  const kinds = [...String(poi.type ?? "").split(";").slice(-1), ...String(business.tag ?? "").split(/[,，]/u).slice(0, 3)].map((value) => text(value, 30)).filter(Boolean);
  const metres = Number(poi.distance);
  return {
    id: placeId(poi.id ?? name + poi.location), name, lat: point.lat, lng: point.lng,
    ...(POI_ID.test(String(poi.id ?? "")) ? { poi: String(poi.id) } : {}),
    ...(Number.isFinite(metres) && poi.distance !== "" ? { metres: Math.round(metres) } : {}),
    ...(Number.isFinite(rating) && rating > 0 ? { rating: { value: Math.round(rating * 10) / 10, of: 5, source: "高德" } } : {}),
    ...(Number.isFinite(cost) && cost > 0 ? { price: `人均 ¥${Math.round(cost)}` } : {}),
    ...(hours ? { hours } : {}),
    ...(kinds.length ? { kinds: [...new Set(kinds)].slice(0, 4) } : {}),
    ...(text(poi.address, 120) ? { address: text(poi.address, 120) } : {}),
    ...(phone.replace(/\D/gu, "").length >= 5 ? { phone } : {}),
    ...(picture ? { picture } : {}),
    ...(text(poi.cityname, 20) ? { city: text(poi.cityname, 20) } : {}),
    ...(/^\d{3,4}$/u.test(String(poi.citycode ?? "")) ? { citycode: String(poi.citycode) } : {}),
  };
}

// ------------------------------------------------------------------ route line
/** A "lng,lat;lng,lat" polyline thinned to at most `max` points (always keeps both ends). */
export function thinLine(points, max = 300) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}
/** Google's encoded polyline (precision 5, lat then lng): ~1.7 KB for a 5 km walk. */
export function encodeLine(points) {
  let out = "", prevLat = 0, prevLng = 0;
  const put = (delta) => { let v = delta < 0 ? ~(delta << 1) : delta << 1; while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const { lat, lng } of points) {
    const la = Math.round(lat * 1e5), ln = Math.round(lng * 1e5);
    put(la - prevLat); put(ln - prevLng); prevLat = la; prevLng = ln;
  }
  return out;
}
export function decodeLine(encoded) {
  const points = []; let i = 0, lat = 0, lng = 0;
  const take = () => { let result = 0, shiftBits = 0, b; do { b = encoded.charCodeAt(i++) - 63; result |= (b & 0x1f) << shiftBits; shiftBits += 5; } while (b >= 0x20); return result & 1 ? ~(result >> 1) : result >> 1; };
  while (i < encoded.length) { lat += take(); lng += take(); points.push({ lat: lat / 1e5, lng: lng / 1e5 }); }
  return points;
}
const polylinePoints = (value) => String(typeof value === "string" ? value : value?.polyline ?? "").split(";").map(lngLat).filter(Boolean);

/** The link that opens Amap's navigation to `to` (from `from` when it is a named place). */
export function navigationLink({ from, to, mode }) {
  const m = { walking: "walk", bicycling: "ride", driving: "car", transit: "bus" }[mode] ?? "walk";
  const end = (p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)},${encodeURIComponent(p.name ?? "")}`;
  // The caller's own position is never put in the link: Amap starts from the phone's location.
  const start = from?.named ? `from=${end(from)}&` : "";
  return `https://uri.amap.com/navigation?${start}to=${end(to)}&mode=${m}&coordinate=gaode&callnative=1`;
}

// ------------------------------------------------------------------ static map
/**
 * Amap Web static map (restapi /v3/staticmap): the places' markers only (never the caller),
 * numbered for a pick. scale 1 is about 75 KB; scale 2 (about 280 KB) took a minute from V.
 */
export function staticMapUrl(places, { key, numbered = false, width = 750, height = 360, scale = 1 } = {}) {
  const q = new URLSearchParams({ size: `${width}*${height}`, scale: String(scale), key });
  if (places.length === 1) { q.set("location", at6(places[0])); q.set("zoom", "16"); }
  q.set("markers", places.map((p, i) => `mid,0xE8453C,${numbered ? String(i + 1) : "A"}:${at6(p)}`).join("|"));
  return `https://restapi.amap.com/v3/staticmap?${q}`;
}
/** The static map's bytes: {bytes, type}. Amap answers errors as JSON (status 0 and an info code). */
export async function fetchStaticMap({ key = "", places = [], numbered = false, signal, fetchImpl = amapFetch } = {}) {
  if (!key) throw new MapError("no-key");
  const response = await fetchImpl(staticMapUrl(places, { key, numbered }), { signal, accept: "image/*" });
  if (!response.ok) throw new MapError(`http-${response.status}`);
  const type = String(response.headers?.get?.("content-type") ?? "").split(";")[0].trim();
  if (!/^image\/(png|jpeg)$/u.test(type)) {
    const info = String((await response.json().catch(() => null))?.info ?? "");
    throw new MapError(/^[A-Z_]{3,40}$/u.test(info) ? `amap-${info}` : "amap-not-image");
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 5_000_000) throw new MapError("amap-image-size");
  return { bytes, type };
}

// ------------------------------------------------------------------ transport
// Amap is in mainland China and V is not: a connection takes 0.3-2 s to open, so requests go on
// one kept-alive connection, and each address is given 3 s to answer (v-voice, 12-06).
const keepAlive = new Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 4 });
// (Not fetch: its 250 ms per address times every address out from V, UND_ERR_CONNECT_TIMEOUT.)
export function amapFetch(url, { signal, accept = "application/json" } = {}) {
  return new Promise((resolve, reject) => {
    const sent = request(url, { agent: keepAlive, autoSelectFamilyAttemptTimeout: 3000, headers: { accept }, signal }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const body = Buffer.concat(chunks);
        // fetch's shape, as far as the callers use it (the static map reads the type and the bytes).
        resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, headers: { get: (name) => response.headers[String(name).toLowerCase()] ?? null }, json: async () => JSON.parse(body.toString("utf8")), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) });
      });
      response.on("error", reject);
    });
    // Node's own errors name Amap's address, never the query; still, callers report only a code.
    sent.on("error", reject);
    sent.end();
  });
}

/** An error the tool may show: a short code, never the request (which may hold a position). */
export class MapError extends Error {
  constructor(code) { super(code); this.name = "MapError"; this.code = code; }
}
/** Any error as one of the codes the tool shows. */
export function errorCode(error) {
  if (error instanceof MapError || error?.name === "MapError") return String(error.code);
  if (error?.name === "TimeoutError" || error?.name === "AbortError" || /timed? ?out|ETIMEDOUT/iu.test(String(error?.message))) return "timeout";
  // A bug in this code, not the network (fetch's own failure is a TypeError "fetch failed"): the
  // node MCP server rolls a fresh release back after a few of these (mcp/server.mjs).
  if (error instanceof ReferenceError || error instanceof SyntaxError || error instanceof RangeError || (error instanceof TypeError && !/fetch|network|socket|ECONN|ENOTFOUND|EAI_AGAIN/iu.test(String(error.message)))) return "internal";
  return "network";
}

const MODES = ["walking", "bicycling", "driving", "transit"];

/**
 * The lookups, on one Amap key. `fetchImpl(url, {signal})` resolves {ok, status, json()}.
 * Every method answers the `details` shape of the map tool (docs: apps/v-map/README.md).
 */
export function createAmap({ key = "", fetchImpl = amapFetch, now = Date.now, timeoutMs = 6000, limit = 12, cacheSize = 300 } = {}) {
  const get = async (path, query, signal, again = true) => {
    if (!key) throw new MapError("no-key");
    const url = new URL(`https://restapi.amap.com${path}`);
    for (const [name, value] of Object.entries({ ...query, key })) url.searchParams.set(name, value);
    const timer = AbortSignal.timeout(timeoutMs), both = signal ? AbortSignal.any([signal, timer]) : timer;
    const response = await fetchImpl(url, { signal: both });
    if (!response.ok) throw new MapError(`http-${response.status}`);
    const body = await response.json();
    // Amap answers 200 with status "0" and an `info` code for a bad key, a used-up quota and the like.
    if (String(body?.status) !== "1") {
      const info = String(body?.info ?? "");
      // A personal key allows a few requests a second: once more, a little later.
      if (again && /CUQPS|QPS_HAS_EXCEEDED/u.test(info)) { await new Promise((resolve) => setTimeout(resolve, 400)); return get(path, query, signal, false); }
      throw new MapError(/^[A-Z_]{3,40}$/u.test(info) ? `amap-${info}` : "amap-error");
    }
    return body;
  };

  // Names are cached (the key is personal: a few requests a second, shared by text and voice V).
  const anchors = new Map();
  const remember = (cacheKey, value) => { anchors.delete(cacheKey); anchors.set(cacheKey, { value, at: now() }); while (anchors.size > cacheSize) anchors.delete(anchors.keys().next().value); };
  const locatePlace = async (name, region, signal) => {
    const cacheKey = `${region}\u0000${name}`;
    const hit = anchors.get(cacheKey);
    if (hit && now() - hit.at < 24 * 3600_000) return hit.value;
    const body = await get("/v5/place/text", { keywords: name, page_size: "1", show_fields: "business,photos", ...(region ? { region } : {}) }, signal);
    const place = placeFromAmap(body?.pois?.[0], { now: now() });
    remember(cacheKey, place);
    return place;
  };
  // The citycode transit needs for a point that is not a named place (the caller's position).
  const cityOf = async (point, signal) => {
    const body = await get("/v3/geocode/regeo", { location: at6(point) }, signal);
    const c = body?.regeocode?.addressComponent ?? {};
    return { citycode: /^\d{3,4}$/u.test(String(c.citycode ?? "")) ? String(c.citycode) : "", city: text(typeof c.city === "string" && c.city ? c.city : c.province, 20) };
  };
  // Around a point: within 3 km in Amap's own order, else the nearest within 15 km.
  const around = async (center, words, signal) => {
    const ask = (radius, sortrule) => get("/v5/place/around", { location: at6(center), keywords: words, radius: String(radius), sortrule, page_size: "20", show_fields: "business,photos" }, signal)
      .then((body) => ({ city: text(body?.pois?.[0]?.cityname, 20), places: (body?.pois ?? []).map((poi) => placeFromAmap(poi, { now: now() })).filter(Boolean) }));
    const near = await ask(3000, "weight");
    return near.places.length >= 3 ? near : ask(15000, "distance");
  };

  /** One end of a route: {here: WGS84} | {name} | {point: {lat, lng, name}} (GCJ-02). */
  const endpoint = async (end, region, signal) => {
    if (end?.here) { const p = wgs84ToGcj02(end.here); return { name: "你的位置", lat: p.lat, lng: p.lng, here: true }; }
    if (end?.point) return { name: text(end.point.name, 60) || "目的地", lat: end.point.lat, lng: end.point.lng, named: true, ...(end.point.citycode ? { citycode: end.point.citycode } : {}), ...(end.point.city ? { city: end.point.city } : {}) };
    const name = text(end?.name, 60);
    if (!name) return null;
    const place = await locatePlace(name, region, signal);
    return place ? { name: place.name, lat: place.lat, lng: place.lng, named: true, id: place.id, ...(place.citycode ? { citycode: place.citycode } : {}), ...(place.city ? { city: place.city } : {}) } : { unknown: name };
  };

  const stepsOf = (mode, path) => {
    if (mode !== "transit") {
      return (path.steps ?? []).map((step) => ({ text: text(step.instruction, 80), metres: Math.round(Number(step.step_distance ?? step.distance) || 0), line: polylinePoints(step.polyline) }));
    }
    const steps = [];
    for (const segment of path.segments ?? []) {
      const walk = segment.walking;
      if (walk && Number(walk.distance) > 0) steps.push({ text: `步行 ${Math.round(Number(walk.distance))} 米`, metres: Math.round(Number(walk.distance)), line: (walk.steps ?? []).flatMap((s) => polylinePoints(s.polyline)) });
      for (const line of segment.bus?.buslines?.slice(0, 1) ?? []) {
        const stops = Number(line.via_num) >= 0 ? `（${Number(line.via_num) + 1} 站）` : "";
        steps.push({ text: `乘${text(line.name, 40).replace(/\(.*\)$/u, "")}，${text(line.departure_stop?.name, 20)}上车，${text(line.arrival_stop?.name, 20)}下车${stops}`, metres: Math.round(Number(line.distance) || 0), line: polylinePoints(line.polyline) });
      }
      const rail = segment.railway;
      if (rail?.name) steps.push({ text: `乘${text(rail.name, 30)}，${text(rail.departure_stop?.name, 20)}到${text(rail.arrival_stop?.name, 20)}`, metres: Math.round(Number(rail.distance) || 0), line: [] });
    }
    return steps;
  };

  return {
    available: Boolean(key),

    /** The static map of these places (markers only): {bytes, type}. */
    staticMap: ({ places, numbered, signal } = {}) => fetchStaticMap({ key, places, numbered, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs), fetchImpl }),

    /** Places for `query` around the caller (`here`, WGS84) or a named place (`near`). */
    async find({ query, near = "", here = null, region = "", signal } = {}) {
      const words = text(query, 40);
      if (!words) throw new MapError("no-query");
      const named = here ? "" : text(near, 60);
      if (!here && !named) return { ok: true, source: "amap", datum: "gcj02", from: "none", places: [], missing: "location" };
      const anchor = named ? await locatePlace(named, text(region, 20), signal) : null;
      if (named && !anchor) return { ok: true, source: "amap", datum: "gcj02", from: "unknown", places: [] };
      const center = here ? wgs84ToGcj02(here) : { lat: anchor.lat, lng: anchor.lng };
      const nearby = await around(center, words, signal);
      const places = distinctPlaces(nearby.places).filter((place) => !anchor || place.id !== anchor.id)
        .map((place) => ({ ...place, metres: place.metres ?? distanceM(center, place) })).slice(0, limit);
      const city = anchor?.city || nearby.city;
      return { ok: true, source: "amap", datum: "gcj02", from: here ? "here" : "named", ...(anchor ? { anchor: anchor.name } : {}), ...(city ? { city } : {}), center, places };
    },

    /** The place a name stands for (first match, in `region` when given). */
    async locate({ name, region = "", signal } = {}) {
      const named = text(name, 60);
      if (!named) throw new MapError("no-name");
      const place = await locatePlace(named, text(region, 20), signal);
      if (!place) return { ok: true, source: "amap", datum: "gcj02", from: "unknown", places: [] };
      return { ok: true, source: "amap", datum: "gcj02", from: "named", anchor: place.name, ...(place.city ? { city: place.city } : {}), center: { lat: place.lat, lng: place.lng }, places: [place] };
    },

    /**
     * A route between two ends (see `endpoint`). `mode`: walking | bicycling | driving | transit;
     * by distance when missing: walking up to 1.5 km, transit up to 40 km, else driving.
     */
    async route({ from, to, mode = "", region = "", signal } = {}) {
      const reg = text(region, 20);
      const [a, b] = await Promise.all([endpoint(from, reg, signal), endpoint(to, reg, signal)]);
      if (!a) return { ok: true, source: "amap", datum: "gcj02", from: "none", places: [], missing: "location" };
      if (!b) throw new MapError("no-destination");
      if (a.unknown || b.unknown) return { ok: true, source: "amap", datum: "gcj02", from: "unknown", places: [], unknown: a.unknown ?? b.unknown };
      const straight = distanceM(a, b);
      let chosen = MODES.includes(mode) ? mode : straight <= 1500 ? "walking" : straight <= 40000 ? "transit" : "driving";
      const query = { origin: at6(a), destination: at6(b), show_fields: "cost,polyline" };
      let path;
      if (chosen === "transit") {
        let citycode = b.citycode || a.citycode;
        if (!citycode) citycode = (await cityOf(b, signal)).citycode;
        const body = citycode ? await get("/v5/direction/transit/integrated", { ...query, city1: a.citycode || citycode, city2: citycode }, signal) : null;
        path = body?.route?.transits?.[0];
        // No public transport between them (or no city): drive instead; `asked` says so.
        if (!path) chosen = "driving";
      }
      if (chosen !== "transit") {
        const body = await get(`/v5/direction/${chosen}`, query, signal);
        path = body?.route?.paths?.[0];
      }
      if (!path) return { ok: true, source: "amap", datum: "gcj02", from: a.here ? "here" : "named", places: [], route: null };
      const steps = stepsOf(chosen, path);
      const line = thinLine(steps.flatMap((s) => s.line));
      const metres = Math.round(Number(path.distance) || 0);
      const seconds = Math.round(Number(path.cost?.duration ?? path.duration) || 0);
      const end = (p) => ({ name: p.name, lat: p.lat, lng: p.lng, ...(p.id ? { id: p.id } : {}) });
      const city = b.city || a.city;
      return {
        ok: true, source: "amap", datum: "gcj02", from: a.here ? "here" : "named", ...(city ? { city } : {}), places: [],
        route: {
          id: placeId(`${chosen}:${at6(a)}:${at6(b)}`), mode: chosen, ...(mode && mode !== chosen ? { asked: mode } : {}), metres, seconds,
          from: end(a), to: end(b),
          steps: steps.map(({ text: t, metres: m }) => ({ text: t, metres: m })).filter((s) => s.text).slice(0, 40),
          ...(line.length >= 2 ? { line: encodeLine(line) } : {}),
          open: navigationLink({ from: a, to: b, mode: chosen }),
        },
      };
    },
  };
}
