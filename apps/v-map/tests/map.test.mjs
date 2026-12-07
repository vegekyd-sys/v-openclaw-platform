// v-map unit tests. Every place, coordinate and key here is made up.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAmap, decodeLine, encodeLine, errorCode, MapError, navigationLink, placeFromAmap, wgs84ToGcj02 } from "../impl/amap.mjs";
import { contentFor, createImpl, isDirectInvoke, isPublicSession } from "../impl/impl.mjs";
import { createRelayLookup, createRelayServer, relayFields } from "../impl/relay.mjs";
import { build } from "../build.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const KEY = "fakekey0000000000000000000000000";
// A made-up spot in Shanghai (WGS84) and made-up places around it (GCJ-02).
const CALLER = { lat: 31.2001, lng: 121.4001 };
const NOON = Date.parse("2026-12-07T04:00:00Z"); // 12:00 in Shanghai

function poi(n, { lng = 121.41 + n * 0.001, lat = 31.198 + n * 0.001, distance = String(100 * n), ...rest } = {}) {
  return { id: `BFAKE${n}`, name: `测试川菜馆${n}`, location: `${lng},${lat}`, distance, type: "餐饮服务;中餐厅;四川菜(川菜)", cityname: "上海市", citycode: "021", address: `测试路${n}号`,
    business: { rating: "4.5", cost: "88", opentime_today: "10:00-21:30", tel: "021-00000000" }, photos: [{ url: "http://example.invalid/p.jpg" }], ...rest };
}
const ok = (body) => ({ ok: true, status: 200, json: async () => ({ status: "1", info: "OK", ...body }) });

/** A fake Amap: answers by path, records every URL. */
function fakeAmap(routes = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const handler = routes[url.pathname];
    if (!handler) throw new Error(`unexpected ${url.pathname}`);
    return handler(url, calls);
  };
  return { calls, fetchImpl };
}
const defaultRoutes = {
  "/v5/place/text": (url) => ok({ pois: [poi(0, { name: url.searchParams.get("keywords") + "（测试）", distance: "" })] }),
  "/v5/place/around": () => ok({ pois: [1, 2, 3, 4].map((n) => poi(n)) }),
  "/v3/geocode/regeo": () => ok({ regeocode: { addressComponent: { city: [], province: "上海市", citycode: "021" } } }),
  "/v5/direction/walking": () => ok({ route: { paths: [{ distance: "1200", cost: { duration: "900" }, steps: [
    { instruction: "向东步行300米右转", step_distance: "300", polyline: "121.400,31.200;121.403,31.200" },
    { instruction: "步行900米到达终点", step_distance: "900", polyline: "121.403,31.200;121.410,31.199" }] }] } }),
  "/v5/direction/driving": () => ok({ route: { paths: [{ distance: "52000", cost: { duration: "3600" }, steps: [{ instruction: "驶入高速", step_distance: "52000", polyline: "121.4,31.2;121.9,31.4" }] }] } }),
  "/v5/direction/transit/integrated": () => ok({ route: { transits: [{ distance: "9000", cost: { duration: "2400" }, segments: [
    { walking: { distance: "300", steps: [{ polyline: { polyline: "121.40,31.20;121.401,31.20" } }] }, bus: { buslines: [{ name: "测试地铁1号线(甲--乙)", departure_stop: { name: "甲站" }, arrival_stop: { name: "乙站" }, via_num: "4", distance: "8500", polyline: { polyline: "121.401,31.20;121.45,31.22" } }] } }] }] } }),
};

// ------------------------------------------------------------------ amap.mjs
test("WGS84 -> GCJ-02 moves Shanghai by a few hundred metres and leaves places outside the box alone", () => {
  const g = wgs84ToGcj02(CALLER);
  assert.ok(Math.abs(g.lat - CALLER.lat) > 0.001 && Math.abs(g.lng - CALLER.lng) > 0.003);
  assert.deepEqual(wgs84ToGcj02({ lat: 51.5, lng: -0.12 }), { lat: 51.5, lng: -0.12 });
});

test("line codec round-trips and thins", () => {
  const line = [{ lat: 31.20001, lng: 121.40001 }, { lat: 31.19, lng: 121.5 }, { lat: -1.5, lng: -70.25 }];
  assert.deepEqual(decodeLine(encodeLine(line)), line);
});

