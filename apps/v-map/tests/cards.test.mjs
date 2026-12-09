// The map cards (impl/cards.mjs) and the map_card tool (impl/card-tool.mjs): Feishu gets a native
// card (static map uploaded as the bot; per place the address, 「打电话」, 「打车过去」 (posts a ride request
// as the person who taps) and 「导航」); other channels get text; the caller's position is never
// drawn or linked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createImpl, dianpingMobileUrl, matchesDianpingTitle } from "../impl/card-tool.mjs";
import { createAmap } from "../impl/amap.mjs";
import { createRelayLookup, createRelayServer } from "../impl/relay.mjs";
import { cardText, dialNumber, feishuCard, rideText, staticMapUrl } from "../impl/cards.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PLACES = [0, 1, 2].map((i) => ({ id: `0123456789a${i}`, name: `测试咖啡${i}`, lat: 31.2 + i / 1000, lng: 121.4 + i / 1000, address: `测试路 ${i} 号`, rating: { value: 4.6, of: 5 }, hours: { span: "08:00–22:00", day: "2026-12-07" }, phone: "021-1234567" }));

function world({ image = true, imageDelayMs = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-cards-"));
  const placesFile = path.join(dir, "places.json");
  fs.writeFileSync(placesFile, JSON.stringify(PLACES.map(({ id, ...p }) => [id, p])));
  const keyFile = path.join(dir, "key");
  fs.writeFileSync(keyFile, "test-key\n", { mode: 0o600 });
  const calls = [];
  const json = (body) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, body: init.body });
    if (u.startsWith("https://restapi.amap.com/v3/staticmap")) await new Promise((r) => setTimeout(r, imageDelayMs));
    if (u.startsWith("https://restapi.amap.com/v3/staticmap")) return image ? { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } : json({ status: "0", info: "INVALID_USER_KEY" });
    if (u.includes("tenant_access_token")) return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (u.includes("/im/v1/images")) return json({ code: 0, data: { image_key: "img_v3_map" } });
    if (u.includes("/im/v1/messages")) return json({ code: 0, data: { message_id: "om_card" } });
    return { ok: false, status: 404, headers: new Headers(), json: async () => ({ code: 404 }) };
  };
  const config = { channels: { feishu: { appId: "cli_test", appSecret: "test-secret" } } };
  return { placesFile, keyFile, calls, fetchImpl, config, now: () => Date.parse("2026-12-07T06:00:00Z") };
}
const sentCard = (calls) => JSON.parse(JSON.parse(calls.find((c) => c.url.includes("/im/v1/messages")).body).content);

test("static map: the places' markers only, numbered for a pick", () => {
  const url = new URL(staticMapUrl(PLACES, { key: "k", numbered: true }));
  assert.equal(url.searchParams.get("markers"), "mid,0xE8453C,1:121.400000,31.200000|mid,0xE8453C,2:121.401000,31.201000|mid,0xE8453C,3:121.402000,31.202000");
  assert.equal(url.searchParams.get("location"), null, "Amap fits the markers");
  const one = new URL(staticMapUrl([PLACES[0]], { key: "k" }));
  assert.equal(one.searchParams.get("location"), "121.400000,31.200000");
});

const buttons = (card) => card.body.elements.filter((e) => e.tag === "column_set").map((row) => row.columns.map((c) => c.elements[0]));
const labels = (row) => row.map((b) => [b.text.content, b.type]);

