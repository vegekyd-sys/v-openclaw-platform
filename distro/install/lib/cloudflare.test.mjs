// The Cloudflare tunnel helper against a fake API: the right calls, idempotent, never touches a DNS
// record that points elsewhere, and the tunnel token is only returned (never logged).

import test from 'node:test';
import assert from 'node:assert/strict';
import { setupTunnel, ingressRules, hostnameOf, zoneCandidates, tunnelName } from './cloudflare.mjs';

const ACC = 'a'.repeat(32);
const SECRET_TUNNEL_TOKEN = 'eyJ-tunnel-token-test-value-0001';

function fakeCloudflare({ tunnels = [], records = [], zones = [{ id: 'z1', name: 'example.com' }] } = {}) {
  const calls = [];
  const state = { tunnels: [...tunnels], records: [...records], config: null };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init.method;
    const body = init.body ? JSON.parse(init.body) : null;
    const p = u.pathname.replace('/client/v4', '');
    calls.push(`${method} ${p}`);
    assert.equal(init.headers.Authorization, 'Bearer api-token-test');
    const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
    if (method === 'GET' && p === `/accounts/${ACC}/cfd_tunnel`) return ok(state.tunnels.filter((t) => t.name === u.searchParams.get('name')));
    if (method === 'POST' && p === `/accounts/${ACC}/cfd_tunnel`) { assert.equal(body.config_src, 'cloudflare'); const t = { id: 't-123', name: body.name }; state.tunnels.push(t); return ok(t); }
    if (method === 'PUT' && /\/cfd_tunnel\/[^/]+\/configurations$/.test(p)) { state.config = body.config; return ok({}); }
    if (method === 'GET' && p === '/zones') return ok(zones.filter((z) => z.name === u.searchParams.get('name')));
    if (method === 'GET' && p === '/zones/z1/dns_records') return ok(state.records.filter((r) => r.name === u.searchParams.get('name')));
    if (method === 'POST' && p === '/zones/z1/dns_records') { state.records.push({ id: 'r-new', ...body }); return ok({}); }
    if (method === 'DELETE' && p.startsWith('/zones/z1/dns_records/')) { state.records = state.records.filter((r) => r.id !== p.split('/').pop()); return ok({}); }
    if (method === 'PATCH' && p.startsWith('/zones/z1/dns_records/')) return ok({});
    if (method === 'GET' && /\/cfd_tunnel\/[^/]+\/token$/.test(p)) return ok(SECRET_TUNNEL_TOKEN);
    return { ok: false, status: 404, json: async () => ({ success: false, errors: [{ code: 7003, message: 'no route' }] }) };
  };
  return { fetchImpl, calls, state };
}

test('first run: creates the tunnel, its V Browser route and a proxied CNAME; second run changes nothing', async () => {
  const cf = fakeCloudflare();
  const logs = [];
  const r = await setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'v.example.com', fetchImpl: cf.fetchImpl, log: (m) => logs.push(m) });
  assert.deepEqual({ ...r, tunnelToken: undefined }, { tunnelId: 't-123', tunnelName: 'v-distro-v.example.com', created: true, zone: 'example.com', dns: 'created', ingress: 2, tunnelToken: undefined });
  assert.equal(r.tunnelToken, SECRET_TUNNEL_TOKEN);
  assert.deepEqual(cf.state.config.ingress, [{ hostname: 'v.example.com', path: '^/v-browser(?:/.*)?$', service: 'http://127.0.0.1:23890' }, { hostname: 'v.example.com', path: '^/v-node(?:/j/[A-Za-z0-9_-]{22})?$', service: 'http://127.0.0.1:18789' }, { service: 'http_status:404' }]);
  assert.deepEqual(cf.state.records.map((x) => [x.type, x.name, x.content, x.proxied]), [['CNAME', 'v.example.com', 't-123.cfargotunnel.com', true]]);
  assert.ok(!logs.join('\n').includes(SECRET_TUNNEL_TOKEN));
  const again = await setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'v.example.com', fetchImpl: cf.fetchImpl });
  assert.equal(again.created, false);
  assert.equal(again.dns, 'kept');
  assert.equal(cf.state.tunnels.length, 1);
});

test('a name that already points elsewhere is refused unless the customer agreed (--replace-dns)', async () => {
  const cf = fakeCloudflare({ records: [{ id: 'r-site', type: 'A', name: 'v.example.com', content: '203.0.113.9', proxied: true }] });
  await assert.rejects(setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'v.example.com', fetchImpl: cf.fetchImpl }), /already has DNS records \(A\)/);
  assert.ok(!cf.calls.some((c) => c.startsWith('DELETE') || c.startsWith('POST /zones')));
  const r = await setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'v.example.com', replaceDns: true, fetchImpl: cf.fetchImpl });
  assert.equal(r.dns, 'replaced');
  assert.deepEqual(cf.state.records.map((x) => x.type), ['CNAME']);
});

test('desktop adds its route; zone found from a deeper hostname; inputs checked', async () => {
  assert.deepEqual(ingressRules('a.b.example.com', { desktop: true }).map((x) => x.path ?? x.service), ['^/v-browser(?:/.*)?$', '^/desktop-handoff(?:/.*)?$', '^/v-node(?:/j/[A-Za-z0-9_-]{22})?$', 'http_status:404']);
  assert.deepEqual(zoneCandidates('a.b.example.com'), ['a.b.example.com', 'b.example.com', 'example.com']);
  assert.equal(tunnelName('v.example.com'), 'v-distro-v.example.com');
  assert.equal(hostnameOf('https://v.example.com'), 'v.example.com');
  assert.throws(() => hostnameOf('http://v.example.com'), /https/);
  assert.throws(() => hostnameOf('https://v.example.com/x'), /no path/);
  const cf = fakeCloudflare();
  const r = await setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'a.b.example.com', desktop: true, fetchImpl: cf.fetchImpl });
  assert.equal(r.zone, 'example.com');
  assert.equal(r.ingress, 3);
  await assert.rejects(setupTunnel({ token: 'api-token-test', accountId: 'nope', hostname: 'v.example.com', fetchImpl: cf.fetchImpl }), /32-character/);
  await assert.rejects(setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'v.other.org', fetchImpl: cf.fetchImpl }), /no Cloudflare zone/);
});

test('a missing permission says so', async () => {
  const fetchImpl = async () => ({ ok: false, status: 403, json: async () => ({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }) });
  await assert.rejects(setupTunnel({ token: 'api-token-test', accountId: ACC, hostname: 'v.example.com', fetchImpl }), /10000: Authentication error.*lacks a permission/);
});

test('nodes as on V: only the node WebSocket and one-time join links reach the Gateway, on its own port', () => {
  const rules = ingressRules('v.example.com', { gatewayPort: 18790 });
  const r = rules.find((x) => x.service === 'http://127.0.0.1:18790');
  assert.ok(r);
  const re = new RegExp(r.path);
  assert.ok(re.test('/v-node'));
  assert.ok(re.test('/v-node/j/AbCdEfGhIjKlMnOpQrStUv'));
  for (const p of ['/v-node/', '/v-node/j/short', '/v-node/v1/responses', '/', '/v1/responses', '/j/AbCdEfGhIjKlMnOpQrStUv', '/tools/invoke']) assert.equal(re.test(p), false, p);
  assert.equal(rules.at(-1).service, 'http_status:404');
});
