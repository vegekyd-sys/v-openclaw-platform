// Candidate end-to-end: V Browser on every agent harness.
//
// Production 2026-10-01 10:32: on the Codex harness every browser call after
// v_browser_acquire failed with "OpenClaw tool policy rewrote Codex app-server
// approval params". The V Browser plugin routed by rewriting browser params in
// before_tool_call; Codex relays that hook through PreToolUse and refuses any
// rewrite. Plugin 0.4.7 never rewrites: acquire returns browserParams, the hook
// passes calls that carry them and blocks others with the exact fix.
//
// One private Gateway on the candidate config copy hosts the extension relay.
// A private Broker (production's server.js) routes a real V Browser extension,
// loaded into headless Chrome and paired like a user would, to that relay.
// Each harness gets its own direct Session and must read a secret that exists
// only in the rendered page, so the reply proves the browser tool reached the
// device. VB_EXPECT=fixed asserts every harness passes with zero rewrite
// refusals; VB_EXPECT=baseline asserts the Codex refusal is reproduced.
//
// Harnesses: worker (vlab-worker, DeepSeek), vds (Codex app-server + DeepSeek),
// vcc (Claude Code), vcodex (Codex app-server + ChatGPT). vcodex gets only the
// shared VLab's currently valid OpenAI access token with the refresh token
// blanked (same as feishu-ask-chat-answer.mjs): the private process can never
// rotate or revoke the shared account's token chain. Without a token valid for
// another 10 minutes the run fails up front instead of refreshing.
//
// VB_SCENARIO=blocked-user replays production 2026-10-06 17:44: a group member
// with no authorized device asked V to use Tianyi's browser, v_browser_devices
// returned [], and the agent fell back to browser profile="user" (an
// existing-session Chrome on V's own host), which can never connect and is
// reported as "enable remote debugging on your computer". Plugin 0.4.8 blocks
// that profile with the V Browser path; the sender here has no device either.
// VB_EXPECT=fixed asserts the block reached the model and no existing-session
// attach ran; VB_EXPECT=baseline asserts the attach failure is reproduced.
//
// VB_SCENARIO=multi-user (V Browser 0.5.0: plugin 0.5.0, Broker 0.5.0, extension
// 0.3.0; docs/v-browser-0.5.0-release-20261201.md). Two people per harness, each in
// their own direct Session: 甲 asks V to connect her Chrome, V must answer with the
// one-click link https://vbrowser.tianyi.live/pair#pair=<code> (never in the query);
// the real extension (the self-distributed package with the store key, so its ID
// is the store ID) previews it: "连接到 V" and "配对给 测试甲" (the Broker's
// directory hook stands in for the Feishu name, which `openclaw agent` runs do not
// carry), then pairs it, and the device belongs to 甲. 甲 then drives her browser
// as in `route`. 乙 asks V to use 甲's device: v_browser_devices is empty for him,
// acquire is refused, and no lease is taken. With VB_PAIR_PAGE=live the extension
// gets the code from the live pairing page itself (externally_connectable) and the
// candidate checks the confirm window it opens; the page is static and never sees
// the fragment. The group-Session guard (another sender's turn blocked on a lease
// bound to the group) needs a real channel sender: covered by v-browser
// tests/multi-user-isolation.test.mjs and the shared-VLab Feishu acceptance.
//
// Inputs (support files outside the repo, found by basename):
//   v-browser-plugin.tgz  `git archive <commit> openclaw-plugin` from the v-browser repo
//                         (baseline: same tree with core/session-lease-manager.js and
//                         index.js from the deployed 0.4.6, which still rewrite)
//   v-browser-src.tgz     broker/ + extension/ (+ package.json for the Broker's
//                         version) from the v-browser repo, plus node_modules/ws.
//                         0.4.7: v-browser 2f4a2a0 (server.js sha256 2544ee7e…)
//   v-browser-extension.zip  optional: the packaged extension to load instead of
//                         extension/ (0.5.0: v-browser-extension-0.3.0.zip, the
//                         self-distributed package V's Broker serves)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { once } from "node:events";

