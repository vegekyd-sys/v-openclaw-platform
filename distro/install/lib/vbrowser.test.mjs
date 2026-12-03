// V Browser's installer helpers: the Browser Gateway's config, the CDP facade, local secrets,
// links.json, and the capability the owner is told about.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VB, gatewayConfig, cdpProxyNginxConf, brokerEnvText, ensureSecrets, mergeLinks, paths, cdpHostResolves, slotNames } from './vbrowser.mjs';
import { capabilities } from './vctl.mjs';

test('Browser Gateway config: V\'s extension profiles on 23901-23916, loopback, token by reference, nothing else runs', () => {
  const c = gatewayConfig({ workspace: '/var/lib/v-browser/gateway/workspace' });
  assert.deepEqual(c.gateway, { port: 23793, mode: 'local', bind: 'loopback', auth: { mode: 'token', token: '${OPENCLAW_GATEWAY_TOKEN}' } });
  assert.deepEqual(c.plugins, { allow: ['browser'] });
  assert.deepEqual(c.cron, { enabled: false });
  assert.deepEqual(c.channels, {});
  assert.deepEqual(c.browser.profiles.chrome, { driver: 'extension' });
  assert.deepEqual(c.browser.profiles['vbrowser-01'], { driver: 'extension', cdpPort: 23901 });
  assert.deepEqual(c.browser.profiles['vbrowser-16'], { driver: 'extension', cdpPort: 23916 });
  assert.equal(Object.keys(c.browser.profiles).length, 17);
});

