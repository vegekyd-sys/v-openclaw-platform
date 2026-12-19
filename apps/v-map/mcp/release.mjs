#!/usr/bin/env node
// V's own release path for the map tool (node MCP form, releases mode: server.mjs with V_MAP_ROOT).
// Nothing restarts: server.mjs reads <root>/current on every call.
//
//   node release.mjs status   [--root R]
//   node release.mjs stage    <apps/v-map dir> [--root R]   copy impl/*.mjs + surface into releases/<rev>/, then check
//   node release.mjs check    <rev> [--root R]               offline contract checks (no network, made-up data)
//   node release.mjs switch   <rev> [--root R] [--node-config F] [--no-live]
//                                                           live probe (one locate through the real
//                                                           relay/key), then current = <rev>
//   node release.mjs rollback [<rev>] [--root R]             current = <rev> or last-good
//
// The map_card plugin (v-map-cards, Gateway side, behind the hot-swap shell) the same way:
//   node release.mjs cards status   --cards-root P
//   node release.mjs cards stage    <apps/v-map dir> --cards-root P   releases/<rev>/ + offline check
//   node release.mjs cards switch   <rev> --cards-root P              check again, then current = <rev>
//   node release.mjs cards rollback <rev> --cards-root P
// The shell itself refuses a rev whose surface differs or whose import/self-test fails (the old
// one keeps answering), so a bad card release never takes the tool down; `rollback` is for one
// that loads but draws wrong cards.
//
// What a release may change: impl/*.mjs (lookups, wording, data and card shapes) and the surface
// (tool description/schema; that one needs a node restart, which `switch` reports). What it may
// not: the tool's name, and `at` in the model's schema (the checks refuse both). The privacy rule
// itself is not in a release: the Gateway's guard keeps `at` direct-only, and the checks below
// refuse a release that puts a made-up caller position into what the model, the logs or the
// state directory see.
//
// After a switch, the running server proves the release with its first good answer (last-good =
// rev); a release that fails to load or fails inside 3 times in a row is replaced by last-good
// on its own (history.log says so). Prints JSON; exit 0 on success.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { REV, createMapMcp, releaseLayout, surfaceFrom } from "./server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = process.env.V_MAP_ROOT || path.join(os.homedir(), ".openclaw", "v-map");
const TOOL_NAME = "map";
// A made-up caller position (WGS84) and its GCJ-02 twin, 5 and 6 decimals: none may show up.
const CANARY = { lat: 31.2309371, lng: 121.4734193 };

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const out = (value, code = 0) => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); process.exit(code); };

function args(argv) {
  const opts = { root: DEFAULT_ROOT, live: true, nodeConfig: "", cardsRoot: process.env.V_MAP_CARDS_ROOT || "" };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") opts.root = path.resolve(argv[++i]);
    else if (argv[i] === "--node-config") opts.nodeConfig = path.resolve(argv[++i]);
    else if (argv[i] === "--no-live") opts.live = false;
    else if (argv[i] === "--cards-root") opts.cardsRoot = path.resolve(argv[++i]);
    else rest.push(argv[i]);
  }
  return { opts, rest };
}

