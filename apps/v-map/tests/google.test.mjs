// Offline fixtures for both releases: neither a network call nor a user fix.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { encodeLine, placeId } from "../impl/amap.mjs";
import { createImpl as createCards } from "../impl/card-tool.mjs";
import { cardText, feishuCard, placeDetail } from "../impl/cards.mjs";
import { createGoogleMaps, googleCardImage, googleHours, googlePlace, mapsKey } from "../impl/google.mjs";
import { createImpl } from "../impl/impl.mjs";
import { inMainland } from "../impl/mainland.mjs";
import { mapLookup } from "../impl/providers.mjs";

const at = { lat: 35.681236, lng: 139.767125 };
const now = () => Date.parse("2026-03-10T15:30:00Z"); // Wed in Japan, Tue in Shanghai
const point = (day, hour, minute = 0) => ({ date: { year: 2026, month: 3, day }, hour, minute });
const place = n => ({
  id: `ChIJ_fixture_${n}`, displayName: { text: `駅前 & そば ${n}` }, location: { latitude: 35.681 + n / 1000, longitude: 139.767 },
  addressComponents: [{ types: ["country"], shortText: "JP" }, { types: ["locality"], longText: "千代田" }],
  formattedAddress: `東京 #${n}`, rating: 4.6, userRatingCount: 21, internationalPhoneNumber: "+81 3-1234-5678",
  priceRange: { startPrice: { units: "1000", currencyCode: "JPY" }, endPrice: { units: "2000", currencyCode: "JPY" } },
  utcOffsetMinutes: 540, currentOpeningHours: { openNow: true, periods: [{ open: point(11, 0), close: point(11, 1) }] },
  attributions: [{ provider: "Fixture" }],
});
const id = n => placeId("google:" + place(n).id);
const response = body => Response.json(body);
function world(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "v-map-world-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const keyFile = path.join(stateDir, "amap-web-key"), googleMapsKeyFile = path.join(stateDir, "google-maps-server-key");
  fs.writeFileSync(keyFile, "fake-mainland", { mode: 0o600 });
  fs.writeFileSync(googleMapsKeyFile, "fake-maps", { mode: 0o600 });
  const requests = [], sent = [], mainland = [];
  const config = { keyFile, googleMapsKeyFile, placesFile: path.join(stateDir, "places.json") };
  const state = { mode: "normal", numbers: [3, 1, 2, 1] };
  const fetchImpl = async (url, options = {}) => {
    const u = new URL(url), body = typeof options.body === "string" ? JSON.parse(options.body) : {};
    requests.push({ u, body, options });
    if (u.hostname === "places.googleapis.com" || u.hostname === "routes.googleapis.com") {
      assert.equal(options.headers["X-Goog-Api-Key"], "fake-maps");
      assert.ok(options.headers["X-Goog-FieldMask"]);
      assert.equal(options.redirect, "error");
      if (state.mode === "blocked") return new Response("fake-maps: private upstream response", { status: 403 });
      if (u.pathname.endsWith(":searchText")) {
        if (body.locationRestriction) return response({ places: state.numbers.map(place) });
        return response({ places: body.textQuery === "lost" ? [] : [place(9)] });
      }
      if (u.hostname === "routes.googleapis.com") {
        if (state.mode === "route-fail") return new Response("", { status: 503 });
        if (body.travelMode === "TRANSIT") return response({});
        return response({ routes: [{ distanceMeters: 710, duration: "540s",
          legs: [{ steps: [{ navigationInstruction: { instructions: "沿街步行" } }] }],
          polyline: { encodedPolyline: encodeLine([at, { lat: 35.68, lng: 139.75 }]) } }] });
      }
      const n = Number(u.pathname.split("_").at(-1));
      return response(place(state.mode === "mismatch" ? 33 : n));
    }
    if (u.hostname === "maps.googleapis.com") {
      assert.equal(u.searchParams.get("key"), "fake-maps");
      return new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "image/png" } });
    }
    if (u.pathname.includes("tenant_access_token")) return response({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (u.pathname.includes("/im/v1/images")) return response({ code: 0, data: { image_key: "img_v3_mock" } });
    if (u.pathname.includes("/im/v1/messages")) {
      sent.push(JSON.parse(body.content)); return response({ code: 0, data: { message_id: "om_id" } });
    }
    throw Error("unexpected request");
  };
  const lookupFactory = () => {
    const use = async args => { mainland.push(args); return { found: { ok: true, source: "amap", datum: "gcj02", places: [] }, via: "relay" }; };
    return { find: use, locate: use, route: use };
  };
  const make = async () => {
    const impl = await createImpl({ store: {}, now, config, paths: { stateDir }, lookupFactory, googleFetch: fetchImpl });
    return (params, call = "rpc-test") => impl.tools.map({}, call, params);
  };
  return { state, config, requests, mainland, make, sent, fetchImpl };
}

