// Amap looked up from the Shanghai machine. V is in Singapore and the way into China loses packets
// in the evening, so a lookup of two or three Amap requests took 2.4-6.5 s from V and 0.27-0.74 s
// through the machine (v-voice docs/places.md, 12-06). The whole lookup runs there: V sends one
// small request and gets one small gzip answer, over two kept-open SSH tunnels at once (the first
// answer wins; the machine looks each request id up once). With no answer in `timeoutMs`, V asks
// Amap itself.
//
// The machine keeps no key and writes nothing down: V sends the key with each request (inside the
// tunnel), and neither the request (it may hold the caller's position) nor the answer is logged.
//
// One relay serves text V and voice V: POST /find, /locate, /route (this tool) and /search (the
// shape voice's recommend_places used before it moved to this tool; kept until voice switches).
// POST /staticmap answers the map cards' picture as raw image bytes (markers of public places only).
import { createHash, randomUUID } from "node:crypto";
import { Agent, createServer, request } from "node:http";
import { gunzipSync, gzipSync } from "node:zlib";

import { createAmap, errorCode, MapError, text, validPoint } from "./amap.mjs";

const MAX_MARKERS = 6;

const MAX_BODY = 4096;
const MODES = new Set(["walking", "bicycling", "driving", "transit"]);

function end(value) {
  if (!value || typeof value !== "object") return null;
  const here = validPoint(value.here);
  if (here) return { here };
  const point = validPoint(value.point);
  if (point) {
    return { point: { ...point, name: text(value.point.name, 60), ...(/^\d{3,4}$/u.test(String(value.point.citycode ?? "")) ? { citycode: String(value.point.citycode) } : {}), ...(text(value.point.city, 20) ? { city: text(value.point.city, 20) } : {}) } };
  }
  const name = text(value.name, 60);
  return name ? { name } : null;
}

/** The fields an operation takes: what the client sends and what the server accepts, nothing else. */
export function relayFields(op, body = {}) {
  const region = text(body.region, 20);
  if (op === "find" || op === "search") return { query: text(body.query, 40), near: text(body.near, 60), region, here: validPoint(body.here) };
  if (op === "locate") return { name: text(body.name, 60), region };
  if (op === "route") return { from: end(body.from), to: end(body.to), mode: MODES.has(body.mode) ? body.mode : "", region };
  if (op === "staticmap") {
    const places = (Array.isArray(body.places) ? body.places : []).slice(0, MAX_MARKERS).map(validPoint);
    if (!places.length || places.some((p) => !p)) throw new MapError("bad-request");
    return { places, numbered: body.numbered === true };
  }
  throw new MapError("bad-op");
}

/** /search answers as v-voice's createAmapSearch did: `key` for the place id, null centers. */
// The old relay's key order, so an old /search answer is the same JSON text, not just the same values.
const LEGACY_FOUND = ["places", "center", "datum", "from", "anchor", "city", "source"];
const LEGACY_PLACE = ["key", "name", "lat", "lng", "datum", "rating", "price", "kinds", "address", "phone", "picture", "hours", "metres"];
const inOrder = (value, order) => {
  const out = {};
  for (const k of order) if (k in value) out[k] = value[k];
  for (const k of Object.keys(value)) if (!(k in out)) out[k] = value[k];
  return out;
};

function legacySearch(found) {
  if (found.from === "none" || found.from === "unknown") return { places: [], center: null, from: "unknown" };
  const { ok: _ok, missing: _m, ...rest } = found;
  const places = found.places.map(({ id, citycode: _c, city: _city, poi: _poi, ...place }) => inOrder({ key: id, ...place, datum: "gcj02" }, LEGACY_PLACE));
  return inOrder({ ...rest, places }, LEGACY_FOUND);
}

/**
 * The error text /search answered before (v-voice amap-relay.mjs sent the error's message). Only the
 * messages that cannot hold a request are kept; anything else is "network error".
 */
export function legacyErrorText(error) {
  const code = errorCode(error);
  if (code === "no-query") return "没有搜索词";
  if (code === "no-key") return "no key";
  if (code === "timeout") return "The operation was aborted due to timeout";
  if (/^amap-[A-Z_]+$/u.test(code)) return `amap ${code.slice(5)}`;
  if (code === "amap-error") return "amap error";
  if (/^http-\d+$/u.test(code)) return `amap HTTP ${code.slice(5)}`;
  return "network error";
}

