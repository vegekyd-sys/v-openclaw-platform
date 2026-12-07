// Made-up Amap answers and the /search requests the legacy fixture was recorded with
// (fixtures/legacy-search.json: the v-voice relay 9a2bb31e, live on the Shanghai machine 2026-12-07).
export const NOW = Date.parse("2026-12-07T04:00:00Z");
export const KEY = "fakekey00000000000000000000000000";
const poi = (n, extra = {}) => ({ id: `BFAKE${n}`, name: `测试店${n}`, location: `${(121.41 + n * 0.0013).toFixed(6)},${(31.198 + n * 0.0011).toFixed(6)}`, distance: String(120 * n), type: "餐饮服务;中餐厅;川菜", cityname: "上海市", citycode: "021", address: `测试路${n}号`,
  business: { rating: n % 3 ? "4.5" : "", cost: n % 2 ? "88" : "", opentime_today: n % 4 ? "10:00-14:30 17:00-21:30" : "", tel: n % 2 ? "021-00000000;13800000000" : "", tag: "辣,川菜,聚餐" }, photos: n % 2 ? [{ url: "http://example.invalid/p.jpg" }] : [], ...extra });
export function fakeAmap() {
  const state = { mode: "ok" };
  const fetchImpl = async (url) => {
    const p = url.pathname, kw = url.searchParams.get("keywords");
    const json = (b) => ({ ok: true, status: 200, json: async () => b });
    if (state.mode === "badkey") return json({ status: "0", info: "INVALID_USER_KEY" });
    if (p === "/v5/place/text") return json({ status: "1", pois: kw.includes("不存在") ? [] : [poi(0, { name: `${kw}（测试）`, distance: "" })] });
    if (p === "/v5/place/around") { const r = Number(url.searchParams.get("radius")); return json({ status: "1", pois: (kw === "稀少" && r === 3000 ? [1] : [0, 1, 2, 3, 4, 5, 6, 7]).map((n) => poi(n)).concat(kw === "重复" ? [poi(1, { id: "BDUP" })] : []) }); }
    throw new Error(`unexpected ${p}`);
  };
  return { state, fetchImpl };
}
export const CASES = [
  ["named", { body: { query: "川菜", near: "测试广场" } }],
  ["named+region", { body: { query: "川菜", near: "测试广场", region: "上海" } }],
  ["here", { body: { query: "咖啡", here: { lat: 31.2001, lng: 121.4001 } } }],
  ["here abroad", { body: { query: "咖啡", here: { lat: 1.3, lng: 103.8 } } }],
  ["few -> 15 km", { body: { query: "稀少", near: "测试广场" } }],
  ["duplicates", { body: { query: "重复", near: "测试广场" } }],
  ["no place", { body: { query: "咖啡" } }],
  ["unknown place", { body: { query: "咖啡", near: "不存在的地方" } }],
  ["empty query", { body: { query: "", near: "测试广场" } }],
  ["bad json", { raw: "{nope" }],
  ["no key", { body: { query: "咖啡" }, key: "" }],
  ["health", { method: "GET", path: "/health" }],
  ["wrong path", { path: "/nope", body: {} }],
  ["amap refuses", { body: { query: "川菜", near: "测试广场2" }, badkey: true }],
];
export async function call(base, { method = "POST", path = "/search", body, key = KEY, raw }) {
  const r = await fetch(base + path, { method, headers: { ...(key ? { "x-amap-key": key } : {}), "content-type": "application/json", "x-request-id": Math.random().toString(36) }, ...(method === "POST" ? { body: raw ?? JSON.stringify(body) } : {}) });
  const value = { status: r.status, type: r.headers.get("content-type"), encoding: r.headers.get("content-encoding"), cache: r.headers.get("cache-control"), body: JSON.parse(await r.text()) };
  delete value.body.ms;
  return value;
}
export async function runCases(server, fake) {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const out = [];
  try {
    for (const [name, c] of CASES) { fake.state.mode = c.badkey ? "badkey" : "ok"; out.push({ name, response: await call(base, c) }); }
  } finally { server.close(); }
  return out;
}