test("offline provider boundary includes mainland and Hainan, excludes neighbouring regions even inside the old rectangle", () => {
  const locations = [
    [31.2304, 121.4737, true], [39.9042, 116.4074, true], [18.25, 109.51, true], [22.543, 114.058, true],
    [22.319, 114.169, false], [22.1987, 113.5439, false], [25.033, 121.5654, false], [35.681, 139.767, false],
    [34.694, 135.502, false], [33.59, 130.401, false], [26.213, 127.68, false], [37.566, 126.978, false],
    [21.03, 105.85, false], [1.28, 103.85, false], [48.85, 2.35, false], [-33.87, 151.2, false],
  ];
  for (const [lat, lng, expected] of locations) assert.equal(inMainland({ lat, lng }), expected, `${lat},${lng}`);
});

test("with no mode change to the running host, the secret is found next to Amap and must be private", t => {
  const { config } = world(t);
  assert.equal(mapsKey(config), "fake-maps");
  if (!process.env.V_MAP_GOOGLE_KEY_FILE) assert.equal(mapsKey({ keyFile: config.keyFile }), "fake-maps");
  fs.chmodSync(config.googleMapsKeyFile, 0o644);
  assert.equal(mapsKey(config), "");
});

test("local time, overnight, split shifts, open/closed status and exact identifiers", () => {
  const hours = periods => googleHours({ utcOffsetMinutes: 540, currentOpeningHours: { openNow: true, periods } }, now());
  assert.deepEqual(hours([{ open: point(10, 23), close: point(11, 2) }, { open: point(11, 11, 30), close: point(11, 14) },
    { open: point(11, 17), close: point(12, 1) }, { open: point(12, 12), close: point(12, 20) }]),
    { open: true, span: "00:00–02:00、11:30–14:00、17:00–次日01:00" });
  assert.equal(hours([{ open: point(11, 0) }]).span, "24 小时");
  assert.equal(googleHours({}, now()), null);
  assert.equal(googlePlace({ ...place(1), businessStatus: "CLOSED_PERMANENTLY" }), null);
  assert.equal(googlePlace({ ...place(1), id: "not/a/place" }), null);
  assert.equal(googlePlace({ ...place(1), location: { latitude: null, longitude: 0 } }), null);
  const p = googlePlace(place(1), now());
  assert.equal(p.hours.span, "00:00–01:00");
  assert.equal(p.price, "1000–2000 日元");
  assert.equal(p.rating.count, 21);
  assert.equal(new URL(p.detail).searchParams.get("query_place_id"), place(1).id);
  assert.equal(new URL(p.detail).searchParams.get("query"), "駅前 & そば 1, 東京 #1");
  assert.equal(new URL(p.navigate).searchParams.get("destination_place_id"), place(1).id);
});

test("a trusted fix outranks the last city, does not go to Amap abroad or to Google at home", async t => {
  const w = world(t), run = await w.make();
  const params = { action: "find", query: "拉面", region: "上海", at };
  assert.equal((await run(params, "call_model")).details.missing, "location");
  assert.equal(w.requests.length, 0);
  const { details, data, content } = await run(params);
  assert.deepEqual([details.source, details.datum, details.from, details.center], ["google", "wgs84", "here", at]);
  assert.deepEqual(details.places.map(p => p.id), [id(1), id(2), id(3)]);
  assert.match(content[0].text, /Google Maps.*\n.*日元/u);
  assert.match(content[0].text, /map_card/u);
  assert.equal(data.center, undefined);
  assert.doesNotMatch(JSON.stringify([content, data]), /fake-maps|35\.681236|139\.767125/u);
  const { body } = w.requests[0];
  assert.equal(body.textQuery, "拉面"); assert.equal(body.rankPreference, "DISTANCE");
  assert.ok(body.locationRestriction.rectangle.low.longitude < at.lng && body.locationRestriction.rectangle.high.longitude > at.lng);
  assert.equal(w.mainland.length, 0);
  const cn = await run({ ...params, at: { lat: 31.23, lng: 121.47 }, region: "日本" });
  assert.equal(cn.details.source, "amap"); assert.equal(w.requests.length, 1);
  assert.equal((await run({ action: "locate", name: "上海外滩" })).details.datum, "gcj02");
  assert.equal(w.requests.length, 1);
});