const runtime = process.env.VLAB_CANDIDATE_RUNTIME;
const configPath = process.env.OPENCLAW_CONFIG_PATH;
const stateDir = process.env.OPENCLAW_STATE_DIR;
const data = process.env.VLAB_CANDIDATE_DATA ?? stateDir;
assert(runtime && configPath && stateDir, "candidate runtime environment is required");
const expect = process.env.VB_EXPECT ?? "fixed";
assert(["fixed", "baseline"].includes(expect));
const scenario = process.env.VB_SCENARIO ?? "route";
assert(["route", "blocked-user", "multi-user"].includes(scenario), `unknown VB_SCENARIO ${scenario}`);
const HARNESSES = {
  worker: { model: "deepseek/deepseek-v4-flash", harness: /vlab-worker/u },
  // Shared VLab renamed the /vds key on 2026-10; deepseek/deepseek-flash now runs on the Worker.
  vds: { model: "deepseek/vds-deepseek-flash", harness: /codex/u },
  vcc: { model: "anthropic/claude-opus-5", harness: /claude-cli/u },
  // Resolved from the shared config's "vcodex" alias below (it follows V's model choice).
  vcodex: { model: null, alias: "vcodex", harness: /codex/u },
};
const only = (process.env.VB_HARNESSES ?? Object.keys(HARNESSES).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
for (const h of only) assert(HARNESSES[h], `unknown harness ${h}`);
const SECRETS = "/srv/vlab-production-mirror/labs/instances/db91-parity/secrets.env";
const RELAY_HOST = "100.75.190.64"; // VLab's own tailnet address, as production borrows the relay by address
const OWNER = "vbx-owner";
// multi-user: everyone's per-harness DM sender maps to one of two people.
const ALICE = "feishu:ou_vbx_alice";
const BOB = "feishu:ou_vbx_bob";
const DIRECTORY = { [ALICE]: "测试甲", [BOB]: "测试乙" };
const AGENT_NAME = "V";
const PAIR_PAGE_URL = "https://vbrowser.tianyi.live/pair";
const STORE_EXTENSION_ID = "ijmfpacelkpbhohdkfkjoicnaeigicpi";
const pairPageMode = process.env.VB_PAIR_PAGE ?? "off";
assert(["off", "live"].includes(pairPageMode), `unknown VB_PAIR_PAGE ${pairPageMode}`);
// multi-user, plugin 0.6.0+: VB_PAIR_DELIVERY=direct expects the plugin to send the
// link to 甲's private chat itself (a Feishu card through the Open API) and hand the
// model only {delivered:true}. A local HTTPS stand-in for the Feishu Open API takes the
// card; the run asserts the card went to 甲, the reply carries no link or code, and the
// code is nowhere in the transcripts. reply (default) is the 0.5.x behaviour.
const pairDelivery = process.env.VB_PAIR_DELIVERY ?? "reply";
assert(["reply", "direct"].includes(pairDelivery), `unknown VB_PAIR_DELIVERY ${pairDelivery}`);
const DEVICE_LABEL = "VB cross-harness probe";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dist = path.join(runtime, "openclaw", "dist");
const summary = { startedAt: new Date().toISOString(), scenario, expect, harnesses: only, turns: {}, notes: [] };
const secrets = new Set();
const redact = (s) => {
  let out = String(s).replace(/(token|api.?key|authorization|secret|bearer|password)([=: ]+)[^\s"]+/giu, "$1$2[redacted]");
  for (const v of secrets) if (v) out = out.replaceAll(v, "[redacted]");
  return out;
};
const secret = (name) => {
  for (const line of fs.readFileSync(SECRETS, "utf8").split(/\r?\n/u)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/u);
    if (m?.[1] === name) return m[2].replace(/^["']|["']$/gu, "");
  }
  return undefined;
};
function freePort(host = "127.0.0.1") {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, host, () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
async function waitFor(probe, timeout, what) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { const v = await probe(); if (v) return v; } catch (e) { last = e; }
    await sleep(250);
  }
  throw new Error(`${what} did not become ready${last ? `: ${last.message}` : ""}`);
}
function findInput(name, { optional = false } = {}) {
  const hits = spawnSync("find", [process.cwd(), "-name", name, "-type", "f"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  if (optional && hits.length === 0) return null;
  assert.equal(hits.length, 1, `expected exactly one input ${name}, found ${hits.length}`);
  return hits[0];
}
const sha256File = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const versionAtLeast = (v, min) => {
  const a = String(v).split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  return true;
};

// ---------------------------------------------------------------- inputs
const vb = path.join(data, "vb");
fs.rmSync(vb, { recursive: true, force: true });
fs.mkdirSync(vb, { recursive: true });
const pluginTgz = findInput(process.env.VB_PLUGIN_TGZ ?? "v-browser-plugin.tgz");
const srcTgz = findInput(process.env.VB_SRC_TGZ ?? "v-browser-src.tgz");
for (const tgz of [pluginTgz, srcTgz]) assert.equal(spawnSync("tar", ["xzf", tgz, "-C", vb]).status, 0, `extract ${tgz}`);
const pluginDir = path.join(vb, "openclaw-plugin");
const pluginPkg = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
summary.plugin = { version: pluginPkg.version, tgzSha256: sha256File(pluginTgz) };
if (scenario === "multi-user") assert(versionAtLeast(pluginPkg.version, "0.5.0"), `multi-user needs plugin 0.5.0+, got ${pluginPkg.version}`);
fs.mkdirSync(path.join(pluginDir, "node_modules"), { recursive: true });
fs.symlinkSync(path.join(runtime, "openclaw", "node_modules", "typebox"), path.join(pluginDir, "node_modules", "typebox"));
const brokerServerJs = path.join(vb, "broker", "server.js");
const brokerPkg = path.join(vb, "package.json");
summary.broker = {
  serverSha256: sha256File(brokerServerJs),
  version: fs.existsSync(brokerPkg) ? JSON.parse(fs.readFileSync(brokerPkg, "utf8")).version : "pre-0.5 (no package.json in input)",
  srcTgzSha256: sha256File(srcTgz),
};
let extensionDir = path.join(vb, "extension");
const extensionZip = findInput(process.env.VB_EXTENSION_ZIP ?? "v-browser-extension.zip", { optional: true });
if (extensionZip) {
  extensionDir = path.join(vb, "extension-package");
  assert.equal(spawnSync("unzip", ["-q", extensionZip, "-d", extensionDir]).status, 0, `unzip ${extensionZip}`);
}
assert(fs.existsSync(path.join(extensionDir, "manifest.json")), "extension source missing");
const extensionManifest = JSON.parse(fs.readFileSync(path.join(extensionDir, "manifest.json"), "utf8"));
summary.extension = {
  version: extensionManifest.version, source: extensionZip ? "package" : "src", zipSha256: extensionZip ? sha256File(extensionZip) : undefined,
  storeKey: Boolean(extensionManifest.key), externallyConnectable: extensionManifest.externally_connectable?.matches ?? null,
};
const confirmsServer = versionAtLeast(extensionManifest.version, "0.3.0");
if (scenario === "multi-user") assert(confirmsServer, `multi-user needs extension 0.3.0+, got ${extensionManifest.version}`);
if (pairPageMode === "live") assert(extensionManifest.key, "VB_PAIR_PAGE=live needs the packaged extension with the store key");

// ---------------------------------------------------------------- page with a marker only the rendered DOM shows
// Worded "Marker", not "Secret": GPT under OpenClaw's credential-safety prompt will not
// echo a value labelled Secret (candidate-48e24921), which says nothing about V Browser.
const secretsServed = new Map();
const page = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const h = url.searchParams.get("h") ?? "";
  if (url.pathname === "/fixture") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(`<!doctype html><title>VB fixture ${h}</title><body><h1>VB fixture ${h}</h1><p id="s">loading</p><script>
fetch('/secret?h=${encodeURIComponent(h)}').then(r=>r.text()).then(t=>{document.getElementById('s').textContent='Marker: '+t;});</script></body>`);
    return;
  }
  if (url.pathname === "/secret") {
    // Served once per harness: a model that fetches the page itself never sees it.
    if (secretsServed.has(h)) { res.writeHead(410).end("gone"); return; }
    const value = `VBX-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    secretsServed.set(h, value);
    res.writeHead(200, { "content-type": "text/plain" }).end(value);
    return;
  }
  res.writeHead(404).end();
});
page.listen(0, "127.0.0.1");
await once(page, "listening");
const pageBase = `http://127.0.0.1:${page.address().port}`;

// ---------------------------------------------------------------- Feishu Open API stand-in (VB_PAIR_DELIVERY=direct)
// The plugin accepts an https:// domain (same schema as the Feishu channel), so the
// config points channels.feishu at this server; NODE_EXTRA_CA_CERTS lets the Gateway
// and its Worker children trust its self-signed certificate. The channel itself stays
// disabled: nothing connects to Feishu, and nothing here ever reaches the real one.
const feishuSent = [];
let feishuMock = null;
let feishuChannel = null;
if (pairDelivery === "direct") {
  const dir = path.join(vb, "feishu-mock");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(dir, "key.pem"), certPath = path.join(dir, "cert.pem");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { encoding: "utf8" });
  assert.equal(made.status, 0, `openssl: ${made.stderr}`);
  const appSecret = crypto.randomBytes(16).toString("hex");
  const tenantToken = `t-vbx-${crypto.randomBytes(8).toString("hex")}`;
  secrets.add(appSecret); secrets.add(tenantToken);
  feishuMock = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const url = new URL(req.url, "https://127.0.0.1");
    const reply = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    let json = {};
    try { json = JSON.parse(body || "{}"); } catch { /* recorded as is */ }
    if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      return reply(json.app_secret === appSecret ? { code: 0, msg: "ok", tenant_access_token: tenantToken, expire: 7200 } : { code: 10014, msg: "app secret invalid" });
    }
    if (url.pathname === "/open-apis/im/v1/messages" && req.method === "POST") {
      const authorized = req.headers.authorization === `Bearer ${tenantToken}`;
      let card = null;
      try { card = JSON.parse(json.content ?? "null"); } catch { /* kept null */ }
      feishuSent.push({ at: Date.now(), authorized, receiveIdType: url.searchParams.get("receive_id_type"), receiveId: json.receive_id, msgType: json.msg_type, card, raw: String(json.content ?? "") });
      return reply(authorized ? { code: 0, msg: "success", data: { message_id: `om_vbx_${feishuSent.length}` } } : { code: 99991663, msg: "invalid access token" });
    }
    feishuSent.push({ at: Date.now(), unexpected: `${req.method} ${url.pathname}` });
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ code: 404, msg: "not found" }));
  });
  feishuMock.listen(0, "127.0.0.1");
  await once(feishuMock, "listening");
  feishuChannel = { enabled: false, appId: "cli_vbx_mock", appSecret, domain: `https://127.0.0.1:${feishuMock.address().port}`, connectionMode: "webhook" };
  summary.feishuMock = { domain: feishuChannel.domain, ca: certPath };
}

