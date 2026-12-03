// V Browser for an installed V (V_BROWSER=1): the owner's own Chrome, through the V Browser
// extension, as production V runs it (distro/runtime/vbrowser, docs in distro/README.md).
//
//   extension (owner's Chrome) --wss <origin>/v-browser--> Broker 127.0.0.1:23890 (admin 23891)
//     --ws--> Browser Gateway 127.0.0.1:23793 (its own OpenClaw: extension relays 23901-23916)
//     <-- CDP facade (nginx) v-browser-cdp.localhost:24901-24916 <-- V's browser profiles vbrowser-01..16
//
// The facade exists for the same reason as on V: OpenClaw takes the remote (Playwright) path only
// for a CDP URL whose host is not loopback. V uses its tailnet address; a customer machine has no
// tailnet, so the facade is reached by a name under .localhost (resolves to loopback, but is not
// the literal "localhost" OpenClaw treats as local).
//
// Pure helpers plus the file work of installing and configuring it; systemd is in vctl.mjs.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';
import { installPackageRoot, applyOverlay, verifyCapture, npmCi, copyTree, readJson, sha256File } from './release.mjs';

export const VB = Object.freeze({
  user: 'vbrowser',
  home: '/var/lib/v-browser',
  gatewayPort: 23793,
  brokerPort: 23890,
  adminPort: 23891,
  relayPortBase: 23900,
  facadePortBase: 24900,
  slots: 16,
  cdpHost: 'v-browser-cdp.localhost',
  pathPrefix: '/v-browser',
  pairPageUrl: 'https://vbrowser.tianyi.live/pair',
  units: ['v-browser-gateway.service', 'v-browser-broker.service', 'v-browser-cdp-proxy.service'],
  gatewayDropIn: 'v-browser.conf',
});

export const vbrowserEnabled = (env) => env?.V_BROWSER === '1';
/**
 * V_BROWSER_SLOTS (install.env, default 16 as on V): how many Chrome devices the whole deployment can
 * have connected (each device holds one profile, relay port and facade port). At most 48, so the
 * relay ports 23901-23948 stay clear of the desktop's 23950/23951.
 */
export const MAX_SLOTS = 48;
export function slotCount(env) {
  const raw = env?.V_BROWSER_SLOTS;
  if (raw === undefined || raw === '') return VB.slots;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_SLOTS) throw new Error(`V_BROWSER_SLOTS must be a whole number from 1 to ${MAX_SLOTS}`);
  return n;
}
export const slotNames = (n = VB.slots) => Array.from({ length: n }, (_, i) => `vbrowser-${String(i + 1).padStart(2, '0')}`);

export const paths = (etc, home = VB.home) => ({
  etcDir: path.join(etc, 'vbrowser'),
  relayEnv: path.join(etc, 'vbrowser', 'relay.env'),
  gatewayEnv: path.join(etc, 'vbrowser', 'gateway.env'),
  adminToken: path.join(etc, 'vbrowser', 'broker-admin-token'),
  brokerEnv: path.join(etc, 'vbrowser', 'broker.env'),
  nginxConf: path.join(etc, 'vbrowser', 'cdp-proxy', 'nginx.conf'),
  brokerDir: path.join(home, 'broker'),
  brokerAdminToken: path.join(home, 'broker', 'admin-token'),
  brokerRelayToken: path.join(home, 'broker', 'upstream-relay-token'),
  gatewayHome: path.join(home, 'gateway'),
  gatewayState: path.join(home, 'gateway', 'state'),
  gatewayConfig: path.join(home, 'gateway', 'state', 'openclaw.json'),
  gatewayRelaySecret: path.join(home, 'gateway', 'state', 'credentials', 'browser-extension-relay.secret'),
});

/**
 * The Browser Gateway's own openclaw.json: V's /srv/vlab-browser/releases/native-browser91-20260905/state/openclaw.json,
 * bound to loopback (V binds its tailnet address for the Broker) and with the token by reference.
 */