/** The Shanghai machine's end. Listens wherever the caller says (loopback only, in production). */
export function createRelayServer({ lookup = (key) => createAmap({ key }), now = Date.now } = {}) {
  const lookups = new Map(), running = new Map();
  const lookupFor = (key) => {
    const id = createHash("sha256").update(key).digest("hex");
    if (!lookups.has(id)) { lookups.set(id, lookup(key)); while (lookups.size > 4) lookups.delete(lookups.keys().next().value); }
    return lookups.get(id);
  };
  const answer = (response, status, value) => {
    const body = gzipSync(Buffer.from(JSON.stringify(value)));
    response.writeHead(status, { "content-type": "application/json", "content-encoding": "gzip", "content-length": body.length, "cache-control": "no-store" });
    response.end(body);
  };
  const server = createServer((incoming, response) => {
    // /health, 404, and every /search answer are byte for byte what the v-voice relay sent.
    if (incoming.method === "GET" && incoming.url === "/health") return answer(response, 200, { ok: true });
    const op = incoming.method === "POST" ? /^\/(find|locate|route|search|staticmap)$/u.exec(incoming.url ?? "")?.[1] : null;
    if (!op) return answer(response, 404, { ok: false, error: "not found" });
    const legacy = op === "search";
    const key = String(incoming.headers["x-amap-key"] ?? "");
    if (!/^[\w-]{8,64}$/u.test(key)) return answer(response, 401, { ok: false, error: legacy ? "no key" : "no-key" });
    const chunks = [];
    let size = 0;
    incoming.on("data", (chunk) => { size += chunk.length; if (size > MAX_BODY) incoming.destroy(); else chunks.push(chunk); });
    incoming.on("end", async () => {
      let asked;
      try { asked = relayFields(op, JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { return answer(response, 400, { ok: false, error: legacy ? "bad request" : "bad-request" }); }
      // The same request on both tunnels is looked up once.
      const id = `${createHash("sha256").update(key).digest("hex").slice(0, 8)}:${op}:${String(incoming.headers["x-request-id"] ?? randomUUID()).slice(0, 64)}`;
      if (!running.has(id)) {
        const amap = lookupFor(key), signal = AbortSignal.timeout(8000);
        const work = op === "route" ? amap.route({ ...asked, signal }) : op === "locate" ? amap.locate({ ...asked, signal }) : op === "staticmap" ? amap.staticMap({ ...asked, signal }) : amap.find({ ...asked, signal });
        running.set(id, op === "search" ? work.then(legacySearch) : work);
        setTimeout(() => running.delete(id), 20000).unref();
      }
      const started = now();
      if (op === "staticmap") {
        try {
          const { bytes, type } = await running.get(id);
          response.writeHead(200, { "content-type": type, "content-length": bytes.length, "cache-control": "no-store" });
          return response.end(bytes);
        } catch (error) { return answer(response, 502, { ok: false, error: errorCode(error) }); }
      }
      try { answer(response, 200, { ok: true, found: await running.get(id), ms: now() - started }); }
      catch (error) { answer(response, 502, { ok: false, error: legacy ? legacyErrorText(error) : errorCode(error) }); }
    });
  });
  server.keepAliveTimeout = 60000;
  return server;
}

const tunnelAgent = new Agent({ keepAlive: true, keepAliveMsecs: 10000, maxSockets: 4 });
function post(base, op, body, headers, signal) {
  return new Promise((resolve, reject) => {
    const sent = request(new URL(`/${op}`, base), { method: "POST", agent: tunnelAgent, signal, headers: { "content-type": "application/json", "content-length": body.length, ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const raw = Buffer.concat(chunks), type = String(response.headers["content-type"] ?? "");
        if (response.statusCode === 200 && /^image\//u.test(type)) return resolve({ bytes: raw, type });
        try {
          const value = JSON.parse((response.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8"));
          if (value?.ok) resolve(value.found);
          else reject(new MapError(response.statusCode === 404 ? "relay-old" : `relay-${/^[A-Za-z0-9_-]{2,60}$/u.test(String(value?.error)) ? value.error : response.statusCode}`));
        } catch { reject(new MapError("relay-bad-answer")); }
      });
      response.on("error", () => reject(new MapError("relay-network")));
    });
    sent.on("error", (error) => reject(error?.name === "AbortError" ? error : new MapError("relay-network")));
    sent.end(body);
  });
}

/**
 * V's end: the same find/locate/route/staticMap as createAmap, asked of the relay at each of `urls` at once.
 * When none answers in `timeoutMs` (or the relay does not know the operation yet), `direct` (Amap
 * asked from V) answers instead. `via` on the result says which did: "relay" | "direct".
 */
export function createRelayLookup({ urls = [], key = "", direct = null, timeoutMs = 4000, postImpl = post } = {}) {
  const bases = urls.map((url) => String(url).trim()).filter(Boolean);
  const ask = (op, method = op) => async ({ signal, ...asked } = {}) => {
    const call = () => direct[method]({ ...asked, signal }).then((found) => ({ found, via: "direct" }));
    if (!bases.length) return call();
    // (The slower answer is let finish rather than cut off: cutting it would close that tunnel's kept-open connection.)
    const body = Buffer.from(JSON.stringify(relayFields(op, asked))), id = randomUUID();
    const limit = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    try {
      const found = await Promise.any(bases.map((base) => postImpl(base, op, body, { "x-amap-key": key, "x-request-id": id }, limit)));
      return { found, via: "relay" };
    } catch (error) {
      const first = error?.errors?.[0] ?? error;
      // Amap itself said no (a bad key, the quota): asking it again from V would say the same.
      if (signal?.aborted || /^relay-amap-/u.test(String(first?.code))) throw first;
      return call();
    }
  };
  return { available: Boolean(key), find: ask("find"), locate: ask("locate"), route: ask("route"), staticMap: ask("staticmap", "staticMap") };
}