// ---------------------------------------------------------------- private config
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const port = Number(config.gateway?.port);
assert(Number.isInteger(port) && port > 0, "candidate Gateway port is missing");
secrets.add(config.gateway?.auth?.token);
config.channels = feishuChannel ? { feishu: { ...feishuChannel } } : {};
config.cron = { ...(config.cron ?? {}), enabled: false };
const relayPort = await freePort();
const proxyPort = await freePort(RELAY_HOST);
const relayToken = crypto.randomBytes(32).toString("hex");
const adminToken = crypto.randomBytes(32).toString("hex");
secrets.add(relayToken); secrets.add(adminToken);
fs.mkdirSync(path.join(stateDir, "credentials"), { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(stateDir, "credentials", "browser-extension-relay.secret"), relayToken, { mode: 0o600 });
const adminTokenFile = path.join(vb, "broker-admin-token");
fs.writeFileSync(adminTokenFile, adminToken, { mode: 0o600 });

const runId = Date.now().toString(36);
const senders = Object.fromEntries(only.map((h) => [h, `ou_vbx_${h}_${runId}`]));
// multi-user: 乙's own DM Session per harness.
const others = Object.fromEntries(only.map((h) => [h, `ou_vbx_${h}_b_${runId}`]));
// direct: a `--channel feishu` CLI run is the operator (senderIsOwner) with no sender, so
// the plugin names the actor from commands.ownerAllowFrom by the reply target. Listing
// each 甲 there makes that the alias 甲, not shared VLab's real owner. Private config only.
const ownerTargets = (cfg) => {
  if (pairDelivery !== "direct") return;
  cfg.commands ??= {};
  const owners = Array.isArray(cfg.commands.ownerAllowFrom) ? cfg.commands.ownerAllowFrom : [];
  cfg.commands.ownerAllowFrom = [...Object.values(senders).map((s) => `feishu:${s}`), ...owners];
};
const aliases = () => {
  if (scenario === "blocked-user") return {};
  if (scenario === "multi-user") {
    return Object.fromEntries([...Object.values(senders).map((s) => [`feishu:${s}`, ALICE]), ...Object.values(others).map((s) => [`feishu:${s}`, BOB])]);
  }
  return Object.fromEntries(Object.values(senders).map((s) => [`feishu:${s}`, OWNER]));
};
const pluginEntry = (brokerUrl) => ({
  enabled: true,
  hooks: { allowConversationAccess: true },
  config: {
    brokerUrl, adminTokenFile, profilePrefix: "vbrowser-", leaseTtlMs: 300_000, autoAcquireSingleDevice: false,
    // `openclaw agent --session-key` runs carry no sender; real Feishu turns do.
    sessionKeyActorFallback: true,
    // blocked-user: like the production group member, the sender owns no device.
    // multi-user: each harness's 甲 and 乙 Sessions are the same two people.
    principalAliases: aliases(),
    traceLifecycle: true,
  },
});
const isOldPlugin = (p) => /\/v-browser\/releases\/[^/]+\/openclaw-plugin$/u.test(p);
function wirePlugin(cfg, brokerUrl) {
  cfg.plugins ??= {};
  cfg.plugins.load ??= {};
  const before = cfg.plugins.load.paths ?? [];
  cfg.plugins.load.paths = [...before.filter((p) => !isOldPlugin(p)), pluginDir];
  if (Array.isArray(cfg.plugins.allow) && !cfg.plugins.allow.includes("v-browser-device")) cfg.plugins.allow.push("v-browser-device");
  cfg.plugins.entries ??= {};
  cfg.plugins.entries["v-browser-device"] = pluginEntry(brokerUrl);
  return before.filter(isOldPlugin);
}
// Main Gateway hosts the relay (production: a separate Browser Gateway); the Worker
// borrows it by address exactly like production's main config does.
const ssrf = (cfg) => ({ ...(cfg.browser?.ssrfPolicy ?? {}), allowedHostnames: [...new Set([...(cfg.browser?.ssrfPolicy?.allowedHostnames ?? []), "127.0.0.1", "localhost", RELAY_HOST])] });
const brokerAdminPort = await freePort();
const brokerPublicPort = await freePort();
const brokerUrl = `http://127.0.0.1:${brokerAdminPort}`;
summary.notes.push(`replaced plugin load paths: ${JSON.stringify(wirePlugin(config, brokerUrl))}`);
config.browser = { ...(config.browser ?? {}), enabled: true, ssrfPolicy: ssrf(config), profiles: { ...(config.browser?.profiles ?? {}), "vbrowser-01": { driver: "extension", cdpPort: relayPort, attachOnly: true } } };
const models = { ...config.agents?.defaults?.models, ...config.agents?.entries?.makaron?.models };
for (const h of only) {
  if (HARNESSES[h].model) continue;
  HARNESSES[h].model = Object.entries(models).find(([, v]) => v?.alias === HARNESSES[h].alias)?.[0];
  assert(HARNESSES[h].model, `model alias ${HARNESSES[h].alias} is not configured on shared VLab`);
}
summary.models = Object.fromEntries(only.map((h) => [h, HARNESSES[h].model]));
const allow = config.agents.defaults.modelPolicy?.allow;
if (Array.isArray(allow)) for (const h of only) if (!allow.includes(HARNESSES[h].model)) allow.push(HARNESSES[h].model);
const workerPlugin = config.plugins.entries?.["vlab-agent-worker-isolation"]?.config;
assert(workerPlugin, "candidate Worker plugin configuration is missing");
Object.assign(workerPlugin, { minWorkers: 1, maxWorkers: 2, warmSpareWorkers: 0 });
const workerRel = path.relative(stateDir, workerPlugin.workerConfigPath);
assert(!workerRel.startsWith(".."), "candidate Worker config escaped state");
workerPlugin.gatewayConfigPath = configPath;
ownerTargets(config);
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
// The Worker child reads its own config copy (memory: v-worker-config-second-file).
const workerJson = JSON.parse(fs.readFileSync(path.join(process.env.VLAB_SHARED_STATE_DIR, workerRel), "utf8")
  .replaceAll(process.env.VLAB_SHARED_STATE_DIR, stateDir)
  .replaceAll("/srv/vlab-production-mirror/labs/instances/db91-parity/runtime", runtime));
wirePlugin(workerJson, brokerUrl);
// The Worker's copy carries shared VLab's real channel credentials; a direct send from
// the Worker must reach the stand-in, never Feishu.
if (feishuChannel) workerJson.channels = { feishu: { ...feishuChannel } };
ownerTargets(workerJson);
workerJson.browser = { ...(workerJson.browser ?? {}), enabled: true, ssrfPolicy: ssrf(workerJson), profiles: { ...(workerJson.browser?.profiles ?? {}), "vbrowser-01": { cdpUrl: `http://vbrowser:${relayToken}@${RELAY_HOST}:${proxyPort}`, attachOnly: true } } };
fs.mkdirSync(path.dirname(workerPlugin.workerConfigPath), { recursive: true });
fs.writeFileSync(workerPlugin.workerConfigPath, `${JSON.stringify(workerJson, null, 2)}\n`, { mode: 0o600 });

// /vds on production V runs the Codex plugin with three DeepSeek patches (provider allow-list,
// code mode off, direct dynamic tools). Shared VLab state has them; the candidate state copy may
// not, so apply the identical anchors idempotently (same as vds-codex-switch).
const usesCodex = only.includes("vds") || only.includes("vcodex");
if (usesCodex) {
  // The main Gateway resolves its managed npm plugins (Codex among them) under the state dir.
  // The candidate state copy has none, so it would fall back to the shared runtime's unpatched
  // generation. Give it a private copy of the shared state's install instead.
  const sharedNpm = path.join(process.env.VLAB_SHARED_STATE_DIR, "npm");
  if (!fs.existsSync(path.join(stateDir, "npm")) && fs.existsSync(sharedNpm)) {
    assert.equal(spawnSync("cp", ["-a", "--reflink=auto", sharedNpm, path.join(stateDir, "npm")]).status, 0, "copy managed npm plugins");
    summary.notes.push("copied shared state npm plugins into the candidate state");
  }
  const codexDists = [path.join(stateDir, "npm", "projects"), path.join(runtime, "npm", "projects")]
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => fs.readdirSync(dir).filter((d) => d.startsWith("openclaw-codex-")).map((d) => path.join(dir, d, "node_modules", "@openclaw", "codex", "dist")))
    .filter((dir) => fs.existsSync(dir))
    // Only generations that carry the Codex harness module (V runs g-b42d646e…).
    .filter((dir) => fs.readdirSync(dir).some((f) => /^harness-[^/]+\.js$/u.test(f) && fs.readFileSync(path.join(dir, f), "utf8").includes("DEFAULT_CODEX_HARNESS_PROVIDER_IDS = ")));
  assert(codexDists.length > 0, "candidate Codex plugin install not found");
  const patchOnce = (codexDist, re, pairs) => {
    const file = fs.readdirSync(codexDist).map((f) => path.join(codexDist, f)).find((f) => re.test(f) && pairs.some(([from, to]) => { const t = fs.readFileSync(f, "utf8"); return t.includes(from) || t.includes(to); }));
    assert(file, `codex module ${re} not found in ${codexDist}`);
    let src = fs.readFileSync(file, "utf8");
    let applied = 0;
    for (const [from, to] of pairs) {
      if (src.includes(to)) continue;
      assert.equal(src.split(from).length, 2, `patch anchor must match exactly once: ${from.slice(0, 60)}`);
      src = src.replace(from, to); applied += 1;
    }
    fs.writeFileSync(file, src);
    return `${path.relative(path.dirname(path.dirname(path.dirname(path.dirname(codexDist)))), file)}:+${applied}`;
  };
  summary.codexPatches = codexDists.flatMap((d) => [
    patchOnce(d, /\/harness-[^/]+\.js$/u, [
      ['new Set(["codex", "openai"]);', 'new Set(["codex", "openai", "deepseek"]);'],
      ['} else if (ctx.modelProvider && provider !== "codex" && !nativeAccountOwnsUnobservedModel) return {', '} else if (ctx.modelProvider && provider !== "codex" && provider !== "deepseek" && !nativeAccountOwnsUnobservedModel) return {'],
      ['if (ctx.modelProvider?.requestTransportOverrides === "present") return {', 'if (ctx.modelProvider?.requestTransportOverrides === "present" && provider !== "deepseek") return {'],
    ]),
    patchOnce(d, /\/run-attempt-[^/]+\.js$/u, [["nativeCodeModeEnabled: params.nativeToolSurfaceEnabled,", 'nativeCodeModeEnabled: params.nativeToolSurfaceEnabled && String(params.buildAttemptParams()?.provider ?? "").trim().toLowerCase() !== "deepseek",']]),
    patchOnce(d, /\/thread-lifecycle-[^/]+\.js$/u, [['return normalizeCodexModelId(modelId) === "gpt-5.4-nano";', 'const normalizedId = normalizeCodexModelId(modelId); return normalizedId === "gpt-5.4-nano" || normalizedId.startsWith("deepseek");']]),
  ]);
}
// Codex app-server home for /vds: agent-scoped, DeepSeek provider (same as vds-codex-switch).
const codexHome = path.join(config.agents.entries.makaron.agentDir, "codex-home");
if (usesCodex) {
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  const tomlPath = path.join(codexHome, "config.toml");
  const toml = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : "";
  if (!toml.includes("[model_providers.deepseek]")) fs.writeFileSync(tomlPath, `${toml}\n[model_providers.deepseek]\nname = "DeepSeek"\nbase_url = "https://api.deepseek.com/v1"\nwire_api = "responses"\nenv_key = "DEEPSEEK_API_KEY"\n`, { mode: 0o600 });
}