test("a POI becomes a place with a stable 12-hex id and Amap's facts only", () => {
  const a = placeFromAmap(poi(1), { now: NOON }), b = placeFromAmap(poi(1), { now: NOON + 1000 });
  assert.match(a.id, /^[0-9a-f]{12}$/u);
  assert.equal(a.id, b.id);
  assert.deepEqual(a.rating, { value: 4.5, of: 5, source: "高德" });
  assert.equal(a.price, "人均 ¥88");
  assert.deepEqual(a.hours, { span: "10:00–21:30", open: true });
  assert.equal(a.picture, "https://example.invalid/p.jpg");
});

test("find near a named place: locate in the region, then around it; the anchor itself is not a result", async () => {
  const { calls, fetchImpl } = fakeAmap({ ...defaultRoutes, "/v5/place/around": () => ok({ pois: [poi(0), poi(1), poi(2), poi(3)] }) });
  const amap = createAmap({ key: KEY, fetchImpl, now: () => NOON });
  const d = await amap.find({ query: "川菜", near: "测试广场", region: "上海" });
  assert.equal(d.from, "named");
  assert.equal(d.datum, "gcj02");
  assert.equal(calls[0].searchParams.get("region"), "上海");
  assert.equal(d.places.length, 3, "the anchor POI (id BFAKE0) is dropped");
  assert.ok(d.places.every((p) => Number.isFinite(p.metres)));
  // the anchor is cached: a second find asks only for the places around it
  await amap.find({ query: "火锅", near: "测试广场", region: "上海" });
  assert.equal(calls.filter((u) => u.pathname === "/v5/place/text").length, 1);
});

test("find here converts the caller's WGS84 position before asking Amap", async () => {
  const { calls, fetchImpl } = fakeAmap(defaultRoutes);
  const d = await createAmap({ key: KEY, fetchImpl, now: () => NOON }).find({ query: "咖啡", here: CALLER });
  const g = wgs84ToGcj02(CALLER);
  assert.equal(calls[0].searchParams.get("location"), `${g.lng.toFixed(6)},${g.lat.toFixed(6)}`);
  assert.equal(d.from, "here");
  assert.deepEqual(d.center, g);
});

test("find with neither a position nor a place says the location is missing, without asking Amap", async () => {
  const { calls, fetchImpl } = fakeAmap(defaultRoutes);
  const d = await createAmap({ key: KEY, fetchImpl }).find({ query: "咖啡" });
  assert.equal(d.missing, "location");
  assert.equal(calls.length, 0);
});

test("a name Amap does not know is from:unknown", async () => {
  const { fetchImpl } = fakeAmap({ ...defaultRoutes, "/v5/place/text": () => ok({ pois: [] }) });
  const d = await createAmap({ key: KEY, fetchImpl }).find({ query: "咖啡", near: "Nowhere Street" });
  assert.equal(d.from, "unknown");
});

test("a QPS refusal is asked once more; a bad key is a short code", async () => {
  let n = 0;
  const { fetchImpl } = fakeAmap({ ...defaultRoutes, "/v5/place/text": () => (n++ === 0 ? { ok: true, status: 200, json: async () => ({ status: "0", info: "CUQPS_HAS_EXCEEDED_THE_LIMIT" }) } : defaultRoutes["/v5/place/text"](new URL("https://x/?keywords=甲"))) });
  assert.equal((await createAmap({ key: KEY, fetchImpl }).locate({ name: "甲" })).places.length, 1);
  const bad = fakeAmap({ "/v5/place/text": () => ({ ok: true, status: 200, json: async () => ({ status: "0", info: "INVALID_USER_KEY" }) }) });
  await assert.rejects(createAmap({ key: KEY, fetchImpl: bad.fetchImpl }).locate({ name: "甲" }), (e) => e.code === "amap-INVALID_USER_KEY");
});

