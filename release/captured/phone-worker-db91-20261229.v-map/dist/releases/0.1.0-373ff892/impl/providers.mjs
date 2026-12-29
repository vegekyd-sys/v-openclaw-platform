// One provider decision for text, cards and Voice. A position is decisive,
// including in the former bounding box (Japan, Korea, HK, Macau, Taiwan…).
// A named place can be abroad while the device and last city are in China.
import { MapError, text } from "./amap.mjs";
import { isGoogle } from "./google.mjs";
import { inMainland } from "./mainland.mjs";

// Common explicit mainland names can stay on the original fast path, even if
// Google is unavailable. These hints are not the list of supported countries:
// ambiguous names are resolved by Places, using its ISO country component.
const CN = /^(?:中国大陆|中国(?!(?:香港|台湾|澳门))|北京|上海|天津|重庆|广东|广西|福建|江苏|浙江|山东|山西|河北|河南|黑龙江|吉林|辽宁|湖北|湖南|安徽|四川|江西|云南|贵州|海南|甘肃|陕西|青海|西藏|宁夏|新疆|内蒙古|广州|深圳|杭州|苏州|南京|武汉|长沙|西安|成都|厦门|青岛|宁波|大连|哈尔滨|珠海|三亚|海口|无锡|福州|济南|昆明|合肥|郑州|沈阳|佛山|东莞|浦东|虹桥|外滩|新天地|(?:shanghai|beijing|shenzhen|guangzhou|hangzhou|chongqing|chengdu)\b)/iu;
// Explicit country/city overrides the call's inherited region. Also used to
// avoid guessing a mainland namesake when the Google key has not been installed.
const ABROAD = /^(?:日本|东京|東京|新宿|涩谷|渋谷|銀座|银座|浅草|秋叶原|秋葉原|大阪|心斋桥|心斎橋|道顿堀|道頓堀|京都|奈良|难波|難波|札幌|北海道|名古屋|冲绳|沖縄|福冈|福岡|镰仓|鎌倉|神户|神戶|横滨|横浜|箱根|富士山|成田|羽田|关西|関西|(?:中国)?(?:香港|澳门|澳門|台湾|台灣|台北|臺北)|首尔|韩国|新加坡|泰国|曼谷|伦敦|巴黎|纽约|美国|英国|澳大利亚|(?:tokyo|japan|kyoto|osaka|hong kong|macau|macao|taipei|taiwan|seoul|singapore|paris|london|new york)\b)/iu;
const domestic = p => p.country ? p.country === "CN" : inMainland(p);
const direct = found => ({ found, via: "direct" });
const base = { ok: true, source: "google", datum: "wgs84" };
const unknown = name => direct({ ...base, from: "unknown", unknown: name, places: [] });

/** Amap's relay returns {found, via}. The Google path never touches the relay. */
export async function mapLookup(action, args, { amap, google }) {
  const mainland = () => {
    if (!amap) throw new MapError("not-configured");
    return amap[action](args);
  };
  const abroad = () => {
    if (!google) throw new MapError("google-not-configured");
    return google;
  };
  const { here, region = "", signal } = args;
  const locate = (name, near) => abroad().resolve(name, {
    region: near || CN.test(name) || ABROAD.test(name) ? "" : region, near, signal, full: action === "locate",
  });
  if (action === "find" && here) {
    return inMainland(here) ? mainland() : direct(await abroad().find({ query: args.query, here, signal }));
  }

  if (action !== "route") {
    const name = text(action === "locate" ? args.name : args.near, 60);
    if (!name) throw new MapError("no-name");
    const explicit = ABROAD.test(name) || (!CN.test(name) && ABROAD.test(region));
    if (CN.test(name) || (!google && !explicit)) return mainland();
    let anchor;
    try { anchor = await locate(name); }
    catch (error) {
      if (!explicit && amap && /[\u3400-\u9fff]/u.test(name)) return mainland();
      throw error;
    }
    if (!anchor) return explicit || !amap ? unknown(name) : mainland();
    if (domestic(anchor)) return mainland();
    if (action === "locate") {
      return direct({ ...base, from: "named", anchor: anchor.name, center: { lat: anchor.lat, lng: anchor.lng },
        ...(anchor.city ? { city: anchor.city } : {}), places: [anchor] });
    }
    return direct(await abroad().find({ query: args.query, anchor, signal }));
  }

  const { from, to, mode } = args;
  const provider = end => {
    if (end.here) return inMainland(end.here) ? "amap" : "google";
    if (end.point) return isGoogle(end.point) ? "google" : "amap";
    return CN.test(end.name) ? "amap" : ABROAD.test(end.name) ? "google" : "";
  };
  const providers = new Set([provider(from), provider(to)].filter(Boolean));
  // Never pass a GCJ-02 saved place to Google or a Google place to the relay.
  if (providers.size > 1) throw new MapError("cross-region-route");
  if (providers.has("amap") || (!google && !providers.has("google") && !ABROAD.test(region))) return mainland();
  const endpoint = (end, near) => {
    if (end.here) return { ...end.here, here: true, name: "你的位置" };
    if (end.point) return abroad().details(end.point.googlePlaceId, { full: false, signal });
    return locate(end.name, near);
  };
  const [a, b] = await Promise.all([endpoint(from), endpoint(to, from.here)]);
  if (!a || !b) return !providers.size && amap ? mainland() : unknown(!a ? from.name : to.name);
  if (domestic(a) || domestic(b)) {
    if (domestic(a) && domestic(b) && !providers.has("google")) return mainland();
    throw new MapError("cross-region-route");
  }
  return direct(await abroad().route({ from: a, to: b, mode, signal }));
}
