// The map cards, as plain functions (no I/O): a Feishu card (schema 2.0) and the text for channels
// without cards. Two kinds:
//   place: one place — a static map with its marker, name, address, distance, rating, price,
//          today's hours, phone, and buttons 「导航」 (Amap navigation) / 「在高德查看」.
//   pick:  2–6 places — one static map with numbered markers and one row per place; tapping a row's
//          「选这家」 posts 「我选 N. <name>（id <id>）」 into the same conversation as the person who
//          tapped (OpenClaw's Feishu "quick" callback), so V carries on from there.
// The caller's own position is never drawn or linked: markers are the places only, and the
// navigation link starts from the phone's own location.
import { navigationLink } from "./amap.mjs";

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

/** Amap Web static map (restapi /v3/staticmap): the places' markers only, numbered for a pick. */
export function staticMapUrl(places, { key, numbered = false, width = 750, height = 360 } = {}) {
  const q = new URLSearchParams({ size: `${width}*${height}`, scale: "2", key });
  if (places.length === 1) { q.set("location", at6(places[0])); q.set("zoom", "16"); }
  q.set("markers", places.map((p, i) => `mid,0xE8453C,${numbered ? String(i + 1) : "A"}:${at6(p)}`).join("|"));
  return `https://restapi.amap.com/v3/staticmap?${q}`;
}

/** What tapping 「选这家」 says, as the person who tapped. */
export const pickText = (i, place) => `我选 ${i + 1}. ${place.name}（id ${place.id}）`;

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
const buttonRow = (buttons) => ({ tag: "column_set", flex_mode: "none", horizontal_spacing: "8px", columns: buttons.map((b) => ({ tag: "column", width: "auto", vertical_align: "center", elements: [b] })) });

/**
 * @param kind place | pick
 * @param places [{id, name, lat, lng, address?, rating?, price?, hours?, phone?}] (GCJ-02)
 * @param metres distances in the same order (optional)
 * @param imageKey the uploaded static map (optional: the card works without it)
 */
export function feishuCard({ kind, places, metres = [], imageKey, title, today, expiresAt, chatType }) {
  const elements = [];
  const image = imageKey ? { tag: "img", img_key: imageKey, alt: plain("地图"), scale_type: "fit_horizontal", corner_radius: "8px", preview: true } : null;
  if (kind === "place") {
    const p = places[0];
    const lines = [];
    if (p.address) lines.push(esc(p.address));
    const facts = factsLine(p, metres[0], today);
    if (facts) lines.push(facts);
    if (p.phone) lines.push(`电话 ${esc(p.phone)}`);
    if (image) elements.push({ tag: "interactive_container", width: "fill", corner_radius: "8px", has_border: false, padding: "0px", behaviors: [{ type: "open_url", default_url: markerLink(p) }], elements: [image] });
    if (lines.length) elements.push({ tag: "markdown", content: lines.join("\n") });
    elements.push(buttonRow([button("导航", "primary_filled", { url: navigationLink({ to: p }) }), button("在高德查看", "default", { url: markerLink(p) })]));
    return { schema: "2.0", config: { update_multi: true }, header: { title: plain(title || p.name), ...(title ? { subtitle: plain(p.name) } : {}), template: "blue" }, body: { elements } };
  }
  if (image) elements.push(image);
  places.forEach((p, i) => {
    const facts = factsLine(p, metres[i], today);
    const text = [`**${i + 1}. ${esc(p.name)}**`, facts, p.address ? `<font color='grey'>${esc(p.address)}</font>` : ""].filter(Boolean).join("\n");
    elements.push({
      tag: "column_set", flex_mode: "none", horizontal_spacing: "8px",
      columns: [
        { tag: "column", width: "weighted", weight: 1, vertical_align: "center", elements: [{ tag: "markdown", content: text }] },
        { tag: "column", width: "auto", vertical_align: "center", elements: [
          button("选这家", "primary", { value: quickValue(pickText(i, p), { expiresAt, chatType }) }),
          button("导航", "text", { url: navigationLink({ to: p }) }),
        ] },
      ],
    });
  });
  elements.push({ tag: "markdown", content: "<font color='grey'>点「选这家」告诉 V 你的选择。</font>" });
  return { schema: "2.0", config: { update_multi: true }, header: { title: plain(title || `${places.length} 个候选`), template: "blue" }, body: { elements } };
}

/** The same content as text, for channels without these cards. */
export function cardText({ kind, places, metres = [], today }) {
  if (kind === "place") {
    const p = places[0];
    return [p.name, p.address, factsLine(p, metres[0], today), p.phone && `电话 ${p.phone}`, `导航：${navigationLink({ to: p })}`].filter(Boolean).join("\n");
  }
  return [...places.map((p, i) => [`${i + 1}. ${p.name}`, factsLine(p, metres[i], today), p.address].filter(Boolean).join(" · ")), "回复序号选择。"].join("\n");
}
