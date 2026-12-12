// The map cards, as plain functions (no I/O): a Feishu card (schema 2.0) and the text for channels
// without cards. Two kinds:
//   place: one place — a static map with its marker, name, distance, rating, price, today's hours,
//          the address (a line of its own, for a long press to copy), the phone number, and
//          the actions.
//   pick:  2–6 places — one static map with numbered markers and, per place, the name (tapping it
//          opens the store's Amap page), the facts line, the address (copyable, as above) and the
//          actions.
// The actions, the same on both: 「打电话」 (dials the store; phones only), 「打车过去」 (posts
// 「帮我打车去 <name>（<address>），先报价，我确认了再叫」 into the same conversation as the person who tapped, through
// OpenClaw's Feishu "quick" callback, so V books the ride with the DiDi skill: a price first, the
// person confirms) and 「导航」 (Amap navigation from the phone's own location). Without a phone
// number 「打车过去」 leads.
// The caller's own position is never drawn or linked: markers are the places only, and the
// navigation link starts from the phone's own location.
import { detailLink, navigationLink } from "./amap.mjs";

export const KINDS = new Set(["place", "pick"]);
export const MAX_PICK = 6;
const plain = (content) => ({ tag: "plain_text", content });
// Feishu markdown shows a backslash escape literally, so markup characters are dropped instead.
const esc = (s) => String(s ?? "").replace(/[<>*~`]/gu, "");
const km = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);
const at6 = (p) => `${Number(p.lng).toFixed(6)},${Number(p.lat).toFixed(6)}`;

/** Amap's own page/app for one place (a marker, no route). */
export function markerLink(place) {
  return `https://uri.amap.com/marker?position=${at6(place)}&name=${encodeURIComponent(place.name ?? "")}&coordinate=gaode&callnative=1`;
}

export { staticMapUrl } from "./amap.mjs";

/** What tapping 「打车过去」 says, as the person who tapped. */
export const rideText = (place) => `帮我打车去 ${place.name}（${[place.city, place.address].filter(Boolean).join("")}），先报价，我确认了再叫`;

/** The number Feishu dials: the first one Amap lists (it separates several with 「;」). */
export function dialNumber(phone) {
  for (const part of String(phone ?? "").split(/[;；,，、/]+/u)) {
    const n = part.replace(/[^\d+-]/gu, "");
    if (n.replace(/\D/gu, "").length >= 5) return n;
  }
  return null;
}

/** OpenClaw's Feishu callback envelope: posts `text` into the conversation as the person who tapped. */
// c.e: the time after which the channel refuses the tap; c.t: p2p | group (saves the channel a chat lookup).
export function quickValue(text, { expiresAt, chatType } = {}) {
  const c = { ...(Number.isFinite(expiresAt) ? { e: expiresAt } : {}), ...(chatType === "p2p" || chatType === "group" ? { t: chatType } : {}) };
  return { oc: "ocf1", k: "quick", a: "feishu.payload.button", q: text, ...(Object.keys(c).length ? { c } : {}) };
}

function factsLine(place, metres, today) {
  const bits = [];
  if (Number.isFinite(metres)) bits.push(km(metres));
  if (place.rating?.value) bits.push(`${place.rating.value} 分`);
  if (place.price) bits.push(esc(place.price));
  if (place.hours?.span && (!place.hours.day || place.hours.day === today)) bits.push(`今天 ${esc(place.hours.span)}`);
  return bits.join(" · ");
}

function button(label, type, { url, value }) {
  const behaviors = [];
  if (url) behaviors.push({ type: "open_url", default_url: url });
  if (value) behaviors.push({ type: "callback", value });
  return { tag: "button", text: plain(label), type, size: "small", behaviors };
}
// A tappable area (Feishu interactive_container) that opens `url`.
const tappable = (elements, url) => ({ tag: "interactive_container", width: "fill", corner_radius: "8px", has_border: false, padding: "0px", behaviors: [{ type: "open_url", default_url: url }], elements });
const buttonRow = (buttons) => ({ tag: "column_set", flex_mode: "none", horizontal_spacing: "8px", columns: buttons.map((b) => ({ tag: "column", width: "auto", vertical_align: "center", elements: [b] })) });

// The address on a line of its own, outside the tappable area and with nothing else in it, so a
// long press copies the address alone (Feishu cards have no copy action; a code block looked heavy).
const addressBlock = (p) => (p.address ? { tag: "markdown", content: `<font color='grey'>${esc(p.address).replace(/\n/gu, " ")}</font>` } : null);

function actions(p, { expiresAt, chatType }) {
  const tel = dialNumber(p.phone);
  const ride = (type) => button("打车过去", type, { value: quickValue(rideText(p), { expiresAt, chatType }) });
  return buttonRow([
    ...(tel ? [button("打电话", "primary_filled", { url: `tel://${tel}` }), ride("default")] : [ride("primary_filled")]),
    button("导航", "default", { url: navigationLink({ to: p }) }),
  ]);
}

/** Validated Dianping mobile shop page URL (no-login H5, auto-prompts Dianping app), or null. */
const DIANPING_URL = /^https:\/\/m\.dianping\.com\/(?:shop\/\d{4,16}|shopshare\/[A-Za-z0-9]{12,32})$/u;
export const dianpingLink = (place) => (DIANPING_URL.test(String(place?.dianpingUrl ?? "")) ? String(place.dianpingUrl) : null);

/** Preferred store detail link: Dianping mobile page when matched, else Amap POI page. */
export function placeDetail(place) {
  const dp = dianpingLink(place);
  if (dp) return { url: dp, source: "dianping" };
  const amap = detailLink(place);
  return amap ? { url: amap, source: "amap" } : null;
}

/**
 * @param kind place | pick
 * @param places [{id, name, lat, lng, city?, address?, rating?, price?, hours?, phone?, poi?, dianpingUrl?}] (GCJ-02)
 * @param metres distances in the same order (optional)
 * @param imageKey the uploaded static map (optional: the card works without it)
 */
export function feishuCard({ kind, places, metres = [], imageKey, title, today, expiresAt, chatType }) {
  const elements = [];
  const image = imageKey ? { tag: "img", img_key: imageKey, alt: plain("地图"), scale_type: "fit_horizontal", corner_radius: "8px", preview: true } : null;
  const push = (...e) => elements.push(...e.filter(Boolean));
  if (kind === "place") {
    const p = places[0];
    const page = placeDetail(p);
    if (image) push(tappable([image], page?.url ?? markerLink(p)));
    const facts = factsLine(p, metres[0], today);
    const tel = dialNumber(p.phone);
    if (page) push(tappable([{ tag: "markdown", content: [facts, `<font color='grey'>${page.source === "dianping" ? "大众点评详情 ›" : "店铺详情 ›"}</font>`].filter(Boolean).join("\n") }], page.url));
    else if (facts) push({ tag: "markdown", content: facts });
    if (tel) push({ tag: "markdown", content: `电话 [${esc(p.phone)}](tel://${tel})` });
    push(addressBlock(p), actions(p, { expiresAt, chatType }));
    return { schema: "2.0", config: { update_multi: true }, header: { title: plain(title || p.name), ...(title ? { subtitle: plain(p.name) } : {}), template: "blue" }, body: { elements } };
  }
  push(image);
  places.forEach((p, i) => {
    if (i > 0) push({ tag: "hr" });
    const page = placeDetail(p);
    const badge = page ? (page.source === "dianping" ? " <font color='grey'>大众点评 ›</font>" : " <font color='grey'>›</font>") : "";
    const text = [`**${i + 1}. ${esc(p.name)}**${badge}`, factsLine(p, metres[i], today)].filter(Boolean).join("\n");
    push(page ? tappable([{ tag: "markdown", content: text }], page.url) : { tag: "markdown", content: text }, addressBlock(p), actions(p, { expiresAt, chatType }));
  });
  push({ tag: "markdown", content: `<font color='grey'>${places.some((p) => placeDetail(p)) ? "点店名看详情。" : ""}「打车过去」由 V 用滴滴叫车：先报价，你确认后才下单。</font>` });
  return { schema: "2.0", config: { update_multi: true }, header: { title: plain(title || `${places.length} 个候选`), template: "blue" }, body: { elements } };
}

/** The same content as text, for channels without these cards. */
export function cardText({ kind, places, metres = [], today }) {
  if (kind === "place") {
    const p = places[0];
    return [p.name, p.address, factsLine(p, metres[0], today), p.phone && `电话 ${p.phone}`, `导航：${navigationLink({ to: p })}`].filter(Boolean).join("\n");
  }
  return [...places.map((p, i) => [`${i + 1}. ${p.name}`, factsLine(p, metres[i], today), p.address, p.phone && `电话 ${p.phone}`].filter(Boolean).join(" · ")), "回复序号选择。"].join("\n");
}
