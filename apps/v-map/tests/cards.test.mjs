// The map cards (impl/cards.mjs) and the map_card tool (impl/card-tool.mjs): Feishu gets a native
// card (static map uploaded as the bot, navigation buttons, pick rows that post 「我选 …」 as the
// person who taps); other channels get text; the caller's position is never drawn or linked.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createImpl } from "../impl/card-tool.mjs";
import { createAmap } from "../impl/amap.mjs";
import { createRelayLookup, createRelayServer } from "../impl/relay.mjs";
import { cardText, feishuCard, pickText, staticMapUrl } from "../impl/cards.mjs";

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

test("pick card: one row per place, 「选这家」 posts 「我选 N. 名字（id …）」, a navigation link each", () => {
  const card = feishuCard({ kind: "pick", places: PLACES, metres: [120, 450, 1300], imageKey: "img", today: "2026-12-07", expiresAt: 1, chatType: "p2p" });
  const text = JSON.stringify(card);
  assert.equal(card.schema, "2.0");
  for (const [i, p] of PLACES.entries()) {
    assert.ok(text.includes(JSON.stringify({ oc: "ocf1", k: "quick", a: "feishu.payload.button", q: pickText(i, p), c: { e: 1, t: "p2p" } }).slice(1, -1)));
  }
  assert.equal(pickText(1, PLACES[1]), "我选 2. 测试咖啡1（id 0123456789a1）");
  assert.match(text, /120 m · 4\.6 分 · 今天 08:00–22:00/u);
  assert.equal((text.match(/uri\.amap\.com\/navigation/gu) ?? []).length, 3);
  // yesterday's hours are not shown as today's
  assert.doesNotMatch(JSON.stringify(feishuCard({ kind: "pick", places: PLACES, today: "2026-12-08" })), /今天/u);
  assert.match(cardText({ kind: "pick", places: PLACES, today: "2026-12-07" }), /^1\. 测试咖啡0[\s\S]*回复序号选择。$/u);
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
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("export const pickText = (i, place) => `我选 ${i + 1}. ${place.name}（id ${place.id}）`;", "export const pickText = (i, place) => `选 ${place.name}`;"));
  const bad = cli("stage", src);
  assert.equal(bad.code, 1);
  assert.ok(bad.out.check.problems.some((p) => /cannot be picked|pick card is off/u.test(p)), JSON.stringify(bad.out)); // its own self-test or the check
  assert.equal(cli("switch", bad.out.rev).code, 1);
  // a wording change is fine and takes over `current`
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("export const pickText = (i, place) => `选 ${place.name}`;", "export const pickText = (i, place) => `我选 ${i + 1}. ${place.name}（id ${place.id}）`;").replace("点「选这家」告诉 V 你的选择。", "点「选这家」告诉 V。"));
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

test("store pages: a row opens the store's Amap page (its POI id), 「导航」 is a bordered button; the place card links the page too", () => {
  const withPoi = PLACES.map((p, i) => ({ ...p, poi: `B0TEST000${i}` }));
  const pick = feishuCard({ kind: "pick", places: withPoi, today: "2026-12-07" });
  const rows = pick.body.elements.filter((e) => e.tag === "column_set");
  assert.equal(rows.length, 3);
  for (const [i, row] of rows.entries()) {
    const [left, right] = row.columns;
    assert.equal(left.elements[0].tag, "interactive_container");
    assert.equal(left.elements[0].behaviors[0].default_url, `https://uri.amap.com/poidetail?poiid=B0TEST000${i}&callnative=1`);
    assert.deepEqual(right.elements.map((b) => [b.text.content, b.type]), [["选这家", "primary_filled"], ["导航", "default"]]);
  }
  assert.match(JSON.stringify(pick), /点店名看详情/u);
  const place = feishuCard({ kind: "place", places: [withPoi[0]], imageKey: "img", today: "2026-12-07" });
  const text = JSON.stringify(place);
  assert.match(text, /"content":"店铺详情"[\s\S]*poidetail\?poiid=B0TEST0000/u);
  assert.doesNotMatch(text, /在高德查看/u);
  // without an Amap POI id: no row link, the marker page instead
  const bare = feishuCard({ kind: "pick", places: PLACES, today: "2026-12-07" });
  assert.equal(bare.body.elements.find((e) => e.tag === "column_set").columns[0].elements[0].tag, "markdown");
  assert.match(JSON.stringify(feishuCard({ kind: "place", places: [PLACES[0]], today: "2026-12-07" })), /在高德查看/u);
  // an id that is not Amap's shape gives no link
  assert.doesNotMatch(JSON.stringify(feishuCard({ kind: "pick", places: [{ ...PLACES[0], poi: "x\"><a" }, PLACES[1]], today: "2026-12-07" })), /poidetail/u);
});
