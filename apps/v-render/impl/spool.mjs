// render-spool v1 — the hand-over between a node tool (writer) and the Gateway's `v_card` tool
// (reader). Both run on V's own host, so the hand-over is a directory, not a message: the node
// tool writes a render request and returns its ref; the model passes the ref to `v_card`, which
// runs inside the conversation (it knows the channel, the target and the bot credentials) and
// sends it. Pictures may arrive after the request: the writer adds them as separate files.
//
// Vendored byte-for-byte into apps/v-render/plugin/impl/spool.mjs (a test compares them).
//
//   <spool>/<ref>.json            {v, ref, tool, createdAt, expiresAt, text, feishu, images}
//   <spool>/<ref>.<image>.png|jpg the picture named in images (written later, atomically)
//   <spool>/<ref>.<image>.fail    the picture will not come ("<short reason>")
//   <spool>/<ref>.sent            claimed by the first v_card call (single use)
//
// A ref is 32 hex characters from the writer's CSPRNG: it cannot be guessed, it only appears in
// the result of the tool call that made it, and it expires (default 15 minutes).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SPOOL_VERSION = 1;
export const REF = /^[0-9a-f]{32}$/u;
export const IMAGE_NAME = /^[a-z][a-z0-9_-]{0,23}$/u;
export const DEFAULT_TTL_MS = 15 * 60_000;
/** The placeholder a card uses where an uploaded picture's key goes: "@v-image:<name>". */
export const IMAGE_PLACEHOLDER = /^@v-image:([a-z][a-z0-9_-]{0,23})$/u;
const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg" };
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_BYTES = 256 * 1024;

function writeAtomic(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
}

export function ensureSpool(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/**
 * Writer side. spec: {tool, text, feishu?, images?: [name], ttlMs?}
 *   text    what the conversation gets when it cannot show the card (other channels)
 *   feishu  a Feishu card (schema 2.0); an img element's img_key may be "@v-image:<name>"
 *   images  the picture names the card waits for; each comes later through putImage/failImage
 */
export function writeRender(dir, spec, { now = Date.now } = {}) {
  ensureSpool(dir);
  const ref = crypto.randomBytes(16).toString("hex");
  const images = [...new Set((spec.images ?? []).map(String))];
  for (const name of images) if (!IMAGE_NAME.test(name)) throw new TypeError(`bad image name ${name}`);
  if (typeof spec.text !== "string" || !spec.text.trim()) throw new TypeError("a render needs text (the fallback for other channels)");
  const created = now();
  const request = {
    v: SPOOL_VERSION,
    ref,
    tool: String(spec.tool ?? ""),
    createdAt: created,
    expiresAt: created + (Number.isFinite(spec.ttlMs) && spec.ttlMs > 0 ? spec.ttlMs : DEFAULT_TTL_MS),
    text: spec.text,
    ...(spec.feishu ? { feishu: spec.feishu } : {}),
    images,
  };
  const data = JSON.stringify(request);
  if (Buffer.byteLength(data) > MAX_REQUEST_BYTES) throw new RangeError("render request too large");
  writeAtomic(path.join(dir, `${ref}.json`), data);
  return ref;
}

export function putImage(dir, ref, name, bytes, type = "image/png") {
  if (!REF.test(ref) || !IMAGE_NAME.test(name)) throw new TypeError("bad ref or image name");
  const ext = Object.entries(IMAGE_TYPES).find(([, t]) => t === type)?.[0];
  if (!ext) throw new TypeError(`unsupported image type ${type}`);
  if (!bytes?.length || bytes.length > MAX_IMAGE_BYTES) throw new RangeError("image empty or too large");
  writeAtomic(path.join(dir, `${ref}.${name}.${ext}`), bytes);
}

export function failImage(dir, ref, name, reason = "failed") {
  if (!REF.test(ref) || !IMAGE_NAME.test(name)) throw new TypeError("bad ref or image name");
  writeAtomic(path.join(dir, `${ref}.${name}.fail`), String(reason).replace(/[^\w .-]/gu, "").slice(0, 60) || "failed");
}

/** Reader side: the request, or {error} (unknown | expired | bad). */
export function readRender(dir, ref, { now = Date.now } = {}) {
  if (!REF.test(String(ref ?? ""))) return { error: "bad-ref" };
  let request;
  try {
    request = JSON.parse(fs.readFileSync(path.join(dir, `${ref}.json`), "utf8"));
  } catch (error) {
    return { error: error?.code === "ENOENT" ? "unknown-ref" : "bad-request" };
  }
  if (request?.v !== SPOOL_VERSION || request.ref !== ref || typeof request.text !== "string") return { error: "bad-request" };
  if (!(request.expiresAt > now())) return { error: "expired" };
  return { request };
}

/** Single use: true for the first caller in any process on this host. */
export function claimRender(dir, ref) {
  try {
    fs.writeFileSync(path.join(dir, `${ref}.sent`), String(Date.now()), { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

/** {bytes, type} | {failed: reason} | null (not yet). */
export function readImage(dir, ref, name) {
  for (const [ext, type] of Object.entries(IMAGE_TYPES)) {
    try {
      return { bytes: fs.readFileSync(path.join(dir, `${ref}.${name}.${ext}`)), type, ext };
    } catch { /* next */ }
  }
  try {
    return { failed: fs.readFileSync(path.join(dir, `${ref}.${name}.fail`), "utf8").trim() || "failed" };
  } catch {
    return null;
  }
}

/** Waits up to ms for one picture (polls every 100 ms). */
export async function waitImage(dir, ref, name, ms, { sleep = (t) => new Promise((r) => setTimeout(r, t)) } = {}) {
  const until = Date.now() + Math.max(0, ms);
  for (;;) {
    const found = readImage(dir, ref, name);
    if (found || Date.now() >= until) return found;
    await sleep(Math.min(100, Math.max(1, until - Date.now())));
  }
}

/**
 * The card with every "@v-image:<name>" replaced by keys[name]; an img whose picture is missing
 * is dropped, and so is a container left with nothing in it.
 */
export function resolveImages(card, keys = {}) {
  const walk = (node) => {
    if (Array.isArray(node)) {
      const out = [];
      for (const item of node) {
        const next = walk(item);
        if (next !== undefined) out.push(next);
      }
      return out;
    }
    if (!node || typeof node !== "object") return node;
    if (typeof node.img_key === "string") {
      const m = IMAGE_PLACEHOLDER.exec(node.img_key);
      if (m) {
        if (!keys[m[1]]) return undefined;
        return { ...node, img_key: keys[m[1]] };
      }
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = walk(v);
    if (Array.isArray(node.elements) && node.elements.length && !out.elements.length && node.tag && node.tag !== "card") return undefined;
    return out;
  };
  return walk(card);
}

/** Removes requests (and their files) older than maxAgeMs. Returns how many requests went. */
export function sweepSpool(dir, { maxAgeMs = 24 * 3600_000, now = Date.now } = {}) {
  let removed = 0;
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; }
  const old = new Set();
  for (const name of names) {
    const ref = name.slice(0, 32);
    if (!REF.test(ref)) continue;
    try {
      if (now() - fs.statSync(path.join(dir, name)).mtimeMs > maxAgeMs) old.add(ref);
    } catch { /* gone */ }
  }
  for (const name of names) {
    if (!old.has(name.slice(0, 32))) continue;
    try { fs.rmSync(path.join(dir, name), { force: true }); if (name.endsWith(".json")) removed++; } catch { /* best effort */ }
  }
  return removed;
}