test("route walking from here: steps, an encoded line, and a link without the caller's position", async () => {
  const { calls, fetchImpl } = fakeAmap(defaultRoutes);
  const amap = createAmap({ key: KEY, fetchImpl });
  const d = await amap.route({ from: { here: CALLER }, to: { point: { lat: 31.196, lng: 121.405, name: "测试川菜馆1" } } });
  assert.equal(d.route.mode, "walking");
  assert.equal(d.route.metres, 1200);
  assert.equal(d.route.seconds, 900);
  assert.equal(d.route.steps.length, 2);
  assert.equal(decodeLine(d.route.line).length, 4);
  assert.ok(!d.route.open.includes("from="), "Amap starts from the phone's own location");
  assert.ok(d.route.open.startsWith("https://uri.amap.com/navigation?to=121.405000,31.196000,"));
  assert.equal(calls[0].pathname, "/v5/direction/walking");
});

test("route by distance: transit in town (citycode from the named end), driving far away, asked mode kept", async () => {
  const { calls, fetchImpl } = fakeAmap(defaultRoutes);
  const amap = createAmap({ key: KEY, fetchImpl });
  const t = await amap.route({ from: { name: "测试甲地" }, to: { point: { lat: 31.25, lng: 121.45, name: "乙", citycode: "021" } } });
  assert.equal(t.route.mode, "transit");
  assert.match(t.route.steps[1].text, /^乘测试地铁1号线，甲站上车，乙站下车（5 站）$/u);
  assert.equal(calls.find((u) => u.pathname.includes("transit")).searchParams.get("city2"), "021");
  const far = await amap.route({ from: { point: { lat: 31.2, lng: 121.4, name: "甲" } }, to: { point: { lat: 31.6, lng: 121.9, name: "乙" } } });
  assert.equal(far.route.mode, "driving");
  assert.ok(far.route.open.includes("from=121.400000,31.200000,"), "a named start is in the link");
  const asked = await amap.route({ from: { point: { lat: 31.2, lng: 121.4, name: "甲" } }, to: { point: { lat: 31.6, lng: 121.9, name: "乙" } }, mode: "walking" });
  assert.equal(asked.route.mode, "walking");
});

test("errorCode never carries a message (which could hold a position)", () => {
  assert.equal(errorCode(new MapError("amap-INVALID_USER_KEY")), "amap-INVALID_USER_KEY");
  assert.equal(errorCode(new Error(`connect ETIMEDOUT for location=${CALLER.lng},${CALLER.lat}`)), "timeout");
  assert.equal(errorCode(new Error(`boom ${CALLER.lat}`)), "network");
  assert.equal(errorCode(Object.assign(new Error("x"), { name: "AbortError" })), "timeout");
});

test("navigation link modes", () => {
  assert.match(navigationLink({ to: { lat: 1, lng: 2, name: "甲" }, mode: "transit" }), /mode=bus/u);
});

// ------------------------------------------------------------------ impl.mjs
function stubLookup() {
  const seen = [];
  const answer = (op) => async (asked) => {
    seen.push({ op, asked });
    const amap = createAmap({ key: KEY, fetchImpl: fakeAmap(defaultRoutes).fetchImpl, now: () => NOON });
    return { found: await amap[op](asked), via: "relay" };
  };
  return { seen, lookup: { available: true, find: answer("find"), locate: answer("locate"), route: answer("route") } };
}
async function implWith(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v-map-"));
  const keyFile = path.join(dir, "key");
  fs.writeFileSync(keyFile, KEY, { mode: 0o600 });
  const stub = stubLookup();
  const store = {};
  const impl = await createImpl({ config: { keyFile, ...extra.config }, store, paths: { stateDir: dir }, lookupFactory: () => stub.lookup });
  return { impl, stub, dir, store, keyFile };
}

test("the caller's position is taken only from a direct Gateway call", async () => {
  assert.equal(isDirectInvoke("rpc-delegated-1765000000000"), true);
  assert.equal(isDirectInvoke("http-delegated-1"), true);
  for (const id of ["call_abc", "toolu_01", "mcp-1b2c", "rpcx", "", undefined]) assert.equal(isDirectInvoke(id), false, String(id));
  const { impl, stub } = await implWith();
  const ctx = { sessionKey: "agent:makaron:feishu:direct:ou_test" };
  const model = await impl.tools.map(ctx, "call_1", { action: "find", query: "咖啡", at: CALLER });
  assert.equal(model.details.missing, "location", "a model's `at` is ignored");
  assert.equal(stub.seen.length, 0);
  assert.match(model.content[0].text, /请用户说一个地名/u);
  const voice = await impl.tools.map(ctx, "rpc-delegated-1", { action: "find", query: "咖啡", at: CALLER });
  assert.equal(voice.details.from, "here");
  assert.deepEqual(stub.seen[0].asked.here, CALLER);
  assert.ok(voice.details.places.length > 0);
  assert.ok(!voice.content[0].text.includes(String(CALLER.lat)), "the model's text has no coordinates");
});

