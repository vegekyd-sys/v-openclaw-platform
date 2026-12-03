#!/usr/bin/env node
// v-boot-profile: CPU-profile the next Gateway start from its first seconds until well after
// "[gateway] ready", then summarize the main-thread stalls on the host.
//
// Start it BEFORE the restart (it records the current MainPID and waits for a different one):
//
//   sudo setsid nohup /opt/node-v22.23.1/bin/node /tmp/v-boot-profile.mjs \
//     --out /srv/openclaw-data/disk1/restart-profiles/$(date +%Y%m%d-%H%M%S) \
//     </dev/null >/tmp/v-boot-profile.log 2>&1 &
//
// What it touches: the Gateway's existing inspector on 127.0.0.1 (the unit already runs with
// --inspect=127.0.0.1:9229; nothing is signalled or reconfigured). It only sends Profiler.enable,
// Profiler.setSamplingInterval, Profiler.start and Profiler.stop, then closes its socket; it never
// evaluates code, sets breakpoints or pauses. It reads `systemctl show` and follows journald for the
// unit (root). Output: profile.cpuprofile.gz, markers.json and summary.json in --out.
//
// Cost to the Gateway: sampling every --interval-us (default 5 ms) adds roughly 1-2 % main-thread
// CPU while it runs; Profiler.stop serializes the profile on the main thread once (about 1-2 s for
// a ~6 minute profile at 5 ms). Stop it early with `kill -TERM <its pid>` (the pid is in the log);
// it still stops the profiler and writes what it has.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? "1" : all[i + 1]]] : acc), []));
const OUT = args.out;
const UNIT = args.unit ?? "openclaw-gateway.service";
const PORT = Number(args.port ?? 9229);
const INTERVAL_US = Number(args["interval-us"] ?? 5000);
const AFTER_READY_S = Number(args["after-ready-seconds"] ?? 150);
const MAX_S = Number(args["max-seconds"] ?? 480);
const WAIT_START_S = Number(args["wait-start-seconds"] ?? 3600);
const STALL_MS = Number(args["stall-ms"] ?? 3000);
if (!OUT) { console.error("usage: v-boot-profile.mjs --out DIR [--unit U] [--port 9229] [--interval-us 5000] [--after-ready-seconds 150] [--max-seconds 480]"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });
const log = (...m) => console.error(new Date().toISOString(), ...m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mainPid = () => Number(execFileSync("systemctl", ["show", UNIT, "-p", "MainPID", "--value"], { encoding: "utf8" }).trim() || 0);
log(`v-boot-profile pid ${process.pid} unit ${UNIT} out ${OUT}`);

let newPid = 0;
// journald markers: followed from launch, kept only for the new process's pid
const markers = [];
const MARKS = [["preflight", /preflight passed/u], ["config", /\[gateway\] loading configuration/u], ["http", /\[gateway\] starting HTTP server/u], ["listening", /http server listening/u], ["feishuWs", /feishu\[default\]: WebSocket client started/u], ["poolReady", /"stage":"pool-ready"/u], ["outcomes", /startup outcomes/u], ["ready", /\[gateway\] ready/u], ["liveness", /liveness (heartbeat delayed|warning)/u], ["cron", /cron: started/u], ["catchup", /ingress catch-up/u]];
let readyAt = 0;
const journal = spawn("journalctl", ["-u", UNIT, "-f", "-n", "0", "-o", "short-unix", "--no-pager"], { stdio: ["ignore", "pipe", "ignore"] });
let buf = "";
journal.stdout.setEncoding("utf8");
journal.stdout.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).replace(/\x1b\[[0-9;]*m/gu, ""); buf = buf.slice(nl + 1);
    const m = /^([\d.]+) \S+ [^\[\s]+\[(\d+)\]: (.*)$/u.exec(line); if (!m) continue;
    pendingLines.push({ at: Math.round(Number(m[1]) * 1000), pid: Number(m[2]), text: m[3] });
    if (!newPid && pendingLines.length > 20_000) pendingLines.splice(0, pendingLines.length - 20_000);
  }
  drainLines();
});
const pendingLines = [];
function drainLines() {
  if (!newPid) return;
  while (pendingLines.length) {
    const { at, pid: linePid, text } = pendingLines.shift();
    if (linePid !== newPid) continue;
    const m = [null, null, text];
    for (const [name, re] of MARKS) if (re.test(m[2])) {
      if (name !== "liveness" && name !== "catchup" && name !== "poolReady" && markers.some((x) => x.name === name)) continue;
      markers.push({ name, at, line: m[2].slice(0, 300) });
      if (name === "ready" && !readyAt) { readyAt = at; log(`ready seen; profiling ${AFTER_READY_S} s more`); }
    }
  }
}