test('CDP facade: one server per slot on loopback (v4 and v6), Host and discovery URL rewritten as on V', () => {
  const conf = cdpProxyNginxConf();
  assert.equal((conf.match(/server \{/g) ?? []).length, 16);
  assert.match(conf, /listen 127\.0\.0\.1:24901;\n\s+listen \[::1\]:24901;/);
  assert.match(conf, /proxy_pass http:\/\/127\.0\.0\.1:23916;/);
  assert.match(conf, /proxy_set_header Host 127\.0\.0\.1:23901;/);
  assert.match(conf, /sub_filter 'ws:\/\/127\.0\.0\.1:23901\/cdp' 'ws:\/\/v-browser-cdp\.localhost:24901\/cdp';/);
  // Every temp dir under the unit's RuntimeDirectory: ProtectSystem=strict, and a never-started
  // packaged nginx has no /var/lib/nginx/<x>_temp (车脉 2026-12-03).
  for (const t of ['client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi']) assert.match(conf, new RegExp(`${t}_temp_path /run/v-browser-cdp-proxy/`));
  assert.match(conf, /pid \/run\/v-browser-cdp-proxy\/nginx\.pid;/);
  assert.doesNotMatch(conf, /include /, 'never the system nginx config');
});

test('Broker settings: the public WebSocket URL, the Gateway relay, V\'s slots; no secrets', () => {
  const text = brokerEnvText({ wsUrl: 'wss://v.example.com/v-browser' });
  assert.match(text, /^V_BROWSER_PUBLIC_WS_URL=wss:\/\/v\.example\.com\/v-browser$/m);
  assert.match(text, /^V_BROWSER_UPSTREAM_BASE_URL=ws:\/\/127\.0\.0\.1:23793\/browser\/extension$/m);
  assert.match(text, new RegExp(`^V_BROWSER_PROFILE_SLOTS=${slotNames().join(',')}$`, 'm'));
  assert.doesNotMatch(text, /TOKEN=/);
});

test('pairing identity comes from the install (Agent name, organisation, avatar route); bare codes until the pairing page is live', async () => {
  const { brokerIdentity } = await import('./vbrowser.mjs');
  const links = { installUrl: 'https://agent.example.com/v-browser/', wsUrl: 'wss://agent.example.com/v-browser' };
  const id = brokerIdentity({ V_AGENT_NAME: '小顾', V_ORG_NAME: '车脉', V_OWNER_NAME: '王总' }, links);
  assert.deepEqual(id, { agentName: '小顾', orgLabel: '车脉', avatarUrl: '/v-browser/assets/v-avatar.jpg' });
  const text = brokerEnvText(links, id);
  assert.match(text, /^V_BROWSER_AGENT_NAME="小顾"$/m);
  assert.match(text, /^V_BROWSER_ORG_LABEL="车脉"$/m);
  assert.match(text, /^V_BROWSER_AGENT_AVATAR_URL=\/v-browser\/assets\/v-avatar\.jpg$/m);
  // The central pairing page by default (the product site is live); set but empty = bare codes to paste.
  assert.match(text, /^V_BROWSER_PAIR_PAGE_URL=https:\/\/vbrowser\.tianyi\.live\/pair$/m);
  assert.match(brokerEnvText(links, id, { env: { V_BROWSER_PAIR_PAGE_URL: '' } }), /^V_BROWSER_PAIR_PAGE_URL=$/m);
  assert.doesNotMatch(text, /OWNER_LABEL|AVATAR_PATH|MAX_/);
  assert.equal(brokerIdentity({}, links).agentName, 'V');
  assert.equal(brokerIdentity({}, links).orgLabel, '');
  const more = brokerEnvText(links, id, { avatarPath: '/var/lib/v-browser/broker/agent-avatar', slots: 24, env: { V_BROWSER_PAIR_PAGE_URL: 'https://pair.example.org/pair', V_BROWSER_MAX_DEVICES_PER_OWNER: '2', V_BROWSER_MAX_LEASES_PER_ACTOR: '6' } });
  assert.match(more, /^V_BROWSER_PAIR_PAGE_URL=https:\/\/pair\.example\.org\/pair$/m);
  assert.match(more, /^V_BROWSER_MAX_DEVICES_PER_OWNER=2$/m);
  assert.match(more, /^V_BROWSER_MAX_LEASES_PER_ACTOR=6$/m);
  assert.match(more, /^V_BROWSER_AVATAR_PATH=\/var\/lib\/v-browser\/broker\/agent-avatar$/m);
  assert.match(more, /V_BROWSER_PROFILE_SLOTS=vbrowser-01,.*,vbrowser-24$/m);
  assert.throws(() => brokerEnvText(links, id, { env: { V_BROWSER_PAIR_PAGE_URL: 'http://x' } }), /https/);
  assert.throws(() => brokerEnvText(links, id, { env: { V_BROWSER_MAX_DEVICES_PER_OWNER: '0' } }), /1 to 99/);
  // A name cannot break out of its line or the quotes.
  assert.equal(brokerEnvText(links, brokerIdentity({ V_AGENT_NAME: 'a\nB=1 "q" $x' }, links)).split('\n').find((l) => l.startsWith('V_BROWSER_AGENT_NAME=')), 'V_BROWSER_AGENT_NAME="a B=1 \\"q\\" \\$x"');
});

test('slot count is an install setting: profiles, relay ports and facade ports follow it', async () => {
  const { slotCount, MAX_SLOTS } = await import('./vbrowser.mjs');
  assert.equal(slotCount({}), 16);
  assert.equal(slotCount({ V_BROWSER_SLOTS: '32' }), 32);
  assert.throws(() => slotCount({ V_BROWSER_SLOTS: '49' }), /1 to 48/);
  assert.throws(() => slotCount({ V_BROWSER_SLOTS: 'x' }), /1 to 48/);
  assert.equal(MAX_SLOTS, 48);
  const c = gatewayConfig({ workspace: '/w', slots: 32 });
  assert.equal(Object.keys(c.browser.profiles).length, 33);
  assert.deepEqual(c.browser.profiles['vbrowser-32'], { driver: 'extension', cdpPort: 23932 });
  const conf = cdpProxyNginxConf(32);
  assert.equal((conf.match(/server \{/g) ?? []).length, 32);
  assert.match(conf, /listen 127\.0\.0\.1:24932;/);
  assert.match(conf, /proxy_pass http:\/\/127\.0\.0\.1:23932;/);
});

test('local secrets: generated once, one 0600 copy per reader, kept on the next configure, never returned', () => {
  const etc = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-etc-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-home-'));
  const owners = new Map();
  const chown = (f, uid) => owners.set(f, uid);
  const p = paths(etc, home);
  const ids = { vbrowser: { uid: 990, gid: 990 }, openclaw: { uid: 991, gid: 991 } };
  const res = ensureSecrets({ etc, home, ids, chown });
  assert.deepEqual(Object.values(res), ['written', 'written', 'written', 'written', 'written', 'written']);
  const relay = fs.readFileSync(p.gatewayRelaySecret, 'utf8').trim();
  assert.match(relay, /^[0-9a-f]{64}$/);
  assert.equal(fs.readFileSync(p.brokerRelayToken, 'utf8').trim(), relay);
  assert.ok(fs.readFileSync(p.relayEnv, 'utf8').split('\n').includes(`V_BROWSER_RELAY_TOKEN=${relay}`));
  assert.equal(fs.readFileSync(p.adminToken, 'utf8'), fs.readFileSync(p.brokerAdminToken, 'utf8'));
  assert.match(fs.readFileSync(p.gatewayEnv, 'utf8'), /^OPENCLAW_GATEWAY_TOKEN=[0-9a-f]{64}$/m);
  for (const f of [p.relayEnv, p.adminToken, p.gatewayEnv, p.gatewayRelaySecret, p.brokerRelayToken, p.brokerAdminToken]) assert.equal(fs.statSync(f).mode & 0o777, 0o600, f);
  // Owners: the plugin (openclaw) reads the admin token; the Broker and the Browser Gateway (vbrowser) their copies; root the env files.
  assert.equal(owners.get(p.adminToken), 991);
  for (const f of [p.brokerAdminToken, p.brokerRelayToken, p.gatewayRelaySecret]) assert.equal(owners.get(f), 990, f);
  for (const f of [p.relayEnv, p.gatewayEnv]) assert.equal(owners.get(f), 0, f);
  assert.ok(!JSON.stringify(res).includes(relay));
  assert.deepEqual(Object.values(ensureSecrets({ etc, home, ids, chown })), ['kept', 'kept', 'kept', 'kept', 'kept', 'kept']);
  assert.equal(fs.readFileSync(p.gatewayRelaySecret, 'utf8').trim(), relay);
  // A copy that drifted is put back from the canonical value.
  fs.writeFileSync(p.brokerRelayToken, 'other\n');
  assert.equal(ensureSecrets({ etc, home, ids, chown }).brokerRelayToken, 'written');
  assert.equal(fs.readFileSync(p.brokerRelayToken, 'utf8').trim(), relay);
  fs.writeFileSync(p.relayEnv, 'V_BROWSER_RELAY_TOKEN=short\n');
  assert.throws(() => ensureSecrets({ etc, home, ids, chown }), /64 hex/);
});

test('links.json: only public.vbrowser is set or dropped; the owner\'s other keys stay', () => {
  const before = JSON.stringify({ memory: 'https://m.example.com', public: { report: 'https://r.example.com' } });
  const set = JSON.parse(mergeLinks(before, 'https://v.example.com/v-browser'));
  assert.deepEqual(set, { memory: 'https://m.example.com', public: { report: 'https://r.example.com', vbrowser: 'https://v.example.com/v-browser' } });
  const dropped = JSON.parse(mergeLinks(JSON.stringify(set), null));
  assert.deepEqual(dropped, JSON.parse(before));
  assert.deepEqual(JSON.parse(mergeLinks('', 'https://v.example.com/v-browser')), { public: { vbrowser: 'https://v.example.com/v-browser' } });
  assert.deepEqual(JSON.parse(mergeLinks(JSON.stringify({ public: { vbrowser: 'x' } }), null)), {});
  assert.throws(() => mergeLinks('{oops', null), /not JSON/);
});

test('the facade name resolves only when every answer is loopback', async () => {
  assert.equal(await cdpHostResolves(async () => [{ address: '::1' }, { address: '127.0.0.1' }]), true);
  assert.equal(await cdpHostResolves(async () => [{ address: '10.0.0.8' }]), false);
  assert.equal(await cdpHostResolves(async () => { throw new Error('ENOTFOUND'); }), false);
});

test('capability vBrowser: on only with V_BROWSER=1 and a public origin; local-only says so, never claims the owner\'s Chrome', () => {
  assert.equal(capabilities({}).vBrowser.on, false);
  assert.match(capabilities({}).vBrowser.reason, /V_BROWSER is off/);
  assert.match(capabilities({}).vBrowser.howTo, /\/v-browser -> http:\/\/127\.0\.0\.1:23890/);
  const local = capabilities({ V_BROWSER: '1' }).vBrowser;
  assert.equal(local.on, false);
  assert.equal(local.localOnly, true);
  assert.match(local.reason, /no V_PUBLIC_ORIGIN/);
  assert.deepEqual(capabilities({ V_BROWSER: '1', V_PUBLIC_ORIGIN: 'https://v.example.com' }).vBrowser, { on: true, installUrl: 'https://v.example.com/v-browser/' });
});

test('pairing cards in the Agent\'s own name: operator overrides beside the plugin, "V Browser" kept; none for V', async () => {
  const { writeCardOverrides } = await import('./vbrowser.mjs');
  const fsm = await import('node:fs'); const os = await import('node:os'); const pathm = await import('node:path');
  const root = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'vb-cards-'));
  fsm.mkdirSync(pathm.join(root, 'releases', '0.7.0-x', 'templates'), { recursive: true });
  fsm.writeFileSync(pathm.join(root, 'current'), '0.7.0-x\n');
  fsm.writeFileSync(pathm.join(root, 'releases', '0.7.0-x', 'templates', 'feishu-pairing-card.json'), JSON.stringify({ a: '连上后，V 可以用。在 V Browser 插件里', b: '跟 V 说一声', c: 'V 用这台 Chrome', d: 'VB V2' }));
  assert.deepEqual(writeCardOverrides(root, '小顾'), ['feishu-pairing-card.json']);
  const out = JSON.parse(fsm.readFileSync(pathm.join(root, 'templates', 'feishu-pairing-card.json'), 'utf8'));
  assert.deepEqual(out, { a: '连上后，小顾可以用。在 V Browser 插件里', b: '跟小顾说一声', c: '小顾用这台 Chrome', d: 'VB V2' });
  writeCardOverrides(root, 'Max');
  assert.match(fsm.readFileSync(pathm.join(root, 'templates', 'feishu-pairing-card.json'), 'utf8'), /连上后，Max 可以用/);
  assert.deepEqual(writeCardOverrides(root, 'V'), []);
  assert.equal(fsm.existsSync(pathm.join(root, 'templates')), false);
  fsm.rmSync(root, { recursive: true, force: true });
});