export function gatewayConfig({ workspace, slots = VB.slots }) {
  const profiles = { chrome: { driver: 'extension' } };
  slotNames(slots).forEach((name, i) => { profiles[name] = { driver: 'extension', cdpPort: VB.relayPortBase + i + 1 }; });
  return {
    gateway: { port: VB.gatewayPort, mode: 'local', bind: 'loopback', auth: { mode: 'token', token: '${OPENCLAW_GATEWAY_TOKEN}' } },
    agents: { defaults: { workspace } },
    browser: { enabled: true, defaultProfile: 'chrome', profiles },
    plugins: { allow: ['browser'] },
    channels: {},
    cron: { enabled: false },
  };
}

/** V's CDP facade (/etc/nginx/conf.d/v-browser-cdp-proxy.conf on V), listening on loopback under the .localhost name. */
export function cdpProxyNginxConf(slots = VB.slots) {
  const servers = slotNames(slots).map((_, i) => {
    const relay = VB.relayPortBase + i + 1;
    const facade = VB.facadePortBase + i + 1;
    return `    server {
        listen 127.0.0.1:${facade};
        listen [::1]:${facade};
        location / {
            proxy_pass http://127.0.0.1:${relay};
            proxy_http_version 1.1;
            proxy_set_header Host 127.0.0.1:${relay};
            proxy_set_header Authorization $http_authorization;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection "upgrade";
            proxy_read_timeout 3600s;
            proxy_send_timeout 3600s;
            sub_filter_types application/json;
            sub_filter 'ws://127.0.0.1:${relay}/cdp' 'ws://${VB.cdpHost}:${facade}/cdp';
            sub_filter_once on;
        }
    }
`;
  }).join('\n');
  return `# v-distro (V_BROWSER=1): V Browser's CDP facade, as on V (v-browser-cdp-proxy.service).
# V's browser profiles vbrowser-01..${String(slots).padStart(2, '0')} reach the Browser Gateway's extension relays through it;
# Basic auth (the relay token) passes through. Generated by vctl configure.
pid /run/v-browser-cdp-proxy/nginx.pid;
error_log stderr warn;
user www-data;
worker_processes 1;

events {
    worker_connections 1024;
}

http {
    access_log off;
    server_tokens off;
    client_body_temp_path /run/v-browser-cdp-proxy/client_temp;
    proxy_temp_path /run/v-browser-cdp-proxy/proxy_temp;
    # All five, not only the two it uses: nginx -t creates every temp dir it has a path for, and the
    # unit's ProtectSystem=strict makes /var/lib/nginx read-only. A host whose packaged nginx never ran
    # has no /var/lib/nginx/fastcgi etc., so the defaults fail there (车脉, 2026-12-03).
    fastcgi_temp_path /run/v-browser-cdp-proxy/fastcgi_temp;
    uwsgi_temp_path /run/v-browser-cdp-proxy/uwsgi_temp;
    scgi_temp_path /run/v-browser-cdp-proxy/scgi_temp;

${servers}}
`;
}

const envQuote = (v) => `"${String(v).replace(/[\r\n]+/g, ' ').replace(/(["\\$`])/g, '\\$1')}"`;

/**
 * What the pairing confirmation shows ("Connect to <Agent> (<organisation>)?", v-browser #13): the
 * Agent's display name (V_AGENT_NAME), the customer's organisation (V_ORG_NAME, optional) and the
 * avatar the Broker serves itself; all from the install's own settings.
 */
export function brokerIdentity(env, links) {
  return {
    agentName: env?.V_AGENT_NAME || 'V',
    orgLabel: env?.V_ORG_NAME || '',
    // A path on the Broker's own origin: the Broker accepts it on any origin (an http one too) and the
    // extension resolves it against the server it pairs with.
    avatarUrl: `${VB.pathPrefix}/assets/v-avatar.jpg`,
  };
}

/** Optional per-person limits (V_BROWSER_MAX_DEVICES_PER_OWNER, V_BROWSER_MAX_LEASES_PER_ACTOR; Broker default 4). */
function limits(env) {
  const out = [];
  for (const k of ['V_BROWSER_MAX_DEVICES_PER_OWNER', 'V_BROWSER_MAX_LEASES_PER_ACTOR']) {
    if (env?.[k] === undefined || env[k] === '') continue;
    if (!/^[1-9][0-9]?$/.test(String(env[k]))) throw new Error(`${k} must be a whole number from 1 to 99`);
    out.push(`${k}=${env[k]}`);
  }
  return out;
}