const oldPid = mainPid();
let oldTarget;
try { oldTarget = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json())[0]?.id; } catch {}
log(`current MainPID ${oldPid}; waiting for a new one`);

const deadline = Date.now() + WAIT_START_S * 1000;
let pid = 0;
while (Date.now() < deadline) { pid = mainPid(); if (pid && pid !== oldPid) break; await sleep(100); }
if (!pid || pid === oldPid) { log("no new Gateway process; giving up"); process.exit(1); }
const pidSeenAt = Date.now();
newPid = pid; drainLines();
log(`new MainPID ${pid}`);

// attach to the new process's inspector
let ws, targetId;
for (let i = 0; Date.now() - pidSeenAt < 120_000; i += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    if (list[0]?.webSocketDebuggerUrl && list[0].id !== oldTarget) { targetId = list[0].id; ws = new WebSocket(list[0].webSocketDebuggerUrl); break; }
  } catch {}
  await sleep(50);
}
if (!ws) { log("inspector of the new process did not come up within 120 s"); journal.kill(); process.exit(1); }
let id = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
ws.onerror = () => {};
await new Promise((resolve, reject) => { ws.onopen = resolve; setTimeout(() => reject(new Error("inspector websocket open timeout")), 10_000); });
await send("Profiler.enable");
await send("Profiler.setSamplingInterval", { interval: INTERVAL_US });
const startedWall = Date.now();
await send("Profiler.start");
log(`profiling target ${targetId} pid ${pid} from ${new Date(startedWall).toISOString()} (${startedWall - pidSeenAt} ms after the pid appeared)`);

let stopReason = "window";
let stopping = false;
const stopEarly = (why) => { stopReason = why; stopping = true; };
process.on("SIGTERM", () => stopEarly("sigterm"));
process.on("SIGINT", () => stopEarly("sigint"));
ws.onclose = () => stopEarly("inspector-closed");
while (!stopping) {
  const now = Date.now();
  if (readyAt && now >= readyAt + AFTER_READY_S * 1000) break;
  if (now >= startedWall + MAX_S * 1000) { stopReason = "max-seconds"; break; }
  const cur = mainPid(); if (cur !== pid) { stopReason = `mainpid-changed-${cur}`; break; }
  await sleep(500);
}
let profile = null;
if (stopReason !== "inspector-closed") {
  const t = Date.now();
  try { profile = (await send("Profiler.stop")).profile; log(`Profiler.stop took ${Date.now() - t} ms`); } catch (e) { log(`Profiler.stop failed: ${e.message}`); }
  try { await send("Profiler.disable"); } catch {}
  ws.close();
}
journal.kill();
const base = markers.find((m) => m.name === "preflight")?.at ?? pidSeenAt;
fs.writeFileSync(path.join(OUT, "markers.json"), JSON.stringify({ pid, targetId, pidSeenAt, profileStartedWall: startedWall, stopReason, intervalUs: INTERVAL_US, base, markers: markers.map((m) => ({ ...m, rel: Math.round((m.at - base) / 100) / 10 })) }, null, 1));
if (!profile) { log("no profile captured"); process.exit(1); }
fs.writeFileSync(path.join(OUT, "profile.cpuprofile.gz"), zlib.gzipSync(JSON.stringify(profile)));