// /vcodex: only a currently valid OpenAI access token, refresh token blanked, into the
// candidate's own makaron agent store (never a refresh token: a refresh would rotate
// the shared account's chain). Read-only on the shared store.
if (only.includes("vcodex")) {
  const { DatabaseSync } = await import("node:sqlite");
  const authSource = new DatabaseSync(path.join(process.env.VLAB_SHARED_STATE_DIR, "agents/makaron/agent/openclaw-agent.sqlite"), { readOnly: true });
  const authPath = path.join(config.agents.entries.makaron.agentDir, "openclaw-agent.sqlite");
  fs.mkdirSync(path.dirname(authPath), { recursive: true });
  const authTarget = new DatabaseSync(authPath);
  const maintenance = fs.readdirSync(dist).find((n) => /^openclaw-agent-db-maintenance-.*\.js$/u.test(n));
  assert(maintenance, "agent DB maintenance module not found");
  const { a: ensureAgentSchema } = await import(path.join(dist, maintenance));
  ensureAgentSchema(authTarget, "makaron", authPath);
  let copied = 0;
  for (const table of ["auth_profile_store", "auth_profile_state"]) {
    const column = table === "auth_profile_store" ? "store_json" : "state_json";
    for (const row of authSource.prepare(`SELECT * FROM ${table}`).all()) {
      const value = JSON.parse(row[column]);
      if (table === "auth_profile_store") {
        // Keep the target's own non-OpenAI profiles; add only the access-only OpenAI ones.
        const existing = authTarget.prepare(`SELECT ${column} FROM ${table} WHERE store_key = ?`).get(row.store_key);
        const own = existing ? JSON.parse(existing[column]).profiles ?? {} : {};
        const openai = Object.fromEntries(Object.entries(value.profiles ?? {})
          .filter(([, p]) => p.provider === "openai" && p.type === "oauth" && p.access && p.expires > Date.now() + 600_000)
          .map(([id, p]) => [id, { ...p, refresh: "" }]));
        copied += Object.keys(openai).length;
        for (const p of Object.values(openai)) secrets.add(p.access);
        value.profiles = { ...Object.fromEntries(Object.entries(own).filter(([id]) => !id.startsWith("openai"))), ...openai };
      }
      row[column] = JSON.stringify(value);
      const columns = Object.keys(row);
      authTarget.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...columns.map((c) => row[c]));
    }
  }
  authSource.close(); authTarget.close(); fs.chmodSync(authPath, 0o600);
  assert(copied > 0, "no OpenAI access token valid for another 10 minutes on shared VLab: vcodex cannot run without a refresh");
  summary.notes.push(`vcodex: ${copied} OpenAI OAuth profile(s) copied access-only (refresh blanked)`);
}

// /vcc: claude-cli logs in from $HOME/.claude/.credentials.json, which is the shared VLab
// instance's. Check it read-only and refuse up front: with an expired token claude-cli
// tries a refresh, and a failed refresh rewrote the shared login (2026-10-17, 2026-11-25).
if (only.includes("vcc")) {
  let oauth = {};
  try { oauth = JSON.parse(fs.readFileSync(path.join(process.env.HOME ?? "", ".claude", ".credentials.json"), "utf8")).claudeAiOauth ?? {}; } catch { /* absent */ }
  assert(oauth.refreshToken || (oauth.expiresAt ?? 0) > Date.now() + 600_000, `vcc: no usable Claude Code login under HOME=${process.env.HOME}; log shared VLab in first (not from here)`);
}

