// Places API (New), Routes API and Maps Static API. This module runs only on V,
// never in the Shanghai Amap relay or in a client. Error text stays on this side.
import fs from "node:fs";
import path from "node:path";
import { MapError, distanceM, placeId, text, validPoint, decodeLine, encodeLine, thinLine } from "./amap.mjs";

const ID = /^[a-zA-Z0-9_-]{8,255}$/u;
export const isGoogle = (p) => typeof p?.googlePlaceId === "string" && ID.test(p.googlePlaceId);
const PLACES = "https://places.googleapis.com/v1/places";
const ROUTES = "https://routes.googleapis.com/directions/v2:computeRoutes";
const LOCATION = "id,displayName,location,addressComponents,formattedAddress,utcOffsetMinutes,attributions";
const FACTS = LOCATION + ",businessStatus,primaryTypeDisplayName,rating,userRatingCount,priceLevel,priceRange,currentOpeningHours,internationalPhoneNumber";
const MODES = { walking: "WALK", bicycling: "BICYCLE", transit: "TRANSIT", driving: "DRIVE" };
const coords = (p) => ({ latitude: p.lat, longitude: p.lng });
const latLng = (p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
const named = (p) => [p.name, p.address].filter(Boolean).join(", ") || (validPoint(p) ? latLng(p) : "Google Maps");

// A server-only, API- and egress-restricted key next to the existing Amap key.
// Read on demand so node and card hot swaps and secret rotation need no new shell.
export function mapsKey(config = {}) {
  const file = config.googleMapsKeyFile || process.env.V_MAP_GOOGLE_KEY_FILE ||
    (config.keyFile && path.join(path.dirname(config.keyFile), "google-maps-server-key"));
  if (!file) return "";
  try {
    const stat = fs.statSync(file);
    return stat.isFile() && !(stat.mode & 0o077) && stat.size < 512 ? fs.readFileSync(file, "utf8").trim() : "";
  } catch { return ""; }
}

// Use universal links with the exact ID, including on iOS. A text-only search
// can silently pick a different branch of the same chain.
export function googleDetail(p) {
  if (!isGoogle(p)) return null;
  const q = new URLSearchParams({ api: "1", query: named(p), query_place_id: p.googlePlaceId });
  return `https://www.google.com/maps/search/?${q}`;
}

export function googleNavigation({ from, to, mode }) {
  if (!isGoogle(to)) return null;
  const q = new URLSearchParams({ api: "1", destination: named(to), destination_place_id: to.googlePlaceId });
  if (isGoogle(from) && !from.here) {
    q.set("origin", named(from));
    q.set("origin_place_id", from.googlePlaceId);
  }
  if (Object.hasOwn(MODES, mode)) q.set("travelmode", mode);
  return `https://www.google.com/maps/dir/?${q}`;
}

const LEVEL = { PRICE_LEVEL_FREE: "免费", PRICE_LEVEL_INEXPENSIVE: "平价", PRICE_LEVEL_MODERATE: "中等价位",
  PRICE_LEVEL_EXPENSIVE: "偏贵", PRICE_LEVEL_VERY_EXPENSIVE: "高价位" };
function priceOf(p) {
  const { startPrice: start, endPrice: end } = p.priceRange ?? {};
  const money = (v) => Number(v?.units) + (v?.nanos ?? 0) / 1e9;
  if (start?.currencyCode && /^[A-Z]{3}$/u.test(start.currencyCode) && start.currencyCode === end?.currencyCode &&
      money(start) >= 0 && money(end) > money(start) && Number.isFinite(money(end))) {
    const range = `${money(start)}–${money(end)}`;
    return start.currencyCode === "JPY" ? `${range} 日元` : `${start.currencyCode} ${range}`;
  }
  return LEVEL[p.priceLevel] ?? "";
}

// weekdayDescriptions is localized and not always Monday-first. Read dated
// periods for the place's local day, including split shifts, overnight and holidays.
export function googleHours(p, now) {
  const hours = p.currentOpeningHours, offset = p.utcOffsetMinutes;
  if (!hours) return null;
  const open = typeof hours.openNow === "boolean" ? hours.openNow : undefined;
  const spans = [];
  if (Number.isInteger(offset) && Math.abs(offset) <= 14 * 60 && Array.isArray(hours.periods)) {
    const day = Math.floor((now + offset * 60000) / 86400000) * 86400000;
    const minutes = (time) => {
      if (!time?.date) return NaN;
      const { year, month, day: date } = time.date;
      return (Date.UTC(year, month - 1, date, time.hour ?? 0, time.minute ?? 0) - day) / 60000;
    };
    const hm = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
    for (const period of hours.periods) {
      const a = minutes(period.open), b = period.close ? minutes(period.close) : 1440;
      if (!(a < 1440 && b > 0 && a < b)) continue;
      if (a <= 0 && b >= 1439) spans.push("24 小时");
      else spans.push(`${hm(Math.max(0, a))}–${b > 1440 ? "次日" : ""}${hm(b % 1440)}`);
    }
  }
  if (!spans.length && open === undefined) return null;
  return { span: spans.join("、") || (open ? "营业中" : "现在不营业"), ...(open === undefined ? {} : { open }) };
}

export function googlePlace(raw, now = Date.now()) {
  const name = text(raw?.displayName?.text, 80);
  if (!Number.isFinite(raw?.location?.latitude) || !Number.isFinite(raw?.location?.longitude)) return null;
  const point = validPoint({ lat: raw.location.latitude, lng: raw.location.longitude });
  if (!point || !name || !isGoogle({ googlePlaceId: raw?.id }) || raw.businessStatus === "CLOSED_PERMANENTLY") return null;
  const component = (type) => raw.addressComponents?.find(c => c.types?.includes(type));
  const country = text(component("country")?.shortText, 2);
  const area = text(component("administrative_area_level_1")?.longText, 30);
  const locality = text(component("locality")?.longText, 30);
  const city = country === "JP" && area === "Tokyo" ? area : locality || area || text(component("country")?.longText, 30);
  const address = text(raw.formattedAddress, 140);
  const phone = text(raw.internationalPhoneNumber, 28).replace(/[^\d+()\- ]/gu, "");
  const kind = text(raw.primaryTypeDisplayName?.text, 30);
  const hours = raw.businessStatus === "CLOSED_TEMPORARILY" ? { open: false, span: "暂停营业" } : googleHours(raw, now);
  const price = priceOf(raw);
  const attributions = (raw.attributions ?? []).map(a => text(a.provider, 64)).filter(Boolean);
  const p = {
    id: placeId("google:" + raw.id), googlePlaceId: raw.id, name, ...point,
    ...(country ? { country } : {}), ...(city ? { city } : {}), ...(address ? { address } : {}),
    ...(Number.isInteger(raw.utcOffsetMinutes) && Math.abs(raw.utcOffsetMinutes) <= 840 ? { utcOffsetMinutes: raw.utcOffsetMinutes } : {}),
    ...(phone.replace(/\D/gu, "").length >= 5 ? { phone } : {}), ...(hours ? { hours } : {}),
    ...(price ? { price } : {}), ...(kind ? { kinds: [kind] } : {}), ...(attributions.length ? { attributions } : {}),
    ...(raw.rating > 0 && raw.rating <= 5 ? { rating: { value: raw.rating, of: 5, source: "Google Maps",
      ...(Number.isInteger(raw.userRatingCount) ? { count: raw.userRatingCount } : {}) } } : {}),
  };
  return { ...p, detail: googleDetail(p), navigate: googleNavigation({ to: p }) };
}

function bounds({ lat, lng }, radius) {
  const y = radius / 111000, x = Math.min(179.999, y / Math.cos(lat * Math.PI / 180));
  const lon = v => (v + 540) % 360 - 180;
  return { rectangle: {
    low: { latitude: Math.max(-90, lat - y), longitude: lon(lng - x) },
    high: { latitude: Math.min(90, lat + y), longitude: lon(lng + x) },
  } };
}

const base = { ok: true, source: "google", datum: "wgs84" };
function stepText(step) {
  const transit = step.transitDetails;
  if (!transit) return text(step.navigationInstruction?.instructions, 100);
  const line = transit.transitLine, stops = transit.stopDetails;
  return text([line?.nameShort || line?.name, stops?.departureStop?.name, stops?.arrivalStop?.name,
    transit.stopCount ? `${transit.stopCount} 站` : ""].filter(Boolean).join(" → "), 100);
}

export function createGoogleMaps({ key, now = Date.now, fetchImpl = globalThis.fetch, timeoutMs = 5500 }) {
  async function request(url, mask, body, signal) {
    if (!key) throw new MapError("google-not-configured");
    const timer = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(url, {
      method: body ? "POST" : "GET", headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": mask, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: signal ? AbortSignal.any([signal, timer]) : timer, redirect: "error",
    });
    if (!response.ok) throw new MapError(`google-http-${response.status}`);
    return response.json();
  }
  async function search(body, fields, signal) {
    const mask = fields.split(",").map(f => "places." + f).join(",");
    const result = await request(PLACES + ":searchText", mask, { languageCode: "zh-CN", ...body }, signal);
    return (result.places ?? []).map(p => googlePlace(p, now())).filter(Boolean);
  }
  async function resolve(name, { region = "", near, full = false, signal } = {}) {
    const place = text(name, 80);
    if (!place) throw new MapError("no-name");
    const textQuery = region && !place.toLowerCase().includes(region.toLowerCase()) ? `${region} ${place}` : place;
    const places = await search({ textQuery, pageSize: 1, ...(near ? {
      locationBias: { circle: { center: coords(near), radius: 30000 } },
    } : {}) }, full ? FACTS : LOCATION, signal);
    return places[0] ?? null;
  }
  async function details(id, { full = true, signal } = {}) {
    if (!isGoogle({ googlePlaceId: id })) throw new MapError("unknown-id");
    const raw = await request(`${PLACES}/${id}?languageCode=zh-CN`, full ? FACTS : LOCATION, null, signal);
    return raw?.id === id ? googlePlace(raw, now()) : null;
  }
  async function find({ query, here, anchor, signal }) {
    const words = text(query, 40);
    if (!words) throw new MapError("no-query");
    const center = here || { lat: anchor.lat, lng: anchor.lng };
    const seen = new Map();
    for (const radius of [3000, 15000]) {
      const rows = await search({ textQuery: words, pageSize: 20, locationRestriction: bounds(center, radius),
        rankPreference: "DISTANCE" }, FACTS, signal);
      for (const p of rows) {
        const metres = distanceM(center, p);
        if (p.id === anchor?.id || p.country === "CN" || metres > radius || seen.has(p.id)) continue;
        seen.set(p.id, { ...p, metres });
      }
      if (seen.size >= 3) break;
    }
    const places = [...seen.values()].sort((a, b) => a.metres - b.metres).slice(0, 12);
    const city = anchor?.city || places[0]?.city;
    return { ...base, from: here ? "here" : "named", ...(anchor ? { anchor: anchor.name } : {}), center, places, ...(city ? { city } : {}) };
  }
  async function route({ from, to, mode, signal }) {
    const dist = distanceM(from, to);
    const wanted = mode || (dist <= 1500 ? "walking" : dist <= 40000 ? "transit" : "driving");
    const waypoint = p => isGoogle(p) ? { placeId: p.googlePlaceId } : { location: { latLng: coords(p) } };
    const compute = async travel => {
      const result = await request(ROUTES, "routes.distanceMeters,routes.duration,routes.legs.steps.distanceMeters,routes.legs.steps.navigationInstruction,routes.legs.steps.transitDetails,routes.polyline.encodedPolyline", {
        origin: waypoint(from), destination: waypoint(to), travelMode: MODES[travel], languageCode: "zh-CN", units: "METRIC",
      }, signal);
      return result.routes?.[0];
    };
    // The destination is already resolved. A failure to fetch directions
    // should still offer that exact destination in Maps without a bogus ETA.
    const available = travel => compute(travel).catch(error => {
      if (signal?.aborted || error?.name === "AbortError") throw error;
      if (error instanceof MapError || error?.name === "TimeoutError" || error?.message === "fetch failed") return null;
      throw error;
    });
    let chosen = wanted, way = await available(chosen);
    // The API can have no trains even when Google Maps has them. Keep the
    // requested mode on explicit requests and always leave a usable directions link.
    if (!way && !mode && wanted === "transit") {
      way = await available("driving");
      if (way) chosen = "driving";
    }
    const end = p => ({ name: p.name, lat: p.lat, lng: p.lng, ...(isGoogle(p) ? { id: p.id, googlePlaceId: p.googlePlaceId } : {}) });
    const link = travel => googleNavigation({ from, to, mode: travel });
    const route = { from: end(from), to: end(to), mode: chosen, open: link(chosen),
      ...(chosen !== wanted ? { asked: wanted, alternateOpen: link(wanted) } : {}) };
    const found = { ...base, from: from.here ? "here" : "named", ...(to.city ? { city: to.city } : {}), places: [] };
    if (!way || !Number.isFinite(way.distanceMeters) || !/^\d+(?:\.\d+)?s$/u.test(way.duration)) {
      return { ...found, route: { ...route, linkOnly: true, steps: [] } };
    }
    // https://developers.google.com/maps/documentation/routes/reference/rest/v2/RouteTravelMode
    const caution = ["walking", "bicycling"].includes(chosen)
      ? "Google Maps 步行和骑行路线仍在测试，可能遗漏人行道或自行车道。请以现场为准。" : "";
    const steps = (way.legs ?? []).flatMap(leg => leg.steps ?? []).map(step => ({
      text: stepText(step), metres: step.distanceMeters ?? 0,
    })).filter(step => step.text).slice(0, 40);
    const points = thinLine(decodeLine(way.polyline?.encodedPolyline ?? ""));
    return { ...found, route: { ...route, metres: way.distanceMeters, seconds: Math.round(parseFloat(way.duration)),
      steps, ...(caution ? { caution } : {}), ...(points.length >= 2 ? { line: encodeLine(points) } : {}) } };
  }
  return { resolve, details, find, route };
}

// On a 600×304 map, shops in one station can cover one another. If they
// overlap, fan the labels out and draw a short leader back to each real
// position. Do not move the places, change links, or include the caller.
function labelPositions(places, query) {
  if (places.length < 2) return places;
  const rad = Math.PI / 180;
  const x0 = places[0].lng / 360;
  const points = places.map(({ lat, lng }) => ({
    x: lng / 360 - Math.round(lng / 360 - x0), // also across the date line
    y: -Math.asinh(Math.tan(Math.max(-85.051129, Math.min(85.051129, lat)) * rad)) / (2 * Math.PI),
  }));
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const zoom = Math.max(0, Math.min(18, Math.floor(Math.log2(Math.min(480 / (right - left), 176 / (bottom - top)) / 256))));
  const unit = 256 * 2 ** zoom;
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  const geo = ({ x, y }) => ({
    lat: -Math.atan(Math.sinh((cy + y / unit) * 2 * Math.PI)) / rad,
    lng: ((cx + x / unit) * 360 + 540) % 360 - 180,
  });
  const pins = points.map(p => ({ x: (p.x - cx) * unit, y: (p.y - cy) * unit }));
  const overlaps = (a, b) => Math.abs(a.x - b.x) < 37 && Math.abs(a.y - b.y) < 47;
  const crowded = pins.map(p => pins.some(q => p !== q && overlaps(p, q)));
  if (!crowded.some(Boolean)) return places;

  query.set("center", latLng(geo({ x: 0, y: 0 })));
  query.set("zoom", String(zoom));
  const used = pins.filter((_, i) => !crowded[i]);
  return pins.map((p, i) => {
    if (!crowded[i]) return places[i];
    // A Google marker stands above its tip. Leave clear space for the
    // shops underneath, neighboring numbers and the map credits.
    const direction = pins.some(q => q.x > p.x && overlaps(p, q)) ? -1 : 1;
    for (let r = 26; r <= 170; r += 6) {
      for (let step = 0; step < 24; step++) {
        const angle = (step % 2 ? -1 : 1) * Math.ceil(step / 2) * Math.PI / 12;
        const tip = { x: p.x + direction * r * Math.cos(angle), y: p.y + r * Math.sin(angle) };
        if (Math.abs(tip.x) > 276 || tip.y < -106 || tip.y > 112 || used.some(q => overlaps(tip, q))) continue;
        if (pins.some(q => Math.abs(q.x - tip.x) < 21 && q.y > tip.y - 46 && q.y < tip.y + 12)) continue;
        used.push(tip);
        const label = geo(tip);
        const line = `${latLng(places[i])}|${latLng(label)}`;
        query.append("path", `color:0xffffff|weight:5|${line}`);
        query.append("path", `color:0xad3929ff|weight:2|${line}`);
        // A cap shows the precise end of the leader, even at phone size.
        const cap = geo({ x: p.x + (tip.x - p.x) / r, y: p.y + (tip.y - p.y) / r });
        query.append("path", `color:0xad3929ff|weight:7|${latLng(places[i])}|${latLng(cap)}`);
        return label;
      }
    }
    return places[i];
  });
}

/** Mark only public destinations. Return bytes, never the key-bearing URL. */
export async function googleCardImage(places, { key, fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (!key) throw new MapError("google-not-configured");
  if (!places.length || !places.every(p => isGoogle(p) && validPoint(p))) throw new MapError("no-map");
  const query = new URLSearchParams({ size: "600x304", scale: "2", language: "zh-CN", key });
  if (places.length === 1) { query.set("center", latLng(places[0])); query.set("zoom", "16"); }
  labelPositions(places, query).forEach((p, i) => query.append("markers", `color:0xdc432e|label:${i + 1}|${latLng(p)}`));
  const response = await fetchImpl(`https://maps.googleapis.com/maps/api/staticmap?${query}`,
    { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  if (!response.ok) throw new MapError(`google-http-${response.status}`);
  const type = String(response.headers.get("content-type") ?? "").split(";")[0];
  if (!/^image\/(png|jpeg)$/u.test(type)) throw new MapError("google-image");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 5_000_000) throw new MapError("google-image-size");
  return { type, bytes, via: "google" };
}