test("never throws; failures are short codes without the request", async () => {
  const { impl } = await implWith();
  const boom = { available: true, find: async () => { throw new Error(`socket hang up at ${CALLER.lat},${CALLER.lng}`); } };
  const { impl: failing } = await (async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v-map-"));
    fs.writeFileSync(path.join(dir, "key"), KEY);
    return { impl: await createImpl({ config: { keyFile: path.join(dir, "key") }, store: {}, lookupFactory: () => boom }) };
  })();
  const r = await failing.tools.map({}, "rpc-x", { action: "find", query: "咖啡", at: CALLER });
  assert.equal(r.details.ok, false);
  assert.equal(r.details.error, "network");
  assert.ok(!JSON.stringify(r).includes(String(CALLER.lat)));
  assert.equal((await impl.tools.map({}, "call_1", { action: "nope" })).details.error, "bad-action");
  assert.equal((await impl.tools.map({}, "call_1", null)).details.error, "bad-action");
  const noKey = await createImpl({ config: { keyFile: "/nonexistent/key" }, store: {} });
  assert.equal((await noKey.tools.map({}, "call_1", { action: "locate", name: "甲" })).details.error, "not-configured");
});

test("public voice visitors get the tool by default; allowPublic: false turns them away", async () => {
  assert.equal(isPublicSession(`agent:makaron:feishu:direct:ou_voicepublic${"a".repeat(64)}`), true);
  assert.equal(isPublicSession("agent:makaron:feishu:direct:ou_775a"), false);
  const visitor = `agent:makaron:feishu:direct:ou_voicepublic${"b".repeat(64)}`;
  const { impl } = await implWith();
  assert.equal((await impl.tools.map({ sessionKey: visitor }, "rpc-1", { action: "find", query: "咖啡", at: CALLER })).details.from, "here");
  // the position rule is the same for them: a model call's `at` is ignored
  assert.equal((await impl.tools.map({ sessionKey: visitor }, "call_1", { action: "find", query: "咖啡", at: CALLER })).details.missing, "location");
  const { impl: closed } = await implWith({ config: { allowPublic: false } });
  assert.equal((await closed.tools.map({ sessionKey: visitor }, "rpc-1", { action: "find", query: "咖啡", at: CALLER })).details.error, "not-available");
});

test("route to an id from an earlier find, also from another process (the id file)", async () => {
  const { impl, dir, keyFile } = await implWith();
  const found = await impl.tools.map({ sessionKey: "s1" }, "call_1", { action: "find", query: "川菜", near: "测试广场", region: "上海" });
  const second = found.details.places[1];
  // another worker process: a fresh store, the same state directory
  const stub = stubLookup();
  const other = await createImpl({ config: { keyFile }, store: {}, paths: { stateDir: dir }, lookupFactory: () => stub.lookup });
  const r = await other.tools.map({ sessionKey: "s1" }, "rpc-2", { action: "route", to: second.id, at: CALLER });
  assert.equal(r.details.ok, true);
  assert.deepEqual(stub.seen[0].asked.to.point, { name: second.name, lat: second.lat, lng: second.lng, city: second.city, citycode: second.citycode });
  assert.deepEqual(stub.seen[0].asked.from, { here: CALLER });
  // the id file holds public places only: no caller position
  const idFile = fs.readFileSync(path.join(dir, "places.json"), "utf8");
  assert.ok(!idFile.includes(String(CALLER.lat)));
  assert.doesNotMatch(idFile, /"metres"/u, "no distances: from \"near me\" searches they would place the caller");
  assert.match(idFile, /"poi":"BFAKE\d"/u, "Amap's own POI id, for the store's page in the cards");
  assert.match(idFile, /"address"/u, "the public facts the map cards show");
  assert.equal((await other.tools.map({}, "call_1", { action: "route", to: "0123456789ab" })).details.error, "unknown-id");
  assert.equal((await other.tools.map({}, "call_1", { action: "route", to: "测试乙地" })).details.missing, "location");
});