test("named places work while planning from home, including cities without a hardcoded hint", async t => {
  const w = world(t), run = await w.make();
  const p = await run({ action: "find", near: "東京駅", region: "上海", query: "药店", details: true });
  assert.equal(p.details.from, "named"); assert.equal(w.requests[0].body.textQuery, "東京駅");
  assert.ok(p.data.center);
  assert.doesNotMatch(p.content[0].text, /map_card/u);
  assert.equal((await run({ action: "locate", name: "宇治平等院" })).details.source, "google");
  const cn = await mapLookup("locate", { name: "城隍庙" }, {
    google: { resolve: async () => ({ country: "CN" }) }, amap: { locate: async () => "domestic" },
  });
  assert.equal(cn, "domestic");
  w.state.mode = "blocked";
  const failed = await run({ action: "find", near: "大阪站", query: "药店" });
  assert.equal(failed.details.error, "google-http-403"); assert.equal(w.mainland.length, 0);
  assert.doesNotMatch(JSON.stringify(failed), /fake-maps|private upstream/u);
});

test("IDs survive a reload followed by a different search. A route back to the second branch never reveals the caller", async t => {
  const w = world(t), run = await w.make();
  await run({ action: "find", at, query: "ラーメン" });
  const reloaded = await w.make();
  w.state.numbers = [4, 5, 6];
  await reloaded({ action: "find", at, query: "ATM" });
  const entries = JSON.parse(fs.readFileSync(w.config.placesFile, "utf8"));
  assert.equal(entries.length, 6);
  assert.ok(entries.every(([, p]) => Object.keys(p).join() === "googlePlaceId"));
  const args = { action: "route", at, to: id(2), mode: "walking" };
  const { details, data, content } = await reloaded(args);
  assert.equal(details.route.to.googlePlaceId, place(2).id);
  assert.ok(details.route.line);
  assert.match(data.route.caution, /人行道/u); assert.match(content[0].text, /可能遗漏/u);
  assert.deepEqual(data.route.from, { name: "你的位置", here: true });
  assert.equal(data.route.line, undefined); assert.equal(data.route.seconds, 540);
  assert.doesNotMatch(JSON.stringify([content, data]), /fake-maps|35\.681236|139\.767125|origin=/u);
  assert.deepEqual(w.requests.at(-1).body.destination, { placeId: place(2).id });
  assert.equal(w.requests.at(-1).body.travelMode, "WALK");
  const cross = await reloaded({ ...args, at: { lat: 31.23, lng: 121.47 } });
  assert.equal(cross.details.error, "cross-region-route"); assert.equal(w.mainland.length, 0);
  w.state.mode = "mismatch";
  assert.equal((await reloaded(args)).details.route, undefined, "never route to a different returned ID");
});

test("Japan transit without routes keeps a direct transit link. No fabricated distance or time, no silent mode change", async t => {
  const w = world(t), run = await w.make();
  const args = { action: "route", from: "东京站", to: "新宿站", mode: "transit" };
  const out = await run(args);
  const q = new URL(out.details.route.open).searchParams;
  assert.equal(q.get("travelmode"), "transit");
  assert.ok(q.get("origin_place_id") && q.get("destination_place_id"));
  assert.equal(out.data.route.linkOnly, true); assert.equal(out.data.route.seconds, undefined);
  assert.equal(out.data.route.metres, undefined);
  assert.doesNotMatch(out.content[0].text, /开车|分钟|NaN|undefined/u);
  const g = createGoogleMaps({ key: "fake-maps", fetchImpl: w.fetchImpl });
  const route = await g.route({ from: { ...at, here: true }, to: googlePlace(place(50)) });
  assert.equal(route.route.mode, "driving");
  assert.equal(route.route.asked, "transit");
  assert.equal(new URL(route.route.alternateOpen).searchParams.get("travelmode"), "transit");
  w.state.mode = "route-fail";
  const failed = await run({ ...args, mode: "walking" });
  assert.equal(failed.details.route.linkOnly, true);
  assert.match(failed.details.route.open, /travelmode=walking/u);
});