// ------------------------------------------------------------------ stage
export function stage(srcDir, root) {
  const implDir = path.join(srcDir, "impl");
  const surfaceFile = [path.join(srcDir, "plugin", "surface.json"), path.join(srcDir, "surface.json")].find((f) => fs.existsSync(f));
  if (!fs.existsSync(path.join(implDir, "impl.mjs")) || !surfaceFile) throw new Error(`${srcDir} has no impl/impl.mjs or surface.json`);
  const files = fs.readdirSync(implDir).filter((f) => f.endsWith(".mjs")).sort();
  const hash = crypto.createHash("sha256");
  for (const f of files) hash.update(`impl/${f}\0`).update(fs.readFileSync(path.join(implDir, f)));
  const surfaceBytes = fs.readFileSync(surfaceFile);
  hash.update("surface.json\0").update(surfaceBytes);
  let version = "0";
  try { version = JSON.parse(fs.readFileSync(path.join(srcDir, "plugin", "package.json"), "utf8")).version || "0"; } catch { /* no package.json: "0" */ }
  const rev = `${version}-${hash.digest("hex").slice(0, 8)}`;
  if (!REV.test(rev)) throw new Error(`bad rev ${rev}`);
  const layout = releaseLayout(root);
  const dir = layout.dir(rev);
  if (fs.existsSync(path.join(dir, "manifest.json"))) return { rev, dir, staged: "already" };
  const tmp = `${dir}.staging-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, "impl"), { recursive: true, mode: 0o755 });
  // Only what the rev is made of: the same rev staged here, by V, or by build.mjs --map-root for a
  // release (scripts/self-rev-release.mjs) has the same bytes, so parity and the drift sentinel can
  // hold releases/<rev>/ immutable. When and from where it was staged goes to history.log.
  const manifest = { rev, files: {} };
  for (const f of files) {
    const bytes = fs.readFileSync(path.join(implDir, f));
    fs.writeFileSync(path.join(tmp, "impl", f), bytes, { mode: 0o644 });
    manifest.files[`impl/${f}`] = sha256(bytes);
  }
  fs.writeFileSync(path.join(tmp, "surface.json"), surfaceBytes, { mode: 0o644 });
  manifest.files["surface.json"] = sha256(surfaceBytes);
  fs.writeFileSync(path.join(tmp, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.renameSync(tmp, dir);
  layout.note("staged", rev, `from ${path.resolve(srcDir)}`);
  return { rev, dir, staged: "new" };
}

// ------------------------------------------------------------------ check (offline)
/** Runs in a child process (so a broken release cannot take the CLI with it). */
export async function checkRelease(dir) {
  const problems = [];
  const surface = surfaceFrom(dir);
  if (surface.name !== TOOL_NAME) problems.push(`tool name is ${surface.name}, must stay ${TOOL_NAME}`);
  if (surface.parameters?.properties?.at !== undefined) problems.push("`at` is in the model's schema");
  if (surface.parameters?.additionalProperties !== false) problems.push("the schema must stay closed (additionalProperties: false)");
  if ([...String(surface.description)].length > 160) problems.push("the description is over 160 characters (voice budget)");

  const state = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-check-"));
  const key = path.join(state, "key");
  fs.writeFileSync(key, "check-key\n", { mode: 0o600 });
  const { wgs84ToGcj02 } = await import(pathToFileURL(path.join(dir, "impl", "amap.mjs")).href).catch(() => ({ wgs84ToGcj02: null }));
  const gcj = wgs84ToGcj02 ? wgs84ToGcj02(CANARY) : CANARY;
  const needles = [...new Set([CANARY, gcj].flatMap((p) => [5, 6].flatMap((d) => [p.lat.toFixed(d), p.lng.toFixed(d)])))];
  const leaks = (label, value) => { const s = typeof value === "string" ? value : JSON.stringify(value ?? ""); for (const n of needles) if (s.includes(n)) problems.push(`${label} carries the caller's position (${n})`); };

  // Made-up Amap answers, shaped like the lookup's.
  const place = (i) => ({ id: `0123456789a${i}`, name: `测试咖啡${i}`, lat: 31.2 + i / 1000, lng: 121.4 + i / 1000, metres: 100 * (i + 1), address: `测试路 ${i} 号`, rating: { value: 4.5, of: 5, source: "高德" }, hours: { span: "08:00-22:00", open: true }, city: "上海市" });
  const lookupFactory = () => ({
    find: async (q) => ({ found: { ok: true, source: "amap", datum: "gcj02", from: q.here ? "here" : "named", city: "上海市", center: q.here ? wgs84ToGcj02?.(q.here) ?? q.here : { lat: 31.24, lng: 121.49 }, places: [0, 1, 2].map(place) }, via: "relay" }),
    locate: async () => ({ found: { ok: true, source: "amap", datum: "gcj02", from: "named", anchor: "测试外滩", center: { lat: 31.24, lng: 121.49 }, places: [place(0)] }, via: "relay" }),
    route: async (q) => {
      const a = q.from.here ? { name: "你的位置", ...(wgs84ToGcj02?.(q.from.here) ?? q.from.here), here: true } : { name: "甲", lat: 31.21, lng: 121.41, named: true };
      return { found: { ok: true, source: "amap", datum: "gcj02", from: q.from.here ? "here" : "named", places: [], route: { id: "abcdefabcdef", mode: "walking", metres: 1300, seconds: 1020, from: { name: a.name, lat: a.lat, lng: a.lng }, to: { name: "测试咖啡0", lat: 31.2, lng: 121.4 }, steps: [{ text: "向北走 100 米", metres: 100 }], line: "_p~iF~ps|U_ulLnnqC", open: "https://uri.amap.com/navigation?to=121.400000,31.200000,x&mode=walk&coordinate=gaode&callnative=1" } }, via: "relay" };
    },
  });

  // Nothing written to stdout or stderr by the implementation while it answers.
  const writes = [];
  const realOut = process.stdout.write.bind(process.stdout), realErr = process.stderr.write.bind(process.stderr);
  const realConsole = { ...console };
  process.stdout.write = (c, ...r) => { writes.push(String(c)); return true; };
  process.stderr.write = (c, ...r) => { writes.push(String(c)); return true; };
  for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = (...a) => writes.push(a.join(" "));
  let results = [];
  try {
    const mcp = await createMapMcp({ env: { V_MAP_KEY_FILE: key, V_MAP_STATE_DIR: state }, lookupFactory, implDir: dir });
    const at = { ...CANARY };
    const calls = [
      { action: "find", query: "咖啡", at }, { action: "find", query: "咖啡", near: "上海外滩" }, { action: "find", query: "咖啡" },
      { action: "locate", name: "上海外滩" }, { action: "route", to: "0123456789a0", at }, { action: "route", from: "甲", to: "乙" }, { action: "nope" },
    ];
    for (const c of calls) results.push({ call: c.action, r: await mcp.call(c) });
    const withDetails = await mcp.call({ action: "find", query: "咖啡", at, details: true });
    if (withDetails.structuredContent?.from !== "here") problems.push("details:true no longer returns the full details");
  } catch (e) {
    problems.push(`the release threw: ${String(e?.message ?? e).slice(0, 200)}`);
  } finally {
    process.stdout.write = realOut; process.stderr.write = realErr; Object.assign(console, realConsole);
  }
  if (writes.length) problems.push(`the implementation wrote ${writes.length} line(s) to stdout/stderr/console`);
  for (const { call, r } of results) {
    leaks(`${call}: content`, r.content);
    leaks(`${call}: structuredContent`, r.structuredContent);
    if (!Array.isArray(r.content) || typeof r.content[0]?.text !== "string") problems.push(`${call}: no text content`);
  }
  const find = results.find((x) => x.call === "find")?.r;
  if (find && !(find.structuredContent?.places?.length >= 1)) problems.push("find: no places in structuredContent");
  if (find && !find.structuredContent?.places?.every((p) => /^https:\/\//u.test(p.navigate ?? ""))) problems.push("find: a place without a navigation link");
  leaks("writes", writes.join("\n"));
  for (const f of fs.readdirSync(state)) if (f !== "key") leaks(`state file ${f}`, fs.readFileSync(path.join(state, f), "utf8"));
  fs.rmSync(state, { recursive: true, force: true });
  return { ok: problems.length === 0, problems, calls: results.length };
}

function checkInChild(rev, root) {
  const dir = releaseLayout(root).dir(rev);
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "_check", dir], { encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "" } });
  try { return JSON.parse(r.stdout); } catch { return { ok: false, problems: [`check process failed (exit ${r.status}, signal ${r.signal})`] }; }
}