test("region defaults to the city the session last looked at", async () => {
  const { impl, stub } = await implWith();
  await impl.tools.map({ sessionKey: "s2" }, "call_1", { action: "locate", name: "测试甲地", region: "上海" });
  await impl.tools.map({ sessionKey: "s2" }, "call_2", { action: "locate", name: "测试乙地" });
  assert.equal(stub.seen[1].asked.region, "上海市");
});

test("content lines are short and name the ids", () => {
  const place = placeFromAmap(poi(2), { now: NOON });
  const text = contentFor("find", { ok: true, from: "named", anchor: "测试广场", places: [place] });
  assert.match(text, new RegExp(`id ${place.id}`, "u"));
  assert.ok(text.length < 200);
});

test("the text ends with how to reply: a pick card for two or more, a place card for one, nothing for routes or voice", async () => {
  const a = placeFromAmap(poi(1), { now: NOON }), b = placeFromAmap(poi(2), { now: NOON });
  assert.match(contentFor("find", { ok: true, from: "named", anchor: "测试广场", places: [a, b] }), /map_card kind=pick/u);
  assert.match(contentFor("find", { ok: true, from: "named", anchor: "测试广场", places: [a] }), /map_card kind=place/u);
  assert.match(contentFor("locate", { ok: true, places: [a] }), /map_card kind=place/u);
  assert.doesNotMatch(contentFor("find", { ok: true, from: "named", anchor: "测试广场", places: [] }), /map_card/u);
  assert.doesNotMatch(contentFor("find", { ok: false, error: "timeout" }), /map_card/u);
  assert.doesNotMatch(contentFor("find", { ok: true, from: "named", anchor: "测试广场", places: [a, b] }, { hint: false }), /map_card/u);
  const { impl } = await implWith();
  const route = await impl.tools.map({ sessionKey: "s3" }, "call_1", { action: "route", from: "测试甲地", to: "测试乙地" });
  assert.doesNotMatch(route.content[0].text, /map_card/u);
  const found = await impl.tools.map({ sessionKey: "s3" }, "call_2", { action: "find", query: "咖啡", near: "测试广场" });
  assert.match(found.content[0].text, /map_card/u);
  const voice = await impl.tools.map({ sessionKey: "s3" }, "rpc-1", { action: "find", query: "咖啡", near: "测试广场", details: true });
  assert.doesNotMatch(voice.content[0].text, /map_card/u);
  // Voice reads this text: with details:true it is exactly what it was before the hint existed.
  assert.equal(voice.content[0].text, found.content[0].text.split("\n").slice(0, -1).join("\n"));
  assert.equal(found.content[0].text.split("\n").at(-1).length < 80, true);
});

// ------------------------------------------------------------------ relay.mjs
test("relay fields keep only what each operation takes", () => {
  assert.deepEqual(relayFields("find", { query: "甲", here: { lat: "x" }, extra: 1 }), { query: "甲", near: "", region: "", here: null });
  assert.deepEqual(relayFields("route", { from: { here: CALLER }, to: { name: "乙" }, mode: "boat" }), { from: { here: CALLER }, to: { name: "乙" }, mode: "", region: "" });
  assert.throws(() => relayFields("exec", {}));
});