/**
 * The central pairing page (one-click links), https://vbrowser.tianyi.live/pair by default. An empty
 * V_BROWSER_PAIR_PAGE_URL= (set, but empty) turns it off: the Broker then gives a bare pairing code to paste.
 */
export function pairPageUrl(env) {
  const set = env && Object.prototype.hasOwnProperty.call(env, 'V_BROWSER_PAIR_PAGE_URL') && env.V_BROWSER_PAIR_PAGE_URL !== undefined;
  const v = set ? String(env.V_BROWSER_PAIR_PAGE_URL).trim() : VB.pairPageUrl;
  if (v && !/^https:\/\/[^\s]+$/.test(v)) throw new Error('V_BROWSER_PAIR_PAGE_URL must be an https URL');
  return v;
}

/** Non-secret Broker settings (V keeps them in the unit and state/broker.env). */
export function brokerEnvText(links, identity = null, { avatarPath = null, slots = VB.slots, env = {} } = {}) {
  return [
    '# v-distro configure (V_BROWSER=1): V Browser Broker settings, no secrets',
    `V_BROWSER_PUBLIC_WS_URL=${links.wsUrl}`,
    `V_BROWSER_UPSTREAM_BASE_URL=ws://127.0.0.1:${VB.gatewayPort}/browser/extension`,
    `V_BROWSER_PROFILE_SLOTS=${slotNames(slots).join(',')}`,
    '# One-click pairing links through this page; empty = bare pairing codes to paste (V_BROWSER_PAIR_PAGE_URL=)',
    `V_BROWSER_PAIR_PAGE_URL=${pairPageUrl(env)}`,
    ...limits(env),
    ...(identity ? [
      '# Shown when pairing (V_AGENT_NAME, V_ORG_NAME)',
      `V_BROWSER_AGENT_NAME=${envQuote(identity.agentName)}`,
      `V_BROWSER_ORG_LABEL=${envQuote(identity.orgLabel)}`,
      `V_BROWSER_AGENT_AVATAR_URL=${identity.avatarUrl}`,
    ] : []),
    ...(avatarPath ? [`V_BROWSER_AVATAR_PATH=${avatarPath}`] : []),
    '',
  ].join('\n');
}

// ---- install (into a release directory) ------------------------------------------------------

const srcDir = (releaseDir) => path.join(releaseDir, 'optional', 'vbrowser');
export const vbrowserShipped = (releaseDir) => fs.existsSync(path.join(srcDir(releaseDir), 'manifest.json'));

/** The shipped V Browser bytes match their manifests (the package verify already checked the tar). */
export function verifySources(releaseDir) {
  const src = srcDir(releaseDir);
  const manifest = readJson(path.join(src, 'manifest.json'));
  const bad = manifest.files.filter((f) => !fs.existsSync(path.join(src, f.path)) || sha256File(path.join(src, f.path)) !== f.sha256).map((f) => f.path);
  if (bad.length) throw new Error(`V Browser files differ from optional/vbrowser/manifest.json: ${bad.slice(0, 5).join(', ')}`);
  return manifest;
}

/**
 * Install V Browser's code into releaseDir: the Browser Gateway (openclaw@<upstream> from the core lock,
 * V's bytes over its dist), the Broker app with its ws, the device plugin (V's hot-swap layout, no npm deps). Idempotent:
 * an install whose record matches the shipped manifest is only re-verified.
 */