test("cross-worker Google card: a numbered Google map and ID-matched links in selection order, no Amap relay, Dianping or taxi", async t => {
  const w = world(t), run = await w.make();
  await run({ action: "find", at, query: "ラーメン" });
  const cards = await createCards({ config: w.config, fetchImpl: w.fetchImpl, now });
  const ctx = { messageChannel: "feishu", deliveryContext: { to: "user:ou_test" },
    config: { channels: { feishu: { appId: "cli_test", appSecret: "fake-secret" } } } };
  const out = await cards.tools.map_card(ctx, "test", { kind: "pick", ids: [id(3), id(1)], metres: [300, 100] });
  assert.equal(out.details.sent, true);
  assert.deepEqual(out.details.google, { total: 2, loaded: 2 });
  assert.equal(out.details.dianping, undefined);
  const map = w.requests.find(c => c.u.hostname === "maps.googleapis.com").u;
  assert.deepEqual(map.searchParams.getAll("markers"), ["color:0xdc432e|label:1|35.684000,139.767000", "color:0xdc432e|label:2|35.682000,139.767000"]);
  assert.ok(w.requests.every(c => /^(places\.googleapis\.com|maps\.googleapis\.com|open\.feishu\.cn)$/u.test(c.u.hostname)));
  const card = JSON.stringify(w.sent[0]), expected = [place(3).id, place(1).id];
  assert.match(card, /img_v3_mock/u); assert.match(card, /Google Maps 详情/u);
  assert.match(card, /打电话/u);
  for (const name of ["query", "destination"]) {
    assert.deepEqual([...card.matchAll(new RegExp(name + "_place_id=([\\w-]+)", "gu"))].map(m => m[1]), expected);
  }
  assert.doesNotMatch(JSON.stringify([out, w.sent]), /fake-maps|fake-secret|35\.681236|139\.767125|amap\.com|dianping|打车过去|origin=/u);
  w.state.mode = "blocked";
  const fallback = await cards.tools.map_card({}, "test", { kind: "place", ids: [id(1)] });
  assert.match(fallback.details.text, /query_place_id=ChIJ_fixture_1/u);
  assert.match(fallback.details.text, /destination_place_id=ChIJ_fixture_1/u);
  assert.doesNotMatch(fallback.details.text, /fake-maps|undefined|NaN|高德/u);
});

test("single card, mixed selections, text fallback and existing mainland links keep their provider", () => {
  const domestic = { poi: "B012345678", name: "本地店", lat: 31, lng: 121, dianpingUrl: "https://m.dianping.com/shop/123456" };
  const foreign = { ...googlePlace(place(2), now()), dianpingUrl: domestic.dianpingUrl };
  assert.deepEqual(placeDetail(domestic), { source: "dianping", url: domestic.dianpingUrl });
  assert.equal(placeDetail(foreign).source, "google");
  const card = JSON.stringify(feishuCard({ kind: "place", places: [foreign] }));
  assert.match(card, /Google Maps 详情/u); assert.match(card, /destination_place_id=ChIJ_fixture_2/u);
  assert.doesNotMatch(card, /打车|dianping|高德/u);
  const text = cardText({ kind: "pick", places: [foreign, domestic] });
  assert.match(text, /Google Maps 详情/u); assert.match(text, /uri\.amap\.com/u);
});

test("same-building labels on a Google card are distinct and each leader starts at the exact place", async () => {
  const render = async points => {
    let params;
    const places = points.map((point, n) => Object.freeze({ ...googlePlace(place(n + 1), now()), ...point }));
    await googleCardImage(places, { key: "test", fetchImpl: async url => {
      params = new URL(url).searchParams;
      return new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } });
    } });
    const markers = params.getAll("markers").map(v => v.split("|").at(-1));
    const paths = params.getAll("path").filter(v => v.includes("weight:2|")).map(v => v.split("|").slice(-2));
    const pair = p => [p.lat, p.lng].map(n => n.toFixed(6)).join(",");
    assert.equal(new Set(markers).size, places.length);
    for (const [i, p] of places.entries()) {
      if (markers[i] !== pair(p)) assert.ok(paths.some(([a, b]) => a === pair(p) && b === markers[i]));
    }
    return { paths, params, markers };
  };
  const station = { lat: 35.6798, lng: 139.7649 };
  const single = await render([station]);
  assert.equal(single.params.get("center"), "35.679800,139.764900");
  assert.equal(single.params.get("zoom"), "16");
  assert.equal(single.paths.length, 0);
  const shops = await render(Array(6).fill(station));
  assert.equal(shops.paths.length, 6);
  const z = Number(shops.params.get("zoom"));
  const pins = shops.markers.map(s => {
    const [lat,lng] = s.split(",").map(Number);
    return [lng, Math.asinh(Math.tan(lat * Math.PI / 180)) * 180 / Math.PI].map(n => n * 256 * 2 ** z / 360);
  });
  for (const [i, a] of pins.entries()) for (const b of pins.slice(i+1)) {
    assert.ok(Math.abs(a[0]-b[0]) >= 36 || Math.abs(a[1]-b[1]) >= 46);
  }
  const mixed = await render([station, { ...station, lng: 139.76492 }, { ...station, lat: 35.683 }]);
  assert.equal(mixed.paths.length, 2);
  assert.equal(mixed.markers[2], "35.683000,139.764900");
  const dateLine = await render([{lat:1,lng:-179.99999},{lat:1,lng:179.99999}]);
  assert.equal(dateLine.paths.length, 2);
  assert.ok(Math.abs(Number(dateLine.params.get("center").split(",")[1])) > 179.9);
});