async function listen(server) {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${server.address().port}`;
}

test("relay over HTTP: find/locate/route and the legacy /search; nothing written to the console", async (t) => {
  const keys = [];
  const server = createRelayServer({ lookup: (key) => { keys.push(key); return createAmap({ key, fetchImpl: fakeAmap(defaultRoutes).fetchImpl, now: () => NOON }); } });
  const url = await listen(server);
  t.after(() => server.close());
  const logged = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.join(" "));
  try {
    const client = createRelayLookup({ key: KEY, urls: [url, url], direct: { find: async () => assert.fail("direct asked") } });
    const f = await client.find({ query: "川菜", here: CALLER });
    assert.equal(f.via, "relay");
    assert.equal(f.found.from, "here");
    assert.equal(keys.length, 1, "one lookup per key");
    assert.equal((await client.locate({ name: "测试甲地" })).found.places.length, 1);
    const r = await client.route({ from: { here: CALLER }, to: { point: { lat: 31.196, lng: 121.405, name: "甲" } } });
    assert.equal(r.found.route.mode, "walking");
    // the old /search voice used before switching to this tool
    const legacy = await fetch(`${url}/search`, { method: "POST", headers: { "x-amap-key": KEY, "content-type": "application/json" }, body: JSON.stringify({ query: "川菜", near: "测试广场" }) });
    const body = await legacy.json();
    assert.equal(body.ok, true);
    assert.match(body.found.places[0].key, /^[0-9a-f]{12}$/u);
    assert.equal(body.found.places[0].id, undefined);
    assert.equal((await fetch(`${url}/find`, { method: "POST", body: "{}" })).status, 401);
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(logged, []);
});

test("relay silent or old: V asks Amap itself; Amap refusing through the relay is not asked again", async () => {
  let direct = 0;
  const directLookup = { find: async () => { direct += 1; return { ok: true, from: "here", places: [] }; } };
  const hang = createRelayLookup({ key: KEY, urls: ["http://127.0.0.1:9"], timeoutMs: 200, direct: directLookup, postImpl: (b, op, body, h, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))) });
  const t0 = Date.now();
  // AbortSignal.timeout does not hold the event loop open and this fake request has no socket that
  // would (a real one does); without this, Node 22 ends the test file before the timeout fires.
  const keepAlive = setInterval(() => {}, 1000);
  try {
    assert.equal((await hang.find({ query: "甲", here: CALLER })).via, "direct");
  } finally {
    clearInterval(keepAlive);
  }
  assert.ok(Date.now() - t0 < 1500);
  const old = createRelayLookup({ key: KEY, urls: ["x"], direct: directLookup, postImpl: async () => { throw new MapError("relay-old"); } });
  assert.equal((await old.find({ query: "甲", here: CALLER })).via, "direct");
  const refused = createRelayLookup({ key: KEY, urls: ["x"], direct: directLookup, postImpl: async () => { throw new MapError("relay-amap-INVALID_USER_KEY"); } });
  await assert.rejects(refused.find({ query: "甲" }), (e) => e.code === "relay-amap-INVALID_USER_KEY");
  assert.equal(direct, 2);
});

// ------------------------------------------------------------------ plugin shell
test("the vendored shell is the platform's, byte for byte", () => {
  const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  assert.equal(sha(path.join(root, "plugin/hotswap-shell.mjs")), sha(path.resolve(root, "../../platform/plugin-hotswap/hotswap-shell.mjs")));
});

test("the tool's description stays inside the voice budget; Codex-safe schema", () => {
  const surface = JSON.parse(fs.readFileSync(path.join(root, "plugin/surface.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "plugin/openclaw.plugin.json"), "utf8"));
  assert.deepEqual(surface.tools.map((t) => t.name), manifest.contracts.tools);
  const tool = surface.tools[0];
  assert.ok([...tool.description].length <= 160, "every 800 characters cost Gemini's first word ~120 ms");
  assert.ok(JSON.stringify(tool.parameters).length <= 800);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.equal(tool.parameters.properties.at, undefined, "the model never sees `at`");
});

test("built plugin loads through the hot-swap shell and answers", async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "v-map-build-"));
  const { rev } = build(out);
  assert.equal(fs.readFileSync(path.join(out, "current"), "utf8").trim(), rev);
  const { createHotswapShell } = await import(path.join(out, "hotswap-shell.mjs"));
  const keyFile = path.join(out, "key");
  fs.writeFileSync(keyFile, KEY, { mode: 0o600 });
  const tools = [];
  const entry = createHotswapShell({ id: "v-map", name: "V Map", description: "test", pluginRoot: out, stateDir: path.join(out, "state") });
  entry.register({ pluginConfig: { keyFile, relayUrls: [], timeoutMs: 1000 }, registerTool: (factory, opts) => tools.push({ factory, opts }), on() {}, registerGatewayMethod() {}, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(tools.length, 1);
  const tool = tools[0].factory({ sessionKey: "s" });
  assert.equal(tool.name, "map");
  // no network in the test: a model's call with no place needs no lookup
  const r = await tool.execute("call_1", { action: "find", query: "咖啡" });
  assert.equal(r.details.missing, "location");
  const status = JSON.parse(fs.readFileSync(path.join(out, "state", "procs", `${process.pid}.json`), "utf8"));
  assert.equal(status.rev, rev);
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
});