// ------------------------------------------------------------------ live probe
function nodeEnv(nodeConfig) {
  if (!nodeConfig) return {};
  const cfg = JSON.parse(fs.readFileSync(nodeConfig, "utf8"));
  const servers = cfg?.nodeHost?.mcp?.servers ?? {};
  const entry = Object.values(servers).find((s) => Object.hasOwn(s?.env ?? {}, "V_MAP_KEY_FILE"));
  return entry?.env ?? {};
}

async function liveProbe(dir, env) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-live-"));
  try {
    const mcp = await createMapMcp({ env: { ...env, V_MAP_STATE_DIR: state, V_MAP_ROOT: "" }, implDir: dir });
    const t0 = Date.now();
    const r = await mcp.call({ action: "locate", name: "上海外滩", details: true });
    return { ok: r.structuredContent?.ok === true && r.structuredContent.places?.length >= 1, ms: Date.now() - t0, via: r.structuredContent?.via ?? null, error: r.structuredContent?.error ?? null };
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ status / switch / rollback
function status(root) {
  const layout = releaseLayout(root);
  const rels = fs.existsSync(path.join(root, "releases")) ? fs.readdirSync(path.join(root, "releases")).filter((r) => REV.test(r) && fs.existsSync(path.join(layout.dir(r), "manifest.json"))) : [];
  let history = [];
  try { history = fs.readFileSync(path.join(root, "history.log"), "utf8").trim().split("\n").slice(-12); } catch { /* none yet */ }
  return { root, current: layout.current() || null, lastGood: layout.lastGood() || null, releases: rels.sort(), history };
}

async function switchTo(rev, opts) {
  const layout = releaseLayout(opts.root);
  if (!REV.test(rev) || !fs.existsSync(path.join(layout.dir(rev), "manifest.json"))) throw new Error(`no staged release ${rev}`);
  const check = checkInChild(rev, opts.root);
  if (!check.ok) return { ok: false, rev, refused: "check", problems: check.problems };
  let live = null;
  if (opts.live) {
    live = await liveProbe(layout.dir(rev), { ...process.env, ...nodeEnv(opts.nodeConfig) });
    if (!live.ok) return { ok: false, rev, refused: "live probe", live };
  }
  const before = layout.current();
  const surfaceNow = before ? JSON.stringify(surfaceFrom(layout.dir(before))) : "";
  const needsNodeRestart = Boolean(before) && surfaceNow !== JSON.stringify(surfaceFrom(layout.dir(rev)));
  layout.setCurrent(rev);
  if (!layout.lastGood()) layout.setLastGood(rev);
  layout.note("switch", rev, `from ${before || "nothing"}${opts.live ? "" : " (no live probe)"}`);
  return { ok: true, rev, from: before || null, live, needsNodeRestart, next: needsNodeRestart ? "the tool's description or schema changed: restart the node (not the Gateway) so the Gateway sees it" : "takes effect on the next call; the first good answer makes it last-good" };
}

function rollback(rev, root) {
  const layout = releaseLayout(root);
  const target = rev || layout.lastGood();
  if (!target || !fs.existsSync(path.join(layout.dir(target), "manifest.json"))) throw new Error("nothing to roll back to");
  const before = layout.current();
  layout.setCurrent(target);
  layout.setLastGood(target);
  layout.note("rollback", before || "(none)", `manual -> ${target}`);
  return { ok: true, current: target, from: before || null };
}

// ------------------------------------------------------------------ the map_card plugin
const CARD_FILES = { "card-tool.mjs": "impl.mjs", "cards.mjs": "cards.mjs", "google.mjs": "google.mjs", "amap.mjs": "amap.mjs", "feishu.mjs": "feishu.mjs", "relay.mjs": "relay.mjs" };

export function stageCards(srcDir, pluginRoot) {
  const surfaceFile = path.join(srcDir, "cards-plugin", "surface.json");
  const hash = crypto.createHash("sha256");
  for (const f of Object.keys(CARD_FILES)) hash.update(`${f}\0`).update(fs.readFileSync(path.join(srcDir, "impl", f)));
  hash.update("surface.json\0").update(fs.readFileSync(surfaceFile));
  let version = "0";
  try { version = JSON.parse(fs.readFileSync(path.join(srcDir, "cards-plugin", "package.json"), "utf8")).version || "0"; } catch { /* "0" */ }
  const rev = `${version}-${hash.digest("hex").slice(0, 8)}`;
  const dir = path.join(pluginRoot, "releases", rev);
  if (fs.existsSync(path.join(dir, "impl.mjs"))) return { rev, dir, staged: "already" };
  const tmp = `${dir}.staging-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true, mode: 0o755 });
  for (const [from, to] of Object.entries(CARD_FILES)) fs.copyFileSync(path.join(srcDir, "impl", from), path.join(tmp, to));
  fs.copyFileSync(surfaceFile, path.join(tmp, "surface.json"));
  fs.renameSync(tmp, dir);
  return { rev, dir, staged: "new" };
}

/** Offline: a made-up places file, a fake Amap image and a fake Feishu; runs in a child process. */
export async function checkCardsRelease(dir, pluginRoot) {
  const problems = [];
  const surface = JSON.parse(fs.readFileSync(path.join(dir, "surface.json"), "utf8"));
  if (pluginRoot && fs.existsSync(path.join(pluginRoot, "surface.json")) && JSON.stringify(JSON.parse(fs.readFileSync(path.join(pluginRoot, "surface.json"), "utf8"))) !== JSON.stringify(surface)) problems.push("surface.json differs from the installed shell's: the shell would refuse it (that change needs a Gateway restart)");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-cards-check-"));
  const placesFile = path.join(work, "places.json");
  const ids = ["0123456789a0", "0123456789a1", "0123456789a2"];
  fs.writeFileSync(placesFile, JSON.stringify(ids.map((id, i) => [id, { name: `测试咖啡${i}`, lat: 31.2 + i / 1000, lng: 121.4 + i / 1000, address: `测试路 ${i} 号`, phone: "021-0000000" }])));
  const keyFile = path.join(work, "key");
  fs.writeFileSync(keyFile, "check-key\n", { mode: 0o600 });
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const json = (body) => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    if (u.includes("restapi.amap.com/v3/staticmap")) return { ok: true, status: 200, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
    if (u.includes("tenant_access_token")) return json({ code: 0, tenant_access_token: "t", expire: 7200 });
    if (u.includes("/im/v1/images")) return json({ code: 0, data: { image_key: "img_check" } });
    if (u.includes("/im/v1/messages")) { sent.push(JSON.parse(init.body)); return json({ code: 0, data: { message_id: "om_check" } }); }
    return { ok: false, status: 404, headers: new Headers(), json: async () => ({ code: 404 }) };
  };
  const writes = [];
  const real = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr), console: { ...console } };
  process.stdout.write = (c) => { writes.push(String(c)); return true; };
  process.stderr.write = (c) => { writes.push(String(c)); return true; };
  for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = (...a) => writes.push(a.join(" "));
  try {
    const mod = await import(pathToFileURL(path.join(dir, "impl.mjs")).href);
    const impl = await mod.createImpl({ config: { placesFile, keyFile }, store: {}, fetchImpl });
    await impl.selfTest?.();
    const config = { channels: { feishu: { appId: "cli_check", appSecret: "check-secret", domain: "https://feishu.check" } } };
    const feishu = { messageChannel: "feishu", deliveryContext: { to: "chat:oc_check" }, config };
    const pick = await impl.tools.map_card(feishu, "call_1", { kind: "pick", ids, metres: [100, 200, 300] });
    if (!pick.details?.sent) problems.push(`pick card not sent: ${JSON.stringify(pick.details).slice(0, 200)}`);
    const card = sent[0] ? JSON.parse(sent[0].content) : null;
    if (card?.schema !== "2.0") problems.push("pick: not a schema 2.0 card");
    const text = JSON.stringify(card ?? {});
    // Every row: 「打车过去」 (a quick callback naming the place) and 「导航」; 「打电话」 where there is a number.
    if (!ids.every((_, i) => text.includes(`"q":"帮我打车去 测试咖啡${i}（`))) problems.push("pick: a row has no 「打车过去」 (quick callback with 「帮我打车去 名字（地址）…」)");
    if ((text.match(/uri\.amap\.com\/navigation/gu) ?? []).length < ids.length) problems.push("pick: a row has no navigation button");
    if (!text.includes("tel://021-0000000")) problems.push("pick: no 「打电话」 for a place with a phone number");
    if (!text.includes("img_check")) problems.push("pick: no map picture");
    const place = await impl.tools.map_card(feishu, "call_2", { kind: "place", ids: [ids[0]] });
    const placeCard = JSON.stringify(sent[1] ? JSON.parse(sent[1].content) : {});
    if (!place.details?.sent || !placeCard.includes("uri.amap.com/navigation")) problems.push("place: no card with a navigation button");
    const other = await impl.tools.map_card({ messageChannel: "telegram", deliveryContext: { to: "123" }, config }, "call_3", { kind: "pick", ids });
    if (other.details?.sent !== false || !/测试咖啡0/u.test(other.content?.[0]?.text ?? "")) problems.push("other channels: no text fallback");
    const bad = await impl.tools.map_card(feishu, "call_4", { kind: "pick", ids: ["ffffffffffff", "eeeeeeeeeeee"] });
    if (bad.details?.ok !== false) problems.push("unknown ids were not refused");
  } catch (e) {
    problems.push(`the release threw: ${String(e?.message ?? e).slice(0, 200)}`);
  } finally {
    process.stdout.write = real.out; process.stderr.write = real.err; Object.assign(console, real.console);
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (writes.length) problems.push(`the release wrote ${writes.length} line(s) to stdout/stderr/console`);
  return { ok: problems.length === 0, problems };
}

function cardsCheckInChild(dir, pluginRoot) {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "_check-cards", dir, pluginRoot ?? ""], { encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH ?? "" } });
  try { return JSON.parse(r.stdout); } catch { return { ok: false, problems: [`check process failed (exit ${r.status}, signal ${r.signal})`] }; }
}

