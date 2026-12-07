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
  const opts = { root: DEFAULT_ROOT, live: true, nodeConfig: "" };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") opts.root = path.resolve(argv[++i]);
    else if (argv[i] === "--node-config") opts.nodeConfig = path.resolve(argv[++i]);
    else if (argv[i] === "--no-live") opts.live = false;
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
  const manifest = { rev, stagedAt: new Date().toISOString(), source: path.resolve(srcDir), files: {} };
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
  layout.note("staged", rev);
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  const { opts, rest } = args(argv);
  try {
    if (cmd === "_check") out(await checkRelease(rest[0]));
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