export function installVBrowser(releaseDir, { npm, registry, log = () => {}, force = false } = {}) {
  const manifest = verifySources(releaseDir);
  const src = srcDir(releaseDir);
  const dest = path.join(releaseDir, 'vbrowser');
  const recordFile = path.join(dest, '.installed.json');
  const manifestSha256 = sha256File(path.join(src, 'manifest.json'));
  const gwCapture = path.join(src, 'gateway');
  const gwDist = path.join(dest, 'gateway', 'dist');
  const plugin = path.join(releaseDir, 'plugins', 'v-browser-device');
  const upstream = readJson(path.join(releaseDir, 'manifest.json')).upstream.openclaw;
  if (!force && fs.existsSync(recordFile)) {
    const rec = readJson(recordFile);
    const bad = verifyCapture(gwCapture, gwDist);
    if (rec.manifestSha256 === manifestSha256 && !bad.length && fs.existsSync(path.join(plugin, 'current')) && fs.existsSync(path.join(dest, 'app', 'node_modules', 'ws'))) {
      return { ...rec, reverified: true };
    }
  }
  fs.mkdirSync(dest, { recursive: true });
  const opts = { npm, registry, log };
  // Browser Gateway: the same lock as core (openclaw@<upstream>), laid out the same way, V's 12 files over its dist.
  installPackageRoot(releaseDir, 'vbrowser/gateway', 'openclaw', path.join(releaseDir, 'runtime', 'locks', 'core-openclaw'), opts);
  const overlay = applyOverlay(gwCapture, gwDist, upstream);
  const bad = verifyCapture(gwCapture, gwDist);
  if (bad.length) throw new Error(`V Browser Gateway differs from its capture: ${bad.slice(0, 5).join(', ')}`);
  // Broker: V's app directory (broker/, package.json, package-lock.json) and its own lock (ws).
  copyTree(path.join(src, 'app'), path.join(dest, 'app'));
  npmCi(path.join(dest, 'app'), path.join(src, 'app'), opts);
  // Device plugin: loads by path from <release>/plugins/v-browser-device, laid out as V's /opt/v-browser/plugin
  // (the hot-swap shell, releases/<rev>/, current). 0.7.0 imports only node: and openclaw/plugin-sdk: no node_modules.
  fs.rmSync(plugin, { recursive: true, force: true });
  copyTree(path.join(src, 'plugin'), plugin);
  const rec = { manifestSha256, source: manifest.source ?? null, gateway: overlay, installedAt: new Date().toISOString() };
  fs.writeFileSync(recordFile, `${JSON.stringify(rec, null, 2)}\n`);
  return rec;
}

// ---- configure (machine state) ------------------------------------------------------------------

const newToken = () => crypto.randomBytes(32).toString('hex');
const readTrim = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; } };
const envValue = (file, key) => {
  const text = readTrim(file);
  if (!text) return null;
  const line = text.split('\n').find((l) => l.startsWith(`${key}=`));
  return line ? line.slice(key.length + 1).trim() || null : null;
};

/**
 * Write a secret file only when its content changes; always (re)set owner and mode. Returns
 * 'written' | 'kept'. Values never leave this function.
 */
export function writeSecretFile(file, content, { uid, gid, mode = 0o600, chown = fs.chownSync } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const same = readTrim(file) === content.trim();
  if (!same) {
    const tmp = `${file}.v-distro.tmp`;
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, content, { mode });
    if (uid !== undefined) chown(tmp, uid, gid);
    fs.renameSync(tmp, file);
  }
  fs.chmodSync(file, mode);
  if (uid !== undefined) chown(file, uid, gid);
  return same ? 'kept' : 'written';
}

/**
 * The three local secrets, generated once and kept: the relay token (Browser Gateway relay <-> Broker
 * and the main Gateway's CDP profiles), the Broker admin token (Broker <-> device plugin) and the
 * Browser Gateway's own auth token. Each reader gets its own 0600 copy: OpenClaw refuses a relay
 * secret file it does not own or that has more than one link. Returns names and actions only.
 */