// summary: busy runs (non-idle samples with gaps < 250 ms) >= STALL_MS, plus fixed marker segments
const byId = new Map(profile.nodes.map((n) => [n.id, n])); const parent = new Map();
for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const label = (n) => `${n.callFrame.functionName || "(anon)"} ${path.basename(n.callFrame.url || "")}:${n.callFrame.lineNumber + 1}`;
const generic = /^(\(root\)|\(program\)|\(anon\)|runMicrotasks|processTicksAndRejections|run|bound|next|all|fn)$/u;
const samples = []; let t = profile.startTime;
profile.samples.forEach((sid, i) => { t += profile.timeDeltas[i]; samples.push({ wall: startedWall + (t - profile.startTime) / 1000, sid, dt: (profile.timeDeltas[i + 1] ?? INTERVAL_US) / 1000 }); });
const isIdle = (s) => byId.get(s.sid).callFrame.functionName === "(idle)";
const runs = []; let cur = null;
for (const s of samples) {
  if (isIdle(s)) { if (cur && s.wall - cur.to > 250) { runs.push(cur); cur = null; } continue; }
  if (cur && s.wall - cur.to <= 250) cur.to = s.wall; else { if (cur) runs.push(cur); cur = { from: s.wall, to: s.wall }; }
}
if (cur) runs.push(cur);
const mark = (n) => markers.find((m) => m.name === n)?.at;
const segs = [["boot->listening", base, mark("listening")], ["listening->outcomes", mark("listening"), mark("outcomes")], ["outcomes->ready", mark("outcomes"), mark("ready")], ["ready->end", mark("ready"), samples.at(-1)?.wall]].filter(([, a, b]) => a && b);
const windows = [...segs.map(([name, from, to]) => ({ name, from, to })), ...runs.filter((r) => r.to - r.from >= STALL_MS).map((r, i) => ({ name: `busy${i + 1}`, from: r.from, to: r.to }))];
const summarize = (w) => {
  const incl = new Map(), self = new Map(), stacks = new Map(); let busy = 0, gc = 0;
  for (const s of samples) {
    if (s.wall < w.from || s.wall > w.to || isIdle(s)) continue;
    const n = byId.get(s.sid); busy += s.dt; if (n.callFrame.functionName === "(garbage collector)") gc += s.dt;
    self.set(label(n), (self.get(label(n)) ?? 0) + s.dt);
    const seen = new Set(); const chain = [];
    for (let c = s.sid; c !== undefined; c = parent.get(c)) { const node = byId.get(c); const k = label(node); if (!generic.test(node.callFrame.functionName || "(anon)")) chain.push(k); if (generic.test(node.callFrame.functionName || "(anon)") || seen.has(k)) continue; seen.add(k); incl.set(k, (incl.get(k) ?? 0) + s.dt); }
    const key = chain.slice(0, 14).reverse().join(" > "); stacks.set(key, (stacks.get(key) ?? 0) + s.dt);
  }
  const top = (m, k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([x, v]) => `${Math.round(v)} ${x}`);
  return { name: w.name, fromS: Math.round((w.from - base) / 100) / 10, lengthS: Math.round((w.to - w.from) / 100) / 10, busyMs: Math.round(busy), gcMs: Math.round(gc), topInclusive: top(incl, 50), topSelf: top(self, 20), topStacks: top(stacks, 12) };
};
const summary = { pid, stopReason, intervalUs: INTERVAL_US, samples: samples.length, markersRelS: Object.fromEntries(markers.filter((m) => !["liveness", "catchup", "poolReady"].includes(m.name)).map((m) => [m.name, Math.round((m.at - base) / 100) / 10])), liveness: markers.filter((m) => m.name === "liveness").map((m) => `+${Math.round((m.at - base) / 1000)}s ${m.line.slice(0, 220)}`), windows: windows.map(summarize) };
fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 1));
log(`wrote ${OUT}/summary.json (${windows.length} windows, ${samples.length} samples, stop ${stopReason})`);
process.exit(0);