test("pick card: per place the address on its own line, then 打电话 / 打车过去 / 导航; no 「选这家」", () => {
  const card = feishuCard({ kind: "pick", places: PLACES, metres: [120, 450, 1300], imageKey: "img", today: "2026-12-07", expiresAt: 1, chatType: "p2p" });
  const text = JSON.stringify(card);
  assert.equal(card.schema, "2.0");
  const rows = buttons(card);
  assert.equal(rows.length, 3);
  for (const [i, p] of PLACES.entries()) {
    assert.deepEqual(labels(rows[i]), [["打电话", "primary_filled"], ["打车过去", "default"], ["导航", "default"]]);
    assert.equal(rows[i][0].behaviors[0].default_url, "tel://021-1234567");
    assert.deepEqual(rows[i][1].behaviors, [{ type: "callback", value: { oc: "ocf1", k: "quick", a: "feishu.payload.button", q: rideText(p), c: { e: 1, t: "p2p" } } }]);
    assert.match(rows[i][2].behaviors[0].default_url, /uri\.amap\.com\/navigation/u);
    // the address alone on its line (a long press copies just it), outside the tappable area
    assert.ok(card.body.elements.some((e) => e.tag === "markdown" && e.content === `<font color='grey'>${p.address}</font>`));
  }
  assert.equal(rideText({ ...PLACES[1], city: "上海市" }), "帮我打车去 测试咖啡1（上海市测试路 1 号），先报价，我确认了再叫");
  assert.doesNotMatch(text, /选这家|我选|```/u);
  assert.match(text, /120 m · 4\.6 分 · 今天 08:00–22:00/u);
  assert.equal((text.match(/uri\.amap\.com\/navigation/gu) ?? []).length, 3);
  // yesterday's hours are not shown as today's
  assert.doesNotMatch(JSON.stringify(feishuCard({ kind: "pick", places: PLACES, today: "2026-12-08" })), /今天/u);
  assert.match(cardText({ kind: "pick", places: PLACES, today: "2026-12-07" }), /^1\. 测试咖啡0[\s\S]*电话 021-1234567[\s\S]*回复序号选择。$/u);
});

test("no phone number: 「打车过去」 leads; the dialled number is the first Amap lists", () => {
  const [row] = buttons(feishuCard({ kind: "place", places: [{ ...PLACES[0], phone: "" }], today: "2026-12-07" }));
  assert.deepEqual(labels(row), [["打车过去", "primary_filled"], ["导航", "default"]]);
  assert.equal(dialNumber("021-63355999;13800000000"), "021-63355999");
  assert.equal(dialNumber("（021）6335 5999"), "02163355999");
  assert.equal(dialNumber("暂无"), null);
  assert.equal(dialNumber(undefined), null);
});

test("map_card on Feishu: static map uploaded as the bot, card sent to the conversation", async () => {
  const w = world();
  const impl = await createImpl({ config: { placesFile: w.placesFile, keyFile: w.keyFile }, store: {}, fetchImpl: w.fetchImpl, now: w.now });
  const ctx = { messageChannel: "feishu", deliveryContext: { to: "user:ou_test" }, config: w.config };
  const r = await impl.tools.map_card(ctx, "call_1", { kind: "place", ids: [PLACES[0].id], metres: [300] });
  assert.equal(r.details.sent, true);
  assert.equal(r.details.image, true);
  assert.match(r.content[0].text, /已发地图卡片/u);
  const msg = w.calls.find((c) => c.url.includes("/im/v1/messages"));
  assert.match(msg.url, /receive_id_type=open_id/u);
  const card = sentCard(w.calls);
  assert.equal(card.header.title.content, "测试咖啡0");
  assert.match(JSON.stringify(card), /"img_key":"img_v3_map"/u);
  assert.match(JSON.stringify(card), /uri\.amap\.com\/navigation\?to=121\.400000,31\.200000/u);
  assert.match(JSON.stringify(card), /300 m/u);
  assert.ok(!w.calls.some((c) => /test-key/u.test(c.body ?? "")), "the Amap key goes only to Amap");
});

test("map_card: no picture is no failure; unknown ids refused; other channels get text", async () => {
  const w = world({ image: false });
  const impl = await createImpl({ config: { placesFile: w.placesFile, keyFile: w.keyFile }, store: {}, fetchImpl: w.fetchImpl, now: w.now });
  const group = { messageChannel: "feishu", deliveryContext: { to: "chat:oc_group" }, config: w.config };
  const r = await impl.tools.map_card(group, "call_1", { kind: "pick", ids: PLACES.map((p) => p.id) });
  assert.equal(r.details.sent, true);
  assert.equal(r.details.image, false);
  assert.equal(r.details.imageWhy, "amap-INVALID_USER_KEY");
  assert.match(w.calls.find((c) => c.url.includes("/im/v1/messages")).url, /receive_id_type=chat_id/u);
  assert.doesNotMatch(JSON.stringify(sentCard(w.calls)), /"t":"p2p"/u, "an oc_ chat is left to the channel to type");
  assert.equal((await impl.tools.map_card(group, "call_2", { kind: "pick", ids: ["ffffffffffff", PLACES[0].id] })).details.error, "unknown-id");
  assert.equal((await impl.tools.map_card(group, "call_3", { kind: "pick", ids: [PLACES[0].id] })).details.error, "no-ids");
  assert.equal((await impl.tools.map_card(group, "call_4", { kind: "nope", ids: [PLACES[0].id] })).details.error, "bad-kind");
  const tg = await impl.tools.map_card({ messageChannel: "telegram", deliveryContext: { to: "123" }, config: w.config }, "call_5", { kind: "pick", ids: PLACES.map((p) => p.id) });
  assert.equal(tg.details.sent, false);
  assert.match(tg.content[0].text, /发不了地图卡片（telegram）[\s\S]*1\. 测试咖啡0[\s\S]*回复序号选择/u);
});

test("cards release path: stage, check, switch; a release whose pick rows cannot be tapped is refused", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-cards-root-"));
  const build = spawnSync(process.execPath, [path.join(here, "..", "build.mjs"), root, "--cards"], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const cli = (...a) => { const r = spawnSync(process.execPath, [path.join(here, "..", "mcp", "release.mjs"), "cards", ...a, "--cards-root", root], { encoding: "utf8" }); return { code: r.status, out: JSON.parse(r.stdout) }; };
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-cards-src-"));
  fs.cpSync(path.join(here, "..", "impl"), path.join(src, "impl"), { recursive: true });
  fs.cpSync(path.join(here, "..", "cards-plugin"), path.join(src, "cards-plugin"), { recursive: true });
  const f = path.join(src, "impl", "cards.mjs");
  const RIDE = "export const rideText = (place) => `帮我打车去 ${place.name}（${[place.city, place.address].filter(Boolean).join(\"\")}），先报价，我确认了再叫`;";
  const original = fs.readFileSync(f, "utf8");
  assert.ok(original.includes(RIDE));
  fs.writeFileSync(f, original.replace(RIDE, "export const rideText = (place) => `打车`;"));
  const bad = cli("stage", src);
  assert.equal(bad.code, 1);
  assert.ok(bad.out.check.problems.some((p) => /打车过去|pick card is off/u.test(p)), JSON.stringify(bad.out)); // its own self-test or the check
  assert.equal(cli("switch", bad.out.rev).code, 1);
  // a wording change is fine and takes over `current`
  fs.writeFileSync(f, original.replace("点店名看详情。", "点店名进高德。"));
  const good = cli("stage", src);
  assert.equal(good.code, 0, JSON.stringify(good.out));
  assert.equal(cli("switch", good.out.rev).out.ok, true);
  assert.equal(fs.readFileSync(path.join(root, "current"), "utf8").trim(), good.out.rev);
});

test("a slow picture: the card goes at once and the map is patched into the same card", async () => {
  const w = world({ imageDelayMs: 150 });
  const store = {};
  const impl = await createImpl({ config: { placesFile: w.placesFile, keyFile: w.keyFile, imageWaitMs: 20 }, store, fetchImpl: w.fetchImpl, now: w.now });
  const r = await impl.tools.map_card({ messageChannel: "feishu", deliveryContext: { to: "user:ou_test" }, config: w.config }, "call_1", { kind: "pick", ids: PLACES.map((p) => p.id) });
  assert.equal(r.details.image, "later");
  assert.doesNotMatch(JSON.stringify(sentCard(w.calls)), /img_key/u, "sent without waiting");
  await Promise.all([...store.pending]);
  const patch = w.calls.find((c) => c.url.includes("/im/v1/messages/om_card"));
  assert.ok(patch, "no patch");
  const patched = JSON.parse(JSON.parse(patch.body).content);
  assert.match(JSON.stringify(patched), /"img_key":"img_v3_map"/u);
  assert.equal(patched.body.elements[0].img_key, "img_v3_map");
  assert.deepEqual({ ...patched, body: { elements: patched.body.elements.slice(1) } }, sentCard(w.calls), "the same card, plus the map");
});

test("relay /staticmap: the picture comes through the relay as bytes; an old relay (404) falls back to V", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const asked = [];
  const server = createRelayServer({ lookup: (key) => ({ staticMap: async ({ places, numbered }) => { asked.push({ key, places, numbered }); return { bytes: png, type: "image/png" }; } }) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = createRelayLookup({ key: "relay-test-key", urls: [url, url], direct: { staticMap: async () => assert.fail("direct asked") } });
    const got = await client.staticMap({ places: [{ lat: 31.2, lng: 121.4, name: "dropped" }, { lat: 31.21, lng: 121.41 }], numbered: true });
    assert.equal(got.via, "relay");
    assert.deepEqual(got.found.bytes, png);
    assert.equal(got.found.type, "image/png");
    assert.equal(asked.length, 1, "both tunnels, one lookup");
    assert.deepEqual(asked[0].places, [{ lat: 31.2, lng: 121.4 }, { lat: 31.21, lng: 121.41 }], "only points travel");
    const bad = await fetch(`${url}/staticmap`, { method: "POST", headers: { "x-amap-key": "relay-test-key" }, body: JSON.stringify({ places: [{ lat: "x" }] }) });
    assert.equal(bad.status, 400);
  } finally { server.close(); }
  // a relay that does not know /staticmap yet
  const old = createRelayLookup({ key: "relay-test-key", urls: ["http://old"], postImpl: async () => { const e = new Error("relay-old"); e.code = "relay-old"; throw e; }, direct: { staticMap: async () => ({ bytes: png, type: "image/png" }) } });
  assert.equal((await old.staticMap({ places: [{ lat: 31.2, lng: 121.4 }] })).via, "direct");
  // Amap's own answer (a bad key) through createAmap
  const w = world({ image: false });
  await assert.rejects(createAmap({ key: "k", fetchImpl: w.fetchImpl }).staticMap({ places: PLACES }), /amap-INVALID_USER_KEY/u);
});

test("store pages: a row's name opens the store's Amap page (its POI id); the place card links the page too", () => {
  const withPoi = PLACES.map((p, i) => ({ ...p, poi: `B0TEST000${i}` }));
  const pick = feishuCard({ kind: "pick", places: withPoi, today: "2026-12-07" });
  const names = pick.body.elements.filter((e) => e.tag === "interactive_container");
  assert.equal(names.length, 3);
  for (const [i, c] of names.entries()) {
    assert.equal(c.behaviors[0].default_url, `https://uri.amap.com/poidetail?poiid=B0TEST000${i}&callnative=1`);
    assert.match(c.elements[0].content, new RegExp(`^\\*\\*${i + 1}\\. 测试咖啡${i}\\*\\*`, "u"));
  }
  assert.match(JSON.stringify(pick), /点店名看详情/u);
  const place = feishuCard({ kind: "place", places: [withPoi[0]], imageKey: "img", today: "2026-12-07" });
  const text = JSON.stringify(place);
  assert.match(text, /poidetail\?poiid=B0TEST0000[^\]]*\],"elements":\[\{"tag":"markdown","content":"[^"]*店铺详情 ›/u);
  assert.match(text, /电话 \[021-1234567\]\(tel:\/\/021-1234567\)/u);
  // without an Amap POI id: no row link; the place card's picture opens the marker page instead
  const bare = feishuCard({ kind: "pick", places: PLACES, today: "2026-12-07" });
  assert.equal(bare.body.elements.filter((e) => e.tag === "interactive_container").length, 0);
  assert.match(JSON.stringify(feishuCard({ kind: "place", places: [PLACES[0]], imageKey: "img", today: "2026-12-07" })), /uri\.amap\.com\/marker/u);
  // an id that is not Amap's shape gives no link
  assert.doesNotMatch(JSON.stringify(feishuCard({ kind: "pick", places: [{ ...PLACES[0], poi: "x\"><a" }, PLACES[1]], today: "2026-12-07" })), /poidetail/u);
});

test("Dianping mobile URL normalization, title matching and card rendering", () => {
  assert.equal(dianpingMobileUrl("https://www.dianping.com/shop/22311104/photos"), "https://m.dianping.com/shop/22311104");
  assert.equal(dianpingMobileUrl("http://m.dianping.com/shop/128346843?msource=applemaps"), "https://m.dianping.com/shop/128346843");
  assert.equal(dianpingMobileUrl("https://www.dianping.com/shop/l811Wh6mvC4cOYSo/photos"), "https://m.dianping.com/shopshare/l811Wh6mvC4cOYSo");
  assert.equal(dianpingMobileUrl("https://m.dianping.com/ugcdetail/296011306"), null);

  assert.equal(matchesDianpingTitle({ name: "PAOPAO Bakery&Cafe(新天地时尚店)", address: "马当路245号新天地时尚二期B1层" }, "【PAOPAO Bakery&Café(新天地店)】电话_地址_价格_新天地/马当路面包蛋糕团购"), true);
  assert.equal(matchesDianpingTitle({ name: "% Arabica阿拉比卡咖啡(新天地时尚I店)", address: "兴业路123弄" }, "【% Arabica阿拉比卡咖啡(新天地时尚I店)】电话_地址_淮海路咖啡团购"), true);
  assert.equal(matchesDianpingTitle({ name: "星巴克(复兴广场店)", address: "马当路388号SOHO复兴广场C座" }, "【星巴克(复兴广场店)】电话_地址_新天地/马当路咖啡团购"), true);
  assert.equal(matchesDianpingTitle({ name: "赫咖啡", address: "马当路67号新天地时尚二期B1层" }, "【蘭赫咖啡(城东路店)】电话_地址_惠南镇商圈咖啡团购"), false);
  assert.equal(matchesDianpingTitle({ name: "星巴克(复兴广场店)", address: "马当路388号" }, "【星巴克(南京西路店)】电话_地址_静安寺咖啡团购"), false);

  const dpPlaces = [
    { ...PLACES[0], poi: "B0TEST0000", dianpingUrl: "https://m.dianping.com/shop/22311104" },
    { ...PLACES[1], poi: "B0TEST0001" },
  ];
  const pick = feishuCard({ kind: "pick", places: dpPlaces, today: "2026-12-07" });
  const containers = pick.body.elements.filter((e) => e.tag === "interactive_container");
  assert.equal(containers[0].behaviors[0].default_url, "https://m.dianping.com/shop/22311104");
  assert.match(containers[0].elements[0].content, /大众点评 ›/u);
  assert.equal(containers[1].behaviors[0].default_url, "https://uri.amap.com/poidetail?poiid=B0TEST0001&callnative=1");
  const place = feishuCard({ kind: "place", places: [dpPlaces[0]], imageKey: "img", today: "2026-12-07" });
  assert.match(JSON.stringify(place), /https:\/\/m\.dianping\.com\/shop\/22311104[^\]]*\],"elements":\[\{"tag":"markdown","content":"[^"]*大众点评详情 ›/u);
});

test("map_card Dianping resolution: parallel lookup, persistent disk cache and async patchCard", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-dp-"));
  const places = [
    { id: "0123456789a0", poi: "B0FFH9H1J5", name: "星巴克(复兴广场店)", city: "上海市", address: "马当路388号SOHO复兴广场", lat: 31.2158, lng: 121.4745, phone: "021-63152605" },
    { id: "0123456789a1", poi: "B0J6SS1MTC", name: "PAOPAO Bakery&Cafe(新天地时尚店)", city: "上海市", address: "马当路245号新天地时尚二期", lat: 31.2166, lng: 121.4753, phone: "18101952794" },
  ];
  const placesFile = path.join(dir, "places.json");
  fs.writeFileSync(placesFile, JSON.stringify(places.map(({ id, ...p }) => [id, p])));
  const keyFile = path.join(dir, "key");
  fs.writeFileSync(keyFile, "test-key\n", { mode: 0o600 });
  let geminiCalls = 0, dpDelayMs = 0;
  const sent = [], patched = [];
  const json = (body) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("generativelanguage.googleapis.com")) {
      geminiCalls++;
      if (dpDelayMs) await new Promise((r) => setTimeout(r, dpDelayMs));
      const body = String(init.body ?? "");
      const uri = body.includes("星巴克") ? "https://redirect.test/sbux" : "https://redirect.test/paopao";
      return json({ candidates: [{ groundingMetadata: { groundingChunks: [{ web: { title: "dianping.com", uri } }] } }] });
    }
    if (u === "https://redirect.test/sbux") return { ok: false, status: 302, headers: new Headers({ location: "http://m.dianping.com/shop/22311104?msource=applemaps" }) };
    if (u === "https://redirect.test/paopao") return { ok: false, status: 302, headers: new Headers({ location: "https://www.dianping.com/shop/l811Wh6mvC4cOYSo/photos" }) };
    if (u === "https://m.dianping.com/shop/22311104") return { ok: true, status: 200, url: u, headers: new Headers(), text: async () => "<title>【星巴克(复兴广场店)】电话_地址_新天地</title>" };
    if (u === "https://m.dianping.com/shopshare/l811Wh6mvC4cOYSo") return { ok: true, status: 200, url: u, headers: new Headers(), text: async () => "<title>【PAOPAO Bakery&Café(新天地店)】电话_地址_马当路</title>" };
    if (u.startsWith("https://restapi.amap.com/v3/staticmap")) return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    if (u.includes("tenant_access_token")) return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (u.includes("/im/v1/images")) return json({ code: 0, data: { image_key: "img_v3_map" } });
    if (u.includes("/im/v1/messages/om_card")) { patched.push(JSON.parse(JSON.parse(init.body).content)); return json({ code: 0 }); }
    if (u.includes("/im/v1/messages")) { sent.push(JSON.parse(JSON.parse(init.body).content)); return json({ code: 0, data: { message_id: "om_card" } }); }
    return { ok: false, status: 404, headers: new Headers(), json: async () => ({ code: 404 }) };
  };
  const ctx = { messageChannel: "feishu", deliveryContext: { to: "chat:oc_group" }, config: { channels: { feishu: { appId: "cli_test", appSecret: "test-secret" } } } };

  // 1) Slow Dianping (> imageWaitMs): card goes out with Amap fallback, then patches in Dianping links
  dpDelayMs = 80;
  const store1 = {};
  const impl1 = await createImpl({ config: { placesFile, keyFile, googleApiKey: "g-test", imageWaitMs: 25 }, store: store1, fetchImpl });
  const r1 = await impl1.tools.map_card(ctx, "c1", { kind: "pick", ids: places.map((p) => p.id) });
  assert.equal(r1.details.dianping.pending, true);
  assert.match(JSON.stringify(sent[0]), /uri\.amap\.com\/poidetail\?poiid=B0FFH9H1J5/u);
  await Promise.all([...store1.pending]);
  assert.equal(patched.length, 1);
  assert.match(JSON.stringify(patched[0]), /https:\/\/m\.dianping\.com\/shop\/22311104/u);
  assert.match(JSON.stringify(patched[0]), /https:\/\/m\.dianping\.com\/shopshare\/l811Wh6mvC4cOYSo/u);
  assert.equal(geminiCalls, 2);

  // 2) Fresh instance reads disk cache: 0ms, zero new Gemini calls, first frame already has Dianping links
  const impl2 = await createImpl({ config: { placesFile, keyFile, googleApiKey: "g-test", imageWaitMs: 25 }, store: {}, fetchImpl });
  const r2 = await impl2.tools.map_card(ctx, "c2", { kind: "pick", ids: places.map((p) => p.id) });
  assert.equal(r2.details.dianping.cached, 2);
  assert.equal(r2.details.dianping.matched, 2);
  assert.equal(r2.details.dianping.pending, false);
  assert.equal(geminiCalls, 2, "served from persistent disk cache");
  assert.match(JSON.stringify(sent[1]), /https:\/\/m\.dianping\.com\/shop\/22311104/u);
  assert.match(JSON.stringify(sent[1]), /https:\/\/m\.dianping\.com\/shopshare\/l811Wh6mvC4cOYSo/u);
});