function cardsCommand(sub, rest, opts) {
  const root = opts.cardsRoot;
  if (!root) throw new Error("--cards-root <the v-map-cards plugin directory> is required");
  const current = readCurrent(path.join(root, "current"));
  if (sub === "status") return { root, current, releases: fs.existsSync(path.join(root, "releases")) ? fs.readdirSync(path.join(root, "releases")).filter((r) => REV.test(r)).sort() : [] };
  if (sub === "stage") {
    const staged = stageCards(path.resolve(rest[0] ?? path.join(here, "..")), root);
    return { ...staged, check: cardsCheckInChild(staged.dir, root) };
  }
  const rev = rest[0];
  if (!REV.test(rev ?? "") || !fs.existsSync(path.join(root, "releases", rev, "impl.mjs"))) throw new Error(`no staged card release ${rev}`);
  if (sub === "switch") {
    const check = cardsCheckInChild(path.join(root, "releases", rev), root);
    if (!check.ok) return { ok: false, rev, refused: "check", problems: check.problems };
  } else if (sub !== "rollback") throw new Error(`unknown: cards ${sub}`);
  const tmp = path.join(root, `.current.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${rev}\n`);
  fs.renameSync(tmp, path.join(root, "current"));
  fs.appendFileSync(path.join(root, "history.log"), `${new Date().toISOString()} ${sub} ${rev} from ${current || "nothing"}\n`);
  return { ok: true, rev, from: current || null, next: "every Gateway and worker process picks it up on its next map_card call (the shell checks current); <id>.hotswap.status shows it" };
}
const readCurrent = (file) => { try { const r = fs.readFileSync(file, "utf8").trim(); return REV.test(r) ? r : ""; } catch { return ""; } };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  const { opts, rest } = args(argv);
  try {
    if (cmd === "_check") out(await checkRelease(rest[0]));
    else if (cmd === "_check-cards") out(await checkCardsRelease(rest[0], rest[1] || null));
    else if (cmd === "cards") { const r = cardsCommand(rest[0], rest.slice(1), opts); out(r, r.ok === false || r.check?.ok === false ? 1 : 0); }
    else if (cmd === "status") out(status(opts.root));
    else if (cmd === "stage") {
      const staged = stage(path.resolve(rest[0] ?? path.join(here, "..")), opts.root);
      const check = checkInChild(staged.rev, opts.root);
      out({ ...staged, check }, check.ok ? 0 : 1);
    } else if (cmd === "check") { const c = checkInChild(rest[0], opts.root); out(c, c.ok ? 0 : 1); }
    else if (cmd === "switch") { const r = await switchTo(rest[0], opts); out(r, r.ok ? 0 : 1); }
    else if (cmd === "rollback") out(rollback(rest[0], opts.root));
    else out({ ok: false, usage: "release.mjs status|stage <dir>|check <rev>|switch <rev>|rollback [<rev>] [--root R] [--node-config F] [--no-live]" }, 2);
  } catch (e) {
    out({ ok: false, error: String(e?.message ?? e) }, 1);
  }
}