export function ensureSecrets({ etc, home = VB.home, ids, chown = fs.chownSync }) {
  const p = paths(etc, home);
  const relay = envValue(p.relayEnv, 'V_BROWSER_RELAY_TOKEN') || readTrim(p.gatewayRelaySecret) || newToken();
  const admin = readTrim(p.adminToken) || readTrim(p.brokerAdminToken) || newToken();
  const gw = envValue(p.gatewayEnv, 'OPENCLAW_GATEWAY_TOKEN') || newToken();
  if (!/^[0-9a-f]{64}$/.test(relay)) throw new Error(`${p.relayEnv}: V_BROWSER_RELAY_TOKEN must be 64 hex characters (OpenClaw's relay secret format)`);
  const root = { uid: 0, gid: 0, chown };
  const vb = { uid: ids.vbrowser.uid, gid: ids.vbrowser.gid, chown };
  const oc = { uid: ids.openclaw.uid, gid: ids.openclaw.gid, chown };
  return {
    relayEnv: writeSecretFile(p.relayEnv, `# v-distro (V_BROWSER=1): the main Gateway's CDP profiles authenticate to the Browser Gateway's relays\nV_BROWSER_RELAY_TOKEN=${relay}\n`, root),
    gatewayRelaySecret: writeSecretFile(p.gatewayRelaySecret, `${relay}\n`, vb),
    brokerRelayToken: writeSecretFile(p.brokerRelayToken, `${relay}\n`, vb),
    adminToken: writeSecretFile(p.adminToken, `${admin}\n`, oc),
    brokerAdminToken: writeSecretFile(p.brokerAdminToken, `${admin}\n`, vb),
    gatewayEnv: writeSecretFile(p.gatewayEnv, `# v-distro (V_BROWSER=1): the Browser Gateway's own auth token\nOPENCLAW_GATEWAY_TOKEN=${gw}\n`, root),
  };
}

/** Does the facade's name resolve to loopback on this machine? (systemd-resolved answers *.localhost.) */
export async function cdpHostResolves(lookup = dns.promises.lookup) {
  try {
    const all = await lookup(VB.cdpHost, { all: true });
    return all.length > 0 && all.every((a) => a.address === '127.0.0.1' || a.address === '::1');
  } catch { return false; }
}

export const HOSTS_LINE = `127.0.0.1 ${VB.cdpHost} # v-distro V Browser CDP facade`;

/** links.json in the workspace (the owner's file; the skill reads public.vbrowser): set or drop that one key. */
export function mergeLinks(text, installBase) {
  let data = {};
  if (text && text.trim()) {
    try { data = JSON.parse(text); } catch { throw new Error('workspace links.json is not JSON; fix it by hand, then run configure again'); }
  }
  if (typeof data !== 'object' || Array.isArray(data) || data === null) throw new Error('workspace links.json must be a JSON object');
  const pub = data.public && typeof data.public === 'object' ? { ...data.public } : {};
  if (installBase) pub.vbrowser = installBase; else delete pub.vbrowser;
  const next = { ...data };
  if (Object.keys(pub).length) next.public = pub; else delete next.public;
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * The device plugin's Feishu cards name the Agent "V" (V's own templates). For another Agent name the
 * plugin's operator override directory (<plugin>/templates/<name>.json, read before the rev's own copy,
 * as on V) gets the same cards with that name (no space after a CJK name). "V Browser" stays. Returns the
 * files written; with the name V the directory is removed, so V's shipped cards are used as they are.
 */
export function writeCardOverrides(pluginDir, agentName) {
  const rev = fs.readFileSync(path.join(pluginDir, 'current'), 'utf8').trim();
  const shipped = path.join(pluginDir, 'releases', rev, 'templates');
  const dir = path.join(pluginDir, 'templates');
  fs.rmSync(dir, { recursive: true, force: true });
  const name = String(agentName || 'V').trim();
  if (name === 'V' || !fs.existsSync(shipped)) return [];
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const written = [];
  for (const f of fs.readdirSync(shipped).filter((x) => x.endsWith('.json')).sort()) {
    const text = fs.readFileSync(path.join(shipped, f), 'utf8').replace(/(^|[^A-Za-z0-9 ])( ?)V (?!Browser)/g, (_, pre, space) => {
      const latin = /[A-Za-z0-9]$/.test(name);
      // "让 V 用" -> "让小顾用" (CJK name), "让 Max 用" (Latin name)
      return `${pre}${latin || !/[\u3000-\u9fff\uff00-\uffef]$/.test(pre) ? space : ''}${name}${latin ? ' ' : ''}`;
    });
    JSON.parse(text);
    fs.writeFileSync(path.join(dir, f), text, { mode: 0o644 });
    written.push(f);
  }
  return written;
}