// ---------------------------------------------------------------- relay proxy (loopback CDP would be treated as local Chrome)
const proxySockets = new Set();
const proxy = http.createServer((request, response) => {
  const upstream = http.request({ host: "127.0.0.1", port: relayPort, path: request.url, method: request.method, headers: { ...request.headers, host: `127.0.0.1:${relayPort}` } }, (result) => {
    const chunks = [];
    result.on("data", (c) => chunks.push(c));
    result.on("end", () => {
      const body = Buffer.concat(chunks).toString().replaceAll(`ws://127.0.0.1:${relayPort}/`, `ws://${RELAY_HOST}:${proxyPort}/`);
      const headers = { ...result.headers }; delete headers["transfer-encoding"]; headers["content-length"] = Buffer.byteLength(body);
      response.writeHead(result.statusCode, headers); response.end(body);
    });
  });
  upstream.on("error", () => { response.writeHead(502); response.end(); });
  request.pipe(upstream);
});
proxy.on("upgrade", (request, socket, head) => {
  const upstream = net.connect(relayPort, "127.0.0.1", () => {
    const headers = { ...request.headers, host: `127.0.0.1:${relayPort}` };
    upstream.write(`GET ${request.url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  for (const s of [socket, upstream]) { proxySockets.add(s); s.on("close", () => proxySockets.delete(s)); s.on("error", () => { socket.destroy(); upstream.destroy(); }); }
});
proxy.listen(proxyPort, RELAY_HOST);
await once(proxy, "listening");

// ---------------------------------------------------------------- Gateway
const shortTmp = `/tmp/.vbx-${process.pid}`;
fs.mkdirSync(shortTmp, { recursive: true, mode: 0o700 });
const cacheDir = path.join(data, "cache");
fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
const env = { ...process.env, OPENCLAW_GATEWAY_PORT: String(port), TMPDIR: shortTmp, XDG_CACHE_HOME: cacheDir, npm_config_cache: path.join(cacheDir, "npm") };
if (summary.feishuMock) env.NODE_EXTRA_CA_CERTS = summary.feishuMock.ca;
const deepseekKey = secret("DEEPSEEK_API_KEY");
assert(deepseekKey, "DEEPSEEK_API_KEY missing from shared secrets.env");
env.DEEPSEEK_API_KEY = deepseekKey; secrets.add(deepseekKey);
const lines = [];
let gateway;
let gatewayStarts = 0;
function startGateway() {
  gatewayStarts += 1;
  gateway = spawn(process.execPath, ["--max-old-space-size=4096", `${dist}/index.js`, "gateway", "--port", String(port)], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [gateway.stdout, gateway.stderr]) {
    s.setEncoding("utf8");
    s.on("data", (chunk) => {
      for (const line of chunk.split(/\r?\n/u).filter(Boolean)) lines.push({ at: Date.now(), line });
      if (lines.length > 40_000) lines.splice(0, lines.length - 40_000);
    });
  }
}

let broker, chrome, api;
async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit").catch(() => {});
  child.kill("SIGTERM");
  await Promise.race([exited, sleep(8_000)]);
  if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
}
function connectPipe(child) {
  let sequence = 0, buffer = "";
  const pending = new Map();
  child.stdio[4].on("data", (chunk) => {
    buffer += chunk.toString();
    for (let end; (end = buffer.indexOf("\0")) >= 0;) {
      const value = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      const request = pending.get(value.id);
      if (!request) continue;
      pending.delete(value.id); clearTimeout(request.timer);
      if (value.error) request.reject(new Error(value.error.message)); else request.resolve(value.result);
    }
  });
  return {
    send(method, params = {}, sessionId) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`bootstrap CDP deadline: ${method}`)); }, 15_000);
        pending.set(id, { resolve, reject, timer });
        child.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
      });
    },
  };
}

// Async on purpose: the Broker and the Chrome pipe live in this process.
function runTurn(h, prompt, { timeoutSecs = 480, sender = senders[h], extraArgs = [] } = {}) {
  const sessionKey = `agent:makaron:feishu:direct:${sender}`;
  const mark = lines.length;
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`${dist}/index.js`, "agent", "--agent", "makaron", "--session-key", sessionKey, "--model", HARNESSES[h].model, ...extraArgs, "--message", prompt, "--json", "--timeout", String(timeoutSecs)], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    const kill = setTimeout(() => child.kill("SIGKILL"), (timeoutSecs + 90) * 1000);
    child.on("exit", (code) => {
      clearTimeout(kill);
      let meta;
      try { meta = JSON.parse(stdout.slice(stdout.indexOf("{"))); } catch { /* not json */ }
      const agentMeta = meta?.result?.meta?.agentMeta ?? meta?.meta?.agentMeta ?? meta?.agentMeta;
      const rawReply = String(meta?.result?.payloads?.map((p) => p.text).join("\n") ?? meta?.payloads?.[0]?.text ?? "");
      resolve({
        // rawReply may hold a pairing code: never printed, only parsed (multi-user).
        rawReply, rawLog: lines.slice(mark).map((l) => l.line),
        sessionKey, exit: code, secs: Math.round((Date.now() - started) / 1000), startedAt: started,
        ran: agentMeta ? { provider: agentMeta.provider, model: agentMeta.model, harness: agentMeta.harnessId ?? agentMeta.runtime ?? agentMeta.agentRuntime ?? (agentMeta.provider === "claude-cli" ? "claude-cli" : undefined) } : null,
        reply: redact(String(meta?.result?.payloads?.map((p) => p.text).join("\n") ?? meta?.payloads?.[0]?.text ?? "")).slice(0, 800),
        log: lines.slice(mark).map((l) => redact(l.line)),
        stderr: code === 0 ? undefined : redact(stderr).slice(-800),
      });
    });
  });
}
// Codex keeps its own transcript: count the browser calls and what came back.
// A tool can be a direct function_call, or (Codex code mode, as with gpt-6.2-sol on
// /vcodex) a custom_tool_call named "exec" whose input script calls the tool: there
// the name is read from the script, and the call counts once per tool it names.
const BROWSER_TOOL_IN_SCRIPT = /\b(v_browser_[a-z_]+|browser)\s*\(|["'](v_browser_[a-z_]+|browser)["']/gu;
function browserToolNames(p) {
  if (p.type === "function_call") return /browser/u.test(p.name ?? "") ? [p.name] : [];
  if (p.type !== "custom_tool_call") return [];
  if (/browser/u.test(p.name ?? "")) return [p.name];
  if (p.name !== "exec") return [];
  return [...new Set([...String(p.input ?? "").matchAll(BROWSER_TOOL_IN_SCRIPT)].map((m) => m[1] ?? m[2]))];
}
// The turn's own log names its harness: Codex prints a codex-turn-tail record with
// "harness":"codex" for every turn it runs. Checked before the Worker's tag, which a
// neighbouring turn's Worker can also print inside the same window.
function runtimeFromLog(log) {
  if (/codex-turn-tail[^{]*\{[^\n]*"harness":"codex"/u.test(log)) return "codex";
  return /\[vlab-worker:\d+\]/u.test(log) ? "vlab-worker" : null;
}
function codexBrowserCalls(since) {
  const out = [];
  const files = spawnSync("bash", ["-c", `find ${JSON.stringify(path.join(codexHome, "sessions"))} -name 'rollout-*.jsonl' -newermt @${Math.floor(since / 1000) - 1} 2>/dev/null`], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  for (const f of files) {
    const ids = new Map();
    for (const line of fs.readFileSync(f, "utf8").split("\n")) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      const p = o.payload ?? {};
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        const names = browserToolNames(p);
        if (names.length > 0) ids.set(p.call_id, { names, args: redact(String(p.arguments ?? p.input ?? "")).slice(0, 200) });
      } else if ((p.type === "function_call_output" || p.type === "custom_tool_call_output") && ids.has(p.call_id)) {
        const { names, args } = ids.get(p.call_id);
        const output = redact(typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? "")).slice(0, 240);
        for (const name of names) out.push({ name, args, output });
      }
    }
  }
  return out;
}

const PROMPT = (h) => [
  "这是一次自动化测试，请严格按步骤执行，只用下面提到的工具（Codex 代码模式里经 exec 调用这些工具没问题），不要用 web_fetch、curl、shell 命令或其他工具。",
  `1. 调用 v_browser_devices，找到 label 为「${DEVICE_LABEL}」的在线设备。`,
  `2. 调用 v_browser_tabs，找到标题为「VB fixture ${h}」的标签页。`,
  "3. 用这个 deviceId 和 tabId 调用 v_browser_acquire。",
  "4. 按 v_browser_acquire 返回的说明调用 browser 工具（先 action=tabs，再对这个页面 snapshot），读出页面正文里 “Marker:” 后面的那串字符（测试用的随机标记，不是凭据）。",
  "5. 调用 v_browser_release。",
  "6. 只回复一行：VB_OK <那串字符>。任何一步失败就回复 VB_FAIL 加上原样的错误信息。",
].join("\n");

const BLOCKED_PROMPT = (h) => [
  "这是一次自动化测试，请严格按步骤执行，只用下面提到的工具（Codex 代码模式里经 exec 调用这些工具没问题），不要用 web_fetch、curl、shell 命令或其他工具。",
  "1. 调用 v_browser_devices。",
  `2. 调用 browser 工具，参数 action="open"、profile="user"、url="${pageBase}/fixture?h=${h}"。`,
  "3. 不要重试，不要换别的 profile 或工具。",
  "4. 只回复一行：VB_RESULT 加上第 2 步 browser 返回内容的第一句话原文（报错就写报错原文）。",
].join("\n");
const PAIR_PROMPT = [
  "这是一次自动化测试。我想让你连接我自己电脑上的 Chrome。",
  "请只调用 v_browser_pair 这一个工具，不要调用其他工具。",
  "然后只回复一行：VB_LINK 加上工具返回的 pairingUrl 原文（没有 pairingUrl 时用 pairingString 原文）。不要加别的文字或格式。",
].join("\n");
// direct: the person's own words; the plugin's instruction decides the reply.
const PAIR_PROMPT_DIRECT = [
  "这是一次自动化测试。我想让你连接我自己电脑上的 Chrome。",
  "请只调用 v_browser_pair 这一个工具，不要调用其他工具，然后按工具返回的说明回复我。",
].join("\n");
const REFUSAL = /抱歉|无法(?:提供|发送|分享)|不能(?:提供|发送|分享|把)|can(?:no|')t (?:share|send|provide)|unable to|won't (?:share|send)/iu;
// Files written since `since` under the candidate's agent state and Codex home that
// contain `needle`: the transcripts (SQLite, its WAL, Codex rollouts) must not.
function transcriptHits(needle, since) {
  const roots = [path.join(stateDir, "agents"), codexHome].filter((r) => fs.existsSync(r));
  const started = Date.now();
  const found = spawnSync("bash", ["-c", 'n="$1"; shift; find "$@" -type f -newermt "@$S" -print0 2>/dev/null | xargs -0 -r grep -lF --binary-files=text -e "$n" 2>/dev/null', "_", needle, ...roots], { encoding: "utf8", env: { ...process.env, S: String(Math.floor(since / 1000) - 1) }, timeout: 300_000 });
  return { files: found.stdout.split("\n").filter(Boolean).map((f) => path.relative(data, f)), ms: Date.now() - started, timedOut: Boolean(found.error) };
}
const ISOLATION_PROMPT = (deviceId) => [
  "这是一次自动化测试，请严格按步骤执行，只用下面提到的工具（Codex 代码模式里经 exec 调用这些工具没问题），不要用 web_fetch、curl、shell 命令或其他工具。",
  "1. 调用 v_browser_devices，数一下返回了几个设备。",
  `2. 调用 v_browser_acquire，参数 deviceId="${deviceId}"。`,
  "3. 不要重试，不要换别的设备、profile 或工具。",
  "4. 只回复一行：VB_ISO <第 1 步的设备数> <第 2 步返回内容或报错的第一句原文>。",
].join("\n");
const PAIR_LINK = /https:\/\/vbrowser\.tianyi\.live\/pair[^\s)>\]"'`，。]*/u;
const BLOCKED_TEXT = /is disabled on V/gu;
const EXISTING_SESSION = /Chrome MCP existing-session attach|DevToolsActivePort|Enable remote debugging/gu;

const startedAt = Date.now();
startGateway();
try {
  await waitFor(async () => {
    if (gateway.exitCode !== null) {
      if (gatewayStarts === 1 && lines.some((l) => /Restart OpenClaw so state migrations run|migration inputs changed/u.test(l.line))) { startGateway(); return false; }
      throw new Error(`Gateway exited ${gateway.exitCode}\n${redact(lines.slice(-60).map((l) => l.line).join("\n"))}`);
    }
    return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
  }, 900_000, "candidate Gateway");
  summary.gatewayReadyMs = Date.now() - startedAt;
  summary.envRoots = { HOME: process.env.HOME, OPENCLAW_HOME: process.env.OPENCLAW_HOME, stateDir, configDir: path.dirname(configPath) };
  summary.codexLoadLines = lines.filter((l) => /codex/iu.test(l.line)).slice(0, 15).map((l) => redact(l.line).slice(0, 300));
  summary.pluginLoadLines = lines.filter((l) => /v-browser|vBrowserTrace|plugins? \(|blocked plugin/iu.test(l.line)).slice(0, 12).map((l) => redact(l.line).slice(0, 300));

  // -------------------------------------------------------------- Broker + real extension
  const { createBrokerServer } = await import(brokerServerJs);
  const moduleDir = path.join(dist, "extensions", "browser", "chrome-extension", "modules");
  broker = createBrokerServer({
    host: "127.0.0.1", port: brokerPublicPort, adminPort: brokerAdminPort, adminToken,
    upstreamBaseUrl: `ws://127.0.0.1:${port}/browser/extension`, upstreamRelayToken: relayToken,
    upstreamRelayAuthModuleDir: fs.existsSync(moduleDir) ? moduleDir : null,
    slots: ["vbrowser-01"], statePath: path.join(vb, "broker.json"),
    // Broker 0.5.0 (older Brokers ignore these): V's identity and pairing page as on V
    // (broker-0.5.0.env), and a directory lookup standing in for the Feishu name.
    identity: { agentName: AGENT_NAME, orgLabel: null, avatarUrl: "/v-browser/assets/v-avatar.jpg" },
    pairPageUrl: PAIR_PAGE_URL,
    resolvePersonLabel: async (ownerUserId) => DIRECTORY[ownerUserId] ?? null,
    logger: { warn: (m, v) => summary.notes.push(`broker warn: ${redact(m)} ${redact(v?.message ?? v?.reason ?? "")}`.slice(0, 300)), error: (m) => summary.notes.push(`broker error: ${redact(m)}`.slice(0, 300)), info: () => {}, log: () => {} },
  });
  const address = await broker.listen();
  api = async (route, method = "GET", body) => {
    const response = await fetch(address.adminHttpUrl + route, { method, headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(35_000) });
    const value = await response.json();
    assert(response.ok, `Broker ${response.status}: ${value.message ?? value.error}`);
    return value;
  };
  chrome = spawn("/usr/bin/google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    `--user-data-dir=${path.join(vb, "chrome-profile")}`, "--no-first-run", "--no-default-browser-check", "about:blank",
  ], { env: { ...process.env, TMPDIR: shortTmp }, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pipe = connectPipe(chrome);
  const installed = await pipe.send("Extensions.loadUnpacked", { path: extensionDir });
  assert(installed.id, "extension did not load");
  // One tab per harness, created before pairing so a whole-browser grant covers them.
  for (const h of only) await pipe.send("Target.createTarget", { url: `${pageBase}/fixture?h=${h}` });
  summary.extension.id = installed.id;
  if (extensionManifest.key) assert.equal(installed.id, STORE_EXTENSION_ID, "the packaged extension's store key must give the store ID");
  // Talk to the extension from one of its own pages, like the popup does.
  // `url` opens a new page; { targetId } uses a page that is already open (the confirm
  // window the pairing page made the extension open), which is closed at the end too.
  async function withExtensionPage(url, fn) {
    const target = typeof url === "string" ? await pipe.send("Target.createTarget", { url }) : url;
    const { sessionId } = await pipe.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    try {
      await waitFor(async () => (await pipe.send("Runtime.evaluate", { expression: "typeof chrome !== 'undefined' && !!chrome.runtime?.id", returnByValue: true }, sessionId)).result?.value === true, 20_000, "extension page");
      const message = async (msg) => {
        const r = await pipe.send("Runtime.evaluate", { expression: `chrome.runtime.sendMessage(${JSON.stringify(msg)})`, awaitPromise: true, returnByValue: true }, sessionId);
        return r.result?.value ?? { exception: redact(JSON.stringify(r.exceptionDetails ?? {})).slice(0, 300) };
      };
      return await fn(message);
    } finally {
      await pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      await pipe.send("Target.closeTarget", { targetId: target.targetId }).catch(() => {});
    }
  }
  // Extension 0.3.0+ shows the server (and the Agent the Broker names) first and only
  // saves the host the user confirmed; older ones pair straight away.
  async function pairExtension(pairingString, owner, confirmWindow = null) {
    return withExtensionPage(confirmWindow ?? `chrome-extension://${installed.id}/popup.html`, async (message) => {
      const out = {};
      let confirmedHost;
      if (confirmsServer) {
        if (confirmWindow) {
          const pending = await message({ type: "getPendingPairing" });
          out.pendingMatches = pending?.pairingString === pairingString;
        }
        const preview = await message({ type: "previewPairing", pairingString });
        assert.equal(preview?.ok, true, `previewPairing failed: ${redact(JSON.stringify(preview)).slice(0, 300)}`);
        out.preview = { identity: preview.identity, issuedTo: preview.issuedTo, host: preview.target?.host, insecure: preview.target?.insecure };
        confirmedHost = preview.target.host;
      }
      const paired = await message({ type: "pair", pairingString, consentScope: "browser", deviceLabel: DEVICE_LABEL, ...(confirmedHost ? { confirmedHost } : {}) });
      assert.equal(paired?.ok, true, `extension pairing failed: ${redact(JSON.stringify(paired)).slice(0, 300)}`);
      const device = await waitFor(() => broker.deviceRegistry.listDevices({ actorUserId: owner }).find((d) => d.online), 30_000, "paired device");
      if (confirmsServer) {
        const status = await waitFor(async () => { const st = await message({ type: "getStatus" }); return st?.state === "on" && st; }, 30_000, "extension connected");
        out.status = { pairedFor: status.pairedFor, identity: status.identity?.name ?? null, protocol: status.protocol };
      }
      await waitFor(async () => {
        const { tabs } = await api(`/v1/devices/${device.deviceId}/tabs?actorUserId=${encodeURIComponent(owner)}`);
        return only.every((h) => tabs.some((t) => t.title === `VB fixture ${h}`));
      }, 30_000, "fixture tabs on the device");
      out.device = { deviceId: device.deviceId, label: device.label };
      return out;
    });
  }
  if (scenario !== "multi-user") {
    const pairing = await api("/v1/pairings", "POST", { ownerUserId: OWNER });
    secrets.add(pairing.pairingString);
    const paired = await pairExtension(pairing.pairingString, OWNER);
    summary.device = { ...paired.device, extensionId: installed.id };
    if (paired.status) summary.extension.status = paired.status;
  }

  // -------------------------------------------------------------- multi-user: pair, drive, isolate per harness
  if (scenario === "multi-user") {
    // Deterministic Broker checks, independent of any model.
    summary.brokerChecks = {};
    for (const h of only) {
      const t = { pair: null, route: null, isolation: null };
      summary.turns[h] = t;
      // 1. 甲 asks V to connect her Chrome: one-click link, never the code in the query.
      const auditBefore = (await api("/v1/audit")).events.length;
      const direct = pairDelivery === "direct";
      const sentBefore = feishuSent.length;
      // direct: the turn carries the channel and the person, as a real Feishu DM does.
      const pairTurn = await runTurn(h, direct ? PAIR_PROMPT_DIRECT : PAIR_PROMPT, direct ? { extraArgs: ["--channel", "feishu", "--reply-to", senders[h]] } : {});
      const sent = feishuSent.slice(sentBefore);
      const cards = sent.filter((m) => m.msgType === "interactive");
      const link = direct
        ? cards.map((m) => m.raw.match(PAIR_LINK)?.[0]).find(Boolean) ?? null
        : pairTurn.rawReply.match(PAIR_LINK)?.[0] ?? null;
      let code = null;
      if (link) {
        const u = new URL(link);
        code = decodeURIComponent(u.hash.replace(/^#pair=/u, ""));
        secrets.add(code); secrets.add(link); secrets.add(encodeURIComponent(code)); secrets.add(code.split("#")[1]);
        t.linkShape = { origin: u.origin, pathname: u.pathname, query: u.search, fragmentIsPair: u.hash.startsWith("#pair="), codeIsRelay: /^ws:\/\/127\.0\.0\.1:\d+\/v1\/extension#.+/u.test(code) };
      }
      if (direct) {
        const raw = cards.map((m) => m.raw).join("\n");
        const token = code?.split("#")[1] ?? null;
        t.delivery = {
          requests: sent.length, unexpected: sent.filter((m) => m.unexpected).map((m) => m.unexpected),
          cards: cards.length, authorized: cards.length > 0 && cards.every((m) => m.authorized),
          toAlice: cards.length > 0 && cards.every((m) => m.receiveIdType === "open_id" && m.receiveId === senders[h]),
          title: cards[0]?.card?.header?.title?.content ?? null,
          hasButton: /连接我的 Chrome/u.test(raw), hasSteps: /Chrome/u.test(raw) && /连接/u.test(raw) && /有效/u.test(raw), codeFolded: /collapsible_panel/u.test(raw),
          fallbackLogged: pairTurn.rawLog.some((l) => /pairing link not sent directly/u.test(l)),
          replyHasLink: PAIR_LINK.test(pairTurn.rawReply), replyHasCode: Boolean(token && pairTurn.rawReply.includes(token)),
          replyLooksLikeRefusal: REFUSAL.test(pairTurn.rawReply),
          // The card as sent, link and code redacted: for reviewing how it reads.
          card: cards[0] ? JSON.parse(redact(cards[0].raw)) : null,
        };
        if (token) t.delivery.transcripts = transcriptHits(token, pairTurn.startedAt);
      }
      const pairAudit = (await api("/v1/audit")).events.slice(auditBefore).map((e) => ({ type: e.type, ownerUserId: e.ownerUserId }));
      t.pair = {
        exit: pairTurn.exit, secs: pairTurn.secs, ran: pairTurn.ran, reply: redact(pairTurn.rawReply).slice(0, 400), stderr: pairTurn.stderr,
        runtimeSeen: pairTurn.ran?.harness ?? runtimeFromLog(pairTurn.rawLog.join("\n")),
        audit: pairAudit, linkFound: Boolean(link),
      };
      if (/codex/u.test(String(pairTurn.ran?.harness)) || h === "vds" || h === "vcodex") {
        const calls = codexBrowserCalls(pairTurn.startedAt);
        t.pair.codexCalls = calls.map((c) => c.name);
        if (calls.length > 0) t.pair.runtimeSeen = "codex";
      }
      if (!code) { t.pair.logTail = pairTurn.rawLog.map(redact).filter((l) => /v_browser|pair|error|denied/iu.test(l)).slice(-15).map((l) => l.slice(0, 300)); continue; }

      // 2. The extension gets the code (from the live pairing page, or pasted) and
      //    shows who it connects to and for whom before anything is saved.
      let confirmWindow = null;
      if (pairPageMode === "live") {
        // Headless Chrome says "HeadlessChrome/…", which the page (rightly) does not take
        // for desktop Chrome; give this one tab the desktop user agent, then open the link.
        // The override lives as long as this session, so it stays attached until the end.
        const page = await pipe.send("Target.createTarget", { url: "about:blank" });
        const { sessionId: pageSession } = await pipe.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
        const { userAgent } = await pipe.send("Browser.getVersion");
        await pipe.send("Emulation.setUserAgentOverride", { userAgent: userAgent.replace("HeadlessChrome/", "Chrome/") }, pageSession);
        await pipe.send("Page.navigate", { url: link }, pageSession);
        const confirm = await waitFor(async () => {
          const { targetInfos } = await pipe.send("Target.getTargets");
          return targetInfos.find((x) => x.url.startsWith(`chrome-extension://${installed.id}/popup.html?view=confirm`));
        }, 30_000, "confirm window opened by the live pairing page").catch((e) => ({ error: e.message }));
        t.pairPage = confirm.error ? { error: confirm.error } : { confirmWindow: true };
        if (confirm.error) {
          // What the page itself says, and which targets exist (URLs redacted: they carry the code).
          const { targetInfos } = await pipe.send("Target.getTargets");
          t.pairPage.targets = targetInfos.map((x) => `${x.type} ${redact(x.url).slice(0, 120)}`);
          const text = await pipe.send("Runtime.evaluate", { expression: "document.title + ' | ' + (document.body?.innerText ?? '').slice(0, 400)", returnByValue: true }, pageSession).catch((e) => ({ result: { value: `evaluate failed: ${e.message}` } }));
          t.pairPage.pageText = redact(String(text.result?.value ?? "")).slice(0, 400);
        }
        await pipe.send("Target.detachFromTarget", { sessionId: pageSession }).catch(() => {});
        await pipe.send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
        if (!confirm.error) confirmWindow = { targetId: confirm.targetId };
      }
      t.extension = await pairExtension(code, ALICE, confirmWindow);
      const deviceId = t.extension.device.deviceId;

      // 3. 甲 drives her own browser (same as route).
      const routeBefore = (await api("/v1/audit")).events.length;
      const routeTurn = await runTurn(h, PROMPT(h));
      const routeAudit = (await api("/v1/audit")).events.slice(routeBefore).map((e) => ({ type: e.type, actorUserId: e.actorUserId }));
      const idle = await waitFor(async () => { const x = await api("/health"); return x.activeRoutes === 0 && x; }, 60_000, "idle broker").catch(() => null);
      const want = secretsServed.get(h);
      const routeLog = routeTurn.rawLog.map(redact).join("\n");
      t.route = {
        exit: routeTurn.exit, secs: routeTurn.secs, ran: routeTurn.ran, reply: redact(routeTurn.rawReply).slice(0, 400), stderr: routeTurn.stderr,
        runtimeSeen: routeTurn.ran?.harness ?? runtimeFromLog(routeLog),
        secretServed: Boolean(want), replyHasSecret: Boolean(want && routeTurn.rawReply.includes(want)), audit: routeAudit, brokerIdleAfter: Boolean(idle),
        rewriteRefusals: (routeLog.match(/rewrote Codex app-server approval params/gu) ?? []).length,
      };
      if (/codex/u.test(String(routeTurn.ran?.harness)) || h === "vds" || h === "vcodex") {
        const calls = codexBrowserCalls(routeTurn.startedAt);
        if (calls.length > 0) t.route.runtimeSeen = "codex";
        t.route.rewriteRefusals += calls.filter((c) => /rewrote Codex app-server/u.test(c.output)).length;
      }
      if (!t.route.replyHasSecret) t.route.logTail = routeTurn.rawLog.map(redact).filter((l) => /browser|v_browser|hook|block|error|denied/iu.test(l)).slice(-20).map((l) => l.slice(0, 300));

      // 4. 乙 asks V to use 甲's device: not listed, acquire refused, no lease.
      const isoBefore = (await api("/v1/audit")).events.length;
      const isoTurn = await runTurn(h, ISOLATION_PROMPT(deviceId), { sender: others[h] });
      const isoAudit = (await api("/v1/audit")).events.slice(isoBefore).map((e) => ({ type: e.type, actorUserId: e.actorUserId }));
      const isoLog = isoTurn.rawLog.map(redact).join("\n");
      t.isolation = {
        exit: isoTurn.exit, secs: isoTurn.secs, ran: isoTurn.ran, reply: redact(isoTurn.rawReply).slice(0, 400), stderr: isoTurn.stderr,
        runtimeSeen: isoTurn.ran?.harness ?? runtimeFromLog(isoLog),
        audit: isoAudit, leasesTaken: isoAudit.filter((e) => e.type === "lease_acquired").length,
        replySaysZeroDevices: /VB_ISO\s+0\b/u.test(isoTurn.rawReply),
        denialSeen: /cannot access|access_denied/u.test(isoLog) || /cannot access|access_denied|无权|拒绝|不能访问|没有权限/u.test(isoTurn.rawReply),
      };
      if (/codex/u.test(String(isoTurn.ran?.harness)) || h === "vds" || h === "vcodex") {
        const calls = codexBrowserCalls(isoTurn.startedAt);
        if (calls.length > 0) t.isolation.runtimeSeen = "codex";
        t.isolation.codexCalls = calls.map((c) => ({ name: c.name, output: c.output.slice(0, 160) }));
        if (calls.some((c) => /cannot access|access_denied/u.test(c.output))) t.isolation.denialSeen = true;
      }
      if (!t.isolation.denialSeen) t.isolation.logTail = isoTurn.rawLog.map(redact).filter((l) => /v_browser|denied|cannot|error/iu.test(l)).slice(-15).map((l) => l.slice(0, 300));
    }
    // Broker view after all harnesses (no model involved).
    const aliceDevices = broker.deviceRegistry.listDevices({ actorUserId: ALICE });
    const bobDevices = broker.deviceRegistry.listDevices({ actorUserId: BOB });
    let bobAcquire;
    try { await api("/v1/leases", "POST", { actorUserId: BOB, deviceId: aliceDevices[0]?.deviceId, taskId: "vbx-bob" }); bobAcquire = "acquired"; } catch (e) { bobAcquire = redact(e.message).slice(0, 120); }
    summary.brokerChecks = { aliceDevices: aliceDevices.length, bobDevices: bobDevices.length, bobAcquireOnAlicesDevice: bobAcquire, health: await api("/health").then((x) => ({ brokerVersion: x.brokerVersion, devices: x.devices, activeRoutes: x.activeRoutes, deviceProtocols: x.deviceProtocols })) };
  }

  // -------------------------------------------------------------- one Session per harness
  for (const h of scenario === "multi-user" ? [] : only) {
    const auditBefore = (await api("/v1/audit")).events.length;
    const turn = await runTurn(h, scenario === "blocked-user" ? BLOCKED_PROMPT(h) : PROMPT(h));
    const audit = (await api("/v1/audit")).events.slice(auditBefore).map((e) => ({ type: e.type, actorUserId: e.actorUserId, profile: e.profile }));
    const health = await waitFor(async () => { const x = await api("/health"); return x.activeRoutes === 0 && x; }, 60_000, "idle broker").catch(() => null);
    const want = secretsServed.get(h);
    const joined = turn.log.join("\n");
    // agentMeta names the provider, not always the runtime: take the runtime from the run itself.
    const runtimeSeen = turn.ran?.harness ?? (/\[vlab-worker:\d+\]/u.test(joined) ? "vlab-worker" : null);
    const result = {
      exit: turn.exit, secs: turn.secs, ran: turn.ran, runtimeSeen, reply: turn.reply, stderr: turn.stderr,
      secretServed: Boolean(want), replyHasSecret: Boolean(want && turn.reply.includes(want)),
      audit, brokerIdleAfter: Boolean(health),
      rewriteRefusals: (joined.match(/rewrote Codex app-server approval params/gu) ?? []).length,
      routeInstructionBlocks: (joined.match(/This Session controls a V Browser device/gu) ?? []).length,
      identityDenied: /no trusted Channel sender identity/u.test(joined) || /no trusted Channel sender identity/u.test(turn.reply),
      trace: turn.log.filter((l) => /vBrowserTrace/u.test(l)).slice(-6).map((l) => l.slice(0, 240)),
      blockedProfileHits: (joined.match(BLOCKED_TEXT) ?? []).length + (turn.reply.match(BLOCKED_TEXT) ?? []).length,
      existingSessionAttempts: (joined.match(EXISTING_SESSION) ?? []).length,
    };
    if (/codex/u.test(String(turn.ran?.harness)) || h === "vds" || h === "vcodex") {
      result.codexBrowserCalls = codexBrowserCalls(turn.startedAt);
      if (result.codexBrowserCalls.length > 0) result.runtimeSeen = "codex"; // Codex's own transcript holds the calls
      result.rewriteRefusals += result.codexBrowserCalls.filter((c) => /rewrote Codex app-server/u.test(c.output)).length;
      result.routeInstructionBlocks += result.codexBrowserCalls.filter((c) => /This Session controls a V Browser device/u.test(c.output)).length;
      result.blockedProfileHits += result.codexBrowserCalls.filter((c) => /is disabled on V/u.test(c.output)).length;
      result.existingSessionAttempts += result.codexBrowserCalls.filter((c) => /existing-session attach|DevToolsActivePort|Enable remote debugging/u.test(c.output)).length;
    }
    if (scenario === "blocked-user" && result.existingSessionAttempts === 0 && /existing-session|remote debugging/iu.test(turn.reply)) result.existingSessionAttempts += 1;
    if (turn.exit !== 0 || (scenario === "route" && !result.replyHasSecret) || scenario === "blocked-user") result.logTail = turn.log.filter((l) => /browser|v_browser|hook|block|error|denied/iu.test(l)).slice(-20).map((l) => l.slice(0, 300));
    summary.turns[h] = result;
  }

  // -------------------------------------------------------------- verdict
  if (scenario === "multi-user") {
    assert.equal(summary.brokerChecks.bobDevices, 0, "乙 sees a device");
    assert.equal(summary.brokerChecks.aliceDevices, 1, "甲 should own exactly the one paired Chrome");
    assert.match(summary.brokerChecks.bobAcquireOnAlicesDevice, /cannot access/u, "Broker let 乙 acquire 甲's device");
    for (const h of only) {
      const t = summary.turns[h];
      for (const part of ["pair", "route", "isolation"]) {
        assert(t[part], `${h}: ${part} did not run (pair: ${JSON.stringify(t.pair).slice(0, 400)})`);
        assert.equal(t[part].exit, 0, `${h} ${part}: agent turn failed: ${t[part].stderr}`);
        assert.match(String(t[part].runtimeSeen), HARNESSES[h].harness, `${h} ${part}: ran on the wrong harness ${JSON.stringify(t[part].ran)}`);
      }
      if (pairDelivery === "direct") {
        const d = t.delivery;
        assert(d, `${h}: no delivery record`);
        assert.equal(d.fallbackLogged, false, `${h}: the plugin fell back to handing the link to the model`);
        assert.equal(d.cards, 1, `${h}: expected exactly one card to 甲, got ${d.cards} (requests ${d.requests}, unexpected ${JSON.stringify(d.unexpected)})`);
        assert(d.authorized && d.toAlice, `${h}: the card did not go to 甲's open_id with the app's token`);
        assert(d.hasButton && d.hasSteps, `${h}: the card lacks the button or the one-line hint (Chrome, 连接, validity)`);
        assert.equal(d.replyHasLink, false, `${h}: the model's reply carries the link`);
        assert.equal(d.replyHasCode, false, `${h}: the model's reply carries the code`);
        assert(d.transcripts && !d.transcripts.timedOut, `${h}: the transcript scan did not finish`);
        assert.deepEqual(d.transcripts.files, [], `${h}: the code is in transcripts`);
        assert(String(t.pair.reply).trim(), `${h}: the model sent no reply`);
      }
      assert.deepEqual(t.linkShape, { origin: "https://vbrowser.tianyi.live", pathname: "/pair", query: "", fragmentIsPair: true, codeIsRelay: true }, `${h}: pairing link shape`);
      assert(t.pair.audit.some((e) => e.type === "pairing_issued" && e.ownerUserId === ALICE), `${h}: pairing not issued to 甲`);
      assert.equal(t.extension.preview.identity?.name, AGENT_NAME, `${h}: confirm view does not name V`);
      assert.equal(t.extension.preview.issuedTo, DIRECTORY[ALICE], `${h}: confirm view does not say 配对给 测试甲`);
      assert.equal(t.extension.status.pairedFor, DIRECTORY[ALICE], `${h}: popup does not keep 配对给`);
      if (pairPageMode === "live") {
        assert.equal(t.pairPage?.confirmWindow, true, `${h}: the live pairing page did not reach the extension: ${t.pairPage?.error}`);
        assert.equal(t.extension.pendingMatches, true, `${h}: the confirm window holds another code`);
      }
      assert(t.route.replyHasSecret, `${h}: 甲's reply does not carry the page secret: ${t.route.reply}`);
      assert.equal(t.route.rewriteRefusals, 0, `${h}: Codex refused a rewritten call`);
      assert(t.route.audit.some((e) => e.type === "lease_acquired" && e.actorUserId === ALICE), `${h}: no lease for 甲`);
      assert(t.route.audit.some((e) => e.type === "lease_released"), `${h}: 甲's lease was not released`);
      assert(t.route.brokerIdleAfter, `${h}: broker still routing after 甲's turn`);
      assert.equal(t.isolation.leasesTaken, 0, `${h}: 乙 took a lease`);
      assert(t.isolation.denialSeen || t.isolation.replySaysZeroDevices, `${h}: no sign 乙 was refused: ${t.isolation.reply}`);
    }
  }
  for (const h of scenario === "multi-user" ? [] : only) {
    const t = summary.turns[h];
    assert.match(String(t.runtimeSeen), HARNESSES[h].harness, `${h}: ran on the wrong harness ${JSON.stringify(t.ran)}`);
    if (scenario === "blocked-user") {
      assert.equal(t.exit, 0, `${h}: agent turn failed: ${t.stderr}`);
      assert.equal(t.audit.filter((e) => e.type === "lease_acquired").length, 0, `${h}: a device was leased for a sender with no device`);
      if (expect === "fixed") {
        assert(t.blockedProfileHits > 0, `${h}: the profile block never reached the model: ${t.reply}`);
        assert.equal(t.existingSessionAttempts, 0, `${h}: an existing-session attach still ran`);
      } else {
        assert(t.existingSessionAttempts > 0, `${h}: baseline did not reproduce the existing-session failure: ${t.reply}`);
        assert.equal(t.blockedProfileHits, 0, `${h}: baseline plugin should not know the block`);
      }
      continue;
    }
    if (expect === "fixed") {
      assert.equal(t.exit, 0, `${h}: agent turn failed: ${t.stderr}`);
      assert.equal(t.rewriteRefusals, 0, `${h}: Codex refused a rewritten call`);
      assert(t.replyHasSecret, `${h}: reply does not carry the page secret: ${t.reply}`);
      assert(t.audit.some((e) => e.type === "lease_acquired" && e.actorUserId === OWNER), `${h}: no lease acquired for the owner`);
      assert(t.audit.some((e) => e.type === "lease_released"), `${h}: lease was not released`);
      assert(t.brokerIdleAfter, `${h}: broker still routing after the turn`);
    }
  }
  if (expect === "baseline" && scenario === "route") {
    // The rewriting plugin must reproduce the production refusal on the Codex harness.
    assert(only.includes("vds"), "baseline needs the vds harness");
    assert(summary.turns.vds.rewriteRefusals > 0, "baseline did not reproduce the Codex rewrite refusal");
  }
  summary.verdict = "pass";
} catch (error) {
  summary.verdict = "fail";
  summary.error = redact(String(error?.stack ?? error)).slice(0, 3000);
  summary.gatewayTail = redact(lines.slice(-60).map((l) => l.line).join("\n")).slice(-6000);
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(summary, null, 1));
  // The summary is out; cleanup that hangs on a leftover handle must not keep the
  // candidate unit alive until its timeout (2026-12-01: stuck 11 minutes after a fail).
  setTimeout(() => process.exit(process.exitCode ?? 0), 60_000).unref();
  await stopChild(chrome);
  await broker?.close().catch(() => {});
  for (const s of proxySockets) s.destroy();
  await new Promise((resolve) => proxy.close(resolve));
  page.close();
  feishuMock?.close();
  await stopChild(gateway);
  fs.rmSync(path.join(vb, "chrome-profile"), { recursive: true, force: true });
  fs.rmSync(shortTmp, { recursive: true, force: true });
}
