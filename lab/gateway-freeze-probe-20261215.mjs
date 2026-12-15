#!/usr/bin/env node
// Armed, one-shot probe for a long Gateway main-thread stop on V (gateway-freeze-20261215, the
// replaceTranscriptEvents 60 s write hold). Run as root on V:
//   sudo -n setsid nohup /opt/node-v22.23.1/bin/node gateway-freeze-probe-20261215.mjs <gatewayPid> <outDir> \
//     > <outDir>/probe.log 2>&1 < /dev/null &
//
// - Attaches to the Gateway's own inspector (it already runs with --inspect=127.0.0.1:9229; never send
//   SIGUSR1, which restarts the Gateway on this stack) and keeps a coarse CPU profile running
//   (50 ms samples), rotated every ROTATE_MS and discarded unless a stop happened in it.
// - Samples the main thread's /proc state once a second (state, wchan, syscall, io) into a ring.
// - Tails the Gateway file log; on a `slow SQLite transaction hold` >= TRIGGER_MS or a
//   `host timing gap` >= TRIGGER_MS it stops the profile, writes profile + /proc ring + the
//   trigger lines, and exits. Gives up after MAX_MS. It never calls Debugger or _debugEnd.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const pid = Number(process.argv[2]);
const outDir = process.argv[3];
if (!pid || !outDir) throw new Error("usage: probe <gatewayPid> <outDir>");
const SAMPLE_US = 50_000;
const ROTATE_MS = 4 * 3600_000;
const MAX_MS = 48 * 3600_000;
const TRIGGER_MS = Number(process.env.PROBE_TRIGGER_MS ?? 15_000);
const INSPECT = `http://127.0.0.1:${process.env.PROBE_INSPECT_PORT ?? 9229}`;
const LOG_DIR = process.env.PROBE_LOG_DIR ?? "/tmp/openclaw";
const RING_S = 240;
fs.mkdirSync(outDir, { recursive: true });
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- /proc ring ----------
const ring = [];
function readProc() {
  const r = { t: Date.now() };
  try {
    const stat = fs.readFileSync(`/proc/${pid}/task/${pid}/stat`, "utf8");
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    r.state = f[0];
    r.utime = Number(f[11]);
    r.stime = Number(f[12]);
  } catch (e) { r.err = String(e.code ?? e); }
  for (const k of ["wchan", "syscall"]) {
    try { r[k] = fs.readFileSync(`/proc/${pid}/task/${pid}/${k}`, "utf8").trim().split(" ").slice(0, 2).join(" "); } catch {}
  }
  try {
    const io = Object.fromEntries(fs.readFileSync(`/proc/${pid}/io`, "utf8").trim().split("\n").map((l) => l.split(": ")));
    r.rb = Number(io.read_bytes); r.wb = Number(io.write_bytes); r.rchar = Number(io.rchar); r.wchar = Number(io.wchar);
  } catch {}
  ring.push(r);
  if (ring.length > RING_S) ring.shift();
}
const procTimer = setInterval(readProc, 1000);

// ---------- inspector ----------
let ws; let nextId = 1; const pending = new Map();
function call(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
}
async function connect() {
  const list = await (await fetch(`${INSPECT}/json/list`)).json();
  const target = list[0];
  if (!target) throw new Error("no inspector target");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
    }
  };
  ws.onclose = () => { log("inspector closed"); finish("inspector-closed"); };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const r = await call("Runtime.evaluate", { expression: "process.pid", returnByValue: true });
  if (r.result.value !== pid) throw new Error(`inspector pid ${r.result.value} != ${pid}`);
  log("attached", target.id, "pid", pid);
}
let profileStartedAt = 0;
async function startProfile() {
  const t0 = Date.now();
  await call("Profiler.enable");
  await call("Profiler.setSamplingInterval", { interval: SAMPLE_US });
  await call("Profiler.start");
  profileStartedAt = Date.now();
  log("profile started", `${profileStartedAt - t0}ms`);
}
async function stopProfile() {
  const t0 = Date.now();
  const { profile } = await call("Profiler.stop");
  log("profile stopped", `${Date.now() - t0}ms`, "samples", profile.samples?.length ?? 0);
  return profile;
}

// ---------- log tail ----------
let tail; let tailDate;
function logPath(d) { return `${LOG_DIR}/openclaw-${d}.log`; }
function today() { return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10); }
const triggers = [];
function startTail() {
  tailDate = today();
  tail?.kill();
  tail = spawn("tail", ["-F", "-n0", logPath(tailDate)], { stdio: ["ignore", "pipe", "ignore"] });
  let buf = "";
  tail.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
}
function onLine(line) {
  let ms = 0;
  if (line.includes("slow SQLite transaction hold")) ms = !line.includes(`"pid":${pid}`) ? 0 : Number(/"elapsedMs":(\d+)/.exec(line)?.[1] ?? 0);
  else if (line.includes("host timing gap detected")) ms = Number(/frozen ~(\d+)ms/.exec(line)?.[1] ?? 0);
  else return;
  if (ms < TRIGGER_MS) return;
  triggers.push(line.slice(0, 4000));
  log("trigger", ms);
  if (!firing) { firing = true; setTimeout(() => capture().catch((e) => { log("capture failed", e.message); finish("capture-failed"); }), 3000); }
}
let firing = false;
async function capture() {
  const profile = await stopProfile();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(outDir, `gateway-${stamp}.cpuprofile`), JSON.stringify(profile));
  fs.writeFileSync(path.join(outDir, `proc-ring-${stamp}.json`), JSON.stringify(ring));
  fs.writeFileSync(path.join(outDir, `triggers-${stamp}.log`), triggers.join("\n") + "\n");
  log("captured", stamp);
  finish("captured");
}
let done = false;
function finish(reason) {
  if (done) return; done = true;
  log("finish", reason);
  clearInterval(procTimer); tail?.kill();
  try { ws?.close(); } catch {}
  setTimeout(() => process.exit(0), 500);
}

// ---------- main ----------
const began = Date.now();
await connect();
await startProfile();
startTail();
setInterval(async () => {
  if (done || firing) return;
  if (today() !== tailDate) startTail();
  if (Date.now() - began > MAX_MS) { try { await stopProfile(); } catch {} finish("max-duration"); return; }
  if (Date.now() - profileStartedAt > ROTATE_MS) {
    try { await stopProfile(); await startProfile(); } catch (e) { log("rotate failed", e.message); finish("rotate-failed"); }
  }
}, 30_000);
process.on("SIGTERM", async () => { try { await stopProfile(); } catch {} finish("sigterm"); });
